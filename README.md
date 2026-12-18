<div align="center">

# aws-quick2api

**自托管 AWS Quick 的 OpenAI & Anthropic 双协议 API 网关**

将本人合法自有的 AWS Quick 账号适配为标准 API，开箱对接 Claude Code / Codex CLI / Cursor / Cherry Studio，内置原生 Outpost MCP 工具引擎、多档位与实验性任务流通道，自带 Web 管理台。

[![Release](https://img.shields.io/github/v/release/kuk-888/aws-quick2api?display_name=tag&sort=semver&style=flat-square)](https://github.com/kuk-888/aws-quick2api/releases)
[![GHCR](https://img.shields.io/badge/GHCR-aws--quick2api-2496ED?logo=docker&logoColor=white&style=flat-square)](https://github.com/kuk-888/aws-quick2api/pkgs/container/aws-quick2api)
[![Community: LINUX DO](https://img.shields.io/badge/Community-LINUX%20DO-1f2937?style=flat-square)](https://linux.do)
[![Telegram](https://img.shields.io/badge/Telegram-%E4%BA%A4%E6%B5%81%E7%BE%A4-26A5E4?logo=telegram&logoColor=white&style=flat-square)](https://t.me/+-2B2GA8qESpjYWZl)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)

简体中文 · **[English](./README_EN.md)**

[主要特性](#主要特性) · [原生 MCP 工具引擎](#原生-outpost-mcp-工具引擎) · [界面预览](#界面预览) · [快速开始](#快速开始) · [凭证导入](#凭证导入教程) · [模型路由](#模型映射与动态路由观测) · [环境变量](#环境变量)

</div>

<br>

> [!IMPORTANT]
> **合规提示**：本项目为独立第三方开源协议适配与自托管学习工具，与 AWS / Anthropic 无官方关联；不提供任何账号或凭据，仅限使用本人合法自有账号并遵守上游服务条款，严禁用于商业中转或转售（完整条款见文末 [合规与免责声明](#合规与免责声明)）。

> [!TIP]
> **交流群 & 反馈**：加入 [**Telegram 官方交流群**](https://t.me/+-2B2GA8qESpjYWZl) 获取更新通知与部署交流，或提交 [**GitHub Issue**](https://github.com/kuk-888/aws-quick2api/issues)。

---

## 主要特性

| 核心能力 | 说明 |
| :--- | :--- |
| **双协议 API 兼容** | 同时提供 OpenAI（Chat / Responses）与 Anthropic（Messages）标准接口，支持流式输出、工具调用、深度思考、联网搜索与多图 / PDF 解析。 |
| **主流编程客户端即插即用** | 原生适配 **Claude Code、Codex CLI、Cursor、Windsurf、Cline、Roo / Kilo Code、Cherry Studio** 等 11+ 款客户端，稳定支持大上下文与大规模 MCP 工具集。 |
| **原生 Outpost MCP 工具引擎** | 默认 `TOOL_BRIDGE_MODE=auto`：OAuth 账号通过 AWS Quick 原生 MCP 工具通道交付客户端工具，支持真并行调用与同连接 `tool_result` 续传，Web Cookie 自动回退 XML 桥接。 |
| **多档位与实验性任务流通道** | 支持 `quick-fast` / `quick-balanced` / `quick-smart` 档位与可选开启的**实验性 `scheduled` 任务流通道（保留历史 ID `quick-opus55`）**、别名兼容与思考强度调节；底层模型由 AWS Quick 服务端动态路由并支持实时观测。 |
| **免装客户端 · 网页授权** | Docker 一行部署，管理台内置 **2 步网页 OAuth 授权**（90 天自动续期），同步支持浏览器 Cookie 导入与 JSON 批量备份恢复。 |
| **无痕隐私与秒级热续传** | 默认无痕模式不留云端历史；长连接增量复用让多轮首字低至 **1.2–3.2 秒**，支持超长上下文自动带外上传与多账号故障无感切号。 |
| **多租户隔离与 Web 管理台** | 自带中英双语管理台（`/dashboard`），支持账号池分组调度、单号独立代理、子密钥权限/并发管控、云沙盒默认拦截、账号 PII 流式脱敏与**网页一键无损热更新**。 |

<br>

<details>
<summary>展开查看进阶技术细节与完整端点列表（给开发者与高阶运维）</summary>

- **完整标准端点**：OpenAI（`/v1/chat/completions`、`/v1/responses`、`/v1/models`）与 Anthropic（`/v1/messages`、`/v1/messages/count_tokens`），支持标准 `stop` / `stop_sequences` 流式停用词即时截断与 Base64 / SSRF 校验远端图片输入。
- **超长上下文与极端工具集工程优化**：单帧安全上限 `59.6 KB`（系统 + 工具桥接内联槽位 `44 KB`），配合 8 档分级 Schema 压缩与动态线层字节预算，稳定承载 Claude Code `2.1.x`、`ToolSearch` 延迟加载、`100–350+` 个 MCP 工具、196 KB Auto-Mode 分类器及 Codex CLI `apply_patch`；OAuth 账号超长上下文自动走原生带外 `.txt` 上传并并行推测拨号 WS；流式大请求自动预发心跳避免 Cloudflare `524` 超时。
- **跨客户端兼容与防误拦截策略**：通过声明式档案库原生适配 11 款 IDE/CLI（含 DeepSeek Harness、Antigravity / Gemini / GitHub Copilot、MiMo 等），内置流式/非流式工具名无歧义大小写归一、RFC-8259 非法反斜杠与 Windows 路径转义修复、AWS Quick 私有 `<decision>`/`<artifact>` XML 转 Markdown 净化器、白名单式重型 IDE 提示词瘦身（`SANITIZE_CLIENT_SYSTEM_PROMPT=whitelist`）、自动绑定 `Coding Assistant` 自定义 Agent 及云工具劫持透明冷重试。
- **多账号高可用调度与代理栈**：支持余量感知（`quota-aware`：保护 `<15%` 残血号、优先均摊并发并按组独立轮询）、最少并发（`least-busy`）与轮询（`round-robin`），遇 401/429/502/503/529 自动短退避无缝切号；零依赖单号独立代理支持 `http://`、`https://`、`socks5://`、`socks5h://` 及常见简写，自动遵循全局代理与 `NO_PROXY`。
- **企业级安全防线（默认开启）**：默认 `ALLOW_CLOUD_SANDBOX_TOOLS=false` 拦截上游云端沙盒越权访问并按当前线程严格白名单校验附件路径；按 `子密钥 + IP 哈希 + 上下文标签` 隔离热会话与 WS 帧；内置按槽位动态对齐的上游账号 PII 流式脱敏器（覆盖正文、思考链与工具参数）；支持高熵子 Key 免受同 IP 撞库连坐与反代真实 IP 策略（`TRUST_PROXY`）。

</details>

---

## 原生 Outpost MCP 工具引擎

默认开启 `TOOL_BRIDGE_MODE=auto`（可在 Web 管理台随时在 `auto` / `native` / `xml` 间热切换），OAuth 账号优先走 AWS Quick 原生 MCP 工具协议，而非仅靠提示词模拟 XML：

- **更稳的工具调用与真并行**：按会话注册临时虚拟设备工具集，支持多工具单轮并行齐发，显著降低新版上游模型上的工具拒答与参数转义失真。
- **同连接低延迟续传**：工具结果（`tool_result`）直接在已驻留的 WebSocket 上回传继续生成，减少历史重放开销；冷启动或切号时自动导入结构化历史上下文。
- **全通道兼容与自动回收**：同时支持标准对话与 `scheduled` 任务流通道，离线虚拟设备自动清理；Web Cookie 账号自动回退传统 `<tool_call>` 桥接。

---

## 界面预览

![总览监控](./docs/screenshots/overview.png)

<details>
<summary>展开查看更多管理台页面（凭证与额度池 / 网关子密钥 / 模型权限 / 路由与无痕策略）</summary>

#### 凭证与额度池
![凭证与额度池](./docs/screenshots/credentials.png)

#### 网关子密钥与快捷接入
![网关子密钥](./docs/screenshots/subkeys.png)

#### 模型权限管理
![模型权限管理](./docs/screenshots/models.png)

#### 路由、亲和与无痕策略
![路由与亲和策略](./docs/screenshots/routing.png)

</details>

---

## 快速开始

### 方式一：Docker Compose 一键运行（推荐 · 支持 amd64 / arm64）

```bash
git clone https://github.com/kuk-888/aws-quick2api.git
cd aws-quick2api
cp .env.example .env
docker compose up -d
```

> 默认拉取官方双架构镜像 `ghcr.io/kuk-888/aws-quick2api:latest`（公网部署请先在 `.env` 中设置强随机 `ADMIN_PASSWORD`）。

### 方式二：Node.js 本地源码运行（需 Node.js `>= 22.13.0`）

```bash
git clone https://github.com/kuk-888/aws-quick2api.git
cd aws-quick2api
npm install
cp .env.example .env
npm start
```

### 启动后 3 步完成接入

1. **导入账号**：浏览器打开管理台 `http://127.0.0.1:3456/dashboard`，按引导设好密码后，点击 **「+ 添加凭证」** 完成网页 2 步 OAuth 授权。
2. **复制密钥**：在左侧 **「网关子密钥」** 复制首次自动生成的 `sk-aq-...` 密钥。
3. **填入客户端**：在 Claude Code / Codex CLI / Cursor / Cherry Studio 中填好对应地址与密钥即可开始使用：

| 接口用途 | 地址 |
| :--- | :--- |
| **Web 管理台** | `http://127.0.0.1:3456/dashboard` |
| **OpenAI 协议客户端（Base URL）** | `http://127.0.0.1:3456/v1` |
| **Anthropic / Claude Code（Base URL）** | `http://127.0.0.1:3456` |

<br>

<details>
<summary>展开查看 Claude Code / Codex CLI 3 行快捷接入配置（复制即用）</summary>

**Claude Code（终端直接粘贴）**：

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:3456"
export ANTHROPIC_AUTH_TOKEN="<替换为你的 sk-aq-... 子密钥>"
claude --model quick-balanced
```

**Codex CLI（写入 `~/.codex/config.toml` 后在终端导出密钥）**：

```toml
model_provider = "aws_quick"
model = "quick-balanced"

[model_providers.aws_quick]
name = "AWS Quick Gateway"
base_url = "http://127.0.0.1:3456/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
```

```bash
export OPENAI_API_KEY="<替换为你的 sk-aq-... 子密钥>"
codex
```

</details>

<details>
<summary>展开查看升级与网页一键热更新说明（零数据丢失）</summary>

所有运行态数据均独立保存在 `./data/`（凭证池 `pool-state.json` 并异步镜像回 `.env`、子密钥 `gateway-keys.json`、模型开关、用量账本与纯元数据日志），升级或重建容器均不会丢失账号与配置：

- **网页一键热更新（Docker & 源码通用，无需 `docker.sock`）**：点击管理台右上角版本胶囊 → **「一键更新并重启」**，内置 `SHA256SUMS.txt` 校验、原生依赖指纹 `depsHash` 保护、启动崩溃 5 秒自动回滚与手动一键回滚（仅当大版本变动 `sharp`/`ws` 等底层依赖时会自动引导终端升级）。
- **Docker 终端升级**：保留 `./.env` 和 `./data`，执行 `docker compose pull && docker compose up -d`。
- **源码终端升级**：保留 `.env` 和 `data/`，执行 `git pull && npm ci && npm run build` 后重启（推荐 `npm start` 或 `node dist/src/bootstrap.js`）。
- **本地自构建镜像**：在 `docker-compose.yml` 中注释 `image:` 并取消注释 `build: .`，执行 `docker compose up -d --build`。
- **从 `<= v0.1.15` 升级 Docker 一次性迁移**：`v0.1.16+` 已切换非 root 用户（UID/GID `1000:1000`），升级前执行一次 `chown -R 1000:1000 data .env`。

</details>

---

## 凭证导入教程

登录管理台（`http://127.0.0.1:3456/dashboard`）点击右上角 **「+ 添加凭证」**，提供两种接入方式：

### 方式一：网页 OAuth 授权（推荐 · 90 天自动续期）

无需安装官方桌面端，按弹窗内 2 步向导操作即可（自动发现多区域租户并提取邮箱与姓名）：
1. 点击 **「复制第 1 步链接（识别账号）」**，在已登录 AWS Quick 的浏览器打开；跳转 `localhost:18080/callback?...` 后复制地址栏完整 URL 粘回输入框；
2. 打开第 2 步授权链接并点击 **Allow access**，将回调 URL 粘回即可入池。

![OAuth 2 步授权向导](./docs/screenshots/oauth-wizard.png)

### 方式二：浏览器 Cookie 导入（短期备用）

在已登录 `quick.aws.com` 的浏览器按 `F12` → **Network** → 右键任意 `quick.aws.com` 请求选择 **Copy → Copy as cURL**，粘贴到 **「Cookie 导入」** 页签提交即可（支持按单号绑定独立代理）：

| 第 1 步：Copy as cURL | 第 2 步：粘贴并导入 |
| :---: | :---: |
| ![浏览器 Copy as cURL](./docs/screenshots/cookie-step1-curl.png) | ![粘贴 cURL 完成导入](./docs/screenshots/cookie-step2-import.png) |

---

## 模型映射与动态路由观测

> [!NOTE]
> **动态路由说明（含 2026-12 上游调整）**：底层实际服务的模型完全由 AWS Quick 服务端根据档位、线程作用域、账号订阅与实时策略动态路由，**可能随时调整且不另行通知**。在 AWS Quick **2026-12** 上游路由策略调整之前，`quick-fast` / `quick-balanced` / `quick-opus55`（`scheduled` 任务流作用域）历史上曾普遍倾向于落到 Haiku 5.5 / Sonnet 5.5 / Opus 5.5（因此沿用了历史模型 ID `quick-opus55`）；调整后各档位均**不保证固定命中特定模型版本**，请以自有账号的实时观测结果为准。

| 模型 ID | 档位 / 作用域 | 默认思考 | 历史参考倾向（非固定） | 推荐场景 |
| :--- | :--- | :--- | :--- | :--- |
| `quick-fast` | `fast` | `off` | 2026-12 前历史多见 Haiku 5.5（现由上游动态决定） | 轻量极速、日常问答与高并发 |
| **`quick-balanced`** | `balanced` | `off` | 2026-12 前历史多见 Sonnet 5.5（现由上游动态决定） | **主力推荐**：Claude Code / IDE 日常编码与工具调用默认档位 |
| `quick-balanced-think` | `balanced` | `medium` | 同 `balanced` 档位（上游动态路由） | 日常编码 + 深度思考 |
| `quick-smart` | `smart` | `off` | 视账号订阅与上游策略动态分配（常见 Sonnet 5 / Opus 系列等） | 复杂推理与架构设计（具体落点以实时观测为准） |
| `quick-smart-think` | `smart` | `high` | 同 `smart` 档位（上游动态路由） | 复杂推理 + 高强度深度思考 |
| `quick-advanced` | `advanced` | `high` | 视账号订阅权限与上游策略动态分配 | 高级工作流（无权限时可在管理台隐藏） |
| **`quick-opus55`** | `smart`（`scheduled` 任务流） | `off`（可升档） | 2026-12 前历史多见 Opus 5.5（保留历史 ID，现由上游动态决定） | **实验特性（默认关闭）**：走 `scheduled` 任务流作用域；可在管理台热启或设 `TASK_LANE_ENABLED=true`，详见 [task-lane-opus55.md](./docs/task-lane-opus55.md) |

> **如何核验你账号的实际实时路由模型**：
> - **Web 管理台 Trace Drawer**：在管理台请求明细抽屉查看 **「实际路由」**（`Routed Model`）字段；
> - **HTTP 响应头**：所有接口均返回 `x-quick-routed-model`（及 `x-quick-mode` / `x-quick-effort`）；
> - **可选思考块首行**：默认 `SHOW_ROUTED_MODEL_IN_THINKING=true` 时在思考轮首行展示 `routed=` / `routed≈`（可热切为 `always` 或 `false`）；
> - **命令行实时拨测**：在仓库目录下运行 `npm run probe:live` 对自有账号各档位与任务流通道执行实测探测。

<br>

<details>
<summary>展开查看模型别名兼容、思考强度覆盖与观测响应头（进阶参考）</summary>

- **客户端模型别名自动兼容**：可直接填写常见 Claude 模型名（`claude-sonnet-4-6`、`claude-opus-4-6`、`claude-fable-5-2` / `fable` 等）、Codex CLI 模型名（`gpt-5-codex`、`gpt-5.1/5.2/5.3-codex*`、`codex-latest` 映射 `quick-smart`；`codex-mini*` 映射 `quick-fast`）以及括号说明写法（如 `quick-balanced(Sonnet)`、`quick-smart(max)`）。
- **按请求调节思考强度**：支持通过 `reasoning_effort`、`reasoning.effort`、`thinking.enabled`、`output_config.effort`、`enable_thinking`、`-max` 后缀或方括号语法（`quick-smart[effort=max]`）透传 `off` / `low` / `medium` / `high` / `max`。
- **路由观测方式**：默认 `SHOW_ROUTED_MODEL_IN_THINKING=true` 时，开启思考的轮次首行显示 `routed=` / `routed≈`（纯文本 `effort=off` 不注入伪思考块）；所有请求均返回 `x-quick-mode`、`x-quick-effort` 与 `x-quick-routed-model`（已观测槽位）响应头、OpenAI `system_fingerprint` 与控制台日志，管理台支持 `true` / `always` / `false` 热切换。

</details>

---

## 环境变量

完整模板见 [.env.example](./.env.example)。新手仅需关注下面 **5 项常用配置**（多数选项支持在管理台热改）：

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `3456` | 监听地址与端口（Docker 内为 `0.0.0.0`） |
| `ADMIN_PASSWORD` | - | 管理台登录密码（**公网部署必填**；留空时仅允许本机 `127.0.0.1` 首次初始化） |
| `GATEWAY_TOKEN` | - | 可选的首次引导 API 密钥（留空会自动生成随机 `sk-aq-...`，到管理台复制即可；占位值会被拒绝启动） |
| `INCOGNITO` | `true` | 原生无痕模式（不留云端历史，管理台可热切换）；个人独享高并发可设为 `false` 以支持断连云端续传 |
| `TASK_LANE_ENABLED` | `false` | 开启实验性 `scheduled` 任务流通道（暴露历史模型 ID `quick-opus55`，底层模型由上游动态路由，管理台可热切换）；详见 [task-lane-opus55.md](./docs/task-lane-opus55.md) |

<br>

<details>
<summary>展开查看全部进阶、代理与安全环境变量</summary>

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `ENABLE_DASHBOARD` | `true` | 是否启用 Web 管理台（`false` 关闭全部管理台路由） |
| `QUICK_TOKENS` | `local-outpost` | 上游凭证（推荐启动后直接在管理台通过网页 OAuth / Cookie 添加） |
| `DISABLED_MODELS` | - | 需隐藏的模型 ID，逗号分隔（如无 Advanced 权限可填 `quick-advanced`） |
| `WEB_SEARCH_ENABLED` | `true` | 开启 AWS Quick 原生联网搜索 |
| `SHOW_ROUTED_MODEL_IN_THINKING` | `true` | 思考块首行路由展示模式（`true` 仅思考轮显示 / `always` 全显 / `false` 关闭，管理台可热切换） |
| `SANITIZE_CLIENT_SYSTEM_PROMPT` | `whitelist` | IDE 系统提示词策略（管理台可热切换）：`whitelist`（默认，纯聊天原样保留，仅提取 11 款重型 IDE 规则文件与工作目录降拒答）、`false`（最小改动）、`strip`（纯净模式） |
| `TOOL_BRIDGE_MODE` | `auto` | 工具调用桥接模式（管理台可热切换）：`auto`（默认，OAuth 账号优先走原生 `putOutpost` MCP 工具通道，Web Cookie 等自动回退 XML 桥接）、`native`（仅原生 Outpost MCP）、`xml`（传统 `<tool_call>` XML 桥接） |
| `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` | - | 全局默认出口代理（遵循含 IPv6/通配符的 `NO_PROXY`；单账号独立 HTTP/SOCKS5 代理可在管理台覆盖） |
| `ALLOW_CLOUD_SANDBOX_TOOLS` | `false` | 默认禁用上游云端沙盒工具防止多租户跨会话越权（仅在单人私有部署有明确需求时开启） |
| `REDACT_UPSTREAM_ACCOUNT_PII` | `true` | 默认开启按槽位动态对齐的上游账号隐私流式脱敏（防输出泄露上游账号邮箱/特征名/12 位 ID） |
| `TRUST_PROXY` | `loopback` | 反代真实 IP 信任策略：`loopback` / `private` / `cloudflare` / `all` / `off` 或自定义反代 IP/CIDR |
| `MAX_INFLIGHT_PER_KEY` / `RATE_LIMIT_COOLDOWN_MAX_MS` | `4` / `300000` | 单账号最大在途并发（`1–16`）与 429 限流退避封顶时长（毫秒，默认 5 分钟） |
| `WARM_SESSION_TTL_MS` / `PARKED_WS_IDLE_TTL_MS` / `MAX_WARM_SESSIONS` | `3600000` / `3600000` / `256` | 单 WS 16 路热会话复用缓存与保活时长（直连 OAuth 60 分钟；走代理或 Cookie 自动封顶 25 分钟） |
| `TASK_LANE_STATEFUL` / `TASK_LANE_AUTO_CLEANUP` / `TASK_LANE_ANCHOR_NAME` | `true` / `true` / `q2a-opus-anchor` | 实验性 `quick-opus55` 状态与清理策略（**注意：开启自动清理会同步清空该账号在官方端的云端回收站**） |
| `AWS_QUICK_LOCALE` / `AWS_QUICK_APP_VERSION` | `en-US` / `1.2.4759` | 上行区域语言与客户端版本号请求头覆盖 |
| `UPDATE_CHECK_REPO` / `DISABLE_SELF_UPDATE` | `kuk-888/aws-quick2api` / `false` | 管理台新版本检查仓库（`off` 关闭）与是否彻底禁用网页一键热更新 |

</details>

---

## 架构简图

```mermaid
flowchart LR
  C["OpenAI / Anthropic 客户端<br/>Claude Code / Cursor / Cherry Studio / Cline"] -->|"HTTP / SSE"| G
  subgraph G["aws-quick2api (Node.js + TypeScript)"]
    A["鉴权与子密钥"] --> P["协议层<br/>OpenAI & Anthropic"]
    P --> E["执行引擎"]
    W["Web 管理台 (/dashboard)"] -.-> A
  end
  E -->|"本地会话（可选）"| O["Amazon Quick (macOS)"]
  E -->|"HTTPS / WSS（支持独立代理）"| Q["AWS Quick Cloud"]
```

---

## 已知限制

- **采样参数（`temperature` / `top_p` / `max_tokens` / `seed`）**：上游不强制执行；网关兼容接收并通过响应头声明。
- **结构化 JSON 与 `n > 1`**：已三协议软桥接结构化 JSON 输出；`n > 1` 暂不支持并返回 `400`。
- **附件支持**：单轮支持最多 10 张图片（PNG/JPG/WebP/GIF）与 5 份 PDF/文档（单文件上限 10 MB，OAuth / Cookie 走高清原生带外上传）；暂不支持音频。
- **非对话接口**：不支持 Embeddings、文生图、TTS 与 Whisper。

---

## 社区

- 问题反馈与功能建议欢迎提交 [GitHub Issues](https://github.com/kuk-888/aws-quick2api/issues)。
- 交流与使用反馈欢迎加入 [Telegram 交流群](https://t.me/+-2B2GA8qESpjYWZl)。
- 感谢 [LINUX DO](https://linux.do) 社区提供开放、友善的技术交流平台。

---

## 致谢

- 感谢 [**Jinxuans/AWS-Quick2API**](https://github.com/Jinxuans/AWS-Quick2API)（MIT）在 AWS Quick 原生 Outpost MCP 工具调用协议上的公开探索，启发了本项目的原生工具引擎实现（详见 [NOTICE](./NOTICE)）。

---

## 合规与免责声明

本项目为独立第三方开源工具，定位为 **OpenAI / Anthropic 协议适配与 WebSocket / EventStream 网关技术研究及个人自托管工具**，与 Amazon Web Services (AWS) 及 Anthropic 无任何官方关联、授权或背书。本仓库不提供任何账号、凭据或官方闭源二进制资产，亦不保证上游可用性或底层模型路由（实际路由模型与配额完全取决于自有账号订阅及上游策略）。请务必仅使用本人合法自有账号并严格遵守上游服务条款，严禁用于商业中转、转售、批量注册或任何违规用途，使用者须自行承担全部合规与法律责任。

## License

[MIT](./LICENSE)
