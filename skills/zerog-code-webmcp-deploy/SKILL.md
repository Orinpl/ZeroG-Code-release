---
name: zerog-code-webmcp-deploy
description: End-to-end deployment and troubleshooting SOP for ZeroG Code Native Web MCP (v0.7.33+ / Remote Relay v1.3.0 / Chrome Extension v2.8.4): connects gemini.google.com Tasks mode (and Gemini mobile app or other Streamable HTTP MCP clients) to a user's local IDE workspace over a self-hosted HTTPS Remote Relay with OAuth 2.0/2.1 PKCE and an outbound SSE+POST reverse tunnel (zero inbound ports on the PC). Covers local readiness checks, idempotent VPS Remote Relay deployment/upgrade (including dynamic Harness MCP_INSTRUCTIONS), Caddy or Nginx HTTPS reverse proxy (custom domain or sslip.io), local tunnel & VS Code settings sync, Gemini Web Custom Apps OAuth binding, Task mode auto-switching, ToolAnnotations permission tuning, multi-PC support, and E2E verification. Use when the user asks to "部署 Web MCP", "配置 ZeroG Web MCP", "接入 Gemini 原生 MCP", "部署 Remote Relay MCP 网关", "绑定 Gemini 自定义应用", "让网页版 Gemini 调用本机工具", "deploy ZeroG Web MCP", or "setup Web MCP".
---

# ZeroG Code — Native Web MCP Deployment SOP

Deploys **ZeroG Code Native Web MCP** (`v0.7.33+`) so **Gemini Web (`gemini.google.com` 任务 / Tasks 模式)**, the **Gemini Mobile App**, or any standard **Streamable HTTP MCP (`2025-11-25`)** client can natively invoke **20 local IDE workspace tools** (plus Harness `get_context(bootstrap)` rules/skills/memory governance) on your computer — without exposing any inbound ports on your PC and without storing chat content or tool output on the VPS.

```text
gemini.google.com / Gemini App (or any Streamable HTTP MCP client)
    │
    │  HTTPS Streamable HTTP MCP (/mcp/<hostId>) + OAuth 2.0/2.1 PKCE
    ▼
Self-Hosted Linux VPS (Caddy / Nginx HTTPS -> ZeroG Remote Relay v1.3.0, port 18766)
    ▲
    │  Outbound SSE + Keep-Alive POST Reverse Tunnel (/api/mcp/host/*)
    │  (Zero inbound ports on PC; works behind NAT / corporate proxy)
    │
Local ZeroG Web Bridge (127.0.0.1:18765, harness/mcpRelayClient.mjs + safetyStore.mjs)
    ▲
    │  (Optional for IDE 🌐 Web Channel)
    ▼
VS Code / Cursor (ZeroG Code v0.7.33+) + Chrome MV3 Extension (v2.8.4+ silent background window + auto Tasks mode)
```

| Usage Mode | Components Required | How Tool Calls Work |
|---|---|---|
| **VS Code / Cursor 🌐 Web Channel (`/web`)** | Local Web Bridge + VPS Relay (`v1.3.0+`) + HTTPS + Chrome Ext (`v2.8.4+`) | **Pure Native MCP (no legacy `json:local-tool` ReAct)**: Chrome Ext switches Gemini Web to **任务 (Tasks)** mode first before selecting models or sending (no effort selector, no artificial 60k web context/compaction). VS Code sends a clean prompt + `[ZeroG Workspace: sid=...]` anchor; Gemini invokes all 20 native MCP tools inside a single turn, streaming tool cards & Ask-mode approvals back to VS Code, with automatic unwrapping of Gemini Web code links (`google.com/search?q=...`) back to clickable IDE jumps. If the Web MCP tunnel is offline, `/web-brain/send` blocks cleanly with HTTP `503`. |
| **Standalone Browser / Mobile Gemini App** | Local Web Bridge + VPS Relay (`v1.3.0+`) + HTTPS *(Chrome Ext NOT required)* | As long as your PC's Web Bridge is running, switch to **任务 (Tasks)** mode in Gemini Web (or open the Gemini Mobile App) and ask Gemini directly to read/search/edit your local workspace. |

---

## Prerequisites Checklist

Before starting, confirm these 4 items with the user (or probe automatically using `scripts/webmcp_setup.mjs`):

1. **Local Machine**:
   - Node.js `>= 18`
   - ZeroG Code `>= 0.7.33`, Web Bridge containing `harness/mcpRelayClient.mjs` & `harness/safetyStore.mjs`, Chrome MV3 Extension `>= 2.8.4`.
   - If not installed/upgraded yet, run the **`zerog-code-deploy`** skill first.
2. **Linux VPS (any cloud provider)**:
   - Public IPv4, Node.js `>= 18`, ports **`80`** (ACME HTTP-01) and **`443`** (HTTPS) open in both OS firewall (`ufw`/`firewalld`) and cloud security group / firewall rules.
   - *(Optional)* Port `18766` does **not** need to be exposed publicly once Caddy/Nginx proxies `443 -> 127.0.0.1:18766`.
3. **Public HTTPS Domain** *(REQUIRED by Gemini Web Custom Apps — plain HTTP or self-signed certs are rejected)*:
   - **Option A (Recommended)**: A custom domain with an `A` record pointing to `<VPS_IP>` (e.g., `mcp.yourdomain.com`).
   - **Option B (Zero-cost, no domain purchase)**: `sslip.io` wildcard DNS using hyphenated IPv4, e.g., `https://1-2-3-4.sslip.io` for IP `1.2.3.4`. *(If Let's Encrypt rate-limits `sslip.io`, Caddy automatically falls back to ZeroSSL or use a custom domain.)*
4. **Gemini Account**:
   - Personal Google account with **Keep Activity / Gemini 历史记录** enabled (turning it off hides Custom Apps).
   - Access to `Settings ⚙️ → Personal Intelligence (个性化智能服务) → Connected Apps (已关联的应用) → Custom Apps (自定义应用)` (direct URL: `https://gemini.google.com/apps`).

---

## Phase 1: Verify Local ZeroG Code & Web Bridge Readiness

Run the cross-platform diagnostic script (works on Windows, macOS, and Linux):

```bash
node "<skill-dir>/scripts/webmcp_setup.mjs" status
```

Verify:
- Local Web Bridge responds on `http://127.0.0.1:18765/web-mcp/status`.
- `~/.gemini/web-bridge/harness/mcpRelayClient.mjs` and `safetyStore.mjs` exist.
- `~/.gemini/web-bridge/chrome-extension/manifest.json` version is `>= 2.8.4`.

If anything is missing or older than `0.7.33` / `2.8.4`, run `skills/zerog-code-deploy/scripts/deploy.ps1 -UsePrebuilt -InstallSkill` (Windows) or `deploy.sh --install-skill` (macOS/Linux), then remind the user to:
1. Reload **ZeroG Code — Gemini Web Bridge** (`v2.8.4`) in `chrome://extensions/` and refresh open `gemini.google.com` tabs.
2. Run **`Developer: Reload Window`** in VS Code / Cursor.

---

## Phase 2: Deploy or Upgrade VPS Remote Relay (`v1.3.0+`)

> **Multi-PC Safety Rule**: If the user ALREADY has a running VPS Remote Relay (e.g., serving another computer), **probe it first before touching anything**! Adding a second PC requires **zero** VPS re-deployment when the Relay is already `v1.3.0+` and up to date.

### 2.1 Probe an Existing VPS First

```bash
node "<skill-dir>/scripts/webmcp_setup.mjs" probe-vps --url "https://<your-domain>"
```

- If `ok: true`, `version >= 1.3.0`, `mcpEnabled: true`, and OAuth discovery endpoints return `https://` URLs:
  - Check on the VPS that `/opt/zerog-remote-relay/mcpGateway.mjs` matches the latest repo version (containing: OAuth CSP `form-action 'self' https:`, explicit `ToolAnnotations` on all 20 tools, and dynamic `host.instructions` forwarding for Harness `get_context(bootstrap)` & code-location format rules).
  - If identical, **skip directly to Phase 4** (existing connected PCs stay online uninterrupted).
  - If `mcpGateway.mjs` / `server.mjs` is older, copy only the updated files to `/opt/zerog-remote-relay/` (preserving `config.json`, `users.json`, `mcp-hosts.json`, `relay-secret.key`) and run `sudo systemctl restart zerog-remote-relay`.

### 2.2 Fresh VPS Installation (systemd — Recommended)

Upload the `remote-relay/` folder from the ZeroG Code repository (`server.mjs`, `mcpGateway.mjs`, `deploy.sh`, `mobile/`) to the VPS, then run:

```bash
cd remote-relay
sudo PORT=18766 \
  PUBLIC_URL="https://<your-domain>" \
  ZEROG_RELAY_KEY="<replace-with-strong-random-key>" \
  bash deploy.sh
```

*(Alternative: Docker)*
```bash
docker build -t zerog-remote-relay .
docker run -d --name zerog-remote --restart unless-stopped \
  -p 127.0.0.1:18766:18766 \
  -v /opt/zerog-remote-relay:/data \
  -e ZEROG_RELAY_KEY="<replace-with-strong-random-key>" \
  -e PUBLIC_URL="https://<your-domain>" \
  -e ZEROG_USERS_FILE="/data/users.json" \
  -e ZEROG_SECRET_FILE="/data/relay-secret.key" \
  -e ZEROG_MCP_HOSTS_FILE="/data/mcp-hosts.json" \
  zerog-remote-relay
```

Optional multi-user accounts (hot-reloaded without restart): edit `/opt/zerog-remote-relay/users.json`:
```json
{
  "users": {
    "alice": { "password": "<strong-password>", "note": "Alice PC" }
  }
}
```

Verify locally on the VPS:
```bash
curl -fsS http://127.0.0.1:18766/api/health
# Expect: {"ok":true,"service":"zerog-remote-relay","version":"1.3.0",...,"mcpEnabled":true,...}
```

---

## Phase 3: Configure HTTPS Reverse Proxy on VPS

Ensure TCP ports `80` and `443` are open in the VPS firewall and cloud security group.

### Option A: Caddy (Recommended — Automatic HTTPS & SSE Streaming)

Install Caddy and write `/etc/caddy/Caddyfile`:

```caddyfile
<your-domain> {
    reverse_proxy 127.0.0.1:18766 {
        flush_interval -1
    }
}
```

Reload Caddy (`sudo systemctl reload caddy`). Caddy automatically provisions a valid TLS certificate and flushes SSE frames immediately.

### Option B: Nginx + Certbot (SSE-Safe)

Create `/etc/nginx/sites-available/zerog-relay`:

```nginx
server {
    listen 80;
    server_name <your-domain>;

    location / {
        proxy_pass http://127.0.0.1:18766;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;

        # Mandatory for persistent MCP & Remote SSE tunnels
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        chunked_transfer_encoding on;
    }
}
```

Enable the site and obtain a Let's Encrypt certificate:
```bash
sudo ln -sf /etc/nginx/sites-available/zerog-relay /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d <your-domain> --non-interactive --agree-tos -m <your-email> --redirect
```

### Verify Public HTTPS & OAuth Discovery

```bash
node "<skill-dir>/scripts/webmcp_setup.mjs" probe-vps --url "https://<your-domain>"
```

Confirm BOTH pass:
- `GET https://<your-domain>/api/health` → `mcpEnabled: true`, `version: "1.3.0"`
- `GET https://<your-domain>/.well-known/oauth-authorization-server` → `issuer`, `authorization_endpoint`, `token_endpoint`, and `registration_endpoint` all start with **`https://`** (NOT `http://`).

---

## Phase 4: Connect Local Machine's Web MCP Tunnel & Sync Editor Settings

### Option A: One-Shot Script (Recommended for AI Agents)

Connects local Web Bridge to the VPS, syncs non-sensitive `agyTabs.webMcp*` settings to VS Code / Cursor `settings.json` (so reloading VS Code never loses config), and prints the exclusive MCP URL (secrets are never written into `settings.json`):

```bash
# Using Relay Access Key:
node "<skill-dir>/scripts/webmcp_setup.mjs" configure \
  --relay-url "https://<your-domain>" \
  --public-url "https://<your-domain>" \
  --auth-mode key \
  --access-key "<ZEROG_RELAY_KEY>" \
  --sync-editor code,cursor

# Or using Multi-User Account (users.json):
node "<skill-dir>/scripts/webmcp_setup.mjs" configure \
  --relay-url "https://<your-domain>" \
  --public-url "https://<your-domain>" \
  --auth-mode user \
  --username "<user>" \
  --password "<pass>" \
  --sync-editor code,cursor
```

### Option B: Interactive UI Inside VS Code / Cursor

1. In a ZeroG Code chat tab, type **`/webmcp`** (or **`/remote`**, or click **`Remote`** in the status bar).
2. In the **VPS 中继服务器配置** card, fill `https://<your-domain>` and choose authentication (`独立账号密码` or `访问密钥`), then click **测试连通性** → **仅保存配置**.
3. Scroll to **🔌 Web MCP · 网页版 Gemini 原生调用本机工具**:
   - Check **启用 Web MCP 隧道**.
   - Fill **公网 HTTPS 域名** with `https://<your-domain>`.
   - Click **保存并应用 Web MCP 设置**.
4. Confirm the status indicator turns **green** (`Web MCP 隧道已在线 · 原生 MCP 就绪`) and note the machine's exclusive MCP URL:
   ```text
   https://<your-domain>/mcp/<hostId>
   ```

### Run End-to-End Public HTTPS MCP Verification (Before Binding Gemini)

```bash
node "<skill-dir>/scripts/webmcp_setup.mjs" verify
```

This tests the entire public chain (`initialize` checking Harness & code-location `instructions` → `tools/list` checking all 20 tools & `ToolAnnotations` → live `ws_info` round-trip to your local workspace). Only proceed to Phase 5 after `verify` exits `0`.

---

## Phase 5: Bind Custom App in Gemini Web (Manual OAuth Once per PC)

Guide the user through these 4 quick steps:

1. Open `https://gemini.google.com` → **Settings ⚙️** → **Personal Intelligence (`个性化智能服务`)** → **Connected Apps (`已关联的应用`)** → **Custom Apps (`自定义应用`)** → **Add Custom App (`添加自定义应用`)** *(or open `https://gemini.google.com/apps`)*.
2. Paste this machine's exclusive MCP URL into **MCP Server URL (`MCP 服务器网址`)** and leave auth settings at default (OAuth):
   ```text
   https://<your-domain>/mcp/<hostId>
   ```
3. Click **Next (`下一步`)** → accept the prompt → your VPS opens the **ZeroG Web MCP Authorization** consent page (confirm the Device Name and Host ID match this PC).
4. Authenticate using **any ONE** of the 3 options (leave the other boxes blank), then click **Confirm & Return to AI Client**:
   - **Option 1 (Fastest — MCP Token)**: Click **复制 Token** in VS Code `/webmcp` (or run `(Invoke-RestMethod http://127.0.0.1:18765/web-mcp/status).webMcp.mcpToken | Set-Clipboard` on Windows / `curl -s http://127.0.0.1:18765/web-mcp/status | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(d.webMcp.mcpToken)" | pbcopy` on macOS).
   - **Option 2 (Relay Access Key)**: Enter `ZEROG_RELAY_KEY`.
   - **Option 3 (Relay Account)**: Enter username + password from `users.json`.

> **Tip — Reduce Tool Permission Popups**:
> - All 14 read-only tools (`ws_info`, `get_context`, `read_file`, `list_dir`, `find_files`, `search_code`, `read_image`, `job_output`, `git_status`, `git_diff`, `git_log`, `mcp_list`, `confirm_action`, `web_subagent`) declare `readOnlyHint: true, destructiveHint: false` in `ToolAnnotations`.
> - In Gemini Web, open `Connected Apps → ZeroG Web MCP → Permissions / 查看权限` and batch-switch trusted read-only tools from **Always ask** to **Always allow**. *(Write/exec tools such as `edit_file`, `write_file`, `delete_file`, `run_command` may still prompt per Google's safety policy.)*

---

## Phase 6: Final Smoke Test, Multi-PC & Security Notes

### Live Smoke Test

1. **Direct Gemini Web / Mobile App test**: Open a new chat in `https://gemini.google.com/app`, switch the pill below the input box from **对话 (Chat)** to **任务 (Tasks)**, and send:
   > `调用 ws_info 看看我当前的工作区路径`
   - Expected: Gemini invokes `ws_info` natively and reports your local workspace path; VS Code `/webmcp` increments `累计远程工具调用`.
2. **VS Code 🌐 Web Channel test**:
   - Confirm Chrome Extension `ZeroG Code — Gemini Web Bridge` is `v2.8.4` in `chrome://extensions/` and refresh `gemini.google.com`.
   - Open a ZeroG Code tab, switch to a `🌐 Web` model (`/web`), and ask it to inspect a file in your workspace.
   - Expected: Chrome opens/reuses a dedicated unfocused background window, switches to **任务 (Tasks)** mode first before selecting the model, executes native MCP tools inside a single turn, streams tool cards cleanly to VS Code, and renders clickable code-location jump links (`file.ext:line`).

### Multi-PC Routing & Safety Guarantees

- **Unified Single-App Multi-Machine Routing (`Relay v1.4.0+`)**: Connect multiple computers to the same VPS Relay under the same Access Key or `users.json` account. You only need **ONE** Custom App bound in Gemini (`https://<your-domain>/mcp/<hostId>` or `https://<your-domain>/mcp/router`):
  - **`host_list`**: Lists all registered & online computers (`#1`, `#2`, `shortId`, persistent `alias`, `hostname`, OS, active workspace `cwd`, and current active target).
  - **`host_select(target="...", alias="...")`**: Switches the active target machine persistently across stateless Gemini Web turns (supports index `"1"`/`"2"`, `shortId`, `alias`, `deviceName`, or `"default"` to reset), and can assign friendly aliases (e.g., `"办公室电脑"`, `"家里台式机"`) or clean up stale offline entries (`removeOffline: true`).
  - **Per-call `host` parameter & IDE `sid@shortId` pinning**: Every workspace tool accepts an optional `host` argument for single-call cross-machine queries, while VS Code `/web` tabs automatically embed `sid@<shortId>` so IDE sessions always pin to the computer that sent the prompt.
- **Zero VPS Transcript Storage**: Tool outputs and chat content pass strictly in memory; only hashed host secrets & AES-256-GCM encrypted tokens are persisted in `/opt/zerog-remote-relay/mcp-hosts.json` (`0600`).
- **Automatic Local Safety Backups**: `edit_file` / `write_file` automatically create pre-write snapshots in `~/.gemini/web-bridge/.safety/snapshots/`; `delete_file` soft-deletes into `.safety/trash/`; every tool call is logged to `.safety/audit/YYYY-MM-DD.jsonl` (auto-pruned at 500 MB).
- **Instant Revocation**: Click **重置 MCP Token** in `/webmcp` (or `POST http://127.0.0.1:18765/web-mcp/rotate-token`) to immediately invalidate any existing Gemini binding.

---

## Troubleshooting Matrix

| Symptom | Root Cause | Fix |
|---|---|---|
| **Custom Apps (`自定义应用`) not visible in Gemini** | `Gemini 历史记录` (Keep Activity) disabled, Workspace enterprise account restriction, or region rollout | Enable Keep Activity, use a personal Google account, or check egress region. *(ZeroG Code `v0.7.31+` uses pure Native Web MCP and requires the tunnel online to use `🌐 Web` models.)* |
| **Gemini replies "MCP tools not mounted / 工具未挂载"** | Conversation started in **对话 (Chat)** mode instead of **任务 (Tasks)** mode, or Custom App toggled off | Switch the `对话 \| 任务` pill below Gemini's input box to **任务 (Tasks)** (automated by Chrome Ext `v2.8.3+`), verify Custom App is enabled at `https://gemini.google.com/apps`, and confirm `webmcp_setup.mjs verify` passes. |
| **Clicking a code link from Gemini Web opens Google Search instead of VS Code** | Gemini Web rewrites relative Markdown links into `google.com/search?q=<path>%23L<line>` | Upgrade ZeroG Code to `v0.7.33+` and Chrome Ext to `v2.8.4+` (adds Rule 7 backtick citation format in `MCP_INSTRUCTIONS` and automatically unwraps mangled `google.com/search` links in both Chrome Ext and VS Code). |
| **OAuth consent page hangs on submit / says `Authorization session expired` on second click** | Outdated VPS `mcpGateway.mjs` with `CSP form-action 'self'` blocking 302 redirect back to `https://oauth-redirect.googleusercontent.com` | Upgrade `/opt/zerog-remote-relay/mcpGateway.mjs` to latest `v1.3.0+` (which allows `form-action 'self' https:`), run `sudo systemctl restart zerog-remote-relay`, close tab, and re-initiate from Gemini. *(Consent nonces also expire after 10 minutes.)* |
| **Gemini asks permission on every read-only tool** | Outdated `mcpGateway.mjs` / `mcpRelayClient.mjs` missing `ToolAnnotations`, or Gemini cached old tool schemas | Upgrade both local Web Bridge and VPS `mcpGateway.mjs`, restart both services, and re-check `Connected Apps → Permissions` (or re-add the Custom App to refresh tool schemas). |
| **OAuth discovery returns `http://` URLs instead of `https://`** | Missing `X-Forwarded-Proto` header in Nginx or `trustProxy: false` | Set `"trustProxy": true` and `"mcpPublicUrl": "https://<your-domain>"` in `/opt/zerog-remote-relay/config.json`, ensure Nginx passes `X-Forwarded-Proto $scheme`, and restart Relay. |
| **Web MCP tunnel disconnects every ~60 seconds** | Reverse proxy buffering SSE or short read timeout | Use `flush_interval -1` in Caddy, or `proxy_buffering off; proxy_cache off; proxy_read_timeout 3600s;` in Nginx. |
| **Gemini returns `host_offline` or VS Code returns HTTP `503` on Web send** | Local Web Bridge stopped, tunnel disabled, or PC asleep | Restart local bridge (`~/.gemini/web-bridge/start-bridge.ps1` or `start-bridge.sh`, or VS Code `/restart-bridge`), and confirm `/webmcp` shows green **在线**. |
| **`/webmcp` missing from slash autocomplete or settings reset on reload** | Older VSIX build or `settings.json` not synced | Reinstall latest `zerog-code-0.7.33.vsix`, run `webmcp_setup.mjs configure --sync-editor code,cursor`, and reload VS Code. |
| **Chrome steals window focus or model picker shows bogus `GeminiCarbon`** | Chrome Extension `< v2.8.4` or old build | Update Chrome Extension to latest `v2.8.4` (dedicated unfocused background window, Task-first model discovery, clean overlay filter) and click **Reload ↻** in `chrome://extensions/`. |
