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
import { appendWsRecvBuf, clampSurrogateEnd, sliceUtf8ByBytes } from "../media-utils.js";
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

  const earlyFrames = dialed.consumeEarlyFrames?.() ?? [];
  sendSessionConnectHandshake(dialed, isIncognito);
  const { connectedIdentity, remainingFrames } = await awaitNativeConnectedFrame({
    ws: dialed.ws,
    earlyFrames,
    signal,
  });
  return { dialed, connectedIdentity, remainingFrames };
}

function awaitNativeConnectedFrame(params: {
  ws: WebSocket;
  earlyFrames: Buffer[];
  signal?: AbortSignal;
}): Promise<{ connectedIdentity?: UpstreamAccountIdentity; remainingFrames: Buffer[] }> {
  const { ws, earlyFrames, signal } = params;
  return new Promise((resolve, reject) => {
    let settled = false;
    let recvBuf = EMPTY_BUF;
    const chunked = new ChunkedFrameAssembler();
    const trailingRaw: Buffer[] = [];

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("error", onError);
      ws.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
      chunked.clear();
      fn();
    };

    const timer = setTimeout(() => {
      finish(() =>
        reject(new GatewayError("Timed out waiting for AWS Quick native outpost connected handshake.", 504, "timeout_error")),
      );
    }, DEFAULT_HANDSHAKE_TIMEOUT_MS);
    timer.unref?.();

    const onAbort = () => {
      finish(() =>
        reject(new GatewayError("Client disconnected during AWS Quick native outpost handshake.", 499, "client_aborted")),
      );
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const onError = (err: Error) => finish(() => reject(err));
    const onClose = (code: number, reason: Buffer) => finish(() => reject(buildWsCloseError(code, reason)));

    const processBuffer = (chunk: Buffer) => {
      if (settled) {
        trailingRaw.push(chunk);
        return;
      }
      let messages: EventStreamMessage[];
      try {
        recvBuf = appendWsRecvBuf(recvBuf, chunk);
        const drained = drainEventStream(recvBuf, 0);
        if (drained.consumed > 0) {
          recvBuf = drained.consumed >= recvBuf.length ? EMPTY_BUF : recvBuf.subarray(drained.consumed);
        }
        messages = drained.messages;
      } catch (err) {
        finish(() => reject(err instanceof Error ? err : new Error(String(err))));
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
          finish(() => reject(buildEventStreamDecodeError(decoded.code, decoded.message)));
          return;
        }
        const ev = chunked.push(decoded.data);
        if (!ev) continue;
        const evType = String(ev.type || "").toLowerCase();
        const payload = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
        if (evType === "connected" || evType === "session_established") {
          const connectedIdentity = extractConnectedUserIdentity(payload);
          const leftover = recvBuf.length > 0 ? [Buffer.from(recvBuf), ...trailingRaw] : trailingRaw;
          finish(() => resolve({ connectedIdentity, remainingFrames: leftover }));
          return;
        }
        if (evType === "error") {
          finish(() =>
            reject(buildUpstreamFrameError({ evTypeRaw: String(ev.type || ""), evType, payload, agentMode: "smart" })),
          );
          return;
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
      queueMicrotask(() => {
        for (const frame of earlyFrames) {
          if (settled) break;
          processBuffer(frame);
        }
      });
    }
  });
}

/** Uploads inline base64 images (from `tool_result` or fresh turn) to AWS Quick OAuth S3 attachment storage. */
export async function uploadNativeTurnImages(params: {
  images: readonly NormalizedImage[];
  oauthCred: OAuthCredential;
  threadId: string;
  proxyUrl?: string;
  signal?: AbortSignal;
  uploadTimeoutMs?: number;
  attachmentDlpDeadlineMs?: number;
  uploadFn: typeof uploadOAuthBinaryAttachment;
}): Promise<{ attachments: QuickFileAttachment[]; fallbackNotes: string[] }> {
  const attachments: QuickFileAttachment[] = [];
  const fallbackNotes: string[] = [];

  for (let i = 0; i < params.images.length; i += 1) {
    const img = params.images[i]!;
    if (!("data" in img) || !img.data) {
      fallbackNotes.push(`[tool image ${i + 1}: external URL omitted]`);
      continue;
    }
    try {
      const buf = Buffer.from(img.data, "base64");
      if (buf.byteLength === 0) continue;
      const mimeType = img.mimeType || "image/png";
      const ext = mimeType.includes("jpeg") || mimeType.includes("jpg") ? "jpg" : "png";
      const uploaded = await params.uploadFn(
        params.oauthCred,
        params.threadId,
        `tool_result_img_${i + 1}.${ext}`,
        buf,
        mimeType,
        params.proxyUrl,
        params.signal,
        {
          ...(params.uploadTimeoutMs !== undefined ? { uploadTimeoutMs: params.uploadTimeoutMs } : {}),
          ...(params.attachmentDlpDeadlineMs !== undefined ? { dlpDeadlineMs: params.attachmentDlpDeadlineMs } : {}),
        },
      );
      attachments.push(uploaded);
    } catch {
      fallbackNotes.push(`[tool image ${i + 1}: upload unavailable]`);
    }
  }
  return { attachments, fallbackNotes };
}
