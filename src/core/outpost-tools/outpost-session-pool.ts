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
import type { QuickFrameDecoder, QuickFrameEncoder } from "../../aws-quick/ws-transport.js";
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
    session.ws.off("close", onClose);
    session.ws.off("error", onError);
    session.ws.off("pong", onPong);
    session.ws.off("message", onMessage);
    session.idleListeners = undefined;
  }
}

export class NativeOutpostSessionPool {
  private readonly sessions = new Map<string, NativeOutpostSession>();
  private readonly idleTtlMs: number;
  private readonly pingIntervalMs: number;
  private readonly tokenRefreshMs: number;
  private readonly maxPerSlot: number;
  private readonly unregisterFn: typeof unregisterOutpost;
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
  }

  /**
   * Matches an idle, non-dead, open native session belonging to `(slotId, scope)` whose
   * `pendingToolCallIds` covers ALL `trailingToolResults.map(r => r.toolCallId)`.
   * Marks the matched session `busy = true`, detaches idle listeners/timers, and returns it.
   */
  borrowForToolResults(opts: BorrowForToolResultsOptions): NativeOutpostSession | null {
    if (!opts.trailingToolResults || opts.trailingToolResults.length === 0) return null;
    const requestedIds: string[] = [];
    for (const r of opts.trailingToolResults) {
      const id = (r.toolCallId || "").trim();
      if (id) requestedIds.push(id);
    }
    if (requestedIds.length === 0) return null;

    const targetScope = opts.scope || "default";
    const targetConv = opts.conversationKey || "";
    const now = Date.now();

    let best: NativeOutpostSession | null = null;
    let bestScore = -1;

    for (const session of this.sessions.values()) {
      if (session.dead || session.busy) continue;
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.retireSession(session, false);
        continue;
      }
      if (session.expiresAt <= now) {
        this.retireSession(session, session.isIncognito);
        continue;
      }
      if (session.slotId !== opts.slotId || session.scope !== targetScope) continue;
      if (session.pendingToolCallIds.length === 0) continue;

      const pendingSet = new Set(session.pendingToolCallIds);
      const coversAll = requestedIds.every((id) => pendingSet.has(id));
      if (!coversAll) continue;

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
    if (session.dead || session.ws.readyState !== WebSocket.OPEN) {
      this.retireSession(session, session.isIncognito);
      return;
    }

    safeDetachIdleWatchdog(session);

    const now = Date.now();
    session.busy = false;
    session.pendingToolCallIds = Array.from(
      new Set(opts.pendingToolCallIds.map((id) => id.trim()).filter(Boolean)),
    );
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
  evictOldestIdleForSlot(slotId: string): boolean {
    let oldest: NativeOutpostSession | null = null;
    for (const s of this.sessions.values()) {
      if (s.dead || s.busy || s.slotId !== slotId) continue;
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
    slotId: string,
    maxConcurrentRuns = MAX_CONCURRENT_NATIVE_RUNS_PER_SLOT,
  ): number {
    let evicted = 0;
    while (true) {
      let liveForSlot = 0;
      let hasIdle = false;
      for (const s of this.sessions.values()) {
        if (s.dead || s.slotId !== slotId) continue;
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
    if (session.dead) return;
    session.dead = true;
    session.busy = false;
    this.sessions.delete(session.key);
    safeDetachIdleWatchdog(session);

    const wsWasOpen = session.ws.readyState === WebSocket.OPEN;
    session.ws.on("error", noopWsErrorListener);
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

    if (session.outpostId && session.apiKey) {
      try {
        const parsed = parseQuickCredential(session.apiKey);
        if (parsed.mode === "oauth" && parsed.oauth) {
          const oauthCred = parsed.oauth;
          const p = waitClosePromise
            .then(() => this.unregisterFn(oauthCred, session.outpostId, session.proxyUrl))
            .then(() => undefined)
            .catch(() => undefined);
          this.pendingCleanups.add(p);
          void p.finally(() => this.pendingCleanups.delete(p));
        }
      } catch {
        // Never throw during background outpost cleanup
      }
    }
  }

  /**
   * Migrates tracked sessions when an OAuth slot's refresh token rotates.
   */
  rekeySlot(oldSlotId: string, newSlotId: string, newApiKey?: string): void {
    if (!oldSlotId || !newSlotId || oldSlotId === newSlotId) return;
    for (const s of this.sessions.values()) {
      if (s.slotId !== oldSlotId) continue;
      s.slotId = newSlotId;
      if (newApiKey) s.apiKey = newApiKey;
    }
  }

  /**
   * Retires all idle sessions for `slotId` and marks any busy sessions dead so they retire
   * immediately when their in-flight turn completes instead of re-parking.
   */
  invalidateSlot(slotId: string): number {
    let count = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.slotId !== slotId) continue;
      count += 1;
      if (session.busy) {
        this.sessions.delete(session.key);
        session.dead = true;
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
    for (const session of Array.from(this.sessions.values())) {
      this.retireSession(session, true);
    }
    this.sessions.clear();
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
