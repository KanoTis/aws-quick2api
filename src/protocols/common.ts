import { parseToolCallsFromText } from "../core/tool-bridge.js";
import { GatewayError } from "../core/types.js";
import type {
  GatewayStreamEvent,
  NormalizedImage,
  NormalizedToolCall,
  ParsedProtocolTurn,
  StructuredHistoryBlock,
  StructuredHistoryTurn,
  TurnTokenMetrics
} from "../core/types.js";

export interface CollectedTurnResult {
  thinking: string;
  text: string;
  toolCalls: NormalizedToolCall[];
  stopReason: "stop" | "tool_calls" | "length" | "stop_sequence" | "content_filter";
  stopSequence?: string;
  refusalText?: string;
  metrics: TurnTokenMetrics;
}

/**
 * Deduplicates superseded volatile mid-conversation `role: "system"` / `"developer"` status notices
 * (such as `<total_tokens>`, `# Environment update`, `<environment_details>`, and `TodoWrite` nudges)
 * across 50-180+ turn coding sessions while preserving ALL `<task-notification>` subagent outputs,
 * `compaction` summaries, and standing instructions verbatim.
 */
export function dedupeSupersededMidSystemNotices(parts: readonly string[]): string[] {
  if (parts.length <= 1) return [...parts];
  const STANDING_DIRECTIVE_RE =
    /\b(?:must|never|always|do\s+not|strictly|forbidden|rule|policy|guideline|convention|require[ds]?|deploy|secret|security|architecture|respond\s+in|reply\s+in)\b|必须|严禁|禁止|规则|规范|始终|请使用/i;
  const ENV_META_LINE_RE =
    /^(?:[-*]\s+)?(?:cwd|pwd|working\s+directory|primary\s+working\s+directory|root|workspace|repo(?:sitory)?|branch|git\s+branch|git\s+status|commit|os|os\s+version|platform|shell|date|today(?:'s)?\s+date|time|timezone|node|python|active\s+file|current\s+file|open\s+files?|cursor(?:\s+line)?|selection|editor|ide|model|session|user|home|path|env(?:ironment)?)\s*:/i;

  const stripOuterSystemReminder = (trimmed: string): string => {
    const low = trimmed.toLowerCase();
    if (
      (low.startsWith("<system-reminder>") || low.startsWith("<system_reminder>")) &&
      (low.endsWith("</system-reminder>") || low.endsWith("</system_reminder>")) &&
      trimmed.length >= 35
    ) {
      return trimmed.slice(17, trimmed.length - 18).trim();
    }
    return trimmed;
  };

  const isPureTokenBudgetNotice = (trimmed: string): boolean => {
    if (trimmed.length > 600 || STANDING_DIRECTIVE_RE.test(trimmed)) return false;
    // Strip optional outer `<system-reminder>` wrapper in O(N) without backtracking regexes.
    const unwrapped = stripOuterSystemReminder(trimmed);
    if (!unwrapped) return false;
    if (/^<(total_tokens|budget:token_budget)\b[^>]*>[\s\S]*<\/\1>$/i.test(unwrapped)) {
      return true;
    }
    if (unwrapped.includes("\n\n")) return false;
    const lines = unwrapped
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0 || lines.length > 3) return false;
    return lines.every(
      (line) =>
        /^<(total_tokens|budget:token_budget)\b[^>]*>[\s\S]*<\/\1>$/i.test(line) ||
        /^(?:token\s+usage\s*:\s*[\d,]+\s*\/\s*[\d,]+|(?:total\s+)?tokens?\s*(?:used|left|remaining|budget)\b|token[s_\s-]*budget\b|budget\s*:|you\s+have\s+[\d,]+\s+tokens?\s+(?:left|remaining)|[\d,]+(?:\s*\/\s*[\d,]+)?\s*(?:tokens?\s*)?(?:used|left|remaining)\b)/i.test(
          line,
        ),
    );
  };

  const classifyPureEnvironmentNotice = (trimmed: string): string | null => {
    if (trimmed.length > 2_400 || STANDING_DIRECTIVE_RE.test(trimmed)) return null;
    const xmlEnvMatch = /^<(environment_details|environment_context|workspace_context|ide_context)\b[^>]*>[\s\S]*<\/\1>$/i.exec(
      trimmed,
    );
    if (xmlEnvMatch) {
      return `volatile:${xmlEnvMatch[1]!.toLowerCase()}`;
    }
    if (!/^#+\s*environment\s+update\b/i.test(trimmed)) return null;
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    // Reject mixed blocks containing additional markdown headings or arbitrary prose paragraphs.
    for (let li = 1; li < lines.length; li += 1) {
      const line = lines[li]!;
      if (/^#+\s+/.test(line)) return null;
      if (
        !ENV_META_LINE_RE.test(line) &&
        !/^[-*]\s+\S+/.test(line) &&
        !/^Today's date is\b/i.test(line)
      ) {
        return null;
      }
    }
    return "volatile:env_update";
  };

  const normalizeVolatileReminderTokens = (text: string): string =>
    text
      .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?\b/gi, "<TS>")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<DATE>")
      .replace(/(?<![:\w./-])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:\s*(?:AM|PM|UTC|GMT))?\b/gi, "<TIME>")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>")
      .replace(/\b\d{10}(?:\d{3})?\b/g, "<EPOCH>");

  const isPureTodoReminderNotice = (trimmed: string): boolean => {
    if (trimmed.length > 600 || STANDING_DIRECTIVE_RE.test(trimmed)) return false;
    const unwrapped = stripOuterSystemReminder(trimmed);
    if (!unwrapped || unwrapped.includes("\n\n")) return false;
    const lines = unwrapped
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0 || lines.length > 4) return false;
    return (
      /\b(?:todowrite|todo_write|todo\s+list)\b/i.test(unwrapped) &&
      /\b(?:haven't\s+used|remember\s+to\s+use|update\s+your\s+todo|current\s+todos?)\b/i.test(unwrapped)
    );
  };

  const classifyVolatileFamily = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // Never touch subagent / background task notifications or compaction summaries!
    if (/<task[-_]notification\b|\[system\s+notification\b|\[compacted\s+context\b/i.test(trimmed)) {
      return null;
    }
    if (isPureTokenBudgetNotice(trimmed)) {
      return "volatile:token_budget";
    }
    const envFamily = classifyPureEnvironmentNotice(trimmed);
    if (envFamily) {
      return envFamily;
    }
    if (isPureTodoReminderNotice(trimmed)) {
      return "volatile:todo_reminder";
    }
    if (
      trimmed.length <= 500 &&
      !STANDING_DIRECTIVE_RE.test(trimmed) &&
      /^<system[-_]reminder>[\s\S]*<\/system[-_]reminder>$/i.test(trimmed)
    ) {
      return `shape:${normalizeVolatileReminderTokens(trimmed)}`;
    }
    return null;
  };

  const seenFamilies = new Set<string>();
  const keptReversed: string[] = [];
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const p = parts[i]!;
    const fam = classifyVolatileFamily(p);
    if (fam) {
      if (seenFamilies.has(fam)) continue;
      seenFamilies.add(fam);
    }
    keptReversed.push(p);
  }
  keptReversed.reverse();
  return keptReversed;
}

function upgradeRoutedHeaderExact(thinking: string, actualModel: string): string {
  const exactTag = `routed=${actualModel}`;
  if (/^\[AWS Quick\] [^\n]*routed≈[^\s·\n]+/.test(thinking)) {
    return thinking.replace(/^(\[AWS Quick\] [^\n]*)routed≈[^\s·\n]+/, (_, prefix: string) => `${prefix}${exactTag}`);
  }
  if (thinking.startsWith("[AWS Quick] ") && !/^\[AWS Quick\] [^\n]*routed=/.test(thinking)) {
    const nlIdx = thinking.indexOf("\n");
    const firstLine = nlIdx >= 0 ? thinking.slice(0, nlIdx) : thinking;
    const rest = nlIdx >= 0 ? thinking.slice(nlIdx) : "";
    const updatedFirst = `${firstLine} · ${exactTag}`;
    return `${updatedFirst}${rest}`;
  }
  return thinking;
}

/**
 * Shared non-streaming event accumulator used across OpenAI Chat, OpenAI Responses, and Anthropic Messages.
 */
export async function collectTurnEvents(
  events: AsyncIterable<GatewayStreamEvent>,
  opts?: {
    allowedToolNames?: Set<string>;
    customToolNames?: Set<string>;
    allDeclaredToolNames?: Set<string>;
    disableParallelToolUse?: boolean;
  },
): Promise<CollectedTurnResult> {
  let thinking = "";
  let text = "";
  let toolCalls: NormalizedToolCall[] = [];
  let stopReason: "stop" | "tool_calls" | "length" | "stop_sequence" | "content_filter" = "stop";
  let stopSequence: string | undefined;
  let refusalText: string | undefined;
  let metrics: TurnTokenMetrics = {
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0
  };

  for await (const ev of events) {
    if (ev.type === "reset") {
      thinking = "";
      text = "";
      toolCalls = [];
      stopReason = "stop";
      stopSequence = undefined;
      refusalText = undefined;
    } else if (ev.type === "thinking") {
      if (ev.lateRoutingCorrection && ev.actualRoutedModel) {
        const upgraded = upgradeRoutedHeaderExact(thinking, ev.actualRoutedModel);
        thinking = upgraded !== thinking ? upgraded : `${thinking}${ev.text}`;
      } else {
        thinking += ev.text;
      }
    } else if (ev.type === "text") text += ev.text;
    else if (ev.type === "tool_call_end") {
      if (!opts?.disableParallelToolUse || toolCalls.length < 1) {
        toolCalls.push(ev.call);
      }
    } else if (ev.type === "tool_calls") {
      toolCalls = opts?.disableParallelToolUse ? ev.calls.slice(0, 1) : ev.calls;
    } else if (ev.type === "usage") {
      metrics = ev.metrics;
      if (ev.metrics.resolvedModel) {
        thinking = upgradeRoutedHeaderExact(thinking, ev.metrics.resolvedModel);
      }
    } else if (ev.type === "done") {
      stopReason = ev.stopReason;
      stopSequence = ev.stopSequence;
      refusalText = ev.refusalText;
    }
  }

  if (toolCalls.length === 0 && opts?.allowedToolNames && opts.allowedToolNames.size > 0 && text) {
    const recovered = parseToolCallsFromText(
      text,
      opts.allowedToolNames,
      opts.customToolNames,
      opts.allDeclaredToolNames,
    );
    if (recovered.toolCalls.length > 0) {
      text = recovered.cleanText;
      toolCalls = opts.disableParallelToolUse ? recovered.toolCalls.slice(0, 1) : recovered.toolCalls;
      stopReason = "tool_calls";
      stopSequence = undefined;
    }
  }

  return {
    thinking,
    text,
    toolCalls,
    stopReason,
    ...(stopSequence !== undefined ? { stopSequence } : {}),
    ...(refusalText !== undefined ? { refusalText } : {}),
    metrics,
  };
}

/**
 * Extracts active client tool whitelists for non-streaming bare-fence recovery,
 * honoring forced `tool_choice: { type: "tool", name }`, custom `wireName`s, and parallel caps.
 */
export function toolRecoverySetsForTurn(
  turn: Pick<ParsedProtocolTurn, "tools" | "toolChoice" | "rawBody">,
): {
  allowedToolNames?: Set<string>;
  customToolNames?: Set<string>;
  allDeclaredToolNames?: Set<string>;
  disableParallelToolUse?: boolean;
} {
  if (!turn.tools.length || turn.toolChoice === "none") return {};
  const rawTc =
    turn.rawBody?.tool_choice && typeof turn.rawBody.tool_choice === "object"
      ? (turn.rawBody.tool_choice as { disable_parallel_tool_use?: unknown })
      : undefined;
  const disableParallelToolUse =
    turn.rawBody?.parallel_tool_calls === false || rawTc?.disable_parallel_tool_use === true;
  const forcedToolName =
    typeof turn.toolChoice === "object" && turn.toolChoice.type === "tool" && turn.toolChoice.name
      ? turn.toolChoice.name.trim()
      : "";
  const allowedToolNames = new Set<string>();
  const customToolNames = new Set<string>();
  const allDeclaredToolNames = new Set<string>();
  for (const t of turn.tools) {
    if (t.name) allDeclaredToolNames.add(t.name);
    if (t.wireName) allDeclaredToolNames.add(t.wireName);
    const matchesForced = !forcedToolName || t.name === forcedToolName || t.wireName === forcedToolName;
    if (matchesForced) {
      if (t.name) allowedToolNames.add(t.name);
      if (t.wireName) allowedToolNames.add(t.wireName);
    }
    if (t.toolKind === "custom") {
      if (t.name) customToolNames.add(t.name);
      if (t.wireName) customToolNames.add(t.wireName);
    }
  }
  if (Array.isArray(turn.rawBody?.tools)) {
    for (const rawT of turn.rawBody.tools) {
      if (rawT && typeof rawT === "object") {
        const rt = rawT as Record<string, unknown>;
        if (typeof rt.name === "string" && rt.name.trim()) allDeclaredToolNames.add(rt.name.trim());
        if (rt.function && typeof rt.function === "object") {
          const fnName = (rt.function as { name?: unknown }).name;
          if (typeof fnName === "string" && fnName.trim()) allDeclaredToolNames.add(fnName.trim());
        }
      }
    }
  }
  if (forcedToolName && allowedToolNames.size === 0) {
    allowedToolNames.add(forcedToolName);
    allDeclaredToolNames.add(forcedToolName);
  }
  return {
    allowedToolNames,
    ...(customToolNames.size > 0 ? { customToolNames } : {}),
    ...(allDeclaredToolNames.size > 0 ? { allDeclaredToolNames } : {}),
    ...(disableParallelToolUse ? { disableParallelToolUse: true } : {}),
  };
}

/**
 * Flat per-image input-token estimate. Real vision cost depends on pixel dimensions (roughly
 * 1.1-1.6k tokens for a typical large image), never on the base64 byte length, so the payload
 * must not be counted as text. Upstream usage replaces this estimate whenever it is reported.
 */
export const IMAGE_TOKEN_ESTIMATE = 1200;

export function estimateImageTokens(imageCount: number): number {
  return Math.max(0, imageCount) * IMAGE_TOKEN_ESTIMATE;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Appends structured history blocks onto `turns`, merging consecutive turns with the same role
 * so multi-item tool calls / tool results (OpenAI Chat & Responses) form clean alternating turns.
 */
export function appendStructuredTurnBlocks(
  turns: StructuredHistoryTurn[],
  role: "user" | "assistant",
  blocks: readonly StructuredHistoryBlock[],
): void {
  if (!blocks.length) return;
  const last = turns[turns.length - 1];
  if (last && last.role === role) {
    last.blocks.push(...blocks);
  } else {
    turns.push({ role, blocks: [...blocks] });
  }
}

/** Coerces a protocol tool-call argument payload (JSON string or object) into a plain object. */
export function coerceToolInputObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (isRecord(parsed)) return parsed;
    } catch {
      return { raw: trimmed };
    }
    return { raw: trimmed };
  }
  return {};
}

/**
 * Soft-bridges OpenAI `response_format` / Responses `text.format` / Anthropic `output_config.format`
 * (`json_object` and `json_schema`) into a strict JSON output system instruction so clients like
 * OpenWebUI, LangChain, Cherry Studio, and OpenAI SDK `.parse()` work cleanly instead of failing 400.
 * Still throws `400 unsupported_parameter` for genuinely unknown/unsupported format types.
 */
export function buildStructuredOutputBridgePrompt(
  fmt: unknown,
  paramName: "response_format" | "text.format" | "output_config.format",
): string | null {
  if (!isRecord(fmt) || fmt.type === undefined || fmt.type === "text") return null;
  const kind = typeof fmt.type === "string" ? fmt.type : typeof fmt.type;
  if (kind === "json_object") {
    return [
      "## Structured JSON Output Requirement",
      "Output a single valid JSON object directly as plain text without markdown code fences or surrounding commentary.",
    ].join("\n");
  }
  if (kind === "json_schema") {
    const nested = isRecord(fmt.json_schema) ? fmt.json_schema : fmt;
    const schemaName = typeof nested.name === "string" && nested.name.trim() ? nested.name.trim() : undefined;
    const schemaObj = isRecord(nested.schema) ? nested.schema : undefined;
    let schemaStr = "";
    if (schemaObj) {
      try {
        const raw = JSON.stringify(schemaObj);
        schemaStr = raw.length > 16_000 ? `${raw.slice(0, 16_000)}...` : raw;
      } catch {
        schemaStr = "";
      }
    }
    return [
      `## Structured JSON Schema Output Requirement${schemaName ? ` (${schemaName})` : ""}`,
      "Output a single valid raw JSON value conforming to the JSON Schema below directly as plain text without markdown code fences or surrounding prose.",
      ...(schemaStr ? [`JSON Schema:\n${schemaStr}`] : []),
    ].join("\n");
  }
  throw new GatewayError(
    `\`${paramName}\` of type '${kind}' is not supported. Supported types are 'text', 'json_object', and 'json_schema'.`,
    400,
    "unsupported_parameter",
    paramName,
  );
}

export function parseDataUrlOrRemoteImage(rawUrl: string): NormalizedImage | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
  }
  if (/^data:/i.test(trimmed)) {
    const dataMatch = /^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i.exec(trimmed);
    if (!dataMatch) {
      throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
    }
    const mimeType = (dataMatch[1] || "").trim().toLowerCase();
    if (!mimeType.startsWith("image/")) {
      throw new GatewayError("Image data URL must have an image/* MIME type.", 400, "invalid_image");
    }
    const clean = (dataMatch[2] || "").replace(/\s+/g, "");
    if (!clean || Buffer.from(clean, "base64").byteLength === 0) {
      throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
    }
    return {
      mimeType,
      data: clean,
    };
  }
  let parsed: URL | null = null;
  try {
    parsed = new URL(trimmed);
  } catch {
    parsed = null;
  }
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new GatewayError(
      "Image URL must be a base64 data URL or an http(s) URL.",
      400,
      "invalid_request_error",
      "image_url"
    );
  }
  return { url: trimmed };
}

/**
 * Unified contract implemented by every LLM protocol adapter (OpenAI Chat, OpenAI Responses, Anthropic Messages).
 * Eliminates route boilerplate and double-parsing in `server.ts`.
 */
export interface ProtocolAdapter {
  readonly errorFormat: "openai" | "anthropic";
  parse(body: unknown, headers: Record<string, string | string[] | undefined>, signal?: AbortSignal): ParsedProtocolTurn;
  collectJson(events: AsyncIterable<GatewayStreamEvent>, turn: ParsedProtocolTurn): Promise<Record<string, unknown>>;
  streamSse(events: AsyncIterable<GatewayStreamEvent>, turn: ParsedProtocolTurn): AsyncGenerator<string, void, unknown>;
  formatSseErrorFrame(err: GatewayError): string;
}

/** Maps internal error codes onto the `type` vocabulary of the official OpenAI / Anthropic APIs (the precise code stays in `code`). */
export function officialErrorType(err: { status: number; code: string }, flavor: "openai" | "anthropic"): string {
  const s = err.status;
  if (s === 400 || s === 405 || s === 415 || s === 422) return "invalid_request_error";
  if (s === 401) return "authentication_error";
  if (s === 403) return "permission_error";
  if (s === 404) return flavor === "anthropic" ? "not_found_error" : "invalid_request_error";
  if (s === 413) return flavor === "anthropic" ? "request_too_large" : "invalid_request_error";
  if (s === 429) return "rate_limit_error";
  if (s === 529 || err.code === "overloaded") return flavor === "anthropic" ? "overloaded_error" : "server_error";
  return flavor === "anthropic" ? "api_error" : "server_error";
}

export function requireModelField(body: Record<string, unknown>): string {
  if (typeof body.model !== "string" || !body.model.trim()) {
    throw new GatewayError("`model` is required.", 400, "invalid_request_error", "model");
  }
  const model = body.model.trim();
  if (model.length > 256) {
    throw new GatewayError("`model` must be 256 characters or fewer.", 400, "invalid_request_error", "model");
  }
  return model;
}
