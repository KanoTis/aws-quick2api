/**
 * AWS Quick Outpost Registry & Native Session History Import API.
 *
 * Clean-room TypeScript implementation for `aws-quick2api`, building upon the publicly documented
 * AWS Quick `putOutpost`, `unregisterOutpost`, `listOutposts`, and `store/sessions` protocol
 * findings from `Jinxuans/AWS-Quick2API` (MIT License).
 */

import { postRawOAuthQbsEvent, type QbsHttpError } from "./oauth-qbs.js";
import { QUICK_APP_VERSION, type OAuthCredential } from "./oauth-token-store.js";

export interface OutpostRecord {
  outpostId: string;
  name: string;
  status: string;
  /** Last seen timestamp normalized to epoch milliseconds (0 if unavailable). */
  lastSeenAt: number;
  capabilities: unknown[];
  outpostType?: string;
  raw?: Record<string, unknown>;
}

export interface ListOutpostsResult {
  outposts: OutpostRecord[];
  nextToken?: string;
}

export interface PutOutpostParams {
  outpostId: string;
  name: string;
  capabilities: unknown[];
  status?: "ONLINE" | "OFFLINE";
}

export interface ImportNativeSessionHistoryParams {
  threadId: string;
  outpostId: string;
  workingSessionId: string;
  events: Record<string, unknown>[];
  title?: string;
  incognito?: boolean;
}

const HISTORY_IMPORT_BATCH_SIZE = 100;

function getDesktopSurfaceType(): string {
  return process.platform === "win32" ? "QUICK_WORK_DESKTOP_WINDOWS" : "QUICK_WORK_DESKTOP_MAC";
}

function normalizeEpochMs(val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return val < 1_000_000_000_000 ? Math.trunc(val * 1000) : Math.trunc(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1_000_000_000_000 ? Math.trunc(asNum * 1000) : Math.trunc(asNum);
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate) && parsedDate > 0) return parsedDate;
  }
  return 0;
}

function parseOutpostRecord(rawItem: unknown): OutpostRecord | null {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return null;
  const item = rawItem as Record<string, unknown>;
  const rawId = item.outpostId ?? item.outpost_id ?? item.id;
  const outpostId = typeof rawId === "string" ? rawId.trim() : "";
  if (!outpostId) return null;

  const rawName = item.name ?? item.outpostName ?? item.outpost_name ?? "";
  const name = typeof rawName === "string" ? rawName.trim() : "";

  const rawStatus = item.status ?? item.connectionStatus ?? item.connection_status ?? "";
  const status = typeof rawStatus === "string" ? rawStatus.trim().toUpperCase() : "";

  const lastSeenAt = normalizeEpochMs(
    item.lastSeenAt ??
      item.last_seen_at ??
      item.lastHeartbeatAt ??
      item.last_heartbeat_at ??
      item.updatedAt ??
      item.updated_at,
  );

  let capabilities: unknown[] = [];
  if (Array.isArray(item.capabilities)) {
    capabilities = item.capabilities;
  } else if (Array.isArray(item.connectors)) {
    capabilities = item.connectors;
  } else if (typeof item.capabilities === "string" && item.capabilities.trim()) {
    try {
      const parsed = JSON.parse(item.capabilities);
      if (Array.isArray(parsed)) capabilities = parsed;
    } catch {}
  }

  const rawType = item.outpostType ?? item.outpost_type;
  const outpostType = typeof rawType === "string" && rawType.trim() ? rawType.trim() : undefined;

  return {
    outpostId,
    name,
    status,
    lastSeenAt,
    capabilities,
    ...(outpostType ? { outpostType } : {}),
    raw: item,
  };
}

/** Re-exported alias for direct QBS event calls sharing `oauth-qbs.ts` transport. */
export const callDirectOAuthQbsEvent = postRawOAuthQbsEvent;

/** Registers or updates a virtual DESKTOP outpost with client MCP tool capabilities (`putOutpost`). */
export async function putOutpost(
  cred: OAuthCredential,
  params: PutOutpostParams,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return postRawOAuthQbsEvent(
    cred,
    "putOutpost",
    {
      outpostId: params.outpostId,
      name: params.name,
      outpostType: "DESKTOP",
      capabilities: params.capabilities,
      status: params.status ?? "ONLINE",
    },
    proxyUrl,
    signal,
  );
}

/** Unregisters a virtual outpost (`unregisterOutpost`). Treats HTTP/inner 404 as idempotent success. */
export async function unregisterOutpost(
  cred: OAuthCredential,
  outpostId: string,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<{ unregistered: boolean }> {
  const cleanId = outpostId.trim();
  if (!cleanId) return { unregistered: false };
  try {
    await postRawOAuthQbsEvent(cred, "unregisterOutpost", { outpostId: cleanId }, proxyUrl, signal);
    return { unregistered: true };
  } catch (err) {
    const httpStatus = (err as QbsHttpError | undefined)?.httpStatus;
    const msg = err instanceof Error ? err.message : String(err);
    if (httpStatus === 404 || /\b404\b|ResourceNotFound|not\s+found/i.test(msg)) {
      return { unregistered: true };
    }
    throw err;
  }
}

/** Lists outposts registered on the AWS Quick account (`listOutposts`), normalizing camelCase/snake_case fields. */
export async function listOutposts(
  cred: OAuthCredential,
  opts?: { nextToken?: string; maxResults?: number },
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<ListOutpostsResult> {
  const maxResults =
    typeof opts?.maxResults === "number" && Number.isFinite(opts.maxResults) && opts.maxResults > 0
      ? Math.trunc(opts.maxResults)
      : 50;
  const payload: Record<string, unknown> = { maxResults };
  if (opts?.nextToken?.trim()) payload.nextToken = opts.nextToken.trim();

  const raw = await postRawOAuthQbsEvent(cred, "listOutposts", payload, proxyUrl, signal);
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(rec.outposts)
      ? rec.outposts
      : Array.isArray(rec.items)
        ? rec.items
        : [];

  const outposts: OutpostRecord[] = [];
  for (const item of rawList) {
    const parsed = parseOutpostRecord(item);
    if (parsed) outposts.push(parsed);
  }

  const rawNext = rec.nextToken ?? rec.next_token;
  const nextToken = typeof rawNext === "string" && rawNext.trim() ? rawNext.trim() : undefined;
  return { outposts, ...(nextToken ? { nextToken } : {}) };
}

/**
 * Creates a backing AWS Quick session (`POST store/sessions`) and imports structured history
 * events in batches of 100 (`POST store/sessions/{threadId}/events/batch`).
 */
export async function importNativeSessionHistory(
  cred: OAuthCredential,
  params: ImportNativeSessionHistoryParams,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<{ importedEvents: number; batches: number }> {
  const surfaceType = getDesktopSurfaceType();
  const threadId = params.threadId.trim();
  if (!threadId) {
    throw new Error("importNativeSessionHistory requires a non-empty threadId.");
  }

  const invokeStore = (storePath: string, body: Record<string, unknown>) =>
    postRawOAuthQbsEvent(
      cred,
      "invokeAgent",
      {
        path: storePath,
        queryParams: { _method: "POST", surfaceType, appVersion: QUICK_APP_VERSION },
        body,
        outpostId: params.outpostId,
        workingSessionId: params.workingSessionId,
      },
      proxyUrl,
      signal,
      undefined,
      storePath,
    );

  await invokeStore("store/sessions", {
    session_id: threadId,
    title: params.title?.trim() || "New conversation",
    session_type: "main",
    incognito: params.incognito ?? true,
  });

  let batches = 0;
  for (let offset = 0; offset < params.events.length; offset += HISTORY_IMPORT_BATCH_SIZE) {
    const batch = params.events.slice(offset, offset + HISTORY_IMPORT_BATCH_SIZE);
    await invokeStore(`store/sessions/${encodeURIComponent(threadId)}/events/batch`, {
      events: batch,
      update_metadata: true,
    });
    batches += 1;
  }

  return { importedEvents: params.events.length, batches };
}
