import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isAccountSuspendedError,
  isPermanentOAuthRevocationError,
} from "../../aws-quick/oauth-client.js";
import { TASK_LANE_ANCHOR_PROMPT } from "../../aws-quick/scheduled-anchor.js";
import { DEFAULT_CODING_AGENT_INSTRUCTIONS } from "../../aws-quick/ws-transport.js";
import {
  hashEnvKeyForSeedTracking,
  POOL_STATE_VERSION,
  type PersistedPoolState,
} from "../pool-state-store.js";
import {
  parseRoutedModelThinkingMode,
  parseSanitizeClientSystemPromptMode,
  parseToolBridgeMode,
  type AutoDisabledState,
} from "../types.js";
import {
  LEGACY_MASKED_EMAIL_RE,
  normalizeAccountGroup,
  validateChatAgentId,
  type InternalKeySlot,
  type PoolRoutingSettings,
  type PoolRoutingState,
  type SavedIdentityEntry,
  type UpstreamKeyPoolConfig,
} from "./shared.js";

export function initPoolRoutingState(config: UpstreamKeyPoolConfig): PoolRoutingState {
  const customAgentPrompt = config.customAgentPrompt?.trim() || undefined;
  const taskLaneAnchorPrompt = config.taskLaneAnchorPrompt?.trim() || undefined;
  let customAgentPromptBaseHash: string | undefined;
  let taskLaneAnchorPromptBaseHash: string | undefined;

  if (customAgentPrompt && customAgentPrompt !== DEFAULT_CODING_AGENT_INSTRUCTIONS.trim()) {
    customAgentPromptBaseHash = crypto
      .createHash("sha256")
      .update(DEFAULT_CODING_AGENT_INSTRUCTIONS.trim())
      .digest("hex")
      .slice(0, 8);
  }
  if (taskLaneAnchorPrompt && taskLaneAnchorPrompt !== TASK_LANE_ANCHOR_PROMPT.trim()) {
    taskLaneAnchorPromptBaseHash = crypto
      .createHash("sha256")
      .update(TASK_LANE_ANCHOR_PROMPT.trim())
      .digest("hex")
      .slice(0, 8);
  }

  const chatAgentId = (() => {
    try {
      return validateChatAgentId(config.chatAgentId);
    } catch {
      console.warn("[key-pool] Ignoring invalid startup CHAT_AGENT_ID configuration.");
      return undefined;
    }
  })();

  return {
    lbStrategy: config.lbStrategy,
    sessionAffinityEnabled: config.sessionAffinityEnabled,
    sessionAffinityTtlMs: config.sessionAffinityTtlMs,
    autoDisableExhaustedKeys: config.autoDisableExhaustedKeys,
    incognitoMode: config.incognitoMode !== false,
    taskLaneEnabled: config.taskLaneEnabled === true,
    taskLaneStateful: config.taskLaneStateful !== false,
    autoEnsureCodingAgent: config.autoEnsureCodingAgent !== false,
    ...(customAgentPrompt ? { customAgentPrompt } : {}),
    ...(customAgentPromptBaseHash ? { customAgentPromptBaseHash } : {}),
    ...(taskLaneAnchorPrompt ? { taskLaneAnchorPrompt } : {}),
    ...(taskLaneAnchorPromptBaseHash ? { taskLaneAnchorPromptBaseHash } : {}),
    taskLaneToolSpecEvery:
      typeof config.taskLaneToolSpecEvery === "number" && Number.isFinite(config.taskLaneToolSpecEvery)
        ? Math.max(0, Math.min(50, Math.trunc(config.taskLaneToolSpecEvery)))
        : 6,
    proactiveWorkspaceTools: config.proactiveWorkspaceTools !== false,
    ...(config.toolBridgeExtraNote?.trim().slice(0, 600)
      ? { toolBridgeExtraNote: config.toolBridgeExtraNote.trim().slice(0, 600) }
      : {}),
    sanitizeClientSystemPrompt: parseSanitizeClientSystemPromptMode(config.sanitizeClientSystemPrompt),
    toolBridgeMode: parseToolBridgeMode(config.toolBridgeMode),
    showRoutedModelInThinking: parseRoutedModelThinkingMode(config.showRoutedModelInThinking),
    ...(chatAgentId ? { chatAgentId } : {}),
  };
}

export function getPoolRoutingSettings(routing: PoolRoutingState): PoolRoutingSettings {
  return {
    lbStrategy: routing.lbStrategy,
    sessionAffinityEnabled: routing.sessionAffinityEnabled,
    sessionAffinityTtlSeconds: Math.round(routing.sessionAffinityTtlMs / 1000),
    autoDisableExhaustedKeys: routing.autoDisableExhaustedKeys,
    incognitoMode: routing.incognitoMode,
    taskLaneEnabled: routing.taskLaneEnabled,
    taskLaneStateful: routing.taskLaneStateful,
    autoEnsureCodingAgent: routing.autoEnsureCodingAgent,
    ...(routing.customAgentPrompt ? { customAgentPrompt: routing.customAgentPrompt } : {}),
    ...(routing.customAgentPromptBaseHash ? { customAgentPromptBaseHash: routing.customAgentPromptBaseHash } : {}),
    ...(routing.taskLaneAnchorPrompt ? { taskLaneAnchorPrompt: routing.taskLaneAnchorPrompt } : {}),
    ...(routing.taskLaneAnchorPromptBaseHash
      ? { taskLaneAnchorPromptBaseHash: routing.taskLaneAnchorPromptBaseHash }
      : {}),
    taskLaneToolSpecEvery: routing.taskLaneToolSpecEvery,
    proactiveWorkspaceTools: routing.proactiveWorkspaceTools,
    ...(routing.toolBridgeExtraNote ? { toolBridgeExtraNote: routing.toolBridgeExtraNote } : {}),
    sanitizeClientSystemPrompt: routing.sanitizeClientSystemPrompt,
    toolBridgeMode: routing.toolBridgeMode ?? "auto",
    showRoutedModelInThinking: routing.showRoutedModelInThinking,
    ...(routing.chatAgentId ? { chatAgentId: routing.chatAgentId } : {}),
  };
}

export function applyPoolRoutingSettingsPatch(
  routing: PoolRoutingState,
  patch: Partial<PoolRoutingSettings>,
  onAffinityDisabled: () => void,
): void {
  const hasChatAgentId = typeof patch.chatAgentId === "string";
  const validatedChatAgentId = hasChatAgentId ? validateChatAgentId(patch.chatAgentId) : undefined;
  if (patch.lbStrategy) routing.lbStrategy = patch.lbStrategy;
  if (typeof patch.sessionAffinityEnabled === "boolean") {
    routing.sessionAffinityEnabled = patch.sessionAffinityEnabled;
    if (!patch.sessionAffinityEnabled) onAffinityDisabled();
  }
  if (
    typeof patch.sessionAffinityTtlSeconds === "number" &&
    Number.isFinite(patch.sessionAffinityTtlSeconds) &&
    patch.sessionAffinityTtlSeconds >= 10
  ) {
    // Cap at 30 days so huge finite values (e.g. 1e308) can never overflow `* 1000` into `Infinity`.
    const cappedSeconds = Math.min(patch.sessionAffinityTtlSeconds, 30 * 24 * 3600);
    routing.sessionAffinityTtlMs = Math.floor(cappedSeconds * 1000);
  }
  if (typeof patch.autoDisableExhaustedKeys === "boolean") {
    routing.autoDisableExhaustedKeys = patch.autoDisableExhaustedKeys;
  }
  if (typeof patch.incognitoMode === "boolean") {
    routing.incognitoMode = patch.incognitoMode;
  }
  if (typeof patch.taskLaneEnabled === "boolean") {
    routing.taskLaneEnabled = patch.taskLaneEnabled;
  }
  if (typeof patch.taskLaneStateful === "boolean") {
    routing.taskLaneStateful = patch.taskLaneStateful;
  }
  if (typeof patch.autoEnsureCodingAgent === "boolean") {
    routing.autoEnsureCodingAgent = patch.autoEnsureCodingAgent;
  }
  if (typeof patch.customAgentPrompt === "string") {
    routing.customAgentPrompt = patch.customAgentPrompt.trim().slice(0, 4000) || undefined;
    if (!routing.customAgentPrompt) routing.customAgentPromptBaseHash = undefined;
  }
  if (typeof patch.customAgentPromptBaseHash === "string") {
    routing.customAgentPromptBaseHash = patch.customAgentPromptBaseHash.trim().slice(0, 16) || undefined;
  }
  if (typeof patch.taskLaneAnchorPrompt === "string") {
    routing.taskLaneAnchorPrompt = patch.taskLaneAnchorPrompt.trim().slice(0, 2000) || undefined;
    if (!routing.taskLaneAnchorPrompt) routing.taskLaneAnchorPromptBaseHash = undefined;
  }
  if (typeof patch.taskLaneAnchorPromptBaseHash === "string") {
    routing.taskLaneAnchorPromptBaseHash = patch.taskLaneAnchorPromptBaseHash.trim().slice(0, 16) || undefined;
  }
  if (typeof patch.taskLaneToolSpecEvery === "number" && Number.isFinite(patch.taskLaneToolSpecEvery)) {
    routing.taskLaneToolSpecEvery = Math.max(0, Math.min(50, Math.trunc(patch.taskLaneToolSpecEvery)));
  }
  if (typeof patch.proactiveWorkspaceTools === "boolean") {
    routing.proactiveWorkspaceTools = patch.proactiveWorkspaceTools;
  }
  if (typeof patch.toolBridgeExtraNote === "string") {
    routing.toolBridgeExtraNote = patch.toolBridgeExtraNote.trim().slice(0, 600) || undefined;
  }
  if (patch.sanitizeClientSystemPrompt !== undefined) {
    routing.sanitizeClientSystemPrompt = parseSanitizeClientSystemPromptMode(patch.sanitizeClientSystemPrompt);
  }
  if (patch.toolBridgeMode !== undefined) {
    routing.toolBridgeMode = parseToolBridgeMode(patch.toolBridgeMode);
  }
  if (patch.showRoutedModelInThinking !== undefined) {
    routing.showRoutedModelInThinking = parseRoutedModelThinkingMode(patch.showRoutedModelInThinking);
  }
  if (hasChatAgentId) {
    routing.chatAgentId = validatedChatAgentId;
  }
}

export function loadSavedIdentitiesFromFile(
  identityFilePath: string | undefined,
  savedIdentities: Record<string, SavedIdentityEntry>,
): void {
  if (!identityFilePath) return;
  try {
    const raw = fs.readFileSync(identityFilePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        if (v && typeof v === "object") {
          const rec = v as Record<string, unknown>;
          savedIdentities[k] = {
            ...(typeof rec.userEmail === "string" && rec.userEmail.trim() ? { userEmail: rec.userEmail.trim() } : {}),
            ...(typeof rec.displayName === "string" && rec.displayName.trim()
              ? { displayName: rec.displayName.trim() }
              : {}),
          };
        }
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") {
      console.warn(`[key-pool] Failed to load saved identities from ${identityFilePath}:`, err instanceof Error ? err.message : String(err));
    }
  }
}

export function persistSavedIdentitiesToFile(
  identityFilePath: string | undefined,
  savedIdentities: Record<string, SavedIdentityEntry>,
): void {
  if (!identityFilePath) return;
  const tmp = `${identityFilePath}.tmp.${process.pid}`;
  try {
    const dir = path.dirname(identityFilePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(savedIdentities, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      // Non-POSIX filesystems
    }
    fs.renameSync(tmp, identityFilePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch { }
    console.warn(`[key-pool] Failed to persist saved identities to ${identityFilePath}:`, err instanceof Error ? err.message : String(err));
  }
}

export function buildPersistedPoolState(ctx: {
  slots: readonly InternalKeySlot[];
  accountGroups: ReadonlySet<string>;
  seenEnvKeyHashes: ReadonlySet<string>;
  migratedFromEnvAt?: string;
  routing: PoolRoutingState;
}): PersistedPoolState {
  const keyLabels: Record<string, string> = {};
  const keyProxies: Record<string, string> = {};
  const keyGroups: Record<string, string> = {};
  const keyChatAgentIds: Record<string, string> = {};
  const keyChatAgentAutoManaged: Record<string, boolean> = {};
  const keyAddedAt: Record<string, number> = {};
  const groupSet = new Set<string>(ctx.accountGroups);
  for (const s of ctx.slots) {
    if (s.label) keyLabels[s.slotId] = s.label;
    if (s.proxyUrl) keyProxies[s.slotId] = s.proxyUrl;
    if (s.group) {
      keyGroups[s.slotId] = s.group;
      groupSet.add(s.group);
    }
    if (s.chatAgentId) {
      keyChatAgentIds[s.slotId] = s.chatAgentId;
      if (typeof s.chatAgentAutoManaged === "boolean") {
        keyChatAgentAutoManaged[s.slotId] = s.chatAgentAutoManaged;
      }
    }
    if (s.addedAt) keyAddedAt[s.slotId] = s.addedAt;
  }
  const keyAutoDisabled: Record<string, AutoDisabledState> = {};
  for (const s of ctx.slots) {
    if (!s.enabled && s.autoDisabledKind && s.autoDisabledReason) {
      keyAutoDisabled[s.slotId] = {
        kind: s.autoDisabledKind,
        reason: s.autoDisabledReason,
        ...(s.autoResetAtMs ? { resetAtMs: s.autoResetAtMs } : {}),
        ...(s.authPermanentlyRevoked ? { permanent: true } : {}),
        ...(s.authFailureCategory ? { authFailureCategory: s.authFailureCategory } : {}),
      };
    }
  }
  const { routing } = ctx;
  return {
    version: POOL_STATE_VERSION,
    updatedAt: new Date().toISOString(),
    ...(ctx.migratedFromEnvAt ? { migratedFromEnvAt: ctx.migratedFromEnvAt } : {}),
    seenEnvKeyHashes: Array.from(ctx.seenEnvKeyHashes),
    activeKeys: ctx.slots.filter((s) => s.enabled).map((s) => s.rawKey),
    disabledKeys: ctx.slots.filter((s) => !s.enabled).map((s) => s.rawKey),
    keyLabels,
    keyProxies,
    accountGroups: Array.from(groupSet).sort((a, b) => a.localeCompare(b)),
    keyGroups,
    chatAgentId: routing.chatAgentId ?? "",
    keyChatAgentIds,
    ...(Object.keys(keyChatAgentAutoManaged).length > 0 ? { keyChatAgentAutoManaged } : {}),
    keyAddedAt,
    keyAutoDisabled,
    lbStrategy: routing.lbStrategy,
    sessionAffinityEnabled: routing.sessionAffinityEnabled,
    sessionAffinityTtlMs: routing.sessionAffinityTtlMs,
    autoDisableExhaustedKeys: routing.autoDisableExhaustedKeys,
    incognitoMode: routing.incognitoMode,
    taskLaneEnabled: routing.taskLaneEnabled,
    taskLaneStateful: routing.taskLaneStateful,
    autoEnsureCodingAgent: routing.autoEnsureCodingAgent,
    customAgentPrompt: routing.customAgentPrompt ?? "",
    ...(routing.customAgentPromptBaseHash ? { customAgentPromptBaseHash: routing.customAgentPromptBaseHash } : {}),
    taskLaneAnchorPrompt: routing.taskLaneAnchorPrompt ?? "",
    ...(routing.taskLaneAnchorPromptBaseHash
      ? { taskLaneAnchorPromptBaseHash: routing.taskLaneAnchorPromptBaseHash }
      : {}),
    taskLaneToolSpecEvery: routing.taskLaneToolSpecEvery,
    proactiveWorkspaceTools: routing.proactiveWorkspaceTools,
    toolBridgeExtraNote: routing.toolBridgeExtraNote ?? "",
    sanitizeClientSystemPrompt: routing.sanitizeClientSystemPrompt,
    toolBridgeMode: routing.toolBridgeMode ?? "auto",
    showRoutedModelInThinking: routing.showRoutedModelInThinking,
  };
}

export interface HydratePoolOnBootContext {
  config: UpstreamKeyPoolConfig;
  persistedState: PersistedPoolState | null;
  persistedStateCorrupt?: boolean;
  routing: PoolRoutingState;
  slots: InternalKeySlot[];
  accountGroups: Set<string>;
  seenEnvKeyHashes: Set<string>;
  hasPoolStateWriter: boolean;
  setMigratedFromEnvAt: (value: string | undefined) => void;
  upsertInternal: (rawKey: string, enabled: boolean, label?: string) => InternalKeySlot;
  persist: (opts?: { mirrorToEnv?: boolean }) => void;
  flushSync: () => void;
}

export function hydratePoolOnBoot(ctx: HydratePoolOnBootContext): void {
  const { config, persistedState, routing } = ctx;
  const bootNow = Date.now();

  if (persistedState) {
    // Authoritative runtime state from `${dataDir}/pool-state.json`
    routing.lbStrategy = persistedState.lbStrategy;
    routing.sessionAffinityEnabled = persistedState.sessionAffinityEnabled;
    routing.sessionAffinityTtlMs = persistedState.sessionAffinityTtlMs;
    routing.autoDisableExhaustedKeys = persistedState.autoDisableExhaustedKeys;
    routing.incognitoMode = persistedState.incognitoMode;
    if (typeof persistedState.taskLaneEnabled === "boolean") {
      routing.taskLaneEnabled = persistedState.taskLaneEnabled;
    }
    if (typeof persistedState.taskLaneStateful === "boolean") {
      routing.taskLaneStateful = persistedState.taskLaneStateful;
    }
    routing.autoEnsureCodingAgent = persistedState.autoEnsureCodingAgent;
    if (typeof persistedState.customAgentPrompt === "string") {
      routing.customAgentPrompt = persistedState.customAgentPrompt.trim() || undefined;
    }
    if (typeof persistedState.customAgentPromptBaseHash === "string") {
      routing.customAgentPromptBaseHash = persistedState.customAgentPromptBaseHash.trim().slice(0, 16) || undefined;
    } else if (typeof persistedState.customAgentPrompt === "string") {
      if (routing.customAgentPrompt && routing.customAgentPrompt !== DEFAULT_CODING_AGENT_INSTRUCTIONS.trim()) {
        // Legacy pre-v0.1.33 pool-state.json had custom prompt without BaseHash: mark "legacy" so user sees default diff notice once.
        routing.customAgentPromptBaseHash = "legacy";
      } else {
        // Explicitly cleared in pool-state.json: drop any constructor-seeded `.env` BaseHash.
        routing.customAgentPromptBaseHash = undefined;
      }
    }
    if (typeof persistedState.taskLaneAnchorPrompt === "string") {
      routing.taskLaneAnchorPrompt = persistedState.taskLaneAnchorPrompt.trim() || undefined;
    }
    if (typeof persistedState.taskLaneAnchorPromptBaseHash === "string") {
      routing.taskLaneAnchorPromptBaseHash =
        persistedState.taskLaneAnchorPromptBaseHash.trim().slice(0, 16) || undefined;
    } else if (typeof persistedState.taskLaneAnchorPrompt === "string") {
      if (routing.taskLaneAnchorPrompt && routing.taskLaneAnchorPrompt !== TASK_LANE_ANCHOR_PROMPT.trim()) {
        routing.taskLaneAnchorPromptBaseHash = "legacy";
      } else {
        routing.taskLaneAnchorPromptBaseHash = undefined;
      }
    }
    if (typeof persistedState.taskLaneToolSpecEvery === "number") {
      routing.taskLaneToolSpecEvery = Math.max(0, Math.min(50, Math.trunc(persistedState.taskLaneToolSpecEvery)));
    }
    if (typeof persistedState.proactiveWorkspaceTools === "boolean") {
      routing.proactiveWorkspaceTools = persistedState.proactiveWorkspaceTools;
    }
    if (typeof persistedState.toolBridgeExtraNote === "string") {
      routing.toolBridgeExtraNote = persistedState.toolBridgeExtraNote.trim().slice(0, 600) || undefined;
    }
    let migratedV1Sanitize = false;
    if (persistedState.sanitizeClientSystemPrompt !== undefined) {
      const persistedSanitize = parseSanitizeClientSystemPromptMode(persistedState.sanitizeClientSystemPrompt);
      // One-time v1 -> v2 upgrade: pre-v0.1.33 serialized the old default `"false"` into BOTH
      // `pool-state.json` (version 1) and `.env` (via `mirrorToEnv`). Promote `"false"` to the new
      // `"whitelist"` default (while preserving an explicit `"strip"` in `.env`), and flush `version: 2`
      // so any subsequent explicit `"false"` selection at version >= 2 is permanently honored.
      if (persistedState.version < 2 && persistedSanitize === "false") {
        if (routing.sanitizeClientSystemPrompt === "false") {
          routing.sanitizeClientSystemPrompt = "whitelist";
        }
        migratedV1Sanitize = true;
      } else {
        routing.sanitizeClientSystemPrompt = persistedSanitize;
      }
    }
    if (persistedState.toolBridgeMode !== undefined) {
      routing.toolBridgeMode = parseToolBridgeMode(persistedState.toolBridgeMode);
    }
    if (persistedState.showRoutedModelInThinking !== undefined) {
      routing.showRoutedModelInThinking = parseRoutedModelThinkingMode(persistedState.showRoutedModelInThinking);
    }
    routing.chatAgentId = (() => {
      try {
        return validateChatAgentId(persistedState.chatAgentId);
      } catch {
        console.warn("[key-pool] Ignoring invalid persisted chatAgentId.");
        return undefined;
      }
    })();
    ctx.setMigratedFromEnvAt(persistedState.migratedFromEnvAt);
    for (const h of persistedState.seenEnvKeyHashes) ctx.seenEnvKeyHashes.add(h);

    const normalizeLoadedAgent = (raw?: string): string | undefined => {
      if (!raw) return undefined;
      try {
        return validateChatAgentId(raw);
      } catch {
        console.warn("[key-pool] Ignoring invalid persisted slot chatAgentId.");
        return undefined;
      }
    };

    const normalizeLoadedGroup = (raw?: string): string | undefined => {
      if (!raw) return undefined;
      try {
        return normalizeAccountGroup(raw);
      } catch {
        return undefined;
      }
    };
    for (const g of persistedState.accountGroups ?? []) {
      const ng = normalizeLoadedGroup(g);
      if (ng) ctx.accountGroups.add(ng);
    }

    const applySavedAutoDisabled = (
      s: InternalKeySlot,
      saved: PersistedPoolState["keyAutoDisabled"][string] | undefined,
    ): void => {
      if (!saved) return;
      s.autoDisabledKind = saved.kind;
      s.autoDisabledReason = saved.reason || undefined;
      if (saved.resetAtMs) s.autoResetAtMs = saved.resetAtMs;
      const inferredSuspended = isAccountSuspendedError(saved.reason);
      const inferredRevoked = isPermanentOAuthRevocationError(saved.reason);
      if (saved.authFailureCategory) {
        s.authFailureCategory = saved.authFailureCategory;
      } else if (inferredSuspended) {
        s.authFailureCategory = "account_suspended";
      } else if (inferredRevoked) {
        s.authFailureCategory = "token_revoked";
      }
      if (saved.kind === "auth" && Boolean(saved.permanent || inferredSuspended || inferredRevoked)) {
        s.authPermanentlyRevoked = true;
      }
    };

    const totalPersistedKeys = persistedState.activeKeys.length + persistedState.disabledKeys.length;
    let bootIdx = 0;
    const hydratePersistedSlot = (rawKey: string, enabled: boolean): void => {
      if (!enabled && ctx.slots.some((s) => s.rawKey === rawKey)) return;
      const s = ctx.upsertInternal(rawKey, enabled);
      if (persistedState.keyLabels[s.slotId]) s.label = persistedState.keyLabels[s.slotId];
      if (persistedState.keyProxies[s.slotId]) s.proxyUrl = persistedState.keyProxies[s.slotId];
      const grp = normalizeLoadedGroup(persistedState.keyGroups?.[s.slotId]);
      if (grp) {
        s.group = grp;
        ctx.accountGroups.add(grp);
      }
      if (persistedState.keyChatAgentIds[s.slotId]) {
        s.chatAgentId = normalizeLoadedAgent(persistedState.keyChatAgentIds[s.slotId]);
        if (s.chatAgentId && typeof persistedState.keyChatAgentAutoManaged?.[s.slotId] === "boolean") {
          s.chatAgentAutoManaged = persistedState.keyChatAgentAutoManaged[s.slotId];
        }
      }
      s.addedAt = persistedState.keyAddedAt[s.slotId] ?? bootNow - (totalPersistedKeys - bootIdx) * 1000;
      bootIdx += 1;
      if (!enabled) applySavedAutoDisabled(s, persistedState.keyAutoDisabled[s.slotId]);
    };
    for (const k of persistedState.activeKeys) hydratePersistedSlot(k, true);
    for (const k of persistedState.disabledKeys) hydratePersistedSlot(k, false);

    // Smart `.env` new-key merge: if user manually added a brand-new token to `.env` after migration,
    // import it automatically without re-adding deleted keys or old rotated OAuth refresh tokens.
    let mergedNewEnvKeys = false;
    const hasRealPersistedSlots = ctx.slots.some((s) => s.rawKey !== "local-outpost");
    const tryImportNewEnvKey = (rawKey: string, enabled: boolean) => {
      if (rawKey === "local-outpost" && hasRealPersistedSlots) return;
      const hash = hashEnvKeyForSeedTracking(rawKey);
      if (ctx.seenEnvKeyHashes.has(hash)) return;
      ctx.seenEnvKeyHashes.add(hash);
      if (!ctx.slots.some((s) => s.rawKey === rawKey)) {
        const s = ctx.upsertInternal(rawKey, enabled);
        if (config.keyLabels[s.slotId]) s.label = config.keyLabels[s.slotId];
        if (config.keyProxies?.[s.slotId]) s.proxyUrl = config.keyProxies[s.slotId];
        if (config.keyChatAgentIds?.[s.slotId]) s.chatAgentId = normalizeLoadedAgent(config.keyChatAgentIds[s.slotId]);
        s.addedAt = config.keyAddedAt?.[s.slotId] ?? Date.now();
        if (!enabled) applySavedAutoDisabled(s, config.keyAutoDisabled?.[s.slotId]);
        mergedNewEnvKeys = true;
      }
    };
    for (const k of config.quickTokens) tryImportNewEnvKey(k, true);
    for (const k of config.disabledQuickTokens) tryImportNewEnvKey(k, false);
    if (mergedNewEnvKeys || migratedV1Sanitize) {
      ctx.persist();
      if (migratedV1Sanitize) {
        ctx.flushSync();
      }
    }
  } else {
    // First boot / seamless migration from `.env`
    const totalBootKeys = config.quickTokens.length + config.disabledQuickTokens.length;
    let bootIdx = 0;
    const hydrateEnvBootSlot = (rawKey: string, enabled: boolean): void => {
      ctx.seenEnvKeyHashes.add(hashEnvKeyForSeedTracking(rawKey));
      if (!enabled && ctx.slots.some((s) => s.rawKey === rawKey)) return;
      const s = ctx.upsertInternal(rawKey, enabled);
      if (config.keyLabels[s.slotId]) s.label = config.keyLabels[s.slotId];
      if (config.keyProxies?.[s.slotId]) s.proxyUrl = config.keyProxies[s.slotId];
      if (config.keyChatAgentIds?.[s.slotId]) {
        try {
          s.chatAgentId = validateChatAgentId(config.keyChatAgentIds[s.slotId]);
        } catch {
          console.warn("[key-pool] Ignoring invalid .env slot chatAgentId.");
        }
      }
      s.addedAt = config.keyAddedAt?.[s.slotId] ?? bootNow - (totalBootKeys - bootIdx) * 1000;
      bootIdx += 1;
      if (!enabled) {
        const saved = config.keyAutoDisabled?.[s.slotId];
        if (saved) {
          s.autoDisabledKind = saved.kind;
          s.autoDisabledReason = saved.reason || undefined;
          if (saved.resetAtMs) s.autoResetAtMs = saved.resetAtMs;
          const inferredSuspended = isAccountSuspendedError(saved.reason);
          const inferredRevoked = isPermanentOAuthRevocationError(saved.reason);
          if (inferredSuspended) s.authFailureCategory = "account_suspended";
          else if (inferredRevoked) s.authFailureCategory = "token_revoked";
          if (saved.kind === "auth" && Boolean(saved.permanent || inferredSuspended || inferredRevoked)) {
            s.authPermanentlyRevoked = true;
          }
        }
      }
    };
    for (const k of config.quickTokens) hydrateEnvBootSlot(k, true);
    for (const k of config.disabledQuickTokens) hydrateEnvBootSlot(k, false);
    if (ctx.hasPoolStateWriter && !ctx.persistedStateCorrupt) {
      ctx.setMigratedFromEnvAt(new Date().toISOString());
      ctx.flushSync();
    }
  }

  // Automatically restore legacy v0.1.28 auto-masked email labels (e.g. `a***e@example.com`) back to full emails
  // while leaving custom operator aliases (e.g. `quick-wb-8`) untouched.
  let healedMaskedLabels = false;
  for (const s of ctx.slots) {
    const cur = (s.label || "").trim();
    const realEmail = s.identity?.userEmail?.trim();
    if (cur && LEGACY_MASKED_EMAIL_RE.test(cur) && realEmail && realEmail.includes("@") && !realEmail.includes("***")) {
      s.label = realEmail;
      healedMaskedLabels = true;
    }
  }
  if (healedMaskedLabels) {
    ctx.persist();
  }
}
