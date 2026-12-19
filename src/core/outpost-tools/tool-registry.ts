/**
 * Native Outpost MCP Tool Registry & Wire Name Mapper.
 *
 * Clean-room TypeScript implementation for `aws-quick2api`, building upon the publicly documented
 * AWS Quick `putOutpost` / `mcp__client_tools` / `preload_skills` protocol findings from
 * `Jinxuans/AWS-Quick2API` (MIT License).
 */

import crypto from "node:crypto";
import { sliceUtf8ByBytes } from "../media-utils.js";
import type { NormalizedTool, NormalizedToolCall, ToolChoiceMode } from "../types.js";

export const NATIVE_CLIENT_CONNECTOR_NAME = "mcp__client_tools";
export const NATIVE_PRELOAD_SKILLS = ["client_tools"] as const;
export const MAX_OUTPOST_TOOL_DESCRIPTION_CHARS = 8_000;
export const MAX_NATIVE_OUTPOST_TOOLS = 128;
export const MAX_ROUTING_OVERFLOW_NOTES_BYTES = 12_000;

const CORE_CODING_TOOL_RE =
  /^(?:bash|sh|shell|exec|execute|run|run_command|terminal|read|read_file|view|view_file|cat|write|write_file|create_file|edit|edit_file|str_replace|replace|patch|apply_patch|multi_edit|grep|ripgrep|rg|search|search_files|find|glob|list|list_dir|list_files|ls|web_fetch|fetch|web_search|todo|task|agent|notebook_edit)$/i;

export interface OutpostCapabilityToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  isReadTool: boolean;
}

export interface OutpostCapabilityPayload {
  name: typeof NATIVE_CLIENT_CONNECTOR_NAME;
  description: string;
  tools: OutpostCapabilityToolSpec[];
}

interface RegisteredToolEntry {
  tool: NormalizedTool;
  alias: string;
  modelToolName: string;
  descriptionHead: string;
  descriptionTail: string;
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function parseJsonObject(val: unknown): Record<string, unknown> | null {
  if (isPlainObject(val)) return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function stripQuickworkKey(obj: Record<string, unknown>): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(obj, "_quickwork")) {
    return { ...obj };
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "_quickwork") continue;
    copy[k] = v;
  }
  return copy;
}

/**
 * Splits a tool description into a UTF-8 byte-bounded head (<= `maxBytes`) suitable for
 * `putOutpost` capability registration and any overflow tail for inclusion in the routing prompt.
 */
function splitDescriptionByUtf8Bytes(
  rawDesc: string,
  maxBytes = MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
): { head: string; tail: string } {
  const { head, tail } = sliceUtf8ByBytes(rawDesc, maxBytes);
  return { head, tail: tail.trim() };
}

function sanitizeInputSchema(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    return { type: "object", properties: {} };
  }
  return raw;
}

function canonicalizeForJson(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map((item) => canonicalizeForJson(item));
  }
  if (isPlainObject(val)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(val).sort()) {
      out[key] = canonicalizeForJson(val[key]);
    }
    return out;
  }
  return val;
}

/**
 * Builds a deterministic, collision-resistant AWS Quick wire alias for a client tool name:
 * `tool__${sha256(name).slice(0, 16)}_${slug17}`.
 *
 * `device_<16hex>_` (24 chars) + `tool__<16hex>_` (23 chars) + `slug17` (<= 17 chars) <= 64 chars,
 * guaranteeing `${deviceSlug}_${alias}` never overflows Bedrock's 64-char tool-name limit.
 */
export function buildToolWireAlias(name: string): string {
  const hash16 = sha256Hex(name).slice(0, 16);
  const slug17 =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 17) || "tool";
  return `tool__${hash16}_${slug17}`;
}

/**
 * Derives a deterministic virtual outpost display name from `threadId`:
 * `device ${sha256(threadId).slice(0, 16)}`.
 */
export function deriveOutpostDeviceName(threadId: string): string {
  return `device ${sha256Hex(threadId).slice(0, 16)}`;
}

/**
 * Computes the model-facing tool name exposed by AWS Quick for a registered outpost tool,
 * capped at 64 characters to match Bedrock / Claude tool name ceilings.
 */
export function computeModelToolName(deviceName: string, origName: string): string {
  const raw = `${deviceName.replace(/ /g, "_")}_${buildToolWireAlias(origName)}`;
  if (raw.length <= 64) return raw;
  return `t_${sha256Hex(raw).slice(0, 8)}_${raw.slice(-53)}`;
}

/**
 * Unwraps AWS Quick `tool_call.payload.arguments` envelopes cleanly:
 * - `{ params: { name: "tool__...", arguments: { ...realArgs } }, _quickwork: {...} }` -> `{ ...realArgs }`
 * - `{ params: { ...realArgs }, _quickwork: {...} }` -> `{ ...realArgs }`
 * - `{ name: "tool__...", arguments: { ...realArgs }, _quickwork: {...} }` -> `{ ...realArgs }`
 * - `{ ...realArgs, _quickwork: {...} }` -> `{ ...realArgs }`
 */
export function unwrapToolCallArguments(rawArgs: unknown): Record<string, unknown> {
  const top = parseJsonObject(rawArgs);
  if (!top) return {};

  let current = stripQuickworkKey(top);

  // Unwrap `params` envelope when present (and no unrelated sibling payload keys remain).
  if (Object.prototype.hasOwnProperty.call(current, "params")) {
    const nonMetaKeys = Object.keys(current).filter((k) => k !== "params");
    const parsedParams = parseJsonObject(current.params);
    if (parsedParams && nonMetaKeys.length === 0) {
      current = stripQuickworkKey(parsedParams);
    }
  }

  // Unwrap nested `{ name, arguments }` MCP action invocation wrapper when present.
  if (Object.prototype.hasOwnProperty.call(current, "arguments")) {
    const keys = Object.keys(current);
    const onlyWrapperKeys = keys.every(
      (k) => k === "arguments" || k === "name" || k === "tool_name" || k === "action" || k === "action_id",
    );
    if (onlyWrapperKeys) {
      const parsedInner = parseJsonObject(current.arguments);
      if (parsedInner) {
        current = stripQuickworkKey(parsedInner);
      }
    }
  }

  return stripQuickworkKey(current);
}

function extractEmbeddedWireName(rawArgs: unknown): string | undefined {
  const top = parseJsonObject(rawArgs);
  if (!top) return undefined;
  const paramsObj = parseJsonObject(top.params);
  if (paramsObj) {
    if (typeof paramsObj.name === "string" && paramsObj.name.trim()) return paramsObj.name.trim();
    if (typeof paramsObj.tool_name === "string" && paramsObj.tool_name.trim()) return paramsObj.tool_name.trim();
  }
  if (typeof top.name === "string" && top.name.trim() && Object.prototype.hasOwnProperty.call(top, "arguments")) {
    return top.name.trim();
  }
  return undefined;
}

function selectPrioritizedTools(
  tools: readonly NormalizedTool[],
  maxTools: number,
  forcedToolName?: string,
): NormalizedTool[] {
  const deduped: NormalizedTool[] = [];
  const seen = new Set<string>();
  for (const t of tools) {
    const cleanName = (t?.name || "").trim();
    if (!cleanName || seen.has(cleanName)) continue;
    seen.add(cleanName);
    deduped.push(t);
  }
  if (deduped.length <= maxTools) return deduped;

  const cleanForced = forcedToolName?.trim() || "";
  const cleanForcedLower = cleanForced.toLowerCase();

  const scoreTool = (t: NormalizedTool): number => {
    const tName = t.name.trim();
    if (cleanForced && (tName === cleanForced || tName.toLowerCase() === cleanForcedLower)) {
      return -1;
    }
    const isDeferred = Boolean(t.deferLoading);
    const isCore = CORE_CODING_TOOL_RE.test(tName);
    if (!isDeferred && isCore) return 0;
    if (!isDeferred) return 1;
    if (isCore) return 2;
    return 3;
  };

  return deduped
    .map((tool, index) => ({ tool, index, score: scoreTool(tool) }))
    .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.index - b.index))
    .slice(0, maxTools)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.tool);
}

/**
 * Per-session registry mapping client tool declarations (`NormalizedTool`) to AWS Quick
 * `putOutpost` wire aliases (`tool__<hash>_<slug>`) and model-facing names (`device_<hash>_tool__...`).
 */
export class NativeOutpostToolRegistry {
  private readonly deviceName: string;
  private readonly deviceSlug: string;
  private readonly entries: RegisteredToolEntry[];
  private readonly byOrigName = new Map<string, RegisteredToolEntry>();
  private readonly byAlias = new Map<string, RegisteredToolEntry>();
  private readonly byModelName = new Map<string, RegisteredToolEntry>();
  private readonly byOrigLower = new Map<string, RegisteredToolEntry | null>();
  private cachedFingerprint: string | null = null;

  constructor(
    tools: readonly NormalizedTool[],
    deviceName: string,
    forcedToolNameOrMaxTools?: string | number,
    maxTools = MAX_NATIVE_OUTPOST_TOOLS,
  ) {
    this.deviceName = deviceName;
    this.deviceSlug = deviceName.trim().replace(/ /g, "_");
    const forcedToolName =
      typeof forcedToolNameOrMaxTools === "string" ? forcedToolNameOrMaxTools : undefined;
    const effectiveMaxTools =
      typeof forcedToolNameOrMaxTools === "number" ? forcedToolNameOrMaxTools : maxTools;
    const selected = selectPrioritizedTools(
      tools,
      Math.max(0, Math.trunc(effectiveMaxTools)),
      forcedToolName,
    );
    this.entries = [];

    for (const tool of selected) {
      const origName = tool.name.trim();
      const alias = buildToolWireAlias(origName);
      const modelToolName = computeModelToolName(deviceName, origName);
      const rawToolDesc = (tool.description || "").trim();
      const prefixedDesc = rawToolDesc ? `Client tool: ${origName}\n${rawToolDesc}` : `Client tool: ${origName}`;
      const { head, tail } = splitDescriptionByUtf8Bytes(
        prefixedDesc,
        MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
      );
      const entry: RegisteredToolEntry = {
        tool,
        alias,
        modelToolName,
        descriptionHead: head,
        descriptionTail: tail,
      };
      this.entries.push(entry);
      this.byOrigName.set(origName, entry);
      this.byAlias.set(alias, entry);
      this.byModelName.set(modelToolName, entry);
      const lower = origName.toLowerCase();
      if (this.byOrigLower.has(lower)) {
        this.byOrigLower.set(lower, null); // ambiguous case collision
      } else {
        this.byOrigLower.set(lower, entry);
      }
    }
  }

  isEmpty(): boolean {
    return this.entries.length === 0;
  }

  get size(): number {
    return this.entries.length;
  }

  getDeviceName(): string {
    return this.deviceName;
  }

  getTools(): readonly NormalizedTool[] {
    return this.entries.map((e) => e.tool);
  }

  getAlias(origName: string): string | undefined {
    return this.byOrigName.get(origName.trim())?.alias;
  }

  getModelToolName(origName: string): string | undefined {
    return this.byOrigName.get(origName.trim())?.modelToolName;
  }

  hasAlias(alias: string): boolean {
    return this.byAlias.has(alias.trim());
  }

  hasToolName(name: string): boolean {
    return this.byOrigName.has(name.trim());
  }

  /**
   * Returns true ONLY when `modelName` corresponds to a tool registered in THIS session's outpost
   * (`this.byModelName`, `this.byAlias`, `${this.deviceSlug}__${alias}`, `${this.deviceSlug}_${alias}`,
   * `mcp__client_tools__${alias}`, or `mcp__client_tools_${alias}`).
   * Rejects any foreign `device_<other>_*` prefix for strict multi-tenant isolation.
   */
  isRegisteredModelToolName(modelName: string): boolean {
    const trimmed = (modelName || "").trim();
    if (!trimmed) return false;
    if (this.byModelName.has(trimmed) || this.byAlias.has(trimmed)) return true;
    return this.resolveScopedPrefixedEntry(trimmed) !== undefined;
  }

  private resolveScopedPrefixedEntry(trimmed: string): RegisteredToolEntry | undefined {
    const prefixes = [
      `${this.deviceSlug}__`,
      `${this.deviceSlug}_`,
      `${NATIVE_CLIENT_CONNECTOR_NAME}__`,
      `${NATIVE_CLIENT_CONNECTOR_NAME}_`,
    ];
    for (const prefix of prefixes) {
      if (this.deviceSlug && trimmed.startsWith(prefix)) {
        const rest = trimmed.slice(prefix.length);
        const found = this.byAlias.get(rest);
        if (found) return found;
      } else if (!this.deviceSlug && prefix.startsWith(NATIVE_CLIENT_CONNECTOR_NAME) && trimmed.startsWith(prefix)) {
        const rest = trimmed.slice(prefix.length);
        const found = this.byAlias.get(rest);
        if (found) return found;
      }
    }
    return undefined;
  }

  private isForeignDeviceOrTruncatedToolName(trimmed: string): boolean {
    if (/^device_[0-9a-f]{8,}_/i.test(trimmed)) {
      if (!this.deviceSlug || !trimmed.startsWith(`${this.deviceSlug}_`)) {
        return true;
      }
    }
    if (/^t_[0-9a-f]{8}_/i.test(trimmed) && !this.byModelName.has(trimmed)) {
      return true;
    }
    return false;
  }

  /** Returns lowercase registered `modelToolName`s strictly owned by this session's virtual device. */
  getRegisteredModelToolNames(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const entry of this.entries) {
      if (entry.modelToolName) out.add(entry.modelToolName.toLowerCase());
      if (this.deviceSlug) out.add(`${this.deviceSlug}_${entry.alias}`.toLowerCase());
    }
    return out;
  }

  /**
   * Resolves an inbound AWS Quick wire alias or model tool name back to the client's original tool name.
   * Strict device scoping: any `device_<hex>_*` prefix not matching `${this.deviceSlug}_` fails closed (`null`).
   */
  resolveClientName(wireOrModelName: string): string | null {
    const trimmed = (wireOrModelName || "").trim();
    if (!trimmed) return null;

    if (/^device_[0-9a-f]{8,}_/i.test(trimmed) && (!this.deviceSlug || !trimmed.startsWith(`${this.deviceSlug}_`))) {
      return null;
    }

    const exactAlias = this.byAlias.get(trimmed);
    if (exactAlias) return exactAlias.tool.name;

    const exactModel = this.byModelName.get(trimmed);
    if (exactModel) return exactModel.tool.name;

    const scopedEntry = this.resolveScopedPrefixedEntry(trimmed);
    if (scopedEntry) return scopedEntry.tool.name;

    if (/^t_[0-9a-f]{8}_/i.test(trimmed)) {
      return null;
    }

    const exactOrig = this.byOrigName.get(trimmed);
    if (exactOrig) return exactOrig.tool.name;

    const lowerMatch = this.byOrigLower.get(trimmed.toLowerCase());
    if (lowerMatch) return lowerMatch.tool.name;

    return null;
  }

  /**
   * Builds the `mcp__client_tools` capability descriptor registered via `putOutpost`.
   */
  buildCapabilityPayload(): OutpostCapabilityPayload {
    return {
      name: NATIVE_CLIENT_CONNECTOR_NAME,
      description: "Tools provided by the connected client",
      tools: this.entries.map((entry) => ({
        name: entry.alias,
        description: entry.descriptionHead,
        inputSchema: sanitizeInputSchema(entry.tool.inputSchema),
        isReadTool: false,
      })),
    };
  }

  /**
   * Returns a deterministic SHA-256 fingerprint of the canonical capability payload
   * so mid-conversation tool changes can be detected and re-registered via `putOutpost`.
   */
  fingerprint(): string {
    if (!this.cachedFingerprint) {
      const canonical = JSON.stringify(canonicalizeForJson(this.buildCapabilityPayload()));
      this.cachedFingerprint = sha256Hex(canonical);
    }
    return this.cachedFingerprint;
  }

  /**
   * Builds the concise routing mapping prompt pairing client tool names with their outpost
   * model/wire names, any truncated description tails, and explicit `toolChoice` constraints.
   */
  buildRoutingPrompt(outpostId: string, toolChoice: ToolChoiceMode): string {
    if (this.entries.length === 0) return "";
    const lines: string[] = [
      "# Client tool routing",
      `This request's client executes its own tools on device ${outpostId} (${this.deviceName}).`,
      "Use these registered tools for local client actions and return their results to the user.",
      "Use only this device and the exact registered names below; other devices belong to other client conversations.",
      "Client file paths are arguments to these tools; they are not Quick cloud filesystem paths. Never invoke Quick's built-in file_read, file_read_image, file_read_pdf, ripgrep, bash, run_python, VFS, search_tools, list_outposts, whoami, non-client_tools skills, or another device for client actions (including local image files like .png/.jpg). Quick's built-in file_read / file_read_image / file_read_pdf are allowed ONLY at workspace/attached_files/<filename> (or workspace/tools/<own_device_tool>/...) for files explicitly attached to this cloud message.",
      "Tool name mapping:",
    ];

    const overflowDetails: string[] = [];
    let remainingOverflowBytes = MAX_ROUTING_OVERFLOW_NOTES_BYTES;
    for (const entry of this.entries) {
      const displayToolName =
        Buffer.byteLength(entry.tool.name, "utf8") > 128
          ? `${sliceUtf8ByBytes(entry.tool.name, 125).head}...`
          : entry.tool.name;
      lines.push(`- ${displayToolName}: ${entry.modelToolName} (wire name ${entry.alias})`);
      if (entry.descriptionTail && remainingOverflowBytes > 64) {
        const header = `## ${displayToolName} (continued)\n`;
        const headerBytes = Buffer.byteLength(header, "utf8");
        if (remainingOverflowBytes > headerBytes + 32) {
          const tailBudget = remainingOverflowBytes - headerBytes;
          const { head: fittedTail, tail: droppedTail } = sliceUtf8ByBytes(entry.descriptionTail, tailBudget);
          const cleanFitted = fittedTail.trim();
          if (cleanFitted) {
            const suffix = droppedTail ? "\n...[truncated]" : "";
            const note = `${header}${cleanFitted}${suffix}`;
            overflowDetails.push(note);
            remainingOverflowBytes = Math.max(0, remainingOverflowBytes - Buffer.byteLength(note, "utf8") - 1);
          }
        }
      }
    }

    if (overflowDetails.length > 0) {
      lines.push("", "# Additional tool documentation", ...overflowDetails);
    }

    if (toolChoice === "required") {
      lines.push(
        "",
        "[Tool Choice = REQUIRED] You MUST call at least one of the registered client tools listed above on this turn.",
      );
    } else if (typeof toolChoice === "object" && toolChoice.type === "tool") {
      const targetEntry =
        this.byOrigName.get(toolChoice.name.trim()) ??
        this.byOrigLower.get(toolChoice.name.trim().toLowerCase()) ??
        undefined;
      if (targetEntry) {
        lines.push(
          "",
          `[Tool Choice = FORCED] You MUST call the client tool "${targetEntry.tool.name}" using registered tool "${targetEntry.modelToolName}" (wire name "${targetEntry.alias}") on this turn.`,
        );
      } else {
        lines.push(
          "",
          `[Tool Choice = FORCED] You MUST call the client tool "${toolChoice.name}" on this turn.`,
        );
      }
    }

    return lines.join("\n");
  }

  unwrapToolCallArguments(rawArgs: unknown): Record<string, unknown> {
    return unwrapToolCallArguments(rawArgs);
  }

  /**
   * Decodes an inbound AWS Quick `tool_call` event into a client-facing `NormalizedToolCall`.
   * Returns `null` if the tool name cannot be resolved to a registered tool in this session.
   */
  decodeToolCall(
    wireName: string,
    rawArgs: unknown,
    toolCallId: string,
  ): NormalizedToolCall | null {
    const primaryName = (wireName || "").trim();
    if (primaryName && this.isForeignDeviceOrTruncatedToolName(primaryName)) {
      return null;
    }
    const embeddedName = extractEmbeddedWireName(rawArgs);

    let clientName = primaryName ? this.resolveClientName(primaryName) : null;
    if (!clientName && embeddedName) {
      clientName = this.resolveClientName(embeddedName);
    }
    if (!clientName) return null;

    const argsObject = unwrapToolCallArguments(rawArgs);
    let argumentsJson: string;
    try {
      argumentsJson = JSON.stringify(argsObject);
    } catch {
      argumentsJson = "{}";
    }

    const cleanId = (toolCallId || "").trim() || `call_${crypto.randomBytes(8).toString("hex")}`;
    return {
      id: cleanId,
      name: clientName,
      argumentsJson,
      argsObject,
    };
  }
}
