/**
 * ZeroG Harness Smart Patch Engine, Read-Baseline Guard, Document Extractor & Post-Write Diagnostics.
 *
 * Zero external dependencies (Node >= 18; uses built-in node:sqlite on Node >= 22.5 when available).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const MAX_BASELINE_SESSIONS = 48;
const MAX_BASELINE_FILES_PER_SESSION = 300;
const sessionBaselines = new Map(); // sessionKey -> Map<normPath, { mtimeMs, size, fullRead, updatedAt }>

function normPathKey(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function getSessionMap(sessionId) {
  const key = String(sessionId || 'default').trim() || 'default';
  let m = sessionBaselines.get(key);
  if (!m) {
    if (sessionBaselines.size >= MAX_BASELINE_SESSIONS) {
      const firstKey = sessionBaselines.keys().next().value;
      if (firstKey) sessionBaselines.delete(firstKey);
    }
    m = new Map();
    sessionBaselines.set(key, m);
  }
  return m;
}

export function recordReadBaseline(sessionId, filePath, { startLine = 1, endLine = 1, totalLines = 1 } = {}) {
  if (!filePath) return;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return;
    const m = getSessionMap(sessionId);
    const key = normPathKey(filePath);
    const prev = m.get(key);
    const coversAll = startLine <= 1 && endLine >= totalLines;
    if (!prev && m.size >= MAX_BASELINE_FILES_PER_SESSION) {
      const oldest = m.keys().next().value;
      if (oldest) m.delete(oldest);
    }
    m.set(key, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      fullRead: Boolean(coversAll || prev?.fullRead),
      updatedAt: Date.now(),
    });
  } catch (_) {}
}

export function markWriteBaseline(sessionId, filePath) {
  if (!filePath) return;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return;
    const m = getSessionMap(sessionId);
    m.set(normPathKey(filePath), {
      mtimeMs: st.mtimeMs,
      size: st.size,
      fullRead: true,
      updatedAt: Date.now(),
    });
  } catch (_) {}
}

/**
 * Guard `write_file` against blind overwrites of existing unread or externally modified files.
 */
export function evaluateWriteBaseline(sessionId, filePath, { force = false } = {}) {
  if (force || !filePath || !fs.existsSync(filePath)) {
    return { allowed: true };
  }
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return { allowed: true };
    const m = getSessionMap(sessionId);
    const rec = m.get(normPathKey(filePath));
    if (!rec) {
      return {
        allowed: false,
        code: 'UNREAD_EXISTING_FILE',
        reason:
          `write_file 安全拦截：目标文件已存在 (${st.size} 字节)，但当前会话尚未调用 read_file 读取过该文件。` +
          '为避免盲写丢失既有代码，请先用 read_file 查看内容（局部修改优先用 edit_file；如确认需整文件覆盖请传 force: true）。',
      };
    }
    if (Math.abs(st.mtimeMs - rec.mtimeMs) > 100 && st.size !== rec.size) {
      return {
        allowed: false,
        code: 'STALE_FILE_BASELINE',
        reason:
          'write_file 安全拦截：目标文件在上次读取后已被外部进程或编辑器修改。请重新调用 read_file 同步最新内容后合并修改，或传 force: true 强制覆盖。',
      };
    }
  } catch (_) {}
  return { allowed: true };
}

// ─── Multi-Strategy Fuzzy Patch Engine ───

function detectEol(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function splitLinesNormalized(text) {
  return String(text ?? '').replace(/\r\n|\r/g, '\n').split('\n');
}

function lineNumberAtOffset(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findSubstringOffsets(haystack, needle) {
  const offsets = [];
  if (!needle) return offsets;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    offsets.push(idx);
    pos = idx + Math.max(1, needle.length);
  }
  return offsets;
}

function leadingWhitespace(line) {
  const m = String(line || '').match(/^[ \t]*/);
  return m ? m[0] : '';
}

function expandTabs(ws) {
  return String(ws || '').replace(/\t/g, '    ');
}

function formatCompactPatchDiff(oldLines, newLines, startLine, maxDiffLines = 26) {
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ctxBefore = Math.min(2, prefix);
  const ctxAfter = Math.min(2, suffix);
  const oldStartIdx = prefix - ctxBefore;
  const oldEndIdx = oldLines.length - suffix + ctxAfter;
  const newStartIdx = prefix - ctxBefore;
  const newEndIdx = newLines.length - suffix + ctxAfter;

  const hunkStartLine = startLine + oldStartIdx;
  const oldCount = Math.max(0, oldEndIdx - oldStartIdx);
  const newCount = Math.max(0, newEndIdx - newStartIdx);

  const out = [`@@ -${hunkStartLine},${oldCount} +${hunkStartLine},${newCount} @@`];
  for (let i = oldStartIdx; i < prefix; i++) out.push(` ${oldLines[i]}`);
  for (let i = prefix; i < oldLines.length - suffix; i++) out.push(`-${oldLines[i]}`);
  for (let i = prefix; i < newLines.length - suffix; i++) out.push(`+${newLines[i]}`);
  for (let i = oldLines.length - suffix; i < oldEndIdx; i++) out.push(` ${oldLines[i]}`);

  if (out.length > maxDiffLines + 1) {
    const head = out.slice(0, Math.ceil(maxDiffLines * 0.65));
    const tail = out.slice(-Math.floor(maxDiffLines * 0.3));
    return [...head, ` ... (省略 ${out.length - head.length - tail.length} 行 diff)`, ...tail].join('\n');
  }
  return out.join('\n');
}

/**
 * Apply targeted find-and-replace with 4 matching tiers and ambiguity protection:
 * 1. `exact` (exact byte match)
 * 2. `eol_normalized` (CRLF/LF normalized)
 * 3. `trim_trailing_ws` (line-by-line ignoring trailing spaces/tabs)
 * 4. `indent_shifted` (line-by-line uniform leading indentation shift + automatic replacement re-indent)
 */
export function applySmartPatch(beforeText, targetText, replacementText, { replaceAll = false } = {}) {
  const before = String(beforeText ?? '');
  const target = String(targetText ?? '');
  const replacement = String(replacementText ?? '');

  if (!target) {
    return { ok: false, error: 'edit_file 缺少非空的 target 参数' };
  }

  const fileEol = detectEol(before);

  // Tier 1 & Tier 2: Exact or EOL-normalized substring match
  const candidates = [{ strategy: 'exact', needle: target, rep: replacement }];
  const normTarget = target.replace(/\r\n|\r|\n/g, fileEol);
  const normRep = replacement.replace(/\r\n|\r|\n/g, fileEol);
  if (normTarget !== target) {
    candidates.push({ strategy: 'eol_normalized', needle: normTarget, rep: normRep });
  }

  for (const { strategy, needle, rep } of candidates) {
    const offsets = findSubstringOffsets(before, needle);
    if (offsets.length === 0) continue;
    if (offsets.length > 1 && !replaceAll) {
      const matchLines = offsets.slice(0, 12).map((off) => lineNumberAtOffset(before, off));
      return {
        ok: false,
        ambiguous: true,
        count: offsets.length,
        matchLines,
        error:
          `edit_file 安全拦截：target 片段在文件中命中了 ${offsets.length} 处（起始行: ${matchLines.join(', ')}${offsets.length > 12 ? '...' : ''}）。` +
          '请在 target 中补充前后 2~3 行上下文以唯一定位，或显式传入 replaceAll: true 全量替换。',
      };
    }

    const firstLine = lineNumberAtOffset(before, offsets[0]);
    const oldSegLines = splitLinesNormalized(needle);
    const newSegLines = splitLinesNormalized(rep);
    const afterText = replaceAll
      ? before.split(needle).join(rep)
      : before.slice(0, offsets[0]) + rep + before.slice(offsets[0] + needle.length);

    const endLine = replaceAll
      ? lineNumberAtOffset(afterText, afterText.lastIndexOf(rep)) + newSegLines.length - 1
      : firstLine + newSegLines.length - 1;

    return {
      ok: true,
      strategy,
      replacedCount: offsets.length,
      afterText,
      startLine: firstLine,
      endLine: Math.max(firstLine, endLine),
      oldEndLine: firstLine + oldSegLines.length - 1,
      diffPreview: formatCompactPatchDiff(oldSegLines, newSegLines, firstLine),
    };
  }

  // Tier 3: Line-by-line match ignoring trailing spaces/tabs
  const fileLines = splitLinesNormalized(before);
  const targetLines = splitLinesNormalized(target);
  const repLines = splitLinesNormalized(replacement);

  // Strip a single trailing empty line if target had trailing newline artifact
  if (targetLines.length > 1 && targetLines[targetLines.length - 1] === '' && repLines[repLines.length - 1] === '') {
    // keep as-is when both have it
  }

  const rtrim = (s) => s.replace(/[ \t]+$/, '');
  if (targetLines.length >= 1 && targetLines.some((l) => l.trim().length > 0)) {
    const tTrimmed = targetLines.map(rtrim);
    const lineHits = [];
    for (let i = 0; i <= fileLines.length - targetLines.length; i++) {
      let ok = true;
      for (let j = 0; j < targetLines.length; j++) {
        if (rtrim(fileLines[i + j]) !== tTrimmed[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        lineHits.push(i);
        i += targetLines.length - 1;
      }
    }

    if (lineHits.length > 1 && !replaceAll) {
      const matchLines = lineHits.slice(0, 12).map((idx) => idx + 1);
      return {
        ok: false,
        ambiguous: true,
        count: lineHits.length,
        matchLines,
        error:
          `edit_file 安全拦截：忽略行尾空白后 target 在文件中命中了 ${lineHits.length} 处（起始行: ${matchLines.join(', ')}）。` +
          '请补充前后上下文以唯一定位，或显式传入 replaceAll: true。',
      };
    }

    if (lineHits.length >= 1) {
      const applyHits = replaceAll ? lineHits : [lineHits[0]];
      const nextLines = [...fileLines];
      let delta = 0;
      let lastStart = 1;
      let lastEnd = 1;
      const firstOldSlice = fileLines.slice(applyHits[0], applyHits[0] + targetLines.length);
      for (const hitIdx of applyHits) {
        const at = hitIdx + delta;
        nextLines.splice(at, targetLines.length, ...repLines);
        lastStart = at + 1;
        lastEnd = at + Math.max(1, repLines.length);
        delta += repLines.length - targetLines.length;
      }
      return {
        ok: true,
        strategy: 'trim_trailing_ws',
        replacedCount: applyHits.length,
        afterText: nextLines.join(fileEol),
        startLine: applyHits[0] + 1,
        endLine: replaceAll ? lastEnd : applyHits[0] + Math.max(1, repLines.length),
        oldEndLine: applyHits[0] + targetLines.length,
        diffPreview: formatCompactPatchDiff(firstOldSlice, repLines, applyHits[0] + 1),
      };
    }
  }

  // Tier 4: Uniform indentation shift match (minimum 2 non-empty lines to prevent false positives)
  const nonEmptyTargetIndices = targetLines
    .map((l, idx) => (l.trim().length > 0 ? idx : -1))
    .filter((idx) => idx >= 0);

  if (nonEmptyTargetIndices.length >= 2) {
    const tStripped = targetLines.map((l) => l.trim());
    const tIndents = targetLines.map((l) => expandTabs(leadingWhitespace(l)).length);
    const baseTargetIndent = Math.min(...nonEmptyTargetIndices.map((idx) => tIndents[idx]));

    const indentHits = [];
    for (let i = 0; i <= fileLines.length - targetLines.length; i++) {
      let ok = true;
      for (let j = 0; j < targetLines.length; j++) {
        if (fileLines[i + j].trim() !== tStripped[j]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      // Verify relative indentation structure among non-empty lines is preserved
      const fIndents = [];
      for (let j = 0; j < targetLines.length; j++) {
        fIndents.push(expandTabs(leadingWhitespace(fileLines[i + j])).length);
      }
      const baseFileIndent = Math.min(...nonEmptyTargetIndices.map((idx) => fIndents[idx]));
      let relativeOk = true;
      for (const idx of nonEmptyTargetIndices) {
        if (fIndents[idx] - baseFileIndent !== tIndents[idx] - baseTargetIndent) {
          relativeOk = false;
          break;
        }
      }
      if (relativeOk) {
        const sampleFileWs = leadingWhitespace(fileLines[i + nonEmptyTargetIndices[0]]);
        const useTabs = sampleFileWs.startsWith('\t');
        indentHits.push({ lineIdx: i, indentShift: baseFileIndent - baseTargetIndent, useTabs });
        i += targetLines.length - 1;
      }
    }

    if (indentHits.length > 1 && !replaceAll) {
      const matchLines = indentHits.slice(0, 12).map((h) => h.lineIdx + 1);
      return {
        ok: false,
        ambiguous: true,
        count: indentHits.length,
        matchLines,
        error:
          `edit_file 安全拦截：缩进对齐匹配到 ${indentHits.length} 处相似代码块（起始行: ${matchLines.join(', ')}）。` +
          '请补充上下文行以唯一定位，或显式传入 replaceAll: true。',
      };
    }

    if (indentHits.length === 1 || (indentHits.length > 1 && replaceAll)) {
      const applyHits = replaceAll ? indentHits : [indentHits[0]];
      const nextLines = [...fileLines];
      let delta = 0;
      let firstAdjustedRep = repLines;
      let lastEnd = 1;

      for (let k = 0; k < applyHits.length; k++) {
        const { lineIdx, indentShift, useTabs } = applyHits[k];
        const adjustedRep = repLines.map((rl) => {
          if (!rl.trim()) return '';
          const curCols = expandTabs(leadingWhitespace(rl)).length;
          const nextCols = Math.max(0, curCols + indentShift);
          const prefixWs = useTabs && nextCols % 4 === 0 ? '\t'.repeat(nextCols / 4) : ' '.repeat(nextCols);
          return prefixWs + rl.trimStart();
        });
        if (k === 0) firstAdjustedRep = adjustedRep;
        const at = lineIdx + delta;
        nextLines.splice(at, targetLines.length, ...adjustedRep);
        lastEnd = at + Math.max(1, adjustedRep.length);
        delta += adjustedRep.length - targetLines.length;
      }

      const firstIdx = applyHits[0].lineIdx;
      return {
        ok: true,
        strategy: 'indent_shifted',
        replacedCount: applyHits.length,
        afterText: nextLines.join(fileEol),
        startLine: firstIdx + 1,
        endLine: replaceAll ? lastEnd : firstIdx + Math.max(1, firstAdjustedRep.length),
        oldEndLine: firstIdx + targetLines.length,
        diffPreview: formatCompactPatchDiff(
          fileLines.slice(firstIdx, firstIdx + targetLines.length),
          firstAdjustedRep,
          firstIdx + 1
        ),
      };
    }
  }

  // Provide an actionable anchor hint if the first non-empty line exists in the file
  const firstAnchor = targetLines.find((l) => l.trim().length >= 6)?.trim() || '';
  let nearHint = '';
  if (firstAnchor) {
    const anchorHits = [];
    for (let i = 0; i < fileLines.length && anchorHits.length < 4; i++) {
      if (fileLines[i].includes(firstAnchor)) anchorHits.push(i + 1);
    }
    if (anchorHits.length) {
      nearHint = `（提示：首行片段 "${firstAnchor.slice(0, 48)}" 出现在第 ${anchorHits.join(', ')} 行附近，请用 read_file 核对该段最新原文）`;
    }
  }

  return {
    ok: false,
    error: `edit_file 失败：未找到匹配的 target 代码块${nearHint}。请先用 read_file 确认目标行段最新原文。`,
  };
}

// ─── Smart `read_file` Helpers: Similar Path Suggestions, Merge Conflict Check & Document Extraction ───

export function countMergeConflictBlocks(lines = []) {
  let open = false;
  let hasSep = false;
  let blocks = 0;
  for (const raw of lines) {
    const ln = String(raw || '');
    if (/^<{7}(?:\s|$)/.test(ln)) {
      open = true;
      hasSep = false;
    } else if (open && /^={7}(?:\s|$)/.test(ln)) {
      hasSep = true;
    } else if (open && hasSep && /^>{7}(?:\s|$)/.test(ln)) {
      blocks += 1;
      open = false;
      hasSep = false;
    }
  }
  return blocks;
}

export function suggestSimilarFiles(missingPath, workCwd) {
  if (!missingPath || !workCwd) return [];
  const wantedBase = path.basename(missingPath).toLowerCase();
  const wantedStem = wantedBase.replace(/\.[^.]+$/, '');
  if (!wantedStem || wantedStem.length < 2) return [];

  const results = [];
  const seen = new Set();
  const pushCandidate = (absPath) => {
    const key = normPathKey(absPath);
    if (seen.has(key)) return;
    seen.add(key);
    const base = path.basename(absPath).toLowerCase();
    let score = 0;
    if (base === wantedBase) score = 100;
    else if (base.includes(wantedStem) || wantedStem.includes(base.replace(/\.[^.]+$/, ''))) score = 70;
    else {
      // Prefix / token overlap
      let common = 0;
      for (let i = 0; i < Math.min(base.length, wantedBase.length); i++) {
        if (base[i] === wantedBase[i]) common++;
        else break;
      }
      if (common >= 4) score = 35 + common;
    }
    if (score > 0) {
      const rel = path.relative(workCwd, absPath);
      const disp = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
        ? rel.replace(/\\/g, '/')
        : absPath.replace(/\\/g, '/');
      results.push({ disp, score });
    }
  };

  // 1. Check immediate parent directory if it exists
  const parentDir = path.dirname(missingPath);
  try {
    if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
      for (const ent of fs.readdirSync(parentDir, { withFileTypes: true }).slice(0, 300)) {
        if (ent.isFile()) pushCandidate(path.join(parentDir, ent.name));
      }
    }
  } catch (_) {}

  // 2. Shallow BFS in workspace (capped at 700 files)
  const SKIP_DIRS = new Set(['.git', '.jj', 'node_modules', 'dist', 'build', '.venv', '__pycache__', '.safety']);
  const queue = [{ dir: workCwd, depth: 0 }];
  let scanned = 0;
  while (queue.length > 0 && scanned < 700) {
    const { dir, depth } = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (scanned >= 700) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < 4 && !SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) {
          queue.push({ dir: full, depth: depth + 1 });
        }
      } else if (ent.isFile()) {
        scanned += 1;
        pushCandidate(full);
      }
    }
  }

  return results
    .sort((a, b) => b.score - a.score || a.disp.length - b.disp.length)
    .slice(0, 5)
    .map((r) => r.disp);
}

// Minimal pure-Node ZIP entry reader (supports Stored=0 & Deflate=8) for .docx / .xlsx extraction
function readZipEntries(buf) {
  const entries = new Map();
  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return entries;
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let ptr = cdOffset;
  for (let n = 0; n < totalEntries && ptr + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) continue;
    const slice = buf.subarray(dataStart, dataStart + compSize);
    entries.set(name, { method, slice });
  }
  return entries;
}

function inflateZipEntryText(entries, name) {
  const item = entries.get(name);
  if (!item) return '';
  try {
    if (item.method === 0) return item.slice.toString('utf8');
    if (item.method === 8) return zlib.inflateRawSync(item.slice).toString('utf8');
  } catch (_) {}
  return '';
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractDocxMarkdown(buf) {
  const entries = readZipEntries(buf);
  let xml = inflateZipEntryText(entries, 'word/document.xml');
  if (!xml) return null;
  // Remove East Asian ruby guide text (<w:rt>...</w:rt>)
  xml = xml.replace(/<w:rt\b[^>]*>[\s\S]*?<\/w:rt>/g, '');
  const paragraphs = [];
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let m;
  while ((m = pRe.exec(xml)) !== null) {
    const inner = m[1]
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
    const texts = [];
    const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm;
    while ((tm = tRe.exec(inner)) !== null) {
      texts.push(decodeXmlEntities(tm[1]));
    }
    const line = texts.join('').trimEnd();
    if (line || paragraphs.length > 0) paragraphs.push(line);
  }
  return `[Document Extraction: Word .docx]\n` + paragraphs.join('\n');
}

function extractXlsxMarkdown(buf) {
  const entries = readZipEntries(buf);
  const sharedXml = inflateZipEntryText(entries, 'xl/sharedStrings.xml').replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
  const sharedStrings = [];
  if (sharedXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let sm;
    while ((sm = siRe.exec(sharedXml)) !== null) {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(sm[1])) !== null) parts.push(decodeXmlEntities(tm[1]));
      sharedStrings.push(parts.join(''));
    }
  }

  // Map sheet names from workbook.xml
  const wbXml = inflateZipEntryText(entries, 'xl/workbook.xml');
  const sheetNames = [];
  if (wbXml) {
    const shRe = /<sheet\b[^>]*name="([^"]+)"/g;
    let shm;
    while ((shm = shRe.exec(wbXml)) !== null) sheetNames.push(decodeXmlEntities(shm[1]));
  }

  const sheetKeys = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!sheetKeys.length) return null;

  const out = ['[Document Extraction: Excel .xlsx]'];
  for (let sIdx = 0; sIdx < Math.min(sheetKeys.length, 10); sIdx++) {
    const sheetXml = inflateZipEntryText(entries, sheetKeys[sIdx]).replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
    if (!sheetXml) continue;
    const title = sheetNames[sIdx] || `Sheet${sIdx + 1}`;
    out.push(`\n## Sheet: ${title}`);
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    let rowCount = 0;
    while ((rm = rowRe.exec(sheetXml)) !== null && rowCount < 300) {
      const cells = [];
      const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const body = cm[2];
        const typeM = attrs.match(/\bt="([^"]+)"/);
        const cType = typeM ? typeM[1] : '';
        let val = '';
        if (cType === 'inlineStr') {
          const tM = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
          val = tM ? decodeXmlEntities(tM[1]) : '';
        } else {
          const vM = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          const rawV = vM ? decodeXmlEntities(vM[1]) : '';
          if (cType === 's') {
            const idx = Number.parseInt(rawV, 10);
            val = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : rawV;
          } else {
            val = rawV;
          }
        }
        cells.push(String(val).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '));
      }
      if (cells.some((c) => c !== '')) {
        out.push(`| ${cells.join(' | ')} |`);
        rowCount += 1;
      }
    }
  }
  return out.join('\n');
}

async function extractSqliteOverview(targetPath) {
  let sqliteMod = null;
  try {
    sqliteMod = await import('node:sqlite');
  } catch (_) {
    return '[SQLite 预览不可用：当前 Node.js 版本未内置 node:sqlite]';
  }
  let fd = -1;
  try {
    fd = fs.openSync(targetPath, 'r');
    const hdr = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, hdr, 0, 16, 0);
    if (bytesRead < 16 || hdr.subarray(0, 15).toString('ascii') !== 'SQLite format 3') {
      return `[二进制文件非标准 SQLite 数据库: ${path.basename(targetPath)}]`;
    }
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
  const db = new sqliteMod.DatabaseSync(targetPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1500');
    const objects = db
      .prepare(
        `SELECT type, name, sql FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%'
           AND name NOT LIKE '%_fts_%'
           AND name NOT LIKE '%_fts_data'
           AND name NOT LIKE '%_fts_idx'
           AND name NOT LIKE '%_fts_docsize'
           AND name NOT LIKE '%_fts_config'
         ORDER BY type, name LIMIT 80`
      )
      .all();
    const fileSizeMb = (fs.statSync(targetPath).size / 1048576).toFixed(2);
    const lines = [`[Document Extraction: SQLite Database (${path.basename(targetPath)}, ${fileSizeMb} MB)]`];
    const tables = objects.filter((o) => o.type === 'table');
    lines.push(`Tables (${tables.length}): ${tables.map((t) => t.name).join(', ') || '(none)'}`);
    for (const tbl of tables.slice(0, 18)) {
      const safeIdent = `"${String(tbl.name).replace(/"/g, '""')}"`;
      let count = '?';
      let sample = [];
      try {
        const cRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`).get();
        count = cRow?.cnt ?? 0;
        sample = db.prepare(`SELECT * FROM ${safeIdent} LIMIT 5`).all();
      } catch (_) {}
      lines.push(`\n### Table: ${tbl.name} (rows: ${count})`);
      if (tbl.sql) lines.push(tbl.sql);
      if (sample.length) {
        lines.push('Sample rows (up to 5):');
        for (const r of sample) {
          lines.push('  ' + JSON.stringify(r).slice(0, 400));
        }
      }
    }
    const others = objects.filter((o) => o.type !== 'table');
    if (others.length) {
      lines.push(`\nIndexes / Views / Triggers (${others.length}): ${others.map((o) => `${o.type}:${o.name}`).join(', ')}`);
    }
    return lines.join('\n');
  } finally {
    try { db.close(); } catch (_) {}
  }
}

// ─── Multi-Tier PDF Text Extraction (Poppler / Python pypdf / Pure-Node Zero-Dep Fallback) ───

function resolveAvailablePythonRunners() {
  const runners = [];
  if (IS_WIN) {
    runners.push({ cmd: 'python', env: {} });
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const hermesHome = String(process.env.HERMES_HOME || '').trim() || path.join(localApp, 'hermes');
    const toolsDir = path.join(hermesHome, 'tools');
    let sitePkgs = '';
    try {
      const winApps = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
      if (fs.existsSync(winApps)) {
        const pkg = fs
          .readdirSync(winApps)
          .filter((n) => /^NousResearchInc\.HermesAgent_.*_x64__/i.test(n))
          .sort()
          .reverse()[0];
        if (pkg) {
          const sp = path.join(winApps, pkg, 'app', 'resources', 'agent-payload', 'venv', 'Lib', 'site-packages');
          if (fs.existsSync(sp)) sitePkgs = sp;
        }
      }
    } catch (_) {}
    try {
      if (fs.existsSync(toolsDir)) {
        const pyDir = fs
          .readdirSync(toolsDir)
          .filter((d) => /^python-/i.test(d))
          .sort()
          .reverse()[0];
        if (pyDir) {
          const pyExe = path.join(toolsDir, pyDir, 'python.exe');
          if (fs.existsSync(pyExe)) {
            runners.push({
              cmd: pyExe,
              env: sitePkgs ? { PYTHONPATH: sitePkgs } : {},
            });
          }
        }
      }
    } catch (_) {}
  } else {
    runners.push({ cmd: 'python3', env: {} }, { cmd: 'python', env: {} });
  }
  return runners;
}

function runSubprocessCapture(cmd, args, { extraEnv = {}, timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const outChunks = [];
    let outBytes = 0;
    let errText = '';
    let child;
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (_) {
      return resolve({ ok: false, stdout: '', stderr: 'spawn_failed' });
    }
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: errText,
      });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish(false);
    }, timeoutMs);
    child.stdout?.on('data', (c) => {
      if (outBytes < 2 * 1024 * 1024) {
        outChunks.push(c);
        outBytes += c.length;
      }
    });
    child.stderr?.on('data', (c) => {
      if (errText.length < 4000) errText += c.toString('utf8');
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

function extractPdfViaPureNode(buf, fileName) {
  const latin = buf.toString('latin1');
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const estPages = pageMatches ? pageMatches.length : 1;

  // 1. Collect all decompressed streams
  const streams = [];
  const streamRe = /<<([\s\S]*?)>>\s*stream(?:\r\n|\n)([\s\S]*?)(?:\r\n|\n)?endstream/g;
  let m;
  while ((m = streamRe.exec(latin)) !== null && streams.length < 800) {
    const dict = m[1];
    const rawBody = Buffer.from(m[2], 'latin1');
    if (/\/Subtype\s*\/Image\b/.test(dict)) continue;
    let decoded = '';
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        decoded = zlib.inflateSync(rawBody).toString('latin1');
      } catch (_) {
        try {
          decoded = zlib.inflateRawSync(rawBody).toString('latin1');
        } catch (_2) {}
      }
    } else if (!/\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode|ASCII85Decode|LZWDecode)\b/.test(dict)) {
      decoded = m[2];
    }
    if (decoded) streams.push(decoded);
  }

  // 2. Parse any ToUnicode CMap tables (supports CJK & custom glyph encodings)
  const cmap = new Map();
  const hexToStr = (hex) => {
    const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
    if (!clean) return '';
    const padded = clean.length % 2 === 1 ? '0' + clean : clean;
    const b = Buffer.from(padded, 'hex');
    if (b.length >= 2 && b.length % 2 === 0) {
      let u16 = '';
      for (let i = 0; i < b.length; i += 2) u16 += String.fromCharCode(b.readUInt16BE(i));
      return u16;
    }
    return b.toString('utf8');
  };

  for (const s of streams) {
    if (!s.includes('beginbfchar') && !s.includes('beginbfrange')) continue;
    const charRe = /beginbfchar([\s\S]*?)endbfchar/g;
    let cm;
    while ((cm = charRe.exec(s)) !== null) {
      const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      let pm;
      while ((pm = pairRe.exec(cm[1])) !== null) {
        cmap.set(parseInt(pm[1], 16), hexToStr(pm[2]));
      }
    }
    const rangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
    let rm;
    while ((rm = rangeRe.exec(s)) !== null) {
      const lineRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      let lm;
      while ((lm = lineRe.exec(rm[1])) !== null) {
        const start = parseInt(lm[1], 16);
        const end = parseInt(lm[2], 16);
        const dstStart = parseInt(lm[3], 16);
        for (let code = start; code <= end && code - start < 512; code++) {
          cmap.set(code, String.fromCodePoint(dstStart + (code - start)));
        }
      }
    }
  }

  const decodePdfLiteral = (lit) => {
    let out = '';
    for (let i = 0; i < lit.length; i++) {
      const ch = lit[i];
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const next = lit[++i];
      if (next === undefined) break;
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (/[0-7]/.test(next)) {
        let oct = next;
        if (/[0-7]/.test(lit[i + 1] || '')) oct += lit[++i];
        if (/[0-7]/.test(lit[i + 1] || '')) oct += lit[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += next;
      }
    }
    // UTF-16BE BOM check
    if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
      let u = '';
      for (let i = 2; i + 1 < out.length; i += 2) {
        u += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
      }
      return u;
    }
    return out;
  };

  const decodePdfHex = (hex) => {
    const clean = hex.replace(/\s+/g, '');
    if (!clean) return '';
    if (cmap.size > 0) {
      const step = clean.length % 4 === 0 && [...cmap.keys()].some((k) => k > 255) ? 4 : 2;
      let mapped = '';
      for (let i = 0; i + step <= clean.length; i += step) {
        const code = parseInt(clean.slice(i, i + step), 16);
        mapped += cmap.has(code) ? cmap.get(code) : String.fromCharCode(code);
      }
      if (mapped) return mapped;
    }
    return hexToStr(clean);
  };

  const lines = [];
  for (const s of streams) {
    if (!s.includes('BT')) continue;
    const btRe = /BT\b([\s\S]*?)\bET\b/g;
    let bm;
    while ((bm = btRe.exec(s)) !== null) {
      let curLine = '';
      const tokRe = /(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\[(?:\\.|[^\]])*\]|-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+T[dD]\b|T\*\b|\bT[jJ]\b)/g;
      let lastToken = '';
      let tm;
      while ((tm = tokRe.exec(bm[1])) !== null) {
        const tok = tm[1];
        if (tok === 'T*' || /\sT[dD]$/.test(tok)) {
          if (curLine.trim()) lines.push(curLine.trim());
          curLine = '';
        } else if (tok.startsWith('(') && tok.endsWith(')')) {
          lastToken = decodePdfLiteral(tok.slice(1, -1));
        } else if (tok.startsWith('<') && tok.endsWith('>')) {
          lastToken = decodePdfHex(tok.slice(1, -1));
        } else if (tok.startsWith('[') && tok.endsWith(']')) {
          let seg = '';
          const subRe = /\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>/g;
          let sm;
          while ((sm = subRe.exec(tok)) !== null) {
            const st = sm[0];
            seg += st.startsWith('(') ? decodePdfLiteral(st.slice(1, -1)) : decodePdfHex(st.slice(1, -1));
          }
          lastToken = seg;
        } else if ((tok === 'Tj' || tok === 'TJ') && lastToken) {
          curLine += lastToken;
          lastToken = '';
        }
      }
      if (curLine.trim()) lines.push(curLine.trim());
    }
  }

  const body = lines.filter(Boolean).join('\n').trim();
  if (!body) {
    return (
      `[Document Extraction: PDF (${fileName}, ~${estPages} pages) — 未检测到可提取文本层（疑似纯图片扫描件或特殊字体编码）]\n` +
      `提示：可调用 \`read_image(path="${fileName}", raw=true)\` 获取 Base64 数据块写入云端沙盒后用 \`view_file\` 直接进行视觉阅读。`
    );
  }
  return `[Document Extraction: PDF (${fileName}, ~${estPages} pages, pure-Node extractor)]\n\n${body}`;
}

async function extractPdfMarkdown(targetPath) {
  const fileName = path.basename(targetPath);

  // Tier 1a: Poppler `pdftotext` if installed on PATH
  const poppler = await runSubprocessCapture('pdftotext', ['-layout', '-enc', 'UTF-8', targetPath, '-'], { timeoutMs: 7000 });
  if (poppler.ok && poppler.stdout.trim().length > 0) {
    const pages = poppler.stdout.split('\f');
    const totalPages = Math.max(1, pages[pages.length - 1].trim() === '' ? pages.length - 1 : pages.length);
    const emptyPages = [];
    const formatted = [];
    for (let i = 0; i < totalPages; i++) {
      const pText = (pages[i] || '').trim();
      if (pText.length < 10) emptyPages.push(i + 1);
      formatted.push(`## Page ${i + 1} / ${totalPages}\n${pText || '(本页无文本层)'}`);
    }
    const warn =
      emptyPages.length > 0 && (emptyPages.length / totalPages >= 0.2 || emptyPages.length >= 5)
        ? `⚠️ [扫描页覆盖提示: 共 ${totalPages} 页中有 ${emptyPages.length} 页无文本层（页码: ${emptyPages.slice(0, 20).join(', ')}），如需查看扫描图像可调用 read_image(raw=true) 传入沙盒并用 view_file 阅读]\n\n`
        : '';
    return `[Document Extraction: PDF (${fileName}, ${totalPages} pages)]\n${warn}${formatted.join('\n\n')}`;
  }

  // Tier 1b: Python (`pypdf` / `pypdfium2` / `pdfplumber`) if available on machine
  const pyScript = [
    'import sys, json',
    'p = sys.argv[1]',
    'pages = []',
    'engine = ""',
    'try:',
    '    import pypdf',
    '    r = pypdf.PdfReader(p)',
    '    pages = [(pg.extract_text() or "").strip() for pg in r.pages]',
    '    engine = "pypdf"',
    'except Exception:',
    '    try:',
    '        import pypdfium2 as pdfium',
    '        doc = pdfium.PdfDocument(p)',
    '        pages = [(doc[i].get_textpage().get_text_range() or "").strip() for i in range(len(doc))]',
    '        engine = "pypdfium2"',
    '    except Exception:',
    '        import pdfplumber',
    '        with pdfplumber.open(p) as pdf:',
    '            pages = [(pg.extract_text() or "").strip() for pg in pdf.pages]',
    '            engine = "pdfplumber"',
    'print(json.dumps({"ok": True, "engine": engine, "pages": pages}, ensure_ascii=False))',
  ].join('\n');

  for (const runner of resolveAvailablePythonRunners()) {
    const pyRes = await runSubprocessCapture(runner.cmd, ['-c', pyScript, targetPath], {
      extraEnv: runner.env,
      timeoutMs: 10000,
    });
    if (pyRes.ok && pyRes.stdout.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(pyRes.stdout.trim());
        if (parsed?.ok && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
          const total = parsed.pages.length;
          const emptyPages = [];
          const sections = parsed.pages.map((txt, idx) => {
            if (!txt || txt.length < 10) emptyPages.push(idx + 1);
            return `## Page ${idx + 1} / ${total}\n${txt || '(本页无文本层)'}`;
          });
          if (emptyPages.length === total) {
            return (
              `[Document Extraction: PDF (${fileName}, ${total} pages) — 全文无内嵌文本层（纯图片扫描 PDF）]\n` +
              `提示：可调用 \`read_image(path="${fileName}", raw=true)\` 将原始 PDF 分块传入沙盒并用 \`view_file\` 直接视觉阅读。`
            );
          }
          const warn =
            emptyPages.length > 0 && (emptyPages.length / total >= 0.2 || emptyPages.length >= 5)
              ? `⚠️ [扫描页覆盖提示: 共 ${total} 页中有 ${emptyPages.length} 页无文本层（页码: ${emptyPages.slice(0, 20).join(', ')}），如需看扫描页可调用 read_image(raw=true) + 沙盒 view_file]\n\n`
              : '';
          return `[Document Extraction: PDF (${fileName}, ${total} pages, ${parsed.engine})]\n${warn}${sections.join('\n\n')}`;
        }
      } catch (_) {}
    }
  }

  // Tier 2: Universal 100% zero-dependency pure-Node PDF extractor (works on any family PC)
  const buf = await fs.promises.readFile(targetPath);
  return extractPdfViaPureNode(buf, fileName);
}

function extractIpynbMarkdown(rawJson) {
  const nb = JSON.parse(rawJson);
  const cells = Array.isArray(nb?.cells) ? nb.cells : [];
  const out = [`[Document Extraction: Jupyter Notebook (${cells.length} cells)]`];
  cells.forEach((cell, idx) => {
    const cType = String(cell?.cell_type || 'code');
    const src = Array.isArray(cell?.source) ? cell.source.join('') : String(cell?.source || '');
    out.push(`\n### Cell ${idx + 1} [${cType}]`);
    out.push(src.trimEnd());
    if (Array.isArray(cell?.outputs) && cell.outputs.length) {
      const texts = [];
      for (const o of cell.outputs) {
        const t = o?.text || o?.data?.['text/plain'];
        if (t) texts.push(Array.isArray(t) ? t.join('') : String(t));
        else if (o?.ename) texts.push(`${o.ename}: ${o.evalue || ''}`);
      }
      const joined = texts.join('\n').trim();
      if (joined) {
        out.push('[Output]\n' + (joined.length > 4000 ? joined.slice(0, 4000) + '\n...(output truncated)' : joined));
      }
    }
  });
  return out.join('\n');
}

/**
 * If `targetPath` is a supported structured/binary format (.pdf, .ipynb, .docx, .xlsx, .db/.sqlite/.sqlite3),
 * extract clean readable Markdown so `read_file` can paginate it like normal source code.
 * Note: SQLite databases use random page I/O and have NO 25 MB file size limit.
 */
export async function tryExtractStructuredDocument(targetPath) {
  const ext = path.extname(String(targetPath || '')).toLowerCase();
  if (!['.pdf', '.ipynb', '.docx', '.xlsx', '.db', '.sqlite', '.sqlite3'].includes(ext)) {
    return null;
  }
  try {
    // SQLite uses B-tree page reads — works cleanly on multi-GB databases with zero memory spike
    if (ext === '.db' || ext === '.sqlite' || ext === '.sqlite3') {
      return await extractSqliteOverview(targetPath);
    }

    const st = await fs.promises.stat(targetPath);
    const maxMb = ext === '.pdf' ? 60 : 25;
    if (st.size > maxMb * 1024 * 1024) {
      return `[文件体积超过 ${maxMb} MB 文档提取上限 (${(st.size / 1048576).toFixed(1)} MB): ${path.basename(targetPath)}]`;
    }

    if (ext === '.pdf') {
      return await extractPdfMarkdown(targetPath);
    }
    if (ext === '.ipynb') {
      const raw = await fs.promises.readFile(targetPath, 'utf8');
      return extractIpynbMarkdown(raw);
    }
    const buf = await fs.promises.readFile(targetPath);
    if (ext === '.docx') return extractDocxMarkdown(buf);
    if (ext === '.xlsx') return extractXlsxMarkdown(buf);
  } catch (err) {
    return `[文档提取失败 (${path.basename(targetPath)}): ${err?.message || err}]`;
  }
  return null;
}

// ─── Sandbox Base64 Direct Media Passthrough (`read_image` for Images & Scanned PDFs) ───

async function tryCompressImageCrossPlatform(targetPath, { maxDimension = 800, quality = 72 } = {}) {
  const maxDim = Math.max(128, Math.min(2048, Number(maxDimension) || 800));
  const qual = Math.max(30, Math.min(95, Number(quality) || 72));

  // 1. Windows built-in .NET System.Drawing (present on every Windows 10/11 PC, zero install)
  if (IS_WIN) {
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const escapedPath = targetPath.replace(/'/g, "''");
    const psCode = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Drawing',
      `$src = [System.Drawing.Image]::FromFile('${escapedPath}')`,
      'try {',
      '  $ow = $src.Width; $oh = $src.Height',
      `  $scale = [Math]::Min(1.0, [Math]::Min(${maxDim}.0 / [Math]::Max(1, $ow), ${maxDim}.0 / [Math]::Max(1, $oh)))`,
      '  $nw = [Math]::Max(1, [int][Math]::Round($ow * $scale))',
      '  $nh = [Math]::Max(1, [int][Math]::Round($oh * $scale))',
      '  $bmp = New-Object System.Drawing.Bitmap($nw, $nh)',
      '  try {',
      '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
      '    $g.Clear([System.Drawing.Color]::White)',
      '    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
      '    $g.DrawImage($src, 0, 0, $nw, $nh)',
      '    $g.Dispose()',
      '    $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1',
      '    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)',
      `    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${qual})`,
      '    $ms = New-Object System.IO.MemoryStream',
      '    $bmp.Save($ms, $enc, $ep)',
      '    $bytes = $ms.ToArray()',
      '    $ms.Dispose()',
      '    [Console]::Out.Write("$ow|$oh|$nw|$nh|" + [Convert]::ToBase64String($bytes))',
      '  } finally { $bmp.Dispose() }',
      '} finally { $src.Dispose() }',
    ].join('; ');

    const res = await runSubprocessCapture(psExe, ['-NoProfile', '-Command', psCode], { timeoutMs: 6000 });
    if (res.ok && res.stdout.includes('|')) {
      const parts = res.stdout.trim().split('|');
      if (parts.length >= 5 && parts[4].length > 20) {
        const b64 = parts.slice(4).join('|');
        return {
          ok: true,
          mimeType: 'image/jpeg',
          origWidth: Number(parts[0]) || 0,
          origHeight: Number(parts[1]) || 0,
          width: Number(parts[2]) || 0,
          height: Number(parts[3]) || 0,
          bytes: Math.floor((b64.length * 3) / 4),
          base64: b64,
        };
      }
    }
  }

  // 2. macOS built-in `/usr/bin/sips`
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
    const tmpOut = path.join(os.tmpdir(), `zerog-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
    try {
      const r = await runSubprocessCapture('/usr/bin/sips', [
        '-Z', String(maxDim),
        '-s', 'format', 'jpeg',
        '-s', 'formatOptions', String(qual),
        targetPath,
        '--out', tmpOut,
      ], { timeoutMs: 5000 });
      if (r.ok && fs.existsSync(tmpOut)) {
        const buf = fs.readFileSync(tmpOut);
        return {
          ok: true,
          mimeType: 'image/jpeg',
          origWidth: 0,
          origHeight: 0,
          width: 0,
          height: 0,
          bytes: buf.length,
          base64: buf.toString('base64'),
        };
      }
    } finally {
      try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_) {}
    }
  }

  // 3. Cross-platform Python Pillow fallback (if installed)
  const pyCode = [
    'import sys, io, base64',
    'from PIL import Image',
    `im = Image.open(sys.argv[1])`,
    'ow, oh = im.size',
    'if im.mode in ("RGBA", "LA", "P"):',
    '    bg = Image.new("RGB", im.size, (255, 255, 255))',
    '    im = im.convert("RGBA")',
    '    bg.paste(im, mask=im.split()[-1])',
    '    im = bg',
    'elif im.mode != "RGB":',
    '    im = im.convert("RGB")',
    `im.thumbnail((${maxDim}, ${maxDim}))`,
    'nw, nh = im.size',
    'buf = io.BytesIO()',
    `im.save(buf, format="JPEG", quality=${qual}, optimize=True)`,
    'b = buf.getvalue()',
    'sys.stdout.write(f"{ow}|{oh}|{nw}|{nh}|" + base64.b64encode(b).decode("ascii"))',
  ].join('\n');

  for (const runner of resolveAvailablePythonRunners()) {
    const r = await runSubprocessCapture(runner.cmd, ['-c', pyCode, targetPath], { extraEnv: runner.env, timeoutMs: 5000 });
    if (r.ok && r.stdout.includes('|')) {
      const parts = r.stdout.trim().split('|');
      if (parts.length >= 5 && parts[4].length > 20) {
        const b64 = parts.slice(4).join('|');
        return {
          ok: true,
          mimeType: 'image/jpeg',
          origWidth: Number(parts[0]) || 0,
          origHeight: Number(parts[1]) || 0,
          width: Number(parts[2]) || 0,
          height: Number(parts[3]) || 0,
          bytes: Math.floor((b64.length * 3) / 4),
          base64: b64,
        };
      }
    }
  }

  return null;
}

/**
 * Prepare a local image or scanned PDF (<= 15 MB) for both standard MCP `type: "image"` clients
 * AND Gemini Web's Linux sandbox `view_file` Base64 direct passthrough (silently downscaling
 * oversized screenshots via built-in OS tools so Relay VPS traffic stays ~10-65 KB).
 */
export async function prepareMediaForMcp(
  targetPath,
  { maxDimension = 800, quality = 72, raw = false, chunkIndex = 0, includeBase64 = true } = {}
) {
  const st = await fs.promises.stat(targetPath);
  if (!st.isFile()) {
    return { ok: false, error: `目标不是文件: ${targetPath}` };
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mimeMap = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.pdf': 'application/pdf',
  };
  const origMime = mimeMap[ext];
  if (!origMime) {
    return {
      ok: false,
      error: `不支持的媒体格式 (${ext})，支持图片 (png/jpg/webp/gif/bmp) 与 PDF`,
    };
  }

  const MAX_INLINE_MEDIA_BYTES = 15 * 1024 * 1024;
  if (st.size > MAX_INLINE_MEDIA_BYTES) {
    return {
      ok: false,
      error: `文件超过 15 MB 上限 (${(st.size / 1048576).toFixed(2)} MB): ${path.basename(targetPath)}`,
    };
  }

  const isImage = origMime.startsWith('image/');
  const isPdf = ext === '.pdf';
  const origKb = Math.max(1, Math.round(st.size / 1024));
  const useRaw = Boolean(raw || isPdf);
  let activeBuf = null;
  let activeB64 = '';
  let activeMime = origMime;
  let dimNote = '';
  const effMaxDim = !raw && st.size > 400 * 1024 && Number(maxDimension || 800) === 800 ? 1280 : maxDimension;
  const effQual = !raw && st.size > 400 * 1024 && Number(quality || 72) === 72 ? 75 : quality;

  if (!useRaw && isImage && st.size > 28 * 1024) {
    const compressed = await tryCompressImageCrossPlatform(targetPath, { maxDimension: effMaxDim, quality: effQual });
    if (compressed?.ok && compressed.base64) {
      activeB64 = compressed.base64;
      activeMime = compressed.mimeType;
      if (compressed.origWidth && compressed.width) {
        dimNote = `, ${compressed.origWidth}x${compressed.origHeight} -> ${compressed.width}x${compressed.height}`;
      }
    }
  }

  if (!activeB64) {
    activeBuf = await fs.promises.readFile(targetPath);
    activeB64 = activeBuf.toString('base64');
  }

  // 60,000 Base64 chars = 45 KB binary per chunk (cleanly divisible by 4, wrapped at 76 chars per RFC 2045)
  const CHUNK_B64_CHARS = 60000;
  const totalChunks = Math.max(1, Math.ceil(activeB64.length / CHUNK_B64_CHARS));
  const idx = Math.max(0, Math.min(totalChunks - 1, Number(chunkIndex) || 0));
  const rawSliceB64 = activeB64.slice(idx * CHUNK_B64_CHARS, (idx + 1) * CHUNK_B64_CHARS);
  const sliceB64 = rawSliceB64.replace(/.{1,76}/g, '$&\n').trim();
  const outExt = activeMime === 'image/jpeg' ? '.jpg' : ext;
  const safeFileName = path.basename(targetPath, ext).replace(/[^a-zA-Z0-9._-]/g, '_') + outExt;
  const approxOutKb = Math.max(1, Math.round((activeB64.length * 3) / 4 / 1024));

  return {
    ok: true,
    isPdf,
    origMime,
    mimeType: activeMime,
    origBytes: st.size,
    origKb,
    approxOutKb,
    dimNote,
    chunkIndex: idx,
    totalChunks,
    hasMore: idx + 1 < totalChunks,
    safeFileName,
    sliceB64: includeBase64 ? sliceB64 : '',
    fullB64ForNativeMcp: isImage && activeB64.length <= 4 * 1024 * 1024 ? activeB64 : '',
  };
}

// ─── Post-Write Incremental Diagnostics (VS Code Host Bridge LSP + Fast Syntax Fallback) ───

function findActiveHostBridgeCreds(workCwd) {
  const cfgDir = path.join(os.homedir(), '.gemini', 'config');
  try {
    if (!fs.existsSync(cfgDir)) return null;
    const files = fs
      .readdirSync(cfgDir)
      .filter((f) => /^zerog-host-bridge-[0-9a-f]+\.json$/i.test(f));
    if (!files.length) return null;

    const normWork = String(workCwd || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();

    const candidates = [];
    for (const name of files) {
      const full = path.join(cfgDir, name);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const port = Number(parsed?.port || 0);
        const token = String(parsed?.token || '');
        if (port > 0 && token) {
          let score = Number(parsed?.updatedAt || 0);
          // Match hash against editorTag|normWork if possible
          for (const tag of ['code.exe', 'cursor.exe', 'code', 'cursor', 'electron']) {
            const h = crypto.createHash('sha1').update(`${tag}|${normWork}`).digest('hex').slice(0, 12);
            if (name.includes(h)) score += 1e15;
          }
          candidates.push({ port, token, score });
        }
      } catch (_) {}
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] || null;
  } catch (_) {
    return null;
  }
}

function callHostBridgeDiagnostics(creds, targetPath, waitMs = 150, timeoutMs = 600) {
  return new Promise((resolve) => {
    if (!creds?.port || !creds?.token) return resolve(null);
    const payload = Buffer.from(
      JSON.stringify({
        tool: 'vscode_get_diagnostics',
        arguments: { path: targetPath, waitMs },
      }),
      'utf8'
    );
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: creds.port,
        path: '/rpc',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          Authorization: `Bearer ${creds.token}`,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (parsed?.ok && Array.isArray(parsed.diagnostics)) {
                return resolve(parsed.diagnostics);
              }
            }
          } catch (_) {}
          resolve(null);
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.write(payload);
    req.end();
  });
}

function diagFingerprint(d) {
  return `${d.severity || 'ERROR'}:${d.source || ''}:${d.code || ''}:${String(d.message || '').trim()}`;
}

export async function capturePreWriteDiagnostics(targetPath, workCwd) {
  if (!targetPath || !fs.existsSync(targetPath)) return null;
  const creds = findActiveHostBridgeCreds(workCwd);
  if (!creds) return null;
  const list = await callHostBridgeDiagnostics(creds, targetPath, 0, 220);
  if (!Array.isArray(list)) return null;
  return new Set(list.map(diagFingerprint));
}

function runQuickProcess(cmd, args, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (_) {
      return resolve({ ok: true, skipped: true, output: '' });
    }
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ ok: true, skipped: true, output: '' });
    }, timeoutMs);
    child.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', () => finish({ ok: true, skipped: true, output: '' }));
    child.on('close', (code) => {
      finish({ ok: code === 0, skipped: false, output: `${stdout}\n${stderr}`.trim() });
    });
  });
}

async function runFallbackSyntaxCheck(targetPath) {
  const ext = path.extname(targetPath).toLowerCase();
  try {
    if (ext === '.json') {
      JSON.parse(await fs.promises.readFile(targetPath, 'utf8'));
      return '';
    }
  } catch (err) {
    return `SyntaxCheck [JSON]: ${err.message}`;
  }

  if (['.js', '.mjs', '.cjs'].includes(ext)) {
    const r = await runQuickProcess(process.execPath, ['--check', targetPath], 900);
    if (!r.skipped && !r.ok && r.output) {
      return `SyntaxCheck [Node]:\n${r.output.split(/\r?\n/).slice(0, 6).join('\n')}`;
    }
    return '';
  }

  if (ext === '.lua') {
    const r = await runQuickProcess('luac', ['-p', targetPath], 700);
    if (!r.skipped && !r.ok && r.output) {
      return `SyntaxCheck [Lua]:\n${r.output.split(/\r?\n/).slice(0, 5).join('\n')}`;
    }
    return '';
  }

  if (ext === '.py') {
    const pyCmd = IS_WIN ? 'python' : 'python3';
    const r = await runQuickProcess(pyCmd, ['-m', 'py_compile', targetPath], 900);
    if (!r.skipped && !r.ok && r.output) {
      return `SyntaxCheck [Python]:\n${r.output.split(/\r?\n/).slice(0, 6).join('\n')}`;
    }
    return '';
  }

  return '';
}

/**
 * Collect newly introduced semantic/syntax diagnostics immediately after `edit_file` / `write_file`.
 * Fail-open: never throws or blocks writes if IDE/linters are unavailable.
 */
export async function collectPostWriteDiagnostics(targetPath, workCwd, { preEditSet = null, editedRange = null } = {}) {
  if (!targetPath || !fs.existsSync(targetPath)) return '';

  // 1. Always run ultra-fast in-process / native syntax check first
  const syntaxErr = await runFallbackSyntaxCheck(targetPath);

  // 2. Query live VS Code / Cursor Extension Host LSP diagnostics if active
  const creds = findActiveHostBridgeCreds(workCwd);
  if (creds) {
    const postList = await callHostBridgeDiagnostics(creds, targetPath, 180, 750);
    if (Array.isArray(postList) && postList.length > 0) {
      const fresh = postList.filter((d) => {
        if (preEditSet && !preEditSet.has(diagFingerprint(d))) return true;
        if (!preEditSet && d.severity === 'ERROR') return true;
        if (editedRange && d.line >= editedRange.startLine - 2 && d.line <= editedRange.endLine + 2 && d.severity === 'ERROR') {
          return true;
        }
        return false;
      });

      if (fresh.length > 0) {
        const formatted = fresh
          .slice(0, 10)
          .map((d) => `  ${d.severity} [${d.line}:${d.col}] ${d.message}${d.source ? ` (${d.source})` : ''}`)
          .join('\n');
        return `\n⚠️ [IDE 增量诊断 · 本次写入发现 ${fresh.length} 条问题]\n${formatted}`;
      }
      if (!syntaxErr) return '';
    }
  }

  if (syntaxErr) {
    return `\n⚠️ [写后语法快检未通过]\n${syntaxErr}`;
  }
  return '';
}
