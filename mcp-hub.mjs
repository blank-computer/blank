// Unified MCP config, secret-safe ${ENV_VAR} expansion, per-harness translation,
// and a lightweight shared MCP hub/multiplexer so every thread and Live voice
// share one backend connection per configured MCP server instead of spawning
// duplicate child processes per thread.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { root as defaultRoot } from './home.mjs';
import { mask } from './mask.mjs';

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const SECRETISH = /(token|secret|key|password|passwd|auth|bearer|credential|api[-_]?key)/i;

// Format an MCP server target for display without ever exposing query strings, flags, or token-like args.
export function safeTarget(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  if (cfg.url) {
    try { const u = new URL(String(cfg.url)); return `${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { return 'an address'; }
  }
  if (!cfg.command) return null;
  const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
  const shown = args.map((a, i) => {
    if (a.includes('=') && SECRETISH.test(a.split('=')[0])) return `${a.split('=')[0]}=…`;
    if (i > 0 && /^-/.test(args[i - 1]) && !args[i - 1].includes('=') && SECRETISH.test(args[i - 1])) return '…';
    if (/^[A-Za-z0-9_\-]{32,}$/.test(a) || /^(sk|ghp|gho|xox[abp]|github_pat)[-_]/i.test(a)) return '…';
    if (/^https?:\/\//i.test(a)) { try { const u = new URL(a); return `${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { return '…'; } }
    return a;
  });
  return [String(cfg.command), ...shown].join(' ').slice(0, 160);
}

export function expandEnv(value, env = process.env) {
  if (typeof value === 'string') {
    return value.replace(ENV_REF, (_, key, fallback) => (env[key] ?? fallback ?? ''));
  }
  if (Array.isArray(value)) return value.map(v => expandEnv(v, env));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandEnv(v, env);
    return out;
  }
  return value;
}

export function mcpConfigPath(base = defaultRoot) {
  return join(base, 'mcp.json');
}

export function readMcpConfig(base = defaultRoot) {
  try {
    const raw = JSON.parse(readFileSync(mcpConfigPath(base), 'utf8'));
    const map = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw;
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

export function writeMcpConfig(base = defaultRoot, servers = {}) {
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const file = mcpConfigPath(base);
  const clean = {};
  for (const [k, v] of Object.entries(servers || {})) {
    if (!k || k === 'blank' || !v || typeof v !== 'object') continue;
    clean[k] = v;
  }
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ mcpServers: clean }, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, file);
  return clean;
}

export function normalizeMcpEntry(name, raw, env = process.env) {
  if (!name || name === 'blank' || !raw || typeof raw !== 'object') return null;
  const disabled = Boolean(raw.disabled);
  const lazy = Boolean(raw.lazy);
  const direct = Boolean(raw.direct);
  if (raw.url) {
    const url = expandEnv(String(raw.url).trim(), env);
    const transport = raw.type === 'sse' || /\/sse(?:\?|$)/i.test(url) ? 'sse' : (raw.type || 'http');
    const headers = raw.headers && typeof raw.headers === 'object' ? expandEnv(raw.headers, env) : null;
    return { name, transport, url, ...(headers ? { headers } : {}), disabled, lazy, direct };
  }
  if (raw.command) {
    const command = expandEnv(String(raw.command).trim(), env);
    const args = Array.isArray(raw.args) ? raw.args.map(a => expandEnv(String(a), env)) : [];
    const srvEnv = raw.env && typeof raw.env === 'object' ? expandEnv(raw.env, env) : null;
    return { name, transport: 'stdio', command, args, ...(srvEnv ? { env: srvEnv } : {}), disabled, lazy, direct };
  }
  return null;
}

// One single translator for all harnesses (replaces duplicated per-harness loops).
// When hubUrl + secret are given, enabled non-lazy non-direct servers point to blank's
// shared local HTTP hub so all threads reuse one backend connection.
export function toHarnessMcps(kind, kernelMcp, mcps = {}, { hubUrl = null, secret = null, env = process.env } = {}) {
  // Pi reaches shared servers through mcp_call. Never serialize hub credentials into its environment.
  if (kind === 'pi') {
    if (!kernelMcp) return {};
    const { command, args, env } = kernelMcp;
    if (!command || kernelMcp.url) throw new Error('Pi requires the blank stdio kernel');
    return { blank: { command, args, env, exposure: 'direct', timeout: 24 * 3600 } };
  }
  const entries = [];
  for (const [k, raw] of Object.entries(mcps || {})) {
    const entry = normalizeMcpEntry(k, raw, env);
    if (!entry || entry.disabled || entry.lazy) continue;
    const useHub = Boolean(hubUrl && secret && !entry.direct);
    const effective = useHub
      ? { name: entry.name, transport: 'http', url: `${hubUrl.replace(/\/$/, '')}/${encodeURIComponent(entry.name)}`, headers: { Authorization: `Bearer ${secret}` } }
      : entry;
    entries.push(effective);
  }

  if (kind === 'claude') {
    const all = {};
    for (const e of entries) {
      if (e.url) all[e.name] = { type: e.transport === 'sse' ? 'sse' : 'http', url: e.url, ...(e.headers ? { headers: e.headers } : {}) };
      else all[e.name] = { type: 'stdio', command: e.command, args: e.args, ...(e.env ? { env: e.env } : {}) };
    }
    if (kernelMcp) all.blank = { type: 'stdio', ...kernelMcp, alwaysLoad: true, timeout: 24 * 3600_000 };
    return all;
  }

  if (kind === 'codex') {
    const all = {};
    for (const e of entries) {
      // enabled: blank switches the same server off in ~/.codex/config.toml once it moves here, and this must win.
      if (e.url) all[e.name] = { url: e.url, enabled: true, ...(e.headers ? { http_headers: e.headers } : {}) };
      else all[e.name] = { command: e.command, args: e.args, enabled: true, ...(e.env ? { env: e.env } : {}) };
    }
    if (kernelMcp) all.blank = { ...kernelMcp, tool_timeout_sec: 24 * 3600, startup_timeout_sec: 30 };
    return all;
  }

  // ACP (Antigravity + any custom ACP harness)
  const list = entries.map(e => e.url
    ? { name: e.name, type: e.transport === 'sse' ? 'sse' : 'http', url: e.url, headers: Object.entries(e.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })) }
    : { name: e.name, command: e.command, args: e.args, env: Object.entries(e.env ?? {}).map(([name, value]) => ({ name, value: String(value) })) }
  );
  if (kernelMcp) {
    list.push({
      name: 'blank',
      command: kernelMcp.command,
      args: kernelMcp.args ?? [],
      env: Object.entries(kernelMcp.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
    });
  }
  return list;
}

// Persistent JSON-RPC client for one stdio MCP server, with a 20-line stderr ring buffer.
class StdioMcpClient {
  constructor(entry) {
    this.entry = entry;
    this.child = null;
    this.seq = 0;
    this.waiting = new Map();
    this.stderrTail = [];
    this.ready = null;
    this.closed = false;
  }

  async ensureReady() {
    if (this.closed) throw new Error('MCP client closed');
    if (this.ready) return this.ready;
    this.ready = this.#start().catch(e => { this.ready = null; throw e; });
    return this.ready;
  }

  async #start() {
    const { command, args = [], env } = this.entry;
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
    });
    this.child = child;
    this.stderrTail = [];

    const failAll = err => {
      for (const { reject } of this.waiting.values()) reject(err);
      this.waiting.clear();
      if (this.child === child) { this.child = null; this.ready = null; }
    };

    child.stderr.setEncoding('utf8');
    createInterface({ input: child.stderr }).on('line', line => {
      const clean = line.trim();
      if (!clean) return;
      this.stderrTail.push(mask(clean).slice(0, 300));
      if (this.stderrTail.length > 20) this.stderrTail.shift();
    });

    child.on('error', e => failAll(new Error(`${this.entry.name} failed to start: ${e.message}`)));
    child.on('exit', code => {
      const detail = this.stderrTail.slice(-3).join(' | ');
      failAll(new Error(`${this.entry.name} exited (${code ?? 'signal'})${detail ? `: ${detail}` : ''}`));
    });
    child.stdin.on('error', () => {});

    createInterface({ input: child.stdout }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id == null || !this.waiting.has(msg.id)) return;
      const { resolve, reject } = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || `MCP error ${msg.error.code}`));
      else resolve(msg.result);
    });

    await this.#rawRequest('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'blank-hub', version: '2' },
    }, 15_000);
    this.#notify('notifications/initialized', {});
  }

  #notify(method, params) {
    if (!this.child?.stdin?.writable) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  #rawRequest(method, params, timeoutMs = 60_000) {
    if (!this.child?.stdin?.writable) return Promise.reject(new Error(`${this.entry.name} is not running`));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) reject(new Error(`${this.entry.name} timed out on ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async request(method, params = {}, timeoutMs = 60_000) {
    await this.ensureReady();
    return this.#rawRequest(method, params, timeoutMs);
  }

  close() {
    this.closed = true;
    const c = this.child;
    this.child = null;
    this.ready = null;
    if (c) { try { c.kill('SIGTERM'); } catch {} setTimeout(() => { try { c.kill('SIGKILL'); } catch {} }, 1500).unref(); }
  }
}

// Streamable HTTP JSON-RPC client for remote MCP servers.
class HttpMcpClient {
  constructor(entry) {
    this.entry = entry;
    this.seq = 0;
    this.sessionId = null;
    this.initialized = false;
  }

  async #post(payload, timeoutMs = 30_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(this.entry.headers || {}),
        ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      };
      const res = await fetch(this.entry.url, { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) {
        const lines = text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const parsed = JSON.parse(lines[i]);
            if (parsed.result !== undefined || parsed.error !== undefined) return parsed;
          } catch {}
        }
        throw new Error('No JSON-RPC payload in SSE stream');
      }
      return text ? JSON.parse(text) : {};
    } finally {
      clearTimeout(timer);
    }
  }

  async request(method, params = {}, timeoutMs = 30_000) {
    if (!this.initialized && method !== 'initialize') {
      await this.#post({
        jsonrpc: '2.0',
        id: ++this.seq,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'blank-hub', version: '2' } },
      }, 15_000);
      this.initialized = true;
    }
    const resp = await this.#post({ jsonrpc: '2.0', id: ++this.seq, method, params }, timeoutMs);
    if (resp?.error) throw new Error(resp.error.message || `MCP error ${resp.error.code}`);
    return resp?.result ?? {};
  }

  close() {
    this.initialized = false;
    this.sessionId = null;
  }
}

export function createMcpHub({ root = defaultRoot, kernelTools = [] } = {}) {
  const clients = new Map(); // name -> { sig, client }
  const state = new Map();   // name -> { status, tools, error, lastChecked }

  const getRawMap = () => readMcpConfig(root);

  function getEntry(name) {
    const raw = getRawMap()[name];
    return normalizeMcpEntry(name, raw);
  }

  function getClient(entry) {
    const sig = JSON.stringify(entry);
    const cur = clients.get(entry.name);
    if (cur && cur.sig === sig) return cur.client;
    if (cur) cur.client.close();
    const client = entry.url ? new HttpMcpClient(entry) : new StdioMcpClient(entry);
    clients.set(entry.name, { sig, client });
    return client;
  }

  function dropClient(name) {
    const cur = clients.get(name);
    if (cur) { cur.client.close(); clients.delete(name); }
    state.delete(name);
  }

  async function probe(name) {
    const entry = getEntry(name);
    if (!entry) return { ok: false, error: `No MCP server "${name}" in mcp.json` };
    if (entry.disabled) {
      dropClient(name);
      state.set(name, { status: 'disabled', tools: [], error: null, lastChecked: Date.now() });
      return { ok: true, status: 'disabled', tools: [] };
    }
    try {
      const client = getClient(entry);
      const res = await client.request('tools/list', {}, 20_000);
      const tools = (res?.tools ?? []).map(t => ({ name: t.name, description: String(t.description ?? '').slice(0, 160) }));
      const next = { status: 'connected', tools, error: null, lastChecked: Date.now() };
      state.set(name, next);
      return { ok: true, ...next };
    } catch (e) {
      const msg = mask(e?.message || String(e));
      const next = { status: 'error', tools: [], error: msg, lastChecked: Date.now() };
      state.set(name, next);
      return { ok: false, ...next };
    }
  }

  async function callTool(name, toolName, args = {}) {
    const entry = getEntry(name);
    if (!entry) throw new Error(`No MCP server "${name}" in mcp.json`);
    if (entry.disabled) throw new Error(`MCP server "${name}" is disabled`);
    const client = getClient(entry);
    try {
      const res = await client.request('tools/call', { name: toolName, arguments: args });
      const prev = state.get(name);
      state.set(name, { status: 'connected', tools: prev?.tools ?? [], error: null, lastChecked: Date.now() });
      return res;
    } catch (e) {
      // One-shot reconnect retry for crashed stdio child processes.
      if (!entry.url) {
        dropClient(name);
        const retryClient = getClient(entry);
        const res = await retryClient.request('tools/call', { name: toolName, arguments: args });
        state.set(name, { status: 'connected', tools: [], error: null, lastChecked: Date.now() });
        return res;
      }
      state.set(name, { status: 'error', tools: state.get(name)?.tools ?? [], error: mask(e?.message || String(e)), lastChecked: Date.now() });
      throw e;
    }
  }

  async function handleProxyRpc(name, msg) {
    const { id, method, params = {} } = msg ?? {};
    if (id === undefined) return null;
    const answer = body => ({ jsonrpc: '2.0', id, ...body });
    if (method === 'initialize') {
      return answer({ result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: `blank-hub:${name}`, version: '2' } } });
    }
    if (method === 'ping') return answer({ result: {} });
    const entry = getEntry(name);
    if (!entry || entry.disabled) {
      return answer({ error: { code: -32001, message: `MCP server "${name}" is not available` } });
    }
    try {
      if (method === 'tools/list') {
        const res = await getClient(entry).request('tools/list', params, 20_000);
        const tools = (res?.tools ?? []).map(t => ({ name: t.name, description: String(t.description ?? '').slice(0, 160) }));
        state.set(name, { status: 'connected', tools, error: null, lastChecked: Date.now() });
        return answer({ result: res });
      }
      if (method === 'tools/call') {
        const res = await callTool(name, params.name, params.arguments ?? {});
        return answer({ result: res });
      }
      return answer({ error: { code: -32601, message: `No method ${method}` } });
    } catch (e) {
      return answer({ result: { content: [{ type: 'text', text: mask(e?.message || String(e)) }], isError: true } });
    }
  }

  function listServers() {
    const map = getRawMap();
    const out = [{
      name: 'blank',
      builtin: true,
      transport: 'stdio',
      target: 'built-in kernel',
      enabled: true,
      lazy: false,
      status: 'connected',
      tools: kernelTools,
      toolCount: kernelTools.length,
      error: null,
    }];
    for (const [name, raw] of Object.entries(map)) {
      if (name === 'blank' || !raw || typeof raw !== 'object') continue;
      const entry = normalizeMcpEntry(name, raw);
      if (!entry) continue;
      const st = state.get(name);
      const target = safeTarget(entry);
      out.push({
        name,
        builtin: false,
        transport: entry.transport,
        target,
        enabled: !entry.disabled,
        lazy: entry.lazy,
        direct: entry.direct,
        status: entry.disabled ? 'disabled' : (st?.status ?? 'idle'),
        tools: st?.tools ?? [],
        toolCount: st?.tools?.length ?? 0,
        error: st?.error ?? null,
        lastChecked: st?.lastChecked ?? null,
      });
    }
    // Prune clients removed from mcp.json
    for (const name of [...clients.keys()]) if (!(name in map)) dropClient(name);
    return out;
  }

  function saveServer(name, cfg) {
    const cleanName = String(name || '').trim().replace(/[^a-zA-Z0-9_.-]+/g, '-');
    if (!cleanName || cleanName === 'blank') throw new Error('Invalid MCP server name');
    const map = getRawMap();
    map[cleanName] = cfg;
    writeMcpConfig(root, map);
    dropClient(cleanName);
    return listServers();
  }

  function toggleServer(name, disabled) {
    const map = getRawMap();
    if (!map[name]) throw new Error(`No MCP server "${name}"`);
    map[name] = { ...map[name], disabled: Boolean(disabled) };
    writeMcpConfig(root, map);
    dropClient(name);
    return listServers();
  }

  function removeServer(name) {
    const map = getRawMap();
    delete map[name];
    writeMcpConfig(root, map);
    dropClient(name);
    return listServers();
  }

  function closeAll() {
    for (const name of [...clients.keys()]) dropClient(name);
  }

  return { listServers, probe, callTool, handleProxyRpc, saveServer, toggleServer, removeServer, closeAll, exists: () => existsSync(mcpConfigPath(root)) };
}
