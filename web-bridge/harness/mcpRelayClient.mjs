/**
 * Outbound Remote MCP Relay Client for ZeroG Web Bridge (zero external dependencies).
 *
 * Connects outbound via HTTP/HTTPS SSE + keep-alive JSON POST to the user's
 * self-hosted ZeroG Remote Relay (/api/mcp/host/*), so Gemini Web / ChatGPT /
 * Claude can invoke ZeroG Code's local workspace tools natively over standard
 * Streamable HTTP MCP without opening any inbound ports on this PC.
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const SID_PROP = {
  type: 'string',
  description: 'Optional ZeroG IDE session anchor from the [ZeroG Workspace: sid=...] message header for multi-tab alignment.',
};

// Explicit MCP ToolAnnotations (always include destructiveHint:false on read-only tools for Gemini Web compatibility)
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const MCP_INSTRUCTIONS = [
  'ZeroG Web MCP connects you directly to the user\'s local IDE workspace and Chatbot-Harness governance layer.',
  '1. Session Alignment: If the user message starts with [ZeroG Workspace: sid=...], pass that exact `sid` in every tool call so tool cards, cwd, permissions, and task state align with the active IDE tab.',
  '2. Harness Bootstrap (Rules, Skills, Memory & Modes): Before editing code, debugging, reviewing, or running project workflows, call `get_context(kind="bootstrap", prompt="<user task>", includeContent=true)` ONCE to load active always-apply rules, prompt-matched skills (SKILL.md), memory, mode policy, and current task state in a single call. Follow all active rules and matched skill SOPs strictly.',
  '3. No Redundant Context Calls: Never repeat identical `get_context` or `ws_info` calls within the same turn; use `read_file` or `get_context(kind="skills"|"rules"|"memory", query="...", includeContent=true)` only when you need a specific file.',
  '4. Safety & Built-In Tools: Prefer built-in tools (`read_file`, `edit_file`, `write_file`, `delete_file`, `search_code`, `find_files`, `list_dir`) over shell commands — writes auto-create pre-write snapshots and soft-delete trash backups. Respect Plan/Ask/Accept-Edits/Auto mode boundaries.',
  '5. Multi-Step Harness Workflow: Use `update_plan` to track multi-step plans & key findings; use `web_subagent` (`role="researcher"|"reviewer"|"planner"`) for parallel read-only cross-module research; use `run_command(background=true)` + `job_output` for long builds/servers.',
  '6. Live Directives: If a tool result appends a mid-turn user steering block (`### 用户中途补充指令`), circuit-breaker warning (`⚠️ 熔断提示`), or `needs_confirmation` (`actionId` -> poll `confirm_action`), prioritize and obey it immediately.',
  '7. Code Location Output Format (CRITICAL for IDE Click-to-Jump): NEVER emit Markdown hyperlinks like `[file:line](relative/path#L123)` or `[file:line](file:///...)` for local workspace files — Gemini Web rewrites relative links into `https://www.google.com/search?q=...` which breaks IDE navigation. ALWAYS cite local files and line numbers using inline backticks with the workspace-relative path (or exact forward-slash path returned by tools): `` `path/to/file.ext:123` ``, `` `path/to/file.ext:123-145` ``, or `` `path/to/file.ext` ``. ZeroG Code automatically turns backticked `path:line` tokens into clickable blue links that jump directly to the exact line in VS Code.',
].join('\n');

export const MCP_TOOL_SCHEMAS = [
  {
    name: 'ws_info',
    description: 'Return active workspace path, OS/shell info, current permission mode policy, and a Harness summary (always-apply rules, skills/memory counts, enabled MCP servers, task state).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: { sid: SID_PROP } },
  },
  {
    name: 'get_context',
    description: 'ZeroG Harness context loader: use kind="bootstrap" with prompt + includeContent=true ONCE per task to fetch active always-apply rules, matched skills, memory, mode policy, and task state in one call; or query specific rules/skills/memory/index/task.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['bootstrap', 'rules', 'skills', 'memory', 'index', 'task', 'all'],
          description: 'Context category: "bootstrap" (recommended one-shot full Harness bundle), "rules", "skills", "memory", "index", "task" (session goal/plan/budget), or "all".',
        },
        prompt: {
          type: 'string',
          description: 'Current user task/question for automatic relevance routing of rules, skills, and memory (recommended with kind="bootstrap").',
        },
        query: { type: 'string', description: 'Optional keyword or exact rule/skill name filter.' },
        includeContent: {
          type: 'boolean',
          description: 'When true, inline neutralized rule bodies, matched SKILL.md SOPs, or memory notes directly (defaults to true for kind="bootstrap").',
        },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file in the workspace with 1-based line numbers (supports startLine/endLine slicing).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute file path.' },
        startLine: { type: 'number', description: '1-based start line (default: 1).' },
        endLine: { type: 'number', description: '1-based inclusive end line (default: startLine + 249).' },
        sid: SID_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'list_dir',
    description: 'List files and subdirectories in a directory.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (defaults to workspace root).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'find_files',
    description: 'Find files matching a filename/glob pattern inside a directory.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Filename glob or substring pattern, e.g. *chatPanel* or *.ts.' },
        path: { type: 'string', description: 'Base directory (defaults to workspace root).' },
        sid: SID_PROP,
      },
      required: ['pattern'],
    },
  },
  {
    name: 'search_code',
    description: 'Search file contents with ripgrep / regex inside the workspace.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex or literal search pattern.' },
        path: { type: 'string', description: 'Directory or file to search (defaults to workspace root).' },
        glob: { type: 'string', description: 'Optional file glob filter, e.g. *.js.' },
        maxCount: { type: 'number', description: 'Max matches per file (default: 80).' },
        sid: SID_PROP,
      },
      required: ['pattern'],
    },
  },
  {
    name: 'read_image',
    description: 'Read a local image (png/jpg/webp/gif, <= 3 MB) and return it as a native MCP image content block.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the local image file.' },
        sid: SID_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text fragment in a file (automatically saves a pre-write snapshot backup).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        target: { type: 'string', description: 'Exact existing text to replace.' },
        replacement: { type: 'string', description: 'Replacement text.' },
        sid: SID_PROP,
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file (automatically saves a pre-write snapshot backup if overwriting).',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        content: { type: 'string', description: 'Full file content to write.' },
        sid: SID_PROP,
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'delete_file',
    description: 'Soft-delete a file or directory by moving it into ZeroG\'s recoverable trash folder.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to soft-delete.' },
        reason: { type: 'string', description: 'Short explanation of why this file is being removed.' },
        sid: SID_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'run_command',
    description: 'Execute a shell command in the workspace (PowerShell on Windows, bash/sh on Unix). Set background=true for long builds/servers.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute.' },
        cwd: { type: 'string', description: 'Working directory (defaults to workspace root).' },
        reason: { type: 'string', description: 'Brief purpose of the command (shown in approval cards).' },
        timeoutMs: { type: 'number', description: 'Timeout in ms for synchronous runs (default: 45000, max: 80000; use background=true for longer tasks).' },
        background: { type: 'boolean', description: 'Run detached in background and return a jobId immediately.' },
        sid: SID_PROP,
      },
      required: ['command'],
    },
  },
  {
    name: 'job_output',
    description: 'Inspect status and recent output of background commands launched via run_command(background=true).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Job ID returned by run_command(background=true). Omit to list all recent jobs.' },
        tail: { type: 'number', description: 'Max trailing characters of stdout/stderr to return (default: 8000).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'git_status',
    description: 'Show git branch and working tree status in the workspace (read-only).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional repository directory.' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'git_diff',
    description: 'Show git diff in the workspace (read-only, capped at 32 KB).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional repository directory.' },
        path: { type: 'string', description: 'Optional path filter.' },
        staged: { type: 'boolean', description: 'Show staged diff (--cached).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'git_log',
    description: 'Show recent git commit history (read-only).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional repository directory.' },
        limit: { type: 'number', description: 'Number of commits to show (default: 15, max: 50).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'update_plan',
    description: 'Update the live Harness task state machine (goal, checklist steps, key findings) displayed in the ZeroG Code IDE panel and persisted across window rollovers.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Overall goal of the task.' },
        plan: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              evidence: { type: 'string' },
            },
            required: ['title', 'status'],
          },
        },
        stepId: { type: 'string', description: 'Optional single step id to update incrementally.' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: 'New status when updating a single stepId.' },
        evidence: { type: 'string', description: 'Short file/verification evidence for stepId.' },
        addFinding: { type: 'string', description: 'Optional key finding to record.' },
        findings: { type: 'array', items: { type: 'string' }, description: 'Optional list of key findings to record.' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'mcp_list',
    description: 'List other local MCP servers and tools configured on the user\'s machine.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Optional specific MCP server name.' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'mcp_call',
    description: 'Invoke a tool on another local stdio/HTTP MCP server configured on the user\'s machine.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Target MCP server name.' },
        mcpTool: { type: 'string', description: 'Tool name on that MCP server.' },
        args: { type: 'object', description: 'Tool arguments object.' },
        sid: SID_PROP,
      },
      required: ['server', 'mcpTool'],
    },
  },
  {
    name: 'web_subagent',
    description: 'Spawn an isolated role-based Boomerang subagent tab (researcher / reviewer / planner) for parallel cross-module investigation and structured conclusions.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', description: 'Boomerang subagent role preset: researcher (read-only trace), reviewer (read-only audit), or planner (read-only design).' },
        task: { type: 'string', description: 'Clear investigation goal for the subagent.' },
        cwd: { type: 'string', description: 'Optional working directory for the subagent.' },
        model: { type: 'string', description: 'Optional lightweight web model override (defaults to 4 Hydrogen / Flash).' },
        effort: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Optional thinking effort (default: low).' },
        readOnly: { type: 'boolean', description: 'Keep subagent read-only (default: true).' },
        maxSteps: { type: 'number', description: 'Max ReAct steps (default: 3-4 by role preset).' },
        sid: SID_PROP,
      },
      required: ['task'],
    },
  },
  {
    name: 'confirm_action',
    description: 'Poll the status/result of a pending VS Code Ask-mode approval returned as needs_confirmation.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        actionId: { type: 'string', description: 'The actionId returned by needs_confirmation.' },
        sid: SID_PROP,
      },
      required: ['actionId'],
    },
  },
];

function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

function normalizeTransport() {
  return 'mcp';
}

export function createMcpRelayClient({ dataDir, log = () => {}, onToolCall }) {
  const cfgPath = path.join(dataDir, 'mcp-relay.json');
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 6 });
  const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 6 });

  function defaultConfig() {
    return {
      enabled: false,
      toolTransport: 'mcp',
      relayUrl: '',
      publicMcpBaseUrl: '',
      authMode: 'key', // 'key' | 'user' | 'none'
      accessKey: '',
      username: '',
      password: '',
      deviceName: os.hostname() || 'ZeroG Desktop',
      hostId: 'zgm_' + crypto.randomBytes(12).toString('hex'),
      hostSecret: crypto.randomBytes(24).toString('base64url'),
      mcpToken: crypto.randomBytes(24).toString('base64url'),
    };
  }

  function loadConfig() {
    const def = defaultConfig();
    try {
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const merged = { ...def, ...parsed };
          if (!merged.hostId || merged.hostId.length < 8) merged.hostId = def.hostId;
          if (!merged.hostSecret || merged.hostSecret.length < 16) merged.hostSecret = def.hostSecret;
          if (!merged.mcpToken || merged.mcpToken.length < 16) merged.mcpToken = def.mcpToken;
          merged.toolTransport = normalizeTransport(merged.toolTransport);
          merged.relayUrl = normalizeUrl(merged.relayUrl);
          merged.publicMcpBaseUrl = normalizeUrl(merged.publicMcpBaseUrl);
          return merged;
        }
      }
    } catch (_) {}
    return def;
  }

  let cfg = loadConfig();

  function saveConfig() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${cfgPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, cfgPath);
    } catch (err) {
      log(`[WebMCP] 保存 mcp-relay.json 失败: ${err.message}`);
    }
  }

  let connected = false;
  let connecting = false;
  let lastError = '';
  let connectedAt = 0;
  let lastRelayBaseUrl = '';
  let lastSseActivityAt = 0;
  let sseReq = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let watchdogTimer = null;
  let activeCalls = 0;
  let totalCalls = 0;
  let lastCallAt = 0;
  let stopped = false;

  function requestJson(baseUrl, pathname, { method = 'GET', body = null, token = '', timeoutMs = 15000 } = {}) {
    return new Promise((resolve, reject) => {
      let urlObj;
      try {
        urlObj = new URL(pathname, baseUrl + '/');
      } catch (_) {
        return reject(new Error(`Invalid Relay URL: ${baseUrl}`));
      }
      const isHttps = urlObj.protocol === 'https:';
      const lib = isHttps ? https : http;
      const payload = body != null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const headers = { Accept: 'application/json' };
      if (payload) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Length'] = payload.length;
      }
      if (token) headers.Authorization = `Bearer ${token}`;

      const req = lib.request(
        {
          protocol: urlObj.protocol,
          hostname: urlObj.hostname,
          port: urlObj.port || (isHttps ? 443 : 80),
          path: urlObj.pathname + urlObj.search,
          method,
          headers,
          agent: isHttps ? httpsAgent : httpAgent,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed = {};
            try { parsed = raw ? JSON.parse(raw) : {}; } catch (_) {}
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed?.error || `HTTP ${res.statusCode}`));
            }
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error(`Relay request timeout (${timeoutMs}ms)`)));
      if (payload) req.write(payload);
      req.end();
    });
  }

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function closeSse() {
    if (sseReq) {
      const old = sseReq;
      sseReq = null;
      try { old.destroy(); } catch (_) {}
    }
  }

  function scheduleReconnect(reason) {
    if (stopped || !cfg.enabled || !cfg.relayUrl) return;
    if (reconnectTimer) return;
    reconnectAttempt += 1;
    const delayMs = Math.min(15000, 1500 * Math.pow(1.6, Math.min(reconnectAttempt - 1, 5)));
    if (reason) lastError = String(reason);
    log(`[WebMCP] 隧道断开 (${lastError || 'closed'})，${(delayMs / 1000).toFixed(1)}s 后重连 (attempt=${reconnectAttempt})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectInternal().catch(() => {});
    }, delayMs);
    reconnectTimer.unref?.();
  }

  async function handleSseEvent(eventName, dataStr) {
    lastSseActivityAt = Date.now();
    if (eventName === 'ping') return;
    let payload = null;
    try { payload = JSON.parse(dataStr); } catch (_) { return; }

    if (eventName === 'connected') {
      connected = true;
      connecting = false;
      reconnectAttempt = 0;
      lastError = '';
      connectedAt = Date.now();
      log(`[WebMCP] 远程 MCP 隧道已上线: ${getEffectiveMcpUrl()}`);
      return;
    }

    if (eventName === 'mcp_call' && payload && payload.callId) {
      activeCalls += 1;
      totalCalls += 1;
      lastCallAt = Date.now();
      const baseUrl = cfg.relayUrl;
      const hostId = cfg.hostId;
      const hostSecret = cfg.hostSecret;
      try {
        const result = await onToolCall({
          callId: String(payload.callId),
          mcpSessionId: String(payload.mcpSessionId || ''),
          tool: String(payload.tool || ''),
          args: payload.args && typeof payload.args === 'object' ? payload.args : {},
          timeoutMs: Number(payload.timeoutMs || 90000),
        });
        await requestJson(baseUrl, '/api/mcp/host/reply', {
          method: 'POST',
          token: hostSecret,
          timeoutMs: 15000,
          body: {
            hostId,
            callId: payload.callId,
            ...(result && typeof result === 'object' ? result : { ok: true, text: String(result ?? '') }),
          },
        });
      } catch (err) {
        log(`[WebMCP] 执行工具 ${payload.tool} 失败: ${err.message}`);
        await requestJson(baseUrl, '/api/mcp/host/reply', {
          method: 'POST',
          token: hostSecret,
          timeoutMs: 10000,
          body: {
            hostId,
            callId: payload.callId,
            ok: false,
            isError: true,
            text: `Local tool execution error: ${err.message || err}`,
          },
        }).catch(() => {});
      } finally {
        activeCalls = Math.max(0, activeCalls - 1);
      }
    }
  }

  function openEventStream(baseUrl) {
    closeSse();
    let urlObj;
    try {
      urlObj = new URL(`/api/mcp/host/events?hostId=${encodeURIComponent(cfg.hostId)}`, baseUrl + '/');
    } catch (err) {
      connecting = false;
      scheduleReconnect(err.message);
      return;
    }
    const isHttps = urlObj.protocol === 'https:';
    const lib = isHttps ? https : http;

    const req = lib.request(
      {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${cfg.hostSecret}`,
          'Cache-Control': 'no-cache',
        },
        agent: isHttps ? httpsAgent : httpAgent,
      },
      (res) => {
        if (sseReq !== req) return;
        if (res.statusCode !== 200) {
          let errRaw = '';
          res.on('data', (c) => (errRaw += c.toString('utf8')));
          res.on('end', () => {
            if (sseReq !== req) return;
            connected = false;
            connecting = false;
            closeSse();
            scheduleReconnect(`SSE HTTP ${res.statusCode}: ${errRaw.slice(0, 120)}`);
          });
          return;
        }

        lastSseActivityAt = Date.now();
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (sseReq !== req) return;
          lastSseActivityAt = Date.now();
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const rawFrame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let eventName = 'message';
            const dataLines = [];
            for (const line of rawFrame.split(/\r?\n/)) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (dataLines.length) {
              handleSseEvent(eventName, dataLines.join('\n')).catch(() => {});
            }
          }
        });
        res.on('end', () => {
          if (sseReq !== req) return;
          connected = false;
          connecting = false;
          sseReq = null;
          scheduleReconnect('SSE stream ended');
        });
        res.on('error', (err) => {
          if (sseReq !== req) return;
          connected = false;
          connecting = false;
          sseReq = null;
          scheduleReconnect(err.message);
        });
      }
    );

    sseReq = req;
    req.on('error', (err) => {
      if (sseReq !== req) return;
      connected = false;
      connecting = false;
      sseReq = null;
      scheduleReconnect(err.message);
    });
    req.end();

    if (watchdogTimer) clearInterval(watchdogTimer);
    watchdogTimer = setInterval(() => {
      if (!sseReq || !connected) return;
      if (Date.now() - lastSseActivityAt > 48000) {
        log('[WebMCP] 隧道超过 48s 无心跳，主动重连...');
        connected = false;
        closeSse();
        scheduleReconnect('heartbeat timeout');
      }
    }, 15000);
    watchdogTimer.unref?.();
  }

  async function connectInternal() {
    if (stopped || !cfg.enabled || !cfg.relayUrl) return;
    connecting = true;
    lastError = '';
    try {
      const regBody = {
        hostId: cfg.hostId,
        hostSecret: cfg.hostSecret,
        mcpToken: cfg.mcpToken,
        deviceName: cfg.deviceName || os.hostname() || 'ZeroG Desktop',
        tools: MCP_TOOL_SCHEMAS,
        instructions: MCP_INSTRUCTIONS,
      };
      if (cfg.authMode === 'key' && cfg.accessKey) {
        regBody.accessKey = cfg.accessKey;
      } else if (cfg.authMode === 'user' && cfg.username && cfg.password) {
        regBody.username = cfg.username;
        regBody.password = cfg.password;
      } else if (cfg.accessKey) {
        regBody.accessKey = cfg.accessKey;
      }

      const regRes = await requestJson(cfg.relayUrl, '/api/mcp/host/register', {
        method: 'POST',
        body: regBody,
        timeoutMs: 12000,
      });
      if (regRes?.baseUrl) lastRelayBaseUrl = normalizeUrl(regRes.baseUrl);
      if (regRes?.hostId && regRes.hostId !== cfg.hostId) {
        cfg.hostId = regRes.hostId;
        saveConfig();
      }
      openEventStream(cfg.relayUrl);
    } catch (err) {
      connected = false;
      connecting = false;
      scheduleReconnect(err?.message || String(err));
    }
  }

  function getEffectiveBaseUrl() {
    return normalizeUrl(cfg.publicMcpBaseUrl || lastRelayBaseUrl || cfg.relayUrl || '');
  }

  function getEffectiveMcpUrl() {
    const base = getEffectiveBaseUrl();
    if (!base || !cfg.hostId) return '';
    return `${base}/mcp/${encodeURIComponent(cfg.hostId)}`;
  }

  function getEffectiveMcpTokenUrl() {
    const u = getEffectiveMcpUrl();
    if (!u || !cfg.mcpToken) return '';
    return `${u}?token=${encodeURIComponent(cfg.mcpToken)}`;
  }

  function start() {
    stopped = false;
    if (cfg.enabled && cfg.relayUrl) {
      connectInternal().catch(() => {});
    }
  }

  function stop() {
    stopped = true;
    connected = false;
    connecting = false;
    clearTimers();
    closeSse();
  }

  async function updateConfig(patch = {}) {
    let needReconnect = false;
    if (typeof patch.enabled === 'boolean' && patch.enabled !== cfg.enabled) {
      cfg.enabled = patch.enabled;
      needReconnect = true;
    }
    if (typeof patch.toolTransport === 'string') {
      cfg.toolTransport = normalizeTransport(patch.toolTransport);
    }
    if (typeof patch.relayUrl === 'string') {
      const next = normalizeUrl(patch.relayUrl);
      if (next !== cfg.relayUrl) {
        cfg.relayUrl = next;
        needReconnect = true;
      }
    }
    if (typeof patch.publicMcpBaseUrl === 'string') {
      cfg.publicMcpBaseUrl = normalizeUrl(patch.publicMcpBaseUrl);
    }
    if (typeof patch.authMode === 'string' && ['key', 'user', 'none'].includes(patch.authMode)) {
      if (patch.authMode !== cfg.authMode) {
        cfg.authMode = patch.authMode;
        needReconnect = true;
      }
    }
    if (typeof patch.accessKey === 'string' && patch.accessKey !== '__KEEP__') {
      if (patch.accessKey !== cfg.accessKey) {
        cfg.accessKey = patch.accessKey.trim();
        needReconnect = true;
      }
    }
    if (typeof patch.username === 'string') {
      const u = patch.username.trim();
      if (u !== cfg.username) {
        cfg.username = u;
        needReconnect = true;
      }
    }
    if (typeof patch.password === 'string' && patch.password !== '__KEEP__') {
      if (patch.password !== cfg.password) {
        cfg.password = patch.password;
        needReconnect = true;
      }
    }
    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      cfg.deviceName = patch.deviceName.trim().slice(0, 80);
    }

    saveConfig();

    if (!cfg.enabled || !cfg.relayUrl) {
      stop();
      lastError = '';
      return getStatus();
    }

    if (needReconnect || (!connected && !connecting)) {
      stopped = false;
      reconnectAttempt = 0;
      clearTimers();
      closeSse();
      await connectInternal();
    }
    return getStatus();
  }

  async function rotateToken() {
    const nextToken = crypto.randomBytes(24).toString('base64url');
    if (cfg.relayUrl && connected) {
      await requestJson(cfg.relayUrl, '/api/mcp/host/rotate-token', {
        method: 'POST',
        token: cfg.hostSecret,
        body: { hostId: cfg.hostId, mcpToken: nextToken },
        timeoutMs: 12000,
      });
    }
    cfg.mcpToken = nextToken;
    saveConfig();
    if (cfg.enabled && cfg.relayUrl && !connected) {
      await connectInternal();
    }
    return getStatus();
  }

  async function testRelay(overrideUrl = '') {
    const target = normalizeUrl(overrideUrl || cfg.publicMcpBaseUrl || cfg.relayUrl);
    if (!target) throw new Error('请先配置中继服务器地址');
    const t0 = Date.now();
    const health = await requestJson(target, '/api/health', { method: 'GET', timeoutMs: 10000 });
    return {
      ok: Boolean(health?.ok),
      url: target,
      latencyMs: Date.now() - t0,
      version: health?.version || '',
      mcpEnabled: Boolean(health?.mcpEnabled),
      mcpOnlineHostsCount: Number(health?.mcpOnlineHostsCount || 0),
      mcpPublicUrl: health?.mcpPublicUrl || '',
    };
  }

  function getStatus() {
    return {
      enabled: Boolean(cfg.enabled),
      connected: Boolean(connected),
      connecting: Boolean(connecting),
      toolTransport: cfg.toolTransport,
      relayUrl: cfg.relayUrl,
      publicMcpBaseUrl: cfg.publicMcpBaseUrl,
      authMode: cfg.authMode,
      username: cfg.username,
      deviceName: cfg.deviceName,
      hasAccessKey: Boolean(cfg.accessKey),
      hasPassword: Boolean(cfg.password),
      hostId: cfg.hostId,
      mcpToken: cfg.mcpToken,
      mcpUrl: getEffectiveMcpUrl(),
      mcpTokenUrl: getEffectiveMcpTokenUrl(),
      connectedAt,
      lastError,
      activeCalls,
      totalCalls,
      lastCallAt,
    };
  }

  return {
    start,
    stop,
    updateConfig,
    rotateToken,
    testRelay,
    getStatus,
    isOnline: () => Boolean(cfg.enabled && connected),
    getToolTransport: () => cfg.toolTransport,
  };
}
