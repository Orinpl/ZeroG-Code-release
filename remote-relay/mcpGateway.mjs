/**
 * ZeroG Code Remote MCP Gateway (zero external dependencies, Node >= 18)
 *
 * Exposes a standard MCP Streamable HTTP (2025-11-25) + OAuth 2.0/2.1 (RFC 6749,
 * RFC 7591, RFC 8414, RFC 9728) endpoint on the self-hosted ZeroG Remote Relay,
 * forwarding tool calls over an outbound SSE + POST reverse tunnel to the local
 * ZeroG Web Bridge daemon (~/.gemini/web-bridge/server.mjs).
 *
 * Zero workspace content or tool output is ever written to disk on the Relay.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MCP_DEFAULT_PROTOCOL = '2025-11-25';
const MCP_SERVER_NAME = 'zerog-web-mcp';
const MCP_SERVER_VERSION = '1.1.0';

const MULTI_HOST_INSTRUCTION_RULE =
  '8. Multi-Machine Routing: When multiple computers connect to this Relay, call `host_list` to list all registered/online machines (index, shortId, alias, hostname, OS, workspace cwd, and active selection), call `host_select(target=...)` to switch the active target machine across turns (or assign a persistent machine alias), or pass `host` (index like "1"/"2", shortId, alias, or deviceName substring) on any individual tool call to target a specific machine directly.';

const MCP_INSTRUCTIONS = [
  'ZeroG Web MCP connects you directly to the user\'s local IDE workspace and Remote Harness runtime.',
  '1. Session Alignment: If the user message starts with [ZeroG Workspace: sid=...], pass that exact `sid` in every tool call so tool cards, cwd, permissions, and task state align with the active IDE tab (and route automatically to that machine).',
  '2. Harness Bootstrap (Rules, Skills, Memory & Modes): Before editing code, debugging, reviewing, or running project workflows, call `get_context(kind="bootstrap", query="<topic keywords>", includeContent=true)` ONCE to load active workspace conventions, topic-matched skill docs (SKILL.md), memory notes, mode policy, and current task state in a single call.',
  '3. No Redundant Context Calls: Active workspace rules, local skills catalog, and local extended MCP servers are auto-injected once on your first MCP tool call in a new session; use `read_file` (also extracts .pdf/.xlsx/.docx/.ipynb and arbitrarily large .sqlite/.db), `read_image` (local image/PDF reader <= 15 MB with automatic local compression and `<base64_media>` sandbox passthrough), `session_search` (cross-engine Hermes/AGY/Web history recall), or `get_context(kind="skills"|"rules"|"memory", query="...", includeContent=true)` only when needed.',
  '4. Smart Patching, Diagnostics & Safety: Prefer built-in tools (`read_file`, `edit_file`, `write_file`, `undo_edit`, `delete_file`, `search_code`, `find_files`, `list_dir`) over shell commands. `edit_file` uses 4-tier fuzzy matching, guards against ambiguous multi-matches, returns exact modified line numbers + diff, and appends incremental IDE/syntax diagnostics — fix any newly introduced errors right away or revert with `undo_edit`.',
  '5. Programmatic Orchestration & Workflows: Use `execute_script` to collapse 3+ tool calls/loops into one local call; `update_plan` to track multi-step plans; `run_command(background=true)` + `job_output(action="wait"|"poll"|"kill")` for long builds; `mcp_list(includeSchema=true)` + `mcp_call` for local MCP servers; and `harness_learn` for persistent memory & staged SKILL.md updates.',
  '6. Live Directives: If a tool result appends a mid-turn user steering block (`### 用户中途补充指令`), circuit-breaker warning (`⚠️ 熔断提示`), or `needs_confirmation` (`actionId` -> poll `confirm_action`), prioritize and obey it immediately.',
  '7. Code Location Output Format: Cite local files and line numbers using inline backticks (`` `path/to/file.ext:123` ``), never Markdown hyperlinks.',
  MULTI_HOST_INSTRUCTION_RULE,
].join('\n');

function ensureMultiHostInstructions(raw) {
  const base = typeof raw === 'string' && raw.trim() ? raw.trim() : MCP_INSTRUCTIONS;
  if (base.includes('host_list') && base.includes('host_select')) return base;
  return `${base}\n${MULTI_HOST_INSTRUCTION_RULE}`;
}

const SID_PROP = {
  type: 'string',
  description: 'Optional ZeroG IDE session anchor from the [ZeroG Workspace: sid=...] message header for multi-tab and multi-machine alignment.',
};

const HOST_PROP = {
  type: 'string',
  description: 'Optional target machine selector (1-based index like "1"/"2", shortId, full hostId, alias, or deviceName/hostname substring from host_list) to execute this call on a specific connected machine.',
};

// Explicit MCP ToolAnnotations (always include destructiveHint:false on read-only tools for Gemini Web compatibility)
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const ROUTER_MCP_TOOLS = [
  {
    name: 'host_list',
    description: 'List all ZeroG machines connected or registered under your Relay account (online/offline status, active target selection, stable index, shortId, alias, hostname, OS platform, and active workspace path).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        onlineOnly: {
          type: 'boolean',
          description: 'When true, only return currently online machines (default: false).',
        },
      },
    },
  },
  {
    name: 'host_select',
    description: 'Select/switch the active target machine for subsequent workspace tool calls across turns, assign a persistent friendly machine alias, or remove a stale offline machine record.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Target machine selector: 1-based index from host_list (e.g. "1", "2"), shortId, full hostId, alias, deviceName/hostname/cwd substring, or "default"/"auto" to reset sticky selection back to the endpoint default.',
        },
        alias: {
          type: 'string',
          description: 'Optional persistent friendly nickname to set on the matched machine (e.g. "办公室电脑", "家里台式机", "MacBook"). Pass "" to clear.',
        },
        removeOffline: {
          type: 'boolean',
          description: 'When true, remove an offline stale machine record matching target from the Relay registry (refuses if online).',
        },
      },
      required: ['target'],
    },
  },
];

const ROUTER_TOOL_NAMES = new Set(ROUTER_MCP_TOOLS.map((t) => t.name));

export const DEFAULT_MCP_TOOLS = [
  {
    name: 'ws_info',
    description: 'Return active workspace path, OS/shell info, current permission mode policy, and a Harness summary (always-apply rules, skills/memory counts, enabled MCP servers, task state).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { sid: SID_PROP },
    },
  },
  {
    name: 'get_context',
    description: 'ZeroG Harness workspace reference loader: use kind="bootstrap" with optional topic keywords in query + includeContent=true ONCE per task to fetch active workspace conventions, matched skill docs, memory notes, mode policy, and task state in one call; or query specific rules/skills/memory/index/task.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['bootstrap', 'rules', 'skills', 'memory', 'index', 'task', 'all'],
          description: 'Context category: "bootstrap" (recommended one-shot full Harness bundle), "rules", "skills", "memory", "index", "task" (session goal/plan/budget), or "all".',
        },
        query: {
          type: 'string',
          description: 'Optional topic keywords (2-5 terms for relevance matching) or exact rule/skill name filter.',
        },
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
    description: 'Read a file in the workspace with 1-based line numbers (supports startLine/endLine slicing, auto-extracts .pdf/.xlsx/.docx/.ipynb and arbitrarily large .sqlite/.db databases to readable Markdown, warns on git merge conflicts, and suggests similar paths if not found).',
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
    description: 'Read a local image or scanned PDF (png/jpg/webp/gif/bmp/pdf, <= 15 MB). Silently downscales large screenshots locally (~10-65 KB) and returns both a native MCP image block and a `<base64_media>` block for cloud sandbox `view_file` inspection.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the local image or PDF file.' },
        maxDimension: { type: 'number', description: 'Max long-edge pixel dimension for preview compression (default: 800, or 1280 for > 400 KB images).' },
        quality: { type: 'number', description: 'JPEG quality 30-95 for preview compression (default: 72).' },
        raw: { type: 'boolean', description: 'Preserve lossless original bytes without downscaling (paginates 45 KB Base64 chunks via chunkIndex).' },
        chunkIndex: { type: 'number', description: '0-based Base64 chunk index when streaming multi-chunk raw files (default: 0).' },
        includeBase64: { type: 'boolean', description: 'Emit `<base64_media>` text block for cloud sandbox `view_file` decoding (default: true on remote MCP).' },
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
    name: 'undo_edit',
    description: 'Revert a file to its pre-write snapshot captured before the latest edit_file or write_file call.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        listOnly: { type: 'boolean', description: 'Only list available snapshots.' },
        stepsBack: { type: 'number', description: 'Snapshots to roll back (default: 1).' },
        sid: SID_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'execute_script',
    description: 'Run a local JavaScript or Python script that calls ZeroG workspace tools programmatically over local RPC.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Script body.' },
        language: { type: 'string', enum: ['javascript', 'python'] },
        allowWrites: { type: 'boolean' },
        maxToolCalls: { type: 'number' },
        timeoutMs: { type: 'number' },
        sid: SID_PROP,
      },
      required: ['code'],
    },
  },
  {
    name: 'session_search',
    description: 'Search or read past conversations across Hermes state.db, AGY SQLite DBs, and Gemini Web history.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        sessionId: { type: 'string' },
        action: { type: 'string', enum: ['search', 'recent', 'read'] },
        source: { type: 'string', enum: ['all', 'hermes', 'agy', 'web'] },
        limit: { type: 'number' },
        maxTurns: { type: 'number' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'harness_learn',
    description: 'Self-improvement manager for persistent memory and staged procedural skills.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['memory_add', 'memory_patch', 'memory_remove', 'skill_stage', 'skill_list_staged', 'skill_apply'],
        },
        name: { type: 'string' },
        description: { type: 'string' },
        content: { type: 'string' },
        target: { type: 'string' },
        replacement: { type: 'string' },
        replaceAll: { type: 'boolean' },
        sid: SID_PROP,
      },
      required: ['action'],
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

const DEFAULT_TOOL_ANNOTATIONS = new Map(
  [...ROUTER_MCP_TOOLS, ...DEFAULT_MCP_TOOLS].filter((t) => t?.annotations).map((t) => [t.name, t.annotations])
);

function buildEffectiveToolsList(tools) {
  const rawList = Array.isArray(tools) && tools.length ? tools : DEFAULT_MCP_TOOLS;
  const out = [...ROUTER_MCP_TOOLS];
  const seen = new Set(out.map((t) => t.name));

  for (const rawTool of rawList) {
    if (!rawTool || typeof rawTool !== 'object' || !rawTool.name) continue;
    if (seen.has(rawTool.name)) continue;
    seen.add(rawTool.name);

    const annotations =
      rawTool.annotations || (DEFAULT_TOOL_ANNOTATIONS.has(rawTool.name) ? DEFAULT_TOOL_ANNOTATIONS.get(rawTool.name) : undefined);
    let inputSchema = rawTool.inputSchema;
    if (!ROUTER_TOOL_NAMES.has(rawTool.name) && inputSchema && typeof inputSchema === 'object') {
      const props = inputSchema.properties && typeof inputSchema.properties === 'object' ? inputSchema.properties : {};
      if (!props.host) {
        inputSchema = {
          ...inputSchema,
          properties: {
            ...props,
            host: HOST_PROP,
          },
        };
      }
    }
    out.push({
      ...rawTool,
      ...(annotations ? { annotations } : {}),
      ...(inputSchema ? { inputSchema } : {}),
    });
  }
  return out;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRouterEndpointId(id) {
  return id === 'router' || id === 'auto';
}

function isValidHostId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(id) && !isRouterEndpointId(id);
}

function sanitizeShortText(v, maxLen = 120) {
  return typeof v === 'string' ? v.trim().slice(0, maxLen) : '';
}

function isAllowedOAuthRedirect(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

export function createMcpGateway({
  config,
  sessionSecret,
  verifyHostCredentials,
  getAuthPolicy,
  getBaseUrl,
  getBearerToken,
  getClientIp,
  checkRateLimit,
  safeEqual,
  sha256Hex,
  readJsonBody,
  sendJson,
  writeSse,
}) {
  const hostsFile = config.mcpHostsFile;
  const callTimeoutMs = Math.max(15000, Math.min(180000, Number(config.mcpCallTimeoutMs || 95000)));
  const encKey = crypto.createHash('sha256').update(`zerog-mcp-enc:${sessionSecret}`, 'utf8').digest();

  /** @type {Map<string, any>} hostId -> persisted metadata */
  const persistedHosts = new Map();
  /** @type {Map<string, { selectedHostId: string, updatedAt: number }>} owner -> sticky target */
  const ownerRouting = new Map();
  /** @type {Map<string, any>} hostId -> { res, connectedAt, pendingCalls: Map<string, { resolve, timer }> } */
  const liveHosts = new Map();
  /** @type {Map<string, { endpointKey: string, owner: string, selectedHostId: string, createdAt: number, lastSeenAt: number }>} */
  const mcpSessions = new Map();
  /** @type {Map<string, any>} code -> OAuth grant */
  const oauthCodes = new Map();
  /** @type {Map<string, { hostId: string, isRouter: boolean, redirectUri: string, state: string, codeChallenge: string, codeChallengeMethod: string, expiresAt: number }>} */
  const oauthConsentNonces = new Map();

  let callSeq = 0;

  function encryptSecret(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ct = Buffer.concat([cipher.update(String(plain || ''), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
  }

  function decryptSecret(encoded) {
    try {
      const parts = String(encoded || '').split('.');
      if (parts.length !== 3) return '';
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const ct = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch (_) {
      return '';
    }
  }

  function signRouterMcpToken(owner) {
    const payload = {
      v: 1,
      o: String(owner || 'open'),
      iat: Date.now(),
      n: crypto.randomBytes(8).toString('base64url'),
    };
    const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', encKey).update(`router:${bodyB64}`).digest('base64url');
    return `zgr_${bodyB64}.${sig}`;
  }

  function verifyRouterMcpToken(rawToken) {
    const token = String(rawToken || '').trim();
    if (!token.startsWith('zgr_')) return null;
    const rest = token.slice(4);
    const dot = rest.indexOf('.');
    if (dot <= 0) return null;
    const bodyB64 = rest.slice(0, dot);
    const sig = rest.slice(dot + 1);
    const expectedSig = crypto.createHmac('sha256', encKey).update(`router:${bodyB64}`).digest('base64url');
    if (!safeEqual(sig, expectedSig)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed.o !== 'string' || !parsed.o) return null;
      return { owner: parsed.o, iat: Number(parsed.iat || 0) };
    } catch (_) {
      return null;
    }
  }

  function loadPersistedHosts() {
    if (!hostsFile) return;
    try {
      if (!fs.existsSync(hostsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
      const entries = parsed?.hosts && typeof parsed.hosts === 'object' ? parsed.hosts : parsed;
      if (entries && typeof entries === 'object') {
        for (const [hid, rec] of Object.entries(entries)) {
          if (!isValidHostId(hid) || !rec || typeof rec !== 'object') continue;
          persistedHosts.set(hid, {
            hostId: hid,
            owner: String(rec.owner || 'open'),
            deviceName: String(rec.deviceName || 'ZeroG Desktop'),
            alias: sanitizeShortText(rec.alias, 60),
            hostname: sanitizeShortText(rec.hostname, 80),
            platform: sanitizeShortText(rec.platform, 80),
            arch: sanitizeShortText(rec.arch, 32),
            cwd: sanitizeShortText(rec.cwd, 260),
            bridgeVersion: sanitizeShortText(rec.bridgeVersion, 32),
            hostSecretHash: String(rec.hostSecretHash || ''),
            mcpTokenHash: String(rec.mcpTokenHash || ''),
            mcpTokenEnc: String(rec.mcpTokenEnc || ''),
            tools: Array.isArray(rec.tools) && rec.tools.length ? rec.tools : null,
            instructions: typeof rec.instructions === 'string' && rec.instructions.trim() ? rec.instructions : '',
            createdAt: Number(rec.createdAt || Date.now()),
            lastSeenAt: Number(rec.lastSeenAt || Date.now()),
          });
        }
      }
      if (parsed?.routing && typeof parsed.routing === 'object') {
        for (const [ownerKey, r] of Object.entries(parsed.routing)) {
          if (!ownerKey || !r || typeof r !== 'object') continue;
          const sel = String(r.selectedHostId || '').trim();
          if (sel && persistedHosts.has(sel) && persistedHosts.get(sel).owner === ownerKey) {
            ownerRouting.set(ownerKey, {
              selectedHostId: sel,
              updatedAt: Number(r.updatedAt || Date.now()),
            });
          }
        }
      }
    } catch (err) {
      console.error('[mcp-gateway] Failed to load mcp-hosts.json:', err.message);
    }
  }

  function savePersistedHosts() {
    if (!hostsFile) return;
    try {
      fs.mkdirSync(path.dirname(hostsFile), { recursive: true });
      const obj = {};
      for (const [hid, rec] of persistedHosts) {
        obj[hid] = {
          hostId: rec.hostId,
          owner: rec.owner,
          deviceName: rec.deviceName,
          ...(rec.alias ? { alias: rec.alias } : {}),
          ...(rec.hostname ? { hostname: rec.hostname } : {}),
          ...(rec.platform ? { platform: rec.platform } : {}),
          ...(rec.arch ? { arch: rec.arch } : {}),
          ...(rec.cwd ? { cwd: rec.cwd } : {}),
          ...(rec.bridgeVersion ? { bridgeVersion: rec.bridgeVersion } : {}),
          hostSecretHash: rec.hostSecretHash,
          mcpTokenHash: rec.mcpTokenHash,
          mcpTokenEnc: rec.mcpTokenEnc,
          tools: rec.tools || undefined,
          instructions: rec.instructions || undefined,
          createdAt: rec.createdAt,
          lastSeenAt: rec.lastSeenAt,
        };
      }
      const routingObj = {};
      for (const [ownerKey, r] of ownerRouting) {
        if (r?.selectedHostId && persistedHosts.get(r.selectedHostId)?.owner === ownerKey) {
          routingObj[ownerKey] = {
            selectedHostId: r.selectedHostId,
            updatedAt: Number(r.updatedAt || Date.now()),
          };
        }
      }
      const tmp = `${hostsFile}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ schemaVersion: 2, hosts: obj, routing: routingObj }, null, 2) + '\n',
        { mode: 0o600 }
      );
      fs.renameSync(tmp, hostsFile);
    } catch (err) {
      console.error('[mcp-gateway] Failed to persist mcp-hosts.json:', err.message);
    }
  }

  loadPersistedHosts();

  function isHostOnline(hostId) {
    const live = liveHosts.get(hostId);
    return Boolean(live && live.res && !live.res.writableEnded && !live.res.destroyed);
  }

  function computeShortIdsForRecords(records) {
    const rawBases = records.map((r) => String(r.hostId || '').replace(/^zgm_/, ''));
    const result = new Map();
    for (let i = 0; i < records.length; i++) {
      const base = rawBases[i] || records[i].hostId;
      let len = Math.min(6, base.length);
      while (len < base.length) {
        const prefix = base.slice(0, len).toLowerCase();
        const collides = rawBases.some((other, j) => j !== i && (other || '').slice(0, len).toLowerCase() === prefix);
        if (!collides) break;
        len += 2;
      }
      result.set(records[i].hostId, base.slice(0, len));
    }
    return result;
  }

  function getEffectiveSelectedHostId(owner, mcpSessionObj, entryHostId) {
    if (mcpSessionObj?.selectedHostId) {
      const sRec = persistedHosts.get(mcpSessionObj.selectedHostId);
      if (sRec && sRec.owner === owner) return sRec.hostId;
    }
    const sticky = ownerRouting.get(owner);
    if (sticky?.selectedHostId) {
      const oRec = persistedHosts.get(sticky.selectedHostId);
      if (oRec && oRec.owner === owner) return oRec.hostId;
    }
    if (entryHostId && !isRouterEndpointId(entryHostId)) {
      const eRec = persistedHosts.get(entryHostId);
      if (eRec && eRec.owner === owner) return eRec.hostId;
    }
    const onlineSameOwner = [];
    for (const rec of persistedHosts.values()) {
      if (rec.owner === owner && isHostOnline(rec.hostId)) onlineSameOwner.push(rec);
    }
    if (onlineSameOwner.length === 1) return onlineSameOwner[0].hostId;
    return '';
  }

  function getOwnerHostPool(owner, { mcpSessionObj = null, entryHostId = '' } = {}) {
    const list = [];
    for (const rec of persistedHosts.values()) {
      if (rec.owner === owner) list.push(rec);
    }
    // Sort stably by createdAt ascending so #1, #2 indices never shuffle across reconnects
    list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.hostId.localeCompare(b.hostId));
    const shortIds = computeShortIdsForRecords(list);
    const selectedId = getEffectiveSelectedHostId(owner, mcpSessionObj, entryHostId);

    return list.map((rec, idx) => {
      const live = liveHosts.get(rec.hostId);
      const online = isHostOnline(rec.hostId);
      const shortId = shortIds.get(rec.hostId) || rec.hostId.slice(0, 8);
      const label = rec.alias ? `${rec.alias} (${rec.deviceName})` : rec.deviceName;
      return {
        index: idx + 1,
        hostId: rec.hostId,
        shortId,
        deviceName: rec.deviceName,
        alias: rec.alias || '',
        label,
        hostname: rec.hostname || '',
        platform: rec.platform || '',
        arch: rec.arch || '',
        cwd: rec.cwd || '',
        bridgeVersion: rec.bridgeVersion || '',
        online,
        isSelected: rec.hostId === selectedId,
        isEntryDefault: Boolean(entryHostId && rec.hostId === entryHostId),
        connectedAt: online ? (live?.connectedAt || 0) : 0,
        lastSeenAt: rec.lastSeenAt || 0,
        pendingCalls: online ? (live?.pendingCalls?.size || 0) : 0,
        toolsCount: (rec.tools || DEFAULT_MCP_TOOLS).length,
        rec,
      };
    });
  }

  function matchHostInPool(pool, selectorRaw) {
    const q = String(selectorRaw || '').trim();
    if (!q) return { notFound: true };
    const ql = q.toLowerCase();

    // 1. Exact hostId or exact shortId
    const exactId = pool.find((h) => h.hostId.toLowerCase() === ql || h.shortId.toLowerCase() === ql);
    if (exactId) return { host: exactId };

    // 2. 1-based index (#1, 1, #2, 2)
    const idxMatch = ql.match(/^#?(\d+)$/);
    if (idxMatch) {
      const n = Number(idxMatch[1]);
      const byIdx = pool.find((h) => h.index === n);
      if (byIdx) return { host: byIdx };
    }

    // 3. Exact alias, deviceName, or hostname
    const exactNameMatches = pool.filter(
      (h) =>
        (h.alias && h.alias.toLowerCase() === ql) ||
        (h.deviceName && h.deviceName.toLowerCase() === ql) ||
        (h.hostname && h.hostname.toLowerCase() === ql)
    );
    if (exactNameMatches.length === 1) return { host: exactNameMatches[0] };
    if (exactNameMatches.length > 1) return { ambiguous: exactNameMatches };

    // 4. Short/raw hostId prefix (>= 4 chars)
    if (ql.length >= 4) {
      const stripped = ql.replace(/^zgm_/, '');
      const prefixMatches = pool.filter((h) =>
        h.hostId.replace(/^zgm_/, '').toLowerCase().startsWith(stripped)
      );
      if (prefixMatches.length === 1) return { host: prefixMatches[0] };
      if (prefixMatches.length > 1) return { ambiguous: prefixMatches };
    }

    // 5. Substring match on alias, deviceName, hostname, cwd, platform
    const subMatches = pool.filter((h) =>
      [h.alias, h.deviceName, h.hostname, h.cwd, h.platform]
        .filter(Boolean)
        .some((field) => field.toLowerCase().includes(ql))
    );
    if (subMatches.length === 1) return { host: subMatches[0] };
    if (subMatches.length > 1) return { ambiguous: subMatches };

    return { notFound: true };
  }

  function parseSidHostTag(rawSid) {
    const s = String(rawSid || '').trim();
    if (!s) return { cleanSid: '', hostTag: '' };
    const atIdx = s.lastIndexOf('@');
    if (atIdx <= 0 || atIdx >= s.length - 1) return { cleanSid: s, hostTag: '' };
    const cleanSid = s.slice(0, atIdx).trim();
    const hostTag = s.slice(atIdx + 1).trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(hostTag)) return { cleanSid: s, hostTag: '' };
    return { cleanSid, hostTag };
  }

  function formatHostSummaryLine(h) {
    const statusIcon = h.online ? '🟢 在线' : '⚪ 离线';
    const selTag = h.isSelected ? ' ★[当前选中]' : '';
    const metaParts = [];
    if (h.hostname && h.hostname !== h.deviceName) metaParts.push(`主机=${h.hostname}`);
    if (h.platform) metaParts.push(`系统=${h.platform}`);
    if (h.cwd) metaParts.push(`工作区=${h.cwd}`);
    const metaSuffix = metaParts.length ? ` — ${metaParts.join(' | ')}` : '';
    return `#${h.index} [${statusIcon}]${selTag} ${h.label} (shortId: ${h.shortId})${metaSuffix}`;
  }

  function formatHostListReport(pool, { onlineOnly = false, entryHostId = '', owner = '' } = {}) {
    const visible = onlineOnly ? pool.filter((h) => h.online) : pool;
    const onlineCount = pool.filter((h) => h.online).length;
    const sticky = ownerRouting.get(owner);
    const selected = pool.find((h) => h.isSelected) || null;
    const header = `ZeroG Web MCP 设备列表（在线 ${onlineCount} / 已注册 ${pool.length} 台${
      selected ? ` · 当前默认目标: #${selected.index} ${selected.label} [${selected.shortId}]` : ' · 尚未指定默认目标'
    }${sticky?.selectedHostId ? ' · 跨轮次锁定生效中' : ''}）：`;

    const lines = visible.length
      ? visible.map((h) => `- ${formatHostSummaryLine(h)}`)
      : ['- （当前无匹配设备）'];

    const payload = {
      totalHosts: pool.length,
      onlineHosts: onlineCount,
      selectedHostId: selected?.hostId || '',
      selectedShortId: selected?.shortId || '',
      stickyLocked: Boolean(sticky?.selectedHostId),
      entryEndpoint: isRouterEndpointId(entryHostId) ? 'router' : entryHostId,
      hosts: visible.map((h) => ({
        index: h.index,
        shortId: h.shortId,
        hostId: h.hostId,
        deviceName: h.deviceName,
        ...(h.alias ? { alias: h.alias } : {}),
        ...(h.hostname ? { hostname: h.hostname } : {}),
        ...(h.platform ? { platform: h.platform } : {}),
        ...(h.cwd ? { cwd: h.cwd } : {}),
        online: h.online,
        isSelected: h.isSelected,
        connectedAt: h.connectedAt,
        lastSeenAt: h.lastSeenAt,
        pendingCalls: h.pendingCalls,
      })),
    };

    return `${header}\n${lines.join('\n')}\n\n提示：调用 \`host_select(target="<序号/shortId/别名/设备名>")\` 可持久切换当前操作机器（传 \`alias="..."\` 可设置记忆别名，传 \`target="default"\` 可恢复默认），或在任意单次工具调用中传 \`host="<序号/shortId/别名>"\` 定向执行。\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
  }

  function handleRouterNativeTool(toolName, toolArgs, { owner, mcpSessionObj, entryHostId }) {
    const safeArgs = toolArgs && typeof toolArgs === 'object' ? toolArgs : {};
    let pool = getOwnerHostPool(owner, { mcpSessionObj, entryHostId });

    if (toolName === 'host_list') {
      const text = formatHostListReport(pool, {
        onlineOnly: Boolean(safeArgs.onlineOnly),
        entryHostId,
        owner,
      });
      return { content: [{ type: 'text', text }], isError: false };
    }

    if (toolName === 'host_select') {
      const rawTarget = String(safeArgs.target || '').trim();
      if (!rawTarget) {
        return {
          content: [{ type: 'text', text: `请提供 target 参数（可选设备如下）：\n${formatHostListReport(pool, { entryHostId, owner })}` }],
          isError: true,
        };
      }

      if (/^(default|auto|reset)$/i.test(rawTarget) && !safeArgs.removeOffline && safeArgs.alias === undefined) {
        if (mcpSessionObj) mcpSessionObj.selectedHostId = '';
        ownerRouting.delete(owner);
        savePersistedHosts();
        pool = getOwnerHostPool(owner, { mcpSessionObj, entryHostId });
        const defHost = pool.find((h) => h.isSelected);
        return {
          content: [
            {
              type: 'text',
              text: `已清除跨轮次机器锁定，恢复默认路由${
                defHost ? `（当前默认目标: #${defHost.index} ${defHost.label} [${defHost.shortId}]）` : ''
              }。\n\n${formatHostListReport(pool, { entryHostId, owner })}`,
            },
          ],
          isError: false,
        };
      }

      const match = matchHostInPool(pool, rawTarget);
      if (match.ambiguous) {
        const cands = match.ambiguous.map((h) => formatHostSummaryLine(h)).join('\n- ');
        return {
          content: [
            {
              type: 'text',
              text: `目标 "${rawTarget}" 同时匹配到多台设备，请使用更精确的序号（如 "1" / "2"）或 shortId：\n- ${cands}`,
            },
          ],
          isError: true,
        };
      }
      if (!match.host) {
        return {
          content: [
            {
              type: 'text',
              text: `未找到匹配 "${rawTarget}" 的机器。\n\n${formatHostListReport(pool, { entryHostId, owner })}`,
            },
          ],
          isError: true,
        };
      }

      const targetHost = match.host;

      if (safeArgs.removeOffline === true) {
        if (targetHost.online) {
          return {
            content: [{ type: 'text', text: `拒绝移除：设备 #${targetHost.index} ${targetHost.label} (${targetHost.shortId}) 当前在线，仅允许清理已离线的失效设备记录。` }],
            isError: true,
          };
        }
        if (entryHostId && targetHost.hostId === entryHostId) {
          return {
            content: [{ type: 'text', text: `拒绝移除：设备 ${targetHost.label} (${targetHost.shortId}) 是当前 MCP 连接的授权入口主机，移除会导致当前连接鉴权失效。` }],
            isError: true,
          };
        }
        persistedHosts.delete(targetHost.hostId);
        if (ownerRouting.get(owner)?.selectedHostId === targetHost.hostId) {
          ownerRouting.delete(owner);
        }
        if (mcpSessionObj?.selectedHostId === targetHost.hostId) {
          mcpSessionObj.selectedHostId = '';
        }
        savePersistedHosts();
        pool = getOwnerHostPool(owner, { mcpSessionObj, entryHostId });
        return {
          content: [
            {
              type: 'text',
              text: `已清理离线设备记录: ${targetHost.label} (${targetHost.shortId})。\n\n${formatHostListReport(pool, { entryHostId, owner })}`,
            },
          ],
          isError: false,
        };
      }

      let aliasNote = '';
      if (typeof safeArgs.alias === 'string') {
        const nextAlias = sanitizeShortText(safeArgs.alias, 60);
        targetHost.rec.alias = nextAlias;
        aliasNote = nextAlias ? `（已绑定持久化别名: "${nextAlias}"）` : '（已清除设备别名）';
      }

      if (mcpSessionObj) mcpSessionObj.selectedHostId = targetHost.hostId;
      ownerRouting.set(owner, { selectedHostId: targetHost.hostId, updatedAt: Date.now() });
      savePersistedHosts();

      pool = getOwnerHostPool(owner, { mcpSessionObj, entryHostId });
      const updated = pool.find((h) => h.hostId === targetHost.hostId) || targetHost;
      const offlineWarn = updated.online
        ? ''
        : '\n⚠️ 注意：该机器当前处于【离线】状态，需开启该机器上的 VS Code 或本地 Web Bridge 后才能执行工作区工具。';

      return {
        content: [
          {
            type: 'text',
            text: `✅ 已切换当前目标操作机器为：#${updated.index} ${updated.label} (shortId: ${updated.shortId})${aliasNote}${
              updated.cwd ? `\n当前工作区: \`${updated.cwd}\`` : ''
            }${updated.platform ? ` | 系统: ${updated.platform}` : ''}${offlineWarn}`,
          },
        ],
        isError: false,
      };
    }

    return { content: [{ type: 'text', text: `Unknown router tool: ${toolName}` }], isError: true };
  }

  function resolveTargetHostForWorkspaceCall({ owner, entryHostId, mcpSessionObj, toolArgs }) {
    const safeArgs = toolArgs && typeof toolArgs === 'object' ? toolArgs : {};
    const pool = getOwnerHostPool(owner, { mcpSessionObj, entryHostId });
    if (!pool.length) {
      return {
        ok: false,
        errorText: '当前中继服务器下尚无已注册的 ZeroG 桌面设备，请先在电脑上启动 ZeroG Web Bridge 并连接中继。',
      };
    }

    const cleanArgs = { ...safeArgs };
    const explicitHostArg = typeof cleanArgs.host === 'string' ? cleanArgs.host.trim() : '';
    delete cleanArgs.host;

    const { cleanSid, hostTag } = parseSidHostTag(cleanArgs.sid);
    if (hostTag) {
      cleanArgs.sid = cleanSid;
    }

    const onlinePeersSummary = () => {
      const online = pool.filter((h) => h.online);
      return online.length
        ? `当前在线的设备（共 ${online.length} 台）：\n${online.map((h) => `- ${formatHostSummaryLine(h)}`).join('\n')}`
        : '当前账号下所有已注册设备均处于离线状态，请检查目标电脑的 VS Code 或本地 Web Bridge 是否正在运行。';
    };

    // Tier 1: Explicit per-call `args.host`
    if (explicitHostArg) {
      const m = matchHostInPool(pool, explicitHostArg);
      if (m.ambiguous) {
        return {
          ok: false,
          errorText: `参数 host="${explicitHostArg}" 匹配到多台机器，请改用精确序号或 shortId：\n${m.ambiguous
            .map((h) => `- ${formatHostSummaryLine(h)}`)
            .join('\n')}`,
        };
      }
      if (!m.host) {
        return {
          ok: false,
          errorText: `未找到参数 host="${explicitHostArg}" 对应的机器。\n${onlinePeersSummary()}`,
        };
      }
      if (!m.host.online) {
        return {
          ok: false,
          errorText: `指定的目标机器 #${m.host.index} ${m.host.label} (${m.host.shortId}) 当前离线。\n${onlinePeersSummary()}`,
        };
      }
      return { ok: true, host: m.host, cleanArgs, poolSize: pool.length };
    }

    // Tier 2: IDE Session Anchor `sid@hostTag` (e.g. `s4f8a1@ee43d7`)
    if (hostTag) {
      const m = matchHostInPool(pool, hostTag);
      if (m.host) {
        if (!m.host.online) {
          return {
            ok: false,
            errorText: `发起当前 IDE 会话的机器 #${m.host.index} ${m.host.label} (${m.host.shortId}) 当前隧道离线，请等待其自动重连后再试。`,
          };
        }
        return { ok: true, host: m.host, cleanArgs, poolSize: pool.length };
      }
    }

    // Tier 3: Session or Owner sticky selection (`host_select`)
    const stickyHostId = mcpSessionObj?.selectedHostId || ownerRouting.get(owner)?.selectedHostId || '';
    if (stickyHostId) {
      const stickyHost = pool.find((h) => h.hostId === stickyHostId);
      if (stickyHost) {
        if (!stickyHost.online) {
          return {
            ok: false,
            errorText: `当前选中的操作机器 #${stickyHost.index} ${stickyHost.label} (${stickyHost.shortId}) 已离线（为安全起见未自动跳转到其他电脑执行）。\n${onlinePeersSummary()}\n请调用 \`host_select(target="...")\` 切换目标机器，或恢复该电脑在线。`,
          };
        }
        return { ok: true, host: stickyHost, cleanArgs, poolSize: pool.length };
      }
    }

    // Tier 4: Concrete entry host (`/mcp/<entryHostId>`)
    if (entryHostId && !isRouterEndpointId(entryHostId)) {
      const entryHost = pool.find((h) => h.hostId === entryHostId);
      if (entryHost && entryHost.online) {
        return { ok: true, host: entryHost, cleanArgs, poolSize: pool.length };
      }
      const onlinePeers = pool.filter((h) => h.online);
      if (onlinePeers.length > 0) {
        return {
          ok: false,
          errorText: `默认入口机器 ${entryHost ? `#${entryHost.index} ${entryHost.label} (${entryHost.shortId})` : entryHostId} 当前离线，但检测到同账号下有 ${onlinePeers.length} 台其他在线设备：\n${onlinePeers
            .map((h) => `- ${formatHostSummaryLine(h)}`)
            .join('\n')}\n请先调用 \`host_select(target="<序号或shortId>")\` 切换到目标在线机器（或在工具参数中传 \`host\`）后再执行。`,
        };
      }
      return {
        ok: false,
        errorText: 'ZeroG Code 桌面端 Web Bridge 当前离线（同账号下暂无在线机器），请确认目标电脑已启动 VS Code 或本地 Web Bridge。',
      };
    }

    // Tier 5: Unified `/mcp/router` (or `/mcp`) auto-selection when 1 host is online
    const onlinePeers = pool.filter((h) => h.online);
    if (onlinePeers.length === 1) {
      return { ok: true, host: onlinePeers[0], cleanArgs, poolSize: pool.length };
    }
    if (onlinePeers.length > 1) {
      return {
        ok: false,
        errorText: `当前有 ${onlinePeers.length} 台机器同时在线且尚未指定默认目标机器，请先调用 \`host_select(target="<序号/shortId/设备名>")\` 选中要操作的机器（或在工具参数中传 \`host\`）：\n${onlinePeers
          .map((h) => `- ${formatHostSummaryLine(h)}`)
          .join('\n')}`,
      };
    }
    return {
      ok: false,
      errorText: 'ZeroG Code 桌面端 Web Bridge 当前全部离线，请确认目标电脑已启动 VS Code 或本地 Web Bridge。',
    };
  }

  function getMcpBaseUrl(req) {
    if (config.mcpPublicUrl) return config.mcpPublicUrl;
    const reqProto = config.trustProxy
      ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
      : (req.socket?.encrypted ? 'https' : 'http');
    const reqHost = config.trustProxy
      ? String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
      : String(req.headers.host || '').split(',')[0].trim();
    if (reqProto === 'https' && reqHost) {
      return `https://${reqHost}`;
    }
    return getBaseUrl(req);
  }

  function setMcpCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Mcp-Protocol-Version');
  }

  function sendMcpJson(res, statusCode, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    setMcpCorsHeaders(res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendMcpSseSingle(res, payload, extraHeaders = {}) {
    const body = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    setMcpCorsHeaders(res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders,
    });
    res.end(body);
  }

  function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let done = false;
      req.on('data', (chunk) => {
        if (done) return;
        total += chunk.length;
        if (total > maxBytes) {
          done = true;
          const err = new Error('Payload too large');
          err.statusCode = 413;
          reject(err);
          try { req.destroy(); } catch (_) {}
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (err) => {
        if (done) return;
        done = true;
        reject(err);
      });
    });
  }

  function verifyHostBearer(req, urlObj, hostId) {
    const rec = persistedHosts.get(hostId);
    if (!rec) return null;
    const secret = getBearerToken(req, urlObj);
    if (!secret || !safeEqual(sha256Hex(secret), rec.hostSecretHash)) return null;
    return rec;
  }

  function verifyMcpClientAuth(req, urlObj, { isRouter, hostRec }) {
    const token = getBearerToken(req, urlObj);
    if (!token) return { ok: false };

    const routerClaim = verifyRouterMcpToken(token);
    if (isRouter) {
      if (routerClaim) return { ok: true, owner: routerClaim.owner };
      const tokenHash = sha256Hex(token);
      for (const rec of persistedHosts.values()) {
        if (rec.mcpTokenHash && safeEqual(tokenHash, rec.mcpTokenHash)) {
          return { ok: true, owner: rec.owner, matchedHostId: rec.hostId };
        }
      }
      return { ok: false };
    }

    if (!hostRec) return { ok: false };
    if (safeEqual(sha256Hex(token), hostRec.mcpTokenHash)) {
      return { ok: true, owner: hostRec.owner };
    }
    if (routerClaim && routerClaim.owner === hostRec.owner) {
      return { ok: true, owner: hostRec.owner };
    }
    return { ok: false };
  }

  function createMcpSession(endpointKey, owner) {
    if (mcpSessions.size >= 1000) {
      let oldestKey = '';
      let oldestTs = Infinity;
      for (const [k, v] of mcpSessions) {
        if (v.lastSeenAt < oldestTs) {
          oldestTs = v.lastSeenAt;
          oldestKey = k;
        }
      }
      if (oldestKey) mcpSessions.delete(oldestKey);
    }
    const sid = 'zgs_' + crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    mcpSessions.set(sid, { endpointKey, owner, selectedHostId: '', createdAt: now, lastSeenAt: now });
    return sid;
  }

  function getOrKeepMcpSession(req, endpointKey, owner, createIfMissing = false) {
    const incoming = String(req.headers['mcp-session-id'] || '').trim();
    if (incoming && mcpSessions.has(incoming)) {
      const entry = mcpSessions.get(incoming);
      if (entry.endpointKey === endpointKey && entry.owner === owner) {
        entry.lastSeenAt = Date.now();
        return incoming;
      }
    }
    return createIfMissing ? createMcpSession(endpointKey, owner) : incoming;
  }

  function dispatchToolCallToHost(hostId, { mcpSessionId, tool, args, timeoutMs }) {
    const live = liveHosts.get(hostId);
    if (!live || !live.res || live.res.writableEnded || live.res.destroyed) {
      return Promise.resolve({
        ok: false,
        error: 'host_offline',
        message: 'ZeroG Code desktop Web Bridge is currently offline. Make sure VS Code or local Web Bridge is running.',
      });
    }

    const callId = `mc_${Date.now().toString(36)}_${++callSeq}`;
    const effTimeout = Math.max(5000, Math.min(callTimeoutMs, Number(timeoutMs || callTimeoutMs)));

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        live.pendingCalls.delete(callId);
        resolve({
          ok: false,
          error: 'timeout',
          message: `Tool "${tool}" timed out after ${Math.round(effTimeout / 1000)}s waiting for local ZeroG Web Bridge.`,
        });
      }, effTimeout);

      live.pendingCalls.set(callId, { resolve, timer });
      const sent = writeSse(live.res, 'mcp_call', {
        callId,
        hostId,
        mcpSessionId: mcpSessionId || '',
        tool,
        args: args && typeof args === 'object' ? args : {},
        timeoutMs: effTimeout,
      });
      if (!sent) {
        clearTimeout(timer);
        live.pendingCalls.delete(callId);
        resolve({
          ok: false,
          error: 'host_write_failed',
          message: 'Failed to forward MCP call to ZeroG desktop tunnel (reconnecting).',
        });
      }
    });
  }

  function decorateMcpResultWithHostBadge(mcpResult, targetHost, poolSize) {
    if (!mcpResult || !Array.isArray(mcpResult.content) || poolSize <= 1 || !targetHost) {
      return mcpResult;
    }
    const badge = `[ZeroG Host: #${targetHost.index} ${targetHost.label} (${targetHost.shortId})]`;
    const idx = mcpResult.content.findIndex((c) => c && c.type === 'text' && typeof c.text === 'string');
    if (idx < 0) return mcpResult;
    const curText = mcpResult.content[idx].text;
    if (curText.startsWith('[ZeroG Host:')) return mcpResult;
    const nextContent = mcpResult.content.slice();
    nextContent[idx] = { ...nextContent[idx], text: `${badge}\n${curText}` };
    return { ...mcpResult, content: nextContent };
  }

  function formatToolReplyToMcpResult(reply) {
    if (!reply || typeof reply !== 'object') {
      return { content: [{ type: 'text', text: 'Empty response from ZeroG Web Bridge.' }], isError: true };
    }
    if (reply.image && typeof reply.image === 'object' && reply.image.data && reply.image.mimeType) {
      const content = [];
      if (typeof reply.text === 'string' && reply.text.trim()) {
        content.push({ type: 'text', text: reply.text });
      }
      content.push({
        type: 'image',
        data: String(reply.image.data),
        mimeType: String(reply.image.mimeType),
      });
      return { content, isError: Boolean(reply.isError || reply.ok === false) };
    }
    if (Array.isArray(reply.content) && reply.content.length) {
      return { content: reply.content, isError: Boolean(reply.isError || reply.ok === false) };
    }
    const text =
      typeof reply.text === 'string'
        ? reply.text
        : typeof reply.result === 'string'
          ? reply.result
          : reply.result !== undefined
            ? JSON.stringify(reply.result, null, 2)
            : String(reply.message || reply.error || 'Unknown error');
    return {
      content: [{ type: 'text', text }],
      isError: Boolean(reply.isError || reply.ok === false),
    };
  }

  function issueOAuthCode({ hostId, mcpToken, redirectUri, codeChallenge, codeChallengeMethod }) {
    const code = 'zgc_' + crypto.randomBytes(24).toString('base64url');
    oauthCodes.set(code, {
      hostId,
      mcpToken,
      redirectUri,
      codeChallenge: String(codeChallenge || ''),
      codeChallengeMethod: String(codeChallengeMethod || 'S256').toUpperCase(),
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    return code;
  }

  function verifyPkce(verifier, challenge, method) {
    if (!challenge) return true;
    const v = String(verifier || '');
    if (!v) return false;
    if (method === 'PLAIN') return safeEqual(v, challenge);
    const digest = crypto.createHash('sha256').update(v, 'utf8').digest('base64url');
    return safeEqual(digest, challenge);
  }

  function extractHostTargetFromOAuthParams(urlObj) {
    const direct = String(urlObj.searchParams.get('host_id') || '').trim();
    const qToken = String(urlObj.searchParams.get('token') || '').trim();
    if (isRouterEndpointId(direct)) {
      return { hostId: 'router', isRouter: true, embeddedToken: qToken };
    }
    if (isValidHostId(direct)) {
      return { hostId: direct, isRouter: false, embeddedToken: qToken };
    }

    const resource = String(urlObj.searchParams.get('resource') || '').trim();
    if (resource) {
      const tokMatch = resource.match(/[?&]token=([^&]+)/);
      const embeddedToken = tokMatch ? decodeURIComponent(tokMatch[1]) : qToken;
      const m = resource.match(/\/mcp(?:\/([a-zA-Z0-9_-]{4,64}))?\/?(?:[?#]|$)/);
      if (m) {
        const seg = m[1] || 'router';
        if (isRouterEndpointId(seg) || !m[1]) {
          return { hostId: 'router', isRouter: true, embeddedToken };
        }
        if (isValidHostId(seg)) {
          return { hostId: seg, isRouter: false, embeddedToken };
        }
      }
    }

    if (persistedHosts.size === 1) {
      const [onlyHostId] = persistedHosts.keys();
      return { hostId: onlyHostId, isRouter: false, embeddedToken: qToken };
    }
    // Multiple hosts registered with no specific hostId -> authorize unified Multi-Host Router!
    return { hostId: 'router', isRouter: true, embeddedToken: qToken };
  }

  function renderOAuthConsentHtml({ nonce, hostRec, isRouter = false, redirectUri, errorMsg = '' }) {
    const policy = getAuthPolicy();
    const hostLabel = isRouter
      ? '多机统一路由网关 (Multi-Machine Router)'
      : escapeHtml(hostRec?.deviceName || hostRec?.hostId || 'ZeroG Desktop');
    const hostIdDisplay = isRouter ? '/mcp/router（自动涵盖同账号全部在线设备）' : escapeHtml(hostRec?.hostId || '');
    const destHost = (() => {
      try { return new URL(redirectUri).host; } catch (_) { return redirectUri; }
    })();
    const errBlock = errorMsg
      ? `<div class="err">${escapeHtml(errorMsg)}</div>`
      : '';

    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize ZeroG Web MCP</title>
<style>
  body { margin:0; padding:24px; background:#0b1120; color:#e2e8f0; font-family:system-ui,-apple-system,Segoe UI,sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; box-sizing:border-box; }
  .card { width:100%; max-width:440px; background:#111827; border:1px solid #1f2937; border-radius:14px; padding:24px; box-shadow:0 20px 50px rgba(0,0,0,.45); }
  h1 { margin:0 0 6px; font-size:19px; }
  .sub { color:#94a3b8; font-size:13px; margin:0 0 18px; line-height:1.5; }
  .meta { background:#0f172a; border:1px solid #1e293b; border-radius:10px; padding:12px 14px; font-size:12.5px; margin-bottom:16px; line-height:1.6; }
  .meta code { color:#38bdf8; }
  label { display:block; font-size:12px; color:#cbd5e1; margin:10px 0 5px; }
  input { width:100%; box-sizing:border-box; padding:9px 11px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:#f8fafc; font-size:13.5px; }
  .err { background:rgba(239,68,68,.15); border:1px solid rgba(239,68,68,.45); color:#fca5a5; border-radius:8px; padding:9px 12px; font-size:12.5px; margin-bottom:12px; }
  .sep { text-align:center; color:#64748b; font-size:12px; margin:12px 0 4px; }
  button { width:100%; margin-top:16px; padding:10px 14px; border:0; border-radius:9px; background:#2563eb; color:#fff; font-weight:600; font-size:14px; cursor:pointer; }
  button:hover { background:#1d4ed8; }
</style>
</head>
<body>
  <div class="card">
    <h1>ZeroG Web MCP 授权</h1>
    <p class="sub">外部 AI 客户端正在请求通过你的自建中继访问工作区工具（支持同账号多机列表与自由切换），请验证身份后授权。</p>
    <div class="meta">
      <div>目标入口：<code>${hostLabel}</code></div>
      <div>回调域名：<code>${escapeHtml(destHost)}</code></div>
      <div>Endpoint：<code>${hostIdDisplay}</code></div>
    </div>
    ${errBlock}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <label for="mcpToken">方式 1：任意本机 MCP Token（在 VS Code ZeroG Remote 面板复制）</label>
      <input id="mcpToken" name="mcpToken" type="password" autocomplete="off" placeholder="粘贴专属 MCP Token" />
      ${policy.supportsKey ? `
      <div class="sep">— 或使用中继 Access Key —</div>
      <label for="accessKey">Relay Access Key</label>
      <input id="accessKey" name="accessKey" type="password" autocomplete="off" placeholder="输入 ZEROG_RELAY_KEY" />
      ` : ''}
      ${policy.supportsUsers ? `
      <div class="sep">— 或使用中继账号密码 —</div>
      <label for="username">用户名</label>
      <input id="username" name="username" type="text" autocomplete="username" placeholder="users.json 用户名" />
      <label for="password">密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" placeholder="密码" />
      ` : ''}
      <button type="submit">确认授权并返回 AI 客户端</button>
    </form>
  </div>
</body>
</html>`;
  }

  function buildPeersSnapshotForHost(selfRec) {
    const pool = getOwnerHostPool(selfRec.owner, { entryHostId: selfRec.hostId });
    return pool.map((h) => ({
      index: h.index,
      hostId: h.hostId,
      shortId: h.shortId,
      deviceName: h.deviceName,
      alias: h.alias,
      label: h.label,
      hostname: h.hostname,
      platform: h.platform,
      cwd: h.cwd,
      online: h.online,
      isSelf: h.hostId === selfRec.hostId,
      isSelected: h.isSelected,
      connectedAt: h.connectedAt,
      lastSeenAt: h.lastSeenAt,
      pendingCalls: h.pendingCalls,
    }));
  }

  async function handleRequest(req, res, urlObj, pathname, method, ip) {
    // ── 1. Desktop Web Bridge Tunnel API (/api/mcp/host/*) ──
    if (method === 'POST' && pathname === '/api/mcp/host/register') {
      if (!checkRateLimit(`mcpreg:${ip}`, 60, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: 'Too many MCP host registration attempts.' });
        return true;
      }
      const body = await readJsonBody(req, 256 * 1024);
      const authRes = verifyHostCredentials(body);
      if (!authRes.ok) {
        sendJson(res, 401, { ok: false, error: authRes.error });
        return true;
      }

      let hostId = String(body.hostId || '').trim();
      if (!isValidHostId(hostId)) {
        hostId = 'zgm_' + crypto.randomBytes(12).toString('hex');
      }
      const hostSecret = String(body.hostSecret || '').trim();
      const mcpToken = String(body.mcpToken || '').trim();
      if (hostSecret.length < 16 || mcpToken.length < 16) {
        sendJson(res, 400, { ok: false, error: 'hostSecret and mcpToken must be at least 16 characters.' });
        return true;
      }

      const hostSecretHash = sha256Hex(hostSecret);
      const mcpTokenHash = sha256Hex(mcpToken);
      const existing = persistedHosts.get(hostId);
      if (existing && existing.hostSecretHash && !safeEqual(existing.hostSecretHash, hostSecretHash)) {
        sendJson(res, 403, { ok: false, error: 'hostId is already claimed with a different hostSecret.' });
        return true;
      }

      const tools = Array.isArray(body.tools) && body.tools.length ? body.tools : (existing?.tools || DEFAULT_MCP_TOOLS);
      const instructions = typeof body.instructions === 'string' && body.instructions.trim()
        ? body.instructions.trim().slice(0, 6000)
        : (existing?.instructions || '');
      const incomingAlias = typeof body.alias === 'string' ? sanitizeShortText(body.alias, 60) : undefined;
      const now = Date.now();
      const rec = {
        hostId,
        owner: authRes.owner,
        deviceName: String(body.deviceName || existing?.deviceName || 'ZeroG Desktop').trim().slice(0, 80) || 'ZeroG Desktop',
        alias: incomingAlias !== undefined ? (incomingAlias || existing?.alias || '') : (existing?.alias || ''),
        hostname: sanitizeShortText(body.hostname, 80) || existing?.hostname || '',
        platform: sanitizeShortText(body.platform, 80) || existing?.platform || '',
        arch: sanitizeShortText(body.arch, 32) || existing?.arch || '',
        cwd: sanitizeShortText(body.cwd, 260) || existing?.cwd || '',
        bridgeVersion: sanitizeShortText(body.bridgeVersion, 32) || existing?.bridgeVersion || '',
        hostSecretHash,
        mcpTokenHash,
        mcpTokenEnc: encryptSecret(mcpToken),
        tools,
        instructions,
        createdAt: existing?.createdAt || now,
        lastSeenAt: now,
      };
      persistedHosts.set(hostId, rec);
      savePersistedHosts();

      const baseUrl = getMcpBaseUrl(req);
      const mcpUrl = `${baseUrl}/mcp/${encodeURIComponent(hostId)}`;
      const mcpTokenUrl = `${mcpUrl}?token=${encodeURIComponent(mcpToken)}`;
      const routerMcpUrl = `${baseUrl}/mcp/router`;
      const peers = buildPeersSnapshotForHost(rec);
      const selfPeer = peers.find((p) => p.hostId === hostId);

      sendJson(res, 200, {
        ok: true,
        hostId,
        shortId: selfPeer?.shortId || hostId.replace(/^zgm_/, '').slice(0, 6),
        alias: rec.alias,
        baseUrl,
        mcpUrl,
        mcpTokenUrl,
        routerMcpUrl,
        routerMcpTokenUrl: `${routerMcpUrl}?token=${encodeURIComponent(mcpToken)}`,
        toolsCount: buildEffectiveToolsList(tools).length,
        peers,
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/mcp/host/meta') {
      const body = await readJsonBody(req, 32 * 1024);
      const hostId = String(body.hostId || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }
      let dirty = false;
      if (typeof body.deviceName === 'string' && body.deviceName.trim()) {
        const nextName = body.deviceName.trim().slice(0, 80);
        if (nextName !== rec.deviceName) { rec.deviceName = nextName; dirty = true; }
      }
      if (typeof body.alias === 'string') {
        const nextAlias = sanitizeShortText(body.alias, 60);
        if (nextAlias !== (rec.alias || '')) { rec.alias = nextAlias; dirty = true; }
      }
      if (typeof body.hostname === 'string') {
        const nextHn = sanitizeShortText(body.hostname, 80);
        if (nextHn && nextHn !== rec.hostname) { rec.hostname = nextHn; dirty = true; }
      }
      if (typeof body.platform === 'string') {
        const nextPf = sanitizeShortText(body.platform, 80);
        if (nextPf && nextPf !== rec.platform) { rec.platform = nextPf; dirty = true; }
      }
      if (typeof body.cwd === 'string') {
        const nextCwd = sanitizeShortText(body.cwd, 260);
        if (nextCwd !== (rec.cwd || '')) { rec.cwd = nextCwd; dirty = true; }
      }
      if (typeof body.bridgeVersion === 'string') {
        const nextVer = sanitizeShortText(body.bridgeVersion, 32);
        if (nextVer && nextVer !== rec.bridgeVersion) { rec.bridgeVersion = nextVer; dirty = true; }
      }
      rec.lastSeenAt = Date.now();
      if (dirty) savePersistedHosts();
      sendJson(res, 200, {
        ok: true,
        hostId,
        alias: rec.alias || '',
        peers: buildPeersSnapshotForHost(rec),
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/mcp/host/peers') {
      const hostId = String(urlObj.searchParams.get('hostId') || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }
      const baseUrl = getMcpBaseUrl(req);
      const peers = buildPeersSnapshotForHost(rec);
      const selfPeer = peers.find((p) => p.hostId === hostId);
      sendJson(res, 200, {
        ok: true,
        hostId,
        shortId: selfPeer?.shortId || hostId.replace(/^zgm_/, '').slice(0, 6),
        alias: rec.alias || '',
        routerMcpUrl: `${baseUrl}/mcp/router`,
        peers,
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/mcp/host/events') {
      const hostId = String(urlObj.searchParams.get('hostId') || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }

      const prev = liveHosts.get(hostId);
      if (prev && prev.res && !prev.res.writableEnded) {
        try { prev.res.end(); } catch (_) {}
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      const entry = {
        res,
        connectedAt: Date.now(),
        pendingCalls: prev?.pendingCalls || new Map(),
      };
      liveHosts.set(hostId, entry);
      rec.lastSeenAt = Date.now();

      writeSse(res, 'connected', {
        hostId,
        connectedAt: entry.connectedAt,
        toolsCount: buildEffectiveToolsList(rec.tools).length,
      });

      req.on('close', () => {
        const cur = liveHosts.get(hostId);
        if (!cur || cur.res !== res) return;
        for (const [cid, p] of cur.pendingCalls) {
          clearTimeout(p.timer);
          p.resolve({
            ok: false,
            error: 'host_disconnected',
            message: 'ZeroG Web Bridge tunnel disconnected before tool execution finished.',
          });
          cur.pendingCalls.delete(cid);
        }
        liveHosts.delete(hostId);
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/mcp/host/reply') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const hostId = String(body.hostId || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }
      const callId = String(body.callId || '').trim();
      const live = liveHosts.get(hostId);
      const pending = live?.pendingCalls?.get(callId);
      if (pending) {
        clearTimeout(pending.timer);
        live.pendingCalls.delete(callId);
        pending.resolve(body);
      }
      rec.lastSeenAt = Date.now();
      sendJson(res, 200, { ok: true, resolved: Boolean(pending) });
      return true;
    }

    if (method === 'POST' && pathname === '/api/mcp/host/rotate-token') {
      const body = await readJsonBody(req, 32 * 1024);
      const hostId = String(body.hostId || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }
      const nextToken = String(body.mcpToken || '').trim() || crypto.randomBytes(24).toString('base64url');
      if (nextToken.length < 16) {
        sendJson(res, 400, { ok: false, error: 'mcpToken must be at least 16 characters.' });
        return true;
      }
      rec.mcpTokenHash = sha256Hex(nextToken);
      rec.mcpTokenEnc = encryptSecret(nextToken);
      rec.lastSeenAt = Date.now();
      savePersistedHosts();
      for (const [sid, s] of mcpSessions) {
        if (s.endpointKey === hostId) mcpSessions.delete(sid);
      }
      const baseUrl = getMcpBaseUrl(req);
      const mcpUrl = `${baseUrl}/mcp/${encodeURIComponent(hostId)}`;
      sendJson(res, 200, {
        ok: true,
        hostId,
        mcpToken: nextToken,
        mcpUrl,
        mcpTokenUrl: `${mcpUrl}?token=${encodeURIComponent(nextToken)}`,
      });
      return true;
    }

    if (method === 'GET' && pathname === '/api/mcp/host/status') {
      const hostId = String(urlObj.searchParams.get('hostId') || '').trim();
      const rec = verifyHostBearer(req, urlObj, hostId);
      if (!rec) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP host' });
        return true;
      }
      const live = liveHosts.get(hostId);
      const baseUrl = getMcpBaseUrl(req);
      const peers = buildPeersSnapshotForHost(rec);
      const selfPeer = peers.find((p) => p.hostId === hostId);
      sendJson(res, 200, {
        ok: true,
        hostId,
        shortId: selfPeer?.shortId || hostId.replace(/^zgm_/, '').slice(0, 6),
        alias: rec.alias || '',
        online: Boolean(live && live.res && !live.res.writableEnded),
        connectedAt: live?.connectedAt || 0,
        lastSeenAt: rec.lastSeenAt || 0,
        pendingCalls: live?.pendingCalls?.size || 0,
        toolsCount: buildEffectiveToolsList(rec.tools).length,
        mcpUrl: `${baseUrl}/mcp/${encodeURIComponent(hostId)}`,
        routerMcpUrl: `${baseUrl}/mcp/router`,
        peers,
      });
      return true;
    }

    // ── 2. OAuth 2.0 / 2.1 Discovery & Authorization Endpoints ──
    if (
      method === 'OPTIONS' &&
      (pathname === '/mcp' || pathname.startsWith('/mcp/') || pathname.startsWith('/.well-known/') || pathname.startsWith('/oauth/'))
    ) {
      setMcpCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return true;
    }

    const prMatch = pathname.match(/^\/\.well-known\/oauth-protected-resource(\/mcp(?:\/[a-zA-Z0-9_-]{4,64})?)?\/?$/);
    if (method === 'GET' && prMatch) {
      const baseUrl = getMcpBaseUrl(req);
      const resPath = prMatch[1] || '/mcp';
      sendMcpJson(res, 200, {
        resource: `${baseUrl}${resPath}`,
        authorization_servers: [baseUrl],
        scopes_supported: ['mcp'],
        bearer_methods_supported: ['header', 'query'],
      });
      return true;
    }

    if (
      method === 'GET' &&
      (pathname === '/.well-known/oauth-authorization-server' ||
        pathname === '/.well-known/openid-configuration' ||
        /^\/\.well-known\/oauth-authorization-server\/mcp(\/[a-zA-Z0-9_-]{4,64})?\/?$/.test(pathname))
    ) {
      const baseUrl = getMcpBaseUrl(req);
      sendMcpJson(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`,
        registration_endpoint: `${baseUrl}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256', 'plain'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        scopes_supported: ['mcp'],
      });
      return true;
    }

    if (method === 'POST' && pathname === '/oauth/register') {
      if (!checkRateLimit(`oauthreg:${ip}`, 40, 5 * 60 * 1000)) {
        sendMcpJson(res, 429, { error: 'too_many_requests' });
        return true;
      }
      const body = await readJsonBody(req, 32 * 1024).catch(() => ({}));
      sendMcpJson(res, 201, {
        client_id: String(body.client_id || 'zgm_client_' + crypto.randomBytes(8).toString('hex')),
        client_secret: '',
        redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
      return true;
    }

    if (method === 'GET' && pathname === '/oauth/authorize') {
      const redirectUri = String(urlObj.searchParams.get('redirect_uri') || '').trim();
      const state = String(urlObj.searchParams.get('state') || '');
      const codeChallenge = String(urlObj.searchParams.get('code_challenge') || '').trim();
      const codeChallengeMethod = String(urlObj.searchParams.get('code_challenge_method') || 'S256').trim().toUpperCase();

      if (!isAllowedOAuthRedirect(redirectUri)) {
        sendMcpJson(res, 400, { error: 'invalid_request', error_description: 'redirect_uri must be a valid https:// URL.' });
        return true;
      }

      const { hostId, isRouter, embeddedToken } = extractHostTargetFromOAuthParams(urlObj);
      const hostRec = !isRouter && hostId ? persistedHosts.get(hostId) : null;
      if (!isRouter && !hostRec) {
        sendMcpJson(res, 400, {
          error: 'invalid_request',
          error_description: 'Unknown MCP hostId. Start ZeroG Web Bridge and connect it to this Relay first.',
        });
        return true;
      }

      // Fast path: if the resource/query already carries a valid MCP token or Router token, issue code immediately
      if (embeddedToken) {
        let fastTokenValid = false;
        if (isRouter) {
          if (verifyRouterMcpToken(embeddedToken)) {
            fastTokenValid = true;
          } else {
            const embHash = sha256Hex(embeddedToken);
            for (const r of persistedHosts.values()) {
              if (r.mcpTokenHash && safeEqual(embHash, r.mcpTokenHash)) {
                fastTokenValid = true;
                break;
              }
            }
          }
        } else if (hostRec && safeEqual(sha256Hex(embeddedToken), hostRec.mcpTokenHash)) {
          fastTokenValid = true;
        }
        if (fastTokenValid) {
          const code = issueOAuthCode({
            hostId: isRouter ? 'router' : hostId,
            mcpToken: embeddedToken,
            redirectUri,
            codeChallenge,
            codeChallengeMethod,
          });
          const target = new URL(redirectUri);
          target.searchParams.set('code', code);
          if (state) target.searchParams.set('state', state);
          res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
      }

      const nonce = crypto.randomBytes(20).toString('base64url');
      oauthConsentNonces.set(nonce, {
        hostId: isRouter ? 'router' : hostId,
        isRouter,
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      const html = renderOAuthConsentHtml({ nonce, hostRec, isRouter, redirectUri });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none';",
      });
      res.end(html);
      return true;
    }

    if (method === 'POST' && pathname === '/oauth/authorize') {
      if (!checkRateLimit(`oauthauth:${ip}`, 20, 5 * 60 * 1000)) {
        sendMcpJson(res, 429, { error: 'too_many_requests' });
        return true;
      }
      const raw = await readRawBody(req, 32 * 1024);
      const form = new URLSearchParams(raw);
      const nonce = String(form.get('nonce') || '').trim();
      const pending = nonce ? oauthConsentNonces.get(nonce) : null;
      if (!pending || Date.now() > pending.expiresAt) {
        if (nonce) oauthConsentNonces.delete(nonce);
        sendMcpJson(res, 400, { error: 'invalid_request', error_description: 'Authorization session expired. Please retry from your AI client.' });
        return true;
      }
      const isRouter = Boolean(pending.isRouter || isRouterEndpointId(pending.hostId));
      const hostRec = !isRouter ? persistedHosts.get(pending.hostId) : null;
      if (!isRouter && !hostRec) {
        oauthConsentNonces.delete(nonce);
        sendMcpJson(res, 400, { error: 'invalid_request', error_description: 'MCP host no longer registered.' });
        return true;
      }

      const submittedToken = String(form.get('mcpToken') || '').trim();
      const accessKey = String(form.get('accessKey') || '').trim();
      const username = String(form.get('username') || '').trim();
      const password = String(form.get('password') || '');

      let authorized = false;
      let resolvedMcpToken = '';
      if (isRouter) {
        if (submittedToken) {
          if (verifyRouterMcpToken(submittedToken)) {
            authorized = true;
            resolvedMcpToken = submittedToken;
          } else {
            const subHash = sha256Hex(submittedToken);
            for (const r of persistedHosts.values()) {
              if (r.mcpTokenHash && safeEqual(subHash, r.mcpTokenHash)) {
                authorized = true;
                resolvedMcpToken = signRouterMcpToken(r.owner);
                break;
              }
            }
          }
        } else if (accessKey || (username && password)) {
          const authRes = verifyHostCredentials({ accessKey, username, password });
          if (authRes.ok) {
            authorized = true;
            resolvedMcpToken = signRouterMcpToken(authRes.owner);
          }
        }
      } else {
        if (submittedToken && safeEqual(sha256Hex(submittedToken), hostRec.mcpTokenHash)) {
          authorized = true;
          resolvedMcpToken = submittedToken;
        } else if (accessKey || (username && password)) {
          const authRes = verifyHostCredentials({ accessKey, username, password });
          if (authRes.ok && (hostRec.owner === 'open' || authRes.owner === hostRec.owner || accessKey)) {
            resolvedMcpToken = decryptSecret(hostRec.mcpTokenEnc);
            authorized = Boolean(resolvedMcpToken);
          }
        }
      }

      if (!authorized || !resolvedMcpToken) {
        const html = renderOAuthConsentHtml({
          nonce,
          hostRec,
          isRouter,
          redirectUri: pending.redirectUri,
          errorMsg: '凭证验证失败：请核对 MCP Token 或 Relay 密钥 / 账号密码。',
        });
        res.writeHead(401, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none';",
        });
        res.end(html);
        return true;
      }

      oauthConsentNonces.delete(nonce);
      const code = issueOAuthCode({
        hostId: pending.hostId,
        mcpToken: resolvedMcpToken,
        redirectUri: pending.redirectUri,
        codeChallenge: pending.codeChallenge,
        codeChallengeMethod: pending.codeChallengeMethod,
      });
      const target = new URL(pending.redirectUri);
      target.searchParams.set('code', code);
      if (pending.state) target.searchParams.set('state', pending.state);
      res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    if (method === 'POST' && pathname === '/oauth/token') {
      const raw = await readRawBody(req, 32 * 1024);
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      let params;
      if (ct.includes('application/json')) {
        let obj = {};
        try { obj = JSON.parse(raw || '{}'); } catch (_) {}
        params = new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v ?? '')]));
      } else {
        params = new URLSearchParams(raw);
      }
      const code = String(params.get('code') || '').trim();
      const verifier = String(params.get('code_verifier') || '').trim();
      const grant = code ? oauthCodes.get(code) : null;
      if (code) oauthCodes.delete(code);

      if (!grant || Date.now() > grant.expiresAt) {
        sendMcpJson(res, 400, { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' });
        return true;
      }
      if (!verifyPkce(verifier, grant.codeChallenge, grant.codeChallengeMethod)) {
        sendMcpJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' });
        return true;
      }
      sendMcpJson(res, 200, {
        access_token: grant.mcpToken,
        token_type: 'Bearer',
        expires_in: 31536000,
        scope: 'mcp',
      });
      return true;
    }

    // ── 3. Public Remote MCP Streamable HTTP Endpoint (/mcp, /mcp/router, /mcp/<hostId>) ──
    const mcpMatch = pathname.match(/^\/mcp(?:\/([a-zA-Z0-9_-]{4,64}))?\/?$/);
    if (!mcpMatch) return false;

    const rawEndpointSeg = mcpMatch[1] || 'router';
    const isRouter = isRouterEndpointId(rawEndpointSeg);
    const entryHostId = isRouter ? 'router' : rawEndpointSeg;
    const hostRec = isRouter ? null : persistedHosts.get(entryHostId);
    const baseUrl = getMcpBaseUrl(req);

    if (method === 'HEAD') {
      setMcpCorsHeaders(res);
      res.writeHead(isRouter || hostRec ? 200 : 404, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }

    if (!isRouter && !hostRec) {
      sendMcpJson(res, 404, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32004, message: `Unknown MCP host: ${entryHostId}` },
      });
      return true;
    }

    if (method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (sid && mcpSessions.get(sid)?.endpointKey === entryHostId) {
        mcpSessions.delete(sid);
      }
      setMcpCorsHeaders(res);
      res.writeHead(204, { Allow: 'GET, POST, HEAD, DELETE, OPTIONS' });
      res.end();
      return true;
    }

    const authCheck = verifyMcpClientAuth(req, urlObj, { isRouter, hostRec });
    if (!authCheck.ok) {
      const resourcePath = isRouter ? '/mcp/router' : `/mcp/${encodeURIComponent(entryHostId)}`;
      const resourceMetaUrl = `${baseUrl}/.well-known/oauth-protected-resource${resourcePath}`;
      sendMcpJson(
        res,
        401,
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized MCP token' },
        },
        {
          'WWW-Authenticate': `Bearer realm="zerog-mcp", resource_metadata="${resourceMetaUrl}"`,
        }
      );
      return true;
    }

    const owner = authCheck.owner;

    if (method === 'GET') {
      const sid = getOrKeepMcpSession(req, entryHostId, owner, false);
      setMcpCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...(sid ? { 'Mcp-Session-Id': sid } : {}),
      });
      res.flushHeaders?.();
      res.write(`: zerog-mcp stream ready\n\n`);
      const timer = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          try { res.write(': keepalive\n\n'); } catch (_) {}
        }
      }, 20000);
      req.on('close', () => clearInterval(timer));
      return true;
    }

    if (method !== 'POST') {
      setMcpCorsHeaders(res);
      res.writeHead(405, { Allow: 'GET, POST, HEAD, DELETE, OPTIONS' });
      res.end();
      return true;
    }

    const rawBody = await readRawBody(req, 4 * 1024 * 1024);
    let rpcPayload;
    try {
      rpcPayload = JSON.parse(rawBody);
    } catch (_) {
      sendMcpJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return true;
    }

    const items = Array.isArray(rpcPayload) ? rpcPayload : [rpcPayload];
    const hasInitialize = items.some((it) => it && it.method === 'initialize');
    const mcpSessionId = getOrKeepMcpSession(req, entryHostId, owner, hasInitialize);
    const mcpSessionObj = mcpSessionId ? mcpSessions.get(mcpSessionId) || null : null;
    const protocolHeader = String(req.headers['mcp-protocol-version'] || MCP_DEFAULT_PROTOCOL);

    const resolveActiveReferenceRec = () => {
      const effId = getEffectiveSelectedHostId(owner, mcpSessionObj, entryHostId);
      if (effId && persistedHosts.has(effId)) return persistedHosts.get(effId);
      if (hostRec) return hostRec;
      for (const r of persistedHosts.values()) {
        if (r.owner === owner) return r;
      }
      return null;
    };

    const handleOneRpc = async (msg) => {
      if (!msg || typeof msg !== 'object') return null;
      const id = msg.id;
      const rpcMethod = String(msg.method || '');
      const isNotif = id === undefined || id === null;

      if (rpcMethod === 'initialize') {
        if (isNotif) return null;
        const refRec = resolveActiveReferenceRec();
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: String(msg.params?.protocolVersion || MCP_DEFAULT_PROTOCOL),
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
            instructions: ensureMultiHostInstructions(refRec?.instructions || MCP_INSTRUCTIONS),
          },
        };
      }

      if (rpcMethod === 'ping') {
        return isNotif ? null : { jsonrpc: '2.0', id, result: {} };
      }

      if (rpcMethod.startsWith('notifications/')) {
        return null;
      }

      if (rpcMethod === 'tools/list') {
        if (isNotif) return null;
        const refRec = resolveActiveReferenceRec();
        const tools = buildEffectiveToolsList(refRec?.tools);
        return { jsonrpc: '2.0', id, result: { tools } };
      }

      if (rpcMethod === 'tools/call') {
        if (isNotif) return null;
        const toolName = String(msg.params?.name || '').trim();
        const toolArgs = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
        if (!toolName) {
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: 'Missing tool name' }], isError: true },
          };
        }

        if (ROUTER_TOOL_NAMES.has(toolName)) {
          return {
            jsonrpc: '2.0',
            id,
            result: handleRouterNativeTool(toolName, toolArgs, { owner, mcpSessionObj, entryHostId }),
          };
        }

        const routeRes = resolveTargetHostForWorkspaceCall({
          owner,
          entryHostId,
          mcpSessionObj,
          toolArgs,
        });
        if (!routeRes.ok) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: routeRes.errorText }],
              isError: true,
            },
          };
        }

        const reply = await dispatchToolCallToHost(routeRes.host.hostId, {
          mcpSessionId,
          tool: toolName,
          args: routeRes.cleanArgs,
          timeoutMs: callTimeoutMs,
        });
        const formatted = formatToolReplyToMcpResult(reply);
        return {
          jsonrpc: '2.0',
          id,
          result: decorateMcpResultWithHostBadge(formatted, routeRes.host, routeRes.poolSize),
        };
      }

      if (isNotif) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${rpcMethod}` },
      };
    };

    const responses = [];
    for (const item of items) {
      const r = await handleOneRpc(item);
      if (r) responses.push(r);
    }

    const extraHeaders = {
      'Mcp-Protocol-Version': protocolHeader,
      ...(mcpSessionId ? { 'Mcp-Session-Id': mcpSessionId } : {}),
    };

    if (!responses.length) {
      setMcpCorsHeaders(res);
      res.writeHead(202, extraHeaders);
      res.end();
      return true;
    }

    const outPayload = Array.isArray(rpcPayload) ? responses : responses[0];
    const accept = String(req.headers.accept || '').toLowerCase();
    const wantsSseOnly = accept.includes('text/event-stream') && !accept.includes('application/json');
    if (wantsSseOnly) {
      sendMcpSseSingle(res, outPayload, extraHeaders);
    } else {
      sendMcpJson(res, 200, outPayload, extraHeaders);
    }
    return true;
  }

  function tick(now) {
    for (const live of liveHosts.values()) {
      if (live.res && !live.res.writableEnded) {
        writeSse(live.res, 'ping', { ts: now });
      }
    }
    for (const [code, g] of oauthCodes) {
      if (now >= g.expiresAt) oauthCodes.delete(code);
    }
    for (const [nonce, p] of oauthConsentNonces) {
      if (now >= p.expiresAt) oauthConsentNonces.delete(nonce);
    }
    for (const [sid, s] of mcpSessions) {
      if (now - s.lastSeenAt > 6 * 60 * 60 * 1000) mcpSessions.delete(sid);
    }
  }

  function getHealthStats() {
    let onlineHosts = 0;
    for (const live of liveHosts.values()) {
      if (live.res && !live.res.writableEnded) onlineHosts += 1;
    }
    return {
      mcpEnabled: true,
      mcpHostsCount: persistedHosts.size,
      mcpOnlineHostsCount: onlineHosts,
      mcpPublicUrl: config.mcpPublicUrl || '',
    };
  }

  function shutdown() {
    for (const [hostId, live] of liveHosts) {
      for (const [cid, p] of live.pendingCalls) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, error: 'relay_shutdown', message: 'Relay server shutting down.' });
        live.pendingCalls.delete(cid);
      }
      if (live.res && !live.res.writableEnded) {
        try { live.res.end(); } catch (_) {}
      }
      liveHosts.delete(hostId);
    }
  }

  return {
    handleRequest,
    tick,
    getHealthStats,
    shutdown,
  };
}
