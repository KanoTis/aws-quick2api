import crypto from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { mirrorPoolConfigToEnvFileAsync, mirrorPoolConfigToEnvFileSyncBestEffort } from "./config.js";
import {
  parseRoutedModelThinkingMode,
  parseSanitizeClientSystemPromptMode,
  parseToolBridgeMode,
  type AutoDisabledState,
  type LbStrategy,
  type RoutedModelThinkingMode,
  type SanitizeClientSystemPromptMode,
  type ToolBridgeMode,
} from "./types.js";

export const POOL_STATE_FILENAME = "pool-state.json";
export const POOL_STATE_VERSION = 2;
const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_ENV_MIRROR_DEBOUNCE_MS = 1_500;

export interface PoolStateWriterOptions {
  debounceMs?: number;
  /** Optional `.env` path for non-blocking, long-debounced best-effort mirror on structural mutations. */
  envFilePath?: string;
  envMirrorDebounceMs?: number;
}

export interface PersistedPoolState {
  version: number;
  updatedAt: string;
  migratedFromEnvAt?: string;
  /** SHA-256 hashes of every `.env` key ever seeded/migrated (zero plaintext secrets). */
  seenEnvKeyHashes: string[];
  activeKeys: string[];
  disabledKeys: string[];
  keyLabels: Record<string, string>;
  keyProxies: Record<string, string>;
  accountGroups?: string[];
  keyGroups?: Record<string, string>;
  chatAgentId: string;
  keyChatAgentIds: Record<string, string>;
  keyChatAgentAutoManaged?: Record<string, boolean>;
  keyAddedAt: Record<string, number>;
  keyAutoDisabled: Record<string, AutoDisabledState>;
  lbStrategy: LbStrategy;
  sessionAffinityEnabled: boolean;
  sessionAffinityTtlMs: number;
  autoDisableExhaustedKeys: boolean;
  incognitoMode: boolean;
  taskLaneEnabled?: boolean;
  taskLaneStateful?: boolean;
  autoEnsureCodingAgent: boolean;
  customAgentPrompt?: string;
  customAgentPromptBaseHash?: string;
  taskLaneAnchorPrompt?: string;
  taskLaneAnchorPromptBaseHash?: string;
  taskLaneToolSpecEvery?: number;
  proactiveWorkspaceTools?: boolean;
  toolBridgeExtraNote?: string;
  sanitizeClientSystemPrompt?: SanitizeClientSystemPromptMode;
  toolBridgeMode?: ToolBridgeMode;
  showRoutedModelInThinking?: RoutedModelThinkingMode;
}

export function hashEnvKeyForSeedTracking(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey.trim()).digest("hex");
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sanitizeStringRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!isPlainRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (typeof v === "string" && v.trim()) out[k] = v;
  }
  return out;
}

function sanitizeBooleanRecord(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = Object.create(null);
  if (!isPlainRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

function sanitizeNumberRecord(raw: unknown): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  if (!isPlainRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
  }
  return out;
}

function sanitizeAutoDisabledRecord(raw: unknown): Record<string, AutoDisabledState> {
  const out: Record<string, AutoDisabledState> = Object.create(null);
  if (!isPlainRecord(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (!isPlainRecord(v)) continue;
    const kind = v.kind === "quota" || v.kind === "auth" ? v.kind : null;
    if (!kind) continue;
    const resetAtMs = typeof v.resetAtMs === "number" && Number.isFinite(v.resetAtMs) && v.resetAtMs > 0
      ? Math.floor(v.resetAtMs)
      : undefined;
    const authFailureCategory =
      v.authFailureCategory === "account_suspended" || v.authFailureCategory === "token_revoked"
        ? v.authFailureCategory
        : undefined;
    out[k] = {
      kind,
      reason: typeof v.reason === "string" ? v.reason : "",
      ...(resetAtMs ? { resetAtMs } : {}),
      ...(v.permanent === true ? { permanent: true } : {}),
      ...(authFailureCategory ? { authFailureCategory } : {}),
    };
  }
  return out;
}

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export type PoolStateLoadResult =
  | { kind: "ok"; state: PersistedPoolState }
  | { kind: "missing" }
  | { kind: "corrupt"; error: string; backupPath?: string };

/**
 * Reads and validates `${dataDir}/pool-state.json`, explicitly distinguishing first-boot missing
 * files (`kind: "missing"`) from unreadable/corrupt files (`kind: "corrupt"`). When corrupt,
 * creates a best-effort `.corrupt.<ts>` backup so rotated OAuth tokens are never silently wiped.
 */
export function loadPoolStateDetailed(stateFilePath: string): PoolStateLoadResult {
  if (!existsSync(stateFilePath)) return { kind: "missing" };
  try {
    const raw = readFileSync(stateFilePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      throw new Error("root JSON value is not an object");
    }
    const lbRaw = typeof parsed.lbStrategy === "string" ? parsed.lbStrategy.trim().toLowerCase() : "";
    const lbStrategy: LbStrategy =
      lbRaw === "round-robin" || lbRaw === "least-busy" || lbRaw === "quota-aware"
        ? lbRaw
        : "quota-aware";
    return {
      kind: "ok",
      state: {
        version: typeof parsed.version === "number" ? parsed.version : POOL_STATE_VERSION,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        ...(typeof parsed.migratedFromEnvAt === "string" ? { migratedFromEnvAt: parsed.migratedFromEnvAt } : {}),
        seenEnvKeyHashes: sanitizeStringArray(parsed.seenEnvKeyHashes),
        activeKeys: sanitizeStringArray(parsed.activeKeys),
        disabledKeys: sanitizeStringArray(parsed.disabledKeys),
        keyLabels: sanitizeStringRecord(parsed.keyLabels),
        keyProxies: sanitizeStringRecord(parsed.keyProxies),
        accountGroups: sanitizeStringArray(parsed.accountGroups),
        keyGroups: sanitizeStringRecord(parsed.keyGroups),
        chatAgentId: typeof parsed.chatAgentId === "string" ? parsed.chatAgentId : "",
        keyChatAgentIds: sanitizeStringRecord(parsed.keyChatAgentIds),
        ...(isPlainRecord(parsed.keyChatAgentAutoManaged)
          ? { keyChatAgentAutoManaged: sanitizeBooleanRecord(parsed.keyChatAgentAutoManaged) }
          : {}),
        keyAddedAt: sanitizeNumberRecord(parsed.keyAddedAt),
        keyAutoDisabled: sanitizeAutoDisabledRecord(parsed.keyAutoDisabled),
        lbStrategy,
        sessionAffinityEnabled: typeof parsed.sessionAffinityEnabled === "boolean" ? parsed.sessionAffinityEnabled : true,
        sessionAffinityTtlMs:
          typeof parsed.sessionAffinityTtlMs === "number" && Number.isFinite(parsed.sessionAffinityTtlMs) && parsed.sessionAffinityTtlMs > 0
            ? Math.floor(parsed.sessionAffinityTtlMs)
            : 60 * 60 * 1000,
        autoDisableExhaustedKeys:
          typeof parsed.autoDisableExhaustedKeys === "boolean" ? parsed.autoDisableExhaustedKeys : true,
        incognitoMode: typeof parsed.incognitoMode === "boolean" ? parsed.incognitoMode : true,
        ...(typeof parsed.taskLaneEnabled === "boolean" ? { taskLaneEnabled: parsed.taskLaneEnabled } : {}),
        ...(typeof parsed.taskLaneStateful === "boolean" ? { taskLaneStateful: parsed.taskLaneStateful } : {}),
        autoEnsureCodingAgent: typeof parsed.autoEnsureCodingAgent === "boolean" ? parsed.autoEnsureCodingAgent : true,
        ...(typeof parsed.customAgentPrompt === "string" ? { customAgentPrompt: parsed.customAgentPrompt } : {}),
        ...(typeof parsed.customAgentPromptBaseHash === "string" && parsed.customAgentPromptBaseHash.trim()
          ? { customAgentPromptBaseHash: parsed.customAgentPromptBaseHash.trim().slice(0, 16) }
          : {}),
        ...(typeof parsed.taskLaneAnchorPrompt === "string" ? { taskLaneAnchorPrompt: parsed.taskLaneAnchorPrompt } : {}),
        ...(typeof parsed.taskLaneAnchorPromptBaseHash === "string" && parsed.taskLaneAnchorPromptBaseHash.trim()
          ? { taskLaneAnchorPromptBaseHash: parsed.taskLaneAnchorPromptBaseHash.trim().slice(0, 16) }
          : {}),
        ...(typeof parsed.taskLaneToolSpecEvery === "number" && Number.isFinite(parsed.taskLaneToolSpecEvery)
          ? { taskLaneToolSpecEvery: Math.max(0, Math.min(50, Math.trunc(parsed.taskLaneToolSpecEvery))) }
          : {}),
        ...(typeof parsed.proactiveWorkspaceTools === "boolean" ? { proactiveWorkspaceTools: parsed.proactiveWorkspaceTools } : {}),
        ...(typeof parsed.toolBridgeExtraNote === "string" ? { toolBridgeExtraNote: parsed.toolBridgeExtraNote } : {}),
        ...(parsed.sanitizeClientSystemPrompt !== undefined
          ? { sanitizeClientSystemPrompt: parseSanitizeClientSystemPromptMode(parsed.sanitizeClientSystemPrompt) }
          : {}),
        ...(parsed.toolBridgeMode !== undefined
          ? { toolBridgeMode: parseToolBridgeMode(parsed.toolBridgeMode) }
          : {}),
        ...(parsed.showRoutedModelInThinking !== undefined
          ? { showRoutedModelInThinking: parseRoutedModelThinkingMode(parsed.showRoutedModelInThinking) }
          : {}),
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    let backupPath: string | undefined;
    try {
      const candidate = `${stateFilePath}.corrupt.${Date.now()}`;
      copyFileSync(stateFilePath, candidate);
      try {
        chmodSync(candidate, 0o600);
      } catch { }
      backupPath = candidate;
    } catch {
      // Best-effort backup only (e.g. if read-only / EACCES)
    }
    console.error(
      `[pool-state] Failed to read/parse ${stateFilePath} (${message});${backupPath ? ` backed up to ${backupPath};` : ""} refusing to overwrite existing state file with .env bootstrap.`,
    );
    return { kind: "corrupt", error: message, ...(backupPath ? { backupPath } : {}) };
  }
}

/**
 * Reads and validates `${dataDir}/pool-state.json`. Returns `null` if missing or unreadable/corrupt.
 */
export function loadPoolStateFromDisk(stateFilePath: string): PersistedPoolState | null {
  const res = loadPoolStateDetailed(stateFilePath);
  return res.kind === "ok" ? res.state : null;
}

/**
 * Debounced, serialized, same-directory POSIX-atomic writer for `${dataDir}/pool-state.json`.
 * Eliminates Docker single-file bind-mount `EBUSY -> O_TRUNC` corruption risk and coalesces
 * 100-account batch/quota-sync write storms into a single non-blocking async rename.
 */
export class PoolStateWriter {
  readonly filePath: string;
  private readonly debounceMs: number;
  private readonly envFilePath?: string;
  private readonly envMirrorDebounceMs: number;
  private pendingState: PersistedPoolState | null = null;
  private timer: NodeJS.Timeout | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private pendingEnvMirrorState: PersistedPoolState | null = null;
  private envMirrorTimer: NodeJS.Timeout | null = null;
  private envMirrorChain: Promise<void> = Promise.resolve();
  private tmpSeq = 0;
  private writeEpoch = 0;
  private asyncWriteInFlight = false;
  private envMirrorEpoch = 0;
  private writeCount = 0;
  private envMirrorWriteCount = 0;
  private lastError: string | null = null;

  constructor(filePath: string, debounceOrOpts: number | PoolStateWriterOptions = DEFAULT_DEBOUNCE_MS) {
    this.filePath = filePath;
    if (typeof debounceOrOpts === "number") {
      this.debounceMs = Math.max(0, debounceOrOpts);
      this.envMirrorDebounceMs = DEFAULT_ENV_MIRROR_DEBOUNCE_MS;
    } else {
      this.debounceMs = Math.max(0, debounceOrOpts.debounceMs ?? DEFAULT_DEBOUNCE_MS);
      this.envFilePath = debounceOrOpts.envFilePath;
      this.envMirrorDebounceMs = Math.max(0, debounceOrOpts.envMirrorDebounceMs ?? DEFAULT_ENV_MIRROR_DEBOUNCE_MS);
    }
  }

  getWriteCount(): number {
    return this.writeCount;
  }

  getEnvMirrorWriteCount(): number {
    return this.envMirrorWriteCount;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  schedule(state: PersistedPoolState, opts?: { mirrorToEnv?: boolean }): void {
    this.pendingState = state;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        const toWrite = this.pendingState;
        this.pendingState = null;
        if (!toWrite) return;
        this.enqueueAsyncWrite(toWrite);
      }, this.debounceMs);
      this.timer.unref?.();
    }

    if (opts?.mirrorToEnv && this.envFilePath) {
      this.pendingEnvMirrorState = state;
      if (!this.envMirrorTimer) {
        this.envMirrorTimer = setTimeout(() => {
          this.envMirrorTimer = null;
          const toMirror = this.pendingEnvMirrorState;
          this.pendingEnvMirrorState = null;
          if (!toMirror) return;
          this.enqueueAsyncEnvMirror(toMirror);
        }, this.envMirrorDebounceMs);
        this.envMirrorTimer.unref?.();
      }
    }
  }

  private enqueueAsyncWrite(state: PersistedPoolState): void {
    const json = `${JSON.stringify(state, null, 2)}\n`;
    const seq = ++this.tmpSeq;
    const epoch = ++this.writeEpoch;
    const dir = path.dirname(this.filePath);
    const tmpPath = `${this.filePath}.${process.pid}.${seq}.tmp`;
    this.writeChain = this.writeChain
      .then(async () => {
        if (epoch !== this.writeEpoch) return;
        this.asyncWriteInFlight = true;
        try {
          await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 });
          await fsPromises.writeFile(tmpPath, json, { encoding: "utf8", mode: 0o600 });
          try {
            await fsPromises.chmod(tmpPath, 0o600);
          } catch {
            // Non-POSIX filesystems
          }
          if (epoch !== this.writeEpoch) {
            try {
              await fsPromises.unlink(tmpPath);
            } catch {
              // Ignore cleanup errors
            }
            return;
          }
          await fsPromises.rename(tmpPath, this.filePath);
          this.writeCount += 1;
          this.lastError = null;
        } finally {
          this.asyncWriteInFlight = false;
        }
      })
      .catch(async (err) => {
        try {
          await fsPromises.unlink(tmpPath);
        } catch {
          // Ignore cleanup errors
        }
        const code = (err as NodeJS.ErrnoException)?.code;
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = code === "EACCES"
          ? `Permission denied writing ${this.filePath} (run: chown -R 1000:1000 data)`
          : msg;
        console.warn(
          `[pool-state] Failed to persist ${this.filePath}${code === "EACCES" ? " (check chown -R 1000:1000 data)" : ""}:`,
          msg,
        );
      });
  }

  private enqueueAsyncEnvMirror(state: PersistedPoolState): void {
    if (!this.envFilePath) return;
    const envPath = this.envFilePath;
    const epoch = ++this.envMirrorEpoch;
    this.envMirrorChain = this.envMirrorChain
      .then(async () => {
        if (epoch !== this.envMirrorEpoch) return;
        const ok = await mirrorPoolConfigToEnvFileAsync(envPath, state);
        if (ok) this.envMirrorWriteCount += 1;
      })
      .catch(() => {
        // Best-effort mirror only; never fail or crash when `.env` is read-only.
      });
  }

  /** Waits for any scheduled + in-flight async `.env` mirror writes to settle. */
  async flushEnvMirrorAsync(): Promise<void> {
    if (this.envMirrorTimer) {
      clearTimeout(this.envMirrorTimer);
      this.envMirrorTimer = null;
    }
    if (this.pendingEnvMirrorState) {
      const toMirror = this.pendingEnvMirrorState;
      this.pendingEnvMirrorState = null;
      this.enqueueAsyncEnvMirror(toMirror);
    }
    await this.envMirrorChain;
  }

  /** Waits for any scheduled + in-flight async writes to settle (useful for tests/diagnostics). */
  async flushAsync(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pendingState) {
      const toWrite = this.pendingState;
      this.pendingState = null;
      this.enqueueAsyncWrite(toWrite);
    }
    await this.writeChain;
    await this.flushEnvMirrorAsync();
  }

  /**
   * Synchronous atomic flush used during graceful process shutdown (`SIGINT`/`SIGTERM`/`dispose`).
   * Guarantees zero state loss even if a debounced write or `.env` mirror has not fired yet.
   */
  flushSync(explicitState?: PersistedPoolState, options?: { skipEnvMirror?: boolean }): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const skipEnvMirror = options?.skipEnvMirror === true;
    const hadPendingEnvMirror = !skipEnvMirror && Boolean(this.envMirrorTimer || this.pendingEnvMirrorState);
    let pendingMirror: PersistedPoolState | null = null;
    if (!skipEnvMirror) {
      if (this.envMirrorTimer) {
        clearTimeout(this.envMirrorTimer);
        this.envMirrorTimer = null;
      }
      pendingMirror = this.pendingEnvMirrorState;
      this.pendingEnvMirrorState = null;
    }

    const state = explicitState ?? this.pendingState;
    this.pendingState = null;
    if (state) {
      this.writeEpoch += 1;
      const dir = path.dirname(this.filePath);
      const tmpPath = `${this.filePath}.${process.pid}.${++this.tmpSeq}.sync.tmp`;
      const json = `${JSON.stringify(state, null, 2)}\n`;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(tmpPath, json, { encoding: "utf8", mode: 0o600 });
        try {
          chmodSync(tmpPath, 0o600);
        } catch {
          // Non-POSIX
        }
        renameSync(tmpPath, this.filePath);
        this.writeCount += 1;
        this.lastError = null;
        // If a libuv async write was already mid-rename when flushSync ran, enqueue a trailing
        // reconciliation write at the tail of writeChain so an older rename can never clobber `state`.
        if (this.asyncWriteInFlight) {
          const syncEpoch = this.writeEpoch;
          this.writeChain = this.writeChain.then(async () => {
            if (syncEpoch !== this.writeEpoch) return;
            this.asyncWriteInFlight = true;
            const reconcileTmp = `${this.filePath}.${process.pid}.${++this.tmpSeq}.reconcile.tmp`;
            try {
              await fsPromises.writeFile(reconcileTmp, json, { encoding: "utf8", mode: 0o600 });
              try {
                await fsPromises.chmod(reconcileTmp, 0o600);
              } catch {
                // Non-POSIX filesystems
              }
              if (syncEpoch !== this.writeEpoch) {
                try {
                  await fsPromises.unlink(reconcileTmp);
                } catch { }
                return;
              }
              await fsPromises.rename(reconcileTmp, this.filePath);
            } catch {
              try {
                await fsPromises.unlink(reconcileTmp);
              } catch { }
            } finally {
              this.asyncWriteInFlight = false;
            }
          });
        }
      } catch (err) {
        try {
          unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors
        }
        const code = (err as NodeJS.ErrnoException)?.code;
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = code === "EACCES"
          ? `Permission denied writing ${this.filePath} (run: chown -R 1000:1000 data)`
          : msg;
        console.warn(
          `[pool-state] Sync flush failed for ${this.filePath}${code === "EACCES" ? " (check chown -R 1000:1000 data)" : ""}:`,
          msg,
        );
      }
    }

    if (hadPendingEnvMirror && this.envFilePath) {
      const mirrorState = explicitState ?? pendingMirror;
      if (mirrorState) {
        this.envMirrorEpoch += 1;
        if (mirrorPoolConfigToEnvFileSyncBestEffort(this.envFilePath, mirrorState)) {
          this.envMirrorWriteCount += 1;
        }
      }
    }
  }
}
