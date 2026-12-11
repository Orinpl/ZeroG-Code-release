/**
 * Local safety store, snapshot undo history & background process manager for ZeroG Web Bridge.
 *
 * Provides:
 * - Pre-write file snapshots (.safety/snapshots/) with indexed undo history (`undo_edit`)
 * - Reversible soft-delete trash (.safety/trash/) for delete_file
 * - Daily JSONL tool audit logs (.safety/audit/YYYY-MM-DD.jsonl)
 * - Automatic disk cap pruning (default 500 MB) so backups never grow unbounded
 * - Full background process lifecycle management (`poll`, `list`, `wait`, `kill`, `write`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const MAX_SAFETY_BYTES = 500 * 1024 * 1024;
const MAX_JOB_OUTPUT_CHARS = 200_000;
const MAX_BG_JOBS = 40;
const MAX_SNAPSHOT_HISTORY_PER_FILE = 15;

let jobSeq = 0;
const bgJobs = new Map();

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {}
}

function normFileKey(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function getSafetyDirs(baseDir) {
  const root = path.join(baseDir, '.safety');
  const snapshotsDir = path.join(root, 'snapshots');
  const trashDir = path.join(root, 'trash');
  const auditDir = path.join(root, 'audit');
  const stagedSkillsDir = path.join(root, 'staged-skills');
  ensureDir(snapshotsDir);
  ensureDir(trashDir);
  ensureDir(auditDir);
  ensureDir(stagedSkillsDir);
  return { root, snapshotsDir, trashDir, auditDir, stagedSkillsDir };
}

function safeBaseName(rawPath) {
  return path
    .basename(String(rawPath || 'item'))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64) || 'item';
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function getSnapshotIndexPath(snapshotsDir) {
  return path.join(snapshotsDir, 'index.json');
}

function loadSnapshotIndex(snapshotsDir) {
  const idxPath = getSnapshotIndexPath(snapshotsDir);
  try {
    if (fs.existsSync(idxPath)) {
      const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (_) {}
  return {};
}

function saveSnapshotIndex(snapshotsDir, indexObj) {
  const idxPath = getSnapshotIndexPath(snapshotsDir);
  try {
    const tmp = `${idxPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(indexObj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, idxPath);
  } catch (_) {}
}

function listFilesByMtimeAsc(dir) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    if (e.name === 'index.json' || e.name === 'index.json.tmp') continue;
    const full = path.join(dir, e.name);
    try {
      const st = fs.statSync(full);
      out.push({ path: full, isDir: e.isDirectory(), size: st.size || 0, mtimeMs: st.mtimeMs || 0 });
    } catch (_) {}
  }
  out.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return out;
}

let lastPruneAt = 0;
function pruneSafetyStorageIfNeeded(baseDir) {
  const now = Date.now();
  if (now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  try {
    const { snapshotsDir, trashDir } = getSafetyDirs(baseDir);
    const all = [...listFilesByMtimeAsc(snapshotsDir), ...listFilesByMtimeAsc(trashDir)];
    let total = all.reduce((s, it) => s + (it.size || 0), 0);
    if (total <= MAX_SAFETY_BYTES) return;
    all.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of all) {
      if (total <= MAX_SAFETY_BYTES * 0.75) break;
      try {
        fs.rmSync(item.path, { recursive: true, force: true });
        total = Math.max(0, total - (item.size || 0));
      } catch (_) {}
    }
  } catch (_) {}
}

export function appendSafetyAudit(baseDir, event) {
  try {
    const { auditDir } = getSafetyDirs(baseDir);
    const day = new Date().toISOString().slice(0, 10);
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
    fs.appendFileSync(path.join(auditDir, `${day}.jsonl`), line, 'utf8');
  } catch (_) {}
}

export function snapshotBeforeWrite(baseDir, filePath, meta = {}) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return '';
    const { snapshotsDir } = getSafetyDirs(baseDir);
    const snapName = `${stamp()}_${safeBaseName(filePath)}`;
    const dest = path.join(snapshotsDir, snapName);
    fs.copyFileSync(filePath, dest);

    // Record in snapshot index for `undo_edit`
    const idx = loadSnapshotIndex(snapshotsDir);
    const key = normFileKey(filePath);
    const list = Array.isArray(idx[key]) ? idx[key].filter((it) => it?.snapshotFile && fs.existsSync(path.join(snapshotsDir, it.snapshotFile))) : [];
    list.push({
      snapshotFile: snapName,
      targetPath: path.resolve(filePath),
      tool: String(meta.tool || 'write'),
      bytes: st.size,
      createdAt: new Date().toISOString(),
    });
    idx[key] = list.slice(-MAX_SNAPSHOT_HISTORY_PER_FILE);
    saveSnapshotIndex(snapshotsDir, idx);

    pruneSafetyStorageIfNeeded(baseDir);
    return dest;
  } catch (_) {
    return '';
  }
}

export function listFileSnapshots(baseDir, filePath) {
  const { snapshotsDir } = getSafetyDirs(baseDir);
  const idx = loadSnapshotIndex(snapshotsDir);
  const key = normFileKey(filePath);
  const list = Array.isArray(idx[key]) ? idx[key] : [];
  return list
    .filter((it) => it?.snapshotFile && fs.existsSync(path.join(snapshotsDir, it.snapshotFile)))
    .reverse(); // newest first
}

export function restoreFileSnapshot(baseDir, filePath, { stepsBack = 1 } = {}) {
  const { snapshotsDir } = getSafetyDirs(baseDir);
  const idx = loadSnapshotIndex(snapshotsDir);
  const key = normFileKey(filePath);
  const list = Array.isArray(idx[key])
    ? idx[key].filter((it) => it?.snapshotFile && fs.existsSync(path.join(snapshotsDir, it.snapshotFile)))
    : [];
  if (!list.length) {
    return { ok: false, error: `未找到该文件的历史写入快照: ${filePath}` };
  }
  const back = Math.max(1, Math.min(list.length, Number(stepsBack) || 1));
  const targetIdx = list.length - back;
  const chosen = list[targetIdx];
  const snapFullPath = path.join(snapshotsDir, chosen.snapshotFile);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.copyFileSync(snapFullPath, filePath);

  // Pop consumed snapshots so repeated `undo_edit` walks backward cleanly
  const remaining = list.slice(0, targetIdx);
  idx[key] = remaining;
  saveSnapshotIndex(snapshotsDir, idx);
  appendSafetyAudit(baseDir, {
    tool: 'undo_edit',
    path: path.resolve(filePath),
    restoredFrom: chosen.snapshotFile,
    remainingSnapshots: remaining.length,
  });

  return {
    ok: true,
    restoredFrom: chosen.snapshotFile,
    snapshotCreatedAt: chosen.createdAt,
    bytes: chosen.bytes,
    remainingSnapshots: remaining.length,
  };
}

export function movePathToTrash(baseDir, targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) {
    throw new Error(`Target does not exist: ${targetPath}`);
  }
  const { trashDir } = getSafetyDirs(baseDir);
  const dest = path.join(trashDir, `${stamp()}_${safeBaseName(targetPath)}`);
  try {
    fs.renameSync(targetPath, dest);
  } catch (err) {
    // Cross-device rename (EXDEV): copy then remove
    if (err && err.code === 'EXDEV') {
      fs.cpSync(targetPath, dest, { recursive: true, force: true });
      fs.rmSync(targetPath, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
  pruneSafetyStorageIfNeeded(baseDir);
  return dest;
}

export function startBackgroundJob(command, cwd) {
  if (bgJobs.size >= MAX_BG_JOBS) {
    for (const [jid, j] of bgJobs) {
      if (j.status !== 'running') {
        bgJobs.delete(jid);
        if (bgJobs.size < MAX_BG_JOBS) break;
      }
    }
  }
  const id = `job_${++jobSeq}_${Date.now().toString(36).slice(-4)}`;
  const shell = IS_WIN
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/bin/bash';
  const args = IS_WIN ? ['-NoProfile', '-Command', command] : ['-lc', command];
  const child = spawn(shell, args, {
    cwd,
    windowsHide: true,
    detached: !IS_WIN,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const job = {
    jobId: id,
    pid: child.pid || null,
    command,
    cwd,
    status: 'running',
    exitCode: null,
    stdout: '',
    stderr: '',
    startedAt: new Date().toISOString(),
    endedAt: null,
    _child: child,
    _waiters: new Set(),
  };
  bgJobs.set(id, job);

  const notifyWaiters = () => {
    for (const fn of job._waiters) {
      try { fn(); } catch (_) {}
    }
    job._waiters.clear();
  };

  const appendOut = (key, chunk) => {
    const s = chunk.toString('utf8');
    job[key] += s;
    if (job[key].length > MAX_JOB_OUTPUT_CHARS) {
      job[key] = job[key].slice(-MAX_JOB_OUTPUT_CHARS);
    }
  };

  child.stdout?.on('data', (d) => appendOut('stdout', d));
  child.stderr?.on('data', (d) => appendOut('stderr', d));
  child.on('close', (code) => {
    if (job.status === 'running') {
      job.status = 'exited';
    }
    job.exitCode = code ?? 0;
    job.endedAt = new Date().toISOString();
    job._child = null;
    notifyWaiters();
  });
  child.on('error', (err) => {
    job.status = 'error';
    appendOut('stderr', `\n${err?.message || err}`);
    job.endedAt = new Date().toISOString();
    job._child = null;
    notifyWaiters();
  });

  return {
    jobId: job.jobId,
    pid: job.pid,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    startedAt: job.startedAt,
  };
}

export function getBackgroundJob(jobId, tailChars = 8000) {
  const j = bgJobs.get(String(jobId || '').trim());
  if (!j) return null;
  const maxTail = Math.max(500, Math.min(60000, Number(tailChars || 8000)));
  return {
    jobId: j.jobId,
    pid: j.pid,
    command: j.command,
    cwd: j.cwd,
    status: j.status,
    exitCode: j.exitCode,
    startedAt: j.startedAt,
    endedAt: j.endedAt,
    stdout: j.stdout.length > maxTail ? '...(truncated)\n' + j.stdout.slice(-maxTail) : j.stdout,
    stderr: j.stderr.length > maxTail ? '...(truncated)\n' + j.stderr.slice(-maxTail) : j.stderr,
  };
}

export async function waitForBackgroundJob(jobId, waitMs = 25000, tailChars = 8000) {
  const id = String(jobId || '').trim();
  const j = bgJobs.get(id);
  if (!j) return null;
  if (j.status !== 'running') {
    return { ...getBackgroundJob(id, tailChars), waitedMs: 0, completed: true };
  }
  const boundedWait = Math.max(500, Math.min(45000, Number(waitMs || 25000)));
  const t0 = Date.now();
  await new Promise((resolve) => {
    const onDone = () => {
      clearTimeout(timer);
      j._waiters.delete(onDone);
      resolve();
    };
    const timer = setTimeout(() => {
      j._waiters.delete(onDone);
      resolve();
    }, boundedWait);
    j._waiters.add(onDone);
  });
  const snap = getBackgroundJob(id, tailChars);
  return {
    ...snap,
    waitedMs: Date.now() - t0,
    completed: snap.status !== 'running',
  };
}

export async function killBackgroundJob(jobId) {
  const id = String(jobId || '').trim();
  const j = bgJobs.get(id);
  if (!j) return null;
  if (j.status !== 'running' || !j.pid) {
    return { ...getBackgroundJob(id, 4000), killed: false, note: '进程此前已结束' };
  }

  j.status = 'killed';
  if (IS_WIN) {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(j.pid), '/T', '/F'], { windowsHide: true });
      killer.on('close', () => resolve());
      killer.on('error', () => {
        try { j._child?.kill('SIGKILL'); } catch (_) {}
        resolve();
      });
    });
  } else {
    try {
      process.kill(-j.pid, 'SIGTERM');
    } catch (_) {
      try { j._child?.kill('SIGTERM'); } catch (_2) {}
    }
    setTimeout(() => {
      try { process.kill(-j.pid, 'SIGKILL'); } catch (_) {}
    }, 1500).unref?.();
  }

  j.endedAt = new Date().toISOString();
  for (const fn of j._waiters) {
    try { fn(); } catch (_) {}
  }
  j._waiters.clear();
  return { ...getBackgroundJob(id, 4000), killed: true };
}

export function writeBackgroundJobStdin(jobId, inputText) {
  const id = String(jobId || '').trim();
  const j = bgJobs.get(id);
  if (!j) return null;
  if (j.status !== 'running' || !j._child?.stdin || j._child.stdin.destroyed) {
    return { ok: false, error: `后台任务 ${id} 当前不处于可输入运行态 (${j.status})` };
  }
  const payload = String(inputText ?? '');
  j._child.stdin.write(payload.endsWith('\n') ? payload : payload + '\n');
  return { ok: true, jobId: id, bytesWritten: payload.length };
}

export function listBackgroundJobs() {
  return [...bgJobs.values()].map((j) => ({
    jobId: j.jobId,
    pid: j.pid,
    command: j.command.slice(0, 120),
    cwd: j.cwd,
    status: j.status,
    exitCode: j.exitCode,
    startedAt: j.startedAt,
    endedAt: j.endedAt,
  }));
}
