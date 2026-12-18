/**
 * Dashboard stylesheet fragment: monochrome Geist/Linear light & dark theme tokens,
 * layout primitives, tables, modals, charts, and responsive rules.
 */
export const DASHBOARD_STYLES = `    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: #0a0a0b;
      --panel: #111113;
      --panel-hover: #18181b;
      --subtle: #161619;
      --border: #242429;
      --border-strong: #34343c;
      --fg: #f4f4f5;
      --fg-muted: #a1a1aa;
      --fg-faint: #8e8e98;
      --cta-bg: #f4f4f5;
      --cta-fg: #09090b;
      --cta-hover: #dcdce0;
      --ok: #10b981;
      --warn: #f59e0b;
      --err: #ef4444;
      --track: #222227;
    }
    :root[data-theme="light"] {
      color-scheme: light;
      --bg: #fafafa;
      --panel: #ffffff;
      --panel-hover: #f4f4f5;
      --subtle: #f4f4f5;
      --border: #e4e4e7;
      --border-strong: #d4d4d8;
      --fg: #09090b;
      --fg-muted: #52525b;
      --fg-faint: #71717a;
      --cta-bg: #18181b;
      --cta-fg: #ffffff;
      --cta-hover: #27272a;
      --ok: #059669;
      --warn: #d97706;
      --err: #dc2626;
      --track: #e4e4e7;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", sans-serif;
      background: var(--bg);
      color: var(--fg);
      font-size: 13px;
      line-height: 1.5;
      font-variant-numeric: tabular-nums;
      -webkit-font-smoothing: antialiased;
    }
    .mono {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
    }

    input, select, textarea {
      font: inherit;
      font-size: 12.5px;
      color: var(--fg);
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 5px 10px;
      transition: border-color 0.12s;
    }
    input:not([type="checkbox"]), select { height: 32px; }
    select {
      appearance: none; -webkit-appearance: none;
      padding-right: 28px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 9px center;
      cursor: pointer;
    }
    select:hover { border-color: var(--border-strong); }
    .c-sel-wrap { position: relative; display: inline-flex; align-items: center; }
    .c-sel-native { position: absolute !important; inset: 0; opacity: 0; pointer-events: none; width: 100%; height: 100%; }
    .c-sel-trigger {
      height: 32px; width: 100%; min-width: 0; max-width: 100%; overflow: hidden; padding: 0 28px 0 10px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 6px;
      font: inherit; font-size: 12.5px; font-weight: 400;
      display: inline-flex; align-items: center; justify-content: flex-start; gap: 6px;
      cursor: pointer; white-space: nowrap; text-align: left;
      transition: border-color 0.12s, background-color 0.12s;
    }
    .c-sel-trigger:hover { border-color: var(--border-strong); background: var(--panel-hover); }
    .c-sel-trigger.open { border-color: var(--fg-muted); }
    .c-sel-trigger-lbl { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
    .c-sel-chev {
      position: absolute; right: 9px; top: 50%; transform: translateY(-50%);
      width: 12px; height: 12px; color: var(--fg-muted); pointer-events: none; transition: transform 0.14s ease;
    }
    .c-sel-trigger.open + .c-sel-chev { transform: translateY(-50%) rotate(180deg); }
    .c-sel-wrap.has-clear .c-sel-chev { display: none; }
    .c-sel-clear {
      position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
      width: 18px; height: 18px; padding: 0; border: none; border-radius: 99px;
      background: transparent; color: var(--fg-muted);
      display: none; align-items: center; justify-content: center; cursor: pointer;
      transition: background-color 0.12s, color 0.12s;
    }
    .c-sel-wrap.has-clear .c-sel-clear { display: inline-flex; }
    .c-sel-clear:hover { background: var(--subtle); color: var(--fg); }
    .c-sel-clear svg { width: 11px; height: 11px; pointer-events: none; }
    .c-sel-menu {
      position: fixed; z-index: 120; display: none;
      background: var(--panel); color: var(--fg); border: 1px solid var(--border-strong);
      border-radius: 8px; padding: 4px; min-width: 160px; max-width: calc(100vw - 16px); max-height: 280px;
      overflow-x: hidden; overflow-y: auto;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
    }
    .c-sel-menu.open { display: block; }
    .c-sel-opt {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      width: 100%; min-width: 0; padding: 6px 9px; border-radius: 5px; border: none; background: transparent;
      color: var(--fg); font: inherit; font-size: 12.5px; font-weight: 400; text-align: left; cursor: pointer;
      overflow-x: hidden; text-overflow: ellipsis;
    }
    .c-sel-opt > span { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .c-sel-opt:hover { background: var(--panel-hover); }
    .c-sel-opt.active { background: var(--subtle); font-weight: 500; }
    .c-sel-chk { width: 13px; height: 13px; flex-shrink: 0; color: var(--ok); opacity: 0; }
    .c-sel-opt.active .c-sel-chk { opacity: 1; }
    input[type="checkbox"] { width: 15px; height: 15px; margin: 0; padding: 0; vertical-align: middle; cursor: pointer; accent-color: var(--cta-bg); }
    input:focus-visible, select:focus-visible, textarea:focus-visible, button:focus-visible, .clickable-row:focus-visible {
      outline: 2px solid var(--fg-muted);
      outline-offset: 2px;
    }
    .switch input:focus-visible + .slider {
      outline: 2px solid var(--fg-muted);
      outline-offset: 2px;
    }
    button {
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      height: 32px;
      color: var(--fg);
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0 12px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: background-color 0.12s, border-color 0.12s;
      white-space: nowrap;
    }
    button:hover { background: var(--panel-hover); border-color: var(--border-strong); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-solid {
      background: var(--cta-bg);
      color: var(--cta-fg);
      border-color: var(--cta-bg);
    }
    .btn-solid:hover { background: var(--cta-hover); border-color: var(--cta-hover); }
    .btn-ghost { background: transparent; border-color: transparent; color: var(--fg-muted); padding: 5px 8px; }
    .btn-ghost:hover { background: var(--panel-hover); color: var(--fg); border-color: transparent; }
    .btn-danger { color: var(--err); }
    .btn-danger:hover { border-color: var(--err); background: rgba(239,68,68,0.06); }
    .btn-revoked { color: #7e22ce; border-color: rgba(126,34,206,0.4); }
    .btn-revoked:hover { border-color: #7e22ce; background: rgba(126,34,206,0.08); }
    .reason-revoked { color: #7e22ce; }
    :root[data-theme="dark"] .btn-revoked { color: #c084fc; border-color: rgba(192,132,252,0.45); }
    :root[data-theme="dark"] .btn-revoked:hover { border-color: #c084fc; background: rgba(192,132,252,0.12); }
    :root[data-theme="dark"] .reason-revoked { color: #c084fc; }
    .btn-xs { height: 24px; padding: 0 8px; font-size: 11.5px; border-radius: 4px; white-space: nowrap; }
    /* Action Dropdowns (unified pixel-for-pixel with .c-sel-menu & viewport-fixed to prevent clipping) */
    .act-dd { position: relative; display: inline-flex; align-items: center; }
    button.act-dd-trigger {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 0 10px 0 11px; font-weight: 500;
    }
    .act-dd.open button.act-dd-trigger { border-color: var(--fg-muted); background: var(--panel-hover); }
    .act-dd-chev {
      width: 12px; height: 12px; color: var(--fg-muted); flex-shrink: 0;
      transition: transform 0.14s ease;
    }
    .act-dd.open .act-dd-chev { transform: rotate(180deg); }
    .act-dd-menu {
      position: fixed; z-index: 120; display: none;
      min-width: 156px; padding: 4px;
      background: var(--panel); color: var(--fg);
      border: 1px solid var(--border-strong); border-radius: 8px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
    }
    .act-dd.open .act-dd-menu { display: block; }
    button.act-dd-item {
      display: flex; align-items: center; justify-content: flex-start; gap: 8px;
      width: 100%; height: auto; min-height: 0; padding: 6px 9px;
      border: none; border-radius: 5px; background: transparent;
      color: var(--fg); font-size: 12.5px; font-weight: 400; text-align: left;
      cursor: pointer; white-space: nowrap;
    }
    button.act-dd-item:hover:not(:disabled) { background: var(--panel-hover); border-color: transparent; }
    button.act-dd-item.danger { color: var(--err); }
    button.act-dd-item.danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.08); border-color: transparent; }
    .act-dd-sep { height: 1px; background: var(--border); margin: 4px 5px; }
    .act-dd-grp-lbl {
      padding: 4px 9px 2px; font-size: 10.5px; font-weight: 600;
      letter-spacing: 0.02em; color: var(--fg-faint); user-select: none;
    }

    /* Login Gate */
    #loginGate {
      min-height: 100vh;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .login-box {
      width: 100%;
      max-width: 380px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 28px 24px 22px;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.06);
    }
    .login-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
    .login-mark {
      width: 24px; height: 24px; border: 1px solid var(--border-strong);
      border-radius: 5px; display: flex; align-items: center; justify-content: center;
    }
    .login-head h1 { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
    .login-desc { color: var(--fg-muted); font-size: 12px; margin-bottom: 18px; line-height: 1.55; }
    .login-form { display: flex; flex-direction: column; gap: 12px; }
    .login-form input { width: 100%; padding: 8px 11px; height: 36px; }
    .login-form button[type="submit"] { width: 100%; padding: 8px 12px; height: 36px; font-size: 13px; }
    .pwd-wrap { position: relative; display: flex; align-items: center; }
    .pwd-wrap input { padding-right: 36px; }
    .pwd-eye-btn {
      position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
      width: 28px; height: 28px; padding: 0; border: none; background: transparent;
      color: var(--fg-muted); border-radius: 5px;
    }
    .pwd-eye-btn:hover { background: var(--panel-hover); color: var(--fg); border-color: transparent; }
    .login-err { color: var(--err); font-size: 12px; min-height: 16px; }
    .login-foot {
      margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border);
      font-size: 11px; color: var(--fg-faint); text-align: center; line-height: 1.5;
    }

    /* App Shell */
    #appShell {
      display: none;
      min-height: 100vh;
      min-width: 0;
      max-width: 100%;
      grid-template-columns: 220px minmax(0, 1fr);
    }
    @media (max-width: 860px) {
      #appShell { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
      aside {
        position: static !important;
        height: auto !important;
        border-right: none !important;
        border-bottom: 1px solid var(--border);
        padding: 10px 14px 10px !important;
      }
      .brand-row {
        padding: 0 2px 8px !important;
        margin-bottom: 8px !important;
      }
      .nav-list {
        flex-direction: row !important;
        overflow-x: auto;
        gap: 6px !important;
        padding-bottom: 2px;
        padding-right: 18px;
        scrollbar-width: none;
        -webkit-mask-image: linear-gradient(to right, #000 0%, #000 92%, transparent 100%);
        mask-image: linear-gradient(to right, #000 0%, #000 92%, transparent 100%);
      }
      .aside-foot { display: none !important; }
      .nav-list::-webkit-scrollbar { display: none; }
      .nav-item {
        width: auto !important;
        flex-shrink: 0;
        padding: 6px 10px !important;
        font-size: 12px !important;
        height: 32px;
      }
      .topbar {
        height: auto !important;
        min-height: 48px;
        padding: 8px 14px !important;
        flex-wrap: wrap;
        gap: 6px 10px !important;
      }
      .topbar-left { white-space: nowrap; flex-shrink: 0; font-size: 13.5px !important; }
      .topbar-right { flex-wrap: nowrap; gap: 2px !important; margin-left: auto; }
      .tb-icon-btn { min-width: 38px !important; height: 34px !important; padding: 2px 6px !important; }
      .tb-lbl { font-size: 10px !important; }
      .workspace { padding: 14px 12px !important; }
      th.ops-cell, td.ops-cell {
        position: static !important;
        box-shadow: none !important;
        border-left: 1px solid var(--border);
      }
    }
    @media (max-width: 560px) {
      .sync-time { display: none; }
      .tb-lbl { display: none; }
      .tb-icon-btn { min-width: 32px !important; width: 32px; padding: 0 !important; }
    }

    aside {
      position: sticky;
      top: 0;
      height: 100vh;
      overflow-y: auto;
      background: var(--panel);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 16px 12px;
    }
    .brand-row {
      display: flex; align-items: center; gap: 7px;
      padding: 4px 6px 16px; border-bottom: 1px solid var(--border); margin-bottom: 12px;
    }
    .brand-title { font-size: 13px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
    .brand-ver {
      font-size: 10.5px; color: var(--fg-muted); margin-left: auto; flex-shrink: 0;
      border: 1px solid transparent; background: transparent; padding: 1px 5px; height: auto;
      border-radius: 5px; cursor: pointer;
    }
    .brand-ver:hover { background: var(--subtle); color: var(--fg); border-color: var(--border); }

    .nav-list { display: flex; flex-direction: column; gap: 2px; }
    .nav-item {
      width: 100%; justify-content: flex-start; border: 1px solid transparent; background: transparent;
      color: var(--fg-muted); padding: 7px 10px; border-radius: 6px; font-size: 13px; font-weight: 500;
      overflow: hidden;
    }
    .nav-item:hover { background: var(--panel-hover); color: var(--fg); border-color: transparent; }
    .nav-item.active { background: var(--subtle); color: var(--fg); border-color: var(--border); }
    .nav-item svg { width: 15px; height: 15px; stroke-width: 1.7; flex-shrink: 0; }
    .nav-count {
      margin-left: auto; font-size: 11px; color: var(--fg-muted); flex-shrink: 0;
      background: var(--bg); border: 1px solid var(--border); border-radius: 99px; padding: 0 6px;
    }

    .aside-foot {
      padding-top: 10px; padding-bottom: 2px; margin-top: 12px;
      display: flex; flex-direction: column; flex-shrink: 0;
    }
    .sys-pulse-card {
      background: var(--subtle);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      font-variant-numeric: tabular-nums;
    }
    .sys-pulse-hdr {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-size: 11px; line-height: 1.2;
    }
    .sys-pulse-state {
      display: inline-flex; align-items: center; gap: 5px;
      font-weight: 500; color: var(--fg);
    }
    .sys-pulse-up {
      font-size: 10.5px; color: var(--fg-muted);
    }
    .sys-metric {
      display: flex; flex-direction: column; gap: 3px;
    }
    .sys-metric-row {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-size: 10.5px; line-height: 1.25;
    }
    .sys-metric-k { color: var(--fg-muted); }
    .sys-metric-v { color: var(--fg); font-weight: 500; }
    .sys-metric-v.is-warn { color: var(--warn); }
    .sys-metric-v.is-err { color: var(--err); }
    .sys-bar {
      height: 3px; width: 100%; border-radius: 99px;
      background: color-mix(in srgb, var(--fg) 10%, transparent);
      overflow: hidden;
    }
    .sys-bar-fill {
      height: 100%; border-radius: 99px;
      background: color-mix(in srgb, var(--fg) 58%, transparent);
      transition: width 0.35s ease, background-color 0.2s ease;
    }
    .sys-bar-fill.is-warn { background: var(--warn); }
    .sys-bar-fill.is-err { background: var(--err); }
    .storage-warn-banner {
      display: none; align-items: center; justify-content: space-between; gap: 12px;
      padding: 10px 14px; margin-bottom: 14px; border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--err) 40%, var(--border));
      background: color-mix(in srgb, var(--err) 8%, var(--panel));
      color: var(--err); font-size: 12.5px; line-height: 1.45;
    }
    .storage-warn-banner.show { display: flex; }

    /* Unified Inline Status Filter Chips (single-row inside .batch-bar-row) */
    .inline-chips {
      display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; min-width: 0; flex-shrink: 0;
    }
    .bar-summary {
      font-size: 11.5px; color: var(--fg-muted); white-space: nowrap; flex-shrink: 0;
    }
    .batch-bar-right { margin-left: auto; justify-content: flex-end; }
    .qchip {
      display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px;
      border-radius: 6px; border: 1px solid var(--border); background: var(--panel);
      color: var(--fg-muted); font-size: 11.5px; font-weight: 500; cursor: pointer;
      white-space: nowrap; transition: background-color 0.12s, color 0.12s, border-color 0.12s;
    }
    .qchip:hover { background: var(--panel-hover); color: var(--fg); border-color: var(--border-strong); }
    .qchip.active { background: var(--fg); color: var(--panel); border-color: var(--fg); }
    .qchip.active .qchip-cnt { color: inherit; opacity: 0.85; }
    .qchip-cnt { font-size: 11px; color: var(--fg-faint); }
    .qchip-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
    .qchip.is-warn:not(.active) { border-color: color-mix(in srgb, var(--warn) 38%, var(--border)); color: var(--warn); }
    .qchip.is-err:not(.active) { border-color: color-mix(in srgb, var(--err) 38%, var(--border)); color: var(--err); }
    @media (max-width: 1180px) {
      .inline-chips { flex-wrap: wrap; }
      .batch-bar-right { margin-left: 0; }
    }

    /* Auto-collapsed zero-anomaly Overview strip */
    #ovAnomaliesPanel.is-collapsed .panel-hdr { padding: 10px 18px; border-bottom: none; }
    #ovAnomaliesPanel.is-collapsed .panel-hdr p { display: none; }
    #ovAnomaliesPanel.is-collapsed #ovAnomaliesGrid { display: none; }
    .anom-hdr-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .anom-zero-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); display: inline-block; margin-right: 6px; vertical-align: middle; }

    /* Live inflight pulse & clickable copy chips */
    .inflight-pulse {
      display: inline-flex; align-items: center; gap: 3px; margin-left: 6px;
      padding: 0 6px; height: 17px; border-radius: 99px; font-size: 10px; font-weight: 600;
      color: #1d4ed8; background: rgba(37,99,235,0.10);
    }
    :root[data-theme="dark"] .inflight-pulse { color: #93c5fd; background: rgba(59,130,246,0.18); }
    .copy-chip {
      cursor: pointer; border-radius: 4px; transition: background-color 0.12s, color 0.12s, border-color 0.12s;
    }
    .copy-chip:hover { color: var(--fg); background: var(--panel-hover); }
    .copy-chip.is-copied { color: var(--ok) !important; border-color: color-mix(in srgb, var(--ok) 45%, var(--border)) !important; }
    .effort-chips { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .effort-chip {
      display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 4px;
      border: 1px solid var(--border); background: var(--subtle);
      font-size: 10.5px; color: var(--fg-muted); line-height: 1.4;
    }
    .pg-metrics-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .pg-metric-pill {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 99px;
      font-size: 11px; background: var(--subtle); border: 1px solid var(--border); color: var(--fg-muted);
    }

    /* Request Trace Drawer Latency Waterfall */
    .wf-card {
      padding: 10px 14px; border-radius: 6px; background: var(--subtle); border: 1px solid var(--border);
      display: flex; flex-direction: column; gap: 7px;
    }
    .wf-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: var(--fg-muted); flex-wrap: wrap; }
    .wf-bar {
      width: 100%; height: 8px; border-radius: 99px; background: var(--track); overflow: hidden;
      display: flex;
    }
    .wf-seg-ttft { height: 100%; background: #3b82f6; }
    .wf-seg-gen { height: 100%; background: #10b981; }
    .wf-legend { display: flex; align-items: center; gap: 12px; font-size: 11px; color: var(--fg-muted); flex-wrap: wrap; }
    .wf-sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }

    /* Expandable Live Sticky Affinities Inspector */
    .aff-inspector {
      display: none; border-top: 1px solid var(--border); background: var(--bg);
    }
    .aff-inspector.open { display: block; }
    .aff-badge-btn {
      display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px;
      border-radius: 99px; font-size: 11px; font-weight: 500;
      border: 1px solid var(--border); background: var(--subtle); color: var(--fg-muted); cursor: pointer;
    }
    .aff-badge-btn:hover { background: var(--panel-hover); color: var(--fg); border-color: var(--border-strong); }
    .aff-badge-btn.open { border-color: var(--fg-muted); color: var(--fg); }

    .main-col { display: flex; flex-direction: column; min-width: 0; }
    .topbar {
      position: sticky; top: 0; z-index: 20;
      height: 56px; border-bottom: 1px solid var(--border); background: var(--panel);
      padding: 0 24px; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    }
    .topbar-left { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 14px; }
    .topbar-right { display: flex; align-items: center; gap: 4px; }
    .sync-time { font-size: 12px; color: var(--fg-muted); margin-right: 8px; }
    .tb-icon-btn {
      display: inline-flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 2px; min-width: 48px; height: 42px; padding: 4px 8px;
      border-radius: 6px; border: 1px solid transparent; background: transparent;
      color: var(--fg-muted); cursor: pointer; transition: background-color 0.15s, color 0.15s, border-color 0.15s;
    }
    .tb-icon-btn:hover { background: var(--panel-hover); color: var(--fg); border-color: var(--border); }
    .tb-icon-btn svg { width: 15px; height: 15px; stroke-width: 1.8; flex-shrink: 0; }
    .tb-lbl { font-size: 10.5px; line-height: 1.1; white-space: nowrap; }

    .workspace { padding: 24px; max-width: none; width: 100%; min-width: 0; overflow-x: clip; }
    .view-pane { display: none; min-width: 0; }
    .view-pane.active { display: block; min-width: 0; max-width: 100%; }

    .onboard-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      padding: 14px 18px;
      margin-bottom: 18px;
      background: var(--panel);
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
    }
    .onboard-banner.show { display: flex; }
    .onboard-title { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
    .onboard-steps { font-size: 12px; color: var(--fg-muted); line-height: 1.6; }
    .onboard-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

    /* Segmented 1px Metric Strip */
    .metric-strip {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      background: var(--border);
      gap: 1px;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      margin-bottom: 18px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
    }
    @media (max-width: 1120px) {
      .metric-strip { grid-template-columns: repeat(3, 1fr); }
      .metric-strip .metric-cell:nth-child(5) { grid-column: span 2; }
    }
    @media (max-width: 720px) {
      .metric-strip { grid-template-columns: repeat(2, 1fr); }
      .metric-strip .metric-cell:nth-child(5) { grid-column: 1 / -1; }
    }
    .metric-cell { background: var(--panel); padding: 15px 16px; min-width: 0; }
    .metric-k { font-size: 12px; color: var(--fg-muted); margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; gap: 6px; white-space: nowrap; }
    .metric-v { font-size: 22px; font-weight: 600; letter-spacing: -0.025em; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .metric-s { font-size: 11.5px; color: var(--fg-muted); margin-top: 6px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .metric-link {
      display: inline; height: auto; padding: 0; border: none; background: transparent;
      color: var(--err); font-size: inherit; font-weight: 600; cursor: pointer;
      text-decoration: underline dotted; text-underline-offset: 2px;
    }
    .metric-link:hover { background: transparent; border: none; opacity: 0.85; }

    /* Overview charts (inline SVG, no external libs) */
    .ov-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
    .seg button { height: 30px; padding: 0 12px; font-size: 12px; border: none; border-radius: 0; background: var(--panel); color: var(--fg-muted); }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.active { background: var(--cta-bg); color: var(--cta-fg); }
    .seg-sm button { height: 24px; padding: 0 9px; font-size: 11.5px; }
    .ov-note { font-size: 12px; color: var(--fg-muted); }
    .ov-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; align-items: stretch; }
    @media (max-width: 900px) { .ov-grid { grid-template-columns: 1fr; } }
    .ov-grid > .panel-box { display: flex; flex-direction: column; }

    /* Upstream anomaly telemetry card */
    .anom-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 1px;
      background: var(--border);
    }
    @media (max-width: 1080px) { .anom-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { .anom-grid { grid-template-columns: 1fr; } }
    button.anom-cell {
      background: var(--panel);
      padding: 14px 16px;
      min-width: 0;
      width: 100%;
      height: auto;
      min-height: 0;
      border: 0;
      border-radius: 0;
      font: inherit;
      font-weight: 400;
      color: inherit;
      text-align: left;
      white-space: normal;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      justify-content: flex-start;
      gap: 8px;
      transition: background 0.14s ease;
    }
    button.anom-cell:hover {
      background: var(--panel-hover);
      border-color: transparent;
    }
    button.anom-cell:focus-visible {
      outline: 2px solid var(--fg-muted);
      outline-offset: -2px;
    }
    .anom-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--fg-muted);
    }
    .anom-title {
      font-weight: 500;
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .anom-1h {
      font-size: 11px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 99px;
      border: 1px solid var(--border);
      background: var(--subtle);
      color: var(--fg-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .anom-1h.is-warn {
      color: var(--warn);
      border-color: var(--warn);
    }
    .anom-1h.is-err {
      color: var(--err);
      border-color: var(--err);
    }
    .anom-nums {
      display: flex;
      align-items: baseline;
      gap: 10px;
      flex-wrap: wrap;
      font-variant-numeric: tabular-nums;
    }
    .anom-val {
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
      line-height: 1.15;
    }
    .anom-badge {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .anom-sub {
      font-size: 11.5px;
      color: var(--fg-muted);
      white-space: nowrap;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .anom-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      min-height: 22px;
      align-items: center;
    }
    .anom-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 100%;
      padding: 2px 7px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--subtle);
      font-size: 11px;
      color: var(--fg-muted);
      font-variant-numeric: tabular-nums;
    }
    .anom-chip-k {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 150px;
    }
    .anom-chip-c {
      font-weight: 600;
      color: var(--fg);
      flex-shrink: 0;
    }
    .anom-empty {
      font-size: 11.5px;
      color: var(--fg-faint);
    }
    .ov-chart { position: relative; flex: 1; padding: 16px 18px; min-height: 210px; display: flex; align-items: center; }
    #ovTrend svg { width: 100%; height: auto; display: block; overflow: visible; }
    #ovDonut svg { flex-shrink: 0; display: block; overflow: visible; }
    .ov-empty { width: 100%; color: var(--fg-muted); font-size: 12px; text-align: center; padding: 52px 0; }
    .ov-donut-wrap { width: 100%; display: flex; align-items: center; gap: 24px; }
    @media (max-width: 1180px) {
      .ov-donut-wrap { flex-direction: column; gap: 14px; }
      .ov-donut-legend { width: 100%; }
    }
    .ov-donut-arc { cursor: pointer; transition: stroke-width 0.16s ease, opacity 0.16s ease; }
    .ov-donut-legend { flex: 1; min-width: 0; font-size: 12px; display: grid; gap: 4px; font-variant-numeric: tabular-nums; }
    .ov-dl-row {
      display: grid; grid-template-columns: 10px minmax(0, 1fr) auto auto; align-items: center; gap: 8px;
      padding: 5px 8px; border-radius: 6px; cursor: pointer; transition: background-color 0.12s ease, opacity 0.16s ease;
    }
    .ov-dl-row:hover, .ov-dl-row.is-hot { background: var(--panel-hover); }
    .ov-dl-nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .ov-dl-req { color: var(--fg-muted); text-align: right; white-space: nowrap; font-size: 11.5px; }
    .ov-dl-tok { color: var(--fg); text-align: right; white-space: nowrap; min-width: 96px; font-weight: 500; }
    .ov-tip {
      position: fixed; z-index: 90; pointer-events: none; opacity: 0;
      background: var(--panel); color: var(--fg); border: 1px solid var(--border-strong);
      border-radius: 8px; padding: 8px 11px; font-size: 11.5px; line-height: 1.45;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14); transition: opacity 0.1s ease;
      font-variant-numeric: tabular-nums; min-width: 150px; max-width: 280px;
    }
    .ov-tip.show { opacity: 1; }
    .ov-tip-hdr { font-weight: 600; margin-bottom: 4px; word-break: break-all; }
    .ov-tip-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .ov-tip-k { display: inline-flex; align-items: center; gap: 6px; color: var(--fg-muted); }
    .ov-sw { width: 9px; height: 9px; border-radius: 2px; flex: none; }
    .ov-legend { font-size: 11.5px; color: var(--fg-muted); display: inline-flex; gap: 14px; align-items: center; }
    .ov-rank { padding: 12px 16px 16px; display: grid; gap: 11px; font-variant-numeric: tabular-nums; }
    .ov-rank-row { display: grid; grid-template-columns: minmax(100px, 170px) 1fr auto; gap: 12px; align-items: center; font-size: 12px; }
    .ov-rank-row .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .ov-track { height: 7px; background: var(--subtle); border: 1px solid var(--border); border-radius: 99px; overflow: hidden; }
    .ov-fill { height: 100%; background: var(--ok); border-radius: 99px; transition: width 0.25s ease; }

    /* Panels & Tables */
    .panel-box {
      position: relative;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      margin-bottom: 18px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
      min-width: 0;
      max-width: 100%;
    }
    .panel-box.is-loading::before {
      content: "";
      position: absolute;
      top: 0;
      left: 0;
      height: 1.5px;
      width: 34%;
      background: var(--fg);
      opacity: 0.72;
      z-index: 4;
      animation: panelProgressSlide 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite;
    }
    @keyframes panelProgressSlide {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(390%); }
    }
    @keyframes quickSpin {
      to { transform: rotate(360deg); }
    }
    .inline-spin {
      display: inline-block;
      width: 11px;
      height: 11px;
      border: 1.5px solid var(--border-strong);
      border-top-color: var(--fg);
      border-radius: 50%;
      vertical-align: -1.5px;
      flex-shrink: 0;
      animation: quickSpin 0.7s linear infinite;
    }
    tbody tr.row-busy td {
      background: color-mix(in srgb, var(--subtle) 85%, var(--fg) 3%);
    }
    @keyframes credRowDoneFlash {
      0% { background-color: color-mix(in srgb, var(--ok) 14%, var(--panel)); }
      100% { background-color: transparent; }
    }
    @keyframes credOpsDoneFlash {
      0% { background-color: color-mix(in srgb, var(--ok) 14%, var(--panel)); }
      100% { background-color: var(--panel); }
    }
    tbody tr.row-just-synced td {
      animation: credRowDoneFlash 0.85s cubic-bezier(0.22, 1, 0.36, 1);
    }
    tbody tr.row-just-synced td.ops-cell {
      animation: credOpsDoneFlash 0.85s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .quota-queued-dim { opacity: 0.68; transition: opacity 0.2s cubic-bezier(0.22, 1, 0.36, 1); }
    .cred-queue-tag {
      height: 20px; padding: 0 6px; border-radius: 4px; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 10.5px; font-weight: 500; white-space: nowrap;
      color: var(--fg-muted); background: var(--subtle); border: 1px solid var(--border);
    }
    @media (prefers-reduced-motion: reduce) {
      .panel-box.is-loading::before, .inline-spin, tbody tr.row-just-synced td { animation: none; }
      .quota-queued-dim { transition: none; }
    }
    .panel-hdr {
      padding: 13px 18px;
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    }
    .panel-hdr h2 { font-size: 13px; font-weight: 600; }
    .panel-hdr p { font-size: 12px; color: var(--fg-muted); }

    .batch-bar {
      padding: 8px 18px;
      border-bottom: 1px solid var(--border);
      background: var(--subtle);
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      min-height: 44px;
      transition: background-color 0.14s ease, border-color 0.14s ease;
    }
    .batch-bar.has-selection {
      background: color-mix(in srgb, var(--subtle) 78%, var(--fg) 5%);
    }
    .batch-bar-row {
      width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .batch-bar-group {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0;
    }
    .bulk-count-pill {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 12.5px; font-weight: 600; color: var(--fg); white-space: nowrap;
    }
    .bulk-actions {
      display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    }
    .bulk-actions button {
      height: 28px; padding: 0 10px; font-size: 12px;
    }
    .bulk-sep {
      width: 1px; height: 16px; background: var(--border-strong); margin: 0 2px; flex-shrink: 0;
    }

    .table-wrap {
      overflow-x: auto;
      overflow-y: hidden;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
    }
    .table-wrap.vscroll-wrap {
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: var(--border-strong) transparent;
    }
    .table-wrap.vscroll-wrap::-webkit-scrollbar { width: 6px; height: 6px; }
    .table-wrap.vscroll-wrap::-webkit-scrollbar-track { background: transparent; }
    .table-wrap.vscroll-wrap::-webkit-scrollbar-thumb {
      background: var(--border-strong);
      border-radius: 99px;
    }
    .table-wrap.vscroll-wrap::-webkit-scrollbar-thumb:hover { background: var(--fg-faint); }
    .table-wrap.vscroll-ck { max-height: clamp(340px, 54vh, 600px); }
    .table-wrap.vscroll-cred { max-height: calc(100vh - 224px); min-height: 420px; }
    .table-wrap.vscroll-logs { max-height: calc(100vh - 224px); min-height: 420px; }
    .table-wrap.vscroll-wrap thead th {
      position: sticky;
      top: 0;
      z-index: 6;
      background: var(--subtle);
      box-shadow: inset 0 -1px 0 var(--border);
    }
    .table-wrap.vscroll-wrap thead th.ops-cell {
      z-index: 8;
    }
    tr.vscroll-spacer, tr.vscroll-spacer td {
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      pointer-events: none;
      line-height: 0;
      font-size: 0;
      height: 0;
    }
    tr.vscroll-spacer:hover td { background: transparent !important; }
    /* Unified pixel-locked selection (col 1) + toggle switch (col 2) grid across Credentials, Sub-Keys, and Models */
    table.has-sel-toggle th:nth-child(1),
    table.has-sel-toggle td:nth-child(1) {
      width: 44px;
      padding: 8px 4px 8px 18px;
      text-align: left;
      overflow: visible;
      text-overflow: clip;
    }
    table.has-sel-toggle th:nth-child(2),
    table.has-sel-toggle td:nth-child(2) {
      width: 68px;
      padding: 8px 8px;
      text-align: left;
      overflow: visible;
      text-overflow: clip;
    }
    table.ck-table { width: 100%; table-layout: fixed; min-width: 1130px; }
    table.ck-table th, table.ck-table td { padding: 9px 7px; }
    table.ck-table td:not(.ops-cell):not(:nth-child(1)):not(:nth-child(2)) { overflow: hidden; text-overflow: ellipsis; }
    table.ck-table th:first-child, table.ck-table td:first-child { padding: 9px 4px 9px 18px; }
    table.ck-table th:nth-child(2), table.ck-table td:nth-child(2) { padding: 9px 8px; }
    table.ck-table th:last-child, table.ck-table td:last-child { padding-right: 18px; }
    table.ck-table th:nth-child(4) { width: 184px; }
    table.ck-table th:nth-child(5) { width: 194px; }
    table.ck-table th:nth-child(6) { width: 170px; }
    table.ck-table th:nth-child(7) { width: 132px; }
    table.ck-table th:nth-child(8) { width: 192px; }
    table.models-table { width: 100%; table-layout: fixed; min-width: 980px; }
    table.models-table td:not(:nth-child(1)):not(:nth-child(2)) { overflow: hidden; text-overflow: ellipsis; }
    table.models-table th:nth-child(3) { width: 176px; }
    table.models-table th:nth-child(4) { width: 246px; }
    table.models-table th:nth-child(5) { width: 172px; }
    table.models-table th:nth-child(7) { width: 126px; }
    .ck-name-wrap {
      display: flex; flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0; max-width: 100%;
    }
    .ck-name-text {
      font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
    }
    .ck-name-tags {
      display: inline-flex; align-items: center; gap: 4px; flex-wrap: nowrap;
    }
    table {
      width: max-content;
      min-width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 12.5px;
    }
    th {
      text-align: left; padding: 8px 10px; font-size: 11px; font-weight: 500;
      color: var(--fg-muted); background: var(--subtle); border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }
    td {
      padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: middle;
      white-space: nowrap; background: var(--panel);
    }
    table.logs-table { width: 100%; table-layout: fixed; min-width: 1040px; }
    table.logs-table th, table.logs-table td { padding: 8px 10px; overflow: hidden; text-overflow: ellipsis; }
    table.logs-table th:nth-child(1) { width: 118px; }
    table.logs-table th:nth-child(2) { width: 72px; }
    table.logs-table th:nth-child(4) { width: 210px; }
    table.logs-table th:nth-child(5) { width: 268px; }
    table.logs-table th:nth-child(6) { width: 92px; }
    table.logs-table th:nth-child(7) { width: 138px; }
    table.logs-table td:nth-child(3) .cell-stack > div:first-child {
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
    }
    table th:first-child, table td:first-child { padding-left: 18px; }
    table th:last-child, table td:last-child { padding-right: 18px; }
    th.num-col, td.num-col { text-align: right; }
    .cell-stack { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .cell-stack.align-right { align-items: flex-end; text-align: right; }
    .acct-cell-name {
      font-weight: 500; font-size: 12.5px; color: var(--fg); line-height: 1.35;
      max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .cell-meta-line {
      display: inline-flex; align-items: center; gap: 5px; flex-wrap: nowrap; max-width: 100%;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-size: 11px; color: var(--fg-faint); line-height: 1.35;
    }
    .log-proto-sub {
      font-size: 11px; color: var(--fg-faint); line-height: 1.35;
      max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .meta-dot { opacity: 0.45; }
    .pill {
      display: inline-flex; align-items: center; gap: 3px; white-space: nowrap;
      padding: 1px 6px; border-radius: 99px; font-size: 10.5px; font-weight: 500; line-height: 1.45;
      color: var(--fg-muted); background: var(--subtle);
    }
    .pill-blue { color: #1d4ed8; background: rgba(37,99,235,0.09); }
    :root[data-theme="dark"] .pill-blue { color: #93c5fd; background: rgba(59,130,246,0.16); }
    .pill-ok { color: #047857; background: rgba(5,150,105,0.09); }
    :root[data-theme="dark"] .pill-ok { color: #34d399; background: rgba(16,185,129,0.16); }
    .pill-warn { color: #b45309; background: rgba(217,119,6,0.10); }
    :root[data-theme="dark"] .pill-warn { color: #fbbf24; background: rgba(245,158,11,0.16); }
    .pill-err { color: #b91c1c; background: rgba(220,38,38,0.09); }
    :root[data-theme="dark"] .pill-err { color: #f87171; background: rgba(239,68,68,0.16); }
    .sig-row { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; min-height: 19px; max-width: 100%; overflow: hidden; }
    .sig-row .pill { padding: 1px 5px; }
    .conv-hash-chip {
      display: inline-flex; align-items: center; padding: 0 6px 0 5px; height: 18px;
      border-radius: 4px; border: 1px solid var(--border); background: var(--subtle);
      color: var(--fg-muted); font-size: 10.5px; font-weight: 500; line-height: 1;
      letter-spacing: 0.01em; cursor: pointer; white-space: nowrap; gap: 4px;
      transition: background-color 0.12s, color 0.12s, border-color 0.12s;
    }
    .conv-dot {
      width: 5.5px; height: 5.5px; border-radius: 50%; flex-shrink: 0; opacity: 0.85;
    }
    .conv-dot-0 { background: #6366f1; }
    .conv-dot-1 { background: #0d9488; }
    .conv-dot-2 { background: #d97706; }
    .conv-dot-3 { background: #e11d48; }
    .conv-dot-4 { background: #7c3aed; }
    .conv-dot-5 { background: #0284c7; }
    .conv-dot-6 { background: #059669; }
    .conv-dot-7 { background: #64748b; }
    :root[data-theme="dark"] .conv-dot-0 { background: #818cf8; }
    :root[data-theme="dark"] .conv-dot-1 { background: #2dd4bf; }
    :root[data-theme="dark"] .conv-dot-2 { background: #fbbf24; }
    :root[data-theme="dark"] .conv-dot-3 { background: #fb7185; }
    :root[data-theme="dark"] .conv-dot-4 { background: #a78bfa; }
    :root[data-theme="dark"] .conv-dot-5 { background: #38bdf8; }
    :root[data-theme="dark"] .conv-dot-6 { background: #34d399; }
    :root[data-theme="dark"] .conv-dot-7 { background: #94a3b8; }
    .conv-hash-chip:hover {
      color: var(--fg); border-color: var(--border-strong); background: var(--panel-hover);
    }
    .conv-hash-chip.active {
      color: #1d4ed8; background: rgba(37,99,235,0.10); border-color: rgba(37,99,235,0.32);
    }
    :root[data-theme="dark"] .conv-hash-chip.active {
      color: #93c5fd; background: rgba(59,130,246,0.18); border-color: rgba(147,197,253,0.36);
    }
    .ctx-meter {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 1px 6px 1px 4px; border-radius: 99px;
      background: var(--subtle);
      font-size: 11px; font-weight: 500; color: var(--fg-muted); line-height: 1.45;
      flex-shrink: 0;
    }
    .ctx-meter.warn { color: var(--warn); }
    .ctx-meter.err { color: var(--err); }
    .ctx-ring { width: 13px; height: 13px; flex-shrink: 0; display: block; }
    .ctx-ring-bg { fill: none; stroke: color-mix(in srgb, var(--fg) 14%, transparent); stroke-width: 2.2; }
    .ctx-ring-fg { fill: none; stroke: #3b82f6; stroke-width: 2.2; stroke-linecap: round; }
    :root[data-theme="dark"] .ctx-ring-fg { stroke: #60a5fa; }
    .ctx-meter.warn .ctx-ring-fg { stroke: var(--warn); }
    .ctx-meter.err .ctx-ring-fg { stroke: var(--err); }
    .lat-main { font-weight: 500; font-size: 12px; color: var(--fg); line-height: 1.35; }
    .lat-main.slow { color: var(--warn); }
    .lat-main.very-slow { color: var(--err); }
    .lat-sub { font-size: 11px; color: var(--fg-faint); line-height: 1.35; }
    .tok-main {
      display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px;
      font-size: 12px; font-weight: 500; line-height: 1.35; white-space: nowrap;
    }
    .tok-in { color: var(--fg-muted); font-weight: 400; }
    .tok-arrow { color: var(--fg-faint); font-size: 10.5px; opacity: 0.7; }
    .tok-out { color: var(--fg); font-weight: 600; }
    .tok-cache-sub {
      display: inline-flex; align-items: center; gap: 3px;
      font-size: 10.5px; font-weight: 500; color: var(--ok); line-height: 1.35; white-space: nowrap;
    }
    .tok-sub-muted { font-size: 10.5px; color: var(--fg-faint); line-height: 1.35; white-space: nowrap; }
    table.cred-table, table.ov-cred-table { width: 100%; }
    table.cred-table:not(.ov-cred-table) { table-layout: fixed; min-width: 1040px; }
    table.cred-table:not(.ov-cred-table) td:not(.ops-cell):not(:nth-child(1)):not(:nth-child(2)) { overflow: hidden; text-overflow: ellipsis; }
    table.cred-table:not(.ov-cred-table) th:nth-child(4) { width: 184px; }
    table.cred-table:not(.ov-cred-table) th:nth-child(5) { width: 216px; }
    table.cred-table:not(.ov-cred-table) th:nth-child(6) { width: 186px; }
    table.cred-table:not(.ov-cred-table) th:nth-child(7) { width: 140px; }
    tr:last-child td { border-bottom: none; }
    tr.row-disabled td { background: color-mix(in srgb, var(--panel) 95%, var(--subtle) 5%); }
    tr.row-disabled .acct-title { opacity: 0.68; }
    tr.row-disabled .acct-meta, tr.row-disabled .cred-type-badge { opacity: 0.78; }
    tr.row-disabled td:not(.ops-cell) .muted-on-off { opacity: 0.58; }
    tr.clickable-row { cursor: pointer; transition: background-color 0.1s; }
    tr.clickable-row:hover td, tr:hover td { background: var(--panel-hover); }
    tr.row-picked td { background: var(--subtle); }
    th.ops-cell, td.ops-cell {
      position: sticky;
      right: 0;
      z-index: 3;
      background: var(--panel);
      border-left: 1px solid var(--border);
      box-shadow: -6px 0 10px -8px rgba(0, 0, 0, 0.08);
    }
    :root[data-theme="dark"] th.ops-cell, :root[data-theme="dark"] td.ops-cell {
      box-shadow: -6px 0 12px -8px rgba(0, 0, 0, 0.45);
    }
    th.ops-cell { z-index: 4; background: var(--subtle); }
    tr:hover td.ops-cell, tr.clickable-row:hover td.ops-cell { background: var(--panel-hover); }
    tr.row-picked td.ops-cell { background: var(--subtle); }
    .ops-stack { display: flex; flex-wrap: nowrap; gap: 4px; width: max-content; }
    .ops-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; width: max-content; }
    .ops-row { display: inline-flex; align-items: center; gap: 5px; flex-wrap: nowrap; white-space: nowrap; }
    .row-menu-btn { gap: 3px; padding: 0 7px 0 8px; }
    .row-menu-btn .act-dd-chev { width: 11px; height: 11px; }
    .row-menu-btn.open { border-color: var(--fg-muted); background: var(--panel-hover); }
    .row-menu-btn.open .act-dd-chev { transform: rotate(180deg); }
    .acct-cell-flex {
      display: flex; align-items: flex-start; gap: 8px; min-width: 0;
    }
    .acct-cell-body {
      display: flex; flex-direction: column; min-width: 0; flex: 1;
    }
    .acct-head-row {
      display: flex; align-items: center; gap: 7px; flex-wrap: nowrap; min-width: 0;
    }
    .acct-title {
      font-weight: 500; font-size: 12.5px; color: var(--fg); line-height: 1.35;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 195px;
    }
    .cred-type-badge {
      display: inline-flex; align-items: center; justify-content: center;
      height: 18px; width: 52px; padding: 0 6px; border-radius: 99px; border: none;
      font-size: 10.5px; font-weight: 500; letter-spacing: 0.01em; line-height: 1;
      flex-shrink: 0; white-space: nowrap; margin-top: 1px;
    }
    .cred-type-oauth {
      color: #1d4ed8; background: rgba(37,99,235,0.09);
    }
    :root[data-theme="dark"] .cred-type-oauth {
      color: #93c5fd; background: rgba(59,130,246,0.16);
    }
    .cred-type-cookie {
      color: #b45309; background: rgba(217,119,6,0.10);
    }
    :root[data-theme="dark"] .cred-type-cookie {
      color: #fbbf24; background: rgba(245,158,11,0.16);
    }
    .cred-type-desktop {
      color: #4338ca; background: rgba(79,70,229,0.09);
    }
    :root[data-theme="dark"] .cred-type-desktop {
      color: #a5b4fc; background: rgba(129,140,248,0.16);
    }
    .acct-meta-stream {
      display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
      font-size: 11px; color: var(--fg-faint); margin-top: 3px; line-height: 1.35;
    }
    .cred-plan-stack {
      display: flex; flex-direction: column; gap: 4px; min-width: 0;
    }
    .cred-plan-row {
      display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-height: 19px;
    }
    .agent-chip {
      display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 99px; border: none;
      font-size: 10.5px; font-weight: 500; line-height: 1.45; white-space: nowrap;
    }
    .agent-chip-custom {
      color: var(--fg-muted); background: var(--subtle);
    }
    .agent-chip-official {
      color: #b45309; background: rgba(217,119,6,0.10);
    }
    :root[data-theme="dark"] .agent-chip-official {
      color: #fbbf24; background: rgba(245,158,11,0.16);
    }
    .agent-chip-proxy {
      color: #047857; background: rgba(5,150,105,0.09);
    }
    :root[data-theme="dark"] .agent-chip-proxy {
      color: #34d399; background: rgba(16,185,129,0.16);
    }
    .plan-chip {
      display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 99px; border: none;
      font-size: 10.5px; font-weight: 500; letter-spacing: 0.01em; line-height: 1.45; white-space: nowrap;
    }
    .plan-chip-free {
      color: #0f766e; background: rgba(13,148,136,0.10);
    }
    :root[data-theme="dark"] .plan-chip-free {
      color: #5eead4; background: rgba(20,184,166,0.16);
    }
    .plan-chip-trial {
      color: #6d28d9; background: rgba(124,58,237,0.09);
    }
    :root[data-theme="dark"] .plan-chip-trial {
      color: #c4b5fd; background: rgba(139,92,246,0.16);
    }
    .plan-chip-pro {
      color: #047857; background: rgba(5,150,105,0.10);
    }
    :root[data-theme="dark"] .plan-chip-pro {
      color: #34d399; background: rgba(16,185,129,0.18);
    }
    .grp-chip {
      display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 99px;
      font-size: 10.5px; font-weight: 500; cursor: pointer; white-space: nowrap; flex-shrink: 0;
      max-width: 140px; overflow: hidden; text-overflow: ellipsis;
      transition: opacity 0.14s, background-color 0.12s, color 0.12s, border-color 0.12s;
    }
    .grp-chip-set { color: #4338ca; background: rgba(79,70,229,0.09); }
    .grp-chip-set:hover { background: rgba(79,70,229,0.16); }
    :root[data-theme="dark"] .grp-chip-set { color: #a5b4fc; background: rgba(129,140,248,0.16); }
    .grp-chip-empty {
      color: var(--fg-faint); border: 1px dashed var(--border-strong); background: transparent;
      padding: 0 6px; opacity: 0;
    }
    tr:hover .grp-chip-empty, tr:focus-within .grp-chip-empty, .grp-chip-empty:focus-visible { opacity: 0.9; }
    .grp-chip-empty:hover { opacity: 1; color: var(--fg); border-color: var(--fg-muted); }
    @media (hover: none) { .grp-chip-empty { opacity: 0.65; } }
    .bill-cell, .run-cell { white-space: normal; max-width: 220px; }
    .bill-cell > div, .run-cell > div { white-space: normal; }

    .status-line { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; white-space: nowrap; }
    .dot { width: 6.5px; height: 6.5px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
    .dot-ok { background: var(--ok); }
    .dot-warn { background: var(--warn); }
    .dot-orange { background: #ea580c; }
    .dot-revoked { background: #9333ea; }
    .dot-err { background: var(--err); }
    .dot-off { background: var(--fg-faint); }
    @keyframes pulseOp { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
    .dot-pulse { background: var(--warn); animation: pulseOp 1.2s infinite; }

    .status-pill {
      display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
      padding: 0; font-size: 12px; font-weight: 500; line-height: 1.35;
      border: none; background: transparent; color: var(--fg);
    }
    .status-pill.st-healthy { color: var(--fg); }
    .status-pill.st-cooldown { color: #b45309; }
    :root[data-theme="dark"] .status-pill.st-cooldown { color: #fbbf24; }
    .status-pill.st-monthly { color: #c2410c; }
    :root[data-theme="dark"] .status-pill.st-monthly { color: #fb923c; }
    .status-pill.st-revoked { color: #7e22ce; }
    :root[data-theme="dark"] .status-pill.st-revoked { color: #c084fc; }
    .status-pill.st-suspended { color: #b91c1c; }
    :root[data-theme="dark"] .status-pill.st-suspended { color: #f87171; }
    .status-pill.st-disabled { color: var(--fg-muted); font-weight: 400; }

    .tag, .badge {
      display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      padding: 2px 7px; font-size: 11px; font-weight: 500;
      border: 1px solid var(--border); border-radius: 4px; color: var(--fg-muted);
      background: var(--subtle);
    }
    .tag-ok { color: var(--ok); border-color: rgba(16,185,129,0.35); }
    .tag-err { color: var(--err); background: rgba(239,68,68,0.10); border-color: rgba(239,68,68,0.38); }
    .tag-info { color: #1d4ed8; background: #eff6ff; border-color: rgba(59,130,246,0.32); }
    [data-theme="dark"] .tag-info { color: #93c5fd; background: rgba(59,130,246,0.16); border-color: rgba(96,165,250,0.32); }
    .tag-group {
      color: #4f46e5; background: rgba(79,70,229,0.08); border-color: rgba(79,70,229,0.28);
      max-width: 148px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle;
      transition: background-color 0.12s, border-color 0.12s;
    }
    .tag-group:hover { background: rgba(79,70,229,0.14); border-color: rgba(79,70,229,0.45); }
    [data-theme="dark"] .tag-group { color: #a5b4fc; background: rgba(129,140,248,0.14); border-color: rgba(129,140,248,0.34); }
    [data-theme="dark"] .tag-group:hover { background: rgba(129,140,248,0.22); border-color: rgba(129,140,248,0.52); }
    .tag-group-empty {
      color: var(--fg-muted); background: transparent; border-style: dashed; opacity: 0.72;
      transition: opacity 0.12s, border-color 0.12s, color 0.12s;
    }
    .tag-group-empty:hover { opacity: 1; color: var(--fg); border-color: var(--border-strong); }
    .tag-warn { color: var(--warn); border-color: rgba(245,158,11,0.35); }

    /* Form field wrapper (used by Assign Group, Batch Proxy, etc.) */
    .field { display: flex; flex-direction: column; gap: 6px; }
    .field > label { font-size: 12px; font-weight: 500; color: var(--fg); }

    /* Multi-select Status Filter Dropdown */
    .ms-dd { position: relative; display: inline-flex; align-items: center; }
    .ms-trigger {
      height: 32px; min-width: 142px; max-width: 240px; padding: 0 28px 0 10px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 6px;
      font: inherit; font-size: 12.5px; font-weight: 400;
      display: inline-flex; align-items: center; justify-content: flex-start; gap: 6px;
      cursor: pointer; white-space: nowrap; text-align: left; position: relative;
      transition: border-color 0.12s, background-color 0.12s;
    }
    .ms-trigger:hover { border-color: var(--border-strong); background: var(--panel-hover); }
    .ms-dd.open .ms-trigger { border-color: var(--fg-muted); }
    .ms-dd.has-filter .ms-trigger { border-color: var(--fg); font-weight: 500; }
    .ms-trigger-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
    .ms-chev {
      position: absolute; right: 9px; top: 50%; transform: translateY(-50%);
      width: 12px; height: 12px; color: var(--fg-muted); pointer-events: none; transition: transform 0.14s ease;
    }
    .ms-dd.open .ms-chev { transform: translateY(-50%) rotate(180deg); }
    .ms-menu {
      position: fixed; z-index: 125; display: none;
      width: 248px; padding: 6px;
      background: var(--panel); color: var(--fg);
      border: 1px solid var(--border-strong); border-radius: 8px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
    }
    .ms-dd.open .ms-menu { display: block; }
    .ms-head {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      padding: 3px 4px 6px; margin-bottom: 4px; border-bottom: 1px solid var(--border);
    }
    .ms-preset {
      height: 22px; padding: 0 7px; font-size: 11px; border-radius: 4px;
      background: var(--subtle); border: 1px solid var(--border); color: var(--fg-muted);
    }
    .ms-preset:hover { color: var(--fg); border-color: var(--border-strong); }
    .ms-item {
      display: flex; align-items: center; gap: 8px;
      padding: 6px 7px; border-radius: 5px; cursor: pointer; font-size: 12px;
      user-select: none; transition: background-color 0.1s;
    }
    .ms-item:hover { background: var(--panel-hover); }
    .ms-item input[type="checkbox"] { flex-shrink: 0; margin: 0; }
    .ms-item-lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ms-count {
      font-size: 11px; color: var(--fg-muted); background: var(--subtle);
      border: 1px solid var(--border); border-radius: 99px; padding: 0 6px; min-width: 22px; text-align: center;
    }

    /* Split Quota Sync Button */
    .sync-split { position: relative; display: inline-flex; align-items: stretch; }
    .sync-split-main { border-top-right-radius: 0; border-bottom-right-radius: 0; }
    .sync-split.is-batching { gap: 6px; align-items: center; }
    .sync-split.is-batching > .sync-split-main,
    .sync-split.is-batching > [data-sync-quota] {
      border-radius: 6px;
      opacity: 0.86;
      background: var(--subtle);
      color: var(--fg-muted);
      border-color: var(--border);
    }
    .sync-split.is-batching > #syncAgentPromptAllBtn,
    .sync-split.is-batching > #routingRowAgentSyncBtn {
      border-radius: 4px;
      opacity: 0.86;
      background: var(--subtle);
      color: var(--fg-muted);
      border-color: var(--border);
    }
    .sync-split-caret {
      border-top-left-radius: 0; border-bottom-left-radius: 0; border-left: none;
      padding: 0 7px; min-width: 28px;
    }
    .sync-split-stop {
      border-radius: 6px;
      border: 1px solid color-mix(in srgb, var(--err) 36%, var(--border));
      padding: 0 11px; font-size: 12px; font-weight: 500; white-space: nowrap;
      color: var(--err);
      background: color-mix(in srgb, var(--err) 8%, var(--panel));
      transition: background-color 0.15s, border-color 0.15s, color 0.15s;
    }
    .btn-xs.sync-split-stop { padding: 0 9px; font-size: 11.5px; border-radius: 4px; }
    .sync-split-stop:hover:not(:disabled) {
      color: var(--err);
      background: color-mix(in srgb, var(--err) 15%, var(--panel));
      border-color: color-mix(in srgb, var(--err) 52%, var(--border));
    }
    .sync-split.open .sync-split-caret { border-color: var(--fg-muted); background: var(--panel-hover); }
    .sync-split-menu {
      position: fixed; z-index: 125; display: none; min-width: 210px; padding: 4px;
      background: var(--panel); color: var(--fg); border: 1px solid var(--border-strong);
      border-radius: 8px; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
    }
    .sync-split.open .sync-split-menu { display: block; }

    /* Auto-save status indicator & ENV chip & Help tip */
    .autosave-pill {
      display: inline-flex; align-items: center; gap: 6px;
      height: 26px; padding: 0 10px; border-radius: 999px; font-size: 11.5px; font-weight: 500;
      border: 1px solid var(--border); background: var(--subtle); color: var(--fg-muted);
      transition: color 0.15s, border-color 0.15s, background-color 0.15s;
    }
    .autosave-pill.saved { color: var(--ok); border-color: rgba(16,185,129,0.34); background: rgba(16,185,129,0.08); }
    .autosave-pill.saving { color: var(--fg); border-color: var(--border-strong); }
    .autosave-pill.err { color: var(--err); border-color: rgba(239,68,68,0.38); background: rgba(239,68,68,0.08); }
    .env-chip {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px; font-weight: 400; color: var(--fg-faint);
      background: var(--subtle); border: 1px solid var(--border); border-radius: 4px;
      padding: 1px 5px; margin-left: 6px; vertical-align: middle;
    }
    .help-tip {
      display: inline-flex; align-items: center; justify-content: center;
      width: 15px; height: 15px; border-radius: 999px; margin-left: 4px;
      font-size: 10px; font-weight: 600; color: var(--fg-muted);
      border: 1px solid var(--border-strong); background: var(--panel);
      cursor: help; vertical-align: middle;
    }

    /* Plain-language Diagnostic Banner in Trace Drawer */
    .diag-banner {
      padding: 10px 12px; border-radius: 8px; font-size: 12px; line-height: 1.55;
      border: 1px solid var(--border); background: var(--subtle); color: var(--fg);
    }
    .diag-banner.err {
      border-color: rgba(220,38,38,0.42); background: rgba(220,38,38,0.08); color: var(--fg);
    }
    .diag-banner.warn {
      border-color: rgba(245,158,11,0.42); background: rgba(245,158,11,0.09); color: var(--fg);
    }
    .diag-banner.info {
      border-color: var(--border-strong); background: var(--subtle); color: var(--fg);
    }
    .diag-banner strong { display: block; margin-bottom: 3px; font-size: 12.5px; }

    .qbar-cell { width: 128px; min-width: 128px; max-width: 128px; }
    .qbar-top { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; font-size: 11.5px; margin-bottom: 4px; min-width: 0; }
    .qbar-rem { color: var(--fg-muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .qbar-track { height: 5px; background: var(--track); border-radius: 2px; overflow: hidden; }
    .qbar-fill { height: 100%; border-radius: 2px; transition: width 0.25s ease; }
    .bot-stack { width: 128px; max-width: 128px; white-space: normal; }

    .setting-row {
      display: flex; align-items: center; justify-content: space-between; gap: 16px 20px; flex-wrap: wrap;
      padding: 16px 18px; border-bottom: 1px solid var(--border);
    }
    .setting-row:last-child { border-bottom: none; }
    .adv-collapse-hdr {
      width: 100%; height: auto; padding: 13px 18px; border: none; border-radius: 0;
      background: transparent; color: var(--fg);
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      cursor: pointer; text-align: left; transition: background-color 0.12s;
    }
    .adv-collapse-hdr:hover { background: var(--panel-hover); }
    .adv-collapse-left { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .adv-collapse-title { font-size: 13px; font-weight: 500; color: var(--fg); }
    .adv-collapse-count {
      font-size: 11px; font-weight: 500; color: var(--fg-muted);
      background: var(--subtle); padding: 1px 7px; border-radius: 99px;
    }
    .adv-collapse-chev {
      width: 14px; height: 14px; color: var(--fg-muted); flex-shrink: 0;
      transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .adv-collapse-box.open .adv-collapse-chev { transform: rotate(90deg); }
    .adv-collapse-summary {
      font-size: 12px; color: var(--fg-muted); font-weight: 400;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right;
      min-width: 0; flex: 1;
      transition: opacity 0.14s ease;
    }
    .adv-collapse-box.open .adv-collapse-summary { opacity: 0; pointer-events: none; }
    .adv-collapse-body {
      display: none;
      border-top: 1px solid var(--border);
    }
    .adv-collapse-box.open .adv-collapse-body { display: block; }
    .alias-chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .alias-chip {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px; line-height: 1.4; padding: 2px 7px; border-radius: 5px;
      background: var(--subtle); border: 1px solid var(--border); color: var(--fg);
      white-space: nowrap;
    }
    .alias-ref-foot {
      padding: 10px 18px; font-size: 12px; color: var(--fg-muted); line-height: 1.5;
      border-top: 1px solid var(--border); background: var(--subtle);
    }
    .alias-ref-foot code {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px; padding: 1px 4px; border-radius: 4px;
      background: var(--panel); border: 1px solid var(--border); color: var(--fg);
    }
    .prompt-policy-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 12px 18px; border-top: 1px solid var(--border); background: var(--subtle);
    }
    .prompt-policy-foot-text { font-size: 12px; color: var(--fg-muted); }
    .prompt-update-banner {
      display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
      border-radius: 7px; border: 1px solid var(--warn-border, rgba(217,119,6,0.35));
      background: var(--warn-bg, rgba(217,119,6,0.08));
    }
    .tag.warn {
      color: #b45309; background: rgba(217,119,6,0.1); border-color: rgba(217,119,6,0.32);
    }
    [data-theme="dark"] .tag.warn {
      color: #fbbf24; background: rgba(251,191,36,0.12); border-color: rgba(251,191,36,0.32);
    }
    .prompt-update-top {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .prompt-update-msg { font-size: 12px; color: var(--fg); line-height: 1.45; }
    .prompt-update-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .prompt-default-diff {
      display: flex; flex-direction: column; gap: 5px; padding-top: 8px;
      border-top: 1px dashed var(--border);
    }
    .prompt-default-diff-lbl { font-size: 11.5px; font-weight: 600; color: var(--fg-muted); }
    .prompt-default-diff-pre {
      margin: 0; padding: 8px 10px; border-radius: 6px; background: var(--panel);
      border: 1px solid var(--border); font-size: 11.5px; line-height: 1.5;
      color: var(--fg); white-space: pre-wrap; word-break: break-word; max-height: 150px; overflow-y: auto;
    }
    .prompt-suite-controls {
      display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap;
      padding: 9px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--subtle);
    }
    .prompt-suite-ctrl {
      display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;
    }
    .prompt-suite-ctrl .c-sel-trigger { height: 26px; font-size: 12px; padding: 0 26px 0 8px; }
    .prompt-suite-lbl { font-size: 12px; font-weight: 500; color: var(--fg); white-space: nowrap; }
    .prompt-insp-toolbar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .prompt-insp-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .prompt-insp-list {
      display: flex; flex-direction: column; gap: 10px; overflow-y: auto; max-height: 56vh; padding-right: 2px;
    }
    .prompt-insp-card {
      border: 1px solid var(--border); border-radius: 8px; background: var(--panel); overflow: hidden; flex-shrink: 0;
    }
    .prompt-insp-hdr {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      padding: 10px 12px; border-bottom: 1px solid var(--border); background: var(--subtle);
    }
    .prompt-insp-title { font-size: 12.5px; font-weight: 600; color: var(--fg); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .prompt-insp-desc { font-size: 11.5px; color: var(--fg-muted); margin-top: 2px; line-height: 1.45; }
    .prompt-insp-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .prompt-insp-pre {
      margin: 0; padding: 10px 12px; font-size: 11.5px; line-height: 1.5;
      white-space: pre-wrap; word-break: break-word; color: var(--fg); background: var(--panel);
      max-height: 220px; overflow-y: auto;
    }
    .setting-subrow {
      padding-left: 34px;
      background: var(--subtle);
      max-height: 320px;
      overflow: hidden;
      transition: max-height 0.2s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, padding-top 0.2s ease, padding-bottom 0.2s ease, border-color 0.18s ease;
    }
    .setting-subrow.is-collapsed {
      max-height: 0;
      opacity: 0;
      padding-top: 0;
      padding-bottom: 0;
      border-bottom-color: transparent;
      pointer-events: none;
    }
    @media (prefers-reduced-motion: reduce) {
      .adv-collapse-chev, .adv-collapse-summary, .setting-subrow { transition: none; }
    }
    .setting-info { flex: 1 1 220px; min-width: 0; max-width: 100%; }
    .setting-info h3 { font-size: 13px; font-weight: 500; margin-bottom: 2px; overflow-wrap: anywhere; }
    .setting-info p { font-size: 12px; color: var(--fg-muted); max-width: 640px; }
    .setting-hint {
      margin-top: 6px; padding: 6px 10px; border-radius: 6px; max-width: 640px;
      font-size: 11.5px; line-height: 1.5; color: var(--fg-secondary, var(--fg-muted));
      background: var(--bg-subtle, rgba(127,127,127,0.06)); border: 1px solid var(--border);
    }

    .switch { position: relative; display: inline-block; width: 30px; height: 17px; flex-shrink: 0; vertical-align: middle; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute; cursor: pointer; inset: 0; background: var(--track);
      border: 1px solid var(--border-strong); border-radius: 99px; transition: background-color 0.15s, border-color 0.15s;
    }
    .slider:before {
      content: ""; position: absolute; height: 11px; width: 11px; left: 2px; bottom: 2px;
      background: var(--fg-faint); border-radius: 50%; transition: transform 0.15s, background-color 0.15s;
    }
    input:checked + .slider { background: #3f3f46; border-color: #3f3f46; }
    :root[data-theme="dark"] input:checked + .slider { background: #d4d4d8; border-color: #d4d4d8; }
    input:checked + .slider:before { transform: translateX(13px); background: #ffffff; }
    :root[data-theme="dark"] input:checked + .slider:before { background: #09090b; }

    /* Modal */
    .modal-mask {
      position: fixed; inset: 0; background: rgba(0,0,0,0.52);
      backdrop-filter: blur(2px);
      display: none; align-items: center; justify-content: center; padding: 20px; z-index: 60;
    }
    .modal-mask.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 460px; max-height: 90vh; background: var(--panel);
      border: 1px solid var(--border); border-radius: 10px; overflow: hidden;
      display: flex; flex-direction: column;
      box-shadow: 0 20px 48px rgba(0, 0, 0, 0.22);
    }
    .modal-card > .panel-hdr { flex-wrap: nowrap; align-items: flex-start; }
    .modal-card > .panel-hdr > div:first-child { flex: 1; min-width: 0; }
    .modal-card > .panel-hdr > button { flex-shrink: 0; }
    .modal-body { padding: 16px; display: flex; flex-direction: column; gap: 14px; overflow-y: auto; flex: 1; min-height: 0; }
    .modal-body > * { flex-shrink: 0; }
    .modal-foot {
      padding: 12px 16px; border-top: 1px solid var(--border); background: var(--subtle);
      display: flex; justify-content: flex-end; gap: 8px; flex-shrink: 0; flex-wrap: wrap;
    }
    .ag-list { display: flex; flex-direction: column; gap: 10px; max-height: 300px; overflow-y: auto; }
    .ag-item {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
      padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--bg); cursor: pointer; text-align: left; width: 100%;
      height: auto; white-space: normal;
      transition: border-color 0.12s, background-color 0.12s;
    }
    .ag-item:hover { border-color: var(--border-strong); background: var(--panel-hover); }
    .ag-item.active { border-color: var(--cta-bg); background: var(--subtle); cursor: default; }
    .ag-pill {
      display: inline-flex; align-items: center; gap: 4px;
      font-size: 11px; font-weight: 500; padding: 2px 7px; border-radius: 99px;
      border: 1px solid var(--border); color: var(--fg-muted); background: var(--panel);
      white-space: nowrap;
    }
    .ag-pill.ok { border-color: transparent; background: rgba(16,185,129,0.14); color: var(--ok); }
    .ag-adv { border-top: 1px solid var(--border); padding-top: 10px; }
    .ag-adv summary { cursor: pointer; font-size: 12px; color: var(--fg-muted); user-select: none; }
    .ag-adv summary:hover { color: var(--fg); }
    .routed-pill {
      margin-left: 5px;
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px; font-weight: 500;
      white-space: nowrap;
    }
    :root[data-theme="light"] .routed-opus { color: #6d28d9; }
    :root[data-theme="dark"] .routed-opus { color: #a78bfa; }
    :root[data-theme="light"] .routed-sonnet { color: #2563eb; }
    :root[data-theme="dark"] .routed-sonnet { color: #60a5fa; }
    :root[data-theme="light"] .routed-haiku { color: #059669; }
    :root[data-theme="dark"] .routed-haiku { color: #34d399; }
    :root[data-theme="light"] .routed-other { color: #b45309; }
    :root[data-theme="dark"] .routed-other { color: #fbbf24; }
    .ck-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      padding: 10px 12px;
      max-height: 290px;
      overflow-y: auto;
      align-content: start;
      background: var(--bg);
    }
    @media (max-width: 640px) {
      .ck-grid { grid-template-columns: 1fr; }
    }
    @media (max-width: 560px) {
      .setting-row { gap: 10px 16px; }
      .setting-info { flex: 1 1 180px; }
      .setting-row .c-sel-wrap,
      .setting-row select {
        max-width: 100%;
        min-width: 0 !important;
        width: 100% !important;
      }
    }
    @media (max-width: 520px) {
      .setting-subrow { padding-left: 22px; }
    }
    .ck-card {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 8px 10px;
      min-height: 44px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel);
      cursor: pointer;
      min-width: 0;
      transition: border-color 0.12s, background-color 0.12s;
    }
    .ck-card:hover { background: var(--panel-hover); border-color: var(--border-strong); }
    .ck-card.picked { border-color: var(--fg); background: var(--subtle); }
    .ck-card-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .ck-card-id { font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ck-card-name { font-size: 11px; color: var(--fg-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .preset-pills { display: flex; gap: 4px; flex-wrap: nowrap; margin-top: 6px; }
    .preset-pills .btn-xs { padding: 3px 8px; font-size: 11px; white-space: nowrap; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
    .preset-pills .btn-xs.active { background: var(--fg); color: var(--bg); border-color: var(--fg); font-weight: 500; }
    .preset-pills .btn-xs.active:hover { background: var(--fg); color: var(--bg); border-color: var(--fg); opacity: 0.92; }
    .field-lbl { font-size: 12px; font-weight: 500; color: var(--fg); display: block; margin-bottom: 5px; }
    .ck-preset-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      padding: 10px 13px; border-radius: 8px; background: var(--subtle); border: 1px solid var(--border);
    }
    .ck-preset-btns { display: flex; gap: 6px; flex-wrap: wrap; }
    .ck-preset-btn {
      padding: 4px 10px; font-size: 11.5px; border-radius: 6px; cursor: pointer;
      border: 1px solid var(--border); background: var(--panel); color: var(--fg);
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .ck-preset-btn:hover { background: var(--panel-hover); border-color: var(--border-strong); }
    .ck-preset-btn.recommended:not(.active) { border-style: dashed; border-color: var(--border-strong); font-weight: 500; }
    .ck-preset-btn.active { background: var(--fg); color: var(--bg); border-color: var(--fg); font-weight: 500; }
    .ck-preset-btn.active:hover { background: var(--fg); color: var(--bg); border-color: var(--fg); opacity: 0.92; }
    .ck-section {
      padding: 13px 14px; border-radius: 8px; border: 1px solid var(--border); background: var(--subtle);
    }
    .ck-section-hdr {
      display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      margin-bottom: 10px; padding-bottom: 7px; border-bottom: 1px solid var(--border);
    }
    .ck-section-title { font-size: 12px; font-weight: 600; color: var(--fg); }
    .ck-section-sub { font-size: 11px; color: var(--fg-muted); }
    .ck-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
    @media (max-width: 620px) { .ck-grid-2 { grid-template-columns: 1fr; } }
    .ck-hint { font-size: 11px; color: var(--fg-muted); margin-top: 4px; line-height: 1.45; }
    .ck-exp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ck-exp-row input { flex: 1; min-width: 190px; }
    .ck-exp-row .preset-pills { margin-top: 0; }

    pre.code-block {
      background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
      padding: 12px 14px; overflow-x: auto; font-size: 12px; line-height: 1.55; color: var(--fg);
      white-space: pre-wrap; word-break: break-word;
    }

    /* Slide-Over Request Trace Drawer */
    .drawer-mask {
      position: fixed; inset: 0; background: rgba(0,0,0,0.45);
      display: none; justify-content: flex-end; z-index: 55;
    }
    .drawer-mask.open { display: flex; }
    .drawer-panel {
      width: 100%; max-width: 720px; height: 100%; background: var(--panel);
      border-left: 1px solid var(--border); display: flex; flex-direction: column;
    }
    .drawer-hdr {
      padding: 14px 18px; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .drawer-body { padding: 18px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 14px; }
    .kv-grid {
      display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;
      padding: 12px 14px; background: var(--subtle); border: 1px solid var(--border); border-radius: 6px;
    }
    .kv-item > span { display: block; font-size: 11px; color: var(--fg-muted); }
    .kv-item strong { font-size: 12.5px; font-weight: 600; }
    .kv-grid .pill:not(.pill-blue):not(.pill-ok):not(.pill-warn):not(.pill-err) {
      background: var(--panel); border: 1px solid var(--border); color: var(--fg);
    }

    /* Bottom-center floating Toast stack (Sonner monochrome style, never covers sticky table ops column) */
    .toast-stack {
      position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); z-index: 9999;
      display: flex; flex-direction: column-reverse; gap: 8px; width: min(420px, calc(100vw - 24px)); pointer-events: none;
    }
    .toast-item {
      pointer-events: auto; display: flex; align-items: center; gap: 10px;
      padding: 10px 14px; border-radius: 8px; font-size: 12.5px; line-height: 1.45;
      background: var(--panel); color: var(--fg); border: 1px solid var(--border);
      box-shadow: 0 8px 24px rgba(0,0,0,0.10), 0 1px 2px rgba(0,0,0,0.04); animation: toastIn 0.18s ease-out;
    }
    .toast-icon { width: 15px; height: 15px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; color: var(--fg); }
    .toast-item.err .toast-icon { color: var(--err); }
    .toast-close { margin-left: auto; border: none; background: transparent; color: var(--fg-muted); cursor: pointer; padding: 2px 4px; font-size: 12px; }
    .toast-close:hover { color: var(--fg); }
    @keyframes toastIn { from { opacity: 0; transform: translateY(8px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }

    /* Add Credential modal: segmented tabs & 2-step wizard */
    .seg-tabs {
      display: flex; gap: 3px; padding: 3px;
      background: var(--subtle); border: 1px solid var(--border); border-radius: 8px;
    }
    .seg-tab {
      flex: 1; border: none; background: transparent; color: var(--fg-muted);
      font-size: 12px; font-weight: 500; padding: 6px 8px; border-radius: 6px;
      cursor: pointer; transition: color 0.15s, background 0.15s, box-shadow 0.15s;
    }
    .seg-tab:hover { color: var(--fg); }
    .seg-tab.active {
      background: var(--panel); color: var(--fg);
      box-shadow: 0 1px 2px rgba(0,0,0,0.06);
    }
    .oauth-stepper { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--fg-muted); }
    .oauth-step-pill {
      display: inline-flex; align-items: center; gap: 6px; font-weight: 500;
      border: none; background: transparent; padding: 2px 4px; border-radius: 5px;
      color: inherit; font: inherit; cursor: default;
    }
    .oauth-step-pill.active, .oauth-step-pill.done { color: var(--fg); }
    .oauth-step-pill.done { cursor: pointer; }
    .oauth-step-pill.done:hover { background: var(--subtle); }
    .oauth-step-num {
      width: 18px; height: 18px; border-radius: 999px; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 11px; font-weight: 600;
      background: var(--subtle); color: var(--fg-muted); border: 1px solid var(--border);
    }
    .oauth-step-pill.active .oauth-step-num,
    .oauth-step-pill.done .oauth-step-num {
      background: var(--fg); color: var(--panel); border-color: var(--fg);
    }
    .oauth-step-line { flex: 1; height: 1px; background: var(--border); transition: background 0.2s; }
    .oauth-step-line.done { background: var(--fg); }
    .oauth-card {
      display: flex; flex-direction: column; gap: 10px; padding: 14px;
      background: var(--subtle); border: 1px solid var(--border); border-radius: 8px;
    }
    .oauth-card-step2 {
      background: var(--panel); border: 1.5px solid var(--fg);
      animation: oauthStepIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes oauthStepIn {
      from { opacity: 0; transform: translateX(10px); }
      to { opacity: 1; transform: translateX(0); }
    }
    .oauth-step-kicker {
      display: flex; align-items: center; justify-content: space-between;
      font-size: 12px; font-weight: 600; color: var(--fg);
    }
    .oauth-step-tag {
      font-size: 11px; font-weight: 500; color: var(--fg-muted);
      background: var(--subtle); border: 1px solid var(--border);
      padding: 1px 7px; border-radius: 999px;
    }
    .oauth-done-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 12px; background: var(--subtle); border: 1px solid var(--border);
      border-radius: 7px; font-size: 12px; color: var(--fg);
    }
    .drop-zone {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 12px 14px; border: 1.5px dashed var(--border-strong); border-radius: 8px;
      background: var(--panel); cursor: pointer;
      transition: border-color 0.14s ease, background-color 0.14s ease;
    }
    .drop-zone:hover { border-color: var(--fg-muted); background: var(--panel-hover); }
    .drop-zone.is-dragover {
      border-color: var(--fg); border-style: solid;
      background: color-mix(in srgb, var(--subtle) 72%, var(--fg) 6%);
    }
    .more-opt-details > summary {
      cursor: pointer; font-size: 12px; color: var(--fg-muted); user-select: none;
      padding: 2px 0; transition: color 0.15s;
    }
    .more-opt-details > summary:hover { color: var(--fg); }
    .more-opt-inner {
      display: flex; flex-direction: column; gap: 10px; margin-top: 10px;
      padding: 12px; background: var(--subtle); border: 1px solid var(--border); border-radius: 8px;
    }

    /* Topbar Version Pill & Update Modal */
    .version-pill {
      height: 26px; padding: 0 10px; border-radius: 999px;
      border: 1px solid var(--border); background: var(--subtle); color: var(--fg-muted);
      font-size: 11.5px; font-weight: 500; display: inline-flex; align-items: center; gap: 6px;
      margin-right: 4px; transition: background-color 0.15s, border-color 0.15s, color 0.15s;
    }
    .version-pill:hover { background: var(--panel-hover); border-color: var(--border-strong); color: var(--fg); }
    .version-pill.has-update {
      background: rgba(16, 185, 129, 0.10); border-color: rgba(16, 185, 129, 0.34); color: var(--ok);
    }
    .version-pill.has-update:hover {
      background: rgba(16, 185, 129, 0.16); border-color: rgba(16, 185, 129, 0.52); color: var(--ok);
    }
    .version-pill-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
    .version-pill.has-update .version-pill-dot { box-shadow: 0 0 0 2.5px rgba(16, 185, 129, 0.22); }

    .upd-hero {
      padding: 14px 16px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--subtle); display: flex; flex-direction: column; gap: 10px;
    }
    .upd-hero.is-update {
      border-color: rgba(16, 185, 129, 0.36);
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.08), var(--subtle) 68%);
    }
    .upd-ver-row {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    }
    .upd-ver-pair { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
    .upd-ver-box { display: flex; flex-direction: column; gap: 2px; }
    .upd-ver-lbl { font-size: 11px; color: var(--fg-muted); }
    .upd-ver-num { font-size: 16px; font-weight: 600; letter-spacing: -0.02em; color: var(--fg); line-height: 1.25; }
    .upd-ver-num.is-ok { color: var(--ok); }
    .upd-arrow { color: var(--fg-faint); font-size: 14px; padding-top: 12px; }
    .upd-meta-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      padding-top: 9px; border-top: 1px solid var(--border); font-size: 11.5px; color: var(--fg-muted);
    }
    .upd-repo-link {
      color: var(--fg); text-decoration: none; display: inline-flex; align-items: center; gap: 5px;
      transition: color 0.12s;
    }
    .upd-repo-link:hover { color: var(--ok); text-decoration: underline; text-underline-offset: 3px; }
    .upd-sec { display: flex; flex-direction: column; gap: 7px; }
    .upd-sec-hdr {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      font-size: 12px; font-weight: 600; color: var(--fg);
    }
    .upd-sec-hint { font-size: 11px; font-weight: 400; color: var(--fg-muted); }
    .upd-notes-box {
      background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
      padding: 12px 14px; max-height: 220px; overflow-y: auto;
      font-size: 12.5px; line-height: 1.6; color: var(--fg);
    }
    .upd-md-h2 {
      font-size: 13px; font-weight: 600; color: var(--fg); margin: 0 0 6px;
      padding-bottom: 5px; border-bottom: 1px solid var(--border);
    }
    .upd-md-h2:not(:first-child) { margin-top: 10px; }
    .upd-md-h3 { font-size: 12px; font-weight: 600; color: var(--fg-muted); margin: 8px 0 4px; }
    .upd-md-h3:first-child { margin-top: 0; }
    .upd-md-p { margin: 4px 0; color: var(--fg); }
    .upd-md-ul { list-style: none; padding: 0; margin: 4px 0; display: flex; flex-direction: column; gap: 5px; }
    .upd-md-li { position: relative; padding-left: 14px; color: var(--fg); word-break: break-word; }
    .upd-md-li::before {
      content: ""; position: absolute; left: 2px; top: 8px;
      width: 4px; height: 4px; border-radius: 50%; background: var(--fg-faint);
    }
    .upd-md-li.is-sub { margin-left: 14px; color: var(--fg-muted); font-size: 12px; }
    .upd-md-li.is-sub::before { background: transparent; border: 1px solid var(--fg-faint); }
    .upd-inline-code {
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px; padding: 1px 5px; border-radius: 4px;
      background: var(--subtle); border: 1px solid var(--border); color: var(--fg);
    }
    .upd-cmd-list { display: flex; flex-direction: column; gap: 7px; }
    .upd-cmd-row {
      display: flex; align-items: center; gap: 10px; padding: 7px 8px 7px 11px;
      background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
    }
    .upd-cmd-tag {
      font-size: 11px; font-weight: 600; color: var(--fg-muted); min-width: 52px; flex-shrink: 0;
    }
    .upd-cmd-code {
      flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap;
      font-size: 11.5px; color: var(--fg); scrollbar-width: none;
    }
    .upd-cmd-code::-webkit-scrollbar { display: none; }
    .upd-ext-link {
      text-decoration: none; display: inline-flex; align-items: center; gap: 4px;
      font-size: 12px; color: var(--fg-muted); height: 28px; padding: 0 8px; border-radius: 6px;
      transition: background-color 0.12s, color 0.12s;
    }
    .upd-ext-link:hover { background: var(--panel-hover); color: var(--fg); }

    /* Per-row compact quota refresh button */
    .quota-cell-wrap {
      display: inline-flex; align-items: center; gap: 8px; width: 100%; max-width: 222px; min-width: 175px;
    }
    .quota-cell-main { flex: 1; min-width: 0; }
    .quota-refresh-btn {
      width: 24px; height: 24px; padding: 0; border-radius: 6px; flex-shrink: 0;
      background: transparent; border: 1px solid transparent; color: var(--fg-faint); opacity: 0.55;
      display: inline-flex; align-items: center; justify-content: center;
      transition: opacity 0.14s, background-color 0.14s, border-color 0.14s, color 0.14s;
    }
    tr:hover .quota-refresh-btn, .quota-refresh-btn:focus-visible, .quota-refresh-btn.is-spinning { opacity: 1; }
    .quota-refresh-btn:hover:not(:disabled) {
      background: var(--subtle); border-color: var(--border); color: var(--fg);
    }
    .quota-refresh-btn svg { width: 13px; height: 13px; stroke-width: 2; }
    .quota-refresh-btn.is-spinning svg { animation: quickSpin 0.7s linear infinite; color: var(--fg); }
    @media (prefers-reduced-motion: reduce) {
      .quota-refresh-btn.is-spinning svg { animation: none; }
    }`;
