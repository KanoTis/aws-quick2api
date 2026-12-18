import crypto from "node:crypto";
import { getCachedOAuthUserIdentity } from "../aws-quick/oauth-client.js";
import { parseQuickCredential, stopSharedOutpost } from "../aws-quick/outpost-singleton.js";
import type { SDKModel } from "../aws-quick/types.js";
import {
  createAndPublishCodingAgentForKey as createCodingAgentViaWs,
  DEFAULT_CODING_AGENT_DESCRIPTION,
  DEFAULT_CODING_AGENT_INSTRUCTIONS,
  DEFAULT_CODING_AGENT_NAME,
  deleteCloudSessionsForKey as deleteCloudSessionsViaWs,
  LEGACY_CODING_AGENT_NAMES,
  listChatAgentsForKey as listChatAgentsViaWs,
  normalizeChatAgentShortId,
  updateAndPublishAgentForKey as updateAgentViaWs,
  type QuickChatAgentInfo,
  type QuickWebSocketFactory,
} from "../aws-quick/ws-transport.js";
import { listLiveModels, resolveModelSelection } from "../services/model-catalog.js";
import type { UsageTracker } from "../services/usage-tracker.js";
import { CodingAgentSyncManager, type SyncCodingAgentOptions, type SyncCodingAgentResult } from "./engine/agent-sync.js";
import {
  createInflightCloudThreadTracker,
  resolveProxyTargetHintUrl,
  type OnTurnExecMeta,
  type TurnLeaseOptions,
} from "./engine/engine-helpers.js";
import {
  executeNativeOutpostBridge,
  redactTurnErrorInPlace,
} from "./engine/native-outpost-bridge.js";
import { StandbyWsPrewarmer } from "./engine/standby-prewarmer.js";
import { executeTurnWithPoolCore } from "./engine/turn-failover.js";
import {
  applySelectionRetryOverrides,
  buildTurnToolFilter,
  prepareTaskLaneTurn,
  prepareTurnPayloadAndChunks,
  prepareTurnPrompts,
} from "./engine/turn-preparation.js";
import {
  borrowWarmOrEditBranch,
  startStandbyAndSpeculativeDial,
} from "./engine/turn-ws-dialer.js";
import { ExecutionLaneRegistry } from "./execution-lanes.js";
import type { UpstreamKeyPool } from "./key-pool.js";
import {
  assertSafeRemoteImageUrl,
  buildOutOfBandContextPrompt,
  buildQuickImageAttachments,
  estimatePromptTokens,
  isPrivateOrReservedIp,
  mapAttachmentUploadError,
  pinnedHttpGet,
  prevalidateTurnMediaPayloads,
  splitPromptIntoSafeChunks,
  validateDecodableImageBuffer,
  type QuickAttachment,
  type QuickImageAttachment,
} from "./media-utils.js";
import { defaultPromptPipeline, PromptPipeline } from "./prompt-pipeline.js";
import {
  NativeOutpostSessionPool,
  OutpostJanitor,
  type NativeOutpostApiOverrides,
} from "./outpost-tools/index.js";
import type { UpstreamAccountIdentity } from "./stream/account-pii-redactor.js";
import { TaskLaneStrategy } from "./task-lane.js";
import { deepSanitizeClientSystemPrompt } from "./tool-bridge.js";
import {
  parseRoutedModelThinkingMode,
  runTurnStream,
  type RoutedModelThinkingMode,
  type RunTurnStreamParams,
} from "./turn-stream-runner.js";
import { isValidRealEmail } from "../utils/hash.js";
import {
  GatewayError,
  parseToolBridgeMode,
  type GatewayConfig,
  type GatewayStreamEvent,
  type ParsedProtocolTurn,
} from "./types.js";
import { StreamingUiTagSanitizer } from "./ui-tag-sanitizer.js";
import {
  classifyUpstreamError,
  isLikelySoftRefusal,
  isPseudo200ContentFilterPrefix,
  isPseudo200ContentFilterText,
  isPseudo200UsageLimitPrefix,
  isPseudo200UsageLimitText,
  mapSdkError,
  SOFT_REFUSAL_PATTERNS,
} from "./upstream-errors.js";
import { MAX_PARKED_WS_PER_SLOT, WarmSessionPool } from "./warm-session-pool.js";

// Re-export extracted helpers & constants so all external imports remain 100% backward-compatible.
export {
  assertSafeRemoteImageUrl,
  buildOutOfBandContextPrompt,
  buildQuickImageAttachments,
  classifyUpstreamError,
  deepSanitizeClientSystemPrompt,
  defaultPromptPipeline,
  PromptPipeline,
  DEFAULT_CODING_AGENT_DESCRIPTION,
  DEFAULT_CODING_AGENT_INSTRUCTIONS,
  DEFAULT_CODING_AGENT_NAME,
  parseRoutedModelThinkingMode,
  estimatePromptTokens,
  isLikelySoftRefusal,
  isPrivateOrReservedIp,
  isPseudo200ContentFilterPrefix,
  isPseudo200ContentFilterText,
  isPseudo200UsageLimitPrefix,
  isPseudo200UsageLimitText,
  LEGACY_CODING_AGENT_NAMES,
  mapAttachmentUploadError,
  mapSdkError,
  MAX_PARKED_WS_PER_SLOT,
  pinnedHttpGet,
  prevalidateTurnMediaPayloads,
  SOFT_REFUSAL_PATTERNS,
  splitPromptIntoSafeChunks,
  validateDecodableImageBuffer,
  type QuickAttachment,
  type QuickChatAgentInfo,
  type QuickImageAttachment,
};

export class QuickExecutionEngine {
  private readonly config: GatewayConfig;
  private readonly usageTracker: UsageTracker;
  private readonly modelListFetcher?: (apiKey: string) => Promise<SDKModel[]>;
  private readonly webSocketFactory?: QuickWebSocketFactory;
  private readonly outpostApiOverrides?: NativeOutpostApiOverrides;
  private readonly autoEnsureCodingAgent: boolean;
  private readonly showRoutedModelInThinking: RoutedModelThinkingMode;
  private readonly webSearchEnabled: boolean;
  private readonly workingSessionIds = new Map<string, string>();
  private readonly slotConnectedIdentities = new Map<string, UpstreamAccountIdentity>();
  private readonly observedModelBySlotMode = new Map<string, string>();
  private readonly observedModelByMode = new Map<string, string>();
  private readonly warmPool: WarmSessionPool;
  private readonly nativeOutpostPool: NativeOutpostSessionPool;
  private outpostJanitor: OutpostJanitor | null = null;
  private readonly laneRegistry: ExecutionLaneRegistry;
  private readonly inflightCloudThreads = new Map<string, number>();
  private readonly standbyPrewarmer: StandbyWsPrewarmer;
  private readonly agentSync: CodingAgentSyncManager;

  constructor(options: {
    config: GatewayConfig;
    usageTracker: UsageTracker;
    modelListFetcher?: (apiKey: string) => Promise<SDKModel[]>;
    webSocketFactory?: QuickWebSocketFactory;
    outpostApiOverrides?: NativeOutpostApiOverrides;
    enableStandbyPrewarmWithFactory?: boolean;
    standbyTtlMs?: number;
    standbyMaintainIntervalMs?: number;
    standbyReplenishDelayMs?: number;
  }) {
    this.config = options.config;
    this.usageTracker = options.usageTracker;
    this.modelListFetcher = options.modelListFetcher;
    this.webSocketFactory = options.webSocketFactory;
    this.outpostApiOverrides = options.outpostApiOverrides;
    this.nativeOutpostPool = new NativeOutpostSessionPool({
      ...(options.outpostApiOverrides?.unregisterOutpost
        ? { unregisterFn: options.outpostApiOverrides.unregisterOutpost }
        : {}),
    });
    this.warmPool = new WarmSessionPool({
      maxWarmSessions: options.config.maxWarmSessions,
      warmSessionTtlMs: options.config.warmSessionTtlMs,
      parkedWsIdleTtlMs: options.config.parkedWsIdleTtlMs,
      standbyTtlMs: options.standbyTtlMs,
      onStandbyRemoved: (slotId, reason) => this.standbyPrewarmer.handleStandbyRemoved(slotId, reason),
    });
    this.standbyPrewarmer = new StandbyWsPrewarmer({
      warmPool: this.warmPool,
      getWebSocketFactory: () => this.webSocketFactory,
      getOrCreateWorkingSessionId: (slotId) => this.getOrCreateWorkingSessionId(slotId),
      onConnectedIdentity: (slotId, expectedGen, ident) =>
        this.recordSlotConnectedIdentity(slotId, expectedGen, ident),
      enableStandbyPrewarmWithFactory: options.enableStandbyPrewarmWithFactory,
      standbyMaintainIntervalMs: options.standbyMaintainIntervalMs,
      standbyReplenishDelayMs: options.standbyReplenishDelayMs,
    });
    this.agentSync = new CodingAgentSyncManager({
      warmPool: this.warmPool,
      listChatAgentsForKey: (apiKey, proxyUrl) => this.listChatAgentsForKey(apiKey, proxyUrl),
      createAndPublishCodingAgentForKey: (apiKey, opts, proxyUrl) =>
        this.createAndPublishCodingAgentForKey(apiKey, opts, proxyUrl),
      updateAndPublishAgentForKey: (apiKey, agentId, opts, proxyUrl) =>
        this.updateAndPublishAgentForKey(apiKey, agentId, opts, proxyUrl),
      scheduleStandbyWarmup: (keyPool, slotId, delayMs, opts) =>
        this.scheduleStandbyWarmup(keyPool, slotId, delayMs, opts),
    });
    // Pluggable execution lanes: unregistering `TaskLaneStrategy` cleanly uninstalls Opus 5.5 task-stream routing.
    this.laneRegistry = new ExecutionLaneRegistry().register(new TaskLaneStrategy());
    this.autoEnsureCodingAgent =
      options.config.autoEnsureCodingAgent !== undefined
        ? options.config.autoEnsureCodingAgent
        : process.env.AUTO_ENSURE_CODING_AGENT !== "false";
    this.showRoutedModelInThinking =
      options.config.showRoutedModelInThinking ??
      parseRoutedModelThinkingMode(process.env.SHOW_ROUTED_MODEL_IN_THINKING);
    this.webSearchEnabled = process.env.WEB_SEARCH_ENABLED !== "false";
  }

  private getOrCreateWorkingSessionId(slotId: string): string {
    let workingSessionId = this.workingSessionIds.get(slotId);
    if (!workingSessionId) {
      workingSessionId = crypto.randomUUID();
      this.workingSessionIds.set(slotId, workingSessionId);
    }
    return workingSessionId;
  }

  private recordSlotConnectedIdentity(
    initialSlotId: string,
    expectedGeneration: number,
    ident: UpstreamAccountIdentity,
    liveSlotId?: string,
  ): void {
    if (!initialSlotId) return;
    // Reject late `connected` frames after `invalidateSlot`/`removeKey`/manual renewal bumped generation
    // so an old account's PII can never bleed into a renewed slot or re-insert a removed slot.
    if (this.warmPool.getSlotGeneration(initialSlotId) !== expectedGeneration) return;
    const targetSlotId =
      liveSlotId && this.warmPool.getSlotGeneration(liveSlotId) === expectedGeneration
        ? liveSlotId
        : initialSlotId;
    const prev = this.slotConnectedIdentities.get(targetSlotId);
    this.slotConnectedIdentities.set(targetSlotId, { ...prev, ...ident });
  }

  /** Records the real upstream `resolved_model_id` observed from `routing_decision` or `turn_usage`. */
  recordObservedModel(slotId: string | undefined, agentMode: string | undefined, modelId: string | undefined): void {
    const mode = typeof agentMode === "string" ? agentMode.trim() : "";
    const model = typeof modelId === "string" ? modelId.trim() : "";
    if (!mode || !model) return;
    this.observedModelByMode.set(mode, model);
    if (typeof slotId === "string" && slotId.trim()) {
      this.observedModelBySlotMode.set(`${slotId.trim()}:${mode}`, model);
    }
  }

  /** Returns the most recently observed real upstream model for `(slotId, agentMode)` or `agentMode`. */
  getObservedModelHint(slotId: string | undefined, agentMode: string): string | undefined {
    const mode = (agentMode || "").trim();
    if (!mode) return undefined;
    const bySlot = slotId?.trim() ? this.observedModelBySlotMode.get(`${slotId.trim()}:${mode}`) : undefined;
    return bySlot || this.observedModelByMode.get(mode);
  }

  /** Seeds observed model cache at startup from persisted metadata-only traces (oldest -> newest). */
  seedObservedModels(entries: Array<{ slotId?: string; agentMode?: string; resolvedModel?: string }>): void {
    for (const entry of entries) {
      this.recordObservedModel(entry.slotId, entry.agentMode, entry.resolvedModel);
    }
  }

  runtimeStats() {
    const { warmIncrementalSessions, warmIdleSessions, standbyWs } = this.warmPool.stats();
    const { parkedNativeSessions } = this.nativeOutpostPool.stats();
    return {
      parkedToolSessions: parkedNativeSessions,
      warmIncrementalSessions,
      warmIdleSessions,
      standbyWs,
      memoryStore: { blobs: 0, totalBytes: 0 },
    };
  }

  /** Drops cached lane thread mappings for an account (e.g. after `clear-cloud-sessions`). */
  invalidateTaskLaneForKey(rawKey: string): number {
    return this.laneRegistry.invalidateAccountAll(rawKey);
  }

  /** O(1) check whether a task-lane thread currently has an active streaming turn in flight. */
  isTaskLaneThreadInFlight(threadId: string): boolean {
    const taskLane = this.laneRegistry.get("task");
    return taskLane instanceof TaskLaneStrategy ? taskLane.isInFlightThread(threadId) : false;
  }

  /** O(1) check whether a standard cloud-lane thread currently has an active streaming turn in flight. */
  isCloudThreadInFlight(threadId: string): boolean {
    return (this.inflightCloudThreads.get(threadId) ?? 0) > 0;
  }

  /** Drops all cached task-lane mappings (e.g. when runtime lane settings are toggled). */
  invalidateTaskLaneAll(): void {
    const taskLane = this.laneRegistry.get("task");
    if (taskLane instanceof TaskLaneStrategy) {
      taskLane.invalidateAll();
    }
  }

  async disposeAll(): Promise<void> {
    this.outpostJanitor?.dispose();
    this.outpostJanitor = null;
    await this.nativeOutpostPool.disposeAll();
    this.standbyPrewarmer.dispose();
    await this.laneRegistry.disposeAll();
    this.warmPool.disposeAll();
    this.slotConnectedIdentities.clear();
    this.workingSessionIds.clear();
    this.observedModelBySlotMode.clear();
    stopSharedOutpost();
  }

  /**
   * Immediately invalidates parked WebSockets & warm sessions for `slotId` and bumps its generation
   * so in-flight turns with an outdated `chatAgentId` or instructions never park stale sockets.
   */
  invalidateWarmSessionsForSlot(slotId: string, opts?: { keepStandby?: boolean }): number {
    if (!opts?.keepStandby) {
      this.slotConnectedIdentities.delete(slotId);
    }
    this.nativeOutpostPool.invalidateSlot(slotId);
    const invalidated = this.warmPool.invalidateSlot(slotId, opts);
    const standbyKeyPool = this.standbyPrewarmer.getKeyPool();
    if (!opts?.keepStandby && standbyKeyPool) {
      const slot = standbyKeyPool.allManagedKeys().find((k) => k.slotId === slotId);
      if (slot?.enabled) {
        this.scheduleStandbyWarmup(standbyKeyPool, slotId, 400, { ignoreBackoff: true });
      } else if (!slot) {
        this.workingSessionIds.delete(slotId);
        for (const k of Array.from(this.observedModelBySlotMode.keys())) {
          if (k.startsWith(`${slotId}:`)) this.observedModelBySlotMode.delete(k);
        }
      }
    }
    return invalidated;
  }

  /** Read-only probe used by `UpstreamKeyPool` for standby-aware tiebreaking on cold turns. */
  hasOpenStandbyForSlot(slotId: string, isIncognito: boolean): boolean {
    return this.warmPool.hasOpenStandby(slotId, isIncognito);
  }

  /**
   * Preserves live parked & standby WebSockets when an OAuth slot's single-use refresh token
   * rotates (same account, new `slotId`).
   */
  rekeyWarmSessionsForSlot(oldSlotId: string, newSlotId: string, newRawKey?: string): void {
    this.warmPool.rekeySlot(oldSlotId, newSlotId, newRawKey);
    this.nativeOutpostPool.rekeySlot(oldSlotId, newSlotId, newRawKey);
    const oldWsId = this.workingSessionIds.get(oldSlotId);
    if (oldWsId) {
      this.workingSessionIds.delete(oldSlotId);
      if (!this.workingSessionIds.has(newSlotId)) {
        this.workingSessionIds.set(newSlotId, oldWsId);
      }
    }
    const oldConnectedIdent = this.slotConnectedIdentities.get(oldSlotId);
    if (oldConnectedIdent) {
      this.slotConnectedIdentities.delete(oldSlotId);
      if (!this.slotConnectedIdentities.has(newSlotId)) {
        this.slotConnectedIdentities.set(newSlotId, oldConnectedIdent);
      }
    }
    this.standbyPrewarmer.rekeySlot(oldSlotId, newSlotId);
    this.agentSync.rekeySlot(oldSlotId, newSlotId);
    for (const [k, v] of Array.from(this.observedModelBySlotMode.entries())) {
      if (k.startsWith(`${oldSlotId}:`)) {
        const suffix = k.slice(oldSlotId.length);
        this.observedModelBySlotMode.delete(k);
        this.observedModelBySlotMode.set(`${newSlotId}${suffix}`, v);
      }
    }
  }

  /**
   * Immediately invalidates parked WebSockets & warm sessions across all slots
   * (e.g. when global `chatAgentId` or `incognitoMode` changes).
   */
  invalidateWarmSessionsAll(opts?: { keepStandby?: boolean }): number {
    if (!opts?.keepStandby) {
      this.slotConnectedIdentities.clear();
    }
    this.nativeOutpostPool.invalidateAll();
    const invalidated = this.warmPool.invalidateAll(opts);
    const standbyKeyPool = this.standbyPrewarmer.getKeyPool();
    if (!opts?.keepStandby && standbyKeyPool) {
      this.warmStandbyPool(standbyKeyPool);
    }
    return invalidated;
  }

  /**
   * Starts a lightweight periodic safety-net loop that sweeps expired sessions and gently
   * replenishes standby WebSockets for healthy enabled OAuth slots (e.g. after transient bursts,
   * cooldown recovery, global setting toggles, or newly enabled accounts).
   */
  startStandbyMaintenance(keyPool: UpstreamKeyPool): void {
    this.standbyPrewarmer.startMaintenance(keyPool);
    if (!this.webSocketFactory && !this.outpostJanitor) {
      this.outpostJanitor = new OutpostJanitor({
        getAccounts: () => {
          const snapBySlot = new Map(keyPool.statusSnapshot().map((s) => [s.slotId, s]));
          return keyPool
            .allManagedKeys()
            .filter((k) => {
              if (!k.enabled) return false;
              if (parseQuickCredential(k.rawKey).mode !== "oauth") return false;
              const snap = snapBySlot.get(k.slotId);
              if (snap && (snap.authFailureCategory !== undefined || snap.autoDisabledKind === "auth")) {
                return false;
              }
              return true;
            })
            .map((k) => ({
              slotId: k.slotId,
              apiKey: k.rawKey,
              proxyUrl: keyPool.proxyUrlForKey(k.rawKey),
            }));
        },
      });
      this.outpostJanitor.start();
    }
  }

  /**
   * Schedules a non-blocking background pre-warm of 1 standby `session_established` WebSocket
   * for `slotId` (and caches its OAuth access token). Safe under AWS's 5-WS/account cap because
   * it skips whenever `active + parked > 3` and standby sockets are evicted first under load.
   */
  scheduleStandbyWarmup(
    keyPool: UpstreamKeyPool | undefined,
    slotId: string,
    delayMs = 300,
    opts?: { ignoreBackoff?: boolean },
  ): void {
    this.standbyPrewarmer.scheduleWarmup(keyPool, slotId, delayMs, opts);
  }

  /**
   * Staggered startup & maintenance pre-warm for enabled healthy OAuth slots (capped at 16 sockets globally).
   */
  warmStandbyPool(keyPool: UpstreamKeyPool): void {
    this.standbyPrewarmer.warmPoolAll(keyPool);
  }

  async resolveModel(
    apiKey: string,
    requestedModel: string,
    body: Record<string, unknown>,
    opts?: { taskLaneEnabled?: boolean },
  ) {
    const models = await listLiveModels(apiKey, this.modelListFetcher);
    return resolveModelSelection(requestedModel, body, models.find((m) => m.id === requestedModel), opts);
  }

  async deleteCloudSessionsForKey(apiKey: string, sessionIds: string[], proxyUrl?: string): Promise<string[]> {
    return deleteCloudSessionsViaWs(apiKey, sessionIds, proxyUrl, this.webSocketFactory);
  }

  async listChatAgentsForKey(apiKey: string, proxyUrl?: string): Promise<QuickChatAgentInfo[]> {
    return listChatAgentsViaWs(apiKey, proxyUrl, this.webSocketFactory);
  }

  async createAndPublishCodingAgentForKey(
    apiKey: string,
    opts?: { name?: string; description?: string; instructions?: string },
    proxyUrl?: string,
  ): Promise<{ agentId: string; name: string }> {
    return createCodingAgentViaWs(apiKey, opts, proxyUrl, this.webSocketFactory);
  }

  async updateAndPublishAgentForKey(
    apiKey: string,
    agentId: string,
    opts: { instructions: string; name?: string; description?: string },
    proxyUrl?: string,
  ): Promise<{ agentId: string }> {
    return updateAgentViaWs(apiKey, agentId, opts, proxyUrl, this.webSocketFactory);
  }

  /**
   * Finds an existing custom agent on the account (preferring `Coding Assistant` / legacy names,
   * otherwise any existing non-SYSTEM custom agent) or creates & publishes one, then binds it to `slotId`.
   * Deduplicates concurrent calls per `slotId` and fails open on errors.
   */
  async ensureCodingAgentForKey(
    apiKey: string,
    slotId: string,
    keyPool: UpstreamKeyPool,
    proxyUrl?: string,
    opts?: { forceCreate?: boolean },
  ): Promise<string | undefined> {
    return this.agentSync.ensureCodingAgentForKey(apiKey, slotId, keyPool, proxyUrl, opts);
  }

  /**
   * Batch/one-click cloud agent sync for an account (`create` or `upgrade`), optionally binding
   * the resulting `agentId` as default for `slotId` and hot-switching active warm sessions.
   */
  async syncCodingAgentForKey(
    apiKey: string,
    slotId: string,
    keyPool: UpstreamKeyPool,
    proxyUrl?: string,
    opts?: SyncCodingAgentOptions,
  ): Promise<SyncCodingAgentResult> {
    return this.agentSync.syncCodingAgentForKey(apiKey, slotId, keyPool, proxyUrl, opts);
  }

  async *executeTurnWithPool(
    turn: ParsedProtocolTurn,
    keyPool: UpstreamKeyPool,
    onExecMeta?: OnTurnExecMeta,
    poolOpts?: { accountGroup?: string | null },
  ): AsyncGenerator<GatewayStreamEvent, void, unknown> {
    yield* executeTurnWithPoolCore(
      {
        warmPool: this.warmPool,
        evictParkedNativeForSlot: (slotId) => this.nativeOutpostPool.evictOldestIdleForSlot(slotId),
        autoEnsureCodingAgent: this.autoEnsureCodingAgent,
        getAutoEnsureFailure: (slotId) => this.agentSync.getFailureRecord(slotId),
        ensureCodingAgentForKey: (apiKey, slotId, pool, proxyUrl, opts) =>
          this.ensureCodingAgentForKey(apiKey, slotId, pool, proxyUrl, opts),
        scheduleStandbyWarmup: (pool, slotId, delayMs, opts) =>
          this.scheduleStandbyWarmup(pool, slotId, delayMs, opts),
        executeTurnWithLease: (...args) => this.executeTurnWithLease(...args),
      },
      turn,
      keyPool,
      onExecMeta,
      poolOpts,
    );
  }

  private async *executeTurnWithLease(
    turn: ParsedProtocolTurn,
    lease: ReturnType<UpstreamKeyPool["leaseKey"]>,
    isIncognito: boolean,
    onExecMeta?: OnTurnExecMeta,
    chatAgentId?: string,
    keyPool?: UpstreamKeyPool,
    turnOpts?: TurnLeaseOptions,
    isAutoCodingAssistant?: boolean,
  ): AsyncGenerator<GatewayStreamEvent, void, unknown> {
    const initialSlotId = lease.slotId;
    const initialApiKey = lease.apiKey;
    const initialProxyUrl = lease.proxyUrl;
    const normalizedChatAgentId = chatAgentId ? normalizeChatAgentShortId(chatAgentId) || undefined : undefined;
    const effectiveIsAutoCodingAssistant =
      isAutoCodingAssistant ?? Boolean(normalizedChatAgentId && lease.chatAgentAutoManaged === true);
    const warmGeneration =
      turnOpts?.expectedWarmGeneration ?? this.warmPool.getSlotGeneration(initialSlotId);
    const isSameGeneration = (): boolean => this.warmPool.getSlotGeneration(initialSlotId) === warmGeneration;
    const resolveEffectiveSlotId = (): string => (isSameGeneration() ? lease.slotId : initialSlotId);
    const resolveEffectiveApiKey = (): string => (isSameGeneration() ? lease.apiKey : initialApiKey);
    const resolveEffectiveProxyUrl = (): string | undefined => (isSameGeneration() ? lease.proxyUrl : initialProxyUrl);
    const pickRealEmail = (raw: string | undefined): string | undefined =>
      isValidRealEmail(raw) ? raw!.trim() : undefined;
    const resolveUpstreamAccountIdentity = (
      credObj: ReturnType<typeof parseQuickCredential>,
      activeSlotId: string,
      wsConnectedIdentity?: UpstreamAccountIdentity,
    ): UpstreamAccountIdentity => {
      const cachedOAuthIdentity =
        credObj.mode === "oauth" && credObj.oauth?.clientId
          ? getCachedOAuthUserIdentity(credObj.oauth.clientId)
          : undefined;
      const cachedSlotIdentity = isSameGeneration()
        ? this.slotConnectedIdentities.get(activeSlotId) || this.slotConnectedIdentities.get(initialSlotId)
        : undefined;
      const slotIdentityHint = isSameGeneration() ? keyPool?.getSlotIdentityHint(activeSlotId) : undefined;
      const effectiveEmail =
        pickRealEmail(wsConnectedIdentity?.email) ||
        pickRealEmail(cachedSlotIdentity?.email) ||
        pickRealEmail(cachedOAuthIdentity?.email) ||
        pickRealEmail(slotIdentityHint?.email) ||
        pickRealEmail(credObj.oauth?.email) ||
        pickRealEmail(credObj.web?.email);
      const effectiveName =
        wsConnectedIdentity?.name ||
        cachedSlotIdentity?.name ||
        cachedOAuthIdentity?.name ||
        slotIdentityHint?.name ||
        credObj.oauth?.name;
      const effectiveAccountId =
        wsConnectedIdentity?.accountId ||
        cachedSlotIdentity?.accountId ||
        cachedOAuthIdentity?.accountId ||
        credObj.oauth?.accountId ||
        credObj.web?.accountId;
      return {
        ...(effectiveEmail ? { email: effectiveEmail } : {}),
        ...(effectiveName ? { name: effectiveName } : {}),
        ...(effectiveAccountId ? { accountId: effectiveAccountId } : {}),
      };
    };
    const { selection: resolvedSelection } = await this.resolveModel(resolveEffectiveApiKey(), turn.requestedModel, turn.rawBody, {
      taskLaneEnabled: keyPool ? keyPool.getSettings().taskLaneEnabled : this.config.taskLaneEnabled,
    });
    const selection = applySelectionRetryOverrides(resolvedSelection, turnOpts);

    const preparedPrompts = prepareTurnPrompts({
      turn,
      selection,
      slotId: resolveEffectiveSlotId(),
      normalizedChatAgentId,
      isAutoCodingAssistant: effectiveIsAutoCodingAssistant,
      config: this.config,
      keyPool,
      turnOpts,
    });
    const {
      sanitizeMode,
      hasActiveClientTools,
      hasNonInlineableFiles,
      toolBridgePrompt,
      pipelineSystemPromptText,
      effectiveSystemPromptChars,
    } = preparedPrompts;
    let customPrompt = preparedPrompts.customPrompt;

    const cred = parseQuickCredential(resolveEffectiveApiKey());
    const isWeb = cred.mode === "web" && Boolean(cred.web);
    const isOAuthAccount = cred.mode === "oauth" && Boolean(cred.oauth);
    const effectiveToolBridgeMode = parseToolBridgeMode(
      keyPool ? keyPool.getSettings().toolBridgeMode : this.config.toolBridgeMode,
    );
    if (hasActiveClientTools && effectiveToolBridgeMode === "native" && !isOAuthAccount) {
      throw new GatewayError(
        "TOOL_BRIDGE_MODE=native requires an AWS Quick OAuth credential (non-OAuth credentials cannot use native Outpost MCP).",
        400,
        "native_tools_unsupported",
      );
    }
    const canUseNativeOutpost =
      hasActiveClientTools &&
      isOAuthAccount &&
      Boolean(cred.oauth) &&
      effectiveToolBridgeMode !== "xml" &&
      (!this.webSocketFactory || Boolean(this.outpostApiOverrides) || effectiveToolBridgeMode === "native");

    if (canUseNativeOutpost) {
      const nativeSlotId = resolveEffectiveSlotId();
      try {
        yield* executeNativeOutpostBridge({
          turn,
          lease,
          selection,
          oauthCred: cred.oauth!,
          slotId: nativeSlotId,
          apiKey: resolveEffectiveApiKey(),
          proxyUrl: resolveEffectiveProxyUrl(),
          proxyTargetHintUrl: resolveProxyTargetHintUrl(cred, false),
          isIncognito,
          normalizedChatAgentId,
          sanitizeMode,
          config: this.config,
          keyPool,
          turnOpts,
          onExecMeta,
          upstreamAccountIdentity: resolveUpstreamAccountIdentity(cred, nativeSlotId),
          onConnectedIdentity: (ident) =>
            this.recordSlotConnectedIdentity(initialSlotId, warmGeneration, ident, resolveEffectiveSlotId()),
          showRoutedModelInThinking: this.showRoutedModelInThinking,
          observedModelHint: this.getObservedModelHint(nativeSlotId, selection.agentMode),
          onResolvedModel: (modelId) => this.recordObservedModel(nativeSlotId, selection.agentMode, modelId),
          nativeOutpostPool: this.nativeOutpostPool,
          warmPool: this.warmPool,
          usageTracker: this.usageTracker,
          webSocketFactory: this.webSocketFactory,
          outpostApiOverrides: this.outpostApiOverrides,
        });
        return;
      } catch (nativeErr) {
        redactTurnErrorInPlace(
          nativeErr,
          this.config.redactUpstreamAccountPii !== false,
          resolveUpstreamAccountIdentity(cred, resolveEffectiveSlotId()),
        );
        throw nativeErr;
      }
    }
    // Ensure a legacy XML / plain-chat turn on this slot never queues behind 2 parked native
    // outpost sessions (AWS Quick enforces 2 concurrent in-flight runs per account).
    const evictedForLegacyTurn = this.nativeOutpostPool.ensureRunCapacityForSlot(resolveEffectiveSlotId());
    if (evictedForLegacyTurn > 0 && !this.webSocketFactory) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 200);
        t.unref?.();
      });
    }

    const warmSlotId = resolveEffectiveSlotId();
    const warmState = borrowWarmOrEditBranch({
      warmPool: this.warmPool,
      turn,
      selection,
      slotId: warmSlotId,
      isIncognito,
      normalizedChatAgentId,
      hasActiveClientTools,
      forceColdReplay: turnOpts?.forceColdReplay,
      initialEditBranch: turnOpts?.editBranch,
      taskLaneUsable: isOAuthAccount,
    });
    let threadId = warmState.threadId;
    let effectiveRootThreadId = warmState.effectiveRootThreadId;
    let isWarmIncremental = warmState.isWarmIncremental;
    let hasThreadAttachments = warmState.hasThreadAttachments;
    let priorThreadAttachments = warmState.threadAttachments;
    // Pass only the explicit per-credential proxy; let `fetchViaOptionalProxy` resolve ambient env
    // proxies per target URL so `NO_PROXY` and loopback bypasses are always respected.
    const effectiveProxy = resolveEffectiveProxyUrl();
    const proxyTargetHintUrl = resolveProxyTargetHintUrl(cred, isWeb);
    const workingSessionId = this.getOrCreateWorkingSessionId(resolveEffectiveSlotId());

    // ---- Pluggable execution lane (e.g. TaskLaneStrategy for Opus 5.5) ----
    let effectiveOverridePromptText = turnOpts?.overridePromptText;
    const laneHandle = await prepareTaskLaneTurn({
      laneRegistry: this.laneRegistry,
      config: this.config,
      keyPool,
      selection,
      isOAuthAccount,
      oauthCred: cred.oauth,
      effectiveProxy,
      turn,
      slotId: resolveEffectiveSlotId(),
      customPrompt,
      pipelineSystemPromptText,
      sanitizeMode,
      hasActiveClientTools,
      overridePromptText: effectiveOverridePromptText,
      forceColdReplay: turnOpts?.forceColdReplay,
      forceStripSystemPrompt: turnOpts?.forceStripSystemPrompt,
    });
    if (laneHandle) {
      warmState.activeEditBranch = undefined;
      warmState.warmThreadId = undefined;
      priorThreadAttachments = laneHandle.threadAttachments ?? [];
      hasThreadAttachments = priorThreadAttachments.length > 0;
      threadId = laneHandle.threadId;
      effectiveRootThreadId = threadId;
      isWarmIncremental = laneHandle.incremental;
      customPrompt = laneHandle.customPrompt;
      effectiveOverridePromptText = laneHandle.overridePromptText;
    }

    const inflightTracker = createInflightCloudThreadTracker(
      this.inflightCloudThreads,
      Boolean(laneHandle?.allowTaskStreamScope),
    );

    try {
      inflightTracker.sync(threadId, effectiveRootThreadId);

      // Freeze `dialSlotId` / `dialApiKey` once for WS dial + stream so `trackActiveWsStart` and
      // `trackActiveWsEnd` always target the exact same slot even if an admin replaces the slot mid-upload.
      const dialSlotId = resolveEffectiveSlotId();
      const dialApiKey = resolveEffectiveApiKey();
      const dialProxyUrl = resolveEffectiveProxyUrl();
      const wsSession = startStandbyAndSpeculativeDial({
        warmPool: this.warmPool,
        keyPool,
        slotId: dialSlotId,
        apiKey: dialApiKey,
        proxyUrl: dialProxyUrl,
        workingSessionId,
        isIncognito,
        isWeb,
        isOAuthAccount,
        cred,
        turn,
        isWarmIncremental,
        effectiveOverridePromptText,
        customPrompt,
        agentMode: selection.agentMode,
        forceOobArchive: turnOpts?.forceOobArchive,
        warmState,
        getWebSocketFactory: () => this.webSocketFactory,
        onConnectedIdentity: (ident) =>
          this.recordSlotConnectedIdentity(initialSlotId, warmGeneration, ident, resolveEffectiveSlotId()),
        scheduleStandbyWarmup: (pool, slotId, delayMs, opts) =>
          this.scheduleStandbyWarmup(pool, slotId, delayMs, opts),
      });

      const preparedPayload = await prepareTurnPayloadAndChunks({
        turn,
        lease,
        selection,
        isIncognito,
        isWeb,
        isOAuthAccount,
        oauthCred: cred.oauth,
        webCred: cred.web,
        effectiveProxy,
        proxyTargetHintUrl,
        normalizedChatAgentId,
        effectiveSystemPromptChars,
        hasActiveClientTools,
        hasNonInlineableFiles,
        customPrompt,
        effectiveOverridePromptText,
        inlineCustomPromptMode: laneHandle?.inlineCustomPromptMode,
        allowCloudSandboxTools: Boolean(this.config.allowCloudSandboxTools),
        uploadTimeoutMs: this.config.uploadTimeoutMs,
        attachmentDlpDeadlineMs: this.config.attachmentDlpDeadlineMs,
        attachmentBuildTimeoutMs: this.config.attachmentBuildTimeoutMs,
        reqAttCache: turnOpts?.attachmentCache,
        turnOpts,
        initialThreadId: threadId,
        initialEffectiveRootThreadId: effectiveRootThreadId,
        initialIsWarmIncremental: isWarmIncremental,
        initialHasThreadAttachments: hasThreadAttachments,
        onExecMeta,
        isReusedWsDeadOrClosed: () => warmState.isReusedWsDeadOrClosed(),
        safeCloseReusedWs: () => warmState.safeCloseReusedWs(),
        cleanupOnAbortOrError: () => wsSession.cleanupOnAbortOrError(),
        hasActiveEditBranch: () => Boolean(warmState.activeEditBranch),
        clearEditBranch: () => {
          warmState.activeEditBranch = undefined;
        },
        clearEditBranchWs: () => {
          if (warmState.activeEditBranch) warmState.activeEditBranch.ws = undefined;
        },
        clearWarmThreadId: () => {
          warmState.warmThreadId = undefined;
        },
        syncInflightCloudThreads: (nextTid, nextRootTid) => inflightTracker.sync(nextTid, nextRootTid),
      });
      const {
        chunks,
        effectiveCustomPrompt,
        attachments,
        execMode,
        buildBaseExecMeta,
      } = preparedPayload;
      threadId = preparedPayload.threadId;
      effectiveRootThreadId = preparedPayload.effectiveRootThreadId;
      isWarmIncremental = preparedPayload.isWarmIncremental;
      hasThreadAttachments = preparedPayload.hasThreadAttachments;
      if (!isWarmIncremental) {
        priorThreadAttachments = [];
      }

      const toolFilter = buildTurnToolFilter(turn, toolBridgePrompt);
      const uiTagSanitizer = new StreamingUiTagSanitizer();
      const adoptedWs = await wsSession.adoptOrDialFinalWs();

      // OOB `.txt` upload and upstream WS dial succeeded — arm the 15s `flushEarly` keepalive timer
      // immediately for single-frame turns, or wait until the final chunk is dispatched for multi-chunk turns.
      if (chunks.length <= 1) {
        onExecMeta?.({ ...buildBaseExecMeta(), flushEarlyReady: true });
      }

      const allowRetryGuards =
        !turnOpts?.isHijackRetry &&
        !turnOpts?.isSoftRefusalRetry &&
        !turnOpts?.disableStreamRetryGuards;
      const hasAnyTurnAttachment = attachments.length > 0 || hasThreadAttachments;
      const allowCloudToolGuards =
        hasActiveClientTools && !hasAnyTurnAttachment && allowRetryGuards;
      // On client-tool turns carrying attachments (screenshot or >140KB OOB `.txt`), keep attachment
      // readers (`file_read_image`, `file_read`, `file_read_pdf`, etc.) flowing through CloudToolGuard,
      // while still allowing pre-text 1-shot `cloud_hijack_retry` if upstream erroneously invokes
      // non-attachment sandbox tools (`folder_list`, `run_python`, `fdfind`, etc.).
      const guardSandboxHijackWithAttachments =
        hasActiveClientTools && hasAnyTurnAttachment && allowRetryGuards;
      const guardPlainChatCloudToolPreamble =
        !hasActiveClientTools &&
        !this.config.allowCloudSandboxTools &&
        !turnOpts?.forceDisableCloudToolsNote &&
        allowRetryGuards &&
        turn.stream;

      const activeSlotId = isSameGeneration() ? resolveEffectiveSlotId() : dialSlotId;
      const activeApiKey = isSameGeneration() ? resolveEffectiveApiKey() : dialApiKey;
      const upstreamAccountIdentity = resolveUpstreamAccountIdentity(cred, activeSlotId, adoptedWs.connectedIdentity);

      const streamParams: RunTurnStreamParams = {
        ...adoptedWs,
        isWeb,
        oauthClientId: cred.mode === "oauth" ? cred.oauth?.clientId : undefined,
        turn,
        apiKey: activeApiKey,
        slotId: activeSlotId,
        proxyUrl: dialProxyUrl,
        execMode,
        selection,
        chatAgentId: normalizedChatAgentId,
        warmGeneration,
        isIncognito,
        isWarmIncremental,
        hasThreadAttachments,
        priorThreadAttachments,
        allowCloudSandboxTools: Boolean(this.config.allowCloudSandboxTools),
        redactUpstreamAccountPii: this.config.redactUpstreamAccountPii !== false,
        upstreamAccountIdentity,
        onConnectedIdentity: (ident) =>
          this.recordSlotConnectedIdentity(initialSlotId, warmGeneration, ident, resolveEffectiveSlotId()),
        isInternalHelperCall: false,
        suppressRoutedHeader: turnOpts?.suppressRoutedHeader,
        prependThinkingRetrySeparator: turnOpts?.prependThinkingRetrySeparator,
        guardFastCloudToolHijack: selection.agentMode === "fast" && allowCloudToolGuards,
        guardCloudToolStartEarlyStop:
          (selection.agentMode === "smart" || selection.agentMode === "balanced" || selection.agentMode === "advanced") &&
          allowCloudToolGuards,
        guardSandboxHijackWithAttachments,
        guardSoftRefusal: hasActiveClientTools && allowRetryGuards,
        guardPlainChatCloudToolPreamble,
        threadId,
        effectiveRootThreadId,
        allowTaskStreamScope: Boolean(laneHandle?.allowTaskStreamScope),
        chunks,
        effectiveCustomPrompt,
        attachments,
        toolFilter,
        uiTagSanitizer,
        editBranch: warmState.activeEditBranch,
        ...(chunks.length > 1
          ? { onFinalChunkDispatched: () => onExecMeta?.({ ...buildBaseExecMeta(), flushEarlyReady: true }) }
          : {}),
        runMaxTimeoutMs: this.config.runMaxTimeoutMs,
        runIdleTimeoutMs: this.config.runIdleTimeoutMs,
        showRoutedModelInThinking: keyPool
          ? keyPool.getSettings().showRoutedModelInThinking
          : this.showRoutedModelInThinking,
        observedModelHint: this.getObservedModelHint(activeSlotId, selection.agentMode),
        onResolvedModel: (modelId) => {
          this.recordObservedModel(activeSlotId, selection.agentMode, modelId);
          onExecMeta?.({ ...buildBaseExecMeta(), resolvedModel: modelId });
          laneHandle?.onResolvedModel?.(modelId);
        },
        onTurnCompleted: (nextPrefixHashes, meta) => laneHandle?.onTurnCompleted?.(nextPrefixHashes, meta),
        onRecoveryEvent: turnOpts?.onRecoveryEvent,
        webSearchEnabled: this.webSearchEnabled,
        usageTracker: this.usageTracker,
        warmPool: this.warmPool,
      };
      yield* runTurnStream(streamParams);
    } catch (laneTurnErr) {
      laneHandle?.onTurnError?.(laneTurnErr);
      redactTurnErrorInPlace(
        laneTurnErr,
        this.config.redactUpstreamAccountPii !== false,
        resolveUpstreamAccountIdentity(cred, resolveEffectiveSlotId()),
      );
      throw laneTurnErr;
    } finally {
      inflightTracker.release();
      laneHandle?.onTurnFinally?.();
    }
  }
}
