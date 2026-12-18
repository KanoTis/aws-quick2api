import crypto from "node:crypto";
import {
  isAccountSuspendedError,
  isPermanentOAuthRevocationError,
  parseOAuthCredential,
  type QuickAccountCapabilities,
} from "../../aws-quick/oauth-client.js";
import { resolveKnownModelId } from "../../services/model-catalog.js";
import type { BotQuotaView, QuickPlanQuotaView } from "../../services/quota-service.js";
import { maskSecretKey, normalizeBaseModelId } from "../../utils/hash.js";
import { maskProxyUrl } from "../../utils/proxy-agent.js";
import {
  GatewayError,
  type AuthFailureCategory,
  type GatewayConfig,
  type LbStrategy,
  type RoutedModelThinkingMode,
  type SanitizeClientSystemPromptMode,
  type ToolBridgeMode,
} from "../types.js";

export interface KeyIdentitySummary {
  apiKeyName: string;
  userEmail?: string;
  displayName?: string;
  region?: string;
  userId?: number;
  createdAt: string;
}

export type KeyAuthType = "oauth" | "cookie" | "outpost";

export function detectKeyAuthType(rawKey: string): KeyAuthType {
  const s = rawKey.trim();
  if (s.startsWith("oauth:")) return "oauth";
  if (s.startsWith("web:")) return "cookie";
  return "outpost";
}

export interface KeySlotStatus {
  slotId: string;
  label?: string;
  group?: string;
  authType: KeyAuthType;
  addedAt: number;
  maskedKey: string;
  maskedProxy?: string;
  chatAgentId?: string;
  chatAgentAutoManaged?: boolean;
  enabled: boolean;
  healthy: boolean;
  autoDisabledReason?: string;
  autoDisabledKind?: "quota" | "auth";
  /** Distinguishes an AWS-suspended account (`403 sso-oauth:CreateToken`, unrecoverable) from a revocable/re-authable token error (`400 invalid_grant`). */
  authFailureCategory?: AuthFailureCategory;
  /** ISO time the gateway expects to re-enable this key by itself (quota trips only). */
  autoRecoverAt?: string;
  apiPoolExhausted: boolean;
  autoPoolExhausted: boolean;
  activeInflight: number;
  stickySessions: number;
  cooldownRemainingMs: number;
  totalSelected: number;
  affinityHits: number;
  rateLimitHits: number;
  quotaExhaustedHits: number;
  authErrors: number;
  identity?: KeyIdentitySummary;
  region?: string;
  capabilities?: QuickAccountCapabilities;
  quota?: QuickPlanQuotaView;
  bot?: BotQuotaView;
  cloudSessionCount?: number | null;
  tokenRemainingSec?: number | null;
  lastSyncError?: string;
  quotaUpdatedAt?: string;
}

export interface InternalKeySlot {
  slotId: string;
  label?: string;
  group?: string;
  authType: KeyAuthType;
  addedAt: number;
  rawKey: string;
  maskedKey: string;
  proxyUrl?: string;
  chatAgentId?: string;
  chatAgentAutoManaged?: boolean;
  enabled: boolean;
  autoDisabledReason?: string;
  autoDisabledKind?: "quota" | "auth";
  autoResetAtMs?: number;
  lastRuntimeQuotaTripAt?: number;
  apiPoolExhausted: boolean;
  autoPoolExhausted: boolean;
  activeInflight: number;
  cooldownUntil: number;
  connLimitCooldownUntil: number;
  consecutiveRateLimits: number;
  selected: number;
  affinityHits: number;
  rateLimits: number;
  quotaExhaustedHits: number;
  authErrors: number;
  consecutiveAuthErrors: number;
  /**
   * Consecutive `502 empty_response` turns produced by this slot with zero intervening successes.
   *
   * WHY this field exists:
   * A single `empty_response` is deliberately NOT treated as an immediate pool/proxy failure so
   * one unusual prompt never burns multiple accounts. However, production telemetry showed that
   * an individual AWS Quick account can enter a degraded state where every new turn returns an
   * empty stream (`502 empty_response`) while staying `healthy: true, cooling: 0`.
   * Tracking consecutive empty responses lets us keep single hiccups gentle while automatically
   * short-cooling the slot (and failing over the 3rd request) once 3 consecutive empty turns
   * occur without any intervening success. Reset to 0 on every `markSuccess` / renewal / revival.
   */
  consecutiveEmptyResponses?: number;
  /** Consecutive transient 502/503/proxy hiccups without an intervening success (mild escalation at strike >=3). */
  consecutiveTransientErrors?: number;
  /** True only when OIDC explicitly reported permanent revocation (e.g. `invalid_grant`) or account suspension (`403 sso-oauth:CreateToken`). */
  authPermanentlyRevoked?: boolean;
  authFailureCategory?: AuthFailureCategory;
  identity?: KeyIdentitySummary;
  region?: string;
  capabilities?: QuickAccountCapabilities;
  quota?: QuickPlanQuotaView;
  bot?: BotQuotaView;
  cloudSessionCount?: number | null;
  tokenRemainingSec?: number | null;
  lastSyncError?: string;
  quotaUpdatedAt?: string;
}

export interface SavedIdentityEntry {
  userEmail?: string;
  displayName?: string;
}

export interface SlotWaiterEntry {
  wake: () => void;
  canUse: (slot?: InternalKeySlot) => boolean;
  hasRemainingCandidate: () => boolean;
  getRequiredGroup: () => string | undefined;
  onGroupRenamed: (oldName: string, newName: string) => void;
}

export interface KeyLease {
  apiKey: string;
  slotId: string;
  maskedKey: string;
  label?: string;
  group?: string;
  proxyUrl?: string;
  chatAgentId?: string;
  chatAgentAutoManaged?: boolean;
  viaAffinity: boolean;
  markSuccess: () => void;
  release: () => void;
}

export interface AccountGroupSummary {
  name: string;
  /** False when the group itself was deleted (no accounts & not registered) but still has bound sub-keys referencing it. */
  defined: boolean;
  totalAccounts: number;
  enabledAccounts: number;
  healthyAccounts: number;
  boundKeys: number;
}

const INVALID_GROUP_CHARS_RE = /[\r\n\t,/\\\x00-\x1f\x7f]/;
const FORBIDDEN_GROUP_NAMES = new Set(["__proto__", "constructor", "prototype", ".", ".."]);

export function normalizeAccountGroup(raw: string | undefined | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const normalized = String(raw).trim().replace(/\s+/g, " ");
  if (!normalized) return undefined;
  if (normalized.length > 48 || INVALID_GROUP_CHARS_RE.test(normalized) || FORBIDDEN_GROUP_NAMES.has(normalized.toLowerCase())) {
    throw new GatewayError(
      "Invalid account group name (1-48 chars; cannot be '.', '..', or contain commas, slashes, or control characters).",
      400,
      "invalid_account_group",
    );
  }
  return normalized;
}

export interface PoolRoutingSettings {
  lbStrategy: LbStrategy;
  sessionAffinityEnabled: boolean;
  sessionAffinityTtlSeconds: number;
  autoDisableExhaustedKeys: boolean;
  incognitoMode: boolean;
  taskLaneEnabled: boolean;
  taskLaneStateful: boolean;
  autoEnsureCodingAgent: boolean;
  customAgentPrompt?: string;
  customAgentPromptBaseHash?: string;
  taskLaneAnchorPrompt?: string;
  taskLaneAnchorPromptBaseHash?: string;
  taskLaneToolSpecEvery: number;
  proactiveWorkspaceTools: boolean;
  toolBridgeExtraNote?: string;
  sanitizeClientSystemPrompt: SanitizeClientSystemPromptMode;
  toolBridgeMode: ToolBridgeMode;
  showRoutedModelInThinking: RoutedModelThinkingMode;
  chatAgentId?: string;
}

export interface PoolRoutingState {
  lbStrategy: LbStrategy;
  sessionAffinityEnabled: boolean;
  sessionAffinityTtlMs: number;
  autoDisableExhaustedKeys: boolean;
  incognitoMode: boolean;
  taskLaneEnabled: boolean;
  taskLaneStateful: boolean;
  autoEnsureCodingAgent: boolean;
  customAgentPrompt?: string;
  customAgentPromptBaseHash?: string;
  taskLaneAnchorPrompt?: string;
  taskLaneAnchorPromptBaseHash?: string;
  taskLaneToolSpecEvery: number;
  proactiveWorkspaceTools: boolean;
  toolBridgeExtraNote?: string;
  sanitizeClientSystemPrompt: SanitizeClientSystemPromptMode;
  toolBridgeMode?: ToolBridgeMode;
  showRoutedModelInThinking: RoutedModelThinkingMode;
  chatAgentId?: string;
}

export type UpstreamKeyPoolConfig = Pick<
  GatewayConfig,
  | "quickTokens"
  | "disabledQuickTokens"
  | "keyLabels"
  | "keyProxies"
  | "keyAddedAt"
  | "keyAutoDisabled"
  | "keyCooldownMs"
  | "lbStrategy"
  | "sessionAffinityEnabled"
  | "sessionAffinityTtlMs"
  | "autoDisableExhaustedKeys"
  | "incognitoMode"
  | "envFilePath"
  | "dataDir"
> &
  Partial<
    Pick<
      GatewayConfig,
      | "chatAgentId"
      | "keyChatAgentIds"
      | "autoEnsureCodingAgent"
      | "taskLaneEnabled"
      | "taskLaneStateful"
      | "customAgentPrompt"
      | "taskLaneAnchorPrompt"
      | "taskLaneToolSpecEvery"
      | "proactiveWorkspaceTools"
      | "toolBridgeExtraNote"
      | "sanitizeClientSystemPrompt"
      | "toolBridgeMode"
      | "showRoutedModelInThinking"
    >
  > & {
    maxInflightPerSlot?: number;
    rateLimitCooldownMaxMs?: number;
  };

const CHAT_AGENT_ID_RE = /^[A-Za-z0-9:_./-]{2,256}$/;

export function validateChatAgentId(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!CHAT_AGENT_ID_RE.test(trimmed)) {
    throw new GatewayError(
      "Invalid chat_agent_id (must be 2-256 characters of letters, digits, or : _ . / - with no whitespace).",
      400,
      "invalid_chat_agent_id",
    );
  }
  const slash = trimmed.lastIndexOf("/");
  const normalized = slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
  return normalized || undefined;
}

export { maskSecretKey };

export function computeKeySlotId(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 10);
}

export function classifyModelQuotaPool(requestedModel: string): "auto" | "api" {
  const canonical = requestedModel ? resolveKnownModelId(requestedModel) : null;
  const base = canonical ?? normalizeBaseModelId(requestedModel || "auto");
  if (!base || base === "auto" || base === "default" || base.startsWith("quick-")) {
    return "auto";
  }
  return "api";
}

export function getRemainingPercentForPool(quota: QuickPlanQuotaView | undefined, pool: "auto" | "api"): number | null {
  if (!quota) return null;
  const sessionRem = quota.sessionPool.remainingPercent;
  const apiRem = quota.premiumApiPool.remainingPercent;
  // Both auto and api requests consume the account's 5-hour short-term burst window.
  // Scoring by the tighter of (monthly remaining, short-term burst remaining) prevents
  // routing traffic onto an account whose monthly balance is high but burst window is ~95%+.
  if (sessionRem !== null && apiRem !== null) {
    return Math.min(sessionRem, apiRem);
  }
  const target = pool === "auto" ? sessionRem : apiRem;
  if (target !== null) return target;
  return quota.overallIncludedPlan.remainingPercent;
}

export const DEFAULT_MAX_INFLIGHT_PER_SLOT = 4;
export const DEFAULT_RATE_LIMIT_COOLDOWN_MAX_MS = 300_000;
export const DEFAULT_CONN_LIMIT_COOLDOWN_MS = 2_500;
export const DEFAULT_CONCURRENCY_WAIT_MS = 4_000;

export const LEGACY_MASKED_EMAIL_RE = /^[^\s@]+\*\*\*[^\s@]*@[^\s@]+$/;

export function toSlotStatus(slot: InternalKeySlot, stickyCounts: Map<string, number>): KeySlotStatus {
  const rem = Math.max(0, slot.cooldownUntil - Date.now());
  const resolvedRegion =
    slot.region ||
    slot.identity?.region ||
    (slot.authType === "oauth" ? parseOAuthCredential(slot.rawKey)?.region : undefined);
  const errProbeText = `${slot.lastSyncError || ""} ${slot.autoDisabledReason || ""}`;
  const resolvedAuthFailureCategory: AuthFailureCategory | undefined =
    slot.authFailureCategory ||
    (isAccountSuspendedError(errProbeText)
      ? "account_suspended"
      : isPermanentOAuthRevocationError(errProbeText)
        ? "token_revoked"
        : undefined);
  return {
    slotId: slot.slotId,
    ...(slot.label ? { label: slot.label } : {}),
    ...(slot.group ? { group: slot.group } : {}),
    authType: slot.authType,
    addedAt: slot.addedAt,
    maskedKey: slot.maskedKey,
    ...(slot.proxyUrl ? { maskedProxy: maskProxyUrl(slot.proxyUrl) } : {}),
    ...(slot.chatAgentId ? { chatAgentId: slot.chatAgentId } : {}),
    ...(slot.chatAgentId && typeof slot.chatAgentAutoManaged === "boolean"
      ? { chatAgentAutoManaged: slot.chatAgentAutoManaged }
      : {}),
    enabled: slot.enabled,
    healthy: slot.enabled && rem === 0 && !slot.autoPoolExhausted && !slot.apiPoolExhausted,
    ...(slot.autoDisabledReason ? { autoDisabledReason: slot.autoDisabledReason } : {}),
    ...(slot.autoDisabledKind && !slot.enabled ? { autoDisabledKind: slot.autoDisabledKind } : {}),
    ...(resolvedAuthFailureCategory ? { authFailureCategory: resolvedAuthFailureCategory } : {}),
    ...(slot.autoDisabledKind === "quota" && !slot.enabled && slot.autoResetAtMs
      ? { autoRecoverAt: new Date(slot.autoResetAtMs).toISOString() }
      : {}),
    apiPoolExhausted: slot.apiPoolExhausted,
    autoPoolExhausted: slot.autoPoolExhausted,
    activeInflight: slot.activeInflight,
    stickySessions: stickyCounts.get(slot.slotId) ?? 0,
    cooldownRemainingMs: rem,
    totalSelected: slot.selected,
    affinityHits: slot.affinityHits,
    rateLimitHits: slot.rateLimits,
    quotaExhaustedHits: slot.quotaExhaustedHits,
    authErrors: slot.authErrors,
    ...(slot.identity ? { identity: slot.identity } : {}),
    ...(resolvedRegion ? { region: resolvedRegion } : {}),
    ...(slot.capabilities ? { capabilities: slot.capabilities } : {}),
    ...(slot.quota ? { quota: slot.quota } : {}),
    ...(slot.bot ? { bot: slot.bot } : {}),
    ...(slot.cloudSessionCount !== undefined ? { cloudSessionCount: slot.cloudSessionCount } : {}),
    ...(slot.tokenRemainingSec !== undefined ? { tokenRemainingSec: slot.tokenRemainingSec } : {}),
    ...(slot.lastSyncError ? { lastSyncError: slot.lastSyncError } : {}),
    ...(slot.quotaUpdatedAt ? { quotaUpdatedAt: slot.quotaUpdatedAt } : {}),
  };
}
