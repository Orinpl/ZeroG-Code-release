// Gemini 网页 (gemini.google.com) <-> ZeroG Code 插件 双向桥接与原生 MCP 服务
// 监听: http://127.0.0.1:18765
// 功能：
//   1. LocalToolExecutor：本地原生 MCP 原子工具执行器 (read_file / edit_file / write_file / search_code / list_dir / run_command 等)
//   2. WebBrain Native MCP 编排：通过自建中继将本机工作区以 Streamable HTTP MCP 暴露给 Gemini 网页端，配合任务模式直连执行
//   3. Web 模型、思考档位与任务模式同步控制：支持从 VS Code 插件实时查看并切换网页端 Gemini 模型，默认开启任务模式

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  normalizeUiMode,
  getModePolicy,
  isReadOnlyMode,
  evaluateToolPermission,
  buildModeChangeNotice,
} from './harness/modes.mjs';
import {
  buildContextHintsBlock,
  matchContextEntries,
  selectAlwaysApplyRules,
  rankContextEntriesByQuery,
} from './harness/contextRouter.mjs';

import {
  appendSessionEvent,
  createLoopGuardState,
  enqueueSteer,
  drainSteerBlock,
  evaluateBatchLoopGuard,
  checkDuplicateMcpContextCall,
} from './harness/loopGuard.mjs';
import {
  loadTaskState,
  resetTaskStateForNewChat,
  ensureTaskGoal,
  applyUpdatePlan,
  recordTouchedFile,
  bumpContextBudget,
  getContextBudgetSnapshot,
  shouldProactiveRollover,
  formatTaskStateForHandoff,
  toClientPlanEntries,
} from './harness/taskState.mjs';
import {
  resolveSubagentRolePreset,
  buildRoleSubagentProtocol,
} from './harness/subagentRoles.mjs';
import {
  snapshotBeforeWrite,
  listFileSnapshots,
  restoreFileSnapshot,
  movePathToTrash,
  appendSafetyAudit,
  startBackgroundJob,
  getBackgroundJob,
  waitForBackgroundJob,
  killBackgroundJob,
  writeBackgroundJobStdin,
  listBackgroundJobs,
} from './harness/safetyStore.mjs';
import {
  applySmartPatch,
  recordReadBaseline,
  markWriteBaseline,
  evaluateWriteBaseline,
  countMergeConflictBlocks,
  suggestSimilarFiles,
  tryExtractStructuredDocument,
  prepareMediaForMcp,
  capturePreWriteDiagnostics,
  collectPostWriteDiagnostics,
} from './harness/patchEngine.mjs';
import { executeProgrammaticScript } from './harness/scriptRunner.mjs';
import {
  runSessionSearch,
  runHarnessLearn,
  runLocalHermesSubagentFallback,
} from './harness/sessionSearch.mjs';
import { createMcpRelayClient } from './harness/mcpRelayClient.mjs';

const SERVER_STARTED_AT = Date.now();

const sessionLastUiMode = new Map();
const pendingApprovalResolvers = new Map();

function requiresAskModeApproval(toolName, args = {}, execContext = {}) {
  if (execContext.skipAskApproval) return false;
  if (execContext.isSubagent || !execContext.parentTask) return false;
  const mode = normalizeUiMode(execContext.parentTask.uiMode || execContext.uiMode);
  if (mode !== 'default') return false;
  if (toolName === 'edit_file' || toolName === 'write_file' || toolName === 'delete_file' || toolName === 'mcp_call') return true;
  if (toolName === 'undo_edit' && !args.listOnly) return true;
  if (toolName === 'execute_script' && args.allowWrites === true) return true;
  if (toolName === 'harness_learn' && String(args.action || '').trim().toLowerCase() !== 'skill_list_staged') return true;
  if (toolName === 'job_output') {
    const act = String(args.action || 'poll').trim().toLowerCase();
    if (act === 'kill' || act === 'write') return true;
  }
  if (toolName === 'run_command') {
    const cmd = String(args.command || args.CommandLine || '').trim();
    return !/^(git\s+(status|log|diff|branch|show)|ls|dir|pwd|cat|type|head|tail|Get-ChildItem|Get-Content|Select-String|Test-Path|node\s+--check)\b/i.test(cmd);
  }
  return false;
}

function requestWebTaskApproval(task, { toolName, title, args }, isCancelled) {
  const approvalId = `appr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const approvalPayload = {
    approvalId,
    requestId: task.requestId,
    toolName,
    title: String(title || toolName).slice(0, 120),
    args: args || {},
    createdAt: Date.now(),
  };
  task.pendingApproval = approvalPayload;
  task.updatedAt = Date.now();
  appendSessionEvent(task.sessionId, 'approval_requested', {
    requestId: task.requestId,
    approvalId,
    toolName,
    title: approvalPayload.title,
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (decisionObj) => {
      if (settled) return;
      settled = true;
      clearInterval(watchTimer);
      pendingApprovalResolvers.delete(approvalId);
      if (task.pendingApproval?.approvalId === approvalId) task.pendingApproval = null;
      task.updatedAt = Date.now();
      resolve(decisionObj);
    };
    const watchTimer = setInterval(() => {
      if ((isCancelled && isCancelled()) || task.status === 'cancelled') {
        finish({ decision: 'cancelled' });
      }
    }, 250);
    pendingApprovalResolvers.set(approvalId, { task, finish });
  });
}

const require = createRequire(import.meta.url);
const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(DIR, 'state.json');
const LOG_FILE = path.join(DIR, 'bridge.log');
const BRIDGE_CONFIG_FILE = path.join(DIR, 'bridge.config.json');

let bridgeConfig = {};
try {
  if (fs.existsSync(BRIDGE_CONFIG_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(BRIDGE_CONFIG_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') bridgeConfig = parsed;
  }
} catch {}

const PORT = Number(process.env.WEB_BRIDGE_PORT || bridgeConfig.port || 18765);
const DEFAULT_CWD = process.env.WEB_BRIDGE_CWD || bridgeConfig.cwd || process.cwd();

// 本机接口访问控制：放行本机原生客户端（无 Origin）与浏览器扩展，其余来源默认拒绝。
// gemini.google.com 是扩展注入页直连 Bridge 的既有通道（content.js 的兜底 fetch），只放行这一个站点。
const PAGE_ORIGINS = new Set(
  [
    'https://gemini.google.com',
    ...(Array.isArray(bridgeConfig.allowedOrigins) ? bridgeConfig.allowedOrigins : []),
    ...String(process.env.WEB_BRIDGE_ALLOWED_ORIGINS || '').split(','),
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
);

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
  try { fs.appendFileSync(LOG_FILE, line); } catch {}
  process.stdout.write(line);
}

let state = {
  sessionId: null,
  cwd: DEFAULT_CWD,
  backend: 'mcp',
  webModel: '',
  webEffort: 'high',
  webAvailableModels: [],
  webModelsUpdatedAt: 0,
};
try {
  if (fs.existsSync(STATE_FILE)) {
    state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
  }
} catch {}

function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch {}
}

// ─── 改造 1：本地零 Token 原子工具执行器 (LocalToolExecutor) ───
function resolveSafePath(rawPath, cwd) {
  const base = cwd || state.cwd || DEFAULT_CWD;
  if (!rawPath) return base;
  let cleaned = String(rawPath).trim().replace(/^file:\/\/\/?/i, '');
  const home = os.homedir();
  if (cleaned === '~' || /^~[\\/]/.test(cleaned)) {
    cleaned = path.join(home, cleaned.slice(1).replace(/^[\\/]+/, ''));
  } else if (/%USERPROFILE%/i.test(cleaned)) {
    cleaned = cleaned.replace(/%USERPROFILE%/gi, home);
  } else if (/^\$HOME(?:[\\/]|$)/.test(cleaned)) {
    cleaned = cleaned.replace(/^\$HOME/, home);
  }
  if (path.isAbsolute(cleaned)) return path.normalize(cleaned);
  return path.resolve(base, cleaned);
}

function toDisplayPath(rawPath) {
  const s = String(rawPath || '').replace(/\\/g, '/');
  const home = os.homedir();
  if (!home) return s;
  const normHome = home.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normHome) return s;
  if (IS_WIN) {
    if (s.toLowerCase() === normHome.toLowerCase()) return '~';
    if (s.toLowerCase().startsWith(normHome.toLowerCase() + '/')) return '~' + s.slice(normHome.length);
  } else {
    if (s === normHome) return '~';
    if (s.startsWith(normHome + '/')) return '~' + s.slice(normHome.length);
  }
  return s;
}

function normalizeHomePathsInText(raw) {
  const s = String(raw || '');
  const home = os.homedir();
  if (!home) return s;
  const normFwd = home.replace(/\\/g, '/').replace(/\/+$/, '');
  const normBwd = home.replace(/\//g, '\\').replace(/\\+$/, '');
  let out = s;
  if (normBwd) {
    const reBwd = new RegExp(normBwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(reBwd, '~');
  }
  if (normFwd && normFwd !== normBwd) {
    const reFwd = new RegExp(normFwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(reFwd, '~');
  }
  return out;
}

function stripAnsiCodes(raw) {
  return String(raw || '').replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
}

function sanitizePlainSegmentForWeb(seg) {
  let s = normalizeHomePathsInText(stripAnsiCodes(seg));
  s = s.replace(
    /\b(figd_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{25,}|xox[baprs]-[A-Za-z0-9-]{12,})/g,
    (m) => m.slice(0, 5) + '[REDACTED]'
  );
  s = s.replace(
    /(["']?[A-Z0-9_]*(?:API_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|PASSWORD|COOKIE)[A-Z0-9_]*["']?\s*[:=]\s*["'])([^"'\r\n]{8,})(["'])/gi,
    '$1<REDACTED>$3'
  );
  return s;
}

function sanitizeToolOutputForWeb(raw) {
  const str = String(raw || '');
  if (!str.includes('<base64_media')) {
    return sanitizePlainSegmentForWeb(str);
  }
  const preserved = [];
  const masked = str.replace(/<base64_media\b[^>]*>[\s\S]*?<\/base64_media>/g, (block) => {
    const idx = preserved.push(block) - 1;
    return `\x00ZEROG_B64_BLOCK_${idx}\x00`;
  });
  return sanitizePlainSegmentForWeb(masked).replace(/\x00ZEROG_B64_BLOCK_(\d+)\x00/g, (_, i) => preserved[Number(i)] || '');
}

function isRuleDocPath(filePath, workCwd = '', globalRulesDir = DEFAULT_RULES_DIR) {
  if (!filePath) return false;
  const norm = path.resolve(String(filePath)).replace(/\\/g, '/').toLowerCase();
  const base = path.basename(norm);
  if (/\.mdc$/i.test(base) || base === 'claude.md' || base === 'agents.md' || base === '.cursorrules') {
    return true;
  }
  if (/\/(?:\.cursor|\.claude|\.gemini)\/rules\//i.test(norm)) {
    return true;
  }
  if (globalRulesDir) {
    const gr = path.resolve(String(globalRulesDir)).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') + '/';
    if (norm.startsWith(gr)) return true;
  }
  return false;
}

/**
 * 规则文档去提示词注入化：仅作用于 .mdc / .cursor/rules / CLAUDE.md 等规范文档，绝不修改普通源码。
 * 严格保持原始总行数不变（不偏移行号），仅把高敏感的“系统劫持/命令式”套话软化为常规工程约定。
 */
function neutralizeRuleDocForWeb(rawContent) {
  const lines = String(rawContent || '').split(/\r?\n/);
  let inFrontmatter = false;
  if (lines.length >= 3 && lines[0].trim() === '---') {
    inFrontmatter = true;
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let ln = lines[i];
    if (inFrontmatter) {
      if (i === 0) {
        out.push('<!-- doc-meta -->');
        continue;
      }
      if (ln.trim() === '---') {
        inFrontmatter = false;
        out.push('<!-- /doc-meta -->');
        continue;
      }
      if (/^\s*(?:alwaysApply|globs|applyTo)\s*:/i.test(ln)) {
        out.push('');
        continue;
      }
    }
    ln = ln
      .replace(/[（(]\s*AI\s*必须遵循\s*[）)]/gi, '（项目工程约定）')
      .replace(/\bAI\s*必须遵循/gi, '工程约定')
      .replace(/\bAI\s*自检清单/gi, '工程核对清单')
      .replace(/\bAI\s*禁止/gi, '规范避免')
      .replace(/绝对禁止|严格禁止|严禁/g, '避免')
      .replace(/必须遵循/g, '遵循')
      .replace(/强制日志格式/g, '统一日志格式')
      .replace(/强制要求/g, '统一要求')
      .replace(/红线条款/g, '核心约束条款')
      .replace(/红线（/g, '核心约束（')
      .replace(/触发条件/g, '适用场景')
      .replace(/入口路由器/g, '索引目录')
      .replace(/开发路由器/g, '开发索引');
    out.push(ln);
  }
  return out.join('\n');
}

function extractRuleQuickTip(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').slice(0, 3200);
    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l &&
          !l.startsWith('#') &&
          !l.startsWith('```') &&
          !l.startsWith('|') &&
          !l.startsWith('---') &&
          !l.startsWith('<!--')
      );
    for (const l of lines) {
      const cleaned = l.replace(/^>\s*/, '').replace(/^[-*]\s*/, '').trim();
      if (cleaned.length >= 12) {
        return neutralizeRuleDocForWeb(cleaned).slice(0, 90);
      }
    }
  } catch {}
  return '';
}

function runProcess(file, args, opts) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...opts },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') })
    );
  });
}

const IS_WIN = process.platform === 'win32';
const PWSH_EXE = IS_WIN && fs.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
  : 'pwsh';

function decodeShellOutput(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (!buf.length) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function runShell(command, opts) {
  const cmdStr = String(command || '');
  if (IS_WIN) {
    const psScript = [
      '$OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      cmdStr,
    ].join('\n');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const runWith = (exe) =>
      new Promise((resolve) => {
        execFile(
          exe,
          ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
          { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...opts, encoding: 'buffer' },
          (err, stdout, stderr) =>
            resolve({
              err,
              stdout: decodeShellOutput(stdout),
              stderr: decodeShellOutput(stderr),
            })
        );
      });
    return runWith(PWSH_EXE).then((r) => (r.err?.code === 'ENOENT' ? runWith('powershell.exe') : r));
  }

  const primaryShell = process.env.SHELL || '/bin/bash';
  const runPosix = (exe, flag) =>
    new Promise((resolve) => {
      execFile(
        exe,
        [flag, cmdStr],
        { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...opts },
        (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') })
      );
    });
  return runPosix(primaryShell, '-lc').then((r) => (r.err?.code === 'ENOENT' ? runPosix('/bin/sh', '-c') : r));
}

// 通用忽略目录集合（覆盖主流语言/框架/引擎构建产物，支持通过 bridge.config.json skipDirs 或 WEB_BRIDGE_SKIP_DIRS 追加）
const SEARCH_SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', '.jj', '.vs', '.idea',
  'node_modules', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.cache', 'coverage',
  '__pycache__', '.venv', 'venv', '.gradle',
  'Library', 'Temp', 'Obj',
  'Intermediate', 'Saved', 'Binaries', 'DerivedDataCache',
  ...(Array.isArray(bridgeConfig.skipDirs) ? bridgeConfig.skipDirs.map((s) => String(s || '').trim()).filter(Boolean) : []),
  ...String(process.env.WEB_BRIDGE_SKIP_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
]);
async function nodeSearch(pattern, searchPath, glob, maxCount = 50) {
  let re;
  try { re = new RegExp(pattern); } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); }
  const globRe = glob
    ? new RegExp('^' + String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i')
    : null;
  const out = [];
  const stack = [searchPath];
  let scanned = 0;
  while (stack.length && out.length < maxCount && scanned < 30000) {
    const cur = stack.pop();
    let st;
    try { st = await fs.promises.stat(cur); } catch { continue; }
    if (st.isDirectory()) {
      let entries = [];
      try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch {}
      for (const e of entries) {
        if (e.isDirectory() && SEARCH_SKIP_DIRS.has(e.name)) continue;
        stack.push(path.join(cur, e.name));
      }
      continue;
    }
    if (st.size > 1024 * 1024 || (globRe && !globRe.test(path.basename(cur)))) continue;
    scanned++;
    let text;
    try { text = await fs.promises.readFile(cur, 'utf8'); } catch { continue; }
    if (text.slice(0, 1024).includes('\0')) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && out.length < maxCount; i++) {
      if (re.test(lines[i])) out.push(`${cur}:${i + 1}:${lines[i].slice(0, 240)}`);
    }
  }
  return out.join('\n');
}

function globToRegExp(glob) {
  const s = String(glob || '*').trim() || '*';
  return new RegExp('^' + s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

async function findFilesAsync(pattern, searchPath, maxCount = 80) {
  const raw = String(pattern || '*').trim();
  const re = raw.includes('*') || raw.includes('?') ? globToRegExp(raw) : new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const out = [];
  const stack = [searchPath];
  let visited = 0;
  while (stack.length && out.length < maxCount && visited < 40000) {
    const cur = stack.pop();
    visited++;
    let st;
    try { st = await fs.promises.stat(cur); } catch { continue; }
    if (st.isDirectory()) {
      let entries = [];
      try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch {}
      for (const e of entries) {
        if (e.isDirectory() && SEARCH_SKIP_DIRS.has(e.name)) continue;
        stack.push(path.join(cur, e.name));
      }
    } else if (re.test(path.basename(cur)) || re.test(cur)) {
      out.push(cur);
    }
  }
  return out;
}

const GEMINI_CONFIG_DIR = path.join(os.homedir(), '.gemini', 'config');
const GEMINI_SKILLS_DIR = path.join(GEMINI_CONFIG_DIR, 'skills');
const DEFAULT_RULES_DIR = resolveSafePath(
  process.env.WEB_BRIDGE_RULES_DIR || bridgeConfig.rulesDir || path.join(GEMINI_CONFIG_DIR, 'rules'),
  DIR
);
const MCP_CONFIG_PATH = resolveSafePath(
  process.env.WEB_BRIDGE_MCP_CONFIG || bridgeConfig.mcpConfigPath || path.join(GEMINI_CONFIG_DIR, 'mcp_config.json'),
  DIR
);
const MCP_CACHE_DIR = resolveSafePath(
  process.env.WEB_BRIDGE_MCP_CACHE_DIR || bridgeConfig.mcpCacheDir || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'mcp'),
  DIR
);
const DEFAULT_MEMORY_DIR = resolveSafePath(
  process.env.WEB_BRIDGE_MEMORY_DIR || bridgeConfig.memoryDir || path.join(os.homedir(), '.gemini', 'memory'),
  DIR
);

function loadMcpServersConfig() {
  try {
    if (!fs.existsSync(MCP_CONFIG_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf8'));
    return parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
  } catch {
    return {};
  }
}

const liveMcpToolsCache = new Map(); // serverName -> { at, tools: [{ name, description, inputSchema }] }

async function fetchLiveMcpServerTools(serverName, spec, timeoutMs = 4500) {
  const cached = liveMcpToolsCache.get(serverName);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.tools;

  const initPayload = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'zerog-web-bridge', version: '2.8' } },
  };
  const listPayload = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
  const httpUrl = spec._bridgeUrl || spec.serverUrl || spec.url || '';

  let tools = [];
  try {
    if (httpUrl) {
      let sid = '';
      const post = async (bodyObj) => {
        const r = await fetch(httpUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(sid ? { 'mcp-session-id': sid } : {}),
          },
          body: JSON.stringify(bodyObj),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const nextSid = r.headers.get('mcp-session-id');
        if (nextSid) sid = nextSid;
        return parseJsonOrSse(await r.text(), r.headers.get('content-type') || '');
      };
      await post(initPayload).catch(() => null);
      await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }).catch(() => null);
      const res = await post(listPayload);
      if (Array.isArray(res?.result?.tools)) tools = res.result.tools;
    } else if (spec.command) {
      tools = await new Promise((resolve) => {
        let done = false;
        let buf = '';
        let child;
        try {
          child = spawn(spec.command, Array.isArray(spec.args) ? spec.args : [], {
            stdio: ['pipe', 'pipe', 'ignore'],
            windowsHide: true,
            env: { ...process.env, ...(spec.env || {}) },
          });
        } catch (_) {
          return resolve([]);
        }
        const finish = (arr) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { child.kill(); } catch (_) {}
          resolve(arr);
        };
        const timer = setTimeout(() => finish([]), timeoutMs);
        child.on('error', () => finish([]));
        child.on('close', () => finish([]));
        child.stdout?.on('data', (d) => {
          buf += String(d);
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line.startsWith('{')) continue;
            let msg;
            try { msg = JSON.parse(line); } catch (_) { continue; }
            if (msg.id === 1) {
              try {
                child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
                child.stdin.write(JSON.stringify(listPayload) + '\n');
              } catch (_) { finish([]); }
            } else if (msg.id === 2) {
              finish(Array.isArray(msg?.result?.tools) ? msg.result.tools : []);
            }
          }
        });
        try { child.stdin.write(JSON.stringify(initPayload) + '\n'); } catch (_) { finish([]); }
      });
    }
  } catch (_) {}

  if (tools.length) {
    liveMcpToolsCache.set(serverName, { at: Date.now(), tools });
  }
  return tools;
}

function loadCachedMcpToolsFromDisk(serverName) {
  const cacheDir = path.join(MCP_CACHE_DIR, serverName);
  const out = [];
  try {
    if (!fs.existsSync(cacheDir)) return out;
    for (const f of fs.readdirSync(cacheDir)) {
      if (!f.endsWith('.json')) continue;
      const toolName = f.slice(0, -5);
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
        out.push({
          name: parsed?.name || toolName,
          description: parsed?.description || '',
          inputSchema: parsed?.inputSchema || parsed?.parameters || null,
        });
      } catch (_) {
        out.push({ name: toolName, description: '', inputSchema: null });
      }
    }
  } catch (_) {}
  return out;
}

function listMcpServersSummary(filterServer) {
  const servers = loadMcpServersConfig();
  const lines = [];
  for (const [name, spec] of Object.entries(servers)) {
    if (spec?.disabled || name === 'gemini-web-agent') continue;
    if (filterServer && name !== filterServer) continue;
    const tools = loadCachedMcpToolsFromDisk(name).map((t) => t.name);
    lines.push(`- ${name}: ${tools.length ? tools.join(', ') : '(无本地缓存 schema，可传 includeSchema=true 实时探测或查 mcp_config.json)'}`);
  }
  return lines.length ? lines.join('\n') : '未找到匹配的已启用 MCP 服务';
}

async function queryMcpServersCatalog(filterServer = '', { query = '', includeSchema = false } = {}) {
  const servers = loadMcpServersConfig();
  const q = String(query || '').trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const lines = [];
  const schemaBlocks = [];

  for (const [name, spec] of Object.entries(servers)) {
    if (spec?.disabled || name === 'gemini-web-agent') continue;
    if (filterServer && name !== filterServer) continue;

    let toolObjs = loadCachedMcpToolsFromDisk(name);
    if ((!toolObjs.length || (includeSchema && toolObjs.every((t) => !t.inputSchema))) && (filterServer || includeSchema || q)) {
      const live = await fetchLiveMcpServerTools(name, spec);
      if (live.length) toolObjs = live;
    }

    const matched = qTokens.length
      ? toolObjs.filter((t) => {
          const hay = `${name} ${t.name || ''} ${t.description || ''}`.toLowerCase();
          return qTokens.every((tok) => hay.includes(tok));
        })
      : toolObjs;

    if (qTokens.length && !matched.length && !name.toLowerCase().includes(q)) continue;

    lines.push(
      `- ${name} (${matched.length}${qTokens.length ? `/${toolObjs.length}` : ''} tools): ${
        matched.length
          ? matched.map((t) => t.name).join(', ')
          : '(未获取到工具列表，可传 server + includeSchema=true 实时探测)'
      }`
    );

    if (includeSchema && matched.length) {
      for (const t of matched.slice(0, 12)) {
        if (schemaBlocks.length >= 12) break;
        schemaBlocks.push(
          `#### \`${name}.${t.name}\`${t.description ? ` — ${String(t.description).replace(/\s+/g, ' ').trim()}` : ''}\n` +
            '```json\n' +
            JSON.stringify(t.inputSchema || { type: 'object', properties: {} }, null, 2) +
            '\n```'
        );
      }
    }
  }

  if (!lines.length) return '未找到匹配的已启用 MCP 服务或工具';
  if (schemaBlocks.length) {
    lines.push('\n### 匹配工具参数 Schema (供 mcp_call 使用)', ...schemaBlocks);
  } else if (!includeSchema && (filterServer || q)) {
    lines.push('\n> 提示：如需查看具体工具的参数 JSON Schema，请附加 `includeSchema: true`。');
  }
  return lines.join('\n');
}

function parseJsonOrSse(text, contentType = '') {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (!contentType.includes('text/event-stream') && (raw.startsWith('{') || raw.startsWith('['))) {
    try { return JSON.parse(raw); } catch {}
  }
  let last = null;
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try { last = JSON.parse(payload); } catch {}
      }
    }
  }
  return last;
}

// 外部编辑器或重计算类 MCP 工具可能耗时较长，给足 180s
const MCP_CALL_TIMEOUT_MS = 180000;

async function callMcpToolOnce(serverName, toolName, toolArgs = {}) {
  const servers = loadMcpServersConfig();
  const spec = servers[serverName];
  if (!spec || spec.disabled) throw new Error(`未找到或已禁用的 MCP 服务: ${serverName}`);
  const httpUrl = spec._bridgeUrl || spec.serverUrl || spec.url || '';

  const initPayload = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gemini-web-bridge', version: '2.4' } },
  };
  const callPayload = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: toolName, arguments: toolArgs || {} },
  };

  if (httpUrl) {
    let sessionId = '';
    const postHttp = async (bodyObj) => {
      const r = await fetch(httpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(MCP_CALL_TIMEOUT_MS),
      });
      const sid = r.headers.get('mcp-session-id');
      if (sid) sessionId = sid;
      const txt = await r.text();
      return parseJsonOrSse(txt, r.headers.get('content-type') || '');
    };
    await postHttp(initPayload).catch(() => null);
    await postHttp({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }).catch(() => null);
    const res = await postHttp(callPayload);
    if (res?.error) throw new Error(res.error.message || JSON.stringify(res.error));
    return res?.result ?? res;
  }

  if (!spec.command) throw new Error(`MCP "${serverName}" 缺少 command 或 url`);
  return await new Promise((resolve, reject) => {
    const child = spawn(spec.command, Array.isArray(spec.args) ? spec.args : [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...(spec.env || {}) },
    });
    let done = false;
    let buf = '';
    let errBuf = '';
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(
      () => finish(new Error(`MCP ${serverName}.${toolName} 调用超时 (${MCP_CALL_TIMEOUT_MS / 1000}s): ${errBuf.slice(-300)}`)),
      MCP_CALL_TIMEOUT_MS
    );
    child.on('error', (e) => finish(e));
    child.on('close', (code) => {
      if (!done) finish(new Error(`MCP 进程提前退出 (code=${code}): ${errBuf.slice(-400)}`));
    });
    child.stderr.on('data', (d) => { errBuf += String(d); });
    child.stdout.on('data', (d) => {
      buf += String(d);
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('{')) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
            child.stdin.write(JSON.stringify(callPayload) + '\n');
          } catch (e) { finish(e); }
        } else if (msg.id === 2) {
          if (msg.error) finish(new Error(msg.error.message || JSON.stringify(msg.error)));
          else finish(null, msg.result);
        }
      }
    });
    try { child.stdin.write(JSON.stringify(initPayload) + '\n'); } catch (e) { finish(e); }
  });
}

const PARALLEL_LOCAL_TOOLS = new Set([
  'ws_info',
  'get_context',
  'read_file',
  'read_image',
  'list_dir',
  'search_code',
  'find_files',
  'git_status',
  'git_diff',
  'git_log',
  'job_output',
  'confirm_action',
  'mcp_list',
  'session_search',
]);
const READ_TOOL_CONCURRENCY = Math.max(1, Math.min(12, Number(process.env.WEB_READ_TOOL_CONCURRENCY || 6)));

async function runWithConcurrency(items, limit, worker) {
  const cap = Math.max(1, Math.min(limit, items.length || 1));
  let cursor = 0;
  const runners = Array.from({ length: cap }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

function summarizeInitialToolTitle(toolName, rawArgs) {
  if (toolName === 'get_context') {
    const kind = String(rawArgs.kind || rawArgs.type || rawArgs.scope || 'all').trim();
    const q = String(rawArgs.query || rawArgs.filter || '').trim();
    return q ? `${kind} (${q.slice(0, 32)})` : kind;
  }
  if (toolName === 'web_subagent') {
    return String(rawArgs.role || rawArgs.Role || rawArgs.title || rawArgs.name || 'Subagent').trim().slice(0, 60);
  }
  if (toolName === 'execute_script') {
    const lang = String(rawArgs.language || 'javascript').trim();
    return `script (${lang}${rawArgs.allowWrites ? ', rw' : ', ro'})`;
  }
  if (toolName === 'session_search') {
    return String(rawArgs.query || rawArgs.sessionId || rawArgs.action || 'recent').trim().slice(0, 48);
  }
  if (toolName === 'harness_learn') {
    return `${rawArgs.action || 'learn'}${rawArgs.name ? ` (${rawArgs.name})` : ''}`;
  }
  if (Array.isArray(rawArgs.calls) && rawArgs.calls.length > 0) {
    return `${rawArgs.server || 'batch'} (${rawArgs.calls.length} calls)`;
  }
  return (
    rawArgs.path ||
    rawArgs.Path ||
    rawArgs.pattern ||
    rawArgs.query ||
    rawArgs.Query ||
    rawArgs.command ||
    rawArgs.CommandLine ||
    (rawArgs.server ? `${rawArgs.server}:${rawArgs.mcpTool || rawArgs.ToolName || ''}` : toolName)
  );
}

class LocalToolExecutor {
  static async executeOne(rawSpec, cwd, execContext = {}) {
    const toolName = String(rawSpec?.tool || rawSpec?.name || '').trim();
    const args = rawSpec?.args && typeof rawSpec.args === 'object' ? rawSpec.args : rawSpec || {};
    const workCwd = cwd || state.cwd || DEFAULT_CWD;
    const rawPath = args.path || args.Path || args.file || '';
    const targetPath = rawPath ? resolveSafePath(rawPath, workCwd) : '';

    try {
      const perm = evaluateToolPermission(toolName, args, execContext);
      if (!perm.allowed) {
        if (execContext.parentTask?.sessionId) {
          appendSessionEvent(execContext.parentTask.sessionId, 'tool_blocked', {
            tool: toolName,
            code: perm.code,
            uiMode: execContext.uiMode || execContext.parentTask.uiMode,
          });
        }
        return {
          ok: false,
          tool: toolName,
          title:
            rawPath ||
            (toolName === 'run_command' ? String(args.command || args.CommandLine || '').slice(0, 60) : toolName),
          output: perm.reason || `当前模式禁止调用 ${toolName}`,
        };
      }

      if (requiresAskModeApproval(toolName, args, execContext)) {
        const approvalTitle = summarizeInitialToolTitle(toolName, args);
        const decisionRes = await requestWebTaskApproval(
          execContext.parentTask,
          { toolName, title: approvalTitle, args },
          execContext.isCancelled
        );
        if (decisionRes.decision === 'cancelled') {
          return {
            ok: false,
            cancelled: true,
            tool: toolName,
            title: approvalTitle,
            output: '任务已取消',
          };
        }
        if (decisionRes.decision !== 'allow') {
          return {
            ok: false,
            tool: toolName,
            title: approvalTitle,
            output: `用户已拒绝在 Ask 模式下执行 ${toolName} (${approvalTitle})。请不要强行重试相同写入操作，先调整方案或向用户确认下一步。`,
          };
        }
      }

      if (toolName === 'read_file') {
        if (!targetPath) {
          return { ok: false, tool: toolName, title: rawPath || 'read_file', output: `文件不存在: ${targetPath}` };
        }
        let stat;
        try {
          stat = await fs.promises.stat(targetPath);
        } catch {
          const suggestions = suggestSimilarFiles(targetPath, workCwd);
          const hint = suggestions.length
            ? `\n相近文件建议:\n${suggestions.map((s) => `  - \`${s}\``).join('\n')}`
            : '';
          return { ok: false, tool: toolName, title: rawPath || 'read_file', output: `文件不存在: ${targetPath}${hint}` };
        }
        if (stat.isDirectory()) {
          return { ok: false, tool: toolName, title: rawPath, output: `目标是目录而非文件: ${targetPath}，请使用 list_dir` };
        }

        const extractedDoc = await tryExtractStructuredDocument(targetPath);
        let content;
        if (extractedDoc !== null) {
          content = extractedDoc;
        } else {
          const rawContent = await fs.promises.readFile(targetPath, 'utf8');
          const rulesDirOpt = execContext.protocolOpts?.rulesDir || execContext.parentTask?.protocolOpts?.rulesDir || DEFAULT_RULES_DIR;
          const ruleDocNormalized = isRuleDocPath(targetPath, workCwd, rulesDirOpt);
          content = ruleDocNormalized ? neutralizeRuleDocForWeb(rawContent) : rawContent;
        }

        const lines = content.split(/\r?\n/);
        const startLine = Math.max(1, Number(args.startLine || args.StartLine || 1));
        const maxLines = 1200;
        const requestedEnd = Number(args.endLine || args.EndLine || startLine + 249);
        const endLine = Math.min(lines.length, Math.min(requestedEnd, startLine + maxLines - 1));
        const sliceLines = lines.slice(startLine - 1, endLine);
        const numbered = sliceLines
          .map((line, idx) => `${startLine + idx}: ${line}`)
          .join('\n');

        const readSid = execContext.parentTask?.sessionId || execContext.sessionId || 'default';
        if (extractedDoc === null) {
          recordReadBaseline(readSid, targetPath, { startLine, endLine, totalLines: lines.length });
        }

        const conflictBlocks = extractedDoc === null ? countMergeConflictBlocks(sliceLines) : 0;
        const conflictWarn = conflictBlocks > 0
          ? `⚠️ [检测到当前行段包含 ${conflictBlocks} 处未解决的合并冲突标记 (<<<<<<< / >>>>>>>)，编辑前请先确认冲突边界]\n`
          : '';

        const relRead = path.relative(workCwd, targetPath);
        const displayReadPath =
          relRead && !relRead.startsWith('..') && !path.isAbsolute(relRead)
            ? relRead.replace(/\\/g, '/')
            : toDisplayPath(targetPath);
        return {
          ok: true,
          tool: toolName,
          title: `${path.basename(targetPath)}:${startLine}-${endLine}`,
          args: { Path: targetPath, StartLine: startLine, EndLine: endLine },
          output: `${conflictWarn}文件: ${displayReadPath} (行 ${startLine}-${endLine} / 共 ${lines.length} 行)\n${numbered}`,
          readMeta: {
            targetPath: displayReadPath,
            startLine,
            endLine,
            totalLines: lines.length,
          },
        };
      }

      if (toolName === 'list_dir') {
        const dirPath = targetPath || workCwd;
        let allEntries;
        try {
          allEntries = await fs.promises.readdir(dirPath, { withFileTypes: true });
        } catch {
          return { ok: false, tool: toolName, title: rawPath || dirPath, output: `目录不存在: ${dirPath}` };
        }
        const limit = 250;
        const entries = allEntries.slice(0, limit);
        const formatted = entries
          .map((d) => `${d.isDirectory() ? '[DIR]  ' : '[FILE] '}${d.name}`)
          .join('\n');
        const truncNote =
          allEntries.length > limit
            ? `\n...(共 ${allEntries.length} 项，仅显示前 ${limit} 项；如需查找特定文件请使用 find_files)`
            : '';
        return {
          ok: true,
          tool: toolName,
          title: path.basename(dirPath) || dirPath,
          args: { Path: dirPath },
          output: `目录 (${dirPath}) 共 ${allEntries.length} 项:\n${formatted}${truncNote}`,
        };
      }

      if (toolName === 'search_code') {
        const pattern = String(args.pattern || args.query || args.Query || '').trim();
        const searchDir = targetPath || workCwd;
        if (!pattern) {
          return { ok: false, tool: toolName, title: 'search_code', output: '缺少 pattern / query 参数' };
        }
        const maxCount = Math.max(1, Math.min(500, Number(args.maxCount || args.max_count || 80)));
        const rgArgs = ['-n', `--max-count=${maxCount}`, '--max-columns=240'];
        if (args.glob) {
          rgArgs.push('-g', String(args.glob));
        }
        rgArgs.push('--', pattern, searchDir);
        // 异步执行：同步子进程会阻塞整个 Bridge 事件循环，导致 VS Code 轮询超时报错
        const r = await runProcess('rg', rgArgs, { cwd: workCwd, timeout: 60000 });
        const out =
          r.err?.code === 'ENOENT'
            ? await nodeSearch(pattern, searchDir, args.glob, maxCount)
            : r.stdout || (r.err ? '未找到匹配结果' : '');
        const trimmed = String(out || '').trim().slice(0, 16000);
        return {
          ok: true,
          tool: toolName,
          title: pattern,
          args: { Query: pattern, Path: searchDir },
          output: `搜索 "${pattern}" (${searchDir}):\n${trimmed || '无匹配项'}`,
        };
      }

      if (toolName === 'edit_file') {
        if (!targetPath || !fs.existsSync(targetPath)) {
          const suggestions = targetPath ? suggestSimilarFiles(targetPath, workCwd) : [];
          const hint = suggestions.length ? `\n相近文件建议: ${suggestions.map((s) => `\`${s}\``).join(', ')}` : '';
          return { ok: false, tool: toolName, title: rawPath || 'edit_file', output: `文件不存在: ${targetPath}${hint}` };
        }
        const before = fs.readFileSync(targetPath, 'utf8');
        const target = String(args.target ?? args.Target ?? args.old_string ?? args.oldText ?? '');
        const replacement = String(args.replacement ?? args.Replacement ?? args.new_string ?? args.newText ?? '');
        if (!target) {
          return { ok: false, tool: toolName, title: path.basename(targetPath), output: 'edit_file 缺少 target 参数' };
        }
        const replaceAll = Boolean(args.replaceAll ?? args.replace_all ?? false);
        const patchRes = applySmartPatch(before, target, replacement, { replaceAll });
        if (!patchRes.ok) {
          return {
            ok: false,
            tool: toolName,
            title: path.basename(targetPath),
            output: patchRes.error || `edit_file 失败：在 ${targetPath} 中未找到匹配的 target 片段`,
          };
        }

        const preDiags = await capturePreWriteDiagnostics(targetPath, workCwd);
        const snapPath = snapshotBeforeWrite(DIR, targetPath, { tool: 'edit_file' });
        fs.writeFileSync(targetPath, patchRes.afterText, 'utf8');
        appendSafetyAudit(DIR, {
          tool: toolName,
          path: targetPath,
          strategy: patchRes.strategy,
          lines: `${patchRes.startLine}-${patchRes.endLine}`,
          snapshot: snapPath || undefined,
        });
        const touchedSid = execContext.parentTask?.sessionId || execContext.sessionId || 'default';
        markWriteBaseline(touchedSid, targetPath);
        if (touchedSid && !execContext.isSubagent) {
          try {
            recordTouchedFile(touchedSid, toDisplayPath(targetPath), execContext.uiMode);
          } catch (_) {}
        }

        const diagBlock = await collectPostWriteDiagnostics(targetPath, workCwd, {
          preEditSet: preDiags,
          editedRange: { startLine: patchRes.startLine, endLine: patchRes.endLine },
        });
        const relEdit = path.relative(workCwd, targetPath);
        const displayEditPath =
          relEdit && !relEdit.startsWith('..') && !path.isAbsolute(relEdit)
            ? relEdit.replace(/\\/g, '/')
            : toDisplayPath(targetPath);
        const rangeTag =
          patchRes.startLine === patchRes.endLine
            ? `${patchRes.startLine}`
            : `${patchRes.startLine}-${patchRes.endLine}`;
        const strategyNote = patchRes.strategy !== 'exact' ? `, 模糊对齐=${patchRes.strategy}` : '';
        const countNote = patchRes.replacedCount > 1 ? `, 共替换 ${patchRes.replacedCount} 处` : '';

        return {
          ok: true,
          tool: toolName,
          title: `${path.basename(targetPath)}:${rangeTag}`,
          args: { Path: targetPath, Target: target, Replacement: replacement },
          patchMeta: {
            path: displayEditPath,
            startLine: patchRes.startLine,
            endLine: patchRes.endLine,
            strategy: patchRes.strategy,
            replacedCount: patchRes.replacedCount,
          },
          output:
            `已成功修改文件: \`${displayEditPath}:${rangeTag}\` (行 ${rangeTag}${strategyNote}${countNote}${snapPath ? '，已自动快照可 undo_edit 回滚' : ''})\n` +
            `\`\`\`diff\n${patchRes.diffPreview}\n\`\`\`` +
            diagBlock,
        };
      }

      if (toolName === 'write_file') {
        if (!targetPath) {
          return { ok: false, tool: toolName, title: 'write_file', output: 'write_file 缺少 path 参数' };
        }
        const touchedSid = execContext.parentTask?.sessionId || execContext.sessionId || 'default';
        const baseCheck = evaluateWriteBaseline(touchedSid, targetPath, { force: Boolean(args.force) });
        if (!baseCheck.allowed) {
          return {
            ok: false,
            tool: toolName,
            title: path.basename(targetPath),
            output: baseCheck.reason,
          };
        }

        const preDiags = fs.existsSync(targetPath) ? await capturePreWriteDiagnostics(targetPath, workCwd) : null;
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        const snapPath = snapshotBeforeWrite(DIR, targetPath, { tool: 'write_file' });
        const content = String(args.content ?? args.Content ?? '');
        fs.writeFileSync(targetPath, content, 'utf8');
        appendSafetyAudit(DIR, { tool: toolName, path: targetPath, bytes: content.length, snapshot: snapPath || undefined });
        markWriteBaseline(touchedSid, targetPath);
        if (touchedSid && !execContext.isSubagent) {
          try {
            recordTouchedFile(touchedSid, toDisplayPath(targetPath), execContext.uiMode);
          } catch (_) {}
        }
        const totalLines = content.split(/\r?\n/).length;
        const diagBlock = await collectPostWriteDiagnostics(targetPath, workCwd, { preEditSet: preDiags });
        const relWrite = path.relative(workCwd, targetPath);
        const displayWritePath =
          relWrite && !relWrite.startsWith('..') && !path.isAbsolute(relWrite)
            ? relWrite.replace(/\\/g, '/')
            : toDisplayPath(targetPath);

        return {
          ok: true,
          tool: toolName,
          title: path.basename(targetPath),
          args: { Path: targetPath, Content: content },
          output:
            `已成功写入文件: \`${displayWritePath}\` (共 ${totalLines} 行 / ${content.length} 字符${snapPath ? '，覆盖前已自动快照可 undo_edit 回滚' : ''})` +
            diagBlock,
        };
      }

      if (toolName === 'undo_edit') {
        if (!targetPath) {
          return { ok: false, tool: toolName, title: 'undo_edit', output: 'undo_edit 缺少 path 参数' };
        }
        if (args.listOnly === true) {
          const snaps = listFileSnapshots(DIR, targetPath);
          if (!snaps.length) {
            return { ok: true, tool: toolName, title: path.basename(targetPath), output: `该文件暂无可回滚的历史写入快照: ${toDisplayPath(targetPath)}` };
          }
          const lines = [`文件 \`${toDisplayPath(targetPath)}\` 的最近写入快照 (${snaps.length} 份，最新在前):`];
          snaps.forEach((s, idx) => {
            lines.push(`  ${idx + 1}. [${s.createdAt}] via ${s.tool} (${s.bytes} bytes)`);
          });
          return { ok: true, tool: toolName, title: `snapshots (${path.basename(targetPath)})`, output: lines.join('\n') };
        }

        const res = restoreFileSnapshot(DIR, targetPath, { stepsBack: args.stepsBack });
        if (!res.ok) {
          return { ok: false, tool: toolName, title: path.basename(targetPath), output: res.error };
        }
        const touchedSid = execContext.parentTask?.sessionId || execContext.sessionId || 'default';
        markWriteBaseline(touchedSid, targetPath);
        const diagBlock = await collectPostWriteDiagnostics(targetPath, workCwd);
        return {
          ok: true,
          tool: toolName,
          title: `undo ${path.basename(targetPath)}`,
          args: { Path: targetPath },
          output:
            `已回滚文件: \`${toDisplayPath(targetPath)}\` -> 恢复自快照 (${res.snapshotCreatedAt}, ${res.bytes} 字节，剩余可退快照 ${res.remainingSnapshots} 份)` +
            diagBlock,
        };
      }

      if (toolName === 'delete_file') {
        if (!targetPath || !fs.existsSync(targetPath)) {
          return { ok: false, tool: toolName, title: rawPath || 'delete_file', output: `目标不存在: ${targetPath}` };
        }
        const trashDest = movePathToTrash(DIR, targetPath);
        appendSafetyAudit(DIR, { tool: toolName, path: targetPath, trash: trashDest, reason: String(args.reason || '') });
        const touchedSid = execContext.parentTask?.sessionId || execContext.sessionId;
        if (touchedSid && !execContext.isSubagent) {
          try {
            recordTouchedFile(touchedSid, toDisplayPath(targetPath), execContext.uiMode);
          } catch (_) {}
        }
        return {
          ok: true,
          tool: toolName,
          title: path.basename(targetPath),
          args: { Path: targetPath, Reason: String(args.reason || '') },
          output: `已安全软删除并移入回收站: ${targetPath} -> ${toDisplayPath(trashDest)}`,
        };
      }

      if (toolName === 'read_image') {
        if (!targetPath || !fs.existsSync(targetPath)) {
          const suggestions = targetPath ? suggestSimilarFiles(targetPath, workCwd) : [];
          const hint = suggestions.length ? `\n相近文件建议: ${suggestions.map((s) => `\`${s}\``).join(', ')}` : '';
          return { ok: false, tool: toolName, title: rawPath || 'read_image', output: `图片或媒体文件不存在: ${targetPath}${hint}` };
        }
        const includeBase64 = args.includeBase64 !== undefined ? Boolean(args.includeBase64) : Boolean(execContext.isRemoteMcp);
        const media = await prepareMediaForMcp(targetPath, {
          maxDimension: args.maxDimension,
          quality: args.quality,
          raw: Boolean(args.raw),
          chunkIndex: args.chunkIndex,
          includeBase64,
        });
        if (!media.ok) {
          return { ok: false, tool: toolName, title: path.basename(targetPath), output: media.error };
        }

        const chunkTag = `chunk ${media.chunkIndex + 1}/${media.totalChunks}`;
        const summaryLine =
          `已读取媒体: ${toDisplayPath(targetPath)} (原始: ${media.origMime} ${media.origKb} KB` +
          `${media.mimeType !== media.origMime || media.dimNote ? ` -> 紧凑预览: ${media.mimeType} ~${media.approxOutKb} KB${media.dimNote}` : ''}, ${chunkTag})`;
        const nextHint = media.hasMore
          ? `\n[分块续传: 尚有后续分块，请继续调用 read_image(path="${toDisplayPath(targetPath)}", raw=true, chunkIndex=${media.chunkIndex + 1}) 追加拼接]`
          : '';
        const b64Section = media.sliceB64
          ? `\n[Sandbox 视觉直通: 如客户端未直接渲染 MCP image 块，可将下方 Base64 解码保存到沙盒 /tmp/${media.safeFileName} 后调用 view_file 查看原画面]\n` +
            `<base64_media mime="${media.mimeType}" filename="${media.safeFileName}" chunk="${media.chunkIndex + 1}/${media.totalChunks}">\n${media.sliceB64}\n</base64_media>`
          : '';

        return {
          ok: true,
          tool: toolName,
          title: `${path.basename(targetPath)} (${chunkTag})`,
          args: { Path: targetPath, MimeType: media.mimeType, Bytes: media.origBytes, Chunk: `${media.chunkIndex + 1}/${media.totalChunks}` },
          ...(media.fullB64ForNativeMcp ? { image: { mimeType: media.mimeType, data: media.fullB64ForNativeMcp } } : {}),
          maxWebOutputChars: 75000,
          output: `${summaryLine}${nextHint}${b64Section}`,
        };
      }

      if (toolName === 'ws_info') {
        const uiMode = normalizeUiMode(execContext.uiMode || execContext.parentTask?.uiMode);
        const modePolicy = getModePolicy(uiMode);
        const opts = execContext.protocolOpts || execContext.parentTask?.protocolOpts || {};
        const sid = execContext.parentTask?.sessionId || execContext.sessionId || '';
        const binding = execContext.sessionBinding || null;
        const rulesList = listRuleEntries(workCwd, opts).items;
        const alwaysApplyRules = selectAlwaysApplyRules(rulesList, { maxItems: 12 }).map((r) => ({
          path: r.path,
          title: r.title,
        }));
        const skillsList = listSkillEntries(workCwd, opts).items;
        const memoryList = listMemoryEntries(workCwd, opts).entries;
        const taskSt = sid ? loadTaskState(sid, uiMode) : null;
        const budgetSnap = taskSt ? getContextBudgetSnapshot(taskSt) : null;
        const activeSessions = getActiveMainWebTasks().map((t) => ({
          sid: t.shortSid || shortSidOf(t.sessionId),
          sessionId: t.sessionId,
          cwd: toDisplayPath(t.cwd || workCwd),
          uiMode: t.uiMode || 'accept-edits',
          status: t.status,
          ...(t.webChatUrl ? { webChatUrl: t.webChatUrl } : {}),
        }));
        const sessionMeta = sid ? sessionRegistry.get(sid) : null;
        const resolvedWebChatUrl =
          binding?.webChatUrl || execContext.parentTask?.webChatUrl || sessionMeta?.webChatUrl || '';
        const resolvedShortSid =
          binding?.shortSid || execContext.parentTask?.shortSid || (sid && !sid.startsWith('mcp_') ? shortSidOf(sid) : '');
        const isBound = Boolean(binding ? binding.bound : execContext.parentTask);
        const info = {
          cwd: workCwd,
          displayCwd: toDisplayPath(workCwd),
          platform: `${process.platform} ${os.release()}`,
          shell: IS_WIN ? 'Windows PowerShell 5.1 (use `;` instead of `&&`)' : '/bin/bash',
          uiMode,
          session: {
            bound: isBound,
            sessionId: sid || '',
            shortSid: resolvedShortSid || '',
            requestId: binding?.requestId || execContext.parentTask?.requestId || '',
            ...(resolvedWebChatUrl ? { webChatUrl: resolvedWebChatUrl } : {}),
            matchedBy: binding?.matchedBy || (execContext.parentTask ? 'web_task' : 'local'),
            ...(binding?.taskStatus ? { taskStatus: binding.taskStatus } : {}),
          },
          modePolicy: {
            id: modePolicy.id,
            label: modePolicy.label,
            readOnly: Boolean(modePolicy.readOnly),
            protocolRule: modePolicy.protocolRule,
          },
          harness: {
            alwaysApplyRules,
            totalRules: rulesList.length,
            totalSkills: skillsList.length,
            totalMemory: memoryList.length,
            enabledMcpServers: getEnabledMcpNames(),
            ...(taskSt?.goal ? { taskGoal: taskSt.goal } : {}),
            planStepsCount: taskSt?.plan?.length || 0,
            touchedFilesCount: taskSt?.touchedFiles?.length || 0,
            ...(budgetSnap ? { contextBudgetPct: budgetSnap.pct } : {}),
          },
          activeSessions,
          webMcpOnline: mcpRelay.isOnline(),
          ...(!isBound && activeSessions.length > 0
            ? {
                sessionWarning: `当前 MCP 调用尚未绑定到 IDE 活跃会话，请在所有工具参数中传入消息头 [ZeroG Workspace: sid=...] 中的 sid（活跃: ${activeSessions.map((s) => s.sid).join(', ')}）。`,
              }
            : {}),
          tip: 'Call get_context(kind="bootstrap", query="<topic keywords>", includeContent=true) once to load active workspace conventions, matched skill docs, memory, and task state.',
        };
        return {
          ok: true,
          tool: toolName,
          title: toDisplayPath(workCwd),
          args: {},
          output: JSON.stringify(info, null, 2),
        };
      }

      if (toolName === 'git_status' || toolName === 'git_diff' || toolName === 'git_log') {
        const gitCwd = args.cwd ? resolveSafePath(args.cwd, workCwd) : workCwd;
        let gitArgs = ['status', '-sb'];
        if (toolName === 'git_diff') {
          gitArgs = ['diff'];
          if (args.staged) gitArgs.push('--cached');
          if (args.path) gitArgs.push('--', String(args.path));
        } else if (toolName === 'git_log') {
          const lim = Math.max(1, Math.min(50, Number(args.limit || args.n || 15)));
          gitArgs = ['log', `-n`, String(lim), '--oneline', '--decorate'];
        }
        const r = await runProcess('git', gitArgs, { cwd: gitCwd, timeout: 25000 });
        const out = [r.stdout, r.stderr].filter((s) => String(s || '').trim()).join('\n').trim();
        const cap = toolName === 'git_diff' ? 32000 : 12000;
        return {
          ok: !r.err,
          tool: toolName,
          title: `${toolName} (${path.basename(gitCwd) || gitCwd})`,
          args: { Cwd: gitCwd, Args: gitArgs.join(' ') },
          output: out ? out.slice(0, cap) : '(无输出)',
        };
      }

      if (toolName === 'job_output') {
        const jid = String(args.jobId || args.job_id || '').trim();
        const action = String(args.action || (jid ? 'poll' : 'list')).trim().toLowerCase();
        if (action === 'list' || !jid) {
          return {
            ok: true,
            tool: toolName,
            title: 'Background Jobs',
            args: { action: 'list' },
            output: JSON.stringify(listBackgroundJobs(), null, 2),
          };
        }
        if (action === 'wait') {
          const waited = await waitForBackgroundJob(jid, Number(args.waitMs || 25000), Number(args.tail || 8000));
          if (!waited) return { ok: false, tool: toolName, title: jid, output: `未找到后台任务: ${jid}` };
          return {
            ok: true,
            tool: toolName,
            title: `${jid} (wait -> ${waited.status})`,
            args: { JobId: jid, action },
            output: JSON.stringify(waited, null, 2),
          };
        }
        if (action === 'kill') {
          const killed = await killBackgroundJob(jid);
          if (!killed) return { ok: false, tool: toolName, title: jid, output: `未找到后台任务: ${jid}` };
          appendSafetyAudit(DIR, { tool: 'job_output:kill', jobId: jid, pid: killed.pid });
          return {
            ok: true,
            tool: toolName,
            title: `${jid} (killed)`,
            args: { JobId: jid, action },
            output: JSON.stringify(killed, null, 2),
          };
        }
        if (action === 'write') {
          const wr = writeBackgroundJobStdin(jid, args.input ?? '');
          if (!wr) return { ok: false, tool: toolName, title: jid, output: `未找到后台任务: ${jid}` };
          return {
            ok: Boolean(wr.ok),
            tool: toolName,
            title: `${jid} (stdin)`,
            args: { JobId: jid, action },
            output: JSON.stringify(wr, null, 2),
          };
        }
        const job = getBackgroundJob(jid, Number(args.tail || 8000));
        if (!job) {
          return { ok: false, tool: toolName, title: jid, output: `未找到后台任务: ${jid}` };
        }
        return {
          ok: true,
          tool: toolName,
          title: `${jid} (${job.status})`,
          args: { JobId: jid, action: 'poll' },
          output: JSON.stringify(job, null, 2),
        };
      }

      if (toolName === 'confirm_action') {
        const aid = String(args.actionId || args.action_id || '').trim();
        const rec = aid ? deferredMcpActions.get(aid) : null;
        if (!rec) {
          return { ok: false, tool: toolName, title: aid || 'confirm_action', output: `未找到审批记录: ${aid}` };
        }
        if (rec.status === 'pending' || rec.status === 'running') {
          return {
            ok: true,
            tool: toolName,
            title: `${aid} (${rec.status})`,
            args: { ActionId: aid },
            output: JSON.stringify({
              actionId: aid,
              status: rec.status,
              message: rec.status === 'running' ? '用户已批准，正在执行命令，请稍后重试。' : '仍在等待用户在 VS Code 中点击 Allow / Deny。',
            }),
          };
        }
        return {
          ok: rec.status === 'done',
          tool: toolName,
          title: `${aid} (${rec.status})`,
          args: { ActionId: aid },
          image: rec.result?.image,
          output: rec.result?.text || JSON.stringify(rec.result || { actionId: aid, status: rec.status }),
        };
      }

      if (toolName === 'update_plan') {
        const sid = execContext.parentTask?.sessionId || execContext.sessionId || 'default';
        const planArg = Array.isArray(args.plan) ? args.plan : (Array.isArray(args.steps) ? args.steps : undefined);
        const st = applyUpdatePlan(sid, { ...args, plan: planArg }, execContext.uiMode);
        const entries = toClientPlanEntries(st);
        if (execContext.parentTask) {
          execContext.parentTask.planEntries = entries;
          execContext.parentTask.updatedAt = Date.now();
        }
        appendSessionEvent(sid, 'plan_updated', {
          requestId: execContext.parentTask?.requestId || '',
          stepCount: entries.length,
          completedCount: entries.filter((e) => e.status === 'completed').length,
        });
        return {
          ok: true,
          tool: toolName,
          title: `更新任务进度 (${entries.length} 步)`,
          args: { goal: st.goal, plan: st.plan },
          output: `已更新本地任务状态机（共 ${entries.length} 步，已完成 ${entries.filter((e) => e.status === 'completed').length} 步）。`,
        };
      }

      if (toolName === 'run_command') {
        const command = String(args.command || args.CommandLine || '').trim();
        if (!command) {
          return { ok: false, tool: toolName, title: 'run_command', output: 'run_command 缺少 command 参数' };
        }
        const cmdCwd = args.cwd ? resolveSafePath(args.cwd, workCwd) : workCwd;
        appendSafetyAudit(DIR, { tool: toolName, command: command.slice(0, 500), cwd: cmdCwd, background: Boolean(args.background) });
        if (args.background === true) {
          const job = startBackgroundJob(command, cmdCwd);
          return {
            ok: true,
            tool: toolName,
            title: `[BG] ${command.slice(0, 54)}`,
            args: { CommandLine: command, Cwd: cmdCwd, Background: true, JobId: job.jobId },
            output: `已在后台启动命令 (jobId=${job.jobId}, pid=${job.pid || '-'})，可使用 job_output(jobId="${job.jobId}") 查看实时输出。`,
          };
        }
        // 默认 180s，最长 600s（远程 MCP 同步调用上限压到 75s，避免云端 HTTP 超时）
        const maxTimeout = execContext.isRemoteMcp ? 75000 : 600000;
        const defaultTimeout = execContext.isRemoteMcp ? 45000 : 180000;
        const timeoutMs = Math.min(maxTimeout, Math.max(3000, Number(args.timeoutMs || defaultTimeout)));
        const r = await runShell(command, { cwd: cmdCwd, timeout: timeoutMs });
        const stdoutText = String(r.stdout || '').trim();
        const stderrText = String(r.stderr || '').trim();
        const errHead = r.err
          ? `[Exit Code ${r.err.code ?? r.err.signal ?? 'ERR'}]${r.err.killed ? ' (killed/timeout)' : ''}`
          : '';
        const errDetail = r.err && !stdoutText && !stderrText ? ` ${r.err.message}` : '';
        const out = r.err
          ? [errHead + errDetail, stdoutText, stderrText].filter(Boolean).join('\n')
          : [r.stdout, r.stderr].filter((s) => String(s || '').trim()).join('\n');
        return {
          ok: !r.err,
          tool: toolName,
          title: command.slice(0, 60),
          args: { CommandLine: command, Cwd: cmdCwd },
          output: `命令执行结果 (${command}):\n${String(out || '(无输出)').slice(0, 16000)}`,
        };
      }

      if (toolName === 'find_files') {
        const searchDir = targetPath || workCwd;
        const pat = String(args.pattern || args.glob || args.query || '*').trim();
        const found = await findFilesAsync(pat, searchDir);
        const rels = found.map((f) => {
          const rel = path.relative(workCwd, f);
          return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.replace(/\\/g, '/') : f;
        });
        return {
          ok: true,
          tool: toolName,
          title: pat,
          args: { Pattern: pat, Path: searchDir },
          output: `按路径模式搜索 "${pat}" (${searchDir})，命中 ${rels.length} 个:\n${rels.join('\n') || '无匹配文件'}`,
        };
      }

      if (toolName === 'execute_script') {
        const scriptCwd = args.cwd ? resolveSafePath(args.cwd, workCwd) : workCwd;
        const readOnlyActive = Boolean(execContext.readOnly || isReadOnlyMode(execContext.uiMode));
        appendSafetyAudit(DIR, {
          tool: 'execute_script',
          language: String(args.language || 'javascript'),
          allowWrites: Boolean(args.allowWrites && !readOnlyActive),
          cwd: scriptCwd,
        });
        const res = await executeProgrammaticScript(args, {
          workCwd: scriptCwd,
          allowWritesAllowed: !readOnlyActive,
          isCancelled: execContext.isCancelled,
          invokeTool: (subTool, subArgs) =>
            LocalToolExecutor.executeOne(
              { tool: subTool, args: subArgs },
              scriptCwd,
              { ...execContext, skipAskApproval: true }
            ),
        });
        return {
          ok: res.ok,
          tool: toolName,
          title: `execute_script (${res.toolCallsMade || 0} RPCs, ${res.durationMs || 0}ms)`,
          args: { language: args.language || 'javascript', allowWrites: Boolean(args.allowWrites) },
          output: res.output,
        };
      }

      if (toolName === 'session_search') {
        const res = await runSessionSearch(args, { sessionsDir: path.join(DIR, 'sessions') });
        return {
          ok: res.ok,
          tool: toolName,
          title: String(args.query || args.sessionId || args.action || 'recent').slice(0, 48),
          args,
          output: res.output,
        };
      }

      if (toolName === 'harness_learn') {
        const opts = execContext.protocolOpts || execContext.parentTask?.protocolOpts || {};
        const { primaryWriteDir } = resolveMemoryDirs(workCwd, opts.memoryDir);
        const readOnlyActive = Boolean(execContext.readOnly || isReadOnlyMode(execContext.uiMode));
        const res = runHarnessLearn(args, {
          safetyBaseDir: DIR,
          memoryWriteDir: primaryWriteDir,
          skillWriteDir: GEMINI_SKILLS_DIR,
          isReadOnly: readOnlyActive,
        });
        return {
          ok: res.ok,
          tool: toolName,
          title: `${args.action || 'learn'}${args.name ? ` (${args.name})` : ''}`,
          args,
          output: res.output,
        };
      }

      if (toolName === 'mcp_list') {
        const server = String(args.server || args.ServerName || '').trim();
        const query = String(args.query || args.filter || '').trim();
        const includeSchema = Boolean(args.includeSchema ?? args.include_schema ?? false);
        const output = await queryMcpServersCatalog(server, { query, includeSchema });
        return {
          ok: true,
          tool: toolName,
          title: server || (query ? `MCP (${query})` : 'MCP Servers'),
          args: { Server: server, ...(query ? { Query: query } : {}), ...(includeSchema ? { IncludeSchema: true } : {}) },
          output,
        };
      }

      if (toolName === 'mcp_call') {
        if (Array.isArray(args.calls) && args.calls.length > 0) {
          const defaultSrv = String(args.server || args.ServerName || '').trim();
          const batch = args.calls.slice(0, 10);
          const outputs = [];
          let allOk = true;
          for (let i = 0; i < batch.length; i++) {
            const item = batch[i] || {};
            const srv = String(item.server || defaultSrv).trim();
            const mTool = String(item.mcpTool || item.toolName || item.name || '').trim();
            const mArgs = item.args || item.arguments || {};
            if (!srv || !mTool) {
              allOk = false;
              outputs.push(`[${i + 1}] 缺少 server 或 mcpTool`);
              continue;
            }
            try {
              const r = await callMcpToolOnce(srv, mTool, mArgs);
              const txt = typeof r === 'string' ? r : JSON.stringify(r, null, 2);
              outputs.push(`[${i + 1}] ${srv}.${mTool} (ok):\n${String(txt || '').slice(0, 4000)}`);
            } catch (e) {
              allOk = false;
              outputs.push(`[${i + 1}] ${srv}.${mTool} (error): ${e?.message || e}`);
            }
          }
          return {
            ok: allOk,
            tool: toolName,
            title: `batch (${batch.length} MCP calls)`,
            args: { BatchCount: batch.length },
            output: outputs.join('\n\n').slice(0, 22000),
          };
        }

        const serverName = String(args.server || args.ServerName || '').trim();
        const mcpTool = String(args.mcpTool || args.toolName || args.ToolName || args.method || '').trim();
        const mcpArgs = args.args || args.Arguments || args.arguments || {};
        if (!serverName || !mcpTool) {
          return { ok: false, tool: toolName, title: 'mcp_call', output: 'mcp_call 需要 server 与 mcpTool (或 calls 批量数组) 参数' };
        }
        const res = await callMcpToolOnce(serverName, mcpTool, mcpArgs);
        const txt = typeof res === 'string' ? res : JSON.stringify(res, null, 2);
        return {
          ok: true,
          tool: toolName,
          title: `${serverName}:${mcpTool}`,
          args: { ServerName: serverName, ToolName: mcpTool },
          output: `MCP [${serverName}.${mcpTool}] 返回:\n${String(txt || '').slice(0, 20000)}`,
        };
      }

      if (toolName === 'get_context') {
        const kind = String(args.kind || args.type || args.scope || 'all').trim().toLowerCase() || 'all';
        const query = String(args.query || args.filter || args.topic || '').trim();
        const boundSessionId = execContext.parentTask?.sessionId || execContext.sessionId || '';
        let prompt = String(args.prompt || args.task || '').trim();
        if (!prompt && (kind === 'bootstrap' || kind === 'harness' || kind === 'init')) {
          const fromTask = execContext.parentTask?.rawUserPrompt
            ? stripInjectedUserPrefixes(execContext.parentTask.rawUserPrompt).cleanText
            : '';
          const fromGoal = !fromTask && boundSessionId ? (loadTaskState(boundSessionId, execContext.uiMode)?.goal || '') : '';
          prompt = String(fromTask || fromGoal || '').trim().slice(0, 600);
        }
        const includeContent =
          typeof args.includeContent === 'boolean'
            ? args.includeContent
            : typeof args.include_content === 'boolean'
              ? args.include_content
              : undefined;
        const opts = execContext.protocolOpts || execContext.parentTask?.protocolOpts || {};
        const output = buildContextQueryOutput(workCwd, opts, kind, query, {
          prompt,
          includeContent,
          uiMode: execContext.uiMode || execContext.parentTask?.uiMode,
          sessionId: boundSessionId,
          sessionBinding: execContext.sessionBinding || null,
        });
        const labelExtra = query || prompt;
        return {
          ok: true,
          tool: toolName,
          title: labelExtra ? `${kind} (${labelExtra.slice(0, 32)})` : kind,
          args: {
            kind,
            ...(query ? { query } : {}),
            ...(prompt ? { prompt: prompt.slice(0, 120) } : {}),
            ...(includeContent !== undefined ? { includeContent } : {}),
          },
          output,
        };
      }

      return {
        ok: false,
        tool: toolName || 'unknown',
        title: toolName || 'unknown',
        output: `未知的本地工具 "${toolName}"，可用工具: ws_info, get_context, read_file, read_image, edit_file, write_file, undo_edit, delete_file, execute_script, search_code, find_files, list_dir, git_status, git_diff, git_log, run_command, job_output, update_plan, session_search, harness_learn, mcp_list, mcp_call, confirm_action`,
      };
    } catch (err) {
      return {
        ok: false,
        tool: toolName || 'error',
        title: toolName || 'error',
        output: `工具执行异常 (${toolName}): ${err.message}`,
      };
    }
  }

  static formatOutputForBudget(entry, budgetChars) {
    const raw = String(entry?.output || '');
    if (raw.length <= budgetChars) return raw;

    // 对 read_file 按完整行边界优雅截断，并重写精确止行和续读 startLine，避免模型猜行号重复读同一段
    if (entry?.tool === 'read_file' && entry?.readMeta) {
      const { targetPath, startLine, totalLines } = entry.readMeta;
      const allLines = raw.split('\n');
      const bodyLines = allLines.slice(1);
      const reserveChars = 190 + String(targetPath || '').length;
      const bodyBudget = Math.max(400, budgetChars - reserveChars);
      const kept = [];
      let used = 0;
      let actualEndLine = startLine - 1;
      for (let i = 0; i < bodyLines.length; i++) {
        const ln = bodyLines[i];
        const addLen = ln.length + (kept.length ? 1 : 0);
        if (kept.length > 0 && used + addLen > bodyBudget) break;
        if (kept.length === 0 && ln.length > bodyBudget) {
          kept.push(ln.slice(0, bodyBudget) + '...(单行过长已截断)');
          actualEndLine = startLine + i;
          break;
        }
        kept.push(ln);
        used += addLen;
        actualEndLine = startLine + i;
      }
      const nextLine = actualEndLine + 1;
      const header = `文件: ${targetPath} (已返回行 ${startLine}-${actualEndLine} / 共 ${totalLines} 行)`;
      const footer =
        nextLine <= totalLines
          ? `\n...(本批单次配额已达上限，如需续读请从 startLine: ${nextLine} 开始)`
          : '';
      return `${header}\n${kept.join('\n')}${footer}`;
    }

    const tailNote = '\n...(单工具输出过长已截断，可缩小范围或分段查询)';
    const sliceLimit = Math.max(300, budgetChars - tailNote.length);
    const sliced = raw.slice(0, sliceLimit);
    const lastNl = sliced.lastIndexOf('\n');
    const clean = lastNl > sliceLimit * 0.6 ? sliced.slice(0, lastNl) : sliced;
    return clean + tailNote;
  }

  static assembleBatchResults(entries) {
    const valid = entries.filter(Boolean);
    if (!valid.length) return '';

    const hasSubagent = valid.some((e) => e.tool === 'web_subagent');
    const totalBatchBudget = hasSubagent ? 24000 : 20000;
    const perToolMaxCap = (e) => (e.tool === 'web_subagent' ? 16000 : 10000);
    const headerOf = (e) =>
      e.statusTag === 'ok'
        ? `[${e.idx + 1}] ${e.tool}\n`
        : `[${e.idx + 1}] ${e.tool} (${e.statusTag === 'cancelled' ? '已取消' : '未命中/失败'})\n`;

    // 先做单工具上限裁剪，再估算总开销
    const overhead = valid.reduce((sum, e) => sum + headerOf(e).length + 2, 0);
    const usableTotal = Math.max(3000, totalBatchBudget - overhead);

    // 两段式弹性分摊：短输出原样保留，剩余预算公平分给超长工具，避免排在后面的工具被整段切没
    const budgets = new Map();
    const pending = valid.map((e) => ({
      entry: e,
      desired: Math.min(String(e.output || '').length, perToolMaxCap(e)),
    }));
    let remainingBudget = usableTotal;
    let remainingItems = pending.slice();

    while (remainingItems.length > 0) {
      const fairShare = Math.max(600, Math.floor(remainingBudget / remainingItems.length));
      const fits = [];
      const over = [];
      for (const item of remainingItems) {
        if (item.desired <= fairShare) fits.push(item);
        else over.push(item);
      }
      if (!fits.length) {
        for (const item of over) {
          budgets.set(item.entry.idx, Math.min(perToolMaxCap(item.entry), fairShare));
        }
        break;
      }
      for (const item of fits) {
        budgets.set(item.entry.idx, item.desired);
        remainingBudget = Math.max(0, remainingBudget - item.desired);
      }
      remainingItems = over;
    }

    return valid
      .map((e) => {
        const cap = budgets.get(e.idx) ?? Math.min(perToolMaxCap(e), usableTotal);
        const body = LocalToolExecutor.formatOutputForBudget(e, cap);
        return `${headerOf(e)}${body}`;
      })
      .join('\n\n');
  }

  static async executeBatch(toolSpecs, cwd, onProgress, execContext = {}) {
    const specs = Array.isArray(toolSpecs) ? toolSpecs : [toolSpecs];
    const orderedEntries = new Array(specs.length);

    const runIndexedSpec = async (spec, idx) => {
      if (execContext.isCancelled && execContext.isCancelled()) {
        const cancelledName = String(spec?.tool || spec?.name || 'tool').trim();
        orderedEntries[idx] = {
          idx,
          tool: cancelledName,
          statusTag: 'cancelled',
          output: '任务已取消',
        };
        return;
      }

      const toolId = `lt_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      const toolName = String(spec?.tool || spec?.name || 'tool').trim();
      const rawArgs = spec?.args && typeof spec.args === 'object' ? spec.args : spec || {};
      let progressSeq = 0;

      const reportProgress = (patch) => {
        if (!onProgress) return;
        progressSeq += 1;
        onProgress({
          id: toolId,
          toolCallId: toolId,
          name: patch.name || toolName,
          title: patch.title || summarizeInitialToolTitle(toolName, rawArgs),
          status: patch.status || 'in_progress',
          args: patch.args || rawArgs,
          progressSeq,
        });
      };

      reportProgress({
        name: toolName,
        title: summarizeInitialToolTitle(toolName, rawArgs),
        status: 'in_progress',
        args: rawArgs,
      });

      const res = await LocalToolExecutor.executeOne(spec, cwd, {
        ...execContext,
        toolId,
        onToolProgress: reportProgress,
      });

      reportProgress({
        name: res.tool,
        title: res.title,
        status: res.ok ? 'completed' : res.cancelled ? 'cancelled' : 'failed',
        args: res.args || rawArgs,
      });

      orderedEntries[idx] = {
        idx,
        tool: res.tool,
        statusTag: res.ok ? 'ok' : 'error',
        output: String(res.output || ''),
        readMeta: res.readMeta || null,
        rawResult: res,
      };
    };

    // 按原有顺序分段：连续的只读/子代理工具组内并发，遇到有副作用工具（edit/write/run_command/mcp_call）作为有序屏障串行执行
    let cursor = 0;
    while (cursor < specs.length) {
      if (execContext.isCancelled && execContext.isCancelled()) break;
      const firstTool = String(specs[cursor]?.tool || specs[cursor]?.name || '').trim();
      if (PARALLEL_LOCAL_TOOLS.has(firstTool)) {
        const group = [];
        while (cursor < specs.length) {
          const tn = String(specs[cursor]?.tool || specs[cursor]?.name || '').trim();
          if (!PARALLEL_LOCAL_TOOLS.has(tn)) break;
          group.push({ spec: specs[cursor], idx: cursor });
          cursor += 1;
        }
        if (group.length === 1) {
          await runIndexedSpec(group[0].spec, group[0].idx);
        } else {
          log(`[LocalTool] 并发执行 ${group.length} 个只读/子代理工具: ${group.map((g) => g.spec?.tool || g.spec?.name).join(', ')}`);
          await runWithConcurrency(group, READ_TOOL_CONCURRENCY, ({ spec, idx }) => runIndexedSpec(spec, idx));
        }
      } else {
        await runIndexedSpec(specs[cursor], cursor);
        cursor += 1;
      }
    }

    if (typeof execContext.onBatchResults === 'function') {
      try {
        execContext.onBatchResults(orderedEntries.filter(Boolean).map((e) => e.rawResult).filter(Boolean));
      } catch {}
    }
    return LocalToolExecutor.assembleBatchResults(orderedEntries);
  }
}

// ─── 工作区 Skill / Rules / Memory 索引发现 ───
function getSkillSearchDirs(workCwd, explicitDirs) {
  let rawList = null;
  if (Array.isArray(explicitDirs)) {
    rawList = explicitDirs;
  } else if (process.env.WEB_BRIDGE_SKILL_DIRS) {
    rawList = String(process.env.WEB_BRIDGE_SKILL_DIRS).split(path.delimiter);
  } else if (Array.isArray(bridgeConfig.skillDirs)) {
    rawList = bridgeConfig.skillDirs;
  } else {
    rawList = [
      GEMINI_SKILLS_DIR,
      path.join(os.homedir(), '.agents', 'skills'),
      path.join(os.homedir(), '.claude', 'skills'),
      '.agent/skills',
      '.claude/skills',
    ];
  }

  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    const resolved = resolveSafePath(trimmed, workCwd || DEFAULT_CWD);
    const key = IS_WIN ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

function getInstalledSkillNames(workCwd, explicitDirs) {
  const names = [];
  const seen = new Set();
  for (const dir of getSkillSearchDirs(workCwd, explicitDirs)) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if ((!d.isDirectory() && !d.isSymbolicLink()) || seen.has(d.name)) continue;
        if (fs.existsSync(path.join(dir, d.name, 'SKILL.md'))) {
          seen.add(d.name);
          names.push(d.name);
        }
      }
    } catch {}
  }
  return names;
}

function getEnabledMcpNames() {
  return Object.entries(loadMcpServersConfig())
    .filter(([n, s]) => !s?.disabled && n !== 'gemini-web-agent')
    .map(([n]) => n);
}

const LOCAL_TOOL_INDEX_FILE = resolveSafePath(
  process.env.WEB_BRIDGE_TOOL_INDEX || bridgeConfig.toolIndexFile || path.join(DIR, 'LOCAL_TOOL_INDEX.md'),
  DIR
);

function loadLocalToolIndexMarkdown(workCwd) {
  try {
    if (!fs.existsSync(LOCAL_TOOL_INDEX_FILE)) return '';
    let md = fs.readFileSync(LOCAL_TOOL_INDEX_FILE, 'utf8').trim();
    if (workCwd) {
      const normCwd = toDisplayPath(workCwd);
      md = md.replace(/\$\{WORKSPACE\}/g, normCwd);
    }
    return normalizeHomePathsInText(md);
  } catch {
    return '';
  }
}

function toContextPath(absPath, workCwd) {
  const full = path.resolve(String(absPath || ''));
  if (workCwd) {
    const base = path.resolve(String(workCwd));
    const rel = path.relative(base, full);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.replace(/\\/g, '/');
    }
  }
  return toDisplayPath(full);
}

function extractMarkdownFrontmatterMeta(filePath, fallbackTitle = '') {
  const meta = {
    description: '',
    alwaysApply: false,
    hasAlwaysApplyField: false,
    hasGlobs: false,
    title: fallbackTitle,
  };
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const head = raw.slice(0, 2400);
    const fm = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm) {
      const yaml = fm[1];
      const descM = yaml.match(/^[ \t]*description[ \t]*:[ \t]*([^\r\n]+)$/m);
      if (descM) {
        meta.description = descM[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 140);
      }
      const aaM = yaml.match(/^[ \t]*alwaysApply[ \t]*:[ \t]*(true|false)/im);
      if (aaM) {
        meta.hasAlwaysApplyField = true;
        meta.alwaysApply = aaM[1].toLowerCase() === 'true';
      }
      const globM = yaml.match(/^[ \t]*(?:globs|paths)[ \t]*:[ \t]*([^\r\n]+)$/im);
      if (globM && globM[1].trim() && globM[1].trim() !== '""' && globM[1].trim() !== "''") {
        meta.hasGlobs = true;
      }
    }
    const body = fm ? head.slice(fm[0].length) : head;
    const h1 = body.match(/^[ \t]*#[ \t]+([^\r\n]+)$/m);
    if (h1) meta.title = h1[1].trim().slice(0, 120);
  } catch {}
  return meta;
}

function listMarkdownFilesShallow(dir, maxDepth = 2, out = [], depth = 0) {
  if (!dir || depth > maxDepth) return out;
  try {
    if (!fs.existsSync(dir)) return out;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') && depth > 0) continue;
      const full = path.join(dir, ent.name);
      let isDir = ent.isDirectory();
      let isFile = ent.isFile();
      if (!isDir && !isFile && ent.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {}
      }
      if (isDir) {
        if (depth < maxDepth) listMarkdownFilesShallow(full, maxDepth, out, depth + 1);
      } else if (isFile && /\.(md|mdc|txt)$/i.test(ent.name)) {
        out.push(full);
      }
    }
  } catch {}
  return out;
}

function toClaudeProjectSlug(dirPath) {
  return path.resolve(String(dirPath || '')).replace(/[^a-zA-Z0-9]/g, '-');
}

function findClaudeProjectMemoryDirs(workCwd) {
  const dirs = [];
  if (!workCwd) return dirs;
  const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
  try {
    if (!fs.existsSync(projectsRoot)) return dirs;
    const entries = fs
      .readdirSync(projectsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink());
    const byLower = new Map(entries.map((d) => [d.name.toLowerCase(), d.name]));
    let cur = path.resolve(String(workCwd));
    const seen = new Set();
    for (let up = 0; up < 4; up += 1) {
      const slug = toClaudeProjectSlug(cur).toLowerCase();
      const matchedName = byLower.get(slug);
      if (matchedName && !seen.has(matchedName)) {
        seen.add(matchedName);
        const memDir = path.join(projectsRoot, matchedName, 'memory');
        if (fs.existsSync(memDir)) dirs.push(memDir);
      }
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
  } catch {}
  return dirs;
}

function resolveMemoryDirs(workCwd, explicitMemoryDir) {
  const primaryWriteDir = resolveSafePath(explicitMemoryDir || DEFAULT_MEMORY_DIR, workCwd || DEFAULT_CWD);
  const candidates = [primaryWriteDir];
  if (workCwd) {
    candidates.push(path.join(workCwd, '.gemini', 'memory'));
    candidates.push(path.join(workCwd, '.claude', 'memory'));
  }
  candidates.push(...findClaudeProjectMemoryDirs(workCwd));

  const readDirs = [];
  const seen = new Set();
  for (const d of candidates) {
    if (!d) continue;
    const resolved = path.resolve(d);
    const key = IS_WIN ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    readDirs.push(resolved);
  }
  return { primaryWriteDir, readDirs };
}

function matchesQuery(text, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = String(text || '').toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((tok) => hay.includes(tok));
}

function listRuleEntries(workCwd, opts = {}) {
  const globalRulesDir = opts.rulesDir ? resolveSafePath(opts.rulesDir, workCwd) : DEFAULT_RULES_DIR;
  const searchDirs = [];
  const seenDir = new Set();
  const addDir = (label, dirPath) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    const key = IS_WIN ? resolved.toLowerCase() : resolved;
    if (seenDir.has(key)) return;
    seenDir.add(key);
    if (fs.existsSync(resolved)) searchDirs.push({ label, dir: resolved });
  };

  if (workCwd) {
    addDir('workspace/.cursor/rules', path.join(workCwd, '.cursor', 'rules'));
    addDir('workspace/.claude/rules', path.join(workCwd, '.claude', 'rules'));
    addDir('workspace/.gemini/rules', path.join(workCwd, '.gemini', 'rules'));
  }
  addDir('global rulesDir', globalRulesDir);

  const items = [];
  const seenFile = new Set();

  if (workCwd) {
    for (const rootDoc of ['CLAUDE.md', 'AGENTS.md', '.cursorrules']) {
      const p = path.join(workCwd, rootDoc);
      if (fs.existsSync(p)) {
        const key = IS_WIN ? p.toLowerCase() : p;
        seenFile.add(key);
        const meta = extractMarkdownFrontmatterMeta(p, rootDoc);
        items.push({
          scope: 'workspace',
          path: toContextPath(p, workCwd),
          absPath: p,
          title: meta.title || rootDoc,
          description: meta.description,
          alwaysApply: true,
        });
      }
    }
  }

  for (const { label, dir } of searchDirs) {
    const files = listMarkdownFilesShallow(dir, 2);
    // global rulesDir / .gemini/rules / .claude/rules 下的纯 .md 规则默认均为常驻生效，除非显式声明 alwaysApply: false 或按 globs 限定
    const defaultAlwaysApply = label !== 'workspace/.cursor/rules';
    for (const f of files) {
      const key = IS_WIN ? f.toLowerCase() : f;
      if (seenFile.has(key)) continue;
      seenFile.add(key);
      const meta = extractMarkdownFrontmatterMeta(f, path.basename(f));
      const tip = !meta.description ? extractRuleQuickTip(f) : '';
      const effectiveAlwaysApply = meta.hasAlwaysApplyField
        ? meta.alwaysApply
        : defaultAlwaysApply && !meta.hasGlobs;
      items.push({
        scope: label,
        path: toContextPath(f, workCwd),
        absPath: f,
        title: neutralizeRuleDocForWeb(meta.title || path.basename(f)),
        description: neutralizeRuleDocForWeb(meta.description || tip),
        alwaysApply: effectiveAlwaysApply,
      });
    }
  }

  return { globalRulesDir, items };
}

function collectRulesSummary(workCwd, opts = {}, query = '') {
  const { globalRulesDir, items } = listRuleEntries(workCwd, opts);
  const filtered = rankContextEntriesByQuery(
    items.filter((it) => matchesQuery(`${it.path} ${it.title} ${it.description}`, query)),
    query
  );
  if (!filtered.length) {
    return [
      '### 规则索引 (rules)',
      query
        ? `未找到匹配 "${query}" 的规则文件（共扫描 ${items.length} 份规则；全局规则目录: \`${toDisplayPath(globalRulesDir)}\`）。`
        : `当前未发现规则文件（全局规则目录: \`${toDisplayPath(globalRulesDir)}\`）。`,
    ].join('\n');
  }

  const lines = [
    `### 规则索引 (rules · 共 ${filtered.length}${query ? ` / ${items.length}` : ''} 条；仅按当前任务需要读取最相关的 1~2 份即可，不必一次读取全部文档)`,
  ];
  for (const it of filtered.slice(0, 60)) {
    const tag = it.alwaysApply ? '[常驻] ' : '';
    const desc = it.description && it.description !== it.title ? `${it.title}：${it.description}` : it.description || it.title;
    lines.push(`- ${tag}\`${it.path}\`${desc ? ` — ${desc}` : ''}`);
  }
  if (filtered.length > 60) {
    lines.push(`...(其余 ${filtered.length - 60} 条已省略，可传 query 关键词筛选)`);
  }
  return lines.join('\n');
}

function listMemoryEntries(workCwd, opts = {}) {
  const { primaryWriteDir, readDirs } = resolveMemoryDirs(workCwd, opts.memoryDir);
  const entries = [];
  const indexFiles = [];
  for (const dir of readDirs) {
    if (!fs.existsSync(dir)) continue;
    const isPrimary = path.resolve(dir).toLowerCase() === path.resolve(primaryWriteDir).toLowerCase();
    const files = listMarkdownFilesShallow(dir, 2);
    if (!files.length) continue;
    const indexFile = files.find((f) => path.basename(f).toLowerCase() === 'memory.md');
    if (indexFile) indexFiles.push(indexFile);
    for (const f of files) {
      const rel = toContextPath(f, workCwd);
      const meta = extractMarkdownFrontmatterMeta(f, path.basename(f));
      entries.push({
        path: rel,
        absPath: f,
        title: meta.title || path.basename(f),
        description: meta.description || meta.title || '',
        isPrimary,
        isIndex: path.basename(f).toLowerCase() === 'memory.md',
      });
    }
  }
  return { primaryWriteDir, entries, indexFiles };
}

function collectMemorySummary(workCwd, opts = {}, query = '') {
  const { primaryWriteDir, entries, indexFiles } = listMemoryEntries(workCwd, opts);
  const lines = [
    '### 记忆索引 (memory)',
    `- 独立写入目录（新增/更新长期记忆请使用 write_file/edit_file 写入此处）: \`${toDisplayPath(primaryWriteDir)}\``,
  ];

  const totalFiles = entries.length;
  const matched = rankContextEntriesByQuery(
    entries.filter((e) => matchesQuery(`${e.path} ${e.title} ${e.description}`, query)),
    query
  );

  if (!query) {
    for (const indexFile of indexFiles) {
      try {
        const raw = normalizeHomePathsInText(fs.readFileSync(indexFile, 'utf8').trim());
        if (raw) {
          const preview = raw.length > 1400 ? raw.slice(0, 1400) + '\n...(索引已截断，完整内容请 read_file 读取)' : raw;
          lines.push(`\n#### 索引摘要 \`${toContextPath(indexFile, workCwd)}\`\n${preview}`);
        }
      } catch {}
    }
  }

  if (matched.length) {
    const cap = query ? 40 : 35;
    lines.push(`\n#### 可读取的记忆文件 (${matched.length}${query ? ` / ${totalFiles}` : ''})`);
    for (const e of matched.slice(0, cap)) {
      const tag = e.isPrimary ? '主写' : '兼容只读';
      lines.push(`- [${tag}] \`${e.path}\`${e.description ? ` — ${e.description}` : ''}`);
    }
    if (matched.length > cap) {
      lines.push(`...(其余 ${matched.length - cap} 条已省略，建议传 query 关键词精准筛选)`);
    }
  } else {
    lines.push(
      query
        ? `未找到匹配 "${query}" 的记忆文件（共 ${totalFiles} 个文件）。`
        : '当前尚无记忆文件；需要持久化记录时可直接用 write_file 写入上述独立写入目录。'
    );
  }
  return lines.join('\n');
}

function readNormalizedHarnessDoc(absPath, maxChars = 2400, { neutralizeRule = false, stripFrontmatter = false } = {}) {
  if (!absPath || !fs.existsSync(absPath)) return '';
  try {
    let raw = fs.readFileSync(absPath, 'utf8');
    if (stripFrontmatter) {
      raw = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    }
    if (neutralizeRule) {
      raw = neutralizeRuleDocForWeb(raw);
    }
    raw = normalizeHomePathsInText(raw).trim();
    if (raw.length > maxChars) {
      return raw.slice(0, maxChars).trimEnd() + `\n...(已截断，完整全文可用 read_file 读取 \`${toDisplayPath(absPath)}\`)`;
    }
    return raw;
  } catch {
    return '';
  }
}

function listSkillEntries(workCwd, opts = {}) {
  const dirs = getSkillSearchDirs(workCwd, opts.skillDirs);
  const items = [];
  const seen = new Set();
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if ((!d.isDirectory() && !d.isSymbolicLink()) || seen.has(d.name)) continue;
        const skillDir = path.join(dir, d.name);
        const skillFile = path.join(skillDir, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;
        seen.add(d.name);
        const meta = extractMarkdownFrontmatterMeta(skillFile, d.name);
        const desc = meta.description || meta.title || '';
        items.push({
          name: d.name,
          dirPath: toDisplayPath(skillDir),
          absDirPath: skillDir,
          path: toDisplayPath(skillFile),
          absPath: skillFile,
          title: meta.title || d.name,
          description: desc,
          summary: desc,
        });
      }
    } catch {}
  }
  return { dirs, items };
}

function collectSkillsSummary(workCwd, opts = {}, query = '', { compact = false, includeContent = false } = {}) {
  const { dirs, items } = listSkillEntries(workCwd, opts);
  const filtered = rankContextEntriesByQuery(
    items.filter((it) => matchesQuery(`${it.name} ${it.summary}`, query)),
    query
  );
  if (!filtered.length) {
    return [
      '### 技能索引 (skills)',
      query
        ? `未找到匹配 "${query}" 的技能（共发现 ${items.length} 个技能）。`
        : `未发现已安装技能（搜索目录: ${dirs.map((d) => `\`${toDisplayPath(d)}\``).join(', ')}）。`,
    ].join('\n');
  }

  const lines = [
    `### 技能索引 (skills · 共 ${filtered.length}${query ? ` / ${items.length}` : ''} 个，命中场景时用 read_file 或 get_context(kind="skills", query="<name>", includeContent=true) 读取 SKILL.md)`,
  ];
  const maxDescLen = compact ? 52 : 120;
  for (const it of filtered.slice(0, 60)) {
    const cleanSum = String(it.summary || '').replace(/\s+/g, ' ').trim();
    const shortSum = cleanSum.length > maxDescLen ? cleanSum.slice(0, maxDescLen) + '…' : cleanSum;
    lines.push(
      compact
        ? `- \`${it.name}\`${shortSum ? ` — ${shortSum}` : ''}`
        : `- \`${it.name}\` (\`${it.path}\`)${shortSum ? ` — ${shortSum}` : ''}`
    );
  }
  if (filtered.length > 60) {
    lines.push(`...(其余 ${filtered.length - 60} 个技能已省略，可传 query 关键词筛选)`);
  }

  if (includeContent && (query || filtered.length <= 3)) {
    let remaining = 13500;
    for (const it of filtered.slice(0, 3)) {
      if (remaining < 600) break;
      const body = readNormalizedHarnessDoc(it.absPath, Math.min(5500, remaining), { stripFrontmatter: true });
      if (!body) continue;
      let scriptsNote = '';
      try {
        const scriptsDir = path.join(it.absDirPath, 'scripts');
        if (fs.existsSync(scriptsDir)) {
          const sFiles = fs.readdirSync(scriptsDir).slice(0, 15);
          if (sFiles.length) scriptsNote = `\n> 脚本目录: \`${toDisplayPath(scriptsDir)}\` (${sFiles.join(', ')})`;
        }
      } catch {}
      lines.push(`\n#### 技能正文: \`${it.name}\` (\`${it.path}\`)${scriptsNote}\n${body}`);
      remaining -= body.length;
    }
  } else if (includeContent && !query && filtered.length > 3) {
    lines.push('\n> 提示：已安装技能较多，请传 `query="<skill-name>"` + `includeContent=true` 精准加载单个技能正文。');
  }
  return lines.join('\n');
}

function collectIndexSummary(workCwd, query = '') {
  const mcps = getEnabledMcpNames();
  const md = loadLocalToolIndexMarkdown(workCwd);
  const lines = ['### 工具与项目索引 (index)'];
  if (mcps.length) {
    lines.push(`- 已启用 MCP 服务 (${mcps.length}): ${mcps.join(', ')}（可用 \`mcp_list\` 查工具列表，\`mcp_call\` 调用）`);
  } else {
    lines.push('- 已启用 MCP 服务: 无');
  }

  if (md) {
    if (query) {
      const matchedLines = md.split(/\r?\n/).filter((line) => matchesQuery(line, query));
      if (matchedLines.length) {
        lines.push(`\n#### LOCAL_TOOL_INDEX.md 匹配行 ("${query}")\n${matchedLines.slice(0, 80).join('\n')}`);
      } else {
        lines.push(`\n- LOCAL_TOOL_INDEX.md 中未匹配 "${query}"（完整路径: \`${toDisplayPath(LOCAL_TOOL_INDEX_FILE)}\`）`);
      }
    } else {
      const capped = md.length > 8000 ? md.slice(0, 8000) + '\n...(已截断，完整内容请 read_file 读取)' : md;
      lines.push(`\n#### 本地工具索引 (\`${toDisplayPath(LOCAL_TOOL_INDEX_FILE)}\`)\n${capped}`);
    }
  } else {
    lines.push(`- 未配置自定义 LOCAL_TOOL_INDEX.md（可选路径: \`${toDisplayPath(LOCAL_TOOL_INDEX_FILE)}\`）`);
  }
  return lines.join('\n');
}

function formatSessionBindingLine(sessionId, sessionBinding = null) {
  const sid = sessionBinding?.sessionId || sessionId || '';
  const shortSid = sessionBinding?.shortSid || (sid && !sid.startsWith('mcp_') ? shortSidOf(sid) : '');
  const matchedBy = sessionBinding?.matchedBy || (sid ? 'local' : 'unbound');
  const webChatUrl = sessionBinding?.webChatUrl || (sid ? sessionRegistry.get(sid)?.webChatUrl || '' : '');
  const boundTag = sessionBinding ? (sessionBinding.bound ? '已绑定 IDE 会话' : '独立 MCP 会话') : sid ? '已绑定' : '未绑定';
  const parts = [`状态=${boundTag}`];
  if (shortSid) parts.push(`sid=${shortSid}`);
  if (sid) parts.push(`sessionId=${sid}`);
  parts.push(`match=${matchedBy}`);
  if (webChatUrl) parts.push(`webChatUrl=${webChatUrl}`);
  return `- 会话绑定: ${parts.join(' | ')}`;
}

function collectTaskStateSummary(sessionId, uiMode, sessionBinding = null) {
  const mode = normalizeUiMode(uiMode);
  const st = sessionId ? loadTaskState(sessionId, mode) : null;
  const bindingLine = formatSessionBindingLine(sessionId, sessionBinding);
  if (!st) {
    return `### 任务状态 (task)\n${bindingLine}\n当前会话尚未建立本地任务状态（可调用 \`update_plan\` 记录目标、步骤与关键发现）。`;
  }
  const snap = getContextBudgetSnapshot(st);
  const handoff = formatTaskStateForHandoff(st);
  return [
    '### 任务状态 (task)',
    bindingLine,
    `- 当前模式: \`${st.mode || mode}\` | 上下文预算: ${snap.pct}% (turns=${snap.turnCount}, steps=${snap.stepCount}/${snap.stepThreshold}, chars=${snap.approxChars}/${snap.charThreshold}, rollovers=${snap.rolloverCount})`,
    handoff || '- 尚无已记录的目标、计划或已改文件（复杂任务可用 `update_plan` 维护进度）。',
  ].join('\n');
}

function collectRulesWithContent(workCwd, opts = {}, query = '', maxTotalChars = 13500) {
  const baseIndex = collectRulesSummary(workCwd, opts, query);
  const { items } = listRuleEntries(workCwd, opts);
  const targets = query
    ? rankContextEntriesByQuery(
        items.filter((it) => matchesQuery(`${it.path} ${it.title} ${it.description}`, query)),
        query
      ).slice(0, 6)
    : selectAlwaysApplyRules(items, { maxItems: 10 });

  if (!targets.length) return baseIndex;
  const parts = [baseIndex, '\n### 规则正文（已自动脱敏与限长）'];
  let remaining = maxTotalChars;
  const perCap = Math.max(1200, Math.floor(maxTotalChars / Math.min(targets.length, 6)));
  for (const it of targets) {
    if (remaining < 450) break;
    const body = readNormalizedHarnessDoc(it.absPath, Math.min(perCap, remaining), { neutralizeRule: true });
    if (!body) continue;
    parts.push(`\n#### \`${it.path}\` (${it.title})\n${body}`);
    remaining -= body.length;
  }
  return parts.join('\n');
}

function collectMemoryWithContent(workCwd, opts = {}, query = '', maxTotalChars = 11000) {
  const baseIndex = collectMemorySummary(workCwd, opts, query);
  const { entries } = listMemoryEntries(workCwd, opts);
  const targets = query
    ? rankContextEntriesByQuery(
        entries.filter((e) => matchesQuery(`${e.path} ${e.title} ${e.description}`, query)),
        query
      ).slice(0, 5)
    : entries.filter((e) => e.isIndex).slice(0, 2);
  if (!targets.length) return baseIndex;
  const parts = [baseIndex, '\n### 记忆正文'];
  let remaining = maxTotalChars;
  for (const e of targets) {
    if (remaining < 450) break;
    const body = readNormalizedHarnessDoc(e.absPath, Math.min(3500, remaining));
    if (!body) continue;
    parts.push(`\n#### \`${e.path}\`\n${body}`);
    remaining -= body.length;
  }
  return parts.join('\n');
}

function buildHarnessBootstrapOutput(workCwd, opts = {}, { prompt = '', query = '', includeContent = true, uiMode = 'accept-edits', sessionId = '', sessionBinding = null } = {}) {
  const mode = normalizeUiMode(uiMode);
  const policy = getModePolicy(mode);
  const { items: rulesItems } = listRuleEntries(workCwd, opts);
  const { items: skillsItems } = listSkillEntries(workCwd, opts);
  const { primaryWriteDir, entries: memoryItems, indexFiles } = listMemoryEntries(workCwd, opts);
  const routePrompt = String(prompt || query || '').trim();
  const matched = matchContextEntries({
    rawPrompt: routePrompt,
    rulesItems,
    skillsItems,
    memoryItems,
    maxRules: 3,
    maxSkills: 3,
    maxMemory: 3,
    maxTotal: 6,
  });

  const sections = [];
  sections.push([
    '### 1. 工作区与 Harness 模式策略',
    `- 工作区: \`${toDisplayPath(workCwd)}\` | 平台: ${process.platform} | Shell: ${IS_WIN ? 'PowerShell 5.1 (用 `;` 代替 `&&`)' : 'bash'}`,
    formatSessionBindingLine(sessionId, sessionBinding),
    `- 模式: **${policy.label}** (\`${policy.id}\`) — ${policy.protocolRule}`,
  ].join('\n'));

  if (sessionId) {
    const taskSt = loadTaskState(sessionId, mode);
    const handoff = formatTaskStateForHandoff(taskSt);
    if (handoff) {
      sections.push(`### 2. 当前会话任务状态\n${handoff}`);
    }
  }

  // 常驻核心规则（含正文精简内联）
  const alwaysRules = matched.alwaysApplyRules;
  if (alwaysRules.length) {
    const rLines = [`### 常驻核心规则 (共 ${alwaysRules.length} 份 · 去重)`];
    for (const r of alwaysRules) {
      const desc = r.description && r.description !== r.title ? `${r.title}：${r.description}` : r.title;
      rLines.push(`- [常驻] \`${r.path}\`${desc ? ` — ${desc.slice(0, 90)}` : ''}`);
    }
    if (includeContent !== false) {
      let ruleBudget = 9500;
      const perRuleCap = Math.max(950, Math.min(2000, Math.floor(ruleBudget / Math.min(alwaysRules.length, 8))));
      for (const r of alwaysRules) {
        if (ruleBudget < 450) break;
        const body = readNormalizedHarnessDoc(r.absPath, Math.min(perRuleCap, ruleBudget), { neutralizeRule: true });
        if (!body) continue;
        rLines.push(`\n#### 规则摘要: \`${r.path}\`\n${body}`);
        ruleBudget -= body.length;
      }
    }
    sections.push(rLines.join('\n'));
  }

  // 当前提问匹配的技能 / 规则 / 记忆（含匹配技能正文）
  if (matched.merged.length) {
    const mLines = [`### 当前任务精准匹配（规则 / 技能 / 记忆 · 基于 "${routePrompt.slice(0, 60)}"）`];
    for (const { kindLabel, entry } of matched.merged) {
      const label = entry.name ? `${entry.name} (` + `\`${entry.path}\`)` : `\`${entry.path}\``;
      const desc = String(entry.description || entry.summary || entry.title || '').replace(/\s+/g, ' ').trim();
      mLines.push(`- [${kindLabel}] ${label}${desc ? ` — ${desc.slice(0, 90)}` : ''}`);
    }
    if (includeContent === true && matched.topSkills.length) {
      let skillBudget = 5500;
      for (const { entry } of matched.topSkills.slice(0, 2)) {
        if (skillBudget < 500) break;
        const body = readNormalizedHarnessDoc(entry.absPath, Math.min(3200, skillBudget), { stripFrontmatter: true });
        if (!body) continue;
        mLines.push(`\n#### 命中技能正文: \`${entry.name}\` (\`${entry.path}\`)\n${body}`);
        skillBudget -= body.length;
      }
    }
    sections.push(mLines.join('\n'));
  }

  // 全量紧凑技能目录
  sections.push(collectSkillsSummary(workCwd, opts, '', { compact: true, includeContent: false }));

  // 记忆与 MCP 服务摘要
  const memLines = [
    `### 记忆与扩展 MCP 摘要`,
    `- 记忆写入目录: \`${toDisplayPath(primaryWriteDir)}\`（共发现 ${memoryItems.length} 份记忆文件；需查详情可 \`get_context(kind="memory", query="关键词", includeContent=true)\`）`,
    `- 已启用本地扩展 MCP: ${getEnabledMcpNames().join(', ') || '无'}（用 \`mcp_list\` / \`mcp_call\` 调用）`,
  ];
  if (indexFiles.length) {
    const preview = readNormalizedHarnessDoc(indexFiles[0], 900);
    if (preview) memLines.push(`\n#### MEMORY.md 概览 (\`${toContextPath(indexFiles[0], workCwd)}\`)\n${preview}`);
  }
  if (fs.existsSync(LOCAL_TOOL_INDEX_FILE)) {
    memLines.push(`- 项目自定义工具索引: \`${toDisplayPath(LOCAL_TOOL_INDEX_FILE)}\`（按需 \`get_context(kind="index")\`）`);
  }
  sections.push(memLines.join('\n'));

  sections.push(
    '> 以上已是本会话完整的 Harness 上下文（工作区、模式、常驻规则、技能目录、记忆与 MCP）；无需重复调用 `get_context`，如需某规则/技能/记忆的完整全文请直接 `read_file` 或传 `query` + `includeContent=true`。'
  );

  const combined = sections.join('\n\n---\n\n');
  if (combined.length > 21500) {
    return combined.slice(0, 21500) + '\n...(已达单次上下文上限，剩余完整文件请直接 read_file 按需读取)';
  }
  return combined;
}

function buildContextQueryOutput(workCwd, opts = {}, kind = 'all', query = '', extra = {}) {
  const k = String(kind || 'all').trim().toLowerCase();
  const includeContent = extra?.includeContent;
  if (k === 'bootstrap' || k === 'harness' || k === 'init') {
    return buildHarnessBootstrapOutput(workCwd, opts, {
      prompt: extra?.prompt || '',
      query,
      includeContent: includeContent !== false,
      uiMode: extra?.uiMode,
      sessionId: extra?.sessionId,
      sessionBinding: extra?.sessionBinding || null,
    });
  }
  if (k === 'task' || k === 'plan' || k === 'state') {
    return collectTaskStateSummary(extra?.sessionId, extra?.uiMode, extra?.sessionBinding || null);
  }
  if (k === 'rules' || k === 'rule') {
    return includeContent === true ? collectRulesWithContent(workCwd, opts, query) : collectRulesSummary(workCwd, opts, query);
  }
  if (k === 'memory' || k === 'memories' || k === 'mem') {
    return includeContent === true ? collectMemoryWithContent(workCwd, opts, query) : collectMemorySummary(workCwd, opts, query);
  }
  if (k === 'skills' || k === 'skill') {
    return collectSkillsSummary(workCwd, opts, query, { includeContent: includeContent === true });
  }
  if (k === 'index' || k === 'tools' || k === 'mcp') return collectIndexSummary(workCwd, query);

  const sections = [
    collectRulesSummary(workCwd, opts, query),
    collectMemorySummary(workCwd, opts, query),
    collectSkillsSummary(workCwd, opts, query, { compact: !query }),
    collectIndexSummary(workCwd, query),
    '> 以上已是完整工作区上下文索引（无需重复调用 `get_context(all)`）；如需一次性加载常驻规则正文与匹配技能，请调用 `get_context(kind="bootstrap", query="<关键词>")` 或直接 `read_file`。',
  ];
  const combined = sections.join('\n\n---\n\n');
  if (combined.length > 16500) {
    return combined.slice(0, 16500) + '\n...(总览已截断；无需重复调用 all，请直接传 kind="bootstrap" 或 kind="rules"|"skills"|"memory" + query 查询)';
  }
  return combined;
}

function detectMultiModuleResearchHint() {
  return '';
}

function buildSubagentProtocol({ cwd, role, readOnly = true, maxSteps, shortSid = '' }) {
  const workCwd = cwd || state.cwd || DEFAULT_CWD;
  const displayCwd = toDisplayPath(workCwd);
  const shellHint = IS_WIN ? 'PowerShell命令' : 'Shell命令 (bash/zsh)';
  return buildRoleSubagentProtocol({
    displayCwd,
    rawRole: role,
    readOnly,
    maxSteps,
    shortSid,
    shellHint,
  }).protocolText;
}

function shortSidOf(sessionId) {
  const s = String(sessionId || '').trim();
  if (!s) return '';
  if (/^s[0-9a-f]{5}$/.test(s)) return s;
  return 's' + crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 5);
}

function formatAnchoredSid(shortSid) {
  const s = String(shortSid || '').trim();
  if (!s || s.includes('@')) return s;
  try {
    if (typeof mcpRelay !== 'undefined' && mcpRelay && mcpRelay.isOnline()) {
      const hostTag = mcpRelay.getShortHostId?.() || '';
      if (hostTag) return `${s}@${hostTag}`;
    }
  } catch (_) {}
  return s;
}

function buildMcpSessionAnchor(cwd, shortSid, uiMode, opts = {}) {
  const displayCwd = toDisplayPath(cwd || state.cwd || DEFAULT_CWD);
  const mode = normalizeUiMode(uiMode);
  const anchoredSid = formatAnchoredSid(shortSid);
  const taskStateBrief = opts?.taskStateBrief ? String(opts.taskStateBrief).trim() : '';
  const lines = [`[ZeroG Workspace: sid=${anchoredSid} | cwd=${displayCwd} | mode=${mode}]`];
  if (taskStateBrief) lines.push(`前序任务进度:\n${taskStateBrief}`);
  lines.push('---');
  return lines.join('\n');
}

function isCompleteLongAnswerForRescue(rawText) {
  const trimmed = String(rawText || '').trim();
  if (trimmed.length < 400) return false;
  if (isCannedRefusalReply(trimmed) || isTransientErrorReply(trimmed)) return false;
  if ((trimmed.match(/```/g) || []).length % 2 !== 0) return false;
  return true;
}

// ─── 可选：本地 ACP 客户端 (供切回本地 AGY 大模型时使用) ───
let buildAcpSessionMcpServers = () => [];
let ensureGlobalHttpBridgeInstalled = () => {};

function resolveMcpManagerPath() {
  const explicit = process.env.WEB_BRIDGE_MCP_MANAGER || bridgeConfig.mcpManagerPath || '';
  const candidates = [
    explicit ? resolveSafePath(explicit, DIR) : '',
    path.join(DIR, 'mcpManager.js'),
    path.resolve(DIR, '..', 'src', 'mcpManager.js'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || '';
}

try {
  const mcpMgrPath = resolveMcpManagerPath();
  if (mcpMgrPath) {
    const mcpMgr = require(mcpMgrPath);
    if (mcpMgr.buildAcpSessionMcpServers) buildAcpSessionMcpServers = mcpMgr.buildAcpSessionMcpServers;
    if (mcpMgr.ensureGlobalHttpBridgeInstalled) ensureGlobalHttpBridgeInstalled = mcpMgr.ensureGlobalHttpBridgeInstalled;
  }
} catch {}

function resolveAgyExecutable() {
  const explicit = String(process.env.WEB_BRIDGE_AGY_PATH || bridgeConfig.agyExecutable || '').trim();
  if (explicit) return resolveSafePath(explicit, DIR);
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const home = os.homedir();
  if (IS_WIN && process.env.LOCALAPPDATA) {
    dirs.unshift(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'));
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'agy'));
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'antigravity-cli'));
  }
  if (home) {
    dirs.push(path.join(home, '.local', 'bin'));
    dirs.push(path.join(home, '.antigravity', 'bin'));
  }
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, 'agy' + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return 'agy';
}

class LocalAcpBridge {
  constructor() {
    this.proc = null;
    this.initPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.currentTurn = null;
  }

  async ensureStarted() {
    if (this.proc && !this.proc.killed && this.initPromise) return this.initPromise;
    this.initPromise = this._startInternal().catch((err) => {
      this.initPromise = null;
      this.proc = null;
      throw err;
    });
    return this.initPromise;
  }

  async _startInternal() {
    const exe = resolveAgyExecutable();
    try { ensureGlobalHttpBridgeInstalled(); } catch {}
    log(`启动 ACP 进程: ${exe} acp (cwd=${state.cwd})`);

    const proc = spawn(exe, ['acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env },
      cwd: fs.existsSync(state.cwd) ? state.cwd : process.cwd(),
    });
    this.proc = proc;

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    proc.stdout.on('data', (chunk) => {
      buffer += decoder.write(chunk);
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) this._handleLine(line);
      }
    });

    const errDecoder = new StringDecoder('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = errDecoder.write(chunk).trim();
      if (txt) log(`[acp stderr] ${txt}`);
    });

    proc.on('close', (code, sig) => {
      log(`ACP 进程退出: code=${code} sig=${sig}`);
      this.proc = null;
      this.initPromise = null;
      for (const [, p] of this.pending) {
        p.reject(new Error(`ACP exited (${code ?? sig})`));
      }
      this.pending.clear();
    });

    const res = await this._sendRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'gemini-web-bridge', version: '2.0.0' },
    });
    log('ACP initialize 成功');
    return res;
  }

  _handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }

    if (msg.method === 'session/update' && msg.id === undefined) {
      const u = msg.params?.update;
      if (!u || !this.currentTurn || msg.params?.sessionId !== this.currentTurn.sessionId) return;

      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
        this.currentTurn.text += u.content.text;
      } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.text) {
        this.currentTurn.thoughts += u.content.text;
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        const id = u.toolCallId || u.name || 'tool';
        const existing = this.currentTurn.tools.find((t) => t.id === id);
        const title = u.title || u.name || 'tool';
        const status = u.status || 'in_progress';
        if (existing) {
          existing.title = title;
          existing.status = status;
        } else {
          this.currentTurn.tools.push({ id, name: u.name || title, title, status });
        }
      }
      return;
    }

    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        const options = msg.params?.options || [];
        const allowOpt = options.find((o) => o.kind?.startsWith('allow')) || options[0];
        this._write({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            outcome: allowOpt ? { outcome: 'selected', optionId: allowOpt.optionId } : { outcome: 'cancelled' },
          },
        });
        return;
      }
      this._write({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not supported: ${msg.method}` },
      });
      return;
    }

    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  _write(obj) {
    if (!this.proc || !this.proc.stdin || this.proc.killed) {
      throw new Error('ACP server not running');
    }
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  _sendRequest(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this._write({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  async ensureSession(cwd, forceNew = false) {
    await this.ensureStarted();
    const targetCwd = cwd || state.cwd || DEFAULT_CWD;
    let mcpServers = [];
    try { mcpServers = buildAcpSessionMcpServers(targetCwd); } catch {}

    if (!forceNew && state.sessionId) {
      try {
        const res = await this._sendRequest('session/load', {
          sessionId: state.sessionId,
          cwd: targetCwd,
          mcpServers,
        });
        state.sessionId = res.sessionId || state.sessionId;
        state.cwd = targetCwd;
        saveState();
        try { mcpRelay.syncMeta({ cwd: toDisplayPath(targetCwd) }); } catch (_) {}
        await this._sendRequest('session/set_config_option', {
          sessionId: state.sessionId,
          configId: 'mode',
          value: 'accept-edits',
        }).catch(() => {});
        return state.sessionId;
      } catch (_) {}
    }

    const res = await this._sendRequest('session/new', { cwd: targetCwd, mcpServers });
    state.sessionId = res.sessionId;
    state.cwd = targetCwd;
    saveState();
    try { mcpRelay.syncMeta({ cwd: toDisplayPath(targetCwd) }); } catch (_) {}

    await this._sendRequest('session/set_config_option', {
      sessionId: state.sessionId,
      configId: 'mode',
      value: 'accept-edits',
    }).catch(() => {});

    return state.sessionId;
  }

  async ask(promptText, opts = {}) {
    if (this.currentTurn) {
      throw new Error('本地 Agent 正在执行上一条任务，请等待完成或点击停止');
    }
    const sid = await this.ensureSession(opts.cwd, Boolean(opts.newSession));
    this.currentTurn = {
      sessionId: sid,
      startedAt: Date.now(),
      prompt: promptText,
      text: '',
      thoughts: '',
      tools: [],
    };

    try {
      const res = await this._sendRequest('session/prompt', {
        sessionId: sid,
        prompt: [{ type: 'text', text: promptText }],
      });
      const reply = this.currentTurn.text.trim();
      const tools = this.currentTurn.tools;
      return {
        sessionId: sid,
        stopReason: res?.stopReason || 'end_turn',
        reply: reply || '(本地 Agent 已完成操作，无额外文本输出)',
        tools,
      };
    } finally {
      this.currentTurn = null;
    }
  }

  cancelCurrent() {
    if (this.currentTurn && this.proc && !this.proc.killed) {
      try {
        this._write({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: this.currentTurn.sessionId },
        });
      } catch {}
    }
  }
}

const acpBridge = new LocalAcpBridge();

// ─── WebBrain 原生 MCP 状态机与浏览器模型控制 (支持多标签页独立会话游标并发) ───
let lastBrowserHeartbeat = 0;
const webTasks = new Map(); // requestId -> task
const pendingBrowserOps = new Map(); // opId -> { resolve, reject, timer }
let pendingBrowserCommandQueue = [];

function enqueueBrowserOp(commandObj, timeoutMs = 25000) {
  const opId = `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingBrowserOps.delete(opId);
      reject(new Error('等待浏览器扩展响应超时（请确认 Chrome 已打开并已在 chrome://extensions 刷新扩展）'));
    }, timeoutMs);
    pendingBrowserOps.set(opId, { resolve, reject, timer });
    pendingBrowserCommandQueue.push({ ...commandObj, opId });
  });
}

function stripInjectedUserPrefixes(rawUserText) {
  let s = String(rawUserText || '').replace(/\r\n/g, '\n').trim();
  let hadProtocol = false;
  if (/### 工作区资料协作说明|### 本地协作约定|### 本地开发工作区工具说明|\[System Tool Protocol\]|\[ZeroG Workspace:|json:local-tool/.test(s)) {
    hadProtocol = true;
  }
  // 依次剥离桥接器注入的系统协议头、MCP 会话锚点、历史同步头、自动技能头、回合提示与自动附带文件内容块（兼容 DOM 换行折为空格的情况）
  let prev;
  do {
    prev = s;
    s = s
      .replace(/^(?:### 工作区资料协作说明|### 本地协作约定|### 本地开发工作区工具说明|\[System Tool Protocol\]|\[ZeroG Workspace:)[\s\S]*?(?:\n---\s*\n+|\s+---\s+)/i, '')
      .replace(/^【历史与跨通道对话上下文同步】[\s\S]*?(?:\n---\s*\n+|\s+---\s+)/i, '')
      .replace(/^【已自动加载本地技能[\s\S]*?(?:\n---\s*\n+|\s+---\s+)/i, '')
      .replace(/^(?:\[本地工具已就绪[^\]]*\]|（本地工作区工具已就绪[^）]*）)\s*/i, '')
      .trim();
  } while (s !== prev);

  // 剥离自动注入的 📎 附加文件 / 焦点文件块，保留用户真正输入的正文
  while (/^📎\s*(?:附加文件|当前编辑器焦点文件)/.test(s)) {
    const fenced = s.match(/^📎[^\n]*\n```[\s\S]*?```\s*\n+/);
    if (fenced) {
      s = s.slice(fenced[0].length).trim();
      continue;
    }
    const singleLine = s.match(/^📎[^\n]*(?:\n+|\s{2,})/);
    if (singleLine) {
      s = s.slice(singleLine[0].length).trim();
      continue;
    }
    break;
  }
  return { cleanText: s, hadProtocol };
}

function stripRawLocalToolBlocks(mdText) {
  const s = String(mdText || '').replace(/\r\n/g, '\n');
  return s
    .replace(/```([^\n`]*)\n([\s\S]*?)```/g, (full, info, body) => {
      const lang = String(info || '').trim().toLowerCase();
      if (lang.includes('local-tool') || lang.includes('local-agent')) return '';
      const trimmed = String(body || '').trim();
      if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
        const parsed = tryParseJsonLenient(trimmed);
        const arr = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        if (arr.length > 0 && arr.every((x) => x && VALID_LOCAL_TOOLS.includes(x.tool || x.name))) {
          return '';
        }
      }
      return full;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizePulledWebConversation(rawConv) {
  const rawTurns = Array.isArray(rawConv?.turns) ? rawConv.turns : [];
  let hasSystemProtocol = false;
  const turns = [];

  for (const rt of rawTurns) {
    const rawU = String(rt?.userText || '').trim();
    const rawA = String(rt?.assistantText || '').trim();
    const rawT = String(rt?.thoughts || '').trim();

    // 1. 忽略一键预热同步的元消息轮次
    if (/^【一键上下文同步】/.test(rawU) || /【一键上下文同步】上面是本对话此前在本地/.test(rawU)) {
      if (/### 工作区资料协作说明|### 本地协作约定|### 本地开发工作区工具说明|\[System Tool Protocol\]/.test(rawU)) hasSystemProtocol = true;
      continue;
    }

    // 2. ReAct 本地工具回填步 / 自动重试步：合并到上一轮助手回复，不生成假的用户气泡
    const isReActContinuation =
      /^\[Local Tool Results/i.test(rawU) ||
      /^###\s*(?:补充的工作区资料|本地工具执行结果|本机执行结果)/.test(rawU) ||
      /^(?:补充的工作区资料|本地工具执行结果|本机执行结果)/.test(rawU) ||
      /^提示：本地\s*`?json:local-tool`?/.test(rawU) ||
      /^当前已是新回合，请继续/.test(rawU) ||
      /^刚才上一批工具输出中的部分脚本/.test(rawU) ||
      /^刚才的回复在生成中途中断了/.test(rawU) ||
      /^刚才网页端返回了临时系统错误/.test(rawU) ||
      /^这是刚才软件开发代码分析步骤中/.test(rawU) ||
      /^这是一个正常的(?:本地软件工程|软件开发|文本技术问答)/.test(rawU) ||
      /^上述工具输出(?:的完整内容)?较长/.test(rawU) ||
      /^请先不要再输出\s*`?json:local-tool`?/.test(rawU) ||
      /^请作为(?:编程助手|软件工程技术助手)/.test(rawU);

    if (isReActContinuation) {
      const cleanedStepA = stripRawLocalToolBlocks(rawA);
      if (turns.length > 0) {
        const last = turns[turns.length - 1];
        if (rawT) last.thoughts = [last.thoughts, rawT].filter(Boolean).join('\n\n');
        if (cleanedStepA) {
          const lastIsBad = isTransientErrorReply(last.assistantText) || isCannedRefusalReply(last.assistantText);
          const curIsBad = isTransientErrorReply(cleanedStepA) || isCannedRefusalReply(cleanedStepA);
          if (lastIsBad && !curIsBad) {
            last.assistantText = cleanedStepA;
          } else if (!curIsBad || !last.assistantText) {
            last.assistantText = [last.assistantText, cleanedStepA].filter(Boolean).join('\n\n');
          }
        }
      }
      continue;
    }

    const { cleanText, hadProtocol } = stripInjectedUserPrefixes(rawU);
    if (hadProtocol) hasSystemProtocol = true;
    const cleanedA = stripRawLocalToolBlocks(rawA);
    const hadToolOnlyAssistant = Boolean(rawA && !cleanedA);
    if (!cleanText && !cleanedA && !rawT) continue;

    turns.push({
      userText: cleanText || rawU,
      thoughts: rawT,
      // 若首步助手输出仅为 json:local-tool 调用块，置空等待后续 ReAct 回填步合入真正回复，绝不把原始 JSON 写回正文
      assistantText: hadToolOnlyAssistant ? '' : (cleanedA || rawA),
    });
  }

  const webChatUrl = String(rawConv?.webChatUrl || '').trim();
  const chatId = webChatUrl.match(/\/app\/([a-zA-Z0-9_-]{8,})/)?.[1] || String(rawConv?.chatId || '');
  const cleanTitle = String(rawConv?.title || '')
    .replace(/^\s*Google\s+Gemini\s*[-–—·|]\s*/i, '')
    .replace(/\s*[-–—·|]\s*Google\s+Gemini\s*$/i, '')
    .replace(/^Gemini\s*$/i, '')
    .trim();

  return {
    webChatUrl: chatId ? `https://gemini.google.com/app/${chatId}` : webChatUrl,
    chatId,
    title: cleanTitle || (turns[0]?.userText ? turns[0].userText.replace(/\s+/g, ' ').slice(0, 56) : 'Web Conversation'),
    modelLabel: String(rawConv?.modelLabel || '').trim(),
    hasSystemProtocol,
    turns,
  };
}
const BOGUS_WEB_MODEL_HEADER_RE =
  /^(?:Gemini(?:\s*(?:Carbon|Neon|Argon|Hydrogen|Pro|Flash(?:-Lite)?|Ultra))?|对话|聊天|任务|任务模式|Chat|Tasks?)$/i;

function normalizeDiscoveredWebModels(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const label = String(typeof item === 'string' ? item : item?.label || item?.name || item?.id || '').trim();
    if (!label) continue;
    const id = String(typeof item === 'object' && item?.id ? item.id : label).trim();
    const description = typeof item === 'object' && item?.description ? String(item.description).trim() : '';
    if (!description && BOGUS_WEB_MODEL_HEADER_RE.test(label)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id,
      label,
      ...(description ? { description } : {}),
    });
  }
  return out;
}

let lastAutoModelSyncAt = 0;
let webModelState = {
  currentLabel: '', // 例如 "Argon 高"
  availableOptions: normalizeDiscoveredWebModels(state.webAvailableModels), // 网页端抓取到的模型/档位菜单项列表
  updatedAt: Number(state.webModelsUpdatedAt || 0),
  desiredModel: state.webModel || '',
  desiredEffort: state.webEffort || 'high',
};

function isBrowserOnline() {
  return Date.now() - lastBrowserHeartbeat < 8000;
}

function pruneOldWebTasks() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, t] of webTasks) {
    if (
      (t.status === 'completed' || t.status === 'error' || t.status === 'cancelled') &&
      t.updatedAt < cutoff
    ) {
      webTasks.delete(id);
    }
  }
}

function upsertWebTaskTool(task, toolInfo) {
  if (!task) return;
  const idx = task.tools.findIndex((t) => t.id === toolInfo.id);
  if (idx >= 0) {
    task.tools[idx] = { ...task.tools[idx], ...toolInfo };
  } else {
    task.tools.push(toolInfo);
  }
}

const CANNED_REFUSAL_RE =
  /^(?:[•·\-\s]*)(?:请?恕我爱莫能助|由于(?:我的)?(?:程序代码|程序逻辑|程序设计|系统|技术|功能|能力)?的?(?:局限|限制)[\s\S]{0,60}|我(?:只会|只能|仅能)(?:生成|处理|回复)文本|我(?:只是|仅是)(?:一个|一名)?(?:基于文本的\s*|文本\s*|大型?\s*)?(?:AI|人工智能|语言模型)|(?:身为|作为|我是)(?:一个|一名)?(?:基于文本的\s*|文本\s*|大型?\s*)?(?:AI|人工智能|语言模型)[\s\S]{0,80}?(?:无法|不能|没(?:有)?办法|没法子?|办不到|做不到|帮不了|帮不上|帮上忙|爱莫能助|无能为力|无权|不支持|尚未支持|超出|理解不了|不具备|能力有限|还?在学习|没有学会|还没学会)|(?:很?抱歉|对不起|不好意思)[，,、\s]*(?:我)?(?:目前|暂时|实在)?(?:无法|不能|没(?:有)?办法|没法子?|办不到|做不到|无能为力)(?:提供|协助|帮助|处理|回答|满足|理解|帮上忙|办到|做到)?|我(?:目前|暂时)?(?:无法|不能|没(?:有)?办法|没法子?|办不到|做不到)(?:提供这方面的帮助|提供帮助|协助(?:您|你)?|帮(?:助)?(?:您|你)|满足(?:您|你)|回答这个问题|理解这个问题|帮上忙|帮到你|办到|做到|处理(?:您|你)的(?:这个)?请求)|(?:(?:你|您)提出的问题|这个问题|(?:你|您)的请求|该问题|这)?超出了我的(?:程序逻辑|设计用途|能力|处理|知识|服务|使用)?(?:范畴|范围|用途)|我(?:目前)?(?:还|仍)(?:在学习如何|没有学会|还没学会|不具备|无法)(?:回答|处理|理解|协助)|Sorry,?\s+I\s+(?:can'?t|cannot|am\s+unable\s+to|am\s+not\s+able\s+to)\s+(?:help|assist)|I'?m\s+(?:just|only)\s+an?\s+(?:text-based\s+)?(?:AI|language\s+model)|(?:I'?m|As)\s+an?\s+(?:text-based\s+)?(?:AI|language\s+model)\b[\s\S]{0,100}?(?:can'?t|cannot|unable|not\s+able|don'?t\s+have\s+the\s+ability|outside|beyond|capacity|help|assist|programmed)|I\s+(?:only|can\s+only)\s+(?:generate|process|work\s+with)\s+text|I\s+(?:can'?t|cannot|am\s+unable\s+to|am\s+not\s+(?:able|programmed)\s+to)\s+(?:help|assist)(?:\s+you)?\s+with\s+(?:that|this)|(?:That|This|Your\s+(?:request|question))\s+is\s+(?:outside|beyond)\s+(?:of\s+)?my\s+(?:capabilities|abilities|programming|scope|design)|I'?m\s+still\s+learning\s+how\s+to\s+answer\s+this\s+question)[\s\S]{0,140}$/i;
const TRANSIENT_ERROR_REPLY_RE =
  /^(?:[•·\-\s]*)(?:I\s+encountered\s+an\s+error(?:\s+doing\s+what\s+you\s+asked)?[\s.,!?:;]*(?:Could\s+you\s+try\s+again\??|Please\s+try\s+again\.?)?|Something\s+went\s+wrong[\s.,!?:;]*(?:Please\s+try\s+again\.?|Could\s+you\s+try\s+again\??)?|Sorry,?\s+(?:I\s+)?(?:encountered\s+an\s+error|something\s+went\s+wrong|couldn'?t\s+(?:process|complete)\s+your\s+request)[\s\S]{0,120}|There\s+was\s+an\s+error\s+generating\s+a\s+response[\s\S]{0,120}|An\s+error\s+occurred[\s.,!?:;]*(?:Please\s+try\s+again\.?)?|A\s+network\s+error\s+occurred[\s\S]{0,120}|Unable\s+to\s+(?:process|complete)\s+your\s+request[\s\S]{0,120}|(?:执行|处理)(?:您|你)的请求时(?:遇到错误|出错)[\s\S]{0,80}|(?:抱歉[，,]?\s*)?(?:出了点问题|出错了|生成回复时出错|无法处理(?:您|你)的请求|系统繁忙)[。，,.！!\s]*(?:请(?:稍后)?(?:再试|重试)[。！!]?)?)$/i;
function isCannedRefusalReply(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 240) return false;
  if (/```|local-tool|"tool"\s*:/.test(trimmed)) return false;
  if (trimmed.split(/\r?\n/).filter(Boolean).length > 3) return false;
  return CANNED_REFUSAL_RE.test(trimmed);
}

function isTransientErrorReply(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (/```|local-tool|"tool"\s*:/.test(trimmed)) return false;
  return TRANSIENT_ERROR_REPLY_RE.test(trimmed);
}

const MAX_CONCURRENT_SUBAGENTS = Math.max(1, Math.min(4, Number(process.env.WEB_SUBAGENT_CONCURRENCY || 2)));
const REFUSAL_RETRY_BASE_MS = Math.max(0, Number(process.env.WEB_REFUSAL_RETRY_BASE_MS ?? 2500));

function buildRolloverHandoffPrompt(task, opts = {}) {
  const shortSid = task.shortSid || shortSidOf(task.sessionId || task.requestId);
  let taskStateBrief = typeof opts.taskStateBrief === 'string' ? opts.taskStateBrief.trim() : '';
  if (!taskStateBrief && task.sessionId && !task.isSubagent) {
    try {
      taskStateBrief = formatTaskStateForHandoff(loadTaskState(task.sessionId, task.uiMode));
    } catch (_) {}
  }
  const anchor = buildMcpSessionAnchor(task.cwd, shortSid, task.uiMode, { taskStateBrief });
  const rawQuestion = normalizeHomePathsInText(
    stripInjectedUserPrefixes(task.rawUserPrompt || '').cleanText || task.rawUserPrompt || ''
  )
    .trim()
    .slice(0, 1400);

  // 去重整理已执行工具记录，避免新窗口重复读相同文件
  const toolLines = [];
  const seenTools = new Set();
  for (const t of Array.isArray(task.tools) ? task.tools : []) {
    if (!t || !t.name) continue;
    const item = `${t.name}: ${normalizeHomePathsInText(String(t.title || '')).slice(0, 80)} (${t.status || 'completed'})`;
    if (seenTools.has(item)) continue;
    seenTools.add(item);
    toolLines.push(`- ${item}`);
    if (toolLines.length >= 28) break;
  }

  const prevAnalysis = normalizeHomePathsInText(stripRawLocalToolBlocks(task.accumulatedPrefixText || ''))
    .trim()
    .slice(-2200);

  const introLine =
    opts.reason === 'proactive'
      ? '原对话窗口已达到上下文预算阈值，已主动保存任务状态并切换到新的干净窗口无损续跑。请基于以下摘要通过原生 MCP 工具继续推进剩余分析或修改，避免重复读取已列出的相同范围。'
      : '刚才的对话窗口因内容较长中断，已切换到新的干净窗口续接。请基于以下摘要通过原生 MCP 工具直接推进剩余分析或修改，避免重复读取已列出的相同范围。';

  const sections = [
    anchor,
    '',
    '### 续接前序任务摘要',
    introLine,
  ];
  if (rawQuestion) {
    sections.push('', '#### 原始需求', rawQuestion);
  }
  if (toolLines.length) {
    sections.push('', `#### 已查阅与操作记录 (${toolLines.length} 项)`, toolLines.join('\n'));
  }
  if (prevAnalysis) {
    sections.push('', '#### 已有阶段性分析', prevAnalysis);
  }
  sections.push(
    '',
    opts.nextStepInstruction ||
      '请承接以上进展继续完成任务：如需补充查证或修改请直接调用原生 MCP 工具；若已有足够信息，请直接给出纯文本最终结论（路径用反引号 `` `path:line` ``）。'
  );
  return sections.join('\n');
}

let activeSubagentSlots = 0;
const subagentWaitQueue = [];

function acquireSubagentSlot(isCancelled) {
  if (isCancelled && isCancelled()) return Promise.resolve(false);
  if (activeSubagentSlots < MAX_CONCURRENT_SUBAGENTS) {
    activeSubagentSlots += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const entry = {
      resolved: false,
      wake(granted) {
        if (this.resolved) return;
        this.resolved = true;
        clearInterval(this.cancelTimer);
        resolve(granted);
      },
      cancelTimer: null,
    };
    entry.cancelTimer = setInterval(() => {
      if (isCancelled && isCancelled()) {
        const idx = subagentWaitQueue.indexOf(entry);
        if (idx >= 0) subagentWaitQueue.splice(idx, 1);
        entry.wake(false);
      }
    }, 250);
    subagentWaitQueue.push(entry);
  });
}

function releaseSubagentSlot() {
  activeSubagentSlots = Math.max(0, activeSubagentSlots - 1);
  while (subagentWaitQueue.length > 0 && activeSubagentSlots < MAX_CONCURRENT_SUBAGENTS) {
    const next = subagentWaitQueue.shift();
    if (!next || next.resolved) continue;
    activeSubagentSlots += 1;
    next.wake(true);
  }
}

function extractModelTokenFromOption(opt) {
  const rawLabel = String(typeof opt === 'string' ? opt : opt?.label || opt?.id || '').trim();
  const rawDesc = typeof opt === 'object' && opt?.description ? String(opt.description).trim() : '';
  const modelRe = /(?:\d+(?:\.\d+)?\s+[A-Za-z]+|flash-lite|flash|hydrogen|carbon|neon|argon|pro|ultra)/i;
  if (modelRe.test(rawLabel)) return rawLabel;
  if (rawDesc) {
    const first = rawDesc.split(/\s*[·•|]\s*/)[0]?.trim() || '';
    if (first && modelRe.test(first)) return first;
  }
  return rawLabel;
}

function pickDefaultSubagentModel(parentModel = '') {
  const opts = Array.isArray(webModelState.availableOptions) ? webModelState.availableOptions : [];
  const tokens = opts.map(extractModelTokenFromOption).filter(Boolean);
  const hydrogen = tokens.find((t) => /\bhydrogen\b/i.test(t));
  if (hydrogen) return hydrogen;
  const flash = tokens.find((t) => /\bflash\b/i.test(t) && !/flash-lite/i.test(t));
  if (flash) return flash;
  if (!tokens.length) return '4 Hydrogen';
  return String(parentModel || '').trim() || tokens[0] || '4 Hydrogen';
}

function cancelWebTaskTree(task) {
  let count = 0;
  if (!task) return count;
  if (task.status === 'queued' || task.status === 'dispatched' || task.status === 'streaming') {
    task.wasDispatchedBeforeCancel = Boolean(task.dispatched);
    task.status = 'cancelled';
    task.updatedAt = Date.now();
    count += 1;
  }
  if (task.childRequestIds && task.childRequestIds.size > 0) {
    for (const childId of [...task.childRequestIds]) {
      const childTask = webTasks.get(childId);
      if (childTask) count += cancelWebTaskTree(childTask);
    }
  }
  return count;
}

function scheduleSubagentTabClose(sessionId, webChatUrl, delayMs = 0) {
  if (!sessionId && !webChatUrl) return;
  const pushClose = () => {
    if (!isBrowserOnline()) return;
    pendingBrowserCommandQueue.push({
      action: 'close_tab',
      sessionId: String(sessionId || ''),
      webChatUrl: String(webChatUrl || ''),
      all: false,
    });
  };
  if (delayMs > 0) {
    setTimeout(pushClose, delayMs);
  } else {
    pushClose();
  }
}

async function runWebSubagentTool(args, workCwd, execContext = {}) {
  const role = String(args.role || args.Role || args.title || args.name || 'Subagent').trim().slice(0, 60) || 'Subagent';
  const taskText = String(args.task || args.prompt || args.Prompt || args.query || '').trim();
  if (!taskText) {
    return {
      ok: false,
      tool: 'web_subagent',
      title: role,
      output: 'web_subagent 缺少 task 参数（请清晰描述子任务目标、目录与期望返回内容）',
    };
  }
  const backendPref = String(args.backend || 'auto').trim().toLowerCase();
  const subCwdForFallback = args.cwd ? resolveSafePath(args.cwd, workCwd) : workCwd;
  const { preset: fallbackPreset } = resolveSubagentRolePreset(role);
  const fallbackSteps = Math.max(1, Math.min(8, Number(args.maxSteps || args.max_steps || fallbackPreset.defaultMaxSteps || 4)));

  if (backendPref === 'hermes' || (backendPref !== 'web' && (!isBrowserOnline() || !mcpRelay.isOnline()))) {
    const fbRes = await runLocalHermesSubagentFallback({
      role,
      taskText,
      workCwd: subCwdForFallback,
      maxSteps: fallbackSteps,
      timeoutMs: execContext.isRemoteMcp ? 68000 : 180000,
    });
    if (fbRes.available || backendPref === 'hermes') {
      return {
        ok: fbRes.ok,
        tool: 'web_subagent',
        title: `${role} (Local Hermes)`,
        args: { role, task: taskText.slice(0, 500), backend: 'hermes' },
        output: fbRes.output,
      };
    }
  }

  if (!isBrowserOnline()) {
    return {
      ok: false,
      tool: 'web_subagent',
      title: role,
      output: '浏览器扩展离线，且本地 Hermes 兜底不可用，无法启动 web_subagent（请确认 Chrome 已打开并启用 ZeroG Code Bridge 扩展）',
    };
  }
  if (!mcpRelay.isOnline()) {
    return {
      ok: false,
      tool: 'web_subagent',
      title: role,
      output: 'Web MCP 隧道离线，无法启动 web_subagent（请先在 VS Code 执行 /webmcp 连接隧道）',
    };
  }

  const parentTask = execContext.parentTask || null;
  const isParentCancelled = () => Boolean(execContext.isCancelled?.() || parentTask?.status === 'cancelled');
  const rawModel = String(args.model || args.Model || '')
    .trim()
    .replace(/^web:/i, '')
    .trim();
  const resolvedModel = rawModel || pickDefaultSubagentModel(parentTask?.webModel || '');
  const { preset: rolePreset } = resolveSubagentRolePreset(role);
  const resolvedEffort = String(args.effort || args.Effort || 'low').trim().toLowerCase() || 'low';
  const readOnly = Boolean(isReadOnlyMode(parentTask?.uiMode) || (rolePreset.defaultReadOnly && args.readOnly !== false));
  const maxSteps = Math.max(1, Math.min(8, Number(args.maxSteps || args.max_steps || rolePreset.defaultMaxSteps || 4)));
  const timeoutMs = Math.max(30000, Math.min(600000, Number(args.timeoutMs || args.timeout_ms || 240000)));
  const subCwd = args.cwd ? resolveSafePath(args.cwd, workCwd) : workCwd;
  const startedAt = Date.now();

  const buildToolArgsPayload = (stepInfo, subTaskRef, summaryPreview = '') => {
    const compactSubTools = Array.isArray(subTaskRef?.tools)
      ? subTaskRef.tools.slice(-24).map((st) => ({
          name: st.name,
          title: String(st.title || '').slice(0, 80),
          status: st.status,
        }))
      : [];
    return {
      role,
      task: taskText.slice(0, 500),
      model: resolvedModel,
      effort: resolvedEffort,
      readOnly,
      maxSteps,
      step: subTaskRef ? subTaskRef.step + 1 : 0,
      stepInfo,
      elapsedSec: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
      subTools: compactSubTools,
      ...(summaryPreview ? { summaryPreview: summaryPreview.slice(0, 1500) } : {}),
    };
  };

  const emitProgress = (stepInfo, subTaskRef, status = 'in_progress', summaryPreview = '') => {
    if (!execContext.onToolProgress) return;
    execContext.onToolProgress({
      name: 'web_subagent',
      title: `${role}${resolvedModel ? ` (${resolvedModel})` : ''}${stepInfo ? ` · ${stepInfo}` : ''}`,
      status,
      args: buildToolArgsPayload(stepInfo, subTaskRef, summaryPreview),
    });
  };

  if (activeSubagentSlots >= MAX_CONCURRENT_SUBAGENTS) {
    emitProgress('排队等待并发槽位', null);
  }
  const slotAcquired = await acquireSubagentSlot(isParentCancelled);
  if (!slotAcquired) {
    return {
      ok: false,
      cancelled: true,
      tool: 'web_subagent',
      title: role,
      args: buildToolArgsPayload('已取消', null),
      output: `[Subagent:${role}] 已取消`,
    };
  }

  const rand = Math.random().toString(36).slice(2, 7);
  const parentShort = String(parentTask?.sessionId || 'root').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'root';
  const subRequestId = `wb_sub_${Date.now()}_${rand}`;
  const subSessionId = `sub_${parentShort}_${Date.now().toString(36)}_${rand}`;
  const subShortSid = shortSidOf(subSessionId);
  const subPrompt = `${buildSubagentProtocol({ cwd: subCwd, role, readOnly, maxSteps, shortSid: subShortSid })}\n\n### 你的子任务\n${taskText}`;

  const subTask = {
    requestId: subRequestId,
    sessionId: subSessionId,
    shortSid: subShortSid,
    toolTransport: 'mcp',
    webTaskMode: true,
    mcpInFlight: 0,
    mcpCallCount: 0,
    lastMcpActivityAt: 0,
    isSubagent: true,
    parentRequestId: parentTask?.requestId || '',
    subagentRole: role,
    uiMode: readOnly ? 'plan' : 'accept-edits',
    readOnly,
    childRequestIds: new Set(),
    cwd: subCwd,
    protocolOpts: parentTask?.protocolOpts || execContext?.protocolOpts || {},
    rawUserPrompt: taskText,
    newChat: true,
    webChatUrl: '',
    webCursor: null,
    autoCloseTab: true,
    serverReAct: false,
    maxSteps,
    step: 0,
    images: null,
    webModel: resolvedModel,
    webEffort: resolvedEffort,
    currentStepPrompt: subPrompt,
    accumulatedPrefixText: '',
    currentStepText: '',
    bestStepText: '',
    lastToolResultText: '',
    lastCallSig: '',
    sameCallStreak: 0,
    refusalRetries: 0,
    falseLimitRetries: 0,
    text: '',
    thoughts: '',
    tools: [],
    status: 'queued',
    error: null,
    dispatched: false,
    sentAt: 0,
    wasDispatchedBeforeCancel: false,
    cancelDispatched: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  webTasks.set(subRequestId, subTask);
  if (parentTask) {
    if (!parentTask.childRequestIds) parentTask.childRequestIds = new Set();
    parentTask.childRequestIds.add(subRequestId);
  }
  log(
    `[WebSubagent] 启动子代理 role="${role}" requestId=${subRequestId} session=${subSessionId} model=${resolvedModel} readOnly=${readOnly} maxSteps=${maxSteps}`
  );
  emitProgress('Step 1 · 排队发送', subTask);

  let lastProgressSig = '';
  let closeDelayMs = 0;

  try {
    while (true) {
      if (isParentCancelled()) {
        cancelWebTaskTree(subTask);
        return {
          ok: false,
          cancelled: true,
          tool: 'web_subagent',
          title: role,
          args: buildToolArgsPayload('已取消', subTask),
          output: `[Subagent:${role}] 已随主任务取消`,
        };
      }

      if (subTask.status === 'completed') {
        closeDelayMs = 900;
        const cleanSummary = stripRawLocalToolBlocks(subTask.text || subTask.bestStepText || '').trim();
        const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        const finalStepInfo = `${subTask.step + 1} 步 · ${elapsedSec}s`;
        const finalSummary = cleanSummary || '(子代理已完成但未输出额外文本)';
        log(
          `[WebSubagent] 子代理完成 role="${role}" requestId=${subRequestId} steps=${subTask.step + 1} tools=${subTask.tools.length} elapsed=${elapsedSec}s len=${finalSummary.length}`
        );
        return {
          ok: true,
          tool: 'web_subagent',
          title: role,
          args: buildToolArgsPayload(finalStepInfo, subTask, finalSummary),
          output:
            `[Subagent: ${role} | model=${resolvedModel} | steps=${subTask.step + 1} | tools=${subTask.tools.length} | ${elapsedSec}s]\n` +
            finalSummary,
        };
      }

      if (subTask.status === 'error') {
        const partial = stripRawLocalToolBlocks(subTask.text || subTask.bestStepText || '').trim();
        const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        log(`[WebSubagent] 子代理失败 role="${role}" requestId=${subRequestId}: ${subTask.error}`);
        return {
          ok: false,
          tool: 'web_subagent',
          title: role,
          args: buildToolArgsPayload(`失败 · ${elapsedSec}s`, subTask, partial || subTask.error || ''),
          output:
            `[Subagent 失败: ${role} | model=${resolvedModel} | ${elapsedSec}s] ${subTask.error || '未知错误'}` +
            (partial ? `\n\n已完成的部分输出：\n${partial.slice(0, 6000)}` : ''),
        };
      }

      if (subTask.status === 'cancelled') {
        return {
          ok: false,
          cancelled: true,
          tool: 'web_subagent',
          title: role,
          args: buildToolArgsPayload('已取消', subTask),
          output: `[Subagent:${role}] 已取消`,
        };
      }

      if (Date.now() - startedAt > timeoutMs) {
        cancelWebTaskTree(subTask);
        const partial = stripRawLocalToolBlocks(subTask.text || subTask.bestStepText || '').trim();
        const elapsedSec = Math.round(timeoutMs / 1000);
        log(`[WebSubagent] 子代理超时 (${elapsedSec}s) role="${role}" requestId=${subRequestId}`);
        return {
          ok: false,
          tool: 'web_subagent',
          title: role,
          args: buildToolArgsPayload(`超时 ${elapsedSec}s`, subTask, partial),
          output:
            `[Subagent 超时: ${role} | 超过 ${elapsedSec}s]` +
            (partial ? `\n\n超时前已输出内容：\n${partial.slice(0, 6000)}` : ''),
        };
      }

      const lastTool = subTask.tools.length ? subTask.tools[subTask.tools.length - 1] : null;
      const phase = subTask.runningTools
        ? lastTool
          ? `Step ${subTask.step + 1} · ${lastTool.name} ${String(lastTool.title || '').slice(0, 24)}`
          : `Step ${subTask.step + 1} · 执行本地工具`
        : subTask.status === 'streaming'
          ? `Step ${subTask.step + 1} · 生成中`
          : subTask.status === 'dispatched'
            ? subTask.sentAt
              ? `Step ${subTask.step + 1} · 思考中`
              : `Step ${subTask.step + 1} · 发送中`
            : `Step ${subTask.step + 1} · 排队中`;
      const progressSig = `${phase}|${subTask.tools.length}|${lastTool?.status || ''}`;
      if (progressSig !== lastProgressSig) {
        lastProgressSig = progressSig;
        emitProgress(phase, subTask);
      }

      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    if (parentTask?.childRequestIds) {
      parentTask.childRequestIds.delete(subRequestId);
    }
    releaseSubagentSlot();
    // 兜底安全关闭子代理独立标签页（正常完成时延迟 900ms 让 content.js 自闭环先执行，异常/取消时立即关闭）
    scheduleSubagentTabClose(subSessionId, subTask.webChatUrl, closeDelayMs);
  }
}

/**
 * 轻量模型语义压缩（默认使用 4 Hydrogen / Flash low 档位，独立后台页签用完即关，不消耗高配主模型额度）：
 * 将长达 25k~32k 字的增量对话记录蒸馏成 4k~8k 字的 6 段结构化交接简报；
 * 任何离线、拒答或超时异常均安全返回 fallback: true，由调用方无感降级为本地确定性压缩。
 */
async function runWebCompactSummarizer({
  sessionId = '',
  cwd = DEFAULT_CWD,
  sourceText = '',
  focus = '',
  targetMaxChars = 6500,
  model = '',
  timeoutMs = 45000,
} = {}) {
  const cleanSource = normalizeHomePathsInText(String(sourceText || '').trim()).slice(0, 34000);
  if (!cleanSource) {
    return { ok: false, fallback: true, error: '待压缩内容为空' };
  }
  if (!isBrowserOnline()) {
    return { ok: false, fallback: true, error: '浏览器扩展离线，自动降级为本地确定性压缩' };
  }

  const resolvedModel =
    String(model || '')
      .trim()
      .replace(/^web:/i, '')
      .trim() || pickDefaultSubagentModel('');
  const safeTimeout = Math.max(12000, Math.min(90000, Number(timeoutMs || 45000)));
  const safeTarget = Math.max(2500, Math.min(12000, Number(targetMaxChars || 6500)));

  const slotAcquired = await acquireSubagentSlot(null);
  if (!slotAcquired) {
    return { ok: false, fallback: true, error: '未获取到后台压缩并发槽位' };
  }

  const rand = Math.random().toString(36).slice(2, 7);
  const parentShort = String(sessionId || 'root').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'root';
  const reqId = `wb_cmp_${Date.now()}_${rand}`;
  const subSessionId = `cmp_${parentShort}_${Date.now().toString(36)}_${rand}`;
  const startedAt = Date.now();

  const summaryPrompt = [
    '你是一名资深软件工程上下文整理助手。请把下面的开发对话增量记录精炼为一份高密度、可直接交给下一个干净对话窗口无缝续接的 Markdown 交接简报。',
    '要求：',
    `- 总长度严格控制在 ${safeTarget} 字符以内，信息密度要高，删除寒暄、重复试错和无关过程，只保留对后续开发有决定性价值的事实。`,
    '- 严禁编造原文未出现的文件名、函数名、行号或结论；路径统一用反引号 `` `path:line` ``。',
    '- 严禁输出任何工具调用 JSON 代码块，直接输出纯 Markdown 正文。',
    '- 按以下 6 个固定小节组织（某节确实无内容可写“无”）：',
    '  1. `#### 1. 核心目标与范围`',
    '  2. `#### 2. 已确认的决策、规则与约束`',
    '  3. `#### 3. 已修改或关键涉及的文件与行号`',
    '  4. `#### 4. 关键发现与已排除的坑点`',
    '  5. `#### 5. 未解决的问题 / 风险阻塞`',
    '  6. `#### 6. 下一步待办`',
    focus ? `- 特别关注用户指定的保留重点：${normalizeHomePathsInText(focus)}` : '',
    '',
    '---',
    '待整理的前序增量对话与状态如下：',
    '',
    cleanSource,
  ]
    .filter(Boolean)
    .join('\n');

  const cmpTask = {
    requestId: reqId,
    sessionId: subSessionId,
    isSubagent: true,
    parentRequestId: '',
    subagentRole: 'compact_summarizer',
    readOnly: true,
    childRequestIds: new Set(),
    cwd: cwd || state.cwd || DEFAULT_CWD,
    protocolOpts: {},
    rawUserPrompt: summaryPrompt,
    newChat: true,
    webChatUrl: '',
    webCursor: null,
    autoCloseTab: true,
    toolTransport: 'none',
    webTaskMode: false,
    serverReAct: false,
    maxSteps: 1,
    step: 0,
    images: null,
    webModel: resolvedModel,
    webEffort: 'low',
    currentStepPrompt: summaryPrompt,
    accumulatedPrefixText: '',
    currentStepText: '',
    bestStepText: '',
    lastToolResultText: '',
    lastCallSig: '',
    sameCallStreak: 0,
    refusalRetries: 0,
    falseLimitRetries: 0,
    text: '',
    thoughts: '',
    tools: [],
    status: 'queued',
    error: null,
    dispatched: false,
    sentAt: 0,
    wasDispatchedBeforeCancel: false,
    cancelDispatched: false,
    createdAt: startedAt,
    updatedAt: startedAt,
  };

  webTasks.set(reqId, cmpTask);
  log(`[WebCompact] 启动轻量语义压缩 requestId=${reqId} model=${resolvedModel} inputChars=${cleanSource.length}`);

  let closeDelayMs = 0;
  try {
    while (true) {
      if (cmpTask.status === 'completed') {
        closeDelayMs = 800;
        const rawOut = normalizeHomePathsInText(stripRawLocalToolBlocks(cmpTask.text || cmpTask.bestStepText || '')).trim();
        const elapsedMs = Date.now() - startedAt;
        if (!rawOut || rawOut.length < 100 || isCannedRefusalReply(rawOut) || isTransientErrorReply(rawOut)) {
          log(`[WebCompact] 轻量压缩输出不可用 (len=${rawOut.length})，降级本地确定性压缩`);
          return { ok: false, fallback: true, error: '轻量模型返回内容不完整或触发拦截' };
        }
        const clipped = rawOut.length > safeTarget + 800 ? rawOut.slice(0, safeTarget + 800).trim() : rawOut;
        log(`[WebCompact] 轻量语义压缩完成 requestId=${reqId} model=${resolvedModel} outChars=${clipped.length} elapsed=${elapsedMs}ms`);
        return { ok: true, summary: clipped, model: resolvedModel, elapsedMs };
      }
      if (cmpTask.status === 'error' || cmpTask.status === 'cancelled') {
        return { ok: false, fallback: true, error: cmpTask.error || '轻量模型压缩中断' };
      }
      if (Date.now() - startedAt > safeTimeout) {
        cancelWebTaskTree(cmpTask);
        log(`[WebCompact] 轻量语义压缩超时 (${Math.round(safeTimeout / 1000)}s)，降级本地压缩`);
        return { ok: false, fallback: true, error: `轻量模型压缩超时 (${Math.round(safeTimeout / 1000)}s)` };
      }
      await new Promise((r) => setTimeout(r, 220));
    }
  } finally {
    releaseSubagentSlot();
    scheduleSubagentTabClose(subSessionId, cmpTask.webChatUrl, closeDelayMs);
  }
}

// 看门狗：区分真实内容进展（lastProgressAt）、活跃流式生成（activelyGenerating）与空心跳（lastReportAt），杜绝旧节点误判或空心跳导致的死锁
const WEB_TASK_ACK_TIMEOUT_MS = 15000;
const WEB_TASK_SEND_TIMEOUT_MS = 45000;
const WEB_TASK_DEAD_AIR_TIMEOUT_MS = 105000;
const WEB_TASK_NO_PROGRESS_TIMEOUT_MS = 300000;
const WEB_TASK_IDLE_TIMEOUT_MS = 120000;
setInterval(() => {
  const now = Date.now();
  for (const t of webTasks.values()) {
    if (t.runningTools || (t.mcpInFlight || 0) > 0) continue;
    const requeueOnceOrFail = (reasonLog, finalError) => {
      if ((t.retryAttempt || 0) < 2) {
        t.retryAttempt = (t.retryAttempt || 0) + 1;
        t.status = 'queued';
        t.dispatched = false;
        t.ackAt = 0;
        t.sentAt = 0;
        t.activelyGenerating = false;
        t.currentStepText = '';
        t.bestStepText = '';
        t.text = t.accumulatedPrefixText.replace(/\n\n$/, '');
        t.nextDispatchAt = now + 2000 * t.retryAttempt;
        t.lastProgressAt = now;
        t.updatedAt = now;
        log(`[WebBrain] ${reasonLog}，自动重试当前步 (retry=${t.retryAttempt}/2): requestId=${t.requestId} step=${t.step + 1}`);
      } else {
        t.status = 'error';
        t.error = finalError;
        t.updatedAt = now;
        log(`[WebBrain] ${reasonLog}，重试后仍失败: requestId=${t.requestId} step=${t.step + 1}`);
      }
    };

    if (t.status === 'dispatched' && !t.ackAt && !t.lastReportAt && now - (t.dispatchedAt || now) > WEB_TASK_ACK_TIMEOUT_MS) {
      requeueOnceOrFail(
        '浏览器 15s 未确认接收',
        '浏览器未接收任务：请确认 Chrome 已打开 gemini.google.com，并在 chrome://extensions 刷新扩展后按 F5 刷新 Gemini 页签'
      );
    } else if (t.status === 'dispatched' && t.ackAt && !t.sentAt && now - (t.dispatchedAt || now) > WEB_TASK_SEND_TIMEOUT_MS) {
      requeueOnceOrFail(
        '消息 45s 仍未在网页发出',
        '网页输入框未能成功发出消息（可能页面弹窗阻塞或未登录），请检查对应 Gemini 页签后发送“继续”重试'
      );
    } else if (
      (t.status === 'dispatched' || t.status === 'streaming') &&
      now - Math.max(t.lastReportAt || 0, t.dispatchedAt || 0) > WEB_TASK_IDLE_TIMEOUT_MS
    ) {
      requeueOnceOrFail(
        '浏览器超过 2 分钟未回传任何状态（页签可能失去响应或旧脚本未刷新）',
        '浏览器页签超过 2 分钟未响应，请在 chrome://extensions 刷新扩展并发送“继续”重试'
      );
    } else if (
      (t.status === 'dispatched' || t.status === 'streaming') &&
      t.activelyGenerating === false &&
      now - Math.max(t.lastProgressAt || 0, t.dispatchedAt || 0) > WEB_TASK_DEAD_AIR_TIMEOUT_MS
    ) {
      requeueOnceOrFail(
        '网页端非生成状态下超过 105s 无新内容',
        '网页端停止响应且未输出任何正文，已自动中止防卡死（请直接发送“继续”续跑）'
      );
    } else if (
      (t.status === 'dispatched' || t.status === 'streaming') &&
      now - Math.max(t.lastProgressAt || 0, t.dispatchedAt || 0) > WEB_TASK_NO_PROGRESS_TIMEOUT_MS
    ) {
      t.status = 'error';
      t.error = '网页端超过 5 分钟无任何新内容输出，已自动中止防卡死（请直接发送“继续”续跑）';
      t.updatedAt = now;
      log(`[WebBrain] 网页端超过 5 分钟无实质进展，任务中止: requestId=${t.requestId} step=${t.step + 1}`);
    }
  }
}, 5000);

// ─── 网页端用量：Gemini 网页没有公开的配额接口，这里只做本机记账（经桥接发出的每条消息）+ 网页限额提示抓取 ───
const USAGE_FILE = path.join(DIR, 'web_usage.json');
let lastUsageRefreshAt = 0;
let webUsage = { events: [], limitNotice: null };
try {
  if (fs.existsSync(USAGE_FILE)) webUsage = { ...webUsage, ...JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')) };
} catch {}

function saveWebUsage() {
  try { fs.writeFileSync(USAGE_FILE, JSON.stringify(webUsage), 'utf8'); } catch {}
}

function recordWebUsageEvent(evt) {
  const cutoff = Date.now() - 8 * 24 * 3600 * 1000;
  webUsage.events = webUsage.events.filter((e) => e.ts >= cutoff);
  webUsage.events.push(evt);
  saveWebUsage();
}

function summarizeWebUsage() {
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const windows = [
    { key: '5h', label: 'Last 5 hours', since: now - 5 * 3600 * 1000 },
    { key: 'today', label: 'Today', since: dayStart.getTime() },
    { key: '7d', label: 'Last 7 days', since: now - 7 * 24 * 3600 * 1000 },
  ];
  return {
    windows: windows.map((w) => {
      const byModel = {};
      let messages = 0, promptChars = 0, replyChars = 0;
      for (const e of webUsage.events) {
        if (e.ts < w.since) continue;
        messages++;
        promptChars += e.promptChars || 0;
        replyChars += e.replyChars || 0;
        const m = e.model || 'Unknown';
        byModel[m] = (byModel[m] || 0) + 1;
      }
      return { key: w.key, label: w.label, messages, promptChars, replyChars, byModel };
    }),
    limitNotice: webUsage.limitNotice,
    quota: webUsage.quota || null,
    currentLabel: webModelState.currentLabel,
    browserOnline: isBrowserOnline(),
  };
}

// ─── 远程原生 MCP 隧道与多维会话对齐（VS Code 会话 UUID ↔ shortSid ↔ webChatUrl ↔ Mcp-Session-Id）───
const mcpSessionBindings = new Map(); // mcpSessionId -> { zeroGSid, shared, updatedAt }
const mcpSessionLoopGuards = new Map(); // standalone mcpSessionId -> { loopGuard, updatedAt }
const sessionRegistry = new Map(); // sessionId -> { sessionId, shortSid, cwd, uiMode, webChatUrl, lastRequestId, updatedAt }
const shortSidIndex = new Map(); // shortSid -> sessionId
const deferredMcpActions = new Map(); // actionId -> { status, tool, title, result, createdAt }
const REMOTE_MCP_SYNC_APPROVAL_WAIT_MS = 42000;
let sessionRegistryHydrated = false;

function registerSessionMeta({ sessionId, shortSid = '', cwd = '', uiMode = '', webChatUrl = '', requestId = '' } = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid || sid.startsWith('mcp_')) return null;
  const sSid = String(shortSid || shortSidOf(sid)).trim();
  const prev = sessionRegistry.get(sid) || {
    sessionId: sid,
    shortSid: sSid,
    cwd: '',
    uiMode: '',
    webChatUrl: '',
    lastRequestId: '',
    updatedAt: 0,
  };
  const next = {
    sessionId: sid,
    shortSid: sSid || prev.shortSid,
    cwd: cwd || prev.cwd,
    uiMode: uiMode || prev.uiMode,
    webChatUrl: webChatUrl || prev.webChatUrl,
    lastRequestId: requestId || prev.lastRequestId,
    updatedAt: Date.now(),
  };
  sessionRegistry.set(sid, next);
  if (next.shortSid) shortSidIndex.set(next.shortSid, sid);
  return next;
}

function hydrateSessionRegistryFromDisk() {
  if (sessionRegistryHydrated) return;
  sessionRegistryHydrated = true;
  const sessionsDir = process.env.WEB_BRIDGE_SESSIONS_DIR || path.join(DIR, 'sessions');
  try {
    if (!fs.existsSync(sessionsDir)) return;
    for (const f of fs.readdirSync(sessionsDir)) {
      if (!f.endsWith('.state.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(sessionsDir, f), 'utf8'));
        const sid = String(raw?.sessionId || '').trim();
        if (!sid || sid.startsWith('mcp_')) continue;
        if (!sessionRegistry.has(sid)) {
          registerSessionMeta({
            sessionId: sid,
            uiMode: raw?.mode || '',
          });
        }
      } catch (_) {}
    }
  } catch (_) {}
}

function lookupSessionByAnySid(cleanSid) {
  const s = String(cleanSid || '').trim();
  if (!s) return null;
  hydrateSessionRegistryFromDisk();
  if (sessionRegistry.has(s)) return sessionRegistry.get(s);
  const mapped = shortSidIndex.get(s);
  if (mapped && sessionRegistry.has(mapped)) return sessionRegistry.get(mapped);
  return null;
}

function getMcpLoopGuardHolder(task, mcpSessionId, resolvedSessionId = '') {
  if (task) {
    if (!task.loopGuard) task.loopGuard = createLoopGuardState();
    return task;
  }
  const key = String(resolvedSessionId || mcpSessionId || 'standalone').trim() || 'standalone';
  const now = Date.now();
  if (mcpSessionLoopGuards.size > 200) {
    for (const [k, v] of mcpSessionLoopGuards) {
      if (now - v.updatedAt > 30 * 60 * 1000) mcpSessionLoopGuards.delete(k);
    }
  }
  let holder = mcpSessionLoopGuards.get(key);
  if (!holder) {
    holder = { loopGuard: createLoopGuardState(), updatedAt: now };
    mcpSessionLoopGuards.set(key, holder);
  } else {
    holder.updatedAt = now;
  }
  return holder;
}

function getActiveMainWebTasks() {
  return [...webTasks.values()].filter(
    (t) => !t.isSubagent && (t.status === 'queued' || t.status === 'dispatched' || t.status === 'streaming')
  );
}

function isPathInsideDir(targetPath, baseDir) {
  if (!targetPath || !baseDir) return false;
  try {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch (_) {
    return false;
  }
}

function recordMcpSessionBinding(mcpSessionId, zeroGSid) {
  if (!mcpSessionId || !zeroGSid) return;
  const prev = mcpSessionBindings.get(mcpSessionId);
  if (!prev) {
    mcpSessionBindings.set(mcpSessionId, { zeroGSid, shared: false, updatedAt: Date.now() });
  } else if (prev.zeroGSid !== zeroGSid) {
    // Same MCP session observed across different ZeroG tabs -> mark shared so we never misroute
    prev.shared = true;
    prev.updatedAt = Date.now();
  } else {
    prev.updatedAt = Date.now();
  }
}

function resolveTargetTaskForMcpCall({ mcpSessionId = '', sid = '', args = {} }) {
  const active = getActiveMainWebTasks();
  const rawSid = String(sid || args?.sid || args?._sid || '').trim();
  const atIdx = rawSid.lastIndexOf('@');
  const cleanSid = atIdx > 0 ? rawSid.slice(0, atIdx).trim() : rawSid;

  // Layer 1: Explicit sid match (active main/subagent -> recent non-cancelled -> recent cancelled -> persisted sessionRegistry)
  if (cleanSid) {
    const activeHit = active.find(
      (t) => t.shortSid === cleanSid || t.sessionId === cleanSid || t.requestId === cleanSid
    );
    if (activeHit) {
      recordMcpSessionBinding(mcpSessionId, activeHit.sessionId);
      return { task: activeHit, resolvedSessionId: activeHit.sessionId, matchedBy: 'sid' };
    }
    const activeSubHit = [...webTasks.values()].find(
      (t) =>
        t.isSubagent &&
        (t.status === 'queued' || t.status === 'dispatched' || t.status === 'streaming') &&
        (t.shortSid === cleanSid || t.sessionId === cleanSid || t.requestId === cleanSid)
    );
    if (activeSubHit) {
      return { task: activeSubHit, resolvedSessionId: activeSubHit.sessionId, matchedBy: 'sid_subagent' };
    }
    const matchingTasks = [...webTasks.values()]
      .filter((t) => !t.isSubagent && (t.shortSid === cleanSid || t.sessionId === cleanSid || t.requestId === cleanSid))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const recentLiveOrCompleted = matchingTasks.find((t) => t.status !== 'cancelled');
    if (recentLiveOrCompleted) {
      recordMcpSessionBinding(mcpSessionId, recentLiveOrCompleted.sessionId);
      return {
        task: recentLiveOrCompleted,
        resolvedSessionId: recentLiveOrCompleted.sessionId,
        matchedBy: 'sid_recent',
      };
    }
    const recentCancelled = matchingTasks.find((t) => t.status === 'cancelled');
    if (recentCancelled) {
      recordMcpSessionBinding(mcpSessionId, recentCancelled.sessionId);
      return {
        task: null,
        resolvedSessionId: recentCancelled.sessionId,
        resolvedSession: sessionRegistry.get(recentCancelled.sessionId) || null,
        matchedBy: 'sid_cancelled',
        wasCancelled: true,
      };
    }
    const regHit = lookupSessionByAnySid(cleanSid);
    if (regHit) {
      recordMcpSessionBinding(mcpSessionId, regHit.sessionId);
      return {
        task: null,
        resolvedSessionId: regHit.sessionId,
        resolvedSession: regHit,
        matchedBy: 'sid_registry',
      };
    }
    // 明确提供了未知 sid 且存在其它活跃会话时，绝不误路由到其它标签页
    if (active.length > 0) {
      return { task: null, resolvedSessionId: '', matchedBy: 'sid_unknown' };
    }
  }

  // Layer 2: Dedicated Mcp-Session-Id binding (checked BEFORE single_active so late calls from an old chat never hijack a newly started tab!)
  if (mcpSessionId && mcpSessionBindings.has(mcpSessionId)) {
    const bound = mcpSessionBindings.get(mcpSessionId);
    if (bound && !bound.shared && bound.zeroGSid) {
      const hit = active.find((t) => t.sessionId === bound.zeroGSid);
      if (hit) {
        return { task: hit, resolvedSessionId: hit.sessionId, matchedBy: 'mcp_session_cache' };
      }
      // 该 Mcp-Session-Id 此前专属绑定在会话 A，如今活跃的是另一个会话 B -> 留在会话 A 语义下执行，严禁跨页签串话
      if (active.length > 0 && active.every((t) => t.sessionId !== bound.zeroGSid)) {
        return {
          task: null,
          resolvedSessionId: bound.zeroGSid,
          resolvedSession: sessionRegistry.get(bound.zeroGSid) || null,
          matchedBy: 'mcp_session_bound_idle',
        };
      }
    }
  }

  // Layer 3: Single active task (deterministic, zero-friction for 90%+ daily usage)
  if (active.length === 1) {
    recordMcpSessionBinding(mcpSessionId, active[0].sessionId);
    return { task: active[0], resolvedSessionId: active[0].sessionId, matchedBy: 'single_active' };
  }

  // Layer 4: Workspace cwd / path prefix match across concurrent active tasks
  if (active.length > 1) {
    const rawCandidate = String(args?.cwd || args?.path || args?.Path || '').trim();
    if (rawCandidate && path.isAbsolute(rawCandidate)) {
      const pathMatches = active.filter((t) => t.cwd && isPathInsideDir(rawCandidate, t.cwd));
      if (pathMatches.length === 1) {
        recordMcpSessionBinding(mcpSessionId, pathMatches[0].sessionId);
        return { task: pathMatches[0], resolvedSessionId: pathMatches[0].sessionId, matchedBy: 'cwd_prefix' };
      }
    }

    // Ambiguous concurrent sessions on same workspace -> ask model to supply sid
    const activeSids = active.map((t) => `${t.shortSid || shortSidOf(t.sessionId)} (${toDisplayPath(t.cwd || state.cwd)})`);
    return { task: null, conflict: true, activeSids };
  }

  // Layer 5: Standalone browser mode (0 active VS Code tasks)
  return { task: null, resolvedSessionId: '', matchedBy: 'standalone' };
}

// ─── 新会话首调自动冷启动注入 (Unified First-Call Auto-Bootstrap via MCP Channel) ───
const autoBootstrappedBoundSessions = new Set();
let lastStandaloneBootstrapAt = 0;
let lastStandaloneActivityAt = 0;
let lastStandaloneCwd = '';

function isExplicitFullBootstrapCall(toolName, safeArgs = {}) {
  if (toolName !== 'get_context') return false;
  const k = String(safeArgs.kind || safeArgs.type || safeArgs.scope || 'all').trim().toLowerCase();
  return k === 'bootstrap' || k === 'harness' || k === 'init' || k === 'all' || k === '';
}

function claimAutoBootstrapSlot({ toolName, safeArgs, sessionBinding, effectiveSessionId, workCwd, isSubagent }) {
  if (isSubagent) return false;
  const now = Date.now();
  const explicitFull = isExplicitFullBootstrapCall(toolName, safeArgs);

  if (sessionBinding?.bound && effectiveSessionId) {
    if (autoBootstrappedBoundSessions.size > 160) {
      const oldest = autoBootstrappedBoundSessions.values().next().value;
      if (oldest) autoBootstrappedBoundSessions.delete(oldest);
    }
    if (explicitFull) {
      autoBootstrappedBoundSessions.add(effectiveSessionId);
      return false;
    }
    if (toolName === 'read_image') return false;
    if (!autoBootstrappedBoundSessions.has(effectiveSessionId)) {
      autoBootstrappedBoundSessions.add(effectiveSessionId);
      return true;
    }
    return false;
  }

  // Standalone pure-web / mobile chat: Gemini Web rotates stateless `zgs_*` worker connections per turn,
  // so inject once on initial boot, after >= 12 min idle gap, on workspace CWD switch, or on fresh `ws_info` after >= 90s.
  const isNewStandaloneWindow =
    lastStandaloneBootstrapAt === 0 ||
    (lastStandaloneActivityAt > 0 && now - lastStandaloneActivityAt > 12 * 60 * 1000) ||
    (lastStandaloneCwd && lastStandaloneCwd !== workCwd) ||
    (toolName === 'ws_info' && now - lastStandaloneBootstrapAt > 90 * 1000);

  lastStandaloneActivityAt = now;
  lastStandaloneCwd = workCwd;

  if (explicitFull) {
    lastStandaloneBootstrapAt = now;
    return false;
  }
  if (toolName === 'read_image') return false;

  if (isNewStandaloneWindow && now - lastStandaloneBootstrapAt > 12000) {
    lastStandaloneBootstrapAt = now;
    return true;
  }
  return false;
}

function buildAutoBootstrapDigest(workCwd, execContext = {}) {
  const opts = execContext.protocolOpts || execContext.parentTask?.protocolOpts || {};
  const mode = normalizeUiMode(execContext.uiMode || execContext.parentTask?.uiMode || 'accept-edits');
  const policy = getModePolicy(mode);
  const { items: rulesItems } = listRuleEntries(workCwd, opts);
  const { items: skillsItems } = listSkillEntries(workCwd, opts);
  const { primaryWriteDir, entries: memoryItems, indexFiles } = listMemoryEntries(workCwd, opts);
  const alwaysRules = selectAlwaysApplyRules(rulesItems, { maxItems: 12 });
  const rawPrompt = execContext.parentTask?.rawUserPrompt
    ? stripInjectedUserPrefixes(execContext.parentTask.rawUserPrompt).cleanText
    : '';
  const matched = rawPrompt
    ? matchContextEntries({
        rawPrompt,
        rulesItems,
        skillsItems,
        memoryItems,
        maxRules: 2,
        maxSkills: 2,
        maxMemory: 2,
        maxTotal: 4,
      })
    : null;

  const shortSid = execContext.sessionBinding?.shortSid || execContext.parentTask?.shortSid || '';
  const parts = [
    '### ZeroG Harness 新会话自动冷启动上下文 (Auto-Bootstrap · 首调自动注入一次)',
    `- 工作区: \`${toDisplayPath(workCwd)}\` | 平台: ${process.platform} | Shell: ${IS_WIN ? 'PowerShell 5.1 (用 `;` 代替 `&&`)' : 'bash'}${shortSid ? ` | 会话锚点: \`sid="${shortSid}"\`` : ''}`,
    `- 模式: **${policy.label}** (\`${policy.id}\`) — ${policy.protocolRule}`,
    '- 代码位置规范：引用本地文件与行号时一律使用行内反引号 `` `相对路径:行号` ``（禁止 Markdown 超链接，IDE 会自动转为可点击跳转蓝链）。',
  ];

  if (alwaysRules.length) {
    const rLines = [`\n#### 1. 常驻核心工程规则 (${alwaysRules.length} 份)`];
    let ruleBudget = 3600;
    const perRuleCap = Math.max(340, Math.min(750, Math.floor(ruleBudget / Math.max(1, Math.min(alwaysRules.length, 10)))));
    for (const r of alwaysRules) {
      const desc = r.description && r.description !== r.title ? `${r.title}：${r.description}` : r.title;
      rLines.push(`- \`${r.path}\`${desc ? ` — ${desc.slice(0, 80)}` : ''}`);
      if (ruleBudget >= 240) {
        const body = readNormalizedHarnessDoc(r.absPath, Math.min(perRuleCap, ruleBudget), { neutralizeRule: true });
        if (body) {
          const compactBody = body.replace(/\n{3,}/g, '\n\n').trim();
          rLines.push('  ' + compactBody.split('\n').join('\n  '));
          ruleBudget -= compactBody.length;
        }
      }
    }
    parts.push(rLines.join('\n'));
  }

  if (matched?.merged?.length) {
    const mLines = ['\n#### 2. 当前任务精准匹配 (规则 / 技能 / 记忆)'];
    for (const { kindLabel, entry } of matched.merged) {
      const label = entry.name ? `${entry.name} (\`${entry.path}\`)` : `\`${entry.path}\``;
      const desc = String(entry.description || entry.summary || entry.title || '').replace(/\s+/g, ' ').trim();
      mLines.push(`- [${kindLabel}] ${label}${desc ? ` — ${desc.slice(0, 90)}` : ''}`);
    }
    parts.push(mLines.join('\n'));
  }

  // 本地技能目录紧凑索引
  const skillsCatalog = collectSkillsSummary(workCwd, opts, '', { compact: true, includeContent: false });
  if (skillsCatalog) {
    parts.push(
      `\n#### 3. 本地技能目录 (命中领域任务时请调 \`get_context(kind="skills", query="<技能名>", includeContent=true)\` 加载完整 SOP)\n${skillsCatalog}`
    );
  }

  // 本地扩展 MCP 服务及工具清单 + 持久化记忆概览
  const extMcpLines = [
    '\n#### 4. 本地已启用扩展 MCP 服务与持久化记忆',
    '本地第三方 MCP 服务及工具列表（调用前可先用 `mcp_list(server="<服务名>", includeSchema=true)` 查看参数 Schema，再用 `mcp_call` 执行）：',
    listMcpServersSummary(),
    `- 本地记忆库: \`${toDisplayPath(primaryWriteDir)}\` (共 ${memoryItems.length} 份；跨会话历史检索可用 \`session_search\`，写入经验用 \`harness_learn\`)`,
  ];
  if (indexFiles.length) {
    const memPreview = readNormalizedHarnessDoc(indexFiles[0], 550);
    if (memPreview) {
      extMcpLines.push(`MEMORY.md 概览 (\`${toContextPath(indexFiles[0], workCwd)}\`):\n${memPreview}`);
    }
  }
  parts.push(extMcpLines.join('\n'));

  return sanitizeToolOutputForWeb(parts.join('\n')).slice(0, 13000);
}

async function handleIncomingRemoteMcpCall({ callId, mcpSessionId, tool, args }) {
  const toolName = String(tool || '').trim();
  const safeArgs = args && typeof args === 'object' ? args : {};
  const resolution = resolveTargetTaskForMcpCall({
    mcpSessionId,
    sid: safeArgs.sid || safeArgs._sid || '',
    args: safeArgs,
  });

  if (resolution.conflict) {
    return {
      ok: false,
      isError: true,
      text: `当前有多个并行 ZeroG 对话正在运行，请补充消息头 [ZeroG Workspace: sid=...] 中的 sid 参数后重试。当前活跃会话: ${resolution.activeSids.join(', ')}`,
    };
  }

  const task = resolution.task;
  const resolvedMeta = resolution.resolvedSession || (resolution.resolvedSessionId ? sessionRegistry.get(resolution.resolvedSessionId) : null);
  const workCwd = task?.cwd || resolvedMeta?.cwd || state.cwd || DEFAULT_CWD;
  const uiMode = task?.uiMode || resolvedMeta?.uiMode || 'accept-edits';
  const effectiveSessionId =
    task?.sessionId || resolution.resolvedSessionId || (mcpSessionId ? `mcp_${mcpSessionId}` : 'default');
  const boundShortSid =
    task?.shortSid ||
    resolvedMeta?.shortSid ||
    (effectiveSessionId && !effectiveSessionId.startsWith('mcp_') && effectiveSessionId !== 'default'
      ? shortSidOf(effectiveSessionId)
      : '');
  const sessionBinding = {
    bound: Boolean(task || (resolution.resolvedSessionId && !String(resolution.resolvedSessionId).startsWith('mcp_'))),
    sessionId: effectiveSessionId,
    shortSid: boundShortSid,
    requestId: task?.requestId || resolvedMeta?.lastRequestId || '',
    webChatUrl: task?.webChatUrl || resolvedMeta?.webChatUrl || '',
    matchedBy: resolution.matchedBy || 'standalone',
    taskStatus: task?.status || (resolution.wasCancelled ? 'cancelled' : ''),
    ...(mcpSessionId ? { mcpSessionId } : {}),
  };

  // 若用户在 IDE 中已明确取消该轮任务，拦截延迟到达的写入/命令工具，防止后台网页残余调用修改工作区
  const MUTATING_TOOLS = new Set(['edit_file', 'write_file', 'undo_edit', 'delete_file', 'run_command', 'harness_learn', 'mcp_call']);
  const isMutatingScript = toolName === 'execute_script' && safeArgs.allowWrites === true;
  if (resolution.wasCancelled && (MUTATING_TOOLS.has(toolName) || isMutatingScript)) {
    log(`[WebMCP] 拦截已取消会话的延迟写操作 tool=${toolName} sid=${boundShortSid || effectiveSessionId}`);
    return {
      ok: false,
      isError: true,
      text: `会话 ${boundShortSid || effectiveSessionId} 的当前轮次已在 VS Code 中被用户取消，已阻止延迟到达的 ${toolName} 写入/执行操作。`,
    };
  }

  const guardHolder = getMcpLoopGuardHolder(task, mcpSessionId, effectiveSessionId);
  const toolId = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const initialTitle = summarizeInitialToolTitle(toolName, safeArgs);

  const reportProgress = (patch) => {
    if (!task) return;
    upsertWebTaskTool(task, {
      id: toolId,
      toolCallId: toolId,
      name: patch.name || toolName,
      title: patch.title || initialTitle,
      status: patch.status || 'in_progress',
      args: patch.args || safeArgs,
    });
  };

  if (task) {
    task.mcpInFlight = (task.mcpInFlight || 0) + 1;
    task.mcpCallCount = (task.mcpCallCount || 0) + 1;
    task.lastMcpActivityAt = Date.now();
    task.lastProgressAt = Date.now();
    task.updatedAt = Date.now();
    if (task.status === 'dispatched') task.status = 'streaming';
    reportProgress({ status: 'in_progress' });
  }

  log(
    `[WebMCP] 收到远程 MCP 工具调用 tool=${toolName} match=${resolution.matchedBy} task=${task?.requestId || 'unbound'} sid=${boundShortSid || '-'} session=${effectiveSessionId.slice(0, 14)}`
  );

  try {
    // Harness 防重复守卫：拦截同一会话内对完全相同 get_context / ws_info 的重复轰炸（避免 10+ 次无效重复调用）
    const dupCheck = checkDuplicateMcpContextCall(guardHolder, toolName, safeArgs);
    if (dupCheck.blocked) {
      log(`[WebMCP Harness] 拦截重复上下文调用 tool=${toolName} count=${dupCheck.count} sig=${dupCheck.sig}`);
      reportProgress({ status: 'completed', title: `${initialTitle} (已缓存防重)` });
      if (task && !task.isSubagent) {
        appendSessionEvent(task.sessionId, 'loop_guard', {
          requestId: task.requestId,
          tool: toolName,
          code: 'DUPLICATE_CONTEXT_CALL',
          count: dupCheck.count,
        });
      }
      return { ok: true, isError: false, text: dupCheck.message };
    }

    const execContext = {
      parentTask: task || null,
      sessionId: effectiveSessionId,
      sessionBinding,
      protocolOpts: task?.protocolOpts || {},
      uiMode,
      isSubagent: Boolean(task?.isSubagent),
      readOnly: Boolean(task?.readOnly),
      isRemoteMcp: true,
      isCancelled: () => Boolean(task && task.status === 'cancelled'),
      onToolProgress: reportProgress,
    };

    // Permission check before Ask-mode approval
    const perm = evaluateToolPermission(toolName, safeArgs, execContext);
    if (!perm.allowed) {
      reportProgress({ status: 'failed', title: initialTitle });
      return { ok: false, isError: true, text: perm.reason || `当前模式禁止调用 ${toolName}` };
    }

    // 新对话首次调用任意 MCP 工具时（无论纯网页直开还是 IDE 发起，若未主动先调 get_context），自动抢占单次冷启动注入槽位
    const shouldInjectAutoBootstrap = claimAutoBootstrapSlot({
      toolName,
      safeArgs,
      sessionBinding,
      effectiveSessionId,
      mcpSessionId,
      workCwd,
      isSubagent: execContext.isSubagent,
    });

    // Ask-mode approval: wait synchronously up to 42s right inside VS Code; if still pending, fall back to confirm_action
    if (task && requiresAskModeApproval(toolName, safeArgs, execContext)) {
      const approvalPromise = requestWebTaskApproval(
        task,
        { toolName, title: initialTitle, args: safeArgs },
        execContext.isCancelled
      );
      const raceResult = await Promise.race([
        approvalPromise.then((dec) => ({ settled: true, dec })),
        new Promise((resolve) => setTimeout(() => resolve({ settled: false }), REMOTE_MCP_SYNC_APPROVAL_WAIT_MS)),
      ]);

      if (!raceResult.settled) {
        const actionId = `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
        const deferredRec = { status: 'pending', tool: toolName, title: initialTitle, result: null, createdAt: Date.now() };
        deferredMcpActions.set(actionId, deferredRec);
        // Continue awaiting VS Code approval in background so user click still executes
        approvalPromise.then(async (dec) => {
          if (dec.decision !== 'allow') {
            deferredRec.status = dec.decision === 'cancelled' ? 'cancelled' : 'denied';
            deferredRec.result = { ok: false, text: dec.decision === 'cancelled' ? '任务已取消' : `用户已拒绝执行 ${toolName} (${initialTitle})` };
            reportProgress({ status: 'failed' });
            return;
          }
          deferredRec.status = 'running';
          try {
            const res = await LocalToolExecutor.executeOne(
              { tool: toolName, args: safeArgs },
              workCwd,
              { ...execContext, skipAskApproval: true }
            );
            deferredRec.status = res.ok ? 'done' : 'failed';
            deferredRec.result = {
              ok: res.ok,
              text: sanitizeToolOutputForWeb(res.output || ''),
              ...(res.image ? { image: res.image } : {}),
            };
            reportProgress({ status: res.ok ? 'completed' : 'failed', title: res.title || initialTitle });
          } catch (err) {
            deferredRec.status = 'failed';
            deferredRec.result = { ok: false, text: `执行异常: ${err.message}` };
            reportProgress({ status: 'failed' });
          }
        });
        return {
          ok: false,
          isError: false,
          text: JSON.stringify({
            needs_confirmation: true,
            actionId,
            message: `等待用户在 VS Code 中审批 ${toolName} (${initialTitle})。可稍候调用 confirm_action(actionId="${actionId}") 获取结果，或提示用户在 VS Code 点击 Allow。`,
          }),
        };
      }

      if (raceResult.dec.decision === 'cancelled') {
        reportProgress({ status: 'cancelled' });
        return { ok: false, isError: true, text: '任务已取消' };
      }
      if (raceResult.dec.decision !== 'allow') {
        reportProgress({ status: 'failed' });
        return {
          ok: false,
          isError: true,
          text: `用户已拒绝在 Ask 模式下执行 ${toolName} (${initialTitle})。请不要重试相同写入操作。`,
        };
      }
    }

    const res = await LocalToolExecutor.executeOne(
      { tool: toolName, args: safeArgs },
      workCwd,
      { ...execContext, skipAskApproval: true }
    );

    reportProgress({
      name: res.tool || toolName,
      title: res.title || initialTitle,
      status: res.ok ? 'completed' : res.cancelled ? 'cancelled' : 'failed',
      args: res.args || safeArgs,
    });

    if (task && !task.isSubagent) {
      appendSessionEvent(task.sessionId, 'mcp_tool_call', {
        requestId: task.requestId,
        tool: toolName,
        ok: Boolean(res.ok),
        title: String(res.title || initialTitle).slice(0, 60),
      });
    }

    const maxOutCap = Math.max(22500, Number(res.maxWebOutputChars || 22500));
    let sanitizedText = sanitizeToolOutputForWeb(String(res.output || '')).slice(0, maxOutCap);
    const harnessExtras = [];

    // Harness 0: 新会话首调自动冷启动注入（常驻 Rules + 本地 Skills 目录 + 本地扩展 MCP 工具清单 + MEMORY 概览）
    if (shouldInjectAutoBootstrap) {
      try {
        const autoBootBlock = buildAutoBootstrapDigest(workCwd, execContext);
        if (autoBootBlock) {
          harnessExtras.push(autoBootBlock);
          log(`[WebMCP Harness] 新会话首调自动注入 Harness 上下文 (tool=${toolName} match=${resolution.matchedBy} session=${effectiveSessionId.slice(0, 14)})`);
        }
      } catch (bootErr) {
        log(`[WebMCP Harness] 首调自动注入构建异常: ${bootErr.message}`);
      }
    }

    // Harness 1: Break-Loop 熔断检测（连续 edit/工具报错或空转只读循环时注入止损指令）
    const loopGuardRes = evaluateBatchLoopGuard(guardHolder, [res]);
    if (loopGuardRes.triggered && loopGuardRes.directive) {
      harnessExtras.push(loopGuardRes.directive);
      if (task && !task.isSubagent) {
        appendSessionEvent(task.sessionId, 'loop_guard', {
          requestId: task.requestId,
          tool: toolName,
          code: loopGuardRes.code,
          reason: loopGuardRes.reason,
        });
      }
    }

    // Harness 2: 运行中 ⚡ Steer 实时纠偏注入（无需等到本轮结束，在当前 MCP 工具返回值中即刻触达模型）
    if (task && !task.isSubagent && Array.isArray(task.steerQueue) && task.steerQueue.length > 0) {
      const steerRes = drainSteerBlock(task);
      if (steerRes.count > 0 && steerRes.block) {
        harnessExtras.push(steerRes.block);
        appendSessionEvent(task.sessionId, 'steer_injected', {
          requestId: task.requestId,
          via: 'mcp_tool_result',
          tool: toolName,
          count: steerRes.count,
        });
        log(`[WebMCP Harness] 已将 ${steerRes.count} 条运行中 Steer 指令随 ${toolName} 结果实时注入模型`);
      }
    }

    // 任务模式下无需人工上下文水位上限/压缩提醒；仅记录任务步骤统计供 get_context(task) 参考
    if (task && !task.isSubagent && task.sessionId) {
      try {
        bumpContextBudget(task.sessionId, {
          stepDelta: 1,
          charsDelta: sanitizedText.length,
          mode: uiMode,
        });
      } catch (_) {}
    }

    if (harnessExtras.length) {
      const combinedCap = Math.max(24000, maxOutCap, shouldInjectAutoBootstrap ? 32000 : 24000);
      sanitizedText = `${sanitizedText}\n\n---\n${harnessExtras.join('\n\n')}`.slice(0, combinedCap);
    }

    return {
      ok: Boolean(res.ok),
      isError: !res.ok,
      text: sanitizedText,
      ...(res.image ? { image: res.image } : {}),
    };
  } catch (err) {
    reportProgress({ status: 'failed' });
    return { ok: false, isError: true, text: `本地工具执行异常 (${toolName}): ${err.message || err}` };
  } finally {
    if (task) {
      task.mcpInFlight = Math.max(0, (task.mcpInFlight || 1) - 1);
      task.lastMcpActivityAt = Date.now();
      task.lastProgressAt = Date.now();
      task.updatedAt = Date.now();
    }
  }
}

const mcpRelay = createMcpRelayClient({
  dataDir: DIR,
  log,
  onToolCall: handleIncomingRemoteMcpCall,
  getHostMeta: () => ({
    cwd: toDisplayPath(state.cwd || DEFAULT_CWD),
    bridgeVersion: '0.7.42',
  }),
});

// ─── HTTP 路由 ───
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (PAGE_ORIGINS.has(origin)) return true;
  return origin.startsWith('chrome-extension://');
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const origin = String(req.headers.origin || '');
  if (!isAllowedOrigin(origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Origin not allowed' }));
    return;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    // 只有网页来源会走 Chrome 的 Private Network Access 预检；扩展来源不需要该头
    if (PAGE_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }

  if (req.method === 'OPTIONS') {
    return sendJson(res, 204, {});
  }

  // POST 只收 application/json：拦住 no-cors 的 text/plain 简单请求，无需依赖 Origin 判断
  if (req.method === 'POST') {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' });
    }
  }

  const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = parsedUrl.pathname;

  try {
    if (req.method === 'GET' && pathname === '/gemini-local-agent.user.js') {
      const scriptPath = path.join(DIR, 'gemini-local-agent.user.js');
      const js = fs.readFileSync(scriptPath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(js);
    }

    // 1. 通用状态查询
    if (req.method === 'GET' && pathname === '/status') {
      const turn = acpBridge.currentTurn;
      const runningTasks = [...webTasks.values()].filter(
        (t) => t.status === 'queued' || t.status === 'dispatched' || t.status === 'streaming'
      );
      const statusCwd = state.cwd || DEFAULT_CWD;
      const memDirs = resolveMemoryDirs(statusCwd);
      return sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        startedAt: SERVER_STARTED_AT,
        sessionId: state.sessionId,
        cwd: state.cwd,
        backend: state.backend,
        busy: Boolean(turn),
        elapsedSec: turn ? Math.floor((Date.now() - turn.startedAt) / 1000) : 0,
        liveText: turn ? turn.text.slice(-500) : '',
        tools: turn ? turn.tools.slice(-6) : [],
        browserOnline: isBrowserOnline(),
        webModelState,
        webMcp: mcpRelay.getStatus(),
        webTaskBusy: runningTasks.length > 0,
        activeWebRequestId: runningTasks[0]?.requestId || null,
        contextSources: {
          rulesDir: toDisplayPath(DEFAULT_RULES_DIR),
          memoryWriteDir: toDisplayPath(memDirs.primaryWriteDir),
          memoryReadDirs: memDirs.readDirs.map((d) => toDisplayPath(d)),
          skillDirs: getSkillSearchDirs(statusCwd).map((d) => toDisplayPath(d)),
          toolIndexFile: toDisplayPath(LOCAL_TOOL_INDEX_FILE),
        },
      });
    }

    // 1.1 优雅停机端点：供 /restart-bridge 在 Windows 下无权限依赖地即时释放端口
    if (req.method === 'POST' && pathname === '/admin/shutdown') {
      if (origin) return sendJson(res, 403, { ok: false, error: 'Local native client only' });
      log(`[Bridge] 收到 /admin/shutdown 指令，准备优雅退出 (PID=${process.pid})`);
      try { mcpRelay.stop(); } catch (_) {}
      const srvRef = res.socket?.server || null;
      sendJson(res, 200, { ok: true, pid: process.pid, shuttingDown: true });
      setTimeout(() => {
        try {
          if (srvRef) srvRef.close(() => process.exit(0));
        } catch (_) {}
        setTimeout(() => process.exit(0), 250).unref();
      }, 40);
      return;
    }

    // 1.2 Web MCP 远程隧道状态、配置与令牌管理 (/web-mcp/*)
    if (req.method === 'GET' && pathname === '/web-mcp/status') {
      await mcpRelay.fetchPeers({ force: parsedUrl.searchParams.get('refresh') === '1' }).catch(() => null);
      return sendJson(res, 200, { ok: true, webMcp: mcpRelay.getStatus() });
    }
    if (req.method === 'POST' && pathname === '/web-mcp/config') {
      if (origin) return sendJson(res, 403, { ok: false, error: 'Local native client only' });
      const body = await readJsonBody(req).catch(() => ({}));
      const status = await mcpRelay.updateConfig(body || {});
      return sendJson(res, 200, { ok: true, webMcp: status });
    }
    if (req.method === 'POST' && pathname === '/web-mcp/rotate-token') {
      if (origin) return sendJson(res, 403, { ok: false, error: 'Local native client only' });
      const status = await mcpRelay.rotateToken();
      return sendJson(res, 200, { ok: true, webMcp: status });
    }
    if (req.method === 'POST' && pathname === '/web-mcp/test') {
      if (origin) return sendJson(res, 403, { ok: false, error: 'Local native client only' });
      const body = await readJsonBody(req).catch(() => ({}));
      try {
        const result = await mcpRelay.testRelay(String(body.relayUrl || ''));
        return sendJson(res, 200, { ok: true, result });
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err?.message || String(err) });
      }
    }

    // 2. 浏览器扩展轮询待执行指令 (/browser/poll)
    if (req.method === 'GET' && pathname === '/browser/poll') {
      const now = Date.now();
      lastBrowserHeartbeat = now;
      const curLabel = parsedUrl.searchParams.get('modelLabel');
      if (curLabel) {
        webModelState.currentLabel = curLabel;
      }

      const activeSessionIds = [
        ...new Set(
          [...webTasks.values()]
            .filter((t) => t.status === 'queued' || t.status === 'dispatched' || t.status === 'streaming')
            .map((t) => t.sessionId)
            .filter(Boolean)
        ),
      ];

      // 仅对「正在向网页粘贴并点击发送（约 1.5~3s）」这一动作做全局串行锁（最长保护 10s）；
      // 一旦前一个页签已发出消息（sentAt > 0 或进入 streaming），立即放行下一个会话页签发送，实现真正的「串行发送 + 独立页签并发生成」
      const sendingTask = [...webTasks.values()].find(
        (t) => t.status === 'dispatched' && !t.sentAt && now - (t.dispatchedAt || 0) < 10000
      );
      // 同一会话（同一个 Gemini 页签）内部仍严格串行：上一步未完成前不下发同会话下一步
      const inFlightSessions = new Set(
        [...webTasks.values()]
          .filter((t) => t.status === 'dispatched' || t.status === 'streaming')
          .map((t) => t.sessionId)
          .filter(Boolean)
      );

      let command = null;

      // 优先处理单会话精准取消指令（仅当该任务确实已派发到浏览器且不在跑本地工具时才通知对应页签点停止）
      for (const task of webTasks.values()) {
        if (task.status === 'cancelled' && !task.cancelDispatched) {
          task.cancelDispatched = true;
          if ((task.wasDispatchedBeforeCancel || task.dispatched) && !task.runningTools) {
            command = {
              requestId: task.requestId,
              sessionId: task.sessionId || '',
              webChatUrl: task.webChatUrl || '',
              action: 'cancel',
            };
            break;
          }
        }
      }

      // 其次按队列顺序串行下发待发送任务（不同会话各自绑定独立页签，发完即放行下一个会话）
      if (!command && !sendingTask) {
        for (const task of webTasks.values()) {
          if (task.status === 'queued' && !task.dispatched) {
            if (task.sessionId && inFlightSessions.has(task.sessionId)) continue;
            if (task.nextDispatchAt && now < task.nextDispatchAt) continue;
            task.nextDispatchAt = 0;
            task.dispatched = true;
            task.status = 'dispatched';
            task.ackAt = 0;
            task.sentAt = 0;
            task.activelyGenerating = false;
            task.lastReportAt = 0;
            task.lastProgressAt = now;
            task.dispatchedAt = now;
            task.updatedAt = now;
            const dispatchNewChat = task.forceNewChatNextDispatch ? true : task.step === 0 ? task.newChat : false;
            task.forceNewChatNextDispatch = false;
            command = {
              requestId: task.requestId,
              step: task.step,
              retryAttempt: task.retryAttempt || 0,
              sessionId: task.sessionId || task.requestId,
              shortSid: task.shortSid || shortSidOf(task.sessionId || task.requestId),
              action: 'send',
              prompt: task.currentStepPrompt,
              images: task.step === 0 && Array.isArray(task.images) && task.images.length ? task.images : [],
              newChat: dispatchNewChat,
              webChatUrl: dispatchNewChat ? '' : task.webChatUrl || '',
              webCursor: dispatchNewChat ? null : task.webCursor || null,
              webModel: task.webModel || '',
              webEffort: task.webTaskMode !== false ? '' : task.webEffort || '',
              webTaskMode: task.webTaskMode !== false,
              autoCloseTab: task.autoCloseTab !== false,
            };
            log(
              `[WebBrain] 下发第 ${task.step + 1} 步任务给浏览器: requestId=${task.requestId} session=${task.sessionId || 'anon'} cursor=${task.webCursor?.cId || 'new'}${dispatchNewChat ? ' newChat=true' : ''}`
            );
            break;
          }
        }
      }

      // 最后在无发送冲突时消费辅助浏览器指令（close_tab / list_conversations / fetch_conversation / set_model / refresh_usage）
      if (!command && pendingBrowserCommandQueue.length > 0) {
        const idx = sendingTask
          ? pendingBrowserCommandQueue.findIndex((c) => c?.action === 'close_tab')
          : 0;
        if (idx >= 0) {
          const [cmd] = pendingBrowserCommandQueue.splice(idx, 1);
          command = cmd;
        }
      }

      const mcpBusyMap = {};
      for (const t of webTasks.values()) {
        if (t.status === 'dispatched' || t.status === 'streaming') {
          const inFlight = (t.mcpInFlight || 0) > 0;
          const holdUntil = t.lastMcpActivityAt ? t.lastMcpActivityAt + 15000 : 0;
          if (inFlight || holdUntil > now) {
            mcpBusyMap[t.requestId] = {
              inFlight,
              holdUntil,
              toolCount: t.mcpCallCount || 0,
              sessionId: t.sessionId || '',
            };
          }
        }
      }

      return sendJson(res, 200, { ok: true, command, activeSessionIds, mcpBusyMap });
    }

    // 3. 浏览器扩展回传网页端流式输出、思维链、游标、模型菜单项与完成事件 (/browser/report)
    if (req.method === 'POST' && pathname === '/browser/report') {
      lastBrowserHeartbeat = Date.now();
      const body = await readJsonBody(req);
      const reportTask = body.requestId ? webTasks.get(body.requestId) : null;

      if (body.currentModelLabel && !reportTask?.isSubagent) {
        webModelState.currentLabel = String(body.currentModelLabel).trim();
      }
      if (Array.isArray(body.availableModels) && body.availableModels.length > 0) {
        const normalizedModels = normalizeDiscoveredWebModels(body.availableModels);
        if (normalizedModels.length > 0) {
          webModelState.availableOptions = normalizedModels;
          webModelState.updatedAt = Date.now();
          state.webAvailableModels = normalizedModels;
          state.webModelsUpdatedAt = webModelState.updatedAt;
          saveState();
          log(
            `[WebBrain] 已同步网页端可用模型 (${normalizedModels.length} 个): ${normalizedModels.map((m) => m.label).join(', ')}`
          );
        }
      }
      if (body.opId && pendingBrowserOps.has(body.opId)) {
        const entry = pendingBrowserOps.get(body.opId);
        pendingBrowserOps.delete(body.opId);
        clearTimeout(entry.timer);
        if (body.error && !body.webConversationsList && !body.fetchedConversation) {
          entry.reject(new Error(String(body.error)));
        } else {
          entry.resolve(body);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (body.webQuota && typeof body.webQuota === 'object') {
        // 扩展刷新后，已打开页签里残留的旧 content.js 仍会直连上报旧解析结果，这里直接丢弃
        if (body.webQuota.parser !== 2) {
          log('[WebBrain] 忽略旧版扩展脚本的用量上报（请刷新 Gemini 页签）');
          return sendJson(res, 200, { ok: true, ignored: true });
        }
        const buckets = Array.isArray(body.webQuota.buckets) ? body.webQuota.buckets.slice(0, 6) : [];
        webUsage.quota = {
          buckets,
          error: String(body.webQuota.error || ''),
          fetchedAt: Date.now(),
        };
        saveWebUsage();
        log(
          buckets.length
            ? `[WebBrain] 网页用量: ${buckets.map((b) => `${b.window}=${b.usedPct}% ${b.resetText || ''}`).join(' | ')}`
            : `[WebBrain] 用量页未解析到进度条，页面文本: ${String(body.webQuota.rawText || '').slice(0, 400)}`
        );
        return sendJson(res, 200, { ok: true });
      }

      if (typeof body.limitNotice === 'string' && body.limitNotice.trim()) {
        webUsage.limitNotice = {
          text: body.limitNotice.trim().slice(0, 240),
          model: webModelState.currentLabel || '',
          detectedAt: Date.now(),
        };
        saveWebUsage();
        log(`[WebBrain] 网页端出现限额提示: ${webUsage.limitNotice.text}`);
      }

      if (body.tabClosed && body.sessionId) {
        for (const t of webTasks.values()) {
          if (
            t.sessionId === body.sessionId &&
            (t.status === 'dispatched' || (t.status === 'streaming' && !t.runningTools))
          ) {
            t.status = 'error';
            t.error = '绑定的 Gemini 网页标签页已被关闭，请重新发送';
            t.updatedAt = Date.now();
            log(`[WebBrain] 绑定页签关闭，中止任务: requestId=${t.requestId} session=${t.sessionId}`);
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      const task = body.requestId ? webTasks.get(body.requestId) : null;
      // 只接收当前这一步的上报：迟到的上一步上报、残留旧脚本的上报、任务已结束后的上报都丢弃，避免串步/覆盖
      const isStaleReport =
        task &&
        ((typeof body.step === 'number' && body.step !== task.step) ||
          task.status === 'queued' ||
          task.status === 'completed' ||
          task.status === 'error' ||
          task.runningTools);
      if (task && isStaleReport) {
        return sendJson(res, 200, { ok: true, ignored: true });
      }
      if (task && task.status !== 'cancelled') {
        task.lastReportAt = Date.now();
        if (body.status === 'accepted') {
          task.ackAt = Date.now();
          task.lastProgressAt = Date.now();
          return sendJson(res, 200, { ok: true });
        }
        if (body.status === 'sent') {
          task.ackAt = task.ackAt || Date.now();
          task.sentAt = Date.now();
          task.images = null;
          task.lastProgressAt = Date.now();
          if (
            typeof body.webChatUrl === 'string' &&
            /^https:\/\/gemini\.google\.com\/app\/[a-zA-Z0-9_-]+/i.test(body.webChatUrl)
          ) {
            task.webChatUrl = body.webChatUrl;
            registerSessionMeta({ sessionId: task.sessionId, shortSid: task.shortSid, webChatUrl: body.webChatUrl });
          }
          return sendJson(res, 200, { ok: true });
        }
        if (!task.sentAt && (body.status === 'completed' || body.text || body.thoughts)) {
          task.sentAt = Date.now();
        }
        if (typeof body.activelyGenerating === 'boolean') {
          task.activelyGenerating = body.activelyGenerating;
        }
        if (body.webCursor && body.webCursor.cId) {
          task.webCursor = body.webCursor;
        }
        if (
          typeof body.webChatUrl === 'string' &&
          /^https:\/\/gemini\.google\.com\/app\/[a-zA-Z0-9_-]+/i.test(body.webChatUrl)
        ) {
          task.webChatUrl = body.webChatUrl;
          registerSessionMeta({ sessionId: task.sessionId, shortSid: task.shortSid, webChatUrl: body.webChatUrl });
        }
        if (typeof body.text === 'string') {
          if (body.text && body.text !== task.currentStepText) {
            task.lastProgressAt = Date.now();
          }
          task.currentStepText = body.text;
          task.text = task.accumulatedPrefixText + body.text;
          const trimmedText = body.text.trim();
          if (
            trimmedText &&
            !isCannedRefusalReply(trimmedText) &&
            !isTransientErrorReply(trimmedText) &&
            body.text.length >= (task.bestStepText || '').length
          ) {
            task.bestStepText = body.text;
          }
        }
        if (typeof body.bestStreamText === 'string' && body.bestStreamText.trim()) {
          const streamCand = body.bestStreamText;
          if (
            !isCannedRefusalReply(streamCand) &&
            !isTransientErrorReply(streamCand) &&
            streamCand.length >= (task.bestStepText || '').length
          ) {
            task.bestStepText = streamCand;
          }
        }
        if (typeof body.thoughts === 'string' && body.thoughts.trim()) {
          if (body.thoughts !== task.thoughts) {
            task.lastProgressAt = Date.now();
          }
          task.thoughts = body.thoughts;
        }
        if (body.error) {
          if (body.retryable && !body.limitNotice && (task.retryAttempt || 0) < 2) {
            task.retryAttempt = (task.retryAttempt || 0) + 1;
            task.status = 'queued';
            task.dispatched = false;
            task.ackAt = 0;
            task.sentAt = 0;
            task.activelyGenerating = false;
            task.currentStepText = '';
            task.bestStepText = '';
            task.text = task.accumulatedPrefixText.replace(/\n\n$/, '');
            task.nextDispatchAt = Date.now() + 2000 * task.retryAttempt;
            task.lastProgressAt = Date.now();
            task.updatedAt = Date.now();
            log(
              `[WebBrain] 浏览器上报可重试异常 (${body.error})，自动重试当前步 (retry=${task.retryAttempt}/2): requestId=${task.requestId} step=${task.step + 1}`
            );
            return sendJson(res, 200, { ok: true, retryingStep: true });
          }
          task.error =
            typeof body.step === 'number'
              ? body.error
              : `${body.error}（检测到旧版扩展脚本：请在 chrome://extensions 刷新扩展，并按 F5 刷新所有 Gemini 页签）`;
          task.status = 'error';
          return sendJson(res, 200, { ok: true });
        }

        if (body.status === 'streaming') {
          if (task.sentAt) {
            task.status = 'streaming';
          }
          task.updatedAt = Date.now();
          const mcpInFlight = (task.mcpInFlight || 0) > 0;
          const mcpHoldUntil = task.lastMcpActivityAt ? task.lastMcpActivityAt + 12000 : 0;
          return sendJson(res, 200, { ok: true, mcpInFlight, mcpHoldUntil });
        }

        if (body.status === 'completed') {
          // 防误判完成：原生 MCP 工具正在执行或刚返回结果（Gemini 正准备继续输出）时，通知扩展继续等待
          const mcpInFlight = (task.mcpInFlight || 0) > 0;
          const mcpJustFinished = Boolean(task.lastMcpActivityAt && Date.now() - task.lastMcpActivityAt < 6500);
          if (task.toolTransport === 'mcp' && (mcpInFlight || mcpJustFinished)) {
            task.status = 'streaming';
            task.lastProgressAt = Date.now();
            task.updatedAt = Date.now();
            return sendJson(res, 200, {
              ok: true,
              holdForMcp: true,
              mcpInFlight,
              mcpHoldUntil: Date.now() + 15000,
            });
          }
          let stepReply = task.currentStepText || '';
          log(
            `[WebBrain] 浏览器完成第 ${task.step + 1} 步生成: requestId=${body.requestId} cursor=${task.webCursor?.cId || ''} len=${stepReply.length}`
          );
          recordWebUsageEvent({
            ts: Date.now(),
            model: task.isSubagent
              ? task.webModel || body.currentModelLabel || ''
              : webModelState.currentLabel || task.webModel || '',
            promptChars: String(task.currentStepPrompt || '').length,
            replyChars: stepReply.length,
          });

          const rawIsRefusalOrErr = isCannedRefusalReply(stepReply) || isTransientErrorReply(stepReply);
          if (rawIsRefusalOrErr && task.bestStepText) {
            const candidate = task.bestStepText;
            if (isCompleteLongAnswerForRescue(candidate)) {
              log(`[WebBrain] 从网页后置异常/拦截前抢救出已流式生成的完整长回答: requestId=${task.requestId} step=${task.step + 1}`);
              stepReply = candidate;
              task.currentStepText = candidate;
              task.text = task.accumulatedPrefixText + candidate;
            }
          }

          const isEmptyReply = !stepReply.trim();
          const isTransientErr = isTransientErrorReply(stepReply);
          if ((isTransientErr || isEmptyReply) && !body.limitNotice && (task.transientErrorRetries || 0) < 2) {
            task.transientErrorRetries = (task.transientErrorRetries || 0) + 1;
            const briefErr = isEmptyReply ? '空白回复' : stepReply.trim().slice(0, 120);
            const backoffMs = task.transientErrorRetries === 1 ? 2500 : 4500;
            log(
              `[WebBrain] 检测到网页端临时错误/空回复 (${briefErr})，${Math.round(backoffMs / 1000)}s 后自动重试 (${task.transientErrorRetries}/2): requestId=${task.requestId} step=${task.step + 1}`
            );
            task.currentStepText = '';
            task.bestStepText = '';
            task.text = task.accumulatedPrefixText.replace(/\n\n$/, '');
            if (!(task.step === 0 && !task.webChatUrl)) {
              task.currentStepPrompt = '刚才网页端返回了临时系统错误，请重新回答我上一条消息（如需查阅工作区请直接调用原生 MCP 工具）。';
            }
            task.step += 1;
            task.retryAttempt = 0;
            task.ackAt = 0;
            task.sentAt = 0;
            task.activelyGenerating = false;
            task.status = 'queued';
            task.dispatched = false;
            task.nextDispatchAt = Date.now() + backoffMs;
            task.lastProgressAt = Date.now();
            task.updatedAt = Date.now();
            return sendJson(res, 200, { ok: true, retryingTransientError: true });
          }

          const isRefusal = isCannedRefusalReply(stepReply);
          if (task.toolTransport === 'mcp' && isRefusal && (task.refusalRetries || 0) < 2) {
            task.everRefused = true;
            task.refusalRetries = (task.refusalRetries || 0) + 1;
            const retryIdx = task.refusalRetries;
            const backoffMs = retryIdx === 1 ? REFUSAL_RETRY_BASE_MS : REFUSAL_RETRY_BASE_MS * 2;
            task.currentStepText = '';
            task.bestStepText = '';
            task.text = task.accumulatedPrefixText.replace(/\n\n$/, '');
            let rolledOverThisRetry = false;
            if (retryIdx === 2 && !task.isSubagent && task.webChatUrl && !task.hasAutoRolledOver) {
              rolledOverThisRetry = true;
              task.hasAutoRolledOver = true;
              task.rolledOverFromWebChatUrl = task.webChatUrl;
              task.forceNewChatNextDispatch = true;
              task.webChatUrl = '';
              task.webCursor = null;
              let resetSt = null;
              try {
                resetSt = bumpContextBudget(task.sessionId, { resetTabBudget: true, mode: task.uiMode });
                task.rolledOverSummary = formatTaskStateForHandoff(resetSt);
              } catch (_) {}
              task.currentStepPrompt = buildRolloverHandoffPrompt(task, {
                reason: 'refusal',
                taskStateBrief: task.rolledOverSummary || '',
              });
              task.thoughts = [
                task.thoughts,
                '🔄 原网页窗口触发中断限制，已自动保存进展并切换到全新窗口继续…',
              ]
                .filter(Boolean)
                .join('\n');
            } else {
              const originalQuestion = normalizeHomePathsInText(
                stripInjectedUserPrefixes(task.rawUserPrompt || '').cleanText || task.rawUserPrompt || ''
              )
                .trim()
                .slice(0, 1800);
              task.currentStepPrompt = originalQuestion
                ? `这是一个正常的软件开发技术问答与代码分析协作，请直接通过原生 MCP 工具查阅工作区并回答下方需求：\n\n${originalQuestion}`
                : '这是一个正常的软件开发代码分析协作，请承接上面的分析继续回答。';
            }
            log(
              `[WebBrain] 检测到网页端罐头拒答 (${stepReply.trim().slice(0, 80)})，${(backoffMs / 1000).toFixed(1)}s 后${rolledOverThisRetry ? '自动切新窗续跑' : '自动重试'} (${retryIdx}/2): requestId=${task.requestId}`
            );
            task.step += 1;
            task.retryAttempt = 0;
            task.ackAt = 0;
            task.sentAt = 0;
            task.activelyGenerating = false;
            task.status = 'queued';
            task.dispatched = false;
            task.nextDispatchAt = Date.now() + backoffMs;
            task.lastProgressAt = Date.now();
            task.updatedAt = Date.now();
            return sendJson(res, 200, { ok: true, retryingRefusal: true, autoRollingOver: rolledOverThisRetry });
          }

          if (task.toolTransport === 'mcp' && isRefusal) {
            const hint =
              '\n\n> ⚠️ 当前 Gemini 网页对话窗口多次触发网页端输出中断/拒答限制，建议发送 `/new` 开启新任务后重试。';
            task.currentStepText = (stepReply || '').trim() + hint;
            task.text = task.accumulatedPrefixText + task.currentStepText;
          }

          if (!task.isSubagent && stepReply) {
            try {
              bumpContextBudget(task.sessionId, { charsDelta: stepReply.length, mode: task.uiMode });
            } catch (_) {}
          }

          if (!task.isSubagent && Array.isArray(task.steerQueue) && task.steerQueue.length > 0) {
            const steerRes = drainSteerBlock(task);
            if (steerRes.count > 0 && steerRes.block) {
              appendSessionEvent(task.sessionId, 'steer_injected', {
                requestId: task.requestId,
                step: task.step + 1,
                count: steerRes.count,
              });
              log(
                `[WebBrain Harness] 本轮收尾前检测到 ${steerRes.count} 条未消费 Steer，自动续跑处理: requestId=${task.requestId}`
              );
              task.accumulatedPrefixText = task.text ? task.text + '\n\n' : '';
              task.currentStepText = '';
              task.bestStepText = '';
              task.step += 1;
              task.retryAttempt = 0;
              task.ackAt = 0;
              task.sentAt = 0;
              task.activelyGenerating = false;
              task.currentStepPrompt =
                steerRes.block +
                '\n\n请立即按上述用户中途补充/纠偏指令继续处理：如需查证或修改请直接调用原生 MCP 工作区工具，否则请直接给出更新后的回复。';
              task.status = 'queued';
              task.dispatched = false;
              task.lastProgressAt = Date.now();
              task.updatedAt = Date.now();
              return sendJson(res, 200, { ok: true, continuingWithSteer: true });
            }
          }

          task.status = 'completed';
          task.updatedAt = Date.now();
          return sendJson(res, 200, {
            ok: true,
            turnCompleted: true,
            autoCloseTab: task.autoCloseTab !== false,
          });
        }
      }
      return sendJson(res, 200, { ok: true });
    }

    // 4. 在 VS Code 插件或悬浮窗中设置/切换网页端的模型与 Effort (/web-brain/set-model)
    if (req.method === 'POST' && pathname === '/web-brain/set-model') {
      const body = await readJsonBody(req);
      if (typeof body.model === 'string') {
        webModelState.desiredModel = body.model.trim();
        state.webModel = webModelState.desiredModel;
      }
      if (typeof body.effort === 'string') {
        webModelState.desiredEffort = body.effort.trim().toLowerCase();
        state.webEffort = webModelState.desiredEffort;
      }
      if (typeof body.backend === 'string') {
        state.backend = body.backend;
      }
      saveState();

      pendingBrowserCommandQueue.push({
        action: 'set_model',
        sessionId: body.sessionId ? String(body.sessionId) : '',
        webModel: webModelState.desiredModel,
        webEffort: '',
        webTaskMode: true,
        discover: Boolean(body.discover),
      });
      log(
        `[WebBrain] 请求切换网页端模型(任务模式): model="${webModelState.desiredModel}" discover=${Boolean(body.discover)}`
      );
      return sendJson(res, 200, { ok: true, webModelState });
    }

    // 4.1 主动同步/发现 Gemini 网页端当前账号可用模型列表 (/web-brain/models/sync)
    if (req.method === 'POST' && pathname === '/web-brain/models/sync') {
      if (!isBrowserOnline()) {
        return sendJson(res, 200, {
          ok: false,
          error: '未检测到在线的 Chrome 扩展（请确认 Chrome 已打开并已启用 Gemini Web Bridge 扩展）',
          webModelState,
        });
      }
      lastAutoModelSyncAt = Date.now();
      try {
        await enqueueBrowserOp(
          {
            action: 'set_model',
            webModel: '',
            webEffort: '',
            webTaskMode: true,
            discover: true,
          },
          16000
        );
        return sendJson(res, 200, { ok: true, webModelState });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err?.message || String(err),
          webModelState,
        });
      }
    }

    // 5. 发起 WebBrain 对话任务 (/web-brain/send)
    if (req.method === 'POST' && pathname === '/web-brain/send') {
      pruneOldWebTasks();
      const body = await readJsonBody(req);
      const rawPrompt = String(body.prompt || '').trim();
      if (!rawPrompt) return sendJson(res, 400, { ok: false, error: 'prompt 不能为空' });

      const taskCwd = body.cwd || state.cwd || DEFAULT_CWD;
      const uiMode = normalizeUiMode(body.uiMode);
      const modePolicy = getModePolicy(uiMode);
      const wantAgentTools = body.agentMode !== false;
      if (wantAgentTools && !mcpRelay.isOnline()) {
        return sendJson(res, 503, {
          ok: false,
          error:
            'Web MCP 隧道未连接：当前已精简为纯原生 MCP 模式，请先在 VS Code 中执行 /webmcp 开启并连接 Web MCP 隧道后再使用网页端模型。',
        });
      }
      const useNativeMcp = wantAgentTools;
      const toolTransport = useNativeMcp ? 'mcp' : 'none';
      const alreadyHasProtocol = /\[ZeroG Workspace:/.test(rawPrompt);
      const injectProtocol = body.injectProtocol !== false && useNativeMcp && !alreadyHasProtocol;
      const protocolOpts = {
        skillDirs: Array.isArray(body.skillDirs) ? body.skillDirs : undefined,
        rulesDir: typeof body.rulesDir === 'string' && body.rulesDir.trim() ? body.rulesDir.trim() : undefined,
        memoryDir: typeof body.memoryDir === 'string' && body.memoryDir.trim() ? body.memoryDir.trim() : undefined,
      };

      if (body.webModel) webModelState.desiredModel = String(body.webModel).trim();
      if (body.webEffort) webModelState.desiredEffort = String(body.webEffort).trim().toLowerCase();

      const requestId = `wb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const targetSessionId = String(body.sessionId || requestId);
      const shortSid = shortSidOf(targetSessionId);
      const newChat = Boolean(body.newChat);
      const rawMax = Number(body.maxSteps);

      const prevSessionMode = newChat ? null : sessionLastUiMode.get(targetSessionId);
      sessionLastUiMode.set(targetSessionId, uiMode);
      if (newChat) {
        autoBootstrappedBoundSessions.delete(targetSessionId);
      }

      const modeChangeNotice =
        !injectProtocol && prevSessionMode && prevSessionMode !== uiMode
          ? buildModeChangeNotice(prevSessionMode, uiMode)
          : '';
      let preservedTaskBrief = '';
      if (useNativeMcp && injectProtocol && body.preserveTaskState) {
        try {
          preservedTaskBrief = formatTaskStateForHandoff(loadTaskState(targetSessionId, uiMode));
        } catch (_) {}
      }
      // 仅保留单行轻量级会话锚点 [ZeroG Workspace: sid=... | cwd=... | mode=...]，所有规则/技能/扩展 MCP 统一由 MCP 首调自动注入
      const anchoredSid = formatAnchoredSid(shortSid);
      const firstPrompt = useNativeMcp
        ? injectProtocol
          ? `${buildMcpSessionAnchor(taskCwd, shortSid, uiMode, {
              taskStateBrief: preservedTaskBrief,
            })}\n\n${rawPrompt}`
          : modeChangeNotice
            ? `[ZeroG Workspace: sid=${anchoredSid} | cwd=${toDisplayPath(taskCwd)} | mode=${uiMode}]\n${modeChangeNotice}\n---\n\n${rawPrompt}`
            : `[ZeroG Workspace: sid=${anchoredSid} | mode=${uiMode}]\n---\n\n${rawPrompt}`
        : rawPrompt;

      registerSessionMeta({
        sessionId: targetSessionId,
        shortSid,
        cwd: taskCwd,
        uiMode,
        webChatUrl: newChat ? '' : String(body.webChatUrl || ''),
        requestId,
      });
      try { mcpRelay.syncMeta({ cwd: toDisplayPath(taskCwd) }); } catch (_) {}

      // 精确同步本地会话上下文预算：
      // - newChat 且 preserveTaskState（如 /compact 切新窗）仅清零当前窗口预算，保留长期 goal/plan/touchedFiles；
      // - 纯新会话 newChat 清空任务状态机；
      // - 每轮用户输入（无论是否触发工具调用）均计入 turnCount 与 approxChars，并自动回填缺失的 goal。
      try {
        if (newChat) {
          if (body.preserveTaskState) {
            bumpContextBudget(targetSessionId, {
              resetTabBudget: true,
              countRollover: Boolean(body.countRollover),
              mode: uiMode,
            });
          } else {
            resetTaskStateForNewChat(targetSessionId, uiMode);
          }
        }
        const strippedGoal = stripInjectedUserPrefixes(rawPrompt).cleanText || rawPrompt;
        const lazyUserMatch = strippedGoal.match(/以下是用户在新窗口中的最新请求：\s*\n+([\s\S]+)$/);
        const effectiveGoalText = lazyUserMatch ? lazyUserMatch[1].trim() : strippedGoal.trim();
        if (effectiveGoalText && !/^【上下文压缩交接】/.test(effectiveGoalText)) {
          ensureTaskGoal(targetSessionId, effectiveGoalText, uiMode);
        }
        bumpContextBudget(targetSessionId, {
          turnDelta: 1,
          charsDelta: firstPrompt.length,
          mode: uiMode,
        });
      } catch (_) {}

      // 若同一对话栏此前有残留未结任务，仅替换清理本会话的旧任务（含其派生子代理），避免阻塞本会话新消息且不影响其它对话栏
      if (body.sessionId) {
        for (const oldTask of webTasks.values()) {
          if (
            oldTask.sessionId === targetSessionId &&
            (oldTask.status === 'queued' || oldTask.status === 'dispatched' || oldTask.status === 'streaming')
          ) {
            cancelWebTaskTree(oldTask);
            oldTask.cancelDispatched = true;
          }
        }
      }

      const task = {
        requestId,
        sessionId: targetSessionId,
        shortSid,
        toolTransport,
        webTaskMode: wantAgentTools,
        mcpInFlight: 0,
        mcpCallCount: 0,
        lastMcpActivityAt: 0,
        isSubagent: false,
        parentRequestId: '',
        uiMode,
        readOnly: Boolean(modePolicy.readOnly),
        childRequestIds: new Set(),
        cwd: taskCwd,
        protocolOpts,
        rawUserPrompt: rawPrompt,
        newChat,
        webChatUrl: newChat ? '' : String(body.webChatUrl || ''),
        webCursor: newChat ? null : body.webCursor || null,
        autoCloseTab: body.autoCloseTab !== false,
        serverReAct: false,
        maxSteps: rawMax > 0 ? rawMax : 0, // 0 表示无步数上限
        step: 0,
        images: Array.isArray(body.images)
          ? body.images
              .filter((im) => im && im.data)
              .slice(0, 4)
              .map((im) => ({ name: im.name || 'image.png', mimeType: im.mimeType || 'image/png', data: im.data }))
          : null,
        webModel: body.webModel ? String(body.webModel).trim() : '',
        webEffort: wantAgentTools ? '' : body.webEffort ? String(body.webEffort).trim().toLowerCase() : '',
        currentStepPrompt: firstPrompt,
        accumulatedPrefixText: '',
        currentStepText: '',
        bestStepText: '',
        lastToolResultText: '',
        lastCallSig: '',
        sameCallStreak: 0,
        refusalRetries: 0,
        everRefused: false,
        forceNewChatNextDispatch: false,
        hasAutoRolledOver: false,
        proactiveRolledOver: false,
        proactiveRolloverCount: 0,
        rolledOverFromWebChatUrl: '',
        rolledOverSummary: '',
        steerQueue: [],
        loopGuard: createLoopGuardState(),
        pendingApproval: null,
        planEntries: toClientPlanEntries(loadTaskState(targetSessionId, uiMode)),
        falseLimitRetries: 0,
        text: '',
        thoughts: '',
        tools: [],
        status: 'queued',
        error: null,
        dispatched: false,
        sentAt: 0,
        wasDispatchedBeforeCancel: false,
        cancelDispatched: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      webTasks.set(requestId, task);
      appendSessionEvent(targetSessionId, 'turn_start', {
        requestId,
        mode: uiMode,
        newChat,
        model: task.webModel || webModelState.desiredModel || '',
      });
      log(
        `[WebBrain] 新任务 requestId=${requestId} transport=${toolTransport} sid=${shortSid} mode=${uiMode} cursor=${task.webCursor?.cId || 'new'} newChat=${newChat} model=${task.webModel || webModelState.desiredModel}`
      );
      return sendJson(res, 200, {
        ok: true,
        requestId,
        shortSid,
        toolTransport,
        webMcpOnline: mcpRelay.isOnline(),
        browserOnline: isBrowserOnline(),
        webModelState,
      });
    }

    // 6. 轮询 WebBrain 任务进度 (/web-brain/poll)
    if (req.method === 'GET' && pathname === '/web-brain/poll') {
      const reqId = parsedUrl.searchParams.get('requestId');
      const task = reqId ? webTasks.get(reqId) : null;
      if (!task) {
        return sendJson(res, 404, { ok: false, error: '未找到对应的 WebBrain 任务' });
      }
      let contextBudget = null;
      if (!task.isSubagent && task.sessionId) {
        try {
          contextBudget = getContextBudgetSnapshot(loadTaskState(task.sessionId, task.uiMode));
        } catch (_) {}
      }
      return sendJson(res, 200, {
        ok: true,
        requestId: task.requestId,
        status: task.status,
        step: task.step,
        text: task.text,
        thoughts: task.thoughts,
        tools: task.tools,
        webChatUrl: task.webChatUrl || '',
        webCursor: task.webCursor || null,
        autoRolledOver: Boolean(task.hasAutoRolledOver || task.proactiveRolledOver),
        proactiveRolledOver: Boolean(task.proactiveRolledOver),
        rolledOverFromWebChatUrl: task.rolledOverFromWebChatUrl || '',
        rolledOverSummary: task.rolledOverSummary || '',
        contextBudget: task.webTaskMode ? null : contextBudget,
        planEntries: Array.isArray(task.planEntries) ? task.planEntries : [],
        pendingApproval: task.pendingApproval || null,
        steerQueueCount: Array.isArray(task.steerQueue) ? task.steerQueue.length : 0,
        error: task.error,
        toolTransport: task.toolTransport || 'mcp',
        shortSid: task.shortSid || '',
        mcpInFlight: (task.mcpInFlight || 0) > 0,
        mcpCallCount: task.mcpCallCount || 0,
        webMcpOnline: mcpRelay.isOnline(),
        browserOnline: isBrowserOnline(),
        webModelState,
      });
    }

    // 6.0a 查询当前会话的 Web 上下文预算与任务状态快照 (/web-brain/context-budget)
    if (req.method === 'GET' && pathname === '/web-brain/context-budget') {
      const sid = String(parsedUrl.searchParams.get('sessionId') || '').trim();
      if (!sid) return sendJson(res, 400, { ok: false, error: 'sessionId 不能为空' });
      const st = loadTaskState(sid);
      return sendJson(res, 200, {
        ok: true,
        sessionId: sid,
        contextBudget: getContextBudgetSnapshot(st),
        taskState: {
          goal: st.goal || '',
          plan: st.plan || [],
          touchedFiles: st.touchedFiles || [],
          keyFindings: st.keyFindings || [],
        },
        browserOnline: isBrowserOnline(),
      });
    }

    // 6.0b 重置指定会话的当前网页窗口上下文预算 (/web-brain/context-budget/reset)
    if (req.method === 'POST' && pathname === '/web-brain/context-budget/reset') {
      const body = await readJsonBody(req).catch(() => ({}));
      const sid = String(body.sessionId || '').trim();
      if (!sid) return sendJson(res, 400, { ok: false, error: 'sessionId 不能为空' });
      const st = body.clearTaskState
        ? resetTaskStateForNewChat(sid, normalizeUiMode(body.uiMode))
        : bumpContextBudget(sid, {
            resetTabBudget: true,
            countRollover: Boolean(body.countRollover),
            mode: body.uiMode ? normalizeUiMode(body.uiMode) : undefined,
          });
      return sendJson(res, 200, {
        ok: true,
        sessionId: sid,
        contextBudget: getContextBudgetSnapshot(st),
      });
    }

    // 6.0c 轻量模型语义压缩端点 (/web-brain/summarize-compact)：用低成本后台页签提炼结构化交接摘要，不占主模型额度
    if (req.method === 'POST' && pathname === '/web-brain/summarize-compact') {
      const body = await readJsonBody(req).catch(() => ({}));
      const result = await runWebCompactSummarizer({
        sessionId: String(body.sessionId || ''),
        cwd: body.cwd || state.cwd || DEFAULT_CWD,
        sourceText: String(body.sourceText || ''),
        focus: String(body.focus || ''),
        targetMaxChars: Number(body.targetMaxChars || 6500),
        model: String(body.model || ''),
        timeoutMs: Number(body.timeoutMs || 45000),
      });
      return sendJson(res, 200, result);
    }

    // 6.1 网页端用量（本机记账 + 限额提示）
    if (req.method === 'GET' && pathname === '/web-brain/usage') {
      return sendJson(res, 200, { ok: true, ...summarizeWebUsage() });
    }

    // 6.2 请浏览器重新读取 gemini.google.com/usage（最少间隔 60s，避免频繁开页）
    if (req.method === 'POST' && pathname === '/web-brain/usage/refresh') {
      const now = Date.now();
      const queued = isBrowserOnline() && now - lastUsageRefreshAt >= 60000;
      if (queued) {
        lastUsageRefreshAt = now;
        pendingBrowserCommandQueue.push({ action: 'refresh_usage' });
        log('[WebBrain] 请求浏览器刷新网页用量页');
      }
      return sendJson(res, 200, { ok: true, queued, browserOnline: isBrowserOnline() });
    }

    // 7. 取消 WebBrain 任务 (/web-brain/cancel) —— 严格按 requestId / sessionId 精确取消（并级联取消其子代理），绝不连带取消其它正在运行的网页会话
    if (req.method === 'POST' && pathname === '/web-brain/cancel') {
      const body = await readJsonBody(req).catch(() => ({}));
      let cancelledCount = 0;

      if (body.requestId && webTasks.has(body.requestId)) {
        cancelledCount += cancelWebTaskTree(webTasks.get(body.requestId));
      } else if (body.sessionId) {
        const sid = String(body.sessionId);
        for (const t of webTasks.values()) {
          if (t.sessionId === sid) cancelledCount += cancelWebTaskTree(t);
        }
      } else if (body.all === true) {
        for (const t of webTasks.values()) {
          cancelledCount += cancelWebTaskTree(t);
        }
      }
      log(
        `[WebBrain] 取消任务: requestId=${body.requestId || '-'} session=${body.sessionId || '-'} cancelled=${cancelledCount}`
      );
      return sendJson(res, 200, { ok: true, cancelledCount });
    }

    // 7.0a 运行中插话纠偏 (/web-brain/steer)
    if (req.method === 'POST' && pathname === '/web-brain/steer') {
      const body = await readJsonBody(req).catch(() => ({}));
      const message = String(body.message || body.prompt || '').trim();
      if (!message) return sendJson(res, 400, { ok: false, error: 'steer message 不能为空' });
      let targetTask = body.requestId ? webTasks.get(String(body.requestId)) : null;
      if (!targetTask && body.sessionId) {
        const sid = String(body.sessionId);
        for (const t of webTasks.values()) {
          if (!t.isSubagent && t.sessionId === sid && (t.status === 'queued' || t.status === 'dispatched' || t.status === 'streaming')) {
            targetTask = t;
          }
        }
      }
      if (!targetTask || (targetTask.status !== 'queued' && targetTask.status !== 'dispatched' && targetTask.status !== 'streaming')) {
        return sendJson(res, 404, { ok: false, error: '当前没有可插话的运行中 Web 任务' });
      }
      const entry = enqueueSteer(targetTask, message);
      appendSessionEvent(targetTask.sessionId, 'steer_enqueued', {
        requestId: targetTask.requestId,
        steerId: entry?.id,
        preview: message.slice(0, 120),
      });
      log(`[WebBrain Harness] 收到运行中 Steer requestId=${targetTask.requestId} queued=${targetTask.steerQueue.length}`);
      return sendJson(res, 200, {
        ok: true,
        requestId: targetTask.requestId,
        steerId: entry?.id || '',
        queuedCount: targetTask.steerQueue.length,
      });
    }

    // 7.0b Ask 模式写操作审批决议 (/web-brain/approve)
    if (req.method === 'POST' && pathname === '/web-brain/approve') {
      const body = await readJsonBody(req).catch(() => ({}));
      const approvalId = String(body.approvalId || '').trim();
      const resolver = approvalId ? pendingApprovalResolvers.get(approvalId) : null;
      if (!resolver) {
        return sendJson(res, 404, { ok: false, error: '审批请求不存在或已过期' });
      }
      const decision = String(body.decision || 'deny').trim().toLowerCase();
      const enableAutoMode = Boolean(body.enableAutoMode);
      if (enableAutoMode && resolver.task) {
        resolver.task.uiMode = 'auto';
        resolver.task.readOnly = false;
        sessionLastUiMode.set(resolver.task.sessionId, 'auto');
      }
      appendSessionEvent(resolver.task?.sessionId, 'approval_resolved', {
        requestId: resolver.task?.requestId,
        approvalId,
        decision,
        enableAutoMode,
      });
      resolver.finish({ decision: decision === 'allow' || enableAutoMode ? 'allow' : 'deny' });
      log(`[WebBrain Harness] 审批决议 approvalId=${approvalId} decision=${decision} auto=${enableAutoMode}`);
      return sendJson(res, 200, { ok: true, approvalId, decision });
    }

    // 7.1 读取 Gemini 网页端侧边栏最近历史对话列表 (/web-brain/conversations)
    if (req.method === 'GET' && pathname === '/web-brain/conversations') {
      if (!isBrowserOnline()) {
        return sendJson(res, 200, {
          ok: false,
          error: '未检测到在线的 Chrome 扩展（请确认 Chrome 已打开并已启用 Gemini Web Bridge 扩展）',
          conversations: [],
        });
      }
      const rep = await enqueueBrowserOp({ action: 'list_conversations' }, 22000);
      const list = Array.isArray(rep?.webConversationsList) ? rep.webConversationsList : [];
      log(`[WebBrain] 读取网页历史会话列表成功: count=${list.length}`);
      return sendJson(res, 200, { ok: true, conversations: list });
    }

    // 7.2 拉取指定 Gemini 网页历史对话完整轮次并可选自动关闭页签 (/web-brain/fetch-conversation)
    if (req.method === 'POST' && pathname === '/web-brain/fetch-conversation') {
      if (!isBrowserOnline()) {
        return sendJson(res, 400, {
          ok: false,
          error: '未检测到在线的 Chrome 扩展（请确认 Chrome 已打开并已启用 Gemini Web Bridge 扩展）',
        });
      }
      const body = await readJsonBody(req);
      const rawInput = String(body.webChatUrl || body.chatId || '').trim();
      const cidMatch = rawInput.match(/\/app\/([a-zA-Z0-9_-]{8,})/) || rawInput.match(/^([a-zA-Z0-9_-]{10,32})$/);
      if (!cidMatch) {
        return sendJson(res, 400, {
          ok: false,
          error: '请提供有效的 Gemini 网页对话链接（如 https://gemini.google.com/app/<id>）',
        });
      }
      const targetUrl = `https://gemini.google.com/app/${cidMatch[1]}`;
      const closeAfter = body.closeAfter !== false;
      log(`[WebBrain] 请求拉取网页对话记录: url=${targetUrl} closeAfter=${closeAfter}`);
      const rep = await enqueueBrowserOp(
        { action: 'fetch_conversation', webChatUrl: targetUrl, closeAfter },
        38000
      );
      if (!rep?.fetchedConversation) {
        return sendJson(res, 500, { ok: false, error: rep?.error || '未能从网页提取到对话内容' });
      }
      const normalized = normalizePulledWebConversation(rep.fetchedConversation);
      log(
        `[WebBrain] 网页对话拉取完成: chatId=${normalized.chatId} title="${normalized.title}" turns=${normalized.turns.length}`
      );
      return sendJson(res, 200, { ok: true, conversation: normalized });
    }

    // 7.3 关闭指定会话绑定的浏览器 Gemini 窗口 (/web-brain/close-tab)
    if (req.method === 'POST' && pathname === '/web-brain/close-tab') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (isBrowserOnline() && (body.sessionId || body.webChatUrl || body.all)) {
        pendingBrowserCommandQueue.push({
          action: 'close_tab',
          sessionId: String(body.sessionId || ''),
          webChatUrl: String(body.webChatUrl || ''),
          all: Boolean(body.all),
        });
        log(`[WebBrain] 请求自动关闭网页标签页: session=${body.sessionId || '-'} url=${body.webChatUrl || '-'}`);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/new') {
      const body = await readJsonBody(req);
      const sid = await acpBridge.ensureSession(body.cwd || state.cwd, true);
      return sendJson(res, 200, { ok: true, sessionId: sid, cwd: state.cwd });
    }

    if (req.method === 'POST' && pathname === '/cancel') {
      acpBridge.cancelCurrent();
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    log(`请求异常 [${req.method} ${pathname}]: ${err.message}`);
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  if (PORT === 18765) {
    try {
      fs.writeFileSync(path.join(DIR, 'bridge.pid'), String(process.pid), 'ascii');
    } catch {}
  }
  mcpRelay.start();
  log(`Gemini Web 双向桥接与原生 MCP 服务已启动: http://127.0.0.1:${PORT} (PID=${process.pid}, 工作区: ${state.cwd})`);
});
