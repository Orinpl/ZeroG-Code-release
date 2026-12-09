/**
 * Local safety store & background job manager for ZeroG Web Bridge.
 *
 * Provides:
 * - Pre-write file snapshots (.safety/snapshots/) before edit_file / write_file overwrites
 * - Reversible soft-delete trash (.safety/trash/) for delete_file
 * - Daily JSONL tool audit logs (.safety/audit/YYYY-MM-DD.jsonl)
 * - Automatic disk cap pruning (default 500 MB) so backups never grow unbounded
 * - Detached background command job tracking for run_command(background=true) & job_output
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const MAX_SAFETY_BYTES = 500 * 1024 * 1024;
const MAX_JOB_OUTPUT_CHARS = 200_000;
const MAX_BG_JOBS = 40;

let jobSeq = 0;
const bgJobs = new Map();

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {}
}

function getSafetyDirs(baseDir) {
  const root = path.join(baseDir, '.safety');
  const snapshotsDir = path.join(root, 'snapshots');
  const trashDir = path.join(root, 'trash');
  const auditDir = path.join(root, 'audit');
  ensureDir(snapshotsDir);
  ensureDir(trashDir);
  ensureDir(auditDir);
  return { root, snapshotsDir, trashDir, auditDir };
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

function listFilesByMtimeAsc(dir) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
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

export function snapshotBeforeWrite(baseDir, filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return '';
    const { snapshotsDir } = getSafetyDirs(baseDir);
    const dest = path.join(snapshotsDir, `${stamp()}_${safeBaseName(filePath)}`);
    fs.copyFileSync(filePath, dest);
    pruneSafetyStorageIfNeeded(baseDir);
    return dest;
  } catch (_) {
    return '';
  }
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
  const child = spawn(shell, args, { cwd, windowsHide: true });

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
  };
  bgJobs.set(id, job);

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
    job.status = 'exited';
    job.exitCode = code ?? 0;
    job.endedAt = new Date().toISOString();
  });
  child.on('error', (err) => {
    job.status = 'error';
    appendOut('stderr', `\n${err?.message || err}`);
    job.endedAt = new Date().toISOString();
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
