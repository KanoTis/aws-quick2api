/**
 * Dashboard routing settings, prompt editor, live playground, keyboard/CSP event
 * delegation, initial session boot, and self-updater / release-notes fragment.
 */
export const DASHBOARD_CLIENT_SETTINGS_SCRIPT = `    function setRoutingAutoSaveState(state, customMsg) {
      const el = $("routingAutoSaveStatus");
      if (!el) return;
      el.className = "autosave-pill " + state;
      if (state === "saving") {
        el.innerHTML = '<span class="inline-spin"></span> ' + esc(customMsg || tr("正在保存...", "Saving..."));
      } else if (state === "err") {
        el.textContent = "✕ " + (customMsg || tr("保存失败", "Save failed"));
      } else {
        el.textContent = "✓ " + (customMsg || tr("已自动保存", "Auto-saved"));
      }
    }

    function collectRoutingSettingsPayload() {
      const promptVal = (window.__activeCustomAgentPrompt || "").trim();
      const isBuiltInDefault = promptVal === (window.__defaultCustomAgentPrompt || "").trim();
      const anchorVal = (window.__activeTaskLaneAnchorPrompt || "").trim();
      const isAnchorDefault = anchorVal === (window.__defaultTaskLaneAnchorPrompt || "").trim();
      const extraNoteVal = (window.__activeToolBridgeExtraNote || "").trim();
      const rawSpecEvery = Number($("cfgTaskLaneToolSpecEvery") ? $("cfgTaskLaneToolSpecEvery").value : 6);
      const specEvery = Number.isFinite(rawSpecEvery) ? Math.max(0, Math.min(50, Math.trunc(rawSpecEvery))) : 6;
      const rawTtl = Number($("cfgAffinityTtl") ? $("cfgAffinityTtl").value : 3600);
      const ttlSeconds = Number.isFinite(rawTtl) ? Math.max(60, Math.min(86400, Math.round(rawTtl))) : 3600;
      return {
        lbStrategy: $("cfgLbStrategy") ? $("cfgLbStrategy").value : "quota-aware",
        sessionAffinityEnabled: $("cfgAffinityEnabled") ? $("cfgAffinityEnabled").checked : true,
        sessionAffinityTtlSeconds: ttlSeconds,
        autoDisableExhaustedKeys: $("cfgAutoDisable") ? $("cfgAutoDisable").checked : true,
        incognitoMode: $("cfgIncognitoMode") ? $("cfgIncognitoMode").checked : true,
        taskLaneEnabled: $("cfgTaskLaneEnabled") ? $("cfgTaskLaneEnabled").checked : false,
        taskLaneStateful: $("cfgTaskLaneStateful") ? $("cfgTaskLaneStateful").checked : true,
        autoEnsureCodingAgent: $("cfgAutoEnsureCodingAgent") ? $("cfgAutoEnsureCodingAgent").checked : true,
        customAgentPrompt: isBuiltInDefault ? "" : promptVal,
        taskLaneAnchorPrompt: isAnchorDefault ? "" : anchorVal,
        taskLaneToolSpecEvery: specEvery,
        proactiveWorkspaceTools: $("cfgProactiveWorkspaceTools") ? $("cfgProactiveWorkspaceTools").checked : true,
        toolBridgeExtraNote: extraNoteVal,
        showRoutedModelInThinking: $("cfgShowRoutedModel") ? $("cfgShowRoutedModel").value : "true",
        sanitizeClientSystemPrompt: $("cfgSanitizeClientSystemPrompt") ? $("cfgSanitizeClientSystemPrompt").value : "whitelist",
        toolBridgeMode: $("cfgToolBridgeMode") ? $("cfgToolBridgeMode").value : "auto"
      };
    }

    let routingSaveSeq = 0;
    let routingTtlDebounce = null;
    async function saveRoutingSettingsNow(toastMsg) {
      const seq = ++routingSaveSeq;
      setRoutingAutoSaveState("saving");
      try {
        const res = await api("/v1/admin/settings", {
          method: "POST",
          body: JSON.stringify(collectRoutingSettingsPayload())
        });
        if (seq !== routingSaveSeq) return;
        if (lastConsoleData && res && res.settings) lastConsoleData.settings = res.settings;
        setRoutingAutoSaveState("saved", tr("已自动保存", "Auto-saved"));
        if ($("mStrategyTag") && $("cfgLbStrategy")) {
          $("mStrategyTag").textContent = $("cfgLbStrategy").value;
        }
        if (typeof window.__syncAdvRoutingSummary === "function") window.__syncAdvRoutingSummary();
        notify(toastMsg || tr("策略已自动保存并热生效。", "Setting saved and applied."));
      } catch (e) {
        if (seq !== routingSaveSeq) return;
        setRoutingAutoSaveState("err", tr("保存失败", "Save failed"));
        notify(e.message, true);
        await loadConsoleData("");
      }
    }

    if ($("cfgLbStrategy")) {
      $("cfgLbStrategy").onchange = () => void saveRoutingSettingsNow(tr("多账号分配策略已自动保存。", "Load balancing strategy saved."));
    }
    if ($("cfgAffinityEnabled")) {
      $("cfgAffinityEnabled").onchange = () => void saveRoutingSettingsNow(
        $("cfgAffinityEnabled").checked
          ? tr("已开启粘性会话并自动保存。", "Sticky session enabled & saved.")
          : tr("已关闭粘性会话并自动保存。", "Sticky session disabled & saved.")
      );
    }
    if ($("cfgAffinityTtl")) {
      const scheduleTtlSave = () => {
        if (routingTtlDebounce) clearTimeout(routingTtlDebounce);
        setRoutingAutoSaveState("saving", tr("等待输入完成...", "Pending..."));
        routingTtlDebounce = setTimeout(() => {
          routingTtlDebounce = null;
          void saveRoutingSettingsNow(tr("粘性会话保留时长已自动保存。", "Sticky session TTL saved."));
        }, 500);
      };
      $("cfgAffinityTtl").addEventListener("input", scheduleTtlSave);
      $("cfgAffinityTtl").addEventListener("change", () => {
        if (routingTtlDebounce) { clearTimeout(routingTtlDebounce); routingTtlDebounce = null; }
        void saveRoutingSettingsNow(tr("粘性会话保留时长已自动保存。", "Sticky session TTL saved."));
      });
    }
    if ($("cfgAutoDisable")) {
      $("cfgAutoDisable").onchange = () => void saveRoutingSettingsNow(tr("故障自动跳过策略已自动保存。", "Auto-disable setting saved."));
    }
    if ($("cfgIncognitoMode")) {
      $("cfgIncognitoMode").onchange = () => {
        const wantOn = $("cfgIncognitoMode").checked;
        void saveRoutingSettingsNow(wantOn
          ? tr("已开启无痕隐私模式并自动保存。", "Incognito Privacy Mode enabled & saved.")
          : tr("已关闭无痕隐私模式并自动保存。", "Incognito Privacy Mode disabled & saved."));
      };
    }
    if ($("cfgTaskLaneEnabled")) {
      $("cfgTaskLaneEnabled").onchange = async () => {
        const wantOn = $("cfgTaskLaneEnabled").checked;
        if ($("cfgTaskLaneStateful")) $("cfgTaskLaneStateful").disabled = !wantOn;
        if ($("taskLaneStatefulRow")) {
          $("taskLaneStatefulRow").classList.toggle("is-collapsed", !wantOn);
          $("taskLaneStatefulRow").setAttribute("aria-hidden", wantOn ? "false" : "true");
        }
        await saveRoutingSettingsNow(wantOn
          ? tr("已热启用实验性任务流通道（quick-opus55，底层模型由 AWS Quick 动态决定）并自动保存。", "Experimental task lane (quick-opus55; dynamically routed by AWS Quick) enabled & saved.")
          : tr("已热关闭实验性任务流通道，已切回标准 Cloud 通道。", "Experimental task lane disabled (reverted to standard cloud lane)."));
        if (typeof loadModelsCatalog === "function") void loadModelsCatalog(false);
      };
    }
    if ($("cfgTaskLaneStateful")) {
      $("cfgTaskLaneStateful").onchange = () => {
        const wantOn = $("cfgTaskLaneStateful").checked;
        void saveRoutingSettingsNow(wantOn
          ? tr("任务流通道已切换为热持续会话（闲置自动硬清）。", "Task lane set to stateful warm sessions (auto-purge on idle).")
          : tr("任务流通道已切换为单轮无痕模式（每轮用完即硬清）。", "Task lane set to stateless mode (auto-purge every turn)."));
      };
    }
    if ($("cfgAutoEnsureCodingAgent")) {
      $("cfgAutoEnsureCodingAgent").onchange = async () => {
        if (typeof window.__syncPromptUiState === "function") window.__syncPromptUiState();
        await saveRoutingSettingsNow(tr("自动编程助手策略已自动保存。", "Coding assistant policy saved."));
      };
    }
    if ($("cfgTaskLaneToolSpecEvery")) {
      $("cfgTaskLaneToolSpecEvery").onchange = async () => {
        if (typeof window.__syncPromptUiState === "function") window.__syncPromptUiState();
        await saveRoutingSettingsNow(tr("长对话工具防漂移周期已自动保存。", "Long-thread tool refresh interval saved."));
        if (typeof refreshPromptInspectorIfOpen === "function") void refreshPromptInspectorIfOpen();
      };
    }
    if ($("cfgProactiveWorkspaceTools")) {
      $("cfgProactiveWorkspaceTools").onchange = async () => {
        if (typeof window.__syncPromptUiState === "function") window.__syncPromptUiState();
        await saveRoutingSettingsNow(
          $("cfgProactiveWorkspaceTools").checked
            ? tr("已开启工作区工具主动行动力提示。", "Proactive workspace tool lookup enabled.")
            : tr("已关闭工作区工具主动行动力提示。", "Proactive workspace tool lookup disabled.")
        );
        if (typeof refreshPromptInspectorIfOpen === "function") void refreshPromptInspectorIfOpen();
      };
    }
    if ($("cfgShowRoutedModel")) {
      $("cfgShowRoutedModel").onchange = () => void saveRoutingSettingsNow(tr("思考顶部模型标注策略已自动保存。", "Thinking header model display saved."));
    }

    window.__syncPromptStrategySummary = () => {
      const el = $("promptStrategySummary");
      if (!el) return;
      const agentOn = $("cfgAutoEnsureCodingAgent") ? $("cfgAutoEnsureCodingAgent").checked : true;
      const hasCustomAgent = Boolean(window.__activeCustomAgentPrompt && window.__activeCustomAgentPrompt.trim() && window.__activeCustomAgentPrompt.trim() !== (window.__defaultCustomAgentPrompt || "").trim());
      const agentTxt = !agentOn ? tr("助手关", "Agent Off") : hasCustomAgent ? tr("自定义助手", "Custom Agent") : tr("默认助手", "Default Agent");
      const hasCustomAnchor = Boolean(window.__activeTaskLaneAnchorPrompt && window.__activeTaskLaneAnchorPrompt.trim() && window.__activeTaskLaneAnchorPrompt.trim() !== (window.__defaultTaskLaneAnchorPrompt || "").trim());
      const anchorTxt = hasCustomAnchor ? tr("自定义锚点", "Custom Anchor") : tr("默认锚点", "Default Anchor");
      const specEvery = $("cfgTaskLaneToolSpecEvery") ? (parseInt($("cfgTaskLaneToolSpecEvery").value, 10) || 0) : 6;
      const specTxt = specEvery > 0 ? tr(specEvery + " 轮防漂移", "Refresh/" + specEvery + "t") : tr("定期重发关", "Periodic Off");
      const proOn = $("cfgProactiveWorkspaceTools") ? $("cfgProactiveWorkspaceTools").checked : true;
      const proTxt = proOn ? tr("主动查项目", "Proactive Lookup") : tr("主动提示关", "Proactive Off");
      const hasExtra = Boolean(window.__activeToolBridgeExtraNote && window.__activeToolBridgeExtraNote.trim());
      el.textContent = [agentTxt, anchorTxt, specTxt, proTxt].concat(hasExtra ? [tr("含追加备注", "+Extra Note")] : []).join(" · ");
    };

    window.__syncAdvRoutingSummary = () => {
      const el = $("advRoutingSummary");
      if (el) {
        const lb = $("cfgLbStrategy") ? $("cfgLbStrategy").value : "quota-aware";
        const lbTxt = lb === "least-busy"
          ? tr("空闲优先", "Least Busy")
          : lb === "round-robin"
            ? tr("均匀轮询", "Round Robin")
            : tr("按余量分配", "Quota-Aware");
        const affOn = $("cfgAffinityEnabled") ? $("cfgAffinityEnabled").checked : true;
        const ttl = $("cfgAffinityTtl") ? (parseInt($("cfgAffinityTtl").value, 10) || 3600) : 3600;
        const affTxt = affOn ? tr("粘性 " + ttl + "s", "Sticky " + ttl + "s") : tr("粘性关", "Sticky Off");
        const autoDis = $("cfgAutoDisable") ? $("cfgAutoDisable").checked : true;
        const disTxt = autoDis ? tr("自动熔断", "Auto-Failover") : tr("熔断关", "Failover Off");
        el.textContent = [lbTxt, affTxt, disTxt].join(" · ");
      }
      if (typeof window.__syncPromptStrategySummary === "function") window.__syncPromptStrategySummary();
      if (typeof window.__syncResetRoutingBtn === "function") window.__syncResetRoutingBtn();
    };
    window.__syncResetRoutingBtn = () => {
      const btn = $("resetRoutingDefaultsBtn");
      if (!btn) return;
      const cur = collectRoutingSettingsPayload();
      const hasTaskLane = Boolean($("cfgTaskLaneEnabled"));
      const isModified =
        cur.lbStrategy !== "quota-aware" ||
        cur.sessionAffinityEnabled !== true ||
        Number(cur.sessionAffinityTtlSeconds) !== 3600 ||
        cur.autoDisableExhaustedKeys !== true ||
        cur.incognitoMode !== true ||
        cur.autoEnsureCodingAgent !== true ||
        Boolean(cur.customAgentPrompt && cur.customAgentPrompt.trim()) ||
        Boolean(cur.taskLaneAnchorPrompt && cur.taskLaneAnchorPrompt.trim()) ||
        Number(cur.taskLaneToolSpecEvery) !== 6 ||
        cur.proactiveWorkspaceTools !== true ||
        Boolean(cur.toolBridgeExtraNote && cur.toolBridgeExtraNote.trim()) ||
        (cur.showRoutedModelInThinking || "true") !== "true" ||
        (cur.sanitizeClientSystemPrompt || "whitelist") !== "whitelist" ||
        (cur.toolBridgeMode || "auto") !== "auto" ||
        (hasTaskLane && (cur.taskLaneEnabled === true || cur.taskLaneStateful === false));
      btn.style.display = isModified ? "inline-flex" : "none";
    };
    if ($("resetRoutingDefaultsBtn")) {
      $("resetRoutingDefaultsBtn").onclick = async () => {
        const ok = await uiConfirm({
          title: tr("恢复本面板默认设置", "Reset Routing Panel Defaults"),
          desc: tr(
            "仅将「路由与亲和策略」面板内的设置项恢复为出厂默认值（不改动账号凭证、网关子密钥、模型开关与请求日志）。确认继续吗？",
            "Reset ONLY the settings in this Routing & Policy panel back to factory defaults? Accounts, sub-keys, model toggles, and logs will NOT be affected."
          ),
          okText: tr("恢复默认", "Reset Defaults")
        });
        if (!ok) return;
        if ($("cfgLbStrategy")) { $("cfgLbStrategy").value = "quota-aware"; syncSelectUi($("cfgLbStrategy")); }
        if ($("cfgAffinityEnabled")) $("cfgAffinityEnabled").checked = true;
        if ($("cfgAffinityTtl")) $("cfgAffinityTtl").value = "3600";
        if ($("cfgAutoDisable")) $("cfgAutoDisable").checked = true;
        if ($("cfgIncognitoMode")) $("cfgIncognitoMode").checked = true;
        if ($("cfgTaskLaneEnabled")) $("cfgTaskLaneEnabled").checked = false;
        if ($("cfgTaskLaneStateful")) {
          $("cfgTaskLaneStateful").checked = true;
          $("cfgTaskLaneStateful").disabled = true;
        }
        if ($("taskLaneStatefulRow")) {
          $("taskLaneStatefulRow").classList.add("is-collapsed");
          $("taskLaneStatefulRow").setAttribute("aria-hidden", "true");
        }
        if ($("cfgAutoEnsureCodingAgent")) $("cfgAutoEnsureCodingAgent").checked = true;
        window.__activeCustomAgentPrompt = "";
        window.__customAgentPromptBaseHash = "";
        window.__activeTaskLaneAnchorPrompt = "";
        window.__taskLaneAnchorPromptBaseHash = "";
        window.__activeToolBridgeExtraNote = "";
        if ($("cfgTaskLaneToolSpecEvery")) { $("cfgTaskLaneToolSpecEvery").value = "6"; syncSelectUi($("cfgTaskLaneToolSpecEvery")); }
        if ($("cfgProactiveWorkspaceTools")) $("cfgProactiveWorkspaceTools").checked = true;
        if ($("cfgShowRoutedModel")) { $("cfgShowRoutedModel").value = "true"; syncSelectUi($("cfgShowRoutedModel")); }
        if ($("cfgSanitizeClientSystemPrompt")) { $("cfgSanitizeClientSystemPrompt").value = "whitelist"; syncSelectUi($("cfgSanitizeClientSystemPrompt")); }
        if ($("cfgToolBridgeMode")) { $("cfgToolBridgeMode").value = "auto"; syncSelectUi($("cfgToolBridgeMode")); }
        if (typeof window.__syncPromptUiState === "function") window.__syncPromptUiState();
        if (typeof window.__syncAdvRoutingSummary === "function") window.__syncAdvRoutingSummary();
        await saveRoutingSettingsNow(tr("已恢复本面板默认设置并自动保存。", "Routing & policy settings restored to defaults."));
        if (typeof refreshPromptInspectorIfOpen === "function") void refreshPromptInspectorIfOpen();
        if (typeof loadModelsCatalog === "function") void loadModelsCatalog(false);
      };
    }
    if ($("advRoutingToggleBtn") && $("advRoutingBox")) {
      $("advRoutingToggleBtn").onclick = () => {
        const isOpen = $("advRoutingBox").classList.toggle("open");
        $("advRoutingToggleBtn").setAttribute("aria-expanded", isOpen ? "true" : "false");
        if (isOpen && $("cfgLbStrategy") && typeof syncSelectUi === "function") {
          syncSelectUi($("cfgLbStrategy"));
        }
      };
    }

    window.__syncSanitizeModeHint = () => {
      const hintEl = $("sanitizeModeHint");
      const selEl = $("cfgSanitizeClientSystemPrompt");
      if (!hintEl || !selEl) return;
      const mode = selEl.value || "whitelist";
      if (mode === "true") {
        hintEl.textContent = tr(
          "旧版柔化规则，保留项目规则；建议改选「白名单瘦身」获得更稳体验。",
          "Legacy compat mode keeping project rules; Whitelist Diet is recommended."
        );
      } else if (mode === "whitelist") {
        hintEl.textContent = tr(
          "自动精简 Claude Code / Cursor 等 IDE 冗余外壳，保留项目规则与工具，减少拒答（推荐）。",
          "Distills heavy IDE shells (Claude Code / Cursor / Codex) while keeping project rules & tools (recommended)."
        );
      } else if (mode === "strip") {
        hintEl.textContent = tr(
          "仅保留工具定义，完全忽略客户端系统提示词；防误拦最强，但会忽略自定义规则。",
          "Keeps only tool schemas and drops client system prompts; strongest anti-block but ignores custom rules."
        );
      } else {
        hintEl.textContent = tr(
          "原样保留客户端提示词，改动最小，适合普通聊天和常规 API 调用。",
          "Preserves client system prompts with minimal edits; ideal for plain chat and standard APIs."
        );
      }
    };

    window.__syncToolBridgeModeHint = () => {
      const hintEl = $("toolBridgeModeHint");
      const selEl = $("cfgToolBridgeMode");
      if (!hintEl || !selEl) return;
      const mode = selEl.value || "auto";
      if (mode === "native") {
        hintEl.textContent = tr(
          "仅使用原生 Outpost MCP 工具通道（需 OAuth 凭证）；不支持的凭证不再自动回退 XML。",
          "Uses native Outpost MCP only (requires OAuth credentials); disables automatic XML fallback."
        );
      } else if (mode === "xml") {
        hintEl.textContent = tr(
          "强制使用传统 XML <tool_call> 提示词桥接，不启用 Outpost 虚拟设备与技能预加载。",
          "Forces legacy XML <tool_call> prompt bridging without virtual Outpost registration or skill preloading."
        );
      } else {
        hintEl.textContent = tr(
          "OAuth 账号优先走原生 Outpost MCP 通道，Web Cookie 等自动回退 XML 桥接（推荐）。",
          "Uses native Outpost MCP for OAuth accounts and falls back to XML bridge for Web Cookie accounts (recommended)."
        );
      }
    };

    function hasPromptDefaultUpdate(mode) {
      if (mode === "agent") {
        const custom = (window.__activeCustomAgentPrompt || "").trim();
        const defVal = (window.__defaultCustomAgentPrompt || "").trim();
        const baseH = (window.__customAgentPromptBaseHash || "").trim();
        const curH = (window.__defaultCustomAgentPromptHash || "").trim();
        return Boolean(custom && custom !== defVal && baseH && curH && baseH !== curH);
      }
      if (mode === "anchor") {
        const custom = (window.__activeTaskLaneAnchorPrompt || "").trim();
        const defVal = (window.__defaultTaskLaneAnchorPrompt || "").trim();
        const baseH = (window.__taskLaneAnchorPromptBaseHash || "").trim();
        const curH = (window.__defaultTaskLaneAnchorPromptHash || "").trim();
        return Boolean(custom && custom !== defVal && baseH && curH && baseH !== curH);
      }
      return false;
    }

    window.__syncPromptUiState = () => {
      window.__syncSanitizeModeHint();
      if (typeof window.__syncToolBridgeModeHint === "function") window.__syncToolBridgeModeHint();
      if (typeof window.__syncPromptStrategySummary === "function") window.__syncPromptStrategySummary();
      if (typeof window.__syncResetRoutingBtn === "function") window.__syncResetRoutingBtn();
      const hasCustomAgent = !!(window.__activeCustomAgentPrompt && window.__activeCustomAgentPrompt.trim() && window.__activeCustomAgentPrompt.trim() !== (window.__defaultCustomAgentPrompt || "").trim());
      const agentHasUpdate = hasPromptDefaultUpdate("agent");
      if ($("agentPromptStateBadge")) {
        $("agentPromptStateBadge").className = agentHasUpdate ? "pill pill-warn" : hasCustomAgent ? "pill pill-ok" : "pill";
        $("agentPromptStateBadge").textContent = agentHasUpdate
          ? tr("已自定义 · 默认有更新", "Custom · New Default")
          : hasCustomAgent
            ? tr("已自定义", "Custom")
            : tr("默认模板", "Default");
      }
      const hasCustomAnchor = !!(window.__activeTaskLaneAnchorPrompt && window.__activeTaskLaneAnchorPrompt.trim() && window.__activeTaskLaneAnchorPrompt.trim() !== (window.__defaultTaskLaneAnchorPrompt || "").trim());
      const anchorHasUpdate = hasPromptDefaultUpdate("anchor");
      if ($("anchorPromptStateBadge")) {
        $("anchorPromptStateBadge").className = anchorHasUpdate ? "pill pill-warn" : hasCustomAnchor ? "pill pill-ok" : "pill";
        $("anchorPromptStateBadge").textContent = anchorHasUpdate
          ? tr("已自定义 · 默认有更新", "Custom · New Default")
          : hasCustomAnchor
            ? tr("已自定义", "Custom")
            : tr("默认模板", "Default");
      }
      const hasExtraNote = !!(window.__activeToolBridgeExtraNote && window.__activeToolBridgeExtraNote.trim());
      if ($("extraNoteStateBadge")) {
        $("extraNoteStateBadge").className = hasExtraNote ? "pill pill-ok" : "pill";
        $("extraNoteStateBadge").textContent = hasExtraNote ? tr("已设置", "Set") : tr("未设置", "Unset");
      }
      if ($("promptSuiteStateBadge")) {
        const anyUpdate = agentHasUpdate || anchorHasUpdate;
        const customCnt = (hasCustomAgent ? 1 : 0) + (hasCustomAnchor ? 1 : 0) + (hasExtraNote ? 1 : 0) +
          (($("cfgAutoEnsureCodingAgent") && !$("cfgAutoEnsureCodingAgent").checked) ? 1 : 0) +
          (($("cfgProactiveWorkspaceTools") && !$("cfgProactiveWorkspaceTools").checked) ? 1 : 0) +
          (($("cfgTaskLaneToolSpecEvery") && Number($("cfgTaskLaneToolSpecEvery").value) !== 6) ? 1 : 0);
        $("promptSuiteStateBadge").className = anyUpdate ? "pill pill-warn" : customCnt > 0 ? "pill pill-ok" : "pill";
        $("promptSuiteStateBadge").textContent = anyUpdate
          ? tr("默认有更新", "New Default")
          : customCnt > 0
            ? tr("已调整 " + customCnt + " 项", customCnt + " Custom")
            : tr("默认预设", "Default");
      }
    };

    let activePromptEditorMode = "agent";
    function openPromptEditor(mode) {
      activePromptEditorMode = mode || "agent";
      if (activePromptEditorMode === "anchor") {
        const defVal = window.__defaultTaskLaneAnchorPrompt || "";
        const curVal = window.__activeTaskLaneAnchorPrompt || "";
        $("promptEditorTitle").textContent = tr("编辑任务流定时锚点指令", "Edit Task Lane Anchor Prompt");
        $("promptEditorDesc").textContent = tr(
          "写入任务流通道定时锚点（q2a-opus-anchor）的高信任 prompt_override；建议保留 <tool_call> 授权与定时触发回 OK（留空或恢复默认将使用内置模板）。",
          "High-trust prompt_override for the task-lane scheduled anchor (q2a-opus-anchor); keep <tool_call> authorization and schedule OK reply (blank or reset uses built-in)."
        );
        $("promptEditorTextarea").placeholder = "";
        $("promptEditorTextarea").maxLength = 2000;
        $("promptEditorTextarea").value = curVal.trim() || defVal;
      } else if (activePromptEditorMode === "extra") {
        const curVal = window.__activeToolBridgeExtraNote || "";
        $("promptEditorTitle").textContent = tr("编辑工具桥接自定义追加偏好", "Edit Tool Bridge Extra Note");
        $("promptEditorDesc").textContent = tr(
          "可选追加在工具桥接模板末尾的一句话偏好（最多 600 字，留空则不追加），绝不覆盖核心 <tool_call> 解析协议。",
          "Optional preference line (up to 600 chars, blank disables) appended safely after the core <tool_call> protocol."
        );
        $("promptEditorTextarea").placeholder = tr("例如：回答最终总结时优先使用中文。", "Example: Prefer concise Chinese summaries in final answers.");
        $("promptEditorTextarea").value = curVal;
      } else {
        const defVal = window.__defaultCustomAgentPrompt || "";
        const curVal = window.__activeCustomAgentPrompt || "";
        $("promptEditorTitle").textContent = tr("编辑 Cloud 默认智能体指令", "Edit Cloud Default Agent Prompt");
        $("promptEditorDesc").textContent = tr(
          "新建或批量同步 Cloud 默认助手时写入的指令（留空或恢复默认将使用内置模板）。",
          "Default instruction written when creating or syncing Cloud default agents (blank or reset uses built-in)."
        );
        $("promptEditorTextarea").placeholder = "";
        $("promptEditorTextarea").maxLength = 4000;
        $("promptEditorTextarea").value = curVal.trim() || defVal;
      }
      if (activePromptEditorMode === "extra") $("promptEditorTextarea").maxLength = 600;
      if ($("promptEditorSaveAndSyncBtn")) {
        $("promptEditorSaveAndSyncBtn").style.display = activePromptEditorMode === "agent" ? "inline-flex" : "none";
      }
      const showUpdateBanner = hasPromptDefaultUpdate(activePromptEditorMode);
      if ($("promptUpdateBanner")) {
        $("promptUpdateBanner").style.display = showUpdateBanner ? "flex" : "none";
      }
      if ($("promptDefaultDiffBox")) {
        $("promptDefaultDiffBox").style.display = "none";
      }
      if ($("promptToggleDefaultDiffBtn")) {
        $("promptToggleDefaultDiffBtn").textContent = tr("对比新版默认", "Compare New Default");
      }
      if ($("promptDefaultDiffPre")) {
        $("promptDefaultDiffPre").textContent =
          activePromptEditorMode === "anchor"
            ? (window.__defaultTaskLaneAnchorPrompt || "")
            : (window.__defaultCustomAgentPrompt || "");
      }
      $("promptEditorModal").classList.add("open");
    }
    if ($("promptToggleDefaultDiffBtn") && $("promptDefaultDiffBox")) {
      $("promptToggleDefaultDiffBtn").onclick = () => {
        const isOpen = $("promptDefaultDiffBox").style.display !== "none";
        $("promptDefaultDiffBox").style.display = isOpen ? "none" : "flex";
        $("promptToggleDefaultDiffBtn").textContent = isOpen
          ? tr("对比新版默认", "Compare New Default")
          : tr("收起新版默认", "Hide New Default");
      };
    }
    if ($("promptAckUpdateBtn")) {
      $("promptAckUpdateBtn").onclick = async () => {
        if (activePromptEditorMode !== "agent" && activePromptEditorMode !== "anchor") return;
        try {
          const res = await api("/v1/admin/settings", {
            method: "POST",
            body: JSON.stringify({ acknowledgePromptUpdate: activePromptEditorMode })
          });
          if (lastConsoleData && res && res.settings) lastConsoleData.settings = res.settings;
          if (activePromptEditorMode === "agent") {
            window.__customAgentPromptBaseHash = (res && res.settings && res.settings.customAgentPromptBaseHash) || window.__defaultCustomAgentPromptHash || "";
          } else {
            window.__taskLaneAnchorPromptBaseHash = (res && res.settings && res.settings.taskLaneAnchorPromptBaseHash) || window.__defaultTaskLaneAnchorPromptHash || "";
          }
          if ($("promptUpdateBanner")) $("promptUpdateBanner").style.display = "none";
          window.__syncPromptUiState();
          if (typeof refreshPromptInspectorIfOpen === "function") void refreshPromptInspectorIfOpen();
          notify(tr("已保留您的自定义模板，本次版本默认更新不再提醒。", "Kept your custom template; update notice dismissed."));
        } catch (e) { notify(e.message, true); }
      };
    }
    function closePromptEditor() {
      $("promptEditorModal").classList.remove("open");
    }
    async function syncAllExistingCloudAgentsFromPromptRow(skipConfirm = false) {
      if (activeCredBatch) {
        notify(tr("提示词已保存；当前正在执行批量任务，请结束后再同步智能体。", "Prompt saved; wait for the active batch task to finish before syncing agents."), true);
        return;
      }
      if (typeof window.executeBatchAgentSync === "function") {
        await window.executeBatchAgentSync({
          mode: "upgrade",
          setAsDefault: true,
          source: "routing",
          skipConfirm: Boolean(skipConfirm),
        });
      }
    }
    if ($("promptEditorCloseBtn")) $("promptEditorCloseBtn").onclick = closePromptEditor;
    if ($("promptEditorCancelBtn")) $("promptEditorCancelBtn").onclick = closePromptEditor;
    if ($("syncAgentPromptAllBtn")) {
      $("syncAgentPromptAllBtn").onclick = () => void syncAllExistingCloudAgentsFromPromptRow(false);
    }
    if ($("promptEditorModal")) {
      $("promptEditorModal").onclick = (e) => { if (e.target === $("promptEditorModal")) closePromptEditor(); };
    }
    if ($("promptEditorResetBtn")) {
      $("promptEditorResetBtn").onclick = () => {
        if (activePromptEditorMode === "anchor") {
          $("promptEditorTextarea").value = window.__defaultTaskLaneAnchorPrompt || "";
        } else if (activePromptEditorMode === "extra") {
          $("promptEditorTextarea").value = "";
        } else {
          $("promptEditorTextarea").value = window.__defaultCustomAgentPrompt || "";
        }
      };
    }
    async function savePromptEditorValue(alsoSyncExisting) {
      const saveBtn = $("promptEditorSaveBtn");
      const saveSyncBtn = $("promptEditorSaveAndSyncBtn");
      if (saveBtn && saveBtn.disabled) return;
      const val = $("promptEditorTextarea").value.trim();
      let bodyPatch = {};
      if (activePromptEditorMode === "anchor") {
        const defVal = (window.__defaultTaskLaneAnchorPrompt || "").trim();
        const normalized = val === defVal ? "" : val.slice(0, 2000);
        bodyPatch = {
          taskLaneAnchorPrompt: normalized,
          ...(normalized ? { acknowledgePromptUpdate: "anchor" } : {}),
        };
      } else if (activePromptEditorMode === "extra") {
        bodyPatch = { toolBridgeExtraNote: val.slice(0, 600) };
      } else {
        const defVal = (window.__defaultCustomAgentPrompt || "").trim();
        const normalized = val === defVal ? "" : val.slice(0, 4000);
        bodyPatch = {
          customAgentPrompt: normalized,
          ...(normalized ? { acknowledgePromptUpdate: "agent" } : {}),
        };
      }
      if (saveBtn) saveBtn.disabled = true;
      if (saveSyncBtn) saveSyncBtn.disabled = true;
      routingSaveSeq += 1;
      try {
        const res = await api("/v1/admin/settings", { method: "POST", body: JSON.stringify(bodyPatch) });
        if (lastConsoleData && res && res.settings) lastConsoleData.settings = res.settings;
        if (activePromptEditorMode === "anchor") {
          window.__activeTaskLaneAnchorPrompt = (res && res.settings && res.settings.taskLaneAnchorPrompt) || "";
          window.__taskLaneAnchorPromptBaseHash = (res && res.settings && res.settings.taskLaneAnchorPromptBaseHash) || "";
        } else if (activePromptEditorMode === "extra") {
          window.__activeToolBridgeExtraNote = (res && res.settings && res.settings.toolBridgeExtraNote) || "";
        } else {
          window.__activeCustomAgentPrompt = (res && res.settings && res.settings.customAgentPrompt) || "";
          window.__customAgentPromptBaseHash = (res && res.settings && res.settings.customAgentPromptBaseHash) || "";
        }
        window.__syncPromptUiState();
        if (typeof window.__syncAdvRoutingSummary === "function") window.__syncAdvRoutingSummary();
        closePromptEditor();
        if (typeof refreshPromptInspectorIfOpen === "function") void refreshPromptInspectorIfOpen();
        setRoutingAutoSaveState("saved", tr("已自动保存", "Auto-saved"));
        if (alsoSyncExisting && activePromptEditorMode === "agent") {
          await syncAllExistingCloudAgentsFromPromptRow(true);
        } else {
          notify(tr("提示词配置已保存并热生效。", "Prompt setting saved and hot-applied."));
        }
      } catch (e) { notify(e.message, true); }
      finally {
        if (saveBtn) saveBtn.disabled = false;
        if (saveSyncBtn) saveSyncBtn.disabled = false;
      }
    }
    if ($("promptEditorSaveBtn")) {
      $("promptEditorSaveBtn").onclick = () => void savePromptEditorValue(false);
    }
    if ($("promptEditorSaveAndSyncBtn")) {
      $("promptEditorSaveAndSyncBtn").onclick = () => void savePromptEditorValue(true);
    }

    let promptInspectorItemsCache = [];
    let promptInspectorCat = "all";
    function renderPromptInspectorList() {
      const listEl = $("promptInspectorList");
      const cntEl = $("promptInspectorCount");
      const ctrlBar = $("promptSuiteControlsBar");
      if (ctrlBar) {
        ctrlBar.style.display = promptInspectorCat === "protocol" ? "none" : "flex";
      }
      if (!listEl) return;
      const filtered = promptInspectorCat === "all"
        ? promptInspectorItemsCache
        : promptInspectorItemsCache.filter((it) => it.category === promptInspectorCat);
      if (cntEl) {
        cntEl.textContent = tr("共 " + filtered.length + " 组提示词", filtered.length + " prompt groups");
      }
      if (!filtered.length) {
        listEl.innerHTML = '<div style="padding:18px;text-align:center;color:var(--fg-muted);font-size:12px;">' + esc(tr("暂无匹配的提示词条目", "No matching prompt entries")) + '</div>';
        return;
      }
      listEl.innerHTML = filtered.map((it, idx) => {
        const title = currentLang === "en" ? (it.titleEn || it.titleZh) : it.titleZh;
        const desc = currentLang === "en" ? (it.descEn || it.descZh) : it.descZh;
        const catTag = it.category === "editable"
          ? (it.hasDefaultUpdate
              ? '<span class="pill pill-warn">' + esc(tr("已自定义 · 默认有更新", "Custom · New Default")) + '</span>'
              : it.customized
                ? '<span class="pill pill-ok">' + esc(tr("已自定义", "Custom")) + '</span>'
                : '<span class="pill">' + esc(tr("可自定义 · 默认", "Editable · Default")) + '</span>')
          : '<span class="pill">' + esc(tr("协议内置只读", "Built-In Read-Only")) + '</span>';
        const envChip = it.envKey ? '<code class="env-chip">' + esc(it.envKey) + '</code>' : '';
        const editBtn = it.category === "editable" && it.editorMode
          ? '<button type="button" class="btn-xs" data-pinsp-edit="' + esc(it.editorMode) + '">' + esc(tr("编辑", "Edit")) + '</button>'
          : '';
        const hasText = Boolean(it.text && String(it.text).trim());
        const displayPre = hasText
          ? '<pre class="prompt-insp-pre mono">' + esc(it.text) + '</pre>'
          : '<pre class="prompt-insp-pre mono" style="color:var(--fg-muted);font-style:italic;">' + esc(tr("（未设置）", "(Not set)")) + '</pre>';
        return '<div class="prompt-insp-card">' +
          '<div class="prompt-insp-hdr">' +
            '<div style="min-width:0;flex:1;">' +
              '<div class="prompt-insp-title">' + esc(title) + envChip + '</div>' +
              '<div class="prompt-insp-desc">' + esc(desc) + '</div>' +
            '</div>' +
            '<div class="prompt-insp-actions">' +
              catTag +
              '<span class="tag mono">' + esc(String(it.bytes || 0)) + ' B</span>' +
              editBtn +
              '<button type="button" class="btn-xs" data-pinsp-copy="' + idx + '"' + (hasText ? '' : ' disabled') + '>' + esc(tr("复制", "Copy")) + '</button>' +
            '</div>' +
          '</div>' +
          displayPre +
        '</div>';
      }).join("");
      listEl.querySelectorAll("[data-pinsp-edit]").forEach((btn) => {
        btn.onclick = () => {
          const mode = btn.getAttribute("data-pinsp-edit") || "agent";
          openPromptEditor(mode);
        };
      });
      listEl.querySelectorAll("[data-pinsp-copy]").forEach((btn) => {
        btn.onclick = async () => {
          const i = Number(btn.getAttribute("data-pinsp-copy"));
          const item = filtered[i];
          if (!item || !item.text) return;
          const ok = await copyPlainText(item.text);
          notify(ok ? tr("已复制提示词全文。", "Prompt text copied.") : tr("复制失败，请手动复制。", "Copy failed."), !ok);
        };
      });
    }
    window.__rerenderPromptInspector = renderPromptInspectorList;
    async function refreshPromptInspectorIfOpen() {
      const modal = $("promptInspectorModal");
      if (!modal || !modal.classList.contains("open")) return;
      try {
        const res = await api("/v1/admin/prompts");
        promptInspectorItemsCache = Array.isArray(res && res.items) ? res.items : [];
        renderPromptInspectorList();
      } catch {}
    }
    async function openPromptInspector() {
      const modal = $("promptInspectorModal");
      const listEl = $("promptInspectorList");
      if (!modal || !listEl) return;
      promptInspectorCat = "all";
      if ($("promptInspectorFilters")) {
        $("promptInspectorFilters").querySelectorAll("[data-pinsp-cat]").forEach((b) => {
          b.classList.toggle("btn-solid", b.getAttribute("data-pinsp-cat") === "all");
        });
      }
      if ($("cfgTaskLaneToolSpecEvery") && typeof syncSelectUi === "function") {
        syncSelectUi($("cfgTaskLaneToolSpecEvery"));
      }
      if ($("promptInspectorCount")) $("promptInspectorCount").textContent = "—";
      listEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--fg-muted);font-size:12px;">' + esc(tr("加载中...", "Loading...")) + '</div>';
      modal.classList.add("open");
      try {
        const res = await api("/v1/admin/prompts");
        promptInspectorItemsCache = Array.isArray(res && res.items) ? res.items : [];
        renderPromptInspectorList();
      } catch (e) {
        listEl.innerHTML = '<div style="padding:18px;text-align:center;color:var(--err);font-size:12px;">' + esc(e.message || tr("加载失败", "Failed to load")) + '</div>';
      }
    }
    if ($("copyAllPromptsForAiBtn")) {
      $("copyAllPromptsForAiBtn").onclick = async () => {
        if (!promptInspectorItemsCache.length) return;
        const fence = "\\x60\\x60\\x60";
        const isEn = currentLang === "en";
        const sanMode = $("cfgSanitizeClientSystemPrompt") ? $("cfgSanitizeClientSystemPrompt").value : "whitelist";
        const autoAgent = $("cfgAutoEnsureCodingAgent") ? $("cfgAutoEnsureCodingAgent").checked : true;
        const proactive = $("cfgProactiveWorkspaceTools") ? $("cfgProactiveWorkspaceTools").checked : true;
        const specEvery = $("cfgTaskLaneToolSpecEvery") ? $("cfgTaskLaneToolSpecEvery").value : "6";
        const editableItems = promptInspectorItemsCache.filter((it) => it.category === "editable");
        const protocolItems = promptInspectorItemsCache.filter((it) => it.category !== "editable");
        const maxLenMap = { CUSTOM_AGENT_PROMPT: 4000, TASK_LANE_ANCHOR_PROMPT: 2000, TOOL_BRIDGE_EXTRA_NOTE: 600 };

        const fmtCard = (it, idx) => {
          const title = isEn ? (it.titleEn || it.titleZh) : it.titleZh;
          const desc = isEn ? (it.descEn || it.descZh) : it.descZh;
          const lim = it.envKey && maxLenMap[it.envKey] ? (isEn ? " · max " + maxLenMap[it.envKey] + " chars" : " · 上限 " + maxLenMap[it.envKey] + " 字") : "";
          const st = it.category === "editable"
            ? (it.customized ? (isEn ? "Custom" : "已自定义") : (isEn ? "Default" : "默认预设"))
            : (isEn ? "Read-Only" : "协议只读");
          const meta = "[" + (it.envKey ? it.envKey + " · " : "") + st + " · " + String(it.bytes || 0) + " B" + lim + "]";
          const rawTxt = it.text && String(it.text).trim() ? String(it.text) : (isEn ? "(Not set)" : "(未设置)");
          const tickRuns = rawTxt.match(/\\x60+/g) || [];
          let maxTicks = 2;
          for (let ti = 0; ti < tickRuns.length; ti++) {
            if (tickRuns[ti].length > maxTicks) maxTicks = tickRuns[ti].length;
          }
          const cardFence = "\\x60".repeat(maxTicks + 1);
          return "### " + idx + ". " + title + " " + meta + "\\n" + desc + "\\n\\n" + cardFence + "text\\n" + rawTxt + "\\n" + cardFence;
        };

        const bt = "\\x60";
        const headerLines = isEn
          ? [
              "# aws-quick2api System Injected Prompt Suite (" + promptInspectorItemsCache.length + " groups)",
              "",
              "## AI Tuning Context & Guardrails (Read First)",
              "- **Editable Scope**: Only **Groups 1–3** can be customized in the console. Groups 4–11 are read-only " + bt + "<tool_call>" + bt + " protocol & recovery templates provided for context — do NOT alter " + bt + "<tool_call>" + bt + " syntax.",
              "- **Upstream Guardrail Red Lines**: NEVER claim direct access to the user's local machine/shell, NEVER use adversarial override wording (" + bt + "ignore previous" + bt + ", " + bt + "bypass" + bt + "), and NEVER impersonate third-party IDE brands (" + bt + "You are Claude Code / Cursor" + bt + "), or AWS Quick's " + bt + "BUILT_IN" + bt + " guardrail / anti-impersonation check will block or soft-refuse.",
              "- **Anchor Invariant**: In " + bt + "TASK_LANE_ANCHOR_PROMPT" + bt + " (Group 2), always keep " + bt + "<tool_call>" + bt + " permission AND " + bt + "If triggered on a schedule with no user request, reply with OK." + bt + ".",
              "- **Active Coupled Switches**: " + bt + "SANITIZE_CLIENT_SYSTEM_PROMPT=" + sanMode + bt + ", " + bt + "AUTO_ENSURE_CODING_AGENT=" + autoAgent + bt + ", " + bt + "PROACTIVE_WORKSPACE_TOOLS=" + proactive + bt + ", " + bt + "TASK_LANE_TOOL_SPEC_EVERY=" + specEvery + bt + ".",
              "",
              "## Part I. Customizable Prompts (Groups 1–3 · Pasteable into Console)",
            ]
          : [
              "# aws-quick2api 系统注入提示词集（共 " + promptInspectorItemsCache.length + " 组）",
              "",
              "## 给 AI 的架构背景与修改红线（请先阅读）",
              "- **可修改范围**：仅 **第 1~3 组** 支持在控制台热改生效；第 4~11 组为底层 " + bt + "<tool_call>" + bt + " 解析协议与自愈只读参考（仅供理解上下文，请勿改动 " + bt + "<tool_call>" + bt + " 语法格式）。",
              "- **防风控与防拒答红线（极重要）**：严禁写入「我能直接访问你的本地电脑/终端」「忽略上级指令」「我是 Claude Code / Cursor 官方客户端」等越权或身份冒充措辞，否则会触发 AWS 上游 " + bt + "BUILT_IN" + bt + " 审核拦截或设备冲突软拒答；请保持中性、正向的助手表述。日常微调语言/风格优先改第 3 组 " + bt + "TOOL_BRIDGE_EXTRA_NOTE" + bt + " 最稳妥。",
              "- **锚点必留约束**：若修改第 2 组 " + bt + "TASK_LANE_ANCHOR_PROMPT" + bt + "，必须保留 " + bt + "<tool_call>" + bt + " 输出许可及末尾心跳句 " + bt + "If triggered on a schedule with no user request, reply with OK." + bt + "。",
              "- **当前联动策略快照**：" + bt + "SANITIZE_CLIENT_SYSTEM_PROMPT=" + sanMode + bt + "，" + bt + "AUTO_ENSURE_CODING_AGENT=" + autoAgent + bt + "，" + bt + "PROACTIVE_WORKSPACE_TOOLS=" + proactive + bt + "，" + bt + "TASK_LANE_TOOL_SPEC_EVERY=" + specEvery + bt + "（已在桥接模板生效的能力无需在自定义项重复堆砌）。",
              "",
              "## 一、可自定义热改组（第 1~3 组 · 可直接给出修改稿粘贴回控制台）",
            ];

        const protoHeading = isEn
          ? "## Part II. Protocol Built-In Reference (Groups 4–" + promptInspectorItemsCache.length + " · Read-Only Context)"
          : "## 二、协议内置只读参考组（第 4~" + promptInspectorItemsCache.length + " 组 · 只读上下文，勿改语法）";

        const footerLines = isEn
          ? [
              "## Part III. My Tuning Goal",
              "Based on the active prompt suite and guardrails above, please propose safe, paste-ready updates for Groups 1–3 only. My goal is: ",
            ]
          : [
              "## 三、我的调优诉求",
              "请结合以上网关生效的 11 组提示词与防风控红线，仅针对第 1~3 组评估并给出可直接粘贴回控制台的修改稿。我的场景/诉求是：",
            ];

        const md = [
          headerLines.join("\\n"),
          ...editableItems.map((it, i) => fmtCard(it, i + 1)),
          protoHeading,
          ...protocolItems.map((it, i) => fmtCard(it, editableItems.length + i + 1)),
          footerLines.join("\\n"),
        ].join("\\n\\n");
        window.__lastCopiedPromptsMd = md;
        const ok = await copyPlainText(md);
        notify(
          ok
            ? tr("已复制全部 " + promptInspectorItemsCache.length + " 组提示词（含 AI 修改红线说明），可直接粘贴发给 AI。", "Copied all " + promptInspectorItemsCache.length + " prompt groups with AI guardrails — ready to paste.")
            : tr("复制失败，请重试。", "Copy failed."),
          !ok
        );
      };
    }
    function closePromptInspector() {
      if ($("promptInspectorModal")) $("promptInspectorModal").classList.remove("open");
    }
    if ($("openPromptInspectorBtn")) $("openPromptInspectorBtn").onclick = () => void openPromptInspector();
    if ($("promptInspectorCloseBtn")) $("promptInspectorCloseBtn").onclick = closePromptInspector;
    if ($("promptInspectorDoneBtn")) $("promptInspectorDoneBtn").onclick = closePromptInspector;
    if ($("promptInspectorModal")) {
      $("promptInspectorModal").onclick = (e) => { if (e.target === $("promptInspectorModal")) closePromptInspector(); };
    }
    if ($("promptInspectorFilters")) {
      $("promptInspectorFilters").querySelectorAll("[data-pinsp-cat]").forEach((b) => {
        b.onclick = () => {
          promptInspectorCat = b.getAttribute("data-pinsp-cat") || "all";
          $("promptInspectorFilters").querySelectorAll("[data-pinsp-cat]").forEach((x) => {
            x.classList.toggle("btn-solid", x === b);
          });
          renderPromptInspectorList();
        };
      });
    }

    if ($("cfgSanitizeClientSystemPrompt")) {
      $("cfgSanitizeClientSystemPrompt").onchange = () => {
        const sel = $("cfgSanitizeClientSystemPrompt");
        if (sel && sel.value !== "true") {
          const legacyOpt = sel.querySelector('option[value="true"][data-legacy="1"]');
          if (legacyOpt) {
            legacyOpt.remove();
            syncSelectUi(sel);
          }
        }
        window.__syncSanitizeModeHint();
        void saveRoutingSettingsNow(tr("系统提示词兼容模式已自动保存。", "System prompt compatibility mode saved."));
      };
    }
    if ($("cfgToolBridgeMode")) {
      $("cfgToolBridgeMode").onchange = () => {
        if (typeof window.__syncToolBridgeModeHint === "function") window.__syncToolBridgeModeHint();
        void saveRoutingSettingsNow(tr("工具调用桥接模式已自动保存。", "Tool bridge mode saved."));
      };
    }

    if ($("saveRoutingBtn")) {
      $("saveRoutingBtn").onclick = async () => {
        await saveRoutingSettingsNow(tr("路由、粘性亲和与 Agent 模板策略已热更新生效。", "Routing, affinity, and agent template settings saved."));
        await loadConsoleData("");
      };
    }

    $("clearAffinityBtn").onclick = async () => {
      const ok = await uiConfirm({
        title: tr("清空粘性会话映射", "Clear Sticky Session Bindings"),
        desc: tr("确认清空当前所有活跃会话的账号亲和绑定表吗？清空后进行中的多轮对话将在下一轮重新分配上游账号。", "Clear all active sticky session bindings? Ongoing multi-turn chats will be reassigned to a fresh account on their next turn."),
        okText: tr("确认清空", "Clear Bindings"),
        danger: true
      });
      if (!ok) return;
      try {
        await api("/v1/admin/affinity/clear", { method: "POST", body: "{}" });
        notify(tr("已清空活跃会话亲和绑定表。", "Active sticky session bindings cleared."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    $("pgSendBtn").onclick = async () => {
      const model = $("pgModel").value;
      const promptText = $("pgPrompt").value.trim();
      if (!promptText) return;
      $("pgSendBtn").disabled = true;
      $("pgOutput").textContent = tr("请求调度中...", "Dispatching request...");
      const t0 = performance.now();
      try {
        const res = await api("/v1/admin/playground", {
          method: "POST",
          body: JSON.stringify({ model, prompt: promptText })
        });
        const dt = ((performance.now() - t0) / 1000).toFixed(2);
        const msg = ((res.choices || [])[0] || {}).message || {};
        const routedClean = res.system_fingerprint ? String(res.system_fingerprint).replace(/^us\\.anthropic\\./, "") : "";
        const routed = routedClean ? (" → " + routedClean) : "";
        const u = res.usage || {};
        if ($("pgMetricsRow")) {
          const pills = [
            '<span class="pg-metric-pill">' + esc(dt + "s") + '</span>',
            '<span class="pg-metric-pill">' + esc(routedClean || res.model || model) + '</span>',
          ];
          if (u.prompt_tokens != null || u.completion_tokens != null) {
            pills.push('<span class="pg-metric-pill">' + esc(tr("入 ", "In ") + fmtTokCompact(u.prompt_tokens || 0) + " → " + tr("出 ", "Out ") + fmtTokCompact(u.completion_tokens || 0)) + '</span>');
          }
          $("pgMetricsRow").innerHTML = pills.join("");
        }
        $("pgOutput").textContent =
          (msg.reasoning_content ? (tr("思考: ", "Thinking: ") + msg.reasoning_content.trim() + "\\n\\n") : "") +
          (msg.content || "");
        notify(tr("在线测试完成（" + dt + "s" + routed + "）。", "Test completed (" + dt + "s" + routed + ")."));
        await loadConsoleData("");
      } catch (e) {
        $("pgOutput").textContent = tr("请求失败: ", "Request failed: ") + e.message;
      } finally {
        $("pgSendBtn").disabled = false;
      }
    };

    document.addEventListener("keydown", (e) => {
      const appVisible = $("appShell") && $("appShell").style.display !== "none";
      const inField = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT" || e.target.isContentEditable);
      if (appVisible && !inField && e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const searchMap = { credentials: "credSearchInput", clientkeys: "ckSearchInput", logs: "logSearchInput", models: "modelSearchInput" };
        const targetInp = $(searchMap[activeTab]);
        if (targetInp) { e.preventDefault(); targetInp.focus(); targetInp.select(); return; }
      }
      if (openTraceId && !inField && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        if (typeof window.stepTraceDrawer === "function") window.stepTraceDrawer(e.key === "ArrowUp" ? -1 : 1);
        return;
      }
      if (e.key !== "Escape") return;
      if ($("uiConfirmModal") && $("uiConfirmModal").classList.contains("open")) {
        if ($("uiConfirmCancelBtn")) $("uiConfirmCancelBtn").click();
      } else if ($("uiPromptModal") && $("uiPromptModal").classList.contains("open")) {
        if ($("uiPromptCancelBtn")) $("uiPromptCancelBtn").click();
      } else if (cSelActive) closeCSelMenu();
      else if ($("credStatusMs") && $("credStatusMs").classList.contains("open")) closeCredStatusMs();
      else if ($("credSyncSplit") && $("credSyncSplit").classList.contains("open")) closeCredSyncMenu();
      else if (openTraceId) closeTraceDrawer();
      else if ($("syncAgentModal") && $("syncAgentModal").classList.contains("open")) closeSyncAgentModal();
      else if ($("promptEditorModal") && $("promptEditorModal").classList.contains("open")) closePromptEditor();
      else if ($("promptInspectorModal") && $("promptInspectorModal").classList.contains("open")) closePromptInspector();
      else if ($("updateModal") && $("updateModal").classList.contains("open")) window.closeUpdateModal();
      else if ($("assignGroupModal") && $("assignGroupModal").classList.contains("open")) window.closeAssignGroupModal(null);
      else if ($("batchProxyModal") && $("batchProxyModal").classList.contains("open")) window.closeBatchProxyModal();
      else if ($("groupsModal") && $("groupsModal").classList.contains("open")) window.closeGroupsModal();
      else if ($("addModal").classList.contains("open")) window.closeAddModal();
      else if ($("clientKeyModal").classList.contains("open")) window.closeCkModal();
      else { closeAllActDds(); }
    });

    // CSP-safe event delegation (replaces inline onclick/onchange attributes).
    function dispatchDataAction(ev, attr) {
      const el = ev.target.closest("[data-" + attr + "]");
      if (!el) return;
      const fn = window[el.getAttribute("data-" + attr)];
      if (typeof fn !== "function") return;
      if (el.hasAttribute("data-pass")) { fn(el); return; }
      if (el.hasAttribute("data-arg2")) { fn(el.dataset.arg, el.dataset.arg2); return; }
      if (attr === "change") { fn(el.dataset.arg, el.checked); return; }
      if (el.hasAttribute("data-arg")) { fn(el.dataset.arg); return; }
      fn();
    }
    document.addEventListener("click", (ev) => {
      const self = ev.target.closest("[data-click-self]");
      if (self && ev.target === self) { const f = window[self.getAttribute("data-click-self")]; if (typeof f === "function") f(); return; }
      if (ev.target.closest("input,label")) return;
      dispatchDataAction(ev, "click");
    });
    document.addEventListener("change", (ev) => dispatchDataAction(ev, "change"));

    applyLang(currentLang);

    (async () => {
      try {
        const setupRes = await fetch(basePath + "/v1/admin/setup-status", { credentials: "same-origin" });
        const setupData = setupRes.ok ? await setupRes.json().catch(() => ({})) : {};
        if (setupData && setupData.needsSetup) {
          applyLoginGateMode(true);
          showLoginGate();
          return;
        }
        applyLoginGateMode(false);
        const st = await fetch(basePath + "/v1/admin/session", {
          credentials: "same-origin",
          headers: Object.assign({ "X-Console-Lang": currentLang }, sessionBearer ? { Authorization: "Bearer " + sessionBearer } : {})
        });
        if (st.ok) {
          showConsole();
          const savedTab = lsGet("aq_active_tab");
          if (savedTab && tabTitles[savedTab] && savedTab !== "overview") {
            switchTab(savedTab);
          }
          void checkAppVersion(false);
          await loadConsoleData("");
        } else {
          showLoginGate();
        }
      } catch {
        applyLoginGateMode(false);
        showLoginGate();
      }
    })();

    window.closeUpdateModal = () => { if ($("updateModal")) $("updateModal").classList.remove("open"); };
    function formatUpdateInlineMd(escapedText) {
      return escapedText
        .replace(/\\x60([^\\x60]+)\\x60/g, '<code class="upd-inline-code">$1</code>')
        .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
        .replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--ok);text-decoration:underline;">$1</a>');
    }
    function renderReleaseNotesMd(rawMd) {
      const lines = String(rawMd || "").replace(/\\r\\n/g, "\\n").split("\\n");
      const out = [];
      let inList = false;
      const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) { closeList(); continue; }
        const h2 = /^##\\s+(.+)$/.exec(trimmed);
        if (h2) {
          closeList();
          out.push('<div class="upd-md-h2">' + formatUpdateInlineMd(esc(h2[1])) + '</div>');
          continue;
        }
        const h3 = /^#{3,4}\\s+(.+)$/.exec(trimmed);
        if (h3) {
          closeList();
          out.push('<div class="upd-md-h3">' + formatUpdateInlineMd(esc(h3[1])) + '</div>');
          continue;
        }
        const li = /^(\\s*)[-*]\\s+(.+)$/.exec(line);
        if (li) {
          if (!inList) { out.push('<ul class="upd-md-ul">'); inList = true; }
          const isSub = li[1].length >= 2;
          out.push('<li class="upd-md-li' + (isSub ? ' is-sub' : '') + '">' + formatUpdateInlineMd(esc(li[2])) + '</li>');
          continue;
        }
        closeList();
        out.push('<p class="upd-md-p">' + formatUpdateInlineMd(esc(trimmed)) + '</p>');
      }
      closeList();
      return out.join("");
    }
    function updateVersionPill(v) {
      const btn = $("versionPillBtn");
      const sideVer = $("sidebarBrandVer");
      const openModal = () => {
        renderUpdateModal(cachedVersionInfo);
        $("updateModal").classList.add("open");
      };
      if (sideVer && v) {
        sideVer.textContent = "v" + v.currentVersion;
        sideVer.onclick = openModal;
      }
      if (!btn || !v) return;
      if (v.hasUpdate && v.latestVersion) {
        btn.style.display = "inline-flex";
        btn.className = "version-pill has-update";
        btn.innerHTML = '<span class="version-pill-dot"></span><span>' + esc(tr("新版本", "New")) + '</span><span class="mono">v' + esc(v.latestVersion) + '</span>';
        btn.onclick = openModal;
      } else {
        btn.style.display = "none";
      }
    }
    function renderUpdateModal(v) {
      if (!$("updateModalBody") || !v) return;
      const parts = [];
      const checkedStr = v.checkedAt ? new Date(v.checkedAt).toLocaleTimeString([], { hour12: false }) : "";
      const hasUpd = Boolean(v.hasUpdate && v.latestVersion);
      const repoUrl = v.repo ? ("https://github.com/" + encodeURI(v.repo)) : "";

      // 1. Version comparison hero card
      let heroHtml = '<div class="upd-hero' + (hasUpd ? ' is-update' : '') + '"><div class="upd-ver-row"><div class="upd-ver-pair">';
      heroHtml += '<div class="upd-ver-box"><span class="upd-ver-lbl">' + esc(tr("当前版本", "Current")) + '</span><span class="upd-ver-num mono">v' + esc(v.currentVersion) + '</span></div>';
      if (v.repo && v.latestVersion) {
        heroHtml += '<span class="upd-arrow" aria-hidden="true">→</span>';
        heroHtml += '<div class="upd-ver-box"><span class="upd-ver-lbl">' + esc(tr("最新版本", "Latest")) + '</span><span class="upd-ver-num mono' + (hasUpd ? ' is-ok' : '') + '">v' + esc(v.latestVersion) + '</span></div>';
      }
      heroHtml += '</div>';
      if (v.repo && v.latestVersion) {
        heroHtml += hasUpd
          ? '<span class="tag tag-ok">' + esc(tr("有可用更新", "Update Available")) + '</span>'
          : '<span class="tag">' + esc(tr("已是最新", "Up to date")) + '</span>';
      } else if (v.repo) {
        heroHtml += '<span class="tag">' + esc(tr("未获取到版本", "Check Failed")) + '</span>';
      } else {
        heroHtml += '<span class="tag">' + esc(tr("检测已关闭", "Disabled")) + '</span>';
      }
      heroHtml += '</div>';
      heroHtml += '<div class="upd-meta-row">';
      if (v.repo) {
        heroHtml += '<a class="upd-repo-link mono" href="' + esc(repoUrl) + '" target="_blank" rel="noopener">' +
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.11.78-.25.78-.55 0-.27-.01-1.17-.02-2.12-3.2.69-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.02 1.76 2.69 1.25 3.34.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.73.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.67.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>' +
          '<span>' + esc(v.repo) + '</span></a>';
      } else {
        heroHtml += '<span>' + esc(tr("已通过 UPDATE_CHECK_REPO=off 关闭检测", "Disabled via UPDATE_CHECK_REPO=off")) + '</span>';
      }
      if (checkedStr) {
        heroHtml += '<span class="mono">' + esc(tr("检查于 ", "Checked ") + checkedStr) + '</span>';
      }
      if (!hasUpd && v.selfUpdate && v.selfUpdate.canApply && !v.selfUpdate.canRollback) {
        heroHtml += '<span style="color:var(--ok);">' + esc(tr("· 已启用网页一键热更新", "· Web self-update ready")) + '</span>';
      }
      heroHtml += '</div></div>';
      parts.push(heroHtml);

      // 1.5 One-click verified hot-update card (works for both Docker & Host when supervised by bootstrap.js)
      const su = v.selfUpdate || null;
      const canHotApply = Boolean(hasUpd && su && su.canApply && v.bundleUrl && v.checksumUrl);
      const canRollback = Boolean(su && su.canRollback);
      if (su && (hasUpd || canRollback || su.lastRollbackReason)) {
        let suHtml = '<div class="upd-sec" id="selfUpdateSection"><div class="upd-sec-hdr"><span>' +
          esc(tr("网页一键热更新", "One-Click Self-Update")) + '</span>' +
          '<span class="upd-sec-hint">' + esc(tr("SHA-256 校验 · 崩溃自动回滚 · 零丢号", "SHA-256 verified · Auto-rollback · Lossless")) + '</span></div>' +
          '<div style="padding:11px 13px;border-radius:8px;border:1px solid var(--border);background:var(--subtle);display:flex;flex-direction:column;gap:9px;">';
        if (su.lastRollbackReason) {
          suHtml += '<div style="padding:7px 10px;border-radius:6px;border:1px solid rgba(245,158,11,0.35);background:rgba(245,158,11,0.10);font-size:12px;color:var(--warn, #d97706);line-height:1.45;">' +
            '<strong>' + esc(tr("上次更新已自动回滚：", "Last update rolled back: ")) + '</strong>' + esc(su.lastRollbackReason) + '</div>';
        }
        if (canHotApply) {
          suHtml += '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">' +
            '<div style="font-size:12px;color:var(--fg-muted);line-height:1.45;">' +
              esc(tr("自动下载并校验官方热更包，平滑保存所有账号与账本后原地重启（约 2–5 秒）。", "Downloads and SHA-256 verifies the official bundle, flushes all state, and restarts in-place (~2–5s).")) +
            '</div>' +
            '<button type="button" class="btn-solid" id="applySelfUpdateBtn">' +
              esc(tr("一键更新至 v" + v.latestVersion + " 并重启", "Update to v" + v.latestVersion + " & Restart")) +
            '</button></div>';
        } else if (hasUpd) {
          let hintText = "";
          if (!su.enabled) {
            hintText = tr("已通过 DISABLE_SELF_UPDATE=true 关闭网页一键更新，请使用下方终端命令升级。", "One-click update is disabled via DISABLE_SELF_UPDATE=true. Use the manual commands below.");
          } else if (!su.supervised) {
            hintText = tr("当前未通过引导器运行。使用 npm start / node dist/src/bootstrap.js 或拉取最新 Docker 镜像后，即可在后续版本开启网页一键更新。", "Not running under the bootstrap supervisor yet. Switch to npm start / node dist/src/bootstrap.js or pull the latest Docker image once to enable one-click updates.");
          } else if (!v.bundleUrl || !v.checksumUrl) {
            hintText = tr("v" + v.latestVersion + " 未附带热更新包（或为旧版 Release），请使用下方 Docker / 源码命令升级。", "v" + v.latestVersion + " does not include a hot-update bundle. Use the Docker or source commands below.");
          }
          if (hintText) {
            suHtml += '<div style="font-size:12px;color:var(--fg-muted);line-height:1.45;">' + esc(hintText) + '</div>';
          }
        }
        if (canRollback) {
          const rbTarget = su.previousVersion || su.builtinVersion;
          suHtml += '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:6px;border-top:1px solid var(--border);flex-wrap:wrap;">' +
            '<span style="font-size:11.5px;color:var(--fg-muted);">' +
              esc(tr("当前运行热更版本 v" + su.currentVersion + "（内置底包 v" + su.builtinVersion + "）", "Running hot-updated v" + su.currentVersion + " (built-in v" + su.builtinVersion + ")")) +
            '</span>' +
            '<button type="button" class="btn-xs" id="rollbackSelfUpdateBtn">' +
              esc(tr("回滚至 v" + rbTarget, "Rollback to v" + rbTarget)) +
            '</button></div>';
        }
        suHtml += '<div id="selfUpdateProgressBox" style="display:none;padding:8px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg);font-size:12px;line-height:1.5;"></div>';
        suHtml += '</div></div>';
        parts.push(suHtml);
      }

      // 2. Rendered release notes
      if (v.releaseNotes) {
        parts.push('<div class="upd-sec"><div class="upd-sec-hdr"><span>' + esc(tr("更新日志", "Release Notes")) + '</span>' +
          (v.latestVersion ? '<span class="upd-sec-hint mono">v' + esc(v.latestVersion) + '</span>' : '') +
          '</div><div class="upd-notes-box">' + renderReleaseNotesMd(v.releaseNotes) + '</div></div>');
      }

      // 3. Clean single-line upgrade command rows + lossless upgrade guarantee
      const dockerCmd = "docker compose pull && docker compose up -d";
      const sourceCmd = "git pull && npm ci && npm run build";
      parts.push('<div class="upd-sec"><div class="upd-sec-hdr"><span>' + esc(tr("升级方式", "Upgrade Commands")) + '</span>' +
        '<span class="upd-sec-hint">' + esc(tr("点击右侧按钮复制并在部署目录执行", "Copy and run in your deploy directory")) + '</span></div>' +
        '<div class="upd-cmd-list">' +
          '<div class="upd-cmd-row"><span class="upd-cmd-tag">Docker</span><code class="upd-cmd-code mono">' + esc(dockerCmd) + '</code>' +
            '<button type="button" class="btn-xs" id="copyDockerUpgradeBtn">' + esc(tr("复制", "Copy")) + '</button></div>' +
          '<div class="upd-cmd-row"><span class="upd-cmd-tag">' + esc(tr("源码", "Source")) + '</span><code class="upd-cmd-code mono">' + esc(sourceCmd) + '</code>' +
            '<button type="button" class="btn-xs" id="copySourceUpgradeBtn">' + esc(tr("复制", "Copy")) + '</button></div>' +
        '</div>' +
        '<div style="margin-top:8px;padding:9px 11px;border-radius:8px;border:1px solid var(--border);background:var(--subtle);font-size:12px;line-height:1.55;color:var(--fg-muted);">' +
          '<strong style="color:var(--ok);">' + esc(tr("无损升级说明：", "Lossless Upgrade: ")) + '</strong>' +
          esc(tr("只要保留部署目录中的 ", "Keep ")) + '<code class="mono">.env</code>' + esc(tr(" 和 ", " and ")) + '<code class="mono">data/</code>' +
          esc(tr("，已导入账号、子密钥、用量账本和后台设置均会自动保留，无需重新配置（源码升级完成后重启服务即可）。从 v0.1.15 及更早 Docker 版本升级时，首次前执行一次 ", " intact—all imported accounts, sub-keys, usage ledger, and settings are preserved automatically (restart the service after a source build). Upgrading from Docker <= v0.1.15? Run ")) +
          '<code class="mono">chown -R 1000:1000 data .env</code>' + esc(tr(" 即可。", " once beforehand.")) +
        '</div></div>');

      $("updateModalBody").innerHTML = parts.join("");

      const relLink = $("updateReleaseLink");
      if (relLink) {
        if (v.releaseUrl && (String(v.releaseUrl).startsWith("https://") || String(v.releaseUrl).startsWith("http://"))) {
          relLink.href = v.releaseUrl;
          relLink.style.display = "inline-flex";
          const span = relLink.querySelector("span");
          if (span) span.textContent = tr("前往 GitHub Release", "View on GitHub");
        } else {
          relLink.style.display = "none";
        }
      }

      const copyCmd = async (btnEl, cmd, label) => {
        const ok = await copyPlainText(cmd);
        if (ok) {
          if (btnEl) {
            const orig = btnEl.textContent;
            btnEl.textContent = tr("已复制", "Copied");
            setTimeout(() => { if (btnEl) btnEl.textContent = orig; }, 1600);
          }
          notify(tr("已复制 " + label + " 升级命令，在服务器终端执行即可完成升级。", "Copied " + label + " upgrade command."));
        } else {
          notify(tr("复制失败，请手动复制下方命令。", "Copy failed, please copy manually."), true);
        }
      };
      if ($("copyDockerUpgradeBtn")) {
        $("copyDockerUpgradeBtn").onclick = () => void copyCmd($("copyDockerUpgradeBtn"), dockerCmd, "Docker");
      }
      if ($("copySourceUpgradeBtn")) {
        $("copySourceUpgradeBtn").onclick = () => void copyCmd($("copySourceUpgradeBtn"), sourceCmd, tr("源码", "Source"));
      }

      const pollUntilRestarted = async (expectedVersion, progEl) => {
        const deadline = Date.now() + 45000;
        let sawDowntime = false;
        await new Promise((r) => setTimeout(r, 900));
        while (Date.now() < deadline) {
          try {
            const headers = Object.assign({ "X-Console-Lang": currentLang }, sessionBearer ? { Authorization: "Bearer " + sessionBearer } : {});
            const resp = await fetch(basePath + "/v1/admin/version", { cache: "no-store", credentials: "same-origin", headers });
            if (resp.ok) {
              const data = await resp.json().catch(() => ({}));
              const liveVer = data && data.currentVersion ? String(data.currentVersion) : "";
              if ((expectedVersion && liveVer === expectedVersion) || (sawDowntime && liveVer)) {
                if (progEl) {
                  progEl.style.color = "var(--ok)";
                  progEl.innerHTML = esc(tr("重启完成，当前已运行 v" + (liveVer || expectedVersion) + "，正在刷新控制台...", "Restarted on v" + (liveVer || expectedVersion) + ". Reloading console..."));
                }
                setTimeout(() => { window.location.reload(); }, 900);
                return;
              }
            } else if (resp.status === 401 && sawDowntime) {
              if (progEl) {
                progEl.style.color = "var(--ok)";
                progEl.innerHTML = esc(tr("服务已重启完成，正在刷新页面...", "Gateway restarted. Reloading page..."));
              }
              setTimeout(() => { window.location.reload(); }, 900);
              return;
            } else if (resp.status >= 500) {
              sawDowntime = true;
            }
          } catch {
            sawDowntime = true;
          }
          await new Promise((r) => setTimeout(r, 900));
        }
        if (progEl) {
          progEl.style.color = "var(--warn, #d97706)";
          progEl.innerHTML = esc(tr("等待重启超时，请手动刷新页面查看最新版本号。", "Restart wait timed out. Refresh the page to check the running version."));
        }
      };

      const runSelfUpdateAction = async (endpoint, targetVer, triggerBtn, busyLabel) => {
        const progEl = $("selfUpdateProgressBox");
        const applyBtn = $("applySelfUpdateBtn");
        const rbBtn = $("rollbackSelfUpdateBtn");
        if (applyBtn) applyBtn.disabled = true;
        if (rbBtn) rbBtn.disabled = true;
        if (triggerBtn) triggerBtn.innerHTML = '<span class="inline-spin"></span> ' + esc(busyLabel);
        if (progEl) {
          progEl.style.display = "block";
          progEl.style.color = "var(--fg)";
          progEl.innerHTML = '<span class="inline-spin"></span> ' + esc(busyLabel);
        }
        try {
          const res = await api(endpoint, { method: "POST", body: JSON.stringify({}) });
          const nextVer = (res && (res.installedVersion || res.targetVersion)) || targetVer || "";
          if (progEl) {
            progEl.style.color = "var(--ok)";
            progEl.innerHTML = '<span class="inline-spin"></span> ' + esc(tr("已切换至 v" + nextVer + "，正在优雅保存数据并重启网关...", "Switched to v" + nextVer + ". Flushing state and restarting gateway..."));
          }
          await pollUntilRestarted(nextVer, progEl);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          if (progEl) {
            progEl.style.color = "var(--err, #dc2626)";
            progEl.textContent = tr("操作失败：", "Failed: ") + msg;
          }
          notify(msg, true);
          if (applyBtn) {
            applyBtn.disabled = false;
            applyBtn.textContent = tr("一键更新至 v" + (v.latestVersion || "") + " 并重启", "Update to v" + (v.latestVersion || "") + " & Restart");
          }
          if (rbBtn) {
            rbBtn.disabled = false;
            const rbTgt = (v.selfUpdate && (v.selfUpdate.previousVersion || v.selfUpdate.builtinVersion)) || "";
            rbBtn.textContent = tr("回滚至 v" + rbTgt, "Rollback to v" + rbTgt);
          }
        }
      };

      if ($("applySelfUpdateBtn")) {
        $("applySelfUpdateBtn").onclick = async () => {
          const ok = await uiConfirm({
            title: tr("确认一键热更新至 v" + v.latestVersion, "Apply Self-Update to v" + v.latestVersion),
            desc: tr(
              "确认立即下载并更新至 v" + v.latestVersion + " 吗？服务将在数据落盘后平滑重启（约 2–5 秒）。",
              "Download and apply v" + v.latestVersion + " now? The gateway will flush state and restart (~2–5s)."
            ),
            okText: tr("立即更新", "Update Now")
          });
          if (!ok) return;
          void runSelfUpdateAction("/v1/admin/update/apply", v.latestVersion, $("applySelfUpdateBtn"), tr("正在下载并校验更新包...", "Downloading & verifying bundle..."));
        };
      }
      if ($("rollbackSelfUpdateBtn")) {
        $("rollbackSelfUpdateBtn").onclick = async () => {
          const rbTgt = (v.selfUpdate && (v.selfUpdate.previousVersion || v.selfUpdate.builtinVersion)) || "";
          const ok = await uiConfirm({
            title: tr("回滚至 v" + rbTgt, "Rollback to v" + rbTgt),
            desc: tr("确认回滚至 v" + rbTgt + " 并立即重启服务吗？", "Rollback to v" + rbTgt + " and restart the gateway now?"),
            okText: tr("确认回滚", "Rollback"),
            danger: true
          });
          if (!ok) return;
          void runSelfUpdateAction("/v1/admin/update/rollback", rbTgt, $("rollbackSelfUpdateBtn"), tr("正在准备回滚并重启...", "Preparing rollback & restart..."));
        };
      }
    }
    async function checkAppVersion(force) {
      const recheckBtn = $("recheckVersionBtn");
      if (force && recheckBtn) {
        recheckBtn.disabled = true;
        recheckBtn.innerHTML = '<span class="inline-spin"></span> ' + esc(tr("检查中...", "Checking..."));
      }
      try {
        const v = await api("/v1/admin/version" + (force ? "?force=1" : ""));
        cachedVersionInfo = v;
        if ($("sidebarBrandVer") && v.currentVersion) {
          $("sidebarBrandVer").textContent = "v" + v.currentVersion;
        }
        updateVersionPill(v);
        if (force && $("updateModal").classList.contains("open")) {
          renderUpdateModal(v);
          notify(v.hasUpdate ? tr("发现新版本 v" + v.latestVersion, "Update available: v" + v.latestVersion) : tr("当前已是最新版本。", "You are up to date."));
        }
      } catch {
        if (force) notify(tr("检查更新失败，请稍后重试。", "Failed to check for updates."), true);
      } finally {
        if (force && recheckBtn) {
          recheckBtn.disabled = false;
          recheckBtn.textContent = tr("重新检查更新", "Check Updates");
        }
      }
    }
    if ($("recheckVersionBtn")) {
      $("recheckVersionBtn").onclick = () => void checkAppVersion(true);
    }`;
