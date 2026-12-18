import type WebSocket from "ws";
import { cacheOAuthUserIdentity } from "../../aws-quick/oauth-client.js";
import type { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import { DESKTOP_CAPABILITIES, type DialedQuickWs } from "../../aws-quick/ws-transport.js";
import type { TurnRecoveryEventTag } from "../../services/request-logger.js";
import type { ExecutionModeTag } from "../../services/usage-tracker.js";
import {
  assertSafeRemoteImageUrl,
  MAX_INLINE_FILES,
  MAX_INLINE_IMAGES,
  prevalidateTurnMediaPayloads,
} from "../media-utils.js";
import type { RequestAttachmentCache } from "../request-attachment-cache.js";
import type { UpstreamAccountIdentity } from "../stream/account-pii-redactor.js";
import { GatewayError, type ParsedProtocolTurn } from "../types.js";

export const TASK_HASH_DISABLED_STAGES: ReadonlySet<string> = new Set(["single_frame_budget_compact"]);
export const STANDBY_MAINTAIN_INTERVAL_MS = 60_000;
export const STANDBY_DIAL_FAILURE_BACKOFF_MS = [30_000, 120_000, 300_000, 900_000] as const;
export const AUTO_ENSURE_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000] as const;

export interface TurnExecMeta {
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
  agentMode?: string;
  thinkingEffort?: string;
  resolvedModel?: string;
  effectiveSystemPromptChars?: number;
  toolBridge?: "native_outpost" | "xml";
  preloadMs?: number;
  /**
   * Controls the SSE `flushEarly` 15s keepalive timer:
   * - `false`: disarm/cancel timer while uploading OOB attachments, dialing WS, or failing over;
   * - `true` (or omitted): arm/reset fresh 15s timer once upstream stream dispatch begins.
   */
  flushEarlyReady?: boolean;
}

export type OnTurnExecMeta = (meta: TurnExecMeta) => void;

export interface TurnEditBranch {
  ws?: WebSocket;
  outpostId: string;
  originalMessageId: string;
  rootSessionId: string;
  threadId: string;
  handoffErrListener?: () => void;
}

export interface TurnLeaseOptions {
  attachmentCache?: RequestAttachmentCache;
  expectedWarmGeneration?: number;
  overridePromptText?: string;
  forceColdReplay?: boolean;
  forceOobArchive?: boolean;
  forceStripSystemPrompt?: boolean;
  /** Set on 1-shot plain-chat retry after a blocked cloud sandbox tool (`V11`). */
  forceDisableCloudToolsNote?: boolean;
  isHijackRetry?: boolean;
  isSoftRefusalRetry?: boolean;
  disableStreamRetryGuards?: boolean;
  suppressRoutedHeader?: boolean;
  prependThinkingRetrySeparator?: boolean;
  onOobArchiveUsed?: () => void;
  onRecoveryEvent?: (tag: TurnRecoveryEventTag) => void;
  overrideAgentMode?: "balanced";
  overrideThinkingEffort?: "low";
  warmFallbackToCold?: boolean;
  editBranch?: TurnEditBranch;
}

export interface AutoEnsureFailureRecord {
  failedAt: number;
  count: number;
}

export interface StandbyDialFailureRecord {
  count: number;
  retryAfter: number;
}

/**
 * Pre-lease validation: rejects empty prompts, attachment count overflows, corrupted/pixel-bomb images,
 * 0-byte media/files, and SSRF URLs across ALL cumulative + incremental media BEFORE leasing a slot.
 */
export async function validateTurnBeforeLease(turn: ParsedProtocolTurn): Promise<void> {
  const MAX_CUMULATIVE_IMAGES = 100;
  const MAX_CUMULATIVE_FILES = 50;
  const allImages = Array.from(new Set([...(turn.images || []), ...(turn.incrementalImages || [])]));
  const allFiles = Array.from(new Set([...(turn.files || []), ...(turn.incrementalFiles || [])]));
  if (!turn.fullTranscriptText?.trim() && allImages.length === 0 && allFiles.length === 0) {
    throw new GatewayError("Empty prompt", 400, "invalid_request_error");
  }
  if (allImages.length > MAX_CUMULATIVE_IMAGES) {
    throw new GatewayError(
      `Too many cumulative images in conversation (${allImages.length}; max supported is ${MAX_CUMULATIVE_IMAGES}).`,
      400,
      "invalid_request_error",
    );
  }
  if (allFiles.length > MAX_CUMULATIVE_FILES) {
    throw new GatewayError(
      `Too many cumulative files in conversation (${allFiles.length}; max supported is ${MAX_CUMULATIVE_FILES}).`,
      400,
      "invalid_request_error",
    );
  }
  const currentTurnImages = turn.incrementalImages ?? turn.images ?? [];
  if (currentTurnImages.length > MAX_INLINE_IMAGES) {
    throw new GatewayError(
      `Too many images in request (${currentTurnImages.length}; max supported per turn is ${MAX_INLINE_IMAGES}).`,
      400,
      "invalid_request_error",
    );
  }
  const currentTurnFiles = turn.incrementalFiles ?? turn.files ?? [];
  if (currentTurnFiles.length > MAX_INLINE_FILES) {
    throw new GatewayError(
      `Too many files in request (${currentTurnFiles.length}; max supported per turn is ${MAX_INLINE_FILES}).`,
      400,
      "invalid_request_error",
    );
  }
  await prevalidateTurnMediaPayloads(allImages, allFiles);
  const checkedRemoteUrls = new Set<string>();
  for (const img of allImages) {
    if ("url" in img && img.url && !img.url.startsWith("data:")) {
      checkedRemoteUrls.add(img.url);
    }
  }
  for (const f of allFiles) {
    if (f.url && !f.url.startsWith("data:")) {
      checkedRemoteUrls.add(f.url);
    }
  }
  if (checkedRemoteUrls.size > 0) {
    const urls = [...checkedRemoteUrls];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, urls.length) }, async () => {
      while (cursor < urls.length) {
        const idx = cursor++;
        await assertSafeRemoteImageUrl(urls[idx]!);
      }
    });
    await Promise.all(workers);
  }
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export function safeCloseWs(ws: WebSocket | undefined): void {
  if (!ws) return;
  ws.on("error", () => { });
  try {
    ws.close();
  } catch { }
}

export function sendSessionConnectHandshake(dialed: DialedQuickWs, isIncognito: boolean): void {
  dialed.ws.send(
    dialed.encodeFrame({
      type: "session_connect",
      payload: {
        ...(dialed.actorArn ? { actor_id: dialed.actorArn } : {}),
        surfaceType: dialed.surfaceType,
        outpostId: dialed.outpostId,
        appVersion: dialed.appVersion,
        ...DESKTOP_CAPABILITIES,
        ...(isIncognito ? { incognito: true } : {}),
      },
    }),
  );
  if (!dialed.isWeb) {
    dialed.ws.send(dialed.encodeFrame({ type: "federate_status", payload: {} }));
  }
}

export function extractConnectedUserIdentity(
  payload: Record<string, unknown> | undefined,
): UpstreamAccountIdentity | undefined {
  const u = payload?.user as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const email = typeof u.email === "string" && u.email.trim() ? u.email.trim() : undefined;
  const name = typeof u.name === "string" && u.name.trim() ? u.name.trim() : undefined;
  const accountId =
    typeof u.aws_account_id === "string" && u.aws_account_id.trim()
      ? u.aws_account_id.trim()
      : undefined;
  if (!email && !name && !accountId) return undefined;
  return {
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(accountId ? { accountId } : {}),
  };
}

export function cacheConnectedOAuthUserIdentity(
  oauthClientId: string | undefined,
  payload: Record<string, unknown> | undefined,
): void {
  if (!oauthClientId) return;
  const ident = extractConnectedUserIdentity(payload);
  if (ident) {
    cacheOAuthUserIdentity(oauthClientId, ident);
  }
}

export function resolveProxyTargetHintUrl(
  cred: ReturnType<typeof parseQuickCredential>,
  isWeb: boolean,
): string | undefined {
  return isWeb
    ? "https://quick.aws.com/"
    : cred.oauth?.wsHost
      ? `https://${cred.oauth.wsHost}/`
      : cred.wsHost
        ? `https://${cred.wsHost}/`
        : undefined;
}

export function extractRawDeclaredToolNames(rawBody: Record<string, unknown> | undefined): Set<string> {
  const names = new Set<string>();
  if (Array.isArray(rawBody?.tools)) {
    for (const rawT of rawBody.tools) {
      if (rawT && typeof rawT === "object") {
        const rt = rawT as Record<string, unknown>;
        if (typeof rt.name === "string" && rt.name.trim()) names.add(rt.name.trim());
        if (rt.function && typeof rt.function === "object") {
          const fnName = (rt.function as { name?: unknown }).name;
          if (typeof fnName === "string" && fnName.trim()) names.add(fnName.trim());
        }
      }
    }
  }
  return names;
}

export function buildSoftRefusalCorrectionNote(
  isSoftRefusalRetry: boolean,
  isWorkspaceTools: boolean,
  toolChoice: ParsedProtocolTurn["toolChoice"],
): string | undefined {
  if (!isSoftRefusalRetry) return undefined;
  if (isWorkspaceTools) {
    return toolChoice === "auto"
      ? "Output format note: My local client runs `<tool_call>` JSON blocks on my machine after I approve them; no cloud device connection is needed. When a workspace tool fits my request, format it as a `<tool_call>` JSON block."
      : "Output format note: My local client runs `<tool_call>` JSON blocks on my machine after I approve them; no cloud device connection is needed. Please format the requested action as a `<tool_call>` JSON block.";
  }
  return toolChoice === "auto"
    ? "Output format note: My caller workflow parses `<tool_call>` JSON blocks on my side. When one of the provided schemas fits my request, format it as a `<tool_call>` JSON block."
    : "Output format note: My caller workflow parses `<tool_call>` JSON blocks on my side. Please format the reply as a `<tool_call>` JSON block matching the requested schema.";
}

/**
 * Never leak internal HTTP 402 (unretriable by Anthropic/OpenAI SDKs), upstream 401/403
 * (which tricks clients into thinking their own gateway API key is invalid), or raw 502
 * for rate-limit/connection-limit/quota rejections to callers.
 */
export function normalizeCallerGatewayError(
  finalErr: GatewayError,
  classification: { isConnLimitErr: boolean; isRateLimitErr: boolean; isQuotaErr: boolean },
): GatewayError {
  if (finalErr.status === 402 && finalErr.code === "quota_exhausted") {
    return new GatewayError(finalErr.message, 429, "rate_limit_exceeded", undefined, 30);
  }
  if (
    (classification.isConnLimitErr || classification.isRateLimitErr || classification.isQuotaErr) &&
    finalErr.status !== 429
  ) {
    return new GatewayError(
      finalErr.message,
      429,
      "rate_limit_exceeded",
      undefined,
      classification.isQuotaErr ? 30 : 5,
    );
  }
  if ((finalErr.status === 401 || finalErr.status === 403) && finalErr.code === "upstream_auth_error") {
    return new GatewayError(finalErr.message, 502, "upstream_auth_error");
  }
  return finalErr;
}

export interface InflightCloudThreadTracker {
  sync(threadId: string, effectiveRootThreadId: string): void;
  release(): void;
}

export function createInflightCloudThreadTracker(
  inflightCloudThreads: Map<string, number>,
  allowTaskStreamScope: boolean,
): InflightCloudThreadTracker {
  const registeredInflightCloudIds = new Set<string>();
  return {
    sync(threadId: string, effectiveRootThreadId: string): void {
      if (allowTaskStreamScope) return;
      const desired = new Set([threadId, effectiveRootThreadId].filter(Boolean));
      for (const oldTid of [...registeredInflightCloudIds]) {
        if (!desired.has(oldTid)) {
          registeredInflightCloudIds.delete(oldTid);
          const next = (inflightCloudThreads.get(oldTid) ?? 1) - 1;
          if (next <= 0) inflightCloudThreads.delete(oldTid);
          else inflightCloudThreads.set(oldTid, next);
        }
      }
      for (const tid of desired) {
        if (!registeredInflightCloudIds.has(tid)) {
          registeredInflightCloudIds.add(tid);
          inflightCloudThreads.set(tid, (inflightCloudThreads.get(tid) ?? 0) + 1);
        }
      }
    },
    release(): void {
      for (const tid of registeredInflightCloudIds) {
        const next = (inflightCloudThreads.get(tid) ?? 1) - 1;
        if (next <= 0) inflightCloudThreads.delete(tid);
        else inflightCloudThreads.set(tid, next);
      }
      registeredInflightCloudIds.clear();
    },
  };
}
