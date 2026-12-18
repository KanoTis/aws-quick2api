import crypto from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import type { ParsedProtocolTurn, TurnTokenMetrics } from "../core/types.js";
import type { ExecutionModeTag } from "./usage-tracker.js";
import { classifyClient } from "../utils/user-agent.js";
import { redactSecrets } from "../utils/hash.js";

/**
 * Metadata-only request log (bounded ring buffer with optional debounced atomic persistence to `${DATA_DIR}/request-traces.json`).
 *
 * PRIVACY CONTRACT: this module must never hold prompt, system prompt, tool arguments, tool results,
 * model output, thinking text or any other conversation content. Only counts, sizes, timings,
 * identifiers and short one-way hashes are kept. `test/aws-quick.test.ts` enforces this.
 */

export type RequestProtocolTag =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "playground";

/** Strictly allowlisted metadata-only tags describing automatic recovery/self-healing events during a turn. */
export type TurnRecoveryEventTag =
  | "oob_archive_retry"
  | "stochastic_filter_retry"
  | "builtin_filter_retry"
  | "content_filter_model_fallback"
  | "content_filter_refusal_response"
  | "cloud_hijack_retry"
  | "soft_refusal_retry"
  | "native_tool_salvage"
  | "approval_auto_denied"
  | "oauth_refresh_retry"
  | "conn_limit_retry"
  | "single_slot_transient_retry"
  | "skill_preload_retry";

export const VALID_RECOVERY_EVENT_TAGS: ReadonlySet<TurnRecoveryEventTag> = new Set([
  "oob_archive_retry",
  "stochastic_filter_retry",
  "builtin_filter_retry",
  "content_filter_model_fallback",
  "content_filter_refusal_response",
  "cloud_hijack_retry",
  "soft_refusal_retry",
  "native_tool_salvage",
  "approval_auto_denied",
  "oauth_refresh_retry",
  "conn_limit_retry",
  "single_slot_transient_retry",
  "skill_preload_retry",
]);

export function sanitizeRecoveryEvents(raw: unknown): TurnRecoveryEventTag[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: TurnRecoveryEventTag[] = [];
  for (const item of raw) {
    if (typeof item === "string" && VALID_RECOVERY_EVENT_TAGS.has(item as TurnRecoveryEventTag)) {
      const tag = item as TurnRecoveryEventTag;
      if (!out.includes(tag)) out.push(tag);
    }
  }
  return out.length > 0 ? out : undefined;
}

export interface RequestTraceSummary {
  id: string;
  startedAt: string;
  status: "running" | "success" | "error";
  httpStatus: number;
  protocol: RequestProtocolTag;
  stream: boolean;
  requestedModel: string;
  clientKeyId?: string;
  clientKeyName?: string;
  clientIp?: string;
  userAgent?: string;
  client?: string;
  slotId?: string;
  accountLabel?: string;
  accountGroup?: string;
  maskedKey?: string;
  execMode?: ExecutionModeTag;
  usedProxy?: boolean;
  /** Metadata-only boolean: true when warm_incremental failed/was evicted and fell back to cold replay. */
  warmFallbackToCold?: boolean;
  /** Metadata-only count: >0 when execution failed over across upstream accounts on this request. */
  accountFailoverCount?: number;
  /** Metadata-only boolean: true when the account had no custom Agent bound and ran on AWS Quick's default SYSTEM assistant. */
  usedDefaultSystemAgent?: boolean;
  /** Strictly allowlisted metadata-only recovery/self-healing event tags observed during this turn. */
  recoveryEvents?: TurnRecoveryEventTag[];
  /** Metadata-only tool bridge transport used on this turn (`native_outpost` or `xml`). */
  toolBridge?: "native_outpost" | "xml";
  /** Metadata-only native Outpost skill preload duration in ms. */
  preloadMs?: number;
  /** Resolved upstream AWS Quick agent mode (`fast`, `balanced`, `smart`, `advanced`). */
  agentMode?: string;
  /** Resolved upstream thinking effort sent to AWS Quick (e.g. `off`, `low`, `medium`, `high`, `max`). */
  thinkingEffort?: string;
  ttftMs: number | null;
  durationMs: number | null;
  toolCount: number;
  emittedToolCallsCount: number;
  hasThinking: boolean;
  upstreamSentChars: number;
  transcriptTotalChars: number;
  outputChars: number;
  metrics?: TurnTokenMetrics;
}

/** Content-free diagnostics: lets an operator reason about session reuse without seeing any text. */
export interface RequestTraceDetail extends RequestTraceSummary {
  messageCount: number;
  imageCount: number;
  toolNames: string[];
  stopReason?: string;
  /** Gateway/upstream error code and message (never request content). */
  errorMessage?: string;
  /** Short one-way fingerprints (8 hex chars); equal values mean "same conversation prefix". */
  fingerprint: {
    conversation?: string;
    priorPrefix?: string;
    currentPrefix?: string;
  };
}

interface MutableTraceRecord extends RequestTraceDetail {
  startedAtMs: number;
  fullPromptChars: number;
  incrementalDeltaChars: number;
  toolResumeDeltaChars: number;
}

const short = (v: string | undefined): string | undefined =>
  v ? crypto.createHash("sha256").update(v).digest("hex").slice(0, 8) : undefined;

function countMessages(rawBody: Record<string, unknown>): number {
  if (Array.isArray(rawBody.messages)) return rawBody.messages.length;
  if (Array.isArray(rawBody.input)) return rawBody.input.length;
  return typeof rawBody.input === "string" ? 1 : 0;
}

const TRACE_PERSIST_DEBOUNCE_MS = 1_000;
const MAX_STORED_TOOL_NAMES = 64;

/** Detaches V8 SlicedString references so short retained slices never pin multi-KB parent strings. */
function detachString(s: string): string {
  return s ? Buffer.from(s, "utf8").toString("utf8") : "";
}

export class RequestTraceLogger {
  private readonly maxEntries: number;
  private readonly filePath?: string;
  private readonly recordClientIp: boolean;
  private readonly records = new Map<string, MutableTraceRecord>();
  private dirtyVersion = 0;
  private flushedVersion = 0;
  private flushTimer: NodeJS.Timeout | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private asyncWriteInFlight = false;
  private tmpSeq = 0;
  private writeEpoch = 0;

  constructor(maxEntries = 100, storageFilePath?: string, recordClientIp = true) {
    this.maxEntries = maxEntries;
    this.filePath = storageFilePath;
    this.recordClientIp = recordClientIp !== false;
    this.loadFromDisk();
  }

  clear(): void {
    this.records.clear();
    this.dirtyVersion += 1;
    this.flush();
  }

  startTrace(
    protocol: RequestProtocolTag,
    turn: ParsedProtocolTurn,
    clientKeyMeta?: { keyId?: string; keyName?: string; accountGroup?: string; clientIp?: string; userAgent?: string }
  ): string {
    while (this.records.size >= this.maxEntries) {
      const oldestId = this.records.keys().next().value;
      if (!oldestId) break;
      this.records.delete(oldestId);
    }

    const id = `req_${crypto.randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const toolResumeDeltaChars = turn.trailingToolResults.reduce((acc, r) => acc + r.content.length, 0)
      + (turn.trailingUserText?.length ?? 0);
    const incrementalDeltaChars = turn.incrementalUserText?.length ?? turn.fullTranscriptText.length;
    const conversation = short(turn.conversationKey);
    const priorPrefix = short(turn.priorPrefixHash);
    const currentPrefix = short(turn.currentInputPrefixHash);

    this.records.set(id, {
      id,
      startedAt: new Date(now).toISOString(),
      startedAtMs: now,
      status: "running",
      httpStatus: 200,
      protocol,
      stream: turn.stream,
      requestedModel: detachString(String(turn.requestedModel || "").slice(0, 256)),
      ...(clientKeyMeta?.keyId ? { clientKeyId: clientKeyMeta.keyId } : {}),
      ...(clientKeyMeta?.keyName ? { clientKeyName: clientKeyMeta.keyName } : {}),
      ...(clientKeyMeta?.accountGroup ? { accountGroup: clientKeyMeta.accountGroup } : {}),
      ...(this.recordClientIp && clientKeyMeta?.clientIp ? { clientIp: clientKeyMeta.clientIp } : {}),
      ...(clientKeyMeta?.userAgent
        ? (() => {
            const ua = detachString(clientKeyMeta.userAgent);
            return { userAgent: ua, client: classifyClient(ua) };
          })()
        : {}),
      ttftMs: null,
      durationMs: null,
      toolCount: turn.tools.length,
      emittedToolCallsCount: 0,
      hasThinking: false,
      upstreamSentChars: turn.fullTranscriptText.length + (turn.systemPrompt?.length ?? 0),
      fullPromptChars: turn.fullTranscriptText.length + (turn.systemPrompt?.length ?? 0),
      transcriptTotalChars: turn.fullTranscriptText.length,
      outputChars: 0,
      messageCount: typeof turn.messageCount === "number" ? turn.messageCount : countMessages(turn.rawBody),
      imageCount: turn.images.length,
      toolNames: turn.tools
        .slice(0, MAX_STORED_TOOL_NAMES)
        .map((t) => detachString(String(t.name || "").slice(0, 128))),
      fingerprint: {
        ...(conversation ? { conversation } : {}),
        ...(priorPrefix ? { priorPrefix } : {}),
        ...(currentPrefix ? { currentPrefix } : {})
      },
      incrementalDeltaChars,
      toolResumeDeltaChars
    });
    return id;
  }

  bindExecutionMeta(
    traceId: string | null,
    meta: {
      slotId?: string;
      maskedKey: string;
      accountLabel?: string;
      accountGroup?: string;
      execMode: ExecutionModeTag;
      usedProxy?: boolean;
      warmFallbackToCold?: boolean;
      accountFailoverCount?: number;
      usedDefaultSystemAgent?: boolean;
      recoveryEvents?: TurnRecoveryEventTag[];
      toolBridge?: "native_outpost" | "xml";
      preloadMs?: number;
      agentMode?: string;
      thinkingEffort?: string;
      effectiveSystemPromptChars?: number;
    }
  ): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (meta.slotId) rec.slotId = meta.slotId;
    else delete rec.slotId;
    rec.maskedKey = meta.maskedKey;
    if (meta.accountLabel) rec.accountLabel = meta.accountLabel;
    else delete rec.accountLabel;
    if (meta.accountGroup) rec.accountGroup = meta.accountGroup;
    else delete rec.accountGroup;
    rec.execMode = meta.execMode;
    if (meta.usedProxy) rec.usedProxy = true;
    else delete rec.usedProxy;
    if (meta.warmFallbackToCold) rec.warmFallbackToCold = true;
    if (meta.accountFailoverCount && meta.accountFailoverCount > 0) {
      rec.accountFailoverCount = meta.accountFailoverCount;
    }
    if (meta.usedDefaultSystemAgent) rec.usedDefaultSystemAgent = true;
    else delete rec.usedDefaultSystemAgent;
    const cleanRecoveries = sanitizeRecoveryEvents(meta.recoveryEvents);
    if (cleanRecoveries) {
      const merged = rec.recoveryEvents ? [...rec.recoveryEvents] : [];
      for (const tag of cleanRecoveries) {
        if (!merged.includes(tag)) merged.push(tag);
      }
      rec.recoveryEvents = merged;
    }
    if (meta.toolBridge === "native_outpost" || meta.toolBridge === "xml") {
      rec.toolBridge = meta.toolBridge;
    }
    if (typeof meta.preloadMs === "number" && Number.isFinite(meta.preloadMs) && meta.preloadMs >= 0) {
      rec.preloadMs = Math.round(meta.preloadMs);
    }
    if (typeof meta.agentMode === "string" && meta.agentMode.trim()) {
      rec.agentMode = meta.agentMode.trim();
    }
    if (typeof meta.thinkingEffort === "string" && meta.thinkingEffort.trim()) {
      rec.thinkingEffort = meta.thinkingEffort.trim();
    }
    if (typeof meta.effectiveSystemPromptChars === "number" && Number.isFinite(meta.effectiveSystemPromptChars) && meta.effectiveSystemPromptChars >= 0) {
      rec.fullPromptChars = rec.transcriptTotalChars + meta.effectiveSystemPromptChars;
    }
    if (meta.execMode === "parked_tool_resume") {
      rec.upstreamSentChars = Math.max(4, rec.toolResumeDeltaChars);
    } else if (meta.execMode === "warm_incremental") {
      rec.upstreamSentChars = Math.max(1, rec.incrementalDeltaChars);
    } else {
      rec.upstreamSentChars = rec.fullPromptChars;
    }
  }

  resetTraceProgress(traceId: string | null): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    rec.outputChars = 0;
    rec.hasThinking = false;
    rec.emittedToolCallsCount = 0;
    rec.ttftMs = null;
  }

  /** Counts only; the text itself is discarded immediately. */
  recordThinkingDelta(traceId: string | null, text: string): void {
    if (!traceId || !text) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (rec.ttftMs === null) rec.ttftMs = Date.now() - rec.startedAtMs;
    rec.hasThinking = true;
  }

  recordTextDelta(traceId: string | null, text: string): void {
    if (!traceId || !text) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (rec.ttftMs === null) rec.ttftMs = Date.now() - rec.startedAtMs;
    rec.outputChars += text.length;
  }

  /** Keeps only the number of emitted tool calls, never their names or arguments. */
  recordToolCalls(traceId: string | null, calls: ReadonlyArray<unknown>): void {
    if (!traceId || !calls.length) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (rec.ttftMs === null) rec.ttftMs = Date.now() - rec.startedAtMs;
    rec.emittedToolCallsCount = calls.length;
  }

  recordToolCallStart(traceId: string | null): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (rec.ttftMs === null) rec.ttftMs = Date.now() - rec.startedAtMs;
  }

  recordToolCallCompleted(traceId: string | null): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    if (rec.ttftMs === null) rec.ttftMs = Date.now() - rec.startedAtMs;
    rec.emittedToolCallsCount += 1;
  }

  recordUsage(traceId: string | null, metrics: TurnTokenMetrics): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    rec.metrics = metrics;
  }

  finishSuccess(traceId: string | null, stopReason?: string): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    rec.status = "success";
    rec.httpStatus = 200;
    rec.durationMs = Date.now() - rec.startedAtMs;
    if (rec.ttftMs === null) rec.ttftMs = rec.durationMs;
    if (stopReason) rec.stopReason = stopReason;
    this.schedulePersist();
  }

  finishError(traceId: string | null, httpStatus: number, errorMessage: string): void {
    if (!traceId) return;
    const rec = this.records.get(traceId);
    if (!rec) return;
    rec.status = "error";
    rec.httpStatus = httpStatus;
    rec.durationMs = Date.now() - rec.startedAtMs;
    const truncated = redactSecrets(String(errorMessage || "").slice(0, 2048)).slice(0, 300);
    rec.errorMessage = detachString(truncated);
    this.schedulePersist();
  }

  listSummaries(limit = 100): RequestTraceSummary[] {
    const now = Date.now();
    return [...this.records.values()]
      .reverse()
      .slice(0, limit)
      .map((r) => this.toPublic(r, now));
  }

  getDetail(id: string): RequestTraceDetail | null {
    const rec = this.records.get(id);
    return rec ? this.toPublic(rec, Date.now()) : null;
  }

  /** Synchronously flushes any pending metadata-only traces to disk (used on graceful shutdown). */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.filePath || this.flushedVersion >= this.dirtyVersion) return;
    const targetPath = this.filePath;
    const syncEpoch = ++this.writeEpoch;
    const targetVersion = this.dirtyVersion;
    const payload = this.buildPersistJson();
    const dir = path.dirname(targetPath);
    const tmpPath = `${targetPath}.${process.pid}.${++this.tmpSeq}.sync.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(tmpPath, 0o600);
      } catch {
        // Non-POSIX
      }
      renameSync(tmpPath, targetPath);
      this.flushedVersion = Math.max(this.flushedVersion, targetVersion);
      if (this.asyncWriteInFlight) {
        // An older async rename may finish slightly after our sync rename; queue an epoch-fenced
        // reconcile write behind it so disk always converges on the newest snapshot.
        this.writeChain = this.writeChain
          .then(async () => {
            if (syncEpoch !== this.writeEpoch) return;
            this.asyncWriteInFlight = true;
            const reconcileTmp = `${targetPath}.${process.pid}.${++this.tmpSeq}.reconcile.tmp`;
            try {
              await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 });
              await fsPromises.writeFile(reconcileTmp, payload, { encoding: "utf8", mode: 0o600 });
              try {
                await fsPromises.chmod(reconcileTmp, 0o600);
              } catch {
                // Non-POSIX
              }
              if (syncEpoch !== this.writeEpoch) {
                await fsPromises.unlink(reconcileTmp).catch(() => {});
                return;
              }
              await fsPromises.rename(reconcileTmp, targetPath);
            } catch {
              await fsPromises.unlink(reconcileTmp).catch(() => {});
            } finally {
              this.asyncWriteInFlight = false;
            }
          })
          .catch(() => {});
      }
    } catch {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async flushAsync(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.flushedVersion < this.dirtyVersion && this.filePath) {
      this.enqueueAsyncWrite();
    }
    await this.writeChain;
  }

  private schedulePersist(): void {
    if (!this.filePath) return;
    this.dirtyVersion += 1;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.flushedVersion >= this.dirtyVersion) return;
      this.enqueueAsyncWrite();
    }, TRACE_PERSIST_DEBOUNCE_MS);
    this.flushTimer.unref?.();
  }

  private buildPersistJson(): string {
    const now = Date.now();
    const items: RequestTraceDetail[] = [];
    for (const r of this.records.values()) {
      if (r.status === "running") continue;
      items.push(this.toPublic(r, now));
    }
    return `${JSON.stringify({ version: 1, records: items.slice(-this.maxEntries) })}\n`;
  }

  private enqueueAsyncWrite(): void {
    if (!this.filePath || this.flushedVersion >= this.dirtyVersion) return;
    const targetPath = this.filePath;
    const epoch = ++this.writeEpoch;
    const targetVersion = this.dirtyVersion;
    const payload = this.buildPersistJson();
    const tmpPath = `${targetPath}.${process.pid}.${++this.tmpSeq}.tmp`;
    const dir = path.dirname(targetPath);
    this.writeChain = this.writeChain
      .then(async () => {
        if (this.writeEpoch !== epoch) return;
        this.asyncWriteInFlight = true;
        try {
          await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 });
          await fsPromises.writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
          try {
            await fsPromises.chmod(tmpPath, 0o600);
          } catch {
            // Non-POSIX
          }
          if (this.writeEpoch !== epoch) {
            await fsPromises.unlink(tmpPath).catch(() => {});
            return;
          }
          await fsPromises.rename(tmpPath, targetPath);
          this.flushedVersion = Math.max(this.flushedVersion, targetVersion);
        } catch {
          await fsPromises.unlink(tmpPath).catch(() => {});
        } finally {
          this.asyncWriteInFlight = false;
        }
      })
      .catch(() => {});
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as { records?: unknown };
      const list = Array.isArray(raw?.records) ? raw.records : Array.isArray(raw) ? raw : [];
      let scrubbedLegacyIp = false;
      for (const item of list.slice(-this.maxEntries)) {
        if (!item || typeof item !== "object") continue;
        const r = item as Partial<RequestTraceDetail>;
        if (typeof r.id !== "string" || !r.id || typeof r.startedAt !== "string") continue;
        const startedMs = Date.parse(r.startedAt);
        const rec: MutableTraceRecord = {
          id: r.id,
          startedAt: r.startedAt,
          startedAtMs: Number.isFinite(startedMs) ? startedMs : Date.now(),
          status: r.status === "success" || r.status === "error" ? r.status : "error",
          httpStatus: typeof r.httpStatus === "number" ? r.httpStatus : 200,
          protocol:
            r.protocol === "openai-chat" ||
              r.protocol === "openai-responses" ||
              r.protocol === "anthropic-messages" ||
              r.protocol === "playground"
              ? r.protocol
              : "openai-chat",
          stream: Boolean(r.stream),
          requestedModel: typeof r.requestedModel === "string" ? r.requestedModel : "auto",
          ...(typeof r.clientKeyId === "string" ? { clientKeyId: r.clientKeyId } : {}),
          ...(typeof r.clientKeyName === "string" ? { clientKeyName: r.clientKeyName } : {}),
          ...(this.recordClientIp && typeof r.clientIp === "string" ? { clientIp: r.clientIp } : {}),
          ...(typeof r.userAgent === "string" ? { userAgent: r.userAgent } : {}),
          ...(typeof r.client === "string" ? { client: r.client } : {}),
          ...(typeof r.slotId === "string" ? { slotId: r.slotId } : {}),
          ...(typeof r.accountLabel === "string" ? { accountLabel: r.accountLabel } : {}),
          ...(typeof r.accountGroup === "string" && r.accountGroup ? { accountGroup: r.accountGroup } : {}),
          ...(typeof r.maskedKey === "string" ? { maskedKey: r.maskedKey } : {}),
          ...(typeof r.execMode === "string" ? { execMode: r.execMode } : {}),
          ...(r.usedProxy ? { usedProxy: true } : {}),
          ...(r.warmFallbackToCold ? { warmFallbackToCold: true } : {}),
          ...(typeof r.accountFailoverCount === "number" && r.accountFailoverCount > 0
            ? { accountFailoverCount: r.accountFailoverCount }
            : {}),
          ...(r.usedDefaultSystemAgent ? { usedDefaultSystemAgent: true } : {}),
          ...(() => {
            const cleanRec = sanitizeRecoveryEvents(r.recoveryEvents);
            return cleanRec ? { recoveryEvents: cleanRec } : {};
          })(),
          ...(r.toolBridge === "native_outpost" || r.toolBridge === "xml" ? { toolBridge: r.toolBridge } : {}),
          ...(typeof r.preloadMs === "number" && Number.isFinite(r.preloadMs) && r.preloadMs >= 0
            ? { preloadMs: Math.round(r.preloadMs) }
            : {}),
          ...(typeof r.agentMode === "string" && r.agentMode ? { agentMode: r.agentMode } : {}),
          ...(typeof r.thinkingEffort === "string" && r.thinkingEffort ? { thinkingEffort: r.thinkingEffort } : {}),
          ttftMs: typeof r.ttftMs === "number" ? r.ttftMs : null,
          durationMs: typeof r.durationMs === "number" ? r.durationMs : null,
          toolCount: typeof r.toolCount === "number" ? r.toolCount : 0,
          emittedToolCallsCount: typeof r.emittedToolCallsCount === "number" ? r.emittedToolCallsCount : 0,
          hasThinking: Boolean(r.hasThinking),
          upstreamSentChars: typeof r.upstreamSentChars === "number" ? r.upstreamSentChars : 0,
          transcriptTotalChars: typeof r.transcriptTotalChars === "number" ? r.transcriptTotalChars : 0,
          outputChars: typeof r.outputChars === "number" ? r.outputChars : 0,
          ...(r.metrics && typeof r.metrics === "object" && !Array.isArray(r.metrics) ? { metrics: r.metrics } : {}),
          messageCount: typeof r.messageCount === "number" ? r.messageCount : 0,
          imageCount: typeof r.imageCount === "number" ? r.imageCount : 0,
          toolNames: Array.isArray(r.toolNames)
            ? r.toolNames.filter((x): x is string => typeof x === "string").slice(0, MAX_STORED_TOOL_NAMES)
            : [],
          ...(typeof r.stopReason === "string" ? { stopReason: r.stopReason } : {}),
          ...(typeof r.errorMessage === "string" ? { errorMessage: r.errorMessage } : {}),
          fingerprint:
            r.fingerprint && typeof r.fingerprint === "object"
              ? {
                ...(typeof r.fingerprint.conversation === "string" ? { conversation: r.fingerprint.conversation } : {}),
                ...(typeof r.fingerprint.priorPrefix === "string" ? { priorPrefix: r.fingerprint.priorPrefix } : {}),
                ...(typeof r.fingerprint.currentPrefix === "string" ? { currentPrefix: r.fingerprint.currentPrefix } : {}),
              }
              : {},
          fullPromptChars: 0,
          incrementalDeltaChars: 0,
          toolResumeDeltaChars: 0,
        };
        if (!this.recordClientIp && typeof r.clientIp === "string" && r.clientIp) {
          scrubbedLegacyIp = true;
        }
        this.records.set(rec.id, rec);
      }
      if (scrubbedLegacyIp) {
        this.schedulePersist();
      }
    } catch {
      // Corrupt or unreadable trace cache: start clean without affecting gateway boot
    }
  }

  private toPublic(r: MutableTraceRecord, now: number): RequestTraceDetail {
    const { startedAtMs: _s, fullPromptChars: _f, incrementalDeltaChars: _i, toolResumeDeltaChars: _t, ...rest } = r;
    return {
      ...rest,
      durationMs: r.durationMs ?? (r.status === "running" ? now - r.startedAtMs : null)
    };
  }
}
