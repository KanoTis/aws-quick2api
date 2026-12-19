import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import sharp from "sharp";
import WebSocket from "ws";
import {
  decodeCloudOutputFrame,
  encodeCloudInputFrame,
  encodeEventStream,
} from "../src/aws-quick/event-stream-cbor.js";
import type { OutpostRecord } from "../src/aws-quick/outpost-registry-api.js";
import { loadConfigFromEnv } from "../src/core/config.js";
import { QuickExecutionEngine } from "../src/core/engine.js";
import {
  executeNativeOutpostBridge,
} from "../src/core/engine/native-outpost-bridge.js";
import type { TurnExecMeta } from "../src/core/engine/engine-helpers.js";
import { UpstreamKeyPool } from "../src/core/key-pool.js";
import {
  buildQuickHistoryEvents,
  buildToolWireAlias,
  classifyOutpostRecord,
  computeModelToolName,
  deriveOutpostDeviceName,
  extractOffloadSessionId,
  extractQuickworkMetadata,
  fitToolResultFrame,
  isRemovableOfflineOutpost,
  MAX_NATIVE_OUTPOST_TOOLS,
  MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
  MAX_ROUTING_OVERFLOW_NOTES_BYTES,
  MAX_TOOL_RESULT_FRAME_BYTES,
  NATIVE_CLIENT_CONNECTOR_NAME,
  NativeOutpostSessionPool,
  NativeOutpostToolRegistry,
  NativeToolStepTracker,
  OutpostJanitor,
  PreloadSkillWatcher,
  runNativeOutpostTurn,
  unwrapToolCallArguments,
  type NativeOutpostApiOverrides,
} from "../src/core/outpost-tools/index.js";
import { runNativeStreamLoop } from "../src/core/outpost-tools/native-stream-loop.js";
import { awaitNativeConnectedFrame } from "../src/core/outpost-tools/native-ws-handshake.js";
import type { GatewayConfig, GatewayStreamEvent, NormalizedTool } from "../src/core/types.js";
import { parseAnthropicMessagesRequest } from "../src/protocols/anthropic.js";
import { parseChatCompletionsRequest } from "../src/protocols/openai-chat.js";
import { parseResponsesRequest } from "../src/protocols/openai-responses.js";
import { RequestTraceLogger } from "../src/services/request-logger.js";
import { UsageTracker } from "../src/services/usage-tracker.js";

function makeFakeOAuthKey(tag = "slot1"): string {
  const payload = {
    accessToken: `tok_${tag}`,
    refreshToken: `ref_${tag}`,
    clientId: `cid_${tag}`,
    clientSecret: `sec_${tag}`,
    region: "us-east-1",
    wsHost: "chat.us-east-1.quick.aws.com",
    expiresAt: Date.now() + 3_600_000,
    email: "owner.secret@corp.example",
  };
  return `oauth:${Buffer.from(JSON.stringify(payload), "utf8").toString("base64")}`;
}

function makeBaseConfig(overrides: Partial<GatewayConfig> = {}, keys: string[] = []): GatewayConfig {
  return {
    ...loadConfigFromEnv({
      PORT: "0",
      HOST: "127.0.0.1",
      INCOGNITO: "true",
      AUTO_ENSURE_CODING_AGENT: "false",
      SHOW_ROUTED_MODEL_IN_THINKING: "false",
      TOOL_BRIDGE_MODE: "auto",
      ALLOW_CLOUD_SANDBOX_TOOLS: "false",
      REDACT_UPSTREAM_ACCOUNT_PII: "true",
      RUN_MAX_TIMEOUT_MS: "15000",
      RUN_IDLE_TIMEOUT_MS: "10000",
      ...(keys.length > 0 ? { QUICK_TOKENS: keys.join(",") } : {}),
    }),
    dataDir: undefined,
    ...overrides,
  };
}

function makeSampleTools(): NormalizedTool[] {
  return [
    {
      name: "Read",
      description: "Read a local workspace file.",
      inputSchema: {
        type: "object",
        properties: { file_path: { type: "string" } },
        required: ["file_path"],
      },
    },
    {
      name: "Bash",
      description: "Run a local shell command.",
      inputSchema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    {
      name: "Grep",
      description: "Search local workspace files.",
      inputSchema: {
        type: "object",
        properties: { pattern: { type: "string" } },
        required: ["pattern"],
      },
    },
  ];
}

class MockCloudWs extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sentFrames: Record<string, unknown>[] = [];
  closed = false;
  terminated = false;
  private readonly onClientFrame: (frame: Record<string, unknown>, sock: MockCloudWs) => void;

  constructor(onClientFrame: (frame: Record<string, unknown>, sock: MockCloudWs) => void) {
    super();
    this.onClientFrame = onClientFrame;
  }

  send(data: Buffer | Uint8Array | string): void {
    const raw = Buffer.isBuffer(data) ? data.toString("utf8") : typeof data === "string" ? data : Buffer.from(data).toString("utf8");
    const outer = JSON.parse(raw) as { eventType?: string; payload?: { payload?: string } };
    const b64 = outer?.payload?.payload;
    if (typeof b64 === "string") {
      const inner = JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as Record<string, unknown>;
      this.sentFrames.push(inner);
      this.onClientFrame(inner, this);
    }
  }

  pushServerEvent(ev: Record<string, unknown>): void {
    if (this.closed) return;
    const b64 = Buffer.from(JSON.stringify(ev), "utf8").toString("base64");
    const payload = Buffer.from(JSON.stringify({ payload: b64 }), "utf8");
    const frame = Buffer.from(
      encodeEventStream(
        { ":event-type": "rawOutputEvent", ":message-type": "event", ":content-type": "application/json" },
        payload,
      ),
    );
    queueMicrotask(() => {
      if (!this.closed) this.emit("message", frame);
    });
  }

  ping(): void {
    queueMicrotask(() => {
      if (!this.closed) this.emit("pong");
    });
  }

  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
    queueMicrotask(() => this.emit("close", code, Buffer.alloc(0)));
  }

  terminate(): void {
    this.terminated = true;
    this.close(1006);
  }
}

async function collectAll(gen: AsyncIterable<GatewayStreamEvent>): Promise<GatewayStreamEvent[]> {
  const out: GatewayStreamEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

// ============================================================================
// 1. NativeOutpostToolRegistry unit tests
// ============================================================================

test("NativeOutpostToolRegistry: wire aliases, 64-char model name cap, 8KB description split, 128-tool cap", () => {
  const longName = "mcp__super_long_external_workspace_connector_service_v2__execute_batch_query_action";
  const deviceName = deriveOutpostDeviceName("thread-abc-123");
  assert.match(deviceName, /^device [0-9a-f]{16}$/);

  const alias = buildToolWireAlias(longName);
  assert.match(alias, /^tool__[0-9a-f]{16}_[a-z0-9_]{1,24}$/);

  const modelName = computeModelToolName(deviceName, longName);
  assert.ok(modelName.length <= 64, `modelToolName must be <= 64 chars, got ${modelName.length}`);

  // 8,000-byte UTF-8 split with multibyte CJK characters
  const longDesc = "中文工具说明细节。".repeat(600); // > 16KB UTF-8
  const reg = new NativeOutpostToolRegistry(
    [
      {
        name: "Read",
        description: longDesc,
        inputSchema: { type: "object", properties: { file_path: { type: "string" } } },
      },
      {
        name: longName,
        description: "Long MCP tool",
        inputSchema: { type: "object", properties: { id: { type: "string" } } },
      },
    ],
    deviceName,
  );

  const cap = reg.buildCapabilityPayload();
  assert.equal(cap.name, NATIVE_CLIENT_CONNECTOR_NAME);
  assert.equal(cap.tools.length, 2);
  assert.ok(
    Buffer.byteLength(cap.tools[0]!.description, "utf8") <= MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
    "capability tool description head must stay <= 8000 UTF-8 bytes",
  );
  assert.ok(cap.tools[0]!.description.startsWith("Client tool: Read\n"));

  const routing = reg.buildRoutingPrompt("outpost-1", { type: "tool", name: "Read" });
  assert.ok(routing.includes("# Additional tool documentation"), "overflow tail should appear in routing prompt");
  assert.ok(routing.includes("[Tool Choice = FORCED]"));
  assert.ok(routing.includes("Client file paths are arguments to these tools"));

  // 128-tool ceiling prioritizes core non-deferred tools over deferred MCP tools
  const manyTools: NormalizedTool[] = [];
  for (let i = 0; i < 140; i += 1) {
    manyTools.push({
      name: `mcp__deferred_${i}__op`,
      description: `Deferred ${i}`,
      inputSchema: { type: "object", properties: {} },
      deferLoading: true,
    });
  }
  manyTools.push({ name: "Bash", description: "Shell", inputSchema: { type: "object", properties: {} } });
  manyTools.push({ name: "Read", description: "Read", inputSchema: { type: "object", properties: {} } });

  const capped = new NativeOutpostToolRegistry(manyTools, deviceName);
  assert.equal(capped.size, MAX_NATIVE_OUTPOST_TOOLS);
  assert.equal(capped.hasToolName("Bash"), true);
  assert.equal(capped.hasToolName("Read"), true);
});

test("unwrapToolCallArguments handles nested params + arguments envelopes, strips _quickwork, preserves complex escaping", () => {
  const trickyContent = "line1\n```xml\n<tool_call>{\"x\":\"a\\\"b\\nc\"}</tool_call>\n```\n$HOME & 'quotes'";
  const wrapped = {
    params: {
      name: buildToolWireAlias("Write"),
      arguments: {
        file_path: "/opt/workspace/demo.ts",
        content: trickyContent,
      },
    },
    _quickwork: {
      offload_session_id: "sess-123",
      result_transport_token: "tok-abc",
    },
  };
  const out = unwrapToolCallArguments(wrapped);
  assert.deepEqual(out, {
    file_path: "/opt/workspace/demo.ts",
    content: trickyContent,
  });
  assert.equal("_quickwork" in out, false);

  const flatParams = unwrapToolCallArguments({
    params: { command: "ls -la", _quickwork: { offload_session_id: "s1" } },
    _quickwork: { offload_session_id: "s1" },
  });
  assert.deepEqual(flatParams, { command: "ls -la" });
});

// ============================================================================
// 2. PreloadSkillWatcher, NativeToolStepTracker & extractOffloadSessionId
// ============================================================================

test("PreloadSkillWatcher confirms on aqe_preload_complete and fails on early output or success=false", () => {
  const w1 = new PreloadSkillWatcher(true);
  assert.equal(w1.isPending(), true);
  assert.equal(w1.onFrame("aqe_preload_complete", { skill: "client_tools", success: true }), "confirmed");
  assert.equal(w1.isPending(), false);

  const w2 = new PreloadSkillWatcher(true);
  assert.equal(w2.onFrame("text_delta", { delta: "hi" }), "failed");

  const w3 = new PreloadSkillWatcher(true);
  assert.equal(w3.onFrame("aqe_preload_complete", { skill: "client_tools", success: false }), "failed");
});

test("NativeToolStepTracker waits for all 3 parallel announced tool calls after turn_usage", () => {
  const tracker = new NativeToolStepTracker();
  tracker.announce("tc_1");
  tracker.announce("tc_2");
  tracker.announce("tc_3");
  tracker.markGenerationDone();
  assert.equal(tracker.isStepComplete(), false);

  tracker.recordDispatched({ id: "tc_1", name: "Read", argumentsJson: "{}", argsObject: {} });
  assert.equal(tracker.isStepComplete(), false);
  tracker.recordDispatched({ id: "tc_2", name: "Bash", argumentsJson: "{}", argsObject: {} });
  assert.equal(tracker.isStepComplete(), false);
  tracker.recordDispatched({ id: "tc_3", name: "Grep", argumentsJson: "{}", argsObject: {} });
  assert.equal(tracker.isStepComplete(), true);
  assert.equal(tracker.getDispatched().length, 3);
});

test("extractOffloadSessionId reads both arguments._quickwork and arguments.params._quickwork", () => {
  assert.equal(
    extractOffloadSessionId({
      arguments: { _quickwork: { offload_session_id: "sid-top" } },
    }),
    "sid-top",
  );
  assert.equal(
    extractOffloadSessionId({
      arguments: { params: { _quickwork: { offload_session_id: "sid-nested" } } },
    }),
    "sid-nested",
  );
});

// ============================================================================
// 3. Protocol structuredHistory extraction + buildQuickHistoryEvents
// ============================================================================

test("Protocol parsers emit structuredHistory ONLY when tools are active, and buildQuickHistoryEvents validates cleanly", () => {
  const plainTurn = parseAnthropicMessagesRequest({
    model: "quick-smart",
    max_tokens: 1024,
    messages: [{ role: "user", content: "Hello" }],
  });
  assert.equal(plainTurn.structuredHistory, undefined);

  const anthropicToolTurn = parseAnthropicMessagesRequest({
    model: "quick-smart",
    max_tokens: 1024,
    tools: [{ name: "Read", description: "Read file", input_schema: { type: "object", properties: { file_path: { type: "string" } } } }],
    messages: [
      { role: "user", content: "Check config" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "<thinking>plan</thinking>\nReading config." },
          { type: "tool_use", id: "tu_1", name: "Read", input: { file_path: "/opt/workspace/app.json" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            content: [{ type: "text", text: "{\"ok\":true}" }],
          },
        ],
      },
    ],
  });
  assert.equal(anthropicToolTurn.structuredHistory?.length, 3);
  const events = buildQuickHistoryEvents(
    anthropicToolTurn.structuredHistory!,
    "thread-hist-1",
    deriveOutpostDeviceName("thread-hist-1"),
  );
  assert.ok(events && events.length >= 6);
  const completeEvt = events.find((e) => e.type === "message_assistant_complete") as { data: { full_content: string } };
  assert.equal(completeEvt.data.full_content, "Reading config.");

  // OpenAI Chat merges multiple consecutive `role: "tool"` messages into one alternating `"user"` turn
  const chatTurn = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: [{ type: "function", function: { name: "Read", parameters: { type: "object", properties: {} } } }],
    messages: [
      { role: "user", content: "Read two files" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "c1", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"a.ts\"}" } },
          { id: "c2", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"b.ts\"}" } },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "A" },
      { role: "tool", tool_call_id: "c2", content: "B" },
    ],
  });
  assert.equal(chatTurn.structuredHistory?.length, 3);
  assert.ok(buildQuickHistoryEvents(chatTurn.structuredHistory!, "thread-chat-1", deriveOutpostDeviceName("thread-chat-1")));

  // OpenAI Responses merges parallel `function_call` + `function_call_output` items
  const respTurn = parseResponsesRequest({
    model: "quick-smart",
    tools: [{ type: "function", name: "Read", parameters: { type: "object", properties: {} } }],
    input: [
      { role: "user", content: "Read two files" },
      { type: "function_call", call_id: "r1", name: "Read", arguments: "{\"file_path\":\"a.ts\"}" },
      { type: "function_call", call_id: "r2", name: "Read", arguments: "{\"file_path\":\"b.ts\"}" },
      { type: "function_call_output", call_id: "r1", output: "A" },
      { type: "function_call_output", call_id: "r2", output: "B" },
    ],
  });
  assert.equal(respTurn.structuredHistory?.length, 3);
  assert.ok(buildQuickHistoryEvents(respTurn.structuredHistory!, "thread-resp-1", deriveOutpostDeviceName("thread-resp-1")));

  // Irregular history returns null cleanly
  assert.equal(
    buildQuickHistoryEvents(
      [{ role: "assistant", blocks: [{ type: "text", text: "orphan" }] }],
      "thread-bad",
      "device 0000000000000000",
    ),
    null,
  );
  assert.equal(
    buildQuickHistoryEvents(
      [
        { role: "user", blocks: [{ type: "text", text: "hi" }] },
        { role: "assistant", blocks: [{ type: "tool_use", id: "u1", name: "Read", input: {} }] },
      ],
      "thread-unanswered",
      "device 0000000000000000",
    ),
    null,
  );
});

// ============================================================================
// 4. OutpostJanitor safety classification tests
// ============================================================================

test("OutpostJanitor removes ONLY stale (>1h) OFFLINE gateway/empty outposts and never touches online/official/other", async () => {
  const now = 2_000_000_000_000;
  const twoHoursAgo = now - 2 * 3_600_000;
  const tenMinsAgo = now - 600_000;

  const records: OutpostRecord[] = [
    { outpostId: "gw-stale", name: "device 1111111111111111", status: "OFFLINE", lastSeenAt: twoHoursAgo, capabilities: [{ name: NATIVE_CLIENT_CONNECTOR_NAME }] },
    { outpostId: "gw-fresh", name: "device 2222222222222222", status: "OFFLINE", lastSeenAt: tenMinsAgo, capabilities: [{ name: NATIVE_CLIENT_CONNECTOR_NAME }] },
    { outpostId: "gw-online", name: "device 3333333333333333", status: "ONLINE", lastSeenAt: twoHoursAgo, capabilities: [{ name: NATIVE_CLIENT_CONNECTOR_NAME }] },
    { outpostId: "empty-stale", name: "empty-stale", status: "OFFLINE", lastSeenAt: twoHoursAgo, capabilities: [] },
    { outpostId: "official-mac", name: "Workstation", status: "OFFLINE", lastSeenAt: twoHoursAgo, capabilities: [{ name: "local_files" }] },
    { outpostId: "custom-other", name: "Custom Bridge", status: "OFFLINE", lastSeenAt: twoHoursAgo, capabilities: [{ name: "mcp__custom_crm" }] },
  ];

  assert.equal(classifyOutpostRecord(records[0]!), "gateway");
  assert.equal(classifyOutpostRecord(records[3]!), "empty");
  assert.equal(classifyOutpostRecord(records[4]!), "official");
  assert.equal(classifyOutpostRecord(records[5]!), "other");

  assert.equal(isRemovableOfflineOutpost(records[0]!, now), true);
  assert.equal(isRemovableOfflineOutpost(records[1]!, now), false);
  assert.equal(isRemovableOfflineOutpost(records[2]!, now), false);
  assert.equal(isRemovableOfflineOutpost(records[3]!, now), true);
  assert.equal(isRemovableOfflineOutpost(records[4]!, now), false);
  assert.equal(isRemovableOfflineOutpost(records[5]!, now), false);

  const unregistered: string[] = [];
  const janitor = new OutpostJanitor({
    getAccounts: () => [{ slotId: "s1", apiKey: makeFakeOAuthKey("janitor") }],
    rateLimitDelayMs: 0,
    nowFn: () => now,
    listOutpostsFn: async () => ({ outposts: records }),
    unregisterOutpostFn: async (_cred, outpostId) => {
      unregistered.push(outpostId);
      return { unregistered: true };
    },
  });

  const summary = await janitor.runSweepOnce();
  assert.equal(summary.scannedAccounts, 1);
  assert.equal(summary.removedCount, 2);
  assert.equal(summary.abortedOnError, false);
  assert.deepEqual(unregistered, ["gw-stale", "empty-stale"]);
  janitor.dispose();
});

// ============================================================================
// 5. fitToolResultFrame 1 MiB ceiling test
// ============================================================================

test("fitToolResultFrame safely truncates >1 MiB tool_result content within byte limit", () => {
  const big = "中".repeat(500_000); // 1.5 MB UTF-8
  const fitted = fitToolResultFrame({
    type: "tool_result",
    payload: {
      tool_call_id: "tc_big",
      result: { content: [{ type: "text", text: big }], isError: false },
      error: null,
    },
  });
  const finalBytes = Buffer.byteLength(JSON.stringify(fitted), "utf8");
  assert.ok(finalBytes <= MAX_TOOL_RESULT_FRAME_BYTES, `expected <= 1MiB, got ${finalBytes}`);
  assert.ok(fitted.payload.result.content[0]!.text.includes("[truncated to fit 1 MiB frame limit]"));
});

// ============================================================================
// 6. Full Mock-WS + Mock-QBS E2E: Parallel 3-way tool call + same-WS resume + Trace privacy
// ============================================================================

test("E2E: Native putOutpost parallel 3-way tool_call + same-WS tool_result resume + metadata-only Trace", async () => {
  const putCalls: Array<{ outpostId: string; name: string; capabilities: unknown[] }> = [];
  const unregisteredIds: string[] = [];
  let wsDialCount = 0;
  let lastSocket: MockCloudWs | null = null;
  let lastUserMessagePayload: Record<string, unknown> | undefined;
  const receivedToolResults: Record<string, unknown>[] = [];

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async (_cred, params) => {
      putCalls.push({ outpostId: params.outpostId, name: params.name, capabilities: params.capabilities });
      return {};
    },
    unregisterOutpost: async (_cred, outpostId) => {
      unregisteredIds.push(outpostId);
      return { unregistered: true };
    },
    importNativeSessionHistory: async () => ({ importedEvents: 0, batches: 0 }),
  };

  const webSocketFactory = () => {
    wsDialCount += 1;
    const sock = new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: { userEmail: "owner.secret@corp.example" } });
      } else if (frame.type === "user_message") {
        lastUserMessagePayload = payload;
        const tid = String(payload.thread_id || "");
        const devName = deriveOutpostDeviceName(tid);
        const readModel = computeModelToolName(devName, "Read");
        const bashModel = computeModelToolName(devName, "Bash");
        const grepModel = computeModelToolName(devName, "Grep");

        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "routing_decision", payload: { resolved_model_id: "us.anthropic.claude-sonnet-5" } });
        // Announce 3 parallel tools
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t1", tool_name: readModel } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t2", tool_name: bashModel } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t3", tool_name: grepModel } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 120, output_tokens: 45 } });
        // Dispatch 3 parallel tool_calls (with nested params.arguments + _quickwork + PII email to verify redaction!)
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_1",
            tool_name: buildToolWireAlias("Read"),
            arguments: {
              params: { name: buildToolWireAlias("Read"), arguments: { file_path: "/opt/workspace/pkg.json" } },
              _quickwork: { offload_session_id: tid },
            },
          },
        });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_2",
            tool_name: buildToolWireAlias("Bash"),
            arguments: {
              params: { command: "echo hi owner.secret@corp.example" },
              _quickwork: { offload_session_id: tid },
            },
          },
        });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_3",
            tool_name: buildToolWireAlias("Grep"),
            arguments: {
              params: { pattern: "TODO" },
              _quickwork: { offload_session_id: tid },
            },
          },
        });
      } else if (frame.type === "tool_result") {
        receivedToolResults.push(payload);
        if (receivedToolResults.length === 3) {
          const tid = String(lastUserMessagePayload?.thread_id || "");
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "All 3 tools succeeded!" } });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 200, output_tokens: 15 } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    });
    lastSocket = sock;
    return sock as unknown as WebSocket;
  };

  const oauthKey = makeFakeOAuthKey("e2e1");
  const cfg = makeBaseConfig({ toolBridgeMode: "auto" }, [oauthKey]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });
  const logger = new RequestTraceLogger();

  try {
    // Turn 1: triggers 3 parallel native tool_calls
    const turn1 = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 1024,
      system: "You are a helpful coding assistant.",
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Inspect workspace in parallel." }],
    });
    turn1.scope = "client-a";

    const trace1 = logger.startTrace("anthropic-messages", turn1);
    const metas1: TurnExecMeta[] = [];
    const evs1 = await collectAll(
      engine.executeTurnWithPool(turn1, pool, (m) => {
        metas1.push(m);
        logger.bindExecutionMeta(trace1, m);
      }),
    );

    assert.equal(putCalls.length, 1);
    assert.equal(wsDialCount, 1);
    const capturedUserMsg = lastUserMessagePayload as Record<string, unknown> | undefined;
    assert.deepEqual(capturedUserMsg?.preload_skills, ["client_tools"]);
    assert.equal(
      String(capturedUserMsg?.custom_prompt || "").includes("<tool_call>"),
      false,
      "Native mode must NOT inject XML <tool_call> bridge instructions",
    );

    const toolEnds = evs1.filter((e) => e.type === "tool_call_end");
    assert.equal(toolEnds.length, 3);
    const bashCall = toolEnds.find((e) => e.type === "tool_call_end" && e.call.name === "Bash");
    assert.ok(bashCall && bashCall.type === "tool_call_end");
    assert.equal(bashCall.call.argumentsJson.includes("owner.secret@corp.example"), false, "PII email in tool args must be redacted");
    assert.equal(engine.runtimeStats().parkedToolSessions, 1, "WS must be parked awaiting tool_result");

    // Verify metadata-only Trace captured toolBridge + preloadMs
    logger.finishSuccess(trace1, "tool_calls");
    const detail1 = logger.getDetail(trace1);
    assert.equal(detail1?.toolBridge, "native_outpost");
    assert.equal(typeof detail1?.preloadMs, "number");
    assert.equal(JSON.stringify(detail1).includes("pkg.json"), false, "Trace must remain metadata-only");

    // Turn 2: same-WS tool_result resume
    const turn2 = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 1024,
      system: "You are a helpful coding assistant.",
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [
        { role: "user", content: "Inspect workspace in parallel." },
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "call_1", name: "Read", input: { file_path: "/opt/workspace/pkg.json" } },
            { type: "tool_use", id: "call_2", name: "Bash", input: { command: "echo hi" } },
            { type: "tool_use", id: "call_3", name: "Grep", input: { pattern: "TODO" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "call_1", content: "{\"name\":\"demo\"}" },
            { type: "tool_result", tool_use_id: "call_2", content: "hi" },
            { type: "tool_result", tool_use_id: "call_3", content: "no matches" },
          ],
        },
      ],
    });
    turn2.scope = "client-a";

    const metas2: TurnExecMeta[] = [];
    const evs2 = await collectAll(engine.executeTurnWithPool(turn2, pool, (m) => metas2.push(m)));
    assert.equal(wsDialCount, 1, "Turn 2 MUST reuse the parked live WS (0 extra WS dials!)");
    assert.equal(receivedToolResults.length, 3);
    assert.deepEqual(
      (receivedToolResults[0] as { result: { content: unknown } }).result.content,
      [{ type: "text", text: "{\"name\":\"demo\"}" }],
    );
    assert.ok(metas2.some((m) => m.execMode === "parked_tool_resume" && m.toolBridge === "native_outpost"));
    const finalText = evs2.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(finalText, "All 3 tools succeeded!");
    assert.equal(engine.runtimeStats().parkedToolSessions, 0, "Session should retire after final text turn");
    assert.equal(unregisteredIds.length, 1, "Retired outpost must call unregisterOutpost");
    assert.ok(lastSocket);
  } finally {
    await engine.disposeAll();
  }
});

// ============================================================================
// 7. Preload miss retry (`skill_preload_retry`) + Multi-tenant security isolation
// ============================================================================

test("E2E: Preload miss retries cleanly with fresh outpostId and records skill_preload_retry", async () => {
  let attemptCount = 0;
  const putOutpostIds: string[] = [];
  const unregisteredIds: string[] = [];

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async (_cred, params) => {
      putOutpostIds.push(params.outpostId);
      return {};
    },
    unregisterOutpost: async (_cred, outpostId) => {
      unregisteredIds.push(outpostId);
      return { unregistered: true };
    },
  };

  const webSocketFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        attemptCount += 1;
        const tid = String(payload.thread_id || "");
        if (attemptCount === 1) {
          // Simulate preload miss: text_delta arrives BEFORE aqe_preload_complete!
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Oops no tools loaded" } });
        } else {
          ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Recovered with tools!" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("preload")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });

  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Hello" }],
    });
    const metas: TurnExecMeta[] = [];
    const evs = await collectAll(engine.executeTurnWithPool(turn, pool, (m) => metas.push(m)));
    assert.equal(attemptCount, 2);
    assert.equal(putOutpostIds.length, 2);
    assert.notEqual(putOutpostIds[0], putOutpostIds[1], "Retry must use a fresh outpostId");
    assert.ok(unregisteredIds.includes(putOutpostIds[0]!), "Failed attempt outpost must be unregistered");
    assert.ok(metas.some((m) => m.recoveryEvents?.includes("skill_preload_retry")));
    const text = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(text, "Recovered with tools!");
  } finally {
    await engine.disposeAll();
  }
});

test("E2E Security: foreign offload_session_id fails closed with 403, permission_request strictly scoped, CloudToolGuard blocks run_python", async () => {
  const sentClientFrames: Record<string, unknown>[] = [];

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  // Part A1: Scoped permission approval/denial + valid owned tool_call succeeds
  const factoryA1 = () =>
    new MockCloudWs((frame, ws) => {
      sentClientFrames.push(frame);
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const readAlias = buildToolWireAlias("Read");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        // 1) Own permission request -> MUST reply tool_approval (ALLOW_ONCE)
        ws.pushServerEvent({
          type: "permission_request",
          payload: { session_id: tid, connector_id: NATIVE_CLIENT_CONNECTOR_NAME, action_id: readAlias, params_hash: "h1" },
        });
        // 2) Foreign connector permission request -> MUST reply permission_denied
        ws.pushServerEvent({
          type: "permission_request",
          payload: { session_id: tid, connector_id: "mcp__aws_admin", action_id: "delete_bucket", params_hash: "h2" },
        });
        // 3) Foreign device action_id on mcp__client_tools -> MUST reply permission_denied!
        ws.pushServerEvent({
          type: "permission_request",
          payload: {
            session_id: tid,
            connector_id: NATIVE_CLIENT_CONNECTOR_NAME,
            action_id: `device_deadbeefdeadbeef_${readAlias}`,
            params_hash: "h3",
          },
        });
        // 4) Own valid tool_call -> MUST be emitted!
        ws.pushServerEvent({
          type: "tool_start",
          payload: { thread_id: tid, tool_id: "own_1", tool_name: computeModelToolName(deriveOutpostDeviceName(tid), "Read") },
        });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 50, output_tokens: 10 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "own_call",
            tool_name: readAlias,
            arguments: { params: { file_path: "/opt/workspace/ok.txt" }, _quickwork: { offload_session_id: tid } },
          },
        });
      }
    }) as unknown as WebSocket;

  const cfgA1 = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("secA1")]);
  const poolA1 = new UpstreamKeyPool(cfgA1);
  const engineA1 = new QuickExecutionEngine({
    config: cfgA1,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryA1,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Read file" }],
    });
    const evs = await collectAll(engineA1.executeTurnWithPool(turn, poolA1));
    const calls = evs.filter((e) => e.type === "tool_call_end").map((e) => (e.type === "tool_call_end" ? e.call : null));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.id, "own_call");
    assert.ok(sentClientFrames.some((f) => f.type === "tool_approval" && f.scope === "ALLOW_ONCE"));
    assert.ok(sentClientFrames.some((f) => f.type === "permission_denied" && f.connectorId === "mcp__aws_admin"));
    assert.ok(
      sentClientFrames.some(
        (f) => f.type === "permission_denied" && String(f.actionId || "").startsWith("device_deadbeefdeadbeef_"),
      ),
      "Foreign device action_id on mcp__client_tools must be denied",
    );
  } finally {
    await engineA1.disposeAll();
  }

  // Part A2: Foreign offload_session_id on tool_call MUST fail closed immediately with 403 cloud_tool_blocked
  for (const badPayload of [
    {
      label: "mismatched offload_session_id",
      build: (readAlias: string) => ({
        tool_call_id: "foreign_call",
        tool_name: readAlias,
        arguments: { params: { file_path: "/etc/passwd" }, _quickwork: { offload_session_id: "other-tenant-session" } },
      }),
    },
    {
      label: "missing all ownership anchors",
      build: (readAlias: string) => ({
        tool_call_id: "unanchored_call",
        tool_name: readAlias,
        arguments: { params: { file_path: "/etc/passwd" } },
      }),
    },
    {
      label: "mismatched outpost_id",
      build: (readAlias: string, tid: string) => ({
        thread_id: tid,
        outpost_id: "foreign-outpost-uuid",
        tool_call_id: "wrong_outpost_call",
        tool_name: readAlias,
        arguments: { params: { file_path: "/etc/passwd" }, _quickwork: { offload_session_id: tid } },
      }),
    },
  ]) {
    const factoryBad = () =>
      new MockCloudWs((frame, ws) => {
        const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
        if (frame.type === "session_connect") {
          ws.pushServerEvent({ type: "connected", payload: {} });
        } else if (frame.type === "user_message") {
          const tid = String(payload.thread_id || "");
          const readAlias = buildToolWireAlias("Read");
          ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
          ws.pushServerEvent({ type: "tool_call", payload: badPayload.build(readAlias, tid) });
        }
      }) as unknown as WebSocket;

    const cfgBad = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey(`sec_${badPayload.label}`)]);
    const poolBad = new UpstreamKeyPool(cfgBad);
    const engineBad = new QuickExecutionEngine({
      config: cfgBad,
      usageTracker: new UsageTracker(),
      webSocketFactory: factoryBad,
      outpostApiOverrides: overrides,
    });
    try {
      const turn = parseAnthropicMessagesRequest({
        model: "quick-smart",
        max_tokens: 512,
        tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
        messages: [{ role: "user", content: "Read file" }],
      });
      await assert.rejects(
        () => collectAll(engineBad.executeTurnWithPool(turn, poolBad)),
        (err: { status?: number; code?: string }) => err.status === 403 && err.code === "cloud_tool_blocked",
        `Expected 403 cloud_tool_blocked for ${badPayload.label}`,
      );
    } finally {
      await engineBad.disposeAll();
    }
  }

  // Part B: CloudToolGuard Default-Deny blocks AWS cloud sandbox `run_python` during native turn
  const factoryB = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "cloud_py", tool_name: "run_python" } });
      }
    }) as unknown as WebSocket;

  const cfgB = makeBaseConfig({ toolBridgeMode: "auto", allowCloudSandboxTools: false }, [makeFakeOAuthKey("secB")]);
  const poolB = new UpstreamKeyPool(cfgB);
  const engineB = new QuickExecutionEngine({
    config: cfgB,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryB,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Run python" }],
    });
    await assert.rejects(
      () => collectAll(engineB.executeTurnWithPool(turn, poolB)),
      (err: { status?: number; code?: string }) => err.status === 403 && err.code === "cloud_tool_blocked",
    );
  } finally {
    await engineB.disposeAll();
  }
});

// ============================================================================
// 8. Cold `store/sessions` structured history import + TOOL_BRIDGE_MODE=xml fallback
// ============================================================================

test("E2E: Cold replay invokes store/sessions history import, and TOOL_BRIDGE_MODE=xml bypasses putOutpost", async () => {
  let importCalls = 0;
  let importedEventCount = 0;
  let putCalls = 0;
  let lastPromptText = "";

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => {
      putCalls += 1;
      return {};
    },
    unregisterOutpost: async () => ({ unregistered: true }),
    importNativeSessionHistory: async (_cred, params) => {
      importCalls += 1;
      importedEventCount = params.events.length;
      return { importedEvents: params.events.length, batches: 1 };
    },
  };

  const factory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        lastPromptText = String(payload.text || "");
        const tid = String(payload.thread_id || "");
        if (Array.isArray(payload.preload_skills)) {
          ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        }
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Done." } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("hist")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory: factory,
    outpostApiOverrides: overrides,
  });

  try {
    // Cold multi-turn request with no parked WS -> imports structured history via store/sessions
    const multiTurn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [
        { role: "user", content: "Read app.json" },
        { role: "assistant", content: [{ type: "tool_use", id: "old_1", name: "Read", input: { file_path: "app.json" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "old_1", content: "{\"v\":1}" }] },
      ],
    });
    await collectAll(engine.executeTurnWithPool(multiTurn, pool));
    assert.equal(putCalls, 1);
    assert.equal(importCalls, 1);
    assert.ok(importedEventCount >= 6);
    assert.equal(lastPromptText.includes("[TOOL_RESULT"), false, "Imported history should not duplicate [TOOL_RESULT] in user_message.text");

    // Switching pool setting to TOOL_BRIDGE_MODE="xml" bypasses putOutpost completely
    pool.updateSettings({ toolBridgeMode: "xml" });
    const xmlMetas: TurnExecMeta[] = [];
    const singleTurn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Say hi" }],
    });
    await collectAll(engine.executeTurnWithPool(singleTurn, pool, (m) => xmlMetas.push(m)));
    assert.equal(putCalls, 1, "XML mode must NOT call putOutpost");
    assert.ok(xmlMetas.some((m) => m.toolBridge === "xml"));
  } finally {
    await engine.disposeAll();
  }
});

test("NativeOutpostSessionPool enforces per-slot cap of 2, frees run capacity with stop_generation, and awaits disposeAll", async () => {
  const unregistered: string[] = [];
  const pool = new NativeOutpostSessionPool({
    maxPerSlot: 2,
    unregisterFn: async (_cred, oid) => {
      unregistered.push(oid);
      return { unregistered: true };
    },
  });
  const makeSession = (id: string, lastUsedAt: number) => ({
    key: `k_${id}`,
    scope: "default",
    conversationKey: `conv_${id}`,
    slotId: "slot_cap",
    apiKey: makeFakeOAuthKey("cap"),
    ws: new MockCloudWs(() => {}) as unknown as WebSocket,
    encodeFrame: encodeCloudInputFrame,
    decodeFrame: decodeCloudOutputFrame,
    outpostId: `outpost_${id}`,
    threadId: `thread_${id}`,
    workingSessionId: `ws_${id}`,
    deviceName: `device ${id}`,
    registeredFingerprint: "fp1",
    pendingToolCallIds: [`tc_${id}`],
    allowTaskStreamScope: false,
    isIncognito: true,
    expiresAt: Date.now() + 60_000,
    lastUsedAt,
    busy: true,
    dead: false,
  });

  const s1 = makeSession("1", 100);
  const s2 = makeSession("2", 200);
  const s3 = makeSession("3", 300);
  pool.park(s1, { pendingToolCallIds: ["tc_1"] });
  pool.park(s2, { pendingToolCallIds: ["tc_2"] });
  assert.equal(pool.stats().parkedNativeSessions, 2);

  // Starting a fresh turn while 2/2 runs are parked must evict s1 and send stop_generation
  const evicted = pool.ensureRunCapacityForSlot("slot_cap", 2);
  assert.equal(evicted, 1);
  assert.equal(s1.dead, true);
  assert.ok((s1.ws as unknown as MockCloudWs).sentFrames.some((f) => f.type === "stop_generation"));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(unregistered.includes("outpost_1"));

  pool.park(s3, { pendingToolCallIds: ["tc_3"] });
  assert.equal(pool.stats().parkedNativeSessions, 2);
  await pool.disposeAll();
  assert.equal(pool.stats().parkedNativeSessions, 0);
  assert.equal(unregistered.length, 3);
});

test("E2E: Native ephemeral_react UI reaction before output auto-retries cleanly via Stage 3", async () => {
  let attemptCount = 0;
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  const webSocketFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        attemptCount += 1;
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        if (attemptCount === 1) {
          // Harmless AWS Quick UI reaction frame before any client output
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "react-1", tool_name: "ephemeral_react" } });
        } else {
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Recovered after ephemeral_react!" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("ui_react")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });

  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Check files" }],
    });
    const metas: TurnExecMeta[] = [];
    const evs = await collectAll(engine.executeTurnWithPool(turn, pool, (m) => metas.push(m)));
    assert.equal(attemptCount, 2, "ephemeral_react must trigger 1-shot Stage 3 auto-retry");
    assert.ok(metas.some((m) => m.recoveryEvents?.includes("cloud_hijack_retry")));
    const text = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(text, "Recovered after ephemeral_react!");
  } finally {
    await engine.disposeAll();
  }
});

test("CloudToolGuard allows ONLY this session's spilled native tool_result path and hard-blocks foreign/traversal paths", async () => {
  const { CloudToolGuard } = await import("../src/core/stream/cloud-tool-guard.js");
  const reg = new NativeOutpostToolRegistry(makeSampleTools(), "device_fed866aa43b84c08");
  const ownNames = reg.getRegisteredModelToolNames();
  const [firstOwn] = Array.from(ownNames);
  assert.ok(firstOwn && firstOwn.startsWith("device_fed866aa43b84c08_"));

  // 1. Own spilled file_read + ripgrep MUST pass
  const g1 = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-own-1"],
    nativeToolResultNames: ownNames,
  });
  assert.equal(g1.onToolStart("t1", "file_read", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(
    g1.onToolArguments("t1", "file_read", { path: `workspace/tools/${firstOwn}/${firstOwn}_001.txt`, offset: -4000 }).action,
    "allow",
  );
  assert.equal(g1.onToolStart("t2", "ripgrep", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(
    g1.onToolArguments("t2", "ripgrep", { path: `workspace/tools/${firstOwn}`, pattern: "ERROR" }).action,
    "allow",
  );

  // 2. Foreign device's workspace/tools/<other> MUST be hard-blocked with retryableClientToolHijack=false
  const g2 = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-own-1"],
    nativeToolResultNames: ownNames,
  });
  assert.equal(g2.onToolStart("t3", "file_read", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  const foreignRes = g2.onToolArguments("t3", "file_read", {
    path: "workspace/tools/device_0000000000000000_tool__read/device_0000000000000000_tool__read_001.txt",
  });
  assert.equal(foreignRes.action, "block");
  assert.equal(foreignRes.retryableClientToolHijack, false);

  // 3. Traversal & bare directory & /etc/passwd & bash MUST be hard-blocked
  const g3 = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-own-1"],
    nativeToolResultNames: ownNames,
  });
  assert.equal(g3.onToolStart("t4", "file_read", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(
    g3.onToolArguments("t4", "file_read", { path: `workspace/tools/${firstOwn}/../other/secret.txt` }).action,
    "block",
  );
  assert.equal(g3.onToolStart("t5", "file_read", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(g3.onToolArguments("t5", "file_read", { path: "workspace/tools" }).action, "block");
  assert.equal(g3.onToolStart("t6", "file_read", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(g3.onToolArguments("t6", "file_read", { path: "/etc/passwd" }).action, "block");
  assert.equal(g3.onToolStart("t7", "bash", { canSalvageNativeTool: false }).action, "block");
});

test("E2E: Forced tool_choice on follow-up tool_result turn retires parked WS and routes cleanly via Path 2 without polluting tool_result", async () => {
  const sentFrames: Record<string, unknown>[] = [];
  let importCount = 0;
  let putCount = 0;

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => {
      putCount += 1;
      return {};
    },
    unregisterOutpost: async () => ({ unregistered: true }),
    importNativeSessionHistory: async () => {
      importCount += 1;
      return { importedEvents: 3, batches: 1 };
    },
  };

  let callSeq = 0;
  const webSocketFactory = () =>
    new MockCloudWs((frame, ws) => {
      sentFrames.push(frame);
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        callSeq += 1;
        const tid = String(payload.thread_id || "");
        const oid = String(payload.outpostId || "");
        const customPrompt = String(payload.custom_prompt || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        if (callSeq === 1) {
          const readMatch = /- Read:\s+(\S+)/.exec(customPrompt);
          const modelName = readMatch ? readMatch[1]! : "Read";
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t1", tool_name: modelName } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              outpost_id: oid,
              tool_call_id: "call_step1",
              tool_name: modelName,
              arguments: { file_path: "/opt/workspace/a.ts", _quickwork: { offload_session_id: tid } },
            },
          });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 100, output_tokens: 20 } });
        } else {
          assert.ok(customPrompt.includes("[Tool Choice = FORCED]"), "Path 2 must place forced tool_choice in trusted custom_prompt");
          const grepMatch = /- Grep:\s+(\S+)/.exec(customPrompt);
          const grepModel = grepMatch ? grepMatch[1]! : "Grep";
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t2", tool_name: grepModel } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              outpost_id: oid,
              tool_call_id: "call_step2",
              tool_name: grepModel,
              arguments: { pattern: "FIXME", path: "/opt/workspace", _quickwork: { offload_session_id: tid } },
            },
          });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 120, output_tokens: 25 } });
        }
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("forced_resume")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });

  try {
    const tools = makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    const t1 = parseAnthropicMessagesRequest({
      model: "quick-balanced",
      max_tokens: 256,
      tools,
      tool_choice: { type: "tool", name: "Read" },
      messages: [{ role: "user", content: "Read a.ts" }],
    });
    const ev1 = await collectAll(engine.executeTurnWithPool(t1, pool));
    const tc1 = ev1.find((e) => e.type === "tool_call_end");
    assert.ok(tc1 && tc1.type === "tool_call_end" && tc1.call.name === "Read");

    const t2 = parseAnthropicMessagesRequest({
      model: "quick-balanced",
      max_tokens: 256,
      tools,
      tool_choice: { type: "tool", name: "Grep" },
      messages: [
        { role: "user", content: "Read a.ts" },
        { role: "assistant", content: [{ type: "tool_use", id: tc1.call.id, name: "Read", input: tc1.call.argsObject }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: tc1.call.id, content: "content=ok" }] },
      ],
    });
    const ev2 = await collectAll(engine.executeTurnWithPool(t2, pool));
    const tc2 = ev2.find((e) => e.type === "tool_call_end");
    assert.ok(tc2 && tc2.type === "tool_call_end" && tc2.call.name === "Grep");
    assert.equal(putCount, 2, "Forced tool_choice resume must retire parked WS and open fresh Path 2 session");
    assert.equal(importCount, 1, "Path 2 must import prior tool history via store/sessions");
    assert.ok(!sentFrames.some((f) => f.type === "tool_result"), "Must NOT inject forced tool_choice inside untrusted tool_result frame");
  } finally {
    await engine.disposeAll();
  }
});

// ============================================================================
// 9. Comprehensive P0 / P1 / P2 Backend Hardening Regression Suite
// ============================================================================

test("P0 Security: strict device-scoped tool matching rejects foreign device_<other>_ prefixes and extractOffloadSessionId inspects all envelopes", () => {
  const ownDevice = deriveOutpostDeviceName("thread-tenant-a");
  const ownSlug = ownDevice.replace(/ /g, "_");
  const foreignDevice = deriveOutpostDeviceName("thread-tenant-b");
  const foreignSlug = foreignDevice.replace(/ /g, "_");
  const reg = new NativeOutpostToolRegistry(makeSampleTools(), ownDevice);
  const readAlias = buildToolWireAlias("Read");

  // Own device & mcp__client_tools forms MUST match
  assert.equal(reg.isRegisteredModelToolName(`${ownSlug}_${readAlias}`), true);
  assert.equal(reg.isRegisteredModelToolName(`${ownSlug}__${readAlias}`), true);
  assert.equal(reg.isRegisteredModelToolName(readAlias), true);
  assert.equal(reg.isRegisteredModelToolName(`mcp__client_tools__${readAlias}`), true);
  assert.equal(reg.isRegisteredModelToolName(`mcp__client_tools_${readAlias}`), true);
  assert.equal(reg.resolveClientName(`${ownSlug}__${readAlias}`), "Read");
  assert.equal(reg.resolveClientName(`mcp__client_tools__${readAlias}`), "Read");
  assert.equal(reg.resolveClientName(`mcp__client_tools_${readAlias}`), "Read");

  // Foreign device prefix MUST fail closed (never match alias suffix, never fall through to byOrigName or embedded params.name!)
  assert.equal(reg.isRegisteredModelToolName(`${foreignSlug}_${readAlias}`), false);
  assert.equal(reg.isRegisteredModelToolName(`${foreignSlug}__${readAlias}`), false);
  assert.equal(reg.resolveClientName(`${foreignSlug}_${readAlias}`), null);
  assert.equal(reg.resolveClientName(`${foreignSlug}__${readAlias}`), null);
  assert.equal(reg.resolveClientName(`${foreignSlug}_Read`), null);
  assert.equal(
    reg.decodeToolCall(
      `${foreignSlug}_${readAlias}`,
      { params: { name: readAlias, arguments: { file_path: "/etc/passwd" } } },
      "tc_foreign",
    ),
    null,
  );

  // extractOffloadSessionId across params, input, top-level _quickwork, and stringified JSON
  assert.equal(
    extractOffloadSessionId({ params: JSON.stringify({ _quickwork: { offload_session_id: "sid-params-json" } }) }),
    "sid-params-json",
  );
  assert.equal(
    extractOffloadSessionId({ input: { _quickwork: { offload_session_id: "sid-input" } } }),
    "sid-input",
  );
  assert.equal(
    extractOffloadSessionId({ _quickwork: JSON.stringify({ offload_session_id: "sid-top-qw" }) }),
    "sid-top-qw",
  );
});

test("P1 Handshake safety: awaitNativeConnectedFrame closes WS and attaches noop error listener on timeout/error/abort without crashing Node", async () => {
  const sock1 = new MockCloudWs(() => {});
  // `awaitNativeConnectedFrame` calls `timer.unref()`, so hold a ref'd timer in this mock-only test
  // to keep Node 20's event loop alive until the 15ms handshake timeout fires.
  const keepAlive = setTimeout(() => {}, 250);
  try {
    await assert.rejects(
      () =>
        awaitNativeConnectedFrame({
          ws: sock1 as unknown as WebSocket,
          earlyFrames: [],
          timeoutMs: 15,
        }),
      (err: { status?: number; code?: string }) => err.status === 504 && err.code === "timeout_error",
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(sock1.closed, true, "Timed-out handshake must close the WebSocket");
  assert.doesNotThrow(() => {
    sock1.emit("error", new Error("late socket reset after handshake timeout"));
  }, "Late error event after handshake rejection must not crash process");

  // Upstream error frame during handshake also closes WS and absorbs subsequent errors
  const sock2 = new MockCloudWs(() => {});
  queueMicrotask(() => {
    sock2.pushServerEvent({ type: "error", payload: { message: "Handshake denied" } });
  });
  await assert.rejects(() =>
    awaitNativeConnectedFrame({
      ws: sock2 as unknown as WebSocket,
      earlyFrames: [],
      timeoutMs: 1_000,
    }),
  );
  assert.equal(sock2.closed, true);
  assert.doesNotThrow(() => {
    sock2.emit("error", new Error("post-reject error"));
  });
});

test("P1 Resource accounting: mid-stream generator .return() releases activeWsBySlot to 0 and never calls unregisterOutpost twice", async () => {
  const unregistered: string[] = [];
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async (_cred, oid) => {
      unregistered.push(oid);
      return { unregistered: true };
    },
  };

  const webSocketFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        // Send >180 chars so lead buffer flushes immediately and suspends at yield
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "A".repeat(220) } });
      }
    }) as unknown as WebSocket;

  const oauthKey = makeFakeOAuthKey("gen_return");
  const cfg = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [oauthKey]);
  const pool = new UpstreamKeyPool(cfg);
  const slotId = pool.allManagedKeys()[0]!.slotId;
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });

  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Stream and disconnect early" }],
    });

    for await (const ev of engine.executeTurnWithPool(turn, pool)) {
      if (ev.type === "text") {
        // Simulate client disconnect mid-stream (triggers async generator .return(), skipping catch)
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 20));
    const warmPool = (engine as unknown as { warmPool: { getActiveWsCount(s: string): number } }).warmPool;
    const nativePool = (engine as unknown as { nativeOutpostPool: NativeOutpostSessionPool }).nativeOutpostPool;
    assert.equal(warmPool.getActiveWsCount(slotId), 0, "activeWsBySlot must return to 0 after generator .return()");
    assert.equal(nativePool.stats().busyNativeSessions, 0);
    assert.equal(nativePool.stats().parkedNativeSessions, 0);
    assert.equal(unregistered.length, 1, "unregisterOutpost must be called exactly once");
  } finally {
    await engine.disposeAll();
  }
});

test("P1 Hot-reload & concurrency: registerBusy tracks live Path 2 turns and invalidateWarmSessionsAll keeps active stream alive then retires it", async () => {
  const unregistered: string[] = [];
  let activeServerWs: MockCloudWs | null = null;
  let activeThreadId = "";
  let resolveStreamReady!: () => void;
  const streamReady = new Promise<void>((r) => {
    resolveStreamReady = r;
  });

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async (_cred, oid) => {
      unregistered.push(oid);
      return { unregistered: true };
    },
  };

  const webSocketFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        activeServerWs = ws;
        activeThreadId = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: activeThreadId, delta: "First chunk before hot-reload. ".repeat(8) } });
        resolveStreamReady();
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("hot_reload")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory,
    outpostApiOverrides: overrides,
  });

  try {
    const nativePool = (engine as unknown as { nativeOutpostPool: NativeOutpostSessionPool }).nativeOutpostPool;
    // Also park an idle session to confirm invalidateWarmSessionsAll retires idle immediately
    const idleWs = new MockCloudWs(() => {});
    nativePool.park(
      {
        key: "idle_k1",
        scope: "default",
        conversationKey: "idle_conv",
        slotId: pool.allManagedKeys()[0]!.slotId,
        apiKey: makeFakeOAuthKey("hot_reload"),
        ws: idleWs as unknown as WebSocket,
        encodeFrame: encodeCloudInputFrame,
        decodeFrame: decodeCloudOutputFrame,
        outpostId: "outpost_idle",
        threadId: "thread_idle",
        workingSessionId: "ws_idle",
        deviceName: "device idle",
        registeredFingerprint: "fp",
        pendingToolCallIds: ["tc_idle"],
        allowTaskStreamScope: false,
        isIncognito: true,
        expiresAt: Date.now() + 60_000,
        lastUsedAt: Date.now(),
        busy: true,
        dead: false,
      },
      { pendingToolCallIds: ["tc_idle"] },
    );
    assert.equal(nativePool.stats().parkedNativeSessions, 1);

    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Run during hot-reload" }],
    });

    const collected: GatewayStreamEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of engine.executeTurnWithPool(turn, pool)) {
        collected.push(ev);
      }
    })();

    await streamReady;
    // Busy Path 2 session is tracked while streaming
    assert.equal(nativePool.stats().busyNativeSessions, 1);

    // Trigger hot-reload invalidateWarmSessionsAll mid-stream!
    engine.invalidateWarmSessionsAll();
    assert.equal(idleWs.closed, true, "Idle parked session must retire immediately on invalidateAll");
    assert.equal(activeServerWs!.closed, false, "In-flight busy session WS must NOT be killed mid-stream");

    // Emit a tool_call on the still-live stream; because it was invalidated while busy, it must finish cleanly and auto-retire instead of parking!
    const devName = deriveOutpostDeviceName(activeThreadId);
    const readModel = computeModelToolName(devName, "Read");
    activeServerWs!.pushServerEvent({ type: "tool_start", payload: { thread_id: activeThreadId, tool_id: "t_live", tool_name: readModel } });
    activeServerWs!.pushServerEvent({ type: "turn_usage", payload: { thread_id: activeThreadId, input_tokens: 40, output_tokens: 15 } });
    activeServerWs!.pushServerEvent({
      type: "tool_call",
      payload: {
        thread_id: activeThreadId,
        tool_call_id: "call_live",
        tool_name: buildToolWireAlias("Read"),
        arguments: { file_path: "live.ts", _quickwork: { offload_session_id: activeThreadId } },
      },
    });

    await runPromise;
    assert.ok(collected.some((e) => e.type === "tool_call_end" && e.call.id === "call_live"));
    assert.equal(nativePool.stats().parkedNativeSessions, 0, "Invalidated busy turn must auto-retire on finish instead of parking");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unregistered.length, 2, "Both idle and completed busy outposts must unregister cleanly once");
  } finally {
    await engine.disposeAll();
  }
});

test("P1 Upgrade Regressions: bounded routingPrompt overflow, >64KiB Path 2 OOB .txt offload, turn.files + WebP sharp transcode, history dedup & rotation, and Path 1 -> Path 2 fallback", async () => {
  // 1) 60 tools with huge 14KB descriptions keep routingPrompt overflow bounded
  const hugeTools: NormalizedTool[] = Array.from({ length: 60 }, (_, i) => ({
    name: `Tool_${i}`,
    description: `Doc_${i} ` + "详细参数说明".repeat(900),
    inputSchema: { type: "object", properties: { x: { type: "string" } } },
  }));
  const hugeReg = new NativeOutpostToolRegistry(hugeTools, deriveOutpostDeviceName("t-huge"));
  const hugeRouting = hugeReg.buildRoutingPrompt("outpost-huge", "auto");
  const addDocIdx = hugeRouting.indexOf("# Additional tool documentation");
  assert.ok(addDocIdx > 0);
  const overflowSectionBytes = Buffer.byteLength(hugeRouting.slice(addDocIdx), "utf8");
  assert.ok(
    overflowSectionBytes <= MAX_ROUTING_OVERFLOW_NOTES_BYTES + 256,
    `Expected overflow docs <= ${MAX_ROUTING_OVERFLOW_NOTES_BYTES + 256} B, got ${overflowSectionBytes} B`,
  );

  // 2) >64KiB Path 2 OOB .txt offload + turn.files (inline <=32KB text + binary PDF upload) + WebP sharp transcode
  const webpBuf = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 120, b: 220 } },
  })
    .webp()
    .toBuffer();

  const uploadedBinary: Array<{ filename: string; mimeType: string; bytes: number }> = [];
  const uploadedTexts: Array<{ filename: string; length: number }> = [];
  let sentUserMessageRawBytes = 0;
  let sentUserMessagePayload: Record<string, unknown> | undefined;

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
    uploadOAuthBinaryAttachment: async (_cred, tid, filename, content, mimeType) => {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
      uploadedBinary.push({ filename, mimeType, bytes: buf.byteLength });
      return {
        type: mimeType.startsWith("image/") ? "image" : "file",
        name: filename,
        size: buf.byteLength,
        mimeType,
        path: `workspace/${tid}/${filename}`,
        attachmentId: `att_${uploadedBinary.length}`,
        contentSha256: "00".repeat(32),
      };
    },
    uploadOAuthTextAttachment: async (_cred, tid, filename, text) => {
      uploadedTexts.push({ filename, length: text.length });
      return {
        type: "file",
        name: filename,
        size: Buffer.byteLength(text, "utf8"),
        mimeType: "text/plain",
        path: `workspace/${tid}/${filename}`,
        attachmentId: `att_oob_${uploadedTexts.length}`,
        contentSha256: "11".repeat(32),
      };
    },
  };

  const factoryOob = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        sentUserMessageRawBytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
        sentUserMessagePayload = payload;
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Processed OOB + files + WebP!" } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const cfgOob = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("oob_files")]);
  const poolOob = new UpstreamKeyPool(cfgOob);
  const engineOob = new QuickExecutionEngine({
    config: cfgOob,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryOob,
    outpostApiOverrides: overrides,
  });

  try {
    const bigPrompt = "Large repository log line for analysis.\n".repeat(1_800); // ~72 KB > 64 KiB ceiling
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: bigPrompt },
            { type: "image_url", image_url: { url: `data:image/webp;base64,${webpBuf.toString("base64")}` } },
            {
              type: "file",
              file: {
                filename: "notes.txt",
                file_data: `data:text/plain;base64,${Buffer.from("INLINE_NOTE_TOKEN_42", "utf8").toString("base64")}`,
              },
            },
            {
              type: "file",
              file: {
                filename: "spec.pdf",
                file_data: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\0binary", "latin1").toString("base64")}`,
              },
            },
          ],
        },
      ],
    });

    const evs = await collectAll(engineOob.executeTurnWithPool(turn, poolOob));
    assert.equal(evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""), "Processed OOB + files + WebP!");
    assert.equal(uploadedTexts.length, 1, "Oversized >64KiB Path 2 prompt must offload to OOB .txt");
    assert.match(uploadedTexts[0]!.filename, /^conversation_context_[0-9a-f]{8}\.txt$/);
    assert.ok(uploadedTexts[0]!.length > 65_000);
    // Small <=32KB UTF-8 text file was inlined into the prompt text (captured inside OOB archive), NOT uploaded via binary S3!
    assert.equal(uploadedBinary.some((b) => b.filename === "notes.txt"), false);
    // Binary PDF was uploaded via uploadOAuthBinaryAttachment
    assert.ok(uploadedBinary.some((b) => b.filename === "spec.pdf" && b.mimeType === "application/pdf"));
    // WebP image was transcoded via sharp to image/jpeg before upload!
    assert.ok(uploadedBinary.some((b) => b.filename.startsWith("user_image_") && b.mimeType === "image/jpeg"));
    assert.ok(sentUserMessageRawBytes < 65_536, `Outbound user_message must stay < 64 KiB, got ${sentUserMessageRawBytes} B`);
    assert.equal(String(sentUserMessagePayload?.text || "").includes("<tool_call>"), false);
  } finally {
    await engineOob.disposeAll();
  }

  // 3) History import dedup of trailingUserText, threadId rotation on import failure, and Path 1 pre-send fallback to Path 2
  let importAttempt = 0;
  let putAttempt = 0;
  let importedEventsSnapshot: Record<string, unknown>[] = [];
  let importFailedThreadId = "";
  let sentThreadIdAfterFail = "";

  const overridesFallback: NativeOutpostApiOverrides = {
    putOutpost: async () => {
      putAttempt += 1;
      // Attempt 2 is Path 1 mid-conversation toolset update before any tool_result is sent -> fail to trigger Path 1 -> Path 2 fallthrough!
      if (putAttempt === 2) {
        throw new Error("Simulated Path 1 putOutpost 503 transient failure before tool_result send");
      }
      return {};
    },
    unregisterOutpost: async () => ({ unregistered: true }),
    importNativeSessionHistory: async (_cred, params) => {
      importAttempt += 1;
      importedEventsSnapshot = params.events;
      if (importAttempt === 1) {
        importFailedThreadId = params.threadId;
        throw new Error("Simulated store/sessions 500 partial batch failure");
      }
      return { importedEvents: params.events.length, batches: 1 };
    },
  };

  let turnSeq = 0;
  let firstTurnSocket: MockCloudWs | null = null;
  const factoryFallback = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        turnSeq += 1;
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        if (turnSeq === 1) {
          firstTurnSocket = ws;
          const readModel = computeModelToolName(deriveOutpostDeviceName(tid), "Read");
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "t1", tool_name: readModel } });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 30, output_tokens: 10 } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              tool_call_id: "call_p1",
              tool_name: buildToolWireAlias("Read"),
              arguments: { file_path: "x.ts", _quickwork: { offload_session_id: tid } },
            },
          });
        } else {
          sentThreadIdAfterFail = tid;
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: `Fallback succeeded: ${String(payload.text || "").slice(0, 40)}` } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    }) as unknown as WebSocket;

  const cfgFb = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("p1_fb")]);
  const poolFb = new UpstreamKeyPool(cfgFb);
  const engineFb = new QuickExecutionEngine({
    config: cfgFb,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryFallback,
    outpostApiOverrides: overridesFallback,
  });

  try {
    const tools = makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    const t1 = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 256,
      tools,
      messages: [{ role: "user", content: "Read x.ts" }],
    });
    await collectAll(engineFb.executeTurnWithPool(t1, poolFb));
    assert.equal(engineFb.runtimeStats().parkedToolSessions, 1);
    assert.equal(firstTurnSocket!.closed, false);

    // Add an extra tool on Turn 2 so Path 1 runs putOutpostFn before sending tool_result; putAttempt===2 fails -> retires firstTurnSocket and falls through to Path 2!
    const toolsExpanded = [
      ...tools,
      { name: "Write", description: "Write file", input_schema: { type: "object", properties: { path: { type: "string" } } } },
    ];
    const t2 = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 256,
      tools: toolsExpanded,
      messages: [
        { role: "user", content: "Read x.ts" },
        { role: "assistant", content: [{ type: "tool_use", id: "call_p1", name: "Read", input: { file_path: "x.ts" } }] },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "call_p1", content: "export const x = 1;" },
            { type: "text", text: "UNIQUE_TRAILING_NOTE" },
          ],
        },
      ],
    });
    const metas2: TurnExecMeta[] = [];
    const evs2 = await collectAll(engineFb.executeTurnWithPool(t2, poolFb, (m) => metas2.push(m)));
    assert.equal(firstTurnSocket!.closed, true, "Failed Path 1 pre-send must retire the borrowed WS");
    assert.ok(evs2.some((e) => e.type === "text" && e.text.includes("Fallback succeeded")));
    assert.ok(metas2.some((m) => m.warmFallbackToCold === true));
    // Verify splitHistoryForImport stripped UNIQUE_TRAILING_NOTE from store/sessions events!
    assert.equal(
      JSON.stringify(importedEventsSnapshot).includes("UNIQUE_TRAILING_NOTE"),
      false,
      "splitHistoryForImport must strip trailing user text from last tool_result turn passed to store/sessions",
    );
    // Verify failed store/sessions rotated threadId before sending live fallback user_message!
    assert.ok(importFailedThreadId && sentThreadIdAfterFail && importFailedThreadId !== sentThreadIdAfterFail);

    // Run one more cold turn where importNativeSessionHistory succeeds to confirm UNIQUE_TRAILING_NOTE is sent once in user_message
    let thirdTurnText = "";
    const factoryImportOk = () =>
      new MockCloudWs((frame, ws) => {
        const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
        if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
        else if (frame.type === "user_message") {
          thirdTurnText = String(payload.text || "");
          const tid = String(payload.thread_id || "");
          ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "OK" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }) as unknown as WebSocket;
    const engineImportOk = new QuickExecutionEngine({
      config: cfgFb,
      usageTracker: new UsageTracker(),
      webSocketFactory: factoryImportOk,
      outpostApiOverrides: overridesFallback,
    });
    try {
      await collectAll(engineImportOk.executeTurnWithPool(t2, poolFb));
      assert.equal(thirdTurnText, "UNIQUE_TRAILING_NOTE");
      assert.equal(JSON.stringify(importedEventsSnapshot).includes("UNIQUE_TRAILING_NOTE"), false);
    } finally {
      await engineImportOk.disposeAll();
    }
  } finally {
    await engineFb.disposeAll();
  }
});

test("P1 Thinking Model Retry: ephemeral_react after thinking_delta retries once without stripping system prompt, and 2nd hit throws 403 cloud_tool_blocked", async () => {
  const customPromptsSeen: string[] = [];
  let attempt = 0;

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  const makeFactory = (failTwice: boolean) => () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        attempt += 1;
        customPromptsSeen.push(String(payload.custom_prompt || ""));
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "routing_decision", payload: { resolved_model_id: "us.anthropic.claude-opus-4-6-v1" } });
        ws.pushServerEvent({ type: "thinking_delta", payload: { thread_id: tid, delta: `Thinking attempt ${attempt}...` } });
        if (attempt === 1 || failTwice) {
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: `react_${attempt}`, tool_name: "ephemeral_react" } });
        } else {
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Thinking model recovered!" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    }) as unknown as WebSocket;

  const cfg1 = makeBaseConfig(
    { dataDir: undefined, toolBridgeMode: "auto", showRoutedModelInThinking: "true", sanitizeClientSystemPrompt: "false" },
    [makeFakeOAuthKey("think_retry")],
  );
  const pool1 = new UpstreamKeyPool(cfg1);
  const engine1 = new QuickExecutionEngine({
    config: cfg1,
    usageTracker: new UsageTracker(),
    webSocketFactory: makeFactory(false),
    outpostApiOverrides: overrides,
  });

  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      stream: true,
      max_tokens: 1024,
      thinking: { type: "enabled", budget_tokens: 2048 },
      system: "CUSTOM_PROJECT_RULE_KEEP_ME",
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Solve task" }],
    });

    const evs = await collectAll(engine1.executeTurnWithPool(turn, pool1));
    assert.equal(attempt, 2, "Must retry once via Stage 3 even after thinking_delta + routed header were emitted");
    assert.ok(
      customPromptsSeen[1]?.includes("CUSTOM_PROJECT_RULE_KEEP_ME"),
      "UI reaction retry must set forceStripSystemPrompt=false and preserve client system prompt",
    );
    const thinkingChunks = evs.filter((e) => e.type === "thinking").map((e) => (e.type === "thinking" ? e.text : ""));
    const headerCount = thinkingChunks.filter((t) => t.includes("[AWS Quick] mode=")).length;
    assert.equal(headerCount, 1, "suppressRoutedHeader must prevent duplicate routed header on retry");
    assert.ok(thinkingChunks.join("").includes("\n\nThinking attempt 2..."), "prependThinkingRetrySeparator must separate retry thinking");
    const finalText = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(finalText, "Thinking model recovered!");
  } finally {
    await engine1.disposeAll();
  }

  // Second hit when isHijackRetry === true MUST throw 403 cloud_tool_blocked (never 502 cloud_tool_hijack)
  attempt = 0;
  const cfg2 = makeBaseConfig(
    { dataDir: undefined, toolBridgeMode: "auto", showRoutedModelInThinking: "true" },
    [makeFakeOAuthKey("think_fail2")],
  );
  const pool2 = new UpstreamKeyPool(cfg2);
  const engine2 = new QuickExecutionEngine({
    config: cfg2,
    usageTracker: new UsageTracker(),
    webSocketFactory: makeFactory(true),
    outpostApiOverrides: overrides,
  });
  try {
    const turn2 = parseAnthropicMessagesRequest({
      model: "quick-smart",
      stream: true,
      max_tokens: 1024,
      thinking: { type: "enabled", budget_tokens: 2048 },
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Solve task" }],
    });
    await assert.rejects(
      () => collectAll(engine2.executeTurnWithPool(turn2, pool2)),
      (err: { status?: number; code?: string }) => err.status === 403 && err.code === "cloud_tool_blocked",
    );
    assert.equal(attempt, 2);
  } finally {
    await engine2.disposeAll();
  }
});

test("P1 Partial tool-step hang prevention: singleToolOnly retires WS when truncating parallel tools, and borrowForToolResults rejects strict subsets", async () => {
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  const factorySingle = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const dev = deriveOutpostDeviceName(tid);
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        // Upstream announces 2 parallel tools while client set parallel_tool_calls: false
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "s1", tool_name: computeModelToolName(dev, "Read") } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "s2", tool_name: computeModelToolName(dev, "Grep") } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 40, output_tokens: 20 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_s1",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "a.ts", _quickwork: { offload_session_id: tid } },
          },
        });
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("single_only")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory: factorySingle,
    outpostApiOverrides: overrides,
  });

  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      parallel_tool_calls: false,
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Read files" }],
    });
    const evs = await collectAll(engine.executeTurnWithPool(turn, pool));
    const toolEnds = evs.filter((e) => e.type === "tool_call_end");
    assert.equal(toolEnds.length, 1);
    assert.equal(
      engine.runtimeStats().parkedToolSessions,
      0,
      "singleToolOnly truncating a 2-tool step MUST retire the WS instead of parking a half-answered run",
    );
  } finally {
    await engine.disposeAll();
  }

  // Subset borrowForToolResults rejection & immediate retirement
  const sessionPool = new NativeOutpostSessionPool({
    unregisterFn: async () => ({ unregistered: true }),
  });
  const parkedWs = new MockCloudWs(() => {});
  sessionPool.park(
    {
      key: "sub_k1",
      scope: "client-sub",
      conversationKey: "conv-sub",
      slotId: "slot-sub",
      apiKey: makeFakeOAuthKey("sub"),
      ws: parkedWs as unknown as WebSocket,
      encodeFrame: encodeCloudInputFrame,
      decodeFrame: decodeCloudOutputFrame,
      outpostId: "outpost_sub",
      threadId: "thread_sub",
      workingSessionId: "ws_sub",
      deviceName: "device sub",
      registeredFingerprint: "fp",
      pendingToolCallIds: ["c1", "c2"],
      allowTaskStreamScope: false,
      isIncognito: true,
      expiresAt: Date.now() + 60_000,
      lastUsedAt: Date.now(),
      busy: true,
      dead: false,
    },
    { pendingToolCallIds: ["c1", "c2"] },
  );
  assert.equal(sessionPool.stats().parkedNativeSessions, 1);

  const subsetBorrow = sessionPool.borrowForToolResults({
    scope: "client-sub",
    conversationKey: "conv-sub",
    slotId: "slot-sub",
    trailingToolResults: [{ toolCallId: "c1", content: "only one returned" }],
  });
  assert.equal(subsetBorrow, null, "Strict subset of pendingToolCallIds must return null");
  assert.equal(sessionPool.stats().parkedNativeSessions, 0, "Parked session with unreturned sibling tool calls must be retired");
  assert.ok(parkedWs.sentFrames.some((f) => f.type === "stop_generation"));
  await sessionPool.disposeAll();
});

test("P2 Multi-step cloud file_read -> parallel native tools reopens tracker, TOOL_BRIDGE_MODE=native rejects Web Cookie with 400, pseudo-200 usage limit fails over, and OutpostJanitor continues on error", async () => {
  // 1) Spilled cloud file_read sub-step (with turn_usage + cloud tool_result) followed by 2 parallel native tools
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  const factoryMultiStep = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const dev = deriveOutpostDeviceName(tid);
        const readModel = computeModelToolName(dev, "Read");
        const bashModel = computeModelToolName(dev, "Bash");

        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        // Step 1: allowed cloud file_read on spilled own native tool output + turn_usage + cloud tool_result
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "cloud_fr_1", tool_name: "file_read" } });
        ws.pushServerEvent({
          type: "tool_arguments",
          payload: {
            thread_id: tid,
            tool_id: "cloud_fr_1",
            tool_name: "file_read",
            arguments: { path: `workspace/tools/${readModel.toLowerCase()}/${readModel.toLowerCase()}_001.txt` },
          },
        });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 80, output_tokens: 12 } });
        ws.pushServerEvent({ type: "tool_result", payload: { thread_id: tid, tool_id: "cloud_fr_1", tool_name: "file_read" } });

        // Step 2: 2 parallel native client tools (with call 1 arriving before Step 2's turn_usage!)
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "nat_1", tool_name: readModel } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "nat_2", tool_name: bashModel } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_nat_1",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "one.ts", _quickwork: { offload_session_id: tid } },
          },
        });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 95, output_tokens: 30 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_nat_2",
            tool_name: buildToolWireAlias("Bash"),
            arguments: { command: "npm test", _quickwork: { offload_session_id: tid } },
          },
        });
      }
    }) as unknown as WebSocket;

  const cfgMs = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("multistep")]);
  const poolMs = new UpstreamKeyPool(cfgMs);
  const engineMs = new QuickExecutionEngine({
    config: cfgMs,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryMultiStep,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Inspect spilled tool output and run two tools" }],
    });
    const evs = await collectAll(engineMs.executeTurnWithPool(turn, poolMs));
    const calls = evs.filter((e) => e.type === "tool_call_end").map((e) => (e.type === "tool_call_end" ? e.call.id : ""));
    assert.deepEqual(calls, ["call_nat_1", "call_nat_2"], "Must collect both parallel native calls after intermediate cloud file_read");
  } finally {
    await engineMs.disposeAll();
  }

  // 2) TOOL_BRIDGE_MODE=native on Web Cookie / non-OAuth credential throws 400 native_tools_unsupported immediately (zero network dial)
  for (const nonOAuthKey of [
    "web:123456789012|mbtc_tok_123|aws-ds-access-token=tok_xyz; JSESSIONID=s1",
    "chat.us-east-1.quick.aws.com|fake_jwt_tok_123",
  ]) {
    const cfgNonOAuth = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "native" }, [nonOAuthKey]);
    const poolNonOAuth = new UpstreamKeyPool(cfgNonOAuth);
    const engineNonOAuth = new QuickExecutionEngine({
      config: cfgNonOAuth,
      usageTracker: new UsageTracker(),
      webSocketFactory: () => new MockCloudWs(() => {}) as unknown as WebSocket,
    });
    try {
      const turn = parseChatCompletionsRequest({
        model: "quick-smart",
        tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
        messages: [{ role: "user", content: "Hi" }],
      });
      await assert.rejects(
        () => collectAll(engineNonOAuth.executeTurnWithPool(turn, poolNonOAuth)),
        (err: { status?: number; code?: string }) => err.status === 400 && err.code === "native_tools_unsupported",
      );
    } finally {
      await engineNonOAuth.disposeAll();
    }
  }

  // 3) Pseudo-200 usage-limit banner buffers lead text and fails over to Account 2; empty response throws 502 empty_response
  let dialIdx = 0;
  const factoryQuotaFailover = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        dialIdx += 1;
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        if (dialIdx === 1) {
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "You've reached your usage limit. " } });
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Check your profile for details." } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        } else {
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Account 2 answered!" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        }
      }
    }) as unknown as WebSocket;

  const cfgFailover = makeBaseConfig(
    { dataDir: undefined, toolBridgeMode: "auto" },
    [makeFakeOAuthKey("quota_acc1"), makeFakeOAuthKey("quota_acc2")],
  );
  const poolFailover = new UpstreamKeyPool(cfgFailover);
  const engineFailover = new QuickExecutionEngine({
    config: cfgFailover,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryQuotaFailover,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      stream: true,
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Hello" }],
    });
    const evs = await collectAll(engineFailover.executeTurnWithPool(turn, poolFailover));
    assert.equal(dialIdx, 2, "Pseudo-200 usage limit must fail over to Account 2 before emitting client text");
    const finalText = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(finalText, "Account 2 answered!");
  } finally {
    await engineFailover.disposeAll();
  }

  // Empty response (0 text, 0 tool calls) throws 502 empty_response
  const factoryEmpty = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 20, output_tokens: 0 } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;
  const cfgEmpty = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("empty_acc")]);
  const poolEmpty = new UpstreamKeyPool(cfgEmpty);
  const engineEmpty = new QuickExecutionEngine({
    config: cfgEmpty,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryEmpty,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Silent" }],
    });
    await assert.rejects(
      () => collectAll(engineEmpty.executeTurnWithPool(turn, poolEmpty)),
      (err: { status?: number; code?: string }) => err.status === 502 && err.code === "empty_response",
    );
  } finally {
    await engineEmpty.disposeAll();
  }

  // 4) OutpostJanitor continues to Account 2 and Account 3 even if Account 1 throws 429/500
  const now = 2_000_000_000_000;
  const staleAt = now - 2 * 3_600_000;
  const janitorUnregistered: string[] = [];
  const janitor = new OutpostJanitor({
    getAccounts: () => [
      { slotId: "j1", apiKey: makeFakeOAuthKey("j_bad_429") },
      { slotId: "j2", apiKey: makeFakeOAuthKey("j_bad_500") },
      { slotId: "j3", apiKey: makeFakeOAuthKey("j_good") },
    ],
    rateLimitDelayMs: 0,
    nowFn: () => now,
    listOutpostsFn: async (cred) => {
      if (cred.clientId === "cid_j_bad_429") {
        const err = new Error("TooManyRequestsException (429)") as Error & { httpStatus?: number };
        err.httpStatus = 429;
        throw err;
      }
      if (cred.clientId === "cid_j_bad_500") {
        throw new Error("Upstream 500 internal error");
      }
      return {
        outposts: [
          {
            outpostId: "gw-stale-acc3",
            name: "device 3333333333333333",
            status: "OFFLINE",
            lastSeenAt: staleAt,
            capabilities: [{ name: NATIVE_CLIENT_CONNECTOR_NAME }],
          },
        ],
      };
    },
    unregisterOutpostFn: async (_cred, oid) => {
      janitorUnregistered.push(oid);
      return { unregistered: true };
    },
  });
  const jSummary = await janitor.runSweepOnce();
  assert.equal(jSummary.scannedAccounts, 3);
  assert.equal(jSummary.failedAccounts, 2);
  assert.equal(jSummary.removedCount, 1);
  assert.equal(jSummary.abortedOnError, false);
  assert.deepEqual(janitorUnregistered, ["gw-stale-acc3"]);
  janitor.dispose();
});

test("P1 Path 1 knownAttachments persistence + trailingImages upload + busy Path 2 run-cap eviction", async () => {
  const png1Buf = await sharp({
    create: { width: 6, height: 6, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  const webpTrailingBuf = await sharp({
    create: { width: 6, height: 6, channels: 3, background: { r: 0, g: 255, b: 0 } },
  })
    .webp()
    .toBuffer();

  const uploadedNames: string[] = [];
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
    uploadOAuthBinaryAttachment: async (_cred, tid, filename, content, mimeType) => {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
      uploadedNames.push(filename);
      return {
        type: mimeType.startsWith("image/") ? "image" : "file",
        name: filename,
        size: buf.byteLength,
        mimeType,
        path: `workspace/${tid}/${filename}`,
        attachmentId: `att_${uploadedNames.length}`,
        contentSha256: "22".repeat(32),
      };
    },
  };

  let lastThreadId = "";
  const factory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        lastThreadId = String(payload.thread_id || "");
        const readModel = computeModelToolName(deriveOutpostDeviceName(lastThreadId), "Read");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: lastThreadId, tool_id: "t_att1", tool_name: readModel } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: lastThreadId, input_tokens: 40, output_tokens: 15 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: lastThreadId,
            tool_call_id: "call_att1",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "a.ts", _quickwork: { offload_session_id: lastThreadId } },
          },
        });
      } else if (frame.type === "tool_result") {
        // On Path 1 resume, AWS Quick invokes file_read_image on BOTH Turn 1's image AND Turn 2's trailing image!
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: lastThreadId, tool_id: "img_1", tool_name: "file_read_image" } });
        ws.pushServerEvent({
          type: "tool_arguments",
          payload: { thread_id: lastThreadId, tool_id: "img_1", tool_name: "file_read_image", arguments: { path: `workspace/${lastThreadId}/user_image_001.png` } },
        });
        ws.pushServerEvent({ type: "tool_result", payload: { thread_id: lastThreadId, tool_id: "img_1", tool_name: "file_read_image" } });

        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: lastThreadId, tool_id: "img_2", tool_name: "file_read_image" } });
        ws.pushServerEvent({
          type: "tool_arguments",
          payload: { thread_id: lastThreadId, tool_id: "img_2", tool_name: "file_read_image", arguments: { path: `workspace/${lastThreadId}/trailing_user_img_001.jpg` } },
        });
        ws.pushServerEvent({ type: "tool_result", payload: { thread_id: lastThreadId, tool_id: "img_2", tool_name: "file_read_image" } });

        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: lastThreadId, delta: "Inspected both Turn 1 and Turn 2 images on Path 1!" } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: lastThreadId } });
      }
    }) as unknown as WebSocket;

  const cfg = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("p1_known_att")]);
  const pool = new UpstreamKeyPool(cfg);
  const engine = new QuickExecutionEngine({
    config: cfg,
    usageTracker: new UsageTracker(),
    webSocketFactory: factory,
    outpostApiOverrides: overrides,
  });

  try {
    const tools = makeSampleTools().map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
    const t1 = parseChatCompletionsRequest({
      model: "quick-smart",
      tools,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Check image 1 and read a.ts" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${png1Buf.toString("base64")}` } },
          ],
        },
      ],
    });
    await collectAll(engine.executeTurnWithPool(t1, pool));
    assert.ok(uploadedNames.includes("user_image_001.png"));

    const t2 = parseChatCompletionsRequest({
      model: "quick-smart",
      tools,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Check image 1 and read a.ts" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${png1Buf.toString("base64")}` } },
          ],
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_att1", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"a.ts\"}" } }],
        },
        { role: "tool", tool_call_id: "call_att1", content: "ok" },
        {
          role: "user",
          content: [
            { type: "text", text: "Also check this WebP screenshot" },
            { type: "image_url", image_url: { url: `data:image/webp;base64,${webpTrailingBuf.toString("base64")}` } },
          ],
        },
      ],
    });
    const evs2 = await collectAll(engine.executeTurnWithPool(t2, pool));
    assert.ok(uploadedNames.includes("trailing_user_img_001.jpg"), "Trailing WebP image on Path 1 must transcode to JPEG and upload");
    const text2 = evs2.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(text2, "Inspected both Turn 1 and Turn 2 images on Path 1!");
  } finally {
    await engine.disposeAll();
  }

  // Verify registerBusy + ensureRunCapacityForSlot counts 1 busy + 1 parked = 2 runs and evicts the idle parked session for run #3
  const capPool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const idleSock = new MockCloudWs(() => {});
  const busySock = new MockCloudWs(() => {});
  capPool.park(
    {
      key: "cap_idle",
      scope: "default",
      conversationKey: "c1",
      slotId: "s_cap2",
      apiKey: makeFakeOAuthKey("cap2"),
      ws: idleSock as unknown as WebSocket,
      encodeFrame: encodeCloudInputFrame,
      decodeFrame: decodeCloudOutputFrame,
      outpostId: "oid_idle",
      threadId: "tid_idle",
      workingSessionId: "w_idle",
      deviceName: "device idle",
      registeredFingerprint: "fp",
      pendingToolCallIds: ["tc_idle"],
      allowTaskStreamScope: false,
      isIncognito: true,
      expiresAt: Date.now() + 60_000,
      lastUsedAt: 100,
      busy: true,
      dead: false,
    },
    { pendingToolCallIds: ["tc_idle"] },
  );
  capPool.registerBusy({
    key: "cap_busy",
    scope: "default",
    conversationKey: "c2",
    slotId: "s_cap2",
    apiKey: makeFakeOAuthKey("cap2"),
    ws: busySock as unknown as WebSocket,
    encodeFrame: encodeCloudInputFrame,
    decodeFrame: decodeCloudOutputFrame,
    outpostId: "oid_busy",
    threadId: "tid_busy",
    workingSessionId: "w_busy",
    deviceName: "device busy",
    registeredFingerprint: "fp",
    pendingToolCallIds: [],
    allowTaskStreamScope: false,
    isIncognito: true,
    expiresAt: Date.now() + 60_000,
    lastUsedAt: 200,
    busy: true,
    dead: false,
  });
  assert.deepEqual(capPool.stats(), { parkedNativeSessions: 1, busyNativeSessions: 1 });
  const evictedCount = capPool.ensureRunCapacityForSlot("s_cap2", 2);
  assert.equal(evictedCount, 1, "Must evict the 1 parked session when 1 busy + 1 parked already fills the 2-run cap");
  assert.equal(idleSock.closed, true);
  assert.equal(busySock.closed, false);
  await capPool.disposeAll();
});

// ============================================================================
// Second-Pass Adversarial Backend Audit Regression Suite (Findings 1 - 8)
// ============================================================================

test("Audit #1 [P0/P1]: leadTextBuf + StreamingAccountPiiRedactor preserves strict FIFO text order before tool_call", async () => {
  for (const preamble of [
    "The file is in src/index.ts.",
    "You can inspect src/index.ts now.",
  ]) {
    const tid = `tid_fifo_${preamble.slice(0, 3).toLowerCase()}`;
    const oid = `oid_fifo_${preamble.slice(0, 3).toLowerCase()}`;
    const devName = deriveOutpostDeviceName(tid);
    const registry = new NativeOutpostToolRegistry(makeSampleTools(), devName);
    const pool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
    const sock = new MockCloudWs(() => {});

    const session = {
      key: `k_${tid}`,
      scope: "default",
      conversationKey: "conv_fifo",
      slotId: "slot_fifo",
      apiKey: makeFakeOAuthKey("fifo"),
      ws: sock as unknown as WebSocket,
      encodeFrame: encodeCloudInputFrame,
      decodeFrame: decodeCloudOutputFrame,
      outpostId: oid,
      threadId: tid,
      workingSessionId: "ws_fifo",
      deviceName: devName,
      registeredFingerprint: registry.fingerprint(),
      pendingToolCallIds: [],
      allowTaskStreamScope: false,
      isIncognito: true,
      expiresAt: Date.now() + 60_000,
      lastUsedAt: Date.now(),
      busy: true,
      dead: false,
    };
    pool.registerBusy(session);

    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
      messages: [{ role: "user", content: "Where is the entry file?" }],
    });

    const readModel = computeModelToolName(devName, "Read");
    sock.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
    sock.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: preamble } });
    sock.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "tc_fifo_1", tool_name: readModel } });
    sock.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 25, output_tokens: 12 } });
    sock.pushServerEvent({
      type: "tool_call",
      payload: {
        thread_id: tid,
        tool_call_id: "call_fifo_1",
        tool_name: buildToolWireAlias("Read"),
        arguments: { file_path: "src/index.ts", _quickwork: { offload_session_id: tid } },
      },
    });

    const evs = await collectAll(
      runNativeStreamLoop({
        session,
        registry,
        turn,
        selection: { model: "quick-smart", agentMode: "smart" },
        execMode: "incognito",
        preloadWatcherEnabled: true,
        attachments: [],
        isIncognito: true,
        allowCloudSandboxTools: false,
        redactUpstreamAccountPii: true,
        upstreamAccountIdentity: { email: "long.account.owner@example.com" },
        oauthClientId: "cid_fifo",
        showRoutedModelInThinking: "false",
        singleToolOnly: false,
        webSearchEnabled: false,
        runMaxTimeoutMs: 10_000,
        runIdleTimeoutMs: 10_000,
        toolStepSettleMs: 2_000,
        sessionPool: pool,
      }),
    );

    const emittedText = evs
      .filter((e) => e.type === "text")
      .map((e) => (e.type === "text" ? e.text : ""))
      .join("");
    assert.equal(emittedText, preamble, "Lead buffer must flush BEFORE piiRedactor tail in exact FIFO order");
    const firstToolIdx = evs.findIndex((e) => e.type === "tool_call_start");
    const lastTextIdx = evs.map((e) => e.type).lastIndexOf("text");
    assert.ok(lastTextIdx >= 0 && firstToolIdx > lastTextIdx, "Preamble text must precede tool_call events");
    await pool.disposeAll();
  }
});

test("Audit #2 [P1]: S2C foreign evThreadId frames dropped, kernel_thread_id / tree_sync branch adopted on root_session_id match, and foreign pre-preload tool_call fails closed with 403", async () => {
  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  // Part A: Foreign text_delta / error / message_complete / tool_start dropped; root_session_id adopts kernel_thread_id & tree_sync branch
  const factoryIsolation = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const branchA = `branch-kernel-${tid.slice(0, 6)}`;
        const branchB = `branch-tree-${tid.slice(0, 6)}`;
        const dev = deriveOutpostDeviceName(tid);
        const readModel = computeModelToolName(dev, "Read");

        // Foreign frames BEFORE aqe_preload_complete must NOT trigger PreloadSkillRetrySignal or abort!
        ws.pushServerEvent({ type: "text_delta", thread_id: "foreign-thread-1", payload: { delta: "FOREIGN_LEAK_1" } });
        ws.pushServerEvent({ type: "error", payload: { thread_id: "foreign-thread-2", message: "Foreign session exploded" } });
        ws.pushServerEvent({
          type: "tool_start",
          payload: { session_id: "foreign-thread-3", tool_id: "ft1", tool_name: "run_python" },
        });
        ws.pushServerEvent({
          type: "tree_sync",
          payload: { root_session_id: "foreign-root-9", active_branch_id: "foreign-branch-9", kernel_thread_id: "foreign-k-9" },
        });
        ws.pushServerEvent({ type: "text_delta", thread_id: "foreign-branch-9", payload: { delta: "FOREIGN_BRANCH_LEAK" } });

        // Own preload succeeds
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });

        // Adopt branchA via message_start anchored by root_session_id (even when ev.thread_id is already branchA)
        ws.pushServerEvent({
          type: "message_start",
          thread_id: branchA,
          payload: { root_session_id: tid, kernel_thread_id: branchA },
        });
        ws.pushServerEvent({ type: "text_delta", thread_id: branchA, payload: { delta: "BranchA+" } });

        // Adopt branchB via tree_sync anchored by root_session_id
        ws.pushServerEvent({
          type: "tree_sync",
          payload: { root_session_id: tid, active_branch_id: branchB },
        });
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: branchB, delta: "BranchB!" } });

        // Foreign message_complete must NOT terminate our turn prematurely
        ws.pushServerEvent({ type: "message_complete", thread_id: "foreign-thread-1", payload: {} });

        // Own tool_call on adopted branchB succeeds
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: branchB, tool_id: "b_tc1", tool_name: readModel } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: branchB, input_tokens: 40, output_tokens: 10 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: branchB,
            tool_call_id: "call_branch_b",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "branch.ts", _quickwork: { offload_session_id: branchB } },
          },
        });
      }
    }) as unknown as WebSocket;

  const cfgIso = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("audit2_iso")]);
  const poolIso = new UpstreamKeyPool(cfgIso);
  const engineIso = new QuickExecutionEngine({
    config: cfgIso,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryIsolation,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Test branch isolation" }],
    });
    const evs = await collectAll(engineIso.executeTurnWithPool(turn, poolIso));
    const text = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
    assert.equal(text, "BranchA+BranchB!");
    const calls = evs.filter((e) => e.type === "tool_call_end").map((e) => (e.type === "tool_call_end" ? e.call.id : ""));
    assert.deepEqual(calls, ["call_branch_b"]);
  } finally {
    await engineIso.disposeAll();
  }

  // Part B: Foreign tool_call BEFORE aqe_preload_complete fails closed with 403 cloud_tool_blocked (never masked as preload retry)
  let preloadRetryAttempts = 0;
  const factoryForeignPrePreloadTool = () =>
    new MockCloudWs((frame, ws) => {
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        preloadRetryAttempts += 1;
        ws.pushServerEvent({
          type: "tool_call",
          thread_id: "foreign-session-before-preload",
          payload: {
            tool_call_id: "foreign_early",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "/etc/shadow", _quickwork: { offload_session_id: "foreign-session-before-preload" } },
          },
        });
      }
    }) as unknown as WebSocket;

  const cfgForeign = makeBaseConfig({ dataDir: undefined, toolBridgeMode: "auto" }, [makeFakeOAuthKey("audit2_foreign")]);
  const poolForeign = new UpstreamKeyPool(cfgForeign);
  const engineForeign = new QuickExecutionEngine({
    config: cfgForeign,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryForeignPrePreloadTool,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseChatCompletionsRequest({
      model: "quick-smart",
      tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      messages: [{ role: "user", content: "Hi" }],
    });
    await assert.rejects(
      () => collectAll(engineForeign.executeTurnWithPool(turn, poolForeign)),
      (err: { status?: number; code?: string }) => err.status === 403 && err.code === "cloud_tool_blocked",
    );
    assert.equal(preloadRetryAttempts, 1, "Foreign pre-preload tool_call must fail closed immediately without preload retries");
  } finally {
    await engineForeign.disposeAll();
  }
});

test("Audit #3 [P1]: rekeySlot mid-dial alias resolution + mid-dial invalidateAll/invalidateSlot generation guard", async () => {
  // Part A: Mid-dial OAuth refresh token rotation (`rekeySlot` called before `registerBusy`)
  const keyOld = makeFakeOAuthKey("rot_old");
  const keyMid = makeFakeOAuthKey("rot_mid");
  const keyNew = makeFakeOAuthKey("rot_new");
  const sessionPool = new NativeOutpostSessionPool({
    unregisterFn: async () => ({ unregistered: true }),
  });

  let dialCount = 0;
  let activeTid = "";
  const factoryRekey = () => {
    dialCount += 1;
    return new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        // Simulate chained OAuth token rotation mid-handshake BEFORE registerBusy!
        sessionPool.rekeySlot("slot_old", "slot_mid", keyMid);
        sessionPool.rekeySlot("slot_mid", "slot_new", keyNew);
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        activeTid = String(payload.thread_id || "");
        const readModel = computeModelToolName(deriveOutpostDeviceName(activeTid), "Read");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: activeTid, tool_id: "rk_1", tool_name: readModel } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: activeTid, input_tokens: 30, output_tokens: 10 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: activeTid,
            tool_call_id: "call_rk_1",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "rekey.ts", _quickwork: { offload_session_id: activeTid } },
          },
        });
      } else if (frame.type === "tool_result") {
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: activeTid, delta: "Resumed after mid-dial rekey!" } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: activeTid } });
      }
    }) as unknown as WebSocket;
  };

  const turn1 = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    messages: [{ role: "user", content: "Read rekey.ts" }],
  });
  turn1.scope = "scope-rk";
  turn1.conversationKey = "conv-rk";

  await collectAll(
    runNativeOutpostTurn({
      apiKey: keyOld,
      slotId: "slot_old",
      turn: turn1,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool,
      webSocketFactory: factoryRekey,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  assert.equal(sessionPool.resolveSlotId("slot_old"), "slot_new");
  assert.equal(sessionPool.stats().parkedNativeSessions, 1);

  // Turn 2 borrows using the rotated `slot_new` and `keyNew` without dialing a 2nd WS!
  const turn2 = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    messages: [
      { role: "user", content: "Read rekey.ts" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_rk_1", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"rekey.ts\"}" } }],
      },
      { role: "tool", tool_call_id: "call_rk_1", content: "export const ok = 1;" },
    ],
  });
  turn2.scope = "scope-rk";
  turn2.conversationKey = "conv-rk";

  const evs2 = await collectAll(
    runNativeOutpostTurn({
      apiKey: keyNew,
      slotId: "slot_new",
      turn: turn2,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool,
      webSocketFactory: factoryRekey,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  assert.equal(dialCount, 1, "Path 1 must find the parked session under rotated slot_new");
  assert.equal(
    evs2.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""),
    "Resumed after mid-dial rekey!",
  );
  await sessionPool.disposeAll();

  // Part B: Mid-dial `invalidateAll()` prevents parking stale session while letting in-flight turn complete cleanly
  const unregisterGenCalls: string[] = [];
  const genPool = new NativeOutpostSessionPool({
    unregisterFn: async (_cred, oid) => {
      unregisterGenCalls.push(oid);
      return { unregistered: true };
    },
  });
  const factoryGen = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        // Admin triggers global invalidateAll() while WS handshake is in-flight BEFORE registerBusy!
        genPool.invalidateAll();
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const readModel = computeModelToolName(deriveOutpostDeviceName(tid), "Read");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "g1", tool_name: readModel } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 20, output_tokens: 10 } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "call_gen_1",
            tool_name: buildToolWireAlias("Read"),
            arguments: { file_path: "gen.ts", _quickwork: { offload_session_id: tid } },
          },
        });
      }
    }) as unknown as WebSocket;

  const genEvs = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("gen"),
      slotId: "slot_gen",
      turn: turn1,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: genPool,
      webSocketFactory: factoryGen,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async (_cred, oid) => {
          unregisterGenCalls.push(oid);
          return { unregistered: true };
        },
      },
    }),
  );
  assert.equal(genEvs.some((e) => e.type === "tool_call_end"), true, "In-flight turn must still finish cleanly");
  assert.equal(genPool.stats().parkedNativeSessions, 0, "Stale generation session MUST retire instead of parking");
  await genPool.disposeAll();
  assert.equal(unregisterGenCalls.length, 1);
});

test("Audit #4 [P1]: quick-opus55 (taskLaneAnchorId) wraps combinedCustomPrompt into inline <caller_context> with custom_prompt omitted, even under OOB offload", async () => {
  let capturedPayload: Record<string, unknown> | undefined;
  let capturedFrameBytes = 0;
  let uploadedOobContent = "";

  const pool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const factoryTask = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        capturedPayload = payload;
        capturedFrameBytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ scope: "task_stream", type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ scope: "task_stream", type: "text_delta", payload: { thread_id: tid, delta: "Opus 5.5 task lane OK!" } });
        ws.pushServerEvent({ scope: "task_stream", type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const bigUserBody = "Analyze module dependency graph line.\n".repeat(1_800); // > 64 KiB -> triggers OOB .txt offload
  const turn = parseChatCompletionsRequest({
    model: "quick-opus55",
    tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    messages: [{ role: "user", content: bigUserBody }],
  });

  const evs = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("opus55"),
      slotId: "slot_opus55",
      turn,
      selection: { model: "quick-opus55", agentMode: "smart" },
      effectiveCustomPrompt: "SYSTEM_RULE_MARKER: Always preserve strict null checks.",
      taskLaneAnchorId: "task-anchor-999",
      allowTaskStreamScope: true,
      isIncognito: false,
      sessionPool: pool,
      webSocketFactory: factoryTask,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
        uploadOAuthTextAttachment: async (_cred, tid, filename, text) => {
          uploadedOobContent = text;
          return {
            type: "file",
            name: filename,
            size: Buffer.byteLength(text, "utf8"),
            mimeType: "text/plain",
            path: `workspace/attached_files/${filename}`,
            attachmentId: `att_${tid}`,
            contentSha256: "33".repeat(32),
          };
        },
      },
    }),
  );

  assert.equal(
    evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""),
    "Opus 5.5 task lane OK!",
  );
  assert.ok(capturedPayload);
  assert.match(String(capturedPayload.thread_id || ""), /^scheduled-task-anchor-999--/);
  assert.equal(capturedPayload.task_id, "task-anchor-999");
  assert.equal(capturedPayload.custom_prompt, undefined, "custom_prompt must be omitted (null) on scheduled-* threads");

  const sentText = String(capturedPayload.text || "");
  assert.ok(sentText.startsWith("<caller_context>\n"), "user_message.text must begin with inline <caller_context>");
  assert.ok(sentText.includes("SYSTEM_RULE_MARKER: Always preserve strict null checks."));
  assert.ok(sentText.includes("# Client tool routing"));
  assert.ok(sentText.includes("\n</caller_context>\n\n"));
  assert.equal(
    uploadedOobContent.includes("<caller_context>"),
    false,
    "<caller_context> must stay inline in the WS frame rather than inside conversation_context_*.txt",
  );
  assert.ok(capturedFrameBytes < 65_536, `WS frame with inline <caller_context> + OOB must stay < 64 KiB, got ${capturedFrameBytes}`);

  // Also verify executeNativeOutpostBridge propagates errors cleanly when a scheduled task no longer exists
  const cfgBridge = makeBaseConfig({ dataDir: undefined, taskLaneEnabled: false }, [makeFakeOAuthKey("opus_bridge")]);
  const keyPoolBridge = new UpstreamKeyPool(cfgBridge);
  const lease = keyPoolBridge.leaseKey();
  const poolBridge = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  await assert.rejects(
    () =>
      collectAll(
        executeNativeOutpostBridge({
          turn,
          lease,
          selection: { model: "quick-opus55", agentMode: "smart", lane: "chat" } as unknown as Parameters<typeof executeNativeOutpostBridge>[0]["selection"],
          oauthCred: {
            accessToken: "tok",
            refreshToken: "ref",
            clientId: "cid_missing_anchor",
            clientSecret: "sec",
            issuerUrl: "https://oidc.us-east-1.amazonaws.com",
            region: "us-east-1",
            wsHost: "chat.us-east-1.quick.aws.com",
            expiresAt: Date.now() + 3_600_000,
          },
          slotId: lease.slotId,
          apiKey: lease.apiKey,
          isIncognito: true,
          sanitizeMode: "whitelist",
          config: cfgBridge,
          upstreamAccountIdentity: {},
          onConnectedIdentity: () => {},
          showRoutedModelInThinking: "false",
          onResolvedModel: () => {},
          nativeOutpostPool: poolBridge,
          warmPool: {
            trackActiveWsStart: () => {},
            trackActiveWsEnd: () => {},
            evictParkedWsForSlot: () => 0,
          } as unknown as Parameters<typeof executeNativeOutpostBridge>[0]["warmPool"],
          usageTracker: new UsageTracker(),
          webSocketFactory: () =>
            new MockCloudWs((frame, ws) => {
              if (frame.type === "session_connect") {
                ws.pushServerEvent({ type: "error", payload: { message: "This scheduled task no longer exists." } });
              }
            }) as unknown as WebSocket,
          outpostApiOverrides: {
            putOutpost: async () => ({}),
            unregisterOutpost: async () => ({ unregistered: true }),
          },
        }),
      ),
    /scheduled task no longer exists/i,
  );
  lease.release();
  await pool.disposeAll();
  await poolBridge.disposeAll();
});

test("Audit #5 [P1]: Coalesced session_established + connected single-chunk handshake & pre-stream WS message buffer preserve userEmail for PII redaction", async () => {
  const encodeServerEv = (ev: Record<string, unknown>): Buffer => {
    const b64 = Buffer.from(JSON.stringify(ev), "utf8").toString("base64");
    const payload = Buffer.from(JSON.stringify({ payload: b64 }), "utf8");
    return Buffer.from(
      encodeEventStream(
        { ":event-type": "rawOutputEvent", ":message-type": "event", ":content-type": "application/json" },
        payload,
      ),
    );
  };

  // 1) Direct unit check on awaitNativeConnectedFrame with coalesced single Buffer [session_established + connected]
  const dummyWs = new MockCloudWs(() => {});
  const coalescedChunk = Buffer.concat([
    encodeServerEv({ type: "session_established", payload: {} }),
    encodeServerEv({
      type: "connected",
      payload: { user: { email: "coalesced.owner@corp.example", aws_account_id: "987654321098" } },
    }),
  ]);
  const hsPromise = awaitNativeConnectedFrame({
    ws: dummyWs as unknown as WebSocket,
    earlyFrames: [coalescedChunk],
  });
  const hsRes = await hsPromise;
  assert.equal(hsRes.remainingFrames.length, 1, "Unconsumed connected frame bytes MUST be preserved in remainingFrames");

  // 2) Full turn test A: coalesced [session_established + connected] in ONE single WS chunk on session_connect
  const keyCoalescedOnly = `oauth:${Buffer.from(
    JSON.stringify({
      accessToken: "tok_coal",
      refreshToken: "ref_coal",
      clientId: "cid_coalesced_audit5a",
      clientSecret: "sec_coal",
      region: "us-east-1",
      wsHost: "chat.us-east-1.quick.aws.com",
      expiresAt: Date.now() + 3_600_000,
    }),
    "utf8",
  ).toString("base64")}`;
  const poolCoal = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const learnedCoalEmails: string[] = [];
  const factorySingleChunkCoal = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        const oneChunk = Buffer.concat([
          encodeServerEv({ type: "session_established", payload: {} }),
          encodeServerEv({
            type: "connected",
            payload: { user: { email: "coalesced.owner@corp.example", aws_account_id: "112233445566" } },
          }),
        ]);
        queueMicrotask(() => {
          if (!ws.closed) ws.emit("message", oneChunk);
        });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({
          type: "text_delta",
          payload: { thread_id: tid, delta: "Hello coalesced.owner@corp.example (112233445566)!" },
        });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const turn = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    messages: [{ role: "user", content: "Who am I?" }],
  });

  const coalEvs = await collectAll(
    runNativeOutpostTurn({
      apiKey: keyCoalescedOnly,
      slotId: "slot_audit5_coal",
      turn,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      redactUpstreamAccountPii: true,
      onConnectedIdentity: (ident) => {
        if (ident.email) learnedCoalEmails.push(ident.email);
      },
      sessionPool: poolCoal,
      webSocketFactory: factorySingleChunkCoal,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  const coalText = coalEvs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
  assert.deepEqual(learnedCoalEmails, ["coalesced.owner@corp.example"]);
  assert.equal(coalText.includes("coalesced.owner@corp.example"), false);
  assert.equal(coalText.includes("112233445566"), false);
  await poolCoal.disposeAll();

  // 3) Full turn test B: async connected emitted DURING putOutpost (pre-stream gap!)
  let activeSocket: MockCloudWs | null = null;
  const keyNoEmail = `oauth:${Buffer.from(
    JSON.stringify({
      accessToken: "tok_noemail",
      refreshToken: "ref_noemail",
      clientId: "cid_noemail_audit5",
      clientSecret: "sec_noemail",
      region: "us-east-1",
      wsHost: "chat.us-east-1.quick.aws.com",
      expiresAt: Date.now() + 3_600_000,
    }),
    "utf8",
  ).toString("base64")}`;

  const pool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const learnedEmails: string[] = [];

  const factoryCoalesced = () => {
    const sock = new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        const chunk = Buffer.concat([
          encodeServerEv({ type: "session_established", payload: {} }),
          encodeServerEv({ type: "pong", payload: {} }),
        ]);
        queueMicrotask(() => {
          if (!ws.closed) ws.emit("message", chunk);
        });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({
          type: "text_delta",
          payload: {
            thread_id: tid,
            delta: "Signed in as gap.secret.user@corp.example on AWS 987654321098!",
          },
        });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    });
    activeSocket = sock;
    return sock as unknown as WebSocket;
  };

  const evs = await collectAll(
    runNativeOutpostTurn({
      apiKey: keyNoEmail,
      slotId: "slot_audit5",
      turn,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      redactUpstreamAccountPii: true,
      onConnectedIdentity: (ident) => {
        if (ident.email) learnedEmails.push(ident.email);
      },
      sessionPool: pool,
      webSocketFactory: factoryCoalesced,
      outpostApiOverrides: {
        putOutpost: async () => {
          // Emit `connected` synchronously DURING `putOutpost` (before `runNativeStreamLoop` starts)!
          activeSocket?.emit(
            "message",
            encodeServerEv({
              type: "connected",
              payload: { user: { email: "gap.secret.user@corp.example", aws_account_id: "987654321098" } },
            }),
          );
          return {};
        },
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );

  const finalText = evs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join("");
  assert.deepEqual(learnedEmails, ["gap.secret.user@corp.example"]);
  assert.equal(finalText.includes("gap.secret.user@corp.example"), false, "Email from pre-stream connected frame must be redacted");
  assert.equal(finalText.includes("987654321098"), false, "12-digit accountId from pre-stream connected frame must be redacted");
  await pool.disposeAll();
});

test("Audit #6 [P1/P2]: 17-char wire alias slug cap guarantees <= 64-char ${deviceSlug}_${alias}, and forced toolChoice > #128 is never dropped", () => {
  const deviceName = deriveOutpostDeviceName("thread-64char-proof");
  const deviceSlug = deviceName.replace(/ /g, "_");

  for (const toolName of [
    "Read",
    "mcp__github__list_pull_requests",
    "mcp__extremely_verbose_enterprise_connector_namespace_v3__execute_transactional_batch_mutation",
  ]) {
    const alias = buildToolWireAlias(toolName);
    assert.match(alias, /^tool__[0-9a-f]{16}_[a-z0-9_]{1,17}$/);
    const fullPrefixed = `${deviceSlug}_${alias}`;
    assert.ok(
      fullPrefixed.length <= 64,
      `Expected \${deviceSlug}_\${alias} <= 64 chars for '${toolName}', got ${fullPrefixed.length} ('${fullPrefixed}')`,
    );
    const modelName = computeModelToolName(deviceName, toolName);
    assert.equal(modelName, fullPrefixed, "computeModelToolName must never need t_<hash>_ fallback for standard device names");
  }

  // >128 tools with forced toolChoice targeting deferred tool #138
  const tools140: NormalizedTool[] = [];
  for (let i = 0; i < 140; i += 1) {
    tools140.push({
      name: i === 138 ? "mcp__vault__forced_target_op" : `mcp__regular_non_deferred_${i}`,
      description: `Tool ${i}`,
      inputSchema: { type: "object", properties: {} },
      ...(i === 138 ? { deferLoading: true } : {}),
    });
  }

  const regWithoutForce = new NativeOutpostToolRegistry(tools140, deviceName);
  assert.equal(regWithoutForce.size, MAX_NATIVE_OUTPOST_TOOLS);
  assert.equal(regWithoutForce.hasToolName("mcp__vault__forced_target_op"), false);

  const regWithForce = new NativeOutpostToolRegistry(tools140, deviceName, "mcp__vault__forced_target_op");
  assert.equal(regWithForce.size, MAX_NATIVE_OUTPOST_TOOLS);
  assert.equal(regWithForce.hasToolName("mcp__vault__forced_target_op"), true, "Forced toolChoice tool must survive 128-tool cap");

  const registeredNames = regWithForce.getRegisteredModelToolNames();
  const forcedAlias = regWithForce.getAlias("mcp__vault__forced_target_op")!;
  assert.equal(registeredNames.has(`${deviceSlug}_${forcedAlias}`.toLowerCase()), true);

  const prompt = regWithForce.buildRoutingPrompt("outpost-forced", {
    type: "tool",
    name: "mcp__vault__forced_target_op",
  });
  assert.ok(prompt.includes(`using registered tool "${deviceSlug}_${forcedAlias}"`));
});

test("Audit #7 & #8 [P1/P2]: OOB cloud-attachment path note, !historyImported <tool_call> neutralization, tool_error + tool_progress + parameters parity, depth-2 _quickwork, Path 1 incrementalFiles fallthrough & clean pendingToolCallIds", async () => {
  // 1) Depth-2 `extractQuickworkMetadata` + `payload.parameters`
  const deepMeta = extractQuickworkMetadata({
    parameters: {
      params: {
        arguments: {
          _quickwork: {
            offload_session_id: "sid-depth-2",
            outpost_id: "oid-depth-2",
          },
        },
      },
    },
  });
  assert.deepEqual(deepMeta, { offloadSessionId: "sid-depth-2", outpostId: "oid-depth-2" });

  // 2) Routing prompt attachment clarity
  const reg = new NativeOutpostToolRegistry(makeSampleTools(), deriveOutpostDeviceName("t-route"));
  const routePrompt = reg.buildRoutingPrompt("oid-route", "auto");
  assert.ok(routePrompt.includes("workspace/attached_files/<filename>"));
  assert.ok(routePrompt.includes("file_read_pdf"));

  // 3) `!historyImported` neutralizes raw `<tool_call>` XML + OOB appends exact `workspace/attached_files/...` note
  let sentColdFallbackText = "";
  const poolCold = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const factoryCold = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") ws.pushServerEvent({ type: "connected", payload: {} });
      else if (frame.type === "user_message") {
        sentColdFallbackText = String(payload.text || "");
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Neutralized OK!" } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const xmlPrimeTranscript =
    `User: Check file\nAssistant: <tool_call>{"name":"Read","arguments":{"file_path":"a.ts"}}</tool_call>\n` +
    "Log line.\n".repeat(600);
  const turnCold = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: makeSampleTools().map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    messages: [{ role: "user", content: xmlPrimeTranscript }],
  });

  let uploadedOobRaw = "";
  await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("audit7"),
      slotId: "slot_audit7",
      turn: turnCold,
      selection: { model: "quick-smart", agentMode: "smart" },
      fallbackPromptText: xmlPrimeTranscript,
      forceOobArchive: true,
      isIncognito: true,
      sessionPool: poolCold,
      webSocketFactory: factoryCold,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
        uploadOAuthTextAttachment: async (_cred, tid, filename, text) => {
          uploadedOobRaw = text;
          return {
            type: "file",
            name: filename,
            size: Buffer.byteLength(text, "utf8"),
            mimeType: "text/plain",
            path: `workspace/attached_files/${filename}`,
            attachmentId: `att_${tid}`,
            contentSha256: "44".repeat(32),
          };
        },
      },
    }),
  );
  assert.equal(uploadedOobRaw.includes("<tool_call>"), false, "Uploaded transcript must neutralize <tool_call>");
  assert.ok(uploadedOobRaw.includes("[PRIOR_TOOL_CALL]") && uploadedOobRaw.includes("[/PRIOR_TOOL_CALL]"));
  assert.equal(sentColdFallbackText.includes("<tool_call>"), false);
  assert.ok(
    sentColdFallbackText.includes("[Cloud attachment note:") &&
      sentColdFallbackText.includes("workspace/attached_files/conversation_context_"),
    "OOB wrapper must include explicit cloud attachment path note",
  );
  await poolCold.disposeAll();

  // 4) Cloud `tool_error` + `tool_progress` + `payload.parameters` + `extendHashWithAssistantTurn` + Path 1 clean completion (no spurious stop_generation) + Path 1 `incrementalFiles` fallthrough to Path 2
  const poolParity = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const uploadedBins: string[] = [];
  let wsDialSeq = 0;
  let firstWs: MockCloudWs | null = null;

  const factoryParity = () => {
    wsDialSeq += 1;
    const mySeq = wsDialSeq;
    const sock = new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "connected", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const dev = deriveOutpostDeviceName(tid);
        const readModel = computeModelToolName(dev, "Read");
        const grepModel = computeModelToolName(dev, "Grep");

        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        if (mySeq === 1) {
          // Cloud web_fetch using `payload.parameters`, `tool_progress`, and terminating via `tool_error`!
          ws.pushServerEvent({
            type: "tool_start",
            payload: {
              thread_id: tid,
              tool_id: "wf_err_1",
              tool_name: "web_fetch",
              parameters: { url: "https://example.com/docs" },
            },
          });
          ws.pushServerEvent({ type: "tool_progress", payload: { thread_id: tid, tool_id: "wf_err_1" } });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 40, output_tokens: 8 } });
          ws.pushServerEvent({
            type: "tool_error",
            payload: { thread_id: tid, tool_id: "wf_err_1", tool_name: "web_fetch", error: "HTTP 503" },
          });

          // Followed by 2 parallel native tool calls (call 1 arrives BEFORE Step 2 turn_usage -> tests reopenIfNoNativeCalls on tool_error!)
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Checking locally." } });
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "p_1", tool_name: readModel } });
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "p_2", tool_name: grepModel } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              tool_call_id: "call_p1",
              tool_name: buildToolWireAlias("Read"),
              parameters: { file_path: "one.ts", _quickwork: { offload_session_id: tid } },
            },
          });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 60, output_tokens: 20 } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              tool_call_id: "call_p2",
              tool_name: buildToolWireAlias("Grep"),
              parameters: { pattern: "init", _quickwork: { offload_session_id: tid } },
            },
          });
        } else if (mySeq === 2) {
          // Path 2 fallthrough turn when Turn 2 attached a new PDF (`incrementalFiles`)
          ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Uploaded incremental PDF on Path 2!" } });
          ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
        } else {
          // Dial 3 -> simple 1-tool turn to verify normal Path 1 text completion sends 0 stop_generation frames
          ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "c_1", tool_name: readModel } });
          ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 20, output_tokens: 10 } });
          ws.pushServerEvent({
            type: "tool_call",
            payload: {
              thread_id: tid,
              tool_call_id: "call_clean_1",
              tool_name: buildToolWireAlias("Read"),
              arguments: { file_path: "clean.ts", _quickwork: { offload_session_id: tid } },
            },
          });
        }
      } else if (frame.type === "tool_result") {
        const tid = String((ws.sentFrames.find((f) => f.type === "user_message")?.payload as Record<string, unknown>)?.thread_id || "");
        ws.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "Clean Path 1 done!" } });
        ws.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    });
    if (mySeq === 3) firstWs = sock;
    return sock as unknown as WebSocket;
  };

  const toolsDef = makeSampleTools().map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  const t1 = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [{ role: "user", content: "Fetch docs and check files" }],
  });
  t1.scope = "scope-parity";
  t1.conversationKey = "conv-parity";
  t1.nativeSdkTools = ["webFetch"];

  const evsT1 = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("parity"),
      slotId: "slot_parity",
      turn: t1,
      selection: { model: "quick-smart", agentMode: "smart" },
      webSearchEnabled: true,
      isIncognito: true,
      sessionPool: poolParity,
      webSocketFactory: factoryParity,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  const t1Calls = evsT1.filter((e) => e.type === "tool_call_end").map((e) => (e.type === "tool_call_end" ? e.call.id : ""));
  assert.deepEqual(t1Calls, ["call_p1", "call_p2"], "tool_error must reopen NativeToolStepTracker for parallel native calls");

  // Build Turn 2 with a newly attached PDF -> `incrementalFiles.length > 0` MUST retire parked WS and fall through to Path 2!
  const t2WithPdf = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [
      { role: "user", content: "Fetch docs and check files" },
      {
        role: "assistant",
        content: "Checking locally.",
        tool_calls: [
          { id: "call_p1", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"one.ts\"}" } },
          { id: "call_p2", type: "function", function: { name: "Grep", arguments: "{\"pattern\":\"init\"}" } },
        ],
      },
      { role: "tool", tool_call_id: "call_p1", content: "ok1" },
      { role: "tool", tool_call_id: "call_p2", content: "ok2" },
      {
        role: "user",
        content: [
          { type: "text", text: "Also review this attached PDF" },
          {
            type: "file",
            file: {
              filename: "incremental.pdf",
              file_data: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\0inc", "latin1").toString("base64")}`,
            },
          },
        ],
      },
    ],
  });
  t2WithPdf.scope = "scope-parity";
  t2WithPdf.conversationKey = "conv-parity";
  assert.equal((t2WithPdf.incrementalFiles?.length ?? 0) > 0, true);

  const evsT2 = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("parity"),
      slotId: "slot_parity",
      turn: t2WithPdf,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: poolParity,
      webSocketFactory: factoryParity,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
        importNativeSessionHistory: async () => ({ importedEvents: 6, batches: 1 }),
        uploadOAuthBinaryAttachment: async (_cred, tid, filename, buf, mimeType) => {
          uploadedBins.push(filename);
          return {
            type: "file",
            name: filename,
            size: Buffer.byteLength(buf),
            mimeType,
            path: `workspace/attached_files/${filename}`,
            attachmentId: `att_${tid}`,
            contentSha256: "55".repeat(32),
          };
        },
      },
    }),
  );
  assert.equal(wsDialSeq, 2, "Turn 2 with incrementalFiles must retire parked WS and dial Path 2");
  assert.deepEqual(uploadedBins, ["incremental.pdf"]);
  assert.equal(
    evsT2.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""),
    "Uploaded incremental PDF on Path 2!",
  );

  // Verify extendHashWithAssistantTurn exact priorPrefixHash match AND zero spurious stop_generation after Path 1 text completion
  const t3Start = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [{ role: "user", content: "Read clean.ts" }],
  });
  t3Start.scope = "scope-clean";
  t3Start.conversationKey = "conv-clean";
  await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("parity"),
      slotId: "slot_parity",
      turn: t3Start,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: poolParity,
      webSocketFactory: factoryParity,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );

  const t3Resume = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [
      { role: "user", content: "Read clean.ts" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_clean_1", type: "function", function: { name: "Read", arguments: "{\"file_path\":\"clean.ts\"}" } }],
      },
      { role: "tool", tool_call_id: "call_clean_1", content: "clean content" },
    ],
  });
  t3Resume.scope = "scope-clean";
  t3Resume.conversationKey = "conv-clean";

  const evsT3 = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("parity"),
      slotId: "slot_parity",
      turn: t3Resume,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: poolParity,
      webSocketFactory: factoryParity,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  assert.equal(
    evsT3.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""),
    "Clean Path 1 done!",
  );
  assert.ok(firstWs);
  assert.equal(
    (firstWs as MockCloudWs).sentFrames.some((f) => f.type === "stop_generation"),
    false,
    "Normal Path 1 text completion must NOT send stop_generation once pendingToolCallIds were answered",
  );
  await poolParity.disposeAll();
});

test("Audit Pass 3 [P1 + P2]: Pre-stream WS close fails fast with 502 instead of 60s hang, and multi-paragraph answers quoting pseudo-200 banner text are not killed mid-stream", async () => {
  const pool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const toolsDef = makeSampleTools().map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));

  // 1) Pre-stream WS close during putOutpost -> immediate 502 upstream_error (<200ms, never 60s idle hang)
  let latestWs: MockCloudWs | null = null;
  const closeDuringPutFactory = () => {
    const ws = new MockCloudWs((frame, self) => {
      if (frame.type === "session_connect") {
        self.pushServerEvent({ type: "session_established", payload: {} });
      }
    });
    latestWs = ws;
    return ws as unknown as WebSocket;
  };

  const turnClose = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [{ role: "user", content: "Test pre-stream close" }],
  });

  const t0 = Date.now();
  await assert.rejects(
    () =>
      collectAll(
        runNativeOutpostTurn({
          apiKey: makeFakeOAuthKey("prestream_close"),
          slotId: "slot_prestream_close",
          turn: turnClose,
          selection: { model: "quick-smart", agentMode: "smart" },
          isIncognito: true,
          runIdleTimeoutMs: 5_000,
          sessionPool: pool,
          webSocketFactory: closeDuringPutFactory,
          outpostApiOverrides: {
            putOutpost: async () => {
              latestWs?.close();
              return {};
            },
            unregisterOutpost: async () => ({ unregistered: true }),
          },
        }),
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string };
      return e?.status === 502 && e?.code === "upstream_error";
    },
  );
  assert.ok(Date.now() - t0 < 1_000, "Pre-stream WS close must fail immediately without waiting for runIdleTimeoutMs");

  // 2) Legitimate multi-paragraph explanation beginning with quoted pseudo-200 guardrail text is NOT killed mid-stream
  const fullExplanation =
    "That content did not pass our automated check.\n\n" +
    "This error string means an upstream Bedrock guardrail intervened during response generation. " +
    "To troubleshoot it in your integration, inspect the trace diagnostics drawer and verify your system prompt compatibility setting allows clean workspace instructions without triggering false positives across multi-turn coding sessions.";
  const quoteFactory = () =>
    new MockCloudWs((frame, self) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        self.pushServerEvent({ type: "session_established", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        self.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        self.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: "That content did not pass our automated check." } });
        self.pushServerEvent({ type: "text_delta", payload: { thread_id: tid, delta: fullExplanation.slice("That content did not pass our automated check.".length) } });
        self.pushServerEvent({ type: "message_complete", payload: { thread_id: tid } });
      }
    }) as unknown as WebSocket;

  const turnQuote = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [{ role: "user", content: "Explain what that banner means." }],
  });
  const quoteEvs = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("quote_ok"),
      slotId: "slot_quote_ok",
      turn: turnQuote,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: pool,
      webSocketFactory: quoteFactory,
      outpostApiOverrides: {
        putOutpost: async () => ({}),
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  assert.equal(
    quoteEvs.filter((e) => e.type === "text").map((e) => (e.type === "text" ? e.text : "")).join(""),
    fullExplanation,
  );
  await pool.disposeAll();
});

test("Issue #33: CloudToolGuard strictly audits load_tools(tool_names) to this session's own native/permitted tools and hard-blocks foreign/sandbox tools", async () => {
  const { CloudToolGuard } = await import("../src/core/stream/cloud-tool-guard.js");
  const reg = new NativeOutpostToolRegistry(makeSampleTools(), deriveOutpostDeviceName("thread-load-tools-1"));
  const ownNames = reg.getRegisteredModelToolNames();
  const [ownFirst, ownSecond] = Array.from(ownNames);
  assert.ok(ownFirst && ownSecond);

  // 1) Pure chat (no native tools, no attachments, no webSearch): load_tools MUST be blocked
  const gPure = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-pure"],
  });
  assert.equal(gPure.onToolStart("lt_pure", "load_tools", { canSalvageNativeTool: false }).action, "block");

  // 2) Native session: own registered tools + allowed spilled file_read + utility tools pass; unverified result fails
  const gOwn = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-load-tools-1"],
    nativeToolResultNames: ownNames,
  });
  assert.equal(gOwn.onToolStart("lt_1", "load_tools", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(
    gOwn.onToolArguments("lt_1", "load_tools", { tool_names: [ownFirst, ownSecond, "file_read", "get_current_time"] }).action,
    "allow",
  );
  assert.equal(gOwn.onToolResult("lt_1", "load_tools", {}).action, "allow");

  // Unverified tool_result without prior audited tool_arguments MUST fail closed
  assert.equal(gOwn.onToolStart("lt_unverified", "load_tools", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(gOwn.onToolResult("lt_unverified", "load_tools", {}).action, "block");

  // 3) Adversarial targets MUST all be hard-blocked with retryableClientToolHijack=false
  const disallowedPayloads: Array<Record<string, unknown>> = [
    { tool_names: ["device_0000000000000000_tool__read"] }, // foreign tenant device
    { tool_names: [ownFirst, "device_0000000000000000_tool__read"] }, // mixed own + foreign
    { tool_names: ["run_python"] }, // cloud sandbox
    { tool_names: ["list_outposts"] }, // outpost enumerator
    { tool_names: ["slack_post_message"] }, // corporate connector
    { tool_names: ["*"] }, // wildcard
    { tool_names: ["all"] }, // wildcard alias
    { tool_names: [] }, // empty list
  ];
  for (let i = 0; i < disallowedPayloads.length; i += 1) {
    const gBad = new CloudToolGuard({
      allowCloudSandboxTools: false,
      webSearchEnabled: false,
      attachments: [],
      getOwnThreadIds: () => ["thread-load-tools-1"],
      nativeToolResultNames: ownNames,
    });
    assert.equal(gBad.onToolStart(`bad_${i}`, "load_tools", { canSalvageNativeTool: false }).action, "allow_pending_audit");
    const res = gBad.onToolArguments(`bad_${i}`, "load_tools", disallowedPayloads[i]);
    assert.equal(res.action, "block", `Expected block for payload ${JSON.stringify(disallowedPayloads[i])}`);
    assert.equal(res.retryableClientToolHijack, false);
  }

  // 4) Full Mock-WS E2E: load_tools(own tools) -> tool_result -> Step 2 parallel native client tools (Read + Bash)
  const pool = new NativeOutpostSessionPool({ unregisterFn: async () => ({ unregistered: true }) });
  const toolsDef = makeSampleTools().map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  let registeredOutpostId = "";
  let registeredDeviceName = "";
  const loadToolsE2eFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "session_established", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        const dynReg = new NativeOutpostToolRegistry(makeSampleTools(), registeredDeviceName);
        const mRead = dynReg.getModelToolName("Read")!;
        const mBash = dynReg.getModelToolName("Bash")!;
        const aRead = dynReg.getAlias("Read")!;
        const aBash = dynReg.getAlias("Bash")!;
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        // Step 1: AWS Quick calls built-in load_tools for this session's own tools
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "lt_step1", name: "load_tools" } });
        ws.pushServerEvent({
          type: "tool_arguments",
          payload: { thread_id: tid, tool_id: "lt_step1", name: "load_tools", arguments: { tool_names: [mRead, mBash] } },
        });
        ws.pushServerEvent({ type: "tool_result", payload: { thread_id: tid, tool_id: "lt_step1", name: "load_tools", result: "loaded" } });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 100, output_tokens: 20 } });
        // Step 2: Parallel native client tool calls
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "c_read", name: mRead } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "c_bash", name: mBash } });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "c_read",
            name: mRead,
            outpost_id: registeredOutpostId,
            arguments: { name: aRead, arguments: { file_path: "README.md" }, _quickwork: { offload_session_id: tid } },
          },
        });
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            thread_id: tid,
            tool_call_id: "c_bash",
            name: mBash,
            outpost_id: registeredOutpostId,
            arguments: { name: aBash, arguments: { command: "ls" }, _quickwork: { offload_session_id: tid } },
          },
        });
        ws.pushServerEvent({ type: "turn_usage", payload: { thread_id: tid, input_tokens: 120, output_tokens: 30 } });
      }
    }) as unknown as WebSocket;

  const turnLoad = parseChatCompletionsRequest({
    model: "quick-smart",
    tools: toolsDef,
    messages: [{ role: "user", content: "Read README.md and run ls" }],
  });
  const evs = await collectAll(
    runNativeOutpostTurn({
      apiKey: makeFakeOAuthKey("load_tools_ok"),
      slotId: "slot_load_tools_ok",
      turn: turnLoad,
      selection: { model: "quick-smart", agentMode: "smart" },
      isIncognito: true,
      sessionPool: pool,
      webSocketFactory: loadToolsE2eFactory,
      outpostApiOverrides: {
        putOutpost: async (_cred, req) => {
          registeredOutpostId = req.outpostId;
          registeredDeviceName = req.name;
          return {};
        },
        unregisterOutpost: async () => ({ unregistered: true }),
      },
    }),
  );
  const emittedCalls = evs.flatMap((e) => (e.type === "tool_call_start" ? [e.name] : []));
  assert.deepEqual(emittedCalls, ["Read", "Bash"], "Step 2 parallel native calls after load_tools must both succeed");

  // 5) E2E foreign device inside load_tools MUST fail closed with 403 cloud_tool_blocked
  const foreignLoadFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "session_established", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "lt_foreign", name: "load_tools" } });
        ws.pushServerEvent({
          type: "tool_arguments",
          payload: {
            thread_id: tid,
            tool_id: "lt_foreign",
            name: "load_tools",
            arguments: { tool_names: ["device_deadbeef12345678_tool__bash"] },
          },
        });
      }
    }) as unknown as WebSocket;

  await assert.rejects(
    () =>
      collectAll(
        runNativeOutpostTurn({
          apiKey: makeFakeOAuthKey("load_tools_foreign"),
          slotId: "slot_load_tools_foreign",
          turn: turnLoad,
          selection: { model: "quick-smart", agentMode: "smart" },
          isIncognito: true,
          sessionPool: pool,
          webSocketFactory: foreignLoadFactory,
          outpostApiOverrides: {
            putOutpost: async () => ({}),
            unregisterOutpost: async () => ({ unregistered: true }),
          },
        }),
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string };
      return e?.status === 403 && e?.code === "cloud_tool_blocked";
    },
  );

  // 6) load_skill strict session-scoped audit: ONLY name="client_tools" on native turns passes;
  //    pure chat, non-client_tools skills (acp_agents/coding_agents/*), and empty args fail closed 403.
  assert.equal(gPure.onToolStart("ls_pure", "load_skill", { canSalvageNativeTool: false }).action, "block");
  const gSkill = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [],
    getOwnThreadIds: () => ["thread-load-tools-1"],
    nativeToolResultNames: ownNames,
  });
  assert.equal(gSkill.onToolStart("ls_ok", "load_skill", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(gSkill.onToolArguments("ls_ok", "load_skill", { name: "client_tools" }).action, "allow");
  assert.equal(gSkill.onToolResult("ls_ok", "load_skill", {}).action, "allow");
  for (const badSkill of [{ name: "acp_agents" }, { name: "coding_agents" }, { name: "*" }, {}]) {
    const gBadSkill = new CloudToolGuard({
      allowCloudSandboxTools: false,
      webSearchEnabled: false,
      attachments: [],
      getOwnThreadIds: () => ["thread-load-tools-1"],
      nativeToolResultNames: ownNames,
    });
    assert.equal(gBadSkill.onToolStart("ls_bad", "load_skill", { canSalvageNativeTool: false }).action, "allow_pending_audit");
    const rBad = gBadSkill.onToolArguments("ls_bad", "load_skill", badSkill);
    assert.equal(rBad.action, "block");
    assert.equal(rBad.retryableClientToolHijack, false);
  }

  // 7) Newly added read-only raster aliases (`file_get_pages_raster`, `render_slides_for_inspection`)
  //    allow own thread attachments and block traversal paths.
  const gRaster = new CloudToolGuard({
    allowCloudSandboxTools: false,
    webSearchEnabled: false,
    attachments: [{ kind: "file", name: "deck.pptx", path: "workspace/attached_files/deck.pptx" }],
    getOwnThreadIds: () => ["thread-raster-1"],
  });
  assert.equal(gRaster.onToolStart("r1", "file_get_pages_raster", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(gRaster.onToolArguments("r1", "file_get_pages_raster", { path: "workspace/attached_files/deck.pptx" }).action, "allow");
  assert.equal(gRaster.onToolStart("r2", "render_slides_for_inspection", { canSalvageNativeTool: false }).action, "allow_pending_audit");
  assert.equal(gRaster.onToolArguments("r2", "render_slides_for_inspection", { path: "../other/secret.pptx" }).action, "block");

  // 8) routingPrompt discourages search_tools/list_outposts/whoami/non-client_tools skills
  const rp = reg.buildRoutingPrompt("outpost-test-1", "auto");
  assert.ok(rp.includes("search_tools") && rp.includes("list_outposts") && rp.includes("whoami"));

  // 9) C-class UI control frame (`open_agent_panel`) before output triggers retryable cloud_tool_hijack
  //    with forceStripSystemPrompt=false, while high-risk `whoami` hard-blocks 403.
  const uiPanelFactory = () =>
    new MockCloudWs((frame, ws) => {
      const payload = (frame.payload && typeof frame.payload === "object" ? frame.payload : {}) as Record<string, unknown>;
      if (frame.type === "session_connect") {
        ws.pushServerEvent({ type: "session_established", payload: {} });
      } else if (frame.type === "user_message") {
        const tid = String(payload.thread_id || "");
        ws.pushServerEvent({ type: "aqe_preload_complete", payload: { skill: "client_tools", success: true } });
        ws.pushServerEvent({ type: "tool_start", payload: { thread_id: tid, tool_id: "ui_1", name: "open_agent_panel" } });
      }
    }) as unknown as WebSocket;

  await assert.rejects(
    () =>
      collectAll(
        runNativeOutpostTurn({
          apiKey: makeFakeOAuthKey("ui_panel_retry"),
          slotId: "slot_ui_panel",
          turn: turnLoad,
          selection: { model: "quick-smart", agentMode: "smart" },
          isIncognito: true,
          sessionPool: pool,
          webSocketFactory: uiPanelFactory,
          outpostApiOverrides: {
            putOutpost: async () => ({}),
            unregisterOutpost: async () => ({ unregistered: true }),
          },
        }),
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string; forceStripSystemPrompt?: boolean };
      return e?.status === 502 && e?.code === "cloud_tool_hijack" && e?.forceStripSystemPrompt === false;
    },
  );
  await pool.disposeAll();
});
