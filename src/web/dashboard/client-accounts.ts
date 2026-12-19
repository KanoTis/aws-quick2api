/**
 * Dashboard console data, authentication, and account operations fragment:
 * `loadConsoleData`, login/password/logout handlers, quota sync, per-account actions,
 * Add Credential wizard (OAuth / cURL / Batch), and Sync Cloud Agents modal.
 */
export const DASHBOARD_CLIENT_ACCOUNTS_SCRIPT = `    // ==================== CORE CONSOLE DATA & AUTH ====================
    async function loadConsoleData(querySuffix = "") {
      const syncBtns = Array.from(document.querySelectorAll("[data-sync-quota]"));
      if (!activeCredBatch) {
        syncBtns.forEach((b) => {
          b.disabled = true;
          b.textContent = querySuffix ? tr("同步中...", "Syncing...") : tr("加载中...", "Loading...");
        });
      }
      try {
        const data = await api(querySuffix ? ("/v1/quota" + querySuffix) : "/v1/usage");
        renderAll(data);
        await Promise.all([fetchLogs(), loadClientKeys(), loadOverview()]);
        if (modelsCatalogCache.length === 0) void loadModelsCatalog();
        return data;
      } catch (e) {
        if ($("appShell").style.display !== "none") notify(e.message, true);
        return null;
      } finally {
        if (activeCredBatch) {
          syncCredBatchHeaderUi();
        } else {
          syncBtns.forEach((b) => {
            b.disabled = false;
            if (b.id === "credSyncQuotaBtn") {
              b.textContent = getCredSyncBtnText();
            } else {
              b.textContent = tr("同步最新额度", "Sync Quotas");
            }
          });
        }
      }
    }

    $("loginForm").onsubmit = async (ev) => {
      ev.preventDefault();
      const pwd = $("loginPwdInput").value.trim();
      if (!pwd) return;
      if (isInitialSetupMode) {
        if (pwd.length < 8) {
          $("loginErrText").textContent = tr("管理员密码长度至少为 8 位。", "Admin password must be at least 8 characters.");
          return;
        }
        const pwd2 = ($("loginPwdConfirmInput") ? $("loginPwdConfirmInput").value.trim() : "");
        if (pwd !== pwd2) {
          $("loginErrText").textContent = tr("两次输入的密码不一致。", "Passwords do not match.");
          return;
        }
      }
      $("loginSubmitBtn").disabled = true;
      $("loginErrText").textContent = "";
      try {
        const endpoint = isInitialSetupMode ? "/v1/admin/setup" : "/v1/admin/login";
        const res = await fetch(basePath + endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Console-CSRF": "1", "X-Console-Lang": currentLang },
          body: JSON.stringify({ password: pwd })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((data.error && data.error.message) || tr("密码错误", "Invalid password"));
        if (data.token) {
          sessionBearer = data.token;
          sessionStorage.setItem("cgw_session_bearer", data.token);
        }
        $("loginPwdInput").value = "";
        if ($("loginPwdConfirmInput")) $("loginPwdConfirmInput").value = "";
        applyLoginGateMode(false);
        showConsole();
        void checkAppVersion(false);
        await loadConsoleData("");
      } catch (err) {
        $("loginErrText").textContent = err.message;
      } finally {
        $("loginSubmitBtn").disabled = false;
      }
    };

    $("changePwdBtn").onclick = async () => {
      const next = await uiPrompt({
        title: tr("修改管理员密码", "Change Admin Password"),
        desc: tr("请输入新的后台管理员密码（至少 8 位），保存后立即生效并持久化到服务器 .env。", "Enter a new admin password (min 8 characters)."),
        type: "password",
        placeholder: tr("输入新密码（至少 8 位）", "New password (min 8 chars)"),
        okText: tr("保存新密码", "Update Password")
      });
      if (!next) return;
      if (next.trim().length < 8) {
        notify(tr("新管理密码长度至少为 8 位。", "New admin password must be at least 8 characters."), true);
        return;
      }
      try {
        const res = await api("/v1/admin/password", {
          method: "POST",
          body: JSON.stringify({ newPassword: next })
        });
        if (res.token) {
          sessionBearer = res.token;
          sessionStorage.setItem("cgw_session_bearer", res.token);
        }
        notify(tr("后台管理员密码已修改并持久化保存。", "Admin password updated and saved."));
      } catch (e) { notify(e.message, true); }
    };

    $("logoutBtn").onclick = async () => {
      const logoutHeaders = { "X-Console-CSRF": "1" };
      if (sessionBearer) logoutHeaders["Authorization"] = "Bearer " + sessionBearer;
      await fetch(basePath + "/v1/admin/logout", { method: "POST", credentials: "same-origin", headers: logoutHeaders }).catch(() => {});
      sessionBearer = "";
      sessionStorage.removeItem("cgw_session_bearer");
      showLoginGate();
    };

    async function executeQuotaSync(opts = {}) {
      if (activeCredBatch) return;
      const explicitIds = Array.isArray(opts.explicitIds) ? opts.explicitIds : [];
      const includeDisabled = Boolean(opts.includeDisabled);
      const strictEnabledOnly = Boolean(opts.strictEnabledOnly);
      const skipConfirm = Boolean(opts.skipConfirm);
      const silentToast = Boolean(opts.silentToast);
      let rawTargetIds;
      if (explicitIds.length > 0) {
        rawTargetIds = explicitIds;
      } else if (includeDisabled) {
        rawTargetIds = poolSlotsCache.map((s) => s.slotId);
      } else if (strictEnabledOnly) {
        rawTargetIds = poolSlotsCache.filter((s) => s.enabled).map((s) => s.slotId);
      } else {
        rawTargetIds = poolSlotsCache
          .filter((s) =>
            s.enabled ||
            ((s.autoDisabledKind === "quota" || s.autoDisabledKind === "auth") &&
              !s.authPermanentlyRevoked &&
              s.authFailureCategory !== "account_suspended")
          )
          .map((s) => s.slotId);
      }
      const targetIds = sortTargetIdsByVisualOrder(rawTargetIds);
      if (!targetIds.length) {
        if (!silentToast) {
          notify(tr("当前没有符合条件的已启用账号；如需同步停用账号，请点右侧箭头选择「刷新全部账号含停用」。", "No enabled accounts to sync. Use the dropdown arrow to sync all including disabled."), true);
        }
        return;
      }
      if (!skipConfirm) {
        const scopeDesc = opts.scopeDesc || (
          includeDisabled
            ? tr("全部 " + targetIds.length + " 个账号（含停用）", "all " + targetIds.length + " account(s) (incl. disabled)")
            : strictEnabledOnly
              ? tr("已启用的 " + targetIds.length + " 个账号", targetIds.length + " enabled account(s)")
              : tr("已启用及待恢复的 " + targetIds.length + " 个账号", targetIds.length + " enabled/recoverable account(s)")
        );
        const ok = await uiConfirm({
          title: tr("确认同步最新额度 (" + targetIds.length + " 项)", "Confirm Quota Sync (" + targetIds.length + ")"),
          desc: tr("确认按 5 个一批依次向 AWS 上游同步" + scopeDesc + "的实时额度与云端会话吗？（每批完成后实时刷新列表，中途可随时点停止）", "Progressively sync live quotas and cloud sessions from AWS in batches of 5 for " + scopeDesc + "? Rows update live per batch and can be stopped anytime."),
          okText: tr("开始同步", "Sync Now"),
        });
        if (!ok || activeCredBatch) return;
      }

      activeCredBatch = { kind: "quota", total: targetIds.length, done: 0, cancelled: false, abortController: new AbortController() };
      targetIds.forEach((id) => queuedSyncIds.add(id));
      syncCredBatchHeaderUi();
      setCredPanelLoading();
      renderCredTable();

      let totalOk = 0;
      let totalFailed = 0;
      let firstErr = "";
      let hardAbortErr = "";
      let wasCancelled = false;
      let doneCount = 0;

      try {
        for (let offset = 0; offset < targetIds.length; offset += CRED_BATCH_SIZE) {
          if (!activeCredBatch || activeCredBatch.cancelled) break;
          const chunk = targetIds.slice(offset, offset + CRED_BATCH_SIZE);
          chunk.forEach((id) => {
            queuedSyncIds.delete(id);
            busySyncIds.add(id);
          });
          syncCredBatchHeaderUi();
          setCredPanelLoading();
          renderCredTable();

          try {
            const data = await api("/v1/quota?force=1&slotIds=" + encodeURIComponent(chunk.join(",")), {
              signal: activeCredBatch && activeCredBatch.abortController ? activeCredBatch.abortController.signal : undefined,
            });
            const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
            const okInChunk = accounts.filter((a) => a.status === "ok").length;
            const failedInChunk = accounts.filter((a) => a.status !== "ok");
            totalOk += okInChunk;
            totalFailed += failedInChunk.length;
            if (!firstErr && failedInChunk.length > 0) {
              firstErr = String(failedInChunk[0].error || tr("未知错误", "Unknown error")).slice(0, 120);
            }
            chunk.forEach((id) => busySyncIds.delete(id));
            markSlotsJustDone(chunk);
            if (activeCredBatch) activeCredBatch.done += chunk.length;
            if (data) renderAll(data);
            syncCredBatchHeaderUi();
            setCredPanelLoading();
          } catch (chunkErr) {
            chunk.forEach((id) => busySyncIds.delete(id));
            if ((chunkErr && chunkErr.name === "AbortError") || (activeCredBatch && activeCredBatch.cancelled)) break;
            hardAbortErr = chunkErr && chunkErr.message ? chunkErr.message : String(chunkErr);
            break;
          }
        }
      } finally {
        wasCancelled = Boolean(activeCredBatch && activeCredBatch.cancelled);
        doneCount = activeCredBatch ? activeCredBatch.done : 0;
        busySyncIds.clear();
        queuedSyncIds.clear();
        activeCredBatch = null;
        syncCredBatchHeaderUi();
        setCredPanelLoading();
        renderCredTable();
      }

      void Promise.all([fetchLogs(), loadClientKeys(), loadOverview()]);
      if (modelsCatalogCache.length === 0) void loadModelsCatalog();

      if (hardAbortErr) {
        notify(hardAbortErr, true);
        return;
      }
      if (silentToast) return;

      if (wasCancelled) {
        notify(
          tr(
            "已停止后续同步：已完成 " + doneCount + " / " + targetIds.length + " 个账号（成功 " + totalOk + (totalFailed > 0 ? "，失败 " + totalFailed : "") + "）。",
            "Sync stopped: " + doneCount + " / " + targetIds.length + " completed (" + totalOk + " ok" + (totalFailed > 0 ? ", " + totalFailed + " failed" : "") + ")."
          )
        );
      } else if (totalFailed === 0) {
        notify(tr("同步成功：共 " + totalOk + " 个账号已更新最新额度与云端会话。", "Synced " + totalOk + " account(s) successfully."));
      } else {
        notify(
          tr(
            "同步完成：成功 " + totalOk + " 个，失败 " + totalFailed + " 个（" + (firstErr || tr("未知错误", "Unknown error")) + "）",
            "Sync finished: " + totalOk + " ok, " + totalFailed + " failed (" + (firstErr || "Unknown error") + ")"
          ),
          true
        );
      }
    }

    document.querySelectorAll("[data-sync-quota]").forEach((b) => {
      b.onclick = async () => {
        const isCredBtn = b.id === "credSyncQuotaBtn";
        const selIds = isCredBtn ? [...selectedCredIds] : [];
        const filterActive = isCredBtn && selIds.length === 0 && isCredFilterActive();
        const filteredIds = filterActive ? getFilteredCreds().map((s) => s.slotId) : [];
        if (filterActive && filteredIds.length === 0) {
          notify(tr("当前筛选结果为空，没有可同步的凭证。", "No matching credentials to sync."), true);
          return;
        }
        const explicitIds = selIds.length > 0 ? selIds : (filterActive ? filteredIds : []);
        const scopeDesc = selIds.length > 0
          ? tr("已勾选的 " + selIds.length + " 个账号", selIds.length + " selected account(s)")
          : (filterActive
            ? tr("当前筛选出的 " + filteredIds.length + " 个账号", filteredIds.length + " filtered account(s)")
            : "");
        await executeQuotaSync({ explicitIds, includeDisabled: false, scopeDesc });
      };
    });
    if ($("credSyncEnabledOnlyBtn")) {
      $("credSyncEnabledOnlyBtn").onclick = () => {
        closeCredSyncMenu();
        void executeQuotaSync({ includeDisabled: false, strictEnabledOnly: true });
      };
    }
    if ($("credSyncAllIncludeDisabledBtn")) {
      $("credSyncAllIncludeDisabledBtn").onclick = () => {
        closeCredSyncMenu();
        void executeQuotaSync({ includeDisabled: true });
      };
    }

    window.toggleKey = async (slotId, enabled) => {
      try {
        await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ enabled }) });
        notify(enabled ? tr("已启用该凭证。", "Credential enabled.") : tr("已停用该凭证。", "Credential disabled."));
        await loadConsoleData(enabled ? ("?force=1&slotIds=" + encodeURIComponent(slotId)) : "");
      } catch (e) { notify(e.message, true); await loadConsoleData(""); }
    };

    window.editGroup = async (slotId, cur) => {
      const next = await openAssignGroupPicker({
        title: tr("设置账号分组", "Assign Account Group"),
        desc: tr("选择目标分组、移回未分组全局池，或直接新建分组。", "Choose a target group, move back to the global pool, or create a new group."),
        currentGroup: cur || "",
        okText: tr("保存分组", "Save"),
      });
      if (next === null) return;
      try {
        const targetGroup = next.trim() || null;
        const r = await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ group: targetGroup }) });
        if (Array.isArray(r.groups)) { accountGroupsCache = r.groups; syncGroupDropdowns(); }
        notify(targetGroup ? tr("已归入分组「" + targetGroup + "」。", "Assigned to group '" + targetGroup + "'.") : tr("已移回未分组。", "Removed from group."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    window.editLabel = async (slotId, cur) => {
      const next = await uiPrompt({
        title: tr("修改凭证备注", "Edit Credential Label"),
        desc: tr("为该账号设置易于区分的备注名称（留空则清除自定义备注）。", "Set a custom label for this account (leave blank to clear)."),
        value: cur || "",
        placeholder: tr("例如：主力 Pro 1号", "e.g. Primary Pro #1"),
        okText: tr("保存备注", "Save")
      });
      if (next === null) return;
      try {
        await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ label: next }) });
        notify(tr("凭证备注已更新。", "Credential label updated."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    window.syncOneQuota = async (slotId) => {
      if (!slotId || busySyncIds.has(slotId)) return;
      if (activeCredBatch) {
        notify(tr("当前正在执行批量任务，请等待完成或先点击停止。", "A batch task is running; wait or click Stop first."), true);
        return;
      }
      busySyncIds.add(slotId);
      setCredPanelLoading();
      renderCredTable();
      try {
        const data = await loadConsoleData("?force=1&slotIds=" + encodeURIComponent(slotId));
        if (!data) return;
        const report = Array.isArray(data.accounts) ? data.accounts[0] : undefined;
        if (report && report.status === "ok") {
          const slotList = Array.isArray(data.keyPool)
            ? data.keyPool
            : data.keyPool && Array.isArray(data.keyPool.slots)
              ? data.keyPool.slots
              : poolSlotsCache;
          const slot = slotList.find((s) => s.slotId === slotId);
          const q = slot && slot.quota ? slot.quota : null;
          const mPct = q && q.premiumApiPool && q.premiumApiPool.usedPercent != null
            ? Number(q.premiumApiPool.usedPercent).toFixed(1) + "%"
            : null;
          const sPct = q && q.sessionPool && q.sessionPool.usedPercent != null
            ? Math.round(Number(q.sessionPool.usedPercent)) + "%"
            : null;
          const summary = [
            mPct ? tr("月度已用 " + mPct, "Monthly " + mPct) : null,
            sPct ? tr("短时 " + sPct, "5h " + sPct) : null
          ].filter(Boolean).join(" · ");
          notify(summary ? tr("已刷新额度：", "Quota refreshed: ") + summary : tr("已刷新该账号额度。", "Account quota refreshed."));
        } else {
          const reason = String((report && report.error) || tr("未知错误", "Unknown error")).slice(0, 120);
          notify(tr("刷新该账号额度失败：", "Failed to refresh account quota: ") + reason, true);
        }
      } catch (e) {
        notify(e.message, true);
      } finally {
        busySyncIds.delete(slotId);
        setCredPanelLoading();
        renderCredTable();
      }
    };

    window.recheckKey = async (slotId) => {
      try {
        const r = await api("/v1/admin/keys/" + slotId + "/recheck", { method: "POST", body: "{}" });
        notify(r.recovered ? tr("重新检测通过，已恢复调度。", "Recheck passed; scheduling resumed.") : (tr("重新检测后仍不可用：", "Still unavailable: ") + ((r.slot && r.slot.autoDisabledReason) || tr("请查看状态说明", "Check status"))), !r.recovered);
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    window.clearKeyCd = async (slotId) => {
      try {
        await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ clearCooldown: true }) });
        notify(tr("已解除该凭证的冷却限制。", "Credential cooldown cleared."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    window.editProxy = async (slotId, curMasked) => {
      const val = await uiPrompt({
        title: tr("设置独立出口代理", "Configure Per-Credential Proxy"),
        desc: tr("仅对该凭证生效（支持 http://、https://、socks5:// 以及 ip:port / ip:port:user:pass / user:pass@ip:port 简写），留空确定则清除代理恢复直连。", "Applies only to this credential (supports http/https/socks5 and host:port:user:pass shorthand). Leave empty to clear."),
        value: curMasked && !curMasked.includes("***") ? curMasked : "",
        placeholder: "socks5://user:pass@1.2.3.4:1080 或 1.2.3.4:8080:user:pass",
        okText: tr("保存代理", "Save Proxy")
      });
      if (val === null) return;
      try {
        await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ proxyUrl: val.trim() }) });
        notify(val.trim() ? tr("已更新凭证专属代理。", "Credential proxy updated.") : tr("已清除凭证代理，恢复直连/全局代理。", "Credential proxy cleared."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    window.editChatAgent = async (slotId, curAgentId) => {
      let activeBoundId = curAgentId || "";
      const overlay = document.createElement("div");
      overlay.className = "modal-mask open";
      const card = document.createElement("div");
      card.className = "modal-card";
      card.style.maxWidth = "520px";
      card.innerHTML =
        '<div class="panel-hdr">' +
          '<div>' +
            '<h2>' + esc(tr("自定义 Agent 管理", "Custom Agent Manager")) + '</h2>' +
            '<p>' + esc(tr("点击任意卡片即可立即切换并绑定该账号使用的 AWS Quick Agent。", "Click any agent card to switch immediately for this credential.")) + '</p>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
            '<button type="button" class="btn-xs" id="agRefreshBtn">' + esc(tr("刷新", "Refresh")) + '</button>' +
            '<button type="button" class="btn-ghost" id="agCloseBtn" aria-label="Close" style="width:28px;height:28px;padding:0;">✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div id="agListBox" class="ag-list">' +
            '<div style="color:var(--fg-muted);padding:16px;text-align:center;">' + esc(tr("正在从 AWS Quick 拉取该账号的 Agent 列表…", "Loading agents from AWS Quick...")) + '</div>' +
          '</div>' +
          '<details class="ag-adv">' +
            '<summary>' + esc(tr("高级：手动输入或清空 Agent ID", "Advanced: Enter or clear Agent ID manually")) + '</summary>' +
            '<div style="display:flex;gap:8px;align-items:center;margin-top:10px;">' +
              '<input id="agManualInput" type="text" class="mono" style="flex:1;" placeholder="' + esc(tr("输入自定义 Agent ID，留空点保存即恢复默认", "Custom Agent ID (leave empty for default)")) + '" value="' + esc(activeBoundId) + '" />' +
              '<button type="button" id="agSaveBtn">' + esc(tr("保存", "Save")) + '</button>' +
            '</div>' +
          '</details>' +
        '</div>' +
        '<div class="modal-foot">' +
          '<button type="button" id="agCancelBtn">' + esc(tr("关闭", "Close")) + '</button>' +
          '<button type="button" class="btn-solid" id="agEnsureBtn">' + esc(tr("自动查找 / 创建编程 Agent", "Auto-Find / Create Coding Agent")) + '</button>' +
        '</div>';
      overlay.appendChild(card);
      document.body.appendChild(overlay);

      const onKeyDown = (ev) => { if (ev.key === "Escape") close(); };
      const close = () => {
        document.removeEventListener("keydown", onKeyDown);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      };
      document.addEventListener("keydown", onKeyDown);
      overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
      card.querySelector("#agCloseBtn").addEventListener("click", close);
      card.querySelector("#agCancelBtn").addEventListener("click", close);

      const listBox = card.querySelector("#agListBox");
      const manualInput = card.querySelector("#agManualInput");
      const ensureBtn = card.querySelector("#agEnsureBtn");
      const refreshBtn = card.querySelector("#agRefreshBtn");
      const saveBtn = card.querySelector("#agSaveBtn");
      let busy = false;

      const bindId = async (agentId, displayName) => {
        if (busy) return;
        busy = true;
        try {
          await api("/v1/admin/keys/" + slotId, { method: "PATCH", body: JSON.stringify({ chatAgentId: agentId }) });
          activeBoundId = agentId;
          manualInput.value = agentId;
          notify(
            agentId
              ? tr("已切换为 ", "Switched to ") + (displayName || agentId)
              : tr("已恢复使用官方默认 Quick Agent。", "Restored official default Quick Agent.")
          );
          close();
          await loadConsoleData("");
        } catch (e) {
          notify(e.message, true);
        } finally {
          busy = false;
        }
      };

      const normAgentShortId = (v) => {
        const s = String(v || "").trim();
        const i = s.lastIndexOf("/");
        return i >= 0 && i < s.length - 1 ? s.slice(i + 1) : s;
      };

      const renderAgents = (agents, boundId) => {
        if (!Array.isArray(agents) || agents.length === 0) {
          listBox.innerHTML = '<div style="color:var(--fg-muted);padding:16px;text-align:center;">' + esc(tr("未查询到自定义 Agent，可点击右下角按钮一键自动创建。", "No agents found. Click Auto-Find / Create below.")) + '</div>';
          return;
        }
        const effectiveBoundShort = normAgentShortId(boundId || window.__globalChatAgentId || "");
        const usingGlobalFallback = !normAgentShortId(boundId) && Boolean(effectiveBoundShort);
        listBox.innerHTML = "";
        agents.forEach((a) => {
          const isSystem = Boolean(a.isSystem);
          const aShort = normAgentShortId(a.shortId || a.agentId);
          const isBound = isSystem
            ? !effectiveBoundShort
            : Boolean(effectiveBoundShort && aShort === effectiveBoundShort);
          const btn = document.createElement("div");
          btn.setAttribute("role", "button");
          btn.tabIndex = isBound ? -1 : 0;
          btn.className = "ag-item" + (isBound ? " active" : "");
          const badgeHtml = isBound
            ? '<span class="ag-pill ok">● ' + esc(usingGlobalFallback ? tr("全局生效", "Global Active") : tr("当前使用", "Active")) + '</span>'
            : '<span class="ag-pill">' + esc(isSystem ? tr("切换默认", "Use Default") : tr("点击选用", "Select")) + '</span>';
          const isLegacyBridgeName = !isSystem && /^quick2api\\b/i.test(String(a.name || "").trim());
          const tagHtml = isSystem
            ? '<span class="ag-pill">' + esc(tr("官方默认", "SYSTEM")) + '</span>'
            : '<span class="ag-pill">' + esc(tr("自定义", "Custom")) + '</span>' +
              (isLegacyBridgeName ? '<span class="ag-pill" style="color:var(--warn);">' + esc(tr("旧版名称 · 建议同步", "Legacy Name")) + '</span>' : '');
          btn.innerHTML =
            '<div style="min-width:0;flex:1;">' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                '<span style="font-weight:600;color:var(--fg);">' + esc(a.name || a.shortId) + '</span>' +
                tagHtml +
              '</div>' +
              '<div class="mono" style="font-size:11px;color:var(--fg-faint);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(a.shortId || a.agentId) + '</div>' +
              (a.description ? '<div style="font-size:12px;color:var(--fg-muted);margin-top:4px;line-height:1.45;">' + esc(a.description) + '</div>' : '') +
            '</div>' +
            '<div style="flex-shrink:0;display:flex;align-items:center;gap:6px;padding-top:2px;">' +
              (!isSystem ? '<button type="button" class="btn-xs ag-edit-prompt-btn">' + esc(tr("编辑提示词", "Edit Prompt")) + '</button>' : '') +
              badgeHtml +
            '</div>';
          if (!isSystem) {
            const editBtn = btn.querySelector(".ag-edit-prompt-btn");
            if (editBtn) {
              editBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openPromptEditor(a);
              });
            }
          }
          if (!isBound) {
            const pick = () => bindId(isSystem ? "" : (a.shortId || a.agentId), a.name || a.shortId);
            btn.addEventListener("click", pick);
            btn.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } });
          }
          listBox.appendChild(btn);
        });
      };

      const openPromptEditor = (agent) => {
        const curPrompt = agent.systemPrompt || "";
        const curName = agent.name || "";
        const curDesc = agent.description || "";
        listBox.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.style.cssText = "display:flex;flex-direction:column;gap:10px;";
        wrap.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
            '<div style="font-weight:600;font-size:13px;">' + esc(tr("编辑 Agent 配置：", "Edit Agent: ") + (agent.name || agent.shortId)) + '</div>' +
            '<button type="button" class="btn-xs" id="agApplyTplBtn">' + esc(tr("套用全局模板", "Use Global Template")) + '</button>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr;gap:8px;">' +
            '<div><label class="field-lbl" style="margin-bottom:3px;">' + esc(tr("智能体名称", "Agent Name")) + '</label>' +
            '<input id="agNameInput" type="text" maxlength="120" style="width:100%;" value="' + esc(curName) + '" /></div>' +
            '<div><label class="field-lbl" style="margin-bottom:3px;">' + esc(tr("智能体描述", "Agent Description")) + '</label>' +
            '<input id="agDescInput" type="text" maxlength="500" style="width:100%;" value="' + esc(curDesc) + '" /></div>' +
            '<div><label class="field-lbl" style="margin-bottom:3px;">' + esc(tr("系统指令", "System Instructions")) + '</label>' +
            '<textarea id="agPromptTextarea" rows="5" style="width:100%;resize:vertical;line-height:1.5;">' + esc(curPrompt) + '</textarea></div>' +
          '</div>' +
          '<div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;">' +
            '<button type="button" id="agPromptBackBtn">' + esc(tr("返回列表", "Back")) + '</button>' +
            '<button type="button" class="btn-solid" id="agPromptPublishBtn">' + esc(tr("保存并热发布到 AWS Quick", "Save & Publish")) + '</button>' +
          '</div>';
        listBox.appendChild(wrap);
        const nameInp = wrap.querySelector("#agNameInput");
        const descInp = wrap.querySelector("#agDescInput");
        const ta = wrap.querySelector("#agPromptTextarea");
        wrap.querySelector("#agApplyTplBtn").addEventListener("click", () => {
          ta.value = window.__activeCustomAgentPrompt || window.__defaultCustomAgentPrompt || "";
        });
        wrap.querySelector("#agPromptBackBtn").addEventListener("click", () => fetchAgents());
        const pubBtn = wrap.querySelector("#agPromptPublishBtn");
        pubBtn.addEventListener("click", async () => {
          if (busy) return;
          busy = true;
          pubBtn.disabled = true;
          pubBtn.textContent = tr("发布中…", "Publishing...");
          try {
            const res = await api("/v1/admin/keys/" + slotId + "/agents/update", {
              method: "POST",
              body: JSON.stringify({
                agentId: agent.shortId || agent.agentId,
                name: nameInp.value.trim() || undefined,
                description: descInp.value.trim(),
                instructions: ta.value.trim()
              })
            });
            notify(tr("已热更新并发布该自定义 Agent，该账号热会话已同步刷新。", "Custom agent updated & published; warm sessions refreshed."));
            busy = false;
            renderAgents(res.agents || [], activeBoundId);
            await loadConsoleData("");
          } catch (e) {
            notify(e.message, true);
            pubBtn.disabled = false;
            pubBtn.textContent = tr("保存并热发布到 AWS Quick", "Save & Publish");
            busy = false;
          }
        });
      };

      const fetchAgents = async () => {
        refreshBtn.disabled = true;
        listBox.innerHTML = '<div style="color:var(--fg-muted);padding:16px;text-align:center;">' + esc(tr("正在拉取账号 Agent 列表…", "Loading agents...")) + '</div>';
        try {
          const data = await api("/v1/admin/keys/" + slotId + "/agents");
          activeBoundId = data.boundAgentId !== undefined ? data.boundAgentId : activeBoundId;
          manualInput.value = activeBoundId;
          renderAgents(data.agents || [], activeBoundId);
        } catch (e) {
          listBox.innerHTML = '<div style="color:var(--err);padding:14px;text-align:center;">' + esc(tr("拉取失败：", "Load failed: ") + (e.message || e)) + '</div>';
        } finally {
          refreshBtn.disabled = false;
        }
      };

      refreshBtn.addEventListener("click", fetchAgents);
      ensureBtn.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        ensureBtn.disabled = true;
        const origText = ensureBtn.textContent;
        ensureBtn.textContent = tr("处理中…", "Working...");
        try {
          const data = await api("/v1/admin/keys/" + slotId + "/agents/ensure", {
            method: "POST",
            body: JSON.stringify({ upgrade: true })
          });
          const actMsg = data.action === "upgraded"
            ? tr("已升级并绑定标准 Coding Assistant: ", "Upgraded & bound Coding Assistant: ")
            : data.action === "created"
              ? tr("已新建并绑定 Coding Assistant: ", "Created & bound Coding Assistant: ")
              : tr("已校验绑定最新 Coding Assistant: ", "Verified Coding Assistant: ");
          notify(actMsg + data.chatAgentId);
          close();
          await loadConsoleData("");
        } catch (e) {
          notify(e.message, true);
          ensureBtn.disabled = false;
          ensureBtn.textContent = origText;
          busy = false;
        }
      });
      saveBtn.addEventListener("click", () => bindId(manualInput.value.trim(), ""));
      manualInput.addEventListener("keydown", (ev) => { if (ev.key === "Enter") bindId(manualInput.value.trim(), ""); });
      await fetchAgents();
    };

    window.deleteKey = async (slotId) => {
      const ok = await uiConfirm({
        title: tr("移除 AWS Quick 凭证", "Remove Credential"),
        desc: tr("确认从网关移除该 AWS Quick 凭证吗？移除后可随时重新授权或导入。", "Remove this AWS Quick credential from the pool?"),
        okText: tr("确认移除", "Remove"),
        danger: true
      });
      if (!ok) return;
      try {
        await api("/v1/admin/keys/" + slotId, { method: "DELETE" });
        notify(tr("已移除该凭证。", "Credential removed."));
        await loadConsoleData("");
      } catch (e) { notify(e.message, true); }
    };

    let activeAddMode = "oauth";
    function switchAddMode(mode) {
      activeAddMode = mode === "curl" || mode === "batch" ? mode : "oauth";
      const isOAuth = activeAddMode === "oauth";
      const isCurl = activeAddMode === "curl";
      const isBatch = activeAddMode === "batch";
      if ($("addPaneOAuth")) $("addPaneOAuth").style.display = isOAuth ? "flex" : "none";
      if ($("addPaneCurl")) $("addPaneCurl").style.display = isCurl ? "flex" : "none";
      if ($("addPaneBatch")) $("addPaneBatch").style.display = isBatch ? "flex" : "none";
      if ($("addMoreOptionsWrap")) $("addMoreOptionsWrap").style.display = isBatch ? "none" : "flex";
      if ($("addMoreOptionsSummary")) {
        $("addMoreOptionsSummary").textContent = isOAuth
          ? tr("更多选项（分组 / 独立代理 / 初始状态 / 企业工作区）", "More options (Group / Proxy / Status / Enterprise)")
          : tr("更多选项（分组 / 独立代理 / 初始状态）", "More options (Group / Proxy / Status)");
      }
      if ($("oauthAccountTypeRow")) $("oauthAccountTypeRow").style.display = isOAuth ? "block" : "none";
      if ($("oauthEnterpriseFields")) {
        const isEnt = isOAuth && $("oauthAccountTypeSelect") && $("oauthAccountTypeSelect").value === "enterprise";
        $("oauthEnterpriseFields").style.display = isEnt ? "flex" : "none";
      }
      if ($("confirmAddKeyBtn")) {
        $("confirmAddKeyBtn").style.display = isOAuth ? "none" : "inline-flex";
        $("confirmAddKeyBtn").textContent = isBatch
          ? tr("确认导入并同步额度", "Import JSON & Sync")
          : tr("确认导入并同步额度", "Import & Sync");
      }
      if ($("addTabOAuth")) $("addTabOAuth").className = "seg-tab" + (isOAuth ? " active" : "");
      if ($("addTabCurl")) $("addTabCurl").className = "seg-tab" + (isCurl ? " active" : "");
      if ($("addTabBatch")) $("addTabBatch").className = "seg-tab" + (isBatch ? " active" : "");
    }
    if ($("oauthAccountTypeSelect")) {
      $("oauthAccountTypeSelect").onchange = () => {
        const isEnt = $("oauthAccountTypeSelect").value === "enterprise";
        if ($("oauthEnterpriseFields")) $("oauthEnterpriseFields").style.display = isEnt ? "flex" : "none";
      };
    }
    if ($("addTabOAuth")) $("addTabOAuth").onclick = () => { lsSet("aq_add_modal_mode", "oauth"); switchAddMode("oauth"); void refreshOAuthDiscoveryUrl(); };
    if ($("addTabCurl")) $("addTabCurl").onclick = () => { lsSet("aq_add_modal_mode", "curl"); switchAddMode("curl"); if ($("modalKeysInput")) $("modalKeysInput").focus(); };
    if ($("addTabBatch")) $("addTabBatch").onclick = () => { lsSet("aq_add_modal_mode", "batch"); switchAddMode("batch"); if ($("modalBatchJsonInput")) $("modalBatchJsonInput").focus(); };
    let currentDiscoveryUrl = "";
    let currentOAuthAuthUrl = "";
    function setOAuthWizardStep(step, summaryHint) {
      const isStep2 = step === 2;
      if ($("oauthStep1Card")) $("oauthStep1Card").style.display = isStep2 ? "none" : "flex";
      if ($("oauthStep2Wrap")) $("oauthStep2Wrap").style.display = isStep2 ? "flex" : "none";
      if ($("oauthStepPill1")) $("oauthStepPill1").className = "oauth-step-pill " + (isStep2 ? "done" : "active");
      if ($("oauthStepNum1")) $("oauthStepNum1").textContent = isStep2 ? "✓" : "1";
      if ($("oauthStepLine")) $("oauthStepLine").className = "oauth-step-line" + (isStep2 ? " done" : "");
      if ($("oauthStepPill2")) $("oauthStepPill2").className = "oauth-step-pill" + (isStep2 ? " active" : "");
      if (isStep2 && $("oauthStep1SummaryText")) {
        $("oauthStep1SummaryText").textContent = summaryHint
          ? tr("第 1 步已完成 · ", "Step 1 done · ") + summaryHint
          : tr("第 1 步已完成", "Step 1 done");
      }
    }
    function goBackToOAuthStep1() {
      stopOAuthPoll();
      activeOAuthFlowId = "";
      currentOAuthAuthUrl = "";
      if ($("oauthCallbackInput")) $("oauthCallbackInput").value = "";
      if ($("oauthStatusText")) $("oauthStatusText").textContent = "";
      setOAuthWizardStep(1);
      void refreshOAuthDiscoveryUrl();
    }
    function execCopyFallback(text) {
      try {
        const prevFocus = document.activeElement;
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (prevFocus && typeof prevFocus.focus === "function") {
          try { prevFocus.focus({ preventScroll: true }); } catch {}
        }
        return ok;
      } catch {
        return false;
      }
    }
    async function copyPlainText(text) {
      if (!window.isSecureContext || !navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        return execCopyFallback(text);
      }
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return execCopyFallback(text);
      }
    }
    async function refreshOAuthDiscoveryUrl() {
      try {
        const d = await api("/v1/admin/oauth/discovery-url", { method: "POST" });
        currentDiscoveryUrl = d.discoveryUrl || "";
      } catch {}
    }
    if ($("oauthDiscoveryCopyBtn")) {
      $("oauthDiscoveryCopyBtn").onclick = async () => {
        if (!currentDiscoveryUrl) await refreshOAuthDiscoveryUrl();
        if (!currentDiscoveryUrl) {
          notify(tr("识别链接尚未就绪，请稍后重试。", "Discovery URL not ready, please retry."), true);
          return;
        }
        const btn = $("oauthDiscoveryCopyBtn");
        const copied = await copyPlainText(currentDiscoveryUrl);
        if (copied) {
          btn.textContent = tr("✓ 已复制第 1 步链接", "✓ Step 1 URL Copied");
          notify(tr("已复制第 1 步识别链接，请到已登录该账号的浏览器窗口打开。", "Step 1 URL copied. Open it in your signed-in browser."));
          setTimeout(() => {
            btn.textContent = tr("复制第 1 步链接（识别账号）", "Copy Step 1 URL (Identify Account)");
          }, 2200);
        } else {
          await uiPrompt({
            title: tr("复制第 1 步识别链接", "Copy Step 1 Discovery URL"),
            desc: tr("当前环境浏览器剪贴板受限（如局域网非 HTTPS），请直接复制下方链接并到已登录该账号的浏览器窗口打开：", "Browser clipboard is restricted (e.g. non-HTTPS LAN). Copy the URL below and open it in your signed-in browser:"),
            value: currentDiscoveryUrl,
            okText: tr("关闭", "Close")
          });
        }
      };
    }
    if ($("oauthResetStepBtn")) $("oauthResetStepBtn").onclick = goBackToOAuthStep1;
    if ($("oauthStepPill1")) {
      $("oauthStepPill1").onclick = () => {
        if ($("oauthStepPill1").classList.contains("done")) goBackToOAuthStep1();
      };
    }

    function openAddModalWithDefaults(prefill = {}) {
      if ($("oauthAccountTypeSelect")) {
        $("oauthAccountTypeSelect").value = "personal";
        syncSelectUi($("oauthAccountTypeSelect"));
      }
      const savedMode = lsGet("aq_add_modal_mode");
      const targetMode = prefill.mode || (savedMode === "curl" || savedMode === "batch" || savedMode === "oauth" ? savedMode : "oauth");
      switchAddMode(targetMode);
      const savedIssuer = localStorage.getItem("aq_oauth_issuer") || "";
      const savedWsHost = localStorage.getItem("aq_oauth_wshost") || "";
      if ($("oauthIssuerInput")) $("oauthIssuerInput").value = savedIssuer;
      if ($("oauthWsHostInput")) $("oauthWsHostInput").value = savedWsHost;
      if ($("modalLabelInput")) $("modalLabelInput").value = prefill.label || "";
      if ($("modalProxyInput")) $("modalProxyInput").value = prefill.proxyUrl || "";
      if ($("modalChatAgentInput")) $("modalChatAgentInput").value = prefill.chatAgentId || "";
      if ($("modalGroupSelect")) {
        $("modalGroupSelect").value = prefill.group || "";
        syncSelectUi($("modalGroupSelect"));
      }
      if ($("modalEnabledSelect")) {
        $("modalEnabledSelect").value = prefill.enabled === false ? "false" : "true";
        syncSelectUi($("modalEnabledSelect"));
      }
      if ($("oauthDiscoveryCallbackInput")) $("oauthDiscoveryCallbackInput").value = "";
      if ($("oauthCallbackInput")) $("oauthCallbackInput").value = "";
      if ($("oauthStatusText")) $("oauthStatusText").textContent = prefill.hint || "";
      if ($("addMoreOptions")) $("addMoreOptions").open = Boolean(prefill.expandMore);
      stopOAuthPoll();
      activeOAuthFlowId = "";
      currentOAuthAuthUrl = "";
      setOAuthWizardStep(1);
      if (targetMode === "batch") {
        if ($("modalBatchJsonInput")) $("modalBatchJsonInput").value = "";
        if ($("batchFileStatusLabel")) $("batchFileStatusLabel").textContent = tr("拖入或点击上传 JSON 文件（支持多选）", "Drop or click to upload JSON file(s)");
      } else {
        void refreshOAuthDiscoveryUrl();
      }
      $("addModal").classList.add("open");
      if (targetMode === "batch" && $("modalBatchJsonInput")) {
        setTimeout(() => $("modalBatchJsonInput").focus(), 40);
      }
    }

    window.reauthorizeSlot = (slotId) => {
      const s = poolSlotsCache.find((x) => x.slotId === slotId);
      if (!s) {
        openAddModalWithDefaults({});
        return;
      }
      const idt = s.identity || {};
      const hintEmail = idt.userEmail || s.label || "";
      openAddModalWithDefaults({
        mode: "oauth",
        label: s.label || "",
        group: s.group || "",
        chatAgentId: s.chatAgentId || "",
        enabled: true,
        expandMore: Boolean(s.group || s.chatAgentId),
        hint: hintEmail ? tr("正在为 " + hintEmail + " 重新授权（成功后自动覆盖旧失效令牌并恢复启用）", "Re-authorizing " + hintEmail + " (replaces revoked token & re-enables)") : ""
      });
    };

    document.querySelectorAll("[data-open-add-modal]").forEach((b) => {
      b.onclick = () => openAddModalWithDefaults({});
    });
    if ($("ovViewAllLogsBtn")) $("ovViewAllLogsBtn").onclick = () => switchTab("logs");
    if ($("onboardToKeysBtn")) $("onboardToKeysBtn").onclick = () => switchTab("clientkeys");
    window.closeAddModal = () => { stopOAuthPoll(); $("addModal").classList.remove("open"); };
    let activeOAuthFlowId = "";
    let oauthPollTimer = null;
    function stopOAuthPoll() {
      if (oauthPollTimer) { clearInterval(oauthPollTimer); oauthPollTimer = null; }
    }
    function normalizeIssuerInput(raw) {
      const s = String(raw || "").trim();
      if (!s) return "";
      const ssoMatch = /ssoins-[a-z0-9]+/i.exec(decodeURIComponent(s.replace(/%(?![0-9A-Fa-f]{2})/g, "%25")));
      if (ssoMatch && !s.startsWith("https://")) {
        return "https://identitycenter.amazonaws.com/" + ssoMatch[0].toLowerCase();
      }
      return s;
    }
    if ($("oauthIssuerInput")) {
      $("oauthIssuerInput").addEventListener("blur", () => {
        const norm = normalizeIssuerInput($("oauthIssuerInput").value);
        if (norm) $("oauthIssuerInput").value = norm;
      });
    }
    if ($("oauthCopyBtn")) {
      $("oauthCopyBtn").onclick = async () => {
        const btn = $("oauthCopyBtn");
        if (!currentOAuthAuthUrl) return;
        const copied = await copyPlainText(currentOAuthAuthUrl);
        if (copied) {
          btn.textContent = tr("✓ 已复制授权链接", "✓ Auth URL Copied");
          notify(tr("已复制授权链接，请在同一个浏览器打开并点击 Allow access。", "Auth URL copied. Open it in the same browser and click Allow access."));
          setTimeout(() => {
            btn.textContent = tr("复制授权链接（去点 Allow access）", "Copy Auth URL (Click Allow access)");
          }, 2200);
        } else {
          await uiPrompt({
            title: tr("复制 OAuth 授权链接", "Copy OAuth Auth URL"),
            desc: tr("当前环境浏览器剪贴板受限（如局域网非 HTTPS），请直接复制下方链接并在同一个浏览器打开、点击 Allow access：", "Browser clipboard is restricted (e.g. non-HTTPS LAN). Copy the URL below, open it in the same browser, and click Allow access:"),
            value: currentOAuthAuthUrl,
            okText: tr("关闭", "Close")
          });
        }
      };
    }
    if ($("oauthDiscoveryCallbackInput")) {
      $("oauthDiscoveryCallbackInput").addEventListener("input", () => {
        const val = $("oauthDiscoveryCallbackInput").value.trim();
        if (val.includes("issuerUrl=") && val.includes("tenantUrl=") && $("oauthStartBtn") && !$("oauthStartBtn").disabled) {
          $("oauthStartBtn").click();
        }
      });
    }
    if ($("oauthCallbackInput")) {
      $("oauthCallbackInput").addEventListener("input", () => {
        const val = $("oauthCallbackInput").value.trim();
        if (activeOAuthFlowId && val.includes("code=") && val.includes("state=") && $("oauthCompleteBtn") && !$("oauthCompleteBtn").disabled) {
          $("oauthCompleteBtn").click();
        }
      });
    }

    if ($("oauthStartBtn")) {
      $("oauthStartBtn").onclick = async () => {
        const discoveryCallbackUrl = $("oauthDiscoveryCallbackInput") ? $("oauthDiscoveryCallbackInput").value.trim() : "";
        const isEnterprise = $("oauthAccountTypeSelect") && $("oauthAccountTypeSelect").value === "enterprise";
        const issuerUrl = isEnterprise ? normalizeIssuerInput($("oauthIssuerInput").value) : "";
        if (isEnterprise && issuerUrl) $("oauthIssuerInput").value = issuerUrl;
        const wsHost = isEnterprise ? $("oauthWsHostInput").value.trim().replace(/^https?:\\/\\//i, "").replace(/\\/.*$/, "") : "";
        if (isEnterprise && wsHost) $("oauthWsHostInput").value = wsHost;
        if (!discoveryCallbackUrl && (!isEnterprise || !issuerUrl || !wsHost)) {
          notify(tr("请先点击「复制识别链接」在浏览器打开，并把跳转后的地址粘贴到输入框。", "Copy the discovery URL, open it in your browser, and paste the redirected URL first."), true);
          return;
        }
        const label = $("modalLabelInput").value.trim();
        const proxyUrl = $("modalProxyInput") ? $("modalProxyInput").value.trim() : "";
        const chatAgentId = $("modalChatAgentInput") ? $("modalChatAgentInput").value.trim() : "";
        const group = $("modalGroupSelect") ? $("modalGroupSelect").value.trim() : "";
        const enabled = $("modalEnabledSelect") ? $("modalEnabledSelect").value !== "false" : true;
        try {
          if (issuerUrl) localStorage.setItem("aq_oauth_issuer", issuerUrl);
          if (wsHost) localStorage.setItem("aq_oauth_wshost", wsHost);
        } catch {}
        $("oauthStartBtn").disabled = true;
        $("oauthStartBtn").textContent = tr("识别中...", "Working...");
        try {
          const r = await api("/v1/admin/oauth/start", {
            method: "POST",
            body: JSON.stringify({
              ...(discoveryCallbackUrl ? { discoveryCallbackUrl } : {}),
              ...(issuerUrl ? { issuerUrl } : {}),
              ...(wsHost ? { wsHost } : {}),
              label: label || undefined,
              proxyUrl: proxyUrl || undefined,
              chatAgentId: chatAgentId || undefined,
              group: group || undefined,
              enabled
            })
          });
          activeOAuthFlowId = r.flowId;
          currentOAuthAuthUrl = r.authUrl || "";
          let acctHint = "";
          try {
            const parsed = new URL(discoveryCallbackUrl);
            const acc = parsed.searchParams.get("account") || "";
            if (acc) acctHint = "AWS #" + acc.slice(-4);
          } catch {}
          if (!acctHint && isEnterprise) acctHint = tr("企业工作区", "Enterprise");
          if ($("oauthCallbackInput")) $("oauthCallbackInput").value = "";
          setOAuthWizardStep(2, acctHint);
          if ($("oauthStatusText")) $("oauthStatusText").textContent = tr("授权链接 10 分钟内有效，粘贴回调后自动完成绑定。", "Valid for 10 min · paste callback URL to finish automatically.");
          notify(tr("已识别账号，请点击「复制授权链接」去浏览器同意授权。", "Account detected. Click Copy Auth URL to approve in browser."));
          stopOAuthPoll();
          oauthPollTimer = setInterval(async () => {
            if (!activeOAuthFlowId) return stopOAuthPoll();
            try {
              const st = await api("/v1/admin/oauth/status?flowId=" + encodeURIComponent(activeOAuthFlowId));
              if (st.status === "completed") {
                stopOAuthPoll();
                activeOAuthFlowId = "";
                currentOAuthAuthUrl = "";
                if ($("oauthStatusText")) $("oauthStatusText").textContent = tr("授权成功，已自动入池！", "Authorized & added!");
                closeAddModal();
                notify(tr("OAuth 90天自动续期凭证已成功入池。", "OAuth 90-day credential added."));
                await loadConsoleData("");
                setTimeout(() => void loadConsoleData(""), 1800);
              } else if (st.status === "error") {
                stopOAuthPoll();
                if ($("oauthStatusText")) $("oauthStatusText").textContent = st.error || "Error";
              }
            } catch {}
          }, 2000);
        } catch (e) {
          notify(e.message, true);
        } finally {
          $("oauthStartBtn").disabled = false;
          $("oauthStartBtn").textContent = tr("下一步", "Next");
        }
      };
    }
    if ($("oauthCompleteBtn")) {
      $("oauthCompleteBtn").onclick = async () => {
        const cb = $("oauthCallbackInput").value.trim();
        if (!activeOAuthFlowId || !cb) {
          notify(tr("请先点击「浏览器一键授权登录」并粘贴回调 URL。", "Start OAuth login first and paste the callback URL."), true);
          return;
        }
        $("oauthCompleteBtn").disabled = true;
        try {
          const label = $("modalLabelInput").value.trim();
          const proxyUrl = $("modalProxyInput") ? $("modalProxyInput").value.trim() : "";
          const chatAgentId = $("modalChatAgentInput") ? $("modalChatAgentInput").value.trim() : "";
          const group = $("modalGroupSelect") ? $("modalGroupSelect").value.trim() : "";
          const enabled = $("modalEnabledSelect") ? $("modalEnabledSelect").value !== "false" : true;
          await api("/v1/admin/oauth/complete", {
            method: "POST",
            body: JSON.stringify({ flowId: activeOAuthFlowId, callbackUrl: cb, label: label || undefined, proxyUrl: proxyUrl || undefined, chatAgentId: chatAgentId || undefined, group: group || undefined, enabled })
          });
          stopOAuthPoll();
          activeOAuthFlowId = "";
          $("oauthCallbackInput").value = "";
          closeAddModal();
          notify(tr("OAuth 90天自动续期凭证已成功入池。", "OAuth 90-day credential added."));
          await loadConsoleData("");
        } catch (e) {
          notify(e.message, true);
        } finally {
          $("oauthCompleteBtn").disabled = false;
        }
      };
    }

    function extractJsonCredItems(parsed) {
      if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === "object");
      if (parsed && typeof parsed === "object") {
        if (Array.isArray(parsed.credentials)) return parsed.credentials.filter((x) => x && typeof x === "object");
        if (typeof parsed.apiKey === "string" || (typeof parsed.clientId === "string" && typeof parsed.refreshToken === "string")) {
          return [parsed];
        }
      }
      return [];
    }
    const defaultDropLabel = () => tr("拖入或点击上传 JSON 文件（支持多选）", "Drop or click to upload JSON file(s)");
    async function handleBatchJsonFiles(fileList) {
      const files = Array.from(fileList || []).filter(Boolean);
      if (!files.length) return;
      try {
        const merged = [];
        let singleRawText = "";
        for (const f of files) {
          const text = await f.text();
          if (files.length === 1) singleRawText = text;
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            throw new Error(tr("文件「" + f.name + "」不是有效的 JSON 格式。", "Invalid JSON in file: " + f.name));
          }
          const items = extractJsonCredItems(parsed);
          merged.push(...items);
        }
        if ($("modalBatchJsonInput")) {
          $("modalBatchJsonInput").value = files.length === 1 && singleRawText
            ? singleRawText
            : JSON.stringify(merged, null, 2);
        }
        const countHint = merged.length > 0
          ? tr("（共识别 " + merged.length + " 条凭证）", " (" + merged.length + " credential(s) detected)")
          : "";
        if ($("batchFileStatusLabel")) {
          $("batchFileStatusLabel").textContent = files.length === 1
            ? tr("已载入：", "Loaded: ") + files[0].name + countHint
            : tr("已合并 " + files.length + " 个文件", "Merged " + files.length + " files") + countHint;
        }
        notify(tr("已读取 JSON" + countHint + "，点击右下角按钮即可导入。", "JSON loaded" + countHint + ". Click Import to continue."));
      } catch (e) {
        notify(e.message, true);
      }
    }
    if ($("importJsonFileBtn") && $("importJsonFileInput")) {
      $("importJsonFileBtn").onclick = (ev) => {
        ev.stopPropagation();
        $("importJsonFileInput").click();
      };
      $("importJsonFileInput").onchange = async (ev) => {
        await handleBatchJsonFiles(ev.target.files);
        $("importJsonFileInput").value = "";
      };
    }
    if ($("batchDropZone")) {
      const dz = $("batchDropZone");
      dz.addEventListener("click", () => { if ($("importJsonFileInput")) $("importJsonFileInput").click(); });
      ["dragenter", "dragover"].forEach((evtName) => {
        dz.addEventListener(evtName, (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          dz.classList.add("is-dragover");
        });
      });
      ["dragleave", "dragend"].forEach((evtName) => {
        dz.addEventListener(evtName, (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (!dz.contains(ev.relatedTarget)) dz.classList.remove("is-dragover");
        });
      });
      dz.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        dz.classList.remove("is-dragover");
        if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length) {
          await handleBatchJsonFiles(ev.dataTransfer.files);
        }
      });
    }
    if ($("modalBatchJsonInput")) {
      $("modalBatchJsonInput").addEventListener("input", () => {
        const raw = $("modalBatchJsonInput").value.trim();
        const lbl = $("batchFileStatusLabel");
        if (!lbl) return;
        if (!raw) {
          lbl.textContent = defaultDropLabel();
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          const items = extractJsonCredItems(parsed);
          if (items.length > 0) {
            lbl.textContent = items.length === 1 && !Array.isArray(parsed)
              ? tr("已识别 1 条凭证（单条 JSON 对象）", "Detected 1 credential (single JSON object)")
              : tr("已识别 " + items.length + " 条凭证", "Detected " + items.length + " credential(s)");
          } else {
            lbl.textContent = tr("JSON 格式有效，但未检测到凭证字段", "Valid JSON, no credential fields detected");
          }
        } catch {
          lbl.textContent = tr("正在编辑 JSON（尚未完整闭合）", "Editing JSON...");
        }
      });
    }

    $("confirmAddKeyBtn").onclick = async () => {
      if (activeAddMode === "batch") {
        const batchRaw = $("modalBatchJsonInput") ? $("modalBatchJsonInput").value.trim() : "";
        if (!batchRaw) {
          notify(tr("请先拖入/选择 .json 文件，或粘贴单条/批量 JSON 内容。", "Please drop/select .json file(s) or paste JSON content first."), true);
          return;
        }
        $("confirmAddKeyBtn").disabled = true;
        try {
          let parsed;
          try {
            parsed = JSON.parse(batchRaw);
          } catch {
            throw new Error(tr("内容不是有效的 JSON 格式。", "Invalid JSON syntax."));
          }
          const r = await api("/v1/admin/keys/import-json", { method: "POST", body: JSON.stringify(parsed) });
          if ($("modalBatchJsonInput")) $("modalBatchJsonInput").value = "";
          if ($("batchFileStatusLabel")) $("batchFileStatusLabel").textContent = defaultDropLabel();
          closeAddModal();
          const addN = typeof r.added === "number" ? r.added : (r.imported || 0);
          const updN = typeof r.updated === "number" ? r.updated : 0;
          const importMsg = updN > 0 && addN > 0
            ? tr("JSON 导入完成：新增 " + addN + " 条，覆盖更新 " + updN + " 条凭证并同步额度。", "JSON import: added " + addN + ", updated " + updN + " credential(s).")
            : updN > 0
              ? tr("已覆盖更新 " + updN + " 条已有凭证并同步额度。", "Updated " + updN + " existing credential(s) in place.")
              : tr("已从 JSON 成功导入 " + addN + " 条凭证并同步额度。", "Imported " + addN + " credential(s) from JSON.");
          notify(importMsg);
          await loadConsoleData("");
        } catch (e) {
          notify(tr("JSON 导入失败: ", "JSON import failed: ") + e.message, true);
        } finally {
          $("confirmAddKeyBtn").disabled = false;
        }
        return;
      }
      const rawInput = $("modalKeysInput").value.trim();
      if (!rawInput) {
        notify(tr("请先粘贴 Cookie 请求（Copy as cURL）或已有凭证。", "Please paste a Cookie request (Copy as cURL) or raw credential first."), true);
        return;
      }
      if (rawInput.startsWith("{") || rawInput.startsWith("[")) {
        $("confirmAddKeyBtn").disabled = true;
        try {
          const parsed = JSON.parse(rawInput);
          const r = await api("/v1/admin/keys/import-json", { method: "POST", body: JSON.stringify(parsed) });
          $("modalKeysInput").value = "";
          closeAddModal();
          notify(tr("已从 JSON 备份成功恢复 " + (r.imported || 0) + " 条凭证。", "Restored " + (r.imported || 0) + " credential(s) from JSON."));
          await loadConsoleData("");
        } catch (e) {
          notify(tr("JSON 备份导入失败: ", "JSON import failed: ") + e.message, true);
        } finally {
          $("confirmAddKeyBtn").disabled = false;
        }
        return;
      }
      const lines = (/quick\\.aws\\.com/i.test(rawInput) && /aws-ds-access-token=/i.test(rawInput))
        ? [rawInput]
        : rawInput.split(/\\r?\\n|,/).map((s) => s.trim()).filter(Boolean);
      const label = $("modalLabelInput").value.trim();
      const proxyUrl = $("modalProxyInput") ? $("modalProxyInput").value.trim() : "";
      const chatAgentId = $("modalChatAgentInput") ? $("modalChatAgentInput").value.trim() : "";
      const group = $("modalGroupSelect") ? $("modalGroupSelect").value.trim() : "";
      const enabled = $("modalEnabledSelect").value === "true";
      $("confirmAddKeyBtn").disabled = true;
      const origImportBtnText = $("confirmAddKeyBtn").textContent;
      try {
        const addedSlotIds = [];
        for (let i = 0; i < lines.length; i++) {
          if (lines.length > 1) {
            $("confirmAddKeyBtn").textContent = tr("导入中 (" + (i + 1) + "/" + lines.length + ")...", "Importing (" + (i + 1) + "/" + lines.length + ")...");
          }
          const itemLabel = lines.length > 1 && label ? (label + " #" + (i + 1)) : label;
          const addedRes = await api("/v1/admin/keys", {
            method: "POST",
            body: JSON.stringify({ apiKey: lines[i], enabled, label: itemLabel, proxyUrl: proxyUrl || undefined, chatAgentId: chatAgentId || undefined, group: group || undefined })
          });
          const addedId = addedRes && (addedRes.slot && addedRes.slot.slotId ? addedRes.slot.slotId : addedRes.slotId);
          if (addedId) addedSlotIds.push(addedId);
        }
        $("modalKeysInput").value = "";
        $("modalLabelInput").value = "";
        if ($("modalProxyInput")) $("modalProxyInput").value = "";
        if ($("modalChatAgentInput")) $("modalChatAgentInput").value = "";
        closeAddModal();
        notify(tr("成功导入 " + lines.length + " 把凭证。", "Imported " + lines.length + " key(s)."));
        await loadConsoleData("");
      } catch (e) {
        notify(e.message, true);
      } finally {
        $("confirmAddKeyBtn").disabled = false;
        $("confirmAddKeyBtn").textContent = origImportBtnText;
      }
    };

    if ($("credDisableExtensionsBtn")) {
      $("credDisableExtensionsBtn").onclick = async () => {
        if (activeCredBatch) return;
        const ids = [...selectedCredIds];
        const filterActive = ids.length === 0 && isCredFilterActive();
        const filteredIds = filterActive ? getFilteredCreds().map((s) => s.slotId) : [];
        const defaultIds = poolSlotsCache
          .filter((s) => {
            const cat = classifySlotStatus(s);
            return cat !== "account_suspended" && cat !== "token_revoked";
          })
          .map((s) => s.slotId);
        const rawTargetIds = ids.length > 0 ? ids : (filterActive ? filteredIds : defaultIds);
        const targetIds = sortTargetIdsByVisualOrder(rawTargetIds);
        const totalCount = targetIds.length;
        if (!totalCount) {
          return notify(filterActive ? tr("当前筛选结果为空，没有可处理的账号。", "No matching accounts to process.") : tr("当前没有可处理的账号。", "No accounts available to process."), true);
        }
        const ok = await uiConfirm({
          title: tr("关闭账号技能与连接器 (" + totalCount + " 个账号)", "Disable Account Skills & Connectors (" + totalCount + ")"),
          desc: tr("将关闭所选 " + totalCount + " 个账号上已启用的全部 skill 与 connector（技能用 skill_toggle，连接器用 PPS 策略 ALWAYS_DENY）。确定继续吗？", "Disables every enabled skill and connector on the " + totalCount + " account(s) (skills via skill_toggle, connectors via PPS ALWAYS_DENY). Continue?"),
          okText: tr("立即关闭", "Disable Now"),
          danger: true,
        });
        if (!ok) return;
        const btn = $("credDisableExtensionsBtn");
        btn.disabled = true;
        const label = btn.textContent;
        btn.textContent = tr("正在关闭...", "Disabling...");
        try {
          const r = await api("/v1/admin/account-extensions/disable", {
            method: "POST",
            body: JSON.stringify({ slotIds: targetIds }),
          });
          const failed = r.failed || 0;
          notify(tr(
            "已关闭 " + (r.disabledSkills || 0) + " 个技能、" + (r.disabledConnectors || 0) + " 个连接器" + (failed ? "（" + failed + " 个账号失败）" : ""),
            "Disabled " + (r.disabledSkills || 0) + " skills and " + (r.disabledConnectors || 0) + " connectors" + (failed ? " (" + failed + " failed)" : "")
          ), failed > 0 && !(r.disabledSkills || r.disabledConnectors));
        } catch (e) {
          notify(e.message, true);
        } finally {
          btn.disabled = false;
          btn.textContent = label;
        }
      };
    }

    if ($("credClearSessionsBtn")) {
      $("credClearSessionsBtn").onclick = async () => {
        if (activeCredBatch) return;
        const ids = [...selectedCredIds];
        const filterActive = ids.length === 0 && isCredFilterActive();
        const filteredIds = filterActive ? getFilteredCreds().map((s) => s.slotId) : [];
        const defaultClearableIds = poolSlotsCache
          .filter((s) => {
            const cat = classifySlotStatus(s);
            return cat !== "account_suspended" && cat !== "token_revoked";
          })
          .map((s) => s.slotId);
        const rawTargetIds = ids.length > 0 ? ids : (filterActive ? filteredIds : defaultClearableIds);
        const targetIds = sortTargetIdsByVisualOrder(rawTargetIds);
        const totalCount = targetIds.length;
        if (!totalCount) {
          return notify(filterActive ? tr("当前筛选结果为空，没有可清理的账号。", "No matching accounts to clear.") : tr("当前没有可清理的有效账号。", "No valid accounts available to clear."), true);
        }
        const ok = await uiConfirm({
          title: ids.length > 0
            ? tr("清理所选账号云端会话", "Clear Selected Cloud Sessions")
            : (filterActive
              ? tr("清理当前筛选账号云端会话", "Clear Filtered Cloud Sessions")
              : tr("清理全部有效账号云端会话", "Clear Cloud Sessions")),
          desc: ids.length > 0
            ? tr("确认按 5 个一批依次清理已勾选的 " + ids.length + " 个账号在 AWS Quick 云端的历史会话吗？此操作不可恢复，且会永久清空云端回收站并重置活跃的任务流续聊线程。", "Progressively clear cloud chat sessions in batches of 5 for the " + ids.length + " selected account(s)? Irreversible: also permanently empties cloud trash and resets active task-lane threads.")
            : (filterActive
              ? tr("未勾选账号，将按 5 个一批清理当前筛选展示的 " + totalCount + " 个账号在 AWS Quick 云端的历史会话。此操作不可恢复，且会永久清空云端回收站并重置活跃的任务流续聊线程，确认继续吗？", "No accounts selected. Progressively clear cloud sessions in batches of 5 for the " + totalCount + " filtered account(s)? Irreversible: also permanently empties cloud trash and resets active task-lane threads. Continue?")
              : tr("未勾选账号，将按 5 个一批清理全部 " + totalCount + " 个有效账号在 AWS Quick 云端的历史会话（中途可随时点停止）。此操作不可恢复，且会永久清空云端回收站并重置活跃的任务流续聊线程，确认继续吗？", "No accounts selected. Progressively clear cloud sessions in batches of 5 for all " + totalCount + " valid account(s)? Irreversible: also permanently empties cloud trash and resets active task-lane threads. Continue?")),
          okText: tr("确认清理", "Clear"),
          danger: true
        });
        if (!ok || activeCredBatch) return;
        activeCredBatch = { kind: "clear", total: totalCount, done: 0, cancelled: false, abortController: new AbortController() };
        targetIds.forEach((id) => queuedClearIds.add(id));
        syncCredBatchHeaderUi();
        setCredPanelLoading();
        renderCredTable();

        let totalDeleted = 0;
        let totalPurged = 0;
        let okCount = 0;
        let partialCount = 0;
        let failedCount = 0;
        let firstIssueMsg = "";
        let hardErr = "";
        let wasCancelled = false;
        let doneCount = 0;

        try {
          for (let offset = 0; offset < targetIds.length; offset += CRED_BATCH_SIZE) {
            if (!activeCredBatch || activeCredBatch.cancelled) break;
            const chunk = targetIds.slice(offset, offset + CRED_BATCH_SIZE);
            chunk.forEach((id) => {
              queuedClearIds.delete(id);
              busyClearIds.add(id);
            });
            syncCredBatchHeaderUi();
            setCredPanelLoading();
            renderCredTable();

            try {
              const r = await api("/v1/admin/keys/clear-cloud-sessions", {
                method: "POST",
                body: JSON.stringify({ slotIds: chunk }),
                signal: activeCredBatch && activeCredBatch.abortController ? activeCredBatch.abortController.signal : undefined,
              });
              totalDeleted += Number(r.totalDeleted || 0);
              totalPurged += Number(r.totalPurged || 0);
              okCount += Number(r.okCount || 0);
              partialCount += Number(r.partialCount || 0);
              failedCount += Number(r.failedCount || 0);
              if (!firstIssueMsg && Array.isArray(r.results)) {
                const issueRow = r.results.find((x) => x.status === "error" || x.status === "partial");
                if (issueRow) {
                  firstIssueMsg = String(issueRow.error || issueRow.warning || "").slice(0, 140);
                }
              }
              const clearedSlots = Array.isArray(r.keyPool)
                ? r.keyPool
                : r.keyPool && Array.isArray(r.keyPool.slots)
                  ? r.keyPool.slots
                  : null;
              if (clearedSlots) {
                poolSlotsCache = clearedSlots;
                updateAccountFilterDropdown(poolSlotsCache);
              }
              chunk.forEach((id) => busyClearIds.delete(id));
              markSlotsJustDone(chunk);
              if (activeCredBatch) activeCredBatch.done += chunk.length;
              syncCredBatchHeaderUi();
              setCredPanelLoading();
              renderCredTable();
            } catch (chunkErr) {
              chunk.forEach((id) => busyClearIds.delete(id));
              if ((chunkErr && chunkErr.name === "AbortError") || (activeCredBatch && activeCredBatch.cancelled)) break;
              hardErr = chunkErr && chunkErr.message ? chunkErr.message : String(chunkErr);
              break;
            }
          }
        } finally {
          wasCancelled = Boolean(activeCredBatch && activeCredBatch.cancelled);
          doneCount = activeCredBatch ? activeCredBatch.done : 0;
          busyClearIds.clear();
          queuedClearIds.clear();
          activeCredBatch = null;
          syncCredBatchHeaderUi();
          setCredPanelLoading();
          renderCredTable();
        }

        void loadConsoleData("");
        const purgeZh = totalPurged > 0 ? "，物理清除 " + totalPurged + " 条" : "";
        const purgeEn = totalPurged > 0 ? ", hard-purged " + totalPurged : "";
        if (hardErr) {
          notify(tr("清理失败: ", "Clear failed: ") + hardErr, true);
        } else if (wasCancelled) {
          notify(
            tr(
              "已停止后续清理：已完成 " + doneCount + " / " + totalCount + " 个账号，共删除 " + totalDeleted + " 条云端会话" + purgeZh + "。",
              "Clear stopped: " + doneCount + " / " + totalCount + " completed, cleared " + totalDeleted + " session(s)" + purgeEn + "."
            )
          );
        } else if (failedCount === 0 && partialCount === 0) {
          notify(tr(
            "清理完成：共删除 " + totalDeleted + " 条云端会话" + purgeZh + "（" + okCount + " 个账号成功）。",
            "Cleared " + totalDeleted + " cloud session(s)" + purgeEn + " across " + okCount + " account(s)."
          ));
        } else {
          const firstErr = firstIssueMsg || tr("部分硬清理未完成", "Partial purge error");
          notify(tr(
            "清理部分完成：共软删 " + totalDeleted + " 条" + purgeZh + "，完全成功 " + okCount + " 个，部分成功 " + partialCount + " 个，失败 " + failedCount + " 个（" + firstErr + "）",
            "Partially cleared " + totalDeleted + " session(s)" + purgeEn + ": " + okCount + " ok, " + partialCount + " partial, " + failedCount + " failed (" + firstErr + ")"
          ), true);
        }
      };
    }

    let syncAgentTargetSlotIds = [];
    let syncAgentUseExplicitSlots = false;
    const closeSyncAgentModal = () => {
      if ($("syncAgentModal")) $("syncAgentModal").classList.remove("open");
    };
    if ($("syncAgentCloseBtn")) $("syncAgentCloseBtn").onclick = closeSyncAgentModal;
    if ($("syncAgentCancelBtn")) $("syncAgentCancelBtn").onclick = closeSyncAgentModal;
    if ($("syncAgentModal")) {
      $("syncAgentModal").onclick = (ev) => { if (ev.target === $("syncAgentModal")) closeSyncAgentModal(); };
    }
    if ($("syncAgentPromptResetBtn")) {
      $("syncAgentPromptResetBtn").onclick = () => {
        if ($("syncAgentPromptInput")) {
          $("syncAgentPromptInput").value = window.__defaultCustomAgentPrompt || "";
        }
      };
    }

    function getDefaultAgentSyncSlotIds() {
      return (poolSlotsCache || [])
        .filter((s) => {
          const isOauth = (s.authType || (String(s.maskedKey || "").startsWith("oauth:") ? "oauth" : "")) === "oauth";
          if (!isOauth) return false;
          return s.enabled || (s.autoDisabledKind === "quota" && !s.authPermanentlyRevoked);
        })
        .map((s) => s.slotId);
    }

    window.executeBatchAgentSync = async (opts = {}) => {
      if (activeCredBatch) return;
      const rawIds = Array.isArray(opts.targetIds) && opts.targetIds.length > 0
        ? opts.targetIds
        : getDefaultAgentSyncSlotIds();
      const targetIds = sortTargetIdsByVisualOrder(rawIds);
      if (!targetIds.length) {
        notify(tr("当前没有符合条件的可用 OAuth 账号可同步云端智能体。", "No eligible OAuth accounts available to sync cloud agents."), true);
        return;
      }
      if (!opts.skipConfirm) {
        const ok = await uiConfirm({
          title: tr("同步至存量账号 (" + targetIds.length + " 项)", "Sync Cloud Agents (" + targetIds.length + ")"),
          desc: tr(
            "将当前 Cloud 默认智能体指令按 5 个一批依次推送到 " + targetIds.length + " 个账号（已有同名助手将原地更新，无则自动创建并设为默认，中途可随时点停止）。确认立即同步吗？",
            "Progressively push and publish the current Cloud Default Agent Prompt in batches of 5 to " + targetIds.length + " account(s) (can be stopped anytime). Continue?"
          ),
          okText: tr("开始同步", "Sync Now"),
        });
        if (!ok || activeCredBatch) return;
      }

      const mode = opts.mode === "upgrade" ? "upgrade" : "create";
      const setAsDefault = opts.setAsDefault !== false;
      const name = typeof opts.name === "string" ? opts.name.trim() : "";
      const description = typeof opts.description === "string" ? opts.description.trim() : "";
      const instructions = typeof opts.instructions === "string" ? opts.instructions.trim() : "";
      const fromRouting = opts.source === "routing";

      activeCredBatch = { kind: "agents", total: targetIds.length, done: 0, cancelled: false, abortController: new AbortController() };
      targetIds.forEach((id) => queuedSyncIds.add(id));
      syncCredBatchHeaderUi();
      setCredPanelLoading();
      renderCredTable();

      let upgraded = 0;
      let created = 0;
      let unchanged = 0;
      let failedCount = 0;
      let firstErr = "";
      let hardErr = "";
      let wasCancelled = false;
      let doneCount = 0;

      try {
        for (let offset = 0; offset < targetIds.length; offset += CRED_BATCH_SIZE) {
          if (!activeCredBatch || activeCredBatch.cancelled) break;
          const chunk = targetIds.slice(offset, offset + CRED_BATCH_SIZE);
          chunk.forEach((id) => {
            queuedSyncIds.delete(id);
            busySyncIds.add(id);
          });
          syncCredBatchHeaderUi();
          setCredPanelLoading();
          renderCredTable();

          try {
            const payload = {
              slotIds: chunk,
              mode,
              ...(name ? { name } : {}),
              ...(description ? { description } : {}),
              ...(instructions ? { instructions } : {}),
              setAsDefault,
            };
            const r = await api("/v1/admin/keys/sync-agents", {
              method: "POST",
              body: JSON.stringify(payload),
              signal: activeCredBatch && activeCredBatch.abortController ? activeCredBatch.abortController.signal : undefined,
            });
            upgraded += Number(r.upgraded || 0);
            created += Number(r.created || 0);
            unchanged += Number(r.unchanged || 0);
            failedCount += Number(r.failedCount || 0);
            if (!firstErr && Array.isArray(r.results)) {
              const errItem = r.results.find((x) => x && x.status === "error" && x.error);
              if (errItem) firstErr = String(errItem.error).slice(0, 120);
            }
            if (Array.isArray(r.keyPool)) {
              poolSlotsCache = r.keyPool;
              updateAccountFilterDropdown(poolSlotsCache);
            }
            chunk.forEach((id) => busySyncIds.delete(id));
            markSlotsJustDone(chunk);
            if (activeCredBatch) activeCredBatch.done += chunk.length;
            syncCredBatchHeaderUi();
            setCredPanelLoading();
            renderCredTable();
          } catch (chunkErr) {
            chunk.forEach((id) => busySyncIds.delete(id));
            if ((chunkErr && chunkErr.name === "AbortError") || (activeCredBatch && activeCredBatch.cancelled)) break;
            hardErr = chunkErr && chunkErr.message ? chunkErr.message : String(chunkErr);
            break;
          }
        }
      } finally {
        wasCancelled = Boolean(activeCredBatch && activeCredBatch.cancelled);
        doneCount = activeCredBatch ? activeCredBatch.done : 0;
        busySyncIds.clear();
        queuedSyncIds.clear();
        activeCredBatch = null;
        syncCredBatchHeaderUi();
        setCredPanelLoading();
        renderCredTable();
      }

      void loadConsoleData("");
      if (hardErr) {
        notify(tr("同步云端智能体失败: ", "Cloud agent sync failed: ") + hardErr, true);
        return;
      }
      if (wasCancelled) {
        notify(
          tr(
            "已停止后续智能体同步：已完成 " + doneCount + " / " + targetIds.length + " 个账号（升级 " + upgraded + "、新建 " + created + (unchanged ? "、未变化 " + unchanged : "") + (failedCount ? "、失败 " + failedCount : "") + "）。",
            "Agent sync stopped: " + doneCount + " / " + targetIds.length + " completed (upgraded " + upgraded + ", created " + created + (unchanged ? ", unchanged " + unchanged : "") + (failedCount ? ", failed " + failedCount : "") + ")."
          )
        );
        return;
      }
      if (fromRouting) {
        notify(
          tr(
            "存量账号助手同步完成：升级 " + upgraded + "、新建 " + created + (unchanged ? "、未变化 " + unchanged : "") + (failedCount ? "、失败 " + failedCount + (firstErr ? "（" + firstErr + "）" : "") : "") + "。",
            "Existing accounts synced: upgraded " + upgraded + ", created " + created + (unchanged ? ", unchanged " + unchanged : "") + (failedCount ? ", failed " + failedCount + (firstErr ? " (" + firstErr + ")" : "") : "") + "."
          ),
          failedCount > 0
        );
      } else {
        const defaultSuffix = setAsDefault
          ? tr("，已设为默认并刷新热会话。", ", bound as default & warm sessions refreshed.")
          : tr("（未改动默认绑定）。", " (default binding unchanged).");
        if (failedCount === 0) {
          notify(tr(
            "云端智能体同步完成：新建 " + created + " 个、升级 " + upgraded + " 个、已是最新 " + unchanged + " 个" + defaultSuffix,
            "Cloud agents synced: " + created + " created, " + upgraded + " upgraded, " + unchanged + " up-to-date" + defaultSuffix
          ));
        } else {
          const errHint = firstErr || tr("未知错误", "Unknown error");
          notify(tr(
            "同步完成：新建 " + created + " / 升级 " + upgraded + " / 最新 " + unchanged + "，失败 " + failedCount + " 个（" + errHint + "）",
            "Synced: " + created + " created, " + upgraded + " upgraded, " + failedCount + " failed (" + errHint + ")"
          ), true);
        }
      }
    };

    if ($("credSyncAgentsBtn")) {
      $("credSyncAgentsBtn").onclick = () => {
        if (activeCredBatch) return;
        const ids = [...selectedCredIds];
        const filterActive = ids.length === 0 && isCredFilterActive();
        const filteredIds = filterActive ? getFilteredCreds().map((s) => s.slotId) : [];
        const explicitIds = ids.length > 0 ? ids : (filterActive ? filteredIds : []);
        const defaultEligibleIds = getDefaultAgentSyncSlotIds();
        const totalCount = explicitIds.length > 0 ? explicitIds.length : (filterActive ? 0 : defaultEligibleIds.length);
        if (!totalCount) {
          return notify(
            filterActive
              ? tr("当前筛选结果为空，没有可同步云端智能体的账号。", "No matching accounts to sync cloud agents.")
              : tr("当前没有可用的 OAuth 账号可同步云端智能体。", "No eligible OAuth accounts available to sync cloud agents."),
            true
          );
        }
        syncAgentUseExplicitSlots = explicitIds.length > 0;
        syncAgentTargetSlotIds = explicitIds.length > 0 ? explicitIds : defaultEligibleIds;

        if ($("syncAgentTargetInfo")) {
          $("syncAgentTargetInfo").textContent = ids.length > 0
            ? tr("目标范围：已勾选的 " + ids.length + " 个账号（按 5 个一批依次同步，中途可停止）", "Target: " + ids.length + " selected account(s) (batches of 5, stoppable)")
            : (filterActive
              ? tr("目标范围：当前筛选展示的 " + totalCount + " 个账号（按 5 个一批依次同步，中途可停止）", "Target: " + totalCount + " filtered account(s) (batches of 5, stoppable)")
              : tr("目标范围：全部 " + totalCount + " 个可用 OAuth 账号（按 5 个一批依次同步，可先勾选指定账号）", "Target: all " + totalCount + " eligible OAuth account(s) (batches of 5)"));
        }
        if ($("syncAgentNameInput")) $("syncAgentNameInput").value = "Coding Assistant";
        if ($("syncAgentDescInput")) $("syncAgentDescInput").value = "General-purpose precise assistant.";
        if ($("syncAgentModeSelect")) {
          $("syncAgentModeSelect").value = "upgrade";
          if (typeof syncSelectUi === "function") syncSelectUi($("syncAgentModeSelect"));
        }
        if ($("syncAgentSetDefaultCb")) $("syncAgentSetDefaultCb").checked = true;
        if ($("syncAgentPromptInput")) {
          $("syncAgentPromptInput").value = (window.__activeCustomAgentPrompt || window.__defaultCustomAgentPrompt || "").trim();
        }
        if ($("syncAgentPromptDetails")) $("syncAgentPromptDetails").open = false;
        if ($("syncAgentModal")) $("syncAgentModal").classList.add("open");
      };
    }

    if ($("syncAgentConfirmBtn")) {
      $("syncAgentConfirmBtn").onclick = async () => {
        if (activeCredBatch) {
          notify(tr("当前正在执行批量任务，请等待完成或先点击停止。", "A batch task is running; wait or click Stop first."), true);
          return;
        }
        const name = $("syncAgentNameInput") ? $("syncAgentNameInput").value.trim() : "";
        const description = $("syncAgentDescInput") ? $("syncAgentDescInput").value.trim() : "";
        const mode = $("syncAgentModeSelect") ? $("syncAgentModeSelect").value : "upgrade";
        const setAsDefault = $("syncAgentSetDefaultCb") ? $("syncAgentSetDefaultCb").checked : true;
        const instructions = $("syncAgentPromptInput") ? $("syncAgentPromptInput").value.trim() : "";
        if (!name) {
          notify(tr("请输入智能体名称。", "Please enter an agent name."), true);
          if ($("syncAgentNameInput")) $("syncAgentNameInput").focus();
          return;
        }
        const targetIds = [...syncAgentTargetSlotIds];
        closeSyncAgentModal();
        if (!targetIds.length) return;
        await window.executeBatchAgentSync({
          targetIds,
          mode: mode === "upgrade" ? "upgrade" : "create",
          name,
          description,
          instructions,
          setAsDefault,
          skipConfirm: true,
          source: "modal",
        });
      };
    }
`;
