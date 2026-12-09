// Chatbot-Harness Steer Queue, Break-Loop Circuit Breaker & Audit Log
// 1. 运行中 Steer 插话队列：不中断当前 ReAct，下一轮工具回填顶部优先注入用户纠偏指令。
// 2. Break-Loop 熔断：检测连续编辑/工具失败或无效空转检索，注入强制止损指令。
// 3. Append-Only 审计日志：记录到 ~/.gemini/web-bridge/sessions/<sessionId>.events.jsonl。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeSessionKey } from './taskState.mjs';

const DEFAULT_SESSIONS_DIR = path.join(os.homedir(), '.gemini', 'web-bridge', 'sessions');

function getSessionsDir() {
  return process.env.WEB_BRIDGE_SESSIONS_DIR || DEFAULT_SESSIONS_DIR;
}

export function appendSessionEvent(sessionId, eventType, payload = {}) {
  if (!sessionId || !eventType) return;
  const dir = getSessionsDir();
  const file = path.join(dir, `${sanitizeSessionKey(sessionId)}.events.jsonl`);
  const record = {
    ts: new Date().toISOString(),
    type: String(eventType),
    ...payload,
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
  } catch {}
}

export function createLoopGuardState() {
  return {
    failureStreaks: {},
    noNewReadStreak: 0,
    seenReadTargets: new Set(),
    recentContextCalls: new Map(), // sig -> { count, at }
    triggeredCount: 0,
  };
}

function normalizeContextCallSignature(toolName, args = {}) {
  const t = String(toolName || '').trim();
  if (t === 'get_context') {
    const kind = String(args.kind || args.type || args.scope || 'all').trim().toLowerCase() || 'all';
    const query = String(args.query || args.filter || args.topic || '').trim().toLowerCase();
    const prompt = String(args.prompt || '').trim().toLowerCase().slice(0, 120);
    const includeContent = args.includeContent === true ? '1' : args.includeContent === false ? '0' : 'd';
    return `get_context:${kind}:${query}:${prompt}:${includeContent}`;
  }
  if (t === 'ws_info') {
    return 'ws_info';
  }
  return '';
}

/**
 * 原生 MCP 防重复上下文查询守卫：
 * 同一回合（或独立会话 3 分钟窗口）内对完全相同的 get_context / ws_info 重复调用达到 >=2 次时短路拦截，
 * 避免模型因长上下文或输出习惯陷入 10+ 次无效重复调用循环。
 */
export function checkDuplicateMcpContextCall(taskOrHolder, toolName, args = {}, { windowMs = 180000 } = {}) {
  const sig = normalizeContextCallSignature(toolName, args);
  if (!sig || !taskOrHolder) return { blocked: false, count: 0, message: '' };
  if (!taskOrHolder.loopGuard) taskOrHolder.loopGuard = createLoopGuardState();
  const lg = taskOrHolder.loopGuard;
  if (!(lg.recentContextCalls instanceof Map)) lg.recentContextCalls = new Map();

  const now = Date.now();
  const prev = lg.recentContextCalls.get(sig);
  if (prev && now - prev.at <= windowMs) {
    prev.count += 1;
    prev.at = now;
    lg.triggeredCount += 1;
    const desc = toolName === 'get_context'
      ? `get_context(kind="${String(args.kind || args.type || args.scope || 'all').trim() || 'all'}"${args.query ? `, query="${String(args.query).slice(0, 40)}"` : ''})`
      : 'ws_info()';
    return {
      blocked: true,
      count: prev.count,
      sig,
      message:
        `[Harness 防重复拦截] 本会话已返回过完全相同的 ${desc} 结果（第 ${prev.count} 次重复调用已拦截以节省上下文）。` +
        '请直接使用前文已获取的结果推进回答或代码操作；如需查看某条规则/技能正文，请传入具体 `query` + `includeContent: true`，或直接调用 `read_file` 读取目标文件路径。',
    };
  }
  lg.recentContextCalls.set(sig, { count: 1, at: now });
  if (lg.recentContextCalls.size > 40) {
    const oldestKey = lg.recentContextCalls.keys().next().value;
    if (oldestKey) lg.recentContextCalls.delete(oldestKey);
  }
  return { blocked: false, count: 1, sig, message: '' };
}

export function enqueueSteer(task, rawMessage) {
  const message = String(rawMessage || '').trim();
  if (!task || !message) return null;
  if (!Array.isArray(task.steerQueue)) task.steerQueue = [];
  const entry = {
    id: `steer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    message: message.slice(0, 2000),
    at: Date.now(),
  };
  task.steerQueue.push(entry);
  task.steerAckCount = (task.steerAckCount || 0) + 1;
  return entry;
}

export function drainSteerBlock(task) {
  if (!task || !Array.isArray(task.steerQueue) || !task.steerQueue.length) {
    return { count: 0, block: '', items: [] };
  }
  const items = task.steerQueue.splice(0, task.steerQueue.length);
  const body = items
    .map((it, idx) => (items.length > 1 ? `${idx + 1}. ${it.message}` : it.message))
    .join('\n');
  const block = [
    '### 用户中途补充指令（优先响应）',
    body,
    '请优先按上述补充指令调整接下来的排查或修改方向。',
  ].join('\n');
  return { count: items.length, block, items };
}

function makeFailureFingerprint(result) {
  const tool = String(result?.tool || 'unknown').trim();
  const target = String(
    result?.args?.Path || result?.args?.path || result?.args?.CommandLine || result?.title || ''
  )
    .replace(/\\/g, '/')
    .trim()
    .toLowerCase()
    .slice(0, 120);
  return `${tool}:${target || 'generic'}`;
}

function isEffectiveFailure(result) {
  if (!result) return false;
  if (result.ok === false) return true;
  if (result.tool === 'run_command' && /^命令执行结果.*\n\[Exit Code (?!0\b)/m.test(String(result.output || ''))) {
    return true;
  }
  return false;
}

/**
 * 评估本批工具结果是否触发 Break-Loop 熔断。
 * @returns {{ triggered: boolean, code: string, reason: string, directive: string }}
 */
export function evaluateBatchLoopGuard(task, batchResults = []) {
  if (!task) return { triggered: false, code: '', reason: '', directive: '' };
  if (!task.loopGuard) task.loopGuard = createLoopGuardState();
  const lg = task.loopGuard;
  const results = Array.isArray(batchResults) ? batchResults : [];
  if (!results.length) return { triggered: false, code: '', reason: '', directive: '' };

  let editFailHit = null;
  let genericFailHit = null;

  for (const r of results) {
    if (!r || r.cancelled) continue;
    const fp = makeFailureFingerprint(r);
    if (isEffectiveFailure(r)) {
      const next = (lg.failureStreaks[fp] || 0) + 1;
      lg.failureStreaks[fp] = next;
      if (r.tool === 'edit_file' && next >= 2) {
        editFailHit = { fp, count: next, title: r.title || fp };
      } else if (next >= 2) {
        genericFailHit = { fp, count: next, tool: r.tool, title: r.title || fp };
      }
    } else {
      lg.failureStreaks[fp] = 0;
    }
  }

  const READ_TOOLS = new Set(['read_file', 'search_code', 'find_files', 'list_dir', 'get_context', 'ws_info']);
  const isPureRead = results.every((r) => READ_TOOLS.has(r?.tool));
  if (isPureRead) {
    let foundNewTarget = false;
    for (const r of results) {
      if (isEffectiveFailure(r)) continue;
      const out = String(r.output || '');
      if (/未找到匹配|无匹配文件|目录不存在/.test(out)) continue;
      const key =
        r.tool === 'get_context'
          ? `get_context:${String(r.args?.kind || 'all').toLowerCase()}:${String(r.args?.query || '').toLowerCase()}:${String(r.args?.includeContent ?? '')}`
          : `${r.tool}:${String(r.args?.Path || r.args?.path || r.args?.Pattern || r.title || '').toLowerCase()}:${r.args?.StartLine || ''}-${r.args?.EndLine || ''}`;
      if (!lg.seenReadTargets.has(key)) {
        lg.seenReadTargets.add(key);
        foundNewTarget = true;
      }
    }
    if (foundNewTarget) lg.noNewReadStreak = 0;
    else lg.noNewReadStreak += 1;
  } else {
    lg.noNewReadStreak = 0;
  }

  if (editFailHit) {
    lg.triggeredCount += 1;
    return {
      triggered: true,
      code: 'REPEAT_EDIT_FAILURE',
      reason: `edit_file(${editFailHit.title}) 连续失败 ${editFailHit.count} 次`,
      directive: `⚠️ 熔断提示：对 \`${editFailHit.title}\` 的 \`edit_file\` 已连续失败 ${editFailHit.count} 次。禁止继续重复相同替换，必须先用 \`read_file\` 重新确认目标行段原文，或直接向用户汇报卡点。`,
    };
  }

  if (genericFailHit) {
    lg.triggeredCount += 1;
    return {
      triggered: true,
      code: 'REPEAT_TOOL_FAILURE',
      reason: `${genericFailHit.tool}(${genericFailHit.title}) 连续失败 ${genericFailHit.count} 次`,
      directive: `⚠️ 熔断提示：工具 \`${genericFailHit.tool}\` (${genericFailHit.title}) 已连续失败 ${genericFailHit.count} 次。禁止盲目重复原调用，请切换参数/定位路径，或直接向用户说明阻塞原因。`,
    };
  }

  if (lg.noNewReadStreak >= 3) {
    lg.triggeredCount += 1;
    lg.noNewReadStreak = 0;
    return {
      triggered: true,
      code: 'STALLED_READ_LOOP',
      reason: '连续 3 批只读检索未产生新线索',
      directive: '⚠️ 熔断提示：已连续 3 批只读检索未命中新文件或新行段。请停止重复同类查询，改为换用更宽泛的关键词/`find_files`，或基于已有证据直接向用户总结并确认方向。',
    };
  }

  return { triggered: false, code: '', reason: '', directive: '' };
}
