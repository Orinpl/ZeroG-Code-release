#!/usr/bin/env node
/**
 * ZeroG Code — Native Web MCP Setup & End-to-End Verification Helper (zero external deps, Node >= 18)
 *
 * Subcommands:
 *   status                                 Check local Web Bridge, harness files, Chrome ext, and configured VPS
 *   probe-vps --url <https://...>          Probe VPS /api/health & OAuth 2.0/2.1 discovery endpoints
 *   configure [options]                    Configure local Web Bridge MCP tunnel & optionally sync editor settings
 *   verify [--url <https://...>]           Run full public HTTPS MCP JSON-RPC E2E test (initialize, tools/list, ws_info)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

const args = process.argv.slice(2);
const cmd = (args[0] || 'status').toLowerCase();

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[a.slice(2)] = next;
        i++;
      } else {
        flags[a.slice(2)] = true;
      }
    }
  }
  return flags;
}

const flags = parseFlags(args.slice(1));
const BRIDGE_PORT = Number(flags['bridge-port'] || process.env.WEB_BRIDGE_PORT || 18765);
const BRIDGE_BASE = `http://127.0.0.1:${BRIDGE_PORT}`;
const BRIDGE_DIR = path.join(os.homedir(), '.gemini', 'web-bridge');

function ok(msg) { console.log(`[OK]   ${msg}`); }
function info(msg) { console.log(`[..]   ${msg}`); }
function warn(msg) { console.log(`[WARN] ${msg}`); }
function fail(msg) { console.error(`[FAIL] ${msg}`); }

function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

function semverGte(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return true;
}

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(urlStr);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${urlStr}`));
    }
    const isHttps = urlObj.protocol === 'https:';
    const lib = isHttps ? https : http;
    const payload = body != null
      ? (typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body), 'utf8'))
      : null;

    const reqHeaders = { Accept: 'application/json', ...headers };
    if (payload) {
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
      reqHeaders['Content-Length'] = payload.length;
    }

    const t0 = Date.now();
    const req = lib.request(
      {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_) {}
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            text,
            json,
            latencyMs: Date.now() - t0,
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`Request timeout (${timeoutMs}ms): ${urlStr}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

function getEditorSettingsPaths(editorsCsv) {
  const list = String(editorsCsv || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const home = os.homedir();
  const out = [];
  for (const ed of list) {
    const folderName = ed === 'cursor' ? 'Cursor' : ed === 'code' ? 'Code' : ed;
    let p = '';
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      p = path.join(appData, folderName, 'User', 'settings.json');
    } else if (process.platform === 'darwin') {
      p = path.join(home, 'Library', 'Application Support', folderName, 'User', 'settings.json');
    } else {
      p = path.join(home, '.config', folderName, 'User', 'settings.json');
    }
    out.push({ editor: ed, path: p });
  }
  return out;
}

function stripJsonCommentsAndTrailingCommas(raw) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const n = raw[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === '/' && n === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function syncEditorSettings(editorsCsv, updates) {
  const targets = getEditorSettingsPaths(editorsCsv);
  for (const t of targets) {
    try {
      const dir = path.dirname(t.path);
      if (!fs.existsSync(dir)) {
        warn(`Editor settings dir not found for ${t.editor}: ${dir} (skipped)`);
        continue;
      }
      let obj = {};
      if (fs.existsSync(t.path)) {
        const raw = fs.readFileSync(t.path, 'utf8');
        obj = JSON.parse(stripJsonCommentsAndTrailingCommas(raw) || '{}');
      }
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) obj[k] = v;
      }
      const tmp = `${t.path}.zerog.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 4) + '\n', 'utf8');
      fs.renameSync(tmp, t.path);
      ok(`Synced non-sensitive Web MCP settings -> ${t.path}`);
    } catch (err) {
      warn(`Could not sync ${t.editor} settings.json (${err.message}); update manually in VS Code /webmcp panel.`);
    }
  }
}

async function probeVps(rawUrl) {
  const baseUrl = normalizeUrl(rawUrl);
  if (!baseUrl) {
    fail('Missing --url <https://your-domain>');
    return { ok: false };
  }
  let allOk = true;
  if (!baseUrl.startsWith('https://')) {
    warn(`URL "${baseUrl}" is not HTTPS — Gemini Web Custom Apps requires a valid public HTTPS certificate.`);
  }

  info(`Probing VPS Relay health: ${baseUrl}/api/health`);
  let health = null;
  try {
    const res = await httpRequest(`${baseUrl}/api/health`, { timeoutMs: 12000 });
    if (res.status === 200 && res.json?.ok) {
      health = res.json;
      ok(
        `Relay reachable (${res.latencyMs}ms): v${health.version || '?'}, mcpEnabled=${Boolean(health.mcpEnabled)}, onlineHosts=${health.mcpOnlineHostsCount ?? 0}, authRequired=${Boolean(health.authRequired)}`
      );
      if (!health.mcpEnabled || !semverGte(health.version || '0.0.0', '1.3.0')) {
        fail(`VPS Relay needs upgrade to >= 1.3.0 with mcpGateway.mjs (current: v${health.version || '?'}, mcpEnabled=${health.mcpEnabled}).`);
        allOk = false;
      }
    } else {
      fail(`Health check returned HTTP ${res.status}: ${res.text.slice(0, 160)}`);
      allOk = false;
    }
  } catch (err) {
    fail(`Cannot reach ${baseUrl}/api/health: ${err.message}`);
    allOk = false;
  }

  info(`Probing OAuth 2.0/2.1 discovery: ${baseUrl}/.well-known/oauth-authorization-server`);
  try {
    const res = await httpRequest(`${baseUrl}/.well-known/oauth-authorization-server`, { timeoutMs: 12000 });
    if (res.status === 200 && res.json?.authorization_endpoint && res.json?.token_endpoint) {
      const eps = [res.json.issuer, res.json.authorization_endpoint, res.json.token_endpoint, res.json.registration_endpoint];
      const badHttp = eps.filter((u) => typeof u === 'string' && !u.startsWith('https://'));
      if (badHttp.length > 0 && baseUrl.startsWith('https://')) {
        fail(`OAuth discovery returned non-HTTPS URLs (${badHttp.join(', ')}). Enable trustProxy:true + X-Forwarded-Proto $scheme or set MCP_PUBLIC_URL.`);
        allOk = false;
      } else {
        ok(`OAuth discovery valid: issuer=${res.json.issuer}`);
      }
    } else {
      fail(`OAuth discovery failed (HTTP ${res.status}). Ensure remote-relay v1.3.0+ is running.`);
      allOk = false;
    }
  } catch (err) {
    fail(`OAuth discovery error: ${err.message}`);
    allOk = false;
  }

  return { ok: allOk, baseUrl, health };
}

async function cmdStatus() {
  let exitCode = 0;
  info(`Checking local Web Bridge files in ${BRIDGE_DIR}`);
  for (const rel of ['server.mjs', 'harness/mcpRelayClient.mjs', 'harness/safetyStore.mjs', 'chrome-extension/manifest.json']) {
    const full = path.join(BRIDGE_DIR, rel);
    if (fs.existsSync(full)) {
      if (rel.endsWith('manifest.json')) {
        try {
          const m = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (semverGte(m.version, '2.8.4')) ok(`Chrome extension runtime: v${m.version}`);
          else if (semverGte(m.version, '2.8.0')) warn(`Chrome extension runtime is v${m.version} (recommend >= 2.8.4 for Tasks mode & code-link unwrapping)`);
          else { warn(`Chrome extension runtime is v${m.version} (recommend >= 2.8.4)`); exitCode = 1; }
        } catch (err) {
          fail(`Invalid chrome manifest.json: ${err.message}`);
          exitCode = 1;
        }
      } else {
        ok(`Found ${rel}`);
      }
    } else {
      fail(`Missing ${rel} — run zerog-code-deploy first.`);
      exitCode = 1;
    }
  }

  info(`Checking live Web Bridge on ${BRIDGE_BASE}`);
  let webMcp = null;
  try {
    const st = await httpRequest(`${BRIDGE_BASE}/status`, { timeoutMs: 4000 });
    if (st.status === 200 && st.json?.ok) {
      ok(`Web Bridge online (browserOnline=${Boolean(st.json.browserOnline)}, cwd=${st.json.cwd || ''})`);
    } else {
      fail(`Web Bridge /status returned HTTP ${st.status}`);
      exitCode = 1;
    }
    const mcpRes = await httpRequest(`${BRIDGE_BASE}/web-mcp/status`, { timeoutMs: 4000 });
    if (mcpRes.status === 200 && mcpRes.json?.ok) {
      webMcp = mcpRes.json.webMcp;
      ok(
        `Web MCP state: enabled=${Boolean(webMcp.enabled)}, connected=${Boolean(webMcp.connected)}, transport=${webMcp.toolTransport}, hostId=${webMcp.hostId || ''}, calls=${webMcp.totalCalls || 0}`
      );
      if (webMcp.mcpUrl) info(`Exclusive MCP URL: ${webMcp.mcpUrl}`);
      if (webMcp.lastError && webMcp.enabled && !webMcp.connected) {
        warn(`Last tunnel error: ${webMcp.lastError}`);
      }
    } else {
      fail(`Web Bridge /web-mcp/status returned HTTP ${mcpRes.status} — Web Bridge may be older than v0.7.33.`);
      exitCode = 1;
    }
  } catch (err) {
    fail(`Web Bridge offline at ${BRIDGE_BASE}: ${err.message}`);
    exitCode = 1;
  }

  const probeTarget = flags.url || webMcp?.publicMcpBaseUrl || webMcp?.relayUrl || '';
  if (probeTarget) {
    const p = await probeVps(probeTarget);
    if (!p.ok) exitCode = 1;
  }
  process.exit(exitCode);
}

async function cmdConfigure() {
  const relayUrl = normalizeUrl(flags['relay-url'] || flags.url || '');
  const publicUrl = normalizeUrl(flags['public-url'] || relayUrl);
  const disable = Boolean(flags.disable);
  const authMode = String(flags['auth-mode'] || (flags.username ? 'user' : flags['access-key'] ? 'key' : 'key')).toLowerCase();

  if (!disable && !relayUrl) {
    fail('Missing --relay-url <https://your-domain>');
    process.exit(1);
  }

  if (!disable && !flags['skip-probe']) {
    const p = await probeVps(publicUrl || relayUrl);
    if (!p.ok) {
      fail('VPS probe failed; fix VPS Relay/HTTPS first or pass --skip-probe.');
      process.exit(1);
    }
  }

  const body = {
    enabled: !disable,
    toolTransport: 'mcp',
    relayUrl,
    publicMcpBaseUrl: publicUrl,
    authMode,
  };
  if (flags['access-key']) body.accessKey = String(flags['access-key']);
  if (flags.username) body.username = String(flags.username);
  if (flags.password) body.password = String(flags.password);
  if (flags['device-name']) body.deviceName = String(flags['device-name']);

  info(`Updating local Web Bridge config (${BRIDGE_BASE}/web-mcp/config)...`);
  const res = await httpRequest(`${BRIDGE_BASE}/web-mcp/config`, {
    method: 'POST',
    body,
    timeoutMs: 15000,
  });
  if (res.status !== 200 || !res.json?.ok) {
    fail(`Failed to update Web Bridge config (HTTP ${res.status}): ${res.text.slice(0, 200)}`);
    process.exit(1);
  }

  let status = res.json.webMcp;
  if (!disable) {
    for (let i = 0; i < 12; i++) {
      if (status?.connected) break;
      await new Promise((r) => setTimeout(r, 500));
      const poll = await httpRequest(`${BRIDGE_BASE}/web-mcp/status`, { timeoutMs: 4000 }).catch(() => null);
      if (poll?.json?.webMcp) status = poll.json.webMcp;
    }
  }

  if (disable) {
    ok('Web MCP tunnel disabled (VS Code Web Channel requires Web MCP online and blocks sends with HTTP 503 while disabled).');
  } else if (status?.connected) {
    ok(`Web MCP tunnel ONLINE! hostId=${status.hostId}, transport=${status.toolTransport || 'mcp'}`);
    ok(`Gemini Custom App MCP URL: ${status.mcpUrl}`);
    if (flags['show-token'] && status.mcpToken) {
      info(`MCP Token: ${status.mcpToken}`);
    } else {
      info('MCP Token kept hidden (use VS Code /webmcp -> "复制 Token" or re-run with --show-token).');
    }
  } else {
    fail(`Web MCP tunnel did not connect yet (lastError=${status?.lastError || 'connecting'}). Check relay credentials and ~/.gemini/web-bridge/bridge.log.`);
    process.exit(1);
  }

  if (flags['sync-editor']) {
    const syncPatch = {
      'agyTabs.webMcpEnabled': !disable,
      'agyTabs.webMcpPublicUrl': publicUrl,
      'agyTabs.remoteRelayUrl': relayUrl,
      'agyTabs.remoteAuthMode': authMode,
    };
    if (flags.username) syncPatch['agyTabs.remoteRelayUsername'] = String(flags.username);
    if (flags['device-name']) syncPatch['agyTabs.remoteDeviceName'] = String(flags['device-name']);
    syncEditorSettings(flags['sync-editor'], syncPatch);
  }
}

async function cmdVerify() {
  info(`Reading local Web MCP tunnel info from ${BRIDGE_BASE}/web-mcp/status...`);
  const st = await httpRequest(`${BRIDGE_BASE}/web-mcp/status`, { timeoutMs: 5000 });
  if (st.status !== 200 || !st.json?.ok || !st.json.webMcp) {
    fail(`Cannot read local Web MCP status (HTTP ${st.status}). Is Web Bridge running?`);
    process.exit(1);
  }
  const wm = st.json.webMcp;
  if (!wm.enabled || !wm.connected) {
    fail(`Local Web MCP tunnel is not online (enabled=${wm.enabled}, connected=${wm.connected}, lastError=${wm.lastError || 'none'}).`);
    process.exit(1);
  }
  const baseUrl = normalizeUrl(flags.url || wm.publicMcpBaseUrl || wm.relayUrl);
  const mcpUrl = `${baseUrl}/mcp/${encodeURIComponent(wm.hostId)}`;
  const token = String(wm.mcpToken || '');
  if (!baseUrl || !token) {
    fail('Missing public MCP URL or mcpToken.');
    process.exit(1);
  }

  const probe = await probeVps(baseUrl);
  if (!probe.ok) process.exit(1);

  const authHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json, text/event-stream',
  };

  info(`1/3 MCP initialize -> ${mcpUrl}`);
  const initRes = await httpRequest(mcpUrl, {
    method: 'POST',
    headers: authHeaders,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'zerog-webmcp-verifier', version: '1.0.0' },
      },
    },
    timeoutMs: 15000,
  });
  if (initRes.status !== 200 || !initRes.json?.result?.serverInfo) {
    fail(`MCP initialize failed (HTTP ${initRes.status}): ${initRes.text.slice(0, 200)}`);
    process.exit(1);
  }
  const mcpSessionId = String(initRes.headers['mcp-session-id'] || '');
  const initInstructions = String(initRes.json.result.instructions || '');
  const hasHarnessInstr = /Harness Bootstrap/i.test(initInstructions);
  const hasCodeLocInstr = /Code Location Output Format/i.test(initInstructions);
  ok(`MCP initialize passed (${initRes.latencyMs}ms): server=${initRes.json.result.serverInfo.name}@${initRes.json.result.serverInfo.version}, session=${mcpSessionId || '(none)'}, harnessInstr=${hasHarnessInstr}, codeLocFormat=${hasCodeLocInstr}`);
  if (!hasHarnessInstr || !hasCodeLocInstr) {
    warn('VPS mcpGateway.mjs or local Web Bridge may be older than v0.7.33 (missing dynamic Harness / code-location instructions).');
  }

  const sessHeaders = mcpSessionId ? { ...authHeaders, 'Mcp-Session-Id': mcpSessionId } : authHeaders;

  info('2/3 MCP tools/list (checking 20 tools + ToolAnnotations)...');
  const listRes = await httpRequest(mcpUrl, {
    method: 'POST',
    headers: sessHeaders,
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    timeoutMs: 15000,
  });
  const tools = listRes.json?.result?.tools;
  if (listRes.status !== 200 || !Array.isArray(tools) || tools.length < 1) {
    fail(`MCP tools/list failed (HTTP ${listRes.status}): ${listRes.text.slice(0, 200)}`);
    process.exit(1);
  }
  const missingAnn = tools.filter((t) => !t.annotations || typeof t.annotations.readOnlyHint !== 'boolean');
  const readOnlyCount = tools.filter((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false).length;
  if (missingAnn.length > 0) {
    warn(`tools/list returned ${tools.length} tools, but ${missingAnn.length} lack ToolAnnotations — upgrade VPS mcpGateway.mjs.`);
  } else {
    ok(`tools/list passed (${listRes.latencyMs}ms): ${tools.length} tools (${readOnlyCount} read-only with destructiveHint=false)`);
  }

  info('3/3 Live round-trip tools/call -> ws_info...');
  const callRes = await httpRequest(mcpUrl, {
    method: 'POST',
    headers: sessHeaders,
    body: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'ws_info', arguments: {} },
    },
    timeoutMs: 25000,
  });
  const callResult = callRes.json?.result;
  if (callRes.status !== 200 || !callResult || callResult.isError) {
    fail(`MCP ws_info failed (HTTP ${callRes.status}): ${callRes.text.slice(0, 240)}`);
    process.exit(1);
  }
  const textOut = callResult.content?.[0]?.text || '';
  const preview = textOut.replace(/\s+/g, ' ').slice(0, 140);
  ok(`Live ws_info round-trip passed (${callRes.latencyMs}ms): ${preview}`);
  ok(`All E2E checks passed! Paste this URL into Gemini Web Custom Apps:\n       ${mcpUrl}`);
}

function showHelp() {
  console.log(`ZeroG Code Native Web MCP Helper (Node >= 18)

Usage:
  node webmcp_setup.mjs status [--url <https://...>]
  node webmcp_setup.mjs probe-vps --url <https://your-domain>
  node webmcp_setup.mjs configure --relay-url <https://...> [--public-url <https://...>]
                                  [--auth-mode key|user|none] [--access-key <key>]
                                  [--username <u> --password <p>] [--device-name <name>]
                                  [--sync-editor code,cursor]
                                  [--disable] [--show-token] [--skip-probe]
  node webmcp_setup.mjs verify [--url <https://...>]
`);
}

(async () => {
  try {
    if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
      showHelp();
      return;
    }
    if (cmd === 'status') {
      await cmdStatus();
    } else if (cmd === 'probe-vps') {
      const p = await probeVps(flags.url || flags['relay-url'] || '');
      process.exit(p.ok ? 0 : 1);
    } else if (cmd === 'configure') {
      await cmdConfigure();
    } else if (cmd === 'verify') {
      await cmdVerify();
    } else {
      fail(`Unknown command: ${cmd}`);
      showHelp();
      process.exit(1);
    }
  } catch (err) {
    fail(err?.message || String(err));
    process.exit(1);
  }
})();
