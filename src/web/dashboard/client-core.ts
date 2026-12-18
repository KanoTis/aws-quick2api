/**
 * Dashboard client core fragment: theme switching, notifications & prompt/confirm modals,
 * formatters, API fetch wrapper, auth gate & tab routing, slot/quota renderers,
 * ledger-backed overview charts, and `renderAll`.
 */
export const DASHBOARD_CLIENT_CORE_SCRIPT = `    function applyTheme(t) {
      document.documentElement.setAttribute("data-theme", t);
      localStorage.setItem(THEME_KEY, t);
      const lbl = t === "dark" ? tr("深色", "Dark") : tr("浅色", "Light");
      if ($("themeToggleBtn") && $("themeToggleBtn").querySelector(".tb-lbl")) {
        $("themeToggleBtn").querySelector(".tb-lbl").textContent = lbl;
      }
      if ($("loginThemeBtn")) $("loginThemeBtn").textContent = lbl;
    }
    applyTheme(localStorage.getItem(THEME_KEY) || "light");
    syncAllSelects();
    const toggleThemeAction = () => {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "dark" ? "light" : "dark");
    };
    if ($("themeToggleBtn")) $("themeToggleBtn").onclick = toggleThemeAction;
    if ($("loginThemeBtn")) $("loginThemeBtn").onclick = toggleThemeAction;
    if ($("langToggleBtn")) $("langToggleBtn").onclick = () => applyLang(currentLang === "zh" ? "en" : "zh");
    if ($("loginLangBtn")) $("loginLangBtn").onclick = () => applyLang(currentLang === "zh" ? "en" : "zh");
    if ($("loginPwdToggleBtn") && $("loginPwdInput")) {
      $("loginPwdToggleBtn").onclick = () => {
        const inp = $("loginPwdInput");
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        $("loginPwdToggleBtn").setAttribute("aria-pressed", show ? "true" : "false");
        $("loginPwdToggleBtn").innerHTML = show
          ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
          : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
      };
    }

    function notify(msg, isErr = false) {
      const stack = $("toastStack");
      if (!stack) return;
      const item = document.createElement("div");
      item.className = "toast-item " + (isErr ? "err" : "ok");
      const iconSvg = isErr
        ? '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.6V8.5M8 11.1H8.01" stroke="var(--panel)" stroke-width="1.6" stroke-linecap="round"/></svg>'
        : '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.2 8.2L7.1 10.1L11 6" stroke="var(--panel)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      item.innerHTML = '<span class="toast-icon">' + iconSvg + '</span><span style="flex:1;word-break:break-word;">' + esc(msg) + '</span><button type="button" class="toast-close" aria-label="Close">✕</button>';
      const remove = () => {
        if (item.parentNode) item.parentNode.removeChild(item);
      };
      item.querySelector(".toast-close").onclick = remove;
      stack.appendChild(item);
      while (stack.children.length > 3) stack.removeChild(stack.firstChild);
      setTimeout(remove, isErr ? 5000 : 3200);
    }
    window.hideNotice = () => {};

    window.copyWithFeedback = async (el, text, toastMsg) => {
      const ok = await copyPlainText(text);
      if (!ok) {
        notify(tr("复制失败，请手动复制。", "Copy failed, please copy manually."), true);
        return false;
      }
      if (el) {
        const prev = el.dataset.copyOrig || el.textContent;
        el.dataset.copyOrig = prev;
        el.classList.add("is-copied");
        if (el.tagName === "BUTTON") {
          el.textContent = "✓";
        }
        clearTimeout(Number(el.dataset.copyTimer || 0));
        el.dataset.copyTimer = String(setTimeout(() => {
          el.classList.remove("is-copied");
          if (el.tagName === "BUTTON" && el.dataset.copyOrig) el.textContent = el.dataset.copyOrig;
        }, 1500));
      }
      if (toastMsg) notify(toastMsg);
      return true;
    };
    window.copyChipText = (el) => {
      const txt = (el && (el.dataset.copy || el.textContent)) ? String(el.dataset.copy || el.textContent).trim() : "";
      if (!txt) return;
      void window.copyWithFeedback(el, txt, tr("已复制：", "Copied: ") + txt);
    };

    function uiPrompt(opts) {
      return new Promise((resolve) => {
        const modal = $("uiPromptModal");
        const input = $("uiPromptInput");
        $("uiPromptTitle").textContent = opts.title || tr("输入", "Input");
        $("uiPromptDesc").textContent = opts.desc || "";
        input.type = opts.type || "text";
        input.placeholder = opts.placeholder || "";
        input.value = opts.value || "";
        $("uiPromptOkBtn").textContent = opts.okText || tr("确定", "Save");
        $("uiPromptCancelBtn").textContent = tr("取消", "Cancel");
        const finish = (val) => {
          modal.classList.remove("open");
          modal.onclick = null;
          input.onkeydown = null;
          $("uiPromptOkBtn").onclick = null;
          $("uiPromptCancelBtn").onclick = null;
          $("uiPromptCloseBtn").onclick = null;
          resolve(val);
        };
        $("uiPromptOkBtn").onclick = () => finish(input.value);
        $("uiPromptCancelBtn").onclick = () => finish(null);
        $("uiPromptCloseBtn").onclick = () => finish(null);
        modal.onclick = (e) => { if (e.target === modal) finish(null); };
        input.onkeydown = (e) => {
          if (e.key === "Enter") { e.preventDefault(); finish(input.value); }
          if (e.key === "Escape") { e.preventDefault(); finish(null); }
        };
        modal.classList.add("open");
        setTimeout(() => { input.focus(); input.select(); }, 40);
      });
    }

    function uiConfirm(opts) {
      return new Promise((resolve) => {
        const modal = $("uiConfirmModal");
        $("uiConfirmTitle").textContent = opts.title || tr("确认操作", "Confirm");
        $("uiConfirmDesc").textContent = opts.desc || "";
        const okBtn = $("uiConfirmOkBtn");
        okBtn.textContent = opts.okText || tr("确认", "Confirm");
        okBtn.className = opts.danger ? "btn-danger" : "btn-solid";
        $("uiConfirmCancelBtn").textContent = tr("取消", "Cancel");
        const finish = (ok) => {
          modal.classList.remove("open");
          modal.onclick = null;
          okBtn.onclick = null;
          $("uiConfirmCancelBtn").onclick = null;
          $("uiConfirmCloseBtn").onclick = null;
          resolve(ok);
        };
        okBtn.onclick = () => finish(true);
        $("uiConfirmCancelBtn").onclick = () => finish(false);
        $("uiConfirmCloseBtn").onclick = () => finish(false);
        modal.onclick = (e) => { if (e.target === modal) finish(false); };
        modal.classList.add("open");
        setTimeout(() => okBtn.focus(), 40);
      });
    }

    const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    const ESC_RE = /[&<>"']/g;
    function esc(v) {
      if (v == null) return "";
      const s = String(v);
      return ESC_RE.test(s) ? ((ESC_RE.lastIndex = 0), s.replace(ESC_RE, (ch) => ESC_MAP[ch])) : s;
    }
    function fmtLocalDateTime(val) {
      if (!val) return "";
      const d = val instanceof Date ? val : new Date(val);
      const t = d.getTime();
      if (!Number.isFinite(t)) return "";
      const p = (n) => (n < 10 ? "0" + n : String(n));
      return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
    }
    function debounceFn(fn, delayMs) {
      let timer = 0;
      return function (...args) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = 0;
          fn.apply(this, args);
        }, delayMs);
      };
    }
    const dirtyTabs = { credentials: false, clientkeys: false, logs: false };

    function createTableVirtualizer(opts) {
      const tbodyId = opts.tbodyId;
      const wrapId = opts.wrapId;
      const colCount = opts.colCount || 7;
      let estRowH = opts.rowHeight || 60;
      const overscan = opts.overscan || 8;
      const threshold = opts.threshold || 40;
      const onScrollHook = typeof opts.onScroll === "function" ? opts.onScroll : null;

      let items = [];
      let renderRowFn = null;
      let emptyHtml = "";
      let lastStart = -1;
      let lastEnd = -1;
      let rafId = 0;
      let bound = false;

      function ensureBound() {
        if (bound) return;
        const wrap = $(wrapId);
        if (!wrap) return;
        bound = true;
        wrap.addEventListener("scroll", () => {
          if (onScrollHook) onScrollHook();
          if (items.length <= threshold) return;
          if (rafId) return;
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            paint(false);
          });
        }, { passive: true });
      }

      function paint(force) {
        const tbody = $(tbodyId);
        const wrap = $(wrapId);
        if (!tbody || !wrap) return;
        ensureBound();

        const total = items.length;
        if (total === 0) {
          lastStart = -1;
          lastEnd = -1;
          tbody.innerHTML = emptyHtml;
          return;
        }

        if (total <= threshold) {
          if (!force && lastStart === 0 && lastEnd === total) return;
          lastStart = 0;
          lastEnd = total;
          const parts = new Array(total);
          for (let i = 0; i < total; i++) parts[i] = renderRowFn(items[i], i);
          tbody.innerHTML = parts.join("");
          return;
        }

        const viewH = wrap.clientHeight || 540;
        const totalH = total * estRowH;
        const maxScroll = Math.max(0, totalH - viewH);
        const scrollTop = Math.min(Math.max(0, wrap.scrollTop), maxScroll);
        const start = Math.max(0, Math.floor(scrollTop / estRowH) - overscan);
        const visibleCount = Math.ceil(viewH / estRowH) + overscan * 2;
        const end = Math.min(total, start + visibleCount);

        if (!force && start === lastStart && end === lastEnd) return;
        lastStart = start;
        lastEnd = end;

        const topPx = Math.round(start * estRowH);
        const bottomPx = Math.round(Math.max(0, (total - end) * estRowH));
        const parts = [];
        if (topPx > 0) {
          parts.push('<tr class="vscroll-spacer" aria-hidden="true"><td colspan="' + colCount + '" style="height:' + topPx + 'px;"></td></tr>');
        }
        for (let i = start; i < end; i++) {
          parts.push(renderRowFn(items[i], i));
        }
        if (bottomPx > 0) {
          parts.push('<tr class="vscroll-spacer" aria-hidden="true"><td colspan="' + colCount + '" style="height:' + bottomPx + 'px;"></td></tr>');
        }
        tbody.innerHTML = parts.join("");

        if (start === 0 && end >= 6) {
          const sampleRows = tbody.querySelectorAll("tr:not(.vscroll-spacer)");
          if (sampleRows.length >= 6) {
            let sumH = 0;
            const n = Math.min(sampleRows.length, 10);
            for (let j = 0; j < n; j++) sumH += sampleRows[j].getBoundingClientRect().height || estRowH;
            const measured = Math.round(sumH / n);
            if (measured >= 36 && measured <= 140 && Math.abs(measured - estRowH) >= 3) {
              estRowH = measured;
              const nextBottom = Math.round(Math.max(0, (total - end) * estRowH));
              const lastTr = tbody.lastElementChild;
              if (lastTr && lastTr.classList.contains("vscroll-spacer") && lastTr.firstElementChild) {
                lastTr.firstElementChild.style.height = nextBottom + "px";
              }
            }
          }
        }
      }

      return {
        setData(nextItems, nextRenderRow, nextEmptyHtml, setOpts) {
          items = Array.isArray(nextItems) ? nextItems : [];
          renderRowFn = nextRenderRow;
          emptyHtml = nextEmptyHtml || "";
          if (setOpts && setOpts.resetScroll) {
            const wrap = $(wrapId);
            if (wrap) wrap.scrollTop = 0;
          }
          paint(true);
        },
        refresh(force) {
          paint(Boolean(force));
        },
        getStats() {
          const tbody = $(tbodyId);
          return {
            total: items.length,
            rendered: tbody ? tbody.querySelectorAll("tr:not(.vscroll-spacer)").length : 0,
            estRowH
          };
        }
      };
    }
    window.__vscrollRegistry = {};
    function fmt(n) { return Number(n || 0).toLocaleString("en-US"); }
    // Friendly token counts: 1.2万 / 3.4亿 (zh) or 12.3K / 3.4M (en); full number stays in hover title.
    function fmtTok(n) {
      const v = Number(n || 0), a = Math.abs(v);
      if (currentLang === "en") {
        if (a >= 999950000) return String(Number((v / 1000000000).toFixed(2))) + "B";
        if (a >= 999950) return String(Number((v / 1000000).toFixed(2))) + "M";
        if (a >= 1000) return String(Number((v / 1000).toFixed(1))) + "K";
        return fmt(v);
      }
      if (a >= 99995000) return String(Number((v / 100000000).toFixed(2))) + "亿";
      if (a >= 10000) return String(Number((v / 10000).toFixed(a >= 1000000 ? 1 : 2))) + "万";
      return fmt(v);
    }
    function tokSpan(n, extraStyle) {
      return '<span title="' + esc(fmt(n)) + '"' + (extraStyle ? ' style="' + extraStyle + '"' : '') + '>' + fmtTok(n) + '</span>';
    }
    // Clean international compact units (32.9K / 1.2M) for aligned telemetry tables
    function fmtTokCompact(n) {
      const v = Number(n || 0), a = Math.abs(v);
      if (a >= 999950000) return String(Number((v / 1000000000).toFixed(2))) + "B";
      if (a >= 999950) return String(Number((v / 1000000).toFixed(2))) + "M";
      if (a >= 1000) return String(Number((v / 1000).toFixed(a >= 100000 ? 0 : 1))) + "K";
      return fmt(v);
    }
    function renderModePillHtml(mode) {
      if (mode === "parked_tool_resume") {
        return '<span class="pill pill-blue">' + esc(tr("同连接续传", "Tool Resume")) + '</span>';
      }
      if (mode === "warm_incremental") {
        return '<span class="pill pill-blue">' + esc(tr("增量复用", "Incremental")) + '</span>';
      }
      if (mode === "incognito") {
        return '<span class="pill pill-ok">' + esc(tr("无痕隐私", "Incognito")) + '</span>';
      }
      if (mode === "cloud") {
        return '<span class="pill pill-warn">' + esc(tr("云端留存", "Cloud Saved")) + '</span>';
      }
      if (mode) {
        return '<span class="pill">' + esc(execModeLabel(mode)) + '</span>';
      }
      return "";
    }
    function renderLatencyCellHtml(ttftMs, durationMs) {
      const hasDur = durationMs != null && Number.isFinite(Number(durationMs));
      const hasTtft = ttftMs != null && Number.isFinite(Number(ttftMs));
      if (!hasDur && !hasTtft) {
        return '<td class="num-col mono"><span class="tok-sub-muted">—</span></td>';
      }
      const durSec = hasDur ? Number(durationMs) / 1000 : null;
      const durText = durSec != null ? durSec.toFixed(2) + "s" : "—";
      const ttftText = hasTtft ? (Number(ttftMs) / 1000).toFixed(2) + "s" : "—";
      const latCls = durSec != null && durSec >= 45 ? " very-slow" : durSec != null && durSec >= 15 ? " slow" : "";
      const tip = tr("总耗时 ", "Total ") + durText + " · " + tr("首包 ", "TTFT ") + ttftText;
      return '<td class="num-col mono" title="' + esc(tip) + '">' +
        '<div class="cell-stack align-right">' +
          '<div class="lat-main' + latCls + '">' + durText + '</div>' +
          '<div class="lat-sub">' + esc(tr("首包 ", "TTFT ")) + ttftText + '</div>' +
        '</div></td>';
    }
    function renderTokenCellHtml(inputTok, cacheReadTok, cacheWriteTok, outputTok) {
      const safeNum = (v) => { const n = Number(v || 0); return Number.isFinite(n) && n > 0 ? n : 0; };
      const inp = safeNum(inputTok);
      const cr = safeNum(cacheReadTok);
      const cw = safeNum(cacheWriteTok);
      const out = safeNum(outputTok);
      const promptTotal = inp + cr + cw;
      const grandTotal = promptTotal + out;
      if (grandTotal <= 0) {
        return '<td class="num-col mono"><span class="tok-sub-muted">—</span></td>';
      }
      const tipParts = [
        tr("新输入: ", "Input: ") + fmt(inp),
        ...(cr > 0 ? [tr("缓存命中: ", "Cache read: ") + fmt(cr)] : []),
        ...(cw > 0 ? [tr("缓存写入: ", "Cache write: ") + fmt(cw)] : []),
        tr("输出: ", "Output: ") + fmt(out),
        tr("总计: ", "Total: ") + fmt(grandTotal)
      ];
      let subHtml = "";
      if (cr > 0 && promptTotal > 0) {
        const hitPct = Math.min(99, Math.max(1, Math.round((cr / promptTotal) * 100)));
        subHtml = '<div class="tok-cache-sub">' + esc(tr("缓存 ", "Cache ")) + hitPct + '% · ' + fmtTokCompact(cr) + '</div>';
      } else if (cw > 0) {
        subHtml = '<div class="tok-sub-muted">' + esc(tr("缓写 ", "Write ")) + fmtTokCompact(cw) + '</div>';
      } else {
        subHtml = '<div class="tok-sub-muted">' + esc(tr("总计 ", "Total ")) + fmtTokCompact(grandTotal) + '</div>';
      }
      return '<td class="num-col mono" title="' + esc(tipParts.join(" · ")) + '">' +
        '<div class="cell-stack align-right">' +
          '<div class="tok-main"><span class="tok-in">' + fmtTokCompact(promptTotal) + '</span><span class="tok-arrow">→</span><span class="tok-out">' + fmtTokCompact(out) + '</span></div>' +
          subHtml +
        '</div></td>';
    }

    function barColor(used) {
      if (used == null) return "var(--fg-faint)";
      if (used >= 90) return "var(--err)";
      if (used >= 70) return "var(--warn)";
      return "var(--ok)";
    }


    async function api(path, opts = {}) {
      const headers = Object.assign({ "Content-Type": "application/json", "X-Console-CSRF": "1", "X-Console-Lang": currentLang }, opts.headers || {});
      if (sessionBearer) headers["Authorization"] = "Bearer " + sessionBearer;
      const res = await fetch(basePath + path, Object.assign({ credentials: "same-origin" }, opts, { headers }));
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        showLoginGate();
        throw new Error((data.error && data.error.message) || tr("登录会话已过期", "Session expired"));
      }
      if (!res.ok) {
        throw new Error((data.error && data.error.message) || ("HTTP " + res.status));
      }
      return data;
    }

    let isInitialSetupMode = false;
    function applyLoginGateMode(setupMode) {
      isInitialSetupMode = Boolean(setupMode);
      const confirmEl = $("loginPwdConfirmInput");
      if (isInitialSetupMode) {
        if ($("loginGateTitle")) $("loginGateTitle").textContent = tr("初始化 aws-quick-admin", "Initialize aws-quick-admin");
        if ($("loginGateDesc")) $("loginGateDesc").textContent = tr("首次部署请设置管理员访问密码（至少 8 位），设置完成后自动保存并进入控制台。", "First-time setup: create an administrator password (min 8 chars) to secure your console.");
        $("loginPwdInput").placeholder = tr("设置管理员密码（至少 8 位）", "Create admin password (min 8 chars)");
        $("loginPwdInput").setAttribute("autocomplete", "new-password");
        if (confirmEl) {
          confirmEl.style.display = "block";
          confirmEl.required = true;
          confirmEl.placeholder = tr("再次确认管理员密码", "Confirm admin password");
        }
        $("loginSubmitBtn").textContent = tr("初始化密码并进入控制台", "Set Password & Continue");
      } else {
        if ($("loginGateTitle")) $("loginGateTitle").textContent = "aws-quick-admin";
        if ($("loginGateDesc")) $("loginGateDesc").textContent = tr("输入管理员访问密码以解锁多账号调度、模型权限、实时日志与额度中心。", "Enter your administrator password to access multi-account routing, models, logs, and quotas.");
        $("loginPwdInput").placeholder = tr("管理员密码", "Admin password");
        $("loginPwdInput").setAttribute("autocomplete", "current-password");
        if (confirmEl) {
          confirmEl.style.display = "none";
          confirmEl.required = false;
          confirmEl.value = "";
        }
        $("loginSubmitBtn").textContent = tr("验证并进入控制台", "Sign In");
      }
    }

    function showLoginGate(errMsg = "") {
      $("appShell").style.display = "none";
      $("loginGate").style.display = "flex";
      $("loginErrText").textContent = errMsg;
      setTimeout(() => $("loginPwdInput").focus(), 50);
    }

    function showConsole() {
      $("loginGate").style.display = "none";
      $("appShell").style.display = "grid";
    }

    const tabTitles = {
      overview: () => tr("总览监控", "Overview"),
      logs: () => tr("实时请求日志", "Request Logs"),
      credentials: () => tr("凭证与额度池", "Credentials & Quotas"),
      clientkeys: () => tr("网关子密钥管理", "Client Sub-Keys"),
      models: () => tr("模型权限管理", "Model Access"),
      routing: () => tr("路由与亲和策略", "Routing & Affinity")
    };

    function switchTab(tab) {
      activeTab = tab;
      if (tabTitles[tab]) { try { localStorage.setItem("aq_active_tab", tab); } catch {} }
      document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === tab));
      document.querySelectorAll(".view-pane").forEach((p) => p.classList.toggle("active", p.id === "pane-" + tab));
      $("topbarTitle").textContent = tabTitles[tab] ? tabTitles[tab]() : tr("控制台", "Console");
      if (tab === "logs") {
        if (dirtyTabs.logs && typeof renderLogsTable === "function") {
          dirtyTabs.logs = false;
          renderLogsTable();
        } else if (window.__vscrollRegistry.logs) {
          window.__vscrollRegistry.logs.refresh(true);
        }
        fetchLogs();
      }
      if (tab === "credentials") {
        if (dirtyTabs.credentials && typeof renderCredTable === "function") {
          dirtyTabs.credentials = false;
          renderCredTable();
        } else if (window.__vscrollRegistry.credentials) {
          window.__vscrollRegistry.credentials.refresh(true);
        }
      }
      if (tab === "models") loadModelsCatalog();
      if (tab === "clientkeys") {
        if (dirtyTabs.clientkeys && typeof renderClientKeysTable === "function") {
          dirtyTabs.clientkeys = false;
          renderClientKeysTable();
        } else if (window.__vscrollRegistry.clientkeys) {
          window.__vscrollRegistry.clientkeys.refresh(true);
        }
        loadClientKeys();
        loadModelsCatalog();
      }
    }

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.onclick = () => switchTab(btn.getAttribute("data-tab"));
    });

    window.jumpToAccountLogs = (slotId) => {
      $("logAccountFilter").value = slotId;
      syncSelectUi($("logAccountFilter"));
      switchTab("logs");
      renderLogsTable();
    };

    window.jumpToAnomalyLogs = (filterVal) => {
      const target = String(filterVal || "error");
      if ($("logSearchInput")) $("logSearchInput").value = "";
      if ($("logAccountFilter")) {
        $("logAccountFilter").value = "all";
        syncSelectUi($("logAccountFilter"));
      }
      if ($("logFilterSelect")) {
        $("logFilterSelect").value = target;
        syncSelectUi($("logFilterSelect"));
      }
      if (openTraceId && typeof window.closeTraceDrawer === "function") window.closeTraceDrawer();
      switchTab("logs");
      renderLogsTable();
      if (typeof fetchLogs === "function") fetchLogs();
    };

    let lastAccountFilterSig = "";
    function updateAccountFilterDropdown(pool) {
      const sel = $("logAccountFilter");
      if (!sel) return;
      const sig = currentLang + "|" + pool.map((s) => s.slotId + ":" + (s.label || s.maskedKey || "")).join(",");
      if (sig === lastAccountFilterSig) return;
      lastAccountFilterSig = sig;
      const prev = sel.value || "all";
      const parts = ['<option value="all">' + esc(tr("全部执行账号", "All Accounts")) + '</option>'];
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        const title = (s.label ? (s.label + " (" + s.maskedKey + ")") : s.maskedKey);
        parts.push('<option value="' + esc(s.slotId) + '">' + esc(title) + '</option>');
      }
      sel.innerHTML = parts.join("");
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
      if (typeof syncSelectUi === "function") syncSelectUi(sel);
    }

    function renderQuotaCell(poolObj) {
      const rem = poolObj && poolObj.remainingPercent != null ? poolObj.remainingPercent : null;
      if (rem === null) return '<span style="color:var(--fg-faint);" title="' + esc(tr("点击同步最新额度获取", "Click Sync Quotas to fetch")) + '">—</span>';
      const used = Math.max(0, Math.min(100, 100 - rem));
      return '<div class="qbar-cell" title="' + esc(tr("已用 ", "Used ") + used.toFixed(1) + tr("% · 剩余 ", "% · left ") + rem.toFixed(1) + '%') + '">' +
        '<div class="qbar-top"><span class="mono">' + used.toFixed(1) + '%</span><span class="qbar-rem">' + esc(tr("剩余 ", "Left ")) + rem.toFixed(1) + '%</span></div>' +
        '<div class="qbar-track"><div class="qbar-fill" style="width:' + used + '%;background:' + barColor(used) + ';"></div></div>' +
      '</div>';
    }

    function renderBotCell(bot) {
      if (!bot) return '<span style="color:var(--fg-faint);">—</span>';
      if (!bot.hasLimit) return '<span style="color:var(--fg-muted);">' + esc(tr("无 Bot 额度", "No Bot Quota")) + '</span>';
      const rem = bot.remainingPercent;
      return '<div class="bot-stack">' + renderQuotaCell({ remainingPercent: rem }) + (bot.resetAt ? '<div style="font-size:11px;color:var(--fg-muted);margin-top:2px;">' + esc(tr("重置 ", "Resets ")) + esc(new Date(bot.resetAt).toLocaleDateString()) + '</div>' : '') + '</div>';
    }

    const CRED_STATUS_DEFS = [
      { key: "healthy", dot: "dot-ok", pill: "st-healthy", zh: "在线可用", en: "Healthy" },
      { key: "cooldown", dot: "dot-warn", pill: "st-cooldown", zh: "短时冷却", en: "Cooldown" },
      { key: "monthly_exhausted", dot: "dot-orange", pill: "st-monthly", zh: "月度耗尽", en: "Monthly Exhausted" },
      { key: "token_revoked", dot: "dot-revoked", pill: "st-revoked", zh: "令牌失效", en: "Token Revoked" },
      { key: "account_suspended", dot: "dot-err", pill: "st-suspended", zh: "风控冻结", en: "Suspended" },
      { key: "manual_disabled", dot: "dot-off", pill: "st-disabled", zh: "手动停用", en: "Manual Disabled" }
    ];

    function classifySlotStatus(slot) {
      if (!slot) return "manual_disabled";
      const reason = String(slot.autoDisabledReason || "");
      const syncErr = String(slot.lastSyncError || "");
      const combinedErr = reason + " " + syncErr;
      if (
        slot.authFailureCategory === "account_suspended" ||
        /sso-oauth:CreateToken|anonymous is not authorized to perform:\\s*sso-oauth|account\\s+(?:is\\s+)?(?:suspended|on\\s+hold)/i.test(combinedErr)
      ) {
        return "account_suspended";
      }
      if (
        slot.authFailureCategory === "token_revoked" ||
        slot.autoDisabledKind === "auth" ||
        /invalid_grant|invalid refresh token|re-?authorize|authorization expired/i.test(combinedErr)
      ) {
        return "token_revoked";
      }
      const q = slot.quota || {};
      const monthlyPct = q.premiumApiPool && q.premiumApiPool.usedPercent != null ? Number(q.premiumApiPool.usedPercent) : null;
      if (
        q.apiPoolExhausted === true ||
        (monthlyPct != null && Number.isFinite(monthlyPct) && monthlyPct >= 99.9) ||
        /Monthly 10h pool/i.test(reason)
      ) {
        return "monthly_exhausted";
      }
      if (
        q.autoPoolExhausted === true ||
        (slot.cooldownRemainingMs || 0) > 0 ||
        slot.autoDisabledKind === "quota" ||
        /Session burst pool|usage limit|quota[_ ]exhausted/i.test(reason)
      ) {
        return "cooldown";
      }
      if (!slot.enabled) return "manual_disabled";
      return "healthy";
    }

    function renderStatusDot(slot) {
      const cat = classifySlotStatus(slot);
      if (cat === "account_suspended") {
        return '<span class="status-pill st-suspended" title="' + esc(tr("AWS 账户已被风控冻结 (403 Account on Hold / sso-oauth:CreateToken)，无法续期，建议直接删除", "AWS Account suspended / on hold (403 sso-oauth:CreateToken). Cannot refresh; safe to delete.")) + '"><span class="dot dot-err"></span>' + esc(tr("风控冻结", "Suspended")) + '</span>';
      }
      if (cat === "token_revoked") {
        return '<span class="status-pill st-revoked" title="' + esc(tr("OAuth 刷新令牌已吊销或过期 (400 invalid_grant)，可点击右侧「重登救活」重新授权", "OAuth refresh token revoked/expired (400 invalid_grant). Click Re-auth to recover.")) + '"><span class="dot dot-revoked"></span>' + esc(tr("令牌失效", "Token Revoked")) + '</span>';
      }
      if (cat === "monthly_exhausted") {
        return '<span class="status-pill st-monthly" title="' + esc(tr("月度 10h 额度池已用尽，等待计费周期重置后自动恢复", "Monthly 10h quota pool exhausted; waiting for cycle reset.")) + '"><span class="dot dot-orange"></span>' + esc(tr("月度耗尽", "Monthly Full")) + '</span>';
      }
      if (cat === "cooldown") {
        const cdStr = slot.cooldownRemainingMs > 0 ? (" " + Math.ceil(slot.cooldownRemainingMs / 1000) + "s") : "";
        return '<span class="status-pill st-cooldown" title="' + esc(tr("短时 5h 窗口限额或 429 限流冷却中，结束后自动恢复", "5h burst window or rate-limit cooldown; recovers automatically.")) + '"><span class="dot dot-warn"></span>' + esc(tr("短时冷却", "Cooldown") + cdStr) + '</span>';
      }
      if (cat === "manual_disabled") {
        return '<span class="status-pill st-disabled" title="' + esc(tr("管理员手动停用，当前不参与调度", "Manually disabled by admin; excluded from routing.")) + '"><span class="dot dot-off"></span>' + esc(tr("手动停用", "Disabled")) + '</span>';
      }
      return '<span class="status-pill st-healthy"><span class="dot dot-ok"></span>' + esc(tr("在线可用", "Online")) + '</span>';
    }

    // ==================== OVERVIEW (ledger-backed charts) ====================
    const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
    const savedOvRange = lsGet("aq_ov_range");
    let ovRange = (savedOvRange === "today" || savedOvRange === "7d" || savedOvRange === "30d") ? savedOvRange : "today";
    if (ovRange !== "today") {
      document.querySelectorAll("#ovRangeSeg button").forEach((b) => b.classList.toggle("active", b.getAttribute("data-arg") === ovRange));
    }
    let ovDistMode = "model";
    const OV_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#a855f7", "#ef4444", "#06b6d4", "#84cc16", "#8e8e96"];

    function ovEmpty(msg) { return '<div class="ov-empty">' + esc(msg || tr("暂无数据", "No data")) + '</div>'; }

    function showOvTip(ev, html) {
      const tip = $("ovTip");
      if (!tip) return;
      tip.innerHTML = html;
      tip.classList.add("show");
      const pad = 14;
      const w = tip.offsetWidth || 180, h = tip.offsetHeight || 70;
      const left = Math.min(window.innerWidth - w - pad, ev.clientX + 14);
      const top = Math.max(pad, ev.clientY - h - 10);
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    }
    function hideOvTip() {
      const tip = $("ovTip");
      if (tip) tip.classList.remove("show");
    }
    let activeChipTipEl = null;
    function showChipTipForEl(el) {
      const tip = $("ovTip");
      if (!tip || !el) return;
      const heading = el.getAttribute("data-tip-title") || "";
      const val = el.getAttribute("data-tip-val") || "";
      if (!heading && !val) return;
      tip.innerHTML =
        (heading ? '<div style="font-size:11px;font-weight:600;color:var(--fg);margin-bottom:2px;">' + esc(heading) + '</div>' : '') +
        '<div class="mono" style="font-size:11px;color:var(--fg-muted);word-break:break-all;max-width:300px;">' + esc(val) + '</div>';
      tip.classList.add("show");
      const r = el.getBoundingClientRect();
      const pad = 12;
      const w = tip.offsetWidth || 200;
      const h = tip.offsetHeight || 44;
      const left = Math.max(pad, Math.min(window.innerWidth - w - pad, r.left + r.width / 2 - w / 2));
      const top = r.top - h - 8 >= pad ? (r.top - h - 8) : (r.bottom + 8);
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    }
    document.addEventListener("pointerover", (ev) => {
      const el = ev.target && ev.target.closest ? ev.target.closest("[data-tip-val]") : null;
      if (!el || el === activeChipTipEl) return;
      activeChipTipEl = el;
      showChipTipForEl(el);
    });
    document.addEventListener("pointerout", (ev) => {
      if (!activeChipTipEl) return;
      const rel = ev.relatedTarget;
      if (rel && activeChipTipEl.contains(rel)) return;
      const next = rel && rel.closest ? rel.closest("[data-tip-val]") : null;
      if (next) {
        activeChipTipEl = next;
        showChipTipForEl(next);
      } else {
        activeChipTipEl = null;
        hideOvTip();
      }
    });
    window.addEventListener("scroll", () => {
      if (activeChipTipEl) { activeChipTipEl = null; hideOvTip(); }
    }, { capture: true, passive: true });

    function ovDonut(rows) {
      const total = rows.reduce((a, r) => a + (Number(r.totalTokens) || 0), 0);
      if (!rows.length || total <= 0) return ovEmpty(tr("该时间段内暂无调用", "No requests in this range"));
      const S = 156, CX = 78, CY = 78, R = 57, C = 2 * Math.PI * R;
      const gap = rows.length > 1 ? 2.2 : 0;
      let off = 0;
      const arcs = rows.map((r, i) => {
        const tok = Number(r.totalTokens) || 0;
        const fullLen = (tok / total) * C;
        const drawLen = Math.max(1.5, fullLen - gap);
        const color = OV_COLORS[i % OV_COLORS.length];
        const el = '<circle class="ov-donut-arc" data-idx="' + i + '" cx="' + CX + '" cy="' + CY + '" r="' + R + '" fill="none" stroke="' + color + '" stroke-width="20" stroke-dasharray="' + drawLen.toFixed(2) + ' ' + (C - drawLen).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '" transform="rotate(-90 ' + CX + ' ' + CY + ')"/>';
        off += fullLen;
        return el;
      }).join("");
      const legend = rows.map((r, i) => {
        const tok = Number(r.totalTokens) || 0;
        const pct = (tok / total * 100).toFixed(1) + "%";
        const color = OV_COLORS[i % OV_COLORS.length];
        return '<div class="ov-dl-row" data-idx="' + i + '">' +
          '<span class="ov-sw" style="background:' + color + '"></span>' +
          '<span class="ov-dl-nm mono" title="' + esc(r.name || "—") + '">' + esc(r.name || "—") + '</span>' +
          '<span class="ov-dl-req">' + fmt(r.requests) + tr(" 次", " reqs") + '</span>' +
          '<span class="ov-dl-tok mono">' + fmtTok(tok) + ' · ' + pct + '</span>' +
          '</div>';
      }).join("");
      return '<div class="ov-donut-wrap">' +
        '<svg width="' + S + '" height="' + S + '" viewBox="0 0 ' + S + ' ' + S + '">' +
        '<circle cx="' + CX + '" cy="' + CY + '" r="' + R + '" fill="none" stroke="var(--subtle)" stroke-width="20"/>' +
        arcs +
        '<text id="ovDonutVal" x="' + CX + '" y="' + (CY - 2) + '" text-anchor="middle" font-size="16" font-weight="600" fill="var(--fg)">' + esc(fmtTok(total)) + '</text>' +
        '<text id="ovDonutSub" x="' + CX + '" y="' + (CY + 16) + '" text-anchor="middle" font-size="10.5" fill="var(--fg-muted)">' + esc(tr("总 Tokens", "total tokens")) + '</text>' +
        '</svg>' +
        '<div class="ov-donut-legend">' + legend + '</div></div>';
    }

    function bindOvDonutHover(rows) {
      const box = $("ovDonut");
      if (!box || !rows.length) return;
      const total = rows.reduce((a, r) => a + r.totalTokens, 0);
      if (total <= 0) return;
      const arcs = Array.from(box.querySelectorAll(".ov-donut-arc"));
      const items = Array.from(box.querySelectorAll(".ov-dl-row"));
      const valEl = $("ovDonutVal"), subEl = $("ovDonutSub");
      const activate = (idx, ev) => {
        arcs.forEach((a, i) => {
          a.style.opacity = i === idx ? "1" : "0.28";
          a.setAttribute("stroke-width", i === idx ? "24" : "20");
        });
        items.forEach((it, i) => {
          it.classList.toggle("is-hot", i === idx);
          it.style.opacity = i === idx ? "1" : "0.55";
        });
        const r = rows[idx];
        const pct = (r.totalTokens / total * 100).toFixed(1) + "%";
        if (valEl) valEl.textContent = fmtTok(r.totalTokens);
        if (subEl) subEl.textContent = pct;
        if (ev) {
          const color = OV_COLORS[idx % OV_COLORS.length];
          showOvTip(ev,
            '<div class="ov-tip-hdr mono"><span class="ov-sw" style="display:inline-block;background:' + color + ';margin-right:6px;"></span>' + esc(r.name) + '</div>' +
            '<div class="ov-tip-row"><span class="ov-tip-k">Tokens</span><span>' + fmt(r.totalTokens) + ' (' + pct + ')</span></div>' +
            '<div class="ov-tip-row"><span class="ov-tip-k">' + tr("请求数", "Requests") + '</span><span>' + fmt(r.requests) + '</span></div>'
          );
        }
      };
      const reset = () => {
        arcs.forEach((a) => { a.style.opacity = "1"; a.setAttribute("stroke-width", "20"); });
        items.forEach((it) => { it.classList.remove("is-hot"); it.style.opacity = "1"; });
        if (valEl) valEl.textContent = fmtTok(total);
        if (subEl) subEl.textContent = tr("总 Tokens", "total tokens");
        hideOvTip();
      };
      arcs.concat(items).forEach((el) => {
        const idx = Number(el.getAttribute("data-idx"));
        el.addEventListener("mouseenter", (ev) => activate(idx, ev));
        el.addEventListener("mousemove", (ev) => activate(idx, ev));
        el.addEventListener("mouseleave", reset);
      });
    }

    function ovTrendLabel(t, hours) {
      const d = new Date(t);
      if (!Number.isFinite(d.getTime())) return typeof t === "string" && t.trim() ? t.trim() : "—";
      const p = (n) => String(n).padStart(2, "0");
      if (hours === 1) return p(d.getHours()) + ":00";
      if (hours === 6) return p(d.getMonth() + 1) + "/" + p(d.getDate()) + " " + p(d.getHours()) + "h";
      return p(d.getMonth() + 1) + "/" + p(d.getDate());
    }

    function ovTrend(points, hours) {
      const sum = points.reduce((a, q) => a + q.inputTokens + q.cacheReadTokens + q.outputTokens, 0);
      if (!points.length || sum <= 0) return ovEmpty(tr("该时间段内暂无调用", "No requests in this range"));
      const W = 600, H = 200, L = 66, B = 24, T = 10, Rm = 24;
      const series = [
        { k: "inputTokens", c: "#3b82f6", n: tr("输入", "Input") },
        { k: "cacheReadTokens", c: "#10b981", n: tr("缓存读取", "Cache Read") },
        { k: "outputTokens", c: "#f59e0b", n: tr("输出", "Output") }
      ];
      const max = Math.max(1, ...points.map((q) => Math.max(q.inputTokens, q.cacheReadTokens, q.outputTokens)));
      const x = (i) => L + (points.length === 1 ? (W - L - Rm) / 2 : (i / (points.length - 1)) * (W - L - Rm));
      const y = (v) => T + (1 - v / max) * (H - T - B);
      let grid = "";
      for (let g = 0; g <= 3; g++) {
        const v = (max * g) / 3, yy = y(v);
        grid += '<line x1="' + L + '" x2="' + (W - Rm) + '" y1="' + yy.toFixed(1) + '" y2="' + yy.toFixed(1) + '" stroke="var(--border)" stroke-width="1"' + (g > 0 ? ' stroke-dasharray="3 3"' : '') + '/>' +
          '<text x="' + (L - 8) + '" y="' + (yy + 3.5).toFixed(1) + '" text-anchor="end" font-size="10.5" fill="var(--fg-muted)">' + esc(fmtTok(Math.round(v))) + '</text>';
      }
      const step = Math.max(1, Math.ceil(points.length / 6));
      let xl = "";
      points.forEach((q, i) => {
        if (i % step === 0 || i === points.length - 1) {
          if (i !== points.length - 1 && points.length - 1 - i < step * 0.45) return;
          xl += '<text x="' + x(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="10.5" fill="var(--fg-muted)">' + esc(ovTrendLabel(q.t, hours)) + '</text>';
        }
      });
      const baseY = y(0).toFixed(1);
      const lines = series.map((sr, si) => {
        const coords = points.map((q, i) => [x(i).toFixed(1), y(q[sr.k]).toFixed(1)]);
        const pts = coords.map((c) => c[0] + "," + c[1]).join(" ");
        const area = si < 2
          ? '<polygon points="' + coords[0][0] + ',' + baseY + ' ' + pts + ' ' + coords[coords.length - 1][0] + ',' + baseY + '" fill="' + sr.c + '" fill-opacity="0.07"/>'
          : '';
        return area + '<polyline points="' + pts + '" fill="none" stroke="' + sr.c + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
      }).join("");
      const hoverLayer = '<line id="ovTrendGuide" x1="0" x2="0" y1="' + T + '" y2="' + baseY + '" stroke="var(--fg-muted)" stroke-width="1" stroke-dasharray="3 3" style="display:none"/>' +
        series.map((sr, si) => '<circle id="ovTrendDot' + si + '" cx="0" cy="0" r="4" fill="' + sr.c + '" stroke="var(--panel)" stroke-width="1.5" style="display:none"/>').join("") +
        '<rect id="ovTrendHit" x="' + L + '" y="' + T + '" width="' + (W - L - Rm) + '" height="' + (H - T - B) + '" fill="transparent" style="cursor:crosshair"/>';
      $("ovTrendLegend").innerHTML = series.map((sr) => '<span><span class="ov-sw" style="display:inline-block;background:' + sr.c + ';margin-right:4px;"></span>' + sr.n + '</span>').join("");
      return '<svg viewBox="0 0 ' + W + ' ' + H + '">' + grid + xl + lines + hoverLayer + '</svg>';
    }

    function bindOvTrendHover(points, hours) {
      const hit = $("ovTrendHit");
      const svg = hit && hit.ownerSVGElement;
      if (!hit || !svg || !points.length) return;
      const W = 600, H = 200, L = 66, B = 24, T = 10, Rm = 24;
      const max = Math.max(1, ...points.map((q) => Math.max(q.inputTokens, q.cacheReadTokens, q.outputTokens)));
      const xAt = (i) => L + (points.length === 1 ? (W - L - Rm) / 2 : (i / (points.length - 1)) * (W - L - Rm));
      const yAt = (v) => T + (1 - v / max) * (H - T - B);
      const series = [
        { k: "inputTokens", c: "#3b82f6", n: tr("输入", "Input") },
        { k: "cacheReadTokens", c: "#10b981", n: tr("缓存读取", "Cache Read") },
        { k: "outputTokens", c: "#f59e0b", n: tr("输出", "Output") }
      ];
      const guide = $("ovTrendGuide");
      const dots = series.map((_, i) => $("ovTrendDot" + i));
      const onMove = (ev) => {
        const rect = svg.getBoundingClientRect();
        if (!rect.width) return;
        const svgX = ((ev.clientX - rect.left) / rect.width) * W;
        const ratio = Math.max(0, Math.min(1, (svgX - L) / (W - L - Rm)));
        const idx = points.length === 1 ? 0 : Math.round(ratio * (points.length - 1));
        const q = points[idx];
        const px = xAt(idx).toFixed(1);
        if (guide) { guide.setAttribute("x1", px); guide.setAttribute("x2", px); guide.style.display = ""; }
        dots.forEach((d, si) => {
          if (!d) return;
          d.setAttribute("cx", px);
          d.setAttribute("cy", yAt(q[series[si].k]).toFixed(1));
          d.style.display = "";
        });
        showOvTip(ev,
          '<div class="ov-tip-hdr mono">' + esc(ovTrendLabel(q.t, hours)) + '</div>' +
          series.map((sr) =>
            '<div class="ov-tip-row"><span class="ov-tip-k"><span class="ov-sw" style="background:' + sr.c + '"></span>' + sr.n + '</span><span>' + fmtTok(q[sr.k]) + '</span></div>'
          ).join("")
        );
      };
      const onLeave = () => {
        if (guide) guide.style.display = "none";
        dots.forEach((d) => { if (d) d.style.display = "none"; });
        hideOvTip();
      };
      hit.addEventListener("mouseenter", onMove);
      hit.addEventListener("mousemove", onMove);
      hit.addEventListener("mouseleave", onLeave);
    }


    function convDotIdx(conv) {
      let h = 2166136261;
      const s = String(conv || "");
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0) % 8;
    }

    function fmtCtxWinShort(w) {
      const n = Number(w || 0);
      if (!n) return "";
      if (n >= 1000000 && n % 1000000 === 0) return (n / 1000000) + "M";
      if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
      if (n >= 1000) return Math.round(n / 1000) + "K";
      return String(n);
    }

    function buildRequestLogRowHtml(row) {
      const d = new Date(row.ts);
      const now = new Date();
      const sameDay = !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      const p2 = (n) => String(n).padStart(2, "0");
      const timeText = Number.isNaN(d.getTime())
        ? "—"
        : sameDay
          ? d.toLocaleTimeString()
          : (p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()));

      const stHtml = row.isRunning
        ? '<span class="status-line" style="color:var(--warn);"><span class="dot dot-pulse"></span>' + esc(tr("生成中", "Running")) + '</span>'
        : row.isError
          ? (Number(row.httpStatus) === 499
            ? '<span class="status-line" style="color:var(--fg-muted);" title="' + esc(tr("客户端主动断开连接（如测活探针首包断连或取消生成），非网关故障", "Client closed connection early (e.g. health probe or user cancelled), not a gateway error")) + '"><span class="dot dot-off"></span>499</span>'
            : '<span class="status-line" style="color:var(--err);"><span class="dot dot-err"></span>' + esc(String(row.httpStatus || "ERR")) + '</span>')
          : '<span class="status-line"><span class="dot dot-ok"></span>' + esc(String(row.httpStatus || 200)) + '</span>';

      const routedShort = row.routedModel ? String(row.routedModel).replace(/^us\\.anthropic\\./, "") : "";
      const routedLow = routedShort.toLowerCase();
      const routedCls = routedLow.includes("opus")
        ? "routed-opus"
        : routedLow.includes("sonnet")
          ? "routed-sonnet"
          : routedLow.includes("haiku")
            ? "routed-haiku"
            : "routed-other";
      const routedPillHtml = routedShort ? '<span class="routed-pill ' + routedCls + '">→ ' + esc(routedShort) + '</span>' : "";

      const protoParts = [];
      if (row.protocol) protoParts.push(esc(row.protocol));
      protoParts.push(row.stream ? "SSE" : "JSON");
      if (row.client && row.client !== "unknown") protoParts.push(esc(row.client));
      else if (row.client === "unknown" && !row.protocol) protoParts.push("unknown");
      if (row.clientKeyName && row.clientKeyName !== "-") protoParts.push(esc(row.clientKeyName));
      if (row.clientIp && row.clientIp !== "-") protoParts.push(esc(row.clientIp));

      const modeBadge = renderModePillHtml(row.execMode);
      const acctMetaParts = [];
      if (modeBadge) acctMetaParts.push(modeBadge);
      if (row.usedProxy) acctMetaParts.push('<span>' + esc(tr("代理", "Proxy")) + '</span>');
      if (row.accountGroup) acctMetaParts.push('<span>' + esc(tr("组:", "Grp:") + row.accountGroup) + '</span>');
      if (row.accountFailoverCount > 0) acctMetaParts.push('<span style="color:var(--warn);">' + esc(tr("切号×", "Failover ×") + row.accountFailoverCount) + '</span>');

      const ctxWin = Number(row.contextWindow || 0);
      const ctxTot = Number(row.totalTokens || 0) || ((Number(row.inputTokens || 0)) + (Number(row.outputTokens || 0)) + (Number(row.cacheReadTokens || 0)) + (Number(row.cacheWriteTokens || 0)));
      const ctxPct = typeof row.contextPercent === "number" && Number.isFinite(row.contextPercent) && row.contextPercent > 0
        ? row.contextPercent
        : (ctxWin > 0 && ctxTot > 0 ? Math.round((ctxTot / ctxWin) * 1000) / 10 : null);

      const sigItems = [];
      let sigUsedPx = 0;
      const SIG_GAP_PX = 4;
      const SIG_BUDGET_PX = 242;
      const SIG_PLUS_PX = 24;
      const estSigPillPx = (txt) => {
        let w = 10;
        const s = String(txt || "");
        for (let i = 0; i < s.length; i++) {
          const c = s.charCodeAt(i);
          const ch = s[i];
          if (c >= 0x4e00 && c <= 0x9fff) w += 10.8;
          else if (ch === " " || ch === "·" || ch === "i" || ch === "l" || ch === "t" || ch === "I") w += 3.5;
          else if (ch === "×" || ch === "→" || ch === "m" || ch === "w" || ch === "M" || ch === "W") w += 7.6;
          else if (c >= 65 && c <= 90) w += 6.9;
          else w += 5.7;
        }
        return Math.ceil(w);
      };
      const hasCtxMeter = Boolean(ctxPct != null && Number.isFinite(ctxPct) && (ctxWin > 0 || ctxTot > 0));
      if (hasCtxMeter) {
        const displayPct = Math.min(100, Math.max(0, ctxPct));
        const lvl = displayPct >= 80 ? " err" : displayPct >= 65 ? " warn" : "";
        const ringCirc = 34.56;
        const clampedPct = Math.min(100, Math.max(2, displayPct));
        const ringOffset = (ringCirc * (1 - clampedPct / 100)).toFixed(2);
        const pctStr = displayPct.toFixed(1) + "%";
        const ctxTitle = tr("上下文窗口占用 ", "Context Window ") + pctStr + (ctxWin > 0 ? (" / " + fmtCtxWinShort(ctxWin)) : "") + (ctxTot > 0 ? (" (" + fmt(ctxTot) + " tokens)") : "") + (displayPct >= 80 ? tr(" · 建议新开线程", " · Consider new thread") : "");
        sigItems.push(
          '<span class="ctx-meter mono' + lvl + '" title="' + esc(ctxTitle) + '">' +
            '<svg class="ctx-ring" viewBox="0 0 16 16" aria-hidden="true">' +
              '<circle class="ctx-ring-bg" cx="8" cy="8" r="5.5"/>' +
              '<circle class="ctx-ring-fg" cx="8" cy="8" r="5.5" stroke-dasharray="34.56" stroke-dashoffset="' + ringOffset + '" transform="rotate(-90 8 8)"/>' +
            '</svg>' +
            '<span>' + pctStr + '</span>' +
          '</span>'
        );
        sigUsedPx = 10 + 13 + 4 + Math.ceil(pctStr.length * 6.8);
      }

      const pillCandidates = [];
      const nTools = Number(row.emittedToolCallsCount || 0);
      const hasPreload = typeof row.preloadMs === "number" && Number.isFinite(row.preloadMs) && row.preloadMs >= 0;
      const callTip = nTools > 0
        ? tr("本轮实际调用 " + nTools + " 次工具" + (row.toolCount > 0 ? ("（共挂载 " + row.toolCount + " 个）") : ""), "Invoked " + nTools + " tool(s) this turn" + (row.toolCount > 0 ? (" (" + row.toolCount + " attached)") : ""))
        : "";
      if (nTools > 0 && row.toolBridge === "native_outpost") {
        const bridgeTip = tr("原生 Outpost", "Native Outpost") + (hasPreload ? (" · " + Math.round(row.preloadMs) + "ms") : "");
        pillCandidates.push({
          cls: "pill pill-blue",
          text: tr("Outpost ×", "Outpost ×") + nTools,
          tip: bridgeTip + " · " + callTip,
          isWarn: false,
        });
      } else if (nTools > 0 && row.toolBridge === "xml") {
        pillCandidates.push({
          cls: "pill pill-blue",
          text: tr("XML ×", "XML ×") + nTools,
          tip: tr("XML 桥接", "XML Bridge") + " · " + callTip,
          isWarn: false,
        });
      } else if (nTools > 0) {
        pillCandidates.push({
          cls: "pill",
          text: tr("工具 ×", "Calls ×") + nTools,
          tip: callTip,
          isWarn: false,
        });
      } else if (row.toolBridge === "native_outpost") {
        const bridgeTip = tr("原生 Outpost", "Native Outpost") + (hasPreload ? (" · " + Math.round(row.preloadMs) + "ms") : "");
        pillCandidates.push({
          cls: "pill pill-blue",
          text: "Outpost",
          tip: bridgeTip,
          isWarn: false,
        });
      } else if (row.toolBridge === "xml") {
        pillCandidates.push({
          cls: "pill",
          text: "XML",
          tip: tr("XML 桥接", "XML Bridge"),
          isWarn: false,
        });
      }

      if (Array.isArray(row.recoveryEvents) && row.recoveryEvents.length > 0) {
        const recLabels = {
          oob_archive_retry: tr("长文本转附件重试", "Long-text OOB archive retry"),
          stochastic_filter_retry: tr("概率风控重试", "Stochastic filter retry"),
          builtin_filter_retry: tr("内置风控自愈重试", "Built-in filter retry"),
          content_filter_model_fallback: tr("审核拦截换模重试", "Filter model fallback"),
          content_filter_refusal_response: tr("审核转官方拒答", "Official refusal reply"),
          cloud_hijack_retry: tr("云端抢工具自愈重试", "Cloud-tool hijack retry"),
          soft_refusal_retry: tr("软拒答纠偏重试", "Soft-refusal correction retry"),
          native_tool_salvage: tr("原生工具参数零延迟抢救", "Native tool args salvaged (0-retry)"),
          approval_auto_denied: tr("自动拒绝云审批弹窗", "Cloud approval auto-denied"),
          oauth_refresh_retry: tr("OAuth 过期原地刷新重试", "OAuth 401 refresh retry"),
          conn_limit_retry: tr("单号并发上限清连重试", "Conn-limit eviction retry"),
          single_slot_transient_retry: tr("单号瞬断自愈重试", "Single-slot transient retry"),
          skill_preload_retry: tr("技能预加载重试", "Skill preload retry"),
        };
        const recTip = tr("本轮触发自愈/重试：", "Recovery events: ") + row.recoveryEvents.map((ev) => recLabels[ev] || String(ev)).join(" · ");
        pillCandidates.push({
          cls: "pill pill-warn",
          text: tr("自愈 ×", "Recovery ×") + row.recoveryEvents.length,
          tip: recTip,
          isWarn: true,
        });
      }
      if (row.warmFallbackToCold) {
        pillCandidates.push({
          cls: "pill pill-warn",
          text: tr("热转冷", "Warm→Cold"),
          tip: tr("热会话失效回退冷重放", "Warm thread fell back to cold replay"),
          isWarn: true,
        });
      }
      if (row.usedDefaultSystemAgent) {
        pillCandidates.push({
          cls: "pill pill-warn",
          text: tr("未绑Agent", "Default Agent"),
          tip: tr("未绑定自定义智能体（回落默认 SYSTEM 助手）", "No custom Agent bound (default SYSTEM assistant)"),
          isWarn: true,
        });
      }
      if (row.hasThinking) {
        const effRaw = row.thinkingEffort && row.thinkingEffort !== "off" ? String(row.thinkingEffort) : "";
        const effShort = effRaw === "medium" ? "med" : effRaw;
        const priorCount = sigItems.length + pillCandidates.length;
        const thinkText = priorCount >= 3
          ? tr("思考", "Think")
          : (effShort ? (tr("思考·", "Think·") + effShort) : tr("思考", "Think"));
        const thinkTip = tr("思考模式", "Thinking") + (effRaw ? (" (" + effRaw + ")") : "");
        pillCandidates.push({
          cls: "pill",
          text: thinkText,
          tip: thinkTip,
          isWarn: false,
        });
      }

      const maxPillsAfterCtx = hasCtxMeter ? 3 : 4;
      let keptCount = 0;
      for (let i = 0; i < pillCandidates.length; i++) {
        const cand = pillCandidates[i];
        const candW = estSigPillPx(cand.text);
        const isLast = i === pillCandidates.length - 1;
        const nextUsed = sigUsedPx + (sigItems.length > 0 ? SIG_GAP_PX : 0) + candW;
        if (isLast) {
          if (keptCount < maxPillsAfterCtx && nextUsed <= SIG_BUDGET_PX) {
            sigItems.push('<span class="' + cand.cls + '"' + (cand.tip ? ' title="' + esc(cand.tip) + '"' : '') + '>' + esc(cand.text) + '</span>');
            sigUsedPx = nextUsed;
            keptCount++;
          } else {
            break;
          }
        } else {
          if (keptCount + 1 < maxPillsAfterCtx && nextUsed + SIG_GAP_PX + SIG_PLUS_PX <= SIG_BUDGET_PX) {
            sigItems.push('<span class="' + cand.cls + '"' + (cand.tip ? ' title="' + esc(cand.tip) + '"' : '') + '>' + esc(cand.text) + '</span>');
            sigUsedPx = nextUsed;
            keptCount++;
          } else {
            break;
          }
        }
      }
      if (keptCount < pillCandidates.length) {
        const extra = pillCandidates.slice(keptCount);
        const anyWarn = extra.some((p) => p.isWarn);
        const extraTip = extra.map((p) => p.tip ? (p.text + ": " + p.tip) : p.text).join(" · ");
        sigItems.push('<span class="pill' + (anyWarn ? ' pill-warn' : '') + '" title="' + esc(extraTip) + '">+' + extra.length + '</span>');
      }

      const ctxSubParts = [];
      if (row.outputChars > 0) ctxSubParts.push(esc(tr("输出 ", "Out ") + fmt(row.outputChars) + tr(" 字", " ch")));
      if (row.toolCount > 0 && !(row.emittedToolCallsCount > 0)) ctxSubParts.push(esc(row.toolCount + tr(" 工具", " tools")));
      if (ctxSubParts.length === 0 && (row.hasTraceMeta || row.transcriptTotalChars > 0)) {
        ctxSubParts.push(esc(tr("上下文 ", "Ctx ") + fmt(row.transcriptTotalChars || 0) + tr(" 字", " ch")));
      }
      const convRaw = row.conversationHash ? String(row.conversationHash).trim() : "";
      if (convRaw) {
        const convShort = convRaw.length > 8 ? convRaw.slice(0, 8) : convRaw;
        const kwLow = String(row.activeConvKw || "").toLowerCase();
        const isConvActive = Boolean(kwLow) && (kwLow === ("#" + convRaw.toLowerCase()) || kwLow === convRaw.toLowerCase());
        const convTip = isConvActive
          ? tr("当前已按此会话筛选 · 点击取消筛选", "Filtering by this session · click to clear")
          : tr("会话指纹 #" + convRaw + " · 点击一键筛选同会话请求", "Session #" + convRaw + " · click to filter same-session requests");
        ctxSubParts.unshift(
          '<button type="button" class="conv-hash-chip mono' + (isConvActive ? ' active' : '') + '" data-click="filterLogByConv" data-arg="' + esc(convRaw) + '" title="' + esc(convTip) + '"><span class="conv-dot conv-dot-' + convDotIdx(convRaw) + '" aria-hidden="true"></span>#' + esc(convShort) + '</button>'
        );
      }

      const ctxCellInner = (sigItems.length || ctxSubParts.length)
        ? '<div class="cell-stack">' +
            (sigItems.length ? '<div class="sig-row">' + sigItems.join("") + '</div>' : '') +
            (ctxSubParts.length ? '<div class="cell-meta-line">' + ctxSubParts.join('<span class="meta-dot">·</span>') + '</div>' : '') +
          '</div>'
        : '<span class="tok-sub-muted">—</span>';

      const acctTitle = row.accountLabel || "—";
      const trAttrs = row.clickable && row.traceId
        ? ' class="clickable-row" data-click="openTrace" data-arg="' + esc(row.traceId) + '"'
        : '';
      const stTitle = (row.isError && row.errorMessage)
        ? ' title="' + esc(String(row.errorMessage).replace(/\\s+/g, " ").trim().slice(0, 220)) + '"'
        : '';

      return '<tr' + trAttrs + '>' +
        '<td class="mono" style="white-space:nowrap;color:var(--fg-muted);">' + esc(timeText) + '</td>' +
        '<td' + stTitle + '>' + stHtml + '</td>' +
        '<td' + (row.userAgent ? ' title="' + esc(row.userAgent) + '"' : '') + '><div class="cell-stack"><div class="mono" style="font-weight:500;">' + esc(row.requestedModel) + routedPillHtml + '</div>' +
          '<div class="log-proto-sub" title="' + esc(protoParts.join(" · ")) + '">' + protoParts.join(" · ") + '</div></div></td>' +
        '<td><div class="cell-stack">' +
          '<div class="acct-cell-name" title="' + esc(acctTitle) + '">' + esc(acctTitle) + '</div>' +
          (acctMetaParts.length ? '<div class="cell-meta-line">' + acctMetaParts.join('<span class="meta-dot">·</span>') + '</div>' : '') +
        '</div></td>' +
        '<td style="max-width:268px;white-space:normal;">' + ctxCellInner + '</td>' +
        renderLatencyCellHtml(row.ttftMs, row.durationMs) +
        renderTokenCellHtml(row.inputTokens, row.cacheReadTokens, row.cacheWriteTokens, row.outputTokens) +
      '</tr>';
    }

    let ovRecentCache = [];
    function fillOvFilter(id, label, values) {
      const sel = $(id), cur = sel.value;
      sel.innerHTML = '<option value="">' + esc(label) + '</option>' +
        values.map((v) => '<option value="' + esc(v) + '">' + esc(v) + '</option>').join("");
      sel.value = values.includes(cur) ? cur : "";
      syncSelectUi(sel);
    }
    window.renderOvRecent = () => {
      const ip = $("ovFilterIp").value, key = $("ovFilterKey").value, cl = $("ovFilterClient").value;
      const matched = ovRecentCache.filter((r) => (!ip || r.ip === ip) && (!key || r.key === key) && (!cl || (r.client || "unknown") === cl));
      const shown = matched.slice(0, 10);
      if ($("ovRecentSub")) {
        $("ovRecentSub").textContent = matched.length > 10
          ? tr("仅元数据，当前展示前 10 条（共 " + matched.length + " 条，点击行查看复用诊断）", "Metadata only · showing latest 10 of " + matched.length + " (click a row for trace diagnostics)")
          : tr("仅元数据，默认展示最近 10 条（点击任意行查看复用诊断）", "Metadata only · latest 10 requests (click a row for trace diagnostics)");
      }
      $("ovRecentBody").innerHTML = ovRecent(shown, ovRecentCache.length > 0);
    };

    function ovRecent(rows, hasAny) {
      if (!rows.length) return '<tr><td colspan="7" style="text-align:center;color:var(--fg-muted);padding:24px;">' + (hasAny ? tr("当前筛选条件下无请求", "No matching requests") : tr("暂无请求记录", "No request records yet")) + '</td></tr>';
      return rows.map((r) => {
        const safeTok = (v) => { const n = Number(v || 0); return Number.isFinite(n) && n > 0 ? n : 0; };
        const rawInp = safeTok(r.inputTokens);
        const cw = Math.min(rawInp, safeTok(r.cacheWriteTokens));
        const dispInp = Math.max(0, rawInp - cw);
        const hasTraceMeta = Boolean(
          r.traceId ||
          r.conversationHash ||
          r.contextPercent != null ||
          r.contextWindow ||
          r.outputChars > 0 ||
          r.toolCount > 0 ||
          r.emittedToolCallsCount > 0 ||
          r.toolBridge ||
          r.hasThinking
        );
        return buildRequestLogRowHtml({
          traceId: r.traceId || null,
          clickable: Boolean(r.traceId && r.traceAvailable !== false),
          ts: r.at,
          isRunning: false,
          isError: !r.ok,
          httpStatus: r.status,
          requestedModel: r.model,
          routedModel: r.routedModel,
          protocol: r.protocol,
          stream: Boolean(r.stream),
          client: r.client,
          clientKeyName: r.key,
          clientIp: r.ip,
          userAgent: r.ua,
          accountLabel: r.account || "—",
          execMode: r.execMode,
          usedProxy: Boolean(r.usedProxy),
          accountGroup: r.accountGroup,
          accountFailoverCount: Number(r.accountFailoverCount || 0),
          contextWindow: Number(r.contextWindow || r.contextWindowTokens || 0),
          contextPercent: typeof r.contextPercent === "number" ? r.contextPercent : null,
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
          conversationHash: r.conversationHash || "",
          hasTraceMeta,
          ttftMs: r.ttftMs,
          durationMs: r.durationMs,
          inputTokens: dispInp,
          cacheReadTokens: Number(r.cacheReadTokens || 0),
          cacheWriteTokens: cw,
          outputTokens: Number(r.outputTokens || 0),
          totalTokens: Number(r.inputTokens || 0) + Number(r.cacheReadTokens || 0) + Number(r.outputTokens || 0)
        });
      }).join("");
    }

    function renderOvDist(o) {
      const data = o || lastOverviewData || {};
      const ipRecorded = data.ipRecorded !== false;
      if ($("ovDistIpBtn")) $("ovDistIpBtn").style.display = ipRecorded ? "" : "none";
      if (!ipRecorded && ovDistMode === "ip") {
        ovDistMode = "model";
        document.querySelectorAll("#ovDistSeg button").forEach((b) => b.classList.toggle("active", b.dataset.arg === ovDistMode));
      }
      const rows = ovDistMode === "routed"
        ? (data.byRoutedModel || [])
        : ovDistMode === "account"
          ? (data.byAccount || [])
          : ovDistMode === "key"
            ? (data.byKey || [])
            : ovDistMode === "ip"
              ? (data.byIp || [])
              : (data.byModel || []);
      if ($("ovDistTitle")) {
        $("ovDistTitle").textContent = ovDistMode === "routed"
          ? tr("实际路由模型分布（按 Token）", "Routed Model Share (Tokens)")
          : ovDistMode === "account"
            ? tr("账号分布（按 Token）", "Account Share (Tokens)")
            : ovDistMode === "key"
              ? tr("子密钥分布（按 Token）", "Sub-Key Share (Tokens)")
              : ovDistMode === "ip"
                ? tr("客户端 IP 分布（按 Token）", "Client IP Share (Tokens)")
                : tr("模型分布（按 Token）", "Model Share (Tokens)");
      }
      if (ovDistMode === "routed" && !rows.length) {
        $("ovDonut").innerHTML = '<div style="font-size:12px;color:var(--fg-muted);padding:32px 12px;text-align:center;">' + esc(tr("暂无实际路由模型记录（新请求完成后将自动统计各底层模型占比）", "No routed model stats yet (populated on new requests)")) + '</div>';
        return;
      }
      $("ovDonut").innerHTML = ovDonut(rows);
      bindOvDonutHover(rows);
    }
    window.setOvDist = (mode) => {
      ovDistMode = mode || "model";
      document.querySelectorAll("#ovDistSeg button").forEach((b) => b.classList.toggle("active", b.dataset.arg === ovDistMode));
      renderOvDist(lastOverviewData);
    };

    function renderWarmPoolCard(runtime, pool) {
      if (!$("ovWarmPoolVal")) return;
      const rt = runtime || {};
      const standby = Number(rt.standbyWs || 0);
      const warmIdle = Number(rt.warmIdleSessions || 0);
      const warmTracked = Number(rt.warmIncrementalSessions || 0);
      const oauthEnabled = Array.isArray(pool)
        ? pool.filter((s) => s.enabled && s.authType === "oauth").length
        : 0;
      const tag = $("ovStandbyTag");
      if (tag) {
        tag.textContent = oauthEnabled > 0
          ? tr("待命 ", "Ready ") + standby + "/" + oauthEnabled
          : tr("待命 ", "Ready ") + standby;
        tag.style.color = standby > 0 ? "var(--ok)" : "var(--fg-muted)";
      }
      $("ovWarmPoolVal").textContent = standby + " / " + warmIdle;
      $("ovWarmPoolSub").textContent =
        tr("待命连接 ", "Standby ") + standby +
        tr(" · 复用会话 ", " · Warm ") + warmIdle +
        (warmTracked > warmIdle ? tr("（追踪 ", " (Tracked ") + warmTracked + tr("）", ")") : "");
    }

    function renderUpstreamAnomalies(anom) {
      const grid = $("ovAnomaliesGrid");
      const badge = $("ovAnomBadge");
      if (!grid) return;
      const data = anom && typeof anom === "object" ? anom : {};
      const totals = data.totals || {};
      const last1h = data.last1h || {};
      const last24h = data.last24h || {};
      const details = data.details || {};
      const items = [
        {
          key: "cloud_tool_path_blocked",
          title: tr("越界路径拦截", "Path Guard Blocks"),
          sev: "err",
          logFilter: "blocked",
        },
        {
          key: "fast_cloud_hijack_retry",
          title: tr("云工具劫持自愈", "Cloud Hijack Retries"),
          sev: "warn",
          logFilter: "recovered",
        },
        {
          key: "empty_upstream_turn",
          title: tr("上游空响应", "Empty Upstream Turns"),
          sev: "warn",
          logFilter: "error",
        },
        {
          key: "sticky_affinity_evicted",
          title: tr("粘性逃生切号", "Sticky Evictions"),
          sev: "warn",
          logFilter: "error",
        },
      ];
      let sum1h = 0;
      let sum24h = 0;
      const cellTip = tr("点击跳转到实时日志并筛选对应记录", "Click to filter matching request logs");
      grid.innerHTML = items.map((it) => {
        const c1 = Number(last1h[it.key] || 0);
        const c24 = Number(last24h[it.key] || 0);
        const cTot = Number(totals[it.key] || 0);
        sum1h += c1;
        sum24h += c24;
        const det = details[it.key] || {};
        const top = Array.isArray(det.topBreakdown) ? det.topBreakdown.slice(0, 3) : [];
        const lastMs = typeof det.lastAt === "number" ? det.lastAt : (det.lastAt ? Date.parse(det.lastAt) : NaN);
        const lastRel = Number.isFinite(lastMs) && lastMs > 0 ? fmtRelTime(lastMs) : "";
        const pillCls = c1 > 0 ? (it.sev === "err" ? "anom-1h is-err" : "anom-1h is-warn") : "anom-1h";
        const tagsHtml = top.length
          ? top.map((b) =>
              '<span class="anom-chip mono" title="' + esc(String(b.key || "")) + '"><span class="anom-chip-k">' + esc(String(b.key || "")) + '</span><span class="anom-chip-c">×' + fmt(b.count) + '</span></span>'
            ).join("")
          : '<span class="anom-empty">' + esc(cTot > 0 ? tr("无细分原因", "No breakdown") : tr("运行平稳，无触发", "All clear")) + '</span>';
        const subParts = [tr("24h 内", "24h")];
        if (cTot > c24) subParts.push(tr("累计 ", "Total ") + fmt(cTot));
        if (lastRel) subParts.push(lastRel);
        return (
          '<button type="button" class="anom-cell" data-click="jumpToAnomalyLogs" data-arg="' + esc(it.logFilter) + '" title="' + esc(cellTip) + '">' +
            '<div class="anom-head">' +
              '<span class="anom-title" title="' + esc(it.title) + '">' + esc(it.title) + '</span>' +
              '<span class="' + pillCls + '">1h: ' + fmt(c1) + '</span>' +
            '</div>' +
            '<div class="anom-nums">' +
              '<span class="anom-val">' + fmt(c24) + '</span>' +
              '<span class="anom-sub">' + esc(subParts.join(" · ")) + '</span>' +
            '</div>' +
            '<div class="anom-tags">' + tagsHtml + '</div>' +
          '</button>'
        );
      }).join("");
      if (badge) {
        badge.textContent = sum24h === 0
          ? tr("近 1h / 24h 零异常", "1h / 24h All Clear")
          : (tr("近 1h ", "1h ") + fmt(sum1h) + " · 24h " + fmt(sum24h));
        badge.style.color = sum1h > 0 ? "var(--warn)" : "var(--ok)";
      }
      const panel = $("ovAnomaliesPanel");
      const togBtn = $("ovAnomToggleBtn");
      if (panel) {
        const shouldCollapse = sum24h === 0 && !window.__ovAnomManualOpen;
        panel.classList.toggle("is-collapsed", shouldCollapse);
        if (togBtn) {
          togBtn.style.display = sum24h === 0 ? "inline-flex" : "none";
          togBtn.textContent = shouldCollapse ? tr("展开", "Expand") : tr("收起", "Collapse");
        }
      }
    }
    if ($("ovAnomToggleBtn")) {
      $("ovAnomToggleBtn").onclick = () => {
        window.__ovAnomManualOpen = !window.__ovAnomManualOpen;
        renderUpstreamAnomalies(lastOverviewData && lastOverviewData.upstreamAnomalies);
      };
    }

    function fmtUptimeShort(sec) {
      const s = Math.max(0, Math.floor(Number(sec || 0)));
      if (!s) return "";
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (d > 0) return d + "d " + h + "h";
      if (h > 0) return h + "h " + m + "m";
      return Math.max(1, m) + "m";
    }

    function fmtMemCompact(mb) {
      const v = Number(mb || 0);
      if (v >= 1024) return (v / 1024).toFixed(1) + "G";
      return Math.round(v) + "M";
    }

    function renderRuntimePulse(mem, consoleData) {
      const cardEl = $("sysPulseCard");
      const statusEl = $("pulseStatusLabel");
      const upEl = $("pulseUptimeText");
      const memValEl = $("pulseMemVal");
      const memBarEl = $("pulseMemBar");
      const cpuValEl = $("pulseCpuVal");
      const cpuBarEl = $("pulseCpuBar");
      const upSec =
        mem && typeof mem.uptimeSeconds === "number"
          ? mem.uptimeSeconds
          : (consoleData && typeof consoleData.uptimeSeconds === "number"
              ? consoleData.uptimeSeconds
              : (consoleData && consoleData.gatewaySessionUsage && typeof consoleData.gatewaySessionUsage.uptimeSeconds === "number"
                  ? consoleData.gatewaySessionUsage.uptimeSeconds
                  : -1));
      const upText = upSec >= 0 ? (fmtUptimeShort(upSec) || "1m") : "";
      if (statusEl) statusEl.textContent = tr("运行中", "Online");
      if (upEl) upEl.textContent = upText || "—";

      const hasRss = Boolean(mem && typeof mem.rssMb === "number");
      const rssMb = hasRss ? mem.rssMb : 0;
      const totalMb = mem && typeof mem.totalSystemMb === "number" && mem.totalSystemMb > 0 ? mem.totalSystemMb : 0;
      const memPct =
        mem && typeof mem.memPercent === "number"
          ? Math.min(100, Math.max(0, mem.memPercent))
          : (totalMb > 0 ? Math.min(100, (rssMb / totalMb) * 100) : 0);
      const memState = (memPct >= 90 || rssMb >= 1200) ? "err" : ((memPct >= 75 || rssMb >= 768) ? "warn" : "");

      if (memValEl) {
        memValEl.textContent = hasRss
          ? (totalMb > 0 ? (fmtMemCompact(rssMb) + " / " + fmtMemCompact(totalMb)) : fmtMemCompact(rssMb))
          : "—";
        memValEl.classList.toggle("is-warn", memState === "warn");
        memValEl.classList.toggle("is-err", memState === "err");
      }
      if (memBarEl) {
        const barW = hasRss ? Math.max(memPct > 0 ? 4 : 0, Math.min(100, memPct)) : 0;
        memBarEl.style.width = barW.toFixed(1) + "%";
        memBarEl.classList.toggle("is-warn", memState === "warn");
        memBarEl.classList.toggle("is-err", memState === "err");
      }

      const hasCpu = Boolean(mem && typeof mem.cpuPercent === "number");
      const cpuPct = hasCpu ? Math.min(100, Math.max(0, mem.cpuPercent)) : 0;
      const cpuState = cpuPct >= 90 ? "err" : (cpuPct >= 70 ? "warn" : "");
      if (cpuValEl) {
        cpuValEl.textContent = hasCpu ? (cpuPct.toFixed(1) + "%") : "—";
        cpuValEl.classList.toggle("is-warn", cpuState === "warn");
        cpuValEl.classList.toggle("is-err", cpuState === "err");
      }
      if (cpuBarEl) {
        const cpuBarW = hasCpu ? Math.max(cpuPct > 0 ? 3 : 0, Math.min(100, cpuPct)) : 0;
        cpuBarEl.style.width = cpuBarW.toFixed(1) + "%";
        cpuBarEl.classList.toggle("is-warn", cpuState === "warn");
        cpuBarEl.classList.toggle("is-err", cpuState === "err");
      }

      if (cardEl && hasRss) {
        const laneOn = Boolean(consoleData && consoleData.settings && consoleData.settings.taskLaneEnabled === true);
        const laneText = laneOn ? tr("任务流通道", "Task Lane") : tr("标准 Cloud 通道", "Standard Cloud");
        cardEl.title = tr(
          "网关进程内存 " + rssMb + " MB（堆 " + (mem.heapUsedMb || 0) + " / " + (mem.heapTotalMb || 0) + " MB）" +
            (totalMb > 0 ? (" · 整机内存 " + fmtMemCompact(totalMb)) : "") +
            (hasCpu ? (" · CPU " + cpuPct.toFixed(1) + "%") : "") +
            " · " + laneText + (upText ? (" · 已运行 " + upText) : ""),
          "Process Mem " + rssMb + " MB (Heap " + (mem.heapUsedMb || 0) + " / " + (mem.heapTotalMb || 0) + " MB)" +
            (totalMb > 0 ? (" · System " + fmtMemCompact(totalMb)) : "") +
            (hasCpu ? (" · CPU " + cpuPct.toFixed(1) + "%") : "") +
            " · " + laneText + (upText ? (" · Up " + upText) : "")
        );
      }
    }
    window.__renderRuntimePulse = () => renderRuntimePulse(lastOverviewData && lastOverviewData.runtimeMemory, lastConsoleData);

    function renderOverview(o) {
      lastOverviewData = o;
      const swBanner = $("storageWarnBanner");
      if (swBanner) {
        const swMsg = o && o.storageWarning ? String(o.storageWarning) : "";
        swBanner.classList.toggle("show", Boolean(swMsg));
        if ($("storageWarnText")) {
          $("storageWarnText").textContent = swMsg
            ? tr("持久化写入警告（重启后可能丢数据）：", "Storage persistence warning (changes may be lost on restart): ") + swMsg
            : "";
        }
      }
      const t = o.totals || {};
      $("ovReq").textContent = fmt(t.requests);
      const errCnt = Number(t.errors || 0);
      $("ovErrTag").innerHTML = errCnt > 0
        ? '<button type="button" class="metric-link" data-click="jumpToAnomalyLogs" data-arg="error" title="' + esc(tr("点击筛选查看所有异常报错请求", "Click to view failed requests in Logs")) + '">' + esc(tr("错误 ", "Errors ") + fmt(errCnt)) + '</button>'
        : esc(tr("错误 0", "Errors 0"));
      const recArr = Array.isArray(o.recent) ? o.recent : [];
      const ttfts = recArr.map((r) => Number(r.ttftMs)).filter((n) => Number.isFinite(n) && n > 0);
      const durs = recArr.map((r) => Number(r.durationMs)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
      const avgTtft = ttfts.length ? (ttfts.reduce((a, b) => a + b, 0) / ttfts.length / 1000).toFixed(1) + "s" : "";
      const p95Dur = durs.length >= 2 ? (durs[Math.min(durs.length - 1, Math.floor(durs.length * 0.95))] / 1000).toFixed(1) + "s" : "";
      const pctNum = t.requests ? ((1 - errCnt / t.requests) * 100) : null;
      const pctStr = pctNum !== null ? (pctNum >= 99.95 ? "100%" : pctNum.toFixed(1) + "%") : "";
      const latSuffix = avgTtft ? (tr(" · 首包 ", " · TTFT ") + avgTtft + (p95Dur ? (" · P95 " + p95Dur) : "")) : "";
      $("ovReqSub").textContent = pctNum !== null
        ? (latSuffix ? (pctStr + latSuffix) : (tr("成功率 ", "Success ") + pctStr))
        : tr("成功率 —", "Success —");
      $("ovReqSub").title = pctNum !== null
        ? (tr("成功率 ", "Success ") + pctNum.toFixed(1) + "%" + latSuffix)
        : "";
      $("ovTok").innerHTML = tokSpan(t.totalTokens);
      $("ovTokSub").textContent = tr("入 ", "In ") + fmtTok(t.inputTokens) + tr(" · 缓 ", " · Cache ") + fmtTok(t.cacheReadTokens) + tr(" · 出 ", " · Out ") + fmtTok(t.outputTokens);
      $("ovCache").textContent = (t.cacheHitRatePercent || 0) + "%";
      if (o.runtime) renderWarmPoolCard(o.runtime, o.keyPool);
      renderRuntimePulse(o.runtimeMemory, lastConsoleData);
      renderUpstreamAnomalies(o.upstreamAnomalies);
      renderOvDist(o);
      $("ovTrend").innerHTML = ovTrend(o.trend || [], o.bucketHours || 1);
      bindOvTrendHover(o.trend || [], o.bucketHours || 1);
      ovRecentCache = recArr;
      const ipRecorded = o.ipRecorded !== false;
      if ($("ovFilterIp")) {
        const ipWrap = $("ovFilterIp").closest(".c-sel-wrap") || $("ovFilterIp");
        ipWrap.style.display = ipRecorded ? "" : "none";
      }
      if (ipRecorded) fillOvFilter("ovFilterIp", tr("全部 IP", "All IPs"), [...new Set(ovRecentCache.map((r) => r.ip).filter((x) => x && x !== "-"))]);
      fillOvFilter("ovFilterClient", tr("全部客户端", "All Clients"), [...new Set(ovRecentCache.map((r) => r.client || "unknown"))]);
      fillOvFilter("ovFilterKey", tr("全部子密钥", "All Sub-Keys"), [...new Set(ovRecentCache.map((r) => r.key))]);
      window.renderOvRecent();
      if (activeTab === "models" && typeof renderModelsTable === "function") renderModelsTable();
    }

    async function loadOverview() {
      try {
        const o = await api("/v1/admin/overview?range=" + ovRange);
        renderOverview(o);
      } catch (e) {
        if ($("appShell").style.display !== "none") notify(e.message, true);
      }
    }

    window.setOvRange = (r) => {
      ovRange = r;
      lsSet("aq_ov_range", r);
      document.querySelectorAll("#ovRangeSeg button").forEach((b) => b.classList.toggle("active", b.getAttribute("data-arg") === r));
      void loadOverview();
    };

    const shortPlan = (raw) => {
      const s = String(raw || "").toUpperCase();
      if (!s || s === "—") return "";
      if (s === "QUICK_LITE_FREE_TRIAL") return "FREE TRIAL";
      if (s.startsWith("QUICK_")) return s.replace(/^QUICK_/, "").replace(/_/g, " ");
      return s;
    };
    const renderAuthTag = (s) => {
      const t = s.authType || (String(s.maskedKey || "").startsWith("oauth:") ? "oauth" : String(s.maskedKey || "").startsWith("web:") ? "cookie" : "outpost");
      if (t === "oauth") return '<span class="tag" style="background:var(--subtle);color:var(--fg);border-color:var(--border-strong);">' + esc(tr("OAuth 90天", "OAuth 90d")) + '</span>';
      if (t === "cookie") return '<span class="tag tag-warn">Cookie</span>';
      return '<span class="tag">' + esc(tr("本机桌面", "Desktop")) + '</span>';
    };
    const cleanMonthlyText = (raw) => String(raw || "").replace(/^Monthly\\s+/i, "");
    const fmtHmDur = (mins) => {
      const m = Math.max(1, Math.round(mins));
      const h = Math.floor(m / 60);
      const rem = m % 60;
      if (h > 0 && rem > 0) return h + "h " + rem + "m";
      if (h > 0) return h + "h";
      return rem + "m";
    };
    const fmtClockHm = (isoOrMs) => {
      const d = new Date(isoOrMs);
      if (Number.isNaN(d.getTime())) return "";
      return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    };
    const formatShortDisableReason = (reason, kind, autoRecoverAt, authCat) => {
      const r = String(reason || "");
      const recMs = autoRecoverAt ? Date.parse(autoRecoverAt) : NaN;
      const isShortRecover = Number.isFinite(recMs) && recMs > Date.now() && (recMs - Date.now()) <= 24 * 3600 * 1000;
      const recClock = isShortRecover ? fmtClockHm(recMs) : "";
      if (authCat === "account_suspended" || /sso-oauth:CreateToken|account\\s+(?:is\\s+)?(?:suspended|on\\s+hold)/i.test(r)) {
        return tr("账户已风控冻结 (403) · 不可救活", "Account on Hold (403) · Delete");
      }
      if (authCat === "token_revoked" || /invalid_grant|invalid refresh token/i.test(r)) {
        return tr("授权令牌失效 (invalid_grant) · 可重登", "Token revoked · Re-authorize");
      }
      if (/Monthly 10h pool/i.test(r)) return tr("月度 10h 额度已满 · 等周期重置", "Monthly 10h pool exhausted");
      if (/Session burst pool/i.test(r)) return recClock ? tr("短时已满 · " + recClock + " 自动恢复", "5h full · auto " + recClock) : tr("短时窗口已满 · 待恢复", "5h burst exhausted · waiting");
      if (/usage limit|quota[_ ]exhausted/i.test(r) || kind === "quota") return recClock ? tr("限额熔断 · " + recClock + " 自动恢复", "Limit tripped · auto " + recClock) : tr("触发限额熔断 · 待恢复", "Usage limit tripped · waiting");
      if (kind === "auth" || /auth/i.test(r)) return tr("认证失效 · 请重新授权", "Auth expired · re-authorize");
      return r.length > 30 ? (r.slice(0, 30) + "…") : r;
    };
    const buildAccountInfoHtml = (s, includeAdded) => {
      const q = s.quota || {};
      const idt = s.identity || {};
      const hasQuota = Boolean(q.premiumApiPool && q.premiumApiPool.usedPercent != null);
      const realEmail = idt.userEmail && idt.userEmail.includes("@") ? idt.userEmail : "";
      const title = s.label || realEmail || idt.userEmail || ("Account #" + (s.slotId || "").slice(0, 4));
      const authType = s.authType || (String(s.maskedKey || "").startsWith("oauth:") ? "oauth" : String(s.maskedKey || "").startsWith("web:") ? "cookie" : "outpost");
      const regionStr = String(s.region || idt.region || "").trim();
      const authBadgeLabel = authType === "oauth"
        ? "OAuth"
        : authType === "cookie"
          ? "Cookie"
          : tr("桌面", "Desktop");
      const authBadgeCls = authType === "oauth"
        ? "cred-type-oauth"
        : authType === "cookie"
          ? "cred-type-cookie"
          : "cred-type-desktop";
      const authBadgeTitle = [
        authType === "oauth"
          ? tr("网页 OAuth 授权（90天自动续期）", "OAuth 90-day auto-refresh credential")
          : authType === "cookie"
            ? tr("Web Cookie 会话凭证", "Web Cookie session credential")
            : tr("本机桌面端凭证", "Local Desktop credential"),
        regionStr ? (tr("区域: ", "Region: ") + regionStr) : ""
      ].filter(Boolean).join(" · ");
      const authBadgeHtml = '<span class="cred-type-badge ' + authBadgeCls + '" data-tip-title="' + esc(tr("凭证类型", "Credential Type")) + '" data-tip-val="' + esc(authBadgeTitle) + '">' + esc(authBadgeLabel) + '</span>';

      const textMetaItems = [];
      if (realEmail && realEmail !== title) textMetaItems.push(esc(realEmail));
      if (idt.displayName) textMetaItems.push(esc(idt.displayName));
      if (includeAdded && s.addedAt) textMetaItems.push(esc(fmtRelTime(s.addedAt)));
      if (!hasQuota && !realEmail && !idt.displayName) textMetaItems.push(esc(tr("待同步", "Pending sync")));

      const addedFullTitle = [
        regionStr ? (tr("区域：", "Region: ") + regionStr) : "",
        s.addedAt ? (tr("导入时间：", "Added: ") + new Date(s.addedAt).toLocaleString()) : ""
      ].filter(Boolean).join(" · ");
      const groupChipHtml = s.group
        ? '<span class="grp-chip grp-chip-set" data-click="editGroup" data-arg="' + esc(s.slotId) + '" data-arg2="' + esc(s.group) + '" title="' + esc(tr("所属分组：" + s.group + "（点击修改或移回未分组）", "Group: " + s.group + " (click to edit or ungroup)")) + '">' + esc(s.group) + '</span>'
        : '<span class="grp-chip grp-chip-empty" data-click="editGroup" data-arg="' + esc(s.slotId) + '" data-arg2="" title="' + esc(tr("点击为该账号分配分组", "Click to assign account group")) + '">' + esc(tr("+ 分组", "+ Group")) + '</span>';

      return '<div class="acct-cell-flex">' +
          authBadgeHtml +
          '<div class="acct-cell-body">' +
            '<div class="acct-head-row">' +
              '<span class="acct-title" title="' + esc(title) + '">' + esc(title) + '</span>' +
              groupChipHtml +
            '</div>' +
            (textMetaItems.length
              ? '<div class="acct-meta acct-meta-stream" title="' + esc(addedFullTitle) + '">' + textMetaItems.join('<span class="meta-dot">·</span>') + '</div>'
              : '') +
          '</div>' +
        '</div>';
    };
    const buildPlanAndAgentHtml = (s) => {
      const q = s.quota || {};
      const planRaw = shortPlan(q.membershipType);
      const planNeat = planRaw
        ? planRaw.replace(/[_-]+/g, " ").toLowerCase().replace(/\\b\\w/g, (c) => c.toUpperCase()).replace(/\\s+Tier$/i, "")
        : "";
      const planChipCls = /pro|plus|enterprise|paid|advanced/i.test(planNeat)
        ? "plan-chip-pro"
        : /trial/i.test(planNeat)
          ? "plan-chip-trial"
          : "plan-chip-free";
      const planChipHtml = planNeat
        ? '<span class="plan-chip ' + planChipCls + '" title="' + esc(tr("账号套餐类型：", "Account Plan: ") + planNeat) + '">' + esc(planNeat) + '</span>'
        : '<span style="font-size:11px;color:var(--fg-faint);">—</span>';
      const caps = s.capabilities || null;
      const slotModesHint = caps && Array.isArray(caps.modelSlots) && caps.modelSlots.length > 0
        ? caps.modelSlots.map((m) => m.mode).join(", ")
        : "";
      const advPillHtml = caps && caps.advancedModeEnabled
        ? '<span class="pill pill-ok" title="' + esc(tr("该账号已获 AWS Quick Advanced 高阶模式授权", "Account has AWS Quick Advanced entitlement") + (slotModesHint ? (" · slots: " + slotModesHint) : "")) + '">Advanced</span>'
        : "";
      const globalAgentId = (window.__globalChatAgentId || "").trim();
      const isAgentSyncing = typeof activeCredBatch === "object" && activeCredBatch && activeCredBatch.kind === "agents" && busySyncIds.has(s.slotId);
      const agentChipHtml = isAgentSyncing
        ? '<span style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--fg-muted);"><span class="inline-spin"></span>' + esc(tr("同步智能体中...", "Syncing agent...")) + '</span>'
        : s.chatAgentId
          ? '<span class="agent-chip agent-chip-custom" data-tip-title="' + esc(tr("自定义智能体 ID", "Custom Agent ID")) + '" data-tip-val="' + esc(s.chatAgentId) + '">' + esc(tr("自定义智能体", "Custom Agent")) + '</span>'
          : globalAgentId
            ? '<span class="agent-chip agent-chip-custom" data-tip-title="' + esc(tr("继承全局智能体 ID", "Inherited Global Agent ID")) + '" data-tip-val="' + esc(globalAgentId) + '">' + esc(tr("全局智能体", "Global Agent")) + '</span>'
            : '<span class="agent-chip agent-chip-official" data-tip-title="' + esc(tr("官方默认智能体", "Official Default Agent")) + '" data-tip-val="' + esc(tr("当前未绑定自定义智能体，可在「更多 → 同步云端智能体」或行尾管理菜单一键绑定", "Using official default assistant; bind a custom coding agent via More → Sync Cloud Agents")) + '">' + esc(tr("官方智能体", "Official Agent")) + '</span>';
      const proxyChipHtml = s.maskedProxy
        ? '<span class="agent-chip agent-chip-proxy" data-tip-title="' + esc(tr("独立出口代理", "Dedicated Proxy")) + '" data-tip-val="' + esc(s.maskedProxy) + '">' + esc(tr("代理", "Proxy")) + '</span>'
        : "";
      const secondRowHtml = proxyChipHtml
        ? '<div class="cred-plan-row">' + proxyChipHtml + '</div>'
        : "";
      return '<div class="cred-plan-stack">' +
          '<div class="cred-plan-row">' + planChipHtml + agentChipHtml + advPillHtml + '</div>' +
          secondRowHtml +
        '</div>';
    };
    const buildCompactQuotaHtml = (s, isSyncing) => {
      const batchKind = typeof activeCredBatch === "object" && activeCredBatch ? activeCredBatch.kind : "";
      if (isSyncing && batchKind !== "agents") {
        const isRecheck = batchKind === "recheck";
        return '<div style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-muted);"><span class="inline-spin"></span><span>' + esc(isRecheck ? tr("正在重测连通...", "Checking health...") : tr("正在同步额度...", "Syncing quota...")) + '</span></div>';
      }
      const q = s.quota || {};
      const hasQuota = Boolean(q.premiumApiPool && q.premiumApiPool.usedPercent != null);
      if (!hasQuota) {
        if (s.lastSyncError) {
          return '<div style="font-size:11.5px;color:var(--err);font-weight:500;">' + esc(tr("同步失败", "Sync failed")) + '</div>' +
            '<div style="font-size:10.5px;color:var(--err);margin-top:2px;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(s.lastSyncError) + '">' + esc(s.lastSyncError) + '</div>';
        }
        return '<div style="font-size:11.5px;color:var(--fg-faint);" title="' + esc(tr("点击右侧刷新单号，或点击右上角批量同步额度", "Click refresh icon or Sync Quota at top-right")) + '">' + esc(tr("未同步", "Not synced")) + '</div>';
      }
      const resetStr = q.daysRemainingInCycle != null ? (q.daysRemainingInCycle + tr("天重置", "d reset")) : "";
      const trialStr = q.trialDaysRemaining != null ? (tr("试用 ", "Trial ") + q.trialDaysRemaining + tr("天", "d")) : "";
      const rawMonthlyUsed = q.premiumApiPool && q.premiumApiPool.usedPercent != null ? Number(q.premiumApiPool.usedPercent) : null;
      const monthlyUsedNum = rawMonthlyUsed != null && Number.isFinite(rawMonthlyUsed) ? rawMonthlyUsed : null;
      const monthlyBarColor = monthlyUsedNum == null ? "var(--ok)" : monthlyUsedNum >= 90 ? "var(--err)" : monthlyUsedNum >= 75 ? "var(--warn)" : "var(--ok)";
      const monthlyDetail = [cleanMonthlyText(q.apiDisplayMessage), resetStr].filter(Boolean).join(" · ");
      const sessUsedNum = q.sessionPool && q.sessionPool.usedPercent != null ? Number(q.sessionPool.usedPercent) : null;
      const sessPct = sessUsedNum != null && Number.isFinite(sessUsedNum) ? (Math.round(sessUsedNum) + "%") : "";
      const sessBarColor = sessUsedNum == null ? "var(--ok)" : sessUsedNum >= 95 ? "var(--err)" : sessUsedNum >= 80 ? "var(--warn)" : "var(--ok)";
      const sessResumeAtMs = q.sessionPool && q.sessionPool.resumeAt ? Date.parse(q.sessionPool.resumeAt) : NaN;
      const sessRemainMin = Number.isFinite(sessResumeAtMs)
        ? Math.max(0, Math.ceil((sessResumeAtMs - Date.now()) / 60000))
        : (q.sessionPool && typeof q.sessionPool.resumeInMinutes === "number" && q.sessionPool.resumeInMinutes > 0
            ? Math.ceil(q.sessionPool.resumeInMinutes)
            : 0);
      const sessResumeClock = sessRemainMin > 0
        ? fmtClockHm(Number.isFinite(sessResumeAtMs) ? sessResumeAtMs : (Date.now() + sessRemainMin * 60000))
        : "";
      const sessResumeShort = sessRemainMin > 0
        ? (fmtHmDur(sessRemainMin) + tr("后", "") + (sessResumeClock ? (" · " + sessResumeClock) : ""))
        : "";
      const sessResumeTitle = sessRemainMin > 0
        ? [tr("预计 ", "Resumes ~") + (sessResumeClock || "") + tr(" 恢复（约 ", " (in ") + fmtHmDur(sessRemainMin) + tr(" 后）", ")"), trialStr].filter(Boolean).join(" · ")
        : trialStr;
      return '<div style="min-width:175px;max-width:215px;">' +
          '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;margin-bottom:3px;">' +
            '<span style="font-weight:600;color:' + (monthlyUsedNum != null && monthlyUsedNum >= 90 ? 'var(--err)' : 'var(--fg)') + ';white-space:nowrap;">' + esc(tr("月度 ", "Monthly ") + (monthlyUsedNum != null ? monthlyUsedNum.toFixed(1) + "%" : "—")) + '</span>' +
            (monthlyDetail ? '<span style="font-size:10px;color:var(--fg-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + esc(monthlyDetail) + '">' + esc(monthlyDetail) + '</span>' : '') +
          '</div>' +
          '<div style="height:4px;border-radius:999px;background:var(--track);overflow:hidden;">' +
            '<div style="height:100%;width:' + Math.max(0, Math.min(100, monthlyUsedNum || 0)) + '%;background:' + monthlyBarColor + ';border-radius:999px;"></div>' +
          '</div>' +
          (sessUsedNum != null && Number.isFinite(sessUsedNum)
            ? '<div style="margin-top:6px;">' +
                '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;margin-bottom:3px;">' +
                  '<span style="color:' + (sessUsedNum >= 80 ? sessBarColor : 'var(--fg-muted)') + ';font-weight:' + (sessUsedNum >= 80 ? '600' : '500') + ';white-space:nowrap;">' + esc(tr("短时 ", "5h Burst ") + sessPct) + '</span>' +
                  (sessResumeShort
                    ? '<span style="font-size:10px;color:' + (sessUsedNum >= 95 ? 'var(--err)' : 'var(--warn)') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + esc(sessResumeTitle) + '">' + esc(sessResumeShort) + '</span>'
                    : (trialStr ? '<span style="font-size:10px;color:var(--fg-muted);white-space:nowrap;">' + esc(trialStr) + '</span>' : '')) +
                '</div>' +
                '<div style="height:4px;border-radius:999px;background:var(--track);overflow:hidden;">' +
                  '<div style="height:100%;width:' + Math.max(0, Math.min(100, sessUsedNum)) + '%;background:' + sessBarColor + ';border-radius:999px;"></div>' +
                '</div>' +
              '</div>'
            : (trialStr ? '<div style="font-size:10px;color:var(--fg-muted);margin-top:4px;">' + esc(trialStr) + '</div>' : '')) +
        '</div>' +
        (s.lastSyncError ? '<div style="font-size:10.5px;color:var(--err);margin-top:3px;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(s.lastSyncError) + '">' + esc(tr("最近同步失败: ", "Sync failed: ") + s.lastSyncError) + '</div>' : '');
    };
    const buildQuotaCellWithRefreshHtml = (s, isSyncing, isQueued) => {
      const syncAge = s.quotaUpdatedAt ? fmtRelTime(s.quotaUpdatedAt) : "";
      const syncTip = tr("刷新该账号额度（额度恢复后将自动解除熔断）", "Refresh quota for this account only") + (syncAge ? (tr(" · 上次同步 ", " · Synced ") + syncAge) : "");
      return '<div class="quota-cell-wrap"><div class="quota-cell-main' + (isQueued && !isSyncing ? ' quota-queued-dim' : '') + '">' + buildCompactQuotaHtml(s, isSyncing) + '</div>' +
        (isQueued && !isSyncing
          ? '<span class="cred-queue-tag" title="' + esc(tr("排队等待下一批刷新", "Queued for next batch")) + '">' + esc(tr("排队", "Wait")) + '</span>'
          : '<button type="button" class="quota-refresh-btn' + (isSyncing ? ' is-spinning' : '') + '" data-click="syncOneQuota" data-arg="' + esc(s.slotId) + '"' + (isSyncing ? ' disabled' : '') + ' title="' + esc(syncTip) + '" aria-label="' + esc(tr("刷新该账号额度", "Refresh account quota")) + '">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
            '</button>') +
      '</div>';
    };

    const buildCredRunCellHtml = (s, isClearing, isQueuedClear) => {
      const cat = classifySlotStatus(s);
      const recMs = s.autoRecoverAt ? Date.parse(s.autoRecoverAt) : NaN;
      const hasShortRecoverClock = Number.isFinite(recMs) && recMs > Date.now() && (recMs - Date.now()) <= 24 * 3600 * 1000;
      const subReasonText = (cat === "cooldown" && hasShortRecoverClock)
        ? tr(fmtClockHm(recMs) + " 自动恢复", "Auto " + fmtClockHm(recMs))
        : (cat !== "account_suspended" && cat !== "token_revoked" && cat !== "monthly_exhausted" && cat !== "manual_disabled" && cat !== "healthy" && s.autoDisabledReason)
          ? formatShortDisableReason(s.autoDisabledReason, s.autoDisabledKind, s.autoRecoverAt, s.authFailureCategory)
          : "";
      const statusFullHint = s.autoDisabledReason || s.lastSyncError || "";
      const dispatchLine = tr("调度 ", "Req ") + fmt(s.totalSelected) + " · 429: " + fmt(s.rateLimitHits) + " · " + tr("会话 ", "Sess ") + (typeof s.cloudSessionCount === "number" ? s.cloudSessionCount : "—");
      const dispatchTip = dispatchLine + " · " + tr("粘性 ", "Sticky ") + fmt(s.stickySessions) + tr(" · 命中 ", " · Hits ") + fmt(s.affinityHits) + (s.region ? (" · " + s.region) : "");
      const inflightBadge = Number(s.activeInflight || 0) > 0
        ? '<span class="inflight-pulse mono" title="' + esc(tr("当前正在执行中的并发请求数", "Active in-flight requests on this account")) + '">⚡ ' + fmt(s.activeInflight) + '</span>'
        : '';
      return '<td class="run-cell" style="font-size:11.5px;min-width:168px;max-width:215px;"' + (statusFullHint ? ' title="' + esc(statusFullHint) + '"' : '') + '>' +
        '<div style="display:flex;align-items:center;flex-wrap:nowrap;">' + renderStatusDot(s) + inflightBadge + '</div>' +
        '<div class="mono" style="font-size:11px;color:var(--fg-faint);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + esc(dispatchTip) + '">' +
          (isClearing
            ? '<span style="display:inline-flex;align-items:center;gap:5px;"><span class="inline-spin"></span>' + esc(tr("清理会话中...", "Clearing...")) + '</span>'
            : (isQueuedClear
              ? '<span style="color:var(--fg-muted);">' + esc(tr("排队待清...", "Queued...")) + '</span>'
              : esc(dispatchLine))) +
        '</div>' +
        (subReasonText ? '<div style="font-size:10.5px;color:var(--warn);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(subReasonText) + '</div>' : '') +
      '</td>';
    };

    function syncGroupDropdowns(preserveCkGroup) {
      const activeNames = (accountGroupsCache || [])
        .filter((g) => typeof g === "string" || g.defined !== false)
        .map((g) => (typeof g === "string" ? g : g.name))
        .filter(Boolean);
      const credSel = $("credGroupFilter");
      if (credSel) {
        const cur = credSel.value || "all";
        const validVals = new Set(["all", "__ungrouped__", ...activeNames.map((n) => "group:" + n)]);
        credSel.innerHTML =
          '<option value="all">' + esc(tr("全部分组", "All Groups")) + '</option>' +
          '<option value="__ungrouped__">' + esc(tr("未分组", "Ungrouped")) + '</option>' +
          activeNames.map((n) => '<option value="group:' + esc(n) + '">' + esc(tr("分组: ", "Group: ") + n) + '</option>').join("");
        credSel.value = validVals.has(cur) ? cur : "all";
        if (typeof syncSelectUi === "function") syncSelectUi(credSel);
      }
      const ckGrpFilter = $("ckGroupFilter");
      if (ckGrpFilter) {
        const curG = ckGrpFilter.value || "all";
        const validVals = new Set(["all", "__ungrouped__", ...activeNames.map((n) => "group:" + n)]);
        ckGrpFilter.innerHTML =
          '<option value="all">' + esc(tr("全部分组", "All Groups")) + '</option>' +
          '<option value="__ungrouped__">' + esc(tr("全局凭证池", "Global Pool")) + '</option>' +
          activeNames.map((n) => '<option value="group:' + esc(n) + '">' + esc(tr("分组: ", "Group: ") + n) + '</option>').join("");
        ckGrpFilter.value = validVals.has(curG) ? curG : "all";
        if (typeof syncSelectUi === "function") syncSelectUi(ckGrpFilter);
      }
      const ckSel = $("ckGroupSelect");
      if (ckSel) {
        const target = preserveCkGroup !== undefined ? String(preserveCkGroup || "") : (ckSel.value || "");
        const hasMissingTarget = Boolean(target && !activeNames.includes(target));
        ckSel.innerHTML =
          '<option value="">' + esc(tr("全局凭证池（不限制分组）", "Global Pool (Unrestricted)")) + '</option>' +
          (hasMissingTarget
            ? '<option value="' + esc(target) + '">' + esc(tr("仅限分组: ", "Strict Group: ") + target + tr("（已删除）", " (Deleted)")) + '</option>'
            : "") +
          activeNames.map((n) => '<option value="' + esc(n) + '">' + esc(tr("仅限分组: ", "Strict Group: ") + n) + '</option>').join("");
        ckSel.value = target;
        if (typeof syncSelectUi === "function") syncSelectUi(ckSel);
      }
      const modalGrpSel = $("modalGroupSelect");
      if (modalGrpSel) {
        const curM = modalGrpSel.value || "";
        modalGrpSel.innerHTML =
          '<option value="">' + esc(tr("未分组（全局凭证池）", "Ungrouped (Global Pool)")) + '</option>' +
          activeNames.map((n) => '<option value="' + esc(n) + '">' + esc(n) + '</option>').join("");
        modalGrpSel.value = activeNames.includes(curM) ? curM : "";
        if (typeof syncSelectUi === "function") syncSelectUi(modalGrpSel);
      }
    }

    function renderAll(data) {
      lastConsoleData = data;
      const pool = data.keyPool || [];
      poolSlotsCache = pool;
      if (Array.isArray(data.groups)) accountGroupsCache = data.groups;
      syncGroupDropdowns();
      updateAccountFilterDropdown(pool);

      const usage = data.gatewaySessionUsage || data;
      const settings = data.settings || {};
      window.__globalChatAgentId = settings.chatAgentId || "";
      const affinities = data.affinities || [];
      const tot = usage.totals || {};

      const enabledCount = pool.filter((s) => s.enabled).length;
      if ($("onboardBanner")) $("onboardBanner").classList.toggle("show", pool.length === 0);
      const abnormalCount = pool.filter((s) => {
        const c = classifySlotStatus(s);
        return c === "account_suspended" || c === "token_revoked" || c === "monthly_exhausted" || c === "cooldown";
      }).length;
      const inflight = pool.reduce((a, s) => a + (s.activeInflight || 0), 0);

      $("mStrategyTag").textContent = settings.lbStrategy || "quota-aware";
      $("mActiveKeys").textContent = enabledCount + " / " + pool.length;
      if ($("navCredCount")) $("navCredCount").textContent = enabledCount + "/" + pool.length;
      $("mInflightSub").innerHTML = esc(tr("并发 ", "In-flight ") + inflight + tr(" · 异常熔断 ", " · Tripped ")) +
        (abnormalCount > 0
          ? '<button type="button" class="metric-link" data-click="jumpToAbnormalCreds" title="' + esc(tr("点击筛选查看所有异常/冻结/耗尽账号", "Click to view all abnormal/suspended/exhausted accounts")) + '">' + abnormalCount + '</button>'
          : '0');
      if (data.runtime) renderWarmPoolCard(data.runtime, pool);

      renderOverviewAccounts(pool);
      if (activeTab === "credentials") {
        dirtyTabs.credentials = false;
        renderCredTable();
      } else {
        dirtyTabs.credentials = true;
      }

      if (settings.lbStrategy) { $("cfgLbStrategy").value = settings.lbStrategy; syncSelectUi($("cfgLbStrategy")); }
      $("cfgAffinityEnabled").checked = settings.sessionAffinityEnabled !== false;
      $("cfgAffinityTtl").value = settings.sessionAffinityTtlSeconds || 3600;
      $("cfgAutoDisable").checked = settings.autoDisableExhaustedKeys !== false;
      if ($("cfgIncognitoMode")) $("cfgIncognitoMode").checked = settings.incognitoMode !== false;
      const taskLaneOn = settings.taskLaneEnabled === true;
      if ($("cfgTaskLaneEnabled")) $("cfgTaskLaneEnabled").checked = taskLaneOn;
      if ($("cfgTaskLaneStateful")) {
        $("cfgTaskLaneStateful").checked = settings.taskLaneStateful !== false;
        $("cfgTaskLaneStateful").disabled = !taskLaneOn;
      }
      if ($("taskLaneStatefulRow")) {
        $("taskLaneStatefulRow").classList.toggle("is-collapsed", !taskLaneOn);
        $("taskLaneStatefulRow").setAttribute("aria-hidden", taskLaneOn ? "false" : "true");
      }
      if ($("cfgAutoEnsureCodingAgent")) $("cfgAutoEnsureCodingAgent").checked = settings.autoEnsureCodingAgent !== false;
      window.__defaultCustomAgentPrompt = settings.defaultCustomAgentPrompt || "";
      window.__defaultCustomAgentPromptHash = settings.defaultCustomAgentPromptHash || "";
      window.__activeCustomAgentPrompt = settings.customAgentPrompt || "";
      window.__customAgentPromptBaseHash = settings.customAgentPromptBaseHash || "";
      window.__defaultTaskLaneAnchorPrompt = settings.defaultTaskLaneAnchorPrompt || "";
      window.__defaultTaskLaneAnchorPromptHash = settings.defaultTaskLaneAnchorPromptHash || "";
      window.__activeTaskLaneAnchorPrompt = settings.taskLaneAnchorPrompt || "";
      window.__taskLaneAnchorPromptBaseHash = settings.taskLaneAnchorPromptBaseHash || "";
      window.__activeToolBridgeExtraNote = settings.toolBridgeExtraNote || "";
      if ($("cfgTaskLaneToolSpecEvery")) {
        const everyVal = typeof settings.taskLaneToolSpecEvery === "number" ? settings.taskLaneToolSpecEvery : 6;
        const specVal = String(everyVal);
        const sel = $("cfgTaskLaneToolSpecEvery");
        if (!Array.from(sel.options).some((o) => o.value === specVal)) {
          const opt = document.createElement("option");
          opt.value = specVal;
          opt.dataset.customTurns = String(everyVal);
          sel.appendChild(opt);
        }
        Array.from(sel.options).forEach((o) => {
          const cv = o.dataset && o.dataset.customTurns;
          if (cv !== undefined && cv !== "") {
            o.textContent = cv === "0" ? tr("关闭定期重发（仅漂移时补发）", "Periodic Off (Drift Only)") : tr("每 " + cv + " 轮重发", "Every " + cv + " Turns");
          }
        });
        sel.value = specVal;
        syncSelectUi(sel);
      }
      if ($("cfgProactiveWorkspaceTools")) {
        $("cfgProactiveWorkspaceTools").checked = settings.proactiveWorkspaceTools !== false;
      }
      if ($("cfgShowRoutedModel")) {
        $("cfgShowRoutedModel").value = settings.showRoutedModelInThinking || "true";
        syncSelectUi($("cfgShowRoutedModel"));
      }
      if (typeof window.__syncAdvRoutingSummary === "function") window.__syncAdvRoutingSummary();
      if ($("cfgSanitizeClientSystemPrompt")) {
        const sel = $("cfgSanitizeClientSystemPrompt");
        const sVal =
          settings.sanitizeClientSystemPrompt === true
            ? "true"
            : settings.sanitizeClientSystemPrompt === false
              ? "false"
              : !settings.sanitizeClientSystemPrompt
                ? "whitelist"
                : String(settings.sanitizeClientSystemPrompt);
        const existingLegacy = sel.querySelector('option[value="true"][data-legacy="1"]');
        if (sVal === "true") {
          const legacyOpt = existingLegacy || document.createElement("option");
          legacyOpt.textContent = tr("深度柔化（旧版兼容档）", "Deep Soften (Legacy Compat)");
          if (!existingLegacy) {
            legacyOpt.value = "true";
            legacyOpt.setAttribute("data-legacy", "1");
            const wlOpt = sel.querySelector('option[value="whitelist"]');
            sel.insertBefore(legacyOpt, wlOpt || null);
          }
        } else if (existingLegacy) {
          existingLegacy.remove();
        }
        sel.value = sVal;
        syncSelectUi(sel);
      }
      if ($("cfgToolBridgeMode")) {
        $("cfgToolBridgeMode").value = settings.toolBridgeMode || "auto";
        syncSelectUi($("cfgToolBridgeMode"));
      }
      if (typeof window.__syncPromptUiState === "function") {
        window.__syncPromptUiState();
      }

      window.__lastAffinitiesCache = affinities;
      if ($("affinityCountBadge")) {
        $("affinityCountBadge").textContent = tr(affinities.length + " 条绑定", affinities.length + " pinned");
      }
      if ($("clearAffinityBtn")) {
        $("clearAffinityBtn").disabled = affinities.length === 0;
      }
      if ($("affinityInspectorBox") && $("affinityInspectorBox").classList.contains("open")) {
        renderAffinityInspector(affinities);
      }
      renderRuntimePulse(lastOverviewData && lastOverviewData.runtimeMemory, data);

      $("syncTimeLabel").textContent = tr("更新于 ", "Updated ") + new Date().toLocaleTimeString();
    }

    function renderAffinityInspector(list) {
      const tbody = $("affinityInspectorBody");
      if (!tbody) return;
      const rows = Array.isArray(list) ? list : (window.__lastAffinitiesCache || []);
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--fg-muted);padding:16px;">' + esc(tr("当前无活跃的粘性会话绑定", "No active sticky session bindings")) + '</td></tr>';
        return;
      }
      const slotMap = new Map();
      (poolSlotsCache || []).forEach((s) => slotMap.set(s.slotId, s));
      tbody.innerHTML = rows.map((a) => {
        const s = slotMap.get(a.slotId);
        const acct = s ? (s.label || (s.identity && s.identity.userEmail) || s.maskedKey) : (a.maskedKey || a.slotId);
        const convShort = String(a.conversationKey || "").slice(-8);
        const ttlSec = Math.max(0, Math.round(Number(a.expiresInSeconds || 0)));
        const ttlStr = ttlSec >= 60 ? (Math.floor(ttlSec / 60) + "m " + (ttlSec % 60) + "s") : (ttlSec + "s");
        return '<tr>' +
          '<td><button type="button" class="conv-hash-chip mono" data-click="filterLogByConv" data-arg="' + esc(convShort) + '" title="' + esc(String(a.conversationKey || "")) + '"><span class="conv-dot conv-dot-' + convDotIdx(convShort) + '"></span>#' + esc(convShort) + '</button></td>' +
          '<td class="mono" style="font-size:12px;">' + esc(acct) + '</td>' +
          '<td class="num-col mono">' + fmt(a.hitCount || 0) + '</td>' +
          '<td class="num-col mono" style="color:var(--fg-muted);">' + esc(ttlStr) + '</td>' +
        '</tr>';
      }).join("");
    }
    if ($("affinityCountBadge") && $("affinityInspectorBox")) {
      $("affinityCountBadge").onclick = () => {
        const isOpen = $("affinityInspectorBox").classList.toggle("open");
        $("affinityCountBadge").classList.toggle("open", isOpen);
        $("affinityCountBadge").setAttribute("aria-expanded", isOpen ? "true" : "false");
        if (isOpen) renderAffinityInspector(window.__lastAffinitiesCache || []);
      };
    }

    function renderOverviewAccounts(pool = poolSlotsCache) {
      if (!$("overviewAccountsBody")) return;
      const list = Array.isArray(pool) ? pool : [];
      const urgencyScore = (s) => {
        const inf = Number(s.activeInflight || 0);
        const cd = Number(s.cooldownRemainingMs || 0) > 0 ? 1 : 0;
        const mRem = s.quota && s.quota.premiumApiPool && s.quota.premiumApiPool.remainingPercent != null ? (100 - s.quota.premiumApiPool.remainingPercent) : 0;
        const sRem = s.quota && s.quota.autoPool && s.quota.autoPool.remainingPercent != null ? (100 - s.quota.autoPool.remainingPercent) : 0;
        return inf * 10000 + cd * 5000 + Math.max(mRem, sRem) * 10 + Math.min(9, Number(s.totalSelected || 0) / 100);
      };
      const onlinePool = list.filter((s) => s.enabled).sort((a, b) => {
        const d = urgencyScore(b) - urgencyScore(a);
        return d !== 0 ? d : ((b.addedAt || 0) - (a.addedAt || 0));
      });
      const ovLimit = 5;
      const sortedOvPool = onlinePool.slice(0, ovLimit);
      $("overviewAccountsBody").innerHTML = sortedOvPool.length ? (sortedOvPool.map((s) => {
        const isSyncing = busySyncIds.has(s.slotId);
        const isQueued = !isSyncing && typeof queuedSyncIds !== "undefined" && queuedSyncIds.has(s.slotId);
        const isClearing = busyClearIds.has(s.slotId);
        const isQueuedClear = !isClearing && typeof queuedClearIds !== "undefined" && queuedClearIds.has(s.slotId);
        const isJustDone = !isSyncing && !isClearing && typeof justSyncedIds !== "undefined" && justSyncedIds.has(s.slotId);
        const rowCls = ['clickable-row', (isSyncing || isClearing) ? 'row-busy' : (isJustDone ? 'row-just-synced' : '')].filter(Boolean).join(' ');
        return '<tr class="' + rowCls + '" data-slot-id="' + esc(s.slotId) + '" data-click="jumpToAccountLogs" data-arg="' + esc(s.slotId) + '" title="' + esc(tr("点击筛选查看该账号的请求日志", "Click to filter request logs for this account")) + '">' +
          '<td title="' + esc(tr("凭证指纹: ", "Key: ") + s.maskedKey) + '">' + buildAccountInfoHtml(s, true) + '</td>' +
          '<td>' + buildPlanAndAgentHtml(s) + '</td>' +
          '<td>' + buildQuotaCellWithRefreshHtml(s, isSyncing, isQueued) + '</td>' +
          buildCredRunCellHtml(s, isClearing, isQueuedClear) +
        '</tr>';
      }).join("") + (onlinePool.length > ovLimit
        ? '<tr><td colspan="4" style="text-align:center;color:var(--fg-muted);font-size:11.5px;padding:10px;">' + esc(tr("仅展示前 " + ovLimit + " 个在线账号（共 " + onlinePool.length + " 个在线），点击右上角「管理凭证 →」查看全部", "Showing top " + ovLimit + " of " + onlinePool.length + " online accounts · click Manage Credentials for all")) + '</td></tr>'
        : '')) : '<tr><td colspan="4" style="text-align:center;color:var(--fg-muted);padding:24px;">' + esc(list.length ? tr("当前无在线凭证（可在「凭证与额度池」中查看或恢复）", "No online credentials (check Credentials)") : tr("暂无凭证", "No credentials")) + '</td></tr>';
    }
`;
