/**
 * ZeroG Harness Programmatic Tool Calling Sandbox (`execute_script`).
 *
 * Inspired by Hermes Agent's `execute_code`:
 * - Collapses multi-step search/read/filter/patch loops into a single remote MCP turn.
 * - Intermediate tool outputs stay on the local machine; only final stdout returns to the LLM.
 * - Supports both `javascript` (Node.js async script, zero extra install required) and `python`
 *   (auto-generated `zerog_tools.py` RPC module).
 * - Scrubs secret environment variables, enforces tool whitelists, call caps, timeouts, and
 *   delegates every RPC tool call through ZeroG's active mode permission guard.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const SECRET_ENV_KEY_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|PASSWD|AUTH|COOKIE|SESSION|RELAY|PRIVATE)/i;

const READ_RPC_TOOLS = new Set([
  'read_file',
  'list_dir',
  'find_files',
  'search_code',
  'git_status',
  'git_diff',
  'git_log',
  'get_context',
  'ws_info',
]);

const WRITE_RPC_TOOLS = new Set([
  'edit_file',
  'write_file',
  'undo_edit',
]);

function buildScrubbedEnv(extraEnv = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SECRET_ENV_KEY_RE.test(k)) continue;
    clean[k] = v;
  }
  clean.PYTHONIOENCODING = 'utf-8';
  clean.PYTHONUNBUFFERED = '1';
  return { ...clean, ...extraEnv };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (IS_WIN) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      killer.on('error', () => {
        try { child.kill('SIGKILL'); } catch (_) {}
      });
    } catch (_) {
      try { child.kill('SIGKILL'); } catch (_2) {}
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (_) {
      try { child.kill('SIGKILL'); } catch (_2) {}
    }
  }
}

function buildNodeRunnerSource(userCode) {
  return `
const http = require('node:http');

const RPC_PORT = Number(process.env.ZEROG_RPC_PORT || 0);
const RPC_TOKEN = String(process.env.ZEROG_RPC_TOKEN || '');

function rpcCall(tool, args = {}) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify({ tool, args: args || {} }), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: RPC_PORT,
        path: '/rpc',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Authorization: 'Bearer ' + RPC_TOKEN,
        },
        timeout: 45000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (parsed && parsed.rpcFatal) {
              reject(new Error(parsed.error || 'RPC call rejected'));
              return;
            }
            resolve(parsed);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('RPC tool call timed out'));
    });
    req.write(body);
    req.end();
  });
}

const tools = {
  call: rpcCall,
  read_file: (args) => rpcCall('read_file', typeof args === 'string' ? { path: args } : args),
  list_dir: (args) => rpcCall('list_dir', typeof args === 'string' ? { path: args } : (args || {})),
  find_files: (args) => rpcCall('find_files', typeof args === 'string' ? { pattern: args } : args),
  search_code: (args) => rpcCall('search_code', typeof args === 'string' ? { pattern: args } : args),
  git_status: (args) => rpcCall('git_status', args || {}),
  git_diff: (args) => rpcCall('git_diff', typeof args === 'string' ? { path: args } : (args || {})),
  git_log: (args) => rpcCall('git_log', args || {}),
  get_context: (args) => rpcCall('get_context', typeof args === 'string' ? { kind: args } : (args || {})),
  ws_info: () => rpcCall('ws_info', {}),
  edit_file: (args) => rpcCall('edit_file', args),
  write_file: (args) => rpcCall('write_file', args),
  undo_edit: (args) => rpcCall('undo_edit', typeof args === 'string' ? { path: args } : args),
};

// Top-level convenience aliases matching Hermes tool style
const {
  read_file,
  list_dir,
  find_files,
  search_code,
  git_status,
  git_diff,
  git_log,
  get_context,
  ws_info,
  edit_file,
  write_file,
  undo_edit,
} = tools;

(async () => {
${userCode}
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});
`;
}

function buildPythonStubSource() {
  return `import json
import os
import urllib.request

_PORT = int(os.environ.get("ZEROG_RPC_PORT", "0"))
_TOKEN = os.environ.get("ZEROG_RPC_TOKEN", "")

def call_tool(tool, args=None):
    payload = json.dumps({"tool": tool, "args": args or {}}).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{_PORT}/rpc",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {_TOKEN}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if isinstance(data, dict) and data.get("rpcFatal"):
        raise RuntimeError(data.get("error") or "RPC call rejected")
    return data

def read_file(path, startLine=1, endLine=None):
    args = {"path": path, "startLine": startLine}
    if endLine is not None:
        args["endLine"] = endLine
    return call_tool("read_file", args)

def list_dir(path=""):
    return call_tool("list_dir", {"path": path} if path else {})

def find_files(pattern, path=""):
    args = {"pattern": pattern}
    if path:
        args["path"] = path
    return call_tool("find_files", args)

def search_code(pattern, path="", glob="", maxCount=80):
    args = {"pattern": pattern, "maxCount": maxCount}
    if path:
        args["path"] = path
    if glob:
        args["glob"] = glob
    return call_tool("search_code", args)

def git_status(cwd=""):
    return call_tool("git_status", {"cwd": cwd} if cwd else {})

def git_diff(path="", staged=False, cwd=""):
    args = {"staged": bool(staged)}
    if path:
        args["path"] = path
    if cwd:
        args["cwd"] = cwd
    return call_tool("git_diff", args)

def git_log(limit=15, cwd=""):
    args = {"limit": limit}
    if cwd:
        args["cwd"] = cwd
    return call_tool("git_log", args)

def get_context(kind="all", query="", includeContent=False):
    return call_tool("get_context", {"kind": kind, "query": query, "includeContent": bool(includeContent)})

def ws_info():
    return call_tool("ws_info", {})

def edit_file(path, target, replacement, replaceAll=False):
    return call_tool("edit_file", {"path": path, "target": target, "replacement": replacement, "replaceAll": bool(replaceAll)})

def write_file(path, content, force=False):
    return call_tool("write_file", {"path": path, "content": content, "force": bool(force)})

def undo_edit(path):
    return call_tool("undo_edit", {"path": path})
`;
}

function formatHeadTailStdout(raw, maxInlineChars = 20000) {
  const s = String(raw || '');
  if (s.length <= maxInlineChars) return s;
  const headChars = Math.floor(maxInlineChars * 0.65);
  const tailChars = maxInlineChars - headChars - 120;
  return `${s.slice(0, headChars)}\n... [中间省略 ${s.length - headChars - tailChars} 字符 stdout] ...\n${s.slice(-tailChars)}`;
}

/**
 * Execute a programmatic tool-calling script locally.
 * @param {object} args - `{ code, language?, allowWrites?, maxToolCalls?, timeoutMs?, cwd? }`
 * @param {object} ctx  - `{ workCwd, allowWritesAllowed, invokeTool, isCancelled }`
 */
export async function executeProgrammaticScript(args = {}, ctx = {}) {
  const code = String(args.code || args.script || '').trim();
  if (!code) {
    return { ok: false, output: 'execute_script 缺少 code 参数' };
  }

  const langRaw = String(args.language || args.lang || 'javascript').trim().toLowerCase();
  const isPython = langRaw === 'python' || langRaw === 'py';
  const allowWrites = Boolean(args.allowWrites === true && ctx.allowWritesAllowed !== false);
  const maxToolCalls = Math.max(1, Math.min(60, Number(args.maxToolCalls || 40)));
  const timeoutMs = Math.max(3000, Math.min(70000, Number(args.timeoutMs || 45000)));
  const workCwd = ctx.workCwd || process.cwd();

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerog-exec-'));
  const rpcToken = crypto.randomBytes(24).toString('hex');
  let toolCallsMade = 0;
  const calledToolsSummary = [];

  const rpcServer = http.createServer(async (req, res) => {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${rpcToken}` || req.method !== 'POST' || req.url !== '/rpc') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ rpcFatal: true, error: 'Unauthorized RPC' }));
      return;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rpcFatal: true, error: 'Invalid JSON RPC payload' }));
        return;
      }

      const toolName = String(parsed.tool || '').trim();
      const toolArgs = parsed.args && typeof parsed.args === 'object' ? parsed.args : {};

      if (ctx.isCancelled?.()) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rpcFatal: true, error: 'Task cancelled by user' }));
        return;
      }

      if (toolCallsMade >= maxToolCalls) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rpcFatal: true, error: `Exceeded maxToolCalls limit (${maxToolCalls})` }));
        return;
      }

      const isReadTool = READ_RPC_TOOLS.has(toolName);
      const isWriteTool = WRITE_RPC_TOOLS.has(toolName);
      if (!isReadTool && !(isWriteTool && allowWrites)) {
        const msg = isWriteTool && !allowWrites
          ? `Tool "${toolName}" requires allowWrites=true on execute_script (and non-Plan mode)`
          : `Tool "${toolName}" is not permitted inside execute_script (allowed: ${[...READ_RPC_TOOLS, ...(allowWrites ? WRITE_RPC_TOOLS : [])].join(', ')})`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rpcFatal: true, error: msg }));
        return;
      }

      toolCallsMade += 1;
      calledToolsSummary.push(toolName);

      try {
        const resObj = await ctx.invokeTool(toolName, toolArgs);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: Boolean(resObj?.ok),
            output: String(resObj?.output || ''),
            ...(resObj?.readMeta ? { readMeta: resObj.readMeta } : {}),
            ...(resObj?.patchMeta ? { patchMeta: resObj.patchMeta } : {}),
          })
        );
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, output: `RPC error (${toolName}): ${err?.message || err}` }));
      }
    });
  });

  const t0 = Date.now();
  try {
    const rpcPort = await new Promise((resolve, reject) => {
      rpcServer.listen(0, '127.0.0.1', () => {
        const addr = rpcServer.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
      rpcServer.on('error', reject);
    });

    let cmd;
    let cmdArgs;
    const extraEnv = {
      ZEROG_RPC_PORT: String(rpcPort),
      ZEROG_RPC_TOKEN: rpcToken,
    };

    if (isPython) {
      fs.writeFileSync(path.join(stageDir, 'zerog_tools.py'), buildPythonStubSource(), 'utf8');
      const scriptPath = path.join(stageDir, 'runner.py');
      fs.writeFileSync(scriptPath, code + '\n', 'utf8');
      extraEnv.PYTHONPATH = process.env.PYTHONPATH ? `${stageDir}${path.delimiter}${process.env.PYTHONPATH}` : stageDir;
      cmd = IS_WIN ? 'python' : 'python3';
      cmdArgs = [scriptPath];
    } else {
      const scriptPath = path.join(stageDir, 'runner.cjs');
      fs.writeFileSync(scriptPath, buildNodeRunnerSource(code), 'utf8');
      cmd = process.execPath;
      const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10) || 0;
      cmdArgs = !allowWrites && nodeMajor >= 22
        ? ['--permission', '--allow-fs-read=*', scriptPath]
        : [scriptPath];
    }

    const execRes = await new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;

      let child;
      try {
        child = spawn(cmd, cmdArgs, {
          cwd: workCwd,
          windowsHide: true,
          detached: !IS_WIN,
          env: buildScrubbedEnv(extraEnv),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        return resolve({ code: -1, stdout: '', stderr: err?.message || String(err), timedOut: false });
      }

      const finish = (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: exitCode ?? 0, stdout, stderr, timedOut });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
        setTimeout(() => finish(-1), 300);
      }, timeoutMs);

      child.stdout?.on('data', (d) => {
        if (stdout.length < 64000) stdout += d.toString('utf8');
      });
      child.stderr?.on('data', (d) => {
        if (stderr.length < 16000) stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        stderr += `\n${err?.message || err}`;
        finish(-1);
      });
      child.on('close', (exitCode) => finish(exitCode));
    });

    const durationMs = Date.now() - t0;
    const outClean = formatHeadTailStdout(execRes.stdout.trim(), 20000);
    const errClean = execRes.stderr.trim().slice(0, 6000);
    const ok = !execRes.timedOut && execRes.code === 0;

    const header = `[execute_script · ${isPython ? 'python' : 'javascript'} | status=${
      execRes.timedOut ? 'timeout' : ok ? 'ok' : `exit_${execRes.code}`
    } | rpcCalls=${toolCallsMade}/${maxToolCalls} | ${durationMs}ms]`;

    const parts = [header];
    if (outClean) parts.push(outClean);
    if (!ok && errClean) parts.push(`[stderr]\n${errClean}`);
    if (!outClean && ok) parts.push('(脚本执行完成，无 stdout 输出；请在脚本中使用 console.log / print 输出汇总结果)');

    return {
      ok,
      toolCallsMade,
      calledTools: calledToolsSummary,
      durationMs,
      output: parts.join('\n'),
    };
  } finally {
    try { rpcServer.close(); } catch (_) {}
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch (_) {}
  }
}
