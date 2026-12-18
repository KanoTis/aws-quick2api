import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import {
  decodeCloudOutputFrame,
  encodeCloudInputFrame,
  encodeEventStream,
} from "../src/aws-quick/event-stream-cbor.js";
import type { OutpostRecord } from "../src/aws-quick/outpost-registry-api.js";
import { loadConfigFromEnv } from "../src/core/config.js";
import { QuickExecutionEngine } from "../src/core/engine.js";
import type { TurnExecMeta } from "../src/core/engine/engine-helpers.js";
import { UpstreamKeyPool } from "../src/core/key-pool.js";
import {
  buildQuickHistoryEvents,
  buildToolWireAlias,
  classifyOutpostRecord,
  computeModelToolName,
  deriveOutpostDeviceName,
  extractOffloadSessionId,
  fitToolResultFrame,
  isRemovableOfflineOutpost,
  MAX_NATIVE_OUTPOST_TOOLS,
  MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
  MAX_TOOL_RESULT_FRAME_BYTES,
  NATIVE_CLIENT_CONNECTOR_NAME,
  NativeOutpostSessionPool,
  NativeOutpostToolRegistry,
  NativeToolStepTracker,
  OutpostJanitor,
  PreloadSkillWatcher,
  unwrapToolCallArguments,
  type NativeOutpostApiOverrides,
} from "../src/core/outpost-tools/index.js";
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
      DATA_DIR: `/tmp/aq2a-native-unit-empty-${process.pid}`,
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

test("E2E Security: foreign offload_session_id dropped, permission_request strictly scoped, CloudToolGuard blocks run_python", async () => {
  const sentClientFrames: Record<string, unknown>[] = [];

  const overrides: NativeOutpostApiOverrides = {
    putOutpost: async () => ({}),
    unregisterOutpost: async () => ({ unregistered: true }),
  };

  // Part A: foreign offload_session_id dropped + scoped permission approval/denial
  const factoryA = () =>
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
        // 3) Foreign offload_session_id tool_call -> MUST be dropped!
        ws.pushServerEvent({
          type: "tool_call",
          payload: {
            tool_call_id: "foreign_call",
            tool_name: readAlias,
            arguments: { params: { file_path: "/etc/passwd" }, _quickwork: { offload_session_id: "other-tenant-session" } },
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

  const cfgA = makeBaseConfig({ toolBridgeMode: "auto" }, [makeFakeOAuthKey("secA")]);
  const poolA = new UpstreamKeyPool(cfgA);
  const engineA = new QuickExecutionEngine({
    config: cfgA,
    usageTracker: new UsageTracker(),
    webSocketFactory: factoryA,
    outpostApiOverrides: overrides,
  });
  try {
    const turn = parseAnthropicMessagesRequest({
      model: "quick-smart",
      max_tokens: 512,
      tools: makeSampleTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      messages: [{ role: "user", content: "Read file" }],
    });
    const evs = await collectAll(engineA.executeTurnWithPool(turn, poolA));
    const calls = evs.filter((e) => e.type === "tool_call_end").map((e) => (e.type === "tool_call_end" ? e.call : null));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.id, "own_call");
    assert.ok(sentClientFrames.some((f) => f.type === "tool_approval" && f.scope === "ALLOW_ONCE"));
    assert.ok(sentClientFrames.some((f) => f.type === "permission_denied" && f.connectorId === "mcp__aws_admin"));
  } finally {
    await engineA.disposeAll();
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
