<div align="center">

# aws-quick2api

**Self-hosted OpenAI & Anthropic Dual-Protocol API Gateway for AWS Quick**

Adapt your own legitimate AWS Quick account into standard APIs for Claude Code, Codex CLI, Cursor, and Cherry Studio — with a native Outpost MCP tool engine, multi-tier & experimental task-lane routing, and a built-in Web Console.

[![Release](https://img.shields.io/github/v/release/kuk-888/aws-quick2api?display_name=tag&sort=semver&style=flat-square)](https://github.com/kuk-888/aws-quick2api/releases)
[![GHCR](https://img.shields.io/badge/GHCR-aws--quick2api-2496ED?logo=docker&logoColor=white&style=flat-square)](https://github.com/kuk-888/aws-quick2api/pkgs/container/aws-quick2api)
[![Community: LINUX DO](https://img.shields.io/badge/Community-LINUX%20DO-1f2937?style=flat-square)](https://linux.do)
[![Telegram](https://img.shields.io/badge/Telegram-Group-26A5E4?logo=telegram&logoColor=white&style=flat-square)](https://t.me/+-2B2GA8qESpjYWZl)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)

English · **[简体中文](./README.md)**

[Key Features](#key-features) · [Native MCP Tool Engine](#native-outpost-mcp-tool-engine) · [Screenshots](#screenshots) · [Quick Start](#quick-start) · [Adding Credentials](#adding-credentials) · [Model Routing](#model-mapping--live-routing-observability) · [Environment Variables](#environment-variables)

</div>

<br>

> [!IMPORTANT]
> **Compliance Notice**: Independent third-party open-source protocol adapter and personal self-hosting tool, not affiliated with AWS or Anthropic. Provides no accounts or credentials; authenticate exclusively with your own legitimate account in compliance with upstream Terms of Service — no commercial relay or resale (full terms in [Compliance & Disclaimer](#compliance--disclaimer)).

> [!TIP]
> **Community & Feedback**: Join the [**Telegram Community Group**](https://t.me/+-2B2GA8qESpjYWZl) for release updates and setup help, or open a [**GitHub Issue**](https://github.com/kuk-888/aws-quick2api/issues).

---

## Key Features

| Capability | Summary |
| :--- | :--- |
| **Dual-Protocol API** | Standard OpenAI (Chat / Responses) and Anthropic (Messages) APIs with SSE streaming, tool calling, extended thinking, web search, and multi-image / PDF parsing. |
| **Coding Clients Ready** | Natively tested on **Claude Code, Codex CLI, Cursor, Windsurf, Cline, Roo / Kilo Code, Cherry Studio**, and 11+ clients with large-context & massive MCP support. |
| **Native Outpost MCP Tools** | Default `TOOL_BRIDGE_MODE=auto`: OAuth accounts deliver client tools over AWS Quick's native MCP channel with true parallel calls and same-WS `tool_result` resume; Web Cookie accounts fall back to XML automatically. |
| **Multi-Tier & Experimental Task Lane** | Supports `quick-fast` / `quick-balanced` / `quick-smart` tiers, an opt-in **experimental `scheduled` task lane (legacy model ID `quick-opus55`)**, aliases, and effort overrides — underlying models are dynamically routed server-side by AWS Quick and observable live in the Console. |
| **Headless Web OAuth** | One-command Docker deployment with a built-in **2-step OAuth PKCE wizard** (90-day auto-refresh), browser Cookie import, and batch JSON backup/restore. |
| **Incognito & 1–3s Warm Reuse** | Native incognito keeps cloud history clean while persistent WS incremental reuse achieves **1.2–3.2s** multi-turn TTFT, out-of-band large uploads, and seamless failover. |
| **Security & Web Console** | Bilingual `/dashboard` with group scheduling, per-account proxies, scoped `sk-aq-...` sub-keys, default-deny cloud sandbox guard, streaming PII redaction, and **one-click Web self-update**. |

<br>

<details>
<summary>Advanced Technical Details & Endpoints (For Developers & Operators)</summary>

- **Standard Endpoints**: OpenAI (`/v1/chat/completions`, `/v1/responses`, `/v1/models`) and Anthropic (`/v1/messages`, `/v1/messages/count_tokens`), with streaming `stop` / `stop_sequences` truncation and Base64 / SSRF-checked remote image inputs.
- **Large Context & Extreme MCP Toolsets**: `59.6 KB` single-frame safe budget (`44 KB` inline system + tool-bridge slot with 8-tier progressive schema compaction and dynamic wire-byte budgeting) supporting Claude Code `2.1.x`, deferred `ToolSearch`, `100–350+` MCP tools, 196 KB Auto-Mode classifiers, and Codex CLI `apply_patch`; OAuth accounts stream oversized contexts via native out-of-band `.txt` uploads with speculative parallel WS dialing; large streaming requests emit early keepalive heartbeats to prevent Cloudflare `524` timeouts.
- **Cross-Client Compatibility & Anti-False-Positive Hygiene**: Declarative `ClientProfileRegistry` covering 11 IDE/CLI ecosystems (including DeepSeek Harness, Antigravity / Gemini / GitHub Copilot, MiMo), unambiguous case-insensitive tool-name canonicalization, RFC-8259 invalid backslash / Windows path auto-repair, streaming `<decision>`/`<artifact>` XML-to-Markdown sanitizer, whitelist IDE prompt diet (`SANITIZE_CLIENT_SYSTEM_PROMPT=whitelist`), auto-provisioned `Coding Assistant` custom agents, and transparent cold retry on cloud-tool hijacks.
- **High-Availability Scheduling & Proxy Stack**: `quota-aware` (shields `<15%` accounts, spreads active concurrency first, and rotates per-group), `least-busy`, and `round-robin` scheduling with zero-cold-start brief-backoff failover on 401/429/502/503/529; zero-dependency per-account outbound proxies supporting `http://`, `https://`, `socks5://`, `socks5h://`, and provider shorthands while honoring global proxy and `NO_PROXY`.
- **Default-On Security Hardening**: `ALLOW_CLOUD_SANDBOX_TOOLS=false` by default to block cross-session cloud sandbox workspace access with strict current-thread attachment path allowlists; `sub-key + IP HMAC + context tag` session/frame isolation; per-slot dynamic streaming upstream account PII redactor (covering text, thinking, and tool calls); high-entropy key protection against shared-NAT lockout DoS; and configurable reverse-proxy IP trust (`TRUST_PROXY`).

</details>

---

## Native Outpost MCP Tool Engine

Running with `TOOL_BRIDGE_MODE=auto` by default (`auto` / `native` / `xml`, hot-toggleable in the Web Console), OAuth accounts deliver client tool schemas over AWS Quick's native MCP protocol instead of relying solely on prompt-based XML emulation:

- **Reliable & True Parallel Tool Calling**: registers per-session virtual-device tools for native parallel multi-tool calls, reducing refusals and argument escaping errors on newer upstream models.
- **Fast Same-WS Resume**: sends `tool_result` directly over the parked WebSocket without replaying full conversation history; cold starts and failovers import structured history cleanly.
- **Full-Lane Support & Auto Cleanup**: works on both standard chat and the `scheduled` task lane, automatically cleans up offline virtual devices, and falls back to the XML bridge for Web Cookie accounts.

---

## Screenshots

![Overview](./docs/screenshots/overview.png)

<details>
<summary>More Console Views (Credentials & Quota Pool / Sub-Keys / Model Access / Routing & Incognito)</summary>

#### Credentials & Quota Pool
![Credentials & Quota Pool](./docs/screenshots/credentials.png)

#### Client Sub-Keys & Quick Connect
![Sub-Keys](./docs/screenshots/subkeys.png)

#### Model Access Control
![Models](./docs/screenshots/models.png)

#### Routing, Affinity & Incognito
![Routing](./docs/screenshots/routing.png)

</details>

---

## Quick Start

### Option 1: Docker Compose (Recommended · amd64 / arm64)

```bash
git clone https://github.com/kuk-888/aws-quick2api.git
cd aws-quick2api
cp .env.example .env
docker compose up -d
```

> Pulls the multi-arch GHCR image `ghcr.io/kuk-888/aws-quick2api:latest` by default (set a strong random `ADMIN_PASSWORD` in `.env` for remote servers).

### Option 2: Run from Source (Node.js `>= 22.13.0`)

```bash
git clone https://github.com/kuk-888/aws-quick2api.git
cd aws-quick2api
npm install
cp .env.example .env
npm start
```

### Connect in 3 Steps

1. **Add an Account**: open `http://127.0.0.1:3456/dashboard`, set your admin password, and click **+ Add Credential** to finish the 2-step web OAuth wizard.
2. **Copy Your Key**: copy the auto-generated `sk-aq-...` key from **Sub-Keys** in the sidebar.
3. **Configure Your Client**: point Claude Code, Codex CLI, Cursor, or Cherry Studio to the matching endpoint:

| Endpoint | URL |
| :--- | :--- |
| **Web Console** | `http://127.0.0.1:3456/dashboard` |
| **OpenAI Clients (Base URL)** | `http://127.0.0.1:3456/v1` |
| **Anthropic / Claude Code (Base URL)** | `http://127.0.0.1:3456` |

<br>

<details>
<summary>Copy-Paste 3-Line Snippets for Claude Code & Codex CLI</summary>

**Claude Code (paste in terminal)**:

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:3456"
export ANTHROPIC_AUTH_TOKEN="<your sk-aq-... sub-key>"
claude --model quick-balanced
```

**Codex CLI (add to `~/.codex/config.toml` and export key)**:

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
export OPENAI_API_KEY="<your sk-aq-... sub-key>"
codex
```

</details>

<details>
<summary>Lossless Upgrades & One-Click Web Self-Update</summary>

All runtime state lives in `./data/` (credential pool `pool-state.json` mirrored to writable `.env`, sub-keys `gateway-keys.json`, model toggles, usage ledger, and metadata-only traces) so upgrades never lose accounts or settings:

- **One-Click Web Self-Update (Docker & Source, zero `docker.sock`)**: click the version pill in the Web Console → **Update & Restart** (enforces `SHA256SUMS.txt` + `depsHash` checks with 5-second crash auto-rollback and one-click manual rollback).
- **Docker CLI Upgrade**: keep `./.env` and `./data`, then run `docker compose pull && docker compose up -d`.
- **Source CLI Upgrade**: keep `.env` and `data/`, then run `git pull && npm ci && npm run build` and restart (`npm start` or `node dist/src/bootstrap.js`).
- **Build Locally**: comment out `image:` and uncomment `build: .` in `docker-compose.yml`, then run `docker compose up -d --build`.
- **One-time step when upgrading Docker from `<= v0.1.15`**: `v0.1.16+` runs as non-root UID/GID `1000:1000`; run `chown -R 1000:1000 data .env` once before upgrading.

</details>

---

## Adding Credentials

Open the Web Console (`http://127.0.0.1:3456/dashboard`) and click **+ Add Credential**:

1. **OAuth PKCE Wizard (Recommended · 90-day auto-refresh)**: follow the built-in 2-step wizard (Step 1 discovers your account's tenant/cell; Step 2 authorizes access and stores a 90-day refresh token).

![OAuth 2-Step Wizard](./docs/screenshots/oauth-wizard.png)

2. **Web Cookie Import (`Copy as cURL`)**: in a browser signed in to `quick.aws.com`, open DevTools (`F12`) → **Network** → right-click any `quick.aws.com` request → **Copy as cURL**, then paste it into the **Cookie Import** tab:

| Step 1: Copy as cURL | Step 2: Paste & Import |
| :---: | :---: |
| ![Copy as cURL](./docs/screenshots/cookie-step1-curl.png) | ![Cookie Import](./docs/screenshots/cookie-step2-import.png) |

---

## Model Mapping & Live Routing Observability

> [!NOTE]
> **Dynamic Server-Side Routing (2026-12 Upstream Adjustment)**: Underlying models are dynamically assigned server-side by AWS Quick based on mode, thread scope, account entitlement, and live policy, and **can change at any time without notice**. Prior to AWS Quick's **2026-12** upstream routing adjustment, `quick-fast`, `quick-balanced`, and `quick-opus55` (`scheduled` task-stream scope) historically tended to land on Haiku 5.5, Sonnet 5.5, and Opus 5.5 respectively (hence the preserved legacy model ID `quick-opus55`). No fixed model version is guaranteed — always verify the live routed model on your own account.

| Model ID | Mode / Scope | Default Effort | Historical Tendency (Not Guaranteed) | Best For |
| :--- | :--- | :--- | :--- | :--- |
| `quick-fast` | `fast` | `off` | Historically tended toward Haiku 5.5 pre-2026-12 (now dynamically routed upstream) | Fast everyday Q&A and high concurrency |
| **`quick-balanced`** | `balanced` | `off` | Historically tended toward Sonnet 5.5 pre-2026-12 (now dynamically routed upstream) | **Recommended Default**: daily Claude Code / IDE coding and tool workflows |
| `quick-balanced-think` | `balanced` | `medium` | Same as `balanced` tier (dynamically routed upstream) | Daily coding with extended thinking |
| `quick-smart` | `smart` | `off` | Dynamically routed by plan & live upstream policy (e.g. Sonnet 5 / Opus family) | Complex reasoning & architecture (verify live routed model per account) |
| `quick-smart-think` | `smart` | `high` | Same as `smart` tier (dynamically routed upstream) | Deep reasoning with high thinking effort |
| `quick-advanced` | `advanced` | `high` | Plan-dependent & dynamically routed upstream | Advanced workflows (hide in Console if unavailable on your plan) |
| **`quick-opus55`** | `smart` (`scheduled` task lane) | `off` (upgradeable) | Historically tended toward Opus 5.5 pre-2026-12 (legacy ID preserved; now dynamically routed upstream) | **Experimental (opt-in)**: routes via `scheduled` task-stream scope; hot-enable in Console or set `TASK_LANE_ENABLED=true`, see [task-lane-opus55.md](./docs/task-lane-opus55.md) |

> **How to Verify Your Account's Live Routed Model**:
> - **Web Console Trace Drawer**: inspect the **Routed Model** (`实际路由`) field on any request trace;
> - **HTTP Response Header**: every API response includes `x-quick-routed-model` (alongside `x-quick-mode` and `x-quick-effort`);
> - **Optional Thinking-Block Header**: with `SHOW_ROUTED_MODEL_IN_THINKING=true` (default), thinking turns show `routed=` / `routed≈` on line 1 (hot-toggleable to `always` or `false`);
> - **Live CLI Probe**: run `npm run probe:live` from the repository to probe live routed models across tiers and the task lane on your own accounts.

<br>

<details>
<summary>Model Aliases, Reasoning Effort Overrides & Routing Headers (Advanced)</summary>

- **Automatic Client Aliases**: accepts common Claude names (`claude-sonnet-4-6`, `claude-opus-4-6`, `claude-fable-5-2` / `fable`), Codex CLI models (`gpt-5-codex`, `gpt-5.1/5.2/5.3-codex*`, `codex-latest` → `quick-smart`; `codex-mini*` → `quick-fast`), and parenthetical hints (`quick-balanced(Sonnet)`, `quick-smart(max)`).
- **Per-Request Effort Overrides**: supports `off` / `low` / `medium` / `high` / `max` via `reasoning_effort`, `reasoning.effort`, `thinking.enabled`, `output_config.effort`, `enable_thinking`, `-max` suffixes, or bracket syntax (`quick-smart[effort=max]`).
- **Observability**: with `SHOW_ROUTED_MODEL_IN_THINKING=true` (default), thinking turns show `routed=` / `routed≈` while plain `effort=off` replies stay clean; every response includes `x-quick-mode`, `x-quick-effort`, `x-quick-routed-model` (on observed slots), OpenAI `system_fingerprint`, and console logs (hot-toggle `true` / `always` / `false`).

</details>

---

## Environment Variables

See [.env.example](./.env.example) for the full template. Most setups only need these **5 core variables** (many can also be hot-toggled in Console):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `3456` | Bind host and port (`0.0.0.0` inside Docker) |
| `ADMIN_PASSWORD` | - | Console password (**required on remote servers**; if unset, first-time setup is localhost-only) |
| `GATEWAY_TOKEN` | - | Optional bootstrap API key (leave unset to auto-generate a random `sk-aq-...` key; placeholders are rejected) |
| `INCOGNITO` | `true` | Native incognito mode (zero AWS cloud history; hot-toggleable). Set `false` on personal single-user instances for cross-disconnect cloud resume |
| `TASK_LANE_ENABLED` | `false` | Enable experimental `scheduled` task-lane route (exposes legacy model ID `quick-opus55`; underlying model is dynamically routed upstream; hot-toggleable in Console), see [task-lane-opus55.md](./docs/task-lane-opus55.md) |

<br>

<details>
<summary>All Advanced, Proxy & Security Environment Variables</summary>

| Variable | Default | Description |
| :--- | :--- | :--- |
| `ENABLE_DASHBOARD` | `true` | Enable Web Console (`false` disables all console routes) |
| `QUICK_TOKENS` | `local-outpost` | Upstream credentials (recommended: add via Console OAuth / Cookie wizard after startup) |
| `DISABLED_MODELS` | - | Comma-separated model IDs to hide (e.g. `quick-advanced` if unavailable on your plan) |
| `WEB_SEARCH_ENABLED` | `true` | Enable AWS Quick native web search |
| `SHOW_ROUTED_MODEL_IN_THINKING` | `true` | Thinking-block routed-model header (`true` on thinking turns / `always` / `false`; hot-toggleable) |
| `SANITIZE_CLIENT_SYSTEM_PROMPT` | `whitelist` | IDE prompt policy (hot-toggleable): `whitelist` (default: keeps plain chat verbatim while extracting only workspace/rule files from 11 heavy IDEs), `false` (minimal), `strip` (clean) |
| `TOOL_BRIDGE_MODE` | `auto` | Tool bridge transport mode (hot-toggleable): `auto` (default: OAuth native `putOutpost` MCP tool channel with automatic XML fallback for Web Cookie accounts), `native` (native Outpost MCP only), `xml` (legacy `<tool_call>` bridge) |
| `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` | - | Global default outbound proxy (respects IPv6/wildcard `NO_PROXY`; per-account HTTP/SOCKS5 proxies override in Console) |
| `ALLOW_CLOUD_SANDBOX_TOOLS` | `false` | Default-deny upstream cloud sandbox tools for multi-tenant isolation (opt-in only for single-tenant private setups) |
| `REDACT_UPSTREAM_ACCOUNT_PII` | `true` | Per-slot dynamic streaming redaction of upstream account email / distinctive name / 12-digit ID |
| `TRUST_PROXY` | `loopback` | Reverse-proxy IP trust policy: `loopback` / `private` / `cloudflare` / `all` / `off` or custom IPs/CIDRs |
| `MAX_INFLIGHT_PER_KEY` / `RATE_LIMIT_COOLDOWN_MAX_MS` | `4` / `300000` | Max concurrent requests per slot (`1–16`) and exponential 429 cooldown cap in ms (default 5 min) |
| `WARM_SESSION_TTL_MS` / `PARKED_WS_IDLE_TTL_MS` / `MAX_WARM_SESSIONS` | `3600000` / `3600000` / `256` | Warm session cache & parked 16-thread WS keepalive TTL (60 min direct OAuth; capped at 25 min for proxied/Cookie accounts) |
| `TASK_LANE_STATEFUL` / `TASK_LANE_AUTO_CLEANUP` / `TASK_LANE_ANCHOR_NAME` | `true` / `true` / `q2a-opus-anchor` | Experimental `quick-opus55` state & cleanup controls (**note: auto-cleanup also empties the account's cloud trash on AWS Quick**) |
| `TASK_LANE_ANCHOR_PROMPT` / `TASK_LANE_TOOL_SPEC_EVERY` / `PROACTIVE_WORKSPACE_TOOLS` / `TOOL_BRIDGE_EXTRA_NOTE` | default / `6` / `true` / - | Optional prompt & tool-bridge strategy overrides (all hot-configurable in Console → **Routing & Strategy**) |
| `AWS_QUICK_LOCALE` / `AWS_QUICK_APP_VERSION` | `en-US` / `1.2.4759` | Upstream locale and desktop version header override |
| `UPDATE_CHECK_REPO` / `DISABLE_SELF_UPDATE` | `kuk-888/aws-quick2api` / `false` | Release check repo (`off` to disable) and toggle to disable Web Console self-update endpoints |

</details>

---

## Architecture

```mermaid
flowchart LR
  C["OpenAI / Anthropic Clients<br/>Claude Code / Cursor / Cherry Studio / Cline"] -->|"HTTP / SSE"| G
  subgraph G["aws-quick2api (Node.js + TypeScript)"]
    A["Auth & Sub-Keys"] --> P["Protocol Layer<br/>OpenAI & Anthropic"]
    P --> E["Execution Engine"]
    W["Web Console (/dashboard)"] -.-> A
  end
  E -->|"Local Session (optional)"| O["Amazon Quick (macOS)"]
  E -->|"HTTPS / WSS (+ Optional Proxy)"| Q["AWS Quick Cloud"]
```

---

## Known Limitations

- **Sampling parameters (`temperature`, `top_p`, `max_tokens`, `seed`)**: Not enforced upstream; accepted for client compatibility and reported via response headers.
- **Structured JSON & `n > 1`**: Structured JSON output is soft-bridged across all three APIs; `n > 1` is unsupported and returns `400`.
- **Attachments**: Up to 10 images (PNG/JPG/WebP/GIF) and 5 PDF/document files per turn (up to 10 MB per file; full-resolution native out-of-band upload for OAuth / Cookie); audio is not supported yet.
- **Non-chat endpoints**: Embeddings, image generation, TTS, and Whisper are not supported.

---

## Community

- For bug reports and feature requests, open an issue on [GitHub Issues](https://github.com/kuk-888/aws-quick2api/issues).
- Join our [Telegram Community Group](https://t.me/+-2B2GA8qESpjYWZl) for discussions and support.
- Thanks to the [LINUX DO](https://linux.do) community for providing an open and friendly technical exchange platform.

---

## Acknowledgements

- Thanks to [**Jinxuans/AWS-Quick2API**](https://github.com/Jinxuans/AWS-Quick2API) (MIT) for open-sourcing the AWS Quick native Outpost MCP tool-calling protocol findings that inspired this gateway's native tool engine (see [NOTICE](./NOTICE)).

---

## Compliance & Disclaimer

Independent third-party open-source project intended strictly as an **OpenAI / Anthropic protocol compatibility & WebSocket / EventStream gateway study and personal self-hosting tool**, not affiliated with, authorized by, or endorsed by Amazon Web Services (AWS) or Anthropic. This repository provides no accounts, credentials, or proprietary binaries, and makes no guarantee regarding upstream availability or underlying model routing (actual routed models and quotas depend entirely on your own subscription and upstream policies). Authenticate exclusively with your own legitimate account and comply with upstream Terms of Service — do not use for commercial relay, resale, bulk registration, or any non-compliant purpose. Users assume full legal and compliance responsibility.

## License

[MIT](./LICENSE)
