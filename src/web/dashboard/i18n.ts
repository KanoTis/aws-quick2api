/**
 * Dashboard client state preamble, ZH/EN static dictionary, custom styled selects,
 * and DOM internationalization helpers (`tr`, `applyDomI18n`, `applyLang`).
 */
export function renderDashboardI18nScript(serializedDashPath: string): string {
  return `    const DASH_PATH = ${serializedDashPath};
    const cleanPathname = location.pathname.replace(/\\/+$/, "");
    const basePath = cleanPathname.endsWith(DASH_PATH)
      ? cleanPathname.slice(0, cleanPathname.length - DASH_PATH.length)
      : cleanPathname.replace(/\\/(dashboard|status)$/, "");
    const THEME_KEY = "cgw_ui_theme";
    const LANG_KEY = "cgw_ui_lang";
    let currentLang = localStorage.getItem(LANG_KEY) || ((navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en");
    let lastConsoleData = null;
    let lastOverviewData = null;
    let sessionBearer = sessionStorage.getItem("cgw_session_bearer") || "";
    let activeTab = "overview";
    let poolSlotsCache = [];
    let accountGroupsCache = [];
    let logsCache = [];
    let liveLogsPoll = true;
    let openTraceId = null;
    let openTraceDetail = null;

    let modelsCatalogCache = [];
    const selectedModelIds = new Set();
    let clientKeysCache = [];
    let editingCkId = null;
    const ckPickedModels = new Set();
    let cachedVersionInfo = null;

    const $ = (id) => document.getElementById(id);

    const EN_STATIC = {
      "全量模型权限总表": "Full Model Access Matrix",
      "一键切换模型启用状态，或使用批量操作进行白名单管控": "Toggle individual model availability or batch-manage allowlists",
      "当前内存中会话哈希与上游账号绑定映射": "Live in-memory mapping between conversation hashes and upstream accounts",
      "暂无活跃的粘性会话（请求发起后会自动在此建立绑定）": "No active sticky sessions (bindings are established automatically upon request)",
      "展示会话指纹与上游账号的实时绑定关系": "Live mapping between conversation hashes and upstream account slots",
      "多账号调度、亲和性与熔断策略": "Routing, Sticky Affinity & Circuit Breakers",
      "所有配置修改后立即热生效并自动持久化保存，无需手动点击保存或重启服务": "Every setting takes effect immediately and saves automatically — no manual save or restart needed",
      "✓ 已自动保存": "✓ Auto-saved",
      "保存路由配置": "Save Routing",
      "在思考过程顶部显示实际模型": "Show Actual Model in Thinking Header",
      "搜邮箱 / 备注 / 分组 / 代理...": "Search email / note / group / proxy...",
      "搜名称 / Token / 分组...": "Search name / token / group...",
      "正常可用": "Active",
      "已过期": "Expired",
      "已停用": "Disabled",
      "次数耗尽": "Quota Exhausted",
      "默认顺序": "Default Order",
      "最近调用优先": "Most Recently Used",
      "Token 用量最多": "Highest Token Usage",
      "调用次数最多": "Most Requests",
      "清理过期密钥": "Purge Expired",
      "一键批量删除所有已过期的网关子密钥": "Batch delete all expired gateway sub-keys",
      "共 0 把密钥": "0 keys",
      "按 IP": "By IP",
      "展开": "Expand",
      "收起": "Collapse",
      "查看版本信息与更新": "View version info & updates",
      "网关进程资源占用与运行时长": "Gateway process resource usage & uptime",
      "运行中": "Online",
      "内存": "Memory",
      "搜模型 / IP / 错误 / #会话 / 客户端...": "Search model / IP / error / #session / client...",
      "搜模型 / IP / 错误 / #会话...": "Search model / IP / error / #session...",
      "全局凭证池": "Global Pool",
      "管理员直测（不计入子密钥限流与白名单）": "Admin direct test (bypasses sub-key limits & allowlists)",
      "今日用量": "Today",
      "点击展开查看当前内存中固定复用账号的活跃对话明细": "Click to inspect active in-memory sticky session bindings",
      "绑定账号": "Bound Account",
      "命中次数": "Hits",
      "剩余 TTL": "TTL Left",
      "上一条请求 (↑)": "Previous trace (↑)",
      "下一条请求 (↓)": "Next trace (↓)",
      "复制诊断": "Copy Diag",
      "复制结构化诊断信息": "Copy structured diagnostics",
      "命令面板": "Command Palette",
      "搜索页面、账号、子密钥、日志或操作...": "Search views, accounts, sub-keys, logs, or actions...",
      "↑↓ 导航 · Enter 执行 · Esc 关闭": "↑↓ Navigate · Enter Run · Esc Close",
      "输入新分组名称，例如：研发一组 / team-a / vip": "Enter new group name, e.g. team-a / vip",
      "默认开启（推荐）。开启深度思考时，会在思考内容第一行标出实际命中的底层模型和思考档位，方便核对有没有走错模型；普通不思考的对话不会额外插字。": "On by default (recommended). When thinking is enabled, shows the actual upstream model and effort on line 1 of the thinking block without touching plain non-thinking replies.",
      "仅思考时显示（默认 · 推荐）": "Thinking Only (Recommended)",
      "每次对话都显示（强制全显）": "Show Every Turn (Always)",
      "不显示（仅后台日志记录）": "Off (Logs Only)",
      "分组管理": "Manage Groups",
      "更多": "More",
      "数据与分组": "Data & Groups",
      "云端维护": "Cloud Maintenance",
      "导入凭证": "Import",
      "导入凭证 (JSON)": "Import Credentials (JSON)",
      "JSON 导入": "JSON Import",
      "JSON 凭证导入（单条 / 批量）": "JSON Credential Import (Single / Batch)",
      "支持拖拽 · 自动覆写去重": "Drag & Drop · Smart Overwrite",
      "拖入或点击上传 JSON 文件（支持多选）": "Drop or click to upload JSON file(s)",
      "支持单条对象、备份数组或裸 OAuth JSON，自动还原备注、分组与独立代理": "Supports single object, backup array, or raw OAuth JSON — preserves labels, groups & proxies",
      "导出凭证 (JSON)": "Export Credentials (JSON)",
      "重测异常凭证": "Recheck Abnormal",
      "清理云端会话": "Clear Cloud Sessions",
      "清理冻结凭证": "Purge Suspended",
      "停止": "Stop",
      "停止后续未发出的批次（已完成批次的结果会保留）": "Stop remaining queued batches (completed results are kept)",
      "取消选择": "Clear Selection",
      "分配分组": "Assign Group",
      "设置代理": "Set Proxy",
      "同步智能体": "Sync Agents",
      "重测": "Recheck",
      "导出": "Export",
      "停用": "Disable",
      "删除": "Delete",
      "令牌失效": "Token Revoked",
      "风控冻结": "Suspended",
      "全部分组": "All Groups",
      "未分组": "Ungrouped",
      "未分组（全局凭证池）": "Ungrouped (Global Pool)",
      "归属账号分组（可选）": "Account Group (optional)",
      "批量分组": "Set Group",
      "批量设置代理": "Set Proxy (Batch)",
      "一键清空为直连": "Clear to Direct",
      "确认应用": "Apply Proxy",
      "代理地址列表（每行一个）": "Proxy URLs (one per line)",
      "账号分组管理 (Account Groups)": "Account Groups",
      "+ 创建分组": "+ Create Group",
      "将上游账号归入不同分组，并在「网关子密钥」中绑定对应分组，即可在单实例内实现严格分组隔离（绝不跨组回退）。": "Assign accounts into groups and bind sub-keys to a group for strict single-instance pool isolation (never falls back to global pool).",
      "绑定账号分组（留空 = 全局凭证池）": "Bound Account Group (Blank = Global Pool)",
      "全局凭证池（不限制分组）": "Global Pool (Unrestricted)",
      "严格分组隔离：仅调度组内账号，组内全不可用时直接返回 503/429，绝不跨组或回退全局池。": "Strict pool isolation: schedules only accounts in this group; returns 503/429 when unavailable and never falls back to global pool.",
      "客户端系统提示词兼容模式": "Client System Prompt Compatibility",
      "默认档保持最小改动（纯聊天 100% 原样透传，带工具仅剔除第三方 CLI/IDE 品牌身份撞车句）；重型 IDE、公益站或 quick-smart 推荐切换为「白名单瘦身」（完整保留目录、项目规则、自定义 Skills 与全部工具）。": "Default keeps minimal changes (100% verbatim on plain chat; only removes conflicting 3rd-party CLI/IDE identity lines on tool turns). Heavy IDEs, shared hubs, or quick-smart are recommended to use Whitelist Diet (keeps cwd, project rules, custom skills, and all tools).",
      "标准兼容（默认 · 最小改动）": "Standard Compat (Default)",
      "标准兼容（最小改动 · 原样透传）": "Standard Compat (Verbatim)",
      "白名单瘦身（重型 IDE / smart 推荐）": "Whitelist Diet (IDE / smart)",
      "白名单瘦身（默认 · IDE 推荐）": "Whitelist Diet (Default)",
      "自动精简 Claude Code / Cursor 等 IDE 冗余外壳，保留项目规则与工具，减少拒答（推荐）。": "Distills heavy IDE shells (Claude Code / Cursor / Codex) while keeping project rules & tools (recommended).",
      "纯净模式（抗误拦最强 · 仅保留工具）": "Minimal Strip (Tools Only)",
      "同步 Agent": "Sync Cloud Agents",
      "同步云端智能体": "Sync Cloud Agents",
      "智能体名称": "Agent Name",
      "智能体描述": "Agent Description",
      "同步方式": "Sync Mode",
      "优先原地升级同名 / 旧版 Bridge（推荐 · 无则新增，不产生重复副本）": "Upgrade Matching Name / Legacy Bridge In-Place (Recommended · creates if missing, avoids duplicates)",
      "强制新增云端智能体（不覆盖已有个人智能体）": "Force Create New Cloud Agent (never overwrites existing agents)",
      "创建 / 更新后自动设为账号默认智能体": "Set as account default agent automatically",
      "立即更新账号绑定的 Agent ID 并刷新该账号热会话连接，下一轮对话直接生效": "Immediately binds the new Agent ID and refreshes warm sessions for the next turn",
      "高级：查看 / 微调智能体系统指令（默认套用全局推荐模板）": "Advanced: View / customize agent instructions (uses global template by default)",
      "恢复内置推荐模板": "Reset Built-in Template",
      "开始同步并发布": "Sync & Publish",

      "输入管理员访问密码以解锁多账号调度、模型权限、实时日志与额度中心。": "Enter the admin password to unlock account pool routing, model access, live logs, and quota telemetry.",
      "管理员密码": "Admin password",
      "验证并进入控制台": "Sign In to Console",
      "本地私有部署 · 仅保存凭据与统计元数据，不留存任何对话内容": "Self-hosted gateway · stores credentials & metadata only, never chat content",
      "显示/隐藏密码": "Show / hide password",
      "切换主题": "Toggle theme",
      "切换语言": "Switch language",
      "总览监控": "Overview",
      "实时请求日志": "Request Logs",
      "凭证与额度池": "Credentials",
      "网关子密钥管理": "Client Sub-Keys",
      "模型权限管理": "Model Access",
      "路由与亲和策略": "Routing & Affinity",
      "在线测试与接入": "Playground & Setup",
      "改密": "Password",
      "退出": "Sign Out",
      "同步最新额度": "Sync Quotas",
      "刷新已启用": "Sync Enabled",
      "仅刷新已启用账号": "Sync Enabled Only",
      "刷新全部账号（含停用）": "Sync All (incl. Disabled)",
      "重置筛选": "Reset",
      "+ 添加凭证": "+ Add Key",
      "关闭": "Close",
      "今天": "Today",
      "近 7 天": "Last 7 Days",
      "近 30 天": "Last 30 Days",
      "统计仅记录模型、子密钥、客户端 IP、账号与 token 数，不保存任何对话内容": "Metadata only (model, sub-key, client IP, account, token counts). Conversation content is never stored.",
      "请求数": "Requests",
      "错误 0": "Errors 0",
      "成功率 —": "Success Rate —",
      "Token 总量": "Total Tokens",
      "入 0 · 缓 0 · 出 0": "In 0 · Cache 0 · Out 0",
      "缓存命中率": "Cache Hit Rate",
      "缓存读取占输入侧比例": "Cached reads as share of input",
      "可用账号": "Active Accounts",
      "并发 0 · 异常熔断 0": "In-flight 0 · Tripped 0",
      "热连接加速": "Warm & Standby Pool",
      "待命 0": "Ready 0",
      "待命连接 0 · 复用会话 0": "Standby 0 · Warm 0",
      "模型分布（按 Token）": "Model Breakdown (by Tokens)",
      "Token 趋势": "Token Trend",
      "上游异常观测": "Upstream Anomaly Telemetry",
      "零明文聚合统计近 1h / 24h 协议拦截、自愈重试、空响应与粘性逃生，用于快速定位上游变化": "Zero-PII 1h / 24h counters for path guard blocks, hijack retries, empty turns, and sticky evictions",
      "近 1h 0 · 24h 0": "1h 0 · 24h 0",
      "2 步快速开始使用": "Quick Start in 2 Steps",
      "查看调用密钥 →": "View API Keys →",
      "请求模型": "Requested",
      "实际路由": "Routed",
      "按模型": "Models",
      "按账号": "Accounts",
      "按子密钥": "Sub-Keys",
      "查看全部日志 →": "All Logs →",
      "管理凭证 →": "Manage Keys →",
      "凭证池实时额度速览": "Credential Pool Quota Snapshot",
      "AWS Quick 凭证管理": "AWS Quick Credentials",
      "添加 AWS Quick 账号凭证": "Add AWS Quick Credentials",
      "点击任意账号行可直接跳转查看该账号的专属实时请求日志": "Click any account row to filter live request logs for that account",
      "状态": "Status",
      "运行与调度": "Status & Dispatch",
      "最近请求": "Recent Requests",
      "仅元数据，默认展示最近 10 条（不保存任何对话内容）": "Metadata only · latest 10 requests (no conversation text stored)",
      "仅元数据，默认展示最近 10 条（点击任意行查看复用诊断）": "Metadata only · latest 10 requests (click a row for trace diagnostics)",
      "全部 IP": "All IPs",
      "全部子密钥": "All Sub-Keys",
      "全部客户端": "All Clients",
      "时间": "Time",
      "模型 / 实际路由": "Model / Routed",
      "子密钥": "Sub-Key",
      "客户端 / IP": "Client / IP",
      "首包 / 总耗时": "TTFT / Total",
      "首包 / 耗时": "TTFT / Total",
      "耗时": "Latency",
      "输入 / 缓存 / 输出": "In / Cache / Out",
      "入 / 缓 / 出": "In / Cache / Out",
      "Token 用量": "Tokens",
      "实时请求日志（仅元数据，点击任意行查看复用诊断）": "Live Request Logs (metadata only; click a row for trace diagnostics)",
      "仅元数据（不保存对话内容），点击任意行查看会话复用与耗时诊断": "Metadata only (no chat content stored); click any row for session reuse & latency diagnostics",
      "网关不保存对话内容，仅记录模型、账号、耗时、Token 与单向指纹": "Metadata only: records model, account, latency, tokens, and one-way hashes (never chat content)",
      "全部执行账号": "All Accounts",
      "全部请求类型": "All Types",
      "生成中": "Running",
      "含工具调用": "With Tools",
      "含思考链": "With Thinking",
      "自愈 / 切号重试": "Recovered / Failover",
      "路径拦截 (403)": "Path Blocked (403)",
      "异常报错": "Errors",
      "客户端断连 (499)": "Client Aborted (499)",
      "搜模型 / 客户端 / UA...": "Search model / client / UA...",
      "搜模型 / #会话 / 客户端 / UA...": "Search model / #session / client / UA...",
      "实时 3s": "Live 3s",
      "已暂停": "Paused",
      "实时刷新(3s): 开": "Live Poll (3s): ON",
      "刷新": "Refresh",
      "清空": "Clear",
      "全部": "All",
      "保存并生效": "Save & Apply",
      "模型 / 协议": "Model / Protocol",
      "执行账号 / 模式": "Account / Mode",
      "执行账号": "Account",
      "输出与上下文": "Output & Context",
      "上下文与特征": "Context & Signals",
      "启用": "Enabled",
      "禁用": "Disable",
      "设为白名单": "Set Whitelist",
      "全部启用": "Enable All",
      "刷新目录": "Refresh Catalog",
      "直接复制以下配置发给同事或填入任意 AI 客户端（Claude Code / Cherry Studio / Cline / NextChat）": "Copy and share this snippet or paste directly into any AI client (Claude Code / Cherry Studio / Cline / NextChat)",
      "OpenAI 兼容协议接入示例（含真实地址与当前选中子密钥）": "OpenAI-compatible integration snippet (with live Base URL and selected sub-key)",
      "Anthropic Claude 原生协议接入示例（Claude Code CLI / @ai-sdk/anthropic）": "Anthropic Messages native integration snippet (Claude Code CLI / @ai-sdk/anthropic)",
      "对外开放模型管理": "Model Access Control",
      "模型 ID": "Model ID",
      "密钥 Token": "API Token",
      "操作": "Actions",
      "网关对外调用密钥管理 (Client Gateway Sub-Keys)": "Client Gateway Sub-Keys",
      "支持创建多把网关子密钥分发给不同客户端或同事，每把密钥可独立勾选允许访问的模型白名单并统计用量": "Issue client sub-keys with independent model allowlists, request/concurrency caps, and expiration",
      "+ 创建网关子密钥": "+ Create Sub-Key",
      "密钥名称": "Name",
      "Token (点击安全复制)": "Token (Click to Copy)",
      "可访问模型范围": "Allowed Models",
      "次数限制 / 有效期": "Quota / Expiry",
      "累计 Token / 最近调用": "Tokens / Last Used",
      "对外开放模型列表与启停管理 (Model Access Control)": "Model Access Control",
      "刷新上游模型目录": "Refresh Catalog",
      "搜索模型 ID 或名称...": "Search model ID or name...",
      "已勾选 0 项": "0 selected",
      "批量启用勾选": "Enable Selected",
      "批量禁用勾选": "Disable Selected",
      "仅启用勾选项(白名单)": "Whitelist Selected",
      "仅保留当前勾选的模型启用，其余全部禁用": "Keep only selected models enabled and disable all others",
      "全部恢复启用": "Enable All",
      "全选当前筛选列表": "Select all filtered items",
      "对外状态": "Enabled",
      "模型 ID (Model ID)": "Model ID",
      "显示名称": "Display Name",
      "支持调节参数": "Supported Params",
      "点击左侧菜单自动加载实时模型目录...": "Loading live model catalog...",
      "账号分配与防误拦策略": "Account Routing & Safety Policies",
      "保存配置": "Save Settings",
      "多账号分配方式": "Account Distribution",
      "决定每次对话交给哪个账号处理。推荐「智能按余量分配」，自动挑额度最充足、当前最空闲的健康账号。": "Controls which account handles each request. Smart Quota-Aware (recommended) picks the healthiest account with the most headroom and lowest concurrency.",
      "智能按余量分配（推荐 · 最空闲）": "Smart Quota-Aware (Recommended)",
      "按空闲优先（谁最闲给谁）": "Least Busy First",
      "依次轮流使用（均匀轮询）": "Round-Robin",
      "同一对话固定用同一账号": "Pin Conversation to Same Account",
      "开启后，同一个聊天窗口在有效期内会一直用同一个账号续聊（响应更快、上下文不断层）；原账号没额度或限流时会自动换到其他健康账号。": "Keeps the same chat window pinned to one healthy account within TTL for faster warm turns; fails over automatically on exhaustion or rate limits.",
      "保留时长(秒):": "TTL (s):",
      "账号失效或没额度时自动跳过": "Auto-Skip Exhausted or Expired Accounts",
      "某个账号额度用完或登录过期时，当前对话会无感切到其他健康账号继续回答，同时自动暂停故障账号（等额度重置后会自动恢复）。": "Seamlessly fails over mid-request to another healthy account when an account runs out of quota or expires, and pauses it until reset.",
      "无痕隐私模式（不留云端记录）": "Incognito Privacy Mode (No Cloud History)",
      "默认开启。聊天内容不会保存到 AWS Quick 云端历史记录，隐私更安全；如果关闭，对话会留在云端，之后可在「凭证与额度池」一键清空。": "On by default. Keeps chats out of AWS Quick cloud history; when disabled, chats stay in cloud history until cleared from Credentials.",
      "自动配置编程专用助手": "Auto-Configure Coding Assistant",
      "默认开启。首次使用新账号时自动创建并绑定轻量编程助手，让写代码和调用工具更稳定；点右侧可自定义默认提示词。": "On by default. Automatically creates and binds a lightweight coding assistant for new accounts to improve coding & tool-call reliability.",
      "当前固定绑定的活跃对话": "Active Pinned Conversations",
      "查看哪些对话窗口正在固定复用哪个账号，清空后会重新自由分配": "See which conversations are currently pinned to which account slots; clearing re-enables free routing",
      "清空绑定": "Clear Bindings",
      "对话标识 (Conversation Key)": "Conversation Key",
      "会话指纹": "Session Hash",
      "绑定账号": "Pinned Account",
      "复用次数": "Reuse Hits",
      "最近活跃": "Last Active",
      "剩余时间": "Remaining TTL",
      "发送测试": "Send Test",
      "点击「发送测试」查看实时返回结果与实际路由模型...": "Click Send Test to inspect live response and routed model...",
      "请求诊断（仅元数据）": "Trace Diagnostics (Metadata Only)",
      "刷新详情": "Refresh",
      "✕ 关闭": "✕ Close",
      "关闭诊断抽屉": "Close diagnostics drawer",
      "关闭弹窗": "Close modal",
      "网页授权（推荐 · 90天）": "Web OAuth (Recommended · 90d)",
      "Cookie 导入": "Cookie Import",
      "批量导入": "Batch JSON",
      "识别账号": "Identify Account",
      "同意授权": "Approve Access",
      "第 1 步 · 识别账号归属": "Step 1 · Identify Account Region",
      "先识别你的账号所在区域：复制下方链接到已登录 AWS Quick 的浏览器打开，页面跳转报错后，把地址栏 URL 粘贴回来。": "First identify your account region: copy the URL below, open it in a browser signed into AWS Quick, and paste back the redirected localhost URL.",
      "复制第 1 步链接（识别账号）": "Copy Step 1 URL (Identify Account)",
      "粘贴 localhost:18080/callback?... 地址（粘贴自动进第 2 步）": "Paste localhost:18080/callback?... URL",
      "下一步": "Next",
      "第 1 步已完成": "Step 1 completed",
      "← 返回上一步": "← Back to Step 1",
      "最后一步 · 获取 90 天授权": "Step 2 · Grant 90-Day Authorization",
      "复制授权链接（去点 Allow access）": "Copy Auth URL (Click Allow access)",
      "粘贴 127.0.0.1:18080/?code=... 地址（粘贴自动完成）": "Paste 127.0.0.1:18080/?code=... URL (auto-completes)",
      "先识别你的账号所在区域：复制下方链接到已登录 AWS Quick 的浏览器打开，页面跳转报错后，把地址栏 URL 粘贴回来。": "Step 1 — Detect your account region: open the link below in a browser signed in to AWS Quick, then paste the redirected URL back here.",
      "复制第 1 步链接（识别账号）": "Copy Step 1 URL (Detect Account)",
      "粘贴 localhost:18080/callback?... 地址（粘贴自动进第 2 步）": "Paste localhost:18080/callback?... URL (auto-advances to Step 2)",
      "下一步": "Next",
      "第 1 步已完成": "Step 1 completed",
      "← 返回上一步": "← Back",
      "最后一步 · 获取 90 天授权": "Final Step · Grant 90-Day Access",
      "账号已识别成功！复制下方": "Account detected! Copy the ",
      "专属授权链接": "authorization link",
      "到同一个浏览器打开并点「Allow access」，跳转报错后把地址栏粘回即完成绑定。": " into the same browser, click Allow access, and paste the redirected URL back here.",
      "复制授权链接（去点 Allow access）": "Copy Auth URL (Click Allow access)",
      "在已登录": "In a browser signed in to",
      "的浏览器按 F12 → 打开「网络 (Network)」→ 右键任意请求选「复制为 cURL」粘贴到下方（也支持直接粘贴": ", press F12 -> Network -> right-click any request -> Copy as cURL and paste below (or paste raw",
      "或": "or",
      "凭证）。": "credentials directly).",
      "JSON 凭证导入（单条 / 批量）": "JSON Credential Import (Single / Batch)",
      "支持拖拽 · 自动覆写去重": "Drag & Drop · Auto Dedupe",
      "拖入或点击上传 JSON 文件（支持多选）": "Drop or click to upload JSON file(s)",
      "支持单条对象、备份数组或裸 OAuth JSON，自动还原备注、分组与独立代理": "Supports single objects, backup arrays, or raw OAuth JSON; restores labels, groups & proxies",
      '或直接粘贴单个 JSON 对象或数组，例如 {"apiKey":"oauth:...","label":"主力 1号"} 或 [{"apiKey":"oauth:..."}]': 'Or paste a single JSON object or array, e.g. {"apiKey":"oauth:...","label":"Primary #1"}',
      "点击「发送测试」查看实时返回结果与实际路由模型...": "Click Send Test to inspect live response and routed model...",
      "开始同步并发布": "Sync & Publish",
      "完成授权": "Complete",
      "网页 Cookie / 凭证导入": "Web Cookie / Credential Import",
      "短期备用": "Short-term Fallback",
      "粘贴包含 Cookie 的请求（Copy as cURL）或已有凭证字符串...": "Paste Copy-as-cURL request with Cookie or existing oauth:/web: credential...",
      "JSON 备份批量恢复": "Batch Restore from JSON Backup",
      "保留备注与代理": "Preserves Labels & Proxies",
      "上传 JSON 备份文件": "Upload JSON backup file",
      "支持「导出 JSON」生成的备份，自动还原备注、独立代理与启停状态": "Supports files from Export JSON; restores labels, proxies, groups, and enabled states",
      "选择文件": "Choose File",
      "备注名称（可选，建议填邮箱或昵称方便区分）": "Label (optional, e.g. email or nickname)",
      "例如：user@gmail.com 或 主力 1号（留空自动编号）": "e.g. user@example.com or Primary #1 (auto-numbered if blank)",
      "更多选项（分组 / 独立代理 / 初始状态 / 企业工作区）": "More options (Group / Proxy / Status / Enterprise)",
      "账号类型": "Account Type",
      "个人版账号（默认，支持各类个人登录方式）": "Personal Account (Default)",
      "企业 SSO 工作区（自定义 Issuer URL / WS Host）": "Enterprise SSO Workspace (Custom Issuer URL / WS Host)",
      "企业 Issuer URL（含 ssoins-...）": "Enterprise Issuer URL (contains ssoins-...)",
      "企业 WS Host（如 qbs-cell....aws.dev）": "Enterprise WS Host (e.g. qbs-cell....aws.dev)",
      "独立出口代理（可选，支持 http/https/socks5 及 ip:port:user:pass）": "Per-Account Proxy (optional, http/https/socks5 or host:port:user:pass)",
      "如 socks5://user:pass@1.2.3.4:1080 或 1.2.3.4:8080:user:pass": "e.g. socks5://user:pass@1.2.3.4:1080 or 1.2.3.4:8080:user:pass",
      "专属自定义 Agent ID（可选，覆盖全局 chat_agent_id，留空跟随全局设置）": "Custom Agent ID (optional, overrides global chat_agent_id)",
      "如自定义 Quick Agent UUID / ARN（可选）": "Custom Quick Agent UUID / ARN (optional)",
      "初始状态": "Initial State",
      "立即启用": "Enabled",
      "停用备用": "Disabled (Standby)",
      "取消": "Cancel",
      "确认导入并同步额度": "Import & Sync Quotas",
      "创建网关子密钥": "Create Client Sub-Key",
      "一键场景模板": "Quick Presets",
      "按用途自动填入推荐并发与有效期": "Auto-fill recommended concurrency & expiration",
      "自用不限": "Personal",
      "公益分享 (推荐)": "Public Share (Recommended)",
      "小团队共享": "Team Share",
      "密钥名称备注": "Sub-Key Name",
      "例如：公益体验站 / 前端组专用 Key": "e.g. Public Trial / Frontend Team Key",
      "自定义 Token（留空自动生成）": "Custom Token (blank = auto-generate)",
      "留空自动生成 sk-aq-... 高强度密钥": "Leave blank to auto-generate sk-aq-... token",
      "并发保护与有效期": "Concurrency & Expiration",
      "留空或 0 表示不限制": "Blank or 0 = unlimited",
      "单 IP 最大并发": "Max Concurrent per IP",
      "不限（公益站建议 2）": "Unlimited (e.g. 2 for public)",
      "不限": "None",
      "1 并发": "1",
      "2 并发": "2",
      "4 并发": "4",
      "防单人多开窗口占满全池，自动放行模型列表与计数接口。": "Prevents one client from saturating the pool (/v1/models & count_tokens exempt).",
      "保存时解除旧版次数限制": "Clear legacy request-count cap on save",
      "整 Key 总并发上限": "Key-Wide Max Concurrency",
      "不限总并发": "Unlimited",
      "给分享 Key 设总并发封顶，为你的自用 Key 留出专属通道。": "Caps total concurrency of this key to keep headroom for your own key.",
      "到期失效时间（留空 = 永不过期）": "Expiration Time (blank = never)",
      "永不": "Never",
      "+1天": "+1d",
      "+7天": "+7d",
      "+30天": "+30d",
      "严格隔离：仅调度组内账号，绝不跨组或回退全局池。": "Strict isolation: schedules only accounts in this group, never falls back.",
      "模型访问权限策略": "Model Access Policy",
      "允许全部已启用模型（不限）": "All enabled models (unrestricted)",
      "仅限下方勾选模型（白名单）": "Checked models only (allowlist)",
      "已选 0 项": "0 picked",
      "全选": "Select All",
      "保存网关密钥配置": "Save Sub-Key",
      "版本信息与更新指南": "Version & Updates",
      "重新检查更新": "Check Updates",
      "支持网页 OAuth 授权（90天自动续期）、Cookie 导入、独立出口代理与云端会话一键清理": "Web OAuth (90-day auto-refresh), Cookie import, per-account proxy, and one-click cloud session cleanup",
      "全部状态": "All Statuses",
      "在线可用": "Healthy",
      "短时冷却": "Cooldown",
      "月度耗尽": "Monthly Exhausted",
      "令牌失效 · 可重登": "Token Revoked",
      "风控冻结 · 可删": "Suspended · Deletable",
      "手动停用": "Manual Disabled",
      "最新导入优先": "Newest First",
      "最早导入优先": "Oldest First",
      "剩余额度最多": "Most Quota Left",
      "调度次数最多": "Most Requests",
      "按套餐等级优先": "Plan Tier First",
      "常用路由与兼容策略": "Routing & Compatibility",
      "修改后立即热生效并自动保存，无需重启服务": "Changes apply live and auto-save without restarting.",
      "高级调度与助手配置": "Advanced Scheduling & Agent",
      "4 项": "4 items",
      "恢复默认": "Reset Defaults",
      "仅将本面板路由与策略恢复为出厂默认值": "Reset only this panel's routing & policy settings to factory defaults",
      "对应 .env 配置项": "Corresponding .env variable",
      "普通通道不保存云端历史；关闭后对话留存云端，可在「凭证与额度池」一键清空。": "Standard lane skips cloud history; when off, chats stay in cloud and can be cleared in Credentials.",
      "在思考块第一行标出实际命中的底层模型与思考档位，便于核对路由结果。": "Shows the actual routed model & effort on line 1 of the thinking block for easy verification.",
      "推荐「智能按余量分配」，自动挑选额度最充足且当前最空闲的健康账号。": "Quota-Aware (recommended) picks the healthiest account with the most headroom and lowest load.",
      "有效期内同会话复用同一账号续聊（热缓存更快）；原账号受限时自动切往其他健康账号。": "Pins the same conversation to one account within TTL for faster warm turns; auto-fails over on limits.",
      "遇到耗尽或登录过期的账号时无感切换并自动暂停，待额度重置后自动恢复。": "Fails over seamlessly on exhausted or expired accounts and pauses them until quota resets.",
      "首次使用新账号时自动创建并绑定轻量编程助手，提升代码与工具稳定性。": "Auto-creates and binds a lightweight coding assistant on first use for better coding & tool stability.",
      "修改管理员密码": "Change admin password",
      "退出登录": "Sign out",
      "预热待命连接用于首包零冷启动；复用会话可增量续聊大幅节省上下文重传": "Pre-warmed standby sockets eliminate cold starts; warm sessions reuse incremental context",
      "默认同步已启用账号与待恢复探测号的最新额度；勾选或筛选后仅同步目标范围": "Syncs latest quotas for enabled and recovering accounts by default; respects selection or active filters",
      "选择其他同步范围": "Choose sync scope",
      "直接复制以下配置发给同事或填入任意 AI 客户端（Claude Code / Cherry Studio / Cline / NextChat）": "Copy this config to share or paste into any AI client (Claude Code / Cherry Studio / Cline / NextChat)",
      "思考档位传法：① 模型名后缀如": "Reasoning effort: ① model suffix like",
      "；② 标准参数": "; ② standard param",
      "（网关自动映射）": " (auto-mapped by gateway)",
      "实验性任务流通道 (": "Experimental Task Lane (",
      "默认关闭。开启后通过 scheduled 任务流暴露": "Off by default. Exposes",
      "（默认关闭思考，支持按需调高档位；2026-12 调整前曾路由至 Opus 5.5，最新底层模型由 AWS Quick 动态决定，请以实时日志或自测为准）；关闭后立即隐藏并拦截调用。": " via the scheduled task stream (thinking off by default, raise effort on demand; historically routed to Opus 5.5 prior to Dec 2026 — actual served model is dynamically decided by AWS Quick, verify in Request Logs or live probes); hides & blocks calls when off.",
      "任务流热持续会话（闲置自动硬清）": "Task Lane Warm Sessions (Auto-Purge Idle)",
      "续聊更快更省额度，闲置 30 分钟自动彻底清理云端记录（将同步清空该账号云端回收站）；关闭则每轮用完立即清理。": "Faster & cheaper follow-ups; hard-purges after 30 min idle (also empties that account's AWS Quick cloud trash). When off, clears every turn.",
      "实验性任务流通道": "Experimental Task Lane",
      "任务流热持续会话": "Task Lane Warm Sessions",
      "清理会话": "Clear Sessions",
      "导入 JSON": "Import JSON",
      "导出 JSON": "Export JSON",
      "批量启用": "Enable Selected",
      "批量停用": "Disable Selected",
      "批量删除": "Delete Selected",
      "检测与维护": "Maintenance",
      "导入 / 导出": "Import / Export",
      "批量操作": "Bulk Actions",
      "重测复活异常号": "Recheck & Revive",
      "选择目标分组、移回全局池，或直接新建分组并分配。": "Choose an existing group, move back to the global pool, or create a new group.",
      "目标分组": "Target Group",
      "新分组名称": "New Group Name",
      "例如：team-a / vip / 研发一组": "e.g. team-a / vip / prod",
      "确认分组": "Apply Group",
      "账号信息": "Account Info",
      "套餐与智能体": "Plan & Agent",
      "额度余量": "Quota Remaining",
      "运行状态": "Runtime Status",
      "快捷接入、分享与在线测试": "Quick Connect, Share & Live Test",
      "点击上方任意子密钥的「接入」按钮（或点击 Token），自动填入真实接口地址与 API Key，可直接复制发给他人或在线测一下": "Click Connect (or Token) on any sub-key above to populate the live Base URL and API Key for sharing or testing",
      "一键分享": "Quick Share",
      "OpenAI 接入": "OpenAI Setup",
      "在线测试": "Live Test",
      "一键复制分享": "Copy Share Info",
      "复制代码": "Copy Code",
      "加载中...": "Loading...",
      "模型定位": "Model Role",
      "内置模型别名映射参考": "Built-In Model Alias Reference",
      "4 组": "4 groups",
      "5 组": "5 groups",
      "目标规范模型": "Canonical Model",
      "内置兼容别名（可直接填写）": "Compatible Built-In Aliases",
      "规则说明": "Routing Note",
      "直接传 Claude / Codex 官方模型名自动映射 · 均受白名单与禁用规则管控": "Pass Claude / Codex model IDs directly · enforced by allowlists & disables",
      "默认模板": "Default",
      "编辑模板": "Edit Template",
      "无痕隐私模式": "Incognito Privacy Mode",
      "开启粘性会话": "Enable sticky sessions",
      "自动熔断耗尽账号": "Auto-skip exhausted accounts",
      "自动熔断故障账号": "Auto-skip unhealthy accounts",
      "自动配置编程助手": "Auto-configure coding assistant",
      "提示词与工具策略": "Prompt & Tool Strategy",
      "5 项": "5 items",
      "3 项": "3 items",
      "高级调度配置": "Advanced Scheduling",
      "Cloud 默认智能体指令": "Cloud Default Agent Prompt",
      "首次使用新账号时自动创建并绑定轻量助手；存量账号可点右侧按钮一键同步发布。": "Auto-creates a lightweight default agent for new accounts; sync existing accounts with one click.",
      "同步存量": "Sync All",
      "保存并同步存量": "Save & Sync All",
      "0 条": "0 active",
      "点击展开查看或清空粘性绑定": "Click to inspect or clear sticky bindings",
      "官方内置默认模板已在新版本优化，您的自定义版本已保留未覆盖。": "Built-in default prompt was updated in a newer version; your custom prompt is preserved.",
      "对比新版默认": "Compare New Default",
      "收起新版默认": "Hide New Default",
      "知道了（保留我的）": "Keep Mine",
      "当前版本官方内置默认模板（只读参考）": "Current Version Built-In Default Prompt (Read-Only Reference)",
      "任务流定时锚点指令": "Task Lane Anchor Prompt",
      "任务流通道高信任锚点指令；修改保存后下次请求自动原地热升级。": "High-trust prompt_override for the task-lane anchor; auto-upgrades on next request.",
      "任务流长对话工具防漂移周期": "Task Lane Tool-Spec Refresh Cadence",
      "热续聊每隔指定轮次（或检测到漂移/拒答时）自动重发完整工具表，防止超长会话失忆。": "Periodically resends full tool schemas on long warm threads (or immediately on drift/refusal).",
      "每 6 轮重发（默认 · 推荐）": "Every 6 Turns (Default)",
      "每 4 轮重发（高频工具场景）": "Every 4 Turns (Heavy Tools)",
      "每 10 轮重发（更省输入）": "Every 10 Turns (Leaner)",
      "关闭定期重发（仅漂移时补发）": "Periodic Off (Drift Only)",
      "工作区工具主动行动力提示": "Proactive Workspace Tool Lookup",
      "仅对含 Bash/Read/Edit 等本地工作区工具的请求生效，引导优先查目录并直接用工具改文件。": "Applies to local workspace toolsets (Bash/Read/Edit), nudging proactive repo inspection and direct edits.",
      "工具桥接自定义追加偏好": "Tool Bridge Extra Preference Note",
      "可选在工具桥接模板末尾追加一句自定义偏好（最多 600 字），不破坏核心解析协议。": "Optional preference note (up to 600 chars) appended safely after the core tool-bridge protocol.",
      "未设置": "Unset",
      "编辑备注": "Edit Note",
      "底层协议模板受解析器与防风控约束保护，可随时只读查看实时生效全文与字节数。": "Core protocol templates are read-only to protect parsing and guardrails; inspect live values anytime.",
      "查看内置提示词全景": "Inspect Built-In Prompts",
      "内置提示词全景检查器（只读）": "Built-In Prompt Inspector (Read-Only)",
      "实时展示当前网关发往 AWS 上游的全部生效提示词与协议模板": "Live view of all active prompt templates sent upstream to AWS Quick",
      "可热改配置": "Editable Settings",
      "协议内置（只读）": "Protocol Built-In",
      "系统注入提示词集": "System Injected Prompt Suite",
      "完整展示网关全部 11 组注入提示词与工具策略，支持按需热改默认助手、锚点与偏好（建议交由 AI 辅助修改）。": "Inspect all 11 gateway prompt groups and tool policies; customize default agent, anchor, or extra notes anytime (AI-assisted editing recommended).",
      "默认预设": "Default",
      "查看与管理": "Inspect & Edit",
      "0 条绑定": "0 pinned",
      "当前内存中固定复用账号的活跃对话数": "Active conversations currently pinned to an upstream account in memory",
      "完整展示网关发往 AWS 上游的全部 11 组提示词与策略；前 3 组支持自定义热改，协议内置组只读防破坏": "Complete live view of all 11 gateway prompt groups & policies; first 3 support live customization while core protocol templates remain read-only",
      "新号自动绑定默认助手": "Auto-Bind Default Agent",
      "将当前 Cloud 默认智能体指令按 5 个一批同步到存量账号": "Sync current Cloud Default Agent prompt to existing accounts in batches of 5",
      "工作区主动行动力提示": "Proactive Workspace Lookup",
      "任务流工具防漂移": "Task Lane Anti-Drift",
      "可自定义": "Customizable",
      "一键复制全部（发给 AI）": "Copy All for AI",
      "复制全部提示词 Markdown 摘要，方便粘贴给 AI 辅助评估或改写": "Copy all prompt groups as Markdown to paste into an AI assistant for review or tuning",
      "工具调用桥接模式": "Tool Bridge Mode",
      "OAuth 账号优先走原生 Outpost MCP 通道，Web Cookie 等自动回退 XML 桥接（推荐）。": "Uses native Outpost MCP for OAuth accounts and falls back to XML bridge for Web Cookie accounts (recommended).",
      "仅允许使用原生 Outpost MCP 工具通道（需 OAuth 凭证）；Web Cookie 等不支持的凭证将直接报错而非回退 XML。": "Uses native Outpost MCP only (requires OAuth credentials); non-OAuth credentials fail fast instead of falling back to XML.",
      "强制使用传统 XML <tool_call> 提示词桥接，不启用 Outpost 虚拟设备与技能预加载。": "Forces legacy XML <tool_call> prompt bridging without virtual Outpost registration or skill preloading.",
      "自动（原生 Outpost · 默认推荐）": "Auto (Native Outpost · Default)",
      "仅原生 Outpost MCP 通道": "Native Outpost MCP Only",
      "传统 XML <tool_call> 桥接": "Legacy XML <tool_call> Bridge"
    };


    // ==================== CUSTOM STYLED SELECTS ====================
    const cSelMenu = $("cSelMenu");
    let cSelActive = null;
    function closeCSelMenu() {
      if (cSelMenu) cSelMenu.classList.remove("open");
      if (cSelActive) {
        cSelActive.trigger.classList.remove("open");
        cSelActive.trigger.setAttribute("aria-expanded", "false");
        cSelActive = null;
      }
    }
    function syncSelectUi(sel) {
      if (!sel || !sel._cSelTrigger) return;
      const opt = sel.options[sel.selectedIndex] || sel.options[0];
      sel._cSelLbl.textContent = opt ? opt.textContent : "";
      if (sel.classList.contains("mono")) sel._cSelTrigger.classList.add("mono");
      const clearDef = sel.getAttribute("data-clear-default");
      if (clearDef !== null && sel._cSelWrap) {
        const canClear = Boolean(sel.value && sel.value !== clearDef);
        sel._cSelWrap.classList.toggle("has-clear", canClear);
      }
    }
    function enhanceSelect(sel) {
      if (!sel || (sel.getAttribute && sel.getAttribute("data-no-enhance") === "1")) return;
      if (sel._cSelWrap) { syncSelectUi(sel); return; }
      const wrap = document.createElement("div");
      wrap.className = "c-sel-wrap";
      if (sel.style.minWidth) wrap.style.minWidth = sel.style.minWidth;
      if (sel.style.width) wrap.style.width = sel.style.width;
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "c-sel-trigger" + (sel.classList.contains("mono") ? " mono" : "");
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-expanded", "false");
      if (sel.getAttribute("aria-label")) trigger.setAttribute("aria-label", sel.getAttribute("aria-label"));
      const lbl = document.createElement("span");
      lbl.className = "c-sel-trigger-lbl";
      trigger.appendChild(lbl);
      const chev = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      chev.setAttribute("viewBox", "0 0 24 24");
      chev.setAttribute("fill", "none");
      chev.setAttribute("stroke", "currentColor");
      chev.setAttribute("stroke-width", "2");
      chev.setAttribute("class", "c-sel-chev");
      chev.setAttribute("aria-hidden", "true");
      chev.innerHTML = '<polyline points="6 9 12 15 18 9"/>';
      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);
      wrap.appendChild(trigger);
      wrap.appendChild(chev);
      const clearDef = sel.getAttribute("data-clear-default");
      if (clearDef !== null) {
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "c-sel-clear";
        clearBtn.title = "恢复默认";
        clearBtn.setAttribute("aria-label", "恢复默认");
        clearBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        clearBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeCSelMenu();
          if (sel.value !== clearDef) {
            sel.value = clearDef;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
          syncSelectUi(sel);
        });
        wrap.appendChild(clearBtn);
        sel._cSelClear = clearBtn;
      }
      sel.classList.add("c-sel-native");
      sel.tabIndex = -1;
      sel.setAttribute("aria-hidden", "true");
      sel._cSelWrap = wrap;
      sel._cSelTrigger = trigger;
      sel._cSelLbl = lbl;
      syncSelectUi(sel);
      const openMenu = () => {
        if (typeof window.__closeAllPopovers === "function") window.__closeAllPopovers("cselect");
        closeCSelMenu();
        cSelActive = { sel, trigger };
        trigger.classList.add("open");
        trigger.setAttribute("aria-expanded", "true");
        cSelMenu.innerHTML = "";
        Array.from(sel.options).forEach((o) => {
          const item = document.createElement("button");
          item.type = "button";
          item.setAttribute("role", "option");
          item.setAttribute("aria-selected", o.value === sel.value ? "true" : "false");
          item.className = "c-sel-opt" + (o.value === sel.value ? " active" : "") + (sel.classList.contains("mono") ? " mono" : "");
          const t = document.createElement("span");
          t.textContent = o.textContent;
          const chk = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          chk.setAttribute("viewBox", "0 0 24 24");
          chk.setAttribute("fill", "none");
          chk.setAttribute("stroke", "currentColor");
          chk.setAttribute("stroke-width", "2.4");
          chk.setAttribute("class", "c-sel-chk");
          chk.innerHTML = '<polyline points="20 6 9 17 4 12"/>';
          item.appendChild(t);
          item.appendChild(chk);
          item.onclick = () => {
            if (sel.value !== o.value) {
              sel.value = o.value;
              sel.dispatchEvent(new Event("change", { bubbles: true }));
            }
            syncSelectUi(sel);
            closeCSelMenu();
            trigger.focus();
          };
          cSelMenu.appendChild(item);
        });
        const rect = trigger.getBoundingClientRect();
        cSelMenu.style.minWidth = Math.min(Math.max(rect.width, 160), Math.max(120, window.innerWidth - 16)) + "px";
        cSelMenu.classList.add("open");
        const mw = cSelMenu.offsetWidth || rect.width;
        const mh = cSelMenu.offsetHeight || 200;
        const left = Math.max(8, Math.min(window.innerWidth - mw - 8, rect.left));
        const top = rect.bottom + mh + 12 > window.innerHeight ? Math.max(12, rect.top - mh - 4) : rect.bottom + 4;
        cSelMenu.style.left = left + "px";
        cSelMenu.style.top = top + "px";
      };
      trigger.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (cSelActive && cSelActive.sel === sel) { closeCSelMenu(); return; }
        openMenu();
      });
      trigger.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault();
          const idx = sel.selectedIndex;
          const next = ev.key === "ArrowDown" ? Math.min(sel.options.length - 1, idx + 1) : Math.max(0, idx - 1);
          if (next !== idx && sel.options[next]) {
            sel.selectedIndex = next;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
            syncSelectUi(sel);
          }
        } else if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          if (cSelActive && cSelActive.sel === sel) closeCSelMenu();
          else openMenu();
        } else if (ev.key === "Escape") {
          closeCSelMenu();
        }
      });
    }
    function syncAllSelects() { document.querySelectorAll("select").forEach(enhanceSelect); }
    window.__closeAllPopovers = (except) => {
      if (except !== "cselect" && typeof closeCSelMenu === "function") closeCSelMenu();
      if (except !== "statusMs" && typeof closeCredStatusMs === "function") closeCredStatusMs();
      if (except !== "syncMenu" && typeof closeCredSyncMenu === "function") closeCredSyncMenu();
      if (except !== "actDd" && typeof closeAllActDds === "function") closeAllActDds();
      if (except !== "rowMenu" && typeof closeCredRowMenu === "function") closeCredRowMenu();
    };
    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (t && t.closest && (t.closest(".row-menu-btn") || t.closest("#credRowMenu") || t.closest("#credStatusMsMenu"))) return;
      window.__closeAllPopovers();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") window.__closeAllPopovers();
    });
    window.addEventListener("resize", () => window.__closeAllPopovers());
    window.addEventListener("scroll", (ev) => {
      const t = ev.target;
      if (t && t.closest && t.closest(".c-sel-menu, .ms-menu, .act-dd-menu, .sync-split-menu")) return;
      window.__closeAllPopovers();
    }, { capture: true, passive: true });

    function tr(zh, en) { return currentLang === "en" ? en : zh; }

    const nodeOrigMap = new WeakMap();
    function applyDomI18n() {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walk.nextNode())) {
        const p = node.parentElement;
        if (!p || p.tagName === "SCRIPT" || p.tagName === "STYLE" || (p.classList.contains("mono") && p.id !== "pgOutput")) continue;
        const raw = node.nodeValue || "";
        const trimmed = raw.trim();
        if (!trimmed) continue;

        let orig = nodeOrigMap.get(node);
        if (!orig && EN_STATIC[trimmed]) {
          orig = trimmed;
          nodeOrigMap.set(node, orig);
        }
        if (orig) {
          const target = currentLang === "en" ? (EN_STATIC[orig] || orig) : orig;
          node.nodeValue = raw.replace(trimmed, target);
        }
      }
      document.querySelectorAll("[placeholder],[title],[aria-label]").forEach((el) => {
        ["placeholder", "title", "aria-label"].forEach((attr) => {
          const cur = el.getAttribute(attr);
          if (!cur) return;
          const dataAttr = "data-i18n-orig-" + attr;
          if (!el.hasAttribute(dataAttr) && EN_STATIC[cur]) el.setAttribute(dataAttr, cur);
          if (el.hasAttribute(dataAttr)) {
            const orig = el.getAttribute(dataAttr) || "";
            el.setAttribute(attr, currentLang === "en" ? (EN_STATIC[orig] || orig) : orig);
          }
        });
      });
    }

    function applyLang(lang) {
      currentLang = lang === "en" ? "en" : "zh";
      localStorage.setItem(LANG_KEY, currentLang);
      document.documentElement.lang = currentLang === "en" ? "en" : "zh-CN";
      applyDomI18n();
      if ($("credBatchEnableBtn")) $("credBatchEnableBtn").textContent = currentLang === "en" ? "Enable" : "启用";
      if ($("ckBatchEnableBtn")) $("ckBatchEnableBtn").textContent = currentLang === "en" ? "Enable" : "启用";
      if ($("batchEnableBtn")) $("batchEnableBtn").textContent = currentLang === "en" ? "Enable" : "启用";
      document.querySelectorAll("option[data-custom-turns]").forEach((o) => {
        const cv = o.getAttribute("data-custom-turns") || "";
        if (cv) o.textContent = cv === "0" ? tr("关闭定期重发（仅漂移时补发）", "Periodic Off (Drift Only)") : tr("每 " + cv + " 轮重发", "Every " + cv + " Turns");
      });
      if (typeof syncAllSelects === 'function') syncAllSelects();
      if (typeof window.__syncPromptUiState === 'function') window.__syncPromptUiState();
      if ($("langToggleBtn")) $("langToggleBtn").querySelector(".tb-lbl").textContent = currentLang === "en" ? "EN" : "中文";
      if ($("loginLangBtn")) $("loginLangBtn").textContent = currentLang === "en" ? "中文" : "EN";
      if ($("pgPrompt") && ($("pgPrompt").value === "请先思考一下：为什么 0.1 + 0.2 在浮点数里不等于 0.3？用一句话总结。" || $("pgPrompt").value === "Briefly explain in one sentence why 0.1 + 0.2 !== 0.3 in floating-point arithmetic.")) {
        $("pgPrompt").value = currentLang === "en"
          ? "Briefly explain in one sentence why 0.1 + 0.2 !== 0.3 in floating-point arithmetic."
          : "请先思考一下：为什么 0.1 + 0.2 在浮点数里不等于 0.3？用一句话总结。";
      }
      if ($("themeToggleBtn")) applyTheme(document.documentElement.getAttribute("data-theme") || "light");
      if (typeof window.__syncLivePollBtn === "function") window.__syncLivePollBtn();
      if ($("topbarTitle")) $("topbarTitle").textContent = (tabTitles[activeTab] ? tabTitles[activeTab]() : tr("控制台", "Console"));
      if ($("onboardSteps")) $("onboardSteps").innerHTML = currentLang === "en" ? '1. Click <strong>+ Add Credential</strong> on the right and sign in once via browser (90-day auto-refresh).<br/>2. Click <strong>View API Keys →</strong> to copy your Base URL &amp; API Key into Claude Code, Cherry Studio, Cline, or any OpenAI/Anthropic client.' : '① 点击右侧「+ 添加凭证」，通过浏览器完成一次授权登录（支持 90 天自动续期）。<br/>② 点击「查看调用密钥 →」复制接口地址和 API Key，填进 Claude Code / Cherry Studio / Cline 等客户端即可对话。';
      if (lastConsoleData) renderAll(lastConsoleData);
      if (lastOverviewData) renderOverview(lastOverviewData);
      if (typeof renderCredStatusMs === "function") renderCredStatusMs();
      if (typeof syncCredBatchHeaderUi === "function") syncCredBatchHeaderUi();
      if (typeof dirtyTabs !== "undefined") {
        if (activeTab === "logs") { renderLogsTable({ force: true }); } else { dirtyTabs.logs = true; }
        if (activeTab === "clientkeys") { renderClientKeysTable(); } else { dirtyTabs.clientkeys = true; }
        if (activeTab === "credentials") { renderCredTable(); } else { dirtyTabs.credentials = true; }
      } else {
        renderLogsTable({ force: true });
        renderClientKeysTable();
      }
      if (openTraceDetail) renderDrawerContent();
      if (modelsCatalogCache.length) renderModelsTable();
      if (typeof renderCkConnectSnippets === "function") {
        const activeCk = clientKeysCache.find((k) => k.id === selectedCkConnectId) || null;
        renderCkConnectSnippets(activeCk, activeCk ? (ckRevealedCache[selectedCkConnectId] || "") : "");
      }
      if ($("groupsModal") && $("groupsModal").classList.contains("open")) renderGroupsModalList();
      if (typeof window.__renderRuntimePulse === "function") window.__renderRuntimePulse();
      if ($("promptInspectorModal") && $("promptInspectorModal").classList.contains("open") && typeof window.__rerenderPromptInspector === "function") window.__rerenderPromptInspector();
      if (cachedVersionInfo) {
        updateVersionPill(cachedVersionInfo);
        if ($("updateModal") && $("updateModal").classList.contains("open")) renderUpdateModal(cachedVersionInfo);
      }
      if ($("appShell").style.display !== "none") showConsole();
    }
`;
}
