// Gemini through unmodified Antigravity (`agy --settings '{"useG1Credits":false}' acp`) as a thin wrapper in front of
// Pi's createEngine. Passes everything to Pi unless the chosen model id starts with `antigravity/`.
// Helpers, compaction and Pi's store stay Pi's. Blank never reads, copies or passes Antigravity's credentials.
import { execFile, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection, createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { clock, gemini, LIMIT } from './engine/usage.mjs';
import { mask } from './mask.mjs';
import { needsApproval } from './tools/guard.mjs';
import { said } from '../recall.mjs';

const PREFIX = 'antigravity/';
const NO_CREDITS = JSON.stringify({ useG1Credits: false });
const ACP_ARGS = ['--settings', NO_CREDITS, 'acp'];
const MODELS_MS = 5 * 60_000;
const NEGATIVE_MS = 30_000;
const USAGE_CACHE_MS = 60_000;
const MAX_DONE = 60;
const MAX_ACCOUNT_CHARS = 48_000;
const MAX_SOCKET_LINE = 32 * 1024 * 1024;
const ACP_LIMIT = new RegExp(`${LIMIT.source}|resource.?exhausted|insufficient.?credit|out of.*credit|capacity`, 'i');
const THIRD_PARTY = /\b(?:claude|anthropic|gpt|openai|o[134]|llama|mistral|deepseek)\b/i;
const READ_KINDS = new Set(['read', 'search', 'think']);
const GUARDED_KINDS = new Set(['read', 'search', 'think', 'edit', 'execute', 'move', 'delete']);
const SAFE_BLANK_TOOLS = new Set(['card', 'keep', 'record', 'look', 'known', 'setup', 'mcp']);
const SELF_PATH = fileURLToPath(import.meta.url);

export const ANTIGRAVITY_URL = 'https://antigravity.google/download';
export const AGY_INSTALL_URL = 'https://antigravity.google/cli/install.sh';
export const AGY_INSTALL_CMD = `curl -fsSL ${AGY_INSTALL_URL} | bash`;

const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string'
  && Buffer.byteLength(a) === Buffer.byteLength(b)
  && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const isAntigravityModel = id => typeof id === 'string' && id.startsWith(PREFIX);
const stripPrefix = id => isAntigravityModel(id) ? id.slice(PREFIX.length) : id;

function isExecutable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

// Find unmodified `agy` on macOS and Linux via PATH and its usual install locations
// (including ~/.local/bin when macOS GUI apps launch without it in PATH).
export function findAgy(given, { env = process.env, home = env.HOME || homedir(), dirs } = {}) {
  if (given) return isExecutable(given) ? given : null;
  if (env.BLANK_AGY !== undefined) return env.BLANK_AGY && isExecutable(env.BLANK_AGY) ? env.BLANK_AGY : null;
  const search = dirs ?? [
    ...(env.PATH ? env.PATH.split(delimiter) : []),
    join(home, '.local', 'bin'),
    join(home, '.antigravity', 'antigravity', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/Applications/Antigravity.app/Contents/Resources/app/bin',
    join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin'),
  ];
  const seen = new Set();
  for (const dir of search) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, 'agy');
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function readShareSetting(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'antigravity.json'), 'utf8'))?.share === true;
  } catch {
    return false;
  }
}

export function writeShareSetting(root, yes) {
  const file = join(root, 'antigravity.json');
  let cur = {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cur = parsed;
  } catch {}
  const next = { ...cur, share: Boolean(yes) };
  writeFileSync(file + '.new', JSON.stringify(next) + '\n', { mode: 0o600 });
  renameSync(file + '.new', file);
  return next.share;
}

function googleModels(raw) {
  const list = Array.isArray(raw) ? raw.filter(m => m && typeof m.modelId === 'string' && m.modelId) : [];
  const own = list.filter(m => !THIRD_PARTY.test(m.modelId) && !THIRD_PARTY.test(m.name || ''));
  const namedGemini = own.filter(m => /gemini/i.test(m.modelId) || /gemini/i.test(m.name || ''));
  return namedGemini.length ? namedGemini : own;
}

function toModelRows(list, currentModelId) {
  const preferred = list.some(m => m.modelId === currentModelId) ? currentModelId : list[0]?.modelId;
  return list.map(m => ({
    id: PREFIX + m.modelId,
    name: m.name || m.modelId,
    provider: 'google',
    service: 'Gemini',
    usual: m.modelId === preferred,
    no: null,
  }));
}

// Bounded recent account of blank's own record, used only when `<home>/antigravity.json` has `{"share":true}`.
export function recordAccount(events, { afterSeq = 0, excludeSeqs = new Set(), maxChars = MAX_ACCOUNT_CHARS } = {}) {
  const header = '[From blank, not the person: you are continuing an existing conversation. Here is a recent account from blank\'s own record. Use the record tool if you need older details.\n\nRecent conversation:\n';
  const footer = '\n]';
  const budget = Math.max(0, maxChars - header.length - footer.length);
  if (budget < 32) return '';
  const items = [];
  for (const e of events ?? []) {
    if (!e || (e.seq != null && (e.seq <= afterSeq || excludeSeqs.has(e.seq)))) continue;
    const s = said(e);
    if (!s?.text) continue;
    const tag = s.keys?.length ? `${s.who} (card ${s.keys.join(', ')})` : s.who;
    const body = mask(s.text).replace(/\s+/g, ' ').trim();
    const clipped = body.length > 2000 ? body.slice(0, 1997) + '...' : body;
    items.push(`- ${tag}: ${clipped}`);
  }
  const chosen = [];
  let chars = 0;
  for (const line of items.toReversed()) {
    const add = (chosen.length ? 1 : 0) + line.length;
    if (chars + add > budget) {
      if (!chosen.length && budget > 10) chosen.push(line.slice(0, budget - 3) + '...');
      break;
    }
    chosen.push(line);
    chars += add;
  }
  chosen.reverse();
  if (!chosen.length) return '';
  const out = mask(header + chosen.join('\n') + footer);
  return out.length <= maxChars ? out : out.slice(0, maxChars - 2) + '\n]';
}

// Local 0600 Unix domain socket server forwarding MCP JSON-RPC calls from the stdio bridge to blank's kernel.
export async function startMcpSocket({ kernel, isShareEnabled = () => false, getMcpTools = () => [], onToolStart, onToolEnd }) {
  // Keep socket path well under macOS's 104-byte sun_path limit.
  const baseTmp = Buffer.byteLength(join(tmpdir(), 'bagy-xxxxxx', 'mcp.sock')) < 100 ? tmpdir() : '/tmp';
  const sockDir = mkdtempSync(join(baseTmp, 'bagy-'));
  chmodSync(sockDir, 0o700);
  const sockPath = join(sockDir, 'mcp.sock');
  const token = randomBytes(32).toString('hex');
  const conns = new Set();

  const offeredTools = () => {
    const share = isShareEnabled();
    return (kernel?.tools() ?? []).filter(t => share || t.name !== 'record');
  };

  async function dispatch(msg) {
    if (!msg || typeof msg !== 'object') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const { id, method, params } = msg;
    if (id === undefined) return null;
    const ok = result => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (method === 'initialize') {
      return ok({
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'blank', version: '0' },
      });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') {
      const extTools = (getMcpTools() ?? []).map(d => ({
        name: d.fullName,
        description: d.description ?? d.toolName,
        inputSchema: d.inputSchema?.type === 'object' ? d.inputSchema : { type: 'object', properties: {} },
      }));
      return ok({
        tools: [
          ...offeredTools().map(t => ({
            name: t.name,
            description: t.description ?? t.name,
            inputSchema: t.inputSchema?.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          })),
          ...extTools,
        ],
      });
    }
    if (method === 'tools/call') {
      const name = params?.name;
      if (typeof name !== 'string' || !name) return fail(-32602, 'Missing tool name');
      if (name === 'record' && !isShareEnabled()) {
        return ok({ content: [{ type: 'text', text: 'The record tool is not enabled.' }], isError: true });
      }
      const ext = (getMcpTools() ?? []).find(d => d.fullName === name);
      if (ext) {
        const toolArgs = params?.arguments ?? {};
        const mark = onToolStart?.(name, toolArgs);
        try {
          const r = await ext.execute(toolArgs);
          onToolEnd?.(mark, name, !r?.isError);
          return ok({ content: [{ type: 'text', text: String(r?.text ?? '') }], ...(r?.isError ? { isError: true } : {}) });
        } catch (e) {
          onToolEnd?.(mark, name, false);
          return ok({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true });
        }
      }
      const toolArgs = params?.arguments ?? {};
      const mark = onToolStart?.(name, toolArgs);
      try {
        const r = await kernel.call(name, toolArgs);
        const content = [{ type: 'text', text: String(r?.text ?? '') }];
        if (r?.image) content.push({ type: 'image', data: r.image, mimeType: r.mimeType ?? 'image/png' });
        const afterText = await Promise.resolve(kernel?.after?.({ name: `mcp__blank__${name}`, args: toolArgs })).catch(() => null);
        if (afterText) content.push({ type: 'text', text: String(afterText) });
        const notice = kernel?.helperNotice?.();
        if (notice?.text) {
          content.push({ type: 'text', text: String(notice.text) });
          notice.heard?.();
        }
        onToolEnd?.(mark, name, !r?.error);
        return ok({ content, ...(r?.error ? { isError: true } : {}) });
      } catch (e) {
        onToolEnd?.(mark, name, false);
        return ok({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true });
      }
    }
    return fail(-32601, 'Method not found');
  }

  const server = createNetServer(conn => {
    conns.add(conn);
    conn.on('close', () => conns.delete(conn));
    conn.on('error', () => { try { conn.destroy(); } catch {} });
    let buf = '';
    conn.setEncoding('utf8');
    conn.on('data', chunk => {
      buf += chunk;
      if (buf.length > MAX_SOCKET_LINE) { conn.destroy(); return; }
      for (let nl; (nl = buf.indexOf('\n')) !== -1;) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let frame;
        try { frame = JSON.parse(line); } catch { conn.destroy(); return; }
        if (!safeEqual(frame?.token, token)) { conn.destroy(); return; }
        Promise.resolve(dispatch(frame.msg)).then(reply => {
          if (reply && !conn.destroyed && conn.writable) conn.write(JSON.stringify(reply) + '\n');
        }, () => {});
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(sockPath, () => {
      server.off('error', reject);
      try { chmodSync(sockPath, 0o600); } catch (e) { return reject(e); }
      resolve();
    });
  });

  return {
    sockPath,
    token,
    mcpServerConfig: {
      name: 'blank',
      command: process.execPath,
      args: [SELF_PATH, '--mcp-bridge'],
      env: [
        { name: 'BLANK_MCP_SOCK', value: sockPath },
        { name: 'BLANK_MCP_TOKEN', value: token },
      ],
    },
    close: () => new Promise(resolve => {
      for (const c of conns) { try { c.destroy(); } catch {} }
      conns.clear();
      server.close(() => {
        rmSync(sockDir, { recursive: true, force: true });
        resolve();
      });
    }),
  };
}

// Low-level JSON-RPC 2.0 client over `agy --settings '{"useG1Credits":false}' acp`.
function spawnAcp({ bin, args, cwd, onNotification, onRequest, onExit }) {
  const spawnArgs = [...(args ?? []), ...ACP_ARGS];
  const child = spawn(bin, spawnArgs, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let nextId = 0;
  let dead = false;
  let lastStderr = '';
  const wait = new Map();

  const send = msg => {
    if (dead || !child.stdin.writable) return false;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    return true;
  };

  const ask = (method, params, timeoutMs = 0) => new Promise((resolve, reject) => {
    if (dead) return reject(new Error('Antigravity process terminated.'));
    const id = ++nextId;
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!wait.has(id)) return;
        wait.delete(id);
        reject(new Error(`Antigravity request timed out (${method}).`));
      }, timeoutMs);
    }
    wait.set(id, { resolve, reject, timer });
    if (!send({ id, method, params })) {
      wait.delete(id);
      if (timer) clearTimeout(timer);
      reject(new Error('Antigravity process terminated.'));
    }
  });

  const notify = (method, params) => send({ method, params });

  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method && msg.id !== undefined) {
      Promise.resolve(onRequest?.(msg))
        .then(result => send({ id: msg.id, result }))
        .catch(err => send({ id: msg.id, error: { code: err?.code ?? -32603, message: String(err?.message || err) } }));
    } else if (msg.method) {
      try { onNotification?.(msg); } catch {}
    } else if (wait.has(msg.id)) {
      const entry = wait.get(msg.id);
      wait.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Error(String(msg.error.message || JSON.stringify(msg.error)));
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
    }
  });

  child.stderr.on('data', chunk => {
    lastStderr = (lastStderr + chunk.toString('utf8')).slice(-2000);
  });

  const finish = why => {
    if (dead) return;
    dead = true;
    rl.close();
    const err = new Error(why);
    err.processDead = true;
    for (const [, entry] of wait) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    wait.clear();
    onExit?.(why);
  };

  child.on('error', err => finish(`Antigravity process terminated (${err.code || err.message}).`));
  child.on('exit', (code, signal) => {
    const detail = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
    const tail = lastStderr.trim().split('\n').at(-1)?.trim();
    const note = tail ? `: ${mask(tail).slice(0, 160)}` : '';
    finish(`Antigravity process terminated (${detail})${note}.`);
  });

  const kill = () => new Promise(resolve => {
    if (dead) return resolve();
    const done = () => { clearTimeout(hard); resolve(); };
    child.once('exit', done);
    const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} done(); }, 1500);
    try { child.kill('SIGTERM'); } catch { done(); }
  });

  return { child, ask, notify, send, kill, isDead: () => dead };
}

const discoveryCache = new Map();
const discoveryPending = new Map();

export async function probeAntigravity({ command, args, cwd = homedir(), timeoutMs = 15_000, force = false } = {}) {
  const bin = findAgy(command);
  if (!bin) return { status: 'absent', models: [] };
  const key = JSON.stringify([bin, args ?? null]);
  const cached = discoveryCache.get(key);
  if (!force && cached && Date.now() - cached.at < (cached.models.length ? MODELS_MS : NEGATIVE_MS)) {
    return { status: cached.status, models: cached.models };
  }
  if (!force && discoveryPending.has(key)) return discoveryPending.get(key);

  const probe = (async () => {
    let mcpDefs = [];
  let mcpByName = new Map();
  let acp = null;
    try {
      acp = spawnAcp({ bin, args, cwd });
      await acp.ask('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'blank', version: '0' },
      }, timeoutMs);
      const res = await acp.ask('session/new', { cwd, mcpServers: [] }, timeoutMs);
      const list = googleModels(res?.models?.availableModels);
      const rows = toModelRows(list, res?.models?.currentModelId);
      if (res?.sessionId) await acp.ask('session/close', { sessionId: res.sessionId }, 2000).catch(() => {});
      const status = rows.length ? 'ready' : 'signed-out';
      discoveryCache.set(key, { at: Date.now(), status, models: rows });
      return { status, models: rows };
    } catch {
      discoveryCache.set(key, { at: Date.now(), status: 'signed-out', models: [] });
      return { status: 'signed-out', models: [] };
    } finally {
      await acp?.kill();
    }
  })().finally(() => discoveryPending.delete(key));

  discoveryPending.set(key, probe);
  return probe;
}

export async function discoverAntigravity(opts = {}) {
  return (await probeAntigravity(opts)).models;
}

export function clearAntigravityCache() {
  discoveryCache.clear();
}

export function readAntigravityUsage({ command, args, timeoutMs = 8000 } = {}) {
  const bin = findAgy(command);
  if (!bin) return Promise.resolve({ ok: false, windows: [] });
  return new Promise(resolve => {
    execFile(bin, [...(args ?? []), 'usage', '--json'], { timeout: timeoutMs }, (err, stdout) => {
      if (err || !stdout) return resolve({ ok: false, windows: [] });
      try { resolve({ ok: true, windows: gemini(stdout) }); } catch { resolve({ ok: false, windows: [] }); }
    });
  });
}

function parseResets(err) {
  const data = err?.data;
  if (data && typeof data === 'object') {
    for (const k of ['resetsAt', 'resetAt', 'reset_at', 'resetTime', 'reset_time']) {
      const v = data[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
      if (typeof v === 'string') { const ms = Date.parse(v); if (!Number.isNaN(ms)) return ms; }
    }
    if (typeof data.retryAfterMs === 'number' && Number.isFinite(data.retryAfterMs)) return Date.now() + data.retryAfterMs;
    if (typeof data.retryAfterSeconds === 'number' && Number.isFinite(data.retryAfterSeconds)) return Date.now() + data.retryAfterSeconds * 1000;
  }
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.exec(String(err?.message ?? ''));
  if (iso) { const ms = Date.parse(iso[0]); if (!Number.isNaN(ms)) return ms; }
  return null;
}

function rawBlankTool(tc) {
  const input = tc?.args ?? tc?.rawInput ?? {};
  const rawName = String(tc?.name ?? '');
  let name = null;
  let args = input;
  if (rawName === 'call_mcp_tool' && (input.ServerName === 'blank' || input.server_name === 'blank')) {
    name = input.ToolName ?? input.tool_name ?? null;
    args = input.Arguments ?? input.arguments ?? {};
  } else if (rawName.startsWith('mcp__blank__')) {
    name = rawName.slice('mcp__blank__'.length);
  } else if (rawName.startsWith('mcp_blank_')) {
    name = rawName.slice('mcp_blank_'.length);
  } else if (tc?._meta?.mcp?.serverName === 'blank' || tc?.serverName === 'blank') {
    name = tc?._meta?.mcp?.toolName ?? rawName;
  }
  return name && typeof name === 'string' ? { name, args } : null;
}

function blankToolOf(tc, kernel, shareEnabled) {
  const raw = rawBlankTool(tc);
  if (!raw) return null;
  if (raw.name === 'record' && !shareEnabled) return null;
  if (kernel?.tools().some(t => t.name === raw.name)) return raw;
  return null;
}

function wantsOf(tc) {
  const name = String(tc?.name || 'tool');
  if (tc?.kind === 'execute' || /bash|command|shell|exec|terminal/i.test(name)) return 'run a command';
  if (tc?.kind === 'edit' || /write|edit|patch|replace/i.test(name)) return 'change a file';
  if (tc?.kind === 'read' || /read|view/i.test(name)) return 'read a file';
  return `use ${name.replaceAll('_', ' ')}`;
}

function detailOf(tc) {
  const input = tc?.args ?? tc?.rawInput ?? {};
  return String(input.command ?? input.CommandLine ?? input.cmd ?? input.path ?? input.Path ?? input.file_path ?? tc?.title ?? JSON.stringify(input)).slice(0, 4000);
}

function pickOption(options, allow) {
  const list = Array.isArray(options) ? options : [];
  if (allow) return list.find(o => o.kind === 'allow_once') ?? list.find(o => o.kind?.startsWith('allow')) ?? list[0];
  return list.find(o => o.kind === 'reject_once') ?? list.find(o => o.kind?.startsWith('reject')) ?? list.at(-1);
}

function toAcpBlocks(blocks) {
  const out = [];
  for (const b of blocks ?? []) {
    if (!b) continue;
    if (b.type === 'image' && b.data) out.push({ type: 'image', data: b.data, mimeType: b.mimeType ?? 'image/png' });
    else if (typeof b.text === 'string' && b.text) out.push({ type: 'text', text: b.text });
  }
  return out;
}

function formatContinuation(j) {
  const completed = (j.tools ?? []).filter(t => t.status === 'ok' || t.status === 'error');
  const inFlight = (j.tools ?? []).filter(t => t.status === 'started');
  const lines = [
    `[From blank, not the person: a restart cut off your previous turn (${j.id ?? 'current'}). Continue from where you stopped and finish answering. Never repeat tool actions already done.`,
  ];
  if (completed.length) {
    lines.push('Steps already completed:');
    for (const t of completed) lines.push(`- ${t.name}${t.title && t.title !== t.name ? ` (${t.title})` : ''}: ${t.status}`);
  }
  if (inFlight.length) {
    lines.push('Steps interrupted mid-call (check before repeating):');
    for (const t of inFlight) lines.push(`- ${t.name}${t.title && t.title !== t.name ? ` (${t.title})` : ''}`);
  }
  if (!completed.length && !inFlight.length) {
    lines.push('No tool calls were recorded before the restart, though the turn had begun; check before repeating anything with side effects.');
  }
  lines.push(']');
  return lines.join('\n');
}

// Thin wrapper in front of Pi's createEngine. Everything goes to Pi unless the chosen model starts with `antigravity/`.
export function withAntigravity(pi, {
  root,
  cwd = root,
  model,
  effort,
  mode = 'auto',
  emit,
  prompt: givenPrompt,
  kernel = null,
  account = () => '',
  enabled = true,
  onWarn = () => {},
  command,
  args,
  usageCommand,
  usageArgs,
  now = Date.now,
}) {
  const stateFile = join(root, 'antigravity-state.json');
  let onAgy = isAntigravityModel(model);
  let activeModelId = onAgy ? stripPrefix(model) : null;
  let currentMode = mode;
  let currentEffort = effort ?? null;
  let mcpDefs = [];
  let mcpByName = new Map();
  let acp = null;
  let mcp = null;
  let sessionId = null;
  let resumedPriorSid = null;
  let initPriorSid = null;
  let capabilities = {};
  let configOptions = [];
  let availableList = [];
  let closed = false;
  let opening = null;
  let replaying = false;
  let needsAccount = false;
  let accountDelivered = false;
  let needsInstructions = false;
  let run = null;
  let epoch = 0;
  let permSeq = 0;
  let mcpToolSeq = 0;
  let serial = Promise.resolve();
  let usageCache = null;
  const pendingPerms = new Map();
  let doneIds = [];
  let journal = null;

  function loadState() {
    try {
      const s = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (Array.isArray(s.doneIds)) doneIds = s.doneIds.slice(-MAX_DONE);
      if (!availableList.length && Array.isArray(s.models)) availableList = googleModels(s.models);
      if (s.journal && typeof s.journal === 'object') journal = s.journal;
      return s;
    } catch { return {}; }
  }

  function saveState() {
    if (closed) return;
    try {
      const payload = {
        sessionId,
        model: activeModelId ? PREFIX + activeModelId : null,
        models: availableList,
        doneIds: doneIds.slice(-MAX_DONE),
        journal,
      };
      writeFileSync(stateFile + '.new', JSON.stringify(payload), { mode: 0o600 });
      renameSync(stateFile + '.new', stateFile);
    } catch (e) { onWarn(`Could not save Antigravity state: ${e.message}`); }
  }

  const savedInit = loadState();
  initPriorSid = savedInit.sessionId ?? null;
  if (onAgy && !activeModelId && savedInit.model) activeModelId = stripPrefix(savedInit.model);

  const enqueue = fn => { const task = serial.then(fn); serial = task.catch(() => {}); return task; };
  const agyBusy = () => !!run;
  const activeKey = () => activeModelId ? PREFIX + activeModelId : null;
  const modelDisplayName = () => availableList.find(m => m.modelId === activeModelId)?.name ?? activeModelId ?? 'Gemini';
  const modelPairs = () => availableList.map(m => [PREFIX + m.modelId, m.name || m.modelId]);
  const doneEntry = id => id ? doneIds.find(d => d.id === id) : null;
  const shareEnabled = () => readShareSetting(root);

  function markDone(id, text) {
    if (!id || doneEntry(id)) return;
    doneIds.push({ id, text: text ?? '' });
    if (doneIds.length > MAX_DONE) doneIds = doneIds.slice(-MAX_DONE);
  }

  function recordToolStart(key, name, title) {
    if (!journal || journal.ended) return null;
    if (key.startsWith('mcp:')) {
      const existing = journal.tools.find(t => t.name === name && t.status === 'started' && !t.mcpKey);
      if (existing) { existing.mcpKey = key; saveState(); return existing; }
    } else {
      const existing = journal.tools.find(t => t.key === key)
        ?? (name.startsWith('mcp__blank__') ? journal.tools.find(t => t.name === name && t.status === 'started' && !t.acpKey) : null);
      if (existing) { existing.acpKey = key; if (title) existing.title = title; saveState(); return existing; }
    }
    const entry = { key, name, title: title || name, status: 'started', ...(key.startsWith('mcp:') ? { mcpKey: key } : { acpKey: key }) };
    journal.tools.push(entry);
    saveState();
    return entry;
  }

  function recordToolEnd(entryOrKey, name, ok) {
    if (!journal || journal.ended) return;
    let entry = typeof entryOrKey === 'object' ? entryOrKey : null;
    if (!entry && typeof entryOrKey === 'string') {
      entry = journal.tools.find(t => t.key === entryOrKey || t.acpKey === entryOrKey || t.mcpKey === entryOrKey);
    }
    if (!entry && name) {
      entry = journal.tools.findLast(t => t.name === name && t.status === 'started');
    }
    if (!entry) {
      entry = { key: typeof entryOrKey === 'string' ? entryOrKey : `done:${++mcpToolSeq}`, name: name || 'tool', title: name || 'tool', status: ok ? 'ok' : 'error' };
      journal.tools.push(entry);
    } else {
      entry.status = ok ? 'ok' : 'error';
    }
    saveState();
  }

  function clearPreview(turn = run) {
    if (turn?.preview) { emit({ type: 'message.delta', text: null }); turn.preview = 0; }
  }

  function cancelPendingPerms() {
    for (const [id, p] of [...pendingPerms]) {
      pendingPerms.delete(id);
      p.resolve({ outcome: { outcome: 'cancelled' } });
    }
  }

  // Matches durable.mjs tool rules and permission modes (`auto`, `guarded`, `ask`; unrecognised modes behave like `ask`).
  function handlePermission(msg) {
    const { toolCall: tc, options } = msg.params ?? {};
    const share = shareEnabled();
    const effectiveMode = currentMode === 'auto' || currentMode === 'guarded' ? currentMode : 'ask';
    const rawBt = rawBlankTool(tc);
    if (rawBt?.name === 'record' && !share) {
      const deny = pickOption(options, false);
      return { outcome: deny ? { outcome: 'selected', optionId: deny.optionId } : { outcome: 'cancelled' } };
    }
    const extMcp = rawBt ? mcpByName.get(rawBt.name) : null;
    if (extMcp) {
      if (effectiveMode === 'auto' || extMcp.readOnly) {
        const allow = pickOption(options, true);
        return { outcome: allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' } };
      }
      const id = `agy-allow-${++permSeq}`;
      return new Promise(resolve => {
        pendingPerms.set(id, { options, resolve });
        emit({
          type: 'permission.asked',
          id,
          wants: `use ${extMcp.toolName} on ${extMcp.serverName}`,
          why: `It acts outside blank through ${extMcp.serverName}.`,
          detail: detailOf({ name: extMcp.fullName, args: rawBt.args, title: tc?.title }),
        });
      });
    }
    const bt = blankToolOf(tc, kernel, share);
    if (bt) {
      const check = needsApproval(`mcp__blank__${bt.name}`, bt.args ?? {});
      const autoAllow = effectiveMode === 'auto'
        || (!check.dangerous && (effectiveMode === 'guarded' || SAFE_BLANK_TOOLS.has(bt.name)));
      if (autoAllow) {
        const allow = pickOption(options, true);
        return { outcome: { outcome: 'selected', optionId: allow.optionId } };
      }
      const id = `agy-allow-${++permSeq}`;
      return new Promise(resolve => {
        pendingPerms.set(id, { options, resolve });
        emit({
          type: 'permission.asked',
          id,
          wants: `use ${bt.name.replaceAll('_', ' ')}`,
          why: check.reason ?? null,
          detail: detailOf({ name: bt.name, args: bt.args, title: tc?.title }),
        });
      });
    }
    const name = String(tc?.name || 'tool');
    const input = tc?.args ?? tc?.rawInput ?? {};
    const kind = typeof tc?.kind === 'string' ? tc.kind : '';
    const check = needsApproval(name, input);
    const externalMcp = name === 'call_mcp_tool' && (input.ServerName ?? input.server_name) !== 'blank';
    const browserTool = /browser/i.test(name);
    const unknownKind = !kind || !GUARDED_KINDS.has(kind);
    const indirect = externalMcp ? 'It uses a tool outside blank.'
      : browserTool ? 'It works in your browser.'
      : unknownKind ? 'This tool action has an unknown kind.' : null;
    const autoAllow = effectiveMode === 'auto'
      || (effectiveMode === 'guarded' && !check.dangerous && !indirect)
      || (effectiveMode === 'ask' && !check.dangerous && !indirect && READ_KINDS.has(kind));
    if (autoAllow) {
      const allow = pickOption(options, true);
      return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    }
    const id = `agy-allow-${++permSeq}`;
    return new Promise(resolve => {
      pendingPerms.set(id, { options, resolve });
      emit({
        type: 'permission.asked',
        id,
        wants: wantsOf(tc),
        why: check.reason ?? indirect ?? null,
        detail: detailOf(tc),
      });
    });
  }

  function handleNotification(msg) {
    if (msg.method !== 'session/update') return;
    const { sessionId: sid, update: u } = msg.params ?? {};
    if (!u) return;
    if (sid && sessionId && sid !== sessionId) return;
    if (replaying || !run) return;
    const turn = run;
    const kind = u.sessionUpdate;
    if (kind === 'agent_thought_chunk') {
      turn.thought += u.content?.text ?? '';
    } else if (kind === 'agent_message_chunk') {
      if (turn.thought) { emit({ type: 'thinking', text: turn.thought }); turn.thought = ''; }
      const chunk = u.content?.text ?? '';
      if (chunk) {
        turn.text += chunk;
        turn.preview += chunk.length;
        emit({ type: 'message.delta', text: chunk });
      }
    } else if (kind === 'tool_call') {
      if (turn.thought) { emit({ type: 'thinking', text: turn.thought }); turn.thought = ''; }
      if (turn.text) {
        clearPreview(turn);
        emit({ type: 'message', role: 'assistant', text: turn.text, model: activeKey(), interim: true });
        turn.text = '';
      }
      const bt = blankToolOf(u, kernel, shareEnabled());
      const name = bt ? `mcp__blank__${bt.name}` : String(u.name || 'tool');
      const id = u.toolCallId ?? name;
      const title = u.title || name;
      if (!turn.toolsStarted.has(id)) {
        turn.toolsStarted.add(id);
        turn.toolNames.set(id, name);
        recordToolStart(`acp:${id}`, name, title);
        emit({ type: 'tool.started', id, name, title });
      }
    } else if (kind === 'tool_call_update') {
      const bt = blankToolOf(u, kernel, shareEnabled());
      const id = u.toolCallId ?? (bt ? `mcp__blank__${bt.name}` : String(u.name || 'tool'));
      const name = turn.toolNames.get(id) ?? (bt ? `mcp__blank__${bt.name}` : String(u.name || 'tool'));
      const title = u.title || name;
      if (!turn.toolsStarted.has(id) && (u.name || bt)) {
        turn.toolsStarted.add(id);
        turn.toolNames.set(id, name);
        recordToolStart(`acp:${id}`, name, title);
        emit({ type: 'tool.started', id, name, title });
      }
      if (['completed', 'failed', 'error', 'cancelled'].includes(u.status) && !turn.toolsEnded.has(id)) {
        turn.toolsEnded.add(id);
        const ok = u.status === 'completed';
        recordToolEnd(`acp:${id}`, name, ok);
        emit({ type: 'tool.ended', id, status: ok ? 'ok' : 'error' });
      }
    } else if (kind === 'usage_update') {
      if (Number.isFinite(u.used) && Number.isFinite(u.size) && u.size > 0) {
        turn.lastContext = { used: u.used, size: u.size };
      }
      if (u._meta?.antigravity?.turnUsage) turn.lastTurnUsage = u._meta.antigravity.turnUsage;
    }
  }

  function onProcessExit(proc, why) {
    if (acp !== proc) return;
    acp = null;
    cancelPendingPerms();
    if (!closed && onAgy && !run?.cancelled) {
      emit({ type: 'notice', level: 'warn', text: `${why} It will start again on the next message.` });
    }
  }

  async function applyModel(proc, sid, targetId, opts) {
    if (!proc || !sid || !targetId) return;
    try {
      await proc.ask('session/set_model', { sessionId: sid, modelId: targetId }, 15_000);
      return;
    } catch (e) {
      const modelOpt = opts.find(c => c.id === 'model');
      if (!modelOpt) throw e;
      const base = modelOpt.options?.find(o => targetId === o.value || targetId.startsWith(o.value + '-'));
      if (!base) throw e;
      await proc.ask('session/set_config_option', { sessionId: sid, configId: 'model', value: base.value }, 15_000);
      const level = targetId.slice(base.value.length + 1);
      const thoughtOpt = opts.find(c => c.id === 'thought_level');
      if (level && thoughtOpt?.options?.some(o => o.value === level)) {
        await proc.ask('session/set_config_option', { sessionId: sid, configId: 'thought_level', value: level }, 15_000).catch(() => {});
      }
    }
  }

  async function closeAgy({ keepState = true } = {}) {
    cancelPendingPerms();
    const proc = acp;
    acp = null;
    sessionId = null;
    resumedPriorSid = null;
    await proc?.kill();
    const srv = mcp;
    mcp = null;
    await srv?.close();
    if (!keepState) saveState();
  }

  async function openAgy({ targetModelId = null, resumeOnly = false, freshSession = false } = {}) {
    if (!resumeOnly && !freshSession && acp && !acp.isDead() && sessionId) {
      if (targetModelId && targetModelId !== activeModelId) {
        if (availableList.length && !availableList.some(m => m.modelId === targetModelId)) {
          throw new Error(`Unknown model: ${PREFIX + targetModelId}`);
        }
        await applyModel(acp, sessionId, targetModelId, configOptions);
        activeModelId = targetModelId;
        saveState();
      }
      return { resumed: false };
    }
    if (opening) return opening;
    if (closed) throw new Error('This conversation is closed.');

    opening = (async () => {
      const bin = findAgy(command);
      if (!bin) throw new Error(`Antigravity (agy) is not installed. Get it from ${ANTIGRAVITY_URL}.`);
      let createdMcp = false;
      if (!mcp && (kernel?.tools().length || mcpDefs.length)) {
        mcp = await startMcpSocket({
          kernel,
          isShareEnabled: shareEnabled,
          getMcpTools: () => mcpDefs,
          onToolStart: (name) => recordToolStart(`mcp:${++mcpToolSeq}`, `mcp__blank__${name}`, name),
          onToolEnd: (mark, name, ok) => recordToolEnd(mark, `mcp__blank__${name}`, ok),
        });
        createdMcp = true;
      }
      let proc = null;
      try {
        proc = spawnAcp({
          bin, args, cwd,
          onNotification: handleNotification,
          onRequest: msg => msg.method === 'session/request_permission'
            ? handlePermission(msg)
            : Promise.reject(Object.assign(new Error('Method not found'), { code: -32601 })),
          onExit: why => onProcessExit(proc, why),
        });

        const init = await proc.ask('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'blank', version: '0' },
        }, 20_000);
        const nextCaps = init?.agentCapabilities ?? {};
        const supportsAppend = Boolean(nextCaps._meta?.antigravity?.systemPrompt?.append);
        const instructions = givenPrompt ?? 'Use the available tools for cards and opens. Only a window report can confirm what is visible.';
        const meta = supportsAppend ? { antigravity: { systemPrompt: { append: instructions } } } : undefined;
        const mcpServers = mcp ? [mcp.mcpServerConfig] : [];

        const saved = loadState();
        const priorSid = freshSession ? null : (sessionId ?? saved.sessionId ?? null);
        let res = null;
        let nextSid = null;
        let wasResumed = false;
        if (priorSid) {
          const canResume = Boolean(nextCaps.sessionCapabilities?.resume || nextCaps.session_capabilities?.resume);
          const canLoad = Boolean(nextCaps.loadSession || nextCaps.load_session || nextCaps.sessionCapabilities?.load || nextCaps.session_capabilities?.load);
          if (canResume) {
            try {
              res = await proc.ask('session/resume', { sessionId: priorSid, cwd, mcpServers, ...(meta && { _meta: meta }) }, 20_000);
              nextSid = res?.sessionId ?? priorSid;
              wasResumed = true;
            } catch {}
          }
          if (!wasResumed && canLoad) {
            replaying = true;
            try {
              res = await proc.ask('session/load', { sessionId: priorSid, cwd, mcpServers, ...(meta && { _meta: meta }) }, 20_000);
              nextSid = res?.sessionId ?? priorSid;
              wasResumed = true;
            } catch {} finally { replaying = false; }
          }
          if (resumeOnly && !wasResumed) {
            throw new Error('Previous Antigravity session could not be resumed.');
          }
        } else if (resumeOnly) {
          throw new Error('No previous Antigravity session to resume.');
        }

        if (!wasResumed) {
          res = await proc.ask('session/new', { cwd, mcpServers, ...(meta && { _meta: meta }) }, 20_000);
          nextSid = res.sessionId;
        }

        const returnedModels = googleModels(res?.models?.availableModels);
        const nextList = returnedModels.length ? returnedModels : availableList;
        const nextConfig = Array.isArray(res?.configOptions) ? res.configOptions : [];
        const current = res?.models?.currentModelId ?? null;
        const want = targetModelId ?? activeModelId;
        if (want && nextList.length && !nextList.some(m => m.modelId === want)) {
          throw new Error(`Unknown model: ${PREFIX + want}`);
        }
        const chosen = want ?? (nextList.some(m => m.modelId === current) ? current : nextList[0]?.modelId ?? current);
        if (!chosen) throw new Error('Antigravity returned no Gemini models.');
        if (chosen !== current) {
          await applyModel(proc, nextSid, chosen, nextConfig);
        }

        // Only commit state after Antigravity is fully proven ready.
        acp = proc;
        sessionId = nextSid;
        resumedPriorSid = wasResumed ? priorSid : null;
        capabilities = nextCaps;
        configOptions = nextConfig;
        availableList = nextList;
        activeModelId = chosen;
        if (!wasResumed) {
          needsInstructions = !supportsAppend;
          needsAccount = true;
          accountDelivered = false;
        }
        saveState();
        emit({
          type: 'engine.started',
          model: activeKey(),
          cwd,
          models: modelPairs(),
          defaultEffort: currentEffort || 'high',
          efforts: ['low', 'medium', 'high', 'xhigh'],
          ...(wasResumed ? { resumed: true } : {}),
        });
        return { resumed: wasResumed };
      } catch (e) {
        await proc?.kill();
        if (createdMcp && !onAgy) {
          const srv = mcp;
          mcp = null;
          await srv?.close();
        }
        throw e;
      }
    })();

    try { return await opening; } finally { opening = null; }
  }

  async function getUsage({ force = false } = {}) {
    const t = now();
    if (!force && usageCache && t - usageCache.at < USAGE_CACHE_MS) {
      const expiredEmpty = usageCache.windows.some(w => w.used >= 0.999 && w.resets && w.resets <= t);
      if (!expiredEmpty) return usageCache.windows;
    }
    const res = await readAntigravityUsage({ command: usageCommand ?? command, args: usageArgs ?? args });
    if (res.ok) usageCache = { at: now(), windows: res.windows };
    return res.windows;
  }

  function isLimitError(err, stopReason) {
    if (stopReason && /quota|limit|rate/i.test(stopReason)) return true;
    if (err?.code === 429) return true;
    const hay = `${err?.message ?? ''} ${err?.data ? JSON.stringify(err.data) : ''}`;
    return ACP_LIMIT.test(hay);
  }

  async function emitLimit(err, { resets: givenResets = null, windows: givenWindows = null } = {}) {
    let resets = givenResets ?? parseResets(err);
    const windows = givenWindows ?? (resets ? [] : await getUsage({ force: true }).catch(() => []));
    if (!resets && windows.length) {
      const empty = windows.filter(w => w.used >= 0.999 && w.resets > now());
      if (empty.length) resets = Math.max(...empty.map(w => w.resets));
    }
    const back = resets && resets > now() ? resets : null;
    const text = `${modelDisplayName()} cannot answer right now${back ? `, back ${clock(back, now())}` : ''}. Your messages are kept${back ? ` and will be answered ${clock(back, now())}` : ', but it is not known when it is back; say anything to try again'}.`;
    const piLook = await pi.look().catch(() => ({ models: [] }));
    const choices = (piLook.models ?? [])
      .filter(c => c.id !== activeKey() && !c.no)
      .map(c => ({ id: c.id, name: c.service ? `${c.name} on ${c.service}` : c.name }));
    emit({ type: 'notice', level: 'warn', text });
    if (windows.length) emit({ type: 'usage', provider: 'google', limits: windows });
    emit({ type: 'usage', provider: 'google', quota: String(err?.message ?? 'usage limit') });
    emit({ type: 'usage', limit: true, resets: back });
    emit({ type: 'turn.ended', reason: 'limit', error: String(err?.message ?? 'usage limit'), ...(back ? { resets: back } : {}), text, choices });
  }

  async function checkQuotaBeforeTurn() {
    const windows = await getUsage();
    const t = now();
    const empty = windows.filter(w => w.used >= 0.999 && (!w.resets || w.resets > t));
    if (!empty.length) return { ok: true, windows };
    const resets = empty.some(w => w.resets) ? Math.max(...empty.map(w => w.resets || 0)) : null;
    return { ok: false, resets: resets || null, windows };
  }

  function buildPromptBlocks(blocks, opts) {
    const out = [];
    let sentAccount = false;
    if (needsInstructions && givenPrompt) {
      out.push({ type: 'text', text: `[System instructions]\n${givenPrompt}` });
    }
    if (needsAccount && shareEnabled()) {
      const summary = account?.(opts?.id);
      if (summary) out.push({ type: 'text', text: summary });
      sentAccount = true;
    }
    for (const b of opts?.before ?? []) {
      if (doneEntry(b.id)) continue;
      out.push(...toAcpBlocks(b.blocks));
    }
    out.push(...toAcpBlocks(blocks));
    const notice = kernel?.helperNotice?.();
    if (notice?.text) out.push({ type: 'text', text: String(notice.text) });
    return { content: out, notice, sentAccount };
  }

  async function runAcpPrompt(turn, at, content, opts, { isResume = false, notice = null, sentAccount = false } = {}) {
    try {
      const res = await acp.ask('session/prompt', { sessionId, prompt: content });
      if (run !== turn) return false;
      if (turn.thought) { emit({ type: 'thinking', text: turn.thought }); turn.thought = ''; }
      if (turn.cancelled || res?.stopReason === 'cancelled') {
        clearPreview(turn);
        if (journal) { journal.ended = 'interrupted'; saveState(); }
        run = null;
        emit({ type: 'turn.ended', reason: 'interrupted' });
        return true;
      }
      if (res?.stopReason === 'error' || isLimitError(null, res?.stopReason)) {
        throw new Error(res?.errorMessage || `Antigravity stopped (${res.stopReason})`);
      }
      notice?.heard?.();
      if (!isResume) {
        if (sentAccount) {
          needsAccount = false;
          accountDelivered = true;
        }
        needsInstructions = false;
      }
      const u = res?.usage ?? turn.lastTurnUsage;
      if (u) {
        const tokens = {
          in: Math.max(0, Number(u.inputTokens) || 0),
          cache: Math.max(0, (Number(u.cachedReadTokens) || 0) + (Number(u.cachedWriteTokens) || 0)),
          out: Math.max(0, Number(u.outputTokens) || 0),
        };
        if (tokens.in || tokens.cache || tokens.out) {
          emit({ type: 'usage', provider: 'google', model: activeModelId, tokens });
        }
      }
      if (turn.lastContext) emit({ type: 'usage', context: turn.lastContext });
      if (turn.text) emit({ type: 'message', role: 'assistant', text: turn.text, model: activeKey() });
      for (const b of opts?.before ?? []) markDone(b.id, '');
      markDone(opts?.id ?? journal?.id, turn.text);
      if (journal) { journal.ended = 'done'; journal.text = turn.text; saveState(); }
      run = null;
      emit({ type: 'turn.ended', reason: 'done' });
      return true;
    } catch (err) {
      if (run !== turn) return false;
      clearPreview(turn);
      cancelPendingPerms();
      run = null;
      if (turn.cancelled || at !== epoch) {
        if (journal) { journal.ended = 'interrupted'; saveState(); }
        emit({ type: 'turn.ended', reason: 'interrupted' });
        return true;
      }
      if (isLimitError(err)) {
        if (journal) { journal.ended = 'limit'; saveState(); }
        await emitLimit(err);
        return true;
      }
      if (journal) { journal.ended = 'error'; saveState(); }
      emit({ type: 'turn.ended', reason: 'error', error: String(err?.message || err) });
      return true;
    } finally {
      if (run === turn) run = null;
    }
  }

  async function executeTurn(blocks, opts, at) {
    if (closed || at !== epoch || !onAgy) return false;
    const already = doneEntry(opts?.id);
    if (already) {
      if (already.text) emit({ type: 'message', role: 'assistant', text: already.text, model: activeKey() });
      emit({ type: 'turn.ended', reason: 'done' });
      return true;
    }
    const turn = run = {
      text: '', thought: '', preview: 0, cancelled: false,
      toolsStarted: new Set(), toolsEnded: new Set(), toolNames: new Map(),
      lastContext: null, lastTurnUsage: null,
    };
    try {
      const quota = await checkQuotaBeforeTurn();
      if (run !== turn || at !== epoch || closed) return false;
      if (!quota.ok) {
        run = null;
        await emitLimit(new Error('Gemini usage window is empty'), { resets: quota.resets, windows: quota.windows });
        return true;
      }
      await openAgy();
      if (run !== turn || at !== epoch || closed) return false;
      journal = { id: opts?.id ?? null, begun: now(), tools: [], ended: null, text: '' };
      saveState();
      const { content, notice, sentAccount } = buildPromptBlocks(blocks, opts);
      return await runAcpPrompt(turn, at, content, opts, { notice, sentAccount });
    } catch (err) {
      if (run !== turn) return false;
      clearPreview(turn);
      cancelPendingPerms();
      run = null;
      if (turn.cancelled || at !== epoch) {
        emit({ type: 'turn.ended', reason: 'interrupted' });
        return true;
      }
      if (isLimitError(err)) {
        await emitLimit(err);
        return true;
      }
      emit({ type: 'turn.ended', reason: 'error', error: String(err?.message || err) });
      return true;
    } finally {
      if (run === turn) run = null;
    }
  }

  return {
    busy: () => onAgy ? agyBusy() : pi.busy(),
    model: () => onAgy ? activeKey() : pi.model(),
    models: () => pi.models(),
    async look() {
      const piLook = await pi.look().catch(() => ({ model: null, models: [] }));
      if (!enabled && !onAgy) return piLook;
      let status, agyModels;
      if (availableList.length) {
        status = 'ready';
        agyModels = toModelRows(availableList, activeModelId);
      } else {
        const probed = await probeAntigravity({ command, args, cwd });
        status = probed.status;
        agyModels = probed.models;
      }
      const seen = new Set(piLook.models.map(m => m.id));
      return {
        model: onAgy ? activeKey() : piLook.model,
        models: [...piLook.models, ...agyModels.filter(m => !seen.has(m.id))],
        antigravity: { status, share: shareEnabled() },
      };
    },
    async left() {
      const piLeft = await pi.left().catch(() => []);
      if (!enabled && !onAgy) return piLeft;
      const windows = await getUsage().catch(() => []);
      if (!windows.length || piLeft.some(p => p.provider === 'google')) return piLeft;
      return [...piLeft, { provider: 'google', windows }];
    },
    ready: () => onAgy ? enqueue(() => openAgy()) : pi.ready(),
    carryOn(id) {
      if (!onAgy) return pi.carryOn(id);
      return enqueue(async () => {
        if (closed || run) return false;
        const saved = loadState();
        const j = saved.journal;
        const already = doneEntry(id);
        if (already) {
          setImmediate(() => {
            if (closed) return;
            if (already.text) emit({ type: 'message', role: 'assistant', text: already.text, model: activeKey() });
            emit({ type: 'turn.ended', reason: 'done' });
          });
          return true;
        }
        if (!j || !j.begun || (id && j.id !== id)) return false;
        if (j.ended === 'done') {
          setImmediate(() => {
            if (closed) return;
            if (j.text) emit({ type: 'message', role: 'assistant', text: j.text, model: activeKey() });
            emit({ type: 'turn.ended', reason: 'done' });
          });
          return true;
        }
        if (j.ended === 'interrupted') {
          setImmediate(() => {
            if (closed) return;
            emit({ type: 'turn.ended', reason: 'interrupted' });
          });
          return true;
        }
        if ((j.ended === 'error' || j.ended === 'limit') && !(j.tools?.length)) return false;

        // Cut off mid-turn: reuse already-resumed session from ready(), or try to resume now; never repeat blindly.
        let canContinue = false;
        if (acp && !acp.isDead() && sessionId) {
          canContinue = Boolean(initPriorSid && resumedPriorSid === initPriorSid);
        } else {
          try {
            await openAgy({ resumeOnly: true });
            canContinue = true;
          } catch {
            canContinue = false;
          }
        }
        if (!canContinue) {
          journal = { ...j, ended: 'interrupted' };
          saveState();
          setImmediate(() => {
            if (closed) return;
            emit({ type: 'notice', level: 'warn', text: 'A restart interrupted the previous turn and the Antigravity session could not be resumed. Nothing was repeated automatically; check what was already done and say what you want next.' });
            emit({ type: 'turn.ended', reason: 'interrupted' });
          });
          return true;
        }

        const at = epoch;
        const turn = run = {
          text: '', thought: '', preview: 0, cancelled: false,
          toolsStarted: new Set(), toolsEnded: new Set(), toolNames: new Map(),
          lastContext: null, lastTurnUsage: null,
        };
        journal = { ...j, ended: null };
        saveState();
        const contText = formatContinuation(journal);
        setImmediate(async () => {
          if (run !== turn || at !== epoch || closed) return;
          const quota = await checkQuotaBeforeTurn();
          if (run !== turn || at !== epoch || closed) return;
          if (!quota.ok) {
            journal.ended = 'limit';
            saveState();
            run = null;
            await emitLimit(new Error('Gemini usage window is empty'), { resets: quota.resets, windows: quota.windows });
            return;
          }
          emit({ type: 'notice', level: 'info', text: 'Resuming the Antigravity turn that was cut off. Steps already done are not repeated.' });
          const notice = kernel?.helperNotice?.();
          const content = [{ type: 'text', text: contText }, ...(notice?.text ? [{ type: 'text', text: String(notice.text) }] : [])];
          await runAcpPrompt(turn, at, content, { id: journal.id }, { isResume: true, notice });
        });
        return true;
      });
    },
    help: (id, brief, choice) => pi.help(id, brief, choice),
    stop: id => pi.stop(id),
    prompt(blocks, opts = {}) {
      if (!onAgy) return pi.prompt(blocks, opts);
      if (closed || opts?.join || agyBusy()) return Promise.resolve(false);
      const at = epoch;
      return enqueue(() => executeTurn(blocks, opts, at));
    },
    async interrupt() {
      if (!onAgy) return pi.interrupt();
      if (!agyBusy()) return;
      epoch++;
      cancelPendingPerms();
      const turn = run;
      if (!turn) return;
      turn.cancelled = true;
      if (acp && !acp.isDead() && sessionId) {
        acp.notify('session/cancel', { sessionId });
        const deadline = Date.now() + 5000;
        while (run === turn && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
        if (run === turn) {
          const stuck = acp;
          acp = null;
          await stuck?.kill();
          if (run === turn) {
            clearPreview(turn);
            if (journal) { journal.ended = 'interrupted'; saveState(); }
            run = null;
            emit({ type: 'turn.ended', reason: 'interrupted' });
          }
        }
      } else {
        clearPreview(turn);
        if (journal) { journal.ended = 'interrupted'; saveState(); }
        run = null;
        emit({ type: 'turn.ended', reason: 'interrupted' });
      }
    },
    letGo() {
      if (!onAgy) return pi.letGo();
    },
    async respond(id, yes) {
      const p = pendingPerms.get(id);
      if (p) {
        pendingPerms.delete(id);
        const opt = pickOption(p.options, yes);
        p.resolve(opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } });
        return true;
      }
      return pi.respond(id, yes);
    },
    set(patch) {
      // Consent to share earlier conversation can be granted or taken back at any time.
      if ('share' in patch && typeof patch.share === 'boolean') {
        const nextShare = writeShareSetting(root, patch.share);
        if (!nextShare) needsAccount = false;
        else if (!accountDelivered) needsAccount = true;
        const onlyShare = Object.keys(patch).every(k => k === 'share');
        if (onlyShare) {
          if (acp && !agyBusy()) {
            return enqueue(async () => {
              if (acp && !agyBusy()) await closeAgy({ keepState: true });
              return {};
            });
          }
          return Promise.resolve({});
        }
      }
      const keys = ['model', 'effort', 'mode'].filter(k => k in patch);
      if (onAgy ? agyBusy() : pi.busy()) return Object.fromEntries(keys.map(k => [k, 'Wait for the turn to finish']));
      return enqueue(async () => {
        const rejected = {};
        if ('model' in patch && patch.model) {
          const wantAgy = isAntigravityModel(patch.model);
          if (!onAgy && !wantAgy) {
            return pi.set(patch);
          }
          if (wantAgy) {
            // Prove agy is ready BEFORE leaving Pi; if not, stay on Pi and say why.
            const targetId = stripPrefix(patch.model);
            try {
              await openAgy({ targetModelId: targetId, freshSession: !onAgy });
              onAgy = true;
              emit({ type: 'model.selected', model: activeKey(), effort: currentEffort });
            } catch (e) {
              rejected.model = e.message;
            }
          } else {
            // Switching from Antigravity back to Pi: prove Pi is ready before closing agy.
            try {
              await pi.ready();
              const piPatch = { model: patch.model, ...(patch.mode ? { mode: patch.mode } : { mode: currentMode }), ...('effort' in patch ? { effort: patch.effort } : {}) };
              const piRej = await pi.set(piPatch);
              if (piRej?.model) {
                rejected.model = piRej.model;
              } else {
                onAgy = false;
                await closeAgy({ keepState: true });
                return piRej ?? {};
              }
            } catch (e) {
              rejected.model = e.message;
            }
          }
        } else if (!onAgy) {
          if (patch.mode) currentMode = patch.mode;
          if ('effort' in patch) currentEffort = patch.effort;
          return pi.set(patch);
        }
        if ('effort' in patch) {
          currentEffort = patch.effort;
          const thoughtOpt = configOptions.find(c => c.id === 'thought_level');
          if (onAgy && acp && sessionId && patch.effort && thoughtOpt?.options?.some(o => o.value === patch.effort)) {
            await acp.ask('session/set_config_option', { sessionId, configId: 'thought_level', value: patch.effort }, 10_000).catch(e => { rejected.effort = e.message; });
          }
        }
        if (patch.mode) {
          currentMode = patch.mode;
          await pi.set({ mode: patch.mode }).catch(() => {});
        }
        return rejected;
      });
    },
    setMcpTools(defs = []) {
      mcpDefs = Array.isArray(defs) ? defs : [];
      mcpByName = new Map(mcpDefs.map(d => [d.fullName, d]));
      pi.setMcpTools?.(mcpDefs);
      if (acp && !agyBusy()) {
        enqueue(async () => {
          if (acp && !agyBusy()) await closeAgy({ keepState: true });
        }).catch(() => {});
      }
    },
    async close() {
      closed = true;
      epoch++;
      cancelPendingPerms();
      if (run && acp && !acp.isDead() && sessionId) {
        run.cancelled = true;
        acp.notify('session/cancel', { sessionId });
      }
      run = null;
      await closeAgy({ keepState: true });
      await pi.close();
    },
  };
}

// Stdio MCP bridge launched by `agy acp`: forwards JSON-RPC lines over the engine's 0600 Unix socket with the per-run token.
function runMcpBridge() {
  const sockPath = process.env.BLANK_MCP_SOCK;
  const token = process.env.BLANK_MCP_TOKEN;
  if (!sockPath || !token) process.exit(1);
  const conn = createConnection(sockPath);
  conn.setEncoding('utf8');
  let sockBuf = '';
  conn.on('data', chunk => {
    sockBuf += chunk;
    for (let nl; (nl = sockBuf.indexOf('\n')) !== -1;) {
      const line = sockBuf.slice(0, nl);
      sockBuf = sockBuf.slice(nl + 1);
      if (line.trim()) process.stdout.write(line + '\n');
    }
  });
  conn.on('error', () => process.exit(1));
  conn.on('close', () => process.exit(0));

  const rl = createInterface({ input: process.stdin });
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (!conn.destroyed && conn.writable) conn.write(JSON.stringify({ token, msg }) + '\n');
  });
  rl.on('close', () => conn.end());
}

if (process.argv.includes('--mcp-bridge') && process.argv[1] && process.argv[1].endsWith('antigravity.mjs')) {
  runMcpBridge();
}
