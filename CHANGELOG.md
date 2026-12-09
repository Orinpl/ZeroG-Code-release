# Changelog

## 0.7.33
- **MCP Code-Location Output Format & Web Link Click-to-Jump Fix (`web-bridge/harness/mcpRelayClient.mjs`, `web-bridge/server.mjs`, `web-bridge/chrome-extension/content.js`, `media/chat.js`, `src/chatPanel.js`)**:
  - **Explicit MCP & Session-Anchor Output Format Rules**: added a mandatory code-location citation rule to `MCP_INSTRUCTIONS` and `buildMcpSessionAnchor` instructing web models to cite local files via inline backticks (`` `relative/path/file.ext:line` `` / `` `relative/path/file.ext:start-end` ``) instead of Markdown hyperlinks (which Gemini Web rewrites into `https://www.google.com/search?q=...`), and formatted `read_file` headers with workspace-relative forward-slash paths.
  - **Automatic Unwrapping of Gemini Web Mangled Code Links (Chrome Extension `v2.8.4` + VS Code Webview)**: added `unwrapMangledWebCodeUrl` / `normalizeMangledWebCodeLinks` in `content.js` and `unwrapMangledWebCodeLink` in `media/chat.js` (both Markdown renderer and click handler) to automatically unwrap `https://www.google.com/search?q=<filePath>%23L<line>`, `google.com/url?q=...`, and `gemini.google.com/<filePath>` links back into native VS Code click-to-jump links (retroactively fixing previously saved web chat histories too, while keeping real web URLs external).
  - **Sub-Directory Workspace Jump Resolution**: updated `normalizeFsPath` to decode URL-encoded `%23L` line anchors and enhanced `_resolveOpenTargetPath` with an $O(1)$ up-to-3-level ancestor exact-path check so repo-root relative links (e.g. `Content/Script/...` or `Plugins/...` when opened inside `Content/Script`) jump directly to the file and line in VS Code.

## 0.7.32
- **Gemini Web Task Mode Refinements — Task-First Model Discovery/Switching, Clean Model List, No Effort & No Web Compaction (`web-bridge/chrome-extension/content.js`, `web-bridge/server.mjs`, `src/webBrainClient.js`, `src/chatPanel.js`, `media/chat.js`)**:
  - **Strict Task-Tab-First Ordering & Fixed Model Picker Capture (Chrome Extension `v2.8.3`)**: fixed `set_model` (`discover: true` and model switches), `send`, and initial auto-discovery to ALWAYS switch Gemini Web to the **任务 (Tasks)** tab first and wait for the Task-mode composer model selector to settle before opening the model menu; removed `bard-mode-switcher button` from `getOverlayMenuItems()` and filtered out concatenated header brand buttons (e.g. `GeminiCarbon`) across `content.js`, `server.mjs`, and `webBrainClient.js` so only real overlay model menu options are captured.
  - **Removed Effort (`thought_level`) in Web Task Mode**: Gemini Web Task mode does not expose thinking-level/effort tiers — stopped synthesizing `thought_level` for web models in `injectWebBrainModelOption`, hid the Effort pills and `· High` label in VS Code whenever a web model is selected, and stopped sending `webEffort` / reopening the dropdown for `思考等级` in `content.js`.
  - **Disabled Artificial Web Context Budget & Compaction in Task Mode**: hid the `🌐 ... / 60k` context budget pill, top-bar `#compactWebBtn`, `/usage` Web context/compact block, and `/sync` web-compact action; stopped proactive rollover `/compact` warnings in `server.mjs` and stopped auto-dumping prior CLI turns into Web Task prompts unless explicitly triggered via `/sync push`.

## 0.7.31
- **Pure Native Web MCP Simplification & Default Gemini Web Task Mode (`web-bridge/server.mjs`, `web-bridge/harness/`, `web-bridge/mcp-server.mjs`, `web-bridge/chrome-extension/`, `src/remotePanel.js`, `src/webBrainClient.js`, `src/chatPanel.js`, `extension.js`, `package.json`)**:
  - **Removed Legacy Dialog-Injection (`json:local-tool` ReAct) Path**: removed the prompt-injected `json:local-tool` protocol builder, ReAct step loop, truncated-JSON rescue, `GET /protocol` and `POST /ask` endpoints, `agyTabs.webMcpTransport` setting, and the transport mode selector in `/webmcp` (`remotePanel.js`). Web models now run exclusively on Native Web MCP; if the Web MCP tunnel is offline, `/web-brain/send` immediately blocks with HTTP 503 and prompts the user to connect `/webmcp`.
  - **Auto-Enable Gemini Web Task Mode (`任务`) by Default (Chrome Extension `v2.8.2`)**: added idempotent `对话 | 任务` (`Chat | Tasks`) segmented-control detection (`findWebTaskModePair`, `isTaskModeButtonActive`, `ensureWebTaskMode`) in `content.js`, automatically switching Gemini Web to **Task mode** (`webTaskMode: true`) when selecting a web model (`set_model`) and before/after model selection during `send` so Custom App MCP tools mount cleanly on fresh conversations.
  - **Streamlined Chrome Floating Panel**: removed legacy dialog-injection buttons (`注入协议`, `执行最新块`, `0额度纯工具/本地AGY`, `发选中文字`, `自闭环`) from `content.js`, keeping only connection status, model label, `独立后台窗`, `可信发送`, and `停止执行`.

## 0.7.30
- **Native Web MCP Harness Integration, Strict Session Binding & Reply Integrity (`web-bridge/server.mjs`, `web-bridge/harness/`, `remote-relay/mcpGateway.mjs`, `web-bridge/chrome-extension/`, `src/webBrainClient.js`, `src/chatPanel.js`, `media/chat.js`)**:
  - **One-Shot Harness Bootstrap & 3-Way Context Routing**: upgraded `get_context` with `kind="bootstrap"` (one-shot workspace + mode policy + deduplicated always-apply rules with neutralized body + 3-way Rules/Skills/Memory prompt routing with matched `SKILL.md` inlining + compact skill catalog + memory/MCP summary) and `kind="task"` (session goal/plan/touchedFiles/budget), plus `includeContent: true` on `rules`/`skills`/`memory`, auto-detection of global rules without frontmatter as always-apply, dynamic `MCP_INSTRUCTIONS` registration on Remote Relay, and automatic fallback to the bound task's prompt when `bootstrap` is called without an explicit `prompt`.
  - **Live Harness Runtime Governance in Native MCP**: wired duplicate `get_context`/`ws_info` short-circuit interception (preventing repeated context-query loops), Break-Loop circuit-breaker directives, mid-turn `⚡ Steer` real-time injection into MCP tool returns, and context-budget/rollover tracking directly into `handleIncomingRemoteMcpCall`.
  - **Strict Multi-Tab Session Binding & Cross-Talk Isolation (Chrome Extension `v2.8.1`)**: added persistent `sessionRegistry` / `shortSidIndex` in `server.mjs`, moved dedicated `Mcp-Session-Id` lookup ahead of `single_active` so idle/late MCP calls never hijack another newly opened tab, blocked late mutating calls on cancelled IDE turns, surfaced real `session: { bound, sessionId, shortSid, webChatUrl, matchedBy }` inside `ws_info` and `get_context`, anchored `sid` on follow-up MCP turns, fixed `navigateGeminiTab` navigation-completion race (`waitForTabNavigation` + `waitForBlankTabReady`), verified latest `<user-query>` against dispatched `prompt`/`sid` before scraping `<model-response>`, and detected Gemini's native MCP permission cards (`要允许 Gemini 使用` / `Let Gemini use`) to hold instead of prematurely terminating turns.
  - **Fixed Mid-Turn Reply Truncation in VS Code Webview**: flushed queued `requestAnimationFrame` Markdown renders via `finalizeAssistantBlock()` before tool-card transitions in `media/chat.js`, detected full-turn Markdown rewrites (Copy-button replacement) in `src/webBrainClient.js` via `replaceTurnBlocks: true` instead of slicing mid-sentence at stale `blockStart`, and extracted all top-level non-thought `<message-content>` blocks in `content.js`.

## 0.7.29
- **Native Web MCP Gateway & Dual-Transport Web Channel (`remote-relay/mcpGateway.mjs`, `remote-relay/server.mjs`, `web-bridge/harness/mcpRelayClient.mjs`, `web-bridge/harness/safetyStore.mjs`, `web-bridge/server.mjs`, `web-bridge/chrome-extension/`, `src/remotePanel.js`, `src/webBrainClient.js`, `src/chatPanel.js`)**:
  - **Self-Hosted Remote Relay v1.3.0 MCP Gateway**: added zero-dependency Streamable HTTP (`2025-11-25`) `/mcp/<hostId>` endpoint with persistent `Mcp-Session-Id`, OAuth 2.0/2.1 + PKCE discovery (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize` consent page, `/oauth/token`), and outbound SSE + POST reverse tunnel (`/api/mcp/host/*`) compatible with Node >= 18.
  - **4-Layer Multi-Tab Session Alignment & Native Tool Loop**: embedded outbound MCP tunnel client into local Web Bridge so VS Code sends clean prompts with a lightweight `[ZeroG Workspace: sid=...]` anchor while Gemini Web calls 20 local tools natively within a single turn (`ws_info`, `get_context`, `read_file`, `read_image`, `list_dir`, `find_files`, `search_code`, `edit_file`, `write_file`, `delete_file`, `run_command` sync/background, `job_output`, `git_status`, `git_diff`, `git_log`, `update_plan`, `mcp_list`, `mcp_call`, `web_subagent`, `confirm_action`), with synchronous-first Ask-mode VS Code approval (42s wait + `confirm_action` fallback) and automatic fallback to `json:local-tool` ReAct when offline.
  - **Local Safety Backups & Chrome Extension v2.8.0 MCP Lock**: added automatic pre-write file snapshots (`.safety/snapshots/`), reversible soft-delete trash (`.safety/trash/`), daily JSONL tool audit logs (500 MB auto-pruning), and `mcpInFlight` / `holdForMcp` synchronization in `background.js` & `content.js` to prevent premature turn completion while native MCP tools execute.
  - **VS Code `/webmcp` Management Panel**: added Web MCP tunnel status, transport mode switcher (`auto` / `mcp` / `react`), HTTPS public URL configuration, one-click MCP URL / Token copy, token rotation, startup auto-sync in `ZeroG Remote` panel, and `/webmcp` + `/remote` slash command autocomplete.
  - **OAuth CSP, Explicit `ToolAnnotations`, Silent Background Chrome Window & Web MCP Deployment Skill**: allowed HTTPS OAuth redirect targets in `/oauth/authorize` CSP `form-action`, added explicit MCP `ToolAnnotations` (`readOnlyHint` / `destructiveHint`) to all 20 Web MCP tools with Relay compatibility fallback, switched Chrome Extension `v2.8.0` to a dedicated unfocused background window (`silentBackground`) with model-menu race fixes, and added the reusable `skills/zerog-code-webmcp-deploy/` skill & cross-platform `scripts/webmcp_setup.mjs` verifier.

## 0.7.28
- **ZeroG Remote Mobile Parity & Relay Security Hardening (`src/chatPanel.js`, `src/remoteController.js`, `src/remotePanel.js`, `remote-relay/server.mjs`, `remote-relay/mobile/`)**:
  - **Core Interactive Parity**: added sticky ACP Elicitation interactive form tray (`elicitation/create` single/multi-choice, boolean, number, text with required validation & vibration alert), live `uiPrefs` syncing (`busySendMode` / `defaultShowThinking` / `autoApproveAll`), smart mid-turn `⚡ Steer` vs `⏳ Queue` composer controls with `⚡ Steer` timeline badges and attachment/image passthrough, 15s post-reply background task stall awareness (`定位任务` / `结束本轮`), true `@` workspace file attachment chips, and per-turn non-destructive `↩ 回滚` (`/rewind`) & `⑂ 分支` (`/fork`).
  - **Rich Mobile Rendering & Navigation**: upgraded mobile Markdown parser with horizontally scrollable GFM tables, streaming unclosed code fences, hidden `json:local-tool` protocol blocks, clickable `[File:Line]` code chips backed by an in-app **Code Snippet Viewer** (`readFileSnippet` + one-click `电脑打开`), full assistant reply copy button, rich tool cards (inline red/green Diff + `+N -M`, command/MCP/read outputs, red error boxes, `web_subagent` progress, distinct `cancelled` state), sticky pinned current-turn prompt bar with `‹`/`›` turn jumps, `/find` in-conversation search highlighting, and full-screen image lightbox with compressed thumbnails.
  - **Mobile Dashboards, Diagnostics, FTS5 History & Web Sync**: added live footer `#tpsChip` (`tok/s`) & Steam-style SVG `/tokenpanel` dashboard (`1h`/`60s`, Current Window/All Windows, multi-window Token Meter), `/usage` quota & local storage manager (`agy conversations` compact/undo/clean preview + fixed `webContextBudget.pct`), built-in `/ip` egress diagnostics & one-click `↻ 换连接` (plus quick actions on network/region error cards), `/mcp` server toggles & reconnect, 3-tab switcher (`已打开` / FTS5 `历史搜索` / `🌐 网页` `/sync` & `/pull` & Bridge restart), grouped CLI/Web model picker with `🌐 ⟳` sync, and 27 slash commands.
  - **Remote Relay v1.2.0 Security & Reliability Audit Fixes**: switched `accountToken` password fingerprint to username-bound HMAC-SHA256, enforced server-side revocation on host kick & `rotate-token`, isolated QR/pairCode sessions from stale account credentials, added `404` auto-reattach + retry, fixed `boot()` transient offline race, cleared stale tabs on multi-PC switch, added rate limiting & offline ghost client cleanup, escaped client labels in `remotePanel.js`, auto-created parent dirs for `ZEROG_SECRET_FILE`, and switched static mobile assets to `ETag` + `no-cache`.
- **Accurate Line-Level Edit Diffs & Full Un-Truncated Diff Snapshots (`src/diffUtils.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`)**:
  - **Host-Side Line Diff Before Truncation**: added `src/diffUtils.js` (`computeLineDiff` with prefix/suffix trimming + Myers $O((N+M)D)$ shortest edit script) and computed exact `+added / -removed` line counts and compact unified hunks (2 context lines, real `@@ -oldStart,oldCount +newStart,newCount @@` ranges) from full ACP `content[type="diff"]` snapshots before truncation—fixing inflated whole-file line counts on large files (and mirrored accurately into ZeroG Remote mobile diff cards).
  - **Bounded LRU Full-Diff Snapshot Cache (`DiffSnapshotCache`)**: retained full un-truncated before/after snapshots per tab in the extension host (capped at 60 entries / 16 MB, cleared on conversation reset, history reload, and panel dispose) so clicking `Diff` / `Open Diff` opens a complete VS Code side-by-side diff without shipping 128 KB blobs over webview IPC.
  - **Unified Inline Hunk Preview & Args/History Fallback**: rendered context lines (`.diff-line-ctx`) and hunk headers in inline diff previews, added line-level diff calculation for pending/permission `args` edits (`Target`/`Replacement`, `Edits[]`, `write_file`), and added a client-side fallback diff helper for legacy history replay updates.

## 0.7.27
- **Antigravity CLI `v1.5.22 – v1.5.25` ACP Parity (`src/acpClient.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`)**:
  - **Multi-Hunk `edit_file` Diff Preview**: preserved all `type: 'diff'` blocks from ACP `tool_call` / `session/request_permission` payloads (plus `args.Edits` fallback while in progress) into `diffs[]`, displaying hunk counts (`N edits +add -del`), per-hunk inline diff headers (`Edit i / N`), full multi-hunk side-by-side VS Code diff preview, and an `Open Diff` button directly inside permission cards.
  - **Native ACP `session/fork`**: added `AcpClient.forkSession()` and updated whole-session CLI forks in `_handleForkSession` to prefer native `session/fork` when advertised via `sessionCapabilities.fork`, while retaining local SQLite `forkSessionDb` for turn-truncated forks, in-place `/rewind`, and older CLI fallbacks.
  - **ACP `autoReview` Metadata Visibility**: added `AcpClient.supportsAutoReview()`, forwarded `_meta.antigravity.autoReview` (`decision`, `mode`, `trigger`) on both tool calls and permission requests (including Remote Control mirror state), and rendered subtle `Auto` / `Escalated` badges plus escalation trigger details on tool cards and permission cards.
  - **Lightweight `agy usage --output-format json` Quota Polling**: switched `fetchQuota` to prefer the `agy usage` subcommand (no conversation startup), automatically falling back to `agy -p /usage --output-format json` on older CLI versions.

## 0.7.26
- **Live Fluctuating EWMA + Short Sliding Window TPS & Real-Time Step Sync (`src/tokenMeter.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`)**:
  - **Responsive Live Decode Fluctuation**: shortened the live sliding window from `3.5s` to `1.5s` (min span `160ms`) and added **EWMA smoothing (`α = 0.38`)**, paired with a `120ms` leading + **trailing-edge** throttle in `broadcastTpsUpdateForKey` so short replies and segment tails are never dropped and `#tpsBadge` smoothly tracks real-time speed shifts.
  - **Per-Step Official `transcript.jsonl` Live Sync (`syncLatestOfficialStep`)**: on every `tool_call` and `turnFinished`, tail-reads the newly flushed `PLANNER_RESPONSE` (`output_tokens ÷ stepDuration`) to update `#tpsBadge` and the `60s` Steam chart in real time throughout multi-step thinking/tool loops (idempotent, `<0.2ms` tail read).
  - **Live Working Indicator States**: added an amber breathing `.is-thinking` state on `#tpsBadge` during thinking/tool pauses (clearly distinguishing active work from idle), tightened decay polling to `400ms`, and sped up `60s` chart redraw cadence to `420ms`.

## 0.7.25
- **Accurate Decode TPS Without Thought-Summary or TTFT Drag (`src/tokenMeter.js`, `src/chatPanel.js`)**:
  - Excluded compressed `agent_thought_chunk` summaries (~1/10th of raw thinking tokens) from live decode TPS and minute `activeMs` accumulation so thinking phases no longer pull reported speed down to `5–15 tok/s`.
  - Switched live `agent_message_chunk` measurement to pure inter-chunk decode rate (chunk 0 marks end of TTFT with `dtMs = 0`; chunks 1..N accumulate exact inter-chunk decode intervals into `liveDecodeMs` and `minBuckets`, eliminating prefill/TTFT dilution while preserving real ~80–110 tok/s streaming speeds).
  - Updated `recordTurnFinish` to prefer pure measured streaming decode TPS on text replies (falling back to official output ÷ model generation time on tool-only turns), updated `buildSpeed1hSeries` to prefer official `transcript.jsonl` step speeds during heavy tool-calling minutes instead of letting sparse live summaries overwrite them, refreshed `tokenMeterData` after turn completion, and bumped persisted cache key to `zerog.tpsHistoryV3`.

## 0.7.24
- **Per-Window Independent Token Speed (`tok/s`) & Accurate TPS Measurement (`src/tokenMeter.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`)**:
  - **Strict Per-Window Isolation**: refactored `LiveTpsTracker` to store per-session/per-tab streaming bursts, 60s tickers, and 1h minute buckets (`zerog.tpsHistoryV2`, automatically dropping stale `V1` cache), and switched `chatPanel.js` from global broadcast to per-window `broadcastTpsUpdateForKey` with seamless `migrateSessionKey` on new tabs and clean resets on session switches.
  - **Default Per-Window Speed Scope in `/tokenpanel`**: footer `#tpsBadge` always reflects the current window's own speed; `/tokenpanel` speed chart now defaults to **当前窗口** (`speedScope = 'tab'`) with a one-click **当前窗口 | 全部窗口** toggle (`speed1h` vs `speed1hGlobal`, weighted across streams so parallel tabs never double reported speed).
  - **Fixed `500 tok/s` Inflation**: eliminated the hardcoded `120ms` first-chunk duration on buffered/thought chunks (now uses real step elapsed time and pure decode rate `tokensAfterFirst / spanSec` for continuous streams), tracked `tool_call` / `tool_call_update` pauses so `recordTurnFinish` divides by actual model generation time (`wallTime - toolExecTime`) instead of text-only chunk duration, prevented double-counting `thoughtTokens` when `outputTokens` already includes them, and used the first trailing `GENERIC` event in transcript duration reconstruction.

## 0.7.23
- **Default Mid-Turn `⚡ Steer` Send Mode (`media/chat.js`, `media/chat.css`, `src/chatPanel.js`, `src/remoteController.js`, `extension.js`, `package.json`, `web-bridge/server.mjs`, `remote-relay/mobile/app.js`)**:
  - Added setting `agyTabs.busySendMode` (`"steer" | "queue"`, default `"steer"`) and `/steer [on|off|queue]` command with live cross-tab syncing: pressing `Enter` while the agent is still working now immediately injects the message into the running turn (ACP mid-turn steering for local `agy` CLI or Web ReAct steering for Gemini Web) instead of queuing it; press `Alt+Enter` while streaming to temporarily use the alternate mode (queue).
  - Updated composer visual feedback: displays an amber lightning `⚡` send button (`.send-btn.steering`) when typing mid-turn in Steer mode, renders steered messages immediately in the chat timeline with a `⚡ Steer` badge (`.user-card.is-steer`), and syncs steered messages cleanly between Desktop and ZeroG Remote mobile clients.
  - Hardened Steer reliability: unified `_buildCliPromptBlocks` so mid-turn CLI Steer carries code selections, unsaved editor buffers, and images; added seamless fallback to normal `_handleSendPrompt` when a turn ends right as Steer is submitted (plus a brief retry for Web Brain startup); and drained pending `task.steerQueue` before marking Web Brain turns `completed` so late mid-turn steers are never dropped.

## 0.7.22
- **Steam-Style Token Speed & Consumption Trend Dashboard (`/tokenpanel`) + Footer Live TPS (`src/tokenMeter.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`, `extension.js`, `package.json`)**:
  - **Real-Time Footer TPS Indicator (`#tpsBadge`)**: displays live streaming token generation speed (`tok/s`) right in the bottom composer toolbar with pulsing active indicator, smooth idle decay, tool-pause filtering, and one-click toggle to `/tokenpanel`.
  - **Steam-Style 1h Token Speed Chart (`/tokenpanel`, `#tokenPanelBtn`, `agyTabs.openTokenPanel`)**: combines a persistent cross-tab `LiveTpsTracker` (CJK/ASCII token estimation + turn-end calibration, saved in `globalState`) with `transcript.jsonl` parallel-step duration reconstruction to render a 60-minute Steam-style bar + smooth peak-curve SVG telemetry chart (`最近 1h` & `实时 60s` views, Current/Peak/Avg/Output KPIs, interactive hover crosshair & HUD tooltip).
  - **Migrated Token Usage Meter + Multi-Window Consumption Trend Chart**: moved the local `agy` Token Traffic Meter out of `/usage` into `/tokenpanel` (keeping a compact one-click jump card in `/usage`), added the `1h` window (`1h / 5h / 今日 / 7天 / 30天 / 全部`), and added an interactive stacked-bar + trend-curve chart (`总量 / 非缓存 / 输出`) with per-bucket hover breakdown.

## 0.7.21
- **Restore Zero-Prompt `⚡ Auto` Mode & Add `agyTabs.autoApproveAll` Setting (`src/chatPanel.js`, `media/chat.js`, `extension.js`, `package.json`)**:
  - Kept `clientAutoApprove = true` when switching to `⚡ Auto` (and on ACP session recovery / `current_mode_update`) even when `agy acp` advertises native sandboxed `auto` mode, eliminating repeated allowlist / outside-sandbox permission popups in Auto tabs (and setting `clientAutoApprove` synchronously before awaiting ACP RPC to prevent parallel-request races).
  - Added opt-out setting `agyTabs.autoApproveAll` (default `true`) with live configuration syncing (`syncAutoApproveSetting` + `_flushPendingPermissionsAuto`) and accurate mode popover labels (`⚡ Auto (Bypass)` vs `⚡ Auto (Sandboxed)` when set to `false`).
  - Preferred `allow_once` over `allow_always` when auto-approving or selecting the primary Allow button (`_pickAutoAllowOption`), preventing silent permanent mutations to the user's global allowlist.
- **Built-In VS Code Host Bridge MCP (`zerog-vscode`, `src/vscodeHostBridge.js`, `src/vscodeHostMcp.js`, `src/acpClient.js`, `src/chatPanel.js`, `extension.js`, `media/chat.js`, `package.json`)**:
  - Added a loopback-only authenticated VS Code Extension Host RPC bridge (`127.0.0.1:0` + 256-bit per-window Bearer token) injected into every ACP session (`session/new`, `session/load`, `session/resume`) via Electron's Node mode (`ELECTRON_RUN_AS_NODE=1`, zero external `node` PATH dependency).
  - Exposed four host-side MCP tools so agents can operate on the user's real interactive desktop when `agy`'s background shell is isolated on a hidden desktop:
    - `vscode_run_in_terminal`: runs commands in a visible VS Code Integrated Terminal with optional `wait=true` exit-code + stdout/stderr capture (PowerShell 5.1/7 & Bash/sh) and `keepOpen`.
    - `vscode_open_url`: opens `http://` / `https://` links in the user's default desktop browser via `vscode.env.openExternal`.
    - `vscode_open_file`: opens local files in the VS Code editor with optional 1-based `line` / `column` jump.
    - `vscode_notify`: displays VS Code info/warning/error notifications with optional interactive action buttons.
  - Surfaced `zerog-vscode` as a toggleable `built-in` server inside the `/mcp` panel and added settings `agyTabs.hostBridgeEnabled` (default `true`) and `agyTabs.hostBridgeRequireApproval` (default `false`).

## 0.7.20
- **On-Demand CLI Quota Fetching & Suppress Background Auto-Updater Console Popup (`src/chatPanel.js`, `src/acpClient.js`, `src/conversationsManager.js`)**:
  - Removed all background automatic `agy -p /usage` polling (tab initialization, auth reconnect, 60s mid-turn timer `_cliQuotaTimer`, and post-turn sync); CLI quota is now fetched **only** when opening the `/usage` panel (when empty or older than 2 minutes) or clicking manual refresh (`⟳`).
  - Added `AGY_CLI_DISABLE_AUTO_UPDATE=1` to child process `env` when ZeroG Code invokes `agy` (`fetchQuota`, `acpClient`, `conversationsManager`) so hidden background calls no longer trigger detached auto-updater console/Terminal window flashes on Windows while keeping manual `agy update` and interactive terminal auto-updates unaffected.
- **Restore `Orinpl` Publisher & Repository Migration (`package.json`, `DEPLOY.md`, `readme.md`, `scripts/setup.ps1`, `skills/zerog-code-deploy/`)**:
  - Restored publisher to `Orinpl` (`orinpl.zerog-code`) and updated repository links to `https://github.com/Orinpl/ZeroG-Code` and `https://github.com/Orinpl/ZeroG-Code-release`.
  - Added `orinplin99-maker.zerog-code` to legacy extension auto-cleanup lists in `setup.ps1`, `deploy.ps1`, and `deploy.sh`, and made extension ID verification case-insensitive in `deploy.sh`.

## 0.7.19
- **Built-in `agy` Egress IP & Network Diagnostics (`/ip`, `/net`, topbar globe button, Command Palette)**:
  - Added `src/networkDiag.js` to concurrently inspect proxy configuration (`HTTP(S)_PROXY` / system proxy / `settings.json`), AI/Google split-routing egress IP (`ip` / `loc` / `colo` + GeoIP ASN & city), general overseas comparison channel, direct CN baseline, Google Antigravity backend RTT (`daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `www.gstatic.com`), active `agy` process external connections, and recent 24h `acp-server-*.log` location rejection records (`Detected location: CN/HK`, `User location is not supported`).
  - Added the `/ip` (alias `/net`) popover panel (`#netPopover`) and topbar status button (`#netBtn`) with color-coded health indicators, split-routing explanation, click-to-copy IP, full report copy, clickable log jump, and one-click **↻ Reconnect (`reconnectAgyNetwork`)** to restart `agy acp` and reset stale HTTP/2 connections across open tabs.
  - Added Command Palette actions `ZeroG: Check agy Egress IP & Network (/ip)` (`agyTabs.checkNetwork`) and `ZeroG: Reconnect agy (Reset Connections)` (`agyTabs.reconnectAgy`).
  - Enhanced chat error banners: automatically attaches **Check Egress IP (`/ip`)** and **↻ Reconnect agy** quick-action buttons when region or network timeout errors occur.

## 0.7.18
- **Markdown Nested List & Ordered Numbering Fix (`media/chat.js`, `media/chat.css`, `remote-relay/mobile/app.js`, `remote-relay/mobile/app.css`)**:
  - **Fix Reset Ordered List Numbers (`1. / 1. / 1.`)**: replaced the flat single-level list loops in both desktop webview (`media/chat.js`) and mobile relay (`remote-relay/mobile/app.js`) with an indentation-aware stack parser that preserves `<ol start="...">` and `<li value="...">` across nested sub-lists, blank-line loose lists, indented continuation lines, and fenced code blocks.
  - **Proper Nested List Hierarchy**: indented sub-bullets / sub-numbered lists now nest cleanly inside their parent `<li>` with tightened nested list spacing (`li > ul, li > ol`).

## 0.7.17
- **Post-Reply Background Task Awareness & Non-Interactive ACP Safeguards (`media/chat.js`, `media/chat.css`, `src/chatPanel.js`, `src/acpClient.js`)**:
  - **Detect Post-Reply Waiting on Background Tasks**: tracks live turn stream activity and unfinished `in_progress` / background tool calls; when assistant output has stopped streaming for `15s` while `agy acp` keeps the turn open waiting for a lingering background task or subagent, the working indicator switches from misleading `Generating…` to an explicit `回复已输出 · 等待后台任务（<task>）` / `回复已输出 · 等待会话结束…` status with idle & total elapsed timers (automatically reverting if live streaming resumes).
  - **One-Click Locate & Finish Controls**: adds contextual `定位任务` (expands & scrolls to the hanging tool card with highlight) and `结束本轮` / `结束并发送队列` buttons directly in the working bar so users can cleanly cancel hung background tasks and flush queued prompts without guessing.
  - **Non-Interactive ACP Child Env Defaults**: sets `PAGER=cat`, `GIT_PAGER=cat`, and `GIT_TERMINAL_PROMPT=0` on the hidden `agy acp` process (unless overridden by `extraEnv`) to prevent CLI commands from hanging on interactive pagers or credential prompts.

## 0.7.16
- **Antigravity CLI (`agy` v1.5.18–v1.5.20) ACP & Productivity Upgrades (`src/chatPanel.js`, `src/conversationsManager.js`, `src/acpClient.js`, `src/tokenMeter.js`, `src/webBrainClient.js`, `src/webHistoryStore.js`, `extension.js`, `media/chat.js`, `media/chat.css`, `package.json`)**:
  - **P0 — ACP MCP Output Preservation, Cross-App Session Filtering & Live Editor Buffers**:
    - Updated `extractSlimToolExtras` (`src/chatPanel.js`) to preserve bounded tool output (`outputText`, up to 4 KB) for MCP and non-diff tools restored in `agy v1.5.19` alongside a compact 25-line preview for `read` tools, so expanding MCP tool cards shows live & replayed responses.
    - Updated `readLocalSessionsFast` (`src/chatPanel.js`) to filter `conversation_summaries.db` by `app_data_dir` and local `.db` presence, matching `agy v1.5.20` `session/list` isolation and avoiding `-32002` clicks on other apps' sessions.
    - Updated file attachment loading (`src/chatPanel.js`, `src/webBrainClient.js`) to read open VS Code `TextDocument` buffers (including unsaved dirty edits) before falling back to disk, leveraging `agy acp`'s attached-buffer support.
  - **P1 — `/resume` Full-Text Search (FTS5), Local Storage Manager & In-Conversation Navigation / Rewind**:
    - Added instant SQLite FTS5 full-text search across `conversations_fts` (`title`, `user_body`, `agent_body`) plus Web Brain history in `/resume` with highlighted match snippets (`searchLocalSessionsFts`, `searchWebHistorySessions`).
    - Added `src/conversationsManager.js` and a collapsible **Local storage (`agy conversations`)** panel inside `/usage` (plus `/storage` and a `💾 存储` button in `/resume`): displays total saved conversations & disk usage, largest sessions, one-click `agy conversations compact` / undo / delete-backups, and two-step dry-run-previewed `agy conversations clean`.
    - Added in-conversation search (`Ctrl+F` / `/find`), user-turn navigation (`Ctrl+Alt+[` / `Ctrl+Alt+]` and pinned-prompt `‹`/`›` arrows), and non-destructive in-place **↩ Rewind** (`/rewind`, user-card button, and right-click menu) that rewinds the current tab and loads the original prompt back into the composer without modifying workspace files or deleting the original session.
  - **P2 — Opt-In Isolation, CLI Auto-Compact Visualization & Thinking Preference (Zero Extra Quota by Default)**:
    - Added opt-in `agyTabs.acpProcessPerSession` (`--process-per-session`, default `false`) for isolated per-session worker processes and native editor HTTP MCP support.
    - Added opt-in `agyTabs.cliAutoCompactOverride` (`AGY_CLI_AUTO_COMPACT_OVERRIDE`, default `""` = CLI default) and CLI-aligned **Auto-compact threshold** visualization inside `/usage` (`Context window` threshold marker, checkpoint count from `tokenMeter.js`, quick CLI `/compact` button) and `/model` popover.
    - Added opt-in `agyTabs.defaultShowThinking` (default `false`) and `/thinking [on|off]` command to control whether thinking blocks stay expanded by default.

## 0.7.15
- **Restore User-Sent Images in CLI & Web Conversation History (`src/webHistoryStore.js`, `src/chatPanel.js`, `src/sessionFork.js`, `extension.js`, `media/chat.js`, `media/chat.css`)**:
  - **CLI History Image Rehydration (`readCliTranscriptUserMedia`, `ChatSessionPanel`)**: restores user-uploaded images from `<agyDataDir>/brain/<sessionId>/.system_generated/logs/transcript.jsonl` (`USER_INPUT.media` → `.user_uploaded/`) when `agy acp session/load` replays historical `user_message_chunk`s without native `image` blocks, with consecutive-user-turn splitting (`user_turn_boundary`), native-image deduping (`sawNativeImage`), and fast `webview.asWebviewUri` loading via `<agyDataDir>` added to `localResourceRoots`.
  - **Disk-Backed Web Brain Image Storage (`persistWebTurnImages`)**: persists up to 12 Web Brain images per turn (up to 20 MB each) under `<agyDataDir>/web_history/images/<sessionId>/` instead of dropping images over the previous ~1.1 MB inline JSON cap, while preserving full backward compatibility with legacy inline base64 turns.
  - **Fork Media Preservation (`forkSessionDb`)**: copies `<agyDataDir>/brain/<sourceSessionId>/.user_uploaded/` and `USER_INPUT` media index lines into the forked conversation directory so images survive `/fork` and `/resume` without double-counting Token Traffic Meter totals.
  - **Click-to-Zoom Image Lightbox (`openImageLightbox`)**: clicking any sent/replayed thumbnail in chat history opens a full-resolution lightbox preview with `Esc`/backdrop dismiss and one-click `在编辑器打开` for on-disk image files.
  - **Collapsed Failed Tool Calls by Default (`media/chat.js`)**: stopped auto-expanding failed tool cards with error boxes so repeated failed calls stay compact in the timeline (hover shows an error preview; click to expand full error details & arguments).

## 0.7.14
- **Local `agy` Token Traffic Meter (`/usage` & `/tokens`, `src/tokenMeter.js`, `src/chatPanel.js`, `media/chat.js`, `media/chat.css`)**:
  - **Incremental Transcript Scanner (`src/tokenMeter.js`)**: parses `<agyDataDir>/brain/*/.system_generated/logs/transcript.jsonl` with per-file `mtimeMs + size` caching and WAL-aware SQLite metadata lookup (`<agyDataDir>/conversation_summaries.db`), safely skipping partial in-flight JSON lines and capturing `CHECKPOINT` usage as `system/checkpoint`.
  - **Multi-Window Aggregation (`5h` / `今日` / `7天` / `30天` / `全部`)**: aggregates total calls, non-cached input, cache reads (with cache-hit rate %), output tokens, main vs. subagent call/token split, and custom agent breakdown (`agent_name`) for direct cross-checking against official 5-hour / weekly `/usage` quota limits.
  - **Interactive `/usage` Panel & `/tokens` Shortcut (`media/chat.js`, `media/chat.css`)**: expanded `/usage` popover with KPI summary cards, per-model proportional uncached/cached bars, sorting (`Total` / `Calls` / `Uncached`), effort-tier merging (`合并档位`), collapsible Top Conversations (click to open non-subagent sessions), and persisted local-log totals (`日志累计` + child subagent totals) inside `This conversation`.

## 0.7.13
- **Full Antigravity CLI (`agy` v1.5.11–v1.5.17) ACP Protocol & Interface Adaptation (`src/acpClient.js`, `src/chatPanel.js`, `src/webBrainClient.js`, `src/configPaths.js`, `extension.js`, `media/chat.js`, `media/chat.css`, `package.json`)**:
  - **ACP Elicitation Forms (`elicitation/create`)**: advertised `clientCapabilities.elicitation.form` during `initialize` (with dynamic extension version in `clientInfo`), routed server-to-client `elicitation/create` JSON-RPC requests (including subagent prompts) to interactive inline form cards (enum/oneOf, multi-select arrays, boolean, number, text with required validation, Submit/Decline/Cancel), and ensured automatic cancellation on turn abort, session switch, disconnect, or tab close.
  - **Fast Session Recovery (`session/resume`), `-32002` Error Code & Multi-Root `additionalDirectories`**: updated `isSessionNotFoundError` to handle JSON-RPC `-32002`; silent ACP session recovery now prefers `session/resume` (zero history replay) with automatic fallback to `session/load`, respects `getAgyDataDir()`, and forwards multi-root workspace folders / `extraSearchRoots` via `additionalDirectories` when advertised by `sessionCapabilities`.
  - **Native ACP `auto` Mode & Launch Options**: detects when ACP offers native sandboxed `auto` mode and applies it directly (falling back cleanly to `accept-edits` + client auto-approve when unavailable); added `agyTabs.acpSandbox` (`--sandbox`) and `agyTabs.acpAgent` (`--agent <name>`) settings with idle auto-restart on config change.
  - **Mid-Turn CLI Steering, Background Wakeups & Live Config Sync**: enabled queue bar **⚡ Steer** for running local `agy` CLI ACP turns (via mid-turn `session/prompt`); intercepted `config_option_update` notifications so `🌐 Web` models are preserved and models without adjustable thinking (e.g., Orchestrator / GPT-OSS) no longer receive fabricated `thought_level` pills; fixed post-turn background subagent/timer wakeup streaming; added `max` effort level support, mid-turn CLI model switch notices, and periodic `/usage` refresh during long CLI turns.
  - **Tool Diffs, Failure Errors, Plan Progress & Usage Polish**: preserved bounded ACP `diff` blocks and failed tool `errorText`/command `outputText` through `slimSessionUpdate`; merged partial `tool_call_update` payloads, styled `cancelled` calls distinctly from red `failed` calls, and auto-expanded failed tools with errors; upgraded task checklists with `N/M` progress, `done`/`skipped`/`failed` states, and post-turn auto-hide; added thought duration (`Thought for Ns`) and phase timers; fixed `/usage` countdowns for untouched `1970-01-01` buckets, `>=24h` `d h m` formatting, and non-auth handling of `GEMINI_API_KEY` / prepaid balance notices; added `~/.agents/skills` to default skill discovery.

## 0.7.12
- **ZeroG Remote — Mobile Viewing & Full Bidirectional Control via Self-Hosted VPS Relay (`src/remoteController.js`, `src/remotePanel.js`, `src/qrSvg.js`, `src/chatPanel.js`, `media/chat.js`, `extension.js`, `remote-relay/`, `remote-android/`)**:
  - **Self-Hosted Multi-User VPS Relay (`remote-relay/server.mjs`)**: zero-dependency Node.js (>= 18) SSE + JSON POST relay server with `deploy.sh` (systemd one-command installer), `Dockerfile`, Nginx/Caddy HTTPS reverse-proxy guides, shared Access Key (`ZEROG_RELAY_KEY`) and hot-reloaded multi-user credentials (`users.json`), strict room isolation, rate-limited 6-digit pairing codes, and purely in-memory transient forwarding (no chat transcripts written to disk).
  - **VS Code One-Click Control Panel & Status Bar Integration (`/remote`, `agyTabs.openRemotePanel`, `agyTabs.toggleRemote`)**: dedicated ZeroG Remote webview panel with one-click connect/disconnect, offline pure-JS SVG QR code generator (`src/qrSvg.js`), 6-digit pairing code, server health test, live full-control vs. read-only switch, connected mobile device list with kick/token-rotation controls, and VS Code `SecretStorage` for relay keys/passwords.
  - **Full Bidirectional Desktop ↔ Mobile Sync**: real-time streaming of all open tabs, thoughts, Markdown replies, tool calls, plans, and errors; mobile control supports sending prompts (with image uploads & `@` file search), queueing / `⚡ Steer` mid-run redirection, stopping turns, live tool permission approval/denial synced to desktop, model/effort/mode switching, tab management, and loading past conversations.
  - **Mobile PWA & Signed Android APK (`remote-relay/mobile/`, `remote-android/`, `dist/zerog-remote-1.0.0.apk`)**: zero-install responsive dark PWA plus a lightweight (~113 KB) native Android APK with configurable VPS server dialog, native gallery image chooser, native clipboard copy, vibration alerts on permission prompts, and share-link auto-pairing.

## 0.7.11
- **In-Plugin Antigravity (`agy`) Account Sign-In, Account Switching & Subtle Unauthenticated Hint (`src/acpClient.js`, `src/chatPanel.js`, `extension.js`, `package.json`, `media/chat.js`, `media/chat.css`)**:
  - Added documented ACP authentication RPC support (`authenticate` / `auth/login` and `logout` / `auth/logout`) and centralized auth state tracking across all open tabs (`ChatPanelManager`).
  - Added an unobtrusive compact auth hint pill (`#authHintBar`) directly above the composer when `agy` is detected as unauthenticated or missing, offering one-click browser OAuth sign-in, quick access to more login options (`▾`), live re-check (`↻`), and cancelable in-flight progress.
  - Added `/login` (with `/login business` and `/login terminal`), `/switch` (official `logout` + browser OAuth re-authentication with automatic quota cache clear, ACP restart, and tab reconnection), `/account` (floating account popover), and `/logout` slash commands, plus a quick account switch button in `/usage` and VS Code Command Palette commands (`agyTabs.switchAccount`, `agyTabs.logout`).
  - Preserved WebBrain history when opening saved web conversations while CLI is unauthenticated, and automatically re-detected auth state when an `agy acp --login` integrated terminal closes.

## 0.7.10
- **Accurate Web Context Budgeting & Proactive Rollover Fixes (`web-bridge/server.mjs`, `harness/taskState.mjs`, `src/webBrainClient.js`)**:
  - Fixed `charsDelta` in `runReActToolStep` (captured `currentStepText.length` before clearing it), accounted every turn's prompt & final reply (`turnDelta: 1` + `charsDelta`), and exposed `update_plan` in `buildSystemToolProtocol` while auto-backfilling `taskState.goal` from the first clean prompt.
  - Reset per-window context budget cleanly on `newChat: true` (preserving long-term `goal`/`plan`/`touchedFiles` when `preserveTaskState: true`), passive refusal rollovers, and manual `/compact`; added `GET /web-brain/context-budget` and `POST /web-brain/context-budget/reset`.
  - Fixed Proactive Rollover propagation (`poll.autoRolledOver` now includes `proactiveRolledOver`), restored original user prompt / prior analysis / `uiMode` in proactive rollover handoffs, allowed multiple rollovers in long tasks, and persisted rollover anchors (`recordAutoRolloverAnchor`) into local history with `compact_divider` cards.
- **Next-Gen `/compact`: Zero-Quota Lazy Switching, Lightweight Semantic Summarization & External History Archives (`src/webHistoryStore.js`, `src/chatPanel.js`, `media/chat.js`)**:
  - **Lazy Compact (default, `agyTabs.compactMode: "lazy"`)**: stages a structured handoff summary at zero main-model quota (surviving window reloads via `doc.pendingCompact`) and seamlessly switches to a fresh web window on the next real prompt; supports `/compact --now` / `--eager` for immediate switching.
  - **Dual-Engine Summarizer (`agyTabs.compactSummarizer: "auto" | "hydrogen" | "local"`)**: added `POST /web-brain/summarize-compact` to distill up to 32k chars of incremental history via a lightweight auto-closing background tab (`4 Hydrogen low`) with seamless fallback to deterministic compaction; configurable via `agyTabs.compactBudgetChars` (default `8000`) and `/compact --ai` / `--local`.
  - **Anti-Collapse Secondary Compaction & Externalized Archives**: persisted full `handoffMarkdown` on compact anchors so subsequent compactions never collapse to a short ack, and exported pre-compaction turns into `<agyDataDir>/web_history/archives/<sessionId>.vN.md` with an on-demand `read_file` pointer and clickable `查看归档` button on the divider card.
  - **Web Context Watermark UI**: displays live estimated Web window context usage (`🌐 used / 60k`) in the composer `#usageBadge` and `/usage` popover with 75%/90% amber/red warnings, `#compactWebBtn` highlight, and an inline `/compact` trigger; fixed `uiMode` forwarding and `unsyncedWebTurns` shrinking on `/compact`.

## 0.7.9
- **Web Chatbot Harness (`modes` / `approval` / `steer` / `loopGuard` / `taskState` / `contextRouter`)**:
  - Added modular `web-bridge/harness/` orchestration (`modes.mjs`, `contextRouter.mjs`, `loopGuard.mjs`, `subagentRoles.mjs`, `taskState.mjs`) enforcing `Ask` / `Accept edits` / `Plan` / `Auto` policies, Ask-mode write approval prompts, `update_plan` progress syncing, loop-guard circuit breaking, and proactive context rollover.
  - Added live **⚡ Steer** mid-run course-correction in the VS Code chat queue (`media/chat.js`, `src/chatPanel.js`, `src/webBrainClient.js`, `POST /web-brain/steer`).
- **Web-Only Session Fallback & Graceful Bridge Restart**:
  - Automatically opens a standalone Web-only session when `agy` CLI is not installed or not signed in (`src/chatPanel.js`).
  - Hardened `restartWebBridge` with native-only `POST /admin/shutdown`, port-release wait, `start-bridge.ps1 -Force`, and `/status` PID switch verification.
- **macOS/Linux Deployment & Local Bridge Origin Lock**:
  - Added `skills/zerog-code-deploy/scripts/deploy.sh`, `web-bridge/start-bridge.sh`, and `web-bridge/stop-bridge.sh` (with `web-bridge/harness/` deployment).
  - Tightened `web-bridge/server.mjs` CORS/origin checks (native no-Origin, `chrome-extension://`, `https://gemini.google.com`, plus configurable `allowedOrigins`) and enforced `application/json` on `POST` requests.
- **Optional trusted input (`chrome.debugger`) for the new Gemini UI (`v2.7.0` Chrome Extension, off by default)**:
  - The current Gemini page ignores `isTrusted=false` click and Enter events, so the Web channel could fill the composer but never send. Adds an explicit opt-in **可信发送** toggle (default OFF to avoid triggering Chrome debugger infobars or automation signals unless needed). When enabled, sends escalate on outcome: synthetic click first, one failed attempt upgrades to `chrome.debugger` (`Input.dispatchMouseEvent`, then `Input.dispatchKeyEvent`), one confirmed delivery on that composer signature makes trusted the default, and two consecutive trusted failures demote it back to probing. The profile is stored in `chrome.storage.local` and keyed by the composer signature, so a Gemini UI change re-probes automatically. Adds the `debugger` permission; Chrome shows its "debugging this browser" infobar while a send is in flight.
  - Panel header now reads its version from the manifest instead of a hard-coded string, and shows a `⚡可信发送` badge once the page is known to need trusted input.

## 0.7.8
- **Faster Parallel `web_subagent` Orchestration & Tab-Lag Protection (`v2.6.8` Chrome Extension + Web Bridge)**:
  - Lowered default `MAX_CONCURRENT_SUBAGENTS` from `3` to `2` (still configurable via `WEB_SUBAGENT_CONCURRENCY`) to prevent Chrome lag from excessive concurrent Gemini tabs while auto-closing finished tabs immediately (`web-bridge/server.mjs`).
  - Tuned `web_subagent` defaults to `effort: "low"` and `maxSteps: 4` (max `8`) and tightened `buildSubagentProtocol` search discipline (search symbols first, ban sequential full-file scans from line 1, mandatory re-read on truncated target sections, concise <=600-char structured summary).
  - Rewrote main collaboration prompts (`buildSystemToolProtocol` in `web-bridge/server.mjs` and `BOOT_PROMPT` in `web-bridge/chrome-extension/content.js`) with explicit dual-track routing (direct read for known single-point lookups vs. parallel `web_subagent` dispatch for cross-module/multi-layer investigations).
  - Added first-turn cross-module research hints (`detectMultiModuleResearchHint`) and a dynamic serial-lookup nudge (`readOnlyStreak >= 2`) in `runReActToolStep` to proactively switch prolonged serial searches to parallel subagents.
  - Hardened `parseToolCallsFromMarkdown` fallback matching so unlabeled JSON code blocks only trigger when placed at the end of a reply (<=80 trailing non-whitespace chars), preventing mid-response example JSON blocks from executing as local tool calls.

## 0.7.7
- **Compact Context & Switch to Fresh Web Window (`/compact`, `/compact-web`)**:
  - Added one-click context compaction (`src/webHistoryStore.js`, `src/chatPanel.js`, `media/chat.js`) to summarize long conversations within a strict character budget, preserve all local history turns, open a fresh Gemini Web chat window with clean handoff context, archive previous `webChatUrl` links, and render live `compact_divider` cards.
  - Added `agyTabs.memoryDir` setting (`src/configPaths.js`, `src/webBrainClient.js`) and `WEB_BRIDGE_MEMORY_DIR` env forwarding for explicit memory directory configuration.
- **On-Demand Lightweight Context (`get_context`) & Resilient Web Tool Execution (`v2.6.7` Chrome Extension + Web Bridge)**:
  - Slimmed first-turn Web collaboration protocol (`web-bridge/server.mjs`, `web-bridge/chrome-extension/content.js`) and introduced on-demand `get_context` (`rules`, `memory`, `skills`, `index`, `all`) with normalized `~/` paths, lightweight rule/memory indexing, and automatic rule-doc neutralization.
  - Added fair-share batch output budgeting with exact `startLine` continuation hints, partial read-only tool rescue on truncated streams, and lightweight auto-recovery for mid-conversation interruptions.

## 0.7.6
- **Resilient Web Error Auto-Retry (`v2.6.6` Chrome Extension + Web Bridge)**:
  - Added `TRANSIENT_ERROR_REPLY_RE` / `isTransientErrorReply` across `web-bridge/server.mjs` and `web-bridge/chrome-extension/content.js` to automatically catch transient Gemini Web error replies (e.g. `I encountered an error doing what you asked. Could you try again?`, `Something went wrong`, `There was an error generating a response`, Chinese equivalents, and blank replies) and retry up to 2 times with exponential backoff (2.5s / 4.5s) instead of terminating the turn; also rescues valid streamed tool blocks/long replies if replaced by an error message, and folds retry prompts cleanly during `/pull`.
  - Increased watchdog & browser-reported retryable step attempts from 1 to 2 with backoff (`nextDispatchAt`), and expanded `PAGE_ERROR_RE` toast detection.
- **User Manual Browser Window Isolation & Tab Stability (`v2.6.5`–`v2.6.6`)**:
  - Hard-isolated bridge-managed Gemini tabs (`isManagedTab` / `isBridgeOwnedTab`) from user-opened Chrome windows: new chats, continuations, `/pull`, `set_model`, `list_conversations`, and auto-close strictly reuse/close only idle bridge-owned tabs without hijacking or closing manual tabs.
  - Preserved user focus when working in a non-managed Gemini tab (background `WEB_TICK` parsing without focus stealing), added real-time tab liveness probes, serialized command routing (`commandChain` + `reservedTabIds`), fixed reverse-map cleanup in `bindSessionToTab`, and added idempotent content-script injection guards.
- **Web History `/pull` Merge, Compact Code Links & One-Click Bridge Restart**:
  - Added `ZeroG: Restart Local Web Bridge` command (`agyTabs.restartWebBridge`), `/restart-bridge` slash command, and sync popover action.
  - Improved `/pull` reverse-anchor turn alignment & missing-reply backfilling (`src/webHistoryStore.js`, `src/chatPanel.js`, `web-bridge/server.mjs`), switched Web protocol citations to backtick `path:line` links (avoiding Gemini Web rewriting relative Markdown links), and formatted code-location link labels cleanly as `FileName:Line`.

## 0.7.5
- **Explicit Configurable Paths (No Implicit Path Exploration) & Auto-Install `agy` CLI in Deploy Skill**:
  - Added centralized `src/configPaths.js` and explicit VS Code settings (`agyTabs.webBridgeScript`, `agyTabs.agyDataDir`, `agyTabs.mcpConfigPath`, `agyTabs.workspaceMcpPaths`, `agyTabs.skillDirs`, `agyTabs.rulesDir`, `agyTabs.extraSearchRoots`), eliminating implicit parent-directory climbing in `_resolveOpenTargetPath` (now opt-in via `agyTabs.extraSearchRoots`) and eliminating editor-extension directory scanning in `web-bridge/server.mjs` (replaced with explicit `WEB_BRIDGE_*` env vars, bundled `mcpManager.js`, and optional `bridge.config.json`).
  - Upgraded `skills/zerog-code-deploy/scripts/deploy.ps1` and `SKILL.md`: automatically installs Antigravity CLI (`agy`) via the official installer by default whenever missing (opt out with `-NoInstallAgy`), bundles shared MCP helpers into `~/.gemini/web-bridge/`, deploys all components before checking `agy` sign-in so new machines only need interactive browser login once, and updated `DEPLOY.md` & `readme.md`.

## 0.7.4
- **General-Purpose & Cross-Platform Refactoring**:
  - Removed developer-specific `~/.gemini/config/skills/agy-tabs-setup/...` lookup in `web-bridge/server.mjs` in favor of dynamic `mcpManager.js` resolution across `web-bridge/`, `../src/`, and installed VS Code / Cursor `orinplin99-maker.zerog-code-*` extensions.
  - Made `web-bridge/server.mjs` `run_command` cross-platform (`pwsh`/`powershell.exe` on Windows, `$SHELL`/`/bin/bash`/`/bin/sh` on macOS & Linux), added `$HOME` expansion in `resolveSafePath`, and added `~/.local/bin` & `~/.antigravity/bin` to `resolveAgyExecutable`.
  - Expanded directory skip lists across `src/chatPanel.js` (`@` search) and `web-bridge/server.mjs` (`find_files` / `nodeSearch`) to cover mainstream ecosystems (`dist`, `build`, `out`, `target`, `.next`, `.nuxt`, `.cache`, `coverage`, `__pycache__`, `.venv`, `venv`, `.gradle`, `Library`, `Temp`, `Obj`, etc.), merged VS Code `files.exclude` / `search.exclude` + new `agyTabs.searchExclude` setting & `WEB_BRIDGE_SKIP_DIRS` env var, added truncation notice to `list_dir`, fixed Windows drive-case relative paths in `find_files`, and prioritized open workspace roots before bounded parent fallback in `_resolveOpenTargetPath`.
  - Unified Skill discovery across `src/webBrainClient.js` and `web-bridge/server.mjs` (workspace `.agent/skills`, `.claude/skills`, `.gemini/skills` + global `~/.gemini/config/skills`, `~/.claude/skills`).
  - Changed `agyTabs.defaultModel` / `agyTabs.defaultEffort` defaults to `""` (follow `agy` CLI defaults instead of forcing legacy `gemini-4-argon`), made `/cli` pick the first available CLI model dynamically, added `agyTabs.webBridgePort` setting (default `18765`), and added a clear compatibility error in `src/sessionFork.js` when built-in `node:sqlite` is unavailable.
- **Sticky Pinned Current-Turn Prompt Bar & More Prominent User Prompt Cards**:
  - Added `#pinnedPromptBar` (`src/chatPanel.js`, `media/chat.js`, `media/chat.css`): when scrolling down past a turn's `.user-card`, the current turn's prompt (with `提问` badge, compact clickable file chips, image count tag, and up to 2 lines of prompt text) automatically pins below the topbar, smoothly pushes aside when transitioning to the next turn, and scrolls back to the full prompt card when clicked.
  - Enhanced `.user-card` visual contrast with an accent-tinted elevated surface, stronger border, 3.5px left `--accent` bar, subtle shadow, brighter file chips, and medium-weight 13.5px prompt typography.

## 0.7.3
- **Fix `Session not found` After Browsing Past Conversations Across Tabs & Add Silent ACP Self-Healing**:
  - Added reference-counted shared ACP session release (`_releaseAcpSession` in `src/chatPanel.js`, owner-checked `unregisterSession` & rollback on failed `loadSession` in `src/acpClient.js`): switching or closing a tab that previously loaded a session still open in another tab no longer calls `session/close` on the shared `agy acp` server and hands callback ownership back to the remaining tab.
  - Added automatic silent recovery (`_callAcpWithRecovery` / `_recoverAcpSession`) for `session/prompt`, `session/set_config_option`, and `session/set_mode`: if ACP reports `Session not found` (e.g. after MCP restart, ACP crash, or session eviction), the tab silently reloads the session without duplicating history in the webview, reapplies current model/thinking/mode settings, and retries once (or creates a fresh backing session for empty/web-only tabs with no `.db` on disk).
  - Separated logical `sessionId` from backing `acpSessionId` so pure-WebBrain history sessions that fall back to `newSession` switch cleanly to `/cli`, and serialized prompts/config changes behind in-flight `_sessionLoadPromise` to prevent history-load races.

## 0.7.2
- **Filter Out Non-Model `自动` / `Auto` Entry from Web Model Picker**:
  - Excluded the `自动` (`Auto`) router item from both `DEFAULT_WEB_SUBMODELS` and dynamically synced Gemini Web model options (`src/webBrainClient.js`), leaving only the 3 concrete Gemini Web models (`4 Neon`, `4 Carbon`, `4 Hydrogen`) and aligning the synced count notice in `src/chatPanel.js`.

## 0.7.1
- **Dynamic Gemini Web Model Sync & `4 Neon` Support**:
  - Updated `injectWebBrainModelOption` (`src/webBrainClient.js`) to dynamically render the live models discovered from `gemini.google.com` (`webModelState.availableOptions`) instead of a hardcoded list, extracting canonical model names (e.g. `4 Neon`, `4 Carbon`, `4 Hydrogen`, `自动`) from Gemini Web's updated two-line menu (`Deeper analysis / 4 Neon · 新`, `Code & complex work / 4 Carbon`, `日常帮助 / 4 Hydrogen`) so model switching and current-label detection match accurately.
  - Wired `syncWebModels` in `src/chatPanel.js` (`_handleSyncWebModels`) to call Web Bridge `/web-brain/models/sync`, refresh all open ZeroG tabs, and send `webModelsSynced` back to the `🌐 ⟳` button in the `/model` popover; also hydrated `webModelState` on session startup via `/status`.
  - Updated fallback defaults and `/web` toggle (`media/chat.js`, `src/webBrainClient.js`, `src/webHistoryStore.js`) from legacy `web:4 Argon` to dynamically pick the first concrete Web model (falling back to `web:4 Neon`), and added `Neon` recognition when importing conversations via `/pull`.

## 0.7.0
- **Rebranded to ZeroG Code** (`orinplin99-maker.zerog-code`):
  - Updated extension display name, command palette category (`ZeroG`), status bar label (`ZeroG`), welcome screen branding, output channel, and repository URLs to `https://github.com/orinplin99-maker/ZeroG-Code`.
  - Designed a brand-new **ZeroG Code** icon (`media/icon.png` + `media/icon.svg`) featuring a floating terminal prompt (`>_`) encircled by a zero-gravity cyan-to-violet orbital arc and dual-channel spark node.
  - Updated `scripts/setup.ps1` to automatically clean up the previous `orinpl.ccweb-for-antigravity` extension ID on upgrade while keeping existing `agyTabs.*` settings and keybindings intact.
  - Committed `src/mcpManager.js`, `src/mcpHttpBridge.js`, and MCP popover styles (`media/chat.css`) into the repository and stopped tracking legacy `.vsix` binaries under `dist/`.

## 0.6.3
- **Per-Session Isolated Cancel (No Longer Stops Other Running Web Sessions)**:
  - `cancelWebBrainTurn` (`webBrainClient.js`), `chatPanel.js` (`cancelPrompt` / `_startFreshConversation` / `_switchToSession` / `dispose`), and `/web-brain/cancel` (`server.mjs`) now strictly scope cancellation to the specific `requestId` / `sessionId` instead of broadcasting an empty `{}` cancel that terminated every active and queued Web session across all tabs.
  - Browser `cancel` commands now carry `sessionId` and `webChatUrl`, are skipped if the task was still `queued` or running local tools, and `background.js` / `content.js` (`v2.6.1`) verify the bound tab and `activeWatchState.reqId` instead of falling back to clicking Stop on another session's active tab.
- **True Serialized Sending (`串行发送`) + Multi-Tab Parallel Generation Without Queue Deadlocks**:
  - Replaced the global whole-generation queue lock (`generatingTask`) in `server.mjs` with a short **Send-phase handshake lock** (~1.5–2s until `content.js` reports `status: 'sent'`, capped at 10s) plus per-session step serialization: multiple chat tabs now send one after another within seconds instead of staying stuck in `⏳ 排队中` for minutes while another tab thinks or runs ReAct steps.
  - Fixed `background.js` (`v2.6.1`) `closeOtherSessionTabs` and tab-reuse logic so active/queued/tool-running sessions' Chrome tabs are never closed or hijacked by another session, added 2.2s round-robin tab activation across concurrent generating Gemini tabs so background tabs never stall on `requestAnimationFrame` throttling, and added fast-fail notification if a bound tab is manually closed.

## 0.6.2
- **Response Formatting Specification & Clickable Code Location Blue Links**:
  - Added mandatory response formatting rules in Web Bridge (`server.mjs`, `content.js`, `webBrainClient.js`) instructing Gemini Web to cite all files and line ranges as clickable Markdown blue links (`[FileName:Line](rel/path#Lline)` / `[FileName:Start-End](rel/path#Lstart-Lend)`).
  - Upgraded `chat.js` Markdown renderer to render `[label](path#Lline)` links, standalone inline code file/line tokens (`` `path/to/file.ts:42-58` ``, `` `file.ts:42` ``), bare `path/file.ext:line` spans, and Cursor-style code block headers (`42:58:src/app.ts`) as clickable blue links, while hiding raw `json:local-tool` protocol JSON blocks from prose.
  - Upgraded `chatPanel.js` `_handleOpenFile` + `normalizeFsPath` to support `:start-end` / `#Lstart-Lend` ranges, `~/` paths, ancestor project-root resolution (e.g. parent `Source/...` from a subdirectory workspace), workspace filename fallback lookup, binary file `vscode.open`, and centered line-range reveal.
  - Upgraded `content.js` `domToMarkdown` to preserve `<a href>`, `<strong>`, `<em>`, `<blockquote>`, and GFM `<table>` markup during streaming and history scraping.
- **Bidirectional Web ↔ Local Sync (`/sync` push & `/pull` web history import + seamless continuation)**:
  - Upgraded topbar Sync button into a bidirectional sync popover (`#syncPopover`) and added `/pull [url]` + `/sync pull` + `🌐 网页拉取` in `/resume`: browse live recent conversations directly from `gemini.google.com` sidebar (or paste any `gemini.google.com/app/<id>` URL), pull full multi-turn history into CCWeb (automatically stripping protocol headers & merging ReAct steps), and seamlessly continue that exact web conversation on either `🌐 Gemini Web` or local `/cli`.
  - Fixed `readCliTranscriptTurns` & `updateWebHistorySyncMeta` so interrupted/unanswered local turns are no longer skipped by `/sync`, and synced `webChatUrl` bindings survive window reloads.
- **Zero-Clutter Automatic Web Window Lifecycle (Chrome extension `v2.6.0` + `agyTabs.autoCloseWebTab`)**:
  - Automatically closes the managed Gemini Web tab after a turn/sync/pull completes and whenever closing a VS Code tab, starting `/new`, switching `/resume` sessions, or switching back to `/cli` (safely creating a blank `chrome://newtab/` first if it is the last browser tab so Chrome never exits, and evicting idle session tabs so multiple Gemini windows never pile up).
  - Continuing any conversation automatically reopens its bound `https://gemini.google.com/app/<chatId>` historical chat URL; added `chrome.alarms` + periodic MV3 Service Worker keepalive so the bridge stays online even with zero open Gemini tabs.

## 0.6.1
- **Uncap 🌐 Gemini Web tool steps & batch limits**: removed the local 8/12/16 step cap (`maxSteps: 0` unlimited by default) and the 5-tool-per-batch truncation (`executeBatch` now runs the full tool array with per-tool output caps and 48,000-char batch budget, `read_file` up to 1,200 lines, `search_code` up to 80 hits / 16,000 chars, `run_command` 16,000 chars, `mcp_call` 20,000 chars).
- **Prevent mid-task interruptions & false tool-limit stops**:
  - Updated Web Bridge protocol & follow-up reminders to explicitly forbid invoking Gemini Web's built-in cloud Python/Search sandbox on local paths (avoiding cloud `0 remaining` confusion), added `~` / `%USERPROFILE%` path expansion, lenient JSON tool-block parsing (trailing commas / unescaped Windows backslashes), and automatic new-turn continuation if the model mistakenly claims a tool limit.
  - Sanitized sensitive API keys/tokens in tool results before sending back to Gemini Web, and added mid-stream rescue (`bestText` / `bestStepText`) + automatic de-sensitized retry when Gemini Web's post-stream safety filter replaces a valid tool block or reply with a canned refusal.
  - Deduplicated unchanged active-editor file attachments across turns in the same Web session (`webBrainClient.js`), and hardened `stop-bridge.ps1` to stop orphaned Node processes listening on port `18765`.

## 0.6.0
- **One-click context sync to 🌐 Gemini Web** (topbar cloud-upload button or `/sync`): sends this conversation's not-yet-synced CLI turns (up to the last 30 turns, larger per-turn limits than the automatic switch sync) to the tab's bound Gemini Web conversation and asks it to confirm with a short summary. The selected model stays unchanged, the sync turn is not saved as a Web turn, and later switching to a Web model will not re-send the same turns.

## 0.5.9
- **Long thinking / slow tools no longer cut off** (Chrome extension `v2.5.1`): once the message appears in the Gemini conversation it is treated as sent, and the page keeps sending 15s heartbeats while thinking (up to 15 minutes) instead of failing after 60s; the 60s error now only fires when the message never got sent. `run_command` default timeout 45s → 180s (max 600s), `mcp_call` 25s → 180s, `search_code` 15s → 60s. Errors reported by a stale (not refreshed) content script now tell you to refresh the extension and Gemini tabs.
- **🌐 Gemini Web reliability (stuck turns, replies not returned, investigations stopping half-way)**:
  - Web Bridge now runs only one web generation at a time across all chat tabs (dispatching activates the bound Chrome tab, so concurrent tabs starved each other and their replies never came back); queued tabs show "⏳ 排队中" in the thinking block.
  - Reports are tagged with the step number; late/duplicate/stale reports are dropped instead of overwriting the current step. Browser acknowledges each command (re-dispatched once after 45s without ack), sends a heartbeat every 15s during long thinking, and a watchdog turns a silent task into a clear error after 5 minutes instead of spinning forever.
  - Local tools run in the background after the browser's completion report is answered immediately; completion reports retry up to 4 times; clipboard reads/writes have timeouts so a permission prompt can no longer block the completion report.
  - Completion waits for unclosed code fences to close; the tool-call parser also accepts unclosed fences, any fence language and unfenced trailing tool arrays.
  - Default tool budget raised to 12 steps per user message; the last step is forced to give a final/partial answer (listing what is left) instead of ending on an unexecuted tool block.

## 0.5.8
- **🌐 Gemini Web parity with local CLI (images, `/skills`, MCP tools, active investigation)**:
  - Forward pasted/attached VS Code screenshots (`images`) to Gemini Web (Chrome extension `v2.4.0` attaches via `paste` / `file input` / `drop`) and persist/replay them in `webHistoryStore.js` & `chat.js`.
  - Automatically detect `/skill-name` (e.g. `/code-review`) and inject `SKILL.md` + `scripts/` directory hints instead of letting Web Brain fail searching only the workspace directory.
  - Added `find_files`, `mcp_list`, and `mcp_call` tools to `LocalToolExecutor`, exposed `~/.gemini/config/skills`, `~/.gemini/config/rules`, and configured MCP servers in `buildSystemToolProtocol`, raised default ReAct cap to 8 steps, and injected a concise per-turn reset reminder so Turn 2+ proactively invokes local tools instead of hallucinating a tool limit.
  - Prevented `detectUsageLimitNotice` from mistaking assistant prose like "工具调用上限" for a Google quota warning.

## 0.5.7
- Fixed garbled 🌐 Gemini Web replies while streaming (e.g. a `json:local-tool` block split into broken code blocks / text with missing characters): web page text is not append-only (code blocks form mid-stream, and the final text is swapped for the raw Markdown from Gemini's Copy button), but deltas were appended by length. Now text is appended only when it extends what was rendered; otherwise the current reply block is replaced (`agent_message_replace`). Thoughts are only appended on prefix match.
- Web Bridge ignores usage reports from stale content scripts left in already-open tabs after the extension is reloaded (extension `v2.3.2`).

## 0.5.6
- Fixed Gemini Web limits: the usage page has no real `role=progressbar` (the matched one was the sidebar loading spinner), so the extension (`v2.3.1`) now parses the 「当前用量 / Current usage」(5-hour) and 「每周限额 / Weekly limit」 sections from page text, including used % and reset time, and shows the plan tier (e.g. `Gemini ULTRA`).
- Fixed intermittent web-turn errors: Web Bridge local tools (`search_code` / `run_command`) used `execSync` and blocked the bridge event loop for up to 15–45s, so VS Code polls timed out (`Request timeout`). Tools now run asynchronously, and the poll loop silently retries transient failures for up to 30s. The "web page not started" timeout was raised from 25s to 60s for long thinking.

## 0.5.5
- **🌐 Gemini Web 5-hour / Weekly limit progress bars in `/usage`**: the Chrome extension (`v2.3.0`) reads the real progress bars from `gemini.google.com/usage` (Settings → Usage limits) by DOM only, in a background tab that closes itself after reading (refresh throttled to once per 60s, re-read when cached data is older than 3 minutes or on ⟳). Local per-bridge message counts are kept as a compact secondary line.

## 0.5.4
- **🌐 Gemini Web usage in the `/usage` panel**: shows messages and input/output characters sent through the Web Bridge for the last 5 hours / today / last 7 days (per web model), plus any usage-limit notice detected on `gemini.google.com`. gemini.google.com has no public quota API, so these numbers are local bookkeeping (`~/.gemini/web-bridge/web_usage.json`).
- Chrome extension `v2.2.0`: long prompts are filled through a single `paste` event (fast for very large contexts), and replies are taken from Gemini's own **Copy** button as raw Markdown (tables/formulas preserved). The user's clipboard is read first and restored right after, and the DOM parser is used as fallback.

## 0.5.3
- **Account-Safe Pure ISOLATED DOM Mode & Persistent 1:1 `sessionId <-> Browser Tab` Continuous Chat**:
  - Removed `world: "MAIN"` `XHR/fetch` monkey-patching (`page-hook.js`) and `declarativeNetRequest` packet header rewriting to avoid Google account anti-automation risk, adding humanized random delays (`420~940ms` send jitter, `1.8~3.8s` ReAct step interval) and capping ReAct steps (`maxSteps = 5`).
  - Persisted `sessionId -> tabId` bindings in `chrome.storage.local` (`background.js` `v2.1.2`) and fixed `webBrainClient.js` so all messages inside the same VS Code chat tab stay continuously in the same Gemini Web conversation tab without opening new tabs, only switching/opening a new Gemini Web tab when opening a new VS Code chat tab (new `sessionId`).

## 0.5.2
- **Service Worker Pure HTTP `StreamGenerate` Engine + Network-Layer XHR Stream Interception (Zero Tab-Switch Loss)**:
  - Moved the primary `StreamGenerate` HTTP streaming client directly into the Chrome Extension Service Worker (`background.js` + `declarativeNetRequest` Origin/Referer header rule), eliminating DOM `requestAnimationFrame` freezing when switching Chrome tabs or minimizing the browser.
  - Upgraded `page-hook.js` (`world: "MAIN"`) to intercept `XMLHttpRequest` `progress`/`load` network streams directly instead of scraping DOM nodes, and disabled webpage `autoLoop` by default so the webpage widget never hijacks multi-step ReAct tool calls from VS Code.
  - Added per-`sessionId` `webChatUrl` + `webCursor` routing and full `transcript.jsonl` CLI context sync when switching to Web models mid-conversation.

## 0.5.1
- **Windowless In-Browser Direct HTTP (`StreamGenerate`) & Multi-Tab Independent Session Cursors (`[cId, rId, rcId]`)**:
  - Added `page-hook.js` (`world: "MAIN"`) to intercept and replay `gemini.google.com`'s internal `StreamGenerate` RPC directly via in-browser `fetch` (preserving real browser cookies, TLS fingerprint, and `x-goog-ext-*` model/thinking headers), with automatic DOM fallback to refresh templates when needed.
  - Bound each VS Code tab (`sessionId`) to its own persistent Gemini Web `[cId, rId, rcId]` conversation cursor in `webHistoryStore.js` and upgraded `server.mjs` to a concurrent `webTasks` map so multiple VS Code tabs maintain completely isolated conversations without switching or touching the browser UI window.
  - Fixed menu item visibility check (`getBoundingClientRect` instead of `offsetParent`) in `content.js` for `position: fixed` Angular Material model/effort menus.

## 0.5.0
- **1:1 Gemini Web Model & Thinking Level (`思考等级`) Alignment + Local History Persistence (`webHistoryStore.js`)**:
  - Aligned Web model options 1:1 with `gemini.google.com` (`🌐 Web · 4 Argon (代码与分析)`, `🌐 Web · 4 Carbon (高难任务)`, `🌐 Web · 4 Hydrogen (日常帮助)`, `🌐 Web · 3.5 Flash-Lite (快速解答)`).
  - Fixed two-level menu switching on `gemini.google.com` (first-level model selection + second-level `思考等级 ▸` submenu hover/click for `低 / 中 / 高`), and moved background polling into the Chrome Extension Service Worker (`background.js`) with IPC wakeup so switching models or streaming replies works with zero lag even when Chrome is covered by VS Code.
  - Added `webHistoryStore.js` to persist all Web Brain conversations (`userText`, `attachments`, `thoughts`, `tools`, `assistantText`, `webModelId`, `webEffort`) into `~/.gemini/antigravity-cli/web_history/<sessionId>.json` and `conversation_summaries.db`, so `/resume`, Welcome recent sessions, and `Developer: Reload Window` restore Web Brain conversations seamlessly.

## 0.4.9
- **Zero-Token Server-Side ReAct Loop (`json:local-tool`), Web Model & Effort Switching, Thoughts Streaming & MCP Server**:
  - Added support for selecting and switching browser `gemini.google.com` models (`🌐 Web · Argon`, `🌐 Web · Gemini Pro`, `🌐 Web · Gemini Flash`, plus dynamically discovered web menu options) and thinking effort (`/effort low|medium|high`) directly from the CCWeb model popover & slash commands.
  - Upgraded `server.mjs` with native zero-token `LocalToolExecutor` (`read_file`, `edit_file`, `write_file`, `search_code`, `list_dir`, `run_command`), batch `json:local-tool` array support, and multi-step server-side ReAct orchestration.
  - Synced Gemini Web's `model-thoughts` stream into CCWeb's `Thinking…` blocks, added automatic `newChat` reset on `/new`, and registered `mcp-server.mjs` (`gemini_web_ask`, `gemini_web_agent`).

## 0.4.8
- **Bidirectional Gemini Web Brain (`🌐 Gemini Web (外置大脑)`) & CLI Seamless Switching (`/web`, `/cli`)**:
  - Added `🌐 Gemini Web (外置大脑)` to the `/model` selector and added `/web` & `/cli` slash commands to switch seamlessly between browser `gemini.google.com` and local `agy` CLI models inside the same conversation tab, automatically syncing conversation context across switches.
  - Added `webBrainClient.js` for live streaming responses from `gemini.google.com` via the local Web Bridge (`127.0.0.1:18765`), with automatic multi-step local tool execution (`read_file`, `search_code`, `list_dir`, `edit_file`, `write_file`, `run_command`) and optional `agy acp` delegation.

## 0.4.7
- **Full MCP Support (`/mcp` panel, HTTP MCP protocol self-healing bridge, workspace `.mcp.json`)**:
  - Added `/mcp` command & topbar button to view all configured MCP servers (`stdio` & `http`, global & workspace), live connection status, and mounted tool schemas, with one-click **Enable / Disable**, **↻ Reconnect**, and **Config** editor shortcut.
  - Added `mcpHttpBridge.js` auto-healing bridge for Streamable HTTP MCP servers: fixes string JSON-RPC `id` responses, echoes `protocolVersion` during `initialize`, sends explicit `Content-Length` headers, and fails fast when a local editor/service is offline instead of stalling startup for 30s.
  - Automatically loads workspace `.mcp.json` / `.vscode/mcp.json` servers into ACP sessions and formats `call_mcp_tool` / `mcp_*` calls cleanly in the chat stream.

## 0.4.6
- Default model & thinking level set to **Gemini 4 Argon · High** (`agyTabs.defaultModel = "gemini-4-argon"`, `agyTabs.defaultEffort = "high"`), and re-applied automatically when restoring open tabs across VS Code restarts/reloads or resuming past conversations (`session/load` otherwise resets ACP options to Carbon/Medium/Default).

## 0.4.5
- ** ~20x faster past conversation loading & instant `/resume`**:
  - Switched `agy acp` from `--process-per-session` cold worker spawns (~2.7s per tab/load) to a pre-warmed shared multi-session ACP server (~18ms `session/new`, ~110ms `session/load`).
  - Added ~1ms SQLite fast-path (`conversation_summaries.db`) for `/resume` and Welcome recent sessions so history lists appear immediately.
  - Stripped unused multi-megabyte full-file snapshots (`content` / `rawOutput`) from `tool_call` updates (~70x smaller IPC payload), micro-batched history updates via `DocumentFragment`, deferred Markdown/thought rendering per block, lazily rendered collapsed `.tool-details` on expand, and fixed trailing history chunks being dropped after `session/load` resolves.
- **Added `/effort` command**: switch model thinking / effort level directly from the composer (`/effort`, `/effort low|medium|high|xhigh`, inline `/` autocomplete picker, and popover pills).

## 0.4.4
- Fixed `/resume` hiding recent conversations: agy is now spawned inside the workspace folder (it records its process cwd as the session workspace), and sessions recorded under the old extension-host cwd are still listed for the current workspace.

## 0.4.3
- Conversation Fork (Claude Code style): hover any user message (`⑂ Fork` / right-click `Fork conversation from here`) to branch prior context into a new tab with that message pre-filled in the composer; also added `/fork`, a topbar Fork button, a `Fork` button in `/resume` past sessions, and `CCWeb: Fork Conversation in New Tab`.

## 0.4.2
- Instant `/usage` panel: persist plan limits in VS Code `globalState`, pre-sync silently in the background on session start and after turns, and render cached quota immediately (stale-while-revalidate).

## 0.4.1
- Replaced extension icon with a new multi-tab editor + AI prompt (`>_`) badge generated via Nano Banana (256×256 transparent-corner PNG + matching tab bar SVG).

## 0.4.0
- Renamed to **CCWeb for Antigravity** (publisher `Orinpl`). It is an unofficial client for the Antigravity CLI.
- New icon.

## 0.3.0
- `/usage` panel: plan limits (5-hour and weekly) and this conversation's token totals.
- `/resume`: history grouped by date, with search and a history button in the top bar.
- Messages typed while the agent is working are queued and sent when the turn ends.
- Copy: per-message Copy button, right-click menu, and Ctrl+C on a selection.

## 0.2.x
- `/model` switches the model and thinking level. `Shift+Tab` cycles the permission mode only.
- Multi-tab chat over `agy acp`, editor context chips, `@` file mentions, permission cards, diffs.
