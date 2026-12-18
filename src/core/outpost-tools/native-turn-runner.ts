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
import {
  uploadOAuthBinaryAttachment,
  uploadOAuthTextAttachment,
  type QuickFileAttachment,
} from "../../aws-quick/oauth-attachments.js";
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
  buildOutOfBandContextPrompt,
  jsonStringUtf8Bytes,
  mapAttachmentUploadError,
  MAX_INLINE_CUSTOM_PROMPT_BYTES,
  MAX_INLINE_FILES,
  MAX_INLINE_TEXT_FILE_BYTES,
  MAX_WS_PAYLOAD_UTF8_BYTES,
  resolveNormalizedFiles,
  tryDecodeSmallInlineTextFile,
  WS_FRAME_ENVELOPE_MARGIN_BYTES,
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
  noopWsErrorListener,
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

export type NativeRecoveryEventTag = TurnRecoveryEventTag;

export interface NativeOutpostApiOverrides {
  putOutpost?: typeof putOutpost;
  unregisterOutpost?: typeof unregisterOutpost;
  importNativeSessionHistory?: typeof importNativeSessionHistory;
  uploadOAuthBinaryAttachment?: typeof uploadOAuthBinaryAttachment;
  uploadOAuthTextAttachment?: typeof uploadOAuthTextAttachment;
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
  onOobArchiveUsed?: () => void;
  onWarmFallbackToCold?: () => void;
  forceColdReplay?: boolean;
  forceOobArchive?: boolean;
  isHijackRetry?: boolean;
  suppressRoutedHeader?: boolean;
  prependThinkingRetrySeparator?: boolean;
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
    if (last.blocks.some((b) => b.type !== "tool_result")) {
      const strippedLast: StructuredHistoryTurn = {
        role: "user",
        blocks: last.blocks.filter((b) => b.type === "tool_result"),
      };
      return {
        priorTurns: [...structuredHistory.slice(0, -1), strippedLast],
        endsWithToolResult: true,
      };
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
    onOobArchiveUsed,
    onWarmFallbackToCold,
    forceColdReplay = false,
    forceOobArchive = false,
    isHijackRetry = false,
    suppressRoutedHeader = false,
    prependThinkingRetrySeparator = false,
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
  const uploadTextAttachmentFn: typeof uploadOAuthTextAttachment =
    outpostApiOverrides?.uploadOAuthTextAttachment ??
    (outpostApiOverrides?.uploadOAuthBinaryAttachment
      ? (credArg, tidArg, fnameArg, textArg, proxyArg, sigArg, optsArg) =>
          uploadAttachmentFn(
            credArg,
            tidArg,
            fnameArg,
            Buffer.from(textArg, "utf8"),
            "text/plain",
            proxyArg,
            sigArg,
            optsArg,
          )
      : uploadOAuthTextAttachment);

  const forcedToolName =
    typeof turn.toolChoice === "object" && turn.toolChoice.type === "tool"
      ? turn.toolChoice.name
      : undefined;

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
    const hasIncrementalFiles = (turn.incrementalFiles?.length ?? 0) > 0;
    if (borrowed && (forceColdReplay || hasForcedResumeToolChoice || hasIncrementalFiles)) {
      // Never inject synthetic tool_choice directives inside untrusted `tool_result` frames
      // (models treat instructions inside tool_result as indirect prompt injection), honor
      // explicit `forceColdReplay`, and fall through to Path 2 when newly attached documents/PDFs
      // (`incrementalFiles`) must be uploaded/inlined.
      sessionPool.retireSession(borrowed, isIncognito);
    } else if (borrowed) {
      const registry = new NativeOutpostToolRegistry(turn.tools, borrowed.deviceName, forcedToolName);
      const nextFingerprint = registry.fingerprint();
      const priorAttachments: QuickAttachment[] = borrowed.knownAttachments
        ? [...borrowed.knownAttachments]
        : [];
      const newlyUploadedAttachments: QuickAttachment[] = [...attachments];
      let sentToolResults = 0;
      let path1ReadyToStream = false;
      const path1PreStreamFrames: Buffer[] = [];
      let path1PreStreamErr = null as Error | null;
      let path1PreStreamClosed = false;
      const onPath1PreStreamMessage = (data: WebSocket.RawData) => {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        path1PreStreamFrames.push(buf);
      };
      const onPath1PreStreamError = (err: Error) => {
        path1PreStreamErr = err;
      };
      const onPath1PreStreamClose = () => {
        path1PreStreamClosed = true;
      };
      const detachPath1PreStream = () => {
        borrowed.ws.off("message", onPath1PreStreamMessage);
        borrowed.ws.off("error", onPath1PreStreamError);
        borrowed.ws.off("close", onPath1PreStreamClose);
      };
      if (!borrowed.ws.listeners("error").includes(noopWsErrorListener)) {
        borrowed.ws.on("error", noopWsErrorListener);
      }
      borrowed.ws.on("message", onPath1PreStreamMessage);
      borrowed.ws.on("error", onPath1PreStreamError);
      borrowed.ws.on("close", onPath1PreStreamClose);

      try {
        if (path1PreStreamErr || path1PreStreamClosed || borrowed.ws.readyState !== WebSocket.OPEN) {
          throw new GatewayError("Parked native outpost WebSocket closed before sending tool_result.", 502, "upstream_error");
        }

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

        let trailingImgAttachments: QuickFileAttachment[] = [];
        if (turn.trailingImages?.length) {
          const trailingUploaded = await uploadNativeTurnImages({
            images: turn.trailingImages,
            oauthCred,
            threadId: borrowed.threadId,
            proxyUrl,
            signal: turn.signal,
            uploadTimeoutMs,
            attachmentDlpDeadlineMs,
            uploadFn: uploadAttachmentFn,
            filenamePrefix: "trailing_user_img",
            strict: true,
          });
          trailingImgAttachments = trailingUploaded.attachments;
          if (trailingImgAttachments.length > 0) {
            newlyUploadedAttachments.push(...trailingImgAttachments);
          }
        }

        const results = turn.trailingToolResults;
        const trailingUserNote = turn.trailingUserText?.trim();
        const preparedFrames: Array<{ type: "tool_result"; payload: ToolResultFramePayload }> = [];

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
            if (uploadedAttachments.length > 0) newlyUploadedAttachments.push(...uploadedAttachments);
            if (imgRes.fallbackNotes.length > 0) {
              content = content ? `${content}\n${imgRes.fallbackNotes.join("\n")}` : imgRes.fallbackNotes.join("\n");
            }
          }

          if (idx === results.length - 1) {
            if (trailingImgAttachments.length > 0) {
              uploadedAttachments = [...uploadedAttachments, ...trailingImgAttachments];
            }
            if (trailingUserNote) {
              content = content
                ? `${content}\n\n[client user update]\n${trailingUserNote}`
                : `[client user update]\n${trailingUserNote}`;
            }
          }

          preparedFrames.push(
            fitToolResultFrame({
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
            }),
          );
        }

        if (path1PreStreamErr || path1PreStreamClosed || borrowed.ws.readyState !== WebSocket.OPEN) {
          throw new GatewayError("Parked native outpost WebSocket closed before sending tool_result.", 502, "upstream_error");
        }

        onExecMode?.("parked_tool_resume");
        for (const fitted of preparedFrames) {
          if (path1PreStreamErr || path1PreStreamClosed || borrowed.ws.readyState !== WebSocket.OPEN) {
            throw new GatewayError("Parked native outpost WebSocket closed while sending tool_result.", 502, "upstream_error");
          }
          borrowed.ws.send(borrowed.encodeFrame(fitted as unknown as Record<string, unknown>));
          sentToolResults += 1;
        }
        borrowed.pendingToolCallIds = [];
        borrowed.knownAttachments = [...priorAttachments, ...newlyUploadedAttachments];
        onDispatched?.();
        detachPath1PreStream();
        path1ReadyToStream = true;
      } catch (err) {
        detachPath1PreStream();
        sessionPool.retireSession(borrowed, isIncognito);
        const isClient4xx = err instanceof GatewayError && err.status >= 400 && err.status < 500;
        if (sentToolResults === 0 && !turn.signal?.aborted && !isClient4xx) {
          onWarmFallbackToCold?.();
          onRecoveryEvent?.("single_slot_transient_retry");
          path1ReadyToStream = false;
        } else {
          throw err;
        }
      }

      if (path1ReadyToStream) {
        warmPool?.trackActiveWsStart(slotId);
        let path1ActiveTracked = true;
        const releasePath1Active = () => {
          if (path1ActiveTracked) {
            path1ActiveTracked = false;
            warmPool?.trackActiveWsEnd(slotId);
          }
        };
        try {
          yield* runNativeStreamLoop({
            session: borrowed,
            registry,
            turn,
            selection,
            execMode: "parked_tool_resume",
            preloadWatcherEnabled: false,
            initialBufferedFrames: path1PreStreamFrames,
            attachments: borrowed.knownAttachments ?? [],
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
            isHijackRetry,
            suppressRoutedHeader,
            prependThinkingRetrySeparator,
            singleToolOnly,
            webSearchEnabled,
            runMaxTimeoutMs,
            runIdleTimeoutMs,
            toolStepSettleMs,
            sessionPool,
            usageTracker,
          });
          return;
        } finally {
          releasePath1Active();
          if (borrowed.busy && !borrowed.dead) {
            sessionPool.retireSession(borrowed, isIncognito);
          }
        }
      }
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

  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    if (turn.signal?.aborted) {
      throw new GatewayError("Request aborted by client.", 499, "client_aborted");
    }

    // AWS Quick enforces 2 concurrent in-flight runs/account; free an idle parked slot before dialing if full.
    const evictedForRunCap = sessionPool.ensureRunCapacityForSlot(slotId);
    if (evictedForRunCap > 0 && !webSocketFactory) {
      await sleepWithAbort(200, turn.signal);
    }

    const outpostId = crypto.randomUUID();
    let threadId = taskLaneAnchorId ? `scheduled-${taskLaneAnchorId}--${crypto.randomUUID()}` : crypto.randomUUID();
    let workingSessionId = crypto.randomUUID();
    const deviceName = deriveOutpostDeviceName(threadId);
    const registry = new NativeOutpostToolRegistry(turn.tools, deviceName, forcedToolName);
    const fingerprint = registry.fingerprint();
    const startGen = sessionPool.getGeneration(slotId);

    warmPool?.trackActiveWsStart(slotId);
    let activeWsTracked = true;
    const releaseActiveWs = () => {
      if (activeWsTracked) {
        activeWsTracked = false;
        warmPool?.trackActiveWsEnd(slotId);
      }
    };

    let ws: WebSocket | null = null;
    let detachPreStreamMessage: (() => void) | null = null;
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

      const preStreamBufferedFrames: Buffer[] = [...remainingFrames];
      let preStreamErr = null as Error | null;
      let preStreamClosed = false;
      const onPreStreamMessage = (data: WebSocket.RawData) => {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        preStreamBufferedFrames.push(buf);
      };
      const onPreStreamError = (err: Error) => {
        preStreamErr = err;
      };
      const onPreStreamClose = () => {
        preStreamClosed = true;
      };
      if (!ws.listeners("error").includes(noopWsErrorListener)) {
        ws.on("error", noopWsErrorListener);
      }
      ws.on("message", onPreStreamMessage);
      ws.on("error", onPreStreamError);
      ws.on("close", onPreStreamClose);
      detachPreStreamMessage = () => {
        if (ws) {
          ws.off("message", onPreStreamMessage);
          ws.off("error", onPreStreamError);
          ws.off("close", onPreStreamClose);
        }
        detachPreStreamMessage = null;
      };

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

      sessionPool.ensureRunCapacityForSlot(slotId);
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
        knownAttachments: [],
        lastPrefixHash: turn.currentInputPrefixHash,
        allowTaskStreamScope,
        isIncognito,
        expiresAt: Date.now() + 15 * 60 * 1000,
        lastUsedAt: Date.now(),
        busy: true,
        dead: sessionPool.isGenerationStale(slotId, startGen),
      };
      sessionPool.registerBusy(session);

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
          } catch (importErr) {
            if (turn.signal?.aborted) {
              throw importErr;
            }
            historyImported = false;
            threadId = crypto.randomUUID();
            workingSessionId = crypto.randomUUID();
            session.threadId = threadId;
            session.workingSessionId = workingSessionId;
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

      let turnAttachments: QuickAttachment[] = [...attachments];
      const inlinedDocTexts: string[] = [];
      const uploadedFileNames: string[] = [];

      // 1) Process `turn.files` (inline <=32KB UTF-8 text files; upload binary PDFs/DOCX/large files)
      const rawFiles = turn.files ?? [];
      if (rawFiles.length > 0) {
        const slicedFiles = rawFiles.length > MAX_INLINE_FILES ? rawFiles.slice(-MAX_INLINE_FILES) : rawFiles;
        const filesToUpload: typeof slicedFiles = [];
        for (const sf of slicedFiles) {
          if (sf.data && !sf.url) {
            const approxBytes = Math.floor((sf.data.length * 3) / 4);
            if (approxBytes <= MAX_INLINE_TEXT_FILE_BYTES + 4) {
              const inlineDoc = tryDecodeSmallInlineTextFile(
                sf.filename,
                sf.mimeType,
                Buffer.from(sf.data, "base64"),
              );
              if (inlineDoc !== null) {
                inlinedDocTexts.push(inlineDoc);
                continue;
              }
            }
          }
          filesToUpload.push(sf);
        }
        if (filesToUpload.length > 0) {
          try {
            const resolvedFiles = await resolveNormalizedFiles(filesToUpload, turn.signal);
            for (const rf of resolvedFiles) {
              const uploaded = await uploadAttachmentFn(
                oauthCred,
                threadId,
                rf.filename,
                rf.buf,
                rf.mimeType,
                proxyUrl,
                turn.signal,
                {
                  ...(uploadTimeoutMs !== undefined ? { uploadTimeoutMs } : {}),
                  ...(attachmentDlpDeadlineMs !== undefined ? { dlpDeadlineMs: attachmentDlpDeadlineMs } : {}),
                },
              );
              turnAttachments.push(uploaded);
              uploadedFileNames.push(uploaded.name);
            }
          } catch (fileErr) {
            throw mapAttachmentUploadError(fileErr, "Failed to upload attached file(s) to AWS Quick", turn.signal);
          }
        }
      }

      // 2) Process `turn.images` (resolve remote URLs + transcode WebP/GIF/high-res via sharp before upload)
      if (!attachments.some((a) => a.type === "image") && (turn.images?.length ?? 0) > 0) {
        const uploadedImgs = await uploadNativeTurnImages({
          images: turn.images,
          oauthCred,
          threadId,
          proxyUrl,
          signal: turn.signal,
          uploadTimeoutMs,
          attachmentDlpDeadlineMs,
          uploadFn: uploadAttachmentFn,
          filenamePrefix: "user_image",
          strict: true,
        });
        if (uploadedImgs.attachments.length > 0) {
          turnAttachments.push(...uploadedImgs.attachments);
        }
      }

      const fileBanner =
        uploadedFileNames.length > 0
          ? `[Attached file(s) included with this message: ${uploadedFileNames.map((n) => `\`${n}\``).join(", ")} (attached directly to this turn, not a path on the user's local machine). Read the attached file(s) directly to answer the user's request.]`
          : "";
      const rawBaseUserText = historyImported
        ? endsWithToolResult
          ? turn.trailingUserText?.trim() || "Continue based on the tool results above."
          : latestUserText || turn.incrementalUserText?.trim() || turn.trailingUserText?.trim() || "Continue."
        : fallbackPromptText?.trim() || turn.fullTranscriptText;
      const baseUserText =
        !historyImported && rawBaseUserText && /<\/?tool_call>/i.test(rawBaseUserText)
          ? rawBaseUserText
              .replace(/<tool_call>/gi, "[PRIOR_TOOL_CALL]")
              .replace(/<\/tool_call>/gi, "[/PRIOR_TOOL_CALL]")
          : rawBaseUserText;
      let userText =
        [fileBanner, ...inlinedDocTexts, baseUserText].filter(Boolean).join("\n\n") ||
        (turnAttachments.length > 0 ? "Please analyze the attached file(s)/image(s)." : "Continue.");

      // 3) Enforce 64 KiB WS `user_message` frame ceiling via OOB `.txt` context attachment offload.
      // AWS Quick ignores `payload.custom_prompt` on `scheduled-*` (`task_stream`) threads, so reserve
      // room to inline `<caller_context>` directly in the WS frame when `taskLaneAnchorId` is active.
      const inlineCallerContextForTaskLane = Boolean(taskLaneAnchorId && combinedCustomPrompt);
      const safeSingleFrameTotal = Math.max(4_096, MAX_WS_PAYLOAD_UTF8_BYTES - WS_FRAME_ENVELOPE_MARGIN_BYTES);
      const customPromptBytes = inlineCallerContextForTaskLane
        ? jsonStringUtf8Bytes(combinedCustomPrompt!) + 48
        : jsonStringUtf8Bytes(combinedCustomPrompt || "");
      const preOobAttBytes = turnAttachments.length > 0 ? Buffer.byteLength(JSON.stringify(turnAttachments), "utf8") : 0;
      const userTextBytes = jsonStringUtf8Bytes(userText);
      const needsOobOffload =
        userTextBytes + customPromptBytes + preOobAttBytes > safeSingleFrameTotal ||
        (Boolean(forceOobArchive) && userTextBytes > 4_096);

      if (needsOobOffload) {
        const oobFileName = `conversation_context_${threadId.slice(0, 8)}.txt`;
        let oobAttachment: QuickFileAttachment;
        try {
          oobAttachment = await uploadTextAttachmentFn(
            oauthCred,
            threadId,
            oobFileName,
            userText,
            proxyUrl,
            turn.signal,
            {
              ...(uploadTimeoutMs !== undefined ? { uploadTimeoutMs } : {}),
              ...(attachmentDlpDeadlineMs !== undefined ? { dlpDeadlineMs: attachmentDlpDeadlineMs } : {}),
            },
          );
        } catch (oobErr) {
          throw mapAttachmentUploadError(oobErr, "Failed to upload oversized context attachment to AWS Quick", turn.signal);
        }
        const effectiveOobFileName = oobAttachment.name || oobFileName;
        const oobCloudPath = oobAttachment.path || `workspace/attached_files/${effectiveOobFileName}`;
        const nativeOobAttachmentNote = `\n\n[Cloud attachment note: \`${effectiveOobFileName}\` is attached directly to this cloud turn at \`${oobCloudPath}\` (NOT a file on the user's local machine) — read it via Quick's built-in \`file_read\` at \`${oobCloudPath}\`, never via client tools.]`;
        const nativeOobNoteBytes = jsonStringUtf8Bytes(nativeOobAttachmentNote);
        turnAttachments = [...turnAttachments, oobAttachment];
        const postOobAttBytes = Buffer.byteLength(JSON.stringify(turnAttachments), "utf8");
        const maxPromptRoom = Math.max(
          512,
          safeSingleFrameTotal - customPromptBytes - postOobAttBytes - nativeOobNoteBytes - 128,
        );
        const openingHint = turn.incrementalUserText?.trim() || turn.trailingUserText?.trim() || undefined;
        const fitOobWrapper = (hint: string | undefined): { lo: number; text: string } => {
          let lo = 0;
          let hi = forceOobArchive ? Math.min(1_500, userText.length) : Math.min(16_000, userText.length);
          let best = buildOutOfBandContextPrompt(userText, effectiveOobFileName, 0, historyImported, hint, false);
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            const candidate = buildOutOfBandContextPrompt(userText, effectiveOobFileName, mid, historyImported, hint, false);
            if (jsonStringUtf8Bytes(candidate) <= maxPromptRoom) {
              lo = mid;
              best = candidate;
            } else {
              hi = mid - 1;
            }
          }
          return { lo, text: best };
        };
        let fitted = fitOobWrapper(openingHint);
        if (fitted.lo === 0 && openingHint) {
          fitted = fitOobWrapper(undefined);
        }
        userText = `${fitted.text}${nativeOobAttachmentNote}`;
        onOobArchiveUsed?.();
      }

      let outboundCustomPrompt = combinedCustomPrompt;
      if (inlineCallerContextForTaskLane && combinedCustomPrompt) {
        userText = `<caller_context>\n${combinedCustomPrompt}\n</caller_context>\n\n${userText}`;
        outboundCustomPrompt = null;
      }

      session.knownAttachments = [...turnAttachments];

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
        effectiveCustomPrompt: outboundCustomPrompt,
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

      if (preStreamErr || preStreamClosed || ws.readyState !== WebSocket.OPEN) {
        throw new GatewayError(
          preStreamErr
            ? `AWS Quick native WebSocket error before sending user_message: ${preStreamErr.message}`
            : "AWS Quick native WebSocket closed before sending user_message.",
          502,
          "upstream_error",
        );
      }
      const preloadStartedAtMs = Date.now();
      ws.send(dialed.encodeFrame(userMessageFrame));
      onDispatched?.();
      detachPreStreamMessage?.();

      yield* runNativeStreamLoop({
        session,
        registry,
        turn,
        selection,
        execMode,
        preloadWatcherEnabled: true,
        preloadStartedAtMs,
        onPreloadComplete,
        initialBufferedFrames: preStreamBufferedFrames,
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
        isHijackRetry,
        suppressRoutedHeader,
        prependThinkingRetrySeparator,
        singleToolOnly,
        webSearchEnabled,
        runMaxTimeoutMs,
        runIdleTimeoutMs,
        toolStepSettleMs,
        sessionPool,
        usageTracker,
      });

      return;
    } catch (err) {
      if (session) {
        sessionPool.retireSession(session, session.dead ? true : isIncognito);
      } else {
        if (ws) {
          if (!ws.listeners("error").includes(noopWsErrorListener)) {
            ws.on("error", noopWsErrorListener);
          }
          try { ws.close(); } catch {}
        }
        if (outpostRegistered) {
          outpostRegistered = false;
          void unregisterOutpostFn(oauthCred, outpostId, proxyUrl).catch(() => {});
        }
      }
      if (err instanceof PreloadSkillRetrySignal) {
        onRecoveryEvent?.("skill_preload_retry");
        if (attempt + 1 < totalAttempts) continue;
        throw new GatewayError("AWS Quick failed to preload native client_tools skill after retries.", 502, "skill_preload_failed");
      }
      throw err;
    } finally {
      detachPreStreamMessage?.();
      releaseActiveWs();
      if (session) {
        if (session.busy) {
          sessionPool.retireSession(session, session.dead ? true : isIncognito);
        }
      } else {
        if (ws) {
          if (!ws.listeners("error").includes(noopWsErrorListener)) {
            ws.on("error", noopWsErrorListener);
          }
          try { ws.close(); } catch {}
        }
        if (outpostRegistered) {
          outpostRegistered = false;
          void unregisterOutpostFn(oauthCred, outpostId, proxyUrl).catch(() => {});
        }
      }
    }
  }

  throw new GatewayError("AWS Quick failed to preload native client_tools skill after retries.", 502, "skill_preload_failed");
}
