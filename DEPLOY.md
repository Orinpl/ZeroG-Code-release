# ZeroG Code 全栈部署与升级指南 (Deployment & Upgrade Guide)

本文档覆盖 **ZeroG Code** 全栈 5 大组件的安装、升级、Hermes 双引擎调优与端到端验证步骤：
1. **Antigravity CLI (`agy`)** — 本地 CLI 引擎底座
2. **Hermes Agent (`hermes acp`，可选双 CLI 引擎)** — 与 `agy` 独立并行、原生双向会话库转换、统一 Rules/Skills 分发，支持一键性能调优
3. **ZeroG Code 插件（VS Code / Cursor）** — 预打包文件 [`dist/zerog-code-0.7.41.vsix`](dist/zerog-code-0.7.41.vsix)
4. **本地 Web Bridge 守护进程 + MCP 服务** — [`web-bridge/`](web-bridge/)（运行于 `http://127.0.0.1:18765`）
5. **Chrome MV3 浏览器拓展（`ZeroG Code — Gemini Web Bridge`）** — 预打包文件 [`dist/zerog-code-chrome-extension-2.8.4.zip`](dist/zerog-code-chrome-extension-2.8.4.zip)（解压源码同见 [`web-bridge/chrome-extension/`](web-bridge/chrome-extension/)）

> 发布仓库（公开）：[https://github.com/Orinpl/ZeroG-Code-release](https://github.com/Orinpl/ZeroG-Code-release) · 源码仓库：[https://github.com/Orinpl/ZeroG-Code](https://github.com/Orinpl/ZeroG-Code)

---

## 一、环境前置要求

| 依赖 | 最低版本 / 说明 | 安装命令（Windows） |
|---|---|---|
| **Windows** | Windows 10 / 11（PowerShell 5.1 或 7+） | 系统自带 |
| **Node.js** | `>= 18`（运行 Web Bridge 与 MCP；推荐 VS Code 1.97+ / Node 22.5+ 以启用内置 `node:sqlite` 秒开历史与原生双向转换） | `winget install OpenJS.NodeJS.LTS` |
| **VS Code / Cursor** | VS Code `>= 1.85`（需 `code` 或 `cursor` 在 PATH） | 官网安装 |
| **Google Chrome** | 需登录可用 `https://gemini.google.com` 的账号（仅 Web 通道需要） | 官网安装 |
| **Antigravity CLI (`agy`)** | 需安装并完成浏览器登录（脚本缺失时默认自动安装） | `irm https://antigravity.google/cli/install.ps1 \| iex` |
| **Hermes Agent (`hermes`，可选)** | 如需开启 AGY + Hermes 双 CLI 引擎，需安装 Hermes Agent 并登录账号（如 `hermes auth add google-ai-ultra`） | Hermes 官网 / Microsoft Store / 安装脚本 |

> macOS / Linux 用官方 shell 安装器：`curl -fsSL https://antigravity.google/cli/install.sh | bash`，装到 `~/.local/bin/agy`；Node.js 用 `brew install node`。

---

## 二、预打包产物清单（开箱即用，无需编译）

克隆或下载本仓库后，可直接使用以下最新安装包：

| 产物路径 | 组件 | 版本 | 用途 |
|---|---|---|---|
| `dist/zerog-code-0.7.41.vsix` | ZeroG Code VS Code / Cursor 插件 | `0.7.41` | 离线安装到 VS Code / Cursor（Extension ID：`orinpl.zerog-code`） |
| `dist/zerog-code-chrome-extension-2.8.4.zip` | ZeroG Code — Gemini Web Bridge Chrome 拓展 | `2.8.4` | 解压后在 Chrome `chrome://extensions/` 加载 |
| `dist/zerog-remote-1.0.0.apk` | ZeroG Remote Android 手机客户端（可选） | `1.0.0` | 安装到 Android 手机，配合自建 `remote-relay/` 远程操控桌面会话 |
| `remote-relay/` | ZeroG Remote 自建 VPS 中继服务（可选） | `1.3.0` | 零依赖 Node.js 服务端（支持多用户 `users.json`、原生 Web MCP 网关与一键 `deploy.sh`） |
| `skills/zerog-code-deploy/` | AI Agent 全栈部署、升级与 Hermes 调优 Skill | 最新 | 交给 Antigravity / Hermes / Claude Code 一键部署、升级与调优 |
| `skills/zerog-code-webmcp-deploy/` | AI Agent 原生 Web MCP 部署 Skill | 最新 | 交给 AI Agent 部署 VPS Relay v1.3.0 + HTTPS 反代 + 本机出站隧道 + Gemini Custom App 绑定与端到端校验 |

---

## 三、全新部署方式（三选一）

### 方式 1：交给 AI Agent 全自动部署（最推荐）

1. 将仓库中的 [`skills/zerog-code-deploy/`](skills/zerog-code-deploy/) 目录复制到对应技能目录：
   - **Antigravity / Hermes（ZeroG 统一分发）**：`%USERPROFILE%\.gemini\config\skills\zerog-code-deploy`
   - **Claude Code**：`%USERPROFILE%\.claude\skills\zerog-code-deploy`
2. 直接对 AI 说：
   > **“帮我部署 ZeroG Code（含 Hermes 优化）”**（或把 `skills/zerog-code-deploy/SKILL.md` 发给 AI）
3. AI 会按 [`skills/zerog-code-deploy/SKILL.md`](skills/zerog-code-deploy/SKILL.md) 自动完成 Node.js / `agy` 检查、VSIX 安装、Web Bridge 启动、MCP 巡检注册、Hermes 性能配置调优，并引导你完成 Chrome 拓展加载与联通校验。

---

### 方式 2：Windows PowerShell 一键脚本部署（推荐）

在克隆好的 `ZeroG-Code` 仓库根目录执行：

```powershell
# 1. 标准全栈部署到 VS Code（缺少 agy 时自动安装 + 安装预打包 VSIX + 部署并启动 Web Bridge + 注册 MCP + 安装部署 Skill + 打开 Chrome 拓展目录）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -UsePrebuilt -InstallSkill -OpenChromeExt

# 2. 同时装入 VS Code 和 Cursor，并顺带应用 Hermes Google AI Ultra 性能优化配置：
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -Editor code,cursor -UsePrebuilt -InstallSkill -ConfigureHermes -OpenChromeExt

# 3. 从源码现编 VSIX 后全栈部署（去掉 -UsePrebuilt 即可）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -Editor code,cursor -InstallSkill -ConfigureHermes -OpenChromeExt
```

> **新机零前置保障**：`deploy.ps1` 检测到本机未安装 `agy` CLI 时会**自动调用官方安装脚本完成部署**，先把 VSIX、Web Bridge、Chrome 拓展和 MCP 全部落盘，最后再检测登录态；若刚装完尚未登录，只需在终端执行一次 `agy` 完成浏览器登录即可，无需重跑部署脚本。
>
> **安全升级保障**：`deploy.ps1` 会自动卸载历史旧 ID（`local.antigravity-tabs`、`orinpl.ccweb-for-antigravity`、`orinplin99-maker.zerog-code`）避免命令冲突，已规避 Node `[DEP0169]` stderr 误中断多编辑器安装的问题，更新前自动停止旧 Web Bridge，且**绝不覆盖**用户的 `state.json`、`web_usage.json`、`LOCAL_TOOL_INDEX.md` 和 `bridge.config.json`。

---

### 方式 2b：macOS / Linux 一键脚本部署

`deploy.ps1` 是 Windows 专用；macOS / Linux 用同目录下的 `deploy.sh`，步骤与参数一一对应：

```bash
# 标准全栈部署到 VS Code + Hermes 优化
./skills/zerog-code-deploy/scripts/deploy.sh --install-skill --configure-hermes

# 同时装入 VS Code 和 Cursor
./skills/zerog-code-deploy/scripts/deploy.sh --editor code,cursor --install-skill --configure-hermes
```

Web Bridge 在 macOS / Linux 上由 `web-bridge/start-bridge.sh` / `stop-bridge.sh` 管理（`nohup` 脱离终端，`Reload Window` 不会杀掉进程）：

```bash
~/.gemini/web-bridge/start-bridge.sh --cwd "$PWD"
~/.gemini/web-bridge/stop-bridge.sh
```

---

### 方式 3：纯手动离线部署（使用 `dist/` 预打包文件）

#### 1) 安装并登录 Antigravity CLI (`agy`)
```powershell
irm https://antigravity.google/cli/install.ps1 | iex
agy
```
按终端提示在浏览器完成登录后，可执行 `agy -p /usage --output-format json` 确认返回 `SUCCESS`。

#### 2) 安装 ZeroG Code 插件（VS Code / Cursor）
```powershell
# VS Code
code --install-extension .\dist\zerog-code-0.7.41.vsix --force

# Cursor（可选）
cursor --install-extension .\dist\zerog-code-0.7.41.vsix --force
```
也可在 VS Code 左侧 **Extensions** 面板右上角 `...` → **Install from VSIX...** 中选择 `dist/zerog-code-0.7.41.vsix`。

#### 3) 部署并启动本地 Web Bridge 与 MCP 服务
```powershell
$bridgeDst = "$env:USERPROFILE\.gemini\web-bridge"
New-Item -ItemType Directory -Force "$bridgeDst\chrome-extension" | Out-Null

# 复制 Web Bridge 核心脚本
Copy-Item .\web-bridge\server.mjs, .\web-bridge\mcp-server.mjs, .\web-bridge\start-bridge.ps1, .\web-bridge\stop-bridge.ps1, .\web-bridge\README.md $bridgeDst -Force

# 解压最新 Chrome 拓展包到运行时目录
Expand-Archive -Path .\dist\zerog-code-chrome-extension-2.8.4.zip -DestinationPath "$bridgeDst\chrome-extension" -Force

# 后台独立启动 Web Bridge（监听 127.0.0.1:18765，VS Code Reload Window 不会杀掉）
& "$bridgeDst\start-bridge.ps1"
```

在 `%USERPROFILE%\.gemini\config\mcp_config.json` 中注册 `gemini-web-agent`（若文件不存在可新建）：
```json
{
  "mcpServers": {
    "gemini-web-agent": {
      "command": "node",
      "args": [
        "C:\\Users\\<你的用户名>\\.gemini\\web-bridge\\mcp-server.mjs"
      ],
      "env": {
        "WEB_BRIDGE_PORT": "18765"
      }
    }
  }
}
```

---

## 三（升级）、已有环境的插件与全栈更新流程

已部署过 ZeroG Code 的机器后续升级，无需卸载重装，直接走 `-UpdateOnly` / `--update-only` 升级通道：

```powershell
# Windows：自动拉取最新代码（干净仓时 git pull --ff-only）+ 升级 VS Code & Cursor 插件 + 更新 Web Bridge & Chrome 拓展 + 同步 Skill
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -UpdateOnly -UsePrebuilt -Editor code,cursor

# Windows：仅更新插件（跳过 Web Bridge）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -UpdateOnly -UsePrebuilt -Editor code,cursor -SkipWebBridge

# Windows：更新插件并同步刷新 Hermes 性能配置
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -UpdateOnly -UsePrebuilt -Editor code,cursor -ConfigureHermes
```

```bash
# macOS / Linux：一键升级
./skills/zerog-code-deploy/scripts/deploy.sh --update-only --editor code,cursor
```

升级完成后只需两步生效：
1. 在 VS Code / Cursor 按 `Ctrl+Shift+P` 执行 **`Developer: Reload Window`**；
2. 若本次同时更新了 Chrome 拓展版本，在 `chrome://extensions/` 点击 **ZeroG Code — Gemini Web Bridge** 卡片上的 **刷新 ↻** 即可（无需重新加载目录）。

---

## 三（Hermes）、Hermes Agent 适配与性能调优

ZeroG Code `v0.7.40+` 原生支持 **AGY + Hermes 双 CLI 引擎**，内置以下加速与适配能力：
- **常驻预热 + SQLite 秒开**：后台常驻 `hermes acp` 与单槽 Standby 会话（`agyTabs.hermesKeepAlive`），打开历史会话直接只读 `%LOCALAPPDATA%\hermes\state.db` 秒出气泡（~15–25 ms），后台静默附着 ACP；
- **稳定 `zerog-vscode` MCP 指纹**：通过动态发现文件避免 VS Code 重载触发 Hermes gateway 反复重启全部 Editor MCP，并自动跳过不可达的本地 HTTP MCP；
- **原生双向会话库转换**：AGY ↔ Hermes 切换/同步直接互相写入原生数据库（AGY trajectory `.db` ↔ Hermes Gateway `session.mutate(import)`），0 Token 消耗且重载不丢；
- **统一 Rules / Skills 分发 & 审批治理**：`agyTabs.syncHarnessRulesAndSkills` 自动向 AGY 与 Hermes 分发同一套规则和技能，并通过 `agyTabs.hermesDefaultMode`、`agyTabs.hermesApprovalMode`、`agyTabs.hermesYoloMode` 控制权限与审批。

### 一键应用 Hermes Google AI Ultra 性能配置（强烈推荐）

完成 Hermes 登录（`hermes auth add google-ai-ultra`）后，执行：

```powershell
# 仅优化 Hermes 配置（不动插件和 Web Bridge）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -ConfigureHermes -SkipVsCode -SkipWebBridge -SkipAuthCheck
```

脚本会通过官方 `hermes config set`（Windows MSIX 环境自动优先调用直连 `agent-payload\bin\hermes.exe` 或用户态 Python，不手改 `config.yaml` 且避免提权触发 AppX `0x80070005`）写入以下已实测验证的高速配置：

| 配置项 | 目标值 | 性能收益 |
|---|---|---|
| `model.provider` / `model.default` / `model.base_url` | `google-ai-ultra` / `gemini-4-neon` / `https://generativelanguage.googleapis.com/v1beta` | 消除 Gateway 启动预热 `nous` 与 5s 超时探测；新建/预热会话直接落在 `gemini-4-neon`，省去额外 `set_model` RPC |
| `approvals.mode` | `smart` | 启用智能审批守卫 |
| `auxiliary.approval.*` | `google-ai-ultra` / `gemini-3.5-flash-lite` / `reasoning_effort: none` | **关键**：避免默认思考模型把审批小预算耗尽（`finish_reason=length` 100% 失败并白等 4.5s+），审批 2s 内一次通过 |
| `compression.prepare_ahead` + `auxiliary.compression.*` | `true` + `google-ai-ultra` / `gemini-4-hydrogen` / `low` | 上下文临近阈值前后台预压缩，减少主回复卡顿 |
| `auxiliary.background_review.*` | `enabled: true` / `google-ai-ultra` / `gemini-4-hydrogen` / `low` | 降低轮后复盘耗时（从 Neon 的 40–74s 大幅缩短）并节省 Neon 额度 |
| `auxiliary.vision.*` | `google-ai-ultra` / `gemini-4-hydrogen` / `low` | 看图直连 Google AI Ultra，不回退 `nous` |
| `auxiliary.title_generation.*` / `memory_query_rewrite.*` | `google-ai-ultra` / `gemini-3.5-flash-lite`（标题 `reasoning_effort: none`） | 会话起名与记忆检索改写秒出，0 回退 `nous` |

> **MCP 体检提示**：`deploy.ps1` / `deploy.sh` 会自动扫描 `~/.gemini/config/mcp_config.json` 中路径已失效的 stdio MCP 并发出 `[WARN]`，请将失效项设为 `"disabled": true`，避免每次开启 Hermes 会话触发 15s discovery 超时。

---

## 三（附加）、部署 Native Web MCP（让网页版 / 手机版 Gemini 原生调用本机工具）

如需开启 ZeroG Code 的 **Native Web MCP 网关**（单轮原生调用 20 个本机工具、零伪用户消息、支持多台电脑接入同一自建 VPS 中继）：

1. 将 [`skills/zerog-code-webmcp-deploy/`](skills/zerog-code-webmcp-deploy/) 复制到技能目录（运行 `deploy.ps1 -InstallSkill` 或 `deploy.sh --install-skill` 会自动一并安装）：
   - **Antigravity / Hermes**：`%USERPROFILE%\.gemini\config\skills\zerog-code-webmcp-deploy`
   - **Claude Code**：`%USERPROFILE%\.claude\skills\zerog-code-webmcp-deploy`
2. 直接对 AI 说 **“部署 ZeroG Web MCP”**（或参阅 [`skills/zerog-code-webmcp-deploy/SKILL.md`](skills/zerog-code-webmcp-deploy/SKILL.md)），并可使用内置跨平台脚本完成检测、配置与公网端到端校验：
   ```bash
   node ./skills/zerog-code-webmcp-deploy/scripts/webmcp_setup.mjs status
   node ./skills/zerog-code-webmcp-deploy/scripts/webmcp_setup.mjs probe-vps --url "https://<your-domain>"
   node ./skills/zerog-code-webmcp-deploy/scripts/webmcp_setup.mjs verify
   ```

---

## 四、加载 Chrome 浏览器拓展（Chrome 安全机制要求手动操作一次）

1. 在 Chrome 地址栏打开 `chrome://extensions/`。
2. 打开右上角 **开发者模式（Developer mode）**。
3. 点击左上角 **加载已解压的扩展程序（Load unpacked）**，选择：
   ```text
   %USERPROFILE%\.gemini\web-bridge\chrome-extension
   ```
   > 也可以把 `dist/zerog-code-chrome-extension-2.8.4.zip` 解压到任意固定目录后选择该目录。
   > 若此前已加载过旧版拓展，覆盖文件后只需在拓展卡片上点击 **刷新 ↻** 即可。
4. 在 Chrome 中打开 `https://gemini.google.com` 并确保已登录。

---

## 五、端到端验证

完成上述步骤后，运行以下校验命令：

```powershell
# 1. 验证 VS Code / Cursor 插件版本（应为 orinpl.zerog-code@0.7.40，且无旧版残留）
code --list-extensions --show-versions | Select-String "zerog-code|ccweb|antigravity-tabs"
cursor --list-extensions --show-versions | Select-String "zerog-code|ccweb|antigravity-tabs"

# 2. 验证本地 Web Bridge 与 Chrome 拓展实时握手
Invoke-RestMethod http://127.0.0.1:18765/status | Select-Object ok, browserOnline, cwd, version
```

预期正常输出：
- `orinpl.zerog-code@0.7.40`
- `ok: True` 且 `browserOnline: True`

随后在 VS Code / Cursor 中：
1. 按 `Ctrl+Shift+P` 执行 **`Developer: Reload Window`**。
2. 按 `Ctrl+Shift+Alt+N`（或点击底部状态栏 **`ZeroG`** 按钮）新建对话标签页。
3. 快速冒烟测试：
   - **AGY CLI 通道**：输入 `/usage` 或直接发送消息。
   - **Hermes CLI 通道**：切到 `✦ Hermes` 验证预热秒开与历史 SQLite 秒加载；尝试工具命令确认 smart approval 一次通过。
   - **网页双擎通道**：输入 `/web`（或在 `/model` 中选择 `🌐 Web · 4 Neon` / `4 Carbon` / `4 Hydrogen`），验证正常回复与本地工具调用。

---

## 六、开发者：从源码重新打包

仓库内置纯 PowerShell 打包脚本（无需 `npm`、`vsce` 或联网）：

```powershell
# 重新打包 VS Code / Cursor 插件 -> dist/zerog-code-<ver>.vsix
./scripts/build_vsix.ps1

# 重新打包 Chrome MV3 拓展 -> dist/zerog-code-chrome-extension-<ver>.zip
./scripts/build_chrome_ext.ps1
```

---

## 七、常见问题排查

| 现象 | 处理方法 |
|---|---|
| `browserOnline: False` | 检查 `chrome://extensions/` 中 **ZeroG Code — Gemini Web Bridge** 是否已启用且无 Service Worker 报错；点卡片上的 **刷新 ↻**，并刷新打开的 `gemini.google.com` 标签页。 |
| 端口 `18765` 异常或代码更新未生效 | 执行 `& "$env:USERPROFILE\.gemini\web-bridge\stop-bridge.ps1"` 后再执行 `& "$env:USERPROFILE\.gemini\web-bridge\start-bridge.ps1"`，查看日志 `%USERPROFILE%\.gemini\web-bridge\bridge.log`。 |
| `agy -p /usage` 报 `User location is not supported` | 网络出口地区限制问题，切换代理节点后重试。 |
| Hermes 切换会话慢、或智能审批频繁失败弹窗 | 升级 ZeroG Code 到 `>= 0.7.40`；禁用 `~/.gemini/config/mcp_config.json` 中路径不存在的 MCP；运行 `deploy.ps1 -ConfigureHermes -SkipVsCode -SkipWebBridge -SkipAuthCheck` 将审批/压缩/看图/默认模型切到 `google-ai-ultra` 高速配置。 |
| 希望 Gemini Web 了解私有项目结构 / Skill | 在 `%USERPROFILE%\.gemini\web-bridge\` 下新建 `LOCAL_TOOL_INDEX.md`（支持 `${WORKSPACE}` 占位符），`server.mjs` 会在 Web 首轮对话自动注入。 |
