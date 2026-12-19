/**
 * Dashboard HTML body and modal markup fragment: login gate, console shell,
 * overview/logs/credentials/client-keys/models/routing/playground views, and dialogs.
 */
export const DASHBOARD_MARKUP = `
  <!-- 1. Password Login Gate -->
  <div id="loginGate">
    <div class="login-box">
      <div class="login-head" style="justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:10px;">
          <div class="login-mark" style="background:none;border:none;padding:0;width:28px;height:28px;">
            <svg width="28" height="28" viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="15" fill="#F4F4F5" stroke="#D4D4D8" stroke-width="2.5"/><path d="M32 12L49 22V42L32 52L15 42V22Z" fill="none" stroke="#18181B" stroke-width="4" stroke-linejoin="round"/><path d="M16 37L29.5 29V35.5L48 25" fill="none" stroke="#18181B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
          <h1 id="loginGateTitle">aws-quick-admin</h1>
        </div>
        <div style="display:flex;align-items:center;gap:4px;">
          <button type="button" class="btn-xs btn-ghost" id="loginThemeBtn" aria-label="切换主题" title="切换主题">浅色</button>
          <button type="button" class="btn-xs btn-ghost" id="loginLangBtn" aria-label="切换语言">EN</button>
        </div>
      </div>
      <p class="login-desc" id="loginGateDesc">输入管理员访问密码以解锁多账号调度、模型权限、实时日志与额度中心。</p>
      <form class="login-form" id="loginForm">
        <div class="pwd-wrap">
          <input id="loginPwdInput" type="password" placeholder="管理员密码" aria-label="管理员密码" autocomplete="current-password" required />
          <button type="button" class="pwd-eye-btn" id="loginPwdToggleBtn" aria-label="显示或隐藏密码" title="显示/隐藏密码">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
          </button>
        </div>
        <input id="loginPwdConfirmInput" type="password" placeholder="再次确认管理员密码（至少 8 位）" aria-label="确认管理员密码" autocomplete="new-password" style="display:none;" />
        <div class="login-err" id="loginErrText" role="alert"></div>
        <button type="submit" class="btn-solid" id="loginSubmitBtn">验证并进入控制台</button>
      </form>
      <div class="login-foot" id="loginFootNote">本地私有部署 · 仅保存凭据与统计元数据，不留存任何对话内容</div>
    </div>
  </div>

  <!-- 2. Main Console -->
  <div id="appShell">
    <aside>
      <div>
        <div class="brand-row">
          <svg width="22" height="22" style="flex-shrink:0;" viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="15" fill="#F4F4F5" stroke="#D4D4D8" stroke-width="2.5"/><path d="M32 12L49 22V42L32 52L15 42V22Z" fill="none" stroke="#18181B" stroke-width="4" stroke-linejoin="round"/><path d="M16 37L29.5 29V35.5L48 25" fill="none" stroke="#18181B" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span class="brand-title">aws-quick-admin</span>
          <button type="button" class="brand-ver mono" id="sidebarBrandVer" title="查看版本信息与更新">v__APP_VERSION__</button>
        </div>
        <nav class="nav-list">
          <button class="nav-item active" data-tab="overview">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
            总览监控
          </button>
          <button class="nav-item" data-tab="credentials">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
            凭证与额度池
            <span class="nav-count mono" id="navCredCount">—</span>
          </button>
          <button class="nav-item" data-tab="clientkeys">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
            网关子密钥管理
            <span class="nav-count mono" id="navClientKeyCount">1</span>
          </button>
          <button class="nav-item" data-tab="models">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
            模型权限管理
            <span class="nav-count mono" id="navModelCount">—</span>
          </button>
          <button class="nav-item" data-tab="routing">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
            路由与亲和策略
          </button>
          <button class="nav-item" data-tab="logs">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
            实时请求日志
            <span class="nav-count mono" id="navLogCount">0</span>
          </button>
        </nav>
      </div>
      <div class="aside-foot" id="asideRuntimePulse">
        <div class="sys-pulse-card" id="sysPulseCard" title="网关进程资源占用与运行时长">
          <div class="sys-pulse-hdr">
            <span class="sys-pulse-state"><span class="dot dot-ok"></span><span id="pulseStatusLabel">运行中</span></span>
            <span class="sys-pulse-up mono" id="pulseUptimeText">—</span>
          </div>
          <div class="sys-metric">
            <div class="sys-metric-row">
              <span class="sys-metric-k">内存</span>
              <span class="sys-metric-v mono" id="pulseMemVal">—</span>
            </div>
            <div class="sys-bar"><div class="sys-bar-fill" id="pulseMemBar" style="width:0%;"></div></div>
          </div>
          <div class="sys-metric">
            <div class="sys-metric-row">
              <span class="sys-metric-k">CPU</span>
              <span class="sys-metric-v mono" id="pulseCpuVal">—</span>
            </div>
            <div class="sys-bar"><div class="sys-bar-fill" id="pulseCpuBar" style="width:0%;"></div></div>
          </div>
        </div>
      </div>
    </aside>

    <div class="main-col">
      <div class="topbar">
        <div class="topbar-left" id="topbarTitle">总览监控</div>
        <div class="topbar-right">
          <button class="version-pill mono" id="versionPillBtn" type="button" style="display:none;" title="版本信息与更新指南"></button>
          <span class="sync-time mono" id="syncTimeLabel">—</span>
          <button class="tb-icon-btn" id="langToggleBtn" type="button" title="切换语言">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
            <span class="tb-lbl">中文</span>
          </button>
          <button class="tb-icon-btn" id="themeToggleBtn" type="button" title="切换主题">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>
            <span class="tb-lbl">浅色</span>
          </button>
          <button class="tb-icon-btn" id="changePwdBtn" type="button" title="修改管理员密码">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            <span class="tb-lbl">改密</span>
          </button>
          <button class="tb-icon-btn" id="logoutBtn" type="button" title="退出登录">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            <span class="tb-lbl">退出</span>
          </button>
        </div>
      </div>

      <div class="workspace">
        <div class="storage-warn-banner" id="storageWarnBanner" role="alert">
          <span id="storageWarnText"></span>
        </div>

        <!-- TAB 1: OVERVIEW -->
        <div class="view-pane active" id="pane-overview">
          <div class="onboard-banner" id="onboardBanner">
            <div>
              <div class="onboard-title" id="onboardTitle">2 步快速开始使用</div>
              <div class="onboard-steps" id="onboardSteps">
                ① 点击右侧「+ 添加凭证」通过网页授权（90天自动续期）或 Cookie 导入账号。<br/>
                ② 在 AI 客户端填入接口地址与 <span class="mono">GATEWAY_TOKEN</span>（或「网关子密钥管理」中自动生成的默认 <span class="mono">sk-aq-...</span> 密钥）即可直接调用，无需重复建密钥。
              </div>
            </div>
            <div class="onboard-actions">
              <button class="btn-solid" data-open-add-modal>+ 添加凭证</button>
              <button type="button" id="onboardToKeysBtn">查看调用密钥 →</button>
            </div>
          </div>

          <div class="ov-bar">
            <div class="seg" id="ovRangeSeg">
              <button class="active" data-click="setOvRange" data-arg="today">今天</button>
              <button data-click="setOvRange" data-arg="7d">近 7 天</button>
              <button data-click="setOvRange" data-arg="30d">近 30 天</button>
            </div>
            <span class="ov-note" id="ovNote">统计仅记录模型、子密钥、客户端 IP、账号与 token 数，不保存任何对话内容</span>
          </div>

          <div class="metric-strip">
            <div class="metric-cell">
              <div class="metric-k"><span>请求数</span><span class="mono" id="ovErrTag">错误 0</span></div>
              <div class="metric-v" id="ovReq">0</div>
              <div class="metric-s" id="ovReqSub">成功率 —</div>
            </div>
            <div class="metric-cell">
              <div class="metric-k"><span>Token 总量</span></div>
              <div class="metric-v" id="ovTok">0</div>
              <div class="metric-s" id="ovTokSub">入 0 · 缓 0 · 出 0</div>
            </div>
            <div class="metric-cell">
              <div class="metric-k"><span>缓存命中率</span></div>
              <div class="metric-v" id="ovCache">0%</div>
              <div class="metric-s" id="ovCacheSub">缓存读取占输入侧比例</div>
            </div>
            <div class="metric-cell">
              <div class="metric-k"><span>可用账号</span><span class="mono" id="mStrategyTag">quota-aware</span></div>
              <div class="metric-v" id="mActiveKeys">0 / 0</div>
              <div class="metric-s" id="mInflightSub">并发 0 · 异常熔断 0</div>
            </div>
            <div class="metric-cell" id="ovWarmPoolCard" title="预热待命连接用于首包零冷启动；复用会话可增量续聊大幅节省上下文重传">
              <div class="metric-k"><span>热连接加速</span><span class="mono" id="ovStandbyTag">待命 0</span></div>
              <div class="metric-v" id="ovWarmPoolVal">0 / 0</div>
              <div class="metric-s" id="ovWarmPoolSub">待命连接 0 · 复用会话 0</div>
            </div>
          </div>

          <div class="ov-grid">
            <div class="panel-box">
              <div class="panel-hdr">
                <h2 id="ovDistTitle">模型分布（按 Token）</h2>
                <div class="seg seg-sm" id="ovDistSeg">
                  <button class="active" data-click="setOvDist" data-arg="model">请求模型</button>
                  <button data-click="setOvDist" data-arg="routed">实际路由</button>
                  <button data-click="setOvDist" data-arg="account">按账号</button>
                  <button data-click="setOvDist" data-arg="key">按子密钥</button>
                  <button id="ovDistIpBtn" data-click="setOvDist" data-arg="ip">按 IP</button>
                </div>
              </div>
              <div class="ov-chart" id="ovDonut"></div>
            </div>
            <div class="panel-box">
              <div class="panel-hdr"><h2>Token 趋势</h2><span class="ov-legend" id="ovTrendLegend"></span></div>
              <div class="ov-chart" id="ovTrend"></div>
            </div>
          </div>

          <div class="panel-box" id="ovAnomaliesPanel">
            <div class="panel-hdr">
              <div>
                <h2 id="ovAnomTitle">上游异常观测</h2>
                <p>零明文聚合统计近 1h / 24h 协议拦截、自愈重试、空响应与粘性逃生，用于快速定位上游变化</p>
              </div>
              <div class="anom-hdr-right">
                <span class="tag anom-badge" id="ovAnomBadge">近 1h 0 · 24h 0</span>
                <button type="button" class="btn-xs btn-ghost" id="ovAnomToggleBtn" style="display:none;">展开</button>
              </div>
            </div>
            <div class="anom-grid" id="ovAnomaliesGrid"></div>
          </div>

          <div class="panel-box">
            <div class="panel-hdr">
              <div>
                <h2>凭证池实时额度速览</h2>
                <p>点击任意账号行可直接跳转查看该账号的专属实时请求日志</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <div class="sync-split" id="ovSyncSplit">
                  <button type="button" id="ovSyncQuotaBtn" data-sync-quota>同步最新额度</button>
                  <button type="button" class="sync-split-stop" id="ovCancelBatchBtn" style="display:none;" title="停止后续未发出的批次（已完成批次的结果会保留）">停止</button>
                </div>
                <button type="button" id="ovManageCredsBtn">管理凭证 →</button>
                <button class="btn-solid" data-open-add-modal>+ 添加凭证</button>
              </div>
            </div>
            <div class="table-wrap">
              <table class="cred-table ov-cred-table">
                <thead>
                  <tr>
                    <th>账号信息</th>
                    <th style="width:188px;min-width:170px;">套餐与智能体</th>
                    <th style="width:220px;min-width:196px;">额度余量</th>
                    <th style="width:166px;min-width:152px;">运行状态</th>
                  </tr>
                </thead>
                <tbody id="overviewAccountsBody"></tbody>
              </table>
            </div>
          </div>

          <div class="panel-box">
            <div class="panel-hdr">
              <div><h2>最近请求</h2><p id="ovRecentSub">仅元数据，默认展示最近 10 条（点击任意行查看复用诊断）</p></div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <select id="ovFilterIp" data-change="renderOvRecent"><option value="">全部 IP</option></select>
                <select id="ovFilterKey" data-change="renderOvRecent"><option value="">全部子密钥</option></select>
                <select id="ovFilterClient" data-change="renderOvRecent"><option value="">全部客户端</option></select>
                <button id="ovViewAllLogsBtn" type="button">查看全部日志 →</button>
              </div>
            </div>
            <div class="table-wrap">
              <table class="logs-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>状态</th>
                    <th>模型 / 协议</th>
                    <th>执行账号</th>
                    <th>上下文与特征</th>
                    <th class="num-col">耗时</th>
                    <th class="num-col">Token 用量</th>
                  </tr>
                </thead>
                <tbody id="ovRecentBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- TAB 2: REAL-TIME REQUEST LOGS -->
        <div class="view-pane" id="pane-logs">
          <div class="panel-box">
            <div class="panel-hdr">
              <div>
                <h2>实时请求日志</h2>
                <p>仅元数据（不保存对话内容），点击任意行查看会话复用与耗时诊断</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <button type="button" id="livePollLogsBtn"><span class="dot dot-ok" id="livePollDot"></span><span id="livePollLabel">实时 3s</span></button>
                <button type="button" id="manualRefreshLogsBtn">刷新</button>
                <button type="button" class="btn-danger" id="clearLogsBtn">清空</button>
              </div>
            </div>
            <div class="batch-bar" id="logsFilterBar">
              <div class="batch-bar-row" id="logsFilterRow">
                <div class="inline-chips" id="logQuickChips"></div>
                <div class="batch-bar-group batch-bar-right">
                  <input id="logSearchInput" type="text" placeholder="搜模型 / IP / 错误 / #会话..." style="width:195px;" />
                  <select id="logAccountFilter" style="min-width:138px;">
                    <option value="all">全部执行账号</option>
                  </select>
                  <select id="logFilterSelect" data-no-enhance="1" style="display:none;" aria-hidden="true" tabindex="-1">
                    <option value="all">全部请求类型</option>
                    <option value="running">生成中</option>
                    <option value="tools">含工具调用</option>
                    <option value="thinking">含思考链</option>
                    <option value="recovered">自愈 / 切号重试</option>
                    <option value="blocked">路径拦截 (403)</option>
                    <option value="error">异常报错</option>
                    <option value="aborted">客户端断连 (499)</option>
                  </select>
                  <button type="button" class="btn-xs btn-ghost" id="logResetFiltersBtn" style="display:none;">重置筛选</button>
                  <span class="bar-summary" id="logFilterSummary">共 0 条</span>
                </div>
              </div>
            </div>
            <div class="table-wrap vscroll-wrap vscroll-logs" id="logsTableWrap">
              <table class="logs-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>状态</th>
                    <th>模型 / 协议</th>
                    <th>执行账号</th>
                    <th>上下文与特征</th>
                    <th class="num-col">耗时</th>
                    <th class="num-col">Token 用量</th>
                  </tr>
                </thead>
                <tbody id="logsTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- TAB 3: CREDENTIALS -->
        <div class="view-pane" id="pane-credentials">
          <div class="panel-box" id="credPanelBox">
            <div class="panel-hdr">
              <div>
                <h2>AWS Quick 凭证管理</h2>
                <p>支持网页 OAuth 授权（90天自动续期）、Cookie 导入、独立出口代理与云端会话一键清理</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <div class="sync-split" id="credSyncSplit">
                  <button type="button" class="sync-split-main" id="credSyncQuotaBtn" data-sync-quota title="默认同步已启用账号与待恢复探测号的最新额度；勾选或筛选后仅同步目标范围">刷新已启用</button>
                  <button type="button" class="sync-split-caret" id="credSyncMoreBtn" aria-haspopup="true" aria-expanded="false" aria-label="更多额度同步范围" title="选择其他同步范围">
                    <svg class="act-dd-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                  </button>
                  <button type="button" class="sync-split-stop" id="credCancelBatchBtn" style="display:none;" title="停止后续未发出的批次（已完成批次的结果会保留）">停止</button>
                  <div class="sync-split-menu" id="credSyncMenu" role="menu">
                    <button type="button" class="act-dd-item" id="credSyncEnabledOnlyBtn" role="menuitem">仅刷新已启用账号</button>
                    <button type="button" class="act-dd-item" id="credSyncAllIncludeDisabledBtn" role="menuitem">刷新全部账号（含停用）</button>
                  </div>
                </div>
                <div class="act-dd" id="credMoreDd" data-align="right">
                  <button type="button" class="act-dd-trigger" aria-haspopup="true" aria-expanded="false">
                    <span>更多</span>
                    <svg class="act-dd-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                  </button>
                  <div class="act-dd-menu" role="menu">
                    <div class="act-dd-grp-lbl">数据与分组</div>
                    <button type="button" class="act-dd-item" id="credExportBtn" role="menuitem">导出凭证 (JSON)</button>
                    <button type="button" class="act-dd-item" id="credManageGroupsBtn" role="menuitem">分组管理</button>
                    <div class="act-dd-sep"></div>
                    <div class="act-dd-grp-lbl">云端维护</div>
                    <button type="button" class="act-dd-item" id="credSyncAgentsBtn" role="menuitem" title="批量为勾选或已启用账号新增/同步 AWS Quick 云端智能体并设为默认">同步云端智能体</button>
                    <button type="button" class="act-dd-item" id="credBatchRecheckBtn" role="menuitem" title="清除冷却并尝试复活、重测已停用或异常凭证的连通性">重测异常凭证</button>
                    <button type="button" class="act-dd-item" id="credClearSessionsBtn" role="menuitem">清理云端会话</button>
                    <button type="button" class="act-dd-item" id="credDisableExtensionsBtn" role="menuitem" title="关闭所选/已启用账号已启用的全部 skill 与 connector">关闭账号技能与连接器</button>
                    <div class="act-dd-sep"></div>
                    <button type="button" class="act-dd-item danger" id="credPurgeSuspendedBtn" role="menuitem" title="一键移除所有已被 AWS 风控冻结（403 Account on Hold）且无法救活的凭证">清理冻结凭证</button>
                  </div>
                </div>
                <button class="btn-solid" data-open-add-modal>+ 添加凭证</button>
              </div>
            </div>
            <div class="batch-bar" id="credBatchBar">
              <div class="batch-bar-row" id="credFilterRow">
                <div class="inline-chips" id="credQuickChips"></div>
                <div class="batch-bar-group batch-bar-right">
                  <input id="credSearchInput" type="text" placeholder="搜邮箱 / 备注 / 分组 / 代理..." style="width:170px;" />
                  <select id="credGroupFilter" data-clear-default="all">
                    <option value="all">全部分组</option>
                    <option value="__ungrouped__">未分组</option>
                  </select>
                  <select id="credStatusFilter" data-no-enhance="1" style="display:none;" aria-hidden="true" tabindex="-1">
                    <option value="all">全部状态</option>
                    <option value="healthy">在线可用</option>
                    <option value="cooldown">短时冷却</option>
                    <option value="monthly_exhausted">月度耗尽</option>
                    <option value="token_revoked">令牌失效</option>
                    <option value="account_suspended">风控冻结</option>
                    <option value="manual_disabled">手动停用</option>
                    <option value="abnormal">异常 / 耗尽 / 冷却</option>
                    <option value="disabled">已停用</option>
                  </select>
                  <div class="ms-dd" id="credStatusMs" style="display:none;" aria-hidden="true">
                    <button type="button" class="ms-trigger" id="credStatusMsTrigger" aria-haspopup="true" aria-expanded="false" tabindex="-1">
                      <span class="ms-trigger-lbl" id="credStatusMsLabel">全部状态</span>
                      <svg class="ms-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                    </button>
                    <div class="ms-menu" id="credStatusMsMenu" role="group" aria-label="按账号状态多选筛选"></div>
                  </div>
                  <select id="credSortFilter" data-clear-default="newest">
                    <option value="newest">最新导入优先</option>
                    <option value="oldest">最早导入优先</option>
                    <option value="quota">剩余额度最多</option>
                    <option value="requests">调度次数最多</option>
                    <option value="plan">按套餐等级优先</option>
                  </select>
                  <button type="button" class="btn-xs btn-ghost" id="credResetFiltersBtn" style="display:none;">重置筛选</button>
                  <span class="bar-summary" id="credSelSummary">共 0 个凭证</span>
                </div>
              </div>
              <div class="batch-bar-row" id="credBulkRow" style="display:none;">
                <div class="batch-bar-group">
                  <span class="bulk-count-pill" id="credBulkCount">已选 0 项</span>
                  <button type="button" class="btn-xs btn-ghost" id="credClearSelBtn">取消选择</button>
                </div>
                <div class="bulk-actions">
                  <button type="button" id="credBatchEnableBtn">启用</button>
                  <button type="button" id="credBatchDisableBtn">停用</button>
                  <span class="bulk-sep"></span>
                  <button type="button" id="credBatchGroupBtn">分配分组</button>
                  <button type="button" id="credBatchProxyBtn">设置代理</button>
                  <span class="bulk-sep"></span>
                  <button type="button" id="credBulkSyncAgentsBtn">同步智能体</button>
                  <button type="button" id="credBulkRecheckBtn">重测</button>
                  <button type="button" id="credBulkExportBtn">导出</button>
                  <span class="bulk-sep"></span>
                  <button type="button" class="btn-danger" id="credBatchDeleteBtn">删除</button>
                </div>
              </div>
            </div>
            <div class="table-wrap vscroll-wrap vscroll-cred" id="credTableWrap">
              <table class="cred-table has-sel-toggle">
                <thead>
                  <tr>
                    <th><input type="checkbox" id="credSelectAllCb" title="全选当前筛选列表" aria-label="全选当前筛选列表" /></th>
                    <th>启用</th>
                    <th>账号信息</th>
                    <th>套餐与智能体</th>
                    <th>额度余量</th>
                    <th>运行状态</th>
                    <th class="ops-cell">操作</th>
                  </tr>
                </thead>
                <tbody id="credTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- TAB 3b: CLIENT GATEWAY SUB-KEYS -->
        <div class="view-pane" id="pane-clientkeys">
          <div class="panel-box">
            <div class="panel-hdr">
              <div>
                <h2>网关子密钥管理</h2>
                <p>支持创建多把网关子密钥分发给不同客户端或同事，每把密钥可独立勾选允许访问的模型白名单并统计用量</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn-danger" id="ckPurgeExpiredBtn" style="display:none;" title="一键批量删除所有已过期的网关子密钥">清理过期密钥</button>
                <button class="btn-solid" id="openCreateCkModalBtn">+ 创建网关子密钥</button>
              </div>
            </div>
            <div class="batch-bar" id="ckFilterBar">
              <div class="batch-bar-row" id="ckFilterRow">
                <div class="inline-chips" id="ckQuickChips"></div>
                <div class="batch-bar-group batch-bar-right">
                  <input id="ckSearchInput" type="text" placeholder="搜名称 / Token / 分组..." style="width:176px;" />
                  <select id="ckGroupFilter" data-clear-default="all">
                    <option value="all">全部分组</option>
                    <option value="__ungrouped__">全局凭证池</option>
                  </select>
                  <select id="ckStatusFilter" data-clear-default="all" data-no-enhance="1" style="display:none;" aria-hidden="true" tabindex="-1">
                    <option value="all">全部状态</option>
                    <option value="active">正常可用</option>
                    <option value="expired">已过期</option>
                    <option value="disabled">已停用</option>
                    <option value="exhausted">次数耗尽</option>
                  </select>
                  <select id="ckSortFilter" data-clear-default="default">
                    <option value="default">默认顺序</option>
                    <option value="recent">最近调用优先</option>
                    <option value="tokens">Token 用量最多</option>
                    <option value="requests">调用次数最多</option>
                  </select>
                  <button type="button" class="btn-xs btn-ghost" id="ckResetFiltersBtn" style="display:none;">重置筛选</button>
                  <span class="bar-summary" id="ckFilterSummary">共 0 把密钥</span>
                </div>
              </div>
              <div class="batch-bar-row" id="ckBulkRow" style="display:none;">
                <div class="batch-bar-group">
                  <span class="bulk-count-pill" id="ckBulkCount">已选 0 项</span>
                  <button type="button" class="btn-xs btn-ghost" id="ckClearSelBtn">取消选择</button>
                </div>
                <div class="bulk-actions">
                  <button type="button" id="ckBatchEnableBtn">启用</button>
                  <button type="button" id="ckBatchDisableBtn">停用</button>
                  <span class="bulk-sep"></span>
                  <button type="button" class="btn-danger" id="ckBatchDeleteBtn">删除</button>
                </div>
              </div>
            </div>
            <div class="table-wrap vscroll-wrap vscroll-ck" id="clientKeysTableWrap">
              <table class="ck-table has-sel-toggle">
                <thead>
                  <tr>
                    <th><input type="checkbox" id="ckSelectAllCb" title="全选当前筛选列表" aria-label="全选当前筛选列表" /></th>
                    <th>启用</th>
                    <th>密钥名称</th>
                    <th>密钥 Token</th>
                    <th>可访问模型范围</th>
                    <th>次数限制 / 有效期</th>
                    <th class="num-col">累计 Token / 最近调用</th>
                    <th class="ops-cell">操作</th>
                  </tr>
                </thead>
                <tbody id="clientKeysBody"></tbody>
              </table>
            </div>
          </div>

          <div class="panel-box" id="ckConnectPanel">
            <div class="panel-hdr">
              <div>
                <h2 id="ckConnectTitle">快捷接入、分享与在线测试</h2>
                <p id="ckConnectSubtitle">点击上方任意子密钥的「接入」按钮（或点击 Token），自动填入真实接口地址与 API Key，可直接复制发给他人或在线测一下</p>
              </div>
              <div class="seg seg-sm" id="ckConnectSeg">
                <button type="button" class="active" data-click="setCkConnectTab" data-arg="share">一键分享</button>
                <button type="button" data-click="setCkConnectTab" data-arg="openai">OpenAI 接入</button>
                <button type="button" data-click="setCkConnectTab" data-arg="anthropic">Anthropic / Claude</button>
                <button type="button" data-click="setCkConnectTab" data-arg="test">在线测试</button>
              </div>
            </div>
            <div style="padding:16px;">
              <div id="ckPaneShare" style="display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <span class="field-lbl" style="margin:0;">直接复制以下配置发给同事或填入任意 AI 客户端（Claude Code / Cherry Studio / Cline / NextChat）</span>
                  <button type="button" class="btn-solid btn-xs" id="copyShareSnippetBtn">一键复制分享</button>
                </div>
                <pre class="code-block mono" id="snippetShare">加载中...</pre>
              </div>
              <div id="ckPaneOpenai" style="display:none;flex-direction:column;gap:8px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <span class="field-lbl" style="margin:0;">OpenAI 兼容协议接入示例（含真实地址与当前选中子密钥）</span>
                  <button type="button" class="btn-xs" id="copyOpenaiSnippetBtn">复制代码</button>
                </div>
                <pre class="code-block mono" id="snippetOpenai">加载中...</pre>
              </div>
              <div id="ckPaneAnthropic" style="display:none;flex-direction:column;gap:8px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <span class="field-lbl" style="margin:0;">Anthropic Claude 原生协议接入示例（Claude Code CLI / @ai-sdk/anthropic）</span>
                  <button type="button" class="btn-xs" id="copyClaudeSnippetBtn">复制代码</button>
                </div>
                <pre class="code-block mono" id="snippetClaude">加载中...</pre>
              </div>
              <div id="ckPaneTest" style="display:none;flex-direction:column;gap:10px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span class="pill">管理员直测（不计入子密钥限流与白名单）</span>
                  <div class="pg-metrics-row mono" id="pgMetricsRow"></div>
                </div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                  <select id="pgModel" style="min-width:240px;" class="mono">
                    <option value="quick-balanced">quick-balanced</option>
                    <option value="quick-balanced-think">quick-balanced-think</option>
                    <option value="quick-fast">quick-fast</option>
                    <option value="quick-smart">quick-smart</option>
                    <option value="quick-smart-think">quick-smart-think</option>
                    <option value="quick-advanced">quick-advanced</option>
                  </select>
                  <input id="pgPrompt" type="text" value="请先思考一下：为什么 0.1 + 0.2 在浮点数里不等于 0.3？用一句话总结。" style="flex:1;min-width:240px;" />
                  <button type="button" class="btn-solid" id="pgSendBtn">发送测试</button>
                </div>
                <pre class="code-block mono" id="pgOutput" style="min-height:96px;">点击「发送测试」查看实时返回结果与实际路由模型...</pre>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 4: MODEL ACCESS CONTROL -->
        <div class="view-pane" id="pane-models">
          <div class="panel-box">
            <div class="panel-hdr" style="flex-wrap:nowrap;align-items:flex-start;">
              <div style="min-width:0;flex:1;">
                <h2>对外开放模型管理</h2>
                <p>思考档位传法：① 模型名后缀如 <span class="mono">quick-balanced[effort=high]</span>；② 标准参数 <span class="mono">reasoning_effort</span> / Claude <span class="mono">thinking</span>（网关自动映射）</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
                <button type="button" id="batchEnableAllBtn">全部启用</button>
                <button type="button" id="refreshModelsBtn" style="flex-shrink:0;">刷新目录</button>
              </div>
            </div>
            <div class="batch-bar" id="modelBatchBar">
              <div class="batch-bar-row" id="modelFilterRow">
                <div class="batch-bar-group">
                  <input id="modelSearchInput" type="text" placeholder="搜索模型 ID 或名称..." style="width:240px;" />
                </div>
                <span style="font-size:12px;color:var(--fg-muted);white-space:nowrap;" id="modelSelSummary">已启用 0 / 0 个模型</span>
              </div>
              <div class="batch-bar-row" id="modelBulkRow" style="display:none;">
                <div class="batch-bar-group">
                  <span class="bulk-count-pill" id="modelBulkCount">已选 0 项</span>
                  <button type="button" class="btn-xs btn-ghost" id="modelClearSelBtn">取消选择</button>
                </div>
                <div class="bulk-actions">
                  <button type="button" id="batchEnableBtn">启用</button>
                  <button type="button" id="batchDisableBtn">禁用</button>
                  <span class="bulk-sep"></span>
                  <button type="button" id="batchWhitelistBtn" title="仅保留当前勾选的模型启用，其余全部禁用">设为白名单</button>
                </div>
              </div>
            </div>
            <div class="table-wrap">
              <table class="models-table has-sel-toggle">
                <thead>
                  <tr>
                    <th><input type="checkbox" id="modelSelectAllCb" title="全选当前筛选列表" /></th>
                    <th>对外状态</th>
                    <th>模型 ID</th>
                    <th>显示名称</th>
                    <th>模型定位</th>
                    <th>支持调节参数</th>
                    <th class="num-col">今日用量</th>
                  </tr>
                </thead>
                <tbody id="modelsManageBody">
                  <tr><td colspan="7" style="text-align:center;color:var(--fg-muted);padding:24px;">点击左侧菜单自动加载实时模型目录...</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel-box adv-collapse-box" id="modelAliasesBox" style="margin-top:16px;">
            <button type="button" class="adv-collapse-hdr" id="modelAliasesToggleBtn" aria-expanded="false" aria-controls="modelAliasesBody">
              <span class="adv-collapse-left">
                <svg class="adv-collapse-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>
                <span class="adv-collapse-title">内置模型别名映射参考</span>
                <span class="adv-collapse-count" id="modelAliasesCount">4 组</span>
              </span>
              <span class="adv-collapse-summary" id="modelAliasesSummary">直接传 Claude / Codex 官方模型名自动映射 · 均受白名单与禁用规则管控</span>
            </button>
            <div class="adv-collapse-body" id="modelAliasesBody">
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th style="width:170px;">目标规范模型</th>
                      <th>内置兼容别名（可直接填写）</th>
                      <th style="width:280px;">规则说明</th>
                    </tr>
                  </thead>
                  <tbody id="modelAliasesBodyRows"></tbody>
                </table>
              </div>
              <div class="alias-ref-foot" id="modelAliasesFoot"></div>
            </div>
          </div>
        </div>

        <!-- TAB 5: ROUTING & AFFINITY -->
        <div class="view-pane" id="pane-routing">
          <div class="panel-box">
            <div class="panel-hdr">
              <div>
                <h2>常用路由与兼容策略</h2>
                <p>修改后立即热生效并自动保存，无需重启服务</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <button type="button" class="btn-xs btn-ghost" id="resetRoutingDefaultsBtn" style="display:none;" title="仅将本面板路由与策略恢复为出厂默认值">恢复默认</button>
                <span class="autosave-pill saved" id="routingAutoSaveStatus" aria-live="polite">✓ 已自动保存</span>
                <button class="btn-solid" id="saveRoutingBtn" style="display:none;" aria-hidden="true">保存配置</button>
              </div>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>无痕隐私模式（不留云端记录）</h3>
                <p>普通通道不保存云端历史；关闭后对话留存云端，可在「凭证与额度池」一键清空。</p>
              </div>
              <label class="switch"><input type="checkbox" id="cfgIncognitoMode" checked aria-label="无痕隐私模式" /><span class="slider"></span></label>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>实验性任务流通道 (<code>quick-opus55</code>) <code class="env-chip" title="对应 .env 配置项">TASK_LANE_ENABLED</code></h3>
                <p>默认关闭。开启后通过 scheduled 任务流暴露 <code>quick-opus55</code>（默认关闭思考，支持按需调高档位；2026-12 调整前曾路由至 Opus 5.5，最新底层模型由 AWS Quick 动态决定，请以实时日志或自测为准）；关闭后立即隐藏并拦截调用。</p>
              </div>
              <label class="switch"><input type="checkbox" id="cfgTaskLaneEnabled" aria-label="实验性任务流通道" /><span class="slider"></span></label>
            </div>

            <div class="setting-row setting-subrow is-collapsed" id="taskLaneStatefulRow" aria-hidden="true">
              <div class="setting-info">
                <h3>任务流热持续会话（闲置自动硬清） <code class="env-chip" title="对应 .env 配置项">TASK_LANE_STATEFUL</code></h3>
                <p>续聊更快更省额度，闲置 30 分钟自动彻底清理云端记录（将同步清空该账号云端回收站）；关闭则每轮用完立即清理。</p>
              </div>
              <label class="switch"><input type="checkbox" id="cfgTaskLaneStateful" checked disabled aria-label="任务流热持续会话" /><span class="slider"></span></label>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>客户端系统提示词兼容模式 <code class="env-chip" title="对应 .env 配置项">SANITIZE_CLIENT_SYSTEM_PROMPT</code></h3>
                <p id="sanitizeModeHint">自动精简 Claude Code / Cursor 等 IDE 冗余外壳，保留项目规则与工具，减少拒答（推荐）。</p>
              </div>
              <select id="cfgSanitizeClientSystemPrompt" style="width:276px;min-width:276px;flex-shrink:0;" aria-label="客户端系统提示词兼容模式">
                <option value="whitelist">白名单瘦身（默认 · IDE 推荐）</option>
                <option value="false">标准兼容（最小改动 · 原样透传）</option>
                <option value="strip">纯净模式（抗误拦最强 · 仅保留工具）</option>
              </select>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>工具调用桥接模式 <code class="env-chip" title="对应 .env 配置项">TOOL_BRIDGE_MODE</code></h3>
                <p id="toolBridgeModeHint">OAuth 账号优先走原生 Outpost MCP 通道，Web Cookie 等自动回退 XML 桥接（推荐）。</p>
              </div>
              <select id="cfgToolBridgeMode" style="width:276px;min-width:276px;flex-shrink:0;" aria-label="工具调用桥接模式">
                <option value="auto">自动（原生 Outpost · 默认推荐）</option>
                <option value="native">仅原生 Outpost MCP 通道</option>
                <option value="xml">传统 XML &lt;tool_call&gt; 桥接</option>
              </select>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>在思考过程顶部显示实际模型 <code class="env-chip" title="对应 .env 配置项">SHOW_ROUTED_MODEL_IN_THINKING</code></h3>
                <p>在思考块第一行标出实际命中的底层模型与思考档位，便于核对路由结果。</p>
              </div>
              <select id="cfgShowRoutedModel" style="width:276px;min-width:276px;flex-shrink:0;" aria-label="在思考过程顶部显示实际模型">
                <option value="true">仅思考时显示（默认 · 推荐）</option>
                <option value="always">每次对话都显示（强制全显）</option>
                <option value="false">不显示（仅后台日志记录）</option>
              </select>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <h3>系统注入提示词集</h3>
                <p>完整展示网关全部 11 组注入提示词与工具策略，支持按需热改默认助手、锚点与偏好（建议交由 AI 辅助修改）。</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;">
                <span id="promptSuiteStateBadge" class="pill">默认预设</span>
                <div class="sync-split" id="routingRowAgentSyncSplit" style="display:none;">
                  <button type="button" class="btn-xs" id="routingRowAgentSyncBtn" disabled>同步中...</button>
                  <button type="button" class="btn-xs sync-split-stop" id="routingRowCancelBatchBtn" title="停止后续未发出的批次（已完成批次的结果会保留）">停止</button>
                </div>
                <button type="button" id="openPromptInspectorBtn">查看与管理</button>
              </div>
            </div>
          </div>

          <div class="panel-box adv-collapse-box" id="advRoutingBox">
            <button type="button" class="adv-collapse-hdr" id="advRoutingToggleBtn" aria-expanded="false" aria-controls="advRoutingBody">
              <span class="adv-collapse-left">
                <svg class="adv-collapse-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>
                <span class="adv-collapse-title">高级调度配置</span>
                <span class="adv-collapse-count">3 项</span>
              </span>
              <span class="adv-collapse-summary" id="advRoutingSummary">按余量分配 · 粘性 3600s · 自动熔断</span>
            </button>
            <div class="adv-collapse-body" id="advRoutingBody">
              <div class="setting-row">
                <div class="setting-info">
                  <h3>多账号分配方式</h3>
                  <p>推荐「智能按余量分配」，自动挑选额度最充足且当前最空闲的健康账号。</p>
                </div>
                <select id="cfgLbStrategy" style="width:276px;min-width:276px;flex-shrink:0;" aria-label="多账号分配方式">
                  <option value="quota-aware">智能按余量分配（推荐 · 最空闲）</option>
                  <option value="least-busy">按空闲优先（谁最闲给谁）</option>
                  <option value="round-robin">依次轮流使用（均匀轮询）</option>
                </select>
              </div>

              <div class="setting-row">
                <div class="setting-info">
                  <h3>同一对话固定用同一账号</h3>
                  <p>有效期内同会话复用同一账号续聊（热缓存更快）；原账号受限时自动切往其他健康账号。</p>
                </div>
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <button type="button" class="aff-badge-btn" id="affinityCountBadge" aria-expanded="false" title="点击展开查看当前内存中固定复用账号的活跃对话明细">0 条绑定</button>
                  <button type="button" class="btn-xs" id="clearAffinityBtn">清空绑定</button>
                  <span class="bulk-sep"></span>
                  <label for="cfgAffinityTtl" style="font-size:12px;color:var(--fg-muted);white-space:nowrap;">保留时长(秒):</label>
                  <input id="cfgAffinityTtl" type="number" min="60" max="86400" style="width:84px;" class="mono" />
                  <label class="switch"><input type="checkbox" id="cfgAffinityEnabled" aria-label="开启粘性会话" /><span class="slider"></span></label>
                </div>
              </div>
              <div class="aff-inspector" id="affinityInspectorBox">
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>会话指纹</th>
                        <th>绑定账号</th>
                        <th class="num-col">命中次数</th>
                        <th class="num-col">剩余 TTL</th>
                      </tr>
                    </thead>
                    <tbody id="affinityInspectorBody"></tbody>
                  </table>
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-info">
                  <h3>账号失效或没额度时自动跳过</h3>
                  <p>遇到耗尽或登录过期的账号时无感切换并自动暂停，待额度重置后自动恢复。</p>
                </div>
                <label class="switch"><input type="checkbox" id="cfgAutoDisable" aria-label="自动熔断故障账号" /><span class="slider"></span></label>
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  </div>

  <!-- Slide-Over Request Trace Inspector Drawer -->
  <div class="drawer-mask" id="traceDrawer" role="dialog" aria-modal="true" aria-labelledby="drTitle" data-click-self="closeTraceDrawer">
    <div class="drawer-panel">
      <div class="drawer-hdr">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:600;font-size:14px;" id="drTitle">请求诊断（仅元数据）</div>
          <div class="mono" style="font-size:11px;color:var(--fg-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" id="drSubtitle">—</div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;align-items:center;">
          <button type="button" class="btn-xs" id="drPrevBtn" title="上一条请求 (↑)">‹</button>
          <button type="button" class="btn-xs" id="drNextBtn" title="下一条请求 (↓)">›</button>
          <button type="button" class="btn-xs" id="drCopyDiagBtn" title="复制结构化诊断信息">复制诊断</button>
          <button type="button" class="btn-xs" id="drRefreshBtn">刷新</button>
          <button type="button" class="btn-xs btn-ghost" aria-label="关闭诊断抽屉" data-click="closeTraceDrawer">✕</button>
        </div>
      </div>
      <div class="drawer-body" id="drBody"></div>
    </div>
  </div>

  <!-- Add Key Modal: import upstream AWS Quick credentials -->
  <div class="modal-mask" id="addModal" role="dialog" aria-modal="true" aria-labelledby="addModalTitle" data-click-self="closeAddModal">
    <div class="modal-card" style="max-width: 520px;">
      <div class="panel-hdr">
        <h2 id="addModalTitle">添加 AWS Quick 账号凭证</h2>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeAddModal">✕</button>
      </div>
      <div style="padding:12px 18px 0;">
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" id="addTabOAuth" style="flex:1.35;">网页授权（推荐 · 90天）</button>
          <button type="button" class="seg-tab" id="addTabCurl" style="flex:0.85;">Cookie 导入</button>
          <button type="button" class="seg-tab" id="addTabBatch" style="flex:0.85;">JSON 导入</button>
        </div>
      </div>
      <div class="modal-body" id="addPaneOAuth" style="gap:12px;">
        <div class="oauth-stepper">
          <button type="button" class="oauth-step-pill active" id="oauthStepPill1" title="返回第 1 步"><span class="oauth-step-num" id="oauthStepNum1">1</span><span>识别账号</span></button>
          <span class="oauth-step-line" id="oauthStepLine"></span>
          <span class="oauth-step-pill" id="oauthStepPill2"><span class="oauth-step-num" id="oauthStepNum2">2</span><span>同意授权</span></span>
        </div>

        <div class="oauth-card" id="oauthStep1Card">
          <div class="oauth-step-kicker">
            <span>第 1 步 · 识别账号归属</span>
            <span class="oauth-step-tag">1 / 2</span>
          </div>
          <div style="font-size:12px;color:var(--fg-muted);line-height:1.55;">
            先识别你的账号所在区域：复制下方链接到已登录 AWS Quick 的浏览器打开，页面跳转报错后，把地址栏 URL 粘贴回来。
          </div>
          <button type="button" class="btn-solid" id="oauthDiscoveryCopyBtn" style="width:100%;justify-content:center;padding:8px 12px;font-size:12.5px;">复制第 1 步链接（识别账号）</button>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="oauthDiscoveryCallbackInput" type="text" class="mono" style="flex:1;font-size:11.5px;background:var(--panel);" placeholder="粘贴 localhost:18080/callback?... 地址（粘贴自动进第 2 步）" />
            <button type="button" class="btn-xs" id="oauthStartBtn" style="flex-shrink:0;">下一步</button>
          </div>
        </div>

        <div id="oauthStep2Wrap" style="display:none;flex-direction:column;gap:10px;">
          <div class="oauth-done-bar">
            <span style="display:inline-flex;align-items:center;gap:6px;font-weight:500;">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.2 8.2L7.1 10.1L11 6" stroke="var(--panel)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span id="oauthStep1SummaryText">第 1 步已完成</span>
            </span>
            <button type="button" class="btn-xs" id="oauthResetStepBtn" style="padding:2px 8px;font-size:11.5px;">← 返回上一步</button>
          </div>
          <div class="oauth-card oauth-card-step2">
            <div class="oauth-step-kicker">
              <span>最后一步 · 获取 90 天授权</span>
              <span class="oauth-step-tag">2 / 2</span>
            </div>
            <div style="font-size:12px;color:var(--fg-muted);line-height:1.55;">
              账号已识别成功！复制下方<strong>专属授权链接</strong>到同一个浏览器打开并点「Allow access」，跳转报错后把地址栏粘回即完成绑定。
            </div>
            <button type="button" class="btn-solid" id="oauthCopyBtn" style="width:100%;justify-content:center;padding:8px 12px;font-size:12.5px;">复制授权链接（去点 Allow access）</button>
            <div style="display:flex;gap:6px;align-items:center;">
              <input id="oauthCallbackInput" type="text" class="mono" style="flex:1;font-size:11.5px;background:var(--subtle);" placeholder="粘贴 127.0.0.1:18080/?code=... 地址（粘贴自动完成）" />
              <button type="button" class="btn-xs" id="oauthCompleteBtn" style="flex-shrink:0;">完成授权</button>
            </div>
            <div id="oauthStatusText" style="font-size:11.5px;color:var(--fg-muted);"></div>
          </div>
        </div>
      </div>
      <div class="modal-body" id="addPaneCurl" style="display:none;gap:10px;">
        <div class="oauth-card">
          <div class="oauth-step-kicker">
            <span>网页 Cookie / 凭证导入</span>
            <span class="oauth-step-tag">短期备用</span>
          </div>
          <div style="font-size:12px;color:var(--fg-muted);line-height:1.55;">
            在已登录 <span class="mono">quick.aws.com</span> 的浏览器按 F12 → 打开「网络 (Network)」→ 右键任意请求选「复制为 cURL」粘贴到下方（也支持直接粘贴 <span class="mono">oauth:...</span> 或 <span class="mono">web:...</span> 凭证）。
          </div>
          <textarea id="modalKeysInput" rows="4" class="mono" style="width:100%;font-size:11.5px;background:var(--panel);" placeholder="粘贴包含 Cookie 的请求（Copy as cURL）或已有凭证字符串..."></textarea>
        </div>
      </div>
      <div class="modal-body" id="addPaneBatch" style="display:none;gap:10px;">
        <div class="oauth-card">
          <div class="oauth-step-kicker">
            <span>JSON 凭证导入（单条 / 批量）</span>
            <span class="oauth-step-tag">支持拖拽 · 自动覆写去重</span>
          </div>
          <div class="drop-zone" id="batchDropZone">
            <div style="font-size:12px;color:var(--fg-muted);line-height:1.45;min-width:0;">
              <div style="color:var(--fg);font-weight:500;" id="batchFileStatusLabel">拖入或点击上传 JSON 文件（支持多选）</div>
              <div>支持单条对象、备份数组或裸 OAuth JSON，自动还原备注、分组与独立代理</div>
            </div>
            <button type="button" class="btn-xs" id="importJsonFileBtn" style="flex-shrink:0;">选择文件</button>
            <input type="file" id="importJsonFileInput" accept=".json,application/json" multiple style="display:none;" />
          </div>
          <textarea id="modalBatchJsonInput" rows="5" class="mono" style="width:100%;font-size:11.5px;background:var(--panel);" placeholder='或直接粘贴单个 JSON 对象或数组，例如 {"apiKey":"oauth:...","label":"主力 1号"} 或 [{"apiKey":"oauth:..."}]'></textarea>
        </div>
      </div>
      <div class="modal-body" id="addMoreOptionsWrap" style="padding-top:12px;border-top:1px solid var(--border);gap:10px;">
        <div>
          <label class="field-lbl" for="modalLabelInput">备注名称（可选，建议填邮箱或昵称方便区分）</label>
          <input id="modalLabelInput" type="text" style="width:100%;" placeholder="例如：user@gmail.com 或 主力 1号（留空自动编号）" />
        </div>
        <details id="addMoreOptions" class="more-opt-details">
          <summary id="addMoreOptionsSummary">更多选项（分组 / 独立代理 / 初始状态 / 企业工作区）</summary>
          <div class="more-opt-inner">
            <div id="oauthAccountTypeRow">
              <label class="field-lbl" for="oauthAccountTypeSelect">账号类型</label>
              <select id="oauthAccountTypeSelect" style="width:100%;">
                <option value="personal">个人版账号（默认，支持各类个人登录方式）</option>
                <option value="enterprise">企业 SSO 工作区（自定义 Issuer URL / WS Host）</option>
              </select>
            </div>
            <div id="oauthEnterpriseFields" style="display:none;gap:8px;flex-wrap:wrap;">
              <input id="oauthIssuerInput" type="text" class="mono" style="flex:1;min-width:200px;font-size:11.5px;background:var(--panel);" placeholder="企业 Issuer URL（含 ssoins-...）" />
              <input id="oauthWsHostInput" type="text" class="mono" style="flex:1;min-width:200px;font-size:11.5px;background:var(--panel);" placeholder="企业 WS Host（如 qbs-cell....aws.dev）" />
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <div>
                <label class="field-lbl" for="modalGroupSelect">归属账号分组（可选）</label>
                <select id="modalGroupSelect" style="width:100%;background:var(--panel);">
                  <option value="">未分组（全局凭证池）</option>
                </select>
              </div>
              <div>
                <label class="field-lbl" for="modalEnabledSelect">初始状态</label>
                <select id="modalEnabledSelect" style="width:100%;background:var(--panel);">
                  <option value="true">立即启用</option>
                  <option value="false">停用备用</option>
                </select>
              </div>
            </div>
            <div>
              <label class="field-lbl" for="modalProxyInput">独立出口代理（可选，支持 http/https/socks5 及 ip:port:user:pass）</label>
              <input id="modalProxyInput" type="text" class="mono" style="width:100%;background:var(--panel);" placeholder="如 socks5://user:pass@1.2.3.4:1080 或 1.2.3.4:8080:user:pass" />
            </div>
            <div>
              <label class="field-lbl" for="modalChatAgentInput">专属自定义 Agent ID（可选，覆盖全局 chat_agent_id，留空跟随全局设置）</label>
              <input id="modalChatAgentInput" type="text" class="mono" style="width:100%;background:var(--panel);" placeholder="如自定义 Quick Agent UUID / ARN（可选）" />
            </div>
          </div>
        </details>
      </div>
      <div class="modal-foot" id="addModalFoot">
        <button data-click="closeAddModal">关闭</button>
        <button class="btn-solid" id="confirmAddKeyBtn" style="display:none;">确认导入并同步额度</button>
      </div>
    </div>
  </div>

  <!-- Version / Update Notification Modal -->
  <div class="modal-mask" id="updateModal" role="dialog" aria-modal="true" aria-labelledby="updateModalTitle" data-click-self="closeUpdateModal">
    <div class="modal-card" style="max-width: 600px;">
      <div class="panel-hdr">
        <div style="display:flex;align-items:center;gap:8px;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--fg-muted);flex-shrink:0;" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="16 12 12 8 8 12"/><line x1="12" y1="16" x2="12" y2="8"/></svg>
          <h2 id="updateModalTitle">版本信息与更新指南</h2>
        </div>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeUpdateModal">✕</button>
      </div>
      <div class="modal-body" id="updateModalBody" style="gap:14px;"></div>
      <div class="modal-foot" style="justify-content:space-between;align-items:center;">
        <a id="updateReleaseLink" class="upd-ext-link" href="#" target="_blank" rel="noopener" style="display:none;">
          <span>GitHub Release</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        </a>
        <div style="display:flex;align-items:center;gap:8px;margin-left:auto;">
          <button id="recheckVersionBtn" type="button">重新检查更新</button>
          <button class="btn-solid" data-click="closeUpdateModal">关闭</button>
        </div>
      </div>
    </div>
  </div>

  <!-- Batch Sync Cloud Agent Modal -->
  <div class="modal-mask" id="syncAgentModal" role="dialog" aria-modal="true" aria-labelledby="syncAgentModalTitle" style="z-index:76;">
    <div class="modal-card" style="max-width: 540px;">
      <div class="panel-hdr">
        <div>
          <h2 id="syncAgentModalTitle">同步云端智能体</h2>
          <p id="syncAgentTargetInfo" style="margin:2px 0 0;font-size:12px;color:var(--fg-muted);"></p>
        </div>
        <button class="btn-xs btn-ghost" id="syncAgentCloseBtn" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body" style="gap:12px;">
        <div>
          <label class="field-lbl" for="syncAgentNameInput">智能体名称</label>
          <input id="syncAgentNameInput" type="text" maxlength="120" style="width:100%;" placeholder="例如：Coding Assistant" />
        </div>
        <div>
          <label class="field-lbl" for="syncAgentDescInput">智能体描述</label>
          <input id="syncAgentDescInput" type="text" maxlength="500" style="width:100%;" placeholder="例如：General software engineering and coding assistant." />
        </div>
        <div>
          <label class="field-lbl" for="syncAgentModeSelect">同步方式</label>
          <select id="syncAgentModeSelect" style="width:100%;">
            <option value="upgrade">优先原地升级同名 / 旧版 Bridge（推荐 · 无则新增，不产生重复副本）</option>
            <option value="create">强制新增云端智能体（不覆盖已有个人智能体）</option>
          </select>
        </div>
        <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;font-size:12.5px;line-height:1.45;padding:9px 11px;background:var(--subtle);border:1px solid var(--border);border-radius:6px;">
          <input id="syncAgentSetDefaultCb" type="checkbox" checked style="margin-top:2px;flex-shrink:0;" />
          <span>
            <strong style="display:block;font-weight:600;color:var(--fg);">创建 / 更新后自动设为账号默认智能体</strong>
            <span style="font-size:11.5px;color:var(--fg-muted);">立即更新账号绑定的 Agent ID 并刷新该账号热会话连接，下一轮对话直接生效</span>
          </span>
        </label>
        <details id="syncAgentPromptDetails" class="ag-adv">
          <summary>高级：查看 / 微调智能体系统指令（默认套用全局推荐模板）</summary>
          <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
            <div style="display:flex;justify-content:flex-end;">
              <button type="button" class="btn-xs" id="syncAgentPromptResetBtn">恢复内置推荐模板</button>
            </div>
            <textarea id="syncAgentPromptInput" rows="4" class="mono" style="width:100%;resize:vertical;line-height:1.45;font-size:12px;"></textarea>
          </div>
        </details>
      </div>
      <div class="modal-foot">
        <button type="button" id="syncAgentCancelBtn">取消</button>
        <button type="button" class="btn-solid" id="syncAgentConfirmBtn">开始同步并发布</button>
      </div>
    </div>
  </div>

  <!-- Unified System Injected Prompt Suite Modal -->
  <div class="modal-mask" id="promptInspectorModal" role="dialog" aria-modal="true" aria-labelledby="promptInspectorTitle" style="z-index:74;">
    <div class="modal-card" style="max-width: 820px;">
      <div class="panel-hdr" style="flex-shrink:0;">
        <div>
          <h2 id="promptInspectorTitle">系统注入提示词集</h2>
          <p id="promptInspectorSubtitle">完整展示网关发往 AWS 上游的全部 11 组提示词与策略；前 3 组支持自定义热改，协议内置组只读防破坏</p>
        </div>
        <button class="btn-xs btn-ghost" id="promptInspectorCloseBtn" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body" style="gap:10px;">
        <div class="prompt-suite-controls" id="promptSuiteControlsBar">
          <div class="prompt-suite-ctrl">
            <span class="prompt-suite-lbl">新号自动绑定默认助手</span>
            <label class="switch"><input type="checkbox" id="cfgAutoEnsureCodingAgent" checked aria-label="自动配置编程专用助手" /><span class="slider"></span></label>
            <div class="sync-split" id="routingAgentSyncSplit">
              <button type="button" class="btn-xs" id="syncAgentPromptAllBtn" title="将当前 Cloud 默认智能体指令按 5 个一批同步到存量账号">同步存量</button>
              <button type="button" class="btn-xs sync-split-stop" id="routingCancelBatchBtn" style="display:none;" title="停止后续未发出的批次（已完成批次的结果会保留）">停止</button>
            </div>
            <button type="button" class="btn-xs" id="editAgentPromptBtn" style="display:none;" aria-hidden="true">编辑模板</button>
          </div>
          <div class="prompt-suite-ctrl">
            <span class="prompt-suite-lbl">工作区主动行动力提示</span>
            <label class="switch"><input type="checkbox" id="cfgProactiveWorkspaceTools" checked aria-label="工作区工具主动行动力提示" /><span class="slider"></span></label>
          </div>
          <div class="prompt-suite-ctrl">
            <span class="prompt-suite-lbl">任务流工具防漂移</span>
            <select id="cfgTaskLaneToolSpecEvery" style="width:196px;min-width:170px;" aria-label="任务流长对话工具防漂移周期">
              <option value="6">每 6 轮重发（默认 · 推荐）</option>
              <option value="4">每 4 轮重发（高频工具场景）</option>
              <option value="10">每 10 轮重发（更省输入）</option>
              <option value="0">关闭定期重发（仅漂移时补发）</option>
            </select>
          </div>
        </div>
        <div class="prompt-insp-toolbar">
          <div class="prompt-insp-pills" id="promptInspectorFilters">
            <button type="button" class="btn-xs btn-solid" data-pinsp-cat="all">全部</button>
            <button type="button" class="btn-xs" data-pinsp-cat="editable">可自定义</button>
            <button type="button" class="btn-xs" data-pinsp-cat="protocol">协议内置（只读）</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mono" id="promptInspectorCount" style="font-size:11.5px;color:var(--fg-muted);">—</span>
            <button type="button" class="btn-xs" id="copyAllPromptsForAiBtn" title="复制全部提示词 Markdown 摘要，方便粘贴给 AI 辅助评估或改写">一键复制全部（发给 AI）</button>
          </div>
        </div>
        <div class="prompt-insp-list" id="promptInspectorList"></div>
      </div>
      <div class="modal-foot">
        <button type="button" id="promptInspectorDoneBtn">关闭</button>
      </div>
    </div>
  </div>

  <!-- Prompt Template Editor Modal -->
  <div class="modal-mask" id="promptEditorModal" role="dialog" aria-modal="true" aria-labelledby="promptEditorTitle" style="z-index:75;">
    <div class="modal-card" style="max-width: 580px;">
      <div class="panel-hdr">
        <h2 id="promptEditorTitle">编辑提示词模板</h2>
        <button class="btn-xs btn-ghost" id="promptEditorCloseBtn" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body" style="gap:10px;">
        <p id="promptEditorDesc" style="font-size:12.5px;color:var(--fg-muted);line-height:1.5;margin:0;"></p>
        <div class="prompt-update-banner" id="promptUpdateBanner" style="display:none;">
          <div class="prompt-update-top">
            <span class="prompt-update-msg" id="promptUpdateMsg">官方内置默认模板已在新版本优化，您的自定义版本已保留未覆盖。</span>
            <div class="prompt-update-actions">
              <button type="button" class="btn-xs" id="promptToggleDefaultDiffBtn">对比新版默认</button>
              <button type="button" class="btn-xs btn-ghost" id="promptAckUpdateBtn">知道了（保留我的）</button>
            </div>
          </div>
          <div class="prompt-default-diff" id="promptDefaultDiffBox" style="display:none;">
            <div class="prompt-default-diff-lbl">当前版本官方内置默认模板（只读参考）</div>
            <pre class="prompt-default-diff-pre mono" id="promptDefaultDiffPre"></pre>
          </div>
        </div>
        <textarea id="promptEditorTextarea" rows="6" class="mono" style="width:100%;resize:vertical;line-height:1.5;font-size:12px;"></textarea>
      </div>
      <div class="modal-foot" style="justify-content:space-between;">
        <button type="button" id="promptEditorResetBtn">恢复默认</button>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" id="promptEditorCancelBtn">取消</button>
          <button type="button" id="promptEditorSaveAndSyncBtn" style="display:none;">保存并同步存量</button>
          <button type="button" class="btn-solid" id="promptEditorSaveBtn">保存并生效</button>
        </div>
      </div>
    </div>
  </div>

  <!-- Unified System-Themed Input Modal (replaces native window.prompt) -->
  <div class="modal-mask" id="uiPromptModal" role="dialog" aria-modal="true" style="z-index:80;">
    <div class="modal-card" style="max-width: 440px;">
      <div class="panel-hdr">
        <h2 id="uiPromptTitle">输入</h2>
        <button class="btn-xs btn-ghost" id="uiPromptCloseBtn" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body" style="gap:8px;">
        <div id="uiPromptDesc" style="font-size:12.5px;color:var(--fg-muted);line-height:1.5;"></div>
        <input id="uiPromptInput" type="text" class="mono" style="width:100%;" />
      </div>
      <div class="modal-foot">
        <button type="button" id="uiPromptCancelBtn">取消</button>
        <button type="button" class="btn-solid" id="uiPromptOkBtn">确定</button>
      </div>
    </div>
  </div>

  <!-- Unified System-Themed Confirm Modal (replaces native window.confirm) -->
  <div class="modal-mask" id="uiConfirmModal" role="dialog" aria-modal="true" style="z-index:80;">
    <div class="modal-card" style="max-width: 420px;">
      <div class="panel-hdr">
        <h2 id="uiConfirmTitle">确认操作</h2>
        <button class="btn-xs btn-ghost" id="uiConfirmCloseBtn" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body">
        <div id="uiConfirmDesc" style="font-size:13px;color:var(--fg);line-height:1.6;"></div>
      </div>
      <div class="modal-foot">
        <button type="button" id="uiConfirmCancelBtn">取消</button>
        <button type="button" class="btn-solid" id="uiConfirmOkBtn">确认</button>
      </div>
    </div>
  </div>

  <!-- Top-right Floating Toast Container -->
  <div class="toast-stack" id="toastStack" aria-live="polite"></div>

  <!-- Create / Edit Client Gateway Sub-Key Modal -->
  <div class="modal-mask" id="clientKeyModal" role="dialog" aria-modal="true" aria-labelledby="ckModalTitle" data-click-self="closeCkModal">
    <div class="modal-card" style="max-width: 640px;">
      <div class="panel-hdr" style="flex-shrink:0;">
        <h2 id="ckModalTitle">创建网关子密钥</h2>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeCkModal">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="ck-preset-bar">
          <div>
            <div style="font-size:12px;font-weight:600;color:var(--fg);">一键场景模板</div>
            <div style="font-size:11px;color:var(--fg-muted);">按用途自动填入推荐并发与有效期</div>
          </div>
          <div class="ck-preset-btns">
            <button type="button" class="ck-preset-btn" data-click="applyCkPreset" data-arg="personal">自用不限</button>
            <button type="button" class="ck-preset-btn recommended" data-click="applyCkPreset" data-arg="public">公益分享 (推荐)</button>
            <button type="button" class="ck-preset-btn" data-click="applyCkPreset" data-arg="team">小团队共享</button>
          </div>
        </div>

        <div class="ck-grid-2">
          <div>
            <label class="field-lbl" for="ckNameInput">密钥名称备注</label>
            <input id="ckNameInput" type="text" style="width:100%;" placeholder="例如：公益体验站 / 前端组专用 Key" />
          </div>
          <div id="ckTokenFieldWrap">
            <label class="field-lbl" for="ckTokenInput">自定义 Token（留空自动生成）</label>
            <input id="ckTokenInput" type="text" class="mono" style="width:100%;" placeholder="留空自动生成 sk-aq-... 高强度密钥" />
          </div>
        </div>

        <div class="ck-section">
          <div class="ck-section-hdr">
            <span class="ck-section-title">并发保护与有效期</span>
            <span class="ck-section-sub">留空或 0 表示不限制</span>
          </div>
          <div class="ck-grid-2">
            <div>
              <label class="field-lbl" for="ckPerIpConcInput">单 IP 最大并发 <span class="help-tip" title="本机反代默认识别客户端真实 IP；若部署在 Docker 桥接、跨机反代或 Cloudflare CDN 后，请在 .env 配置 TRUST_PROXY=all（CF-Connecting-IP 仅信任 Cloudflare 网段）">?</span></label>
              <input id="ckPerIpConcInput" type="number" min="0" step="1" class="mono" style="width:100%;" placeholder="不限（公益站建议 2）" />
              <div class="preset-pills">
                <button type="button" class="btn-xs" data-click="setCkPerIpConc" data-arg="">不限</button>
                <button type="button" class="btn-xs" data-click="setCkPerIpConc" data-arg="1">1 并发</button>
                <button type="button" class="btn-xs" data-click="setCkPerIpConc" data-arg="2">2 并发</button>
                <button type="button" class="btn-xs" data-click="setCkPerIpConc" data-arg="4">4 并发</button>
              </div>
              <div class="ck-hint">防单人多开窗口占满全池，自动放行模型列表与计数接口。</div>
            </div>
            <div>
              <label class="field-lbl" for="ckMaxConcInput">整 Key 总并发上限</label>
              <input id="ckMaxConcInput" type="number" min="0" step="1" class="mono" style="width:100%;" placeholder="不限总并发" />
              <div class="preset-pills">
                <button type="button" class="btn-xs" data-click="setCkMaxConc" data-arg="">不限</button>
                <button type="button" class="btn-xs" data-click="setCkMaxConc" data-arg="12">12</button>
                <button type="button" class="btn-xs" data-click="setCkMaxConc" data-arg="24">24</button>
                <button type="button" class="btn-xs" data-click="setCkMaxConc" data-arg="48">48</button>
              </div>
              <div class="ck-hint">给分享 Key 设总并发封顶，为你的自用 Key 留出专属通道。</div>
            </div>
          </div>
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
            <label class="field-lbl" for="ckExpiresInput">到期失效时间（留空 = 永不过期）</label>
            <div class="ck-exp-row">
              <input id="ckExpiresInput" type="datetime-local" class="mono" />
              <div class="preset-pills">
                <button type="button" class="btn-xs" data-click="setCkExpDays" data-arg="0">永不</button>
                <button type="button" class="btn-xs" data-click="setCkExpDays" data-arg="1">+1天</button>
                <button type="button" class="btn-xs" data-click="setCkExpDays" data-arg="7">+7天</button>
                <button type="button" class="btn-xs" data-click="setCkExpDays" data-arg="30">+30天</button>
              </div>
            </div>
          </div>
          <div id="ckLegacyMaxReqRow" style="display:none;margin-top:10px;padding:8px 10px;border-radius:6px;border:1px dashed var(--border);background:var(--panel);font-size:11.5px;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span id="ckLegacyMaxReqText" style="color:var(--fg-muted);"></span>
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:500;color:var(--fg);margin:0;">
              <input id="ckClearLegacyMaxReq" type="checkbox" />
              <span>保存时解除旧版次数限制</span>
            </label>
          </div>
        </div>

        <div class="ck-grid-2">
          <div>
            <label class="field-lbl" for="ckGroupSelect">绑定账号分组（留空 = 全局凭证池）</label>
            <select id="ckGroupSelect" style="width:100%;">
              <option value="">全局凭证池（不限制分组）</option>
            </select>
            <div id="ckGroupWarnBox" style="display:none;margin-top:6px;"></div>
            <div class="ck-hint">严格隔离：仅调度组内账号，绝不跨组或回退全局池。</div>
          </div>

          <div>
            <label class="field-lbl" for="ckScopeSelect">模型访问权限策略</label>
            <select id="ckScopeSelect" style="width:100%;">
              <option value="all">允许全部已启用模型（不限）</option>
              <option value="custom">仅限下方勾选模型（白名单）</option>
            </select>
          </div>
        </div>

        <div id="ckModelsPickerWrap" style="display:none;border:1px solid var(--border);border-radius:8px;overflow:hidden;">
          <div style="padding:9px 12px;background:var(--subtle);border-bottom:1px solid var(--border);display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <input id="ckModelSearch" type="text" placeholder="搜索模型 ID 或名称..." style="flex:1;min-width:140px;padding:5px 9px;font-size:12px;" />
            <span class="mono" style="font-size:11.5px;color:var(--fg-muted);margin:0 4px;" id="ckPickedCountLabel">已选 0 项</span>
            <button type="button" class="btn-xs" id="ckPickAllBtn">全选</button>
            <button type="button" class="btn-xs" id="ckPickNoneBtn">清空</button>
          </div>
          <div id="ckModelsChecklist" class="ck-grid"></div>
        </div>
      </div>
      <div class="modal-foot">
        <button data-click="closeCkModal">取消</button>
        <button class="btn-solid" id="saveCkModalBtn">保存网关密钥配置</button>
      </div>
    </div>
  </div>

  <!-- Account Groups Manager Modal -->
  <div class="modal-mask" id="groupsModal" role="dialog" aria-modal="true" aria-labelledby="groupsModalTitle" data-click-self="closeGroupsModal">
    <div class="modal-card" style="max-width: 560px;">
      <div class="panel-hdr" style="flex-shrink:0;">
        <h2 id="groupsModalTitle">账号分组管理 (Account Groups)</h2>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeGroupsModal">✕</button>
      </div>
      <div class="modal-body">
        <div style="font-size:12px;color:var(--fg-muted);line-height:1.5;">
          将上游账号归入不同分组，并在「网关子密钥」中绑定对应分组，即可在单实例内实现严格分组隔离（绝不跨组回退）。
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="newGroupNameInput" type="text" style="flex:1;" maxlength="48" placeholder="输入新分组名称，例如：研发一组 / team-a / vip" />
          <button type="button" class="btn-solid" id="createGroupSubmitBtn">+ 创建分组</button>
        </div>
        <div id="groupsModalList" style="display:flex;flex-direction:column;gap:8px;max-height:320px;overflow:auto;"></div>
      </div>
      <div class="modal-foot">
        <button data-click="closeGroupsModal">关闭</button>
      </div>
    </div>
  </div>

  <!-- Assign Account Group Dropdown Modal (Single & Batch) -->
  <div class="modal-mask" id="assignGroupModal" role="dialog" aria-modal="true" aria-labelledby="assignGroupModalTitle" data-click-self="closeAssignGroupModal">
    <div class="modal-card" style="max-width: 440px;">
      <div class="panel-hdr" style="flex-shrink:0;">
        <h2 id="assignGroupModalTitle">设置账号分组</h2>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeAssignGroupModal">✕</button>
      </div>
      <div class="modal-body" style="gap:12px;">
        <div id="assignGroupModalDesc" style="font-size:12px;color:var(--fg-muted);line-height:1.5;">
          选择目标分组、移回全局池，或直接新建分组并分配。
        </div>
        <div class="field">
          <label for="assignGroupSelect">目标分组</label>
          <select id="assignGroupSelect" style="width:100%;"></select>
        </div>
        <div class="field" id="assignGroupNewWrap" style="display:none;">
          <label for="assignGroupNewInput">新分组名称</label>
          <input id="assignGroupNewInput" type="text" maxlength="48" placeholder="例如：team-a / vip / 研发一组" />
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" data-click="closeAssignGroupModal">取消</button>
        <button type="button" class="btn-solid" id="assignGroupConfirmBtn">确认分组</button>
      </div>
    </div>
  </div>

  <!-- Batch Set / Clear Proxy Modal -->
  <div class="modal-mask" id="batchProxyModal" role="dialog" aria-modal="true" aria-labelledby="batchProxyModalTitle" data-click-self="closeBatchProxyModal">
    <div class="modal-card" style="max-width: 500px;">
      <div class="panel-hdr" style="flex-shrink:0;">
        <h2 id="batchProxyModalTitle">批量设置代理</h2>
        <button class="btn-xs btn-ghost" aria-label="关闭弹窗" data-click="closeBatchProxyModal">✕</button>
      </div>
      <div class="modal-body" style="gap:10px;">
        <div id="batchProxyModalDesc" style="font-size:12px;color:var(--fg-muted);line-height:1.55;">
          输入 1 行代理统一应用到所选账号；输入多行代理（每行一个，可写 <code>direct</code> 或 <code>直连</code> 混排）自动轮询均匀分配；留空或点左下角按钮一键清空改为直连。
        </div>
        <div class="field">
          <label for="batchProxyTextarea">代理地址列表（每行一个）</label>
          <textarea id="batchProxyTextarea" rows="4" class="mono" style="width:100%;resize:vertical;line-height:1.5;font-size:12px;" placeholder="http://127.0.0.1:10819&#10;http://127.0.0.1:10829&#10;direct"></textarea>
          <div id="batchProxyPreview" style="font-size:11.5px;color:var(--fg-muted);min-height:17px;"></div>
        </div>
      </div>
      <div class="modal-foot" style="justify-content:space-between;">
        <button type="button" id="batchProxyClearAllBtn">一键清空为直连</button>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" data-click="closeBatchProxyModal">取消</button>
          <button type="button" class="btn-solid" id="batchProxyConfirmBtn">确认应用</button>
        </div>
      </div>
    </div>
  </div>

  <div id="cSelMenu" class="c-sel-menu" role="listbox"></div>
  <div id="ovTip" class="ov-tip" aria-hidden="true"></div>`;
