/**
 * Engine adapter bridging `QuickExecutionEngine.executeTurnWithLease` into `runNativeOutpostTurn`.
 *
 * Isolates native prompt preparation (omitting XML `<tool_call>` bridge instructions),
 * optional `quick-opus55` scheduled anchor provisioning, `TurnExecMeta` telemetry updates,
 * and shared upstream PII/ARN error redaction.
 */

import type { OAuthCredential } from "../../aws-quick/oauth-client.js";
import {
  ensureScheduledAnchor,
  forgetScheduledAnchor,
  normalizeScheduledAnchorThinkingEffort,
} from "../../aws-quick/scheduled-anchor.js";
import type { ModelSelection } from "../../aws-quick/types.js";
import type { QuickWebSocketFactory } from "../../aws-quick/ws-transport.js";
import type { ExecutionModeTag, UsageTracker } from "../../services/usage-tracker.js";
import type { UpstreamKeyPool } from "../key-pool.js";
import {
  runNativeOutpostTurn,
  type NativeOutpostApiOverrides,
  type NativeOutpostSessionPool,
} from "../outpost-tools/index.js";
import { defaultPromptPipeline } from "../prompt-pipeline.js";
import {
  StreamingAccountPiiRedactor,
  type UpstreamAccountIdentity,
} from "../stream/account-pii-redactor.js";
import type {
  GatewayConfig,
  GatewayStreamEvent,
  ParsedProtocolTurn,
  RoutedModelThinkingMode,
  SanitizeClientSystemPromptMode,
} from "../types.js";
import type { WarmSessionPool } from "../warm-session-pool.js";
import type { OnTurnExecMeta, TurnLeaseOptions } from "./engine-helpers.js";
import { buildTurnBaseExecMeta, computeReportedThinkingEffort } from "./turn-preparation.js";

/** Redacts upstream account PII and AWS ARNs from an Error message in-place when enabled. */
export function redactTurnErrorInPlace(
  err: unknown,
  enabled: boolean,
  identity: UpstreamAccountIdentity,
): void {
  if (!enabled || !(err instanceof Error) || !err.message) return;
  const redactor = new StreamingAccountPiiRedactor({ enabled: true, initialIdentity: identity });
  let safeMsg = redactor.redactString(err.message);
  safeMsg = safeMsg.replace(/\barn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:\d{12}:[^\s"'`,)]+/gi, "[REDACTED_ARN]");
  if (safeMsg !== err.message) err.message = safeMsg;
}

export interface ExecuteNativeOutpostBridgeParams {
  turn: ParsedProtocolTurn;
  lease: ReturnType<UpstreamKeyPool["leaseKey"]>;
  selection: ModelSelection;
  oauthCred: OAuthCredential;
  slotId: string;
  apiKey: string;
  proxyUrl?: string;
  proxyTargetHintUrl?: string;
  isIncognito: boolean;
  normalizedChatAgentId?: string;
  sanitizeMode: SanitizeClientSystemPromptMode;
  config: GatewayConfig;
  keyPool?: UpstreamKeyPool;
  turnOpts?: TurnLeaseOptions;
  onExecMeta?: OnTurnExecMeta;
  upstreamAccountIdentity: UpstreamAccountIdentity;
  onConnectedIdentity: (ident: UpstreamAccountIdentity) => void;
  showRoutedModelInThinking: RoutedModelThinkingMode;
  observedModelHint?: string;
  onResolvedModel: (modelId: string) => void;
  nativeOutpostPool: NativeOutpostSessionPool;
  warmPool: WarmSessionPool;
  usageTracker: UsageTracker;
  webSocketFactory?: QuickWebSocketFactory;
  outpostApiOverrides?: NativeOutpostApiOverrides;
}

export async function* executeNativeOutpostBridge(
  params: ExecuteNativeOutpostBridgeParams,
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  const {
    turn,
    lease,
    selection,
    oauthCred,
    slotId,
    apiKey,
    proxyUrl,
    proxyTargetHintUrl,
    isIncognito,
    normalizedChatAgentId,
    sanitizeMode,
    config,
    keyPool,
    turnOpts,
    onExecMeta,
    upstreamAccountIdentity,
    onConnectedIdentity,
    showRoutedModelInThinking,
    observedModelHint,
    onResolvedModel,
    nativeOutpostPool,
    warmPool,
    usageTracker,
    webSocketFactory,
    outpostApiOverrides,
  } = params;

  // Build clean client system prompt WITHOUT legacy XML `<tool_call>` bridge instructions.
  const hasSplitSys =
    turn.systemPromptStable !== undefined &&
    Boolean(turn.systemPrompt) &&
    turn.systemPrompt !== turn.systemPromptStable &&
    turn.systemPrompt!.startsWith(turn.systemPromptStable);
  const nativeLeadSys = hasSplitSys ? turn.systemPromptStable! : (turn.systemPrompt || "");
  const nativeMidSys = hasSplitSys ? turn.systemPrompt!.slice(turn.systemPromptStable!.length).trim() : "";
  const nativePromptOut = defaultPromptPipeline.run({
    rawSystemPrompt: nativeLeadSys,
    ...(nativeMidSys ? { midSystemPrompt: nativeMidSys } : {}),
    structuredOutputPrompt: turn.structuredOutputPrompt,
    toolBridgePrompt: "",
    sanitizeMode,
    hasActiveClientTools: true,
    forceStripSystemPrompt: Boolean(turnOpts?.forceStripSystemPrompt),
    slotId,
  });

  // Support `quick-opus55` (`scheduled` task lane) with native `putOutpost` MCP tools.
  let taskLaneAnchorId: string | undefined;
  const taskLaneEnabled = keyPool ? keyPool.getSettings().taskLaneEnabled : config.taskLaneEnabled;
  if (selection.lane === "task" && taskLaneEnabled) {
    try {
      const anchorEffort = normalizeScheduledAnchorThinkingEffort(
        selection.implicitAdaptiveOmitted ? "off" : selection.thinkingEffort,
      );
      const anchorPrompt = keyPool ? keyPool.getSettings().taskLaneAnchorPrompt : config.taskLaneAnchorPrompt;
      const anchor = await ensureScheduledAnchor(oauthCred, proxyUrl, {
        thinkingEffort: anchorEffort,
        ...(anchorPrompt ? { prompt: anchorPrompt } : {}),
      });
      taskLaneAnchorId = anchor.agentId;
    } catch (anchorErr) {
      console.warn(
        JSON.stringify({
          event: "native_outpost_task_anchor_fallback",
          slotId,
          error: anchorErr instanceof Error ? anchorErr.message.slice(0, 180) : String(anchorErr),
        }),
      );
    }
  }

  const rawTc =
    turn.rawBody?.tool_choice && typeof turn.rawBody.tool_choice === "object"
      ? (turn.rawBody.tool_choice as { disable_parallel_tool_use?: unknown })
      : undefined;
  const singleToolOnly =
    turn.rawBody?.parallel_tool_calls === false || rawTc?.disable_parallel_tool_use === true;
  const reportedThinkingEffort = computeReportedThinkingEffort(turn, selection);
  let currentExecMode: ExecutionModeTag = isIncognito ? "incognito" : "fresh";
  let latestPreloadMs: number | undefined;
  let latestResolvedModel: string | undefined;
  let effectiveWarmFallbackToCold = Boolean(turnOpts?.warmFallbackToCold);

  const emitNativeExecMeta = (extra?: Partial<{ flushEarlyReady: boolean; resolvedModel: string; preloadMs: number }>) => {
    if (extra?.preloadMs !== undefined) latestPreloadMs = extra.preloadMs;
    if (extra?.resolvedModel) latestResolvedModel = extra.resolvedModel;
    onExecMeta?.({
      ...buildTurnBaseExecMeta({
        lease,
        execMode: currentExecMode,
        proxyTargetHintUrl,
        agentMode: selection.agentMode,
        thinkingEffort: reportedThinkingEffort,
        effectiveSystemPromptChars: nativePromptOut.effectiveSystemPromptChars,
        warmFallbackToCold: effectiveWarmFallbackToCold || undefined,
        normalizedChatAgentId,
        toolBridge: "native_outpost",
      }),
      ...(latestPreloadMs !== undefined ? { preloadMs: latestPreloadMs } : {}),
      ...(latestResolvedModel ? { resolvedModel: latestResolvedModel } : {}),
      ...(extra?.flushEarlyReady !== undefined ? { flushEarlyReady: extra.flushEarlyReady } : {}),
    });
  };

  const forceWebSearchWithClientTools =
    process.env.WEB_SEARCH_WITH_CLIENT_TOOLS?.trim().toLowerCase() === "true" &&
    process.env.WEB_SEARCH_ENABLED !== "false";
  const effectiveWebSearchEnabled = Boolean(
    turn.nativeSdkTools?.includes("webSearch") ||
      turn.nativeSdkTools?.includes("webFetch") ||
      forceWebSearchWithClientTools,
  );

  try {
    yield* runNativeOutpostTurn({
      apiKey,
      slotId,
      proxyUrl,
      turn,
      selection,
      effectiveCustomPrompt: nativePromptOut.customPrompt,
      fallbackPromptText: turnOpts?.overridePromptText || turn.fullTranscriptText,
      structuredHistory: turn.structuredHistory,
      chatAgentId: normalizedChatAgentId,
      taskLaneAnchorId,
      allowTaskStreamScope: Boolean(taskLaneAnchorId),
      isIncognito,
      allowCloudSandboxTools: Boolean(config.allowCloudSandboxTools),
      redactUpstreamAccountPii: config.redactUpstreamAccountPii !== false,
      upstreamAccountIdentity,
      onConnectedIdentity,
      showRoutedModelInThinking: keyPool ? keyPool.getSettings().showRoutedModelInThinking : showRoutedModelInThinking,
      observedModelHint,
      onResolvedModel: (modelId) => {
        onResolvedModel(modelId);
        emitNativeExecMeta({ resolvedModel: modelId });
      },
      onPreloadComplete: (preloadMs) => emitNativeExecMeta({ preloadMs }),
      onDispatched: () => emitNativeExecMeta({ flushEarlyReady: true }),
      onExecMode: (mode) => {
        currentExecMode = mode;
        emitNativeExecMeta({ flushEarlyReady: false });
      },
      onRecoveryEvent: turnOpts?.onRecoveryEvent,
      onOobArchiveUsed: turnOpts?.onOobArchiveUsed,
      onWarmFallbackToCold: () => {
        effectiveWarmFallbackToCold = true;
        emitNativeExecMeta({ flushEarlyReady: false });
      },
      forceColdReplay: turnOpts?.forceColdReplay,
      forceOobArchive: turnOpts?.forceOobArchive,
      isHijackRetry: turnOpts?.isHijackRetry,
      suppressRoutedHeader: turnOpts?.suppressRoutedHeader,
      prependThinkingRetrySeparator: turnOpts?.prependThinkingRetrySeparator,
      singleToolOnly,
      webSearchEnabled: effectiveWebSearchEnabled,
      runMaxTimeoutMs: config.runMaxTimeoutMs,
      runIdleTimeoutMs: config.runIdleTimeoutMs,
      uploadTimeoutMs: config.uploadTimeoutMs,
      attachmentDlpDeadlineMs: config.attachmentDlpDeadlineMs,
      sessionPool: nativeOutpostPool,
      warmPool,
      usageTracker,
      webSocketFactory,
      outpostApiOverrides,
    });
  } catch (err) {
    if (taskLaneAnchorId && err instanceof Error && /no longer exists/i.test(err.message)) {
      forgetScheduledAnchor(oauthCred);
    }
    throw err;
  }
}
