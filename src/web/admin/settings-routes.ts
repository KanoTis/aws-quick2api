import type http from "node:http";
import {
  clearAllScheduledAnchorCaches,
  TASK_LANE_ANCHOR_PROMPT,
} from "../../aws-quick/scheduled-anchor.js";
import { DEFAULT_CODING_AGENT_INSTRUCTIONS } from "../../core/engine.js";
import type { PoolRoutingSettings } from "../../core/key-pool.js";
import { buildOutOfBandContextPrompt } from "../../core/media-utils.js";
import {
  buildFastClientToolPromptReminder,
  buildToolBridgePrompt,
  buildWarmTaskToolIndexReminder,
} from "../../core/tool-bridge.js";
import {
  GatewayError,
  parseRoutedModelThinkingMode,
  parseSanitizeClientSystemPromptMode,
  parseToolBridgeMode,
} from "../../core/types.js";
import { isRecord } from "../../protocols/common.js";
import { openAiChatAdapter } from "../../protocols/openai.js";
import {
  filterTaskLaneModels,
  listLiveModels,
  resolveKnownModelId,
  TASK_LANE_MODEL_IDS,
} from "../../services/model-catalog.js";
import { resolveAdminLang } from "../admin-i18n.js";
import {
  buildAdminSettingsPayload,
  shortPromptHash,
  type WebAdminContext,
} from "./route-helpers.js";

export async function tryHandleAdminSettingsRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: string,
  abortSignal: AbortSignal,
  ctx: WebAdminContext,
): Promise<boolean> {
  const { config, engine, keyPool, modelAccess, traceLogger, readJsonBody, sendJson } = ctx;

  // 5. Routing & Prompt Settings
  if (route === "/v1/admin/settings" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      settings: buildAdminSettingsPayload(keyPool),
    });
    return true;
  }

  if (route === "/v1/admin/settings" && req.method === "POST") {
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!isRecord(body)) throw new GatewayError("JSON object expected.", 400, "invalid_request_error");
    const patch: Partial<PoolRoutingSettings> = {};
    if (body.lbStrategy === "quota-aware" || body.lbStrategy === "least-busy" || body.lbStrategy === "round-robin") {
      patch.lbStrategy = body.lbStrategy;
    }
    if (typeof body.sessionAffinityEnabled === "boolean") patch.sessionAffinityEnabled = body.sessionAffinityEnabled;
    if (typeof body.sessionAffinityTtlSeconds === "number") patch.sessionAffinityTtlSeconds = body.sessionAffinityTtlSeconds;
    if (typeof body.autoDisableExhaustedKeys === "boolean") patch.autoDisableExhaustedKeys = body.autoDisableExhaustedKeys;
    if (typeof body.incognitoMode === "boolean") {
      patch.incognitoMode = body.incognitoMode;
    }
    if (typeof body.taskLaneEnabled === "boolean") {
      patch.taskLaneEnabled = body.taskLaneEnabled;
    }
    if (typeof body.taskLaneStateful === "boolean") {
      patch.taskLaneStateful = body.taskLaneStateful;
    }
    if (typeof body.autoEnsureCodingAgent === "boolean") {
      patch.autoEnsureCodingAgent = body.autoEnsureCodingAgent;
    }
    const prevSettingsForPatch = keyPool.getSettings();
    if (typeof body.customAgentPrompt === "string") {
      const clean = body.customAgentPrompt.trim().slice(0, 4000);
      patch.customAgentPrompt = clean;
      const prevClean = (prevSettingsForPatch.customAgentPrompt || "").trim();
      const explicitHash =
        typeof body.customAgentPromptBaseHash === "string" && body.customAgentPromptBaseHash.trim()
          ? body.customAgentPromptBaseHash.trim().slice(0, 16)
          : "";
      if (clean && clean !== DEFAULT_CODING_AGENT_INSTRUCTIONS.trim()) {
        if (explicitHash) {
          patch.customAgentPromptBaseHash = explicitHash;
        } else if (clean !== prevClean) {
          patch.customAgentPromptBaseHash = shortPromptHash(DEFAULT_CODING_AGENT_INSTRUCTIONS);
        }
      } else {
        patch.customAgentPromptBaseHash = "";
      }
    }
    if (typeof body.taskLaneAnchorPrompt === "string") {
      const clean = body.taskLaneAnchorPrompt.trim().slice(0, 2000);
      patch.taskLaneAnchorPrompt = clean;
      const prevClean = (prevSettingsForPatch.taskLaneAnchorPrompt || "").trim();
      const explicitHash =
        typeof body.taskLaneAnchorPromptBaseHash === "string" && body.taskLaneAnchorPromptBaseHash.trim()
          ? body.taskLaneAnchorPromptBaseHash.trim().slice(0, 16)
          : "";
      if (clean && clean !== TASK_LANE_ANCHOR_PROMPT.trim()) {
        if (explicitHash) {
          patch.taskLaneAnchorPromptBaseHash = explicitHash;
        } else if (clean !== prevClean) {
          patch.taskLaneAnchorPromptBaseHash = shortPromptHash(TASK_LANE_ANCHOR_PROMPT);
        }
      } else {
        patch.taskLaneAnchorPromptBaseHash = "";
      }
    }
    if (body.acknowledgePromptUpdate === "agent") {
      patch.customAgentPromptBaseHash = shortPromptHash(DEFAULT_CODING_AGENT_INSTRUCTIONS);
    } else if (body.acknowledgePromptUpdate === "anchor") {
      patch.taskLaneAnchorPromptBaseHash = shortPromptHash(TASK_LANE_ANCHOR_PROMPT);
    }
    if (typeof body.taskLaneToolSpecEvery === "number" && Number.isFinite(body.taskLaneToolSpecEvery)) {
      patch.taskLaneToolSpecEvery = Math.max(0, Math.min(50, Math.trunc(body.taskLaneToolSpecEvery)));
    }
    if (typeof body.proactiveWorkspaceTools === "boolean") {
      patch.proactiveWorkspaceTools = body.proactiveWorkspaceTools;
    }
    if (typeof body.toolBridgeExtraNote === "string") {
      patch.toolBridgeExtraNote = body.toolBridgeExtraNote;
    }
    if (body.sanitizeClientSystemPrompt !== undefined) {
      if (typeof body.sanitizeClientSystemPrompt === "boolean") {
        patch.sanitizeClientSystemPrompt = parseSanitizeClientSystemPromptMode(body.sanitizeClientSystemPrompt);
      } else if (typeof body.sanitizeClientSystemPrompt === "string") {
        const rawMode = body.sanitizeClientSystemPrompt.trim().toLowerCase();
        if (
          rawMode !== "false" &&
          rawMode !== "off" &&
          rawMode !== "true" &&
          rawMode !== "sanitize" &&
          rawMode !== "whitelist" &&
          rawMode !== "slim" &&
          rawMode !== "strip" &&
          rawMode !== "drop"
        ) {
          throw new GatewayError(
            "Invalid `sanitizeClientSystemPrompt` value (expected 'false', 'true', 'whitelist', or 'strip').",
            400,
            "invalid_request_error",
          );
        }
        patch.sanitizeClientSystemPrompt = parseSanitizeClientSystemPromptMode(rawMode);
      } else {
        throw new GatewayError(
          "Invalid `sanitizeClientSystemPrompt` value (expected 'false', 'true', 'whitelist', or 'strip').",
          400,
          "invalid_request_error",
        );
      }
    }
    if (body.toolBridgeMode !== undefined) {
      if (typeof body.toolBridgeMode === "string") {
        const rawMode = body.toolBridgeMode.trim().toLowerCase();
        if (rawMode !== "auto" && rawMode !== "native" && rawMode !== "xml") {
          throw new GatewayError(
            "Invalid `toolBridgeMode` value (expected 'auto', 'native', or 'xml').",
            400,
            "invalid_request_error",
          );
        }
        patch.toolBridgeMode = parseToolBridgeMode(rawMode);
      } else {
        throw new GatewayError(
          "Invalid `toolBridgeMode` value (expected 'auto', 'native', or 'xml').",
          400,
          "invalid_request_error",
        );
      }
    }
    if (body.showRoutedModelInThinking !== undefined) {
      if (typeof body.showRoutedModelInThinking === "boolean") {
        patch.showRoutedModelInThinking = parseRoutedModelThinkingMode(body.showRoutedModelInThinking);
      } else if (typeof body.showRoutedModelInThinking === "string") {
        const rawMode = body.showRoutedModelInThinking.trim().toLowerCase();
        if (
          rawMode !== "true" &&
          rawMode !== "auto" &&
          rawMode !== "always" &&
          rawMode !== "false" &&
          rawMode !== "off"
        ) {
          throw new GatewayError(
            "Invalid `showRoutedModelInThinking` value (expected 'true', 'always', or 'false').",
            400,
            "invalid_request_error",
          );
        }
        patch.showRoutedModelInThinking = parseRoutedModelThinkingMode(rawMode);
      } else {
        throw new GatewayError(
          "Invalid `showRoutedModelInThinking` value (expected 'true', 'always', or 'false').",
          400,
          "invalid_request_error",
        );
      }
    }
    if (typeof body.chatAgentId === "string") {
      patch.chatAgentId = body.chatAgentId;
    }
    const prevSettings = keyPool.getSettings();
    keyPool.updateSettings(patch);
    const nextSettings = keyPool.getSettings();
    config.incognitoMode = nextSettings.incognitoMode;
    config.taskLaneEnabled = nextSettings.taskLaneEnabled;
    config.taskLaneStateful = nextSettings.taskLaneStateful;
    config.autoEnsureCodingAgent = nextSettings.autoEnsureCodingAgent;
    config.chatAgentId = nextSettings.chatAgentId;
    config.customAgentPrompt = nextSettings.customAgentPrompt;
    config.taskLaneAnchorPrompt = nextSettings.taskLaneAnchorPrompt;
    config.taskLaneToolSpecEvery = nextSettings.taskLaneToolSpecEvery;
    config.proactiveWorkspaceTools = nextSettings.proactiveWorkspaceTools;
    config.toolBridgeExtraNote = nextSettings.toolBridgeExtraNote;
    config.sanitizeClientSystemPrompt = nextSettings.sanitizeClientSystemPrompt;
    config.toolBridgeMode = nextSettings.toolBridgeMode;
    config.showRoutedModelInThinking = nextSettings.showRoutedModelInThinking;
    if ((prevSettings.taskLaneAnchorPrompt || "") !== (nextSettings.taskLaneAnchorPrompt || "")) {
      clearAllScheduledAnchorCaches();
      engine.invalidateTaskLaneAll();
    } else if (
      prevSettings.taskLaneEnabled !== nextSettings.taskLaneEnabled ||
      prevSettings.taskLaneStateful !== nextSettings.taskLaneStateful ||
      prevSettings.taskLaneToolSpecEvery !== nextSettings.taskLaneToolSpecEvery
    ) {
      engine.invalidateTaskLaneAll();
    }
    if (prevSettings.incognitoMode !== nextSettings.incognitoMode) {
      engine.invalidateWarmSessionsAll();
    }
    if (
      (prevSettings.chatAgentId || "") !== (nextSettings.chatAgentId || "") ||
      prevSettings.sanitizeClientSystemPrompt !== nextSettings.sanitizeClientSystemPrompt ||
      prevSettings.toolBridgeMode !== nextSettings.toolBridgeMode ||
      prevSettings.proactiveWorkspaceTools !== nextSettings.proactiveWorkspaceTools ||
      (prevSettings.toolBridgeExtraNote || "") !== (nextSettings.toolBridgeExtraNote || "")
    ) {
      if (prevSettings.incognitoMode === nextSettings.incognitoMode) {
        engine.invalidateWarmSessionsAll({ keepStandby: true });
      }
      engine.invalidateTaskLaneAll();
    }
    sendJson(res, 200, {
      ok: true,
      settings: buildAdminSettingsPayload(keyPool),
    });
    return true;
  }

  // 5b. Read-only Built-in & Active Prompt Inspector (`GET /v1/admin/prompts`)
  if (route === "/v1/admin/prompts" && req.method === "GET") {
    const s = keyPool.getSettings();
    const activeAgent = s.customAgentPrompt?.trim() || DEFAULT_CODING_AGENT_INSTRUCTIONS;
    const activeAnchor = s.taskLaneAnchorPrompt?.trim() || TASK_LANE_ANCHOR_PROMPT;
    const sampleWsTools = [
      { name: "Bash", description: "Execute a shell command.", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
      { name: "Read", description: "Read a file.", inputSchema: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } },
    ];
    const sampleBizTools = [
      { name: "get_order_status", description: "Lookup an order.", inputSchema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } },
    ];
    const wsBridgePreview = buildToolBridgePrompt(sampleWsTools, "auto", {
      preferLocalToolsStrictly: false,
      proactiveWorkspaceTools: s.proactiveWorkspaceTools,
      ...(s.toolBridgeExtraNote ? { extraNote: s.toolBridgeExtraNote } : {}),
    });
    const bizBridgePreview = buildToolBridgePrompt(sampleBizTools, "auto", {
      preferLocalToolsStrictly: false,
      proactiveWorkspaceTools: s.proactiveWorkspaceTools,
      ...(s.toolBridgeExtraNote ? { extraNote: s.toolBridgeExtraNote } : {}),
    });
    const warmWsReminderPreview = buildWarmTaskToolIndexReminder(sampleWsTools);
    const oobColdPreview = buildOutOfBandContextPrompt("x".repeat(65_000), "conversation_context_sample.txt", 0, false, undefined, true);
    const autoRecoveryPreview = [
      "[1] 0-Tool Cloud Soft-Refusal Retry (systemCorrectionNote):",
      "Output format note: My local client runs `<tool_call>` JSON blocks on my machine after I approve them; no cloud device connection is needed. When a workspace tool fits my request, format it as a `<tool_call>` JSON block.",
      "",
      "[2] Fast-Mode Cloud-Tool Hijack Retry (applyTransientFastRetryHint):",
      buildFastClientToolPromptReminder(sampleWsTools, true),
    ].join("\n");
    const fileBannerPreview =
      "[Attached file(s) included with this message: `report.pdf` (attached directly to this turn, not a path on the user's local machine). Read the attached file(s) directly to answer the user's request.]";
    const jsonCoexistPreview = [
      "## Structured JSON Output Requirement",
      "Output a single valid JSON object directly as plain text without markdown code fences or surrounding commentary.",
      "Tool coexistence rule: When you need to invoke a client tool first, output only the matching `<tool_call>` block(s); once you have all needed information and are giving the final reply to the user, output only the single valid JSON value above.",
    ].join("\n");
    const sanitizerSummary = [
      `Active mode: ${s.sanitizeClientSystemPrompt}`,
      "- Strips billing headers (`x-anthropic-billing-header`) & `[structured-output-enforce]`",
      "- Neutralizes `<system-reminder>` / `<environment_details>` -> `[Context note]`",
      "- Softens override imperatives (`MUST ALWAYS FOLLOW` -> `Follow these workspace instructions`)",
      "- Strips 22 bilingual CLI/IDE persona & model-ID self-claims on active tool turns",
      "- In `whitelist` mode: distills heavy IDE shells to cwd + CLAUDE.md/AGENTS.md/.cursor/rules + ToolSearch",
    ].join("\n");

    const defAgentHash = shortPromptHash(DEFAULT_CODING_AGENT_INSTRUCTIONS);
    const defAnchorHash = shortPromptHash(TASK_LANE_ANCHOR_PROMPT);
    const customAgentActive = Boolean(s.customAgentPrompt?.trim() && s.customAgentPrompt.trim() !== DEFAULT_CODING_AGENT_INSTRUCTIONS.trim());
    const customAnchorActive = Boolean(s.taskLaneAnchorPrompt?.trim() && s.taskLaneAnchorPrompt.trim() !== TASK_LANE_ANCHOR_PROMPT.trim());

    const mkItem = (item: {
      id: string;
      category: "editable" | "protocol";
      editorMode?: "agent" | "anchor" | "extra";
      titleZh: string;
      titleEn: string;
      descZh: string;
      descEn: string;
      envKey?: string;
      customized?: boolean;
      hasDefaultUpdate?: boolean;
      text: string;
    }) => ({
      ...item,
      bytes: Buffer.byteLength(item.text, "utf8"),
    });

    const items = [
      mkItem({
        id: "cloud_agent",
        category: "editable",
        editorMode: "agent",
        titleZh: "Cloud 默认智能体指令",
        titleEn: "Cloud Default Agent Instructions",
        descZh: "Cloud 通道自动创建/绑定 Coding Assistant 时写入 AWS 服务端的高信任指令。",
        descEn: "High-trust instructions published to AWS Quick's Coding Assistant on the standard Cloud lane.",
        envKey: "CUSTOM_AGENT_PROMPT",
        customized: customAgentActive,
        hasDefaultUpdate: Boolean(customAgentActive && s.customAgentPromptBaseHash && s.customAgentPromptBaseHash !== defAgentHash),
        text: activeAgent,
      }),
      mkItem({
        id: "task_anchor",
        category: "editable",
        editorMode: "anchor",
        titleZh: "任务流定时锚点指令",
        titleEn: "Task Lane Scheduled Anchor Prompt",
        descZh: "任务流（task_stream）通道的高信任 prompt_override（实际底层模型由 AWS Quick 动态路由），修改后下次请求自动原地热升级。",
        descEn: "High-trust prompt_override on the task_stream scheduled anchor (actual served model is dynamically routed by AWS Quick); auto-upgrades in-place on next request.",
        envKey: "TASK_LANE_ANCHOR_PROMPT",
        customized: customAnchorActive,
        hasDefaultUpdate: Boolean(customAnchorActive && s.taskLaneAnchorPromptBaseHash && s.taskLaneAnchorPromptBaseHash !== defAnchorHash),
        text: activeAnchor,
      }),
      mkItem({
        id: "tool_bridge_extra",
        category: "editable",
        editorMode: "extra",
        titleZh: "工具桥接自定义追加偏好",
        titleEn: "Tool Bridge Extra Preference Note",
        descZh: "可选追加在 XML 工具桥接模板末尾的一句话偏好（最多 600 字，仅在 XML 桥接/回退时随 `<tool_call>` 说明注入；原生 Outpost 走结构化 MCP Schema）。",
        descEn: "Optional preference line (up to 600 chars) appended to the `<tool_call>` XML bridge prompt on XML mode/fallback (native Outpost uses structured MCP schemas).",
        envKey: "TOOL_BRIDGE_EXTRA_NOTE",
        customized: Boolean(s.toolBridgeExtraNote?.trim()),
        text: s.toolBridgeExtraNote?.trim() || "",
      }),
      mkItem({
        id: "tool_bridge_workspace",
        category: "protocol",
        titleZh: "工具桥接模板 · 编程/工作区工具（实时渲染）",
        titleEn: "Tool Bridge · Workspace / IDE Tools (Live Render)",
        descZh: "检测到 Bash/Read/Edit/Grep 等本地工作区工具时生成，已联动主动行动力开关与追加偏好。",
        descEn: "Emitted for local workspace/code toolsets; reflects live proactive-lookup toggle and extra note.",
        text: wsBridgePreview,
      }),
      mkItem({
        id: "tool_bridge_external",
        category: "protocol",
        titleZh: "工具桥接模板 · 外部业务 API 工具（实时渲染）",
        titleEn: "Tool Bridge · External Business API Tools (Live Render)",
        descZh: "针对非编程 API 工具（订单/CRM/天气等）自动切换中性外部脚本措辞，不提及本地仓库。",
        descEn: "Uses neutral external-script wording for non-coding API tools without mentioning local repositories.",
        text: bizBridgePreview,
      }),
      mkItem({
        id: "warm_task_reminder",
        category: "protocol",
        titleZh: "任务流热续聊防漂移紧凑索引",
        titleEn: "Task Lane Warm-Turn Compact Tool Index",
        descZh: s.taskLaneToolSpecEvery > 0
          ? `热续聊中间轮发送的紧凑工具索引（每 ${s.taskLaneToolSpecEvery} 轮或漂移时自动重发完整 Schema）。`
          : "热续聊中间轮发送的紧凑工具索引（已关闭定期重发，仅检测到漂移或拒答时重发完整 Schema）。",
        descEn: s.taskLaneToolSpecEvery > 0
          ? `Compact tool-name index sent on intermediate warm turns (full schema refreshes every ${s.taskLaneToolSpecEvery} turns or on drift).`
          : "Compact tool-name index sent on intermediate warm turns (periodic refresh off; refreshes full schema on drift or refusal).",
        envKey: "TASK_LANE_TOOL_SPEC_EVERY",
        text: warmWsReminderPreview,
      }),
      mkItem({
        id: "auto_recovery_corrections",
        category: "protocol",
        titleZh: "异常自愈纠偏提示（软拒答 & 云端工具劫持）",
        titleEn: "Auto-Recovery Correction Notes (Soft Refusal & Hijack)",
        descZh: "常规首轮零注入；仅当上游误判“无本地设备”软拒答或 fast 误调云端工具时自动触发单次重试纠偏。",
        descEn: "Zero-mutation on Attempt 1; injected only during 1-shot transparent recovery from cloud soft-refusal or fast-mode hijack.",
        text: autoRecoveryPreview,
      }),
      mkItem({
        id: "attachment_file_banner",
        category: "protocol",
        titleZh: "随轮上传文件防误读横幅",
        titleEn: "Per-Turn Uploaded File Disambiguation Banner",
        descZh: "请求包含 PDF/文档附件时自动标注为云端随轮附件而非本地路径，避免误调本地文件工具。",
        descEn: "Clarifies that per-turn document attachments are directly attached rather than paths on the caller's machine.",
        text: fileBannerPreview,
      }),
      mkItem({
        id: "oob_archive",
        category: "protocol",
        titleZh: "超大上下文 OOB 归档引导（带工具）",
        titleEn: "Oversized Context OOB Archive Header (With Tools)",
        descZh: "超限历史自动上传云端附件时的引导头；隐藏临时文件名防止模型误调本地 Read 工具。",
        descEn: "Header used when oversized transcripts offload to cloud attachments; hides temp filename to prevent local Read misfires.",
        text: oobColdPreview,
      }),
      mkItem({
        id: "json_coexist",
        category: "protocol",
        titleZh: "JSON Schema 结构化输出 & 工具共存规则",
        titleEn: "Structured JSON Output & Tool Coexistence Rule",
        descZh: "同时传入 tools 与 response_format 时明确优先级：先调工具，最终回复再输出纯 JSON。",
        descEn: "Disambiguates priority when tools and response_format are both active: emit tool calls first, raw JSON on final reply.",
        text: jsonCoexistPreview,
      }),
      mkItem({
        id: "sanitizer_rules",
        category: "protocol",
        titleZh: "系统提示词防风控清洗规则摘要",
        titleEn: "System Prompt Anti-Block Sanitizer Summary",
        descZh: "防 AWS BUILT_IN 审核与 CLI 身份冲突的清洗流水线摘要。",
        descEn: "Summary of the anti-block and IDE-persona neutralization pipeline.",
        envKey: "SANITIZE_CLIENT_SYSTEM_PROMPT",
        text: sanitizerSummary,
      }),
    ];

    sendJson(res, 200, {
      ok: true,
      totalCount: items.length,
      settings: {
        taskLaneToolSpecEvery: s.taskLaneToolSpecEvery,
        proactiveWorkspaceTools: s.proactiveWorkspaceTools,
        sanitizeClientSystemPrompt: s.sanitizeClientSystemPrompt,
        toolBridgeMode: s.toolBridgeMode,
      },
      items,
    });
    return true;
  }

  if (route === "/v1/admin/affinity/clear" && req.method === "POST") {
    keyPool.clearAffinity();
    sendJson(res, 200, { ok: true });
    return true;
  }

  // 7. Model Access Control
  if (route === "/v1/admin/models" && req.method === "GET") {
    const catalogKey = keyPool.enabledKeyCount() > 0 ? keyPool.peekKeyForCatalog() : "";
    const taskLaneEnabled = keyPool.getSettings().taskLaneEnabled;
    const live = filterTaskLaneModels(
      await listLiveModels(catalogKey, ctx.modelListFetcher),
      taskLaneEnabled
    );
    sendJson(res, 200, {
      models: filterTaskLaneModels(modelAccess.buildAdminCatalog(live), taskLaneEnabled),
      disabledModels: modelAccess.disabledSnapshot()
    });
    return true;
  }

  if (route === "/v1/admin/models/batch" && req.method === "POST") {
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!isRecord(body) || typeof body.action !== "string") {
      throw new GatewayError("`action` string required.", 400, "invalid_request_error");
    }
    const action = body.action;
    if (action !== "enable" && action !== "disable" && action !== "enable_all" && action !== "set_only_enabled") {
      throw new GatewayError("Unsupported batch action.", 400, "invalid_request_error");
    }
    const models = Array.isArray(body.models) ? body.models.filter((x): x is string => typeof x === "string") : [];
    const allCatalogIds = Array.isArray(body.allCatalogIds)
      ? body.allCatalogIds.filter((x): x is string => typeof x === "string")
      : [];
    const updated = modelAccess.applyBatchUpdate({ action, models, allCatalogIds });
    sendJson(res, 200, { ok: true, ...updated });
    return true;
  }

  // 9. Playground
  if (route === "/v1/admin/playground" && req.method === "POST") {
    const body = await readJsonBody(req, config.maxBodyBytes);
    if (!isRecord(body) || typeof body.prompt !== "string") {
      throw new GatewayError("`prompt` string required.", 400, "invalid_request_error");
    }
    const chatBody = {
      model: typeof body.model === "string" ? body.model : "quick-balanced",
      stream: false,
      messages: [{ role: "user", content: body.prompt }]
    };
    const turn = openAiChatAdapter.parse(chatBody, {}, abortSignal);
    const taskLaneEnabled = keyPool.getSettings().taskLaneEnabled;
    const canonicalPgModel = resolveKnownModelId(turn.requestedModel, { taskLaneEnabled });
    if (!canonicalPgModel) {
      throw new GatewayError(`Model '${turn.requestedModel}' not found.`, 404, "model_not_found", "model");
    }
    if (
      (TASK_LANE_MODEL_IDS as readonly string[]).includes(canonicalPgModel) &&
      !taskLaneEnabled
    ) {
      throw new GatewayError(
        `Model '${turn.requestedModel}' is not enabled on this gateway.`,
        404,
        "model_not_found",
        "model"
      );
    }
    turn.scope = "admin_playground";
    const lang = resolveAdminLang(req);
    const traceId = traceLogger.startTrace("playground", turn, { keyName: lang === "zh" ? "后台拨测台" : "Playground" });
    const rawEvents = engine.executeTurnWithPool(
      turn,
      keyPool,
      (meta) => traceLogger.bindExecutionMeta(traceId, meta)
    );
    const events = ctx.tapStreamWithTrace(rawEvents, traceId);
    const json = await openAiChatAdapter.collectJson(events, turn);
    sendJson(res, 200, json);
    return true;
  }

  return false;
}
