/**
 * Native Outpost Session Pool.
 *
 * Manages parked per-conversation WebSockets for AWS Quick native `putOutpost` MCP tool turns so
 * client `tool_result` continuations resume directly on the same live WebSocket without losing
 * tool call state, while enforcing idle TTLs, liveness pings, 12m OAuth `token_refresh`,
 * per-slot WS ceilings, and best-effort `unregisterOutpost` + `session_delete` cleanup.
 */

import WebSocket from "ws";
import { resolveOAuthAccessToken } from "../../aws-quick/oauth-token-store.js";
import { unregisterOutpost } from "../../aws-quick/outpost-registry-api.js";
import { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import { retireOAuthTaskSessionAsync } from "../../aws-quick/scheduled-anchor.js";
import type { QuickFrameDecoder, QuickFrameEncoder } from "../../aws-quick/ws-transport.js";
import type { QuickAttachment } from "../media-utils.js";
import type { NormalizedToolResult } from "../types.js";

export const NATIVE_PARKED_PING_MS = 25_000;
export const NATIVE_PARKED_IDLE_TTL_MS = 15 * 60 * 1000;
export const NATIVE_PARKED_TOKEN_REFRESH_MS = 12 * 60 * 1000;
export const MAX_PARKED_NATIVE_SESSIONS_PER_SLOT = 2;
/**
 * AWS Quick enforces a hard per-account limit of 2 concurrent in-flight agent runs.
 * A parked native outpost WS waiting for `tool_result` still holds an active server-side run,
 * so before starting a fresh turn we evict the oldest idle parked session whenever
 * `busy + parked + 1 > MAX_CONCURRENT_NATIVE_RUNS_PER_SLOT`.
 */
export const MAX_CONCURRENT_NATIVE_RUNS_PER_SLOT = 2;

export interface NativeOutpostSession {
  key: string;
  scope: string;
  conversationKey: string;
  slotId: string;
  apiKey: string;
  proxyUrl?: string;
  ws: WebSocket;
  encodeFrame: QuickFrameEncoder;
  decodeFrame: QuickFrameDecoder;
  outpostId: string;
  threadId: string;
  workingSessionId: string;
  deviceName: string;
  registeredFingerprint: string;
  pendingToolCallIds: string[];
  knownAttachments?: QuickAttachment[];
  lastPrefixHash?: string;
  allowTaskStreamScope: boolean;
  isIncognito: boolean;
  expiresAt: number;
  lastUsedAt: number;
  busy: boolean;
  pingTimer?: NodeJS.Timeout;
  idleTimer?: NodeJS.Timeout;
  tokenRefreshTimer?: NodeJS.Timeout;
  dead: boolean;
  /** Internal idle listener references detached cleanly on borrow or retire. */
  idleListeners?: {
    onClose: () => void;
    onError: () => void;
    onPong: () => void;
    onMessage: () => void;
  };
}

export interface BorrowForToolResultsOptions {
  scope?: string;
  conversationKey?: string;
  slotId: string;
  trailingToolResults: readonly NormalizedToolResult[];
  priorPrefixHash?: string;
}

export interface ParkNativeOutpostSessionOptions {
  pendingToolCallIds: string[];
  nextPrefixHash?: string;
  knownAttachments?: readonly QuickAttachment[];
}

export interface NativeOutpostSessionPoolOptions {
  idleTtlMs?: number;
  pingIntervalMs?: number;
  tokenRefreshMs?: number;
  maxPerSlot?: number;
  unregisterFn?: typeof unregisterOutpost;
}

const noopWsErrorListener = () => {};

function safeDetachIdleWatchdog(session: NativeOutpostSession): void {
  if (session.pingTimer) {
    clearInterval(session.pingTimer);
    session.pingTimer = undefined;
  }
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
  }
  if (session.tokenRefreshTimer) {
    clearInterval(session.tokenRefreshTimer);
    session.tokenRefreshTimer = undefined;
  }
  if (session.idleListeners) {
    const { onClose, onError, onPong, onMessage } = session.idleListeners;
    if (!session.ws.listeners("error").includes(noopWsErrorListener)) {
      session.ws.on("error", noopWsErrorListener);
    }
    session.ws.off("close", onClose);
    session.ws.off("error", onError);
    session.ws.off("pong", onPong);
    session.ws.off("message", onMessage);
    session.idleListeners = undefined;
  }
}

const MAX_SLOT_ALIAS_ENTRIES = 512;

export class NativeOutpostSessionPool {
  private readonly sessions = new Map<string, NativeOutpostSession>();
  private readonly retiredSessions = new WeakSet<NativeOutpostSession>();
  private readonly invalidatingBusySessions = new Set<NativeOutpostSession>();
  private readonly slotIdAliases = new Map<string, string>();
  private readonly slotApiKeys = new Map<string, string>();
  private readonly slotGens = new Map<string, number>();
  private globalGen = 0;
  private readonly idleTtlMs: number;
  private readonly pingIntervalMs: number;
  private readonly tokenRefreshMs: number;
  private readonly maxPerSlot: number;
  private readonly unregisterFn: typeof unregisterOutpost;
  private readonly hasCustomUnregisterFn: boolean;
  private readonly pendingCleanups = new Set<Promise<void>>();

  constructor(opts?: NativeOutpostSessionPoolOptions) {
    this.idleTtlMs =
      opts?.idleTtlMs && opts.idleTtlMs > 0 ? opts.idleTtlMs : NATIVE_PARKED_IDLE_TTL_MS;
    this.pingIntervalMs =
      opts?.pingIntervalMs && opts.pingIntervalMs > 0 ? opts.pingIntervalMs : NATIVE_PARKED_PING_MS;
    this.tokenRefreshMs =
      opts?.tokenRefreshMs && opts.tokenRefreshMs > 0
        ? opts.tokenRefreshMs
        : NATIVE_PARKED_TOKEN_REFRESH_MS;
    this.maxPerSlot =
      opts?.maxPerSlot && opts.maxPerSlot > 0 ? Math.trunc(opts.maxPerSlot) : MAX_PARKED_NATIVE_SESSIONS_PER_SLOT;
    this.unregisterFn = opts?.unregisterFn ?? unregisterOutpost;
    this.hasCustomUnregisterFn = Boolean(opts?.unregisterFn);
  }

  /**
   * Follows any OAuth refresh-token `rekeySlot` alias chain to the canonical `slotId`.
   */
  resolveSlotId(slotId: string): string {
    let cur = slotId;
    const seen = new Set<string>();
    while (this.slotIdAliases.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = this.slotIdAliases.get(cur)!;
    }
    return cur;
  }

  /**
   * Captures the current `{ global, slot }` invalidation generation before an async WS dial.
   */
  getGeneration(rawSlotId: string): { global: number; slot: number } {
    const slotId = this.resolveSlotId(rawSlotId);
    return {
      global: this.globalGen,
      slot: this.slotGens.get(slotId) ?? 0,
    };
  }

  /**
   * Returns `true` if `invalidateSlot` or `invalidateAll`/`disposeAll` occurred since `captured`.
   */
  isGenerationStale(rawSlotId: string, captured: { global: number; slot: number }): boolean {
    const cur = this.getGeneration(rawSlotId);
    return cur.global !== captured.global || cur.slot !== captured.slot;
  }

  /**
   * Registers an in-flight Path 2 native outpost session (`busy: true`) so `ensureRunCapacityForSlot`,
   * `stats()`, `rekeySlot()`, `invalidateSlot()`, and `invalidateAll()` accurately account for live
   * Path 2 streams against AWS Quick's 2-run/account cap.
   */
  registerBusy(session: NativeOutpostSession): void {
    const resolvedSlotId = this.resolveSlotId(session.slotId);
    if (resolvedSlotId !== session.slotId) {
      session.slotId = resolvedSlotId;
    }
    const latestKey = this.slotApiKeys.get(resolvedSlotId);
    if (latestKey) {
      session.apiKey = latestKey;
    }
    if (this.retiredSessions.has(session)) return;
    if (session.dead) {
      this.invalidatingBusySessions.add(session);
      return;
    }
    session.busy = true;
    session.lastUsedAt = Date.now();
    this.sessions.delete(session.key);
    this.sessions.set(session.key, session);
  }

  /**
   * Matches an idle, non-dead, open native session belonging to `(slotId, scope)` whose
   * `pendingToolCallIds` has exact set equality with `trailingToolResults.map(r => r.toolCallId)`.
   * If a matching session's `pendingToolCallIds` is a strict superset of the returned tool results,
   * retires that parked session immediately and returns `null` so Turn 2 cold-imports via Path 2
   * instead of hanging 60s waiting for unreturned sibling tool calls.
   */
  borrowForToolResults(opts: BorrowForToolResultsOptions): NativeOutpostSession | null {
    if (!opts.trailingToolResults || opts.trailingToolResults.length === 0) return null;
    const uniqueRequestedIds = new Set<string>();
    for (const r of opts.trailingToolResults) {
      const id = (r.toolCallId || "").trim();
      if (id) uniqueRequestedIds.add(id);
    }
    if (uniqueRequestedIds.size === 0) return null;

    const resolvedSlotId = this.resolveSlotId(opts.slotId);
    const targetScope = opts.scope || "default";
    const targetConv = opts.conversationKey || "";
    const now = Date.now();

    let best: NativeOutpostSession | null = null;
    let bestScore = -1;

    for (const session of Array.from(this.sessions.values())) {
      if (session.dead || session.busy) continue;
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.retireSession(session, false);
        continue;
      }
      if (session.expiresAt <= now) {
        this.retireSession(session, session.isIncognito);
        continue;
      }
      if (this.resolveSlotId(session.slotId) !== resolvedSlotId || session.scope !== targetScope) continue;
      if (session.pendingToolCallIds.length === 0) continue;

      const pendingSet = new Set(session.pendingToolCallIds);
      const allRequestedInPending = Array.from(uniqueRequestedIds).every((id) => pendingSet.has(id));
      if (!allRequestedInPending) continue;
      if (uniqueRequestedIds.size < pendingSet.size) {
        this.retireSession(session, session.isIncognito);
        continue;
      }
      if (uniqueRequestedIds.size !== pendingSet.size) continue;

      let score = 1;
      if (targetConv && session.conversationKey === targetConv) score += 4;
      if (opts.priorPrefixHash && session.lastPrefixHash === opts.priorPrefixHash) score += 2;
      if (!best || score > bestScore || (score === bestScore && session.lastUsedAt > best.lastUsedAt)) {
        best = session;
        bestScore = score;
      }
    }

    if (!best) return null;

    safeDetachIdleWatchdog(best);
    best.busy = true;
    best.lastUsedAt = now;
    return best;
  }

  /**
   * Parks an open native outpost session awaiting client `tool_result` continuations.
   * Attaches 25s ping watchdog, 15m idle TTL, and 12m OAuth `token_refresh`, while enforcing
   * at most `maxPerSlot` (default 2) parked native sessions per slot (evicting LRU cleanly).
   */
  park(session: NativeOutpostSession, opts: ParkNativeOutpostSessionOptions): void {
    const resolvedSlotId = this.resolveSlotId(session.slotId);
    if (resolvedSlotId !== session.slotId) {
      session.slotId = resolvedSlotId;
    }
    const latestKey = this.slotApiKeys.get(resolvedSlotId);
    if (latestKey) {
      session.apiKey = latestKey;
    }
    session.pendingToolCallIds = Array.from(
      new Set(opts.pendingToolCallIds.map((id) => id.trim()).filter(Boolean)),
    );
    if (opts.knownAttachments !== undefined) {
      session.knownAttachments = [...opts.knownAttachments];
    }
    if (session.dead) {
      this.retireSession(session, true);
      return;
    }
    if (session.ws.readyState !== WebSocket.OPEN) {
      this.retireSession(session, session.isIncognito);
      return;
    }

    safeDetachIdleWatchdog(session);

    const now = Date.now();
    session.busy = false;
    if (opts.nextPrefixHash !== undefined) {
      session.lastPrefixHash = opts.nextPrefixHash;
    }
    session.lastUsedAt = now;
    session.expiresAt = now + this.idleTtlMs;

    // Refresh insertion order for deterministic LRU semantics.
    this.sessions.delete(session.key);
    this.sessions.set(session.key, session);

    // Enforce max parked native sessions per slot (evict LRU idle sessions first).
    this.enforcePerSlotCap(session.slotId, session.key);

    if (session.dead || session.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    let missedPongs = 0;
    const onClose = () => {
      if (!session.busy && !session.dead) {
        this.retireSession(session, false);
      }
    };
    const onError = () => {
      if (!session.busy && !session.dead) {
        this.retireSession(session, false);
      }
    };
    const onPong = () => {
      missedPongs = 0;
    };
    const onMessage = () => {
      missedPongs = 0;
    };

    session.idleListeners = { onClose, onError, onPong, onMessage };
    session.ws.on("close", onClose);
    session.ws.on("error", onError);
    session.ws.on("pong", onPong);
    session.ws.on("message", onMessage);

    session.pingTimer = setInterval(() => {
      if (session.dead || session.busy) return;
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.retireSession(session, false);
        return;
      }
      if (missedPongs >= 2) {
        session.ws.on("error", noopWsErrorListener);
        try {
          session.ws.terminate();
        } catch {}
        this.retireSession(session, false);
        return;
      }
      missedPongs += 1;
      try {
        session.ws.ping();
        session.ws.send(
          session.encodeFrame({
            type: "ping",
            payload: { timestamp: Date.now() },
          }),
        );
      } catch {
        this.retireSession(session, false);
      }
    }, this.pingIntervalMs);
    session.pingTimer.unref?.();

    session.idleTimer = setTimeout(() => {
      if (!session.dead && !session.busy) {
        this.retireSession(session, session.isIncognito);
      }
    }, this.idleTtlMs);
    session.idleTimer.unref?.();

    const resolveLiveOAuth = () => {
      try {
        const parsed = parseQuickCredential(session.apiKey);
        return parsed.mode === "oauth" ? parsed.oauth : undefined;
      } catch {
        return undefined;
      }
    };

    if (resolveLiveOAuth()) {
      const myRefreshTimer = setInterval(() => {
        if (session.dead || session.busy) return;
        if (session.ws.readyState !== WebSocket.OPEN) {
          this.retireSession(session, false);
          return;
        }
        const liveOAuth = resolveLiveOAuth();
        if (!liveOAuth) return;
        void resolveOAuthAccessToken(liveOAuth, false, session.proxyUrl)
          .then(({ accessToken }) => {
            if (
              !session.dead &&
              !session.busy &&
              session.ws.readyState === WebSocket.OPEN &&
              session.tokenRefreshTimer === myRefreshTimer
            ) {
              session.ws.send(session.encodeFrame({ type: "token_refresh", token: accessToken }));
            }
          })
          .catch(() => {
            if (!session.dead && !session.busy && session.tokenRefreshTimer === myRefreshTimer) {
              this.retireSession(session, false);
            }
          });
      }, this.tokenRefreshMs);
      myRefreshTimer.unref?.();
      session.tokenRefreshTimer = myRefreshTimer;
    }
  }

  private enforcePerSlotCap(slotId: string, keepKey: string): void {
    const parkedForSlot: NativeOutpostSession[] = [];
    for (const s of this.sessions.values()) {
      if (!s.dead && !s.busy && s.slotId === slotId) {
        parkedForSlot.push(s);
      }
    }
    if (parkedForSlot.length <= this.maxPerSlot) return;

    parkedForSlot.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    let excess = parkedForSlot.length - this.maxPerSlot;
    for (const victim of parkedForSlot) {
      if (excess <= 0) break;
      if (victim.key === keepKey) continue;
      this.retireSession(victim, true);
      excess -= 1;
    }
  }

  /**
   * Evicts the oldest idle parked native session for `slotId` to free a WebSocket / agent-run slot.
   * Returns `true` if a session was evicted.
   */
  evictOldestIdleForSlot(rawSlotId: string): boolean {
    const slotId = this.resolveSlotId(rawSlotId);
    let oldest: NativeOutpostSession | null = null;
    for (const s of this.sessions.values()) {
      if (s.dead || s.busy || this.resolveSlotId(s.slotId) !== slotId) continue;
      if (!oldest || s.lastUsedAt < oldest.lastUsedAt) {
        oldest = s;
      }
    }
    if (!oldest) return false;
    this.retireSession(oldest, true);
    return true;
  }

  /**
   * Ensures `slotId` has free AWS Quick server-side agent-run capacity before starting a fresh
   * native turn (AWS Quick silently queues the 3rd concurrent run on a single account).
   * Evicts oldest idle parked session(s) until `busy + parked + 1 <= maxConcurrentRuns`.
   * Returns the number of evicted parked sessions.
   */
  ensureRunCapacityForSlot(
    rawSlotId: string,
    maxConcurrentRuns = MAX_CONCURRENT_NATIVE_RUNS_PER_SLOT,
  ): number {
    const slotId = this.resolveSlotId(rawSlotId);
    let evicted = 0;
    while (true) {
      let liveForSlot = 0;
      let hasIdle = false;
      for (const s of this.sessions.values()) {
        if (s.dead || this.resolveSlotId(s.slotId) !== slotId) continue;
        liveForSlot += 1;
        if (!s.busy) hasIdle = true;
      }
      if (liveForSlot + 1 <= maxConcurrentRuns || !hasIdle) break;
      if (!this.evictOldestIdleForSlot(slotId)) break;
      evicted += 1;
    }
    return evicted;
  }

  /**
   * Cleanly retires a native outpost session: detaches timers/listeners, sends `stop_generation`
   * when awaiting pending tool calls (immediately freeing AWS Quick's server-side 2-run slot),
   * optionally sends `session_delete`, closes the WebSocket, and fires best-effort background
   * `unregisterOutpost` (never throws, tracked for graceful shutdown).
   */
  retireSession(session: NativeOutpostSession, deleteCloudSession = true): void {
    if (this.retiredSessions.has(session)) return;
    this.retiredSessions.add(session);
    this.invalidatingBusySessions.delete(session);
    session.dead = true;
    session.busy = false;
    this.sessions.delete(session.key);
    safeDetachIdleWatchdog(session);

    const wsWasOpen = session.ws.readyState === WebSocket.OPEN;
    if (!session.ws.listeners("error").includes(noopWsErrorListener)) {
      session.ws.on("error", noopWsErrorListener);
    }
    if (wsWasOpen && session.threadId) {
      if (session.pendingToolCallIds.length > 0) {
        try {
          session.ws.send(
            session.encodeFrame({
              type: "stop_generation",
              payload: { thread_id: session.threadId },
            }),
          );
        } catch {}
      }
      if (deleteCloudSession) {
        try {
          session.ws.send(
            session.encodeFrame({
              type: "session_delete",
              payload: { session_id: session.threadId },
            }),
          );
        } catch {}
      }
    }

    const waitClosePromise =
      wsWasOpen
        ? new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(t);
              session.ws.off("close", finish);
              resolve();
            };
            const t = setTimeout(finish, 400);
            t.unref?.();
            session.ws.once("close", finish);
          })
        : Promise.resolve();

    try {
      session.ws.close();
    } catch {}

    const shouldRetireScheduledTaskSession =
      deleteCloudSession &&
      Boolean(session.threadId) &&
      session.threadId.startsWith("scheduled-") &&
      !this.hasCustomUnregisterFn;

    if ((session.outpostId || shouldRetireScheduledTaskSession) && session.apiKey) {
      try {
        const parsed = parseQuickCredential(session.apiKey);
        if (parsed.mode === "oauth" && parsed.oauth) {
          const oauthCred = parsed.oauth;
          if (shouldRetireScheduledTaskSession) {
            retireOAuthTaskSessionAsync(oauthCred, session.threadId, session.proxyUrl);
          }
          if (session.outpostId) {
            const p = waitClosePromise
              .then(() => this.unregisterFn(oauthCred, session.outpostId, session.proxyUrl))
              .then(() => undefined)
              .catch(() => undefined);
            this.pendingCleanups.add(p);
            void p.finally(() => this.pendingCleanups.delete(p));
          }
        }
      } catch {
        // Never throw during background outpost cleanup
      }
    }
  }

  /**
   * Migrates tracked sessions and records a slot-ID alias when an OAuth slot's refresh token rotates
   * (including mid-dial before `registerBusy`).
   */
  rekeySlot(oldSlotId: string, newSlotId: string, newApiKey?: string): void {
    if (!oldSlotId || !newSlotId || oldSlotId === newSlotId) return;
    this.slotIdAliases.delete(newSlotId);
    for (const [k, v] of this.slotIdAliases.entries()) {
      if (v === oldSlotId) {
        if (k === newSlotId) this.slotIdAliases.delete(k);
        else this.slotIdAliases.set(k, newSlotId);
      }
    }
    while (this.slotIdAliases.size >= MAX_SLOT_ALIAS_ENTRIES) {
      const oldest = this.slotIdAliases.keys().next().value;
      if (oldest === undefined) break;
      this.slotIdAliases.delete(oldest);
    }
    this.slotIdAliases.set(oldSlotId, newSlotId);

    const prevKey = this.slotApiKeys.get(oldSlotId);
    this.slotApiKeys.delete(oldSlotId);
    const effectiveKey = newApiKey || prevKey;
    if (effectiveKey) {
      this.slotApiKeys.delete(newSlotId);
      while (this.slotApiKeys.size >= MAX_SLOT_ALIAS_ENTRIES) {
        const oldest = this.slotApiKeys.keys().next().value;
        if (oldest === undefined) break;
        this.slotApiKeys.delete(oldest);
      }
      this.slotApiKeys.set(newSlotId, effectiveKey);
    }

    const prevGen = this.slotGens.get(oldSlotId);
    if (prevGen !== undefined) {
      this.slotGens.delete(oldSlotId);
      this.slotGens.set(newSlotId, Math.max(this.slotGens.get(newSlotId) ?? 0, prevGen));
    }

    for (const s of this.sessions.values()) {
      if (s.slotId !== oldSlotId) continue;
      s.slotId = newSlotId;
      if (effectiveKey) s.apiKey = effectiveKey;
    }
    for (const s of this.invalidatingBusySessions) {
      if (s.slotId !== oldSlotId) continue;
      s.slotId = newSlotId;
      if (effectiveKey) s.apiKey = effectiveKey;
    }
  }

  /**
   * Retires all idle sessions for `slotId`, bumps the slot generation so any mid-dial Path 2 turn
   * will not park stale state, and marks any busy sessions dead so they retire on completion.
   */
  invalidateSlot(rawSlotId: string): number {
    const slotId = this.resolveSlotId(rawSlotId);
    const nextGen = (this.slotGens.get(slotId) ?? 0) + 1;
    this.slotGens.delete(slotId);
    while (this.slotGens.size >= MAX_SLOT_ALIAS_ENTRIES) {
      const oldest = this.slotGens.keys().next().value;
      if (oldest === undefined) break;
      this.slotGens.delete(oldest);
    }
    this.slotGens.set(slotId, nextGen);

    let count = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (this.resolveSlotId(session.slotId) !== slotId) continue;
      count += 1;
      if (session.busy) {
        this.sessions.delete(session.key);
        session.dead = true;
        this.invalidatingBusySessions.add(session);
      } else {
        this.retireSession(session, true);
      }
    }
    return count;
  }

  /**
   * Non-destructively invalidates all tracked native outpost sessions across all slots:
   * bumps `globalGen` (fencing mid-dial turns), immediately retires idle (`!s.busy`) sessions,
   * and marks in-flight (`s.busy`) sessions `s.dead = true` so active streaming turns finish
   * cleanly and auto-retire on completion instead of being killed mid-stream.
   */
  invalidateAll(): number {
    this.globalGen += 1;
    let count = 0;
    for (const session of Array.from(this.sessions.values())) {
      count += 1;
      if (session.busy) {
        this.sessions.delete(session.key);
        session.dead = true;
        this.invalidatingBusySessions.add(session);
      } else {
        this.retireSession(session, true);
      }
    }
    return count;
  }

  stats(): { parkedNativeSessions: number; busyNativeSessions: number } {
    let parked = 0;
    let busy = 0;
    for (const s of this.sessions.values()) {
      if (s.dead) continue;
      if (s.busy) busy += 1;
      else if (s.ws.readyState === WebSocket.OPEN) parked += 1;
    }
    return { parkedNativeSessions: parked, busyNativeSessions: busy };
  }

  async disposeAll(timeoutMs = 4_000): Promise<void> {
    this.globalGen += 1;
    for (const session of Array.from(this.sessions.values())) {
      this.retireSession(session, true);
    }
    for (const busySession of Array.from(this.invalidatingBusySessions)) {
      this.retireSession(busySession, true);
    }
    this.sessions.clear();
    this.invalidatingBusySessions.clear();
    if (this.pendingCleanups.size > 0) {
      const all = Promise.allSettled(Array.from(this.pendingCleanups));
      if (timeoutMs > 0) {
        await Promise.race([
          all,
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, timeoutMs);
            t.unref?.();
          }),
        ]);
      } else {
        await all;
      }
    }
  }
}
