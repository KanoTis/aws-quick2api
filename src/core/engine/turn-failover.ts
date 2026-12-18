import { resolveOAuthAccessToken } from "../../aws-quick/oauth-client.js";
import { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import {
  DEFAULT_CODING_AGENT_INSTRUCTIONS,
  normalizeChatAgentShortId,
} from "../../aws-quick/ws-transport.js";
import type { TurnRecoveryEventTag } from "../../services/request-logger.js";
import { recordUpstreamAnomaly } from "../../services/upstream-anomalies.js";
import type { ExecutionModeTag } from "../../services/usage-tracker.js";
import type { UpstreamKeyPool } from "../key-pool.js";
import { jsonStringUtf8Bytes } from "../media-utils.js";
import { RequestAttachmentCache } from "../request-attachment-cache.js";
import { isCloudWebFetchTool, type CloudToolBlockedError } from "../stream/cloud-tool-guard.js";
import {
  CLEAN_CLIENT_CONTENT_FILTER_MESSAGE,
  isClientSafeFilterErrorEnabled,
} from "../stream/stream-error-classifier.js";
import { isCloudLocalHijackTool } from "../tool-bridge.js";
import {
  GatewayError,
  parseSanitizeClientSystemPromptMode,
  type GatewayStreamEvent,
  type ParsedProtocolTurn,
} from "../types.js";
import { classifyUpstreamError, mapSdkError } from "../upstream-errors.js";
import type { WarmSessionPool } from "../warm-session-pool.js";
import {
  AUTO_ENSURE_BACKOFF_MS,
  normalizeCallerGatewayError,
  sleepAbortable,
  validateTurnBeforeLease,
  type AutoEnsureFailureRecord,
  type OnTurnExecMeta,
  type TurnExecMeta,
  type TurnLeaseOptions,
} from "./engine-helpers.js";
import {
  evaluatePostAttemptFailoverPolicy,
  evaluateStickyEscapePolicy,
  isRetryableBuiltInContentFilterError,
  isStochasticContentFilterError,
  maybeNormalizeDeterministicClientError,
  parseContentFilterFallbackModels,
  resolveContentFilterFallbackModel,
  shouldRunStage5WarmToColdFallback,
} from "./failover-policy.js";

export interface TurnFailoverDeps {
  warmPool: WarmSessionPool;
  evictParkedNativeForSlot?: (slotId: string) => boolean;
  autoEnsureCodingAgent: boolean;
  getAutoEnsureFailure(slotId: string): AutoEnsureFailureRecord | undefined;
  ensureCodingAgentForKey(
    apiKey: string,
    slotId: string,
    keyPool: UpstreamKeyPool,
    proxyUrl?: string,
    opts?: { forceCreate?: boolean },
  ): Promise<string | undefined>;
  scheduleStandbyWarmup(
    keyPool: UpstreamKeyPool | undefined,
    slotId: string,
    delayMs?: number,
    opts?: { ignoreBackoff?: boolean },
  ): void;
  executeTurnWithLease(
    turn: ParsedProtocolTurn,
    lease: ReturnType<UpstreamKeyPool["leaseKey"]>,
    isIncognito: boolean,
    onExecMeta: OnTurnExecMeta | undefined,
    chatAgentId: string | undefined,
    keyPool: UpstreamKeyPool | undefined,
    turnOpts: TurnLeaseOptions | undefined,
    isAutoCodingAssistant?: boolean,
  ): AsyncGenerator<GatewayStreamEvent, void, unknown>;
}

export async function* executeTurnWithPoolCore(
  deps: TurnFailoverDeps,
  turn: ParsedProtocolTurn,
  keyPool: UpstreamKeyPool,
  onExecMeta?: OnTurnExecMeta,
  poolOpts?: { accountGroup?: string | null },
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  await validateTurnBeforeLease(turn);

  const excluded = new Set<string>();
  const retriedAuthRefreshKeys = new Set<string>();
  let totalAuthRefreshRetries = 0;
  const attachmentCache = new RequestAttachmentCache();
  let requiredAccountGroup = poolOpts?.accountGroup?.trim() || undefined;
  const unsubscribeGroupRename = requiredAccountGroup
    ? keyPool.subscribeGroupRename((oldName, newName) => {
        if (requiredAccountGroup === oldName) requiredAccountGroup = newName;
      })
    : undefined;
  const maxAttempts = Math.min(Math.max(1, keyPool.enabledKeyCount(requiredAccountGroup)), 10);
  let remainingWaitBudgetMs = 18_000;
  let retriedSameSlotConnLimit = false;
  let retriedTransientSameSlot = false;
  const stochasticFilterRecoveryEnabled =
    process.env.CONTENT_FILTER_RECOVERY?.trim().toLowerCase() === "true";
  const builtInFilterRecoveryEnabled =
    process.env.RETRY_BUILTIN_CONTENT_FILTER?.trim().toLowerCase() !== "false";
  const clientSafeFilterErrorEnabled = isClientSafeFilterErrorEnabled();
  const contentFilterFallbackMap = parseContentFilterFallbackModels(
    process.env.CONTENT_FILTER_FALLBACK_MODELS,
  );
  let activeTurn = turn;
  const triedModelsLower = new Set<string>([turn.requestedModel.trim().toLowerCase()]);
  let modelFallbackCount = 0;
  let retriedContentFilterOobFallback = false;
  let retriedSameSlotStochasticFilter = false;
  let stochasticFilterFailoverCount = 0;
  let builtInFilterRecoveryCount = 0;
  let forceColdOnNextFailover = false;
  let emptyResponseFailoverCount = 0;
  let yieldedOutput = false;
  let hasEmittedClientText = false;
  let hasEmittedThinking = false;
  let clearedRawAttachmentBuffers = false;
  const routedHeaderState = { emitted: false };
  const resetBufferedNonStreamState = (): GatewayStreamEvent => {
    yieldedOutput = false;
    hasEmittedClientText = false;
    hasEmittedThinking = false;
    clearedRawAttachmentBuffers = false;
    routedHeaderState.emitted = false;
    return { type: "reset" };
  };
  const trackYieldedStreamEvent = (ev: GatewayStreamEvent): void => {
    if (
      ev.type === "text" ||
      ev.type === "tool_calls" ||
      ev.type === "tool_call_start" ||
      ev.type === "tool_call_delta" ||
      ev.type === "tool_call_end"
    ) {
      yieldedOutput = true;
      hasEmittedClientText = true;
      if (!clearedRawAttachmentBuffers) {
        clearedRawAttachmentBuffers = true;
        attachmentCache.clearRawBuffers();
      }
    } else if (ev.type === "thinking") {
      yieldedOutput = true;
      hasEmittedThinking = true;
      const isRoutedHeader =
        ev.text.startsWith("[AWS Quick] ") || ev.text.includes("\n[AWS Quick] mode=");
      if (isRoutedHeader) {
        routedHeaderState.emitted = true;
      }
      if (!clearedRawAttachmentBuffers && !isRoutedHeader) {
        clearedRawAttachmentBuffers = true;
        attachmentCache.clearRawBuffers();
      }
    }
  };

  let retriedSoftRefusal = false;
  let retriedCloudHijack = false;
  let retriedCloudSandboxBlock = false;
  const recoveryEvents: TurnRecoveryEventTag[] = [];
  let lastExecMetaSnapshot: TurnExecMeta | undefined;
  const recordRecoveryEvent = (tag: TurnRecoveryEventTag): void => {
    if (!recoveryEvents.includes(tag)) {
      recoveryEvents.push(tag);
      if (lastExecMetaSnapshot) {
        const { flushEarlyReady, ...metaWithoutFlush } = lastExecMetaSnapshot;
        onExecMeta?.({
          ...metaWithoutFlush,
          ...(flushEarlyReady === false ? { flushEarlyReady: false } : {}),
          recoveryEvents: [...recoveryEvents],
        });
      }
    }
  };
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      lastExecMetaSnapshot = undefined;
      const waitStartedAt = Date.now();
      const lease = await keyPool.leaseKeyWithWait(
        activeTurn.requestedModel,
        excluded.size > 0 ? excluded : undefined,
        turn.conversationKey,
        {
          signal: turn.signal,
          maxWaitMs: Math.max(0, Math.min(15_000, remainingWaitBudgetMs)),
          ...(requiredAccountGroup ? { accountGroup: requiredAccountGroup } : {}),
        },
      );
      remainingWaitBudgetMs = Math.max(0, remainingWaitBudgetMs - (Date.now() - waitStartedAt));
      // Capture slot snapshot & warm-session generation BEFORE async ops so concurrent manual
      // slot replacement never penalizes the new account or parks stale sockets.
      const attemptInitialSlotId = lease.slotId;
      const attemptInitialApiKey = lease.apiKey;
      let expectedWarmGeneration = deps.warmPool.getSlotGeneration(attemptInitialSlotId);
      const poolSettings = keyPool.getSettings();
      const isIncognito = poolSettings.incognitoMode;
      const shouldAutoEnsure =
        poolSettings.autoEnsureCodingAgent !== undefined
          ? poolSettings.autoEnsureCodingAgent
          : deps.autoEnsureCodingAgent;
      const slotConfiguredAgentId = normalizeChatAgentShortId(lease.chatAgentId || "") || undefined;
      const globalConfiguredAgentId = normalizeChatAgentShortId(poolSettings.chatAgentId || "") || undefined;
      let effectiveChatAgentId = slotConfiguredAgentId || globalConfiguredAgentId;
      let autoEnsuredThisTurn = false;
      const customPromptTpl = (poolSettings.customAgentPrompt || "").trim();
      const hasExplicitCustomAgentPrompt = Boolean(
        customPromptTpl && customPromptTpl !== DEFAULT_CODING_AGENT_INSTRUCTIONS.trim(),
      );
      let receivedUpstreamStreamDelta = false;
      let lastAttemptUsedOob = false;
      let lastExecMode: ExecutionModeTag | undefined;
      // Helper shared across the main path and every same-slot recovery stage (Stages 1-5 + mid-stream abort).
      // WHY: Resets both the slot's health streaks (including `consecutiveEmptyResponses`) AND this
      // conversation's sticky-affinity failure streak whenever a real turn succeeds, so isolated past
      // errors never accumulate and evict a healthy sticky session later.
      const markTurnSuccess = (): void => {
        lease.markSuccess();
        keyPool.affinityTable.refreshOnSuccess(
          turn.conversationKey,
          Math.max(1, poolSettings.sessionAffinityTtlSeconds) * 1_000,
        );
      };
      // Guard so one failing attempt never double-increments the conversation's sticky failure streak.
      let recordedStickyFailureThisAttempt = false;
      // Per-conversation sticky-affinity escape hatch for repeated 400 / 502 `empty_response`
      // and immediate escape for `403 cloud_tool_blocked` / HTTP `500` so conversations never stay
      // trapped on a single degraded or cloud-quirked account for the 1h sticky TTL.
      const recordStickyEscapeIfRepeated = (errObj: GatewayError): void => {
        if (recordedStickyFailureThisAttempt || !turn.conversationKey) return;
        const policy = evaluateStickyEscapePolicy(errObj);
        if (!policy.shouldTrack) return;
        recordedStickyFailureThisAttempt = true;
        const { evicted, streak } = keyPool.affinityTable.recordFailureAndEvictIfStuck(
          turn.conversationKey,
          lease.slotId,
          policy.threshold,
        );
        if (evicted) {
          recordUpstreamAnomaly("sticky_affinity_evicted", errObj.code || String(errObj.status));
          console.warn(
            JSON.stringify({
              event: "sticky_affinity_evicted_on_repeated_error",
              slotId: lease.slotId,
              status: errObj.status,
              code: errObj.code,
              consecutiveFailures: streak,
            }),
          );
        }
      };
      const wrappedMeta: OnTurnExecMeta = (meta) => {
        lastExecMode = meta.execMode;
        const enriched: TurnExecMeta = {
          ...meta,
          ...(attempt > 0 ? { accountFailoverCount: attempt } : {}),
          ...(recoveryEvents.length > 0 ? { recoveryEvents: [...recoveryEvents] } : {}),
        };
        lastExecMetaSnapshot = enriched;
        onExecMeta?.(enriched);
      };

      async function* runLeaseAttempt(
        leaseOpts: TurnLeaseOptions,
      ): AsyncGenerator<GatewayStreamEvent, void, unknown> {
        let isAutoCodingAssistant: boolean | undefined;
        if (!effectiveChatAgentId || hasExplicitCustomAgentPrompt || (!slotConfiguredAgentId && globalConfiguredAgentId)) {
          isAutoCodingAssistant = false;
        } else if (autoEnsuredThisTurn || lease.chatAgentAutoManaged === true) {
          isAutoCodingAssistant = true;
        } else {
          isAutoCodingAssistant = false;
        }
        for await (const ev of deps.executeTurnWithLease(
          activeTurn,
          lease,
          isIncognito,
          wrappedMeta,
          effectiveChatAgentId,
          keyPool,
          leaseOpts,
          isAutoCodingAssistant,
        )) {
          if (ev.type !== "done" && ev.type !== "reset") {
            receivedUpstreamStreamDelta = true;
          }
          trackYieldedStreamEvent(ev);
          yield ev;
        }
      }

      try {
        if (!effectiveChatAgentId && shouldAutoEnsure && !turn.signal?.aborted) {
          const failRec = deps.getAutoEnsureFailure(lease.slotId);
          const backoffMs = failRec
            ? AUTO_ENSURE_BACKOFF_MS[Math.min(failRec.count - 1, 3)]!
            : 0;
          if (!failRec || Date.now() - failRec.failedAt > backoffMs) {
            const ensurePromise = deps
              .ensureCodingAgentForKey(lease.apiKey, lease.slotId, keyPool, lease.proxyUrl)
              .catch(() => undefined);
            if (turn.signal) {
              effectiveChatAgentId = await new Promise<string | undefined>((resolve) => {
                if (turn.signal!.aborted) return resolve(undefined);
                const onAbort = () => resolve(undefined);
                turn.signal!.addEventListener("abort", onAbort, { once: true });
                ensurePromise.then((val) => {
                  turn.signal!.removeEventListener("abort", onAbort);
                  resolve(val);
                });
              });
            } else {
              effectiveChatAgentId = await ensurePromise;
            }
            if (effectiveChatAgentId) {
              effectiveChatAgentId = normalizeChatAgentShortId(effectiveChatAgentId) || undefined;
              autoEnsuredThisTurn = Boolean(effectiveChatAgentId);
              const liveSlot = keyPool.statusSnapshot().find((s) => s.slotId === lease.slotId);
              const liveAgentId = normalizeChatAgentShortId(liveSlot?.chatAgentId || "") || undefined;
              const liveProxy = keyPool.proxyUrlForKey(lease.apiKey) || "";
              const liveIncognito = keyPool.getSettings().incognitoMode;
              if (
                liveSlot &&
                liveSlot.enabled &&
                liveIncognito === isIncognito &&
                (!requiredAccountGroup || liveSlot.group === requiredAccountGroup) &&
                (!liveAgentId || liveAgentId === effectiveChatAgentId) &&
                liveProxy === (lease.proxyUrl || "")
              ) {
                expectedWarmGeneration = deps.warmPool.getSlotGeneration(lease.slotId);
              }
            }
          }
        }
        if (turn.signal?.aborted) {
          throw new GatewayError("Request aborted before starting upstream turn.", 499, "client_aborted");
        }
        const useForceColdForAttempt = forceColdOnNextFailover;
        forceColdOnNextFailover = false;
        const initialLeaseOpts: TurnLeaseOptions = {
          attachmentCache,
          expectedWarmGeneration,
          ...(useForceColdForAttempt ? { forceColdReplay: true } : {}),
          ...(retriedSoftRefusal ? { isSoftRefusalRetry: true, forceStripSystemPrompt: true } : {}),
          suppressRoutedHeader: routedHeaderState.emitted,
          prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
          onRecoveryEvent: recordRecoveryEvent,
          onOobArchiveUsed: () => {
            lastAttemptUsedOob = true;
          },
        };

        yield* runLeaseAttempt(initialLeaseOpts);
        markTurnSuccess();
        deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
        return;
      } catch (err) {
        // Immediately disarm any armed 15s `flushEarly` timer before OOB/hijack/warm-fallback/failover
        // so slow retries or next-account errors never prematurely commit HTTP 200 keepalive.
        const disarmFlushEarly = () => {
          if (lastExecMetaSnapshot) {
            lastExecMetaSnapshot = {
              ...lastExecMetaSnapshot,
              flushEarlyReady: false,
              resolvedModel: undefined,
            };
            onExecMeta?.(lastExecMetaSnapshot);
          } else {
            wrappedMeta({
              slotId: lease.slotId,
              maskedKey: lease.maskedKey,
              accountLabel: lease.label,
              execMode: lastExecMode || (isIncognito ? "incognito" : "cloud"),
              flushEarlyReady: false,
            });
          }
        };
        disarmFlushEarly();
        let gwErr = mapSdkError(err);

        // Stage 1: Zero-mutation S3 OOB archive fallback when a long (>=24KB) inline cold/chunked turn hits
        // `content_filter` (including AWS Quick's generic probabilistic `BUILT_IN` automated check) — moves
        // the verbatim transcript into a single `conversation_history.txt` frame without rewriting a single
        // character. Deterministic DLP policy rejections and custom `GUARDRAIL_BLOCKED` are strictly excluded.
        const isDlpPolicyRejection = /\bdlp\s+policy\b/i.test(`${gwErr.message} ${gwErr.upstreamDetail ?? ""}`);
        const fullTranscriptJsonBytes = jsonStringUtf8Bytes(turn.fullTranscriptText || "");
        const credMode = parseQuickCredential(lease.apiKey).mode;
        const isRetryableBuiltInForStage1 =
          builtInFilterRecoveryEnabled &&
          isRetryableBuiltInContentFilterError(gwErr) &&
          builtInFilterRecoveryCount < 1;
        if (
          (gwErr.code === "content_filter" || gwErr.code === "content_filtered") &&
          (!(gwErr as GatewayError & { isHardGuardrail?: boolean }).isHardGuardrail || isRetryableBuiltInForStage1) &&
          !isDlpPolicyRejection &&
          (credMode === "oauth" || credMode === "web") &&
          !retriedContentFilterOobFallback &&
          !lastAttemptUsedOob &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted &&
          lastExecMode !== "warm_incremental" &&
          fullTranscriptJsonBytes >= 24_000
        ) {
          retriedContentFilterOobFallback = true;
          if (isRetryableBuiltInForStage1) {
            builtInFilterRecoveryCount += 1;
          }
          recordRecoveryEvent("oob_archive_retry");
          console.warn(
            JSON.stringify({
              event: "content_filter_oob_archive_retry",
              slotId: lease.slotId,
              transcriptBytes: fullTranscriptJsonBytes,
              ...(isRetryableBuiltInForStage1 ? { trigger: "built_in_automated_check" } : {}),
            }),
          );
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              forceColdReplay: true,
              forceOobArchive: true,
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (oobRetryErr) {
            disarmFlushEarly();
            err = oobRetryErr;
            gwErr = mapSdkError(oobRetryErr);
          }
        }

        // Stage 2: Opt-in stochastic content-filter retry on the same slot.
        const isStochasticContentFilterErr = isStochasticContentFilterError(gwErr);
        if (
          stochasticFilterRecoveryEnabled &&
          isStochasticContentFilterErr &&
          !retriedSameSlotStochasticFilter &&
          lastExecMode !== "warm_incremental" &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted
        ) {
          retriedSameSlotStochasticFilter = true;
          recordRecoveryEvent("stochastic_filter_retry");
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
              ...(lastAttemptUsedOob ? { forceColdReplay: true, forceOobArchive: true } : {}),
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (sameSlotCfErr) {
            disarmFlushEarly();
            err = sameSlotCfErr;
            gwErr = mapSdkError(sameSlotCfErr);
          }
        }

        // Stage 2b: Single-account bounded 1-shot cold retry for AWS Quick's generic probabilistic
        // `BUILT_IN` automated check (`Try asking again`) when Stage 1 OOB did not apply (e.g. `<24KB`,
        // already-OOB, or `warm_incremental`). Multi-account pools handle this via 1-shot cross-slot
        // failover below instead, sharing the same hard cap (`builtInFilterRecoveryCount < 1`).
        if (
          builtInFilterRecoveryEnabled &&
          isRetryableBuiltInContentFilterError(gwErr) &&
          builtInFilterRecoveryCount < 1 &&
          maxAttempts === 1 &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted
        ) {
          builtInFilterRecoveryCount += 1;
          recordRecoveryEvent("builtin_filter_retry");
          console.warn(
            JSON.stringify({
              event: "builtin_content_filter_retry",
              slotId: lease.slotId,
              mode: "same_slot_cold_retry",
              prevExecMode: lastExecMode || "unknown",
              usedOob: lastAttemptUsedOob,
            }),
          );
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              forceColdReplay: true,
              ...(lastAttemptUsedOob ? { forceOobArchive: true } : {}),
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (builtInRetryErr) {
            disarmFlushEarly();
            err = builtInRetryErr;
            gwErr = mapSdkError(builtInRetryErr);
          }
        }

        // Stage 3: Auto-recover from cloud-tool hijack (e.g. `fast` Haiku invoking `folder_list`/`ripgrep`/`list_outposts`
        // or `smart`/`balanced` invoking cloud file tools) before any client text or `<tool_call>` was emitted.
        // Strictly preserves the caller's requested model and thinking effort (never silently downgrades).
        if (
          gwErr.code === "cloud_tool_hijack" &&
          !retriedCloudHijack &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted
        ) {
          retriedCloudHijack = true;
          recordRecoveryEvent("cloud_hijack_retry");
          const fallbackBalanced =
            process.env.FAST_HIJACK_FALLBACK_BALANCED?.trim().toLowerCase() === "true";
          const cloudToolMatch = /cloud tool '([^']+)'/i.exec(gwErr.message);
          const nativeToolMatch = /native tool '([^']+)'/i.exec(gwErr.message);
          // Only surface built-in cloud tool names in global admin telemetry; never echo arbitrary
          // tenant-declared client tool names into `/v1/admin/overview` `topBreakdown`.
          const hijackBreakdownKey =
            cloudToolMatch?.[1] &&
            (isCloudLocalHijackTool(cloudToolMatch[1]) || isCloudWebFetchTool(cloudToolMatch[1]))
              ? cloudToolMatch[1]
              : nativeToolMatch
                ? "client_native_salvage_miss"
                : "other_cloud_tool";
          recordUpstreamAnomaly("fast_cloud_hijack_retry", hijackBreakdownKey);
          console.warn(
            JSON.stringify({
              event: "fast_cloud_hijack_retry",
              slotId: lease.slotId,
              reason: gwErr.message.slice(0, 160),
              fallbackBalanced,
            }),
          );
          const hijackToolLower = hijackBreakdownKey.toLowerCase();
          const isCloudCodeExecTool =
            hijackToolLower === "run_python" ||
            hijackToolLower === "run_python_with_write" ||
            hijackToolLower === "run_javascript";
          const effectiveSanitizeMode = parseSanitizeClientSystemPromptMode(
            poolSettings.sanitizeClientSystemPrompt,
          );
          const preserveWhitelistOnOobCodeExec =
            lastAttemptUsedOob && isCloudCodeExecTool && effectiveSanitizeMode === "whitelist";
          const shouldForceStripSystemPrompt =
            !preserveWhitelistOnOobCodeExec &&
            Boolean(
              (gwErr as { forceStripSystemPrompt?: boolean }).forceStripSystemPrompt ??
                (gwErr.message.includes("smart mode") ||
                  gwErr.message.includes("balanced mode") ||
                  gwErr.message.includes("advanced mode")),
            );
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              forceColdReplay: true,
              isHijackRetry: true,
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
              ...(shouldForceStripSystemPrompt ? { forceStripSystemPrompt: true } : {}),
              ...(fallbackBalanced ? { overrideAgentMode: "balanced" as const } : {}),
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (hijackRetryErr) {
            disarmFlushEarly();
            err = hijackRetryErr;
            gwErr = mapSdkError(hijackRetryErr);
          }
        }

        // Stage 3b: Plain-chat 1-shot UX recovery when upstream spontaneously tries a blocked
        // cloud sandbox tool (e.g. `run_python` for simple arithmetic) before emitting text.
        // Path-traversal / unverified-result violations set `retryablePlainChat = false` and never retry.
        const cloudBlockErr = gwErr as CloudToolBlockedError;
        const hasActiveClientToolsForTurn = turn.tools.length > 0 && turn.toolChoice !== "none";
        if (
          gwErr.code === "cloud_tool_blocked" &&
          cloudBlockErr.retryablePlainChat === true &&
          !hasActiveClientToolsForTurn &&
          !retriedCloudSandboxBlock &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted
        ) {
          retriedCloudSandboxBlock = true;
          recordRecoveryEvent("cloud_hijack_retry");
          console.warn(
            JSON.stringify({
              event: "cloud_sandbox_plain_chat_retry",
              slotId: lease.slotId,
              tool: cloudBlockErr.cloudToolName || "unknown",
            }),
          );
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              forceColdReplay: true,
              forceDisableCloudToolsNote: true,
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (sandboxRetryErr) {
            disarmFlushEarly();
            err = sandboxRetryErr;
            gwErr = mapSdkError(sandboxRetryErr);
          }
        }

        // Stage 4: Auto-recover from 0-tool local-device / identity soft refusals (e.g. Claude Code Desktop hitting
        // "running in the cloud with no connected devices") before any text was flushed to the client.
        // Retries ONCE cleanly on a fresh thread with conflicting IDE shell stripped + direct bridge nudge.
        if (
          gwErr.code === "soft_refusal_retry" &&
          !retriedSoftRefusal &&
          (!hasEmittedClientText || !turn.stream) &&
          !turn.signal?.aborted
        ) {
          retriedSoftRefusal = true;
          recordRecoveryEvent("soft_refusal_retry");
          console.warn(
            JSON.stringify({
              event: "tool_soft_refusal_retry",
              slotId: lease.slotId,
              model: turn.requestedModel,
              reason: gwErr.message.slice(0, 160),
            }),
          );
          try {
            if (!turn.stream && (hasEmittedClientText || hasEmittedThinking)) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              forceColdReplay: true,
              isSoftRefusalRetry: true,
              forceStripSystemPrompt: true,
              overrideThinkingEffort: "low",
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (softRefusalRetryErr) {
            disarmFlushEarly();
            err = softRefusalRetryErr;
            gwErr = mapSdkError(softRefusalRetryErr);
          }
        }

        // Stage 5: Fail-safe: warm_incremental failure (or deleted task-lane anchor `no longer exists`) before
        // any client answer text/tool falls back once to cold replay on a fresh thread/anchor.
        // Never double-hang on 504 timeouts (already waited full timeout budget).
        const preClass = classifyUpstreamError(gwErr);
        const canRetryWithoutClientText = !hasEmittedClientText || !turn.stream;
        if (
          shouldRunStage5WarmToColdFallback({
            gwErr,
            preClass,
            lastExecMode,
            canRetryWithoutClientText,
            aborted: Boolean(turn.signal?.aborted),
            maxAttempts,
          })
        ) {
          try {
            if (!turn.stream && yieldedOutput) {
              yield resetBufferedNonStreamState();
            }
            yield* runLeaseAttempt({
              attachmentCache,
              expectedWarmGeneration,
              warmFallbackToCold: true,
              forceColdReplay: true,
              disableStreamRetryGuards: true,
              suppressRoutedHeader: routedHeaderState.emitted,
              prependThinkingRetrySeparator: Boolean(turn.stream && hasEmittedThinking),
              onRecoveryEvent: recordRecoveryEvent,
              onOobArchiveUsed: () => {
                lastAttemptUsedOob = true;
              },
            });
            markTurnSuccess();
            deps.scheduleStandbyWarmup(keyPool, lease.slotId, 300, { ignoreBackoff: true });
            return;
          } catch (fallbackErr) {
            disarmFlushEarly();
            err = fallbackErr;
          }
        }

        let finalErr = mapSdkError(err);
        const oauthAlreadyRefreshed = Boolean((err as { oauthAlreadyRefreshed?: boolean })?.oauthAlreadyRefreshed);
        let msg = finalErr.message || "";
        let finalClass = classifyUpstreamError(finalErr);
        let {
          isClientOrFilterErr,
          isConnLimitErr,
          isQuotaErr,
          isRateLimitErr,
          isAuthErr,
        } = finalClass;
        const canRecoverBeforeText = !hasEmittedClientText || !turn.stream;

        const canFailoverStochasticFilter =
          stochasticFilterRecoveryEnabled &&
          isStochasticContentFilterError(finalErr) &&
          lastExecMode !== "warm_incremental" &&
          stochasticFilterFailoverCount < 1;
        const canFailoverBuiltInFilter =
          builtInFilterRecoveryEnabled &&
          isRetryableBuiltInContentFilterError(finalErr) &&
          builtInFilterRecoveryCount < 1;
        const deterministicClientErr = maybeNormalizeDeterministicClientError({
          finalErr,
          classification: finalClass,
          canRecoverBeforeText,
          canFailoverStochasticFilter: canFailoverStochasticFilter || canFailoverBuiltInFilter,
        });
        if (deterministicClientErr) {
          const isDetFilterErr =
            deterministicClientErr.code === "content_filter" ||
            deterministicClientErr.code === "content_filtered";
          if (
            isDetFilterErr &&
            canRecoverBeforeText &&
            !turn.signal?.aborted &&
            modelFallbackCount < 3
          ) {
            const fallbackModel = resolveContentFilterFallbackModel(
              activeTurn.requestedModel,
              contentFilterFallbackMap,
              triedModelsLower,
              turn.requestedModel,
            );
            if (fallbackModel) {
              const prevModel = activeTurn.requestedModel;
              modelFallbackCount += 1;
              triedModelsLower.add(fallbackModel.toLowerCase());
              activeTurn = { ...turn, requestedModel: fallbackModel };
              forceColdOnNextFailover = true;
              recordRecoveryEvent("content_filter_model_fallback");
              console.warn(
                JSON.stringify({
                  event: "content_filter_model_fallback",
                  slotId: lease.slotId,
                  fromModel: prevModel,
                  toModel: fallbackModel,
                }),
              );
              if (yieldedOutput && !turn.stream) {
                yield resetBufferedNonStreamState();
              }
              attempt -= 1;
              continue;
            }
          }
          recordStickyEscapeIfRepeated(deterministicClientErr);
          if (isDetFilterErr && clientSafeFilterErrorEnabled) {
            recordRecoveryEvent("content_filter_refusal_response");
            console.warn(
              JSON.stringify({
                event: "content_filter_refusal_response",
                slotId: lease.slotId,
                model: activeTurn.requestedModel,
                midStream: hasEmittedClientText,
                upstreamDetail: deterministicClientErr.upstreamDetail || finalErr.upstreamDetail || undefined,
              }),
            );
            yield {
              type: "done",
              stopReason: "content_filter",
              refusalText: CLEAN_CLIENT_CONTENT_FILTER_MESSAGE,
            };
            return;
          }
          throw deterministicClientErr;
        }

        // Targeted 1-shot OAuth force-refresh ONLY for non-403 auth errors (e.g. reused/standby WS
        // returning an in-band 401/ExpiredToken frame, bypassing dial-time 401 refresh).
        // Real 403 (suspended/forbidden) NEVER wastes an OIDC refresh round-trip.
        const is403AuthErr =
          finalErr.status === 403 || /\b403\b|forbidden|suspended|account on hold/i.test(msg);
        if (
          isAuthErr &&
          !is403AuthErr &&
          !oauthAlreadyRefreshed &&
          canRecoverBeforeText &&
          !turn.signal?.aborted &&
          totalAuthRefreshRetries < 3
        ) {
          const parsedCred = parseQuickCredential(lease.apiKey);
          const immutableAuthKey =
            parsedCred.mode === "oauth" && parsedCred.oauth?.clientId
              ? `oauth:${parsedCred.oauth.clientId}`
              : lease.slotId;
          if (parsedCred.mode === "oauth" && parsedCred.oauth && !retriedAuthRefreshKeys.has(immutableAuthKey)) {
            retriedAuthRefreshKeys.add(immutableAuthKey);
            totalAuthRefreshRetries += 1;
            recordRecoveryEvent("oauth_refresh_retry");
            try {
              await resolveOAuthAccessToken(parsedCred.oauth, true, lease.proxyUrl);
              if (!turn.stream && yieldedOutput) {
                yield resetBufferedNonStreamState();
              }
              attempt -= 1;
              continue;
            } catch (refreshErr) {
              finalErr = mapSdkError(refreshErr);
              msg = finalErr.message || "";
              finalClass = classifyUpstreamError(finalErr);
              ({
                isClientOrFilterErr,
                isConnLimitErr,
                isQuotaErr,
                isRateLimitErr,
                isAuthErr,
              } = finalClass);
              const refreshClientErr = maybeNormalizeDeterministicClientError({
                finalErr,
                classification: finalClass,
                canRecoverBeforeText,
                canFailoverStochasticFilter: false,
              });
              if (refreshClientErr) {
                recordStickyEscapeIfRepeated(refreshClientErr);
                throw refreshClientErr;
              }
            }
          }
        }

        const evictedParked =
          !isClientOrFilterErr && isConnLimitErr
            ? deps.warmPool.evictParkedWsForSlot(lease.slotId, Number.POSITIVE_INFINITY) +
              (deps.evictParkedNativeForSlot?.(lease.slotId) ? 1 : 0)
            : 0;

        // Retry once on the same slot after evicting idle/standby WS (or waiting ~450ms for AWS's
        // backend to finish reaping a recently closed WS even when no local parked WS existed).
        if (
          !isClientOrFilterErr &&
          isConnLimitErr &&
          !retriedSameSlotConnLimit &&
          canRecoverBeforeText &&
          !turn.signal?.aborted
        ) {
          retriedSameSlotConnLimit = true;
          recordRecoveryEvent("conn_limit_retry");
          const waitMs = evictedParked > 0 ? 250 : 450 + Math.floor(Math.random() * 200);
          await sleepAbortable(waitMs, turn.signal);
          if (!turn.signal?.aborted) {
            if (!turn.stream && yieldedOutput) {
              yield resetBufferedNonStreamState();
            }
            attempt -= 1;
            continue;
          }
        }

        // Do not penalize a brand-new replacement credential if an admin replaced this slot mid-attempt
        // (`preserveWarmSessions = false` bumped generation while changing `slotId`).
        const slotReplacedMidAttempt =
          lease.slotId !== attemptInitialSlotId &&
          deps.warmPool.getSlotGeneration(attemptInitialSlotId) !== expectedWarmGeneration;
        const postDecision = evaluatePostAttemptFailoverPolicy({
          finalErr,
          classification: finalClass,
          canRecoverBeforeText,
          aborted: Boolean(turn.signal?.aborted),
          attempt,
          maxAttempts,
          retriedTransientSameSlot,
          slotReplacedMidAttempt,
          canFailoverStochasticFilter,
          canFailoverBuiltInFilter,
          emptyResponseFailoverCount,
        });
        const willRetrySingleSlotTransient = postDecision.willRetrySingleSlotTransient;
        let trippedConsecutiveEmpty = false;
        switch (postDecision.slotPenalty) {
          case "quota":
            keyPool.reportQuotaExhausted(lease.apiKey, activeTurn.requestedModel, msg);
            break;
          case "conn_limit":
            keyPool.reportConnLimit(lease.apiKey);
            break;
          case "rate_limit": {
            const retryAfterMatch = /retry[-_\s]?after[\s:=]+(\d+(?:\.\d+)?)/i.exec(msg);
            const retryAfterMs = retryAfterMatch ? Number(retryAfterMatch[1]) * 1_000 : undefined;
            keyPool.reportRateLimit(lease.apiKey, retryAfterMs);
            break;
          }
          case "transient":
            if (!willRetrySingleSlotTransient) {
              keyPool.reportTransientError(lease.apiKey);
            }
            if (postDecision.evictAffinityOnTransient && turn.conversationKey) {
              keyPool.affinityTable.evictConversation(turn.conversationKey, lease.slotId);
            }
            break;
          case "empty_response":
            trippedConsecutiveEmpty = keyPool.reportEmptyResponse(lease.apiKey, 3);
            if (turn.conversationKey && (trippedConsecutiveEmpty || maxAttempts > 1)) {
              keyPool.affinityTable.evictConversation(turn.conversationKey, lease.slotId);
            }
            break;
          case "auth":
            keyPool.reportAuthFailure(lease.apiKey, msg, { softCooldownFirst: true });
            break;
          case "none":
            break;
        }

        const { canFailover, canFailoverEmptyResponse } = postDecision.computeCanFailover(trippedConsecutiveEmpty);

        if (canFailover) {
          if (canFailoverStochasticFilter) stochasticFilterFailoverCount += 1;
          if (canFailoverEmptyResponse) emptyResponseFailoverCount += 1;
          excluded.add(attemptInitialApiKey);
          if (!slotReplacedMidAttempt) {
            excluded.add(lease.apiKey);
          }
          const hasUntriedEnabledKey = keyPool
            .allManagedKeys()
            .some(
              (k) =>
                k.enabled &&
                (!requiredAccountGroup || k.group === requiredAccountGroup) &&
                !excluded.has(k.rawKey),
            );
          if (hasUntriedEnabledKey) {
            if (canFailoverBuiltInFilter) {
              builtInFilterRecoveryCount += 1;
              forceColdOnNextFailover = true;
              recordRecoveryEvent("builtin_filter_retry");
              console.warn(
                JSON.stringify({
                  event: "builtin_content_filter_retry",
                  slotId: lease.slotId,
                  mode: "cross_slot_failover",
                  prevExecMode: lastExecMode || "unknown",
                  usedOob: lastAttemptUsedOob,
                }),
              );
            }
            if (yieldedOutput && !turn.stream) {
              yield resetBufferedNonStreamState();
            }
            continue;
          }
        }

        if (willRetrySingleSlotTransient) {
          retriedTransientSameSlot = true;
          recordRecoveryEvent("single_slot_transient_retry");
          excluded.delete(lease.apiKey);
          const waitMs = 400 + Math.floor(Math.random() * 250);
          await sleepAbortable(waitMs, turn.signal);
          if (!turn.signal?.aborted) {
            if (yieldedOutput && !turn.stream) {
              yield resetBufferedNonStreamState();
            }
            attempt -= 1;
            continue;
          }
        }

        // If the client aborted (`499`) mid-stream AFTER upstream already authenticated and streamed deltas,
        // clear any transient `consecutiveAuthErrors` / empty-response / sticky streaks so user Esc/Cancel
        // never penalizes healthy accounts or conversations.
        if ((finalErr.status === 499 || turn.signal?.aborted) && (yieldedOutput || receivedUpstreamStreamDelta)) {
          markTurnSuccess();
        }

        const isFinalFilterErr =
          finalErr.code === "content_filter" || finalErr.code === "content_filtered";
        if (
          isFinalFilterErr &&
          canRecoverBeforeText &&
          !turn.signal?.aborted &&
          modelFallbackCount < 3
        ) {
          const fallbackModel = resolveContentFilterFallbackModel(
            activeTurn.requestedModel,
            contentFilterFallbackMap,
            triedModelsLower,
            turn.requestedModel,
          );
          if (fallbackModel) {
            const prevModel = activeTurn.requestedModel;
            modelFallbackCount += 1;
            triedModelsLower.add(fallbackModel.toLowerCase());
            activeTurn = { ...turn, requestedModel: fallbackModel };
            forceColdOnNextFailover = true;
            recordRecoveryEvent("content_filter_model_fallback");
            console.warn(
              JSON.stringify({
                event: "content_filter_model_fallback",
                slotId: lease.slotId,
                fromModel: prevModel,
                toModel: fallbackModel,
              }),
            );
            if (yieldedOutput && !turn.stream) {
              yield resetBufferedNonStreamState();
            }
            attempt -= 1;
            continue;
          }
        }

        const normalizedErr = normalizeCallerGatewayError(finalErr, {
          isConnLimitErr,
          isRateLimitErr,
          isQuotaErr,
        });
        // Catch direct upstream 400s and non-tripped (1st/2nd) 502 `empty_response` errors before throwing
        // so the same conversation breaks its sticky binding after 2 consecutive failures on one slot.
        recordStickyEscapeIfRepeated(normalizedErr);
        if (isFinalFilterErr && clientSafeFilterErrorEnabled) {
          recordRecoveryEvent("content_filter_refusal_response");
          console.warn(
            JSON.stringify({
              event: "content_filter_refusal_response",
              slotId: lease.slotId,
              model: activeTurn.requestedModel,
              midStream: hasEmittedClientText,
              upstreamDetail: finalErr.upstreamDetail || undefined,
            }),
          );
          yield {
            type: "done",
            stopReason: "content_filter",
            refusalText: CLEAN_CLIENT_CONTENT_FILTER_MESSAGE,
          };
          return;
        }
        throw normalizedErr;
      } finally {
        lease.release();
      }
    }
  } finally {
    attachmentCache.clearRawBuffers();
    unsubscribeGroupRename?.();
  }
}
