# 实验性 `scheduled` 任务流通道（历史模型 ID `quick-opus55` / Task Lane）

> **默认关闭（`TASK_LANE_ENABLED=false`）**。可通过环境变量或 Web 管理台「路由与亲和策略」随时热启停；关闭状态下，模型目录自动隐藏 `quick-opus55` 且全部协议端点与后台拨测台均返回 `404`。

## 1. 概述与架构定位

AWS Quick 服务端按会话线程作用域（`user-conversation` vs `task_stream`）解析默认路由模型。本实验通道以可插拔的 [`ExecutionLaneStrategy`](../src/core/execution-lanes.ts) 形式接入，在**不改动常规 `cloud` 通道任何默认行为**的前提下，将 `quick-opus55` 请求通过既有 OAuth WebSocket 与 `qbs-event` 传输层路由至 `task_stream` 作用域：

- **历史路由背景与 2026-12 上游调整**：在 AWS Quick **2026-12** 上游路由策略调整之前，`quick-fast` / `quick-balanced` / `quick-opus55`（`scheduled` 任务流 `task_stream` 作用域）历史上普遍倾向于落到 Haiku 5.5 / Sonnet 5.5 / Opus 5.5，因此本通道保留了历史模型 ID `quick-opus55` 与默认锚点名 `q2a-opus-anchor`。调整后上游服务端按账号权限、区域与实时策略动态路由，**不再保证 `task_stream` 作用域固定落到 Opus 5.5**（仍支持按需传 `effort=low/medium/high/max` 调整思考预算）。
- **底层模型归属与实时核验**：实际服务模型与可用性完全由 AWS Quick 服务端动态决定且可能随时无预警变更，网关不作固定承诺；请在自有账号上通过 Web 管理台 Trace Drawer（**实际路由** / `Routed Model`）、`x-quick-routed-model` 响应头、可选思考块首行提示（`SHOW_ROUTED_MODEL_IN_THINKING`）或运行 `npm run probe:live` 实时核对。
- **插件化隔离**：全部状态机、锚点管理与生命周期清理封装在 `src/core/task-lane.ts` 与 `src/aws-quick/scheduled-anchor.ts` 内，100% 复用既有 `PromptPipeline`、`tool-bridge`、OAuth 刷新、附件上传、用量记账与权限白名单体系。

## 2. 隔离与生命周期设计

1. **多会话零串味**：热增量复用同时校验 `anchorAgentId`、客户端 `scope`、`conversationKey`、`systemPromptHash`、轮次计数与完整历史前缀哈希（`priorPrefixHash`），任何不匹配或历史篡改均自动轮换全新线程冷重放。
2. **并发安全**：同一对话并发撞车时，后发请求自动分配一次性临时线程（`ephemeral`），用完即退，绝不污染或打断在途流式线程。
3. **单账号分代隔离**：按账号维护独立代次（`accountGenerations`），清理单个账号云端会话时仅失效该账号在途映射，不影响池内其他健康账号的缓存与热续聊。
4. **生命周期清理**：
   - `TASK_LANE_STATEFUL=true`（默认）：同一对话在闲置 TTL（默认 30 分钟）内复用热线程以提升续聊速度并复用 Prompt Cache；超时、轮换、热关闭或服务优雅退出时自动软删并合并硬清。
   - `TASK_LANE_STATEFUL=false`：每轮请求分配一次性线程并在结束后立即清理。
   - 后台每账号每小时最多触发 1 次带随机抖动与并发上限的超期孤儿扫描（仅匹配本网关锚点前缀、跳过全部在途与活跃热线程、仅清理超过 30 分钟的历史孤儿）。

## 3. 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `TASK_LANE_ENABLED` | `false` | 实验总开关；支持在管理台「路由与亲和策略」实时热切换 |
| `TASK_LANE_STATEFUL` | `true` | 是否启用热持续会话（独立于全局 `INCOGNITO`）；关闭后每轮用完立即清理 |
| `TASK_LANE_AUTO_CLEANUP` | `true` | 是否自动软删并合并硬清已退役/一次性任务流线程 |
| `TASK_LANE_IDLE_TTL_MS` | `1800000` | 热持续会话闲置超时时长（毫秒，默认 30 分钟，到期自动清理） |
| `TASK_LANE_ANCHOR_NAME` | `q2a-opus-anchor` | 每个 OAuth 账号按需自动创建/复用的命名锚点任务名称 |

## 4. 使用前须知与限制

- **仅支持 OAuth 凭证**：需要 OAuth `qbs-event` 接口维护每账号 1 个命名定时任务锚点（`interval=1380` 分钟，仅作线程前缀锚点）；锚点不可用时自动安全回退常规通道，不会直接报错中断。
- **云端回收站影响（重要）**：开启 `TASK_LANE_AUTO_CLEANUP=true` 后，网关会定期调用 AWS Quick 账号级 `store/sessions/purge`（`max_age_days=0`）物理清除已软删线程——**该接口为账号级操作，会同步永久清空该账号在官方 AWS Quick App 回收站中的已删会话**（后台一键清理不会删除用户自建定时任务的运行历史，仅匹配本网关锚点前缀）。
- **思考流表现**：`task_stream` 作用域下上游执行服务端推理，但通常不回传明文 `thinking` 增量流；如需查看完整思考过程，请选用 `quick-balanced-think` 或 `quick-smart-think`。
- **可随时回退**：关闭开关或设为 `TASK_LANE_ENABLED=false` 即可立刻停用并主动退役现有活跃线程，对既有常规通道零影响。
