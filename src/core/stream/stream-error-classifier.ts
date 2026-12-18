import { redactSecrets } from "../../utils/hash.js";
import { GatewayError } from "../types.js";

export type GuardrailGatewayError = GatewayError & {
  isHardGuardrail?: boolean;
  isPseudo200ContentFilter?: boolean;
  upstreamDetail?: string;
};

export const CLEAN_CLIENT_CONTENT_FILTER_MESSAGE =
  "This request was refused by the content safety filter. Please rephrase your prompt or start a new chat.";

export function isClientSafeFilterErrorEnabled(): boolean {
  return process.env.CLIENT_SAFE_FILTER_ERROR?.trim().toLowerCase() === "true";
}

export function buildContentFilterError(
  rawDetail = "",
  isHardGuardrail = false,
  opts?: { isPseudo200?: boolean; clientSafe?: boolean },
): GuardrailGatewayError {
  const cleanDetail = rawDetail.trim();
  const detailSuffix = cleanDetail ? ` [upstream: ${cleanDetail}]` : "";
  const clientSafe = opts?.clientSafe ?? isClientSafeFilterErrorEnabled();
  const message = clientSafe
    ? CLEAN_CLIENT_CONTENT_FILTER_MESSAGE
    : `AWS Quick upstream content filter blocked this reply (content_filtered${detailSuffix}). Rephrase or start a new chat. / 上游 AWS Quick 内容安全审核拦截了本次回复${detailSuffix}，请调整措辞或新开会话。`;
  const gwErr = new GatewayError(message, 400, "content_filter") as GuardrailGatewayError;
  gwErr.isHardGuardrail = isHardGuardrail;
  if (opts?.isPseudo200) gwErr.isPseudo200ContentFilter = true;
  if (cleanDetail) gwErr.upstreamDetail = cleanDetail;
  return gwErr;
}

export function classifyUpstreamErrorFrame(
  rawCode: string,
  rawReason: string,
  rawText: string,
  isGuardrailEvent = false,
): GatewayError | null {
  const combined = `${rawCode} ${rawReason} ${rawText}`;
  if (/thread.?expired|session.?expired|conversation.?expired|session_stale|stream_interrupted/i.test(combined)) {
    return null;
  }
  const isHardGuardrail =
    isGuardrailEvent ||
    /^(?:guardrail(?:_blocked|_intervention)?|built_in)$/i.test(rawCode) ||
    /^(?:guardrail(?:_blocked|_intervention)?|built_in)$/i.test(rawReason) ||
    /(?:\b(?:guardrail_blocked|guardrail_intervention|blocked\s+by\s+guardrail|built_in|dlp\s+policy)\b)/i.test(rawText);
  const isFilterErr =
    isHardGuardrail ||
    /^content_filter(?:ed)?$/i.test(rawCode) ||
    /\bcontent_filter(?:ed)?\b/i.test(rawText);
  if (isFilterErr) {
    const rawDetail = [
      rawCode && !/^content_filter(?:ed)?$/i.test(rawCode) ? rawCode : "",
      rawReason,
      rawText.trim(),
    ]
      .filter(Boolean)
      .join(" | ")
      .slice(0, 180);
    return buildContentFilterError(redactSecrets(rawDetail), isHardGuardrail);
  }
  const isValidationErr =
    /^(?:ValidationException|InvalidRequest(?:Exception)?|InvalidParameterValue|BadRequest(?:Exception)?|InputTooLong(?:Exception)?|context_overflow|bad_request|conversation_format|invalid_request)$/i.test(
      rawCode,
    ) ||
    /\b(?:ValidationException|InvalidRequestException|InvalidParameterValue|BadRequestException|InputTooLongException|context_overflow|bad_request|conversation_format)\b|invalid_request(?!_error)/i.test(
      rawText,
    );
  if (isValidationErr) {
    return new GatewayError(
      `AWS Quick validation error${rawCode ? ` (${rawCode})` : ""}: ${redactSecrets(rawText || rawCode || "invalid_request").slice(0, 400)}`,
      400,
      "invalid_request_error",
    );
  }
  return null;
}

export function buildEventStreamDecodeError(code: string | undefined, message: string | undefined): GatewayError {
  return (
    classifyUpstreamErrorFrame(code || "", "", message || "", false) ??
    new GatewayError(`[${code}] ${redactSecrets(message || "").slice(0, 400)}`, 502, "upstream_error")
  );
}

export interface UpstreamFrameErrorInput {
  evTypeRaw: string;
  evType: string;
  payload: Record<string, unknown>;
  agentMode: "smart" | "balanced" | "fast" | "advanced";
}

export function buildUpstreamFrameError(input: UpstreamFrameErrorInput): GatewayError {
  const { evTypeRaw, evType, payload, agentMode } = input;
  const errCode = String(payload.error_code || payload.code || "");
  const errReason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  const errText =
    typeof payload.error === "string" && payload.error.trim()
      ? payload.error
      : typeof payload.message === "string"
        ? payload.message
        : "";
  const classifiedFrameErr = classifyUpstreamErrorFrame(
    errCode,
    errReason,
    errText,
    evType === "guardrail_blocked" || evType === "guardrail_intervention",
  );
  if (classifiedFrameErr) {
    return classifiedFrameErr;
  }
  if (agentMode === "advanced" && payload.turn_fatal === true) {
    return new GatewayError(
      "AWS Quick Advanced mode is not enabled on this account. Free-tier accounts should use quick-balanced or quick-smart, or disable quick-advanced in Models.",
      403,
      "model_not_available",
    );
  }
  if (errText) {
    return new GatewayError(
      `AWS Quick upstream error${errCode ? ` (${errCode})` : ""}: ${redactSecrets(errText).slice(0, 500)}`,
      502,
      "upstream_error",
    );
  }
  return new GatewayError(
    `${evTypeRaw || evType}: ${redactSecrets(JSON.stringify(payload)).slice(0, 500)}`,
    502,
    "upstream_error",
  );
}

export function buildWsCloseError(code: number, reason: Buffer): GatewayError {
  return new GatewayError(
    `WebSocket closed (${code}): ${redactSecrets(reason.toString("utf8")).slice(0, 300)}`,
    502,
    "upstream_error",
  );
}

export function buildWsPingError(pingErr: unknown): GatewayError {
  return new GatewayError(
    `AWS Quick WebSocket ping failed: ${redactSecrets(pingErr instanceof Error ? pingErr.message : String(pingErr)).slice(0, 300)}`,
    502,
    "upstream_error",
  );
}
