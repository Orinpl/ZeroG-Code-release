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

export const MCP_INSTRUCTIONS = [
  'ZeroG Web MCP connects you directly to the user\'s local IDE workspace and Remote Harness runtime.',
  '1. Session Alignment: If the user message starts with [ZeroG Workspace: sid=...], pass that exact `sid` in every tool call so tool cards, cwd, permissions, and task state align with the active IDE tab (and route automatically to that machine).',
  '2. Harness Bootstrap (Rules, Skills, Memory & Modes): Before editing code, debugging, reviewing, or running project workflows, call `get_context(kind="bootstrap", query="<topic keywords>", includeContent=true)` ONCE to load active workspace conventions, topic-matched skill docs (SKILL.md), memory notes, mode policy, and current task state in a single call.',
  '3. No Redundant Context Calls: Active workspace rules, local skills catalog, and local extended MCP servers are auto-injected once on your first MCP tool call in a new session; use `read_file` (also extracts .pdf/.xlsx/.docx/.ipynb and arbitrarily large .sqlite/.db), `read_image` (local image/PDF reader <= 15 MB with automatic local compression and `<base64_media>` sandbox passthrough), `session_search` (cross-engine Hermes/AGY/Web history recall), or `get_context(kind="skills"|"rules"|"memory", query="...", includeContent=true)` only when needed.',
  '4. Smart Patching, Diagnostics & Safety: Prefer built-in tools (`read_file`, `edit_file`, `write_file`, `undo_edit`, `delete_file`, `search_code`, `find_files`, `list_dir`) over shell commands. `edit_file` uses 4-tier fuzzy matching, guards against ambiguous multi-matches, returns exact modified line numbers + diff, and appends incremental IDE/syntax diagnostics — fix any newly introduced errors right away or revert with `undo_edit`. Before overwriting an existing file with `write_file`, read it first via `read_file`.',
  '5. Programmatic Orchestration & Workflows: When a task needs 3+ local tool calls with filtering/loops between them, use `execute_script` to collapse the pipeline into one local call. Use `update_plan` to track multi-step plans; `run_command(background=true)` + `job_output(action="wait"|"poll"|"kill")` for long builds; `mcp_list(includeSchema=true)` + `mcp_call` for local MCP servers; and `harness_learn` to persist durable memories or stage reusable SKILL.md updates.',
  '6. Live Directives: If a tool result appends a mid-turn user steering block (`### 用户中途补充指令`), circuit-breaker warning (`⚠️ 熔断提示`), or `needs_confirmation` (`actionId` -> poll `confirm_action`), prioritize and obey it immediately.',
  '7. Code Location Output Format (CRITICAL for IDE Click-to-Jump): NEVER emit Markdown hyperlinks like `[file:line](relative/path#L123)` or `[file:line](file:///...)` for local workspace files — Gemini Web rewrites relative links into `https://www.google.com/search?q=...` which breaks IDE navigation. ALWAYS cite local files and line numbers using inline backticks with the workspace-relative path (or exact forward-slash path returned by tools): `` `path/to/file.ext:123` ``, `` `path/to/file.ext:123-145` ``, or `` `path/to/file.ext` ``. ZeroG Code automatically turns backticked `path:line` tokens into clickable blue links that jump directly to the exact line in VS Code.',
  '8. Multi-Machine Routing: When multiple computers connect to this Relay, call `host_list` to list all registered/online machines (index, shortId, alias, hostname, OS, workspace cwd, and active selection), call `host_select(target=...)` to switch the active target machine across turns (or assign a persistent machine alias), or pass `host` (index like "1"/"2", shortId, alias, or deviceName substring) on any individual tool call to target a specific machine directly.',
].join('\n');

const ROUTER_MCP_TOOL_SCHEMAS = [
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

const WORKSPACE_MCP_TOOL_SCHEMAS = [
  {
    name: 'ws_info',
    description: 'Return active workspace path, OS/shell info, current permission mode policy, and a Harness summary (always-apply rules, skills/memory counts, enabled MCP servers, task state).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: { sid: SID_PROP } },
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
    description: 'Targeted find-and-replace edit in a file using 4-tier fuzzy matching (exact, EOL, trailing-whitespace, indentation-shifted). Blocks ambiguous multi-matches by default, saves a pre-write snapshot, returns exact modified line numbers + unified diff, and appends incremental IDE/syntax diagnostics.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        target: { type: 'string', description: 'Existing code fragment to replace (include 2-3 context lines for unique matching).' },
        replacement: { type: 'string', description: 'Replacement text.' },
        replaceAll: { type: 'boolean', description: 'Replace all occurrences in the file (default: false; when false, multiple matches are safely rejected with line numbers).' },
        sid: SID_PROP,
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or overwrite an existing file (requires prior read_file in this session before overwriting an existing non-empty file unless force=true; saves a pre-write snapshot and runs post-write diagnostics).',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path.' },
        content: { type: 'string', description: 'Full file content to write.' },
        force: { type: 'boolean', description: 'Bypass the unread-existing-file safety check when intentionally replacing a known file (default: false).' },
        sid: SID_PROP,
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'undo_edit',
    description: 'Revert a file to its pre-write snapshot captured before the latest edit_file or write_file call (or list available snapshots for that file).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path to revert or inspect.' },
        listOnly: { type: 'boolean', description: 'When true, only list available snapshot timestamps without modifying the file.' },
        stepsBack: { type: 'number', description: 'How many recent write snapshots to roll back (default: 1).' },
        sid: SID_PROP,
      },
      required: ['path'],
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
    name: 'execute_script',
    description: 'Run a local JavaScript (Node.js, default) or Python script that calls ZeroG workspace tools programmatically over local RPC (`read_file`, `search_code`, `find_files`, `list_dir`, `git_diff`, and optionally `edit_file`/`write_file` when allowWrites=true). Collapses 3+ tool calls, loops, and bulk filtering into a single turn; only console.log / print output enters context.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Async JavaScript body (top-level `await read_file({path})`, `await search_code({pattern})`, `await find_files({pattern})`, `console.log(...)`) or Python script (`from zerog_tools import read_file, search_code, ...`).' },
        language: { type: 'string', enum: ['javascript', 'python'], description: 'Script runtime: "javascript" (default, zero-dependency read-only sandbox) or "python".' },
        allowWrites: { type: 'boolean', description: 'Permit `edit_file` / `write_file` inside the script (default: false; blocked in Plan mode).' },
        maxToolCalls: { type: 'number', description: 'Max internal RPC tool calls (default: 40, max: 60).' },
        timeoutMs: { type: 'number', description: 'Execution timeout in ms (default: 45000, max: 70000).' },
        sid: SID_PROP,
      },
      required: ['code'],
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
    description: 'Manage background processes launched via run_command(background=true): list jobs, poll output, wait until exit/timeout, kill the process tree, or write to stdin.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Job ID returned by run_command(background=true). Omit (or action="list") to list all recent jobs.' },
        action: { type: 'string', enum: ['poll', 'list', 'wait', 'kill', 'write'], description: 'Lifecycle action: "poll" (default), "list", "wait" (block until done or waitMs), "kill" (terminate process tree), or "write" (send input to stdin).' },
        waitMs: { type: 'number', description: 'Max milliseconds to block when action="wait" (default: 25000, max: 45000).' },
        input: { type: 'string', description: 'Stdin line to send when action="write".' },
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
    name: 'session_search',
    description: 'Search or read past conversations across all local ZeroG engines (Hermes state.db FTS5, AGY trajectory SQLite DBs, and Gemini Web history). Zero LLM overhead.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords to search across past session titles and messages.' },
        sessionId: { type: 'string', description: 'Specific sessionId to inspect in full (sets action="read").' },
        action: { type: 'string', enum: ['search', 'recent', 'read'], description: 'Operation: "search" (by query), "recent" (browse recent sessions), or "read" (read turns of sessionId).' },
        source: { type: 'string', enum: ['all', 'hermes', 'agy', 'web'], description: 'Filter by engine store (default: "all").' },
        limit: { type: 'number', description: 'Max sessions to return (default: 10, max: 25).' },
        maxTurns: { type: 'number', description: 'Max turns to return when action="read" (default: 16, max: 40).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'harness_learn',
    description: 'Self-improvement manager for persistent memory (`~/.gemini/memory` + MEMORY.md index) and staged procedural skills (`SKILL.md` with advisory linter & staging gate).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['memory_add', 'memory_patch', 'memory_remove', 'skill_stage', 'skill_list_staged', 'skill_apply'],
          description: 'Action: memory_add/memory_patch/memory_remove (persistent memory) or skill_stage/skill_list_staged/skill_apply (procedural SKILL.md).',
        },
        name: { type: 'string', description: 'Memory slug (without .md) or skill directory name (e.g. "lua-ui-lifecycle-sop").' },
        description: { type: 'string', description: 'Short 1-line summary for MEMORY.md index or skill staging metadata.' },
        content: { type: 'string', description: 'Full markdown content (for memory_add or new skill_stage).' },
        target: { type: 'string', description: 'Existing text fragment to patch (for memory_patch or incremental skill_stage).' },
        replacement: { type: 'string', description: 'Replacement text fragment (for memory_patch or incremental skill_stage).' },
        replaceAll: { type: 'boolean', description: 'Replace all occurrences when patching (default: false).' },
        sid: SID_PROP,
      },
      required: ['action'],
    },
  },
  {
    name: 'mcp_list',
    description: 'List or search other local MCP servers and tools configured on the user\'s machine, optionally expanding full tool inputSchemas so mcp_call arguments never need guessing.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Optional specific MCP server name (e.g. "github", "postgres").' },
        query: { type: 'string', description: 'Optional tool name or keyword filter (e.g. "search", "schema").' },
        includeSchema: { type: 'boolean', description: 'When true, return full description + JSON inputSchema for matched tools (up to 12 tools).' },
        sid: SID_PROP,
      },
    },
  },
  {
    name: 'mcp_call',
    description: 'Invoke one tool (or a sequential batch of `calls`) on another local stdio/HTTP MCP server configured on the user\'s machine.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Target MCP server name (required unless `calls` specifies server per item).' },
        mcpTool: { type: 'string', description: 'Tool name on that MCP server.' },
        args: { type: 'object', description: 'Tool arguments object.' },
        calls: {
          type: 'array',
          description: 'Optional sequential batch of up to 10 MCP calls `[{ server?, mcpTool, args }]` collapsed into a single turn.',
          items: {
            type: 'object',
            properties: {
              server: { type: 'string' },
              mcpTool: { type: 'string' },
              args: { type: 'object' },
            },
            required: ['mcpTool'],
          },
        },
        sid: SID_PROP,
      },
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

export const MCP_TOOL_SCHEMAS = [
  ...ROUTER_MCP_TOOL_SCHEMAS,
  ...WORKSPACE_MCP_TOOL_SCHEMAS.map((tool) => {
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} };
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    return {
      ...tool,
      inputSchema: {
        ...schema,
        properties: {
          ...props,
          host: HOST_PROP,
        },
      },
    };
  }),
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

export function createMcpRelayClient({ dataDir, log = () => {}, onToolCall, getHostMeta = null }) {
  const cfgPath = path.join(dataDir, 'mcp-relay.json');
  const AGENT_OPTS = { keepAlive: true, keepAliveMsecs: 15000, maxSockets: 6, timeout: 25000 };
  let httpAgent = new http.Agent(AGENT_OPTS);
  let httpsAgent = new https.Agent(AGENT_OPTS);

  function resetAgentPool() {
    const oldHttp = httpAgent;
    const oldHttps = httpsAgent;
    httpAgent = new http.Agent(AGENT_OPTS);
    httpsAgent = new https.Agent(AGENT_OPTS);
    try { oldHttp.destroy(); } catch (_) {}
    try { oldHttps.destroy(); } catch (_) {}
  }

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
      alias: '',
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
          merged.alias = typeof merged.alias === 'string' ? merged.alias.trim().slice(0, 60) : '';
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
  let lastShortId = '';
  let cachedPeers = [];
  let lastPeersFetchedAt = 0;
  let metaSyncTimer = null;
  let lastSseActivityAt = 0;
  let sseReq = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let watchdogTimer = null;
  let activeCalls = 0;
  let totalCalls = 0;
  let lastCallAt = 0;
  let stopped = false;

  function requestJson(baseUrl, pathname, { method = 'GET', body = null, token = '', timeoutMs = 15000, freshSocket = false } = {}) {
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
      if (freshSocket) headers.Connection = 'close';

      const req = lib.request(
        {
          protocol: urlObj.protocol,
          hostname: urlObj.hostname,
          port: urlObj.port || (isHttps ? 443 : 80),
          path: urlObj.pathname + urlObj.search,
          method,
          headers,
          agent: freshSocket ? false : (isHttps ? httpsAgent : httpAgent),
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
      req.on('socket', (sock) => {
        try { sock.setNoDelay(true); } catch (_) {}
      });
      req.on('error', (err) => {
        if (!freshSocket) resetAgentPool();
        reject(err);
      });
      req.on('timeout', () => {
        if (!freshSocket) resetAgentPool();
        req.destroy(new Error(`Relay request timeout (${timeoutMs}ms)`));
      });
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
    resetAgentPool();
    if (reconnectTimer) return;
    reconnectAttempt += 1;
    const delayMs = Math.min(8000, Math.round(600 * Math.pow(1.65, Math.min(reconnectAttempt - 1, 5))));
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
      const postReplyWithRetry = async (replyBody, timeoutMs = 12000) => {
        try {
          await requestJson(baseUrl, '/api/mcp/host/reply', {
            method: 'POST',
            token: hostSecret,
            timeoutMs,
            body: replyBody,
          });
        } catch (firstErr) {
          log(`[WebMCP] 回包连接池重试 (${payload.tool}): ${firstErr.message}`);
          await requestJson(baseUrl, '/api/mcp/host/reply', {
            method: 'POST',
            token: hostSecret,
            timeoutMs,
            freshSocket: true,
            body: replyBody,
          });
        }
      };

      try {
        const result = await onToolCall({
          callId: String(payload.callId),
          mcpSessionId: String(payload.mcpSessionId || ''),
          tool: String(payload.tool || ''),
          args: payload.args && typeof payload.args === 'object' ? payload.args : {},
          timeoutMs: Number(payload.timeoutMs || 90000),
        });
        await postReplyWithRetry(
          {
            hostId,
            callId: payload.callId,
            ...(result && typeof result === 'object' ? result : { ok: true, text: String(result ?? '') }),
          },
          15000
        );
      } catch (err) {
        log(`[WebMCP] 执行工具 ${payload.tool} 失败: ${err.message}`);
        await postReplyWithRetry(
          {
            hostId,
            callId: payload.callId,
            ok: false,
            isError: true,
            text: `Local tool execution error: ${err.message || err}`,
          },
          10000
        ).catch(() => {});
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
    req.on('socket', (sock) => {
      try {
        sock.setNoDelay(true);
        sock.setKeepAlive(true, 15000);
      } catch (_) {}
    });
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
      if (Date.now() - lastSseActivityAt > 28000) {
        log('[WebMCP] 隧道超过 28s 无心跳，立即重建干净连接...');
        connected = false;
        closeSse();
        scheduleReconnect('heartbeat timeout');
      }
    }, 6000);
    watchdogTimer.unref?.();
  }

  function collectLiveHostMeta(overrides = {}) {
    let dynamic = {};
    if (typeof getHostMeta === 'function') {
      try { dynamic = getHostMeta() || {}; } catch (_) {}
    }
    return {
      hostname: String(overrides.hostname || dynamic.hostname || os.hostname() || '').trim().slice(0, 80),
      platform: String(
        overrides.platform || dynamic.platform || `${process.platform} ${process.arch} (${os.release()})`
      ).trim().slice(0, 80),
      arch: String(overrides.arch || dynamic.arch || process.arch || '').trim().slice(0, 32),
      cwd: String(overrides.cwd ?? dynamic.cwd ?? '').trim().slice(0, 260),
      bridgeVersion: String(overrides.bridgeVersion || dynamic.bridgeVersion || '').trim().slice(0, 32),
    };
  }

  async function connectInternal() {
    if (stopped || !cfg.enabled || !cfg.relayUrl) return;
    connecting = true;
    lastError = '';
    try {
      const meta = collectLiveHostMeta();
      const regBody = {
        hostId: cfg.hostId,
        hostSecret: cfg.hostSecret,
        mcpToken: cfg.mcpToken,
        deviceName: cfg.deviceName || os.hostname() || 'ZeroG Desktop',
        ...(cfg.alias ? { alias: cfg.alias } : {}),
        ...meta,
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
        timeoutMs: 8500,
        freshSocket: true,
      });
      if (regRes?.baseUrl) lastRelayBaseUrl = normalizeUrl(regRes.baseUrl);
      if (typeof regRes?.shortId === 'string' && regRes.shortId.trim()) {
        lastShortId = regRes.shortId.trim();
      }
      if (Array.isArray(regRes?.peers)) {
        cachedPeers = regRes.peers;
        lastPeersFetchedAt = Date.now();
      }
      let cfgDirty = false;
      if (regRes?.hostId && regRes.hostId !== cfg.hostId) {
        cfg.hostId = regRes.hostId;
        cfgDirty = true;
      }
      if (!cfg.alias && typeof regRes?.alias === 'string' && regRes.alias.trim()) {
        cfg.alias = regRes.alias.trim().slice(0, 60);
        cfgDirty = true;
      }
      if (cfgDirty) saveConfig();
      openEventStream(cfg.relayUrl);
    } catch (err) {
      connected = false;
      connecting = false;
      scheduleReconnect(err?.message || String(err));
    }
  }

  async function syncMetaNow(overrides = {}) {
    if (!cfg.enabled || !cfg.relayUrl || !connected) return null;
    try {
      const meta = collectLiveHostMeta(overrides);
      const res = await requestJson(cfg.relayUrl, '/api/mcp/host/meta', {
        method: 'POST',
        token: cfg.hostSecret,
        timeoutMs: 6000,
        body: {
          hostId: cfg.hostId,
          deviceName: cfg.deviceName || os.hostname() || 'ZeroG Desktop',
          alias: cfg.alias || '',
          ...meta,
        },
      });
      if (Array.isArray(res?.peers)) {
        cachedPeers = res.peers;
        lastPeersFetchedAt = Date.now();
      }
      return res;
    } catch (_) {
      return null;
    }
  }

  function syncMeta(overrides = {}) {
    if (!cfg.enabled || !cfg.relayUrl || !connected) return;
    if (metaSyncTimer) clearTimeout(metaSyncTimer);
    metaSyncTimer = setTimeout(() => {
      metaSyncTimer = null;
      syncMetaNow(overrides).catch(() => {});
    }, 250);
    metaSyncTimer.unref?.();
  }

  async function fetchPeers({ force = false } = {}) {
    if (!cfg.enabled || !cfg.relayUrl || !connected) return cachedPeers;
    if (!force && Date.now() - lastPeersFetchedAt < 8000 && cachedPeers.length) {
      return cachedPeers;
    }
    try {
      const res = await requestJson(
        cfg.relayUrl,
        `/api/mcp/host/peers?hostId=${encodeURIComponent(cfg.hostId)}`,
        {
          method: 'GET',
          token: cfg.hostSecret,
          timeoutMs: 6000,
        }
      );
      if (typeof res?.shortId === 'string' && res.shortId.trim()) {
        lastShortId = res.shortId.trim();
      }
      if (typeof res?.alias === 'string' && res.alias !== cfg.alias) {
        cfg.alias = res.alias.trim().slice(0, 60);
        saveConfig();
      }
      if (Array.isArray(res?.peers)) {
        cachedPeers = res.peers;
        lastPeersFetchedAt = Date.now();
      }
    } catch (_) {}
    return cachedPeers;
  }

  function getShortHostId() {
    if (lastShortId) return lastShortId;
    const raw = String(cfg.hostId || '').replace(/^zgm_/, '');
    return raw.slice(0, 6);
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

  function getEffectiveRouterMcpUrl() {
    const base = getEffectiveBaseUrl();
    if (!base) return '';
    return `${base}/mcp/router`;
  }

  function getEffectiveRouterMcpTokenUrl() {
    const u = getEffectiveRouterMcpUrl();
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
    if (metaSyncTimer) {
      clearTimeout(metaSyncTimer);
      metaSyncTimer = null;
    }
    clearTimers();
    closeSse();
  }

  async function updateConfig(patch = {}) {
    let needReconnect = false;
    let needMetaPush = false;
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
      const nextDev = patch.deviceName.trim().slice(0, 80);
      if (nextDev !== cfg.deviceName) {
        cfg.deviceName = nextDev;
        needMetaPush = true;
      }
    }
    if (typeof patch.alias === 'string') {
      const nextAlias = patch.alias.trim().slice(0, 60);
      if (nextAlias !== (cfg.alias || '')) {
        cfg.alias = nextAlias;
        needMetaPush = true;
      }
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
    } else if (needMetaPush && connected) {
      await syncMetaNow();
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
      mcpHostsCount: Number(health?.mcpHostsCount || 0),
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
      alias: cfg.alias || '',
      hasAccessKey: Boolean(cfg.accessKey),
      hasPassword: Boolean(cfg.password),
      hostId: cfg.hostId,
      shortId: getShortHostId(),
      mcpToken: cfg.mcpToken,
      mcpUrl: getEffectiveMcpUrl(),
      mcpTokenUrl: getEffectiveMcpTokenUrl(),
      routerMcpUrl: getEffectiveRouterMcpUrl(),
      routerMcpTokenUrl: getEffectiveRouterMcpTokenUrl(),
      peers: cachedPeers,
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
    syncMeta,
    fetchPeers,
    getShortHostId,
    getStatus,
    isOnline: () => Boolean(cfg.enabled && connected),
    getToolTransport: () => cfg.toolTransport,
  };
}
