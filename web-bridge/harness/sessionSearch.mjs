/**
 * ZeroG Harness Cross-Engine Session Recall (`session_search`), Self-Improvement Loop (`harness_learn`),
 * and Local Hermes CLI Subagent Fallback.
 *
 * Zero external dependencies (uses Node 22+ built-in `node:sqlite` when available).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { applySmartPatch } from './patchEngine.mjs';
import { snapshotBeforeWrite, movePathToTrash, appendSafetyAudit } from './safetyStore.mjs';

const IS_WIN = process.platform === 'win32';
const USER_INPUT_STEP_TYPE = 14;
const PLANNER_RESPONSE_STEP_TYPE = 15;

let _sqliteMod = undefined;
async function getSqliteModule() {
  if (_sqliteMod !== undefined) return _sqliteMod;
  try {
    _sqliteMod = await import('node:sqlite');
  } catch (_) {
    _sqliteMod = null;
  }
  return _sqliteMod;
}

export function resolveHermesHomeDir() {
  const envHome = String(process.env.HERMES_HOME || '').trim();
  if (envHome) return path.resolve(envHome);
  const home = os.homedir();
  if (IS_WIN && process.env.LOCALAPPDATA) {
    const localHermes = path.join(process.env.LOCALAPPDATA, 'hermes');
    if (fs.existsSync(localHermes)) return localHermes;
    const dotHermes = path.join(home, '.hermes');
    if (fs.existsSync(dotHermes)) return dotHermes;
    return localHermes;
  }
  return path.join(home, '.hermes');
}

function getAgyDataDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

function toIsoTime(val) {
  if (!val) return '';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) return val;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n > 1e12 ? n : n * 1000;
  try {
    return new Date(ms).toISOString();
  } catch (_) {
    return '';
  }
}

function makeSnippet(text, query, radius = 90) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const q = String(query || '').trim().toLowerCase();
  if (!q) return clean.slice(0, radius * 2) + (clean.length > radius * 2 ? '…' : '');
  const tokens = q.split(/\s+/).filter(Boolean);
  let idx = clean.toLowerCase().indexOf(q);
  if (idx < 0 && tokens.length) {
    for (const t of tokens) {
      idx = clean.toLowerCase().indexOf(t);
      if (idx >= 0) break;
    }
  }
  if (idx < 0) return clean.slice(0, radius * 2) + (clean.length > radius * 2 ? '…' : '');
  const start = Math.max(0, idx - Math.floor(radius * 0.6));
  const end = Math.min(clean.length, idx + q.length + radius);
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

function matchesAllTokens(haystack, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const low = String(haystack || '').toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((tok) => low.includes(tok));
}

function extractHermesMessagePlain(rawContent) {
  if (rawContent == null) return '';
  const str = String(rawContent).trim();
  if (str.startsWith('[') && str.endsWith(']')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) {
        return arr
          .map((p) => (typeof p === 'string' ? p : p?.text || p?.content || ''))
          .filter(Boolean)
          .join('\n');
      }
    } catch (_) {}
  }
  return str;
}

// ─── Minimal Protobuf Wire Decoder for AGY `conversations/<sid>.db` ───

function decodeVarint(buf, startPos) {
  let pos = startPos;
  let result = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: Number(result), nextPos: pos };
    }
    shift += 7n;
    if (shift > 70n) break;
  }
  throw new Error('Invalid varint');
}

function decodeProtoFields(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = decodeVarint(buf, pos);
    pos = tag.nextPos;
    const field = tag.value >>> 3;
    const wireType = tag.value & 7;
    if (field <= 0) break;
    if (wireType === 0) {
      const v = decodeVarint(buf, pos);
      pos = v.nextPos;
      fields.push({ field, wireType, value: v.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) break;
      pos += 8;
    } else if (wireType === 2) {
      const ln = decodeVarint(buf, pos);
      pos = ln.nextPos;
      if (ln.value < 0 || pos + ln.value > buf.length) break;
      fields.push({ field, wireType, value: buf.subarray(pos, pos + ln.value) });
      pos += ln.value;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) break;
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

function cleanAgyPromptText(raw) {
  const s = String(raw || '').replace(/^<!--\s*zerog:user-prompt\s*-->\r?\n?/i, '');
  const m = s.match(/<USER_REQUEST>\r?\n?([\s\S]*?)(?:\r?\n?<\/USER_REQUEST>|$)/i);
  const body = m ? m[1] : s.replace(/<[A-Z_]+>[\s\S]*?<\/[A-Z_]+>/g, '');
  return body.replace(/^Content of file:\/\/\/[\s\S]*?\n(?=\S)/, '').trim();
}

function readAgyDbTurns(sqliteMod, dbPath, maxTurns = 40) {
  let db = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 1200');
    const rows = db
      .prepare('SELECT idx, step_type, step_payload FROM steps WHERE step_type IN (?, ?) ORDER BY idx ASC LIMIT 400')
      .all(USER_INPUT_STEP_TYPE, PLANNER_RESPONSE_STEP_TYPE);

    const turns = [];
    let curUser = null;
    let curAsst = [];
    const flush = () => {
      if (curUser !== null) {
        turns.push({ user: curUser, assistant: curAsst.join('\n\n').trim() });
      }
      curUser = null;
      curAsst = [];
    };

    for (const r of rows) {
      if (!r?.step_payload) continue;
      let fields;
      try { fields = decodeProtoFields(r.step_payload); } catch (_) { continue; }
      if (r.step_type === USER_INPUT_STEP_TYPE) {
        const ui = fields.find((f) => f.field === 19 && f.wireType === 2);
        if (!ui) continue;
        const uiFields = decodeProtoFields(ui.value);
        const texts = [];
        for (const f of uiFields) {
          if (f.field === 3 && f.wireType === 2) {
            const sub = decodeProtoFields(f.value);
            const t = sub.find((sf) => sf.field === 1 && sf.wireType === 2);
            if (t) texts.push(t.value.toString('utf8').trim());
          }
        }
        const prompt = cleanAgyPromptText(texts.join('\n\n'));
        if (prompt) {
          flush();
          curUser = prompt;
        }
      } else if (r.step_type === PLANNER_RESPONSE_STEP_TYPE) {
        const pr = fields.find((f) => f.field === 20 && f.wireType === 2);
        if (!pr) continue;
        const prFields = decodeProtoFields(pr.value);
        const resp = prFields.find((f) => f.field === 1 && f.wireType === 2);
        if (resp) {
          const txt = resp.value.toString('utf8').trim();
          if (txt) curAsst.push(txt);
        }
      }
    }
    flush();
    return turns.slice(-maxTurns);
  } catch (_) {
    return [];
  } finally {
    try { db?.close(); } catch (_) {}
  }
}

async function searchHermesDb({ query, sessionId, action, limit = 10, maxTurns = 16 }) {
  const sqliteMod = await getSqliteModule();
  if (!sqliteMod) return [];
  const dbPath = path.join(resolveHermesHomeDir(), 'state.db');
  if (!fs.existsSync(dbPath)) return [];

  let db = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 1500');

    if (action === 'read' && sessionId) {
      const sRow = db
        .prepare('SELECT id, title, cwd, model, started_at, last_activity_at FROM sessions WHERE id = ? LIMIT 1')
        .get(sessionId);
      if (!sRow) return [];
      const msgs = db
        .prepare("SELECT role, content, timestamp FROM messages WHERE session_id = ? AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?")
        .all(sessionId, maxTurns * 2)
        .reverse();
      return [{
        source: 'hermes',
        sessionId: sRow.id,
        title: sRow.title || `Hermes (${String(sRow.id).slice(0, 12)})`,
        cwd: sRow.cwd || '',
        updatedAt: toIsoTime(sRow.last_activity_at || sRow.started_at),
        messages: msgs.map((m) => ({
          role: m.role,
          text: extractHermesMessagePlain(m.content).slice(0, 1800),
        })),
      }];
    }

    if (!query) {
      const rows = db
        .prepare(
          `SELECT id, title, cwd, model, started_at, last_activity_at, message_count
           FROM sessions
           WHERE COALESCE(hidden, 0) = 0 AND COALESCE(archived, 0) = 0
           ORDER BY COALESCE(last_activity_at, started_at) DESC LIMIT ?`
        )
        .all(limit);
      return rows.map((r) => ({
        source: 'hermes',
        sessionId: r.id,
        title: r.title || `Hermes (${String(r.id).slice(0, 12)})`,
        cwd: r.cwd || '',
        updatedAt: toIsoTime(r.last_activity_at || r.started_at),
        snippet: `model=${r.model || '-'}, messages=${r.message_count || 0}`,
      }));
    }

    // Prefer FTS5 table `messages_fts` if Hermes created it, fallback to LIKE
    let rows = [];
    try {
      const hasFts = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='messages_fts' LIMIT 1")
        .get();
      if (hasFts) {
        const ftsQuery = query
          .split(/\s+/)
          .map((t) => `"${t.replace(/"/g, '""')}"`)
          .join(' AND ');
        rows = db
          .prepare(
            `SELECT s.id, s.title, s.cwd, s.started_at, s.last_activity_at, m.role, m.content
             FROM messages_fts f
             JOIN messages m ON m.id = f.rowid
             JOIN sessions s ON s.id = m.session_id
             WHERE messages_fts MATCH ? AND m.role IN ('user', 'assistant')
             ORDER BY COALESCE(s.last_activity_at, s.started_at) DESC
             LIMIT ?`
          )
          .all(ftsQuery, limit * 2);
      }
    } catch (_) {
      rows = [];
    }

    if (!rows.length) {
      const likePat = `%${query.replace(/[%_\\]/g, '\\$&')}%`;
      rows = db
        .prepare(
          `SELECT s.id, s.title, s.cwd, s.started_at, s.last_activity_at,
                  (SELECT m.content FROM messages m
                   WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')
                     AND m.content LIKE ? ESCAPE '\\'
                   ORDER BY m.id DESC LIMIT 1) AS content
           FROM sessions s
           WHERE COALESCE(s.hidden, 0) = 0
             AND (s.title LIKE ? ESCAPE '\\' OR EXISTS (
               SELECT 1 FROM messages m
               WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')
                 AND m.content LIKE ? ESCAPE '\\'
             ))
           ORDER BY COALESCE(s.last_activity_at, s.started_at) DESC
           LIMIT ?`
        )
        .all(likePat, likePat, likePat, limit);
    }

    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (!r?.id || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({
        source: 'hermes',
        sessionId: r.id,
        title: r.title || `Hermes (${String(r.id).slice(0, 12)})`,
        cwd: r.cwd || '',
        updatedAt: toIsoTime(r.last_activity_at || r.started_at),
        snippet: makeSnippet(extractHermesMessagePlain(r.content), query),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch (_) {
    return [];
  } finally {
    try { db?.close(); } catch (_) {}
  }
}

async function searchAgyStore({ query, sessionId, action, limit = 8, maxTurns = 16 }) {
  const sqliteMod = await getSqliteModule();
  const convDir = path.join(getAgyDataDir(), 'conversations');
  if (!sqliteMod || !fs.existsSync(convDir)) return [];

  if (action === 'read' && sessionId) {
    const dbFile = path.join(convDir, `${sessionId}.db`);
    if (!fs.existsSync(dbFile)) return [];
    const turns = readAgyDbTurns(sqliteMod, dbFile, maxTurns);
    if (!turns.length) return [];
    const st = fs.statSync(dbFile);
    const messages = [];
    for (const t of turns) {
      if (t.user) messages.push({ role: 'user', text: t.user.slice(0, 1500) });
      if (t.assistant) messages.push({ role: 'assistant', text: t.assistant.slice(0, 1800) });
    }
    return [{
      source: 'agy',
      sessionId,
      title: (turns[0]?.user || sessionId).slice(0, 80),
      updatedAt: new Date(st.mtimeMs).toISOString(),
      messages,
    }];
  }

  let files = [];
  try {
    files = fs
      .readdirSync(convDir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => {
        const full = path.join(convDir, f);
        const st = fs.statSync(full);
        return { sid: f.slice(0, -3), full, mtimeMs: st.mtimeMs, size: st.size };
      })
      .filter((f) => f.size > 0 && f.size <= 18 * 1024 * 1024)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 28);
  } catch (_) {
    return [];
  }

  const out = [];
  for (const f of files) {
    const turns = readAgyDbTurns(sqliteMod, f.full, 24);
    if (!turns.length) continue;
    const title = (turns[0]?.user || f.sid).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!query) {
      out.push({
        source: 'agy',
        sessionId: f.sid,
        title,
        updatedAt: new Date(f.mtimeMs).toISOString(),
        snippet: `turns=${turns.length} · ${makeSnippet(turns[turns.length - 1]?.assistant || title, '')}`,
      });
    } else {
      const hitTurn = [...turns]
        .reverse()
        .find((t) => matchesAllTokens(`${t.user}\n${t.assistant}`, query));
      if (hitTurn) {
        out.push({
          source: 'agy',
          sessionId: f.sid,
          title,
          updatedAt: new Date(f.mtimeMs).toISOString(),
          snippet: makeSnippet(`${hitTurn.user} -> ${hitTurn.assistant}`, query),
        });
      }
    }
    if (out.length >= limit) break;
  }
  return out;
}

function searchWebHistoryStore({ query, sessionId, action, limit = 8, maxTurns = 16, sessionsDir = '' }) {
  const webHistDir = path.join(getAgyDataDir(), 'web_history');
  const results = [];

  if (fs.existsSync(webHistDir)) {
    if (action === 'read' && sessionId) {
      const p = path.join(webHistDir, `${sessionId}.json`);
      if (fs.existsSync(p)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
          const turns = Array.isArray(parsed?.turns) ? parsed.turns.slice(-maxTurns) : [];
          const messages = [];
          for (const t of turns) {
            if (t.user) messages.push({ role: 'user', text: String(t.user).slice(0, 1500) });
            if (t.assistant) messages.push({ role: 'assistant', text: String(t.assistant).slice(0, 1800) });
          }
          if (messages.length) {
            return [{
              source: 'web',
              sessionId,
              title: String(parsed?.title || turns[0]?.user || sessionId).slice(0, 80),
              updatedAt: toIsoTime(parsed?.updatedAt || fs.statSync(p).mtimeMs),
              messages,
            }];
          }
        } catch (_) {}
      }
    } else {
      try {
        const files = fs
          .readdirSync(webHistDir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => {
            const full = path.join(webHistDir, f);
            const st = fs.statSync(full);
            return { sid: f.slice(0, -5), full, mtimeMs: st.mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, 40);

        for (const f of files) {
          try {
            const parsed = JSON.parse(fs.readFileSync(f.full, 'utf8'));
            const turns = Array.isArray(parsed?.turns) ? parsed.turns : [];
            const title = String(parsed?.title || turns[0]?.user || f.sid).replace(/\s+/g, ' ').trim().slice(0, 80);
            if (!query) {
              results.push({
                source: 'web',
                sessionId: f.sid,
                title,
                updatedAt: new Date(f.mtimeMs).toISOString(),
                snippet: makeSnippet(turns[turns.length - 1]?.assistant || title, ''),
              });
            } else {
              const hit = [...turns].reverse().find((t) => matchesAllTokens(`${t.user || ''}\n${t.assistant || ''}`, query));
              if (hit || matchesAllTokens(title, query)) {
                results.push({
                  source: 'web',
                  sessionId: f.sid,
                  title,
                  updatedAt: new Date(f.mtimeMs).toISOString(),
                  snippet: makeSnippet(hit ? `${hit.user} -> ${hit.assistant}` : title, query),
                });
              }
            }
            if (results.length >= limit) break;
          } catch (_) {}
        }
      } catch (_) {}
    }
  }

  // Also search local Harness `.state.json` goals & keyFindings
  if (sessionsDir && fs.existsSync(sessionsDir) && action !== 'read' && results.length < limit) {
    try {
      const stateFiles = fs
        .readdirSync(sessionsDir)
        .filter((f) => f.endsWith('.state.json'))
        .slice(0, 30);
      for (const f of stateFiles) {
        const full = path.join(sessionsDir, f);
        try {
          const stObj = JSON.parse(fs.readFileSync(full, 'utf8'));
          const blob = `${stObj.goal || ''}\n${(stObj.keyFindings || []).join('\n')}`;
          if (!blob.trim()) continue;
          if (!query || matchesAllTokens(blob, query)) {
            results.push({
              source: 'web-harness',
              sessionId: stObj.sessionId || f.replace(/\.state\.json$/, ''),
              title: stObj.goal || 'Harness Task State',
              updatedAt: toIsoTime(stObj.updatedAt),
              snippet: makeSnippet(blob, query),
            });
          }
          if (results.length >= limit) break;
        } catch (_) {}
      }
    } catch (_) {}
  }

  return results;
}

export async function runSessionSearch(args = {}, { sessionsDir = '' } = {}) {
  const query = String(args.query || '').trim();
  const sessionId = String(args.sessionId || args.session_id || '').trim();
  const action = String(args.action || (sessionId ? 'read' : query ? 'search' : 'recent'))
    .trim()
    .toLowerCase();
  const source = String(args.source || 'all').trim().toLowerCase();
  const limit = Math.max(1, Math.min(25, Number(args.limit || 10)));
  const maxTurns = Math.max(2, Math.min(40, Number(args.maxTurns || 16)));

  const tasks = [];
  if (source === 'all' || source === 'hermes') {
    tasks.push(searchHermesDb({ query, sessionId, action, limit, maxTurns }));
  }
  if (source === 'all' || source === 'agy') {
    tasks.push(searchAgyStore({ query, sessionId, action, limit, maxTurns }));
  }
  if (source === 'all' || source === 'web') {
    tasks.push(Promise.resolve(searchWebHistoryStore({ query, sessionId, action, limit, maxTurns, sessionsDir })));
  }

  const groups = await Promise.all(tasks);
  const merged = groups.flat();

  if (action === 'read') {
    if (!merged.length) {
      return { ok: false, output: `未在本地会话库 (${source}) 中找到 sessionId="${sessionId}"` };
    }
    const item = merged[0];
    const lines = [
      `### 会话历史 [${item.source}] ${item.title}`,
      `- sessionId: \`${item.sessionId}\`${item.cwd ? ` | cwd: \`${item.cwd}\`` : ''} | updatedAt: ${item.updatedAt || '-'}`,
    ];
    for (const m of item.messages || []) {
      lines.push(`\n**[${m.role.toUpperCase()}]**\n${m.text}`);
    }
    return { ok: true, output: lines.join('\n') };
  }

  merged.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const top = merged.slice(0, limit);
  if (!top.length) {
    return {
      ok: true,
      output: query
        ? `未在本地三端会话库 (${source}) 中检索到匹配 "${query}" 的历史记录。`
        : `当前未找到本地历史会话记录 (${source})。`,
    };
  }

  const lines = [
    `### 跨端历史会话检索 (${action}${query ? `: "${query}"` : ''} · 命中 ${top.length} 条 · 可传 sessionId + action="read" 读取完整上下文)`,
  ];
  for (const it of top) {
    lines.push(
      `- **[${it.source}]** \`${it.sessionId}\` (${it.updatedAt ? it.updatedAt.slice(0, 16).replace('T', ' ') : '-'}) **${it.title}**` +
        (it.snippet ? `\n  ${it.snippet}` : '')
    );
  }
  return { ok: true, output: lines.join('\n') };
}

// ─── Self-Improvement Loop (`harness_learn`: Memory & Staged Skill Manager) ───

function sanitizeSlug(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s || '';
}

function lintSkillMarkdown(skillName, content) {
  const warnings = [];
  const text = String(content || '');
  if (!/^---\r?\n[\s\S]*?\r?\n---/.test(text)) {
    warnings.push('缺少 YAML frontmatter (`---\\nname: ...\\ndescription: ...\\n---`)');
  } else {
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || '';
    if (!/^[ \t]*name[ \t]*:/m.test(fm)) warnings.push('frontmatter 缺少 `name:` 字段');
    if (!/^[ \t]*description[ \t]*:/m.test(fm)) warnings.push('frontmatter 缺少 `description:` 字段');
  }
  if (text.length > 24000) {
    warnings.push(`SKILL.md 正文偏长 (${text.length} 字符 > 24000 建议上限)，建议将详细参考拆分到 references/ 子目录`);
  }
  const issueMatches = text.match(/(?:#\d{3,}|\bPR\s*#?\d+|\bISSUE[-_ ]?\d+)/gi) || [];
  if (issueMatches.length >= 5) {
    warnings.push('检测到较多具体工单/PR 编号（疑似一次性排障流水账）；通用 Skill 应提炼可复用的操作规程与避坑规则');
  }
  return warnings;
}

function syncMemoryIndexEntry(memoryDir, fileName, description, remove = false) {
  const indexPath = path.join(memoryDir, 'MEMORY.md');
  let lines = [];
  if (fs.existsSync(indexPath)) {
    lines = fs.readFileSync(indexPath, 'utf8').split(/\r?\n/);
  } else if (!remove) {
    lines = ['# Persistent Memory Index', ''];
  }
  const filtered = lines.filter((ln) => !ln.includes(`(${fileName})`));
  if (!remove) {
    const title = fileName.replace(/\.md$/i, '');
    filtered.push(`- [${title}](${fileName}) — ${String(description || title).replace(/\s+/g, ' ').trim()}`);
  }
  if (filtered.length || fs.existsSync(indexPath)) {
    fs.writeFileSync(indexPath, filtered.join('\n').trimEnd() + '\n', 'utf8');
  }
}

export function runHarnessLearn(
  args = {},
  { safetyBaseDir, memoryWriteDir, skillWriteDir, isReadOnly = false } = {}
) {
  const action = String(args.action || '').trim().toLowerCase();
  if (!action) {
    return {
      ok: false,
      output:
        'harness_learn 缺少 action 参数（可选: memory_add, memory_patch, memory_remove, skill_stage, skill_list_staged, skill_apply）',
    };
  }

  if (isReadOnly && action !== 'skill_list_staged') {
    return {
      ok: false,
      output: `当前处于 Plan（只读）模式，已拦截 harness_learn(${action})。`,
    };
  }

  const stagedRoot = path.join(safetyBaseDir, '.safety', 'staged-skills');
  fs.mkdirSync(stagedRoot, { recursive: true });

  // 1. Memory actions
  if (action === 'memory_add') {
    const slug = sanitizeSlug(args.name || args.slug || args.title);
    const contentBody = String(args.content || '').trim();
    if (!slug || !contentBody) {
      return { ok: false, output: 'memory_add 需要 name (文件名标识) 与 content (记忆正文)' };
    }
    fs.mkdirSync(memoryWriteDir, { recursive: true });
    const fileName = `${slug}.md`;
    const filePath = path.join(memoryWriteDir, fileName);
    const desc = String(args.description || args.title || slug).replace(/\r?\n/g, ' ').trim().slice(0, 140);
    const hasFm = /^---\r?\n/.test(contentBody);
    const finalDoc = hasFm
      ? contentBody + '\n'
      : `---\ndescription: ${JSON.stringify(desc)}\nupdatedAt: ${new Date().toISOString()}\n---\n\n${contentBody}\n`;
    const snap = snapshotBeforeWrite(safetyBaseDir, filePath, { tool: 'harness_learn:memory_add' });
    fs.writeFileSync(filePath, finalDoc, 'utf8');
    syncMemoryIndexEntry(memoryWriteDir, fileName, desc, false);
    appendSafetyAudit(safetyBaseDir, { tool: 'harness_learn', action, path: filePath, snapshot: snap || undefined });
    return {
      ok: true,
      output: `已保存长期记忆: \`${filePath.replace(/\\/g, '/')}\` 并同步更新 MEMORY.md 索引${snap ? '（旧版已自动快照）' : ''}。`,
    };
  }

  if (action === 'memory_patch') {
    const slug = sanitizeSlug(args.name || args.slug);
    const fileName = `${slug}.md`;
    const filePath = path.join(memoryWriteDir, fileName);
    if (!slug || !fs.existsSync(filePath)) {
      return { ok: false, output: `未找到待修改的记忆文件: ${filePath}` };
    }
    const before = fs.readFileSync(filePath, 'utf8');
    const patchRes = applySmartPatch(before, args.target, args.replacement, { replaceAll: Boolean(args.replaceAll) });
    if (!patchRes.ok) return { ok: false, output: patchRes.error };
    snapshotBeforeWrite(safetyBaseDir, filePath, { tool: 'harness_learn:memory_patch' });
    fs.writeFileSync(filePath, patchRes.afterText, 'utf8');
    if (args.description) {
      syncMemoryIndexEntry(memoryWriteDir, fileName, args.description, false);
    }
    return {
      ok: true,
      output: `已增量更新长期记忆 \`${fileName}\` (行 ${patchRes.startLine}-${patchRes.endLine}):\n\`\`\`diff\n${patchRes.diffPreview}\n\`\`\``,
    };
  }

  if (action === 'memory_remove') {
    const slug = sanitizeSlug(args.name || args.slug);
    const fileName = `${slug}.md`;
    const filePath = path.join(memoryWriteDir, fileName);
    if (!slug || !fs.existsSync(filePath)) {
      return { ok: false, output: `记忆文件不存在: ${filePath}` };
    }
    const trash = movePathToTrash(safetyBaseDir, filePath);
    syncMemoryIndexEntry(memoryWriteDir, fileName, '', true);
    return {
      ok: true,
      output: `已将过期记忆移入回收站并从 MEMORY.md 移除: ${trash.replace(/\\/g, '/')}`,
    };
  }

  // 2. Staged Skill actions (Hermes `skill_manage` + `write_approval` staging gate)
  if (action === 'skill_list_staged') {
    const dirs = fs
      .readdirSync(stagedRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(stagedRoot, d.name, 'SKILL.md')));
    if (!dirs.length) {
      return { ok: true, output: '当前暂无待审批的暂存技能 (staged-skills 为空)。' };
    }
    const lines = [`### 待审批暂存技能 (${dirs.length} 个 · 可调用 skill_apply 正式写入技能库)`];
    for (const d of dirs) {
      const metaFile = path.join(stagedRoot, d.name, 'meta.json');
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {}
      lines.push(`- \`${d.name}\` (${meta.mode || 'create'} · ${meta.stagedAt || '-'}) — ${meta.summary || ''}`);
    }
    return { ok: true, output: lines.join('\n') };
  }

  if (action === 'skill_stage') {
    const skillName = sanitizeSlug(args.name || args.skillName);
    if (!skillName) {
      return { ok: false, output: 'skill_stage 需要合法的技能名称 name (如 my-workflow-sop)' };
    }
    const liveSkillMd = path.join(skillWriteDir, skillName, 'SKILL.md');
    const existsLive = fs.existsSync(liveSkillMd);
    let nextContent = '';
    let diffInfo = '';

    if (args.target && args.replacement !== undefined) {
      if (!existsLive) {
        return { ok: false, output: `目标技能 ${skillName} 尚不存在，新建技能请传 content（完整 SKILL.md）` };
      }
      const before = fs.readFileSync(liveSkillMd, 'utf8');
      const patchRes = applySmartPatch(before, args.target, args.replacement, { replaceAll: Boolean(args.replaceAll) });
      if (!patchRes.ok) return { ok: false, output: patchRes.error };
      nextContent = patchRes.afterText;
      diffInfo = `\n\`\`\`diff\n${patchRes.diffPreview}\n\`\`\``;
    } else {
      nextContent = String(args.content || '').trim();
      if (!nextContent) {
        return { ok: false, output: 'skill_stage 需要提供完整 content 或 (target + replacement) 补丁' };
      }
      nextContent += '\n';
    }

    const warnings = lintSkillMarkdown(skillName, nextContent);
    const stageDir = path.join(stagedRoot, skillName);
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'SKILL.md'), nextContent, 'utf8');
    fs.writeFileSync(
      path.join(stageDir, 'meta.json'),
      JSON.stringify(
        {
          name: skillName,
          mode: existsLive ? 'update' : 'create',
          stagedAt: new Date().toISOString(),
          warnings,
          summary: String(args.description || '').slice(0, 140),
        },
        null,
        2
      ),
      'utf8'
    );

    const warnBlock = warnings.length
      ? `\n⚠️ [Skill Linter 建议]\n${warnings.map((w) => `  - ${w}`).join('\n')}`
      : '';
    return {
      ok: true,
      output:
        `已暂存技能提案 \`${skillName}\` (${existsLive ? '更新既有技能' : '新建技能'}) -> \`${path.join(stageDir, 'SKILL.md').replace(/\\/g, '/')}\`。` +
        `${diffInfo}${warnBlock}\n请向用户展示变更摘要；用户确认后调用 \`harness_learn(action="skill_apply", name="${skillName}")\` 正式生效。`,
    };
  }

  if (action === 'skill_apply') {
    const skillName = sanitizeSlug(args.name || args.skillName);
    const stagedMd = path.join(stagedRoot, skillName, 'SKILL.md');
    if (!skillName || !fs.existsSync(stagedMd)) {
      return { ok: false, output: `未找到技能 "${skillName}" 的暂存提案，请先执行 skill_stage。` };
    }
    const content = fs.readFileSync(stagedMd, 'utf8');
    const liveDir = path.join(skillWriteDir, skillName);
    const liveMd = path.join(liveDir, 'SKILL.md');
    fs.mkdirSync(liveDir, { recursive: true });
    const snap = snapshotBeforeWrite(safetyBaseDir, liveMd, { tool: 'harness_learn:skill_apply' });
    fs.writeFileSync(liveMd, content, 'utf8');
    try { fs.rmSync(path.join(stagedRoot, skillName), { recursive: true, force: true }); } catch (_) {}
    appendSafetyAudit(safetyBaseDir, { tool: 'harness_learn', action: 'skill_apply', skill: skillName, path: liveMd, snapshot: snap || undefined });

    return {
      ok: true,
      output: `技能 \`${skillName}\` 已正式写入统一技能库 \`${liveMd.replace(/\\/g, '/')}\`${snap ? '（旧版已自动快照）' : ''}，ZeroG Web MCP / AGY / Hermes 均可直接读取使用。`,
    };
  }

  return {
    ok: false,
    output: `未知的 harness_learn action="${action}"（支持: memory_add, memory_patch, memory_remove, skill_stage, skill_list_staged, skill_apply）`,
  };
}

// ─── Local Hermes CLI Fallback for `web_subagent` (Headless / Mobile / Browser-Offline Resilience) ───

function resolveDirectHermesLaunch() {
  if (IS_WIN) {
    const hermesHome = resolveHermesHomeDir();
    // 1. Prefer direct MSIX payload python + hermes_cli (avoids WindowsApps 0x80070005 alias issue)
    const winApps = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
    let hermesAgentDir = '';
    let sitePackagesDir = '';
    try {
      if (fs.existsSync(winApps)) {
        const pkgs = fs
          .readdirSync(winApps)
          .filter((name) => /^NousResearchInc\.HermesAgent_.*_x64__/i.test(name))
          .sort()
          .reverse();
        for (const pkg of pkgs) {
          const payload = path.join(winApps, pkg, 'app', 'resources', 'agent-payload');
          const ha = path.join(payload, 'hermes-agent');
          const sp = path.join(payload, 'venv', 'Lib', 'site-packages');
          if (fs.existsSync(path.join(ha, 'cli.py')) && fs.existsSync(sp)) {
            hermesAgentDir = ha;
            sitePackagesDir = sp;
            break;
          }
        }
      }
    } catch (_) {}

    const toolsDir = path.join(hermesHome, 'tools');
    if (hermesAgentDir && fs.existsSync(toolsDir)) {
      try {
        const pyDirs = fs
          .readdirSync(toolsDir)
          .filter((d) => /^python-/i.test(d))
          .sort()
          .reverse();
        for (const d of pyDirs) {
          const pyExe = path.join(toolsDir, d, 'python.exe');
          if (fs.existsSync(pyExe)) {
            return {
              cmd: pyExe,
              prefixArgs: ['-m', 'hermes_cli.main'],
              extraEnv: {
                PYTHONPATH: `${hermesAgentDir}${path.delimiter}${sitePackagesDir}`,
                HERMES_HOME: hermesHome,
                PYTHONIOENCODING: 'utf-8',
              },
            };
          }
        }
      } catch (_) {}
    }

    // 2. Non-MSIX user-local hermes binary
    for (const candidate of [
      path.join(hermesHome, 'bin', 'hermes.exe'),
      path.join(os.homedir(), '.local', 'bin', 'hermes.exe'),
    ]) {
      if (fs.existsSync(candidate)) {
        return { cmd: candidate, prefixArgs: [], extraEnv: { HERMES_HOME: hermesHome, PYTHONIOENCODING: 'utf-8' } };
      }
    }
  } else {
    const candidates = [
      path.join(os.homedir(), '.local', 'bin', 'hermes'),
      path.join(os.homedir(), '.hermes', 'bin', 'hermes'),
      '/opt/homebrew/bin/hermes',
      '/usr/local/bin/hermes',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return { cmd: c, prefixArgs: [], extraEnv: {} };
    }
  }
  return null;
}

export async function runLocalHermesSubagentFallback({
  role = 'researcher',
  taskText = '',
  workCwd = process.cwd(),
  maxSteps = 4,
  timeoutMs = 68000,
} = {}) {
  const launch = resolveDirectHermesLaunch();
  if (!launch) {
    return {
      ok: false,
      available: false,
      output:
        '浏览器扩展当前离线，且未检测到可用的本地 Hermes CLI 运行时。请打开 Chrome（启用 ZeroG Bridge 扩展）或安装 Hermes Agent。',
    };
  }

  const prompt = [
    `[Read-Only Subagent Role: ${role}]`,
    `Working directory: ${workCwd}`,
    'Constraints: Strictly READ-ONLY investigation. NEVER modify, write, or delete any files, and NEVER run mutating shell commands.',
    `Keep tool turns <= ${Math.max(2, Math.min(8, Number(maxSteps) || 4))} and return a concise structured summary (< 650 words) with exact \`path:line\` citations.`,
    '---',
    taskText,
  ].join('\n');

  const cliArgs = [
    ...launch.prefixArgs,
    'chat',
    '-q',
    prompt,
    '--max-turns',
    String(Math.max(3, Math.min(10, (Number(maxSteps) || 4) + 2))),
    '--disabled-toolsets',
    'cronjob,kanban,desktop_ui,image_gen,video_gen,tts,computer_use',
  ];

  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    let child;
    try {
      child = spawn(launch.cmd, cliArgs, {
        cwd: workCwd,
        windowsHide: true,
        env: { ...process.env, ...launch.extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return resolve({
        ok: false,
        available: false,
        output: `本地 Hermes 子代理启动失败: ${err?.message || err}`,
      });
    }

    const finish = (ok, text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok,
        available: true,
        tool: 'web_subagent',
        title: `${role} (Local Hermes)`,
        output: text,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (IS_WIN && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        else child.kill('SIGKILL');
      } catch (_) {}
      finish(false, `[Subagent:${role} · Local Hermes] 执行超时 (${Math.round(timeoutMs / 1000)}s)\n${stdout.slice(-3000)}`);
    }, timeoutMs);

    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      finish(false, `本地 Hermes 子代理异常: ${err?.message || err}`);
    });
    child.on('close', (code) => {
      if (timedOut) return;
      // Strip ANSI escape sequences
      const cleanOut = stdout.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim();
      if (code === 0 && cleanOut) {
        finish(true, `[Subagent:${role} · Local Hermes Headless Fallback]\n${cleanOut.slice(-14000)}`);
      } else {
        const errText = stderr.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim();
        finish(
          Boolean(cleanOut),
          cleanOut
            ? `[Subagent:${role} · Local Hermes]\n${cleanOut.slice(-14000)}`
            : `本地 Hermes 子代理未返回有效结果 (exit=${code}): ${errText.slice(-1000)}`
        );
      }
    });
  });
}
