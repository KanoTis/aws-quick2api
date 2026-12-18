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
  type ToolChoiceMode,
  type TurnTokenMetrics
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
import { resolveKnownModelId, resolveModelSelection } from "../services/model-catalog.js";
import { appendStructuredTurnBlocks, buildStructuredOutputBridgePrompt, dedupeSupersededMidSystemNotices, officialErrorType, requireModelField, collectTurnEvents, toolRecoverySetsForTurn, estimateImageTokens, isRecord, parseDataUrlOrRemoteImage, type ProtocolAdapter } from "./common.js";

function flattenAnthropicSystem(system: unknown): string | undefined {
  if (typeof system === "string") return system.trim() || undefined;
  if (Array.isArray(system)) {
    const parts = system
      .map((b) => (isRecord(b) && b.type === "text" && typeof b.text === "string" ? b.text.trim() : ""))
      .filter(Boolean);
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }
  return undefined;
}

function parseAnthropicImageBlock(block: Record<string, unknown>): NormalizedImage | null {
  const source = block.source;
  if (!isRecord(source)) {
    throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
  }
  if (source.type === "base64") {
    const clean = typeof source.data === "string" ? source.data.replace(/\s+/g, "") : "";
    if (!clean || Buffer.from(clean, "base64").byteLength === 0) {
      throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
    }
    const mimeType = typeof source.media_type === "string" && source.media_type.trim()
      ? source.media_type.trim().toLowerCase()
      : "image/png";
    return { mimeType, data: clean };
  }
  if (source.type === "url") {
    const urlStr = typeof source.url === "string" ? source.url : "";
    return parseDataUrlOrRemoteImage(urlStr);
  }
  throw new GatewayError("Unsupported or invalid `image` block source.", 400, "invalid_image");
}

/** Block types that are safe to drop: they carry no user-visible input the model must see. */
const IGNORABLE_BLOCK_TYPES = new Set([
  "thinking",
  "redacted_thinking",
  "server_tool_use",
  "web_search_tool_result",
  "web_fetch_tool_result",
  "tool_search_tool_result",
  "code_execution_tool_result",
  "bash_code_execution_tool_result",
  "text_editor_code_execution_tool_result",
  "mcp_tool_use",
  "mcp_tool_result",
  "container_upload",
]);

const PLAIN_TEXT_DOC_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
]);

function isTextDocumentMime(mime: string): boolean {
  const m = mime.trim().toLowerCase().split(";")[0] || "";
  return m.startsWith("text/") || PLAIN_TEXT_DOC_MIMES.has(m);
}

function extForDocMime(mime: string): string {
  const m = mime.trim().toLowerCase().split(";")[0] || "";
  if (m === "application/pdf") return "pdf";
  if (m === "application/json") return "json";
  if (m === "text/markdown") return "md";
  if (m === "text/csv") return "csv";
  if (m === "text/html") return "html";
  if (m.startsWith("text/")) return "txt";
  return "bin";
}

/**
 * Parse an Anthropic `document` block:
 * - `text` / `content` sources become inline `[DOCUMENT]` text;
 * - `base64` / `url` sources become `NormalizedFile` attachments (or inline text when small UTF-8 text/*).
 */
function parseAnthropicDocumentBlock(block: Record<string, unknown>, docIndex: number): { text?: string; file?: NormalizedFile } {
  const src = isRecord(block.source) ? block.source : undefined;
  const rawTitle = typeof block.title === "string" && block.title.trim() ? block.title.trim() : "";
  const titleHeader = rawTitle ? `${rawTitle}\n` : "";
  if (src?.type === "text" && typeof src.data === "string") {
    return { text: `[DOCUMENT]\n${titleHeader}${src.data}` };
  }
  if (src?.type === "content" && Array.isArray(src.content)) {
    const parts = src.content.map((c) => (isRecord(c) && c.type === "text" && typeof c.text === "string" ? c.text : "")).filter(Boolean);
    if (parts.length) return { text: `[DOCUMENT]\n${titleHeader}${parts.join("\n")}` };
  }
  if (src?.type === "base64" && typeof src.data === "string") {
    const mimeType = typeof src.media_type === "string" && src.media_type.trim()
      ? src.media_type.trim().toLowerCase()
      : "application/pdf";
    const cleanB64 = src.data.replace(/\s+/g, "");
    const decodedBuf = cleanB64 ? Buffer.from(cleanB64, "base64") : Buffer.alloc(0);
    if (decodedBuf.byteLength === 0) {
      throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
    }
    if (isTextDocumentMime(mimeType)) {
      const decoded = decodedBuf.toString("utf8");
      return { text: `[DOCUMENT]\n${titleHeader}${decoded}` };
    }
    const ext = extForDocMime(mimeType);
    const filename = rawTitle || `document_${docIndex + 1}.${ext}`;
    return { file: { filename, mimeType, data: cleanB64 } };
  }
  if (src?.type === "url" && typeof src.url === "string") {
    const url = src.url.trim();
    if (!url) {
      throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
    }
    const dataMatch = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/is.exec(url);
    if (dataMatch) {
      const mimeType = (dataMatch[1] || "application/pdf").trim().toLowerCase();
      const cleanB64 = (dataMatch[2] || "").replace(/\s+/g, "");
      const decodedBuf = cleanB64 ? Buffer.from(cleanB64, "base64") : Buffer.alloc(0);
      if (decodedBuf.byteLength === 0) {
        throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
      }
      if (isTextDocumentMime(mimeType)) {
        return { text: `[DOCUMENT]\n${titleHeader}${decodedBuf.toString("utf8")}` };
      }
      return { file: { filename: rawTitle || `document_${docIndex + 1}.${extForDocMime(mimeType)}`, mimeType, data: cleanB64 } };
    }
    if (/^https?:\/\//i.test(url)) {
      const mimeType = typeof src.media_type === "string" && src.media_type.trim()
        ? src.media_type.trim().toLowerCase()
        : "application/pdf";
      const filename = rawTitle || `document_${docIndex + 1}.${extForDocMime(mimeType)}`;
      return { file: { filename, mimeType, url } };
    }
    throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
  }
  throw new GatewayError(
    "Unsupported content block: `document` with this source type is not supported (use `text`, `content`, `base64`, or `url`).",
    400,
    "invalid_request_error"
  );
}

function assertSupportedBlockType(bType: string): void {
  if (!bType || IGNORABLE_BLOCK_TYPES.has(bType)) return;
  throw new GatewayError(
    `Unsupported content block type '${bType}'. This gateway does not support it and refuses to silently ignore it.`,
    400,
    "invalid_request_error"
  );
}

function extractToolReferenceName(block: Record<string, unknown>): string {
  return typeof block.tool_name === "string" && block.tool_name.trim()
    ? block.tool_name.trim()
    : typeof block.name === "string" && block.name.trim()
      ? block.name.trim()
      : "";
}

function flattenToolResultContent(
  content: unknown,
  fileOffset = 0,
): { text: string; images: NormalizedImage[]; files: NormalizedFile[]; toolReferences: string[] } {
  if (typeof content === "string") return { text: content, images: [], files: [], toolReferences: [] };
  if (!Array.isArray(content)) return { text: "", images: [], files: [], toolReferences: [] };
  const texts: string[] = [];
  const images: NormalizedImage[] = [];
  const files: NormalizedFile[] = [];
  const toolReferences: string[] = [];
  for (const b of content) {
    if (typeof b === "string") {
      texts.push(b);
      continue;
    }
    if (!isRecord(b)) continue;
    if (b.type === "text" && typeof b.text === "string") texts.push(b.text);
    else if (b.type === "image") {
      const img = parseAnthropicImageBlock(b);
      if (img) images.push(img);
    } else if (b.type === "document") {
      const parsed = parseAnthropicDocumentBlock(b, fileOffset + files.length);
      if (parsed.text) texts.push(parsed.text);
      if (parsed.file) files.push(parsed.file);
    } else if (b.type === "tool_reference") {
      const refName = extractToolReferenceName(b);
      if (refName) {
        toolReferences.push(refName);
        texts.push(`[TOOL_REFERENCE: ${refName}]`);
      }
    } else assertSupportedBlockType(typeof b.type === "string" ? b.type : "");
  }
  return { text: texts.join("\n"), images, files, toolReferences };
}

export function parseAnthropicTools(rawTools: unknown): {
  customTools: NormalizedTool[];
  nativeSdkTools: Array<"webSearch" | "webFetch">;
} {
  if (!Array.isArray(rawTools)) return { customTools: [], nativeSdkTools: [] };
  const customTools: NormalizedTool[] = [];
  const nativeSet = new Set<"webSearch" | "webFetch">();

  for (const item of rawTools) {
    if (!isRecord(item)) continue;
    const rawType = typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    if (rawType.startsWith("web_search")) {
      nativeSet.add("webSearch");
      nativeSet.add("webFetch");
      continue;
    }
    if (rawType.startsWith("web_fetch")) {
      nativeSet.add("webFetch");
      continue;
    }
    if (
      rawType.startsWith("tool_search_tool") ||
      rawType.startsWith("code_execution") ||
      rawType === "mcp_toolset" ||
      (!isRecord(item.input_schema) &&
        (rawType.startsWith("bash_202") ||
          rawType.startsWith("text_editor_202") ||
          rawType.startsWith("computer_202") ||
          rawType.startsWith("memory_202") ||
          rawType.startsWith("advisor_202")))
    ) {
      continue;
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name) continue;
    customTools.push({
      name,
      ...(typeof item.description === "string" && item.description ? { description: item.description } : {}),
      inputSchema: isRecord(item.input_schema) ? item.input_schema : { type: "object", properties: {} },
      ...(typeof item.defer_loading === "boolean" ? { deferLoading: item.defer_loading } : {}),
    });
  }
  return { customTools, nativeSdkTools: [...nativeSet] };
}

export function parseAnthropicToolChoice(raw: unknown): ToolChoiceMode {
  if (!isRecord(raw)) return "auto";
  const t = raw.type;
  if (t === "none") return "none";
  if (t === "any") return "required";
  if (t === "tool" && typeof raw.name === "string" && raw.name.trim()) {
    return { type: "tool", name: raw.name.trim() };
  }
  return "auto";
}

interface TokenAccState {
  ascii: number;
  nonAscii: number;
  images: number;
}

function accumulateStringChars(str: string, state: TokenAccState): void {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) <= 0x7f) state.ascii += 1;
    else state.nonAscii += 1;
  }
}

function accumulateAnthropicJsonNode(node: unknown, state: TokenAccState, depth: number): void {
  if (depth > 32 || node === null || node === undefined) {
    state.ascii += 4;
    return;
  }
  const t = typeof node;
  if (t === "string") {
    state.ascii += 2; // quotes
    accumulateStringChars(node as string, state);
    return;
  }
  if (t === "number") {
    state.ascii += String(node).length;
    return;
  }
  if (t === "boolean") {
    state.ascii += node ? 4 : 5;
    return;
  }
  if (Array.isArray(node)) {
    state.ascii += 2; // []
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      if (isRecord(item) && (item.type === "thinking" || item.type === "redacted_thinking")) {
        continue;
      }
      if (i > 0) state.ascii += 1;
      accumulateAnthropicJsonNode(item, state, depth + 1);
    }
    return;
  }
  if (t === "object") {
    const rec = node as Record<string, unknown>;
    if (rec.type === "thinking" || rec.type === "redacted_thinking") {
      return;
    }
    if (rec.type === "image") {
      state.images += 1;
      state.ascii += 16; // `{"type":"image"}`
      return;
    }
    if (rec.type === "document" && isRecord(rec.source) && rec.source.type === "base64") {
      state.images += 1;
      state.ascii += 20; // `{"type":"document"}`
      if (typeof rec.title === "string") {
        state.ascii += 10;
        accumulateStringChars(rec.title, state);
      }
      return;
    }
    state.ascii += 2; // {}
    let first = true;
    for (const key in rec) {
      if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
      const val = rec[key];
      if (val === undefined) continue;
      if (isRecord(val) && (val.type === "thinking" || val.type === "redacted_thinking")) continue;
      if (!first) state.ascii += 1;
      first = false;
      state.ascii += 3; // "":
      accumulateStringChars(key, state);
      accumulateAnthropicJsonNode(val, state, depth + 1);
    }
  }
}

export function estimateAnthropicTokens(body: unknown): number {
  if (!isRecord(body)) return 1;
  // Zero-allocation recursive AST token counter (replaces `JSON.stringify(..., replacer)` which
  // forced V8 off its fast-path and allocated 300KB-450KB temporary strings on every turn).
  // Still skips thinking blocks, counts image/base64-document blocks as image tokens, and matches
  // `estimatePromptTokens`'s bilingual CJK/ASCII formula (`ascii / 3.8 + nonAscii / 1.5`).
  const state: TokenAccState = { ascii: 36, nonAscii: 0, images: 0 };
  if (body.system !== undefined) accumulateAnthropicJsonNode(body.system, state, 0);
  if (body.messages !== undefined) accumulateAnthropicJsonNode(body.messages, state, 0);
  if (body.tools !== undefined) accumulateAnthropicJsonNode(body.tools, state, 0);
  const textTokens = Math.ceil(state.ascii / 3.8 + state.nonAscii / 1.5);
  return Math.max(1, textTokens) + estimateImageTokens(state.images);
}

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

interface AnthropicTurnLine extends HashableDialogItem {
  formattedLine: string;
}

export function parseAnthropicMessagesRequest(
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
  if (body.max_tokens === undefined || body.max_tokens === null) {
    throw new GatewayError("`max_tokens` is required.", 400, "invalid_request_error", "max_tokens");
  }
  if (typeof body.max_tokens !== "number" || !Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 1_000_000) {
    throw new GatewayError("`max_tokens` must be an integer between 1 and 1000000.", 400, "invalid_request_error", "max_tokens");
  }
  const structuredOutputPrompt = isRecord(body.output_config)
    ? buildStructuredOutputBridgePrompt(body.output_config.format, "output_config.format")
    : null;
  const stopSequences = parseStopSequences(body.stop_sequences, "stop_sequences", { allowSingleString: false });

  const requestedModel = requireModelField(body);
  const rawSystemPrompt = flattenAnthropicSystem(body.system);
  const leadingSystemParts: string[] = rawSystemPrompt ? [rawSystemPrompt] : [];
  const midConversationSystemParts: string[] = [];
  const initialMidSystemParts: string[] = [];
  const perTurnSystemParts: string[] = [];
  let sawNonSystemTurn = false;
  let sawAssistantTurn = false;
  const { customTools: tools, nativeSdkTools } = parseAnthropicTools(body.tools);
  const takenToolLowerNames = new Set(tools.map((t) => t.name.trim().toLowerCase()));
  const referencedToolLowerNames = new Set<string>();
  const toolChoice = parseAnthropicToolChoice(body.tool_choice);

  const items: AnthropicTurnLine[] = [];
  const collectStructuredHistory = tools.length > 0 && toolChoice !== "none";
  const structuredHistory: StructuredHistoryTurn[] = [];
  const allImages: NormalizedImage[] = [];
  const allFiles: NormalizedFile[] = [];
  let trailingToolResults: NormalizedToolResult[] = [];
  let trailingUserText: string | undefined;
  let trailingImages: NormalizedImage[] = [];

  const messages = body.messages;
  const lastNonSystemIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (isRecord(m) && m.role !== "system") return i;
    }
    return messages.length - 1;
  })();

  messages.forEach((rawMsg, msgIndex) => {
    if (!isRecord(rawMsg)) return;
    // Claude Code 2.1.x (`per-turn-control` / `mid-conversation-tool-changes`) sends
    // `{"role": "system", "content": [...]}` turns inside `messages[]` (e.g. `# Environment`,
    // deferred tools, available agents/skills). Route them into `systemPrompt` instead of
    // coercing them into `[USER]:` after the user's real request.
    if (rawMsg.role === "system") {
      const blockParts: string[] = [];
      if (typeof rawMsg.content === "string") {
        if (rawMsg.content.trim()) blockParts.push(rawMsg.content.trim());
      } else if (Array.isArray(rawMsg.content)) {
        for (const block of rawMsg.content) {
          if (typeof block === "string") {
            if (block.trim()) blockParts.push(block.trim());
          } else if (isRecord(block)) {
            if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
              blockParts.push(block.text.trim());
            } else if (block.type === "compaction" && typeof block.content === "string" && block.content.trim()) {
              const compacted = block.content.trim();
              blockParts.push(
                /^\[Compacted\s+Context/i.test(compacted)
                  ? compacted
                  : `[Compacted Context Summary]\n${compacted}`,
              );
            }
          }
        }
      }
      for (const extractedSys of blockParts) {
        midConversationSystemParts.push(extractedSys);
        if (!sawNonSystemTurn) {
          leadingSystemParts.push(extractedSys);
        } else if (!sawAssistantTurn) {
          initialMidSystemParts.push(extractedSys);
        } else {
          perTurnSystemParts.push(extractedSys);
        }
      }
      return;
    }
    sawNonSystemTurn = true;
    const role: "user" | "assistant" = rawMsg.role === "assistant" ? "assistant" : "user";
    if (role === "assistant") {
      sawAssistantTurn = true;
      perTurnSystemParts.length = 0;
    }
    const isLastMessage = msgIndex === lastNonSystemIndex;

    if (typeof rawMsg.content === "string") {
      if (collectStructuredHistory && rawMsg.content) {
        appendStructuredTurnBlocks(structuredHistory, role, [{ type: "text", text: rawMsg.content }]);
      }
      items.push({
        role,
        text: rawMsg.content,
        images: [],
        hasTools: false,
        formattedLine: `[${role.toUpperCase()}]:\n${rawMsg.content || "[empty]"}`
      });
      return;
    }

    if (!Array.isArray(rawMsg.content)) return;

    const textChunks: string[] = [];
    const msgImages: NormalizedImage[] = [];
    const msgFiles: NormalizedFile[] = [];
    const toolUseLines: string[] = [];
    const toolCallRefs: Array<{ id: string; name: string }> = [];
    const toolResultLines: string[] = [];
    const msgToolResults: NormalizedToolResult[] = [];
    const toolImagesByUseId = new Map<string, NormalizedImage[]>();
    const turnStructuredBlocks: StructuredHistoryBlock[] = [];

    for (const block of rawMsg.content) {
      if (!isRecord(block)) continue;
      const bType = typeof block.type === "string" ? block.type : "";

      if (bType === "text" && typeof block.text === "string") {
        textChunks.push(block.text);
        if (collectStructuredHistory && block.text) {
          turnStructuredBlocks.push({ type: "text", text: block.text });
        }
      } else if (bType === "image") {
        const img = parseAnthropicImageBlock(block);
        if (img) {
          msgImages.push(img);
          allImages.push(img);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "image" });
          }
        }
      } else if (bType === "tool_use") {
        const id = typeof block.id === "string" ? block.id : "";
        const name = typeof block.name === "string" ? block.name : "";
        if (id || name) toolCallRefs.push({ id, name });
        toolUseLines.push(formatHistoryToolCall(name, block.input ?? {}, id, takenToolLowerNames));
        if (collectStructuredHistory && id && name) {
          turnStructuredBlocks.push({
            type: "tool_use",
            id,
            name,
            input: isRecord(block.input) ? block.input : {},
          });
        }
      } else if (bType === "tool_result") {
        const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id.trim() : "";
        const isError = block.is_error === true;
        const { text, images, files, toolReferences } = flattenToolResultContent(block.content, allFiles.length);
        for (const refName of toolReferences) {
          referencedToolLowerNames.add(refName.toLowerCase());
        }
        msgImages.push(...images);
        allImages.push(...images);
        msgFiles.push(...files);
        allFiles.push(...files);
        toolImagesByUseId.set(toolUseId, images);
        const toolFallback =
          images.length > 0
            ? `[Image attached (${images.length})]`
            : files.length > 0
              ? `[File attached: ${files.map((f) => f.filename).join(", ")}]`
              : "[empty]";
        toolResultLines.push(`[TOOL_RESULT id=${toolUseId}${isError ? " error=true" : ""}]:\n${text || toolFallback}\n[/TOOL_RESULT]`);
        if (toolUseId) {
          msgToolResults.push({ toolCallId: toolUseId, content: text, isError, ...(images.length ? { images } : {}) });
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({
              type: "tool_result",
              toolUseId,
              content: text,
              ...(isError ? { isError: true } : {}),
              ...(images.length > 0 ? { hasImages: true } : {}),
            });
          }
        }
      } else if (bType === "document") {
        const parsed = parseAnthropicDocumentBlock(block, allFiles.length);
        if (parsed.text) {
          textChunks.push(parsed.text);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "text", text: parsed.text });
          }
        }
        if (parsed.file) {
          msgFiles.push(parsed.file);
          allFiles.push(parsed.file);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "text", text: `[File: ${parsed.file.filename}]` });
          }
        }
      } else if (bType === "tool_reference") {
        const refName = extractToolReferenceName(block);
        if (refName) {
          referencedToolLowerNames.add(refName.toLowerCase());
          const refText = `[TOOL_REFERENCE: ${refName}]`;
          textChunks.push(refText);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "text", text: refText });
          }
        }
      } else if (bType === "compaction") {
        if (typeof block.content === "string" && block.content.trim()) {
          const compactTxt = block.content.trim();
          textChunks.push(compactTxt);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "text", text: compactTxt });
          }
        }
      } else if (bType === "search_result") {
        const title = typeof block.title === "string" && block.title.trim() ? block.title.trim() : "";
        const srParts: string[] = [];
        if (Array.isArray(block.content)) {
          for (const sub of block.content) {
            if (isRecord(sub) && sub.type === "text" && typeof sub.text === "string" && sub.text.trim()) {
              srParts.push(sub.text.trim());
            }
          }
        }
        const srBody = srParts.join("\n");
        if (title || srBody) {
          const srText = `[SEARCH_RESULT${title ? ` title="${title}"` : ""}]:\n${srBody}`;
          textChunks.push(srText);
          if (collectStructuredHistory) {
            turnStructuredBlocks.push({ type: "text", text: srText });
          }
        }
      } else {
        assertSupportedBlockType(bType);
      }
    }

    if (collectStructuredHistory && turnStructuredBlocks.length > 0) {
      appendStructuredTurnBlocks(structuredHistory, role, turnStructuredBlocks);
    }

    const joinedText = textChunks.join("\n");
    const hasTools = toolUseLines.length > 0 || toolResultLines.length > 0;
    const formattedParts: string[] = [...toolResultLines];
    if (joinedText || (!hasTools && (msgImages.length > 0 || msgFiles.length > 0))) {
      const placeholder = msgImages.length > 0 ? "[Image]" : `[File: ${msgFiles.map((f) => f.filename).join(", ")}]`;
      formattedParts.push(`[${role.toUpperCase()}]:\n${joinedText || placeholder}`);
    }
    if (toolUseLines.length > 0) {
      const assistantBlock = joinedText
        ? `[ASSISTANT]:\n${joinedText}\n${toolUseLines.join("\n")}`
        : `[ASSISTANT]:\n${toolUseLines.join("\n")}`;
      if (joinedText) {
        formattedParts.pop();
      }
      formattedParts.push(assistantBlock);
    }

    if (formattedParts.length > 0) {
      items.push({
        role,
        text: joinedText,
        images: msgImages,
        ...(msgFiles.length > 0 ? { files: msgFiles } : {}),
        hasTools,
        ...(toolCallRefs.length > 0 ? { toolCalls: toolCallRefs } : {}),
        formattedLine: formattedParts.join("\n\n")
      });
    }

    if (isLastMessage && role === "user" && msgToolResults.length > 0) {
      trailingToolResults = msgToolResults;
      if (joinedText.trim()) trailingUserText = joinedText.trim();
      const toolImgSet = new Set([...toolImagesByUseId.values()].flat());
      trailingImages = msgImages.filter((im) => !toolImgSet.has(im));
    }
  });

  // Claude Code / Desktop ToolSearch returns `{ type: "tool_reference", tool_name }` in `tool_result`
  // while leaving `defer_loading: true` on `body.tools`. Promote every referenced tool to active
  // (`deferLoading = false`) so Tier 8b retains its typed parameter schema instead of dropping/stripping it.
  if (referencedToolLowerNames.size > 0 && tools.length > 0) {
    for (const t of tools) {
      if (t.deferLoading === true && referencedToolLowerNames.has(t.name.trim().toLowerCase())) {
        t.deferLoading = false;
      }
    }
  }

  const rawCombinedSystemParts = [rawSystemPrompt, ...midConversationSystemParts].filter((s): s is string => Boolean(s));
  const combinedSystemParts = [
    ...leadingSystemParts,
    ...dedupeSupersededMidSystemNotices(rawCombinedSystemParts.slice(leadingSystemParts.length)),
  ];
  const systemPrompt = combinedSystemParts.length > 0 ? combinedSystemParts.join("\n\n") : undefined;
  const systemPromptStable = leadingSystemParts.join("\n\n");
  const dedupedInitialMidParts = dedupeSupersededMidSystemNotices(initialMidSystemParts);
  const systemPromptInitialMid = dedupedInitialMidParts.length > 0 ? dedupedInitialMidParts.join("\n\n") : undefined;
  const dedupedPerTurnSystemParts = dedupeSupersededMidSystemNotices(perTurnSystemParts);
  const systemPromptPerTurn = dedupedPerTurnSystemParts.length > 0 ? dedupedPerTurnSystemParts.join("\n\n") : undefined;

  const lastItem = items[items.length - 1];
  const hasAssistantPrefill = Boolean(
    lastItem && lastItem.role === "assistant" && !lastItem.hasTools && lastItem.text.trim().length > 0
  );

  const baseTranscriptText = items.length === 1 && items[0].role === "user" && !items[0].hasTools
    ? (items[0].text || (items[0].images.length ? "[Image]" : allFiles.length ? `[File: ${allFiles.map((f) => f.filename).join(", ")}]` : ""))
    : items.map((it) => it.formattedLine).join("\n\n");

  const fullTranscriptText = hasAssistantPrefill
    ? `${baseTranscriptText}\n\n[CONTINUE_ASSISTANT_PREFILL]: Continue seamlessly immediately after the exact assistant prefix above without repeating the prefix or adding preamble.`
    : baseTranscriptText;

  const toolSig = buildToolNamesSignature(toolChoice === "none" ? [] : tools);
  const prefixHashes = computeDialogPrefixHashes({
    systemPrompt: systemPrompt || "",
    toolNamesSignature: toolSig,
    items
  });

  const affinitySystemPrompt = [systemPromptStable, systemPromptInitialMid].filter(Boolean).join("\n\n");
  const conversationKey = deriveConversationAffinityKey({
    headers,
    rawBody: body,
    systemPrompt: sawNonSystemTurn ? affinitySystemPrompt : (affinitySystemPrompt || systemPrompt),
    firstUserText: extractFirstUserTurnText(items)
  });

  const estimatedInputTokens = estimateAnthropicTokens(body);
  const messageCount = Array.isArray(body.messages) ? body.messages.length : 0;
  const slimRawBody = buildSlimRawBody(body);

  return {
    requestedModel,
    rawBody: slimRawBody,
    messageCount,
    ...(conversationKey ? { conversationKey } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    systemPromptStable,
    ...(systemPromptInitialMid ? { systemPromptInitialMid } : {}),
    ...(systemPromptPerTurn ? { systemPromptPerTurn } : {}),
    ...(structuredOutputPrompt ? { structuredOutputPrompt } : {}),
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
    hasToolResults: items.some((it) => it.hasTools) || trailingToolResults.length > 0,
    stream: body.stream === true,
    ...(stopSequences ? { stopSequences } : {}),
    estimatedInputTokens,
    signal
  };
}

export function formatAnthropicError(err: GatewayError): Record<string, unknown> {
  const isFilterErr = err.code === "content_filter" || err.code === "content_filtered";
  const clientSafe = isFilterErr && isClientSafeFilterErrorEnabled();
  return {
    type: "error",
    error: {
      type: officialErrorType(err, "anthropic"),
      code: err.code,
      message: clientSafe ? CLEAN_CLIENT_CONTENT_FILTER_MESSAGE : err.message,
      ...(err.param ? { param: err.param } : {})
    }
  };
}

const ANTHROPIC_USAGE_WATERMARKS = new Map<
  string,
  { lastEstimated: number; highWaterPrompt: number; updatedAt: number }
>();
const MAX_USAGE_WATERMARK_ENTRIES = 512;
const USAGE_WATERMARK_TTL_MS = 60 * 60 * 1000;

function watermarkKeyForTurn(turn: ParsedProtocolTurn): string | undefined {
  const convKey = turn.conversationKey?.trim();
  if (!convKey) return undefined;
  const scope = turn.scope?.trim() || "";
  const canonicalModel = resolveKnownModelId(turn.requestedModel) ?? turn.requestedModel.trim().toLowerCase();
  return `${scope}|${convKey}|${canonicalModel}`;
}

function peekAnthropicStartInputTokens(turn: ParsedProtocolTurn): number {
  const estimated = Math.max(1, Math.floor(turn.estimatedInputTokens || 0));
  const convKey = watermarkKeyForTurn(turn);
  if (!convKey) return estimated;
  const prev = ANTHROPIC_USAGE_WATERMARKS.get(convKey);
  if (!prev || Date.now() - prev.updatedAt > USAGE_WATERMARK_TTL_MS) return estimated;
  if (estimated < prev.lastEstimated * 0.85) return estimated;
  return Math.max(estimated, prev.highWaterPrompt + Math.max(0, estimated - prev.lastEstimated));
}

/**
 * Stabilizes Anthropic prompt usage reporting so Claude Code's context-window meter never shrinks
 * mid-session due to out-of-band `.txt` attachment uploads or warm->cold failover dips, while
 * immediately resetting when the client explicitly compacts (`/compact` drops estimated tokens >15%).
 */
export function stabilizeAnthropicUsage(
  metrics: TurnTokenMetrics,
  turn: ParsedProtocolTurn,
): {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
} {
  const rawInput = Math.max(0, Math.floor(metrics.inputTokens || 0));
  const cacheRead = Math.max(0, Math.floor(metrics.cacheReadTokens || 0));
  const cacheWrite = Math.max(0, Math.floor(metrics.cacheWriteTokens || 0));
  const outputTokens = Math.max(1, Math.floor(metrics.outputTokens || 0));
  const estimated = Math.max(1, Math.floor(turn.estimatedInputTokens || 0));
  const upstreamTotal = rawInput + cacheRead + cacheWrite;

  let floorTotal = estimated;
  const convKey = watermarkKeyForTurn(turn);
  const now = Date.now();
  if (convKey) {
    const prev = ANTHROPIC_USAGE_WATERMARKS.get(convKey);
    if (prev && now - prev.updatedAt <= USAGE_WATERMARK_TTL_MS) {
      const clientCompacted = estimated < prev.lastEstimated * 0.85;
      if (!clientCompacted) {
        const deltaGrowth = Math.max(0, estimated - prev.lastEstimated);
        floorTotal = Math.max(floorTotal, prev.highWaterPrompt + deltaGrowth);
      }
    }
  }

  const effectiveTotal = Math.max(upstreamTotal, floorTotal);
  const effectiveInput =
    effectiveTotal > upstreamTotal ? rawInput + (effectiveTotal - upstreamTotal) : rawInput;

  if (convKey) {
    if (ANTHROPIC_USAGE_WATERMARKS.has(convKey)) {
      ANTHROPIC_USAGE_WATERMARKS.delete(convKey);
    }
    while (ANTHROPIC_USAGE_WATERMARKS.size >= MAX_USAGE_WATERMARK_ENTRIES) {
      const oldest = ANTHROPIC_USAGE_WATERMARKS.keys().next().value;
      if (!oldest) break;
      ANTHROPIC_USAGE_WATERMARKS.delete(oldest);
    }
    ANTHROPIC_USAGE_WATERMARKS.set(convKey, {
      lastEstimated: estimated,
      highWaterPrompt: effectiveTotal,
      updatedAt: now,
    });
  }

  return {
    input_tokens: effectiveInput,
    output_tokens: outputTokens,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
  };
}

function resolveAnthropicThinkingPolicy(
  turn: ParsedProtocolTurn,
): "allow_all" | "header_only" | "drop_all" {
  const rawBody = turn.rawBody;
  if (rawBody) {
    if (rawBody.thinking === false) return "drop_all";
    if (isRecord(rawBody.thinking)) {
      const t = typeof rawBody.thinking.type === "string" ? rawBody.thinking.type.trim().toLowerCase() : "";
      if (t === "disabled" || t === "off" || t === "none") return "drop_all";
      if (rawBody.thinking.enabled === false) return "drop_all";
      if (typeof rawBody.thinking.budget_tokens === "number" && rawBody.thinking.budget_tokens <= 0) {
        return "drop_all";
      }
    }
  }
  try {
    const { selection } = resolveModelSelection(turn.requestedModel, rawBody || {});
    if (selection.thinkingEffort && selection.thinkingEffort !== "off") {
      return "allow_all";
    }
  } catch {
    return "header_only";
  }
  return "header_only";
}

function filterAnthropicThinkingChunk(
  chunk: string,
  policy: "allow_all" | "header_only" | "drop_all",
): string {
  if (!chunk || policy === "drop_all") return "";
  if (policy === "allow_all") return chunk;
  // `header_only`: non-`-think` model without explicit thinking enabled — keep ONLY `[AWS Quick] ...`
  // routed header lines (when `SHOW_ROUTED_MODEL_IN_THINKING=always`) and filter spontaneous adaptive `thinking_delta`.
  const headerLines = chunk
    .split("\n")
    .filter((line) => line.startsWith("[AWS Quick] "));
  return headerLines.length > 0 ? `${headerLines.join("\n")}\n` : "";
}

export const anthropicMessagesAdapter: ProtocolAdapter = {
  errorFormat: "anthropic",
  parse: (body, headers, signal) => parseAnthropicMessagesRequest(body, headers, signal),
  async collectJson(events, turn) {
    const id = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
    const thinkingPolicy = resolveAnthropicThinkingPolicy(turn);
    const { thinking: rawThinking, text, toolCalls, stopReason: rawStop, stopSequence, refusalText, metrics } = await collectTurnEvents(
      events,
      toolRecoverySetsForTurn(turn),
    );
    const thinking = filterAnthropicThinkingChunk(rawThinking, thinkingPolicy);
    const stopReason =
      rawStop === "tool_calls"
        ? "tool_use"
        : rawStop === "length"
          ? "max_tokens"
          : rawStop === "stop_sequence"
            ? "stop_sequence"
            : rawStop === "content_filter"
              ? "refusal"
              : "end_turn";

    const content: Array<Record<string, unknown>> = [];
    if (thinking) {
      content.push({ type: "thinking", thinking, signature: "aws-quick-thinking" });
    }
    if (text || toolCalls.length === 0) {
      const effectiveText = !text && rawStop === "content_filter" && refusalText ? refusalText : text;
      content.push({ type: "text", text: effectiveText });
    }
    for (const tc of toolCalls) {
      content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.argsObject });
    }

    return {
      id,
      type: "message",
      role: "assistant",
      model: turn.requestedModel,
      content,
      stop_reason: stopReason,
      stop_sequence: stopReason === "stop_sequence" ? (stopSequence ?? null) : null,
      usage: stabilizeAnthropicUsage(metrics, turn),
    };
  },
  async *streamSse(events, turn) {
    const id = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
    const sse = (event: string, data: Record<string, unknown>) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

    // Pull the first upstream event BEFORE yielding `message_start` so pre-stream
    // 401/403/429/502 errors surface as real HTTP statuses instead of HTTP 200 SSE.
    const iter = events[Symbol.asyncIterator]();

    let blockIndex = -1;
    let openBlockKind: "thinking" | "text" | "tool_use" | null = null;
    let openToolStreamIndex: number | null = null;
    const rawTcForStream = isRecord(turn.rawBody?.tool_choice) ? turn.rawBody.tool_choice : undefined;
    const disableParallelStream = rawTcForStream?.disable_parallel_tool_use === true;
    const allowedStreamToolIndices = new Set<number>();
    let metrics: TurnTokenMetrics = {
      inputTokens: turn.estimatedInputTokens,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0
    };
    let emittedAnyBlock = false;
    let hasEmittedTextOrTool = false;
    const thinkingPolicy = resolveAnthropicThinkingPolicy(turn);

    const closeOpenBlock = function* (): Generator<string> {
      if (openBlockKind === "thinking") {
        yield sse("content_block_delta", {
          type: "content_block_delta",
          index: blockIndex,
          delta: { type: "signature_delta", signature: "aws-quick-thinking" }
        });
      }
      if (openBlockKind !== null) {
        yield sse("content_block_stop", { type: "content_block_stop", index: blockIndex });
        openBlockKind = null;
        openToolStreamIndex = null;
      }
    };

    try {
      let step = await iter.next();
      // Skip filtered-out empty thinking events before emitting `message_start` so we do not
      // prematurely commit HTTP 200 if the upstream stream subsequently retries or fails cleanly.
      while (
        !step.done &&
        step.value.type === "thinking" &&
        !filterAnthropicThinkingChunk(step.value.text, thinkingPolicy)
      ) {
        step = await iter.next();
      }

      yield sse("message_start", {
        type: "message_start",
        message: {
          id,
          type: "message",
          role: "assistant",
          model: turn.requestedModel,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: peekAnthropicStartInputTokens(turn),
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0
          }
        }
      });

      let emittedDone = false;
      let emittedToolUse = false;
      while (!step.done) {
        const ev = step.value;
        if (ev.type === "thinking") {
          // Anthropic Messages spec strictly requires `thinking` blocks before `text`/`tool_use`,
          // forbids `thinking` when `thinking: { type: "disabled" }`, and forbids unsolicited adaptive
          // `thinking_delta` on non-`-think` models where the caller never enabled thinking.
          const filteredThinking = hasEmittedTextOrTool
            ? ""
            : filterAnthropicThinkingChunk(ev.text, thinkingPolicy);
          if (!filteredThinking) {
            step = await iter.next();
            continue;
          }
          if (openBlockKind !== "thinking") {
            yield* closeOpenBlock();
            blockIndex += 1;
            openBlockKind = "thinking";
            emittedAnyBlock = true;
            yield sse("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "thinking", thinking: "", signature: "" }
            });
          }
          yield sse("content_block_delta", {
            type: "content_block_delta",
            index: blockIndex,
            delta: { type: "thinking_delta", thinking: filteredThinking }
          });
        } else if (ev.type === "text") {
          hasEmittedTextOrTool = true;
          if (openBlockKind !== "text") {
            yield* closeOpenBlock();
            blockIndex += 1;
            openBlockKind = "text";
            emittedAnyBlock = true;
            yield sse("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "text", text: "" }
            });
          }
          yield sse("content_block_delta", {
            type: "content_block_delta",
            index: blockIndex,
            delta: { type: "text_delta", text: ev.text }
          });
        } else if (ev.type === "tool_call_start") {
          if (disableParallelStream && allowedStreamToolIndices.size >= 1) {
            step = await iter.next();
            continue;
          }
          allowedStreamToolIndices.add(ev.index);
          hasEmittedTextOrTool = true;
          yield* closeOpenBlock();
          blockIndex += 1;
          openBlockKind = "tool_use";
          openToolStreamIndex = ev.index;
          emittedAnyBlock = true;
          emittedToolUse = true;
          yield sse("content_block_start", {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "tool_use", id: ev.id, name: ev.name, input: {} }
          });
        } else if (ev.type === "tool_call_delta") {
          if (openBlockKind === "tool_use" && openToolStreamIndex === ev.index && ev.argumentsDelta) {
            yield sse("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "input_json_delta", partial_json: ev.argumentsDelta }
            });
          }
        } else if (ev.type === "tool_call_end") {
          if (openBlockKind === "tool_use" && openToolStreamIndex === ev.index) {
            yield* closeOpenBlock();
          }
        } else if (ev.type === "tool_calls") {
          hasEmittedTextOrTool = true;
          yield* closeOpenBlock();
          const rawTc = isRecord(turn.rawBody?.tool_choice) ? turn.rawBody.tool_choice : undefined;
          const disableParallel = rawTc?.disable_parallel_tool_use === true;
          const calls = disableParallel ? ev.calls.slice(0, 1) : ev.calls;
          for (const tc of calls) {
            blockIndex += 1;
            emittedAnyBlock = true;
            emittedToolUse = true;
            yield sse("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "tool_use", id: tc.id, name: tc.name, input: {} }
            });
            yield sse("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "input_json_delta", partial_json: tc.argumentsJson }
            });
            yield sse("content_block_stop", { type: "content_block_stop", index: blockIndex });
          }
        } else if (ev.type === "usage") {
          metrics = ev.metrics;
        } else if (ev.type === "done") {
          emittedDone = true;
          yield* closeOpenBlock();
          if (ev.stopReason === "content_filter" && !hasEmittedTextOrTool && ev.refusalText) {
            blockIndex += 1;
            emittedAnyBlock = true;
            hasEmittedTextOrTool = true;
            yield sse("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "text", text: "" }
            });
            yield sse("content_block_delta", {
              type: "content_block_delta",
              index: blockIndex,
              delta: { type: "text_delta", text: ev.refusalText }
            });
            yield sse("content_block_stop", { type: "content_block_stop", index: blockIndex });
          } else if (!emittedAnyBlock) {
            blockIndex += 1;
            yield sse("content_block_start", {
              type: "content_block_start",
              index: blockIndex,
              content_block: { type: "text", text: "" }
            });
            yield sse("content_block_stop", { type: "content_block_stop", index: blockIndex });
          }
          const stopReason = ev.stopReason === "tool_calls"
            ? "tool_use"
            : ev.stopReason === "length"
              ? "max_tokens"
              : ev.stopReason === "stop_sequence"
                ? "stop_sequence"
                : ev.stopReason === "content_filter"
                  ? "refusal"
                  : "end_turn";
          yield sse("message_delta", {
            type: "message_delta",
            delta: {
              stop_reason: stopReason,
              stop_sequence: stopReason === "stop_sequence" ? (ev.stopSequence ?? null) : null,
            },
            usage: stabilizeAnthropicUsage(metrics, turn),
          });
          yield sse("message_stop", { type: "message_stop" });
        }
        step = await iter.next();
      }
      if (!emittedDone) {
        yield* closeOpenBlock();
        if (!emittedAnyBlock) {
          blockIndex += 1;
          yield sse("content_block_start", {
            type: "content_block_start",
            index: blockIndex,
            content_block: { type: "text", text: "" }
          });
          yield sse("content_block_stop", { type: "content_block_stop", index: blockIndex });
        }
        yield sse("message_delta", {
          type: "message_delta",
          delta: { stop_reason: emittedToolUse ? "tool_use" : "end_turn", stop_sequence: null },
          usage: stabilizeAnthropicUsage(metrics, turn),
        });
        yield sse("message_stop", { type: "message_stop" });
      }
    } finally {
      await iter.return?.().catch(() => undefined);
    }
  },
  formatSseErrorFrame: (err) => `event: error\ndata: ${JSON.stringify(formatAnthropicError(err))}\n\n`
};
