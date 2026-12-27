#!/usr/bin/env node
/**
 * ZeroG Code Remote Relay Server (zero external dependencies, Node >= 18)
 *
 * Bridges VS Code ZeroG Code extension instances (Host) and Mobile Web clients (Phone)
 * over standard HTTP/HTTPS SSE + JSON POST so it works reliably behind Nginx, Caddy,
 * Cloudflare, or direct VPS deployments.
 *
 * Security & Multi-User Features:
 * - Optional shared access key(s) (ZEROG_RELAY_KEY) and/or multi-user credentials
 *   (ZEROG_RELAY_USERS / users.json) so multiple users can safely share one VPS.
 * - Cryptographically random roomId, hostToken, pairToken, and rate-limited 6-digit pairCode.
 * - Strict room isolation; zero chat content persisted to disk (in-memory transient ring buffer).
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMcpGateway } from './mcpGateway.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MOBILE_DIR = path.join(__dirname, 'mobile');
const RELAY_VERSION = '1.7.1';
const MAX_FILE_TRANSFER_BYTES = 150 * 1024 * 1024;
const MAX_TOTAL_TRANSFER_BYTES = 450 * 1024 * 1024;
const FILE_TRANSFER_TTL_MS = 5 * 60 * 1000;
const FILE_XFER_DIR = path.join(os.tmpdir(), 'zerog-relay-xfer');

try {
  fs.rmSync(FILE_XFER_DIR, { recursive: true, force: true });
  fs.mkdirSync(FILE_XFER_DIR, { recursive: true });
} catch (_) {}

/**
 * Ephemeral binary file transfer store (zero long-term persistence, auto-reaped after TTL).
 * transferId -> {
 *   id, kind: 'download'|'upload', roomId, clientId, state: 'pending'|'streaming'|'ready'|'error',
 *   fileName, size, receivedBytes, tmpPath, error, savedPath, relativePath,
 *   createdAt, expiresAt, waiters: Array<{ resolve, timer }>
 * }
 */
const fileTransfers = new Map();

function sanitizeFileName(raw) {
  const base = path.basename(String(raw || '').trim() || 'file.bin');
  const clean = base.replace(/[\\/:*?"<>|\r\n\x00-\x1f]/g, '_').trim();
  return (clean || 'file.bin').slice(0, 180);
}

function getDownloadMime(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const map = {
    '.apk': 'application/vnd.android.package-archive',
    '.zip': 'application/zip',
    '.vsix': 'application/zip',
    '.gz': 'application/gzip',
    '.tar': 'application/x-tar',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function buildContentDisposition(fileName) {
  const safe = sanitizeFileName(fileName);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download.bin';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

function removeFileTransfer(id) {
  const xfer = fileTransfers.get(id);
  if (!xfer) return;
  fileTransfers.delete(id);
  if (xfer.tmpPath) {
    try { fs.unlinkSync(xfer.tmpPath); } catch (_) {}
  }
  if (Array.isArray(xfer.waiters)) {
    for (const w of xfer.waiters) {
      clearTimeout(w.timer);
      try { w.resolve(xfer); } catch (_) {}
    }
    xfer.waiters = [];
  }
}

function evictFileTransfersIfNeeded() {
  let total = 0;
  for (const x of fileTransfers.values()) total += Number(x.size || x.receivedBytes || 0);
  if (total <= MAX_TOTAL_TRANSFER_BYTES) return;
  const sorted = [...fileTransfers.values()].sort((a, b) => a.createdAt - b.createdAt);
  for (const x of sorted) {
    if (total <= MAX_TOTAL_TRANSFER_BYTES) break;
    if (x.state === 'streaming') continue;
    total -= Number(x.size || x.receivedBytes || 0);
    removeFileTransfer(x.id);
  }
}

function resolveTransferWaiters(xfer) {
  if (!xfer || !Array.isArray(xfer.waiters) || !xfer.waiters.length) return;
  const list = xfer.waiters.splice(0, xfer.waiters.length);
  for (const w of list) {
    clearTimeout(w.timer);
    try { w.resolve(xfer); } catch (_) {}
  }
}

function waitForTransferDone(xfer, timeoutMs = 60000) {
  if (xfer.state === 'ready' || xfer.state === 'error') return Promise.resolve(xfer);
  return new Promise((resolve) => {
    const entry = {
      resolve,
      timer: setTimeout(() => {
        const idx = xfer.waiters.indexOf(entry);
        if (idx >= 0) xfer.waiters.splice(idx, 1);
        resolve(xfer);
      }, timeoutMs),
    };
    xfer.waiters.push(entry);
  });
}

function streamRequestToTempFile(req, tmpPath, maxBytes, onProgress) {
  return new Promise((resolve, reject) => {
    try { fs.mkdirSync(path.dirname(tmpPath), { recursive: true }); } catch (_) {}
    const ws = fs.createWriteStream(tmpPath);
    let received = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { ws.destroy(); } catch (_) {}
      try { fs.unlinkSync(tmpPath); } catch (_) {}
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      received += chunk.length;
      if (received > maxBytes) {
        const e = new Error(`文件超出单文件大小上限 (${Math.round(maxBytes / (1024 * 1024))} MB)`);
        e.statusCode = 413;
        req.destroy();
        fail(e);
        return;
      }
      if (onProgress) onProgress(received);
      if (!ws.write(chunk)) {
        req.pause();
        ws.once('drain', () => req.resume());
      }
    });
    req.on('end', () => {
      if (settled) return;
      ws.end();
    });
    req.on('aborted', () => fail(new Error('Transfer aborted by sender')));
    req.on('error', (err) => fail(err));
    ws.on('error', (err) => fail(err));
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(received);
    });
  });
}

function streamFileToHttp(req, res, filePath, fileName, totalSize) {
  const mime = getDownloadMime(fileName);
  const disp = buildContentDisposition(fileName);
  const rangeHdr = String(req.headers.range || '').trim();
  if (rangeHdr && rangeHdr.startsWith('bytes=')) {
    const m = rangeHdr.match(/^bytes=(\d*)-(\d*)$/);
    if (m) {
      const start = m[1] ? Number(m[1]) : Math.max(0, totalSize - Number(m[2] || 0));
      const end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : (totalSize - 1);
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < totalSize) {
        res.writeHead(206, {
          'Content-Type': mime,
          'Content-Disposition': disp,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': end - start + 1,
          'Cache-Control': 'no-store',
        });
        const rs = fs.createReadStream(filePath, { start, end });
        rs.on('error', () => { try { res.destroy(); } catch (_) {} });
        rs.pipe(res);
        return;
      }
    }
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Disposition': disp,
    'Accept-Ranges': 'bytes',
    'Content-Length': totalSize,
    'Cache-Control': 'no-store',
  });
  const rs = fs.createReadStream(filePath);
  rs.on('error', () => { try { res.destroy(); } catch (_) {} });
  rs.pipe(res);
}

function decodeHeaderUri(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  try { return decodeURIComponent(s); } catch (_) { return s; }
}

// ─── Configuration Loading ───
function loadJsonIfExists(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (err) {
    console.error(`[relay] Failed to parse ${filePath}:`, err.message);
  }
  return null;
}

const configPath = process.env.ZEROG_RELAY_CONFIG || path.join(__dirname, 'config.json');
const fileConfig = loadJsonIfExists(configPath) || {};

const CONFIG = {
  host: process.env.HOST || fileConfig.host || '0.0.0.0',
  port: Number(process.env.PORT || fileConfig.port || 18766),
  publicUrl: String(process.env.PUBLIC_URL || fileConfig.publicUrl || '').replace(/\/+$/, ''),
  mcpPublicUrl: String(process.env.MCP_PUBLIC_URL || fileConfig.mcpPublicUrl || '').replace(/\/+$/, ''),
  mcpHostsFile: process.env.ZEROG_MCP_HOSTS_FILE || fileConfig.mcpHostsFile || path.join(__dirname, 'mcp-hosts.json'),
  mcpCallTimeoutMs: Number(process.env.MCP_CALL_TIMEOUT_MS || fileConfig.mcpCallTimeoutMs || 95000),
  trustProxy: String(process.env.TRUST_PROXY ?? fileConfig.trustProxy ?? 'true').toLowerCase() !== 'false',
  tlsCert: process.env.TLS_CERT || fileConfig.tlsCert || '',
  tlsKey: process.env.TLS_KEY || fileConfig.tlsKey || '',
  usersFile: process.env.ZEROG_USERS_FILE || fileConfig.usersFile || path.join(__dirname, 'users.json'),
  secretFile: process.env.ZEROG_SECRET_FILE || fileConfig.secretFile || path.join(__dirname, 'relay-secret.key'),
  accountTokenTtlMs: Number(process.env.ACCOUNT_TOKEN_TTL_MS || fileConfig.accountTokenTtlMs || 30 * 24 * 60 * 60 * 1000),
  pairCodeTtlMs: Number(process.env.PAIR_CODE_TTL_MS || fileConfig.pairCodeTtlMs || 15 * 60 * 1000),
  roomGraceMs: Number(process.env.ROOM_GRACE_MS || fileConfig.roomGraceMs || 90 * 1000),
  maxEventRing: Number(process.env.MAX_EVENT_RING || fileConfig.maxEventRing || 250),
  maxRooms: Number(process.env.MAX_ROOMS || fileConfig.maxRooms || 200),
};

// Parse static access keys
function parseAccessKeys() {
  const keys = new Set();
  const rawEnv = process.env.ZEROG_RELAY_KEY || '';
  for (const k of rawEnv.split(',').map((s) => s.trim()).filter(Boolean)) keys.add(k);
  if (typeof fileConfig.accessKey === 'string' && fileConfig.accessKey.trim()) {
    keys.add(fileConfig.accessKey.trim());
  }
  if (Array.isArray(fileConfig.accessKeys)) {
    for (const k of fileConfig.accessKeys) {
      if (typeof k === 'string' && k.trim()) keys.add(k.trim());
    }
  }
  return keys;
}

function parseEnvUsers() {
  const users = new Map();
  const raw = (process.env.ZEROG_RELAY_USERS || '').trim();
  if (raw) {
    if (raw.startsWith('{')) {
      try {
        const obj = JSON.parse(raw);
        for (const [u, p] of Object.entries(obj || {})) {
          if (u && typeof p === 'string' && p) users.set(u.trim(), p);
          else if (u && p && typeof p.password === 'string' && p.password) users.set(u.trim(), p.password);
        }
      } catch (err) {
        console.error('[relay] Invalid JSON in ZEROG_RELAY_USERS:', err.message);
      }
    } else {
      for (const pair of raw.split(',')) {
        const idx = pair.indexOf(':');
        if (idx > 0) {
          const u = pair.slice(0, idx).trim();
          const p = pair.slice(idx + 1).trim();
          if (u && p) users.set(u, p);
        }
      }
    }
  }
  if (fileConfig.users && typeof fileConfig.users === 'object') {
    for (const [u, v] of Object.entries(fileConfig.users)) {
      if (typeof v === 'string' && v) users.set(u.trim(), v);
      else if (v && typeof v.password === 'string' && v.password) users.set(u.trim(), v.password);
    }
  }
  return users;
}

const STATIC_ACCESS_KEYS = parseAccessKeys();
const STATIC_USERS = parseEnvUsers();
let cachedFileUsers = new Map();
let cachedFileUsersMtime = 0;

function getUsersMap() {
  try {
    if (CONFIG.usersFile && fs.existsSync(CONFIG.usersFile)) {
      const st = fs.statSync(CONFIG.usersFile);
      if (st.mtimeMs !== cachedFileUsersMtime) {
        cachedFileUsersMtime = st.mtimeMs;
        const parsed = loadJsonIfExists(CONFIG.usersFile);
        const next = new Map();
        const src = parsed?.users && typeof parsed.users === 'object' ? parsed.users : parsed;
        if (src && typeof src === 'object') {
          for (const [u, v] of Object.entries(src)) {
            if (typeof v === 'string' && v) next.set(u.trim(), v);
            else if (v && typeof v.password === 'string' && v.password && v.disabled !== true) {
              next.set(u.trim(), v.password);
            }
          }
        }
        cachedFileUsers = next;
      }
    } else {
      cachedFileUsers = new Map();
      cachedFileUsersMtime = 0;
    }
  } catch (_) {}

  const merged = new Map(STATIC_USERS);
  for (const [u, p] of cachedFileUsers) merged.set(u, p);
  return merged;
}

function getAuthPolicy() {
  const users = getUsersMap();
  const hasKeys = STATIC_ACCESS_KEYS.size > 0;
  const hasUsers = users.size > 0;
  return {
    authRequired: hasKeys || hasUsers,
    supportsKey: hasKeys,
    supportsUsers: hasUsers,
    users,
  };
}

// ─── Crypto & Helpers ───
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function loadOrCreateSessionSecret() {
  const fromEnv = String(process.env.ZEROG_SESSION_SECRET || fileConfig.sessionSecret || '').trim();
  if (fromEnv) return fromEnv;
  try {
    if (fs.existsSync(CONFIG.secretFile)) {
      const existing = fs.readFileSync(CONFIG.secretFile, 'utf8').trim();
      if (existing.length >= 24) return existing;
    }
    fs.mkdirSync(path.dirname(CONFIG.secretFile), { recursive: true });
    const fresh = crypto.randomBytes(32).toString('base64url');
    fs.writeFileSync(CONFIG.secretFile, fresh + '\n', { mode: 0o600 });
    return fresh;
  } catch (err) {
    console.warn('[relay] Could not persist relay-secret.key, using ephemeral secret:', err.message);
    return crypto.randomBytes(32).toString('base64url');
  }
}

const SESSION_SECRET = loadOrCreateSessionSecret();
/** @type {Map<string, number>} owner -> epochMs before which accountTokens are revoked */
const ownerRevokedBefore = new Map();
/** @type {Map<string, number>} sha256(accountToken) -> expiresAt */
const revokedAccountTokens = new Map();

function computePasswordFingerprint(username, password) {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${username}:${password}`)
    .digest('hex')
    .slice(0, 16);
}

function signAccountToken(username, password) {
  const minIat = (ownerRevokedBefore.get(username) || 0) + 1;
  const now = Math.max(Date.now(), minIat);
  const payload = {
    m: 'user',
    u: username,
    iat: now,
    exp: now + CONFIG.accountTokenTtlMs,
    ph: computePasswordFingerprint(username, password),
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(bodyB64).digest('base64url');
  return { token: `${bodyB64}.${sig}`, expiresAt: payload.exp };
}

function signKeyAccessToken(accessKey) {
  const owner = '__key__';
  const minIat = (ownerRevokedBefore.get(owner) || 0) + 1;
  const now = Math.max(Date.now(), minIat);
  const payload = {
    m: 'key',
    u: owner,
    iat: now,
    exp: now + CONFIG.accountTokenTtlMs,
    kh: sha256Hex(accessKey).slice(0, 16),
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(bodyB64).digest('base64url');
  return { token: `${bodyB64}.${sig}`, expiresAt: payload.exp };
}

function signOpenAccessToken() {
  const owner = '__open__';
  const now = Date.now();
  const payload = {
    m: 'open',
    u: owner,
    iat: now,
    exp: now + CONFIG.accountTokenTtlMs,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(bodyB64).digest('base64url');
  return { token: `${bodyB64}.${sig}`, expiresAt: payload.exp };
}

function verifyAccountToken(token) {
  const raw = String(token || '').trim();
  const dot = raw.indexOf('.');
  if (dot <= 0) return { ok: false, error: 'Invalid account token' };
  const tokenHash = sha256Hex(raw);
  if (revokedAccountTokens.has(tokenHash)) {
    return { ok: false, error: 'Device was disconnected by host; please sign in again.' };
  }
  const bodyB64 = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(bodyB64).digest('base64url');
  if (!safeEqual(sig, expectedSig)) return { ok: false, error: 'Account token signature mismatch' };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
  } catch (_) {
    return { ok: false, error: 'Malformed account token' };
  }
  if (!payload || !payload.u || !payload.exp || Date.now() >= payload.exp) {
    return { ok: false, error: 'Account session expired, please sign in again.' };
  }
  const mode = payload.m || 'user';
  const revokedBefore = ownerRevokedBefore.get(payload.u) || 0;
  if (revokedBefore > 0 && Number(payload.iat || 0) <= revokedBefore) {
    return { ok: false, error: 'Session was revoked by desktop host; please sign in again.' };
  }

  const policy = getAuthPolicy();
  if (mode === 'open') {
    if (policy.authRequired) {
      return { ok: false, error: 'Server now requires authentication; please sign in.' };
    }
    return { ok: true, mode: 'open', username: 'Open Mode', ownerScope: '__open__', expiresAt: payload.exp, tokenHash };
  }

  if (mode === 'key') {
    if (!policy.supportsKey) {
      return { ok: false, error: 'Access Key login is no longer enabled on this server.' };
    }
    let matched = false;
    for (const k of STATIC_ACCESS_KEYS) {
      if (safeEqual(payload.kh || '', sha256Hex(k).slice(0, 16))) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      return { ok: false, error: 'Access Key was rotated; please sign in again.' };
    }
    return { ok: true, mode: 'key', username: 'Access Key', ownerScope: '__key__', expiresAt: payload.exp, tokenHash };
  }

  const users = policy.users;
  const currentPass = users.get(payload.u);
  if (!currentPass) {
    return { ok: false, error: 'Account no longer exists or is disabled.' };
  }
  if (!safeEqual(payload.ph || '', computePasswordFingerprint(payload.u, currentPass))) {
    return { ok: false, error: 'Password was changed; please sign in again.' };
  }
  return { ok: true, mode: 'user', username: payload.u, ownerScope: payload.u, expiresAt: payload.exp, tokenHash };
}

function canAccountAccessRoom(room, verified) {
  if (!room || !verified?.ok) return false;
  if (verified.mode === 'open') return true;
  if (verified.mode === 'key') {
    return room.authKind === 'key' || room.owner === 'key-user' || room.owner === 'open';
  }
  return room.owner === verified.ownerScope;
}

function sanitizeLanUrls(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const s = String(item || '').trim().slice(0, 120);
    if (!/^https?:\/\/[a-zA-Z0-9.\-:\[\]]+$/.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= 4) break;
  }
  return out;
}

function serializeRoomForClient(r) {
  return {
    roomId: r.roomId,
    deviceName: r.deviceName,
    workspaceName: r.workspaceName,
    cwd: r.cwd || '',
    hostname: r.hostname || '',
    hostType: r.hostType || 'vscode',
    lanUrls: Array.isArray(r.lanUrls) ? r.lanUrls : [],
    readOnly: Boolean(r.readOnly),
    hostOnline: Boolean(r.hostRes && !r.hostRes.writableEnded),
    hostConnectedAt: r.hostConnectedAt || 0,
    createdAt: r.createdAt || 0,
    tabsCount: Number(r.tabsCount || 0),
    streamingCount: Number(r.streamingCount || 0),
    pendingActionCount: Number(r.pendingActionCount || 0),
    tabsPreview: Array.isArray(r.tabsPreview) ? r.tabsPreview : [],
  };
}

function listRoomsForVerified(verified) {
  const out = [];
  for (const r of rooms.values()) {
    if (!canAccountAccessRoom(r, verified)) continue;
    out.push(serializeRoomForClient(r));
  }
  out.sort(
    (a, b) =>
      Number(b.hostOnline) - Number(a.hostOnline) ||
      Number(b.pendingActionCount > 0) - Number(a.pendingActionCount > 0) ||
      Number(b.streamingCount > 0) - Number(a.streamingCount > 0) ||
      b.hostConnectedAt - a.hostConnectedAt
  );
  return out;
}

function listRoomsForOwner(username) {
  return listRoomsForVerified({ ok: true, mode: 'user', ownerScope: username });
}

function updateRoomTabsMeta(room, tabs) {
  if (!room || !Array.isArray(tabs)) return false;
  let streamingCount = 0;
  let pendingActionCount = 0;
  const preview = [];
  for (const t of tabs) {
    if (t?.isStreaming) streamingCount += 1;
    const pCnt = Number(t?.pendingActionCount ?? (Number(t?.pendingPermCount || 0) + Number(t?.pendingElicitCount || 0)));
    pendingActionCount += pCnt;
    if (preview.length < 4) {
      preview.push({
        tabId: String(t?.tabId || ''),
        title: String(t?.title || 'New Conversation').slice(0, 60),
        isStreaming: Boolean(t?.isStreaming),
        modelLabel: String(t?.modelLabel || '').slice(0, 40),
        cliBackend: String(t?.cliBackend || 'agy'),
        pendingActionCount: pCnt,
      });
    }
  }
  const prevSig = JSON.stringify([room.tabsCount, room.streamingCount, room.pendingActionCount, room.tabsPreview]);
  room.tabsCount = tabs.length;
  room.streamingCount = streamingCount;
  room.pendingActionCount = pendingActionCount;
  room.tabsPreview = preview;
  const nextSig = JSON.stringify([room.tabsCount, room.streamingCount, room.pendingActionCount, room.tabsPreview]);
  return prevSig !== nextSig;
}

function randToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randRoomId() {
  return 'zg_' + crypto.randomBytes(12).toString('base64url');
}

function generateUniquePairCode() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const num = crypto.randomInt(100000, 1000000);
    const code = String(num);
    if (!pairCodeIndex.has(code)) return code;
  }
  return String(crypto.randomInt(100000, 1000000));
}

function verifyHostCredentials(body) {
  const policy = getAuthPolicy();
  if (!policy.authRequired) {
    return { ok: true, authKind: 'open', owner: String(body?.username || 'open').trim() || 'open' };
  }

  const accessKey = String(body?.accessKey || '').trim();
  if (policy.supportsKey && accessKey) {
    for (const k of STATIC_ACCESS_KEYS) {
      if (safeEqual(accessKey, k)) {
        return { ok: true, authKind: 'key', owner: String(body?.username || 'key-user').trim() || 'key-user' };
      }
    }
  }

  const username = String(body?.username || '').trim();
  const password = String(body?.password || '');
  if (policy.supportsUsers && username && password) {
    const expected = policy.users.get(username);
    if (expected && safeEqual(password, expected)) {
      return { ok: true, authKind: 'user', owner: username };
    }
  }

  return {
    ok: false,
    error: policy.supportsUsers && !policy.supportsKey
      ? 'Invalid username or password for this Relay server.'
      : 'Invalid Relay access key or credentials.',
  };
}

function getClientIp(req) {
  if (CONFIG.trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    const xri = req.headers['x-real-ip'];
    if (typeof xri === 'string' && xri.trim()) return xri.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function getBaseUrl(req) {
  if (CONFIG.publicUrl) return CONFIG.publicUrl;
  const protoHeader = CONFIG.trustProxy ? String(req.headers['x-forwarded-proto'] || '') : '';
  const proto = (protoHeader.split(',')[0].trim() || (req.socket?.encrypted ? 'https' : 'http'));
  const hostHeader = CONFIG.trustProxy
    ? String(req.headers['x-forwarded-host'] || req.headers.host || '')
    : String(req.headers.host || '');
  const host = hostHeader.split(',')[0].trim() || `127.0.0.1:${CONFIG.port}`;
  return `${proto}://${host}`;
}

function getBearerToken(req, urlObj) {
  const auth = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return String(urlObj.searchParams.get('token') || '').trim();
}

// ─── Rate Limiter ───
const rateBuckets = new Map(); // key -> { count, resetAt }
function checkRateLimit(bucketKey, maxHits, windowMs) {
  const now = Date.now();
  let b = rateBuckets.get(bucketKey);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(bucketKey, b);
  }
  b.count += 1;
  return b.count <= maxHits;
}

// ─── HTTP Helpers ───
function setSecurityHeaders(res, isHtml = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';"
    );
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  setSecurityHeaders(res, false);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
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
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function writeSse(res, eventName, dataObj) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    const payload = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj);
    res.write(`event: ${eventName}\ndata: ${payload}\n\n`);
    return true;
  } catch (_) {
    return false;
  }
}

// ─── Room State Store (Strictly In-Memory) ───
/** @type {Map<string, any>} */
const rooms = new Map();
/** @type {Map<string, string>} pairCode -> roomId */
const pairCodeIndex = new Map();
/** @type {Set<{ res: http.ServerResponse, verified: any }>} Live All-Devices Hub SSE subscribers */
const roomsHubSubscribers = new Set();

function broadcastRoomsHubUpdate() {
  if (!roomsHubSubscribers.size) return;
  for (const sub of [...roomsHubSubscribers]) {
    if (!sub.res || sub.res.writableEnded || sub.res.destroyed) {
      roomsHubSubscribers.delete(sub);
      continue;
    }
    writeSse(sub.res, 'rooms', { rooms: listRoomsForVerified(sub.verified) });
  }
}

const mcpGateway = createMcpGateway({
  config: CONFIG,
  sessionSecret: SESSION_SECRET,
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
});

function setRoomPairCode(room) {
  if (room.pairCode && pairCodeIndex.get(room.pairCode) === room.roomId) {
    pairCodeIndex.delete(room.pairCode);
  }
  const code = generateUniquePairCode();
  room.pairCode = code;
  room.pairCodeExpiresAt = Date.now() + CONFIG.pairCodeTtlMs;
  pairCodeIndex.set(code, room.roomId);
  return code;
}

function serializeClients(room) {
  const list = [];
  for (const c of room.clients.values()) {
    list.push({
      clientId: c.clientId,
      label: c.label,
      online: Boolean(c.res && !c.res.writableEnded),
      connectedAt: c.connectedAt,
      lastSeenAt: c.lastSeenAt,
    });
  }
  return list;
}

function notifyHostClientsChanged(room) {
  if (room.hostRes) {
    writeSse(room.hostRes, 'clientsChanged', {
      clients: serializeClients(room),
      onlineCount: [...room.clients.values()].filter((c) => c.res && !c.res.writableEnded).length,
    });
  }
}

function destroyRoom(roomId, reason = 'host_stopped') {
  const room = rooms.get(roomId);
  if (!room) return;
  if (room.graceTimer) {
    clearTimeout(room.graceTimer);
    room.graceTimer = null;
  }
  if (room.pairCode && pairCodeIndex.get(room.pairCode) === roomId) {
    pairCodeIndex.delete(room.pairCode);
  }
  for (const c of room.clients.values()) {
    if (c.res && !c.res.writableEnded) {
      writeSse(c.res, 'kicked', { reason });
      try { c.res.end(); } catch (_) {}
    }
  }
  room.clients.clear();
  if (room.hostRes && !room.hostRes.writableEnded) {
    try { room.hostRes.end(); } catch (_) {}
  }
  room.hostRes = null;
  room.eventRing = [];
  room.latestSnapshot = null;
  rooms.delete(roomId);
  broadcastRoomsHubUpdate();
}

function parseUserAgentLabel(ua) {
  const s = String(ua || '');
  if (/iPhone/i.test(s)) return 'iPhone';
  if (/iPad/i.test(s)) return 'iPad';
  if (/Android/i.test(s)) {
    const m = s.match(/Android[^;]*;\s*([^)]+)\)/i);
    if (m && m[1]) return m[1].replace(/\s*Build\/.*$/i, '').trim().slice(0, 32) || 'Android';
    return 'Android';
  }
  if (/Windows/i.test(s)) return 'Windows Browser';
  if (/Macintosh|Mac OS/i.test(s)) return 'Mac Browser';
  if (/Linux/i.test(s)) return 'Linux Browser';
  return 'Mobile Browser';
}

// ─── Static File Serving for Mobile PWA ───
const STATIC_FILES = new Map([
  ['/', { file: 'index.html', mime: 'text/html; charset=utf-8', isHtml: true }],
  ['/index.html', { file: 'index.html', mime: 'text/html; charset=utf-8', isHtml: true }],
  ['/app.css', { file: 'app.css', mime: 'text/css; charset=utf-8', isHtml: false }],
  ['/app.js', { file: 'app.js', mime: 'application/javascript; charset=utf-8', isHtml: false }],
  ['/manifest.json', { file: 'manifest.json', mime: 'application/manifest+json; charset=utf-8', isHtml: false }],
  ['/icon.svg', { file: 'icon.svg', mime: 'image/svg+xml; charset=utf-8', isHtml: false }],
]);

function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return false;
  const fullPath = path.join(MOBILE_DIR, entry.file);
  if (!fs.existsSync(fullPath)) {
    sendJson(res, 404, { ok: false, error: 'Mobile asset missing' });
    return true;
  }
  const st = fs.statSync(fullPath);
  const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
  if (req.headers['if-none-match'] === etag) {
    setSecurityHeaders(res, entry.isHtml);
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return true;
  }
  const buf = fs.readFileSync(fullPath);
  setSecurityHeaders(res, entry.isHtml);
  res.writeHead(200, {
    'Content-Type': entry.mime,
    'Cache-Control': 'no-cache',
    ETag: etag,
    'Content-Length': buf.length,
  });
  res.end(buf);
  return true;
}

// ─── Request Handler ───
async function handleRequest(req, res) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const pathname = urlObj.pathname;
  const method = (req.method || 'GET').toUpperCase();
  const ip = getClientIp(req);

  try {
    // 1. Mobile PWA static assets
    if (method === 'GET' && STATIC_FILES.has(pathname)) {
      serveStatic(req, res, pathname);
      return;
    }

    // 2. Health check
    if (method === 'GET' && pathname === '/api/health') {
      const policy = getAuthPolicy();
      sendJson(res, 200, {
        ok: true,
        service: 'zerog-remote-relay',
        transport: 'vps',
        version: RELAY_VERSION,
        authRequired: policy.authRequired,
        supportsKey: policy.supportsKey,
        supportsUsers: policy.supportsUsers,
        roomsCount: rooms.size,
        uptimeSec: Math.floor(process.uptime()),
        ...mcpGateway.getHealthStats(),
      });
      return;
    }

    // 2b. Remote MCP Gateway (Streamable HTTP + OAuth 2.0/2.1 + Desktop Host SSE Tunnel + Multi-Host Router)
    if (
      pathname === '/mcp' ||
      pathname.startsWith('/mcp/') ||
      pathname.startsWith('/api/mcp/') ||
      pathname.startsWith('/.well-known/') ||
      pathname.startsWith('/oauth/')
    ) {
      const handled = await mcpGateway.handleRequest(req, res, urlObj, pathname, method, ip);
      if (handled) return;
    }

    // 3. Host Register (VS Code -> Relay)
    if (method === 'POST' && pathname === '/api/host/register') {
      if (!checkRateLimit(`reg:${ip}`, 40, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: 'Too many registration attempts. Try again shortly.' });
        return;
      }
      const body = await readJsonBody(req, 64 * 1024);
      const authRes = verifyHostCredentials(body);
      if (!authRes.ok) {
        sendJson(res, 401, { ok: false, error: authRes.error });
        return;
      }

      const deviceName = String(body.deviceName || 'ZeroG Desktop').trim().slice(0, 80) || 'ZeroG Desktop';
      const workspaceName = String(body.workspaceName || '').trim().slice(0, 100);
      const cwd = String(body.cwd || '').trim().slice(0, 260);
      const hostname = String(body.hostname || '').trim().slice(0, 80);
      const hostType = body.hostType === 'cli' ? 'cli' : 'vscode';
      const lanUrls = sanitizeLanUrls(body.lanUrls);
      const readOnly = Boolean(body.readOnly);
      const hostSecret = String(body.hostSecret || '').trim();
      const hostSecretHash = hostSecret ? sha256Hex(hostSecret) : '';
      const preferredRoomId = String(body.preferredRoomId || '').trim();
      const validPreferred = /^zg_[A-Za-z0-9_-]{8,48}$/.test(preferredRoomId) ? preferredRoomId : '';

      let room = null;
      if (validPreferred && rooms.has(validPreferred)) {
        const existing = rooms.get(validPreferred);
        // Only allow re-attaching if same owner AND matching hostSecretHash
        if (existing.owner === authRes.owner && hostSecretHash && safeEqual(existing.hostSecretHash, hostSecretHash)) {
          room = existing;
          if (room.graceTimer) {
            clearTimeout(room.graceTimer);
            room.graceTimer = null;
          }
          room.deviceName = deviceName;
          room.workspaceName = workspaceName;
          room.cwd = cwd;
          room.hostname = hostname;
          room.hostType = hostType;
          if (lanUrls.length) room.lanUrls = lanUrls;
          room.authKind = authRes.authKind || room.authKind || 'user';
          room.readOnly = readOnly;
          room.hostConnectedAt = Date.now();
          room.hostDisconnectedAt = 0;
          if (!room.pairCode || Date.now() >= room.pairCodeExpiresAt) {
            setRoomPairCode(room);
          }
        }
      }

      if (!room) {
        if (rooms.size >= CONFIG.maxRooms) {
          sendJson(res, 503, { ok: false, error: 'Relay room capacity reached.' });
          return;
        }
        const roomId = validPreferred && !rooms.has(validPreferred) ? validPreferred : randRoomId();
        room = {
          roomId,
          owner: authRes.owner,
          authKind: authRes.authKind || 'user',
          hostSecretHash: hostSecretHash || sha256Hex(randToken(24)),
          hostToken: randToken(32),
          pairToken: randToken(24),
          pairCode: '',
          pairCodeExpiresAt: 0,
          deviceName,
          workspaceName,
          cwd,
          hostname,
          hostType,
          lanUrls,
          readOnly,
          tabsCount: 0,
          streamingCount: 0,
          pendingActionCount: 0,
          tabsPreview: [],
          createdAt: Date.now(),
          hostConnectedAt: Date.now(),
          hostDisconnectedAt: 0,
          hostRes: null,
          graceTimer: null,
          clients: new Map(),
          seq: 0,
          eventRing: [],
          latestSnapshot: null,
        };
        setRoomPairCode(room);
        rooms.set(roomId, room);
      }

      broadcastRoomsHubUpdate();

      const baseUrl = getBaseUrl(req);
      const mobileUrl = `${baseUrl}/?r=${encodeURIComponent(room.roomId)}&t=${encodeURIComponent(room.pairToken)}`;

      sendJson(res, 200, {
        ok: true,
        roomId: room.roomId,
        hostToken: room.hostToken,
        pairToken: room.pairToken,
        pairCode: room.pairCode,
        pairCodeExpiresAt: room.pairCodeExpiresAt,
        mobileUrl,
        baseUrl,
        clients: serializeClients(room),
      });
      return;
    }

    // 4. Host SSE Event Stream (Relay -> VS Code)
    if (method === 'GET' && pathname === '/api/host/events') {
      const roomId = String(urlObj.searchParams.get('roomId') || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 401, { ok: false, error: 'Invalid host session' });
        return;
      }

      if (room.graceTimer) {
        clearTimeout(room.graceTimer);
        room.graceTimer = null;
      }
      if (room.hostRes && !room.hostRes.writableEnded) {
        try { room.hostRes.end(); } catch (_) {}
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      room.hostRes = res;
      room.hostConnectedAt = Date.now();
      room.hostDisconnectedAt = 0;

      writeSse(res, 'connected', {
        roomId: room.roomId,
        clients: serializeClients(room),
      });

      // Notify connected phones that desktop host is online
      for (const c of room.clients.values()) {
        if (c.res) writeSse(c.res, 'hostStatus', { online: true, readOnly: room.readOnly, deviceName: room.deviceName });
      }
      broadcastRoomsHubUpdate();

      req.on('close', () => {
        if (room.hostRes !== res) return;
        room.hostRes = null;
        room.hostDisconnectedAt = Date.now();
        for (const c of room.clients.values()) {
          if (c.res) writeSse(c.res, 'hostStatus', { online: false, readOnly: room.readOnly, deviceName: room.deviceName });
        }
        broadcastRoomsHubUpdate();
        if (room.graceTimer) clearTimeout(room.graceTimer);
        room.graceTimer = setTimeout(() => {
          if (!room.hostRes) {
            destroyRoom(room.roomId, 'host_timeout');
          }
        }, CONFIG.roomGraceMs);
      });
      return;
    }

    // 5. Host Push Events / Snapshot (VS Code -> Relay -> Phones)
    if (method === 'POST' && pathname === '/api/host/push') {
      const body = await readJsonBody(req, 24 * 1024 * 1024);
      const roomId = String(body.roomId || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 401, { ok: false, error: 'Invalid host session' });
        return;
      }

      let hubMetaChanged = false;
      if (typeof body.readOnly === 'boolean' && body.readOnly !== room.readOnly) {
        room.readOnly = body.readOnly;
        hubMetaChanged = true;
        for (const c of room.clients.values()) {
          if (c.res) writeSse(c.res, 'hostStatus', { online: Boolean(room.hostRes), readOnly: room.readOnly, deviceName: room.deviceName });
        }
      }
      if (typeof body.deviceName === 'string' && body.deviceName.trim() && body.deviceName.trim() !== room.deviceName) {
        room.deviceName = body.deviceName.trim().slice(0, 80);
        hubMetaChanged = true;
      }
      if (typeof body.workspaceName === 'string' && body.workspaceName.trim() !== room.workspaceName) {
        room.workspaceName = body.workspaceName.trim().slice(0, 100);
        hubMetaChanged = true;
        for (const c of room.clients.values()) {
          if (c.res) {
            writeSse(c.res, 'hostStatus', {
              online: Boolean(room.hostRes),
              readOnly: room.readOnly,
              deviceName: room.deviceName,
              workspaceName: room.workspaceName,
              cwd: room.cwd || '',
            });
          }
        }
      }
      if (typeof body.cwd === 'string' && body.cwd.trim() !== room.cwd) {
        room.cwd = body.cwd.trim().slice(0, 260);
        hubMetaChanged = true;
      }
      if (Array.isArray(body.lanUrls)) {
        const nextLan = sanitizeLanUrls(body.lanUrls);
        if (JSON.stringify(nextLan) !== JSON.stringify(room.lanUrls || [])) {
          room.lanUrls = nextLan;
          hubMetaChanged = true;
        }
      }

      const targetClientId = String(body.targetClientId || '').trim();

      if (body.snapshot && typeof body.snapshot === 'object') {
        if (Array.isArray(body.snapshot.tabs)) {
          if (updateRoomTabsMeta(room, body.snapshot.tabs)) hubMetaChanged = true;
        }
        room.seq += 1;
        const wrapped = { seq: room.seq, ts: Date.now(), snapshot: body.snapshot };
        if (!targetClientId) {
          room.latestSnapshot = wrapped;
        }
        for (const c of room.clients.values()) {
          if (!c.res) continue;
          if (targetClientId && c.clientId !== targetClientId) continue;
          writeSse(c.res, 'snapshot', wrapped);
        }
      }

      const events = Array.isArray(body.events) ? body.events : [];
      if (events.length) {
        const stamped = [];
        for (const ev of events) {
          if (ev?.type === 'tabsSummary' && Array.isArray(ev.tabs)) {
            if (updateRoomTabsMeta(room, ev.tabs)) hubMetaChanged = true;
          }
          room.seq += 1;
          const item = { seq: room.seq, ts: Date.now(), event: ev };
          stamped.push(item);
          if (!targetClientId) {
            room.eventRing.push(item);
            if (room.eventRing.length > CONFIG.maxEventRing) {
              room.eventRing.shift();
            }
          }
        }
        for (const c of room.clients.values()) {
          if (!c.res) continue;
          if (targetClientId && c.clientId !== targetClientId) continue;
          writeSse(c.res, 'events', { items: stamped });
        }
      }

      if (hubMetaChanged) broadcastRoomsHubUpdate();

      sendJson(res, 200, { ok: true, seq: room.seq });
      return;
    }

    // 6. Host Rotate Pair Token / Code
    if (method === 'POST' && pathname === '/api/host/rotate-token') {
      const body = await readJsonBody(req, 32 * 1024);
      const roomId = String(body.roomId || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 401, { ok: false, error: 'Invalid host session' });
        return;
      }

      room.pairToken = randToken(24);
      setRoomPairCode(room);
      if (body.kickExisting) {
        if (room.owner) {
          ownerRevokedBefore.set(room.owner, Date.now());
        }
        for (const c of room.clients.values()) {
          if (c.accountTokenHash) {
            revokedAccountTokens.set(c.accountTokenHash, c.accountTokenExp || (Date.now() + CONFIG.accountTokenTtlMs));
          }
          if (c.res && !c.res.writableEnded) {
            writeSse(c.res, 'kicked', { reason: 'token_rotated' });
            try { c.res.end(); } catch (_) {}
          }
        }
        room.clients.clear();
        notifyHostClientsChanged(room);
      }

      const baseUrl = getBaseUrl(req);
      const mobileUrl = `${baseUrl}/?r=${encodeURIComponent(room.roomId)}&t=${encodeURIComponent(room.pairToken)}`;
      sendJson(res, 200, {
        ok: true,
        pairToken: room.pairToken,
        pairCode: room.pairCode,
        pairCodeExpiresAt: room.pairCodeExpiresAt,
        mobileUrl,
        clients: serializeClients(room),
      });
      return;
    }

    // 7. Host Kick Clients
    if (method === 'POST' && pathname === '/api/host/kick') {
      const body = await readJsonBody(req, 32 * 1024);
      const roomId = String(body.roomId || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 401, { ok: false, error: 'Invalid host session' });
        return;
      }
      const targetId = String(body.clientId || '').trim();
      for (const [cid, c] of room.clients) {
        if (targetId && cid !== targetId) continue;
        if (c.accountTokenHash) {
          revokedAccountTokens.set(c.accountTokenHash, c.accountTokenExp || (Date.now() + CONFIG.accountTokenTtlMs));
        }
        if (c.res && !c.res.writableEnded) {
          writeSse(c.res, 'kicked', { reason: 'kicked_by_host' });
          try { c.res.end(); } catch (_) {}
        }
        room.clients.delete(cid);
      }
      notifyHostClientsChanged(room);
      sendJson(res, 200, { ok: true, clients: serializeClients(room) });
      return;
    }

    // 8. Host Unregister
    if (method === 'POST' && pathname === '/api/host/unregister') {
      const body = await readJsonBody(req, 32 * 1024);
      const roomId = String(body.roomId || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      destroyRoom(roomId, 'host_stopped');
      sendJson(res, 200, { ok: true });
      return;
    }

    // 8b. Host File Transfer Endpoints (PC <-> Relay ephemeral binary streaming)
    const hostXferMatch = pathname.match(/^\/api\/host\/file-transfer\/([a-f0-9]{24,64})(\/(fail|complete))?$/);
    if (hostXferMatch) {
      const transferId = hostXferMatch[1];
      const subAction = hostXferMatch[3] || '';
      const xfer = fileTransfers.get(transferId);
      if (!xfer) {
        sendJson(res, 404, { ok: false, error: 'File transfer expired or not found' });
        return;
      }
      const room = rooms.get(xfer.roomId);
      const token = getBearerToken(req, urlObj);
      if (!room || !safeEqual(token, room.hostToken)) {
        sendJson(res, 401, { ok: false, error: 'Invalid host token for transfer' });
        return;
      }

      // Host uploads requested file bytes to Relay (PC -> Phone download)
      if (method === 'POST' && !subAction && xfer.kind === 'download') {
        const fileName = sanitizeFileName(decodeHeaderUri(req.headers['x-file-name']) || xfer.fileName);
        const declaredSize = Number(req.headers['x-file-size'] || req.headers['content-length'] || 0);
        if (declaredSize > MAX_FILE_TRANSFER_BYTES) {
          xfer.state = 'error';
          xfer.error = `文件超出上限 (${Math.round(MAX_FILE_TRANSFER_BYTES / (1024 * 1024))} MB)`;
          resolveTransferWaiters(xfer);
          sendJson(res, 413, { ok: false, error: xfer.error });
          return;
        }
        xfer.fileName = fileName;
        xfer.size = declaredSize;
        xfer.state = 'streaming';
        xfer.tmpPath = path.join(FILE_XFER_DIR, `dl_${transferId}.bin`);
        try {
          const written = await streamRequestToTempFile(req, xfer.tmpPath, MAX_FILE_TRANSFER_BYTES, (n) => {
            xfer.receivedBytes = n;
          });
          xfer.size = written;
          xfer.receivedBytes = written;
          xfer.state = 'ready';
          xfer.expiresAt = Date.now() + FILE_TRANSFER_TTL_MS;
          evictFileTransfersIfNeeded();
          resolveTransferWaiters(xfer);
          sendJson(res, 200, { ok: true, size: written });
        } catch (err) {
          xfer.state = 'error';
          xfer.error = err?.message || 'Host upload failed';
          resolveTransferWaiters(xfer);
          sendJson(res, err?.statusCode || 500, { ok: false, error: xfer.error });
        }
        return;
      }

      // Host reports error preparing download
      if (method === 'POST' && subAction === 'fail') {
        const body = await readJsonBody(req, 16 * 1024);
        xfer.state = 'error';
        xfer.error = String(body.error || '电脑端读取文件失败');
        resolveTransferWaiters(xfer);
        sendJson(res, 200, { ok: true });
        return;
      }

      // Host pulls phone-uploaded file bytes from Relay (Phone -> PC upload)
      if (method === 'GET' && !subAction && xfer.kind === 'upload') {
        if (!xfer.tmpPath || !fs.existsSync(xfer.tmpPath)) {
          sendJson(res, 404, { ok: false, error: 'Uploaded payload missing' });
          return;
        }
        const st = fs.statSync(xfer.tmpPath);
        streamFileToHttp(req, res, xfer.tmpPath, xfer.fileName, st.size);
        return;
      }

      // Host confirms phone-uploaded file saved on PC
      if (method === 'POST' && subAction === 'complete' && xfer.kind === 'upload') {
        const body = await readJsonBody(req, 32 * 1024);
        if (xfer.tmpPath) {
          try { fs.unlinkSync(xfer.tmpPath); } catch (_) {}
          xfer.tmpPath = '';
        }
        if (body.ok) {
          xfer.state = 'ready';
          xfer.savedPath = String(body.savedPath || '');
          xfer.relativePath = String(body.relativePath || '');
          xfer.fileName = sanitizeFileName(body.fileName || xfer.fileName);
          xfer.size = Number(body.size || xfer.size || 0);
        } else {
          xfer.state = 'error';
          xfer.error = String(body.error || '电脑端保存文件失败');
        }
        xfer.expiresAt = Date.now() + 60 * 1000;
        resolveTransferWaiters(xfer);
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 400, { ok: false, error: 'Invalid file transfer action' });
      return;
    }

    // 9. Phone Client Account Login (Fixed Username + Password — survives Relay & PC restarts!)
    if (method === 'POST' && pathname === '/api/client/account-login') {
      if (!checkRateLimit(`acct:${ip}`, 15, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: '登录尝试次数过多，请几分钟后再试。' });
        return;
      }
      const body = await readJsonBody(req, 32 * 1024);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const policy = getAuthPolicy();
      if (!policy.supportsUsers) {
        sendJson(res, 400, { ok: false, error: '当前中继服务器尚未配置 users.json 多用户账号，请使用扫码/配对码登录，或在服务器配置 users.json。' });
        return;
      }
      const expected = username ? policy.users.get(username) : '';
      if (!username || !password || !expected || !safeEqual(password, expected)) {
        sendJson(res, 401, { ok: false, error: '账号或密码错误。' });
        return;
      }
      const signed = signAccountToken(username, expected);
      sendJson(res, 200, {
        ok: true,
        mode: 'user',
        username,
        accountToken: signed.token,
        expiresAt: signed.expiresAt,
        rooms: listRoomsForOwner(username),
      });
      return;
    }

    // 9a2. Phone Client Access Key / Open Login (enters the same All-Devices Hub!)
    if (method === 'POST' && pathname === '/api/client/key-login') {
      if (!checkRateLimit(`acct:${ip}`, 15, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: '登录尝试次数过多，请几分钟后再试。' });
        return;
      }
      const policy = getAuthPolicy();
      const body = await readJsonBody(req, 32 * 1024);
      if (!policy.authRequired) {
        const signed = signOpenAccessToken();
        const verified = { ok: true, mode: 'open', ownerScope: '__open__', username: 'Open Mode' };
        sendJson(res, 200, {
          ok: true,
          mode: 'open',
          username: 'Open Mode',
          accountToken: signed.token,
          expiresAt: signed.expiresAt,
          rooms: listRoomsForVerified(verified),
        });
        return;
      }
      if (!policy.supportsKey) {
        sendJson(res, 400, { ok: false, error: '当前服务器未开启 Access Key 登录，请使用账号密码登录。' });
        return;
      }
      const key = String(body.accessKey || '').trim();
      let matched = false;
      for (const k of STATIC_ACCESS_KEYS) {
        if (safeEqual(key, k)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        sendJson(res, 401, { ok: false, error: 'Access Key 错误。' });
        return;
      }
      const signed = signKeyAccessToken(key);
      const verified = { ok: true, mode: 'key', ownerScope: '__key__', username: 'Access Key' };
      sendJson(res, 200, {
        ok: true,
        mode: 'key',
        username: 'Access Key',
        accountToken: signed.token,
        expiresAt: signed.expiresAt,
        rooms: listRoomsForVerified(verified),
      });
      return;
    }

    // 9b. Phone Account Rooms List (Bearer accountToken)
    if (method === 'GET' && pathname === '/api/client/account-rooms') {
      if (!checkRateLimit(`acctrooms:${ip}`, 120, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: '请求过于频繁，请稍后再试。' });
        return;
      }
      const token = getBearerToken(req, urlObj);
      const verified = verifyAccountToken(token);
      if (!verified.ok) {
        sendJson(res, 401, { ok: false, error: verified.error });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        mode: verified.mode,
        username: verified.username,
        expiresAt: verified.expiresAt,
        rooms: listRoomsForVerified(verified),
      });
      return;
    }

    // 9b2. Live SSE Stream of All Connected Devices for the Devices Hub (Bearer accountToken or ?token=)
    if (method === 'GET' && pathname === '/api/client/rooms-events') {
      const token = getBearerToken(req, urlObj);
      const verified = verifyAccountToken(token);
      if (!verified.ok) {
        sendJson(res, 401, { ok: false, error: verified.error });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      const sub = { res, verified };
      roomsHubSubscribers.add(sub);
      writeSse(res, 'rooms', {
        mode: verified.mode,
        username: verified.username,
        rooms: listRoomsForVerified(verified),
      });
      req.on('close', () => {
        roomsHubSubscribers.delete(sub);
      });
      return;
    }

    // 9c. Phone Account Attach to Room (Bearer accountToken -> issues live clientToken for that room)
    if (method === 'POST' && pathname === '/api/client/attach-room') {
      if (!checkRateLimit(`attach:${ip}`, 120, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: '连接请求过于频繁，请稍后再试。' });
        return;
      }
      const token = getBearerToken(req, urlObj);
      const verified = verifyAccountToken(token);
      if (!verified.ok) {
        sendJson(res, 401, { ok: false, error: verified.error });
        return;
      }
      const body = await readJsonBody(req, 32 * 1024);
      const label = String(body.label || '').trim().slice(0, 48) || parseUserAgentLabel(req.headers['user-agent']);
      const fullLabel = `${label} (${verified.username})`;
      const requestedRoomId = String(body.roomId || '').trim();
      const owned = listRoomsForVerified(verified);

      let room = null;
      if (requestedRoomId) {
        const candidate = rooms.get(requestedRoomId);
        if (candidate && canAccountAccessRoom(candidate, verified)) {
          room = candidate;
        }
      }
      if (!room && owned.length > 0) {
        room = rooms.get(owned[0].roomId) || null;
      }

      if (!room) {
        sendJson(res, 200, {
          ok: true,
          waitingForHost: true,
          username: verified.username,
          rooms: [],
        });
        return;
      }

      // Reuse existing client record if phone passes previous clientId owned by this account,
      // or reuse a stale offline record with the same (accountUser, label) to avoid ghost buildup.
      const prevClientId = String(body.prevClientId || '').trim();
      let client = prevClientId ? room.clients.get(prevClientId) : null;
      if (!client || client.accountUser !== verified.ownerScope) {
        client = null;
        for (const existing of room.clients.values()) {
          if (
            existing.accountUser === verified.ownerScope &&
            existing.label === fullLabel &&
            (!existing.res || existing.res.writableEnded)
          ) {
            client = existing;
            break;
          }
        }
      }
      if (!client) {
        const clientId = 'm_' + crypto.randomBytes(6).toString('hex');
        const clientToken = randToken(24);
        client = {
          clientId,
          clientToken,
          accountUser: verified.ownerScope,
          accountTokenHash: verified.tokenHash,
          accountTokenExp: verified.expiresAt,
          label: fullLabel,
          connectedAt: Date.now(),
          lastSeenAt: Date.now(),
          res: null,
        };
        room.clients.set(clientId, client);
      } else {
        client.accountTokenHash = verified.tokenHash;
        client.accountTokenExp = verified.expiresAt;
        client.lastSeenAt = Date.now();
      }
      notifyHostClientsChanged(room);

      sendJson(res, 200, {
        ok: true,
        waitingForHost: false,
        username: verified.username,
        roomId: room.roomId,
        clientId: client.clientId,
        clientToken: client.clientToken,
        deviceName: room.deviceName,
        workspaceName: room.workspaceName,
        hostType: room.hostType || 'vscode',
        readOnly: room.readOnly,
        hostOnline: Boolean(room.hostRes && !room.hostRes.writableEnded),
        rooms: owned,
      });
      return;
    }

    // 10. Phone Client Auth (QR pairToken OR 6-digit pairCode OR existing clientToken)
    if (method === 'POST' && pathname === '/api/client/auth') {
      if (!checkRateLimit(`cauth:${ip}`, 18, 5 * 60 * 1000)) {
        sendJson(res, 429, { ok: false, error: 'Too many pairing attempts. Please wait a few minutes.' });
        return;
      }
      const body = await readJsonBody(req, 32 * 1024);
      const label = String(body.label || '').trim().slice(0, 48) || parseUserAgentLabel(req.headers['user-agent']);

      // Mode A: Resume existing client session token
      const existingRoomId = String(body.roomId || '').trim();
      const existingClientToken = String(body.clientToken || '').trim();
      if (existingRoomId && existingClientToken) {
        const room = rooms.get(existingRoomId);
        if (room) {
          for (const c of room.clients.values()) {
            if (safeEqual(c.clientToken, existingClientToken)) {
              c.lastSeenAt = Date.now();
              sendJson(res, 200, {
                ok: true,
                roomId: room.roomId,
                clientId: c.clientId,
                clientToken: c.clientToken,
                deviceName: room.deviceName,
                workspaceName: room.workspaceName,
                readOnly: room.readOnly,
                hostOnline: Boolean(room.hostRes),
              });
              return;
            }
          }
        }
        sendJson(res, 401, { ok: false, error: 'Session expired or desktop disconnected. Please pair again.' });
        return;
      }

      // Mode B: Pair via roomId + pairToken (from QR code link)
      let room = null;
      const pairToken = String(body.pairToken || '').trim();
      const rawPairCode = String(body.pairCode || '').replace(/[^0-9]/g, '');

      if (existingRoomId && pairToken) {
        const candidate = rooms.get(existingRoomId);
        if (candidate && safeEqual(pairToken, candidate.pairToken)) {
          room = candidate;
        }
      } else if (rawPairCode.length === 6) {
        // Mode C: Pair via 6-digit code
        const matchedRoomId = pairCodeIndex.get(rawPairCode);
        if (matchedRoomId) {
          const candidate = rooms.get(matchedRoomId);
          if (candidate && safeEqual(rawPairCode, candidate.pairCode) && Date.now() < candidate.pairCodeExpiresAt) {
            room = candidate;
          }
        }
      }

      if (!room) {
        sendJson(res, 401, { ok: false, error: '配对码或链接无效 / 已过期，请在电脑端重新查看或刷新。' });
        return;
      }

      const clientId = 'm_' + crypto.randomBytes(6).toString('hex');
      const clientToken = randToken(24);
      room.clients.set(clientId, {
        clientId,
        clientToken,
        label,
        connectedAt: Date.now(),
        lastSeenAt: Date.now(),
        res: null,
      });
      notifyHostClientsChanged(room);

      sendJson(res, 200, {
        ok: true,
        roomId: room.roomId,
        clientId,
        clientToken,
        deviceName: room.deviceName,
        workspaceName: room.workspaceName,
        readOnly: room.readOnly,
        hostOnline: Boolean(room.hostRes),
      });
      return;
    }

    // 10. Phone Client SSE Stream (Relay -> Phone)
    if (method === 'GET' && pathname === '/api/client/events') {
      const roomId = String(urlObj.searchParams.get('roomId') || '').trim();
      const token = getBearerToken(req, urlObj);
      const since = Number(urlObj.searchParams.get('since') || 0);
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(res, 401, { ok: false, error: 'Room not found' });
        return;
      }
      let client = null;
      for (const c of room.clients.values()) {
        if (safeEqual(c.clientToken, token)) {
          client = c;
          break;
        }
      }
      if (!client) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized client' });
        return;
      }

      if (client.res && !client.res.writableEnded) {
        try { client.res.end(); } catch (_) {}
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      client.res = res;
      client.lastSeenAt = Date.now();
      notifyHostClientsChanged(room);

      writeSse(res, 'init', {
        roomId: room.roomId,
        clientId: client.clientId,
        deviceName: room.deviceName,
        workspaceName: room.workspaceName,
        readOnly: room.readOnly,
        hostOnline: Boolean(room.hostRes),
        seq: room.seq,
      });

      // Replay missed events if possible, otherwise send latest snapshot & ask host for fresh one
      const oldestSeq = room.eventRing.length ? room.eventRing[0].seq : room.seq + 1;
      if (since > 0 && since >= oldestSeq - 1 && since <= room.seq) {
        const missed = room.eventRing.filter((e) => e.seq > since);
        if (missed.length) {
          writeSse(res, 'events', { items: missed });
        }
      } else {
        if (room.latestSnapshot) {
          writeSse(res, 'snapshot', room.latestSnapshot);
        }
        if (room.hostRes) {
          writeSse(room.hostRes, 'command', {
            clientId: client.clientId,
            command: { type: 'requestSnapshot' },
          });
        }
      }

      req.on('close', () => {
        if (client.res === res) {
          client.res = null;
          client.lastSeenAt = Date.now();
          notifyHostClientsChanged(room);
        }
      });
      return;
    }

    // 11. Phone Client Command (Phone -> Relay -> VS Code)
    if (method === 'POST' && pathname === '/api/client/command') {
      const body = await readJsonBody(req, 24 * 1024 * 1024);
      const roomId = String(body.roomId || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(res, 404, { ok: false, error: 'Room not found or desktop disconnected.' });
        return;
      }
      let client = null;
      for (const c of room.clients.values()) {
        if (safeEqual(c.clientToken, token)) {
          client = c;
          break;
        }
      }
      if (!client) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized client.' });
        return;
      }
      if (!room.hostRes || room.hostRes.writableEnded) {
        sendJson(res, 503, { ok: false, error: 'Desktop VS Code is currently offline.' });
        return;
      }
      const command = body.command;
      if (!command || typeof command !== 'object' || !command.type) {
        sendJson(res, 400, { ok: false, error: 'Missing command.type' });
        return;
      }

      // Enforce read-only guard on Relay side too (double safety alongside Host check)
      const READ_ONLY_ALLOWED = new Set([
        'requestSnapshot',
        'selectTab',
        'listSessions',
        'searchSessions',
        'searchFiles',
        'getUsage',
        'getTokenMeter',
        'getNetworkDiag',
        'getMcp',
        'getStorageSummary',
        'listWebConversations',
        'readFileSnippet',
        'listWorkspaces',
        'listDirectory',
        'listDirectoryFiles',
      ]);
      if (room.readOnly && !READ_ONLY_ALLOWED.has(command.type)) {
        sendJson(res, 403, { ok: false, error: '当前电脑端设置为「仅查看」模式，不允许远程操作。' });
        return;
      }

      client.lastSeenAt = Date.now();
      writeSse(room.hostRes, 'command', {
        clientId: client.clientId,
        clientLabel: client.label,
        command,
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    // 12. Phone Client File Download Init (Phone -> Relay -> PC streams file -> signed download URL)
    if (method === 'POST' && pathname === '/api/client/file-download-init') {
      const body = await readJsonBody(req, 32 * 1024);
      const roomId = String(body.roomId || '').trim();
      const reqPath = String(body.path || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(res, 404, { ok: false, error: 'Room not found or desktop disconnected.' });
        return;
      }
      let client = null;
      for (const c of room.clients.values()) {
        if (safeEqual(c.clientToken, token)) { client = c; break; }
      }
      if (!client) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized client.' });
        return;
      }
      if (!room.hostRes || room.hostRes.writableEnded) {
        sendJson(res, 503, { ok: false, error: '电脑端当前离线，无法下载文件。' });
        return;
      }
      if (!reqPath) {
        sendJson(res, 400, { ok: false, error: '缺少文件路径' });
        return;
      }

      const transferId = crypto.randomBytes(24).toString('hex');
      const xfer = {
        id: transferId,
        kind: 'download',
        roomId: room.roomId,
        clientId: client.clientId,
        state: 'pending',
        fileName: sanitizeFileName(path.basename(reqPath)),
        size: 0,
        receivedBytes: 0,
        tmpPath: '',
        error: '',
        savedPath: '',
        relativePath: '',
        createdAt: Date.now(),
        expiresAt: Date.now() + FILE_TRANSFER_TTL_MS,
        waiters: [],
      };
      fileTransfers.set(transferId, xfer);

      writeSse(room.hostRes, 'command', {
        clientId: client.clientId,
        clientLabel: client.label,
        command: {
          type: 'uploadFileToRelay',
          transferId,
          path: reqPath,
          maxBytes: MAX_FILE_TRANSFER_BYTES,
        },
      });

      sendJson(res, 200, {
        ok: true,
        transferId,
        status: xfer.state,
        fileName: xfer.fileName,
        size: xfer.size,
        receivedBytes: xfer.receivedBytes,
        downloadUrl: '',
      });
      return;
    }

    // 13. Phone Client File Transfer Status Poll
    const xferStatusMatch = pathname.match(/^\/api\/client\/file-transfer\/([a-f0-9]{24,64})\/status$/);
    if (method === 'GET' && xferStatusMatch) {
      const transferId = xferStatusMatch[1];
      const xfer = fileTransfers.get(transferId);
      if (!xfer) {
        sendJson(res, 404, { ok: false, error: '传输任务已过期或不存在' });
        return;
      }
      const room = rooms.get(xfer.roomId);
      const token = getBearerToken(req, urlObj);
      let authed = false;
      if (room) {
        for (const c of room.clients.values()) {
          if (safeEqual(c.clientToken, token)) { authed = true; break; }
        }
      }
      if (!authed) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized client.' });
        return;
      }
      sendJson(res, 200, {
        ok: xfer.state !== 'error',
        transferId: xfer.id,
        status: xfer.state,
        fileName: xfer.fileName,
        size: xfer.size,
        receivedBytes: xfer.receivedBytes,
        error: xfer.error || '',
        savedPath: xfer.savedPath || '',
        relativePath: xfer.relativePath || '',
        downloadUrl:
          xfer.state === 'ready' && xfer.kind === 'download'
            ? `/api/client/file-dl/${xfer.id}/${encodeURIComponent(xfer.fileName)}`
            : '',
      });
      return;
    }

    // 14. Phone / Browser / Android DownloadManager Direct Binary Download (48-hex crypto token, 5 min TTL)
    const dlMatch = pathname.match(/^\/api\/client\/file-dl\/([a-f0-9]{24,64})(?:\/.*)?$/);
    if (method === 'GET' && dlMatch) {
      const transferId = dlMatch[1];
      const xfer = fileTransfers.get(transferId);
      if (!xfer || xfer.kind !== 'download' || xfer.state !== 'ready' || !xfer.tmpPath || !fs.existsSync(xfer.tmpPath)) {
        sendJson(res, 404, { ok: false, error: '下载链接已过期或文件尚未就绪，请重新发起下载。' });
        return;
      }
      const st = fs.statSync(xfer.tmpPath);
      streamFileToHttp(req, res, xfer.tmpPath, xfer.fileName, st.size);
      return;
    }

    // 15. Phone Client Binary File Upload (Phone -> Relay -> PC Workspace / Chat Attachment)
    if (method === 'POST' && pathname === '/api/client/file-upload') {
      const roomId = String(req.headers['x-room-id'] || urlObj.searchParams.get('roomId') || '').trim();
      const token = getBearerToken(req, urlObj);
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(res, 404, { ok: false, error: 'Room not found or desktop disconnected.' });
        return;
      }
      let client = null;
      for (const c of room.clients.values()) {
        if (safeEqual(c.clientToken, token)) { client = c; break; }
      }
      if (!client) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized client.' });
        return;
      }
      if (room.readOnly) {
        sendJson(res, 403, { ok: false, error: '当前电脑端设置为「仅查看」模式，不允许上传文件。' });
        return;
      }
      if (!room.hostRes || room.hostRes.writableEnded) {
        sendJson(res, 503, { ok: false, error: '电脑端当前离线，无法上传文件。' });
        return;
      }

      const fileName = sanitizeFileName(decodeHeaderUri(req.headers['x-file-name']) || urlObj.searchParams.get('fileName') || 'upload.bin');
      const targetDir = decodeHeaderUri(req.headers['x-target-dir']) || '';
      const mode = String(req.headers['x-upload-mode'] || urlObj.searchParams.get('mode') || 'save').trim();
      const transferId = crypto.randomBytes(24).toString('hex');
      const tmpPath = path.join(FILE_XFER_DIR, `up_${transferId}.bin`);

      const xfer = {
        id: transferId,
        kind: 'upload',
        roomId: room.roomId,
        clientId: client.clientId,
        state: 'streaming',
        fileName,
        size: 0,
        receivedBytes: 0,
        tmpPath,
        error: '',
        savedPath: '',
        relativePath: '',
        createdAt: Date.now(),
        expiresAt: Date.now() + FILE_TRANSFER_TTL_MS,
        waiters: [],
      };
      fileTransfers.set(transferId, xfer);

      try {
        const written = await streamRequestToTempFile(req, tmpPath, MAX_FILE_TRANSFER_BYTES, (n) => {
          xfer.receivedBytes = n;
        });
        xfer.size = written;
        xfer.receivedBytes = written;
        xfer.state = 'pending';
        evictFileTransfersIfNeeded();

        writeSse(room.hostRes, 'command', {
          clientId: client.clientId,
          clientLabel: client.label,
          command: {
            type: 'downloadFileFromRelay',
            transferId,
            fileName,
            targetDir,
            mode,
            size: written,
          },
        });

        await waitForTransferDone(xfer, 65000);
        if (xfer.state === 'ready') {
          sendJson(res, 200, {
            ok: true,
            savedPath: xfer.savedPath,
            relativePath: xfer.relativePath,
            fileName: xfer.fileName,
            size: xfer.size,
          });
        } else if (xfer.state === 'error') {
          sendJson(res, 500, { ok: false, error: xfer.error || '电脑端保存文件失败' });
        } else {
          sendJson(res, 504, { ok: false, error: '等待电脑端拉取文件超时，请检查电脑网络连接。' });
        }
      } catch (err) {
        removeFileTransfer(transferId);
        sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || '上传失败' });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const status = err?.statusCode || 500;
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, error: err?.message || 'Internal server error' });
    } else {
      try { res.end(); } catch (_) {}
    }
  }
}

// ─── Periodic Heartbeats & Housekeeping ───
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets) {
    if (now >= b.resetAt) rateBuckets.delete(k);
  }
  for (const [th, exp] of revokedAccountTokens) {
    if (now >= exp) revokedAccountTokens.delete(th);
  }
  for (const room of rooms.values()) {
    if (room.hostRes) writeSse(room.hostRes, 'ping', { ts: now });
    let removedGhost = false;
    for (const [cid, c] of room.clients) {
      if (c.res && !c.res.writableEnded) {
        writeSse(c.res, 'ping', { ts: now });
      } else if (now - (c.lastSeenAt || c.connectedAt || 0) > 10 * 60 * 1000) {
        room.clients.delete(cid);
        removedGhost = true;
      }
    }
    if (removedGhost) notifyHostClientsChanged(room);
    if (room.pairCode && now >= room.pairCodeExpiresAt && pairCodeIndex.get(room.pairCode) === room.roomId) {
      pairCodeIndex.delete(room.pairCode);
    }
  }
  for (const sub of [...roomsHubSubscribers]) {
    if (sub.res && !sub.res.writableEnded) {
      writeSse(sub.res, 'ping', { ts: now });
    } else {
      roomsHubSubscribers.delete(sub);
    }
  }
  for (const [id, xfer] of fileTransfers) {
    if (now >= xfer.expiresAt && xfer.state !== 'streaming') {
      removeFileTransfer(id);
    }
  }
  mcpGateway.tick(now);
}, 15000).unref();

// ─── Server Startup ───
function createServer() {
  if (CONFIG.tlsCert && CONFIG.tlsKey) {
    return https.createServer(
      {
        cert: fs.readFileSync(CONFIG.tlsCert),
        key: fs.readFileSync(CONFIG.tlsKey),
      },
      handleRequest
    );
  }
  return http.createServer(handleRequest);
}

const server = createServer();
server.requestTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(CONFIG.port, CONFIG.host, () => {
  const policy = getAuthPolicy();
  const proto = CONFIG.tlsCert && CONFIG.tlsKey ? 'https' : 'http';
  console.log(`[ZeroG Remote Relay v${RELAY_VERSION}] Listening on ${proto}://${CONFIG.host}:${CONFIG.port}`);
  if (CONFIG.publicUrl) {
    console.log(`[ZeroG Remote Relay] Public URL: ${CONFIG.publicUrl}`);
  }
  if (policy.authRequired) {
    const modes = [];
    if (policy.supportsKey) modes.push(`accessKey(${STATIC_ACCESS_KEYS.size})`);
    if (policy.supportsUsers) modes.push(`users(${policy.users.size})`);
    console.log(`[ZeroG Remote Relay] Host Auth: ENABLED [${modes.join(' + ')}]`);
  } else {
    console.log('[ZeroG Remote Relay] Host Auth: OPEN (set ZEROG_RELAY_KEY or ZEROG_RELAY_USERS / users.json for production!)');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    mcpGateway.shutdown();
    for (const id of [...fileTransfers.keys()]) removeFileTransfer(id);
    try { fs.rmSync(FILE_XFER_DIR, { recursive: true, force: true }); } catch (_) {}
    for (const roomId of [...rooms.keys()]) {
      destroyRoom(roomId, 'relay_shutdown');
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
