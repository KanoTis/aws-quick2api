/**
 * Native Outpost WebSocket Event Stream Loop.
 *
 * Processes inbound AWS Quick frames for a native `putOutpost` turn with strict multi-tenant
 * security enforcement:
 * 1. `PreloadSkillWatcher` (`aqe_preload_complete` verification & pre-output retry signal)
 * 2. Scoped `permission_request` (`tool_approval(ALLOW_ONCE)` ONLY for `mcp__client_tools` + registered tools)
 * 3. `tool_call` ownership verification (`_quickwork.offload_session_id` + `outpost_id` + `thread_id`)
 * 4. Default-Deny `CloudToolGuard` (exempting only registered outpost tools & session attachments)
 * 5. `StreamingUiTagSanitizer`, `StreamingAccountPiiRedactor`, `StopSequenceMatcher`, & `UsageTracker`
 */

import crypto from "node:crypto";
import WebSocket from "ws";
import {
  ChunkedFrameAssembler,
  drainEventStream,
  type DecodedGatewayFrame,
  type EventStreamMessage,
} from "../../aws-quick/event-stream-cbor.js";
import { cacheOAuthUserIdentity } from "../../aws-quick/oauth-token-store.js";
import type { TurnRecoveryEventTag } from "../../services/request-logger.js";
import type { ExecutionModeTag, UsageTracker } from "../../services/usage-tracker.js";
import { extendHashWithAssistantTurn } from "../../utils/hash.js";
import { extractConnectedUserIdentity } from "../engine/engine-helpers.js";
import { appendWsRecvBuf, type QuickAttachment } from "../media-utils.js";
import { StopSequenceMatcher } from "../stop-sequence-matcher.js";
import {
  StreamingAccountPiiRedactor,
  type UpstreamAccountIdentity,
} from "../stream/account-pii-redactor.js";
import { ApprovalAutoDenier } from "../stream/approval-auto-denier.js";
import {
  CloudToolGuard,
  createCloudToolBlockedError,
  extractThreadAttachmentRefs,
} from "../stream/cloud-tool-guard.js";
import {
  buildContentFilterError,
  buildEventStreamDecodeError,
  buildUpstreamFrameError,
  buildWsCloseError,
  buildWsPingError,
} from "../stream/stream-error-classifier.js";
import { resolveTurnThinkingPolicy } from "../stream/turn-thinking-policy.js";
import { extractFrameThreadIds } from "../stream/ws-frame-guard.js";
import { TurnProtocolTracker } from "../turn-protocol-state.js";
import {
  GatewayError,
  parseRoutedModelThinkingMode,
  type GatewayStreamEvent,
  type NormalizedToolCall,
  type ParsedProtocolTurn,
  type RoutedModelThinkingMode,
} from "../types.js";
import { StreamingUiTagSanitizer } from "../ui-tag-sanitizer.js";
import {
  isPseudo200ContentFilterPrefix,
  isPseudo200ContentFilterText,
  isPseudo200UsageLimitPrefix,
  isPseudo200UsageLimitText,
} from "../upstream-errors.js";
import type { NativeOutpostSession, NativeOutpostSessionPool } from "./outpost-session-pool.js";
import { NATIVE_CLIENT_CONNECTOR_NAME, type NativeOutpostToolRegistry } from "./tool-registry.js";
import {
  extractQuickworkMetadata,
  NativeToolStepTracker,
  PreloadSkillWatcher,
} from "./tool-step-tracker.js";

const EMPTY_BUF = Buffer.alloc(0);
/**
 * Harmless stateless AWS Quick UI / control meta-tools that have no filesystem, account-data,
 * or shell execution surface. When triggered before any client output on a native outpost turn,
 * kill the session cleanly and trigger 1-shot Stage 3 `cloud_tool_hijack` retry instead of failing
 * with a hard 403. Sandbox execution and account-enumeration tools (`run_python`, `bash`,
 * `list_outposts`, `whoami`, `search_tools`, etc.) remain strictly hard-blocked with 403.
 */
const RETRYABLE_NATIVE_UI_REACTION_TOOLS: ReadonlySet<string> = new Set([
  "ephemeral_react",
  "task_react",
  "message_react",
  "open_agent_panel",
  "show_agent_templates",
  "propose_agent_shape",
  "propose_workdir",
  "get_surface_capabilities",
  "complete",
]);
const DEFAULT_RUN_MAX_TIMEOUT_MS = 120_000;
const STREAM_PING_INTERVAL_MS = 25_000;
const MAX_EMPTY_CONTINUATIONS = 4;
const NATIVE_LEAD_BUFFER_MAX_CHARS = 240;

export class PreloadSkillRetrySignal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreloadSkillRetrySignal";
  }
}

export interface NativeStreamLoopParams {
  session: NativeOutpostSession;
  registry: NativeOutpostToolRegistry;
  turn: ParsedProtocolTurn;
  selection: {
    model: string;
    agentMode: "smart" | "balanced" | "fast" | "advanced";
    thinkingEffort?: string;
    explicitThinkingEffort?: boolean;
  };
  execMode: ExecutionModeTag;
  preloadWatcherEnabled: boolean;
  preloadStartedAtMs?: number;
  onPreloadComplete?: (preloadMs: number) => void;
  initialBufferedFrames?: Buffer[];
  attachments: QuickAttachment[];
  isIncognito: boolean;
  allowCloudSandboxTools: boolean;
  redactUpstreamAccountPii: boolean;
  upstreamAccountIdentity?: UpstreamAccountIdentity;
  onConnectedIdentity?: (ident: UpstreamAccountIdentity) => void;
  oauthClientId: string;
  showRoutedModelInThinking: boolean | RoutedModelThinkingMode;
  observedModelHint?: string;
  onResolvedModel?: (modelId: string) => void;
  onRecoveryEvent?: (tag: TurnRecoveryEventTag) => void;
  isHijackRetry?: boolean;
  suppressRoutedHeader?: boolean;
  prependThinkingRetrySeparator?: boolean;
  singleToolOnly: boolean;
  webSearchEnabled: boolean;
  runMaxTimeoutMs: number;
  runIdleTimeoutMs: number;
  toolStepSettleMs: number;
  sessionPool: NativeOutpostSessionPool;
  usageTracker?: UsageTracker;
}

function pickStr(payload: Record<string, unknown>, ev: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = payload[k] ?? ev[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

export async function* runNativeStreamLoop(
  params: NativeStreamLoopParams,
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  const {
    session,
    registry,
    turn,
    selection,
    execMode,
    preloadWatcherEnabled,
    preloadStartedAtMs,
    onPreloadComplete,
    initialBufferedFrames,
    attachments,
    isIncognito,
    allowCloudSandboxTools,
    redactUpstreamAccountPii,
    upstreamAccountIdentity,
    onConnectedIdentity,
    oauthClientId,
    showRoutedModelInThinking,
    observedModelHint,
    onResolvedModel,
    onRecoveryEvent,
    isHijackRetry = false,
    suppressRoutedHeader = false,
    prependThinkingRetrySeparator = false,
    singleToolOnly,
    webSearchEnabled,
    runMaxTimeoutMs,
    runIdleTimeoutMs,
    toolStepSettleMs,
    sessionPool,
    usageTracker,
  } = params;

  const { ws, encodeFrame, decodeFrame } = session;
  const ownThreadIds = new Set<string>([session.threadId]);
  const proto = new TurnProtocolTracker();
  const preloadWatcher = new PreloadSkillWatcher(preloadWatcherEnabled);
  const toolStepTracker = new NativeToolStepTracker();
  const approvalDenier = new ApprovalAutoDenier();
  const uiTagSanitizer = new StreamingUiTagSanitizer();
  const stopMatcher = turn.stopSequences?.length ? new StopSequenceMatcher(turn.stopSequences) : null;
  const piiRedactor = new StreamingAccountPiiRedactor({
    enabled: redactUpstreamAccountPii,
    initialIdentity: upstreamAccountIdentity,
    callerInputParts: [turn.systemPrompt, turn.fullTranscriptText, turn.incrementalUserText],
  });
  const routedThinkingMode = parseRoutedModelThinkingMode(showRoutedModelInThinking);
  const thinkingPolicy = resolveTurnThinkingPolicy({
    turn,
    selection,
    routedThinkingMode,
    isInternalHelperCall: false,
    prependThinkingRetrySeparator,
  });
  const cloudToolGuard = new CloudToolGuard({
    allowCloudSandboxTools,
    webSearchEnabled,
    attachments: extractThreadAttachmentRefs(attachments),
    getOwnThreadIds: () => Array.from(ownThreadIds),
    nativeToolResultNames: registry.getRegisteredModelToolNames(),
  });

  type QueueItem = GatewayStreamEvent | { type: "__error"; error: Error };
  const queue: QueueItem[] = [];
  let qHead = 0;
  let notify: (() => void) | null = null;
  let ended = false;
  let parkedSession = false;

  const push = (item: QueueItem) => {
    queue.push(item);
    if (notify) {
      const fn = notify;
      notify = null;
      fn();
    }
  };
  const waitNext = () =>
    new Promise<void>((resolve) => {
      if (qHead < queue.length || ended) resolve();
      else notify = resolve;
    });

  let recvBuf = EMPTY_BUF;
  const chunked = new ChunkedFrameAssembler();
  let hasEmittedText = false;
  let hasEmittedClientTextOrTool = false;
  let hasYieldedAnyOutput = false;
  let assistantOutputText = "";
  let leadTextBuf = "";
  let leadTextChecked = false;
  let skippedExtraToolForSingleOnly = false;
  let resolvedModelId: string | undefined;
  let emittedRoutedHeader = Boolean(suppressRoutedHeader);
  let emittedRoutedHeaderToClient = false;
  let sawRealThinking = false;
  let usageRecorded = false;
  let consecutiveEmptyContinuations = 0;

  let maxTimer: NodeJS.Timeout | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;
  let toolSettleTimer: NodeJS.Timeout | null = null;
  let missedPongs = 0;

  const clearToolSettleTimer = () => {
    if (toolSettleTimer) {
      clearTimeout(toolSettleTimer);
      toolSettleTimer = null;
    }
  };
  const clearAllTimers = () => {
    if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    clearToolSettleTimer();
  };
  const detachTurnListeners = () => {
    ws.off("message", onWsMessage);
    ws.off("error", onWsError);
    ws.off("close", onWsClose);
    ws.off("pong", onWsPong);
    turn.signal?.removeEventListener("abort", onAbort);
  };

  const failAndRetire = (err: Error, deleteCloudSession = isIncognito) => {
    if (ended) return;
    ended = true;
    clearAllTimers();
    detachTurnListeners();
    sessionPool.retireSession(session, deleteCloudSession);
    const finalErr =
      err instanceof GatewayError && err.message
        ? (() => {
            const safe = piiRedactor.redactString(err.message);
            return safe === err.message ? err : err.withMessage(safe);
          })()
        : err;
    push({ type: "__error", error: finalErr });
  };

  const touchIdleTimer = () => {
    if (!runIdleTimeoutMs || runIdleTimeoutMs <= 0 || ended) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!ended) failAndRetire(new GatewayError("AWS Quick native stream idle timed out.", 504, "timeout_error"));
    }, runIdleTimeoutMs);
    idleTimer.unref?.();
  };

  const armToolSettleTimer = () => {
    if (ended) return;
    clearToolSettleTimer();
    toolSettleTimer = setTimeout(() => {
      toolSettleTimer = null;
      if (!ended && toolStepTracker.hasDispatched()) finalizeToolCallStep();
    }, toolStepSettleMs);
    toolSettleTimer.unref?.();
  };

  const emitUsageOnce = (allowEstimatedFallback: boolean) => {
    if (usageRecorded) return;
    const metrics =
      proto.buildFinalMetrics() ??
      (allowEstimatedFallback
        ? {
            inputTokens: Math.max(1, turn.estimatedInputTokens || 1),
            outputTokens: Math.max(1, Math.ceil(assistantOutputText.length / 4)),
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            ...(resolvedModelId ? { resolvedModel: resolvedModelId } : {}),
          }
        : null);
    if (!metrics) return;
    usageRecorded = true;
    usageTracker?.recordTurn({
      apiKey: session.apiKey,
      modelId: metrics.resolvedModel ? `${selection.model} (${metrics.resolvedModel})` : selection.model,
      mode: execMode,
      metrics,
    });
    push({ type: "usage", metrics });
  };

  const emitRoutedHeaderIfNeeded = (hasRealThinkingDelta = false) => {
    if (emittedRoutedHeader || thinkingPolicy.suppressDownstreamThinking) return;
    if (routedThinkingMode === "false") return;
    if (routedThinkingMode === "true" && !hasRealThinkingDelta && !sawRealThinking) return;
    emittedRoutedHeader = true;
    emittedRoutedHeaderToClient = true;
    hasYieldedAnyOutput = true;
    push({
      type: "thinking",
      text: thinkingPolicy.formatRoutedHeaderLine(resolvedModelId || observedModelHint, Boolean(resolvedModelId)),
    });
  };

  const flushThinkingTail = () => {
    if (ended || thinkingPolicy.suppressDownstreamThinking) return;
    const tail = piiRedactor.flushThinking();
    if (tail) {
      hasYieldedAnyOutput = true;
      push({ type: "thinking", text: tail });
    }
  };

  const sendStopGeneration = () => {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(
        encodeFrame({
          type: "stop_generation",
          payload: {
            thread_id: session.threadId,
            ...(proto.getAssistantMessageId() ? { message_id: proto.getAssistantMessageId() } : {}),
          },
        }),
      );
    } catch {}
  };

  const classifyPseudo200QuotaOrFilter = (text: string): "quota" | "content_filter" | null => {
    if (!text) return null;
    if (isPseudo200UsageLimitText(text)) return "quota";
    if (isPseudo200ContentFilterText(text)) return "content_filter";
    return null;
  };

  const emitRawTextChunk = (chunk: string): boolean => {
    if (!chunk || ended) return ended;
    if (!stopMatcher) {
      hasEmittedText = true;
      hasEmittedClientTextOrTool = true;
      hasYieldedAnyOutput = true;
      assistantOutputText += chunk;
      push({ type: "text", text: chunk });
      return false;
    }
    const res = stopMatcher.feed(chunk);
    if (res.emit) {
      hasEmittedText = true;
      hasEmittedClientTextOrTool = true;
      hasYieldedAnyOutput = true;
      assistantOutputText += res.emit;
      push({ type: "text", text: res.emit });
    }
    if (res.matched !== undefined) {
      finalizeStopSequence(res.matched);
      return true;
    }
    return false;
  };

  const flushLeadBufferToClient = (): boolean => {
    if (ended) return true;
    leadTextChecked = true;
    if (!leadTextBuf) return false;
    const toEmit = leadTextBuf;
    leadTextBuf = "";
    emitRoutedHeaderIfNeeded(false);
    return emitRawTextChunk(toEmit);
  };

  const feedGuardedTextChunk = (piiClean: string): boolean => {
    if (!piiClean || ended) return ended;
    if (leadTextChecked) {
      emitRoutedHeaderIfNeeded(false);
      return emitRawTextChunk(piiClean);
    }
    leadTextBuf += piiClean;
    if (toolStepTracker.hasDispatched()) {
      return flushLeadBufferToClient();
    }
    const trimmedLead = leadTextBuf.trimStart();
    if (!trimmedLead) {
      return leadTextBuf.length > NATIVE_LEAD_BUFFER_MAX_CHARS ? flushLeadBufferToClient() : false;
    }
    const mightBePseudoBanner =
      !trimmedLead.includes("```") &&
      leadTextBuf.length <= NATIVE_LEAD_BUFFER_MAX_CHARS &&
      (isPseudo200UsageLimitPrefix(trimmedLead) ||
        isPseudo200UsageLimitText(trimmedLead) ||
        isPseudo200ContentFilterPrefix(trimmedLead) ||
        isPseudo200ContentFilterText(trimmedLead));
    if (mightBePseudoBanner) {
      return false;
    }
    return flushLeadBufferToClient();
  };

  const finalizeStopSequence = (matched: string) => {
    if (ended) return;
    flushThinkingTail();
    clearAllTimers();
    emitUsageOnce(true);
    ended = true;
    detachTurnListeners();
    sendStopGeneration();
    sessionPool.retireSession(session, session.dead ? true : isIncognito);
    push({ type: "done", stopReason: "stop_sequence", stopSequence: matched });
  };

  const flushAllTextBuffers = (checkPseudo200BeforeFlush = false): boolean => {
    if (ended) return true;
    const uiTail = uiTagSanitizer.flush();
    if (uiTail) {
      const piiFromUi = piiRedactor.feedText(uiTail);
      if (piiFromUi && feedGuardedTextChunk(piiFromUi)) return true;
    }
    const piiTail = piiRedactor.flushText();
    if (piiTail && feedGuardedTextChunk(piiTail)) return true;
    if (!leadTextChecked && leadTextBuf) {
      if (checkPseudo200BeforeFlush) {
        const pseudoHit = classifyPseudo200QuotaOrFilter(assistantOutputText + leadTextBuf);
        if (pseudoHit === "quota") {
          leadTextBuf = "";
          failAndRetire(new GatewayError("AWS Quick account reached its usage limit (quota_exhausted).", 402, "quota_exhausted"));
          return true;
        }
        if (pseudoHit === "content_filter") {
          leadTextBuf = "";
          failAndRetire(buildContentFilterError("automated check", false, { isPseudo200: true }));
          return true;
        }
      }
      if (flushLeadBufferToClient()) return true;
    }
    if (stopMatcher && !ended) {
      const stopTail = stopMatcher.flush();
      if (stopTail) {
        hasEmittedText = true;
        hasEmittedClientTextOrTool = true;
        hasYieldedAnyOutput = true;
        assistantOutputText += stopTail;
        push({ type: "text", text: stopTail });
      }
      const matchedAtEof = stopMatcher.getMatched();
      if (matchedAtEof !== undefined) {
        finalizeStopSequence(matchedAtEof);
        return true;
      }
    }
    return ended;
  };

  const finalizeToolCallStep = () => {
    if (ended) return;
    flushThinkingTail();
    if (flushAllTextBuffers(false)) return;

    const calls = toolStepTracker.getDispatched();
    if (calls.length === 0) {
      finalizeTextCompletion();
      return;
    }
    clearAllTimers();
    detachTurnListeners();

    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i]!;
      hasEmittedClientTextOrTool = true;
      hasYieldedAnyOutput = true;
      push({ type: "tool_call_start", index: i, id: call.id, name: call.name });
      push({ type: "tool_call_delta", index: i, id: call.id, argumentsDelta: call.argumentsJson });
      push({ type: "tool_call_end", index: i, call });
    }
    emitUsageOnce(true);

    const partialToolStep =
      skippedExtraToolForSingleOnly ||
      calls.length < toolStepTracker.getAnnouncedCount() ||
      (singleToolOnly && !toolStepTracker.isGenerationDone());

    if (!partialToolStep && ws.readyState === WebSocket.OPEN && !session.dead) {
      const nextPrefixHash = turn.currentInputPrefixHash
        ? extendHashWithAssistantTurn(turn.currentInputPrefixHash, assistantOutputText, calls)
        : undefined;
      sessionPool.park(session, {
        pendingToolCallIds: calls.map((c) => c.id),
        nextPrefixHash,
        knownAttachments: attachments,
      });
      parkedSession = true;
    } else {
      session.pendingToolCallIds = calls.map((c) => c.id);
      sessionPool.retireSession(session, session.dead ? true : isIncognito);
    }
    ended = true;
    push({ type: "done", stopReason: "tool_calls" });
  };

  const finalizeTextCompletion = () => {
    if (ended) return;
    if (toolStepTracker.hasDispatched()) {
      finalizeToolCallStep();
      return;
    }
    flushThinkingTail();
    if (flushAllTextBuffers(true)) return;

    if (assistantOutputText) {
      const pseudoHit = classifyPseudo200QuotaOrFilter(assistantOutputText);
      if (pseudoHit === "quota") {
        failAndRetire(new GatewayError("AWS Quick account reached its usage limit (quota_exhausted).", 402, "quota_exhausted"));
        return;
      }
      if (pseudoHit === "content_filter") {
        failAndRetire(buildContentFilterError("automated check", false, { isPseudo200: true }));
        return;
      }
    }
    if (!hasEmittedText && assistantOutputText.length === 0) {
      failAndRetire(new GatewayError("Upstream AWS Quick returned an empty response.", 502, "empty_response"));
      return;
    }
    clearAllTimers();
    detachTurnListeners();
    emitUsageOnce(true);
    sessionPool.retireSession(session, session.dead ? true : isIncognito);
    ended = true;
    push({ type: "done", stopReason: "stop" });
  };

  const denyInteractiveApproval = (ev: Record<string, unknown>, evType: string, payload: Record<string, unknown>) => {
    const denyRes = approvalDenier.handleFrame(ev, evType, payload, session.threadId);
    if (!denyRes.handled) return;
    if (denyRes.exceeded) {
      failAndRetire(denyRes.error);
      return;
    }
    onRecoveryEvent?.("approval_auto_denied");
    if (denyRes.outboundFrame && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(encodeFrame(denyRes.outboundFrame));
      } catch {}
    }
  };

  const handlePermissionEvent = (ev: Record<string, unknown>, evType: string, payload: Record<string, unknown>) => {
    const reqSessionId = pickStr(payload, ev, "session_id", "thread_id", "conversation_id");
    const reqOutpostId = pickStr(payload, ev, "outpost_id", "outpostId");
    if ((reqSessionId && !ownThreadIds.has(reqSessionId)) || (reqOutpostId && reqOutpostId !== session.outpostId)) {
      return;
    }
    const connectorId = pickStr(payload, ev, "connector_id", "connectorId");
    const actionId = pickStr(payload, ev, "action_id", "actionId");
    if (connectorId === NATIVE_CLIENT_CONNECTOR_NAME && actionId && registry.isRegisteredModelToolName(actionId)) {
      touchIdleTimer();
      const paramsHash = pickStr(payload, ev, "params_hash", "paramsHash");
      const toolUseId = pickStr(payload, ev, "call_tool_use_id", "callToolUseId", "tool_use_id", "toolUseId");
      const agentId = pickStr(payload, ev, "agent_id", "agentId");
      const conversationId = pickStr(payload, ev, "conversation_id", "conversationId");
      try {
        ws.send(
          encodeFrame({
            type: "tool_approval",
            scope: "ALLOW_ONCE",
            connectorId,
            actionId,
            sessionId: session.threadId,
            ...(paramsHash ? { paramsHash } : {}),
            ...(agentId ? { agentId } : {}),
            ...(conversationId ? { conversationId } : {}),
            ...(toolUseId ? { toolUseId } : {}),
          }),
        );
      } catch {}
      if (toolStepTracker.hasDispatched() || toolStepTracker.getAnnouncedCount() > 0) armToolSettleTimer();
      return;
    }
    denyInteractiveApproval(ev, evType, payload);
  };

  const handleNativeToolCall = (
    ev: Record<string, unknown>,
    payload: Record<string, unknown>,
    evTypeRaw: string,
    evThreadId?: string,
    payloadRootId?: string,
    explicitOuterThreadId?: string,
  ) => {
    const qwMeta = extractQuickworkMetadata(payload);
    const offloadSid = qwMeta.offloadSessionId;
    const callOutpostId = pickStr(payload, ev, "outpost_id", "outpostId") || qwMeta.outpostId;
    const cleanEvThreadId = evThreadId?.trim() || undefined;
    const cleanRootId = payloadRootId?.trim() || undefined;
    const cleanOuterThreadId = explicitOuterThreadId?.trim() || undefined;
    const hasOwnershipProof = Boolean(offloadSid || callOutpostId || cleanEvThreadId);
    if (
      !hasOwnershipProof ||
      (offloadSid && !ownThreadIds.has(offloadSid)) ||
      (callOutpostId && callOutpostId !== session.outpostId) ||
      (cleanOuterThreadId && !ownThreadIds.has(cleanOuterThreadId)) ||
      (cleanEvThreadId && !ownThreadIds.has(cleanEvThreadId)) ||
      (cleanRootId && !ownThreadIds.has(cleanRootId))
    ) {
      failAndRetire(
        new GatewayError(
          "Blocked cross-session native tool call: missing or mismatched session/outpost ownership.",
          403,
          "cloud_tool_blocked",
        ),
        true,
      );
      return;
    }
    if (preloadWatcher.isPending() && !hasYieldedAnyOutput) {
      const preloadStatus = preloadWatcher.onFrame("tool_call", payload);
      if (preloadStatus === "failed") {
        failAndRetire(new PreloadSkillRetrySignal(`Native client_tools skill preload missed on '${evTypeRaw}'.`), true);
        return;
      }
    }
    touchIdleTimer();
    proto.observeTransport(ev);

    const toolCallId =
      pickStr(payload, ev, "tool_call_id", "toolCallId", "id", "tool_id", "toolId") ||
      `call_${crypto.randomBytes(8).toString("hex")}`;
    const wireName = pickStr(payload, ev, "tool_name", "toolName", "name", "action_id", "actionId") || "";
    const decodedCall = registry.decodeToolCall(
      wireName,
      payload.arguments ?? payload.params ?? payload.input ?? payload.parameters ?? {},
      toolCallId,
    );
    if (!decodedCall) {
      if (cloudToolGuard.isEnforced()) {
        failAndRetire(
          createCloudToolBlockedError({
            toolName: wireName || "unknown",
            reason: `Blocked unregistered native tool_call '${wireName || "unknown"}' for multi-tenant isolation.`,
            reasonKind: "sandbox_tool",
            retryablePlainChat: false,
          }),
        );
      }
      return;
    }
    if (singleToolOnly && toolStepTracker.hasDispatched()) {
      skippedExtraToolForSingleOnly = true;
      return;
    }

    const redactedArgsObj = piiRedactor.redactObjectStrings(decodedCall.argsObject);
    let redactedArgsJson = "{}";
    try {
      redactedArgsJson = JSON.stringify(redactedArgsObj);
    } catch {}
    const safeCall: NormalizedToolCall = {
      id: decodedCall.id,
      name: decodedCall.name,
      argsObject: redactedArgsObj,
      argumentsJson: redactedArgsJson,
    };
    toolStepTracker.recordDispatched(safeCall);

    if (singleToolOnly || toolStepTracker.isStepComplete()) finalizeToolCallStep();
    else armToolSettleTimer();
  };

  const handleDecodedEvent = (ev: Record<string, unknown>) => {
    if (ended) return;
    const evTypeRaw = String(ev.type || "");
    const evType = evTypeRaw.toLowerCase();
    const payload = (ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
      ? ev.payload
      : {}) as Record<string, unknown>;

    if (typeof ev.scope === "string" && ev.scope.trim() === "task_stream" && !session.allowTaskStreamScope) return;
    if (evType === "pong" || evType === "ping") { missedPongs = 0; return; }
    if (evType === "connected") {
      const ident = extractConnectedUserIdentity(payload);
      if (ident) {
        piiRedactor.updateIdentity(ident);
        cacheOAuthUserIdentity(oauthClientId, ident);
        onConnectedIdentity?.(ident);
      }
      return;
    }

    const pickTrimmed = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
    const explicitOuterThreadId =
      pickTrimmed(ev.thread_id) ||
      pickTrimmed(payload.thread_id) ||
      pickTrimmed(payload.session_id) ||
      pickTrimmed(payload.conversation_id);
    const { evThreadId, payloadRootId } = extractFrameThreadIds(ev, payload);

    if (evType === "tool_call") {
      if (
        ((payloadRootId && ownThreadIds.has(payloadRootId)) ||
          (explicitOuterThreadId && ownThreadIds.has(explicitOuterThreadId))) &&
        (!payloadRootId || ownThreadIds.has(payloadRootId)) &&
        (!explicitOuterThreadId || ownThreadIds.has(explicitOuterThreadId)) &&
        typeof payload.kernel_thread_id === "string" &&
        payload.kernel_thread_id.trim()
      ) {
        ownThreadIds.add(payload.kernel_thread_id.trim());
      }
      handleNativeToolCall(ev, payload, evTypeRaw, evThreadId, payloadRootId, explicitOuterThreadId);
      return;
    }

    if (payloadRootId && !ownThreadIds.has(payloadRootId)) return;

    const canAdoptKernelBranch =
      Boolean(payloadRootId && ownThreadIds.has(payloadRootId)) ||
      Boolean(explicitOuterThreadId && ownThreadIds.has(explicitOuterThreadId)) ||
      (!payloadRootId && !explicitOuterThreadId);
    if (canAdoptKernelBranch) {
      if (typeof payload.kernel_thread_id === "string" && payload.kernel_thread_id.trim()) {
        ownThreadIds.add(payload.kernel_thread_id.trim());
      }
      if (evType === "tree_sync" || evType === "tree_delta") {
        const syncInfo = TurnProtocolTracker.parseTreeSync(payload);
        if (syncInfo.rootSessionId && !ownThreadIds.has(syncInfo.rootSessionId)) {
          return;
        }
        if (syncInfo.activeBranchId) {
          ownThreadIds.add(syncInfo.activeBranchId);
        }
      }
    }

    if (
      (explicitOuterThreadId && !ownThreadIds.has(explicitOuterThreadId)) ||
      (evThreadId && !ownThreadIds.has(evThreadId) && !(payloadRootId && ownThreadIds.has(payloadRootId)))
    ) {
      return;
    }

    // 1. Preload skill watcher
    if (preloadWatcher.isPending()) {
      const preloadStatus = preloadWatcher.onFrame(evType, payload);
      if (preloadStatus === "confirmed" && preloadStartedAtMs !== undefined) {
        onPreloadComplete?.(Math.max(0, Date.now() - preloadStartedAtMs));
      }
      if (preloadStatus === "failed" && !hasYieldedAnyOutput) {
        failAndRetire(new PreloadSkillRetrySignal(`Native client_tools skill preload missed on '${evTypeRaw}'.`), true);
        return;
      }
      if (evType === "aqe_preload_complete") { touchIdleTimer(); return; }
    }

    // 2. Permission & interactive approval events
    const statusSub = evType === "status" && typeof payload.type === "string" ? payload.type.toLowerCase() : "";
    if (evType === "permission_request" || statusSub === "permission_request") {
      handlePermissionEvent(ev, evType, payload);
      return;
    }
    if (
      evType === "approval_requested" || statusSub === "approval_requested" ||
      evType === "auto_install_request" || statusSub === "auto_install_request" ||
      evType === "graph_auth_request" || statusSub === "graph_auth_request"
    ) {
      const reqSessionId = pickStr(payload, ev, "session_id", "thread_id", "conversation_id");
      const reqOutpostId = pickStr(payload, ev, "outpost_id", "outpostId");
      if ((!reqSessionId || ownThreadIds.has(reqSessionId)) && (!reqOutpostId || reqOutpostId === session.outpostId)) {
        denyInteractiveApproval(ev, evType, payload);
      }
      return;
    }

    // 4. Cloud tool lifecycle events (registered native tools exempt; all others pass CloudToolGuard)
    if (evType === "tool_progress") {
      touchIdleTimer();
      return;
    }
    if (
      evType === "tool_start" ||
      evType === "tool_arguments" ||
      evType === "tool_result" ||
      evType === "tool_error"
    ) {
      touchIdleTimer();
      const toolId = pickStr(payload, ev, "tool_id", "toolId", "id", "tool_use_id");
      const toolName = pickStr(payload, ev, "tool_name", "toolName", "name");
      const isNative =
        Boolean(toolName && registry.isRegisteredModelToolName(toolName)) ||
        Boolean(evType !== "tool_start" && toolId && toolStepTracker.hasAnnounced(toolId));
      if (isNative) {
        const announceKey = toolId || toolName || "";
        if (
          singleToolOnly &&
          announceKey &&
          !toolStepTracker.hasAnnounced(announceKey) &&
          (toolStepTracker.getAnnouncedCount() > 0 || toolStepTracker.hasDispatched())
        ) {
          skippedExtraToolForSingleOnly = true;
        }
        if (evType === "tool_start") toolStepTracker.announce(announceKey);
        else if (evType === "tool_arguments" && toolId) toolStepTracker.announce(toolId);
        return;
      }
      const rawCloudArgs = payload.arguments ?? payload.input ?? payload.parameters;
      const decision =
        evType === "tool_start"
          ? cloudToolGuard.onToolStart(toolId, toolName, { canSalvageNativeTool: false, inlineArgs: rawCloudArgs })
          : evType === "tool_arguments"
            ? cloudToolGuard.onToolArguments(toolId, toolName, rawCloudArgs)
            : cloudToolGuard.onToolResult(toolId, toolName, payload);
      if (decision.action === "block") {
        const isHarmlessLocalPathHijack =
          decision.reasonKind === "path_violation" && decision.retryableClientToolHijack === true;
        const isHarmlessUiReactionHijack =
          RETRYABLE_NATIVE_UI_REACTION_TOOLS.has((decision.toolName || "").trim().toLowerCase());
        if ((isHarmlessLocalPathHijack || isHarmlessUiReactionHijack) && !hasEmittedClientTextOrTool && !isHijackRetry) {
          const hijackErr = new GatewayError(
            `AWS Quick ${selection.agentMode} mode invoked cloud tool '${decision.toolName}' instead of registered client tool.`,
            502,
            "cloud_tool_hijack",
          ) as GatewayError & { forceStripSystemPrompt?: boolean };
          if (isHarmlessUiReactionHijack && !isHarmlessLocalPathHijack) {
            hijackErr.forceStripSystemPrompt = false;
          }
          failAndRetire(hijackErr, true);
          return;
        }
        failAndRetire(
          createCloudToolBlockedError({
            toolName: decision.toolName,
            reason: decision.reason,
            reasonKind: decision.reasonKind,
            retryablePlainChat: false,
          }),
        );
        return;
      }
      if (evType === "tool_start") proto.onCloudToolStart(toolId, toolName);
      else if (evType === "tool_result" || evType === "tool_error") {
        proto.onCloudToolResult(toolId, toolName);
        toolStepTracker.reopenIfNoNativeCalls();
      }
      return;
    }

    // 5. Routing, thinking, text, usage, and completion
    if (evType === "routing_decision") {
      touchIdleTimer();
      const routed = String(payload.resolved_model_id || payload.model_id || payload.model || "").trim();
      if (routed) {
        resolvedModelId = routed;
        proto.setResolvedModel(routed);
        onResolvedModel?.(routed);
      }
      return;
    }
    if (evType === "thinking_start") {
      touchIdleTimer();
      toolStepTracker.reopenIfNoNativeCalls();
      proto.onThinkingStart();
      return;
    }
    if (evType === "thinking_complete") { touchIdleTimer(); flushThinkingTail(); proto.onThinkingComplete(); return; }
    if (evType === "thinking_delta") {
      const delta = String(payload.delta || "");
      if (!delta) return;
      touchIdleTimer();
      emitRoutedHeaderIfNeeded(true);
      const isFirstReal = !sawRealThinking;
      sawRealThinking = true;
      if (!thinkingPolicy.suppressDownstreamThinking) {
        let prefixed = isFirstReal && emittedRoutedHeaderToClient && !delta.startsWith("\n") ? `\n${delta}` : delta;
        if (isFirstReal && prependThinkingRetrySeparator && !emittedRoutedHeaderToClient && !prefixed.startsWith("\n")) {
          prefixed = `\n\n${prefixed}`;
        }
        const safe = piiRedactor.feedThinking(prefixed);
        if (safe) { hasYieldedAnyOutput = true; push({ type: "thinking", text: safe }); }
      }
      return;
    }
    if (evType === "text_delta") {
      const delta = String(payload.delta || "");
      if (!delta) return;
      touchIdleTimer();
      consecutiveEmptyContinuations = 0;
      if (sawRealThinking) flushThinkingTail();
      const uiClean = uiTagSanitizer.feed(delta);
      const piiClean = uiClean ? piiRedactor.feedText(uiClean) : "";
      if (piiClean) feedGuardedTextChunk(piiClean);
      return;
    }
    if (evType === "turn_usage") {
      touchIdleTimer();
      const served = String(payload.resolved_model_id || payload.served_model_id || "").trim();
      if (served) { resolvedModelId = served; onResolvedModel?.(served); }
      proto.recordTurnUsage({
        inputTokens: Number(payload.input_tokens || 0),
        outputTokens: Number(payload.output_tokens || 0),
        cacheReadTokens: Number(payload.cache_read_tokens || 0),
        cacheWriteTokens: Number(payload.cache_write_tokens || 0),
        totalTokens: Number(payload.total_tokens || 0),
        contextWindow: Number(payload.context_window || 0),
        contextPercent: Number(payload.context_percent || 0),
        ...(resolvedModelId ? { resolvedModel: resolvedModelId } : {}),
      });
      toolStepTracker.markGenerationDone();
      if (toolStepTracker.isStepComplete()) finalizeToolCallStep();
      else if (toolStepTracker.hasDispatched() || toolStepTracker.getAnnouncedCount() > 0) armToolSettleTimer();
      return;
    }
    if (evType === "message_complete" || evType === "stream_ended") {
      if (evType === "message_complete" && payload.continuation_expected === true) {
        consecutiveEmptyContinuations += 1;
        if (consecutiveEmptyContinuations <= MAX_EMPTY_CONTINUATIONS) { touchIdleTimer(); return; }
      }
      finalizeTextCompletion();
      return;
    }
    if (evType === "turn_aborted" || evType === "session_end") {
      if (toolStepTracker.hasDispatched()) finalizeToolCallStep();
      else if (hasEmittedText || leadTextBuf.length > 0) finalizeTextCompletion();
      else failAndRetire(new GatewayError(`AWS Quick ended native turn unexpectedly (${evTypeRaw || evType})`, 502, "upstream_error"));
      return;
    }
    if (evType === "error" || evType === "guardrail_blocked" || evType === "guardrail_intervention") {
      failAndRetire(buildUpstreamFrameError({ evTypeRaw, evType, payload, agentMode: selection.agentMode }));
    }
  };

  const processRawChunk = (chunk: Buffer) => {
    if (ended) return;
    let messages: EventStreamMessage[];
    try {
      recvBuf = appendWsRecvBuf(recvBuf, chunk);
      const drained = drainEventStream(recvBuf, 0);
      if (drained.consumed > 0) recvBuf = drained.consumed >= recvBuf.length ? EMPTY_BUF : recvBuf.subarray(drained.consumed);
      messages = drained.messages;
    } catch (err) {
      failAndRetire(err instanceof Error ? err : new Error(String(err)), false);
      return;
    }
    for (const msg of messages) {
      if (ended) return;
      let decoded: DecodedGatewayFrame | null;
      try { decoded = decodeFrame(msg); } catch { continue; }
      if (!decoded) continue;
      if (decoded.type === "error") { failAndRetire(buildEventStreamDecodeError(decoded.code, decoded.message), false); return; }
      const ev = chunked.push(decoded.data);
      if (ev) handleDecodedEvent(ev);
    }
  };

  const onAbort = () => {
    if (ended) return;
    ended = true;
    clearAllTimers();
    detachTurnListeners();
    sendStopGeneration();
    sessionPool.retireSession(session, isIncognito);
    push({ type: "__error", error: new GatewayError("Request aborted by client.", 499, "client_aborted") });
  };
  const onWsError = (err: Error) => failAndRetire(new GatewayError(`AWS Quick native WebSocket error: ${err.message}`, 502, "upstream_error"), false);
  const onWsClose = (code: number, reason: Buffer) => {
    if (ended) return;
    if (toolStepTracker.hasDispatched()) finalizeToolCallStep();
    else failAndRetire(buildWsCloseError(code, reason), false);
  };
  const onWsPong = () => { missedPongs = 0; };
  const onWsMessage = (data: Buffer | ArrayBuffer | Buffer[]) => {
    missedPongs = 0;
    processRawChunk(Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));
  };

  maxTimer = setTimeout(() => {
    if (!ended) failAndRetire(new GatewayError("AWS Quick native stream timed out.", 504, "timeout_error"));
  }, runMaxTimeoutMs || DEFAULT_RUN_MAX_TIMEOUT_MS);
  maxTimer.unref?.();
  touchIdleTimer();

  pingTimer = setInterval(() => {
    if (ended || ws.readyState !== WebSocket.OPEN) return;
    if (missedPongs >= 2) {
      failAndRetire(new GatewayError("AWS Quick native WebSocket pong timeout.", 504, "timeout_error"), false);
      return;
    }
    missedPongs += 1;
    try {
      ws.ping();
      const ack = proto.getLastAckSequence();
      ws.send(encodeFrame({ type: "ping", payload: { timestamp: Date.now(), ...(ack ? { ack } : {}) } }));
    } catch (err) {
      failAndRetire(buildWsPingError(err), false);
    }
  }, STREAM_PING_INTERVAL_MS);
  pingTimer.unref?.();

  ws.on("message", onWsMessage);
  ws.on("error", onWsError);
  ws.on("close", onWsClose);
  ws.on("pong", onWsPong);
  if (turn.signal) {
    if (turn.signal.aborted) onAbort();
    else turn.signal.addEventListener("abort", onAbort, { once: true });
  }
  if (initialBufferedFrames?.length && !ended) {
    for (const frame of initialBufferedFrames) {
      if (ended) break;
      processRawChunk(frame);
    }
  }
  if (!ended && ws.readyState !== WebSocket.OPEN) {
    if (toolStepTracker.hasDispatched()) {
      finalizeToolCallStep();
    } else {
      failAndRetire(
        new GatewayError("AWS Quick native WebSocket closed before stream completed.", 502, "upstream_error"),
        false,
      );
    }
  }

  try {
    while (true) {
      while (qHead < queue.length) {
        const item = queue[qHead++]!;
        if (item.type === "__error") throw item.error;
        yield item;
      }
      if (ended) break;
      await waitNext();
    }
  } finally {
    clearAllTimers();
    detachTurnListeners();
    chunked.clear();
    if (!parkedSession) {
      if (!ended && ws.readyState === WebSocket.OPEN) {
        sendStopGeneration();
      }
      sessionPool.retireSession(session, session.dead ? true : isIncognito);
    }
  }
}
