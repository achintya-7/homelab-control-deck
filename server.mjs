#!/usr/bin/env node
/**
 * HOMELAB CONTROL DECK
 * Zero-dependency Node dashboard aggregator for homelab services, tailnets,
 * agents, MCP auth status, and subscription usage.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const execFileAsync = promisify(execFile);
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const HOME = process.env.HOME || os.homedir();
const PORT = Number(process.env.PORT || 2205);
const BIND_HOST = process.env.HOST || '0.0.0.0';
const MAGIC_FALLBACK = process.env.MAGIC_HOST_FALLBACK || process.env.MAGIC_HOST || os.hostname();
const RUNTIME_DIR =
  process.env.XDG_RUNTIME_DIR ||
  `/run/user/${typeof process.getuid === 'function' ? process.getuid() : 1000}`;
const TAILSCALE_SECONDARY_SOCKET =
  process.env.TAILSCALE_SECONDARY_SOCKET || path.join(RUNTIME_DIR, 'tailscaled-aftershoot.sock');

const BASE_ENV = {
  ...process.env,
  HOME,
  PATH: [
    path.join(HOME, '.local/bin'),
    path.join(HOME, '.local/node/bin'),
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
    process.env.PATH || '',
  ].filter(Boolean).join(':'),
  XDG_RUNTIME_DIR: RUNTIME_DIR,
  DBUS_SESSION_BUS_ADDRESS:
    process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${RUNTIME_DIR}/bus`,
};

const DOCKER_META = {
  'homelab-control-deck': {
    label: 'Control Deck',
    desc: 'This dashboard · containerized homelab status deck',
    category: 'INFRA',
    webPorts: [2205],
    path: '/',
  },
  holyarrs: {
    label: 'Holyarrs',
    desc: 'Movie & TV request hub behind Caddy',
    category: 'MEDIA',
    webPorts: [6262],
    path: '/',
  },
  jellyfin: {
    label: 'Jellyfin',
    desc: 'Media streaming server',
    category: 'MEDIA',
    webPorts: [8096],
    path: '/',
  },
  qbittorrent: {
    label: 'qBittorrent',
    desc: 'Torrent client · WebUI + peer port',
    category: 'MEDIA',
    webPorts: [8080],
    path: '/',
  },
  caddy: {
    label: 'Caddy',
    desc: 'Reverse proxy · media host router',
    category: 'INFRA',
    webPorts: [80],
    path: '/',
  },
  samba: {
    label: 'Samba',
    desc: 'SMB shares · movies / tv / music / media',
    category: 'STORAGE',
    ports: [139, 445],
    noWeb: true,
  },
};

const SYSTEMD_META = {
  'hermes-dashboard.service': {
    label: 'Hermes Console',
    desc: 'Hermes dashboard UI',
    category: 'AGENTS',
    ports: [9119],
    probe: { type: 'http', port: 9119, path: '/' },
    webPort: 9119,
    webPath: '/',
  },
  'hermes-gateway.service': {
    label: 'Hermes Gateway',
    desc: 'Messaging agent gateway',
    category: 'AGENTS',
    ports: [8642],
    probe: { type: 'http', port: 8642, path: '/health' },
    webPort: 8642,
    webPath: '/health',
  },
  'paseo-daemon.service': {
    label: 'Paseo Daemon',
    desc: 'Agent host · CLI + workspaces',
    category: 'AGENTS',
    ports: [6767],
    probe: { type: 'tcp', port: 6767, host: 'tailscale' },
    webPort: 6767,
    webPath: '/',
  },
  'pi-pocket.service': {
    label: 'Pi Pocket',
    desc: 'Local web workspace / chat',
    category: 'AGENTS',
    ports: [8791],
    probe: { type: 'http', port: 8791, path: '/' },
    webPort: 8791,
    webPath: '/',
    loopback: true,
  },
  'linear-local-coding-worker.service': {
    label: 'Linear Coding Worker',
    desc: 'Linear local coding task worker',
    category: 'AGENTS',
  },
  'oncall-webhook.service': {
    label: 'Oncall Webhook',
    desc: 'On-call webhook → Paseo trigger',
    category: 'AGENTS',
    ports: [8787],
    probe: { type: 'http', port: 8787, path: '/' },
    webPort: 8787,
    webPath: '/',
    loopback: true,
  },
  'taildrop-receive.service': {
    label: 'Taildrop Receiver',
    desc: 'Saves phone Taildrop files into movies',
    category: 'INFRA',
  },
  'tailscale-aftershoot.service': {
    label: 'Tailscale (Aftershoot)',
    desc: 'Userspace tailnet · SOCKS5 127.0.0.1:1055',
    category: 'NETWORK',
    ports: [1055, 1056],
    probe: { type: 'tcp', port: 1055, path: '/' },
    loopback: true,
  },
  'ts-forward.service': {
    label: 'Heimdall Forward',
    desc: 'TCP-over-SOCKS5 forwarder for heimdall',
    category: 'NETWORK',
    ports: [8443],
    probe: { type: 'tcp', port: 8443 },
    loopback: true,
  },
};

// ---------------------------------------------------------------------------
// basic helpers
// ---------------------------------------------------------------------------

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function truncate(s, n = 160) {
  const str = String(s || '').replace(/\s+/g, ' ').trim();
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

function firstLine(r) {
  return String((r && (r.stdout || r.stderr)) || '')
    .split('\n')
    .map((line) => stripAnsi(line).trim())
    .find(Boolean) || null;
}

async function run(cmd, args = [], opts = {}) {
  const timeout = opts.timeout ?? 7000;
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout,
      maxBuffer: 12 * 1024 * 1024,
      encoding: 'utf8',
      env: { ...BASE_ENV, ...(opts.env || {}) },
    });
    return { ok: true, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    return {
      ok: false,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || String(err),
      code: err.code,
    };
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readEnvFile(file) {
  const out = {};
  try {
    for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
      let line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('export ')) line = line.slice(7).trim();
      const idx = line.indexOf('=');
      if (idx < 1) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith('"') && val.endsWith('"'))
      ) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    /* optional file */
  }
  return out;
}

function resolveTemplate(text, env) {
  const missing = new Set();
  const value = String(text ?? '').replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_, name, def) => {
      if (env[name] !== undefined && env[name] !== '') return env[name];
      if (def !== undefined) return def;
      missing.add(name);
      return '';
    },
  );
  return { value, missing: [...missing] };
}

function makeCached(fn, ttlMs) {
  let value = null;
  let updatedAt = 0;
  let lastError = null;
  let inflight = null;

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const next = await fn();
        value = next;
        updatedAt = Date.now();
        lastError = null;
      } catch (err) {
        lastError = truncate(err?.message || err, 200);
      } finally {
        inflight = null;
      }
      return value;
    })();
    return inflight;
  }

  async function get() {
    if (value !== null && Date.now() - updatedAt < ttlMs) return value;
    await refresh();
    return value;
  }

  function peekOrKick() {
    if (value !== null && Date.now() - updatedAt < ttlMs) return value;
    refresh().catch(() => {});
    return value;
  }

  return {
    get,
    refresh,
    peek: () => value,
    peekOrKick,
    isScanning: () => value === null,
    ageMs: () => (updatedAt ? Date.now() - updatedAt : null),
    lastError: () => lastError,
  };
}

function countBy(items, key) {
  const out = {};
  for (const item of items) {
    const k = String(item[key] ?? 'unknown');
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

function maskEmail(s) {
  if (!s || typeof s !== 'string' || !s.includes('@')) return s || null;
  const [local, domain] = s.split('@');
  const visible = local.length > 3 ? local.slice(0, 3) : local.slice(0, 1);
  return `${visible}***@${domain}`;
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (!v) return [];
  return [v];
}

// ---------------------------------------------------------------------------
// probes
// ---------------------------------------------------------------------------

function probeTcp(host, port, timeoutMs = 1400) {
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (ok, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, type: 'tcp', detail, latencyMs: Date.now() - started });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true, 'connected'));
    socket.once('timeout', () => done(false, 'timeout'));
    socket.once('error', (err) => done(false, err.code || err.message || 'refused'));
  });
}

function probeHttp(host, port, urlPath = '/', timeoutMs = 1600) {
  const started = Date.now();
  return new Promise((resolve) => {
    const req = http.get(
      {
        host,
        port,
        path: urlPath || '/',
        timeout: timeoutMs,
        headers: { 'User-Agent': 'homelab-control-deck/1.0' },
      },
      (res) => {
        res.resume();
        const ok = res.statusCode >= 200 && res.statusCode < 500;
        resolve({
          ok,
          type: 'http',
          statusCode: res.statusCode,
          detail: `HTTP ${res.statusCode}`,
          latencyMs: Date.now() - started,
        });
      },
    );
    req.once('timeout', () => {
      req.destroy();
      resolve({ ok: false, type: 'http', detail: 'timeout', latencyMs: Date.now() - started });
    });
    req.once('error', (err) => {
      resolve({
        ok: false,
        type: 'http',
        detail: err.code || err.message || 'error',
        latencyMs: Date.now() - started,
      });
    });
  });
}

async function probeMcp(url, headers) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'homelab-control-deck', version: '1.0' },
        },
      }),
      signal: AbortSignal.timeout(4200),
    });
    try {
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        detail: res.ok
          ? `HTTP ${res.status}`
          : `HTTP ${res.status}${text ? ` · ${truncate(stripAnsi(text), 80)}` : ''}`,
        latencyMs: Date.now() - started,
      };
    } catch {
      return {
        ok: res.ok,
        status: res.status,
        detail: `HTTP ${res.status}`,
        latencyMs: Date.now() - started,
      };
    }
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? 'timeout' : err?.cause?.code || err?.code || err?.message || 'network error';
    return { ok: false, status: 0, detail: String(msg), latencyMs: Date.now() - started };
  }
}

// ---------------------------------------------------------------------------
// slow cached collectors
// ---------------------------------------------------------------------------

function claudeConfigServers() {
  const root = readJson(path.join(HOME, '.claude.json')) || {};
  return Object.entries(root.mcpServers || {}).map(([name, def]) => ({
    name,
    transport: def.type || (def.url ? 'http' : 'stdio'),
    target: def.url || [def.command, ...asArray(def.args)].filter(Boolean).join(' '),
    status: 'unknown',
    detail: 'Awaiting Claude health scan',
    source: name.startsWith('claude.ai ') ? 'claude.ai' : name.startsWith('plugin:') ? 'plugin' : 'local',
  }));
}

function claudeMcpStatus(statusText) {
  const s = String(statusText || '');
  if (/Needs authentication/i.test(s)) return 'auth_needed';
  if (/Not checked|Pending approval/i.test(s)) return 'unchecked';
  if (/Connected/i.test(s)) return 'connected';
  if (/error|fail|✗|✘/i.test(s)) return 'error';
  return 'unknown';
}

async function collectClaudeMcp() {
  const r = await run('claude', ['mcp', 'list'], { timeout: 32000 });
  const text = stripAnsi(`${r.stdout || ''}\n${r.stderr || ''}`);
  const servers = [];
  const seen = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || /^Checking MCP/i.test(line) || /^warn:/i.test(line)) continue;
    const m = line.match(/^(.+):\s+(.+?)\s+-\s+(.+)$/);
    if (!m) continue;
    const name = m[1].trim();
    if (seen.has(name)) continue;
    seen.add(name);
    const statusText = m[3].trim();
    const source = name.startsWith('claude.ai ')
      ? 'claude.ai'
      : name.startsWith('plugin:')
        ? 'plugin'
        : 'local';
    servers.push({
      name,
      transport: /\(HTTP\)/i.test(m[2]) ? 'http' : /\(SSE\)/i.test(m[2]) ? 'sse' : 'stdio',
      target: m[2].trim(),
      status: claudeMcpStatus(statusText),
      detail: truncate(statusText, 140),
      source,
    });
  }
  if (!servers.length) {
    return {
      available: false,
      scanning: false,
      error: truncate(r.stderr || r.stdout || 'claude mcp list produced no parseable rows', 180),
      servers: claudeConfigServers(),
      summary: { total: 0, connected: 0, authNeeded: 0, other: 0 },
      updatedAt: Date.now(),
    };
  }
  const summary = {
    total: servers.length,
    connected: servers.filter((s) => s.status === 'connected').length,
    authNeeded: servers.filter((s) => s.status === 'auth_needed').length,
    other: servers.filter((s) => !['connected', 'auth_needed'].includes(s.status)).length,
  };
  return { available: true, scanning: false, servers, summary, updatedAt: Date.now() };
}

async function collectClaudeUsage() {
  const creds = readJson(path.join(HOME, '.claude', '.credentials.json'));
  const oauth = creds?.claudeAiOauth;
  if (!oauth?.accessToken) {
    return { available: false, error: 'No Claude OAuth credentials found', plan: null, windows: [] };
  }
  try {
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${oauth.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/2.1',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      return {
        available: false,
        error: `Anthropic usage API HTTP ${res.status}`,
        plan: oauth.subscriptionType || null,
        windows: [],
      };
    }
    const data = await res.json();
    const labels = {
      five_hour: '5-HOUR WINDOW',
      seven_day: '7-DAY WINDOW',
      seven_day_opus: '7-DAY · OPUS',
      seven_day_sonnet: '7-DAY · SONNET',
      seven_day_oauth_apps: '7-DAY · OAUTH APPS',
    };
    const windows = [];
    for (const [key, label] of Object.entries(labels)) {
      const item = data?.[key];
      if (!item || item.utilization == null) continue;
      windows.push({
        id: key,
        label,
        utilization: Number(item.utilization),
        utilPrecise: item.utilization_precise != null ? Number(item.utilization_precise) : null,
        resetsAt: item.resets_at || null,
      });
    }
    return {
      available: true,
      plan: oauth.subscriptionType || null,
      windows,
      fetchedAt: Date.now(),
    };
  } catch (err) {
    return {
      available: false,
      error: truncate(err?.message || err, 180),
      plan: oauth.subscriptionType || null,
      windows: [],
    };
  }
}

async function collectOmpUsage() {
  const r = await run('omp', ['usage', '--json'], { timeout: 50000 });
  if (!r.ok && !r.stdout.trim()) {
    return { available: false, error: truncate(r.stderr || 'omp usage failed', 180), reports: [], disabled: [] };
  }
  let data;
  try {
    data = JSON.parse(r.stdout);
  } catch {
    return { available: false, error: 'omp usage returned invalid JSON', reports: [], disabled: [] };
  }
  const reports = asArray(data.reports).map((rep) => {
    const meta = rep.metadata || {};
    const account =
      meta.email || meta.accountLabel || meta.login || (meta.credentialId != null ? `credential #${meta.credentialId}` : null);
    return {
      provider: rep.provider,
      plan: meta.planType || meta.plan || null,
      account: maskEmail(account),
      limits: asArray(rep.limits).map((l) => ({
        id: l.id,
        label: l.label || l.id,
        used: l.amount?.used ?? null,
        usedFraction: l.amount?.usedFraction ?? null,
        remainingFraction: l.amount?.remainingFraction ?? null,
        unit: l.amount?.unit || null,
        resetsAt: l.window?.resetsAt || null,
        status: l.status || 'ok',
      })),
    };
  });
  const disabled = asArray(data.disabledCredentials).map((d) => ({
    provider: d.provider || d.id || 'unknown',
    cause: truncate(d.cause || 'disabled', 160),
  }));
  return { available: true, reports, disabled, fetchedAt: Date.now() };
}

async function collectOmpStats() {
  const r = await run('omp', ['stats', '--json'], { timeout: 25000 });
  if (!r.ok && !r.stdout.trim()) {
    return { available: false, error: truncate(r.stderr || 'omp stats failed', 160) };
  }
  try {
    const data = JSON.parse(r.stdout);
    const o = data.overall || {};
    const totalTokens =
      Number(o.totalInputTokens || 0) + Number(o.totalOutputTokens || 0) + Number(o.totalCacheReadTokens || 0);
    return {
      available: true,
      requests: Number(o.totalRequests || 0),
      inputTokens: Number(o.totalInputTokens || 0),
      outputTokens: Number(o.totalOutputTokens || 0),
      cacheReadTokens: Number(o.totalCacheReadTokens || 0),
      totalTokens,
      totalCost: Number(o.totalCost || 0),
      cacheRate: Number(o.cacheRate || 0),
      fetchedAt: Date.now(),
    };
  } catch {
    return { available: false, error: 'omp stats returned invalid JSON' };
  }
}

async function collectVersions() {
  const [c, o, p] = await Promise.all([
    run('claude', ['--version'], { timeout: 6000 }),
    run('omp', ['--version'], { timeout: 6000 }),
    run('paseo', ['--version'], { timeout: 6000 }),
  ]);
  return {
    claude: firstLine(c) || 'not found',
    omp: firstLine(o) || 'not found',
    paseo: firstLine(p) || 'not found',
    node: process.version,
  };
}

// ---------------------------------------------------------------------------
// live collectors
// ---------------------------------------------------------------------------

function parseDockerPorts(portsStr) {
  const published = [];
  const internal = new Set();
  for (const raw of String(portsStr || '').split(',')) {
    const part = raw.trim();
    if (!part) continue;
    let m = part.match(/^(.+?):(\d+)(?:-\d+)?->(\d+)(?:-\d+)?\/(tcp|udp)$/);
    if (m) {
      const port = Number(m[2]);
      const proto = m[4];
      if (!published.some((p) => p.port === port && p.proto === proto)) {
        published.push({ host: m[1], port, containerPort: Number(m[3]), proto });
      }
      continue;
    }
    m = part.match(/^(\d+)(?:-\d+)?\/(tcp|udp)$/);
    if (m) internal.add(`${m[1]}/${m[2]}`);
  }
  return { published, internal: [...internal] };
}

async function collectDocker() {
  const r = await run('docker', ['ps', '-a', '--format', '{{json .}}'], { timeout: 8000 });
  if (!r.ok) {
    return { available: false, error: truncate(r.stderr || 'docker ps failed', 180), containers: [] };
  }
  const containers = [];
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const c = JSON.parse(line);
      if (c.State !== 'running' && !DOCKER_META[c.Names]) continue;
      const parsed = parseDockerPorts(c.Ports);
      containers.push({
        id: c.ID || null,
        name: c.Names || 'unknown',
        image: c.Image || null,
        state: c.State || null,
        status: c.Status || null,
        health: c.HealthStatus || null,
        runningFor: c.RunningFor || null,
        ports: parsed.published,
        internalPorts: parsed.internal,
      });
    } catch {
      /* skip malformed row */
    }
  }
  return { available: true, containers, fetchedAt: Date.now() };
}

async function collectSystemd() {
  const r = await run(
    'systemctl',
    ['--user', 'list-units', '--type=service', '--all', '--no-pager', '--no-legend', '--plain'],
    { timeout: 6000 },
  );
  if (!r.ok) {
    return { available: false, error: truncate(r.stderr || 'systemctl --user failed', 180), units: [] };
  }
  const units = [];
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    const [, unit, load, active, sub, desc] = m;
    if (load !== 'loaded') continue;
    if (!['active', 'failed', 'activating', 'deactivating'].includes(active)) continue;
    units.push({ unit, load, active, sub, desc: desc.trim() });
  }
  return { available: true, units, fetchedAt: Date.now() };
}

function splitHostPort(local) {
  const idx = local.lastIndexOf(':');
  if (idx < 0) return { addr: local, port: null };
  let addr = local.slice(0, idx).replace(/%[^:]+$/, '');
  const port = Number(local.slice(idx + 1));
  if (addr === '' || addr === '*') addr = '*';
  return { addr, port: Number.isFinite(port) ? port : null };
}

async function collectListeners() {
  const r = await run('ss', ['-H', '-tulpn'], { timeout: 6000 });
  if (!r.ok) {
    return { available: false, error: truncate(r.stderr || 'ss failed', 160), listeners: [] };
  }
  const listeners = [];
  const seen = new Set();
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 6) continue;
    const netid = cols[0];
    const state = cols[1];
    if (!netid.startsWith('tcp')) continue;
    if (state !== 'LISTEN') continue;
    const local = cols[4];
    const procStr = cols.slice(6).join(' ') || '';
    const { addr, port } = splitHostPort(local);
    if (port == null) continue;
    const procs = [];
    for (const m of procStr.matchAll(/"([^"]+)",pid=(\d+)/g)) {
      procs.push({ name: m[1], pid: Number(m[2]) });
    }
    const procName = procs.map((p) => p.name).join(', ') || null;
    const pid = procs.length ? procs[0].pid : null;
    const key = `${addr}:${port}:${procName || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    listeners.push({ proto: 'tcp', state, addr, port, process: procName, pid });
  }
  listeners.sort((a, b) => a.port - b.port || String(a.addr).localeCompare(String(b.addr)));
  return { available: true, listeners, fetchedAt: Date.now() };
}

function normalizeTailnetStatus(d) {
  const self = d?.Self || {};
  const users = Object.values(d?.User || {});
  const selfUser = users.find((u) => Number(u.ID) === Number(self.UserID));
  const peers = Object.values(d?.Peer || {});
  const dnsName = String(self.DNSName || '').replace(/\.$/, '');
  const suffix = d?.MagicDNSSuffix || d?.CurrentTailnet?.MagicDNSSuffix || '';
  const peerSample = peers
    .filter((p) => p.Online)
    .slice(0, 6)
    .map((p) => ({
      name: p.HostName || p.DNSName || 'peer',
      dnsName: String(p.DNSName || '').replace(/\.$/, ''),
      os: p.OS || null,
    }));
  return {
    available: true,
    node: self.HostName || null,
    dnsName: dnsName || null,
    magicDns: dnsName || (self.HostName && suffix ? `${self.HostName}.${suffix}` : suffix || null),
    magicDnsSuffix: suffix || null,
    ips: self.TailscaleIPs || [],
    account: selfUser?.LoginName || null,
    tailnet: d?.CurrentTailnet?.Name || null,
    magicDnsEnabled: d?.CurrentTailnet?.MagicDNSEnabled ?? null,
    backendState: d?.BackendState || null,
    peersOnline: peers.filter((p) => p.Online).length,
    peersTotal: peers.length,
    peerSample,
  };
}

async function fetchTailnet(socket) {
  const args = socket ? [`--socket=${socket}`, 'status', '--json'] : ['status', '--json'];
  const r = await run('tailscale', args, { timeout: 7000 });
  if (!r.ok) return { available: false, error: truncate(r.stderr || 'tailscale status failed', 160) };
  try {
    return normalizeTailnetStatus(JSON.parse(r.stdout));
  } catch {
    return { available: false, error: 'tailscale status returned invalid JSON' };
  }
}

async function collectTailscale() {
  const secondary = TAILSCALE_SECONDARY_SOCKET && fs.existsSync(TAILSCALE_SECONDARY_SOCKET)
    ? fetchTailnet(TAILSCALE_SECONDARY_SOCKET)
    : Promise.resolve(null);
  const [primary, secondaryResult] = await Promise.all([fetchTailnet(null), secondary]);
  return { primary, secondary: secondaryResult };
}

async function collectPaseo() {
  const r = await run('paseo', ['ls', '--json'], { timeout: 9000 });
  if (!r.ok) {
    return { available: false, error: truncate(r.stderr || 'paseo ls failed', 160), agents: [], counts: {} };
  }
  let arr;
  try {
    arr = JSON.parse(r.stdout);
  } catch {
    return { available: false, error: 'paseo ls returned invalid JSON', agents: [], counts: {} };
  }
  if (!Array.isArray(arr)) arr = [];
  const counts = countBy(arr, 'status');
  const agents = arr
    .slice()
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, 12)
    .map((a) => ({
      id: a.id,
      shortId: a.shortId || String(a.id || '').slice(0, 8),
      name: truncate(a.name || 'Untitled agent', 70),
      provider: a.provider || null,
      status: a.status || 'unknown',
      cwd: a.cwd || null,
      updatedAt: a.updatedAt || null,
      createdAt: a.createdAt || null,
      waitingOn: a.waitingOn ?? 0,
      background: Boolean(a.background),
    }));
  return { available: true, total: arr.length, agents, counts, fetchedAt: Date.now() };
}

// ---------------------------------------------------------------------------
// omp MCP status
// ---------------------------------------------------------------------------

function readOmpCredentials() {
  const dbPath = path.join(HOME, '.omp/agent/agent.db');
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return db
        .prepare(
          'SELECT provider, credential_type, disabled_cause, identity_key, updated_at FROM auth_credentials',
        )
        .all();
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function findOmpOAuthCredential(creds, url) {
  if (!url) return null;
  const exact = creds.find((c) => c.provider && c.provider.endsWith(`:${url}`));
  if (exact) return exact;
  let origin = null;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  return (
    creds.find((c) => {
      if (!/mcp_oauth/i.test(c.provider || '')) return false;
      const idx = String(c.provider).indexOf('http');
      if (idx < 0) return false;
      try {
        return new URL(String(c.provider).slice(idx)).origin === origin;
      } catch {
        return false;
      }
    }) || null
  );
}

async function collectOmpMcp() {
  const config = readJson(path.join(HOME, '.omp/agent/mcp.json')) || {};
  const env = {
    ...readEnvFile(path.join(HOME, '.omp/mcp.env')),
    ...readEnvFile(path.join(HOME, '.omp/mcp.systemd.env')),
    ...process.env,
  };
  const creds = readOmpCredentials();
  const entries = Object.entries(config.mcpServers || {});
  const servers = await Promise.all(
    entries.map(async ([name, def]) => {
      const enabled = def.enabled !== false;
      const transport = def.type || (def.url ? 'http' : 'stdio');
      const target = def.url || [def.command, ...asArray(def.args)].filter(Boolean).join(' ');
      const headers = {};
      const missingVars = new Set();
      for (const [hk, hv] of Object.entries(def.headers || {})) {
        const resolved = resolveTemplate(hv, env);
        headers[hk] = resolved.value;
        for (const v of resolved.missing) missingVars.add(v);
      }
      const envMissing = new Set();
      for (const [ek, ev] of Object.entries(def.env || {})) {
        const raw = String(ev ?? '');
        if (!raw.trim()) {
          envMissing.add(ek);
          continue;
        }
        const resolved = resolveTemplate(raw, env);
        for (const v of resolved.missing) envMissing.add(v);
      }
      const authHeaderKey = Object.keys(def.headers || {}).find((k) => k.toLowerCase() === 'authorization');
      const hasAuthHeader = Boolean(authHeaderKey);
      let status = 'unknown';
      let detail = '';
      let authMode = 'none';
      let latencyMs = null;

      if (!enabled) {
        status = 'disabled';
        detail = 'Disabled in omp config';
      } else if (transport === 'http' || transport === 'sse') {
        if (hasAuthHeader && missingVars.size) {
          authMode = 'header';
          status = 'missing_env';
          detail = `Missing ${[...missingVars].join(', ')}`;
        } else if (hasAuthHeader) {
          authMode = 'header';
          const probe = await probeMcp(def.url, headers);
          latencyMs = probe.latencyMs;
          if (probe.ok) {
            status = 'connected';
            detail = probe.detail;
          } else if (probe.status === 401 || probe.status === 403) {
            status = 'auth_error';
            detail = `${probe.detail} · token rejected`;
          } else if (probe.status) {
            status = 'error';
            detail = probe.detail;
          } else {
            status = 'unreachable';
            detail = probe.detail;
          }
        } else {
          const row = findOmpOAuthCredential(creds, def.url);
          if (row) {
            authMode = 'oauth';
            if (row.disabled_cause) {
              status = 'auth_error';
              detail = truncate(row.disabled_cause, 140);
            } else {
              status = 'oauth_stored';
              detail = 'OAuth credential stored (not live-checked)';
            }
          } else {
            authMode = 'oauth';
            status = 'auth_needed';
            detail = 'No stored OAuth credential';
          }
        }
      } else {
        if (envMissing.size) {
          authMode = 'env';
          status = 'missing_env';
          detail = `Missing ${[...envMissing].join(', ')}`;
        } else {
          authMode = Object.keys(def.env || {}).length ? 'env' : 'none';
          status = 'configured';
          detail = authMode === 'env' ? 'stdio · env ready' : 'stdio · configured';
        }
      }

      return {
        name,
        enabled,
        transport,
        target,
        status,
        detail,
        authMode,
        latencyMs,
      };
    }),
  );
  const summary = {
    total: servers.length,
    connected: servers.filter((s) => ['connected', 'configured', 'oauth_stored'].includes(s.status)).length,
    authNeeded: servers.filter((s) => ['auth_needed', 'missing_env', 'auth_error'].includes(s.status)).length,
    other: servers.filter((s) => !['connected', 'configured', 'oauth_stored', 'auth_needed', 'missing_env', 'auth_error'].includes(s.status)).length,
  };
  return { available: true, servers, summary, updatedAt: Date.now() };
}

// ---------------------------------------------------------------------------
// host vitals
// ---------------------------------------------------------------------------

function collectHost() {
  const memTotal = os.totalmem();
  const memFree = os.freemem();
  const memUsed = memTotal - memFree;
  let disk = null;
  try {
    const st = fs.statfsSync('/');
    const total = st.blocks * st.bsize;
    const free = st.bfree * st.bsize;
    const used = total - free;
    disk = { path: '/', total, used, pct: total ? (used / total) * 100 : 0 };
  } catch {
    /* ignore */
  }
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    uptime: os.uptime(),
    load: os.loadavg(),
    cpus: os.cpus().length,
    mem: { total: memTotal, used: memUsed, pct: memTotal ? (memUsed / memTotal) * 100 : 0 },
    disk,
  };
}

// ---------------------------------------------------------------------------
// service builder
// ---------------------------------------------------------------------------

function cosmeticHostUrl(magicHost, port, proto = 'http', urlPath = '/') {
  const suffix = proto === 'http' && Number(port) === 80 ? '' : `:${port}`;
  return `${proto}://${magicHost}${suffix}${urlPath && urlPath !== '/' ? urlPath : '/'}`;
}

function portFromCatalog(def) {
  if (Array.isArray(def.ports) && def.ports.length) return def.ports[0];
  if (Array.isArray(def.webPorts) && def.webPorts.length) return def.webPorts[0];
  if (def.webPort) return def.webPort;
  return null;
}

async function buildServices({ docker, systemd, listeners, tailscale }) {
  const magicHost =
    tailscale?.primary?.available && tailscale.primary.dnsName
      ? tailscale.primary.dnsName
      : MAGIC_FALLBACK;
  const tailnetIps = tailscale?.primary?.ips || [];
  const tailnetIpv4 = tailnetIps.find((ip) => !String(ip).includes(':')) || null;

  const listenerByPort = new Map();
  for (const l of listeners?.listeners || []) {
    if (!listenerByPort.has(l.port)) listenerByPort.set(l.port, l);
  }

  const services = [];

  // ---- Docker services ----
  for (const c of (docker?.containers || []).slice().sort((a, b) => a.name.localeCompare(b.name))) {
    const meta = DOCKER_META[c.name] || {};
    const pubPorts = c.ports || [];
    const catalogPorts = meta.ports || [];
    const allPorts = [];
    for (const p of pubPorts) {
      if (p.proto === 'tcp') {
        allPorts.push({ port: p.port, proto: 'tcp', containerPort: p.containerPort, bind: p.host });
      }
    }
    if (!allPorts.length && catalogPorts.length) {
      for (const port of catalogPorts) allPorts.push({ port, proto: 'tcp', bind: 'host' });
    }
    const primaryPort = (meta.webPorts || []).find((p) => allPorts.some((x) => x.port === p)) || meta.webPorts?.[0] || null;
    const probeSpec =
      primaryPort && !meta.noWeb
        ? { type: 'http', port: primaryPort, path: meta.path || '/' }
        : allPorts.length && !meta.noWeb
          ? { type: 'tcp', port: allPorts[0].port }
          : null;
    let probe = null;
    if (probeSpec) {
      probe =
        probeSpec.type === 'http'
          ? await probeHttp('127.0.0.1', probeSpec.port, probeSpec.path)
          : await probeTcp('127.0.0.1', probeSpec.port);
    }
    const running = String(c.state || '').toLowerCase() === 'running' || /^Up /i.test(c.status || '');
    const healthBad = String(c.health || '').toLowerCase() === 'unhealthy';
    let status = 'up';
    if (!running) status = 'down';
    else if (healthBad) status = 'degraded';
    else if (probe && !probe.ok) status = 'degraded';

    const bindHost = probeSpec?.port ? (c.ports || []).find((p) => p.port === probeSpec.port)?.host : null;
    const loopbackOnly = Boolean(bindHost && /^(127\.0\.0\.1|\[::1\])$/.test(bindHost));
    const urls = [];
    if (primaryPort && !meta.noWeb) {
      if (loopbackOnly) {
        urls.push({ label: 'loopback', url: `http://127.0.0.1:${primaryPort}${meta.path || '/'}`, localOnly: true });
      } else {
        urls.push({
          label: 'tailnet',
          url: cosmeticHostUrl(magicHost, primaryPort, 'http', meta.path || '/'),
          localOnly: false,
        });
      }
    }
    services.push({
      id: `docker:${c.name}`,
      name: meta.label || c.name,
      rawName: c.name,
      kind: 'docker',
      category: meta.category || 'DOCKER',
      description: meta.desc || c.image || 'Docker container',
      status,
      statusText: c.status || (running ? 'running' : 'stopped'),
      containerState: c.state || null,
      containerHealth: c.health || null,
      probe,
      latencyMs: probe?.latencyMs ?? null,
      ports: allPorts,
      pid: null,
      ref: c.id ? c.id.slice(0, 12) : null,
      uptime: c.runningFor || null,
      image: c.image || null,
      urls,
      tailscaleDomain: magicHost,
      localOnly: loopbackOnly,
      error: null,
    });
  }

  // ---- systemd user services ----
  for (const u of (systemd?.units || []).slice().sort((a, b) => a.unit.localeCompare(b.unit))) {
    const meta = SYSTEMD_META[u.unit];
    if (!meta) continue;
    const active = u.active === 'active';
    let probe = null;
    if (meta.probe) {
      const host =
        meta.probe.host === 'tailscale'
          ? tailnetIpv4
          : meta.probe.host || '127.0.0.1';
      if (!host) {
        probe = { ok: false, type: meta.probe.type || 'tcp', detail: 'no tailscale IPv4', latencyMs: null };
      } else if (meta.probe.type === 'http') {
        probe = await probeHttp(host, meta.probe.port, meta.probe.path || '/');
      } else {
        probe = await probeTcp(host, meta.probe.port);
      }
    }
    let status = active ? 'up' : 'down';
    if (active && probe && !probe.ok) status = 'degraded';
    if (!active && u.active === 'activating') status = 'degraded';
    const ports = (meta.ports || []).map((port) => ({
      port,
      proto: 'tcp',
      bind: meta.loopback ? '127.0.0.1' : meta.probe?.host === 'tailscale' ? 'tailscale0' : '0.0.0.0',
    }));
    const urls = [];
    if (meta.webPort) {
      if (meta.loopback) {
        urls.push({
          label: 'loopback',
          url: `http://127.0.0.1:${meta.webPort}${meta.webPath || '/'}`,
          localOnly: true,
        });
      } else {
        urls.push({
          label: 'tailnet',
          url: cosmeticHostUrl(magicHost, meta.webPort, 'http', meta.webPath || '/'),
          localOnly: false,
        });
      }
    }
    const l = meta.ports?.map((p) => listenerByPort.get(p)).find(Boolean);
    services.push({
      id: `systemd:${u.unit}`,
      name: meta.label,
      rawName: u.unit,
      kind: 'systemd',
      category: meta.category || 'SYSTEMD',
      description: meta.desc,
      status,
      statusText: `systemd ${u.active} (${u.sub})`,
      probe,
      latencyMs: probe?.latencyMs ?? null,
      ports,
      pid: l?.pid ?? null,
      ref: u.unit,
      uptime: null,
      urls,
      tailscaleDomain: meta.loopback ? null : magicHost,
      localOnly: Boolean(meta.loopback),
      error: null,
    });
  }

  return { magicHost, services };
}

// ---------------------------------------------------------------------------
// status aggregator
// ---------------------------------------------------------------------------

const caches = {
  claudeMcp: makeCached(collectClaudeMcp, 180000),
  claudeUsage: makeCached(collectClaudeUsage, 90000),
  ompUsage: makeCached(collectOmpUsage, 90000),
  ompStats: makeCached(collectOmpStats, 300000),
  versions: makeCached(collectVersions, 300000),
};

// Warm caches in the background at boot.
for (const cache of Object.values(caches)) cache.refresh().catch(() => {});

async function collectStatus() {
  const claudeMcpPeek = caches.claudeMcp.peekOrKick();
  const claudeUsagePeek = caches.claudeUsage.peekOrKick();
  const ompUsagePeek = caches.ompUsage.peekOrKick();
  const ompStatsPeek = caches.ompStats.peekOrKick();
  const versionsPeek = caches.versions.peekOrKick();

  const [tailscale, docker, systemd, listeners, paseo, ompMcp] = await Promise.all([
    collectTailscale().catch((err) => ({
      primary: { available: false, error: truncate(err?.message || err, 160) },
      secondary: null,
    })),
    collectDocker().catch((err) => ({
      available: false,
      error: truncate(err?.message || err, 160),
      containers: [],
    })),
    collectSystemd().catch((err) => ({
      available: false,
      error: truncate(err?.message || err, 160),
      units: [],
    })),
    collectListeners().catch((err) => ({
      available: false,
      error: truncate(err?.message || err, 160),
      listeners: [],
    })),
    collectPaseo().catch((err) => ({
      available: false,
      error: truncate(err?.message || err, 160),
      agents: [],
      counts: {},
    })),
    collectOmpMcp().catch((err) => ({
      available: false,
      error: truncate(err?.message || err, 160),
      servers: [],
      summary: { total: 0, connected: 0, authNeeded: 0, other: 0 },
    })),
  ]);

  const { magicHost, services } = await buildServices({
    docker,
    systemd,
    listeners,
    tailscale,
  });

  const claudeMcp = claudeMcpPeek || {
    available: true,
    scanning: true,
    servers: claudeConfigServers(),
    summary: null,
    updatedAt: null,
  };
  const claudeUsage = claudeUsagePeek || {
    available: false,
    scanning: true,
    error: 'Claude usage scan running…',
    plan: null,
    windows: [],
  };
  const ompUsage = ompUsagePeek || {
    available: false,
    scanning: true,
    error: 'omp usage scan running…',
    reports: [],
    disabled: [],
  };
  const ompStats = ompStatsPeek || {
    available: false,
    scanning: true,
    error: 'omp stats scan running…',
  };
  const versions = versionsPeek || {
    claude: 'scanning…',
    omp: 'scanning…',
    paseo: 'scanning…',
    node: process.version,
  };

  const scanning = Boolean(
    claudeMcp.scanning ||
      claudeUsage.scanning ||
      ompUsage.scanning ||
      ompStats.scanning ||
      versions.claude === 'scanning…',
  );

  return {
    meta: {
      generatedAt: Date.now(),
      scanning,
      dashboardListen: `${BIND_HOST}:${PORT}`,
    },
    host: collectHost(),
    tailscale: {
      primary: tailscale.primary,
      secondary: tailscale.secondary,
      magicHost,
    },
    services,
    docker,
    systemd,
    listeners,
    agents: {
      paseo,
      tools: [
        { id: 'claude', label: 'Claude Code', version: versions.claude, config: '~/.claude.json' },
        { id: 'omp', label: 'omp', version: versions.omp, config: '~/.omp/agent/mcp.json' },
        { id: 'paseo', label: 'Paseo', version: versions.paseo, config: '~/.paseo' },
      ],
    },
    mcp: {
      claude: claudeMcp,
      omp: ompMcp,
    },
    usage: {
      claude: claudeUsage,
      omp: ompUsage,
      local: ompStats,
    },
    versions,
  };
}

// ---------------------------------------------------------------------------
// http server
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function sendFile(res, filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a file');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'homelab-control-deck', time: Date.now() });
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    try {
      const status = await collectStatus();
      return sendJson(res, 200, status);
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }
  if (req.method === 'GET' && (url.pathname === '/style.css' || url.pathname === '/app.js')) {
    return sendFile(res, path.join(PUBLIC_DIR, url.pathname.slice(1)));
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`[homelab-control-deck] http://${BIND_HOST}:${PORT}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
