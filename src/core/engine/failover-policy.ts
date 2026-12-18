import type { ExecutionModeTag } from "../../services/usage-tracker.js";
import { GatewayError } from "../types.js";
import type { classifyUpstreamError } from "../upstream-errors.js";

export type UpstreamErrorClassification = ReturnType<typeof classifyUpstreamError>;

/**
 * Single source of truth for declarative error-routing, sticky-affinity escape, Stage 5
 * warm-to-cold fallback, and cross-slot failover decisions.
 *
 * Centralizing these rules guarantees that adding or tuning any error code updates all
 * failover/affinity/cooldown invariants in one place instead of drifting across files.
 */

export interface StickyEscapeDecision {
  shouldTrack: boolean;
  threshold: number;
}

const IMMEDIATE_STICKY_ESCAPE_CODES = new Set<string>(["cloud_tool_blocked"]);
const REPEATED_STICKY_ESCAPE_CODES = new Set<string>([
  "empty_response",
  "content_filter",
  "content_filtered",
]);

/**
 * Determines whether a turn error should increment a conversation's sticky-affinity escape
 * counter and after how many consecutive strikes the sticky lock must be evicted.
 */
export function evaluateStickyEscapePolicy(errObj: GatewayError): StickyEscapeDecision {
  if (IMMEDIATE_STICKY_ESCAPE_CODES.has(errObj.code) || errObj.status === 500) {
    return { shouldTrack: true, threshold: 1 };
  }
  if (errObj.status === 400 || REPEATED_STICKY_ESCAPE_CODES.has(errObj.code)) {
    return { shouldTrack: true, threshold: 2 };
  }
  return { shouldTrack: false, threshold: 0 };
}

const STAGE5_EXCLUDED_CODES = new Set<string>([
  "content_filter",
  "content_filtered",
  "cloud_tool_hijack",
  "cloud_tool_blocked",
  "soft_refusal_retry",
  "empty_response",
]);

/**
 * Decides whether a failed `warm_incremental` (or deleted task-lane anchor) attempt should
 * perform a single same-slot cold replay before entering account failover.
 */
export function shouldRunStage5WarmToColdFallback(params: {
  gwErr: GatewayError;
  preClass: UpstreamErrorClassification;
  lastExecMode?: ExecutionModeTag;
  canRetryWithoutClientText: boolean;
  aborted: boolean;
  maxAttempts: number;
}): boolean {
  const { gwErr, preClass, lastExecMode, canRetryWithoutClientText, aborted, maxAttempts } = params;
  const isDeletedTaskAnchorErr = /no longer exists/i.test(gwErr.message);
  if (/exceeded maximum interactive approval requests/i.test(gwErr.message)) return false;
  if (
    lastExecMode !== "warm_incremental" &&
    lastExecMode !== "parked_tool_resume" &&
    !isDeletedTaskAnchorErr
  ) {
    return false;
  }
  if (!canRetryWithoutClientText || aborted || gwErr.status === 504) return false;
  if (STAGE5_EXCLUDED_CODES.has(gwErr.code)) return false;
  if (preClass.isQuotaErr || preClass.isConnLimitErr || preClass.isRateLimitErr || preClass.isAuthErr) {
    return false;
  }
  // Multi-account pools skip doomed cold replays on dead/disconnected slots and fail over directly.
  if (preClass.isProxyOrConnErr && maxAttempts > 1) return false;
  return isDeletedTaskAnchorErr || !preClass.isClientOrFilterErr;
}

const FILTER_MESSAGE_RE =
  /\b(?:guardrail_blocked|guardrail_intervention|content_filter(?:ed)?|blocked\s+by\s+guardrail|built_in|dlp\s+policy)\b/i;
const HARD_GUARDRAIL_OR_DLP_RE =
  /\b(?:guardrail_blocked|guardrail_intervention|blocked\s+by\s+guardrail|dlp\s+policy)\b/i;
const HAS_BUILTIN_TAG_RE = /\bbuilt_in\b/i;
const HAS_AUTOMATED_CHECK_HINT_RE =
  /\b(?:did\s+not\s+pass\s+our\s+automated\s+check|try\s+asking\s+again|small\s+rephrase\s+usually\s+helps|content\s+filter\s+stopped\s+this\s+reply)\b/i;

function filterDiagnosticText(finalErr: GatewayError): string {
  const detail = finalErr.upstreamDetail?.trim() || "";
  const msg = finalErr.message || "";
  return detail ? `${detail} ${msg}` : msg;
}

export function isStochasticContentFilterError(finalErr: GatewayError): boolean {
  const diag = filterDiagnosticText(finalErr);
  return (
    (finalErr.code === "content_filter" || finalErr.code === "content_filtered") &&
    !finalErr.isHardGuardrail &&
    !/\b(?:guardrail|built_in)\b/i.test(diag) &&
    !/\bdlp\s+policy\b/i.test(diag)
  );
}

/**
 * Recognizes AWS Quick's generic probabilistic `BUILT_IN` automated check
 * (`[upstream: BUILT_IN | That content did not pass our automated check. Try asking again - a small rephrase usually helps.]`)
 * and pseudo-200 soft content-filter refusals so the gateway can grant at most ONE bounded recovery shot
 * (OOB archive or 1 fresh retry) without retrying deterministic enterprise guardrails (`GUARDRAIL_BLOCKED`),
 * bare policy blocks, or attachment `DLP policy` rejections.
 */
export function isRetryableBuiltInContentFilterError(finalErr: GatewayError): boolean {
  if (finalErr.code !== "content_filter" && finalErr.code !== "content_filtered") return false;
  const diag = filterDiagnosticText(finalErr);
  if (!diag || HARD_GUARDRAIL_OR_DLP_RE.test(diag)) return false;
  if (finalErr.isPseudo200ContentFilter) return true;
  return HAS_BUILTIN_TAG_RE.test(diag) && HAS_AUTOMATED_CHECK_HINT_RE.test(diag);
}

/**
 * Parses opt-in `CONTENT_FILTER_FALLBACK_MODELS`, e.g.:
 *   `quick-opus55:quick-balanced,quick-smart:quick-balanced|quick-fast`
 * or `quick-opus55->quick-balanced`.
 * Keys are lowercased model names; values are ordered candidate model IDs.
 */
export function parseContentFilterFallbackModels(raw?: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const text = (raw || "").trim();
  if (!text) return map;
  for (const rawEntry of text.split(/[,;\n]+/)) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const sepMatch = /\s*(?:->|:|=)\s*/.exec(entry);
    if (!sepMatch || sepMatch.index <= 0) continue;
    const src = entry.slice(0, sepMatch.index).trim().toLowerCase();
    const rhs = entry.slice(sepMatch.index + sepMatch[0].length).trim();
    if (!src || !rhs) continue;
    const targets = rhs
      .split(/[|>]+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.toLowerCase() !== src);
    if (targets.length === 0) continue;
    const existing = map.get(src) ?? [];
    for (const t of targets) {
      if (!existing.some((x) => x.toLowerCase() === t.toLowerCase())) {
        existing.push(t);
      }
    }
    map.set(src, existing);
  }
  return map;
}

export function resolveContentFilterFallbackModel(
  requestedModel: string,
  fallbackMap: ReadonlyMap<string, string[]>,
  triedModelsLower: ReadonlySet<string>,
  originalModel?: string,
): string | undefined {
  if (fallbackMap.size === 0) return undefined;
  const key = requestedModel.trim().toLowerCase();
  const origKey = originalModel ? originalModel.trim().toLowerCase() : "";
  const candidates =
    fallbackMap.get(key) ??
    (origKey && origKey !== key ? fallbackMap.get(origKey) : undefined) ??
    fallbackMap.get("*");
  if (!candidates || candidates.length === 0) return undefined;
  for (const cand of candidates) {
    if (!triedModelsLower.has(cand.toLowerCase())) return cand;
  }
  return undefined;
}

/**
 * Normalizes deterministic upstream 5xx validation/guardrail errors or oversized payload errors
 * into caller-facing HTTP 400 errors so they fail fast without burning healthy accounts.
 */
export function maybeNormalizeDeterministicClientError(params: {
  finalErr: GatewayError;
  classification: UpstreamErrorClassification;
  canRecoverBeforeText: boolean;
  canFailoverStochasticFilter: boolean;
}): GatewayError | null {
  const { finalErr, classification, canRecoverBeforeText, canFailoverStochasticFilter } = params;
  if (!canRecoverBeforeText) return null;
  if (classification.isPayloadOrContextSizeErr) {
    return new GatewayError(finalErr.message, 400, "invalid_request_error");
  }
  if (!canFailoverStochasticFilter && classification.isClientOrFilterErr && finalErr.status >= 500) {
    const diag = `${finalErr.message || ""} ${finalErr.upstreamDetail || ""}`;
    const isFilterMsg =
      finalErr.code === "content_filter" ||
      finalErr.code === "content_filtered" ||
      FILTER_MESSAGE_RE.test(diag);
    const out = new GatewayError(finalErr.message, 400, isFilterMsg ? "content_filter" : "invalid_request_error");
    if (finalErr.upstreamDetail) out.upstreamDetail = finalErr.upstreamDetail;
    if (finalErr.isHardGuardrail) out.isHardGuardrail = true;
    if (finalErr.isPseudo200ContentFilter) out.isPseudo200ContentFilter = true;
    return out;
  }
  return null;
}

export type SlotPenaltyAction =
  | "none"
  | "quota"
  | "conn_limit"
  | "rate_limit"
  | "transient"
  | "empty_response"
  | "auth";

export interface PostAttemptFailoverDecision {
  willRetrySingleSlotTransient: boolean;
  slotPenalty: SlotPenaltyAction;
  evictAffinityOnTransient: boolean;
  computeCanFailover: (trippedConsecutiveEmpty: boolean) => {
    canFailover: boolean;
    canFailoverEmptyResponse: boolean;
  };
}

/**
 * Evaluates slot health penalty, single-account transient self-healing, and cross-slot failover
 * eligibility in one unified policy function.
 */
export function evaluatePostAttemptFailoverPolicy(params: {
  finalErr: GatewayError;
  classification: UpstreamErrorClassification;
  canRecoverBeforeText: boolean;
  aborted: boolean;
  attempt: number;
  maxAttempts: number;
  retriedTransientSameSlot: boolean;
  slotReplacedMidAttempt: boolean;
  canFailoverStochasticFilter: boolean;
  canFailoverBuiltInFilter?: boolean;
  emptyResponseFailoverCount: number;
}): PostAttemptFailoverDecision {
  const {
    finalErr,
    classification,
    canRecoverBeforeText,
    aborted,
    attempt,
    maxAttempts,
    retriedTransientSameSlot,
    slotReplacedMidAttempt,
    canFailoverStochasticFilter,
    canFailoverBuiltInFilter = false,
    emptyResponseFailoverCount,
  } = params;

  const isApprovalCapErr = /exceeded maximum interactive approval requests/i.test(finalErr.message || "");
  const willRetrySingleSlotTransient =
    maxAttempts === 1 &&
    !retriedTransientSameSlot &&
    canRecoverBeforeText &&
    !aborted &&
    !isApprovalCapErr &&
    finalErr.status !== 504 &&
    (classification.isProxyOrConnErr || classification.isSessionLifecycleErr);

  const isEmptyResponseErr = finalErr.code === "empty_response";
  let slotPenalty: SlotPenaltyAction = "none";
  if (!classification.isClientOrFilterErr && !slotReplacedMidAttempt) {
    if (classification.isQuotaErr) slotPenalty = "quota";
    else if (classification.isConnLimitErr) slotPenalty = "conn_limit";
    else if (classification.isRateLimitErr) slotPenalty = "rate_limit";
    else if (classification.isProxyOrConnErr) slotPenalty = "transient";
    else if (isEmptyResponseErr) slotPenalty = "empty_response";
    else if (classification.isAuthErr) slotPenalty = "auth";
  }

  const isModelNotAvailable = finalErr.code === "model_not_available";
  const computeCanFailover = (trippedConsecutiveEmpty: boolean) => {
    const canFailoverEmptyResponse =
      isEmptyResponseErr &&
      !classification.isClientOrFilterErr &&
      (trippedConsecutiveEmpty || emptyResponseFailoverCount < 1);
    const canFailover =
      canRecoverBeforeText &&
      !aborted &&
      !isApprovalCapErr &&
      finalErr.status !== 504 &&
      ((!classification.isClientOrFilterErr &&
        (classification.isQuotaErr ||
          classification.isConnLimitErr ||
          classification.isRateLimitErr ||
          classification.isAuthErr ||
          classification.isProxyOrConnErr ||
          classification.isSessionLifecycleErr ||
          canFailoverEmptyResponse)) ||
        isModelNotAvailable ||
        canFailoverStochasticFilter ||
        canFailoverBuiltInFilter) &&
      attempt + 1 < maxAttempts;
    return { canFailover, canFailoverEmptyResponse };
  };

  return {
    willRetrySingleSlotTransient,
    slotPenalty,
    evictAffinityOnTransient: slotPenalty === "transient",
    computeCanFailover,
  };
}
