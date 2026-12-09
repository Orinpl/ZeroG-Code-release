# ZeroG Code Remote Relay（自建 VPS 中继服务）

零外部依赖的 Node.js（>= 18）中继服务端，用于把电脑端 VS Code 的 **ZeroG Code** 对话实时镜像到手机浏览器（PWA），支持 **查看实时流式输出 + 双向操控 + 远程工具权限审批 + 多标签页切换 + 历史会话加载**。

## 特性
- **零依赖**：纯 Node.js 标准库，无需 `npm install`，内存占用极低（~20MB）
- **穿透友好**：电脑端主动出站连接 VPS（无需电脑公网 IP、无需端口映射），基于标准 HTTP/HTTPS SSE + JSON POST，天然穿透 Nginx / Caddy / Cloudflare 与企业代理
- **隐私安全**：
  - 聊天内容**纯内存瞬时转发，绝不落盘**
  - 支持 **访问密钥 (`accessKey`)** 与 **多用户独立账号 (`users.json`，热重载无需重启)**，既可自用也可分享给团队/朋友使用各自账号登录
  - 每个电脑房间由加密随机 `roomId` + `pairToken` 隔离，6 位配对码限时过期并带 IP 防暴力破解限流
  - 电脑端随时可切换「仅查看」/「完整操控」、刷新配对码、重置密钥或踢出指定手机

---

## 快速部署到 Linux VPS

### 方式 1：一键安装为 systemd 后台服务（推荐）
把 `remote-relay/` 文件夹上传到 VPS 后执行：

```bash
cd remote-relay
sudo PORT=18766 PUBLIC_URL="https://remote.yourdomain.com" ZEROG_RELAY_KEY="换成你的强密码" bash deploy.sh
```

安装完成后：
- 配置文件位于 `/opt/zerog-remote-relay/config.json`
- 多用户账号文件位于 `/opt/zerog-remote-relay/users.json`（修改后自动生效，无需重启服务！）
- 查看日志：`journalctl -u zerog-remote-relay -f`

### 方式 2：直接运行（测试或搭配 pm2）
```bash
ZEROG_RELAY_KEY="your-strong-key" PORT=18766 node server.mjs
```

### 方式 3：Docker 运行
```bash
docker build -t zerog-remote-relay .
docker run -d --name zerog-remote --restart unless-stopped \
  -p 18766:18766 \
  -e ZEROG_RELAY_KEY="your-strong-key" \
  -e PUBLIC_URL="https://remote.yourdomain.com" \
  zerog-remote-relay
```

---

## 配置 HTTPS 反向代理（强烈推荐）

### Caddy（自动签发 HTTPS 证书，最简单）
```caddyfile
remote.yourdomain.com {
    reverse_proxy 127.0.0.1:18766 {
        flush_interval -1
    }
}
```

### Nginx（注意关闭 SSE 缓冲）
```nginx
server {
    listen 443 ssl http2;
    server_name remote.yourdomain.com;

    # ssl_certificate ...;
    # ssl_certificate_key ...;

    location / {
        proxy_pass http://127.0.0.1:18766;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE 实时流必需设置
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        chunked_transfer_encoding on;
    }
}
```

---

## 多用户与固定账号密码登录（服务器/电脑重启免重扫）

编辑 `users.json`（参见 `users.example.json`）：
```json
{
  "users": {
    "alice": { "password": "strong-password-1", "note": "Alice 的电脑" },
    "bob": { "password": "strong-password-2", "note": "Bob 的电脑" }
  }
}
```
配置后自动支持 **双模登录**：
1. **固定账号密码模式（推荐）**：
   - 电脑端 VS Code 的 **ZeroG Remote 面板** 中，将「服务器认证方式」选为 **独立账号密码** 并填入用户名与密码。
   - 手机端（浏览器 PWA 或 Android APK）切到 **「账号密码登录」**，登录一次即签发持久 HMAC 凭证（由服务端 `relay-secret.key` 校验，**VPS 中继重启或电脑重启后均自动重连，无需重新扫码**；修改 `users.json` 密码后旧凭证立即失效），并支持同一账号下多台电脑一键切换。
2. **扫码 / 6 位配对码模式**：随时仍可直接扫描 VS Code 二维码或输入 6 位配对码临时免账号接入。

---

## Native Web MCP 网关（v1.3.0+）

`remote-relay v1.3.0` 内置零依赖 **MCP Streamable HTTP (`2025-11-25`) + OAuth 2.0/2.1 PKCE** 网关（`mcpGateway.mjs`），可将任意在线电脑的本地 ZeroG Web Bridge（20 个工作区工具）通过 HTTPS 安全暴露给 `gemini.google.com`（Custom Apps）等外部 AI 客户端，且**绝不在 VPS 落盘任何对话或代码内容**。

- 关键端点：
  - `/api/health`：返回 `mcpEnabled: true`、`mcpOnlineHostsCount`、`version: "1.3.0"`
  - `/.well-known/oauth-protected-resource` 与 `/.well-known/oauth-authorization-server`：标准 OAuth 2.0/2.1 发现端点
  - `/oauth/register`、`/oauth/authorize`（带 CSP `form-action` 与三种凭证授权页）、`/oauth/token`
  - `/mcp/<hostId>`：每台电脑独立的 Streamable HTTP MCP 入口（支持 OAuth Bearer 与直连 Token）
- 配置项：`config.json` 中保持 `"trustProxy": true`，如需指定独立的公网 MCP 域名可配置 `"mcpPublicUrl": "https://mcp.yourdomain.com"`（或环境变量 `MCP_PUBLIC_URL`）。Nginx 反向代理需同时透传 `X-Forwarded-Proto $scheme` 与 `X-Forwarded-Host $host` 并关闭 SSE 缓冲。
- 完整的分步部署方案、AI Agent 自动部署 Skill 与端到端验证脚本（`webmcp_setup.mjs`）见 [`../skills/zerog-code-webmcp-deploy/SKILL.md`](../skills/zerog-code-webmcp-deploy/SKILL.md)。

---

## 在 VS Code 中使用
1. 点击 VS Code 底部状态栏的 **`Remote`** 按钮（或聊天顶栏手机图标 / 输入 `/remote` / 命令面板 `ZeroG: Remote Control Panel`）。
2. 填入你的 VPS 中继地址（例如 `https://remote.yourdomain.com`）和访问密钥 / 账号密码，点击 **测试连通性**。
3. 点击 **保存并开启 Remote**，用手机扫描屏幕上的二维码（或在手机打开域名输入 6 位配对码）即可实时查看并双向操控电脑上的所有 ZeroG Code 对话！
