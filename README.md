# ZeroG Code — 官方发布仓库

<p align="center">
  <img src="media/icon.png" width="112" alt="ZeroG Code" />
</p>

本仓库提供 **ZeroG Code** 的预打包发布产物与全栈一键部署/升级工具 —— **ZeroG Code** 是一款面向 VS Code / Cursor 的 Claude Code 风格多标签 AI 编程工作区，原生支持 **Antigravity CLI（`agy acp`）** 与 **Hermes Agent（`hermes acp`）** 双 CLI 引擎，并深度集成 **Gemini Web Bridge**，实现本地双 CLI 与浏览器端 Gemini 的无缝多通道协同。

> **免责声明**：本项目为**非官方**社区插件，与 Google / Nous Research 无隶属关系，亦未获其官方背书。文中提及的“Antigravity”“Hermes”仅用于说明与对应 CLI 的 ACP 协议兼容性。
>
> 发布仓库：[https://github.com/Orinpl/ZeroG-Code-release](https://github.com/Orinpl/ZeroG-Code-release) · 完整部署与升级指南：[**DEPLOY.md**](DEPLOY.md) · 更新日志：[**CHANGELOG.md**](CHANGELOG.md)

---

## 最新版本（`v0.8.1`）

| 交付产物 | 组件说明 | 版本 |
|---|---|---|
| `dist/zerog-code-0.8.1.vsix` | ZeroG Code VS Code / Cursor 插件安装包（`orinpl.zerog-code`，内置独立 CLI、零跳转局域网手机直连与薄壳共享后台模式） | `0.8.1` |
| `dist/zerog-code-chrome-extension-2.8.4.zip` | ZeroG Code — Gemini Web Bridge（Chrome MV3 浏览器拓展压缩包） | `2.8.4` |
| `dist/zerog-remote-1.1.2.apk` | ZeroG Remote Android 手机远程控制客户端（支持电脑 ↔ 手机双向文件传输与原生 `DownloadManager` 下载、多服务器历史缓存、外出自动切回 VPS、UDP `:18769` 自动发现） | `1.1.2` |
| `remote-relay/` | 零依赖自建 VPS 远程中继与 Native Web MCP 多机路由网关（`server.mjs` v1.6.0、DSH 风格 Mobile PWA、双向文件传输、局域网/VPS 双通道与多服务器历史缓存、工作区切换与目录浏览、`mcpGateway.mjs` 多机路由） | `1.6.0` |
| `web-bridge/` | 本地 Web Bridge 守护进程（`127.0.0.1:18765`）、`harness/` 25 工具原生 MCP 多机路由/编排/补丁/文档解析/安全快照模块、MCP 服务及解压版 Chrome 拓展 | `2.8.4` |
| `skills/zerog-code-deploy/` | 全栈部署、`-UpdateOnly` 升级与 `-ConfigureHermes` 调优 Skill（Windows：`deploy.ps1`；macOS / Linux：`deploy.sh`） | `0.8.1` |
| `skills/zerog-code-webmcp-deploy/` | **Native Web MCP** 部署与多机路由校验 Skill（VPS Relay v1.6.0 + HTTPS + 反向隧道 + Gemini 任务模式 Custom App 绑定，含跨平台 `scripts/webmcp_setup.mjs`） | `0.8.1` |
| `release.json` | 发布元数据与 SHA-256 校验值 | `0.8.1` |

---

## 核心特性

- **DSH 风格极简工作台 WebUI、双向文件传输 & 局域网直连 / VPS 中转双通道（`v0.8.1` · Relay `v1.6.0` · APK `v1.1.2`）**：
  - **电脑 ↔ 手机双向文件传输（`/files` + 对话 `📎` 附件上传）**：支持局域网零拷贝直传与 VPS 中继流式传输（单文件上限 150 MB、支持 HTTP Range 断点续传与 5 分钟短链直下），可在手机端直接浏览电脑目录并下载任意文件（如 APK、压缩包、日志），或将手机任意本地文件上传到电脑目录 / 直接附带给 AI 分析。
  - **CLI 内置零跳转局域网手机中继（`:18768/mobile`）& 持久服务器缓存**：每台运行 `zerog` 的电脑自带手机端 PWA 与完整客户端协议，同 Wi-Fi 下手机免密直连零延迟并自动透明代理局域网内其他 ZeroG 节点；Web 端与本地 CLI 持久缓存所有连接过的 VPS / 局域网服务器，一键切换且 CLI 会话原生执行 `/compact`。
  - **ZeroG Remote Android `v1.1.2`**：内置原生 `DownloadManager` 下载管理（通知栏进度 + 一键安装 APK）、`*/*` 任意文件选择器、UDP `:18769` 局域网自动发现、多服务器本地持久化缓存，以及「⚡ 自动优先局域网（回家自动直连、外出自动切回 VPS）/ 📡 仅局域网 / ☁ 仅 VPS」三模智能连接管理器。
  - **DSH 暗色视觉与交互重构**：采用 DSH 沉稳暗色表面层级（`#151517` / `#1b1b1c` / `#2c2c2e`、`0.5px` 发丝描边、高对比反色主按钮）、侧滑导航抽屉（宽屏自动常驻）、单行精简顶栏、右对齐胶囊用户气泡、无边框流式正文、极简思考/工具折叠行与悬浮胶囊输入框，全面统一手机端与桌面端视觉体验。

- **独立 ZeroG Code CLI、局域网多机互联、VS Code 单后台薄壳与手机端 All-Devices 大厅（`v0.8.0` / Relay `v1.5.1`）**：
  - **独立 CLI 与 Web 工作台（`zerog` / `zerog-code`）**：脱离 VS Code / Cursor 独立运行，完整支持 `agy acp` / `hermes acp` 双引擎、工作区切换与远程文件夹浏览、跨工作区历史会话合并与 `--tui` 终端模式；支持 UDP 局域网自动发现与手动 IP / SSH 隧道多机互联，在一个界面内跨设备查看与操控局域网内全部 ZeroG CLI 实例。
  - **VS Code 单后台薄壳共享（`agyTabs.useStandaloneCliDaemon`）**：插件默认连接并复用本机 ZeroG CLI 后台（`127.0.0.1:18768`），避免重复建立多个 ACP 进程，实现 IDE、浏览器与手机三端实时同步。
  - **All Devices 多机总览大厅 & 手机端工作区切换（Relay `v1.5.1`）**：手机端移除扫码配对流程，支持账号 / Access Key 登录进入类似 Antigravity Remote App 的多设备总览大厅与顶部统一设备切换条，并支持在手机端直接切换远程设备工作区、浏览与新建文件夹。

- **Native Web MCP 多机路由网关（Relay `v1.4.0`）与插件内置一键自动更新（`/update` · `v0.7.42`）**：
  - **单应用多机发现、跨轮次持久选机与单次定向执行**：无需在 Gemini 中重复绑定多个应用，新增 `host_list`（稳定序号 `#1`/`#2`、`shortId`、持久化别名、主机名、系统与实时工作区 `cwd`）与 `host_select`（跨 Gemini 无状态轮次保持选中态、支持别名设置与离线清理），并为全部 23 个工作区工具注入单次 `host` 覆盖参数，配合 VS Code `/web` 会话 `sid@shortId` 自动回流锚定、目标离线防误跳保护及 `/mcp/router` 统一路由入口。
  - **插件内置一键获取 GitHub Release 更新并全栈热部署**：新增聊天顶栏一键更新按钮（发现新版本自动亮起绿点角标）、状态栏新版本胶囊、`/update` 斜杠命令与同步菜单卡片；支持 GitHub Raw + REST API 双通道防污染探测、增量 Git / 纯 HTTPS Tarball 拉取、SHA-256 签名强校验、纯 Node 无感热更新 Web Bridge / Harness / Skills 以及免 PATH 双编辑器（VS Code + Cursor）同步安装。

- **23 工具原生 Web MCP Remote Harness、首次调用自动冷启动与隧道断线自愈（`v0.7.41`）**：
  - **4 级模糊补丁与写后实时 LSP 诊断**：`edit_file`（`patchEngine.mjs`）升级 4 级模糊对齐、防多处误命中与精确行号返回，并在写入后自动汇总语法检查与 VS Code 语言服务实时诊断（`vscode_get_diagnostics`）。
  - **多模态文档/SQLite 提取与本地图片静默缩图**：`read_file` 原生支持 `.pdf`（3 级零依赖回退）、`.xlsx`、`.docx`、`.ipynb` 及超大型 `.sqlite`/`.db` 提取为可读 Markdown；新增 `read_image`（`<= 15 MB`）本地静默缩图（`~8–65 KB`）与原生图片块 + `<base64_media>` 双通道沙箱直通。
  - **统一首调自动冷启动、TCP 自愈与合规收敛**：以单行 `[ZeroG Workspace: sid=...]` 锚点配合新会话首次 MCP 调用自动注入一次 Harness 上下文摘要（含 12 分钟独立会话去重）；新增 `ECONNRESET` 坏连接池清理、注册/回包新套接字重试、`15s` TCP Keep-Alive 与 `6s/28s` SSE 探活自愈；移除 `web_subagent`（交由云端原生 Tasks 子任务调度）并将 `get_context` 收敛为关键词 `query` 路由。

- **AGY + Hermes 双 CLI 引擎、SQLite 秒开历史与原生双向会话库转换（`v0.7.34`–`v0.7.40`）**：
  - **Hermes 常驻预热 & SQLite 首屏秒开**：内置常驻 `hermes acp` 与单槽 Standby 预热会话（`agyTabs.hermesKeepAlive`）；打开历史 Hermes 会话直接只读本地 `state.db`（~15–25 ms）秒出完整气泡并后台静默附着 ACP，附带确定性 `zerog-vscode` MCP 指纹（VS Code 重载不再触发 Hermes 重启全部 Editor MCP）、120 ms 本地 HTTP MCP 探活跳过死端口、以及 `session_busy` 自动降级恢复。
  - **原生双向 AGY ↔ Hermes 会话库同步**：彻底移除旧版上下文注入式桥接，直接互相写入原生数据库（AGY trajectory Protobuf `.db` ↔ Hermes Gateway `session.mutate(import)`），0 Token 消耗、立刻渲染多轮气泡、重载不丢，并保持 AGY / Hermes 历史会话列表、`/usage` 额度（含独立 Google AI Ultra 月度池卡片）与 6 窗口 `/tokenpanel` TPS 计量严格隔离。
  - **统一 Rules / Skills 分发、审批治理与一键调优**：`agyTabs.syncHarnessRulesAndSkills` 自动向 AGY 与 Hermes 分发同一套规则与技能；内置 `hermesDefaultMode`、`hermesApprovalMode`（实时写入 `approvals.mode`）、`hermesYoloMode`，并在部署脚本中新增 `-ConfigureHermes` / `--configure-hermes` 一键写入 Google AI Ultra 高速配置与 MCP 失效路径预检。
  - **`agy` v1.5.26–v1.5.27 ACP 对齐 & 滚动层自愈**：支持音频/视频/PDF 多模态附件直传、单进程原生 ACP HTTP MCP、Client Eager Tool Schema 预热（`agyTabs.acpEagerMcpServers`），以及 Webview 滚动卡顿自动自愈与流式思考帧合并。

- **纯原生 Web MCP、Gemini 网页「任务」模式默认自动切换与代码链接直跳（`v0.7.30`–`v0.7.33` / Chrome 拓展 `v2.8.4`）**：
  - **MCP 工具集成完整 Harness 能力**：`get_context(kind="bootstrap")` 一次调用下发常驻规则正文、3 路智能路由命中的 `SKILL.md`、精简技能目录、记忆与模式约束；Remote Relay 动态透传 `MCP_INSTRUCTIONS`；在原生 MCP 执行链路中集成重复调用防死循环拦截、失败熔断与运行中 `⚡ Steer` 实时注入，并强化多标签页 `Mcp-Session-Id` 会话隔离与回复完整性（修复偶发回复截断）。
  - **精简为纯原生 MCP & 任务模式专属适配**：彻底移除旧版网页对话框注入（`json:local-tool` ReAct）与 `/webmcp` 传输切换，未连接 Web MCP 隧道时直接清晰拦截；Chrome 拓展 `v2.8.4` 精简悬浮窗并严格按「**先切到「任务」页签 → 等任务模式模型按钮稳定 → 再捕获/切换模型**」执行（过滤顶栏误抓项），同步移除网页任务模式下无意义的 Effort 档位与人工 60k 上下文/压缩限制。
  - **MCP 代码位置输出格式与网页链接直跳**：`MCP_INSTRUCTIONS` 与会话锚点明确要求以反引号 `` `相对路径:行号` `` 引用代码，同时在 Chrome 拓展与 VS Code 渲染/点击层自动还原 Gemini 网页端改写的 `google.com/search?q=<文件路径>%23L<行号>` 链接并支持子目录工作区多级路径定位，点击直接跳转 VS Code 对应文件与行号。
- **Native Web MCP 网关 & Chrome 拓展独立后台窗（`v0.7.29`）**：自建 `remote-relay v1.3.0` 内置零依赖 Streamable HTTP (`2025-11-25`) + OAuth 2.0/2.1 PKCE 网关（`mcpGateway.mjs`），配合本地 Web Bridge 出站 SSE+POST 反向隧道，让 `gemini.google.com` 任务模式与手机 Gemini App 单轮原生调用本机 20 个工作区工具（全量显式 `ToolAnnotations`、自动写前快照 `.safety/snapshots/`、软删除回收站与审计日志）；支持 `/webmcp` 面板一键管理，Chrome 拓展默认使用独立未聚焦后台窗（不抢焦点）并内置 `skills/zerog-code-webmcp-deploy/` 一键部署与验证 Skill。
- **精确主机端行级 Diff & ZeroG Remote 手机端全功能对齐（`v0.7.28`）**：手机端全面对齐桌面版能力 —— 支持 ACP Elicitation 交互表单、实时偏好同步、运行中 `⚡ Steer` / `⏳ Queue` 智能切换、回复后后台任务挂起感知、`@` 工作区文件附件、每轮无损 `/rewind` & `/fork`、GFM 表格与可点击 `[File:Line]` 代码片段查看器、底部实时 TPS 与 Steam 风格 `/tokenpanel`、`/usage` & 本地存储清理、`/ip` 网络诊断与一键换连接、`/mcp` 管理、FTS5 历史搜索与 27 条斜杠命令；中继端升级 HMAC-SHA256 账号指纹、服务端踢出吊销（`rotate-token` / `kick`）、配对会话隔离、限流与 `ETag` 缓存策略。
- **`agy` v1.5.22–v1.5.25 ACP 适配 & 内置 Host Bridge MCP（`v0.7.27`）**：完整支持多段 `edit_file` Diff 预览（含权限卡片 `Open Diff`）、原生 ACP `session/fork`、`autoReview` 元数据徽标、`agy usage` 轻量配额查询，以及内置 `zerog-vscode` Host Bridge MCP（可见终端、浏览器、编辑器与通知联动）。
- **Steam 风格 Token 速率与消耗趋势面板（`/tokenpanel`）+ 底部实时 TPS（`v0.7.22`–`v0.7.26`）**：底部工具栏新增实时解码速率指示器（`#tpsBadge`，支持思考/工具阶段琥珀色呼吸态、`1.5s` 短滑动窗 + EWMA 平滑动态波动及每步 `transcript.jsonl` 实时校准），严格按窗口独立隔离测速并排除思考摘要与 TTFT 稀释；点击直达 `/tokenpanel` 查看 `最近 1h` / `实时 60s`（支持`当前窗口 | 全部窗口`切换）速率曲线与 `1h / 5h / 今日 / 7天 / 30天 / 全部` Token 流量趋势。
- **默认运行中 `⚡ Steer` 实时纠偏与零弹窗 `⚡ Auto` 模式（`v0.7.21` / `v0.7.23`）**：AI 回复期间按 `Enter` 默认立即注入当前回合（`agyTabs.busySendMode` / `/steer`，`Alt+Enter` 临时切换排队），全面打通本地 `agy` CLI、Gemini Web Brain（含收尾前 `steerQueue` 自动续跑）与 ZeroG Remote 手机端；恢复 `⚡ Auto` 模式零弹窗体验（`agyTabs.autoApproveAll`，自动审批优先 `allow_once`）。
- **按需拉取 `/usage` 配额 & 消除后台自动更新黑框（`v0.7.20`）**：移除开 Tab、登录重连、流式对话 60 秒轮询与回合结束时的全部后台 `agy -p /usage` 自动抓取，改为仅在打开 `/usage` 窗口或手动点击刷新（`⟳`）时按需拉取；并在插件后台调用 `agy` 的子进程环境注入 `AGY_CLI_DISABLE_AUTO_UPDATE=1`，彻底避免 Windows 下周期性弹出自动更新控制台黑框，同时恢复 `Orinpl` Publisher（`orinpl.zerog-code`）。
- **内置 `agy` 出口 IP 与网络诊断（`/ip` · `/net`）**：一键并发探测代理模式、AI/Google 分流通道出口 IP 与 GeoIP 归属、普通海外对比通道、Google 后端复连 RTT、`agy` 进程活跃外连及近 24h 地区拦截日志，支持错误横幅快捷联动与一键 **`↻ 换连接`**（重启 `agy acp` 重置复用长连接并无感恢复会话）。
- **Markdown 嵌套列表与回复后后台任务感知**：桌面端与 Mobile PWA 全面支持多级嵌套列表及有序列表编号保持；当回复已输出但后台任务挂起时自动切换显式状态，提供一键 **`定位任务`** 与 **`结束本轮`** 控制，并默认设置非交互子进程环境变量防命令卡死。
- **`agy` v1.5.18–v1.5.20 深度适配与会话管理增强**：支持 MCP 工具返回预览、跨应用会话过滤、未保存编辑器缓冲区实时读取、`/resume` SQLite FTS5 全文搜索、`/storage` 本地会话磁盘压缩与清理、`/find` 对话内搜索与 `/rewind` 无损回滚重发。
- **历史图片完整回放与失败调用紧凑折叠**：重载或 `/resume` 时自动从本地 `transcript.jsonl`（`.user_uploaded/`）与 Web 磁盘存储补全用户历史截图，支持 `/fork` 保留历史图片、点击缩略图放大预览（Lightbox / 在编辑器打开），并将失败的工具调用默认保持折叠（悬停预览报错、点击按需展开）。
- **本地 `agy` Token 流量计（`/usage` & `/tokens`）**：增量解析本地 `<agyDataDir>/brain/*/.system_generated/logs/transcript.jsonl` 与 SQLite 元数据（`conversation_summaries.db`），支持 `5h` / `今日` / `7天` / `30天` / `全部` 时间窗切换，直观展示总调用次数、主/子代理拆分、非缓存输入、缓存读取（含命中率）与输出 Token、各模型比例条、Agent 分布与高耗对话 Top 6，方便与官方 5h/周配额直接对照。
- **全面适配 `agy` v1.5.11+ ACP 协议**：支持 `elicitation/create` 内联交互表单、优先 `session/resume` 无重放快速恢复、原生 `auto` 沙箱模式与 `--sandbox`/`--agent` 启动选项、CLI 运行中 `⚡ Steer` 实时纠偏、工具内联 Diff 与任务进度条展示，并默认纳入 `~/.agents/skills` 技能目录发现。
- **手机远程查看与双向操控（`/remote` · 自建 VPS 中继 + Mobile PWA + Android APK）**：在 VS Code 内一键开启 ZeroG Remote，通过自建零依赖 VPS 中继（支持共享 Access Key 与多用户独立账号 `users.json`），手机扫码或输 6 位配对码即可实时同步查看全部桌面标签页流式输出、发消息/传图/中途 `⚡ Steer`/停止、远程审批工具权限、切换模型与模式、新建/切换标签页与加载历史对话，并支持随时切换「仅查看」模式或踢出设备。
- **多标签并行工作区**：右侧编辑器分组独立并行多会话，标签标题自动跟随主题，窗口重载后完整恢复。
- **插件内账号登录与一键切换（`/login`、`/switch`、`/account`、`/logout`）**：基于 `agy acp` 官方认证协议，检测到 `agy` 未登录时在对话框上方展示轻提示登录胶囊，支持一键浏览器 OAuth 登录/切号（自动清空旧额度缓存、重连全部标签页并刷新 `/usage`），并提供企业号与终端登录回退。
- **CLI + Gemini Web 双通道协同（`/web`、`/cli`、`/sync`、`/pull`）**：单标签内无缝切换本地 `agy` CLI 与浏览器端 `gemini.google.com`（`4 Neon`、`4 Carbon`、`4 Hydrogen`），本地零 Token 消耗执行代码读写/检索/命令/MCP 与多并发 `web_subagent`，并支持无 CLI 时的 Web-only 独立模式。
- **新一代上下文治理与零主模型额度 `/compact`**：实时展示 Web 窗口估算上下文水位，支持默认「懒换窗（`lazy`）」零高配额度消耗压缩、`4 Hydrogen (low)` 后台轻量语义蒸馏（失败自动降级本地确定性压缩）、外部完整历史归档指针（按需 `read_file` 回溯）与自动无损换窗续跑。
- **模式硬隔离与运行中纠偏**：支持 `Ask` / `Accept edits` / `Plan` / `⚡ Auto` 四态权限控制（`Shift+Tab` 切换）、Ask 模式写操作审批弹窗、运行中 `⚡ Steer` 实时插话纠偏与失败熔断。
- **完整生产力套件**：毫秒级 `/resume` 历史检索、`/fork` 会话分叉、`/mcp` 服务管理、`/usage` 5h/周配额与上下文水位面板、可点击代码行号链接、内联 Diff 预览及截图粘贴。

---

## 快速安装与升级

### 方式 1：一键全栈部署 / 升级（推荐）

克隆本仓库后，在仓库根目录执行对应平台脚本（会自动检测/补装 `agy` CLI、安装 VSIX 插件、部署并启动本地 Web Bridge、注册 MCP，并可选一键优化 Hermes Agent 配置）：

**Windows (PowerShell)：**
```powershell
# 全新全栈部署到 VS Code 与 Cursor（+ Hermes Google AI Ultra 性能优化）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -Editor code,cursor -UsePrebuilt -InstallSkill -ConfigureHermes -OpenChromeExt

# 已有环境一键更新升级（拉取最新代码 + 升级插件/Web Bridge/Chrome 拓展/Skill，保留全部用户配置）
powershell -ExecutionPolicy Bypass -File .\skills\zerog-code-deploy\scripts\deploy.ps1 -UpdateOnly -UsePrebuilt -Editor code,cursor
```

**macOS / Linux：**
```bash
# 全新全栈部署到 VS Code 与 Cursor（+ Hermes 优化）
./skills/zerog-code-deploy/scripts/deploy.sh --editor code,cursor --install-skill --configure-hermes --open-chrome-ext

# 已有环境一键更新升级
./skills/zerog-code-deploy/scripts/deploy.sh --update-only --editor code,cursor
```

随后完成一次性 Chrome 拓展加载（升级时点 **刷新 ↻** 即可）：
1. 打开 Chrome 访问 `chrome://extensions/` 并开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序** → 选择 `%USERPROFILE%\.gemini\web-bridge\chrome-extension`（macOS / Linux 为 `~/.gemini/web-bridge/chrome-extension`）。
3. 在浏览器登录 `https://gemini.google.com`。
4. 在 VS Code / Cursor 中执行 **`Developer: Reload Window`**，按 `Ctrl+Shift+Alt+N`（或点击左下角状态栏 **ZeroG** 按钮）即可开始使用。

### 方式 2：AI Agent 自动部署

- **全栈安装 / 升级 / Hermes 调优**：将 `skills/zerog-code-deploy/` 复制到 `~/.gemini/config/skills/zerog-code-deploy`（或 `~/.claude/skills/zerog-code-deploy`），然后直接对你的 AI Agent 说 **“部署 ZeroG Code（含 Hermes 优化）”** 或 **“升级 ZeroG Code 插件”** 即可自动完成全链路安装与校验。
- **Native Web MCP 网关部署**：将 `skills/zerog-code-webmcp-deploy/` 复制到 `~/.gemini/config/skills/zerog-code-webmcp-deploy`（运行 `deploy.ps1 -InstallSkill` / `deploy.sh --install-skill` 会自动一并安装），然后对 AI 说 **“部署 ZeroG Web MCP”**，按引导完成自建 VPS Relay v1.3.0 + HTTPS + 本机反向隧道 + Gemini Custom App OAuth 绑定与端到端校验。

### 方式 3：手动离线安装

完整的分步离线安装步骤、插件升级流程、Hermes 调优说明、环境校验命令与常见问题排查请参阅 [**DEPLOY.md**](DEPLOY.md)。
