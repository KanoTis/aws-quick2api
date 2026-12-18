/**
 * Native Outpost WebSocket Dialer, Handshake, Tool-Result Framing & Image Upload Helpers.
 *
 * Reuses `dialQuickWebSocket` (`ws-transport.ts`), `sendSessionConnectHandshake` (`engine-helpers.ts`),
 * and `sliceUtf8ByBytes` (`media-utils.ts`) so zero transport/framing logic is duplicated.
 */

import type WebSocket from "ws";
import {
  ChunkedFrameAssembler,
  decodeCloudOutputFrame,
  drainEventStream,
  type DecodedGatewayFrame,
  type EventStreamMessage,
} from "../../aws-quick/event-stream-cbor.js";
import {
  uploadOAuthBinaryAttachment,
  type QuickFileAttachment,
} from "../../aws-quick/oauth-attachments.js";
import { sleepWithAbort, type OAuthCredential } from "../../aws-quick/oauth-token-store.js";
import {
  dialQuickWebSocket,
  type DialedQuickWs,
  type QuickWebSocketFactory,
} from "../../aws-quick/ws-transport.js";
import type { TurnRecoveryEventTag } from "../../services/request-logger.js";
import {
  extractConnectedUserIdentity,
  sendSessionConnectHandshake,
} from "../engine/engine-helpers.js";
import {
  appendWsRecvBuf,
  clampSurrogateEnd,
  extForImageMime,
  mapAttachmentUploadError,
  MAX_INLINE_IMAGES,
  prepareHighResImageForOutOfBand,
  resolveRawImagePayloads,
  sliceUtf8ByBytes,
} from "../media-utils.js";
import type { UpstreamAccountIdentity } from "../stream/account-pii-redactor.js";
import {
  buildEventStreamDecodeError,
  buildUpstreamFrameError,
  buildWsCloseError,
} from "../stream/stream-error-classifier.js";
import { GatewayError, type NormalizedImage } from "../types.js";
import type { WarmSessionPool } from "../warm-session-pool.js";
import type { NativeOutpostSessionPool } from "./outpost-session-pool.js";

const EMPTY_BUF = Buffer.alloc(0);
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
export const noopWsErrorListener = () => {};

function safeCloseHandshakeWs(ws: WebSocket): void {
  if (!ws.listeners("error").includes(noopWsErrorListener)) {
    ws.on("error", noopWsErrorListener);
  }
  try {
    ws.close();
  } catch {}
}

/** Maximum UTF-8 byte budget for a single outbound `tool_result` frame (1 MiB ceiling with margin). */
export const MAX_TOOL_RESULT_FRAME_BYTES = 1_048_576;
const TOOL_RESULT_FRAME_OVERHEAD_MARGIN = 4_096;
const TOOL_RESULT_TRUNCATION_SUFFIX = "\n...[truncated to fit 1 MiB frame limit]";

export interface ToolResultFramePayload {
  tool_call_id: string;
  result: {
    content: Array<{ type: "text"; text: string }>;
    isError: boolean;
    attachments?: QuickFileAttachment[];
  };
  error: null;
}

function isWsConnLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /too.?many.?active.?connections|maximum.?allowed|connection.?limit|limitexceededexception/i.test(msg);
}

/**
 * Ensures an outbound `tool_result` frame fits safely within AWS Quick's 1 MiB WebSocket
 * frame ceiling by truncating `payload.result.content[0].text` on valid UTF-8 / UTF-16 boundaries.
 */
export function fitToolResultFrame(
  frame: { type: "tool_result"; payload: ToolResultFramePayload },
  maxBytes = MAX_TOOL_RESULT_FRAME_BYTES,
): { type: "tool_result"; payload: ToolResultFramePayload } {
  if (Buffer.byteLength(JSON.stringify(frame), "utf8") <= maxBytes) return frame;

  const firstText = frame.payload.result.content[0]?.text ?? "";
  const suffixBytes = Buffer.byteLength(TOOL_RESULT_TRUNCATION_SUFFIX, "utf8");
  const emptyFrameBytes = Buffer.byteLength(
    JSON.stringify({
      type: "tool_result",
      payload: {
        ...frame.payload,
        result: { ...frame.payload.result, content: [{ type: "text", text: "" }] },
      },
    }),
    "utf8",
  );
  const budget = Math.max(0, maxBytes - emptyFrameBytes - suffixBytes - TOOL_RESULT_FRAME_OVERHEAD_MARGIN);
  let text = sliceUtf8ByBytes(firstText, budget).head;
  const wrap = (val: string): { type: "tool_result"; payload: ToolResultFramePayload } => ({
    type: "tool_result",
    payload: {
      ...frame.payload,
      result: {
        ...frame.payload.result,
        content: [{ type: "text", text: val + TOOL_RESULT_TRUNCATION_SUFFIX }],
      },
    },
  });

  let candidate = wrap(text);
  while (Buffer.byteLength(JSON.stringify(candidate), "utf8") > maxBytes && text.length > 0) {
    text = text.slice(0, clampSurrogateEnd(text, Math.floor(text.length * 0.8)));
    candidate = wrap(text);
  }
  return candidate;
}

/**
 * Dials a per-session OAuth WebSocket bound to `outpostId` via the unified `dialQuickWebSocket`
 * transport (inheriting 401 refresh, proxy agent, headers, and early-frame buffering) with
 * automatic 1x conn-limit eviction retry, then completes `session_connect` -> `connected`.
 */
export async function dialAndHandshakeNativeWs(params: {
  apiKey: string;
  outpostId: string;
  workingSessionId: string;
  slotId: string;
  isIncognito: boolean;
  proxyUrl?: string;
  signal?: AbortSignal;
  sessionPool: NativeOutpostSessionPool;
  warmPool?: WarmSessionPool;
  webSocketFactory?: QuickWebSocketFactory;
  onRecoveryEvent?: (tag: TurnRecoveryEventTag) => void;
}): Promise<{
  dialed: DialedQuickWs;
  connectedIdentity?: UpstreamAccountIdentity;
  remainingFrames: Buffer[];
}> {
  const {
    apiKey,
    outpostId,
    workingSessionId,
    slotId,
    isIncognito,
    proxyUrl,
    signal,
    sessionPool,
    warmPool,
    webSocketFactory,
    onRecoveryEvent,
  } = params;

  let retriedConnLimit = false;
  let dialed: DialedQuickWs;
  while (true) {
    try {
      dialed = await dialQuickWebSocket({
        apiKey,
        workingSessionId,
        overrideOutpostId: outpostId,
        proxyUrl,
        webSocketFactory,
        onOAuthRefreshRetry: () => onRecoveryEvent?.("oauth_refresh_retry"),
        signal,
      });
      break;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (isWsConnLimitError(err) && !retriedConnLimit) {
        retriedConnLimit = true;
        const freedNative = sessionPool.evictOldestIdleForSlot(slotId);
        const freedWarm = warmPool ? warmPool.evictParkedWsForSlot(slotId, 1) > 0 : false;
        if (freedNative || freedWarm) {
          onRecoveryEvent?.("conn_limit_retry");
          await sleepWithAbort(150, signal);
          continue;
        }
      }
      throw err;
    }
  }

  try {
    const earlyFrames = dialed.consumeEarlyFrames?.() ?? [];
    sendSessionConnectHandshake(dialed, isIncognito);
    const { connectedIdentity, remainingFrames } = await awaitNativeConnectedFrame({
      ws: dialed.ws,
      earlyFrames,
      signal,
    });
    return { dialed, connectedIdentity, remainingFrames };
  } catch (err) {
    safeCloseHandshakeWs(dialed.ws);
    throw err;
  }
}

export function awaitNativeConnectedFrame(params: {
  ws: WebSocket;
  earlyFrames: Buffer[];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ connectedIdentity?: UpstreamAccountIdentity; remainingFrames: Buffer[] }> {
  const { ws, earlyFrames, signal, timeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS } = params;
  return new Promise((resolve, reject) => {
    let settled = false;
    let recvBuf = EMPTY_BUF;
    const chunked = new ChunkedFrameAssembler();
    const trailingRaw: Buffer[] = [];

    const detachAll = (attachNoopBeforeDetachError: boolean) => {
      clearTimeout(timer);
      ws.off("message", onMessage);
      if (attachNoopBeforeDetachError && !ws.listeners("error").includes(noopWsErrorListener)) {
        ws.on("error", noopWsErrorListener);
      }
      ws.off("error", onError);
      ws.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
      chunked.clear();
    };

    const finishResolve = (val: { connectedIdentity?: UpstreamAccountIdentity; remainingFrames: Buffer[] }) => {
      if (settled) return;
      settled = true;
      detachAll(false);
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      detachAll(true);
      safeCloseHandshakeWs(ws);
      reject(err);
    };

    const timer = setTimeout(() => {
      finishReject(new GatewayError("Timed out waiting for AWS Quick native outpost connected handshake.", 504, "timeout_error"));
    }, timeoutMs);
    timer.unref?.();

    const onAbort = () => {
      finishReject(new GatewayError("Client disconnected during AWS Quick native outpost handshake.", 499, "client_aborted"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const onError = (err: Error) => finishReject(err);
    const onClose = (code: number, reason: Buffer) => finishReject(buildWsCloseError(code, reason));

    const processBuffer = (chunk: Buffer) => {
      if (settled) {
        trailingRaw.push(chunk);
        return;
      }
      try {
        recvBuf = appendWsRecvBuf(recvBuf, chunk);
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      // Slice one complete EventStream frame at a time so any coalesced frames following
      // `session_established` (such as `connected` carrying `userEmail`) remain intact in `recvBuf`!
      while (recvBuf.length >= 12) {
        const totalLen = recvBuf.readUInt32BE(0);
        const headersLen = recvBuf.readUInt32BE(4);
        if (totalLen < 16 || totalLen > 16 * 1024 * 1024 || headersLen > totalLen - 16) {
          finishReject(
            new Error(`Invalid EventStream frame dimensions (totalLen=${totalLen}, headersLen=${headersLen})`),
          );
          return;
        }
        if (recvBuf.length < totalLen) {
          break;
        }

        const singleFrame = recvBuf.subarray(0, totalLen);
        recvBuf = recvBuf.length === totalLen ? EMPTY_BUF : recvBuf.subarray(totalLen);

        let messages: EventStreamMessage[];
        try {
          messages = drainEventStream(singleFrame, 0).messages;
        } catch (err) {
          finishReject(err instanceof Error ? err : new Error(String(err)));
          return;
        }

        for (const msg of messages) {
          let decoded: DecodedGatewayFrame | null;
          try {
            decoded = decodeCloudOutputFrame(msg);
          } catch {
            continue;
          }
          if (!decoded) continue;
          if (decoded.type === "error") {
            finishReject(buildEventStreamDecodeError(decoded.code, decoded.message));
            return;
          }
          const ev = chunked.push(decoded.data);
          if (!ev) continue;
          const evType = String(ev.type || "").toLowerCase();
          const payload = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
          if (evType === "connected" || evType === "session_established") {
            const connectedIdentity = extractConnectedUserIdentity(payload);
            const leftover = recvBuf.length > 0 ? [Buffer.from(recvBuf), ...trailingRaw] : [...trailingRaw];
            finishResolve({ connectedIdentity, remainingFrames: leftover });
            return;
          }
          if (evType === "error") {
            finishReject(buildUpstreamFrameError({ evTypeRaw: String(ev.type || ""), evType, payload, agentMode: "smart" }));
            return;
          }
        }
      }
    };

    const onMessage = (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      processBuffer(buf);
    };

    ws.on("message", onMessage);
    ws.once("error", onError);
    ws.once("close", onClose);

    if (earlyFrames.length > 0) {
      const mergedEarly = earlyFrames.length === 1 ? earlyFrames[0]! : Buffer.concat(earlyFrames);
      processBuffer(mergedEarly);
    }
  });
}

/**
 * Uploads turn or `tool_result` images (inline base64, `data:` URIs, external `http(s)://` URLs,
 * and `image/webp` / `image/gif` transcoded cleanly via sharp to JPEG/PNG) to AWS Quick OAuth S3
 * attachment storage.
 *
 * When `strict === true` (user message / trailing user images), validation or upload failures throw
 * a mapped `GatewayError` so Path 1 -> Path 2 fallback or pool failover engages cleanly.
 * When `strict === false` (default, `tool_result` images), per-image errors degrade gracefully to
 * fallback notes so a single bad tool screenshot does not discard text tool output.
 */
export async function uploadNativeTurnImages(params: {
  images: readonly NormalizedImage[];
  oauthCred: OAuthCredential;
  threadId: string;
  proxyUrl?: string;
  signal?: AbortSignal;
  uploadTimeoutMs?: number;
  attachmentDlpDeadlineMs?: number;
  uploadFn: typeof uploadOAuthBinaryAttachment;
  filenamePrefix?: string;
  strict?: boolean;
}): Promise<{ attachments: QuickFileAttachment[]; fallbackNotes: string[] }> {
  const attachments: QuickFileAttachment[] = [];
  const fallbackNotes: string[] = [];
  const prefix = params.filenamePrefix || "tool_result_img";
  const slicedImages =
    params.images.length > MAX_INLINE_IMAGES ? params.images.slice(-MAX_INLINE_IMAGES) : params.images;

  if (params.strict) {
    try {
      const resolved = await resolveRawImagePayloads(slicedImages, params.signal);
      for (let i = 0; i < resolved.length; i += 1) {
        const raw = resolved[i]!;
        const prepared = await prepareHighResImageForOutOfBand(raw.buf, raw.mimeType);
        const ext = extForImageMime(prepared.mimeType);
        const uploaded = await params.uploadFn(
          params.oauthCred,
          params.threadId,
          `${prefix}_${String(i + 1).padStart(3, "0")}.${ext}`,
          prepared.buf,
          prepared.mimeType,
          params.proxyUrl,
          params.signal,
          {
            ...(params.uploadTimeoutMs !== undefined ? { uploadTimeoutMs: params.uploadTimeoutMs } : {}),
            ...(params.attachmentDlpDeadlineMs !== undefined ? { dlpDeadlineMs: params.attachmentDlpDeadlineMs } : {}),
          },
        );
        attachments.push(uploaded);
      }
      return { attachments, fallbackNotes };
    } catch (err) {
      throw mapAttachmentUploadError(err, "Failed to upload image attachment(s) to AWS Quick", params.signal);
    }
  }

  for (let i = 0; i < slicedImages.length; i += 1) {
    if (params.signal?.aborted) {
      throw new GatewayError("Request aborted by client.", 499, "client_aborted");
    }
    const img = slicedImages[i]!;
    try {
      const resolved = await resolveRawImagePayloads([img], params.signal);
      const raw = resolved[0];
      if (!raw || raw.buf.byteLength === 0) continue;
      const prepared = await prepareHighResImageForOutOfBand(raw.buf, raw.mimeType);
      const ext = extForImageMime(prepared.mimeType);
      const uploaded = await params.uploadFn(
        params.oauthCred,
        params.threadId,
        `${prefix}_${i + 1}.${ext}`,
        prepared.buf,
        prepared.mimeType,
        params.proxyUrl,
        params.signal,
        {
          ...(params.uploadTimeoutMs !== undefined ? { uploadTimeoutMs: params.uploadTimeoutMs } : {}),
          ...(params.attachmentDlpDeadlineMs !== undefined ? { dlpDeadlineMs: params.attachmentDlpDeadlineMs } : {}),
        },
      );
      attachments.push(uploaded);
    } catch (err) {
      if (params.signal?.aborted) {
        throw new GatewayError("Request aborted by client.", 499, "client_aborted");
      }
      if (err instanceof GatewayError && err.code === "ssrf_blocked") {
        throw err;
      }
      fallbackNotes.push(`[tool image ${i + 1}: upload unavailable]`);
    }
  }
  return { attachments, fallbackNotes };
}
