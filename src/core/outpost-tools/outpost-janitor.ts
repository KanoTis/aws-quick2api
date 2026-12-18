/**
 * Background Orphan Outpost Janitor.
 *
 * Clean-room TypeScript implementation for `aws-quick2api`, building upon the publicly documented
 * AWS Quick `listOutposts` / `unregisterOutpost` lifecycle findings from
 * `Jinxuans/AWS-Quick2API` (MIT License).
 *
 * Strictly removes ONLY stale OFFLINE (> 1 hour) virtual outposts created by this gateway
 * (`"gateway"` carrying `mcp__client_tools` OR `"empty"` with `name === outpostId` and empty
 * capabilities). NEVER touches `"official"`, `"other"`, or `"ONLINE"` outposts.
 */

import {
  listOutposts,
  unregisterOutpost,
  type OutpostRecord,
} from "../../aws-quick/outpost-registry-api.js";
import { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import { sleepWithAbort } from "../../aws-quick/oauth-token-store.js";
import { NATIVE_CLIENT_CONNECTOR_NAME } from "./tool-registry.js";

export type OutpostKind = "gateway" | "official" | "empty" | "other";

export const OFFLINE_OUTPOST_MIN_AGE_MS = 3_600_000; // 1 hour
export const DEFAULT_JANITOR_FIRST_RUN_MS = 5 * 60_000;
export const DEFAULT_JANITOR_INTERVAL_MS = 10 * 60_000;
export const DEFAULT_JANITOR_RATE_LIMIT_MS = 1_000;
const MAX_LIST_PAGES_PER_ACCOUNT = 10;

const OFFICIAL_DESKTOP_CAPABILITY_RE =
  /^(?:local_files|filesystem|file_system|shell|terminal|desktop|browser|spotlight|clipboard|screen|applescript|notes|calendar|mail|quick_desktop|mcp__local)$/i;

function extractCapabilityName(cap: unknown): string {
  if (typeof cap === "string") return cap.trim();
  if (cap && typeof cap === "object" && !Array.isArray(cap)) {
    const rec = cap as Record<string, unknown>;
    const raw = rec.name ?? rec.connectorName ?? rec.connector_name ?? rec.id;
    return typeof raw === "string" ? raw.trim() : "";
  }
  return "";
}

/**
 * Classifies an AWS Quick outpost record into:
 * - `"gateway"`: capabilities include `mcp__client_tools`
 * - `"empty"`: `name === outpostId` AND empty capabilities
 * - `"official"`: non-gateway outpost carrying official desktop/local capabilities
 * - `"other"`: any other custom/third-party/unrecognized outpost
 */
export function classifyOutpostRecord(rec: OutpostRecord): OutpostKind {
  const caps = Array.isArray(rec.capabilities) ? rec.capabilities : [];
  const capNames = caps.map(extractCapabilityName).filter(Boolean);

  if (capNames.some((n) => n === NATIVE_CLIENT_CONNECTOR_NAME)) {
    return "gateway";
  }

  if (caps.length === 0) {
    const id = (rec.outpostId || "").trim();
    const name = (rec.name || "").trim();
    if (id && name === id) {
      return "empty";
    }
    return "other";
  }

  if (capNames.some((n) => OFFICIAL_DESKTOP_CAPABILITY_RE.test(n))) {
    return "official";
  }

  return "other";
}

/**
 * Safety predicate determining whether an outpost record may be unregistered by the background janitor.
 *
 * Returns `true` ONLY when ALL hold:
 * 1. `status === "OFFLINE"`
 * 2. `lastSeenAt > 0` and `nowMs - lastSeenAt > 3_600_000` (stale > 1 hour)
 * 3. `classifyOutpostRecord(rec)` is `"gateway"` or `"empty"`
 *
 * NEVER removes `"official"`, `"other"`, or `"ONLINE"` outposts.
 */
export function isRemovableOfflineOutpost(rec: OutpostRecord, nowMs = Date.now()): boolean {
  if (!rec) return false;
  if ((rec.status || "").trim().toUpperCase() !== "OFFLINE") return false;
  if (!(typeof rec.lastSeenAt === "number" && Number.isFinite(rec.lastSeenAt) && rec.lastSeenAt > 0)) {
    return false;
  }
  if (nowMs - rec.lastSeenAt <= OFFLINE_OUTPOST_MIN_AGE_MS) {
    return false;
  }
  const kind = classifyOutpostRecord(rec);
  return kind === "gateway" || kind === "empty";
}

export interface OutpostJanitorAccount {
  slotId: string;
  apiKey: string;
  proxyUrl?: string;
}

export interface OutpostJanitorOptions {
  getAccounts: () => readonly OutpostJanitorAccount[];
  firstRunMs?: number;
  intervalMs?: number;
  rateLimitDelayMs?: number;
  listOutpostsFn?: typeof listOutposts;
  unregisterOutpostFn?: typeof unregisterOutpost;
  nowFn?: () => number;
}

export interface OutpostJanitorSweepSummary {
  scannedAccounts: number;
  removedCount: number;
  abortedOnError: boolean;
  failedAccounts?: number;
}

export class OutpostJanitor {
  private readonly getAccounts: () => readonly OutpostJanitorAccount[];
  private readonly firstRunMs: number;
  private readonly intervalMs: number;
  private readonly rateLimitDelayMs: number;
  private readonly listOutpostsFn: typeof listOutposts;
  private readonly unregisterOutpostFn: typeof unregisterOutpost;
  private readonly nowFn: () => number;

  private firstTimer: NodeJS.Timeout | null = null;
  private recurringTimer: NodeJS.Timeout | null = null;
  private activeAbort: AbortController | null = null;
  private running = false;
  private disposed = false;

  constructor(opts: OutpostJanitorOptions) {
    this.getAccounts = opts.getAccounts;
    this.firstRunMs =
      typeof opts.firstRunMs === "number" && opts.firstRunMs >= 0
        ? opts.firstRunMs
        : DEFAULT_JANITOR_FIRST_RUN_MS;
    this.intervalMs =
      typeof opts.intervalMs === "number" && opts.intervalMs > 0
        ? opts.intervalMs
        : DEFAULT_JANITOR_INTERVAL_MS;
    this.rateLimitDelayMs =
      typeof opts.rateLimitDelayMs === "number" && opts.rateLimitDelayMs >= 0
        ? opts.rateLimitDelayMs
        : DEFAULT_JANITOR_RATE_LIMIT_MS;
    this.listOutpostsFn = opts.listOutpostsFn ?? listOutposts;
    this.unregisterOutpostFn = opts.unregisterOutpostFn ?? unregisterOutpost;
    this.nowFn = opts.nowFn ?? (() => Date.now());
  }

  start(): void {
    if (this.disposed || this.firstTimer || this.recurringTimer) return;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null;
      if (this.disposed) return;
      void this.runSweepOnce().catch(() => {});
      this.recurringTimer = setInterval(() => {
        if (this.disposed) return;
        void this.runSweepOnce().catch(() => {});
      }, this.intervalMs);
      this.recurringTimer.unref?.();
    }, this.firstRunMs);
    this.firstTimer.unref?.();
  }

  async runSweepOnce(externalSignal?: AbortSignal): Promise<OutpostJanitorSweepSummary> {
    if (this.disposed || this.running) {
      return { scannedAccounts: 0, removedCount: 0, abortedOnError: false };
    }
    this.running = true;
    const ac = new AbortController();
    this.activeAbort = ac;

    const onExternalAbort = () => ac.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) ac.abort(externalSignal.reason);
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let scannedAccounts = 0;
    let removedCount = 0;
    let failedAccounts = 0;
    let abortedOnError = false;

    try {
      const accounts = this.getAccounts();
      const seenClients = new Set<string>();

      for (const acc of accounts) {
        if (this.disposed || ac.signal.aborted) break;
        let oauthCred;
        try {
          const parsed = parseQuickCredential(acc.apiKey);
          if (parsed.mode !== "oauth" || !parsed.oauth) continue;
          oauthCred = parsed.oauth;
        } catch {
          continue;
        }
        if (seenClients.has(oauthCred.clientId)) continue;
        seenClients.add(oauthCred.clientId);
        scannedAccounts += 1;

        try {
          let nextToken: string | undefined;
          let page = 0;
          const removableIds: string[] = [];
          const nowMs = this.nowFn();

          while (page < MAX_LIST_PAGES_PER_ACCOUNT && !this.disposed && !ac.signal.aborted) {
            const res = await this.listOutpostsFn(
              oauthCred,
              nextToken ? { nextToken } : undefined,
              acc.proxyUrl,
              ac.signal,
            );
            for (const rec of res.outposts) {
              if (isRemovableOfflineOutpost(rec, nowMs)) {
                removableIds.push(rec.outpostId);
              }
            }
            page += 1;
            if (!res.nextToken || res.nextToken === nextToken) break;
            nextToken = res.nextToken;
          }

          for (let i = 0; i < removableIds.length; i += 1) {
            if (this.disposed || ac.signal.aborted) break;
            const oid = removableIds[i]!;
            await this.unregisterOutpostFn(oauthCred, oid, acc.proxyUrl, ac.signal);
            removedCount += 1;
            if (i + 1 < removableIds.length && this.rateLimitDelayMs > 0) {
              await sleepWithAbort(this.rateLimitDelayMs, ac.signal);
            }
          }
        } catch (err) {
          if (this.disposed || ac.signal.aborted) {
            abortedOnError = true;
            break;
          }
          failedAccounts += 1;
          const httpStatus =
            (err as { httpStatus?: number; status?: number } | undefined)?.httpStatus ??
            (err as { status?: number } | undefined)?.status;
          const msg = err instanceof Error ? err.message : String(err ?? "");
          const isRateLimited =
            httpStatus === 429 || /\b429\b|TooManyRequests|Throttling|rate\s*limit/i.test(msg);
          if (isRateLimited) {
            const delayMs = this.rateLimitDelayMs > 0 ? Math.max(this.rateLimitDelayMs, 250) : 10;
            try {
              await sleepWithAbort(delayMs, ac.signal);
            } catch {
              abortedOnError = true;
              break;
            }
          }
          continue;
        }
      }
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      if (this.activeAbort === ac) {
        this.activeAbort = null;
      }
      this.running = false;
    }

    return { scannedAccounts, removedCount, abortedOnError, failedAccounts };
  }

  dispose(): void {
    this.disposed = true;
    if (this.firstTimer) {
      clearTimeout(this.firstTimer);
      this.firstTimer = null;
    }
    if (this.recurringTimer) {
      clearInterval(this.recurringTimer);
      this.recurringTimer = null;
    }
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }
}
