/**
 * Native `putOutpost` MCP Tool Turn Orchestrator.
 *
 * Clean high-level coordinator over:
 * - Path 1: Same-WS native `tool_result` resume via `NativeOutpostSessionPool`
 * - Path 2: Fresh per-session outpost (`dialAndHandshakeNativeWs` + `putOutpost` +
 *           optional `store/sessions` structured history import + `buildOutboundChatFrame`
 *           with `preload_skills: ["client_tools"]` + bounded `aqe_preload_complete` retry)
 */

import crypto from "node:crypto";
import WebSocket from "ws";
import { uploadOAuthBinaryAttachment, type QuickFileAttachment } from "../../aws-quick/oauth-attachments.js";
import { cacheOAuthUserIdentity, sleepWithAbort } from "../../aws-quick/oauth-token-store.js";
import {
  importNativeSessionHistory,
  putOutpost,
  unregisterOutpost,
} from "../../aws-quick/outpost-registry-api.js";
import { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import type { QuickWebSocketFactory } from "../../aws-quick/ws-transport.js";
import type { TurnRecoveryEventTag } from "../../services/request-logger.js";
import type { ExecutionModeTag, UsageTracker } from "../../services/usage-tracker.js";
import {
  jsonStringUtf8Bytes,
  MAX_INLINE_CUSTOM_PROMPT_BYTES,
  type QuickAttachment,
} from "../media-utils.js";
import type { UpstreamAccountIdentity } from "../stream/account-pii-redactor.js";
import { compactOverflowingSystemPromptForCustomSlot } from "../tool-bridge.js";
import { buildOutboundChatFrame } from "../turn-frame-builder.js";
import {
  GatewayError,
  type GatewayStreamEvent,
  type NormalizedToolResult,
  type ParsedProtocolTurn,
  type RoutedModelThinkingMode,
  type StructuredHistoryTurn,
} from "../types.js";
import type { WarmSessionPool } from "../warm-session-pool.js";
import { buildQuickHistoryEvents } from "./history-importer.js";
import { PreloadSkillRetrySignal, runNativeStreamLoop } from "./native-stream-loop.js";
import {
  dialAndHandshakeNativeWs,
  fitToolResultFrame,
  MAX_TOOL_RESULT_FRAME_BYTES,
  uploadNativeTurnImages,
  type ToolResultFramePayload,
} from "./native-ws-handshake.js";
import type { NativeOutpostSession, NativeOutpostSessionPool } from "./outpost-session-pool.js";
import {
  deriveOutpostDeviceName,
  NATIVE_PRELOAD_SKILLS,
  NativeOutpostToolRegistry,
} from "./tool-registry.js";

export { fitToolResultFrame, MAX_TOOL_RESULT_FRAME_BYTES, type ToolResultFramePayload };

const DEFAULT_TOOL_STEP_SETTLE_MS = 5_000;
const DEFAULT_MAX_PRELOAD_RETRIES = 2;
const DEFAULT_RUN_MAX_TIMEOUT_MS = 120_000;
const noopWsErrorListener = () => {};

export type NativeRecoveryEventTag = TurnRecoveryEventTag;

export interface NativeOutpostApiOverrides {
  putOutpost?: typeof putOutpost;
  unregisterOutpost?: typeof unregisterOutpost;
  importNativeSessionHistory?: typeof importNativeSessionHistory;
  uploadOAuthBinaryAttachment?: typeof uploadOAuthBinaryAttachment;
}

export interface RunNativeOutpostTurnParams {
  apiKey: string;
  slotId: string;
  proxyUrl?: string;
  turn: ParsedProtocolTurn;
  selection: {
    model: string;
    agentMode: "smart" | "balanced" | "fast" | "advanced";
    thinkingEffort?: string;
    explicitThinkingEffort?: boolean;
  };
  effectiveCustomPrompt?: string | null;
  fallbackPromptText?: string;
  structuredHistory?: readonly StructuredHistoryTurn[];
  attachments?: QuickAttachment[];
  chatAgentId?: string;
  taskLaneAnchorId?: string;
  allowTaskStreamScope?: boolean;
  isIncognito: boolean;
  allowCloudSandboxTools?: boolean;
  redactUpstreamAccountPii?: boolean;
  upstreamAccountIdentity?: UpstreamAccountIdentity;
  onConnectedIdentity?: (ident: UpstreamAccountIdentity) => void;
  showRoutedModelInThinking?: boolean | RoutedModelThinkingMode;
  observedModelHint?: string;
  onResolvedModel?: (modelId: string) => void;
  onPreloadComplete?: (preloadMs: number) => void;
  onDispatched?: () => void;
  onRecoveryEvent?: (tag: NativeRecoveryEventTag) => void;
  singleToolOnly?: boolean;
  webSearchEnabled?: boolean;
  runMaxTimeoutMs?: number;
  runIdleTimeoutMs?: number;
  toolStepSettleMs?: number;
  maxPreloadRetries?: number;
  uploadTimeoutMs?: number;
  attachmentDlpDeadlineMs?: number;
  sessionPool: NativeOutpostSessionPool;
  warmPool?: WarmSessionPool;
  usageTracker?: UsageTracker;
  onExecMode?: (mode: ExecutionModeTag) => void;
  webSocketFactory?: QuickWebSocketFactory;
  outpostApiOverrides?: NativeOutpostApiOverrides;
}

function splitHistoryForImport(
  structuredHistory: readonly StructuredHistoryTurn[] | undefined,
): { priorTurns: readonly StructuredHistoryTurn[]; latestUserText?: string; endsWithToolResult: boolean } {
  if (!structuredHistory || structuredHistory.length === 0) {
    return { priorTurns: [], endsWithToolResult: false };
  }
  const last = structuredHistory[structuredHistory.length - 1]!;
  if (last.role === "user") {
    if (!last.blocks.some((b) => b.type === "tool_result")) {
      const latestUserText = last.blocks
        .map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : ""))
        .filter(Boolean)
        .join("\n")
        .trim();
      return { priorTurns: structuredHistory.slice(0, -1), latestUserText, endsWithToolResult: false };
    }
    return { priorTurns: structuredHistory, endsWithToolResult: true };
  }
  return { priorTurns: structuredHistory, endsWithToolResult: false };
}

export async function* runNativeOutpostTurn(
  params: RunNativeOutpostTurnParams,
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  const {
    apiKey,
    slotId,
    proxyUrl,
    turn,
    selection,
    effectiveCustomPrompt,
    fallbackPromptText,
    structuredHistory,
    attachments = [],
    chatAgentId,
    taskLaneAnchorId,
    allowTaskStreamScope = false,
    isIncognito,
    allowCloudSandboxTools = false,
    redactUpstreamAccountPii = true,
    upstreamAccountIdentity,
    onConnectedIdentity,
    showRoutedModelInThinking = "true",
    observedModelHint,
    onResolvedModel,
    onPreloadComplete,
    onDispatched,
    onRecoveryEvent,
    singleToolOnly = false,
    webSearchEnabled = false,
    runMaxTimeoutMs = DEFAULT_RUN_MAX_TIMEOUT_MS,
    runIdleTimeoutMs = 60_000,
    toolStepSettleMs = DEFAULT_TOOL_STEP_SETTLE_MS,
    maxPreloadRetries = DEFAULT_MAX_PRELOAD_RETRIES,
    uploadTimeoutMs,
    attachmentDlpDeadlineMs,
    sessionPool,
    warmPool,
    usageTracker,
    onExecMode,
    webSocketFactory,
    outpostApiOverrides,
  } = params;

  const cred = parseQuickCredential(apiKey);
  if (cred.mode !== "oauth" || !cred.oauth) {
    throw new GatewayError("Native outpost tool mode requires an AWS Quick OAuth credential.", 400, "native_tools_unsupported");
  }
  const oauthCred = cred.oauth;
  const putOutpostFn = outpostApiOverrides?.putOutpost ?? putOutpost;
  const unregisterOutpostFn = outpostApiOverrides?.unregisterOutpost ?? unregisterOutpost;
  const importHistoryFn = outpostApiOverrides?.importNativeSessionHistory ?? importNativeSessionHistory;
  const uploadAttachmentFn = outpostApiOverrides?.uploadOAuthBinaryAttachment ?? uploadOAuthBinaryAttachment;

  // -------------------------------------------------------------------------
  // Path 1: Same-WS Native `tool_result` Resume
  // -------------------------------------------------------------------------
  if (turn.trailingToolResults.length > 0) {
    const borrowed = sessionPool.borrowForToolResults({
      scope: turn.scope,
      conversationKey: turn.conversationKey,
      slotId,
      trailingToolResults: turn.trailingToolResults,
      priorPrefixHash: turn.priorPrefixHash,
    });

    const hasForcedResumeToolChoice =
      turn.toolChoice === "required" ||
      (typeof turn.toolChoice === "object" && turn.toolChoice.type === "tool");
    if (borrowed && hasForcedResumeToolChoice) {
      // Never inject synthetic tool_choice directives inside untrusted `tool_result` frames
      // (models treat instructions inside tool_result as indirect prompt injection).
      // Retire the parked WS and honor forced tool_choice cleanly via Path 2 (`store/sessions` + trusted `custom_prompt`).
      sessionPool.retireSession(borrowed, isIncognito);
    } else if (borrowed) {
      onExecMode?.("parked_tool_resume");
      const registry = new NativeOutpostToolRegistry(turn.tools, borrowed.deviceName);
      const nextFingerprint = registry.fingerprint();
      const resumeAttachments: QuickAttachment[] = [...attachments];

      try {
        if (!registry.isEmpty() && nextFingerprint !== borrowed.registeredFingerprint) {
          await putOutpostFn(
            oauthCred,
            {
              outpostId: borrowed.outpostId,
              name: borrowed.deviceName,
              capabilities: [registry.buildCapabilityPayload()],
              status: "ONLINE",
            },
            proxyUrl,
            turn.signal,
          );
          borrowed.registeredFingerprint = nextFingerprint;
        }

        const results = turn.trailingToolResults;
        const trailingUserNote = turn.trailingUserText?.trim();
        for (let idx = 0; idx < results.length; idx += 1) {
          const res: NormalizedToolResult = results[idx]!;
          let content = res.content ?? "";
          let uploadedAttachments: QuickFileAttachment[] = [];

          if (res.images?.length) {
            const imgRes = await uploadNativeTurnImages({
              images: res.images,
              oauthCred,
              threadId: borrowed.threadId,
              proxyUrl,
              signal: turn.signal,
              uploadTimeoutMs,
              attachmentDlpDeadlineMs,
              uploadFn: uploadAttachmentFn,
            });
            uploadedAttachments = imgRes.attachments;
            if (uploadedAttachments.length > 0) resumeAttachments.push(...uploadedAttachments);
            if (imgRes.fallbackNotes.length > 0) {
              content = content ? `${content}\n${imgRes.fallbackNotes.join("\n")}` : imgRes.fallbackNotes.join("\n");
            }
          }

          if (idx === results.length - 1 && trailingUserNote) {
            content = content
              ? `${content}\n\n[client user update]\n${trailingUserNote}`
              : `[client user update]\n${trailingUserNote}`;
          }

          const fitted = fitToolResultFrame({
            type: "tool_result",
            payload: {
              tool_call_id: res.toolCallId,
              result: {
                content: [{ type: "text", text: content }],
                isError: Boolean(res.isError),
                ...(uploadedAttachments.length > 0 ? { attachments: uploadedAttachments } : {}),
              },
              error: null,
            },
          });

          if (borrowed.ws.readyState !== WebSocket.OPEN) {
            throw new GatewayError("Parked native outpost WebSocket closed before sending tool_result.", 502, "upstream_error");
          }
          borrowed.ws.send(borrowed.encodeFrame(fitted as unknown as Record<string, unknown>));
        }
        onDispatched?.();
      } catch (err) {
        sessionPool.retireSession(borrowed, isIncognito);
        throw err;
      }

      yield* runNativeStreamLoop({
        session: borrowed,
        registry,
        turn,
        selection,
        execMode: "parked_tool_resume",
        preloadWatcherEnabled: false,
        attachments: resumeAttachments,
        isIncognito,
        allowCloudSandboxTools,
        redactUpstreamAccountPii,
        upstreamAccountIdentity,
        onConnectedIdentity,
        oauthClientId: oauthCred.clientId,
        showRoutedModelInThinking,
        observedModelHint,
        onResolvedModel,
        onRecoveryEvent,
        singleToolOnly,
        webSearchEnabled,
        runMaxTimeoutMs,
        runIdleTimeoutMs,
        toolStepSettleMs,
        sessionPool,
        usageTracker,
      });
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Path 2: Fresh Native Outpost Session (with `aqe_preload_complete` retry)
  // -------------------------------------------------------------------------
  const execMode: ExecutionModeTag = isIncognito ? "incognito" : "fresh";
  onExecMode?.(execMode);

  const totalAttempts = Math.max(0, Math.trunc(maxPreloadRetries)) + 1;
  const { priorTurns, latestUserText, endsWithToolResult } = splitHistoryForImport(
    structuredHistory ?? turn.structuredHistory,
  );

  // AWS Quick enforces 2 concurrent in-flight runs/account; free a slot before dialing if full.
  const evictedForRunCap = sessionPool.ensureRunCapacityForSlot(slotId);
  if (evictedForRunCap > 0 && !webSocketFactory) {
    await sleepWithAbort(200, turn.signal);
  }

  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    if (turn.signal?.aborted) {
      throw new GatewayError("Request aborted by client.", 499, "client_aborted");
    }

    const outpostId = crypto.randomUUID();
    const threadId = taskLaneAnchorId ? `scheduled-${taskLaneAnchorId}--${crypto.randomUUID()}` : crypto.randomUUID();
    const workingSessionId = crypto.randomUUID();
    const deviceName = deriveOutpostDeviceName(threadId);
    const registry = new NativeOutpostToolRegistry(turn.tools, deviceName);
    const fingerprint = registry.fingerprint();

    warmPool?.trackActiveWsStart(slotId);
    let activeWsTracked = true;
    const releaseActiveWs = () => {
      if (activeWsTracked) {
        activeWsTracked = false;
        warmPool?.trackActiveWsEnd(slotId);
      }
    };

    let ws: WebSocket | null = null;
    let outpostRegistered = false;
    let session: NativeOutpostSession | null = null;

    try {
      const { dialed, connectedIdentity, remainingFrames } = await dialAndHandshakeNativeWs({
        apiKey,
        outpostId,
        workingSessionId,
        slotId,
        isIncognito,
        proxyUrl,
        signal: turn.signal,
        sessionPool,
        warmPool,
        webSocketFactory,
        onRecoveryEvent,
      });
      ws = dialed.ws;

      const mergedIdentity = connectedIdentity
        ? { ...(upstreamAccountIdentity ?? {}), ...connectedIdentity }
        : upstreamAccountIdentity;
      if (connectedIdentity) {
        cacheOAuthUserIdentity(oauthCred.clientId, connectedIdentity);
        onConnectedIdentity?.(connectedIdentity);
      }

      await putOutpostFn(
        oauthCred,
        { outpostId, name: deviceName, capabilities: [registry.buildCapabilityPayload()], status: "ONLINE" },
        proxyUrl,
        turn.signal,
      );
      outpostRegistered = true;

      // Optional native structured history import via `store/sessions` (main chat threads only)
      let historyImported = false;
      if (priorTurns.length > 0 && !taskLaneAnchorId) {
        const events = buildQuickHistoryEvents(priorTurns, threadId, deviceName);
        if (events?.length) {
          try {
            await importHistoryFn(
              oauthCred,
              { threadId, outpostId, workingSessionId, events, incognito: isIncognito },
              proxyUrl,
              turn.signal,
            );
            historyImported = true;
          } catch {
            historyImported = false;
          }
        }
      }

      const routingPrompt = registry.buildRoutingPrompt(outpostId, turn.toolChoice).trim();
      let safeSystemPrompt = effectiveCustomPrompt?.trim() || "";
      if (safeSystemPrompt) {
        const sysBudget = Math.max(0, MAX_INLINE_CUSTOM_PROMPT_BYTES - jsonStringUtf8Bytes(routingPrompt) - 16);
        if (jsonStringUtf8Bytes(safeSystemPrompt) > sysBudget) {
          safeSystemPrompt =
            sysBudget >= 256 ? compactOverflowingSystemPromptForCustomSlot(safeSystemPrompt, sysBudget) : "";
        }
      }
      const combinedCustomPrompt = [safeSystemPrompt, routingPrompt].filter(Boolean).join("\n\n") || null;

      let turnAttachments: QuickAttachment[] = attachments;
      let imageFallbackNotes: string[] = [];
      if (turnAttachments.length === 0 && (turn.images?.length ?? 0) > 0) {
        const uploadedImgs = await uploadNativeTurnImages({
          images: turn.images,
          oauthCred,
          threadId,
          proxyUrl,
          signal: turn.signal,
          uploadTimeoutMs,
          attachmentDlpDeadlineMs,
          uploadFn: uploadAttachmentFn,
        });
        if (uploadedImgs.attachments.length > 0) turnAttachments = uploadedImgs.attachments;
        imageFallbackNotes = uploadedImgs.fallbackNotes;
      }

      const baseUserText = historyImported
        ? endsWithToolResult
          ? turn.trailingUserText?.trim() || "Continue based on the tool results above."
          : latestUserText || turn.incrementalUserText?.trim() || turn.trailingUserText?.trim() || "Continue."
        : fallbackPromptText?.trim() || turn.fullTranscriptText;
      const userText = imageFallbackNotes.length > 0 ? `${baseUserText}\n${imageFallbackNotes.join("\n")}` : baseUserText;

      const userMessageFrame = buildOutboundChatFrame({
        chunkText: userText,
        msgId: crypto.randomUUID(),
        isFinal: true,
        isInternalRephraseCall: false,
        webSearchEnabled,
        turn,
        agentMode: selection.agentMode,
        canonicalModel: selection.model,
        thinkingEffort: selection.thinkingEffort,
        explicitThinkingEffort: selection.explicitThinkingEffort,
        chatAgentId,
        effectiveCustomPrompt: combinedCustomPrompt,
        attachments: turnAttachments,
        surfaceType: dialed.surfaceType,
        outpostId,
        appVersion: dialed.appVersion,
        surfaceName: dialed.surfaceName,
        threadId,
        isIncognito,
        preloadSkills: NATIVE_PRELOAD_SKILLS,
        taskId: taskLaneAnchorId,
        forceDirectChatFalse: true,
      });

      session = {
        key: `${turn.scope || "default"}|${turn.conversationKey || threadId}|${outpostId}`,
        scope: turn.scope || "default",
        conversationKey: turn.conversationKey || "",
        slotId,
        apiKey,
        proxyUrl,
        ws,
        encodeFrame: dialed.encodeFrame,
        decodeFrame: dialed.decodeFrame,
        outpostId,
        threadId,
        workingSessionId,
        deviceName,
        registeredFingerprint: fingerprint,
        pendingToolCallIds: [],
        lastPrefixHash: turn.currentInputPrefixHash,
        allowTaskStreamScope,
        isIncognito,
        expiresAt: Date.now() + 15 * 60 * 1000,
        lastUsedAt: Date.now(),
        busy: true,
        dead: false,
      };

      const preloadStartedAtMs = Date.now();
      ws.send(dialed.encodeFrame(userMessageFrame));
      onDispatched?.();

      yield* runNativeStreamLoop({
        session,
        registry,
        turn,
        selection,
        execMode,
        preloadWatcherEnabled: true,
        preloadStartedAtMs,
        onPreloadComplete,
        initialBufferedFrames: remainingFrames,
        attachments: turnAttachments,
        isIncognito,
        allowCloudSandboxTools,
        redactUpstreamAccountPii,
        upstreamAccountIdentity: mergedIdentity,
        onConnectedIdentity,
        oauthClientId: oauthCred.clientId,
        showRoutedModelInThinking,
        observedModelHint,
        onResolvedModel,
        onRecoveryEvent,
        singleToolOnly,
        webSearchEnabled,
        runMaxTimeoutMs,
        runIdleTimeoutMs,
        toolStepSettleMs,
        sessionPool,
        usageTracker,
      });

      releaseActiveWs();
      return;
    } catch (err) {
      releaseActiveWs();
      if (session && !session.dead) {
        sessionPool.retireSession(session, isIncognito);
      } else {
        if (ws) {
          ws.on("error", noopWsErrorListener);
          try { ws.close(); } catch {}
        }
        if (outpostRegistered) {
          void unregisterOutpostFn(oauthCred, outpostId, proxyUrl).catch(() => {});
        }
      }
      if (err instanceof PreloadSkillRetrySignal) {
        onRecoveryEvent?.("skill_preload_retry");
        if (attempt + 1 < totalAttempts) continue;
        throw new GatewayError("AWS Quick failed to preload native client_tools skill after retries.", 502, "skill_preload_failed");
      }
      throw err;
    }
  }

  throw new GatewayError("AWS Quick failed to preload native client_tools skill after retries.", 502, "skill_preload_failed");
}
