import { mapSdkError } from "../core/engine.js";
import type { GatewayStreamEvent } from "../core/types.js";
import type { ClientGatewayKeyManager } from "../services/client-keys.js";
import type { RequestTraceLogger } from "../services/request-logger.js";
import type { UsageLedger } from "../services/usage-ledger.js";
import { classifyClient } from "../utils/user-agent.js";

export interface TraceTapDeps {
  traceLogger: Pick<
    RequestTraceLogger,
    | "resetTraceProgress"
    | "recordThinkingDelta"
    | "recordTextDelta"
    | "recordToolCallStart"
    | "recordToolCallCompleted"
    | "recordToolCalls"
    | "recordUsage"
    | "finishSuccess"
    | "finishError"
  >;
  clientKeys: Pick<ClientGatewayKeyManager, "recordUsage">;
}

export async function* tapStreamWithTrace(
  events: AsyncGenerator<GatewayStreamEvent, void, unknown>,
  traceId: string | null,
  clientKeyId: string | undefined,
  deps: TraceTapDeps,
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  if (!traceId && !clientKeyId) {
    yield* events;
    return;
  }
  const { traceLogger, clientKeys } = deps;
  let doneReason: string | undefined;
  let settled = false;
  try {
    for await (const ev of events) {
      if (ev.type === "reset") {
        traceLogger.resetTraceProgress(traceId);
        doneReason = undefined;
      } else if (ev.type === "thinking") traceLogger.recordThinkingDelta(traceId, ev.text);
      else if (ev.type === "text") traceLogger.recordTextDelta(traceId, ev.text);
      else if (ev.type === "tool_call_start") traceLogger.recordToolCallStart(traceId);
      else if (ev.type === "tool_call_end") traceLogger.recordToolCallCompleted(traceId);
      else if (ev.type === "tool_calls") traceLogger.recordToolCalls(traceId, ev.calls);
      else if (ev.type === "usage") {
        traceLogger.recordUsage(traceId, ev.metrics);
        clientKeys.recordUsage(
          clientKeyId,
          ev.metrics.inputTokens + ev.metrics.cacheReadTokens + ev.metrics.cacheWriteTokens,
          ev.metrics.outputTokens,
        );
      } else if (ev.type === "done") doneReason = ev.stopReason;
      yield ev;
    }
    settled = true;
    traceLogger.finishSuccess(traceId, doneReason);
  } catch (err) {
    settled = true;
    const gwErr = mapSdkError(err);
    traceLogger.finishError(traceId, gwErr.status, gwErr.message);
    throw gwErr;
  } finally {
    if (!settled) {
      traceLogger.finishError(traceId, 499, "Client disconnected before stream completed");
    }
  }
}

export interface LedgerTapDeps {
  traceLogger: Pick<RequestTraceLogger, "getDetail">;
  usageLedger: Pick<UsageLedger, "record">;
}

export interface LedgerTapInfo {
  traceId?: string | null;
  model: string;
  key: string;
  ip: string;
  ua: string;
  protocol: string;
  stream: boolean;
  meta: {
    account: string;
    execMode: string;
    usedProxy: boolean;
    startedAt: number;
  };
}

/** Records one metadata-only ledger row per finished request (success or failure); never message content. */
export async function* tapStreamWithLedger(
  events: AsyncGenerator<GatewayStreamEvent, void, unknown>,
  info: LedgerTapInfo,
  deps: LedgerTapDeps,
): AsyncGenerator<GatewayStreamEvent, void, unknown> {
  const { traceLogger, usageLedger } = deps;
  let usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  let cacheWriteTokens = 0;
  let routedModel: string | undefined;
  let ttftMs: number | undefined;
  let status = 200;
  let completed = false;
  let logged = false;
  const finish = () => {
    if (logged) return;
    logged = true;
    const trace = info.traceId ? traceLogger.getDetail(info.traceId) : null;
    const tm = trace?.metrics;
    const convHash = trace?.fingerprint?.conversation;
    usageLedger.record({
      at: Date.now(),
      ...(info.traceId ? { traceId: info.traceId } : {}),
      model: info.model,
      ...(routedModel ? { routedModel } : {}),
      key: info.key,
      ip: info.ip,
      ua: info.ua,
      client: classifyClient(info.ua),
      account: info.meta.account,
      ...(trace?.accountGroup ? { accountGroup: trace.accountGroup } : {}),
      ...(trace?.accountFailoverCount && trace.accountFailoverCount > 0
        ? { accountFailoverCount: trace.accountFailoverCount }
        : {}),
      ...(info.meta.execMode ? { execMode: info.meta.execMode } : {}),
      ...(info.meta.usedProxy ? { usedProxy: true } : {}),
      ...(trace?.warmFallbackToCold ? { warmFallbackToCold: true } : {}),
      ...(trace?.usedDefaultSystemAgent ? { usedDefaultSystemAgent: true } : {}),
      ...(trace?.recoveryEvents?.length ? { recoveryEvents: trace.recoveryEvents } : {}),
      ...(convHash ? { conversationHash: convHash } : {}),
      ...(tm?.contextWindow ? { contextWindow: tm.contextWindow } : {}),
      ...(typeof tm?.contextPercent === "number" && Number.isFinite(tm.contextPercent) && tm.contextPercent > 0
        ? { contextPercent: tm.contextPercent }
        : {}),
      ...(trace && trace.toolCount > 0 ? { toolCount: trace.toolCount } : {}),
      ...(trace && trace.emittedToolCallsCount > 0 ? { emittedToolCallsCount: trace.emittedToolCallsCount } : {}),
      ...(trace?.toolBridge ? { toolBridge: trace.toolBridge } : {}),
      ...(typeof trace?.preloadMs === "number" && Number.isFinite(trace.preloadMs)
        ? { preloadMs: trace.preloadMs }
        : {}),
      ...(trace?.hasThinking ? { hasThinking: true } : {}),
      ...(trace?.thinkingEffort && trace.thinkingEffort !== "off" ? { thinkingEffort: trace.thinkingEffort } : {}),
      ...(trace && trace.outputChars > 0 ? { outputChars: trace.outputChars } : {}),
      ...(trace && trace.transcriptTotalChars > 0 ? { transcriptTotalChars: trace.transcriptTotalChars } : {}),
      ok: status < 400,
      status,
      durationMs: Date.now() - info.meta.startedAt,
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      protocol: info.protocol,
      stream: info.stream,
      ...usage,
      ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    });
  };
  try {
    for await (const ev of events) {
      if (ev.type === "reset") {
        ttftMs = undefined;
        usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
        cacheWriteTokens = 0;
        routedModel = undefined;
      } else if (
        ttftMs === undefined &&
        (ev.type === "text" || ev.type === "thinking" || ev.type === "tool_call_start" || ev.type === "tool_calls")
      ) {
        ttftMs = Date.now() - info.meta.startedAt;
      }
      if (ev.type === "usage") {
        if (ev.metrics.resolvedModel) routedModel = ev.metrics.resolvedModel;
        cacheWriteTokens = ev.metrics.cacheWriteTokens || 0;
        usage = {
          // Include cacheWriteTokens in uncached inputTokens so prompt cache hit rate
          // reflects cacheRead / (input + cacheWrite + cacheRead) instead of inflating to 100%.
          inputTokens: (ev.metrics.inputTokens || 0) + cacheWriteTokens,
          cacheReadTokens: ev.metrics.cacheReadTokens || 0,
          outputTokens: ev.metrics.outputTokens || 0,
        };
      }
      yield ev;
    }
    completed = true;
  } catch (err) {
    completed = true;
    status = mapSdkError(err).status;
    throw err;
  } finally {
    if (!completed && status === 200) {
      status = 499;
    }
    // Also covers a client that disconnects mid-stream (generator return()).
    finish();
  }
}
