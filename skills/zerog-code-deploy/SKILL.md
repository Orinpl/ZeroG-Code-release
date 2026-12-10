---
name: zerog-code-deploy
description: End-to-end deployment, upgrade, and Hermes Agent optimization skill for ZeroG Code (orinpl.zerog-code): verifies Node.js, auto-installs Antigravity CLI (agy), installs or upgrades the ZeroG Code VS Code / Cursor VSIX extension (dist/zerog-code-0.7.40.vsix), deploys & starts the local Gemini Web Bridge daemon (~/.gemini/web-bridge), registers the gemini-web-agent MCP server, optionally optimizes Hermes Agent config.yaml for Google AI Ultra (fast smart-approval, pre-compression, vision, title generation, and default model), and guides loading & verifying the Chrome MV3 extension (dist/zerog-code-chrome-extension-2.8.4.zip / web-bridge/chrome-extension). Use when the user asks to "deploy ZeroG Code", "部署 ZeroG Code", "更新 ZeroG Code", "升级 ZeroG Code 插件", "新电脑安装 ZeroG Code", "配置 Hermes 优化", "Hermes 接入 ZeroG Code", "安装 ZeroG Code 插件和浏览器拓展", or "fix ZeroG Code web bridge / chrome extension".
---

# ZeroG Code — Full-Stack Deployment, Upgrade & Hermes Adaptation SOP

Deploys and upgrades all five pillars of **ZeroG Code** on Windows / macOS / Linux from [https://github.com/Orinpl/ZeroG-Code-release](https://github.com/Orinpl/ZeroG-Code-release). **If `agy` CLI is not installed yet, `deploy.ps1` / `deploy.sh` automatically installs it via the official installer** before deploying the remaining components. For human-readable manual instructions, see [`DEPLOY.md`](../../DEPLOY.md).

| Component | Source / Prebuilt Package in Repo | Runtime Target |
|---|---|---|
| **Antigravity CLI (`agy`)** | Auto-installed when missing (`irm https://antigravity.google/cli/install.ps1 \| iex`) | `%LOCALAPPDATA%\agy\bin\agy.exe` (`~/.local/bin/agy`) |
| **Hermes Agent (`hermes acp`, optional)** | Dual-CLI engine supported natively (`v0.7.35+`); auto-detected & optimized via `-ConfigureHermes` / `--configure-hermes` | `%LOCALAPPDATA%\hermes\config.yaml` (`~/.hermes/config.yaml`) |
| **ZeroG Code Extension** | Prebuilt `dist/zerog-code-0.7.40.vsix` (source: repo root + `scripts/build_vsix.ps1`) | VS Code / Cursor (`orinpl.zerog-code`) |
| **Local Web Bridge + MCP** | `web-bridge/` (`server.mjs`, `mcp-server.mjs`, `*.ps1`/`*.sh`) + shared MCP helpers | `~/.gemini/web-bridge/` (`http://127.0.0.1:18765`) + `~/.gemini/config/mcp_config.json` |
| **Chrome MV3 Extension** | Prebuilt `dist/zerog-code-chrome-extension-2.8.4.zip` & unpacked `web-bridge/chrome-extension/` | `~/.gemini/web-bridge/chrome-extension/` (loaded unpacked in Chrome) |

---

## Step 1: Fresh Full-Stack Deploy OR One-Shot Upgrade

### A. Brand-New Machine / Full-Stack Deploy (Windows PowerShell)

```powershell
# 1. Standard full-stack deploy to VS Code (auto-installs agy + VSIX + Web Bridge + MCP + Skills + Chrome Ext)
& "<skill-dir>\scripts\deploy.ps1" -UsePrebuilt -InstallSkill -OpenChromeExt

# 2. Deploy into BOTH VS Code & Cursor AND optimize Hermes Agent (Google AI Ultra fast profile):
& "<skill-dir>\scripts\deploy.ps1" -Editor code,cursor -UsePrebuilt -InstallSkill -ConfigureHermes -OpenChromeExt

# 3. Standalone skill without local repo yet (clones ZeroG-Code-release automatically)
& "<skill-dir>\scripts\deploy.ps1" -AutoClone -UsePrebuilt -InstallSkill -ConfigureHermes
```

### B. Plugin & Runtime Upgrade Flow (Existing Installation)

Use `-UpdateOnly` (Windows) / `--update-only` (macOS/Linux) whenever upgrading ZeroG Code to a newer release:
- Fast-forward pulls the repo (`git pull --ff-only`) if it is a clean clone (or uses local files when dirty);
- Removes legacy extension IDs (`local.antigravity-tabs`, `orinpl.ccweb-for-antigravity`, `orinplin99-maker.zerog-code`) and upgrades `orinpl.zerog-code` across all requested editors (`-Editor code,cursor`);
- Cleanly stops and updates `~/.gemini/web-bridge/` + `chrome-extension/` while **preserving all user state/config** (`state.json`, `web_usage.json`, `LOCAL_TOOL_INDEX.md`, `bridge.config.json`, `mcp_config.json` user entries);
- Re-syncs `zerog-code-deploy` & `zerog-code-webmcp-deploy` skills (and ZeroG's unified `harnessSync` automatically keeps AGY & Hermes skills/rules in sync);
- Skips the slow `agy -p /usage` sign-in probe automatically.

```powershell
# Upgrade VS Code + Cursor plugin, Web Bridge, Chrome extension & skills in one shot
& "<skill-dir>\scripts\deploy.ps1" -UpdateOnly -UsePrebuilt -Editor code,cursor

# Upgrade AND also apply/refresh the Hermes fast-config profile:
& "<skill-dir>\scripts\deploy.ps1" -UpdateOnly -UsePrebuilt -Editor code,cursor -ConfigureHermes

# Upgrade Web Bridge & Chrome extension files only (skip VS Code VSIX)
& "<skill-dir>\scripts\deploy.ps1" -UpdateOnly -SkipVsCode
```

On **macOS / Linux**, use `deploy.sh` with kebab-case flags:

```bash
# Fresh full-stack deploy to VS Code + Cursor + Hermes optimization
"<skill-dir>/scripts/deploy.sh" --editor code,cursor --install-skill --configure-hermes --open-chrome-ext

# Upgrade existing installation (fast-forward pull + VSIX + Web Bridge + Chrome Ext + skills)
"<skill-dir>/scripts/deploy.sh" --update-only --editor code,cursor

# Upgrade + optimize Hermes config
"<skill-dir>/scripts/deploy.sh" --update-only --editor code,cursor --configure-hermes
```

### Interpret Exit Codes & Act

| Exit Code | Meaning | Required Agent Action |
|---|---|---|
| `0` | All components deployed/upgraded and `agy` signed in (or `-UpdateOnly`/`-SkipAuthCheck` used) | Proceed to **Step 2 (Hermes Check)**, **Step 3 (Chrome Extension)**, and **Step 4 (Verification)**. |
| `1` | Node.js `< 18` or missing | Ask user to install Node.js LTS (`winget install OpenJS.NodeJS.LTS` / `brew install node`), open a new terminal, and rerun. |
| `2` | `agy` CLI auto-install failed (or `-NoInstallAgy` was passed) | Check network/proxy, or ask user to run `irm https://antigravity.google/cli/install.ps1 \| iex`, then rerun. |
| `3` | **All components are already deployed**, but `agy` is not signed in yet | **Sign-in is interactive.** Ask user to run `agy` in a terminal (or VS Code Command Palette → `ZeroG: Sign In to Antigravity CLI (agy)`) to finish browser login; no need to re-run full deploy. (If output mentions `User location is not supported`, it is a network/region proxy issue.) |
| `4` | VSIX build / lookup failed | Verify `package.json` is valid JSON and `media/icon.png` exists, or verify `dist/zerog-code-*.vsix`. |
| `5` | VS Code / Cursor install verification failed | Check `code` / `cursor` is on PATH, or run `code --install-extension dist\zerog-code-0.7.40.vsix --force`. |
| `6` | Local Web Bridge failed to start | Inspect `~/.gemini/web-bridge/bridge.log` and check port `18765` conflicts. |
| `7` | `ZeroG-Code` repo not found | Pass `-RepoDir <path>` or rerun with `-AutoClone`. |

---

## Step 2: Hermes Agent Dual-Engine Adaptation & Performance Optimization

ZeroG Code `v0.7.40+` integrates **Hermes Agent (`hermes acp`)** as a first-class dual CLI engine alongside `agy`:
- **Built-in ZeroG Runtime Optimizations**: resident `hermes acp` daemon + single-slot pre-warmed standby session (`agyTabs.hermesKeepAlive: true`), local SQLite (`state.db`) instant first-paint history loading (~15–25 ms) with silent background ACP attach, deterministic `zerog-vscode` MCP fingerprint (no full Editor MCP restarts on VS Code reload), 120 ms TCP probe skipping unreachable local HTTP MCPs, native bidirectional AGY ↔ Hermes session DB conversion (0 tokens), unified Rules & Skills sync (`agyTabs.syncHarnessRulesAndSkills`), and live Hermes approval/YOLO controls (`agyTabs.hermesDefaultMode`, `agyTabs.hermesApprovalMode`, `agyTabs.hermesYoloMode`).

### Recommended Hermes Config Optimization (`-ConfigureHermes` / `--configure-hermes`)

If the user has Hermes Agent installed with a **Google AI Ultra** login (`hermes auth add google-ai-ultra`), run with `-ConfigureHermes` (or apply via official `hermes config set` — **never hand-edit `config.yaml`**):

| Hermes `config.yaml` Key | Optimized Value | Why It Matters |
|---|---|---|
| `model.provider` / `model.default` / `model.base_url` | `google-ai-ultra` / `gemini-4-neon` / `https://generativelanguage.googleapis.com/v1beta` | Eliminates startup `nous` warmup (2s) & 5s context-probe timeout; new/standby Hermes sessions spawn directly on `gemini-4-neon` (0 extra `set_model` RPC). |
| `approvals.mode` | `smart` | Enables LLM guardian auto-approval for flagged shell commands while keeping safety floors. |
| `auxiliary.approval.*` | `google-ai-ultra` / `gemini-3.5-flash-lite` / `reasoning_effort: none` | **Critical**: default reasoning models (`gemini-4-neon`) exhaust small approval budgets (`finish_reason=length`, 100% failure after 4.5s avg). `flash-lite` + `none` approves cleanly in ~2s with 0% escalation failures. |
| `compression.prepare_ahead` + `auxiliary.compression.*` | `true` + `google-ai-ultra` / `gemini-4-hydrogen` / `reasoning_effort: low` | Pre-computes context summaries in the background before hitting the compression threshold. |
| `auxiliary.background_review.*` | `enabled: true` / `google-ai-ultra` / `gemini-4-hydrogen` / `reasoning_effort: low` | Cuts post-turn background review latency (from 40–74s on Neon) and preserves Neon quota. |
| `auxiliary.vision.*` | `google-ai-ultra` / `gemini-4-hydrogen` / `reasoning_effort: low` | Routes screenshots/vision directly through Google AI Ultra instead of falling back to `nous`. |
| `auxiliary.title_generation.*` | `google-ai-ultra` / `gemini-3.5-flash-lite` / `reasoning_effort: none` | Instant session titling without burning Neon reasoning quota. |
| `auxiliary.memory_query_rewrite.*` | `google-ai-ultra` / `gemini-3.5-flash-lite` | Fast memory query rewriting well within the 8s timeout. |

### Hermes MCP & Windows MSIX Pitfalls to Avoid
- **Broken stdio MCP entries in `~/.gemini/config/mcp_config.json`**: `deploy.ps1` / `deploy.sh` now automatically warns if any enabled stdio MCP points to a missing local path — set `"disabled": true` on stale entries to prevent 15s Hermes discovery stalls on every session start.
- **Windows MSIX elevated shells**: never invoke `%LOCALAPPDATA%\Microsoft\WindowsApps\hermes.exe` from an elevated process (`0x80070005` kills active `hermes.exe acp` sessions across open editors). `deploy.ps1 -ConfigureHermes` automatically resolves the direct `agent-payload\bin\hermes.exe` (or user-local `%LOCALAPPDATA%\hermes\tools\python-*\python.exe`) instead.
- **Gateway warmup reload**: `auxiliary.*` settings apply live; `model.default` warmup applies on the next Hermes Gateway restart.

---

## Step 3: Load / Refresh the Chrome Extension (Manual — Required Once by Chrome Security)

Chrome does not allow silent script installation of unpacked extensions. Guide the user through these 4 quick steps (or run with `-OpenChromeExt` to open both Explorer and Chrome):

1. Open Chrome and visit `chrome://extensions/`.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and choose:
   ```text
   %USERPROFILE%\.gemini\web-bridge\chrome-extension
   ```
   *(macOS/Linux: `~/.gemini/web-bridge/chrome-extension`. If upgrading an existing installation, just click **Reload ↻** on the `ZeroG Code — Gemini Web Bridge` card.)*
4. Open `https://gemini.google.com` in Chrome and make sure you are signed in.

---

## Step 4: End-to-End Verification

Run these checks after deployment/upgrade:

```powershell
# 1. Verify VS Code & Cursor extension installed cleanly (no legacy IDs)
code --list-extensions --show-versions | Select-String "zerog-code|ccweb|antigravity-tabs"
cursor --list-extensions --show-versions | Select-String "zerog-code|ccweb|antigravity-tabs"

# 2. Verify Web Bridge + Chrome Extension live handshake
Invoke-RestMethod http://127.0.0.1:18765/status | Select-Object ok, browserOnline, cwd, version
```

Expected healthy result:
- `code` / `cursor` show `orinpl.zerog-code@0.7.40` (and no legacy `orinplin99-maker.zerog-code`, `orinpl.ccweb-for-antigravity`, or `local.antigravity-tabs`).
- `http://127.0.0.1:18765/status` returns `ok: True` and `browserOnline: True`.

Finally, instruct the user:
1. In VS Code / Cursor press `Ctrl+Shift+P` → **`Developer: Reload Window`**.
2. Press `Ctrl+Shift+Alt+N` (or click **`ZeroG`** in the bottom status bar) to open a tab.
3. Optional quick smoke test:
   - **AGY CLI channel**: send a message or run `/usage`
   - **Hermes CLI channel**: switch to `✦ Hermes` in the model/engine selector (opens pre-warmed standby tab instantly; `/resume` loads Hermes history via SQLite first-paint in ~20 ms)
   - **Web channel**: connect Native Web MCP via `/webmcp` (see `zerog-code-webmcp-deploy` skill), then run `/web` (or pick `🌐 Web · 4 Neon` / `4 Carbon` / `4 Hydrogen` in `/model`).

---

## Repackaging Artifacts (Maintainers)

```powershell
./scripts/build_vsix.ps1        # Outputs dist/zerog-code-<ver>.vsix
./scripts/build_chrome_ext.ps1  # Outputs dist/zerog-code-chrome-extension-<ver>.zip
```

---

## Common Troubleshooting

- **Chrome extension shows `browserOnline: False`**: Confirm `chrome://extensions/` has **ZeroG Code — Gemini Web Bridge** enabled with no Service Worker errors, click **Reload ↻** on the extension card, and refresh any open `gemini.google.com` tab.
- **Port `18765` stuck / stale Node process**: Run `& "$env:USERPROFILE\.gemini\web-bridge\stop-bridge.ps1"` followed by `& "$env:USERPROFILE\.gemini\web-bridge\start-bridge.ps1"`.
- **Hermes tabs slow to load or stuck on approval popups**: Confirm `orinpl.zerog-code` is `>= 0.7.40`, disable any dead stdio MCP entries in `~/.gemini/config/mcp_config.json`, and run `deploy.ps1 -ConfigureHermes -SkipVsCode -SkipWebBridge -SkipAuthCheck` to apply the `gemini-3.5-flash-lite` (`reasoning_effort: none`) approval & auxiliary profile.
- **Want custom project-specific shortcuts in Gemini Web**: Place a `LOCAL_TOOL_INDEX.md` inside `~/.gemini/web-bridge/`; `server.mjs` injects it automatically on the first Web turn (replacing `${WORKSPACE}` with the active workspace path).
