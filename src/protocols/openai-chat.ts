import crypto from "node:crypto";
import {
  GatewayError,
  type NormalizedFile,
  type NormalizedImage,
  type NormalizedToolResult,
  type ParsedProtocolTurn,
  type StructuredHistoryBlock,
  type StructuredHistoryTurn,
  type TurnTokenMetrics,
} from "../core/types.js";
import {
  buildToolNamesSignature,
  computeDialogPrefixHashes,
  extractFirstUserTurnText,
} from "../utils/hash.js";
import { deriveConversationAffinityKey } from "../core/session-affinity.js";
import { parseStopSequences } from "../core/stop-sequence-matcher.js";
import { aliasToolNameForUpstream, formatHistoryToolCall } from "../core/tool-bridge.js";
import {
  appendStructuredTurnBlocks,
  coerceToolInputObject,
  collectTurnEvents,
  dedupeSupersededMidSystemNotices,
  estimateImageTokens,
  isRecord,
  requireModelField,
  toolRecoverySetsForTurn,
  type ProtocolAdapter,
} from "./common.js";
import {
  extractContentParts,
  filterOpenAiToolsByAllowedTools,
  formatOpenAiError,
  formatOpenAiUsageObject,
  parseOpenAiToolChoice,
  parseOpenAiTools,
  resolveStructuredOptionsAndValidate,
  type ChatTurnLine,
} from "./openai-shared.js";

const SLIM_IGNORED_PARAM_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "max_tokens",
  "max_completion_tokens",
  "max_output_tokens",
  "seed",
  "presence_penalty",
  "frequency_penalty",
  "logit_bias",
  "logprobs",
] as const;

function buildSlimRawBody(body: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  if (typeof body.model === "string") slim.model = body.model;
  if (typeof body.stream === "boolean") slim.stream = body.stream;
  if (typeof body.parallel_tool_calls === "boolean") slim.parallel_tool_calls = body.parallel_tool_calls;
  if (body.tool_choice !== undefined) slim.tool_choice = body.tool_choice;

  if (typeof body.thinking === "boolean") {
    slim.thinking = body.thinking;
  } else if (isRecord(body.thinking)) {
    const t: Record<string, unknown> = {};
    if (body.thinking.type !== undefined) t.type = body.thinking.type;
    if (body.thinking.budget_tokens !== undefined) t.budget_tokens = body.thinking.budget_tokens;
    if (body.thinking.enabled !== undefined) t.enabled = body.thinking.enabled;
    if (body.thinking.display !== undefined) t.display = body.thinking.display;
    slim.thinking = t;
  }

  if (body.reasoning === false || body.reasoning === null) {
    slim.reasoning = body.reasoning;
  } else if (isRecord(body.reasoning)) {
    const r: Record<string, unknown> = {};
    if (body.reasoning.effort !== undefined) r.effort = body.reasoning.effort;
    slim.reasoning = r;
  }

  if (isRecord(body.output_config) && body.output_config.effort !== undefined) {
    slim.output_config = { effort: body.output_config.effort };
  }

  if (typeof body.reasoning_effort === "string") slim.reasoning_effort = body.reasoning_effort;
  if (typeof body.effort === "string") slim.effort = body.effort;
  if (typeof body.enable_thinking === "boolean") slim.enable_thinking = body.enable_thinking;

  if (Array.isArray(body.tools)) {
    const slimTools: Array<Record<string, unknown>> = [];
    for (const rawT of body.tools) {
      if (!isRecord(rawT)) continue;
      const entry: Record<string, unknown> = {};
      if (typeof rawT.type === "string") entry.type = rawT.type;
      if (typeof rawT.name === "string") entry.name = rawT.name;
      if (isRecord(rawT.function) && typeof rawT.function.name === "string") {
        entry.function = { name: rawT.function.name };
      }
      if (entry.type !== undefined || entry.name !== undefined || entry.function !== undefined) {
        slimTools.push(entry);
      }
    }
    if (slimTools.length > 0) slim.tools = slimTools;
  }

  for (const key of SLIM_IGNORED_PARAM_KEYS) {
    const val = body[key];
    if (val != null) {
      slim[key] = typeof val === "object" ? true : val;
    }
  }

  return slim;
}

export function parseChatCompletionsRequest(
  body: unknown,
  headers: Record<string, string | string[] | undefined> = {},
  signal?: AbortSignal
): ParsedProtocolTurn {
  if (!isRecord(body)) {
    throw new GatewayError("Request body must be a JSON object.", 400, "invalid_request_error");
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new GatewayError("`messages` must be a non-empty array.", 400, "invalid_request_error", "messages");
  }
  const structuredPrompt = resolveStructuredOptionsAndValidate(body);
  const stopSequences = parseStopSequences(body.stop, "stop");

  const requestedModel = requireModelField(body);
  const { customTools: parsedCustomTools, nativeSdkTools } = parseOpenAiTools(body.tools);
  if (body.web_search_options && typeof body.web_search_options === "object") {
    if (!nativeSdkTools.includes("webSearch")) nativeSdkTools.push("webSearch");
    if (!nativeSdkTools.includes("webFetch")) nativeSdkTools.push("webFetch");
  }
  const toolChoice = parseOpenAiToolChoice(body.tool_choice, parsedCustomTools);
  const tools = filterOpenAiToolsByAllowedTools(parsedCustomTools, body.tool_choice);
  const takenToolLowerNames = new Set(parsedCustomTools.map((t) => t.name.trim().toLowerCase()));

  const systemParts: string[] = [];
  const leadingSystemParts: string[] = [];
  const initialMidSystemParts: string[] = [];
  const perTurnSystemParts: string[] = [];
  let sawNonSystemTurn = false;
  let sawAssistantTurn = false;
  const items: ChatTurnLine[] = [];
  const collectStructuredHistory = tools.length > 0 && toolChoice !== "none";
  const structuredHistory: StructuredHistoryTurn[] = [];
  const allImages: NormalizedImage[] = [];
  const allFiles: NormalizedFile[] = [];

  for (const rawMsg of body.messages) {
    if (!isRecord(rawMsg)) continue;
    const role = typeof rawMsg.role === "string" ? rawMsg.role.toLowerCase() : "user";
    const { text, images, files } = extractContentParts(rawMsg.content, allFiles.length);
    allImages.push(...images);
    allFiles.push(...files);

    if (role === "system" || role === "developer") {
      const trimmedSys = text.trim();
      if (trimmedSys) {
        systemParts.push(trimmedSys);
        if (!sawNonSystemTurn) {
          leadingSystemParts.push(trimmedSys);
        } else if (!sawAssistantTurn) {
          initialMidSystemParts.push(trimmedSys);
        } else {
          perTurnSystemParts.push(trimmedSys);
        }
      }
      continue;
    }

    sawNonSystemTurn = true;
    if (role === "assistant") {
      sawAssistantTurn = true;
      perTurnSystemParts.length = 0;
    }

    if (role === "tool") {
      const callId = typeof rawMsg.tool_call_id === "string" ? rawMsg.tool_call_id : "";
      const rawName = typeof rawMsg.name === "string" ? rawMsg.name : "";
      const name = rawName ? aliasToolNameForUpstream(rawName, takenToolLowerNames) : "";
      const meta = [name ? `name=${name}` : "", callId ? `id=${callId}` : ""].filter(Boolean).join(" ");
      const toolFallback = images.length ? "[Image]" : files.length ? `[File: ${files.map((f) => f.filename).join(", ")}]` : "[empty]";
      if (collectStructuredHistory && callId.trim()) {
        appendStructuredTurnBlocks(structuredHistory, "user", [
          {
            type: "tool_result",
            toolUseId: callId.trim(),
            content: text,
            ...(images.length > 0 ? { hasImages: true } : {}),
          },
        ]);
      }
      items.push({
        role: "tool",
        text,
        images,
        ...(files.length > 0 ? { files } : {}),
        hasTools: true,
        formattedLine: `[TOOL_RESULT${meta ? ` ${meta}` : ""}]:\n${text || toolFallback}\n[/TOOL_RESULT]`
      });
      continue;
    }

    if (role === "assistant") {
      const hasTools = Array.isArray(rawMsg.tool_calls) && rawMsg.tool_calls.length > 0;
      const parts: string[] = [];
      const toolCallRefs: Array<{ id: string; name: string }> = [];
      const assistantBlocks: StructuredHistoryBlock[] = [];
      if (text.trim()) {
        parts.push(`[ASSISTANT]:\n${text}`);
        if (collectStructuredHistory) assistantBlocks.push({ type: "text", text });
      }
      if (hasTools) {
        const callsDesc = (rawMsg.tool_calls as unknown[])
          .map((tc) => {
            if (!isRecord(tc)) return "";
            const id = typeof tc.id === "string" ? tc.id : "";
            const fn = isRecord(tc.function) ? tc.function : {};
            const name = typeof fn.name === "string" ? fn.name : "";
            const rawArgs =
              typeof fn.arguments === "string" || (fn.arguments && typeof fn.arguments === "object")
                ? fn.arguments
                : {};
            if (id || name) toolCallRefs.push({ id, name });
            if (collectStructuredHistory && id.trim() && name.trim()) {
              assistantBlocks.push({
                type: "tool_use",
                id: id.trim(),
                name: name.trim(),
                input: coerceToolInputObject(rawArgs),
              });
            }
            return formatHistoryToolCall(name, rawArgs, id, takenToolLowerNames);
          })
          .filter(Boolean);
        if (callsDesc.length) {
          if (text.trim()) {
            parts[parts.length - 1] = `[ASSISTANT]:\n${text}\n${callsDesc.join("\n")}`;
          } else {
            parts.push(`[ASSISTANT]:\n${callsDesc.join("\n")}`);
          }
        }
      }
      if (collectStructuredHistory && assistantBlocks.length > 0) {
        appendStructuredTurnBlocks(structuredHistory, "assistant", assistantBlocks);
      }
      if (parts.length > 0) {
        items.push({
          role: "assistant",
          text: text.trim(),
          images: [],
          hasTools,
          ...(toolCallRefs.length > 0 ? { toolCalls: toolCallRefs } : {}),
          formattedLine: parts.join("\n\n")
        });
      }
      continue;
    }

    if (collectStructuredHistory) {
      const userBlocks: StructuredHistoryBlock[] = [];
      if (text) userBlocks.push({ type: "text", text });
      for (let i = 0; i < images.length; i += 1) userBlocks.push({ type: "image" });
      for (const f of files) userBlocks.push({ type: "text", text: `[File: ${f.filename}]` });
      if (userBlocks.length > 0) {
        appendStructuredTurnBlocks(structuredHistory, "user", userBlocks);
      }
    }

    items.push({
      role: "user",
      text,
      images,
      ...(files.length > 0 ? { files } : {}),
      hasTools: false,
      formattedLine: `[USER]:\n${text || (images.length ? "[Image]" : files.length ? `[File: ${files.map((f) => f.filename).join(", ")}]` : "[empty]")}`
    });
  }

  if (items.length === 0 && systemParts.length > 0) {
    const lastSys = systemParts.pop()!;
    if (leadingSystemParts[leadingSystemParts.length - 1] === lastSys) {
      leadingSystemParts.pop();
    }
    items.push({ role: "user", text: lastSys, images: [], hasTools: false, formattedLine: lastSys });
  }

  const fullTranscriptText = items.length === 1 && items[0].role === "user"
    ? (items[0].text || (items[0].images.length ? "[Image]" : allFiles.length ? `[File: ${allFiles.map((f) => f.filename).join(", ")}]` : ""))
    : items.map((it) => it.formattedLine).join("\n\n");

  const dedupedChatSystemParts = [
    ...leadingSystemParts,
    ...dedupeSupersededMidSystemNotices(systemParts.slice(leadingSystemParts.length)),
  ];
  const systemJoined = dedupedChatSystemParts.join("\n\n");
  const systemPromptStable = leadingSystemParts.join("\n\n");
  const dedupedInitialMidChatParts = dedupeSupersededMidSystemNotices(initialMidSystemParts);
  const systemPromptInitialMid = dedupedInitialMidChatParts.length > 0 ? dedupedInitialMidChatParts.join("\n\n") : undefined;
  const dedupedChatPerTurnParts = dedupeSupersededMidSystemNotices(perTurnSystemParts);
  const systemPromptPerTurn = dedupedChatPerTurnParts.length > 0 ? dedupedChatPerTurnParts.join("\n\n") : undefined;
  const toolSig = buildToolNamesSignature(toolChoice === "none" ? [] : tools);
  const prefixHashes = computeDialogPrefixHashes({
    systemPrompt: systemJoined,
    toolNamesSignature: toolSig,
    items
  });

  const trailingToolResults: NormalizedToolResult[] = [];
  let trailingUserText: string | undefined;
  const trailingImages: NormalizedImage[] = [];
  let idx = body.messages.length - 1;

  const roleOf = (m: unknown): string => (isRecord(m) && typeof m.role === "string" ? m.role.toLowerCase() : "");
  // Skip trailing mid-conversation `system` / `developer` notices so parked tool-result resume still matches.
  while (idx >= 0 && (roleOf(body.messages[idx]) === "system" || roleOf(body.messages[idx]) === "developer")) {
    idx -= 1;
  }
  if (idx >= 1 && roleOf(body.messages[idx]) === "user") {
    let prevIdx = idx - 1;
    while (prevIdx >= 0 && (roleOf(body.messages[prevIdx]) === "system" || roleOf(body.messages[prevIdx]) === "developer")) {
      prevIdx -= 1;
    }
    if (prevIdx >= 0 && roleOf(body.messages[prevIdx]) === "tool") {
      const trailing = extractContentParts((body.messages[idx] as Record<string, unknown>).content);
      trailingUserText = trailing.text;
      if (trailing.images.length) trailingImages.push(...trailing.images);
      idx = prevIdx;
    }
  }

  while (idx >= 0) {
    const m = body.messages[idx];
    if (!isRecord(m) || roleOf(m) !== "tool") break;
    const callId = typeof m.tool_call_id === "string" ? m.tool_call_id.trim() : "";
    if (callId) {
      const parts = extractContentParts(m.content);
      trailingToolResults.unshift({
        toolCallId: callId,
        ...(typeof m.name === "string" ? { name: m.name } : {}),
        content: parts.text,
        ...(parts.images.length ? { images: parts.images } : {})
      });
    }
    idx -= 1;
  }

  const affinitySystemPrompt = [systemPromptStable, systemPromptInitialMid].filter(Boolean).join("\n\n");
  const conversationKey = deriveConversationAffinityKey({
    headers,
    rawBody: body,
    systemPrompt: sawNonSystemTurn ? affinitySystemPrompt : (affinitySystemPrompt || systemJoined),
    firstUserText: extractFirstUserTurnText(items)
  });

  return {
    requestedModel,
    rawBody: buildSlimRawBody(body),
    messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
    ...(conversationKey ? { conversationKey } : {}),
    ...(systemJoined ? { systemPrompt: systemJoined } : {}),
    systemPromptStable,
    ...(systemPromptInitialMid ? { systemPromptInitialMid } : {}),
    ...(systemPromptPerTurn ? { systemPromptPerTurn } : {}),
    ...(structuredPrompt ? { structuredOutputPrompt: structuredPrompt } : {}),
    fullTranscriptText,
    ...prefixHashes,
    images: allImages,
    ...(allFiles.length > 0 ? { files: allFiles } : {}),
    tools,
    ...(nativeSdkTools.length > 0 ? { nativeSdkTools } : {}),
    toolChoice,
    trailingToolResults,
    ...(trailingUserText ? { trailingUserText } : {}),
    ...(trailingImages.length ? { trailingImages } : {}),
    ...(structuredHistory.length > 0 ? { structuredHistory } : {}),
    hasToolResults: items.some((it) => it.role === "tool") || trailingToolResults.length > 0,
    stream: body.stream === true,
    includeStreamUsage: isRecord(body.stream_options) && body.stream_options.include_usage === true,
    ...(stopSequences ? { stopSequences } : {}),
    estimatedInputTokens: Math.max(1, Math.ceil((systemJoined.length + fullTranscriptText.length) / 4)) + estimateImageTokens(allImages.length + allFiles.length),
    signal
  };
}

export const openAiChatAdapter: ProtocolAdapter = {
  errorFormat: "openai",
  parse: (body, headers, signal) => parseChatCompletionsRequest(body, headers, signal),
  async collectJson(events, turn) {
    const id = `chatcmpl_${crypto.randomUUID().replace(/-/g, "")}`;
    const created = Math.floor(Date.now() / 1000);
    const { thinking, text, toolCalls, stopReason, refusalText, metrics } = await collectTurnEvents(
      events,
      toolRecoverySetsForTurn(turn),
    );

    const isRefusalWithoutText = stopReason === "content_filter" && !text && toolCalls.length === 0;
    const message: Record<string, unknown> = {
      role: "assistant",
      content: (toolCalls.length > 0 && !text) || isRefusalWithoutText ? null : text
    };
    if (isRefusalWithoutText && refusalText) {
      message.refusal = refusalText;
    }
    if (thinking) message.reasoning_content = thinking;
    if (toolCalls.length > 0) {
      message.tool_calls = toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.argumentsJson }
      }));
    }

    const finishReason = stopReason === "stop_sequence" ? "stop" : stopReason;
    return {
      id,
      object: "chat.completion",
      created,
      model: turn.requestedModel,
      ...(metrics.resolvedModel ? { system_fingerprint: metrics.resolvedModel } : {}),
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: formatOpenAiUsageObject(metrics)
    };
  },
  async *streamSse(events, turn) {
    const id = `chatcmpl_${crypto.randomUUID().replace(/-/g, "")}`;
    const created = Math.floor(Date.now() / 1000);
    let lastMetrics: TurnTokenMetrics | null = null;

    const makeChunk = (delta: Record<string, unknown>, finishReason: string | null = null, usageObj?: Record<string, unknown>) => {
      const payload: Record<string, unknown> = {
        id,
        object: "chat.completion.chunk",
        created,
        model: turn.requestedModel,
        ...(lastMetrics?.resolvedModel ? { system_fingerprint: lastMetrics.resolvedModel } : {}),
        choices: usageObj !== undefined && finishReason === null && Object.keys(delta).length === 0
          ? []
          : [{ index: 0, delta, finish_reason: finishReason }]
      };
      if (usageObj) payload.usage = usageObj;
      else if (turn.includeStreamUsage) payload.usage = null;
      return `data: ${JSON.stringify(payload)}\n\n`;
    };

    const fallbackMetrics = (): TurnTokenMetrics => ({
      inputTokens: Math.max(1, turn.estimatedInputTokens || 1),
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const disableParallel = turn.rawBody?.parallel_tool_calls === false;

    let sentRole = false;
    let sentContentOrTool = false;
    let sentToolCall = false;
    let sentDone = false;
    const allowedStreamIndices = new Set<number>();

    for await (const ev of events) {
      if (
        !sentRole &&
        (ev.type === "thinking" ||
          ev.type === "text" ||
          ev.type === "tool_call_start" ||
          ev.type === "tool_calls")
      ) {
        sentRole = true;
        yield makeChunk({ role: "assistant", content: "" });
      }
      if (ev.type === "thinking") {
        yield makeChunk({ reasoning_content: ev.text });
      } else if (ev.type === "text") {
        sentContentOrTool = true;
        yield makeChunk({ content: ev.text });
      } else if (ev.type === "tool_call_start") {
        if (disableParallel && allowedStreamIndices.size >= 1) continue;
        allowedStreamIndices.add(ev.index);
        sentContentOrTool = true;
        sentToolCall = true;
        yield makeChunk({
          tool_calls: [{
            index: ev.index,
            id: ev.id,
            type: "function",
            function: { name: ev.name, arguments: "" }
          }]
        });
      } else if (ev.type === "tool_call_delta") {
        if (!allowedStreamIndices.has(ev.index)) continue;
        if (ev.argumentsDelta) {
          yield makeChunk({
            tool_calls: [{
              index: ev.index,
              function: { arguments: ev.argumentsDelta }
            }]
          });
        }
      } else if (ev.type === "tool_call_end") {
        // Already streamed start + deltas; nothing extra required for OpenAI Chat Completions.
      } else if (ev.type === "tool_calls") {
        const calls = disableParallel ? ev.calls.slice(0, 1) : ev.calls;
        if (calls.length > 0) {
          sentContentOrTool = true;
          sentToolCall = true;
        }
        yield makeChunk({
          tool_calls: calls.map((tc, idx) => ({
            index: idx,
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.argumentsJson }
          }))
        });
      } else if (ev.type === "usage") {
        lastMetrics = ev.metrics;
      } else if (ev.type === "done") {
        sentDone = true;
        if (ev.stopReason === "content_filter" && !sentContentOrTool && ev.refusalText) {
          if (!sentRole) {
            sentRole = true;
            yield makeChunk({ role: "assistant", content: null, refusal: ev.refusalText });
          } else {
            yield makeChunk({ refusal: ev.refusalText });
          }
          yield makeChunk({}, "content_filter");
        } else {
          if (!sentRole) {
            sentRole = true;
            yield makeChunk({ role: "assistant", content: "" });
          }
          yield makeChunk({}, ev.stopReason === "stop_sequence" ? "stop" : ev.stopReason);
        }
        if (turn.includeStreamUsage) {
          yield makeChunk({}, null, formatOpenAiUsageObject(lastMetrics ?? fallbackMetrics()));
        }
      }
    }
    if (!sentDone) {
      if (!sentRole) yield makeChunk({ role: "assistant", content: "" });
      yield makeChunk({}, sentToolCall ? "tool_calls" : "stop");
      if (turn.includeStreamUsage) {
        yield makeChunk({}, null, formatOpenAiUsageObject(lastMetrics ?? fallbackMetrics()));
      }
    }
    yield "data: [DONE]\n\n";
  },
  formatSseErrorFrame: (err) => `data: ${JSON.stringify(formatOpenAiError(err))}\n\ndata: [DONE]\n\n`
};
