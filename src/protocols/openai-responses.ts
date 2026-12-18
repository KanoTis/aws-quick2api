import crypto from "node:crypto";
import {
  CLEAN_CLIENT_CONTENT_FILTER_MESSAGE,
  isClientSafeFilterErrorEnabled,
} from "../core/stream/stream-error-classifier.js";
import {
  GatewayError,
  type NormalizedFile,
  type NormalizedImage,
  type NormalizedTool,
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
  type HashableDialogItem,
} from "../utils/hash.js";
import { deriveConversationAffinityKey } from "../core/session-affinity.js";
import { parseStopSequences } from "../core/stop-sequence-matcher.js";
import { formatHistoryToolCall } from "../core/tool-bridge.js";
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
  parseOpenAiToolChoice,
  parseOpenAiTools,
  resolveStructuredOptionsAndValidate,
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

export function parseResponsesRequest(
  body: unknown,
  headers: Record<string, string | string[] | undefined> = {},
  signal?: AbortSignal
): ParsedProtocolTurn {
  if (!isRecord(body)) {
    throw new GatewayError("Request body must be a JSON object.", 400, "invalid_request_error");
  }

  const structuredPrompt = resolveStructuredOptionsAndValidate(body);
  const stopSequences =
    body.stop !== undefined
      ? parseStopSequences(body.stop, "stop")
      : parseStopSequences(body.stop_sequences, "stop_sequences");
  if (typeof body.previous_response_id === "string" && body.previous_response_id.trim()) {
    throw new GatewayError(
      "`previous_response_id` is not supported: this gateway does not store responses. Resend the full conversation in `input`.",
      400,
      "unsupported_parameter",
      "previous_response_id"
    );
  }

  const requestedModel = requireModelField(body);
  const { customTools: parsedCustomTools, nativeSdkTools } = parseOpenAiTools(body.tools);
  const toolChoice = parseOpenAiToolChoice(body.tool_choice, parsedCustomTools);
  const tools = filterOpenAiToolsByAllowedTools(parsedCustomTools, body.tool_choice);
  const takenToolLowerNames = new Set(parsedCustomTools.map((t) => t.name.trim().toLowerCase()));
  const systemParts: string[] = [];
  const leadingSystemParts: string[] = [];
  const initialMidSystemParts: string[] = [];
  const perTurnSystemParts: string[] = [];
  let sawNonSystemTurn = false;
  let sawAssistantTurn = false;
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    const instr = body.instructions.trim();
    systemParts.push(instr);
    leadingSystemParts.push(instr);
  }

  const transcriptLines: string[] = [];
  const items: HashableDialogItem[] = [];
  const collectStructuredHistory = tools.length > 0 && toolChoice !== "none";
  const structuredHistory: StructuredHistoryTurn[] = [];
  const allImages: NormalizedImage[] = [];
  const allFiles: NormalizedFile[] = [];
  const trailingToolResults: NormalizedToolResult[] = [];
  let trailingUserText: string | undefined;
  const trailingImages: NormalizedImage[] = [];
  let hasToolResults = false;

  if (typeof body.input === "string") {
    transcriptLines.push(body.input);
    items.push({ role: "user", text: body.input, images: [], hasTools: false });
    if (collectStructuredHistory && body.input) {
      appendStructuredTurnBlocks(structuredHistory, "user", [{ type: "text", text: body.input }]);
    }
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (!isRecord(item)) continue;
      const itemType = typeof item.type === "string" ? item.type : "message";
      if (
        itemType === "function_call_output" ||
        itemType === "custom_tool_call_output" ||
        itemType === "local_shell_call_output" ||
        itemType === "shell_call_output" ||
        itemType === "apply_patch_call_output"
      ) {
        sawNonSystemTurn = true;
        hasToolResults = true;
        const callId = typeof item.call_id === "string" ? item.call_id.trim() : "";
        let outStr = "";
        let outImages: NormalizedImage[] = [];
        let outFiles: NormalizedFile[] = [];
        if (itemType === "apply_patch_call_output" && typeof item.status === "string") {
          const rawPatchOut = typeof item.output === "string" ? item.output : (item.output ? JSON.stringify(item.output) : "");
          outStr = rawPatchOut
            ? (item.status !== "completed" ? `[status=${item.status}]\n${rawPatchOut}` : rawPatchOut)
            : `status=${item.status}`;
        } else if (typeof item.output === "string") {
          outStr = item.output;
        } else if (Array.isArray(item.output)) {
          // Codex CLI GA `shell_call_output` entries have `{ stdout, stderr, outcome }`
          const shellChunks = item.output
            .map((entry) => {
              if (!isRecord(entry) || !("stdout" in entry || "stderr" in entry)) return null;
              const stdout = typeof entry.stdout === "string" ? entry.stdout : "";
              const stderr = typeof entry.stderr === "string" ? entry.stderr : "";
              const outcome = isRecord(entry.outcome) ? JSON.stringify(entry.outcome) : "";
              return [stdout, stderr ? `[stderr]\n${stderr}` : "", outcome ? `[outcome] ${outcome}` : ""]
                .filter(Boolean)
                .join("\n");
            })
            .filter((s): s is string => s !== null);
          if (shellChunks.length > 0) {
            outStr = shellChunks.join("\n");
          } else {
            const parts = extractContentParts(item.output, allFiles.length);
            outStr = parts.text;
            outImages = parts.images;
            outFiles = parts.files;
            allImages.push(...outImages);
            allFiles.push(...outFiles);
          }
        } else {
          outStr = JSON.stringify(item.output ?? "");
        }
        const toolFallback = outImages.length ? "[Image]" : outFiles.length ? `[File: ${outFiles.map((f) => f.filename).join(", ")}]` : "";
        const toolResLine = `[TOOL_RESULT id=${callId}]:\n${outStr || toolFallback}\n[/TOOL_RESULT]`;
        transcriptLines.push(toolResLine);
        if (callId) {
          trailingToolResults.push({
            toolCallId: callId,
            content: outStr,
            ...(outImages.length ? { images: outImages } : {})
          });
          if (collectStructuredHistory) {
            appendStructuredTurnBlocks(structuredHistory, "user", [
              {
                type: "tool_result",
                toolUseId: callId,
                content: outStr,
                ...(outImages.length > 0 ? { hasImages: true } : {}),
              },
            ]);
          }
        }
        items.push({
          role: "tool",
          text: outStr,
          images: outImages,
          ...(outFiles.length > 0 ? { files: outFiles } : {}),
          hasTools: true,
          formattedLine: toolResLine
        });
        continue;
      }
      if (
        itemType === "function_call" ||
        itemType === "custom_tool_call" ||
        itemType === "local_shell_call" ||
        itemType === "shell_call" ||
        itemType === "apply_patch_call"
      ) {
        sawNonSystemTurn = true;
        sawAssistantTurn = true;
        perTurnSystemParts.length = 0;
        trailingToolResults.length = 0;
        trailingUserText = undefined;
        trailingImages.length = 0;
        const callId = typeof item.call_id === "string" ? item.call_id : "";
        const rawName =
          itemType === "local_shell_call"
            ? "local_shell"
            : itemType === "shell_call"
              ? "shell"
              : itemType === "apply_patch_call"
                ? "apply_patch"
                : typeof item.name === "string"
                  ? item.name
                  : "";
        const ns = typeof item.namespace === "string" && item.namespace.trim() ? item.namespace.trim() : "";
        const name = ns && rawName ? `${ns}__${rawName}` : rawName;
        const rawRespArgs =
          itemType === "custom_tool_call"
            ? typeof item.input === "string"
              ? item.input
              : (item.input ?? "")
            : itemType === "local_shell_call" || itemType === "shell_call"
              ? (item.action ?? {})
              : itemType === "apply_patch_call"
                ? (item.operation ?? item.input ?? {})
                : typeof item.arguments === "string" || (item.arguments && typeof item.arguments === "object")
                  ? item.arguments
                  : {};
        const toolCallLine = `[ASSISTANT]:\n${formatHistoryToolCall(name, rawRespArgs, callId, takenToolLowerNames)}`;
        transcriptLines.push(toolCallLine);
        if (collectStructuredHistory && callId.trim() && name.trim()) {
          appendStructuredTurnBlocks(structuredHistory, "assistant", [
            {
              type: "tool_use",
              id: callId.trim(),
              name: name.trim(),
              input: coerceToolInputObject(rawRespArgs),
            },
          ]);
        }
        items.push({
          role: "assistant",
          text: "",
          images: [],
          hasTools: true,
          toolCalls: [{ id: callId, name }],
          formattedLine: toolCallLine
        });
        continue;
      }
      if (itemType === "compaction") {
        // Codex CLI / Responses API compaction summary item: preserve summary text if present.
        const summary =
          typeof item.summary === "string"
            ? item.summary.trim()
            : typeof item.encrypted_content === "string"
              ? ""
              : "";
        if (summary) {
          sawNonSystemTurn = true;
          const line = `[USER]:\n[Compacted Context Summary]\n${summary}`;
          transcriptLines.push(line);
          items.push({ role: "user", text: summary, images: [], hasTools: false, formattedLine: line });
          if (collectStructuredHistory) {
            appendStructuredTurnBlocks(structuredHistory, "user", [{ type: "text", text: `[Compacted Context Summary]\n${summary}` }]);
          }
        }
        continue;
      }
      if (itemType === "agent_message") {
        // Codex / multi-agent Responses clients replay assistant/agent turns as `agent_message`
        // (carrying `content`, `text`, or `message` without a `role` field). Preserve text cleanly
        // as an assistant turn (or user turn if `role: "user"`) instead of failing with HTTP 400.
        const rawAgentContent =
          item.content !== undefined
            ? item.content
            : typeof item.text === "string"
              ? item.text
              : typeof item.message === "string"
                ? item.message
                : "";
        const { text, images, files } = extractContentParts(rawAgentContent, allFiles.length);
        allImages.push(...images);
        allFiles.push(...files);
        const agentRole = typeof item.role === "string" ? item.role.toLowerCase() : "assistant";
        if (agentRole === "user") {
          sawNonSystemTurn = true;
          const placeholder = images.length ? "[Image]" : files.length ? `[File: ${files.map((f) => f.filename).join(", ")}]` : "[empty]";
          const userLine = `[USER]:\n${text || placeholder}`;
          transcriptLines.push(userLine);
          items.push({ role: "user", text, images, ...(files.length > 0 ? { files } : {}), hasTools: false, formattedLine: userLine });
          if (collectStructuredHistory) {
            const uBlocks: StructuredHistoryBlock[] = [];
            if (text) uBlocks.push({ type: "text", text });
            for (let i = 0; i < images.length; i += 1) uBlocks.push({ type: "image" });
            for (const f of files) uBlocks.push({ type: "text", text: `[File: ${f.filename}]` });
            appendStructuredTurnBlocks(structuredHistory, "user", uBlocks);
          }
          if (trailingToolResults.length > 0) {
            if (text.trim()) trailingUserText = [trailingUserText, text.trim()].filter(Boolean).join("\n");
            trailingImages.push(...images);
          } else {
            trailingUserText = undefined;
            trailingImages.length = 0;
          }
        } else {
          sawNonSystemTurn = true;
          sawAssistantTurn = true;
          perTurnSystemParts.length = 0;
          trailingToolResults.length = 0;
          trailingUserText = undefined;
          trailingImages.length = 0;
          if (text.trim()) {
            transcriptLines.push(`[ASSISTANT]:\n${text}`);
            if (collectStructuredHistory) {
              appendStructuredTurnBlocks(structuredHistory, "assistant", [{ type: "text", text }]);
            }
          }
          items.push({ role: "assistant", text, images, hasTools: false });
        }
        continue;
      }
      if (itemType !== "message" && !("role" in item)) {
        // Non-user/server-side Responses items carry no actionable client text to replay.
        if (
          itemType === "reasoning" ||
          itemType === "item_reference" ||
          itemType === "web_search_call" ||
          itemType === "mcp_call" ||
          itemType === "mcp_list_tools" ||
          itemType === "mcp_approval_request" ||
          itemType === "mcp_approval_response" ||
          itemType === "code_interpreter_call" ||
          itemType === "file_search_call" ||
          itemType === "computer_call" ||
          itemType === "computer_call_output"
        ) {
          continue;
        }
        throw new GatewayError(
          `Unsupported input item type '${itemType}'. This gateway refuses to silently ignore it.`,
          400,
          "invalid_request_error",
          "input"
        );
      }
      const role = typeof item.role === "string" ? item.role.toLowerCase() : "user";
      const { text, images, files } = extractContentParts(item.content, allFiles.length);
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
      } else if (role === "assistant") {
        sawNonSystemTurn = true;
        sawAssistantTurn = true;
        perTurnSystemParts.length = 0;
        trailingToolResults.length = 0;
        trailingUserText = undefined;
        trailingImages.length = 0;
        if (text.trim()) {
          transcriptLines.push(`[ASSISTANT]:\n${text}`);
          if (collectStructuredHistory) {
            appendStructuredTurnBlocks(structuredHistory, "assistant", [{ type: "text", text }]);
          }
        }
        items.push({ role: "assistant", text, images, hasTools: false });
      } else {
        sawNonSystemTurn = true;
        const placeholder = images.length ? "[Image]" : files.length ? `[File: ${files.map((f) => f.filename).join(", ")}]` : "[empty]";
        const userLine = `[USER]:\n${text || placeholder}`;
        transcriptLines.push(userLine);
        items.push({ role: "user", text, images, ...(files.length > 0 ? { files } : {}), hasTools: false, formattedLine: userLine });
        if (collectStructuredHistory) {
          const uBlocks: StructuredHistoryBlock[] = [];
          if (text) uBlocks.push({ type: "text", text });
          for (let i = 0; i < images.length; i += 1) uBlocks.push({ type: "image" });
          for (const f of files) uBlocks.push({ type: "text", text: `[File: ${f.filename}]` });
          appendStructuredTurnBlocks(structuredHistory, "user", uBlocks);
        }
        // A user message that follows tool outputs is the same turn's trailing user text
        // (mirrors the Chat Completions path); without this the new text was silently dropped on resume.
        if (trailingToolResults.length > 0) {
          if (text.trim()) trailingUserText = [trailingUserText, text.trim()].filter(Boolean).join("\n");
          trailingImages.push(...images);
        } else {
          trailingUserText = undefined;
          trailingImages.length = 0;
        }
      }
    }
  } else {
    throw new GatewayError("`input` must be a string or array.", 400, "invalid_request_error", "input");
  }

  if (items.length === 0 && systemParts.length > 0) {
    const lastSys = systemParts.pop()!;
    if (leadingSystemParts[leadingSystemParts.length - 1] === lastSys) {
      leadingSystemParts.pop();
    }
    items.push({ role: "user", text: lastSys, images: [], hasTools: false, formattedLine: lastSys });
    transcriptLines.push(lastSys);
  }

  const dedupedRespSystemParts = [
    ...leadingSystemParts,
    ...dedupeSupersededMidSystemNotices(systemParts.slice(leadingSystemParts.length)),
  ];
  const systemJoined = dedupedRespSystemParts.join("\n\n");
  const systemPromptStable = leadingSystemParts.join("\n\n");
  const dedupedInitialMidRespParts = dedupeSupersededMidSystemNotices(initialMidSystemParts);
  const systemPromptInitialMid = dedupedInitialMidRespParts.length > 0 ? dedupedInitialMidRespParts.join("\n\n") : undefined;
  const dedupedRespPerTurnParts = dedupeSupersededMidSystemNotices(perTurnSystemParts);
  const systemPromptPerTurn = dedupedRespPerTurnParts.length > 0 ? dedupedRespPerTurnParts.join("\n\n") : undefined;
  const fullTranscriptText =
    items.length === 1 && items[0].role === "user"
      ? (items[0].text || (items[0].images.length ? "[Image]" : allFiles.length ? `[File: ${allFiles.map((f) => f.filename).join(", ")}]` : ""))
      : transcriptLines.join("\n\n");
  const toolSig = buildToolNamesSignature(toolChoice === "none" ? [] : tools);
  const prefixHashes = computeDialogPrefixHashes({
    systemPrompt: systemJoined,
    toolNamesSignature: toolSig,
    items
  });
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
    messageCount: Array.isArray(body.input) ? body.input.length : typeof body.input === "string" ? 1 : 0,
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
    hasToolResults,
    stream: body.stream === true,
    ...(stopSequences ? { stopSequences } : {}),
    estimatedInputTokens: Math.max(1, Math.ceil((systemJoined.length + fullTranscriptText.length) / 4)) + estimateImageTokens(allImages.length + allFiles.length),
    signal
  };
}

function extractV4aSingleFileDiff(rawDiff: string, headerMatch: RegExpExecArray): string {
  const afterHeader = rawDiff
    .slice((headerMatch.index ?? 0) + headerMatch[0].length)
    .replace(/^\r?\n/, "");
  const termMatch = /^\*{3}\s+(?:End Patch|End of File|(?:Add|Update|Delete)\s+File:)/im.exec(afterHeader);
  const body = termMatch ? afterHeader.slice(0, termMatch.index) : afterHeader;
  return body.replace(/\r?\n$/, "");
}

export function buildApplyPatchOperation(argsObject: Record<string, unknown>, argumentsJson: string): Record<string, unknown> {
  if (isRecord(argsObject.operation)) return argsObject.operation;
  const V4A_HEADER_RE = /^\*{3}\s+(Add|Update|Delete)\s+File:\s*(.+?)\s*$/im;
  if (typeof argsObject.type === "string" && typeof argsObject.path === "string") {
    if (typeof argsObject.diff === "string") {
      const wrappedHeader = V4A_HEADER_RE.exec(argsObject.diff);
      if (wrappedHeader) {
        return { ...argsObject, diff: extractV4aSingleFileDiff(argsObject.diff, wrappedHeader) };
      }
    }
    return argsObject;
  }
  const rawDiff =
    typeof argsObject.diff === "string"
      ? argsObject.diff
      : typeof argsObject.input === "string"
        ? argsObject.input
        : typeof argsObject.patch === "string"
          ? argsObject.patch
          : argumentsJson;
  let opType: "create_file" | "update_file" | "delete_file" =
    argsObject.type === "create_file" || argsObject.type === "delete_file" || argsObject.type === "update_file"
      ? argsObject.type
      : "update_file";
  let path = typeof argsObject.path === "string" ? argsObject.path.trim() : "";
  let diffBody = typeof rawDiff === "string" ? rawDiff : "";
  if (typeof rawDiff === "string") {
    const v4aMatch = V4A_HEADER_RE.exec(rawDiff);
    if (v4aMatch) {
      if (!path) {
        const verb = v4aMatch[1].toLowerCase();
        opType = verb === "add" ? "create_file" : verb === "delete" ? "delete_file" : "update_file";
        path = v4aMatch[2].trim();
      }
      diffBody = extractV4aSingleFileDiff(rawDiff, v4aMatch);
    }
  }
  return opType === "delete_file" ? { type: opType, path } : { type: opType, path, diff: diffBody };
}

export const openAiResponsesAdapter: ProtocolAdapter = {
  errorFormat: "openai",
  parse: (body, headers, signal) => parseResponsesRequest(body, headers, signal),
  async collectJson(events, turn) {
    const respId = `resp_${crypto.randomUUID().replace(/-/g, "")}`;
    const msgId = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
    const created = Math.floor(Date.now() / 1000);
    const { thinking, text, toolCalls, metrics, stopReason, refusalText } = await collectTurnEvents(
      events,
      toolRecoverySetsForTurn(turn),
    );

    const output: Array<Record<string, unknown>> = [];
    if (thinking) {
      output.push({
        id: `rs_${crypto.randomUUID().replace(/-/g, "")}`,
        type: "reasoning",
        summary: [{ type: "summary_text", text: thinking }]
      });
    }
    if (stopReason === "content_filter" && !text && toolCalls.length === 0 && refusalText) {
      output.push({
        id: msgId,
        type: "message",
        status: "incomplete",
        role: "assistant",
        content: [{ type: "refusal", refusal: refusalText }]
      });
    } else if (text || toolCalls.length === 0) {
      output.push({
        id: msgId,
        type: "message",
        status: stopReason === "content_filter" ? "incomplete" : "completed",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }]
      });
    }
    const toolMetaByName = new Map<string, NormalizedTool>();
    for (const t of turn.tools) {
      toolMetaByName.set(t.name, t);
      if (t.wireName && !toolMetaByName.has(t.wireName)) toolMetaByName.set(t.wireName, t);
    }
    for (const tc of toolCalls) {
      const meta = toolMetaByName.get(tc.name);
      const kind = meta?.toolKind ?? "function";
      const wireName = meta?.wireName ?? tc.name;
      const nsField = meta?.toolNamespace ? { namespace: meta.toolNamespace } : {};
      if (meta?.nativeApplyPatch) {
        const op = buildApplyPatchOperation(tc.argsObject, tc.argumentsJson);
        output.push({
          id: `apc_${crypto.randomUUID().replace(/-/g, "")}`,
          type: "apply_patch_call",
          status: "completed",
          call_id: tc.id,
          operation: op,
        });
      } else if (kind === "custom") {
        const inputStr = typeof tc.argsObject.input === "string" ? tc.argsObject.input : tc.argumentsJson;
        output.push({
          id: `ctc_${crypto.randomUUID().replace(/-/g, "")}`,
          type: "custom_tool_call",
          status: "completed",
          call_id: tc.id,
          name: wireName,
          ...nsField,
          input: inputStr,
        });
      } else if (kind === "local_shell") {
        const rawCmd = tc.argsObject.command;
        const cmd = Array.isArray(rawCmd)
          ? rawCmd.map((x) => String(x))
          : typeof rawCmd === "string"
            ? ["bash", "-lc", rawCmd]
            : [];
        output.push({
          id: `lsh_${crypto.randomUUID().replace(/-/g, "")}`,
          type: "local_shell_call",
          status: "completed",
          call_id: tc.id,
          action: {
            type: "exec",
            command: cmd,
            ...(typeof tc.argsObject.working_directory === "string"
              ? { working_directory: tc.argsObject.working_directory }
              : {}),
            ...(typeof tc.argsObject.timeout_ms === "number" ? { timeout_ms: tc.argsObject.timeout_ms } : {}),
          },
        });
      } else if (kind === "shell") {
        const rawCmds = tc.argsObject.commands ?? tc.argsObject.command;
        const commands = Array.isArray(rawCmds)
          ? rawCmds.map((x) => String(x))
          : typeof rawCmds === "string"
            ? [rawCmds]
            : [];
        output.push({
          id: `sh_${crypto.randomUUID().replace(/-/g, "")}`,
          type: "shell_call",
          status: "completed",
          call_id: tc.id,
          action: {
            commands,
            ...(typeof tc.argsObject.timeout_ms === "number" ? { timeout_ms: tc.argsObject.timeout_ms } : {}),
            ...(typeof tc.argsObject.max_output_length === "number"
              ? { max_output_length: tc.argsObject.max_output_length }
              : {}),
          },
        });
      } else {
        output.push({
          id: `fc_${crypto.randomUUID().replace(/-/g, "")}`,
          type: "function_call",
          status: "completed",
          call_id: tc.id,
          name: wireName,
          ...nsField,
          arguments: tc.argumentsJson,
        });
      }
    }

    const totalInput = metrics.inputTokens + metrics.cacheReadTokens + metrics.cacheWriteTokens;
    const incompleteReason =
      stopReason === "length"
        ? "max_output_tokens"
        : stopReason === "content_filter"
          ? "content_filter"
          : undefined;
    return {
      id: respId,
      object: "response",
      created_at: created,
      status: incompleteReason ? "incomplete" : "completed",
      ...(incompleteReason ? { incomplete_details: { reason: incompleteReason } } : {}),
      model: turn.requestedModel,
      output,
      output_text: text,
      usage: {
        input_tokens: totalInput,
        output_tokens: metrics.outputTokens,
        total_tokens: totalInput + metrics.outputTokens,
        input_tokens_details: { cached_tokens: metrics.cacheReadTokens },
        output_tokens_details: { reasoning_tokens: metrics.reasoningTokens ?? 0 }
      }
    };
  },
  async *streamSse(events, turn) {
    const respId = `resp_${crypto.randomUUID().replace(/-/g, "")}`;
    const created = Math.floor(Date.now() / 1000);
    let seq = 0;
    const sse = (event: string, data: Record<string, unknown>) =>
      `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data, sequence_number: seq++ })}\n\n`;
    const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    const baseResponse = (status: string, output: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
      id: respId,
      object: "response",
      created_at: created,
      status,
      model: turn.requestedModel,
      output,
      ...extra
    });

    // Pull the first upstream event BEFORE yielding `response.created` so pre-stream
    // 401/403/429/502 errors surface as real HTTP statuses instead of HTTP 200 SSE.
    const iter = events[Symbol.asyncIterator]();
    // Items are opened lazily and closed on every kind transition (reasoning <-> message <-> tool calls),
    // so a model that interleaves them still yields a spec-shaped stream.
    const output: Array<Record<string, unknown>> = [];
    let open: { kind: "reasoning" | "message"; id: string; index: number; text: string } | null = null;
    let fullText = "";
    let sawMessage = false;
    let sawToolCalls = false;
    let finalStopReason: "stop" | "tool_calls" | "length" | "stop_sequence" | "content_filter" = "stop";
    let finalRefusalText: string | undefined;
    let metrics: TurnTokenMetrics = {
      inputTokens: Math.max(1, turn.estimatedInputTokens || 1),
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const disableParallel = turn.rawBody?.parallel_tool_calls === false;
    let emittedCreated = false;
    const toolMetaByName = new Map<string, NormalizedTool>();
    for (const t of turn.tools) {
      toolMetaByName.set(t.name, t);
      if (t.wireName && !toolMetaByName.has(t.wireName)) toolMetaByName.set(t.wireName, t);
    }
    const allowedStreamToolIndices = new Set<number>();
    let openTool: {
      streamIndex: number;
      outputIndex: number;
      id: string;
      callId: string;
      wireName: string;
      nsField: Record<string, string>;
      args: string;
    } | null = null;

    const closeOpenTool = function* (finalArgsOverride?: string): Generator<string> {
      if (!openTool) return;
      const cur = openTool;
      openTool = null;
      const finalArgs = finalArgsOverride !== undefined ? finalArgsOverride : (cur.args || "{}");
      const base = { id: cur.id, type: "function_call", call_id: cur.callId, name: cur.wireName, ...cur.nsField };
      yield sse("response.function_call_arguments.done", {
        item_id: cur.id,
        output_index: cur.outputIndex,
        name: cur.wireName,
        arguments: finalArgs,
      });
      const item = { ...base, status: "completed", arguments: finalArgs };
      output[cur.outputIndex] = item;
      yield sse("response.output_item.done", { output_index: cur.outputIndex, item });
    };

    const emitSingleCompletedToolCall = function* (tc: import("../core/types.js").NormalizedToolCall): Generator<string> {
      const index = output.length;
      const meta = toolMetaByName.get(tc.name);
      const kind = meta?.toolKind ?? "function";
      const wireName = meta?.wireName ?? tc.name;
      const nsField = meta?.toolNamespace ? { namespace: meta.toolNamespace } : {};
      output.push({});
      if (meta?.nativeApplyPatch) {
        const id = newId("apc");
        const op = buildApplyPatchOperation(tc.argsObject, tc.argumentsJson);
        const item = { id, type: "apply_patch_call", status: "completed", call_id: tc.id, operation: op };
        const addedOp = typeof op.diff === "string" ? { ...op, diff: "" } : op;
        yield sse("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress", operation: addedOp } });
        if (typeof op.diff === "string" && op.diff) {
          yield sse("response.apply_patch_call_operation_diff.delta", { item_id: id, output_index: index, delta: op.diff });
          yield sse("response.apply_patch_call_operation_diff.done", { item_id: id, output_index: index, diff: op.diff });
        }
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      } else if (kind === "custom") {
        const id = newId("ctc");
        const inputStr = typeof tc.argsObject.input === "string" ? tc.argsObject.input : tc.argumentsJson;
        const base = { id, type: "custom_tool_call", call_id: tc.id, name: wireName, ...nsField };
        yield sse("response.output_item.added", { output_index: index, item: { ...base, status: "in_progress", input: "" } });
        yield sse("response.custom_tool_call_input.delta", { item_id: id, output_index: index, delta: inputStr });
        yield sse("response.custom_tool_call_input.done", { item_id: id, output_index: index, input: inputStr });
        const item = { ...base, status: "completed", input: inputStr };
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      } else if (kind === "local_shell") {
        const id = newId("lsh");
        const rawCmd = tc.argsObject.command;
        const cmd = Array.isArray(rawCmd)
          ? rawCmd.map((x) => String(x))
          : typeof rawCmd === "string"
            ? ["bash", "-lc", rawCmd]
            : [];
        const action = {
          type: "exec",
          command: cmd,
          ...(typeof tc.argsObject.working_directory === "string"
            ? { working_directory: tc.argsObject.working_directory }
            : {}),
          ...(typeof tc.argsObject.timeout_ms === "number" ? { timeout_ms: tc.argsObject.timeout_ms } : {}),
        };
        const item = { id, type: "local_shell_call", call_id: tc.id, status: "completed", action };
        yield sse("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress" } });
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      } else if (kind === "shell") {
        const id = newId("sh");
        const rawCmds = tc.argsObject.commands ?? tc.argsObject.command;
        const commands = Array.isArray(rawCmds)
          ? rawCmds.map((x) => String(x))
          : typeof rawCmds === "string"
            ? [rawCmds]
            : [];
        const action = {
          commands,
          ...(typeof tc.argsObject.timeout_ms === "number" ? { timeout_ms: tc.argsObject.timeout_ms } : {}),
          ...(typeof tc.argsObject.max_output_length === "number"
            ? { max_output_length: tc.argsObject.max_output_length }
            : {}),
        };
        const item = { id, type: "shell_call", call_id: tc.id, status: "completed", action };
        yield sse("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress" } });
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      } else {
        const id = newId("fc");
        const base = { id, type: "function_call", call_id: tc.id, name: wireName, ...nsField };
        yield sse("response.output_item.added", { output_index: index, item: { ...base, status: "in_progress", arguments: "" } });
        yield sse("response.function_call_arguments.delta", { item_id: id, output_index: index, delta: tc.argumentsJson });
        yield sse("response.function_call_arguments.done", { item_id: id, output_index: index, name: wireName, arguments: tc.argumentsJson });
        const item = { ...base, status: "completed", arguments: tc.argumentsJson };
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      }
    };

    const closeOpen = function* (msgStatus: "completed" | "incomplete" = "completed"): Generator<string> {
      if (!open) return;
      const cur = open;
      open = null;
      if (cur.kind === "reasoning") {
        const part = { type: "summary_text", text: cur.text };
        yield sse("response.reasoning_summary_text.done", { item_id: cur.id, output_index: cur.index, summary_index: 0, text: cur.text });
        yield sse("response.reasoning_summary_part.done", { item_id: cur.id, output_index: cur.index, summary_index: 0, part });
        const item = { id: cur.id, type: "reasoning", summary: [part] };
        output[cur.index] = item;
        yield sse("response.output_item.done", { output_index: cur.index, item });
      } else {
        const part = { type: "output_text", text: cur.text, annotations: [] };
        yield sse("response.output_text.done", { item_id: cur.id, output_index: cur.index, content_index: 0, text: cur.text });
        yield sse("response.content_part.done", { item_id: cur.id, output_index: cur.index, content_index: 0, part });
        const item = { id: cur.id, type: "message", status: msgStatus, role: "assistant", content: [part] };
        output[cur.index] = item;
        yield sse("response.output_item.done", { output_index: cur.index, item });
      }
    };

    const openItem = function* (kind: "reasoning" | "message"): Generator<string> {
      if (open && open.kind === kind) return;
      yield* closeOpen();
      const index = output.length;
      const id = newId(kind === "reasoning" ? "rs" : "msg");
      output.push({});
      open = { kind, id, index, text: "" };
      if (kind === "reasoning") {
        yield sse("response.output_item.added", { output_index: index, item: { id, type: "reasoning", summary: [] } });
        yield sse("response.reasoning_summary_part.added", {
          item_id: id, output_index: index, summary_index: 0, part: { type: "summary_text", text: "" }
        });
      } else {
        sawMessage = true;
        yield sse("response.output_item.added", {
          output_index: index,
          item: { id, type: "message", status: "in_progress", role: "assistant", content: [] }
        });
        yield sse("response.content_part.added", {
          item_id: id, output_index: index, content_index: 0, part: { type: "output_text", text: "", annotations: [] }
        });
      }
    };

    try {
      let step = await iter.next();

      emittedCreated = true;
      yield sse("response.created", { response: baseResponse("in_progress", [], { error: null, incomplete_details: null }) });
      yield sse("response.in_progress", { response: baseResponse("in_progress", [], { error: null, incomplete_details: null }) });

      while (!step.done) {
        const ev = step.value;
        if (ev.type === "thinking") {
          if (ev.text && !sawMessage && !sawToolCalls) {
            yield* openItem("reasoning");
            open!.text += ev.text;
            yield sse("response.reasoning_summary_text.delta", {
              item_id: open!.id, output_index: open!.index, summary_index: 0, delta: ev.text
            });
          }
        } else if (ev.type === "text") {
          if (ev.text) {
            yield* openItem("message");
            open!.text += ev.text;
            fullText += ev.text;
            yield sse("response.output_text.delta", {
              item_id: open!.id, output_index: open!.index, content_index: 0, delta: ev.text, logprobs: []
            });
          }
        } else if (ev.type === "tool_call_start") {
          if (disableParallel && allowedStreamToolIndices.size >= 1) {
            step = await iter.next();
            continue;
          }
          allowedStreamToolIndices.add(ev.index);
          yield* closeOpen();
          yield* closeOpenTool();
          sawToolCalls = true;
          const meta = toolMetaByName.get(ev.name);
          const kind = meta?.toolKind ?? "function";
          if (kind === "function") {
            const outputIndex = output.length;
            const id = newId("fc");
            const wireName = meta?.wireName ?? ev.name;
            const nsField: Record<string, string> = meta?.toolNamespace ? { namespace: meta.toolNamespace } : {};
            output.push({});
            openTool = {
              streamIndex: ev.index,
              outputIndex,
              id,
              callId: ev.id,
              wireName,
              nsField,
              args: "",
            };
            yield sse("response.output_item.added", {
              output_index: outputIndex,
              item: { id, type: "function_call", call_id: ev.id, name: wireName, ...nsField, status: "in_progress", arguments: "" },
            });
          }
        } else if (ev.type === "tool_call_delta") {
          if (openTool && openTool.streamIndex === ev.index && ev.argumentsDelta) {
            openTool.args += ev.argumentsDelta;
            yield sse("response.function_call_arguments.delta", {
              item_id: openTool.id,
              output_index: openTool.outputIndex,
              delta: ev.argumentsDelta,
            });
          }
        } else if (ev.type === "tool_call_end") {
          if (!allowedStreamToolIndices.has(ev.index)) {
            step = await iter.next();
            continue;
          }
          if (openTool && openTool.streamIndex === ev.index) {
            yield* closeOpenTool(openTool.args || ev.call.argumentsJson);
          } else {
            yield* closeOpen();
            yield* closeOpenTool();
            sawToolCalls = true;
            yield* emitSingleCompletedToolCall(ev.call);
          }
        } else if (ev.type === "tool_calls") {
          yield* closeOpen();
          yield* closeOpenTool();
          sawToolCalls = true;
          const calls = disableParallel ? ev.calls.slice(0, 1) : ev.calls;
          for (const tc of calls) {
            yield* emitSingleCompletedToolCall(tc);
          }
        } else if (ev.type === "usage") {
          metrics = ev.metrics;
        } else if (ev.type === "done") {
          finalStopReason = ev.stopReason;
          finalRefusalText = ev.refusalText;
        }
        step = await iter.next();
      }
    } catch (streamErr) {
      if (!emittedCreated) throw streamErr;
      const gwErr = streamErr instanceof GatewayError
        ? streamErr
        : new GatewayError(streamErr instanceof Error ? streamErr.message : String(streamErr), 502, "upstream_error");
      yield* closeOpen();
      if (openTool) {
        // Never emit `function_call_arguments.done` or `output_item.done (status: "completed")`
        // for a truncated/failed tool call; mark it incomplete so clients never execute partial args.
        const cur = openTool;
        openTool = null;
        output[cur.outputIndex] = {
          id: cur.id,
          type: "function_call",
          call_id: cur.callId,
          name: cur.wireName,
          ...cur.nsField,
          status: "incomplete",
          arguments: cur.args,
        };
      }
      const safeFilter =
        isClientSafeFilterErrorEnabled() &&
        (gwErr.code === "content_filter" || gwErr.code === "content_filtered");
      const wireCode = safeFilter ? "content_policy_violation" : gwErr.code;
      const wireMessage = safeFilter ? CLEAN_CLIENT_CONTENT_FILTER_MESSAGE : gwErr.message;
      yield sse("response.failed", {
        response: baseResponse("failed", output, {
          error: { code: wireCode, message: wireMessage },
          incomplete_details: null,
          output_text: fullText,
        }),
      });
      yield sse("error", {
        code: wireCode,
        message: wireMessage,
        param: gwErr.param ?? null,
      });
      return;
    } finally {
      await iter.return?.().catch(() => undefined);
    }
    const truncatedStop = finalStopReason === "content_filter" || finalStopReason === "length";
    yield* closeOpen(truncatedStop ? "incomplete" : "completed");
    if (truncatedStop && openTool) {
      const cur = openTool;
      openTool = null;
      output[cur.outputIndex] = {
        id: cur.id,
        type: "function_call",
        call_id: cur.callId,
        name: cur.wireName,
        ...cur.nsField,
        status: "incomplete",
        arguments: cur.args,
      };
    } else {
      yield* closeOpenTool();
    }

    if (!sawMessage && !sawToolCalls) {
      if (finalStopReason === "content_filter" && finalRefusalText) {
        const index = output.length;
        const id = newId("msg");
        output.push({});
        yield sse("response.output_item.added", {
          output_index: index,
          item: { id, type: "message", status: "in_progress", role: "assistant", content: [] },
        });
        yield sse("response.content_part.added", {
          item_id: id,
          output_index: index,
          content_index: 0,
          part: { type: "refusal", refusal: "" },
        });
        yield sse("response.refusal.delta", {
          item_id: id,
          output_index: index,
          content_index: 0,
          delta: finalRefusalText,
        });
        yield sse("response.refusal.done", {
          item_id: id,
          output_index: index,
          content_index: 0,
          refusal: finalRefusalText,
        });
        const part = { type: "refusal", refusal: finalRefusalText };
        yield sse("response.content_part.done", {
          item_id: id,
          output_index: index,
          content_index: 0,
          part,
        });
        const item = { id, type: "message", status: "incomplete", role: "assistant", content: [part] };
        output[index] = item;
        yield sse("response.output_item.done", { output_index: index, item });
      } else {
        yield* openItem("message");
        yield* closeOpen();
      }
    }

    const totalInput = metrics.inputTokens + metrics.cacheReadTokens + metrics.cacheWriteTokens;
    const incompleteReason =
      finalStopReason === "length"
        ? "max_output_tokens"
        : finalStopReason === "content_filter"
          ? "content_filter"
          : undefined;
    yield sse(incompleteReason ? "response.incomplete" : "response.completed", {
      response: baseResponse(incompleteReason ? "incomplete" : "completed", output, {
        ...(incompleteReason ? { incomplete_details: { reason: incompleteReason } } : {}),
        output_text: fullText,
        usage: {
          input_tokens: totalInput,
          output_tokens: metrics.outputTokens,
          total_tokens: totalInput + metrics.outputTokens,
          input_tokens_details: { cached_tokens: metrics.cacheReadTokens },
          output_tokens_details: { reasoning_tokens: metrics.reasoningTokens ?? 0 }
        }
      })
    });
  },
  formatSseErrorFrame: (err) => {
    const safeFilter =
      isClientSafeFilterErrorEnabled() &&
      (err.code === "content_filter" || err.code === "content_filtered");
    return `event: error\ndata: ${JSON.stringify({
      type: "error",
      code: safeFilter ? "content_policy_violation" : err.code,
      message: safeFilter ? CLEAN_CLIENT_CONTENT_FILTER_MESSAGE : err.message,
      param: err.param ?? null,
      sequence_number: 0,
    })}\n\n`;
  }
};
