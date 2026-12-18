/**
 * Dashboard secondary views fragment: real-time request logs & chat-block inspector drawer,
 * model access control table & batch toggles, and client gateway sub-keys management.
 */
export const DASHBOARD_CLIENT_VIEWS_SCRIPT = `    // ==================== REQUEST LOGS & CHAT-BLOCK INSPECTOR ====================
    function execModeLabel(mode) {
      if (mode === "incognito") return tr("无痕隐私", "Incognito");
      if (mode === "cloud") return tr("云端留存", "Cloud Saved");
      if (mode === "parked_tool_resume") return tr("同连接续传", "Tool Resume");
      if (mode === "warm_incremental") return tr("增量复用", "Incremental");
      if (mode === "fresh") return tr("标准会话", "Standard");
      return "—";
    }

    const logsVirtualizer = createTableVirtualizer({
      tbodyId: "logsTableBody",
      wrapId: "logsTableWrap",
      colCount: 7,
      rowHeight: 58,
      overscan: 8,
      threshold: 40
    });
    window.__vscrollRegistry.logs = logsVirtualizer;
    let lastLogsRenderSig = "";
    let lastFilteredLogsCache = [];

    function renderLogQuickChips() {
      const box = $("logQuickChips");
      if (!box) return;
      const curType = $("logFilterSelect") ? $("logFilterSelect").value : "all";
      let cntRun = 0, cntErr = 0, cntAborted = 0, cntRec = 0, cntTools = 0, cntThink = 0;
      for (let i = 0; i < logsCache.length; i++) {
        const r = logsCache[i];
        if (r.status === "running") cntRun++;
        if (r.status === "error" && Number(r.httpStatus) !== 499) cntErr++;
        if (Number(r.httpStatus) === 499) cntAborted++;
        if ((Array.isArray(r.recoveryEvents) && r.recoveryEvents.length > 0) || Number(r.accountFailoverCount || 0) > 0) cntRec++;
        if (r.emittedToolCallsCount > 0 || r.execMode === "parked_tool_resume") cntTools++;
        if (r.hasThinking) cntThink++;
      }
      const defs = [
        { key: "all", zh: "全部", en: "All", cnt: logsCache.length, dot: "" },
        { key: "running", zh: "生成中", en: "Live", cnt: cntRun, dot: "var(--warn)", hideZero: true },
        { key: "error", zh: "报错", en: "Errors", cnt: cntErr, dot: "var(--err)", cls: "is-err", hideZero: false },
        { key: "aborted", zh: "断连 499", en: "Aborted", cnt: cntAborted, dot: "var(--fg-faint)", hideZero: true },
        { key: "recovered", zh: "自愈", en: "Recov", cnt: cntRec, dot: "var(--warn)", cls: "is-warn", hideZero: true },
        { key: "tools", zh: "工具", en: "Tools", cnt: cntTools, dot: "#3b82f6", hideZero: true },
        { key: "thinking", zh: "思考", en: "Think", cnt: cntThink, dot: "#8b5cf6", hideZero: true },
      ];
      box.innerHTML = defs
        .filter((d) => !d.hideZero || d.cnt > 0 || curType === d.key)
        .map((d) =>
          '<button type="button" class="qchip' + (curType === d.key ? ' active' : (d.cls && d.cnt > 0 ? ' ' + d.cls : '')) + '" data-click="clickLogQuickChip" data-arg="' + esc(d.key) + '">' +
            (d.dot ? '<span class="qchip-dot" style="background:' + d.dot + ';"></span>' : '') +
            '<span>' + esc(tr(d.zh, d.en)) + '</span><span class="qchip-cnt mono">' + d.cnt + '</span>' +
          '</button>'
        ).join("");
    }
    window.clickLogQuickChip = (key) => {
      if ($("logFilterSelect")) {
        $("logFilterSelect").value = key || "all";
        if (typeof syncSelectUi === "function") syncSelectUi($("logFilterSelect"));
      }
      renderLogsTable({ resetScroll: true });
    };

    function renderLogsTable(opts) {
      const accFilter = $("logAccountFilter").value;
      const typeFilter = $("logFilterSelect").value;
      const kw = $("logSearchInput").value.trim().toLowerCase();

      const filtered = logsCache.filter((r) => {
        if (accFilter !== "all" && r.slotId !== accFilter) return false;
        if (typeFilter === "running" && r.status !== "running") return false;
        if (typeFilter === "tools" && !(r.emittedToolCallsCount > 0 || r.execMode === "parked_tool_resume")) return false;
        if (typeFilter === "thinking" && !r.hasThinking) return false;
        if (
          typeFilter === "recovered" &&
          !((Array.isArray(r.recoveryEvents) && r.recoveryEvents.length > 0) || Number(r.accountFailoverCount || 0) > 0)
        ) {
          return false;
        }
        if (typeFilter === "blocked" && Number(r.httpStatus) !== 403) return false;
        if (typeFilter === "error" && (r.status !== "error" || Number(r.httpStatus) === 499)) return false;
        if (typeFilter === "aborted" && !(r.status === "error" && Number(r.httpStatus) === 499)) return false;
        if (kw) {
          const conv = String((r.fingerprint && r.fingerprint.conversation) || "").toLowerCase();
          const routed = String((r.metrics && r.metrics.resolvedModel) || "");
          const bridgeKw = (r.toolBridge || "") + (r.toolBridge === "native_outpost" ? " outpost" : "");
          const hay = (
            (r.id || "") + " " + (r.requestedModel || "") + " " + routed + " " + (r.protocol || "") + " " +
            (r.accountLabel || "") + " " + (r.accountGroup || "") + " " + (r.maskedKey || "") + " " +
            (r.clientKeyName || "") + " " + (r.clientIp || "") + " " + (r.client || "") + " " +
            (r.userAgent || "") + " " + (r.errorMessage || "") + " " + bridgeKw + (conv ? (" " + conv + " #" + conv) : "")
          ).toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });
      lastFilteredLogsCache = filtered;
      renderLogQuickChips(filtered);
      $("navLogCount").textContent = logsCache.length;
      const logFilterActive = accFilter !== "all" || typeFilter !== "all" || kw.length > 0;
      if ($("logResetFiltersBtn")) $("logResetFiltersBtn").style.display = logFilterActive ? "inline-flex" : "none";
      if ($("logFilterSummary")) {
        $("logFilterSummary").textContent = logFilterActive
          ? tr("筛选出 " + filtered.length + " / " + logsCache.length + " 条", "Showing " + filtered.length + " / " + logsCache.length)
          : tr("共 " + logsCache.length + " 条", logsCache.length + " logs");
      }

      const hasRunning = filtered.some((r) => r.status === "running");
      const sigParts = [currentLang, accFilter, typeFilter, kw, logsCache.length, filtered.length];
      for (let i = 0; i < filtered.length; i++) {
        const r = filtered[i];
        const m = r.metrics || {};
        sigParts.push(
          r.id + ":" + r.status + ":" + (r.httpStatus || 0) + ":" + (r.durationMs || 0) + ":" +
          (r.ttftMs || 0) + ":" + (r.outputChars || 0) + ":" + (r.emittedToolCallsCount || 0) + ":" +
          (r.hasThinking ? 1 : 0) + ":" + (r.accountFailoverCount || 0) + ":" +
          (Array.isArray(r.recoveryEvents) ? r.recoveryEvents.length : 0) + ":" +
          (m.resolvedModel || "") + ":" + (m.totalTokens || 0) + ":" +
          (r.toolBridge || "") + ":" + (r.preloadMs ?? "")
        );
      }
      const sig = sigParts.join("|");
      if (!hasRunning && !(opts && opts.force) && sig === lastLogsRenderSig && logsVirtualizer.getStats().total === filtered.length) {
        return;
      }
      lastLogsRenderSig = sig;

      const emptyHtml = '<tr><td colspan="7" style="text-align:center;color:var(--fg-muted);padding:32px;">' + esc(logsCache.length === 0 ? tr('当前暂无内存实时日志（服务重启会清空内存日志；历史累计与最近 10 条请求见「总览监控」）', 'No in-memory logs yet (restarts clear memory logs; historical stats & latest 10 requests remain in Overview)') : tr('当前筛选条件下无匹配日志', 'No matching request logs')) + '</td></tr>';
      logsVirtualizer.setData(filtered, (r) => {
        const m = r.metrics || {};
        return buildRequestLogRowHtml({
          traceId: r.id,
          clickable: true,
          ts: r.startedAt,
          isRunning: r.status === "running",
          isError: r.status === "error",
          httpStatus: r.status === "error" ? r.httpStatus : 200,
          errorMessage: r.errorMessage || "",
          requestedModel: r.requestedModel,
          routedModel: m.resolvedModel,
          protocol: r.protocol,
          stream: Boolean(r.stream),
          client: r.client,
          clientKeyName: r.clientKeyName,
          clientIp: r.clientIp,
          userAgent: r.userAgent,
          accountLabel: r.accountLabel || r.maskedKey || "—",
          execMode: r.execMode,
          usedProxy: Boolean(r.usedProxy),
          accountGroup: r.accountGroup,
          accountFailoverCount: Number(r.accountFailoverCount || 0),
          contextWindow: Number(m.contextWindow || r.contextWindow || r.contextWindowTokens || 0),
          contextPercent: typeof m.contextPercent === "number" ? m.contextPercent : (typeof r.contextPercent === "number" ? r.contextPercent : null),
          emittedToolCallsCount: Number(r.emittedToolCallsCount || 0),
          toolCount: Number(r.toolCount || 0),
          toolBridge: r.toolBridge || "",
          preloadMs: r.preloadMs ?? null,
          hasThinking: Boolean(r.hasThinking),
          thinkingEffort: r.thinkingEffort,
          warmFallbackToCold: Boolean(r.warmFallbackToCold),
          usedDefaultSystemAgent: Boolean(r.usedDefaultSystemAgent),
          recoveryEvents: Array.isArray(r.recoveryEvents) ? r.recoveryEvents : [],
          outputChars: Number(r.outputChars || 0),
          transcriptTotalChars: Number(r.transcriptTotalChars || 0),
          conversationHash: (r.fingerprint && r.fingerprint.conversation) ? String(r.fingerprint.conversation).trim() : "",
          hasTraceMeta: true,
          activeConvKw: kw,
          ttftMs: r.ttftMs,
          durationMs: r.durationMs,
          inputTokens: Number(m.inputTokens || 0),
          cacheReadTokens: Number(m.cacheReadTokens || 0),
          cacheWriteTokens: Number(m.cacheWriteTokens || 0),
          outputTokens: Number(m.outputTokens || 0),
          totalTokens: Number(m.totalTokens || 0)
        });
      }, emptyHtml, opts);
    }

    window.filterLogByConv = (conv) => {
      const target = String(conv || "").trim();
      if (!target) return;
      const inp = $("logSearchInput");
      if (!inp) return;
      const cur = inp.value.trim().toLowerCase();
      const token = "#" + target;
      if (activeTab !== "logs") {
        inp.value = token;
        if (openTraceId) window.closeTraceDrawer();
        switchTab("logs");
        renderLogsTable({ resetScroll: true });
        return;
      }
      if (cur === token.toLowerCase() || cur === target.toLowerCase()) {
        inp.value = "";
      } else {
        inp.value = token;
      }
      if (openTraceId) window.closeTraceDrawer();
      renderLogsTable({ resetScroll: true });
    };

    async function fetchLogs() {
      try {
        const data = await api("/v1/admin/logs");
        logsCache = data.logs || [];
        $("navLogCount").textContent = logsCache.length;
        if (activeTab === "logs") {
          dirtyTabs.logs = false;
          renderLogsTable();
        } else {
          dirtyTabs.logs = true;
        }
        if (openTraceId) {
          const detail = await api("/v1/admin/logs/" + openTraceId).catch(() => null);
          if (detail) {
            openTraceDetail = detail;
            renderDrawerContent();
          }
        }
      } catch {}
    }

    window.openTrace = async (id) => {
      openTraceId = id;
      $("traceDrawer").classList.add("open");
      $("drTitle").textContent = tr("加载中 ", "Loading ") + id + "...";
      $("drBody").innerHTML = '<div style="color:var(--fg-muted);">' + esc(tr("正在读取...", "Loading...")) + '</div>';
      try {
        openTraceDetail = await api("/v1/admin/logs/" + id);
        renderDrawerContent();
      } catch (e) {
        $("drBody").innerHTML = '<div style="color:var(--err);">' + esc(tr("读取失败: ", "Failed to load: ")) + esc(e.message) + '</div>';
      }
    };

    window.closeTraceDrawer = () => {
      openTraceId = null;
      openTraceDetail = null;
      $("traceDrawer").classList.remove("open");
    };

    $("drRefreshBtn").onclick = async () => {
      if (!openTraceId) return;
      await window.openTrace(openTraceId);
      notify(tr("已刷新请求详情。", "Request detail refreshed."));
    };
    window.stepTraceDrawer = (delta) => {
      const list = lastFilteredLogsCache.length ? lastFilteredLogsCache : logsCache;
      if (!openTraceId || !list.length) return;
      const idx = list.findIndex((r) => r.id === openTraceId);
      if (idx < 0) return;
      const nextIdx = idx + delta;
      if (nextIdx >= 0 && nextIdx < list.length) {
        void window.openTrace(list[nextIdx].id);
      }
    };
    if ($("drPrevBtn")) $("drPrevBtn").onclick = () => window.stepTraceDrawer(-1);
    if ($("drNextBtn")) $("drNextBtn").onclick = () => window.stepTraceDrawer(1);
    if ($("drCopyDiagBtn")) {
      $("drCopyDiagBtn").onclick = () => {
        const d = openTraceDetail;
        if (!d) return;
        const m = d.metrics || {};
        const lines = [
          "Trace: " + d.id + " (" + d.startedAt + ")",
          "Model: " + d.requestedModel + (m.resolvedModel ? (" -> " + m.resolvedModel) : "") + (d.agentMode ? (" [" + d.agentMode + "]") : ""),
          "Status: " + (d.status === "running" ? "running" : ("HTTP " + d.httpStatus)) + " | Stop: " + (d.stopReason || "—"),
          "Timing: TTFT " + (d.ttftMs != null ? (d.ttftMs / 1000).toFixed(2) + "s" : "—") + " / Total " + (d.durationMs != null ? (d.durationMs / 1000).toFixed(2) + "s" : "—"),
          "Tokens: in=" + (m.inputTokens || 0) + " cache_read=" + (m.cacheReadTokens || 0) + " cache_write=" + (m.cacheWriteTokens || 0) + " out=" + (m.outputTokens || 0) + " reasoning=" + (m.reasoningTokens || 0),
          "Account: " + (d.accountLabel || d.maskedKey || "—") + " | Mode: " + (d.execMode || "—") + " | Client: " + (d.client || "—") + " (" + (d.clientKeyName || "—") + ")",
          ...(d.toolBridge ? ["ToolBridge: " + d.toolBridge + (typeof d.preloadMs === "number" && Number.isFinite(d.preloadMs) && d.preloadMs >= 0 ? (" (" + Math.round(d.preloadMs) + "ms)") : "")] : []),
          ...(Array.isArray(d.recoveryEvents) && d.recoveryEvents.length ? ["Recoveries: " + d.recoveryEvents.join(", ")] : []),
          ...(d.errorMessage ? ["Error: " + d.errorMessage] : []),
        ];
        void window.copyWithFeedback($("drCopyDiagBtn"), lines.join("\\n"), tr("已复制结构化诊断信息。", "Diagnostics copied."));
      };
    }

    function renderDrawerContent() {
      const d = openTraceDetail;
      if (!d) return;
      const list = lastFilteredLogsCache.length ? lastFilteredLogsCache : logsCache;
      const curIdx = list.findIndex((r) => r.id === d.id);
      if ($("drPrevBtn")) $("drPrevBtn").disabled = curIdx <= 0;
      if ($("drNextBtn")) $("drNextBtn").disabled = curIdx < 0 || curIdx >= list.length - 1;
      const m = d.metrics || {};
      const durMs = Number(d.durationMs);
      const ttftMs = Number(d.ttftMs);
      const dur = Number.isFinite(durMs) && d.durationMs != null ? (durMs / 1000).toFixed(2) + "s" : tr("进行中", "Running");
      const ttft = Number.isFinite(ttftMs) && d.ttftMs != null ? (ttftMs / 1000).toFixed(2) + "s" : "—";
      $("drTitle").textContent = d.requestedModel + " · " + (d.status === "running" ? tr("生成中...", "Running...") : ("HTTP " + d.httpStatus));
      $("drSubtitle").innerHTML =
        '<span class="copy-chip" data-click="copyChipText" data-pass="1" data-copy="' + esc(d.id) + '" title="' + esc(tr("点击复制请求 ID", "Click to copy Trace ID")) + '">' + esc(d.id) + '</span>' +
        ' · ' + esc(fmtLocalDateTime(d.startedAt)) + ' · ' + esc(d.accountLabel || d.maskedKey || "—") + (d.clientIp ? (' · IP ' + esc(d.clientIp)) : '');

      let waterfallHtml = "";
      if (Number.isFinite(durMs) && durMs > 0) {
        const clampedTtft = Number.isFinite(ttftMs) && ttftMs > 0 ? Math.min(durMs, ttftMs) : 0;
        const genMs = Math.max(0, durMs - clampedTtft);
        const ttftPct = Math.round((clampedTtft / durMs) * 100);
        const genPct = 100 - ttftPct;
        const outTok = Number(m.outputTokens || 0);
        const tps = outTok > 0 && genMs >= 80 ? Math.round((outTok / genMs) * 1000) : 0;
        waterfallHtml =
          '<div class="wf-card">' +
            '<div class="wf-head">' +
              '<span>' + esc(tr("耗时分布瀑布图", "Latency Waterfall")) + '</span>' +
              '<span class="mono">' + esc(tr("总耗时 ", "Total ") + dur + (tps > 0 ? (" · ~" + fmt(tps) + " tok/s") : "")) + '</span>' +
            '</div>' +
            '<div class="wf-bar">' +
              (ttftPct > 0 ? '<div class="wf-seg-ttft" style="width:' + ttftPct + '%;"></div>' : '') +
              (genPct > 0 ? '<div class="wf-seg-gen" style="width:' + genPct + '%;"></div>' : '') +
            '</div>' +
            '<div class="wf-legend mono">' +
              '<span><span class="wf-sw" style="background:#3b82f6;"></span>' + esc(tr("首包等待 ", "TTFT ") + ttft + " (" + ttftPct + "%)") + '</span>' +
              '<span><span class="wf-sw" style="background:#10b981;"></span>' + esc(tr("流式生成 ", "Gen ") + (genMs / 1000).toFixed(2) + "s (" + genPct + "%)") + '</span>' +
            '</div>' +
          '</div>';
      }

      const sentChars = d.upstreamSentChars || 0;
      const totalChars = d.transcriptTotalChars || 0;
      const savedNote = (d.execMode === "parked_tool_resume" && d.toolBridge === "native_outpost")
        ? tr("复用驻留 Outpost WS 直传 tool_result（零重放）", "Reused parked Outpost WS for tool_result (zero replay)")
        : (d.execMode === "parked_tool_resume" || d.execMode === "warm_incremental")
          ? (tr('仅发增量 ', 'Sent delta ') + fmt(sentChars) + tr(' 字 (客户端带全量 ', ' ch (skipped ') + fmt(totalChars) + tr(' 字未重传)', ' ch full context)'))
          : (tr('全量发送 ', 'Full send ') + fmt(sentChars) + tr(' 字', ' ch'));
      const fp = d.fingerprint || {};
      const row = (k, v) => '<div class="kv-item"><span>' + k + '</span><strong class="mono">' + v + '</strong></div>';
      const tools = d.toolNames || [];

      const fmtCtxWin = (w) => {
        const n = Number(w || 0);
        if (!n) return "";
        if (n >= 1000000 && n % 1000000 === 0) return (n / 1000000) + "M";
        if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
        if (n >= 1000) return Math.round(n / 1000) + "K";
        return String(n);
      };
      const ctxWin = Number(m.contextWindow || 0);
      const ctxTot = Number(m.totalTokens || 0) || ((m.inputTokens || 0) + (m.outputTokens || 0) + (m.cacheReadTokens || 0) + (m.cacheWriteTokens || 0));
      const ctxPct = typeof m.contextPercent === "number"
        ? m.contextPercent
        : (ctxWin > 0 && ctxTot > 0 ? Math.round((ctxTot / ctxWin) * 1000) / 10 : null);
      const ctxRowHtml = (ctxWin > 0 && ctxPct != null)
        ? row(
            esc(tr('上游上下文水位', 'Upstream Context')),
            '<span style="color:' + (ctxPct >= 80 ? 'var(--err)' : ctxPct >= 65 ? 'var(--warn)' : 'inherit') + ';">' +
              esc(ctxPct.toFixed(1) + '% / ' + fmtCtxWin(ctxWin) + ' (' + fmtTok(ctxTot) + ')' + (ctxPct >= 80 ? tr(' · 下轮自动换新线程', ' · rotates next turn') : '')) +
            '</span>'
          )
        : '';

      const recoveryLabelMap = {
        oob_archive_retry: tr('长文本转附件重试', 'Long-text OOB archive retry'),
        stochastic_filter_retry: tr('概率风控重试', 'Stochastic filter retry'),
        builtin_filter_retry: tr('内置风控自愈重试', 'Built-in filter retry'),
        content_filter_model_fallback: tr('审核拦截换模重试', 'Filter model fallback'),
        content_filter_refusal_response: tr('审核转官方拒答', 'Official refusal reply'),
        cloud_hijack_retry: tr('云端抢工具自愈重试', 'Cloud-tool hijack retry'),
        soft_refusal_retry: tr('软拒答纠偏重试', 'Soft-refusal correction retry'),
        native_tool_salvage: tr('原生工具参数零延迟抢救', 'Native tool args salvaged (0-retry)'),
        approval_auto_denied: tr('自动拒绝云审批弹窗', 'Cloud approval auto-denied'),
        oauth_refresh_retry: tr('OAuth 过期原地刷新重试', 'OAuth 401 refresh retry'),
        conn_limit_retry: tr('单号并发上限清连重试', 'Conn-limit eviction retry'),
        single_slot_transient_retry: tr('单号瞬断自愈重试', 'Single-slot transient retry'),
        skill_preload_retry: tr('技能预加载重试', 'Skill preload retry'),
      };
      const fallbackEvents = [];
      if (d.warmFallbackToCold) fallbackEvents.push(tr('热会话失效回退冷重放', 'Warm thread fell back to cold replay'));
      if (d.accountFailoverCount > 0) fallbackEvents.push(tr('跨号故障切换 ×' + d.accountFailoverCount, 'Account failover ×' + d.accountFailoverCount));
      if (d.usedDefaultSystemAgent) fallbackEvents.push(tr('未绑定 Custom Agent（回落默认助手）', 'No custom Agent (default SYSTEM assistant)'));
      if (Array.isArray(d.recoveryEvents)) {
        d.recoveryEvents.forEach((evKey) => {
          const lbl = recoveryLabelMap[evKey] || String(evKey);
          if (lbl && !fallbackEvents.includes(lbl)) fallbackEvents.push(lbl);
        });
      }
      const fallbackHtml = fallbackEvents.length
        ? row(esc(tr('回退与自愈轨迹', 'Fallbacks & Recoveries')), '<span style="color:var(--warn);">' + esc(fallbackEvents.join(' · ')) + '</span>')
        : '';

      const isClientAbort = Number(d.httpStatus) === 499 || /request aborted by client|client closed request/i.test(String(d.errorMessage || ""));
      const buildErrorDiagHtml = (errMsg) => {
        if (isClientAbort) {
          return '<div class="diag-banner info"><strong>' + esc(tr("状态说明：客户端主动断开连接 (HTTP 499)", "Notice: Client Closed Connection (HTTP 499)")) + '</strong>' +
            esc(tr("客户端在响应完成前主动关闭了连接（常见于聚合平台测活探针收到首包后断连，或用户手动停止生成）。此状态属客户端侧正常中断，非网关或上游账号故障。", "The client closed the connection before completion (commonly from health probes disconnecting after first token or a user cancelling generation). This is normal client-side behavior, not a gateway or upstream failure.")) + '</div>';
        }
        if (!errMsg) return "";
        const em = String(errMsg);
        if (/sso-oauth:CreateToken|anonymous is not authorized to perform:\\s*sso-oauth|account\\s+(?:is\\s+)?(?:suspended|on\\s+hold)/i.test(em)) {
          return '<div class="diag-banner err"><strong>' + esc(tr("诊断结论：AWS 账户已风控冻结 (Account on Hold)", "Diagnosis: AWS Account Suspended / On Hold")) + '</strong>' +
            esc(tr("AWS 已撤销该账号的 OIDC 令牌签发权限（403 sso-oauth:CreateToken），无法通过重新登录救活。网关已自动永久停用该账号，建议在「凭证与额度池」直接删除。", "AWS revoked OIDC token minting for this account (403 sso-oauth:CreateToken). It cannot be refreshed—the gateway auto-disabled it and you can safely delete it in Credentials.")) + '</div>';
        }
        if (/invalid_grant|invalid refresh token/i.test(em)) {
          return '<div class="diag-banner warn"><strong>' + esc(tr("诊断结论：OAuth 刷新令牌已失效 (400 invalid_grant)", "Diagnosis: OAuth Refresh Token Revoked (400 invalid_grant)")) + '</strong>' +
            esc(tr("该账号密码可能已变更或授权已吊销，但账户本身通常完好。请在「凭证与额度池」点击该行的「重新授权救活」即可恢复。", "The refresh token expired or was revoked, though the account itself is usually intact. Click Re-authorize on that row in Credentials to recover.")) + '</div>';
        }
        if (/content_filter|content moderation/i.test(em)) {
          return '<div class="diag-banner warn"><strong>' + esc(tr("诊断结论：触发上游内容审核拦截", "Diagnosis: Triggered Upstream Content Filter")) + '</strong>' +
            esc(tr("上游 AWS Quick 拒绝了本次内容，建议用户自行调整提问措辞、新开会话，或在「路由与亲和策略」将系统提示词兼容模式切为「白名单瘦身」。", "AWS Quick blocked this reply. Rephrase your prompt, start a new session, or switch System Prompt Compatibility to Whitelist Diet in Routing & Affinity.")) + '</div>';
        }
        if (/429|rate limit|throttl|quota/i.test(em)) {
          return '<div class="diag-banner warn"><strong>' + esc(tr("诊断结论：触发上游限流或额度耗尽", "Diagnosis: Upstream Rate Limit or Quota Exhausted")) + '</strong>' +
            esc(tr("账号已进入短时冷却或等待周期重置；若配置了多账号，新请求会自动切往其他健康账号。", "Account entered cooldown or is awaiting quota reset. Subsequent requests automatically fail over to other healthy accounts.")) + '</div>';
        }
        return "";
      };

      const extraTokParts = [
        tr('新发入 ', 'In ') + fmtTok(m.inputTokens),
        tr('缓存读 ', 'Cache ') + fmtTok(m.cacheReadTokens),
        ...(Number(m.cacheWriteTokens || 0) > 0 ? [tr('缓写 ', 'Write ') + fmtTok(m.cacheWriteTokens)] : []),
        tr('输出 ', 'Out ') + fmtTok(m.outputTokens),
        ...(Number(m.reasoningTokens || 0) > 0 ? [tr('思考 ', 'Reason ') + fmtTok(m.reasoningTokens)] : []),
      ];
      const toolBridgeRowHtml = d.toolBridge
        ? (() => {
            const isNative = d.toolBridge === "native_outpost";
            const hasPreload = isNative && typeof d.preloadMs === "number" && Number.isFinite(d.preloadMs) && d.preloadMs >= 0;
            const bridgeLabel = isNative
              ? (tr('原生 Outpost', 'Native Outpost') + (hasPreload ? (' · ' + Math.round(d.preloadMs) + 'ms') : ''))
              : tr('XML 桥接', 'XML Bridge');
            const pillCls = isNative ? 'pill pill-blue' : 'pill';
            return row(
              esc(tr('工具桥接通道', 'Tool Bridge')),
              '<span class="' + pillCls + '" style="display:inline-flex;width:fit-content;margin-top:2px;">' + esc(bridgeLabel) + '</span>'
            );
          })()
        : '';
      $("drBody").innerHTML =
        waterfallHtml +
        '<div class="kv-grid">' +
          '<div class="kv-item"><span>' + esc(tr('执行模式 & 网络实发', 'Execution Mode & Payload')) + '</span><strong>' + esc(execModeLabel(d.execMode) + (d.agentMode ? (' · ' + d.agentMode) : '')) + '</strong><span style="margin-top:2px;">' + esc(savedNote) + '</span></div>' +
          '<div class="kv-item"><span>' + esc(tr('首包 TTFT / 总耗时 & Tokens', 'TTFT / Total & Tokens')) + '</span><strong class="mono">' + ttft + ' / ' + dur + '</strong><span class="mono" style="margin-top:2px;">' + esc(extraTokParts.join(' · ')) + '</span></div>' +
          ctxRowHtml +
          toolBridgeRowHtml +
          row(esc(tr('调用 Key / 账号分组', 'Client Key / Account Group')), esc(d.clientKeyName || '—') + ' / ' + esc(d.accountGroup || tr('全局凭证池（未分组）', 'Global Pool (Ungrouped)'))) +
          row(esc(tr('消息数 / 附图', 'Messages / Images')), fmt(d.messageCount || 0) + ' / ' + fmt(d.imageCount || 0)) +
          row(esc(tr('输出字数 / 思考 / 工具调用', 'Output Chars / Thinking / Tool Calls')), fmt(d.outputChars || 0) + ' / ' + (d.hasThinking ? tr('有', 'Yes') : tr('无', 'No')) + (d.thinkingEffort ? ' (' + esc(d.thinkingEffort) + ')' : '') + ' / ' + (d.emittedToolCallsCount || 0)) +
          row(
            esc(tr('会话指纹', 'Conversation Hash')),
            fp.conversation
              ? '<button type="button" class="conv-hash-chip mono" data-click="filterLogByConv" data-arg="' + esc(fp.conversation) + '" title="' + esc(tr("点击按此会话筛选请求日志", "Click to filter logs by this session")) + '"><span class="conv-dot conv-dot-' + convDotIdx(fp.conversation) + '" aria-hidden="true"></span>#' + esc(fp.conversation) + '</button>'
              : '—'
          ) +
          row(esc(tr('前缀指纹 (上轮 → 本轮)', 'Prefix Hash (Prev → Cur)')), esc(fp.priorPrefix || '—') + ' → ' + esc(fp.currentPrefix || '—')) +
          row(esc(tr('挂载工具', 'Attached Tools')), tools.length ? esc(tools.join(', ')) : tr('无', 'None')) +
          row(esc(tr('客户端', 'Client')), esc(d.client || '—')) +
          row('User-Agent', esc(d.userAgent || '—')) +
          row(esc(tr('结束原因', 'Stop Reason')), esc(d.stopReason || '—')) +
          fallbackHtml +
        '</div>' +
        buildErrorDiagHtml(d.errorMessage) +
        (d.errorMessage
          ? (isClientAbort
            ? '<div><span class="field-lbl" style="color:var(--fg-muted);">' + esc(tr('原始中断说明', 'Abort Message')) + '</span><pre class="code-block mono" style="border-color:var(--border-strong);color:var(--fg-muted);">' + esc(d.errorMessage) + '</pre></div>'
            : '<div><span class="field-lbl" style="color:var(--err);">' + esc(tr('原始错误信息', 'Raw Error Message')) + '</span><pre class="code-block mono" style="border-color:var(--err);color:var(--err);">' + esc(d.errorMessage) + '</pre></div>')
          : '') +
        '<div style="font-size:12px;color:var(--fg-muted);">' + esc(tr('指纹是单向短哈希，仅用于判断两次请求是否属于同一对话前缀，无法还原内容。', 'Hashes are one-way 8-char fingerprints used only to match conversation prefixes; content cannot be reconstructed.')) + '</div>';
    }

    $("logAccountFilter").onchange = () => renderLogsTable({ resetScroll: true });
    $("logFilterSelect").onchange = () => renderLogsTable({ resetScroll: true });
    $("logSearchInput").oninput = debounceFn(() => renderLogsTable({ resetScroll: true }), 120);
    if ($("logResetFiltersBtn")) {
      $("logResetFiltersBtn").onclick = () => {
        if ($("logSearchInput")) $("logSearchInput").value = "";
        if ($("logAccountFilter")) { $("logAccountFilter").value = "all"; syncSelectUi($("logAccountFilter")); }
        if ($("logFilterSelect")) { $("logFilterSelect").value = "all"; syncSelectUi($("logFilterSelect")); }
        renderLogsTable({ resetScroll: true });
      };
    }
    $("manualRefreshLogsBtn").onclick = async () => {
      await fetchLogs();
      notify(tr("已刷新实时请求日志。", "Request logs refreshed."));
    };
    $("clearLogsBtn").onclick = async () => {
      const ok = await uiConfirm({
        title: tr("清空请求日志", "Clear Request Logs"),
        desc: tr("确定清空内存中的请求日志吗？（仅含元数据，不影响历史总览统计）", "Clear in-memory request logs? (Metadata only)"),
        okText: tr("确认清空", "Clear"),
        danger: true
      });
      if (!ok) return;
      await api("/v1/admin/logs/clear", { method: "POST", body: "{}" });
      notify(tr("已清空实时请求日志。", "Request logs cleared."));
      await fetchLogs();
    };
    window.__syncLivePollBtn = () => {
      const dot = $("livePollDot");
      const lbl = $("livePollLabel");
      if (dot) dot.className = "dot " + (liveLogsPoll ? "dot-ok" : "dot-off");
      if (lbl) lbl.textContent = liveLogsPoll ? tr("实时 3s", "Live 3s") : tr("已暂停", "Paused");
    };
    window.__syncLivePollBtn();
    $("livePollLogsBtn").onclick = () => {
      liveLogsPoll = !liveLogsPoll;
      window.__syncLivePollBtn();
      notify(liveLogsPoll ? tr("已开启日志实时轮询（每 3 秒）。", "Live log polling enabled (3s).") : tr("已暂停日志实时轮询。", "Live log polling paused."));
    };

    setInterval(() => {
      if (liveLogsPoll && $("appShell").style.display !== "none" && (activeTab === "logs" || openTraceId)) {
        fetchLogs();
      }
    }, 3000);

    // ==================== MODEL ACCESS CONTROL ====================
    function getFilteredModels() {
      const kw = ($("modelSearchInput") ? $("modelSearchInput").value : "").trim().toLowerCase();
      return modelsCatalogCache.filter((m) => {
        if (kw && !(m.id.toLowerCase().includes(kw) || (m.displayName || "").toLowerCase().includes(kw))) return false;
        return true;
      });
    }

    function modelRoleLabel(id) {
      if (id === "quick-fast") return tr("轻量极速 · 日常问答", "Fast · Everyday tasks");
      if (id === "quick-balanced") return tr("均衡主力 · 代码与通用", "Balanced · Coding & general");
      if (id === "quick-balanced-think") return tr("均衡主力 · 深度思考", "Balanced · Deep thinking");
      if (id === "quick-smart") return tr("旗舰推理 · 复杂任务", "Flagship · Complex reasoning");
      if (id === "quick-smart-think") return tr("旗舰推理 · 深度思考", "Flagship · Deep thinking");
      if (id === "quick-advanced") return tr("高级工作流 · 需高阶权限", "Advanced · Paid tier");
      if (id === "quick-opus55") return tr("实验任务流 · 动态路由", "Task Lane · Dynamic");
      return "—";
    }

    function renderModelsTable() {
      const filtered = getFilteredModels();
      const validIds = new Set(modelsCatalogCache.map((m) => m.id));
      for (const id of [...selectedModelIds]) { if (!validIds.has(id)) selectedModelIds.delete(id); }
      const enabledTotal = modelsCatalogCache.filter((m) => m.enabled).length;
      const kw = ($("modelSearchInput") ? $("modelSearchInput").value : "").trim();
      const hasSel = selectedModelIds.size > 0;
      $("navModelCount").textContent = enabledTotal + "/" + modelsCatalogCache.length;
      if ($("modelBatchBar")) $("modelBatchBar").classList.toggle("has-selection", hasSel);
      if ($("modelFilterRow")) $("modelFilterRow").style.display = hasSel ? "none" : "";
      if ($("modelBulkRow")) $("modelBulkRow").style.display = hasSel ? "" : "none";
      if ($("modelBulkCount")) {
        $("modelBulkCount").textContent = tr("已选 " + selectedModelIds.size + " 项", selectedModelIds.size + " selected");
      }
      if ($("modelSelSummary")) {
        $("modelSelSummary").textContent = kw
          ? tr("筛选出 " + filtered.length + " / " + modelsCatalogCache.length + " 个模型（已启用 " + enabledTotal + "）", "Showing " + filtered.length + " / " + modelsCatalogCache.length + " (" + enabledTotal + " enabled)")
          : tr("已启用 " + enabledTotal + " / " + modelsCatalogCache.length + " 个模型", enabledTotal + " / " + modelsCatalogCache.length + " enabled");
      }

      $("modelSelectAllCb").checked = filtered.length > 0 && filtered.every((m) => selectedModelIds.has(m.id));

      const modelUsageMap = new Map();
      const byModelArr = (lastOverviewData && Array.isArray(lastOverviewData.byModel)) ? lastOverviewData.byModel : [];
      for (let i = 0; i < byModelArr.length; i++) {
        const u = byModelArr[i];
        if (u && u.name) modelUsageMap.set(String(u.name).toLowerCase(), u);
      }

      $("modelsManageBody").innerHTML = filtered.length ? filtered.map((m) => {
        const checked = selectedModelIds.has(m.id) ? "checked" : "";
        let paramsHtml = '<span style="color:var(--fg-faint);">—</span>';
        if (Array.isArray(m.parameterSpecs) && m.parameterSpecs.length) {
          paramsHtml = '<div class="effort-chips">' + m.parameterSpecs.map((sp) => {
            const vals = Array.isArray(sp.values) ? sp.values : [];
            return '<span style="font-size:10.5px;color:var(--fg-faint);margin-right:2px;">' + esc(sp.id) + ':</span>' +
              vals.map((v) => '<span class="effort-chip mono">' + esc(v) + '</span>').join("");
          }).join(" ") + '</div>';
        } else if ((m.parameters || []).length) {
          paramsHtml = '<span class="mono" style="color:var(--fg-muted);">' + esc(m.parameters.join(", ")) + '</span>';
        }
        const mu = modelUsageMap.get(String(m.id || "").toLowerCase());
        const usageHtml = mu && (mu.requests > 0 || mu.totalTokens > 0)
          ? '<span class="mono" style="color:var(--fg);">' + fmt(mu.requests) + tr(" 次", " reqs") + '</span><span class="mono" style="color:var(--fg-muted);margin-left:6px;">' + fmtTokCompact(mu.totalTokens) + '</span>'
          : '<span style="color:var(--fg-faint);">—</span>';
        return '<tr class="' + (!m.enabled ? 'row-disabled' : '') + '">' +
          '<td><input type="checkbox" ' + checked + ' data-change="toggleModelSelect" data-arg="' + esc(m.id) + '" /></td>' +
          '<td><label class="switch"><input type="checkbox" ' + (m.enabled ? 'checked' : '') + ' data-change="toggleSingleModel" data-arg="' + esc(m.id) + '" /><span class="slider"></span></label></td>' +
          '<td><span class="mono copy-chip" style="font-weight:500;padding:2px 5px;margin-left:-5px;" data-click="copyChipText" data-pass="1" data-copy="' + esc(m.id) + '" title="' + esc(tr("点击复制模型 ID", "Click to copy model ID")) + '">' + esc(m.id) + '</span></td>' +
          '<td>' + esc(m.displayName) + '</td>' +
          '<td style="color:var(--fg-muted);font-size:12px;">' + esc(modelRoleLabel(m.id)) + '</td>' +
          '<td>' + paramsHtml + '</td>' +
          '<td class="num-col">' + usageHtml + '</td>' +
        '</tr>';
      }).join("") : '<tr><td colspan="7" style="text-align:center;color:var(--fg-muted);padding:24px;">' + esc(tr("无匹配模型", "No matching models")) + '</td></tr>';
      renderModelAliasesRef();
    }

    function renderModelAliasesRef() {
      const tbody = $("modelAliasesBodyRows");
      if (!tbody) return;
      const hasOpus55 = modelsCatalogCache.some((m) => m.id === "quick-opus55");
      const rows = [
        {
          target: "quick-fast",
          aliases: ["claude-haiku-4-5", "claude-haiku-5-5", "codex-mini", "gpt-luna"],
          note: tr("含 haiku / fast / codex-mini 关键词自动命中", "Matches haiku / fast / codex-mini aliases")
        },
        {
          target: "quick-balanced",
          aliases: ["claude-sonnet-4-6", "claude-sonnet-5-5", "auto", "default", "gpt-terra"],
          note: tr("默认主力；带 -think 后缀映射至 quick-balanced-think", "Default primary; -think variants route to quick-balanced-think")
        },
        {
          target: "quick-smart",
          aliases: hasOpus55
            ? ["claude-opus-4-6", "claude-fable-5-2", "gpt-5.3-codex", "codex-latest", "gpt-sol"]
            : ["claude-opus-4-6", "claude-opus-5-5", "claude-opus-5.5", "claude-fable-5-2", "gpt-5.3-codex", "codex-latest"],
          note: hasOpus55
            ? tr("通用 Opus / Codex 别名；带 -think 映至 quick-smart-think", "General Opus / Codex aliases; -think routes to quick-smart-think")
            : tr("所有 Opus / Codex 别名；带 -think 映至 quick-smart-think", "All Opus / Codex aliases; -think routes to quick-smart-think")
        },
        {
          target: "quick-advanced",
          aliases: ["quick-advanced", "gpt-max"],
          note: tr("含 advanced / gpt-max 关键词（需订阅权限）", "Matches advanced / gpt-max (requires tier access)")
        }
      ];
      if (hasOpus55) {
        rows.push({
          target: "quick-opus55",
          aliases: ["claude-opus-5-5", "claude-opus-5.5", "us.anthropic.claude-opus-5-5", "quick-opus55-think"],
          note: tr("任务流开启时直通（动态路由）；关闭回落 quick-smart", "Direct while task lane is ON (dynamic); falls back to quick-smart")
        });
      }
      if ($("modelAliasesCount")) {
        $("modelAliasesCount").textContent = tr(rows.length + " 组", rows.length + " groups");
      }
      if ($("modelAliasesSummary")) {
        $("modelAliasesSummary").textContent = tr(
          "直接传 Claude / Codex 官方模型名自动映射 · 均受白名单与禁用规则管控",
          "Pass Claude / Codex model IDs directly · enforced by allowlists & disables"
        );
      }
      tbody.innerHTML = rows.map((r) => (
        '<tr>' +
          '<td class="mono" style="font-weight:500;">' + esc(r.target) + '</td>' +
          '<td><div class="alias-chips">' + r.aliases.map((a) => '<span class="alias-chip copy-chip" data-click="copyChipText" data-pass="1" data-copy="' + esc(a) + '" title="' + esc(tr("点击复制别名", "Click to copy alias")) + '">' + esc(a) + '</span>').join("") + '</div></td>' +
          '<td style="color:var(--fg-muted);font-size:12px;">' + esc(r.note) + '</td>' +
        '</tr>'
      )).join("");
      if ($("modelAliasesFoot")) {
        $("modelAliasesFoot").innerHTML = tr(
          '支持前缀剥离（如 <code>quick/</code>）与思考强度后缀（<code>-low</code> / <code>-medium</code> / <code>-high</code> / <code>-max</code> / <code>-thinking</code> / <code>[effort=...]</code>）；所有别名均严格受上方启停开关与子密钥白名单管控。实际底层服务模型由 AWS Quick 动态路由，请以「实时请求日志 / 诊断抽屉」为准。',
          'Supports provider prefixes (e.g. <code>quick/</code>) and effort suffixes (<code>-low</code> / <code>-medium</code> / <code>-high</code> / <code>-max</code> / <code>-thinking</code> / <code>[effort=...]</code>); all aliases obey the toggles above and sub-key allowlists. Actual served upstream models are dynamically routed by AWS Quick — verify in Request Logs / Trace Diagnostics.'
        );
      }
    }
    if ($("modelAliasesToggleBtn") && $("modelAliasesBox")) {
      $("modelAliasesToggleBtn").onclick = () => {
        const isOpen = $("modelAliasesBox").classList.toggle("open");
        $("modelAliasesToggleBtn").setAttribute("aria-expanded", isOpen ? "true" : "false");
      };
    }

    function syncPgModelOptions() {
      const pgSel = $("pgModel");
      if (!pgSel || !modelsCatalogCache.length) return;
      const enabledModels = modelsCatalogCache.filter((m) => m.enabled);
      const list = enabledModels.length ? enabledModels : modelsCatalogCache;
      const prev = pgSel.value;
      pgSel.innerHTML = list.map((m) => '<option value="' + esc(m.id) + '">' + esc(m.id) + '</option>').join("");
      pgSel.value = list.some((m) => m.id === prev) ? prev : list[0].id;
      syncSelectUi(pgSel);
    }

    async function loadModelsCatalog(showToast = false) {
      $("refreshModelsBtn").disabled = true;
      $("refreshModelsBtn").textContent = tr("加载中...", "Loading...");
      try {
        const res = await api("/v1/admin/models");
        modelsCatalogCache = res.models || [];
        renderModelsTable();
        syncPgModelOptions();
        if (selectedCkConnectId) {
          const activeCk = clientKeysCache.find((k) => k.id === selectedCkConnectId);
          if (activeCk) renderCkConnectSnippets(activeCk, ckRevealedCache[selectedCkConnectId] || "");
        } else {
          renderCkConnectSnippets(null, "");
        }
        if (showToast) {
          notify(tr("已刷新上游模型目录（共 " + modelsCatalogCache.length + " 个模型）。", "Refreshed model catalog (" + modelsCatalogCache.length + " models)."));
        }
      } catch (e) {
        notify(tr("加载模型目录失败: ", "Failed to load catalog: ") + e.message, true);
      } finally {
        $("refreshModelsBtn").disabled = false;
        $("refreshModelsBtn").textContent = tr("刷新目录", "Refresh Catalog");
      }
    }

    window.toggleModelSelect = (id, checked) => {
      if (checked) selectedModelIds.add(id);
      else selectedModelIds.delete(id);
      renderModelsTable();
    };

    $("modelSelectAllCb").onchange = (ev) => {
      const checked = ev.target.checked;
      getFilteredModels().forEach((m) => {
        if (checked) selectedModelIds.add(m.id);
        else selectedModelIds.delete(m.id);
      });
      renderModelsTable();
    };
    if ($("modelClearSelBtn")) {
      $("modelClearSelBtn").onclick = () => {
        selectedModelIds.clear();
        renderModelsTable();
      };
    }

    $("modelSearchInput").oninput = renderModelsTable;
    $("refreshModelsBtn").onclick = () => void loadModelsCatalog(true);

    async function runModelBatch(action, modelsList, msg) {
      try {
        await api("/v1/admin/models/batch", {
          method: "POST",
          body: JSON.stringify({
            action,
            models: modelsList,
            allCatalogIds: modelsCatalogCache.map((m) => m.id)
          })
        });
        await loadModelsCatalog();
        if (msg) notify(msg);
      } catch (e) { notify(e.message, true); }
    }

    window.toggleSingleModel = (id, enabled) => {
      runModelBatch(enabled ? "enable" : "disable", [id], enabled ? tr("已启用模型: ", "Enabled model: ") + id : tr("已禁用模型: ", "Disabled model: ") + id);
    };

    $("batchEnableBtn").onclick = async () => {
      if (!selectedModelIds.size) return notify(tr("请先勾选要操作的模型。", "Select at least one model first."), true);
      const ok = await uiConfirm({
        title: tr("批量启用模型", "Enable Selected Models"),
        desc: tr("确认批量启用已勾选的 " + selectedModelIds.size + " 个对外开放模型吗？", "Enable " + selectedModelIds.size + " selected model(s) for API clients?"),
        okText: tr("确认启用", "Enable")
      });
      if (!ok) return;
      runModelBatch("enable", [...selectedModelIds], tr("已批量启用 ", "Enabled ") + selectedModelIds.size + tr(" 个模型。", " models."));
    };
    $("batchDisableBtn").onclick = async () => {
      if (!selectedModelIds.size) return notify(tr("请先勾选要操作的模型。", "Select at least one model first."), true);
      const ok = await uiConfirm({
        title: tr("批量禁用模型", "Disable Selected Models"),
        desc: tr("确认批量禁用已勾选的 " + selectedModelIds.size + " 个模型吗？禁用后客户端调用这些模型将被拒绝。", "Disable " + selectedModelIds.size + " selected model(s)? Clients requesting them will be rejected."),
        okText: tr("确认禁用", "Disable"),
        danger: true
      });
      if (!ok) return;
      runModelBatch("disable", [...selectedModelIds], tr("已批量禁用 ", "Disabled ") + selectedModelIds.size + tr(" 个模型。", " models."));
    };
    $("batchWhitelistBtn").onclick = async () => {
      if (!selectedModelIds.size) return notify(tr("请先勾选要保留启用的白名单模型。", "Select models for the whitelist first."), true);
      const ok = await uiConfirm({
        title: tr("应用模型白名单", "Apply Model Whitelist"),
        desc: tr("确定仅保留已勾选的 " + selectedModelIds.size + " 个模型对外开放，并禁用其余所有模型吗？", "Keep only the " + selectedModelIds.size + " selected models enabled and disable all others?"),
        okText: tr("确认应用", "Apply")
      });
      if (!ok) return;
      runModelBatch("set_only_enabled", [...selectedModelIds], tr("已应用白名单模式，仅开放勾选的 ", "Whitelist applied: ") + selectedModelIds.size + tr(" 个模型。", " models enabled."));
    };
    $("batchEnableAllBtn").onclick = async () => {
      const ok = await uiConfirm({
        title: tr("全部恢复启用", "Enable All Models"),
        desc: tr("确认将所有上游模型恢复为对外开放状态吗？", "Re-enable all upstream models for API clients?"),
        okText: tr("确认恢复", "Enable All")
      });
      if (!ok) return;
      runModelBatch("enable_all", [], tr("已恢复启用全部模型。", "All models enabled."));
    };

    // ==================== CLIENT GATEWAY SUB-KEYS MANAGEMENT ====================
    let selectedCkConnectId = "";
    let activeCkConnectTab = "share";
    const ckRevealedCache = {};

    window.setCkConnectTab = (tab) => {
      activeCkConnectTab = tab || "share";
      document.querySelectorAll("#ckConnectSeg button").forEach((b) => b.classList.toggle("active", b.dataset.arg === activeCkConnectTab));
      if ($("ckPaneShare")) $("ckPaneShare").style.display = activeCkConnectTab === "share" ? "flex" : "none";
      if ($("ckPaneOpenai")) $("ckPaneOpenai").style.display = activeCkConnectTab === "openai" ? "flex" : "none";
      if ($("ckPaneAnthropic")) $("ckPaneAnthropic").style.display = activeCkConnectTab === "anthropic" ? "flex" : "none";
      if ($("ckPaneTest")) $("ckPaneTest").style.display = activeCkConnectTab === "test" ? "flex" : "none";
    };

    function renderCkConnectSnippets(ck, rawToken) {
      const originBase = location.origin + basePath;
      const keyStr = rawToken || tr("<请先创建或选择一把子密钥>", "<SELECT_OR_CREATE_SUB_KEY>");
      const taskLaneOn = Boolean(lastConsoleData && lastConsoleData.settings && lastConsoleData.settings.taskLaneEnabled);
      const liveEnabledModels = Array.isArray(modelsCatalogCache) && modelsCatalogCache.length
        ? modelsCatalogCache.filter((m) => m.enabled).map((m) => m.id)
        : (
            taskLaneOn
              ? ["quick-fast", "quick-balanced", "quick-balanced-think", "quick-smart", "quick-smart-think", "quick-opus55"]
              : ["quick-fast", "quick-balanced", "quick-balanced-think", "quick-smart", "quick-smart-think"]
          );
      const liveEnabledSet = new Set(liveEnabledModels);
      const allowedList = ck && !ck.allowAllModels && (ck.allowedModels || []).length
        ? ck.allowedModels.filter((m) => liveEnabledSet.has(m) && (taskLaneOn || m !== "quick-opus55"))
        : liveEnabledModels;
      const sampleModel = allowedList[0] || (ck && !ck.allowAllModels ? "<NO_ENABLED_MODEL>" : "quick-balanced");
      if ($("ckConnectTitle")) {
        $("ckConnectTitle").textContent = ck
          ? tr("快捷接入与在线测试 · 当前密钥：", "Quick Connect & Test · ") + ck.name
          : tr("快捷接入、分享与在线测试", "Quick Connect, Share & Test");
      }
      if ($("snippetShare")) {
        $("snippetShare").textContent =
          tr("接口地址 (Base URL): ", "Base URL: ") + originBase + "/v1\\n" +
          "API Key: " + keyStr + "\\n" +
          tr("可用模型: ", "Models: ") + (allowedList.length ? allowedList.join(" | ") : tr("（当前无可用模型，请检查模型权限或白名单）", "(No enabled models available; check Model Access or allowlist)"));
      }
      if ($("snippetOpenai")) {
        $("snippetOpenai").textContent =
          "Base URL: " + originBase + "/v1\\n" +
          "API Key : " + keyStr + "\\n\\n" +
          "curl " + originBase + "/v1/chat/completions \\\\\\n" +
          "  -H \\\"Authorization: Bearer " + keyStr + "\\\" \\\\\\n" +
          "  -H \\\"Content-Type: application/json\\\" \\\\\\n" +
          "  -d '{\\\"model\\\":\\\"" + sampleModel + "\\\",\\\"messages\\\":[{\\\"role\\\":\\\"user\\\",\\\"content\\\":\\\"Hello\\\"}]}'";
      }
      if ($("snippetClaude")) {
        $("snippetClaude").textContent =
          "export ANTHROPIC_BASE_URL=\\\"" + originBase + "\\\"\\n" +
          "export ANTHROPIC_AUTH_TOKEN=\\\"" + keyStr + "\\\"\\n" +
          "export ANTHROPIC_API_KEY=\\\"" + keyStr + "\\\"\\n\\n" +
          "curl " + originBase + "/v1/messages \\\\\\n" +
          "  -H \\\"x-api-key: " + keyStr + "\\\" \\\\\\n" +
          "  -H \\\"anthropic-version: 2023-06-01\\\" \\\\\\n" +
          "  -H \\\"content-type: application/json\\\" \\\\\\n" +
          "  -d '{\\\"model\\\":\\\"" + sampleModel + "\\\",\\\"max_tokens\\\":512,\\\"messages\\\":[{\\\"role\\\":\\\"user\\\",\\\"content\\\":\\\"Hello\\\"}]}'";
      }
    }

    window.selectCkForConnect = async (id, showToast = true) => {
      const found = clientKeysCache.find((k) => k.id === id);
      if (!found) {
        renderCkConnectSnippets(null, "");
        return;
      }
      selectedCkConnectId = id;
      if (activeTab === "clientkeys") {
        dirtyTabs.clientkeys = false;
        renderClientKeysTable();
      } else {
        dirtyTabs.clientkeys = true;
      }
      try {
        if (!ckRevealedCache[id]) {
          const res = await api("/v1/admin/client-keys/" + id + "/reveal");
          ckRevealedCache[id] = res.token;
        }
        renderCkConnectSnippets(found, ckRevealedCache[id]);
        if (showToast) {
          notify(tr("已将密钥 「" + found.name + "」 的真实地址与 Key 填入下方接入示例。", "Loaded real URL & key for '" + found.name + "' into connect snippets."));
          if ($("ckConnectPanel")) $("ckConnectPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      } catch (e) {
        if (showToast) notify(e.message, true);
      }
    };

    function applyClientKeysResponse(res) {
      if (!res || !Array.isArray(res.clientKeys)) return false;
      clientKeysCache = res.clientKeys;
      if (Array.isArray(res.groups)) {
        accountGroupsCache = res.groups;
        syncGroupDropdowns();
      }
      $("navClientKeyCount").textContent = clientKeysCache.length;
      if (activeTab === "clientkeys") {
        dirtyTabs.clientkeys = false;
        renderClientKeysTable();
      } else {
        dirtyTabs.clientkeys = true;
        updateCkPurgeBtnState();
      }
      const curExists = clientKeysCache.some((k) => k.id === selectedCkConnectId);
      if (!curExists && clientKeysCache.length > 0) {
        const preferred = clientKeysCache.find((k) => k.enabled && !k.isExpired && !k.isQuotaExhausted) || clientKeysCache.find((k) => k.enabled) || clientKeysCache[0];
        void window.selectCkForConnect(preferred.id, false);
      } else if (curExists) {
        const found = clientKeysCache.find((k) => k.id === selectedCkConnectId);
        renderCkConnectSnippets(found, ckRevealedCache[selectedCkConnectId] || "");
      } else {
        renderCkConnectSnippets(null, "");
      }
      return true;
    }

    async function loadClientKeys() {
      try {
        const res = await api("/v1/admin/client-keys");
        applyClientKeysResponse(res);
      } catch (e) { notify(e.message, true); }
    }

    window.copyCkToken = async (elOrId) => {
      const btnEl = (elOrId && typeof elOrId === "object" && elOrId.dataset) ? elOrId : null;
      const id = btnEl ? btnEl.dataset.arg : String(elOrId || "");
      if (!id) return;
      try {
        let token = ckRevealedCache[id] || "";
        if (!token) {
          const res = await api("/v1/admin/client-keys/" + id + "/reveal");
          token = res.token || "";
          if (token) ckRevealedCache[id] = token;
        }
        const found = clientKeysCache.find((k) => k.id === id);
        const copied = await window.copyWithFeedback(
          btnEl,
          token,
          tr("已复制网关密钥 「", "Copied token for '") + (found ? found.name : id) + tr("」 的完整 Token！", "'!")
        );
        if (!copied) {
          await uiPrompt({
            title: tr("复制完整网关密钥", "Copy Gateway Key"),
            desc: tr("浏览器剪贴板受限，请直接复制下方完整密钥：", "Clipboard restricted. Copy the full token below:"),
            value: token,
            okText: tr("关闭", "Close")
          });
        }
      } catch (e) { notify(e.message, true); }
    };

    window.resetCkUsedCount = async (id) => {
      const ok = await uiConfirm({
        title: tr("重置子密钥计数", "Reset Request Counter"),
        desc: tr("确定将该子密钥的已用请求次数归零重置吗？", "Reset used request count to 0 for this sub-key?"),
        okText: tr("确认重置", "Reset")
      });
      if (!ok) return;
      try {
        await api("/v1/admin/client-keys/" + id, {
          method: "PATCH",
          body: JSON.stringify({ resetRequests: true })
        });
        notify(tr("已重置该子密钥的调用次数计数。", "Request counter reset."));
        await loadClientKeys();
      } catch (e) { notify(e.message, true); }
    };

    function toLocalDatetimeInputVal(isoStr) {
      if (!isoStr) return "";
      const d = new Date(isoStr);
      if (isNaN(d.getTime())) return "";
      const pad = (n) => String(n).padStart(2, "0");
      return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    let ckActiveExpDays = 0;
    function syncCkPresetHighlight(explicitPreset) {
      const perIpVal = $("ckPerIpConcInput") ? $("ckPerIpConcInput").value.trim() : "";
      const maxConcVal = $("ckMaxConcInput") ? $("ckMaxConcInput").value.trim() : "";
      const expVal = $("ckExpiresInput") ? $("ckExpiresInput").value.trim() : "";
      const normPerIp = perIpVal === "0" ? "" : perIpVal;
      const normMaxConc = maxConcVal === "0" ? "" : maxConcVal;

      let matchedPreset = explicitPreset || "";
      if (!matchedPreset) {
        if (normPerIp === "" && normMaxConc === "" && expVal === "") matchedPreset = "personal";
        else if (normPerIp === "2" && normMaxConc === "24" && expVal !== "") matchedPreset = "public";
        else if (normPerIp === "4" && normMaxConc === "" && expVal === "") matchedPreset = "team";
      }

      document.querySelectorAll('#clientKeyModal .ck-preset-btn[data-click="applyCkPreset"]').forEach((btn) => {
        const isOn = btn.dataset.arg === matchedPreset;
        btn.classList.toggle("active", isOn);
        btn.setAttribute("aria-pressed", isOn ? "true" : "false");
      });
      document.querySelectorAll('#clientKeyModal button[data-click="setCkPerIpConc"]').forEach((btn) => {
        btn.classList.toggle("active", (btn.dataset.arg || "") === normPerIp);
      });
      document.querySelectorAll('#clientKeyModal button[data-click="setCkMaxConc"]').forEach((btn) => {
        btn.classList.toggle("active", (btn.dataset.arg || "") === normMaxConc);
      });
      document.querySelectorAll('#clientKeyModal button[data-click="setCkExpDays"]').forEach((btn) => {
        const argDays = Number(btn.dataset.arg || "0");
        const isOn = expVal === "" ? argDays === 0 : (ckActiveExpDays > 0 && argDays === ckActiveExpDays);
        btn.classList.toggle("active", isOn);
      });
    }

    window.setCkMaxConc = (v) => {
      $("ckMaxConcInput").value = v === "" ? "" : String(v);
      syncCkPresetHighlight();
    };
    window.setCkPerIpConc = (v) => {
      if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = v === "" ? "" : String(v);
      syncCkPresetHighlight();
    };
    window.setCkExpDays = (days) => {
      days = Number(days);
      ckActiveExpDays = days > 0 ? days : 0;
      if (!days) {
        $("ckExpiresInput").value = "";
        syncCkPresetHighlight();
        return;
      }
      const target = new Date(Date.now() + days * 86400 * 1000);
      $("ckExpiresInput").value = toLocalDatetimeInputVal(target.toISOString());
      syncCkPresetHighlight();
    };
    window.applyCkPreset = (kind) => {
      if (kind === "personal") {
        ckActiveExpDays = 0;
        if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = "";
        $("ckMaxConcInput").value = "";
        $("ckExpiresInput").value = "";
      } else if (kind === "public") {
        ckActiveExpDays = 7;
        if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = "2";
        $("ckMaxConcInput").value = "24";
        const target = new Date(Date.now() + 7 * 86400 * 1000);
        $("ckExpiresInput").value = toLocalDatetimeInputVal(target.toISOString());
      } else if (kind === "team") {
        ckActiveExpDays = 0;
        if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = "4";
        $("ckMaxConcInput").value = "";
        $("ckExpiresInput").value = "";
      }
      if ($("ckClearLegacyMaxReq") && $("ckLegacyMaxReqRow") && $("ckLegacyMaxReqRow").style.display !== "none") {
        $("ckClearLegacyMaxReq").checked = true;
      }
      syncCkPresetHighlight(kind);
    };
    if ($("ckPerIpConcInput")) $("ckPerIpConcInput").addEventListener("input", () => syncCkPresetHighlight());
    if ($("ckMaxConcInput")) $("ckMaxConcInput").addEventListener("input", () => syncCkPresetHighlight());
    if ($("ckExpiresInput")) $("ckExpiresInput").addEventListener("input", () => { ckActiveExpDays = 0; syncCkPresetHighlight(); });

    const selectedCkIds = new Set();
    const ckVirtualizer = createTableVirtualizer({
      tbodyId: "clientKeysBody",
      wrapId: "clientKeysTableWrap",
      colCount: 8,
      rowHeight: 62,
      overscan: 8,
      threshold: 40
    });
    window.__vscrollRegistry.clientkeys = ckVirtualizer;

    function updateCkPurgeBtnState() {
      const btn = $("ckPurgeExpiredBtn");
      if (!btn) return;
      let expiredCnt = 0;
      for (let i = 0; i < clientKeysCache.length; i++) {
        if (clientKeysCache[i] && clientKeysCache[i].isExpired) expiredCnt++;
      }
      if (expiredCnt > 0) {
        btn.style.display = "inline-flex";
        btn.disabled = false;
        btn.textContent = tr("清理过期 (" + expiredCnt + ")", "Purge Expired (" + expiredCnt + ")");
      } else {
        btn.style.display = "none";
      }
    }

    function renderCkQuickChips() {
      const box = $("ckQuickChips");
      if (!box) return;
      const curSt = $("ckStatusFilter") ? $("ckStatusFilter").value : "all";
      let cntAct = 0, cntExp = 0, cntDis = 0, cntExh = 0;
      for (let i = 0; i < clientKeysCache.length; i++) {
        const k = clientKeysCache[i];
        if (!k) continue;
        if (k.isExpired) cntExp++;
        if (!k.enabled) cntDis++;
        if (k.isQuotaExhausted) cntExh++;
        if (k.enabled && !k.isExpired && !k.isQuotaExhausted) cntAct++;
      }
      const defs = [
        { key: "all", zh: "全部", en: "All", cnt: clientKeysCache.length, dot: "" },
        { key: "active", zh: "可用", en: "Active", cnt: cntAct, dot: "var(--ok)" },
        { key: "expired", zh: "过期", en: "Expired", cnt: cntExp, dot: "var(--err)", cls: "is-err", hideZero: true },
        { key: "disabled", zh: "停用", en: "Off", cnt: cntDis, dot: "var(--fg-faint)", hideZero: true },
        { key: "exhausted", zh: "耗尽", en: "Full", cnt: cntExh, dot: "var(--warn)", cls: "is-warn", hideZero: true },
      ];
      box.innerHTML = defs
        .filter((d) => !d.hideZero || d.cnt > 0 || curSt === d.key)
        .map((d) =>
          '<button type="button" class="qchip' + (curSt === d.key ? ' active' : (d.cls && d.cnt > 0 ? ' ' + d.cls : '')) + '" data-click="clickCkQuickChip" data-arg="' + esc(d.key) + '">' +
            (d.dot ? '<span class="qchip-dot" style="background:' + d.dot + ';"></span>' : '') +
            '<span>' + esc(tr(d.zh, d.en)) + '</span><span class="qchip-cnt mono">' + d.cnt + '</span>' +
          '</button>'
        ).join("");
    }
    window.clickCkQuickChip = (key) => {
      if ($("ckStatusFilter")) {
        $("ckStatusFilter").value = key || "all";
        if (typeof syncSelectUi === "function") syncSelectUi($("ckStatusFilter"));
      }
      renderClientKeysTable({ resetScroll: true });
    };

    function getFilteredClientKeys() {
      const kw = ($("ckSearchInput") ? $("ckSearchInput").value : "").trim().toLowerCase();
      const grpFilter = $("ckGroupFilter") ? $("ckGroupFilter").value : "all";
      const stFilter = $("ckStatusFilter") ? $("ckStatusFilter").value : "all";
      const sortBy = $("ckSortFilter") ? $("ckSortFilter").value : "default";
      let list = clientKeysCache;
      if (kw || (grpFilter && grpFilter !== "all") || (stFilter && stFilter !== "all")) {
        list = clientKeysCache.filter((k) => {
          if (grpFilter === "__ungrouped__" && k.accountGroup) return false;
          if (grpFilter && grpFilter.startsWith("group:") && (k.accountGroup || "") !== grpFilter.slice(6)) return false;
          if (stFilter === "active" && (!k.enabled || k.isExpired || k.isQuotaExhausted)) return false;
          if (stFilter === "expired" && !k.isExpired) return false;
          if (stFilter === "disabled" && k.enabled) return false;
          if (stFilter === "exhausted" && !k.isQuotaExhausted) return false;
          if (kw) {
            const hay = ((k.name || "") + " " + (k.maskedToken || "") + " " + (k.accountGroup || "")).toLowerCase();
            if (!hay.includes(kw)) return false;
          }
          return true;
        });
      }
      if (sortBy && sortBy !== "default") {
        list = list.slice();
        list.sort((a, b) => {
          const sa = a.stats || {};
          const sb = b.stats || {};
          if (sortBy === "recent") {
            const ta = sa.lastUsedAt ? Date.parse(sa.lastUsedAt) || 0 : 0;
            const tb = sb.lastUsedAt ? Date.parse(sb.lastUsedAt) || 0 : 0;
            return tb - ta;
          }
          if (sortBy === "tokens") {
            const ta = Number(sa.inputTokens || 0) + Number(sa.outputTokens || 0);
            const tb = Number(sb.inputTokens || 0) + Number(sb.outputTokens || 0);
            return tb - ta;
          }
          if (sortBy === "requests") {
            return Number(sb.requests || 0) - Number(sa.requests || 0);
          }
          return 0;
        });
      }
      return list;
    }

    function syncCkSelectionUi(filteredList) {
      const filtered = Array.isArray(filteredList) ? filteredList : getFilteredClientKeys();
      const hasSel = selectedCkIds.size > 0;
      if ($("ckFilterBar")) $("ckFilterBar").classList.toggle("has-selection", hasSel);
      if ($("ckFilterRow")) $("ckFilterRow").style.display = hasSel ? "none" : "";
      if ($("ckBulkRow")) $("ckBulkRow").style.display = hasSel ? "" : "none";
      if ($("ckBulkCount")) {
        $("ckBulkCount").textContent = tr("已选 " + selectedCkIds.size + " 项", selectedCkIds.size + " selected");
      }
      if ($("ckSelectAllCb")) {
        $("ckSelectAllCb").checked = filtered.length > 0 && filtered.every((k) => selectedCkIds.has(k.id));
      }
    }

    function renderClientKeysTable(opts) {
      updateCkPurgeBtnState();
      renderCkQuickChips();
      const kw = ($("ckSearchInput") ? $("ckSearchInput").value : "").trim();
      const grpFilter = $("ckGroupFilter") ? $("ckGroupFilter").value : "all";
      const stFilter = $("ckStatusFilter") ? $("ckStatusFilter").value : "all";
      const sortBy = $("ckSortFilter") ? $("ckSortFilter").value : "default";
      const filterActive = kw.length > 0 || (grpFilter && grpFilter !== "all") || (stFilter && stFilter !== "all") || (sortBy && sortBy !== "default");
      const filtered = getFilteredClientKeys();

      if (selectedCkIds.size > 0) {
        const validCkIds = new Set(clientKeysCache.map((k) => k.id));
        for (const id of [...selectedCkIds]) {
          if (!validCkIds.has(id)) selectedCkIds.delete(id);
        }
      }
      syncCkSelectionUi(filtered);

      if ($("ckResetFiltersBtn")) $("ckResetFiltersBtn").style.display = filterActive ? "inline-flex" : "none";
      if ($("ckFilterSummary")) {
        $("ckFilterSummary").textContent = filterActive
          ? tr("筛选出 " + filtered.length + " / " + clientKeysCache.length + " 把密钥", "Showing " + filtered.length + " / " + clientKeysCache.length)
          : tr("共 " + clientKeysCache.length + " 把密钥", clientKeysCache.length + " keys");
      }

      const grpMap = new Map();
      if (Array.isArray(accountGroupsCache)) {
        for (let i = 0; i < accountGroupsCache.length; i++) {
          const g = accountGroupsCache[i];
          if (g && g.name) grpMap.set(g.name, g);
        }
      }

      const renderRow = (k) => {
        const grpInfo = k.accountGroup ? (grpMap.get(k.accountGroup) || null) : null;
        const grpDegraded = Boolean(k.accountGroup && (!grpInfo || grpInfo.defined === false || grpInfo.healthyAccounts === 0));
        const grpSuffix = grpInfo
          ? (grpInfo.defined === false
            ? tr(" · 已删", " · deleted")
            : grpInfo.healthyAccounts === 0
              ? tr(" · 无可用号", " · 0 healthy")
              : " (" + grpInfo.healthyAccounts + ")")
          : tr(" · 无账号", " · empty");
        const groupBadgeHtml = k.accountGroup
          ? '<div style="margin-top:4px;"><span class="pill ' + (grpDegraded ? 'pill-warn' : 'pill-blue') + '" title="' + esc(tr("严格分组隔离：仅调度该分组内账号，绝不跨组或回退全局池", "Strict pool isolation: only schedules accounts in this group")) + '">' + esc(tr("分组: ", "Group: ") + k.accountGroup + grpSuffix) + '</span></div>'
          : '<div style="margin-top:4px;font-size:11px;color:var(--fg-muted);">' + esc(tr("凭证池：全局凭证池", "Pool: Global")) + '</div>';
        const scopeHtml = (k.allowAllModels
          ? '<span class="pill pill-ok">' + esc(tr("跟随全局已启用模型 (不限)", "All enabled models")) + '</span>'
          : ('<div><span class="pill pill-warn">' + esc(tr("仅限指定 " + k.allowedModels.length + " 个模型", k.allowedModels.length + " models allowed")) + '</span>' +
             '<div class="mono" style="font-size:11px;color:var(--fg-muted);margin-top:3px;max-width:165px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(k.allowedModels.join(", ")) + '">' +
               esc(k.allowedModels.join(", ")) +
             '</div></div>')) + groupBadgeHtml;

        const st = k.stats || {};
        const reqLimitStr = k.maxRequests != null
          ? (tr('已用 ', 'Used ') + fmt(st.requests) + ' / ' + fmt(k.maxRequests) + tr(' 次', ' reqs'))
          : (tr('累计 ', 'Total ') + fmt(st.requests) + tr(' 次', ' reqs'));
        const expFmt = k.expiresAt ? fmtLocalDateTime(k.expiresAt) : "";
        const expStr = expFmt
          ? (k.isExpired ? (tr('已于 ', 'Expired ') + expFmt + tr(' 过期', '')) : (tr('至 ', 'Until ') + expFmt))
          : tr('永不过期', 'Never expires');

        const limitColor = (k.isExpired || k.isQuotaExhausted) ? 'var(--err)' : 'var(--fg)';
        const rateBadges = [];
        if (k.perIpMaxConcurrent != null) rateBadges.push(tr('单IP≤', 'IP≤') + k.perIpMaxConcurrent + tr('并发', ' conc'));
        if (k.maxConcurrent != null) rateBadges.push(tr('总并发≤', 'Total≤') + k.maxConcurrent);
        const rateSummaryHtml = rateBadges.length
          ? '<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:3px;">' + rateBadges.map((b) => '<span class="pill">' + esc(b) + '</span>').join('') + '</div>'
          : '<div style="font-size:11px;color:var(--fg-muted);">' + esc(tr('并发：不限', 'Concurrency: Unlimited')) + '</div>';
        const limitHtml = '<div style="color:' + limitColor + ';font-size:12px;">' +
          rateSummaryHtml +
          '<div class="mono">' + esc(reqLimitStr) + (k.isQuotaExhausted ? ' <span class="pill pill-err">' + esc(tr('次数耗尽', 'Exhausted')) + '</span>' : '') + '</div>' +
          '<div style="font-size:11px;color:' + (k.isExpired ? 'var(--err)' : 'var(--fg-muted)') + ';">' + esc(expStr) + '</div>' +
        '</div>';

        const ckIn = Number(st.inputTokens || 0);
        const ckOut = Number(st.outputTokens || 0);
        const ckTot = ckIn + ckOut;
        const ckTokTip = ckTot > 0
          ? tr("输入: ", "Input: ") + fmt(ckIn) + " · " + tr("输出: ", "Output: ") + fmt(ckOut) + " · " + tr("总计: ", "Total: ") + fmt(ckTot)
          : tr("累计 Token：0", "Total tokens: 0");
        const lastTime = st.lastUsedAt ? fmtLocalDateTime(st.lastUsedAt) : tr("尚未使用", "Never used");
        const isPicked = k.id === selectedCkConnectId;
        const rowCls = [(!k.enabled || k.isExpired || k.isQuotaExhausted) ? 'row-disabled' : '', isPicked ? 'row-picked' : ''].filter(Boolean).join(' ');
        const nameTags = (k.source === 'env' ? '<span class="pill" title="' + esc(tr('来自 .env 的 GATEWAY_TOKEN；在这里删除即永久撤销，重启不会再生成', 'From GATEWAY_TOKEN in .env; deleting it here revokes it permanently and it will not be re-created on restart')) + '">.env</span>' : '') +
          (isPicked ? '<span class="pill pill-ok">' + esc(tr('当前接入', 'Active')) + '</span>' : '');
        const ckChecked = selectedCkIds.has(k.id) ? 'checked' : '';
        return '<tr class="' + rowCls + '">' +
          '<td><input type="checkbox" ' + ckChecked + ' data-change="toggleCkSelect" data-arg="' + esc(k.id) + '" aria-label="' + esc(tr("选择子密钥 ", "Select ") + (k.name || k.id)) + '" /></td>' +
          '<td><label class="switch"><input type="checkbox" ' + (k.enabled ? 'checked' : '') + ' data-change="toggleCkEnabled" data-arg="' + esc(k.id) + '" /><span class="slider"></span></label></td>' +
          '<td><div class="ck-name-wrap"><span class="ck-name-text" title="' + esc(k.name) + '">' + esc(k.name) + '</span>' + (nameTags ? '<div class="ck-name-tags">' + nameTags + '</div>' : '') + '</div></td>' +
          '<td><span class="mono" style="cursor:pointer;text-decoration:underline dotted;text-underline-offset:3px;" title="' + esc(tr('点击在下方回显真实接入示例', 'Click to load real connect snippets below')) + '" data-click="selectCkForConnect" data-arg="' + esc(k.id) + '">' + esc(k.maskedToken) + '</span> <button class="btn-xs" style="margin-left:4px;" data-click="copyCkToken" data-pass="1" data-arg="' + esc(k.id) + '">' + esc(tr('复制', 'Copy')) + '</button></td>' +
          '<td>' + scopeHtml + '</td>' +
          '<td>' + limitHtml + '</td>' +
          '<td class="num-col mono" title="' + esc(ckTokTip) + '"><div class="cell-stack align-right">' +
            '<div class="tok-main"><span class="tok-in">' + fmtTokCompact(ckIn) + '</span><span class="tok-arrow">→</span><span class="tok-out">' + fmtTokCompact(ckOut) + '</span></div>' +
            '<div class="tok-sub-muted">' + esc(lastTime) + '</div>' +
          '</div></td>' +
          '<td class="ops-cell"><div class="ops-stack">' +
            '<button class="btn-xs" data-click="selectCkForConnect" data-arg="' + esc(k.id) + '">' + esc(tr('接入', 'Connect')) + '</button>' +
            '<button class="btn-xs" data-click="openEditCkModal" data-arg="' + esc(k.id) + '">' + esc(tr('编辑', 'Edit')) + '</button>' +
            (k.maxRequests != null && st.requests > 0 ? '<button class="btn-xs" data-click="resetCkUsedCount" data-arg="' + esc(k.id) + '">' + esc(tr('重置次数', 'Reset')) + '</button>' : '') +
            '<button class="btn-xs btn-danger" data-click="deleteCk" data-arg="' + esc(k.id) + '">' + esc(tr('删除', 'Delete')) + '</button>' +
          '</div></td>' +
        '</tr>';
      };

      const emptyHtml = '<tr><td colspan="8" style="text-align:center;color:var(--fg-muted);padding:24px;">' + esc(clientKeysCache.length ? tr("当前筛选条件下无匹配密钥", "No matching sub-keys") : tr("暂无网关密钥", "No sub-keys")) + '</td></tr>';
      ckVirtualizer.setData(filtered, renderRow, emptyHtml, opts);
    }

    window.toggleCkSelect = (id, checked) => {
      if (checked) selectedCkIds.add(id);
      else selectedCkIds.delete(id);
      syncCkSelectionUi();
    };
    if ($("ckSelectAllCb")) {
      $("ckSelectAllCb").onchange = (ev) => {
        const checked = ev.target.checked;
        getFilteredClientKeys().forEach((k) => { if (checked) selectedCkIds.add(k.id); else selectedCkIds.delete(k.id); });
        renderClientKeysTable();
      };
    }
    if ($("ckClearSelBtn")) {
      $("ckClearSelBtn").onclick = () => {
        selectedCkIds.clear();
        renderClientKeysTable();
      };
    }
    async function runCkBatchAction(action) {
      const ids = [...selectedCkIds];
      if (!ids.length) return;
      if (action === "delete" || action === "disable") {
        const envCount = clientKeysCache.filter((k) => selectedCkIds.has(k.id) && k.source === "env").length;
        const ok = await uiConfirm({
          title: action === "delete"
            ? tr("批量删除子密钥 (" + ids.length + " 把)", "Delete Selected Sub-Keys (" + ids.length + ")")
            : tr("批量停用子密钥 (" + ids.length + " 把)", "Disable Selected Sub-Keys (" + ids.length + ")"),
          desc: action === "delete"
            ? (envCount > 0
              ? tr("确定删除已选的 " + ids.length + " 把子密钥吗？（其中 " + envCount + " 把来自 .env，删除后将永久撤销、重启不再重建）", "Delete " + ids.length + " selected sub-key(s)? (" + envCount + " from .env will be permanently revoked and not re-created on restart)")
              : tr("确定批量删除已选的 " + ids.length + " 把网关子密钥吗？使用这些密钥的客户端将立即失去访问权限。", "Delete " + ids.length + " selected gateway sub-key(s)? Clients using them will lose access immediately."))
            : tr("确定批量停用已选的 " + ids.length + " 把网关子密钥吗？停用后可随时重新启用。", "Disable " + ids.length + " selected gateway sub-key(s)? You can re-enable them anytime."),
          okText: action === "delete" ? tr("确认删除", "Delete") : tr("确认停用", "Disable"),
          danger: action === "delete"
        });
        if (!ok) return;
      }
      const btns = [$("ckBatchEnableBtn"), $("ckBatchDisableBtn"), $("ckBatchDeleteBtn")].filter(Boolean);
      btns.forEach((b) => { b.disabled = true; });
      try {
        const res = await api("/v1/admin/client-keys/batch", {
          method: "POST",
          body: JSON.stringify({ action, ids })
        });
        const cnt = Number(res && res.affectedCount != null ? res.affectedCount : ids.length);
        selectedCkIds.clear();
        if (cnt === 0) notify(tr("所选密钥均已处于目标状态（无变更）。", "Selected sub-keys were already in the target state (no changes)."));
        else if (action === "enable") notify(tr("已批量启用 " + cnt + " 把子密钥。", "Enabled " + cnt + " sub-key(s)."));
        else if (action === "disable") notify(tr("已批量停用 " + cnt + " 把子密钥。", "Disabled " + cnt + " sub-key(s)."));
        else notify(tr("已批量删除 " + cnt + " 把子密钥。", "Deleted " + cnt + " sub-key(s)."));
        if (!applyClientKeysResponse(res)) await loadClientKeys();
      } catch (e) {
        notify(e.message, true);
      } finally {
        btns.forEach((b) => { b.disabled = false; });
      }
    }
    if ($("ckBatchEnableBtn")) $("ckBatchEnableBtn").onclick = () => void runCkBatchAction("enable");
    if ($("ckBatchDisableBtn")) $("ckBatchDisableBtn").onclick = () => void runCkBatchAction("disable");
    if ($("ckBatchDeleteBtn")) $("ckBatchDeleteBtn").onclick = () => void runCkBatchAction("delete");

    if ($("ckSearchInput")) $("ckSearchInput").oninput = debounceFn(() => renderClientKeysTable({ resetScroll: true }), 120);
    if ($("ckGroupFilter")) $("ckGroupFilter").onchange = () => {
      if (typeof syncSelectUi === "function") syncSelectUi($("ckGroupFilter"));
      renderClientKeysTable({ resetScroll: true });
    };
    if ($("ckStatusFilter")) $("ckStatusFilter").onchange = () => {
      if (typeof syncSelectUi === "function") syncSelectUi($("ckStatusFilter"));
      renderClientKeysTable({ resetScroll: true });
    };
    if ($("ckSortFilter")) $("ckSortFilter").onchange = () => {
      if (typeof syncSelectUi === "function") syncSelectUi($("ckSortFilter"));
      renderClientKeysTable({ resetScroll: true });
    };
    if ($("ckResetFiltersBtn")) {
      $("ckResetFiltersBtn").onclick = () => {
        if ($("ckSearchInput")) $("ckSearchInput").value = "";
        if ($("ckGroupFilter")) { $("ckGroupFilter").value = "all"; syncSelectUi($("ckGroupFilter")); }
        if ($("ckStatusFilter")) { $("ckStatusFilter").value = "all"; syncSelectUi($("ckStatusFilter")); }
        if ($("ckSortFilter")) { $("ckSortFilter").value = "default"; syncSelectUi($("ckSortFilter")); }
        renderClientKeysTable({ resetScroll: true });
      };
    }
    if ($("ckPurgeExpiredBtn")) {
      $("ckPurgeExpiredBtn").onclick = async () => {
        const expiredCnt = clientKeysCache.filter((k) => k && k.isExpired).length;
        if (expiredCnt <= 0) return;
        const ok = await uiConfirm({
          title: tr("一键清理已过期子密钥 (" + expiredCnt + " 把)", "Purge Expired Sub-Keys (" + expiredCnt + ")"),
          desc: tr("确定批量删除全部 " + expiredCnt + " 把已过期的网关子密钥吗？有效密钥与未过期密钥不受影响。", "Delete all " + expiredCnt + " expired gateway sub-keys in one batch? Active and unexpired keys will not be touched."),
          okText: tr("确认清理", "Purge Now"),
          danger: true
        });
        if (!ok) return;
        const btn = $("ckPurgeExpiredBtn");
        btn.disabled = true;
        try {
          const res = await api("/v1/admin/client-keys/purge-expired", { method: "POST", body: "{}" });
          const n = Number(res && res.purgedCount != null ? res.purgedCount : expiredCnt);
          notify(tr("已批量清理 " + n + " 把已过期子密钥。", "Purged " + n + " expired sub-key(s)."));
          if (!applyClientKeysResponse(res)) await loadClientKeys();
        } catch (e) {
          notify(e.message, true);
        } finally {
          updateCkPurgeBtnState();
        }
      };
    }

    function renderCkChecklist() {
      const kw = $("ckModelSearch").value.trim().toLowerCase();
      const list = modelsCatalogCache.filter((m) =>
        !kw || m.id.toLowerCase().includes(kw) || (m.displayName || "").toLowerCase().includes(kw)
      );
      $("ckPickedCountLabel").textContent = tr("已选 ", "Picked ") + ckPickedModels.size + " / " + modelsCatalogCache.length;

      $("ckModelsChecklist").innerHTML = list.length ? list.map((m) => {
        const isChecked = ckPickedModels.has(m.id);
        const checkedAttr = isChecked ? "checked" : "";
        return '<label class="ck-card ' + (isChecked ? 'picked' : '') + '">' +
          '<input type="checkbox" style="flex-shrink:0;" ' + checkedAttr + ' data-change="onCkModelTick" data-arg="' + esc(m.id) + '" />' +
          '<div class="ck-card-info">' +
            '<div class="ck-card-id mono" title="' + esc(m.id) + '">' + esc(m.id) + '</div>' +
            '<div class="ck-card-name" title="' + esc(m.displayName) + '">' + esc(m.displayName) + '</div>' +
          '</div>' +
        '</label>';
      }).join("") : '<div style="grid-column:1/-1;color:var(--fg-muted);padding:16px;text-align:center;font-size:12px;">' + esc(tr("无匹配模型", "No matching models")) + '</div>';
    }

    window.onCkModelTick = (id, checked) => {
      if (checked) ckPickedModels.add(id);
      else ckPickedModels.delete(id);
      renderCkChecklist();
    };

    $("ckScopeSelect").onchange = () => {
      const isCustom = $("ckScopeSelect").value === "custom";
      $("ckModelsPickerWrap").style.display = isCustom ? "block" : "none";
      if (isCustom) {
        renderCkChecklist();
        $("ckModelsPickerWrap").scrollIntoView({ block: "nearest" });
      }
    };
    $("ckModelSearch").oninput = renderCkChecklist;
    $("ckPickAllBtn").onclick = () => {
      modelsCatalogCache.forEach((m) => ckPickedModels.add(m.id));
      renderCkChecklist();
    };
    $("ckPickNoneBtn").onclick = () => {
      ckPickedModels.clear();
      renderCkChecklist();
    };

    function renderCkGroupWarn() {
      const box = $("ckGroupWarnBox");
      const sel = $("ckGroupSelect");
      if (!box || !sel) return;
      const gName = (sel.value || "").trim();
      if (!gName) {
        box.style.display = "none";
        box.innerHTML = "";
        return;
      }
      const gInfo = accountGroupsCache.find((g) => g.name === gName);
      if (gInfo && gInfo.defined === false) {
        box.style.display = "block";
        box.innerHTML = '<span class="tag tag-warn">' + esc(tr("⚠ 该分组已被删除，请求将直接返回 503，请切换或解绑分组", "⚠ Group deleted — requests will fail with 503; select another group or unbind")) + '</span>';
      } else if (!gInfo || (gInfo.enabledAccounts || 0) === 0) {
        box.style.display = "block";
        box.innerHTML = '<span class="tag tag-warn">' + esc(tr("⚠ 当前分组内暂无已启用账号，请求将立即返回 503", "⚠ No enabled accounts in this group — requests will fail with 503")) + '</span>';
      } else if ((gInfo.healthyAccounts || 0) === 0) {
        box.style.display = "block";
        box.innerHTML = '<span class="tag tag-warn">' + esc(tr("⚠ 当前分组内暂无健康可用账号（全冷却或耗尽）", "⚠ No healthy accounts currently available in this group")) + '</span>';
      } else {
        box.style.display = "none";
        box.innerHTML = "";
      }
    }
    if ($("ckGroupSelect")) {
      $("ckGroupSelect").onchange = renderCkGroupWarn;
    }

    $("openCreateCkModalBtn").onclick = async () => {
      if (modelsCatalogCache.length === 0) await loadModelsCatalog();
      editingCkId = null;
      $("ckModalTitle").textContent = tr("创建网关子密钥", "Create Client Sub-Key");
      $("ckNameInput").value = "";
      $("ckTokenInput").value = "";
      $("ckMaxConcInput").value = "";
      if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = "";
      $("ckExpiresInput").value = "";
      if ($("ckLegacyMaxReqRow")) $("ckLegacyMaxReqRow").style.display = "none";
      if ($("ckClearLegacyMaxReq")) $("ckClearLegacyMaxReq").checked = false;
      $("ckTokenFieldWrap").style.display = "block";
      $("ckScopeSelect").value = "all";
      syncSelectUi($("ckScopeSelect"));
      if ($("ckGroupSelect")) {
        syncGroupDropdowns("");
        renderCkGroupWarn();
      }
      ckPickedModels.clear();
      modelsCatalogCache.filter((m) => m.enabled).forEach((m) => ckPickedModels.add(m.id));
      $("ckModelsPickerWrap").style.display = "none";
      renderCkChecklist();
      ckActiveExpDays = 0;
      syncCkPresetHighlight();
      $("clientKeyModal").classList.add("open");
    };

    window.openEditCkModal = async (id) => {
      if (modelsCatalogCache.length === 0) await loadModelsCatalog();
      const found = clientKeysCache.find((k) => k.id === id);
      if (!found) return;
      editingCkId = id;
      $("ckModalTitle").textContent = tr("编辑子密钥配置 · ", "Edit Sub-Key · ") + found.name;
      $("ckNameInput").value = found.name;
      $("ckMaxConcInput").value = found.maxConcurrent != null ? String(found.maxConcurrent) : "";
      if ($("ckPerIpConcInput")) $("ckPerIpConcInput").value = found.perIpMaxConcurrent != null ? String(found.perIpMaxConcurrent) : "";
      $("ckExpiresInput").value = toLocalDatetimeInputVal(found.expiresAt);
      if ($("ckLegacyMaxReqRow")) {
        if (found.maxRequests != null) {
          $("ckLegacyMaxReqRow").style.display = "flex";
          if ($("ckLegacyMaxReqText")) {
            $("ckLegacyMaxReqText").textContent = tr(
              "旧版次数上限：已用 " + (found.stats?.requests || 0) + " / " + found.maxRequests + " 次",
              "Legacy cap: " + (found.stats?.requests || 0) + " / " + found.maxRequests + " reqs",
            );
          }
          if ($("ckClearLegacyMaxReq")) $("ckClearLegacyMaxReq").checked = false;
        } else {
          $("ckLegacyMaxReqRow").style.display = "none";
          if ($("ckClearLegacyMaxReq")) $("ckClearLegacyMaxReq").checked = false;
        }
      }
      $("ckTokenFieldWrap").style.display = "none";
      $("ckScopeSelect").value = found.allowAllModels ? "all" : "custom";
      syncSelectUi($("ckScopeSelect"));
      if ($("ckGroupSelect")) {
        syncGroupDropdowns(found.accountGroup || "");
        renderCkGroupWarn();
      }
      ckPickedModels.clear();
      // Preserve every existing allowedModel (including temporarily hidden conditional lanes like 'quick-opus55'
      // when TASK_LANE_ENABLED=false) so editing unrelated sub-key fields never silently strips allowlist entries.
      (found.allowedModels || []).forEach((m) => {
        if (m) ckPickedModels.add(m);
      });
      $("ckModelsPickerWrap").style.display = found.allowAllModels ? "none" : "block";
      renderCkChecklist();
      ckActiveExpDays = 0;
      syncCkPresetHighlight();
      $("clientKeyModal").classList.add("open");
    };

    window.closeCkModal = () => { $("clientKeyModal").classList.remove("open"); };

    $("saveCkModalBtn").onclick = async () => {
      const name = $("ckNameInput").value.trim() || tr("网关子密钥", "Sub-Key");
      const allowAllModels = $("ckScopeSelect").value === "all";
      const allowedModels = [...ckPickedModels];
      const accountGroup = $("ckGroupSelect") ? ($("ckGroupSelect").value.trim() || null) : null;
      const maxConcRaw = $("ckMaxConcInput").value.trim();
      const maxConcurrent = maxConcRaw ? Number(maxConcRaw) : null;
      const perIpConcRaw = $("ckPerIpConcInput") ? $("ckPerIpConcInput").value.trim() : "";
      const perIpMaxConcurrent = perIpConcRaw ? Number(perIpConcRaw) : null;
      const expRaw = $("ckExpiresInput").value.trim();
      const expiresAt = expRaw ? new Date(expRaw).toISOString() : null;

      if (!allowAllModels && allowedModels.length === 0) {
        return notify(tr("自定义模型白名单模式下，请至少勾选 1 个模型。", "Select at least one model under custom allowlist mode."), true);
      }
      $("saveCkModalBtn").disabled = true;
      try {
        if (editingCkId) {
          const clearLegacyCap = Boolean($("ckClearLegacyMaxReq") && $("ckClearLegacyMaxReq").checked);
          await api("/v1/admin/client-keys/" + editingCkId, {
            method: "PATCH",
            body: JSON.stringify({
              name,
              allowAllModels,
              allowedModels,
              accountGroup,
              maxConcurrent,
              perIpMaxConcurrent,
              expiresAt,
              ...(clearLegacyCap ? { maxRequests: null } : {}),
            })
          });
          notify(tr("已保存密钥 「" + name + "」 的权限与限流配置。", "Saved sub-key '" + name + "'."));
        } else {
          const customToken = $("ckTokenInput").value.trim();
          const created = await api("/v1/admin/client-keys", {
            method: "POST",
            body: JSON.stringify({
              name,
              customToken: customToken || undefined,
              allowAllModels,
              allowedModels,
              accountGroup,
              maxConcurrent,
              perIpMaxConcurrent,
              expiresAt
            })
          });
          notify(tr("已创建子密钥 「" + name + "」，已自动填入下方快捷接入示例。", "Created sub-key '" + name + "' and loaded it into Quick Connect below."));
          if (created && created.key && created.key.id && created.rawToken) {
            ckRevealedCache[created.key.id] = created.rawToken;
            selectedCkConnectId = created.key.id;
          }
          closeCkModal();
          if (!applyClientKeysResponse(created)) await loadClientKeys();
          return;
        }
        closeCkModal();
        await loadClientKeys();
      } catch (e) { notify(e.message, true); }
      finally { $("saveCkModalBtn").disabled = false; }
    };

    window.toggleCkEnabled = async (id, enabled) => {
      try {
        const res = await api("/v1/admin/client-keys/" + id, { method: "PATCH", body: JSON.stringify({ enabled }) });
        notify(enabled ? tr("已启用该网关子密钥。", "Gateway sub-key enabled.") : tr("已停用该网关子密钥。", "Gateway sub-key disabled."));
        if (!applyClientKeysResponse(res)) await loadClientKeys();
      } catch (e) { notify(e.message, true); await loadClientKeys(); }
    };

    window.deleteCk = async (id) => {
      const target = clientKeysCache.find((k) => k.id === id);
      const fromEnv = !!target && target.source === 'env';
      const ok = await uiConfirm({
        title: tr("删除网关子密钥", "Delete Gateway Sub-Key"),
        desc: fromEnv
          ? tr("该密钥来自 .env 的 GATEWAY_TOKEN。删除后立即失效，且重启不会再自动生成；如需彻底清理，也请从 .env 中移除该令牌。", "This key comes from GATEWAY_TOKEN in .env. Deleting it revokes it immediately and it will NOT be re-created on restart; also remove the token from .env to clean up.")
          : tr("确定删除这把网关子密钥吗？使用该密钥的外部客户端将立即无法访问。", "Delete this sub-key? Clients using it will lose access immediately."),
        okText: tr("确认删除", "Delete"),
        danger: true
      });
      if (!ok) return;
      try {
        const res = await api("/v1/admin/client-keys/" + id, { method: "DELETE" });
        notify(tr("已删除该网关子密钥。", "Gateway sub-key deleted."));
        if (!applyClientKeysResponse(res)) await loadClientKeys();
      } catch (e) { notify(e.message, true); }
    };
`;
