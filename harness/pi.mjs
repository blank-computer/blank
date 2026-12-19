// Pi (earendil-works/pi) through its native RPC mode (`pi --mode rpc`):
// strict LF-framed JSONL over stdin/stdout (never Node readline, since U+2028/U+2029
// are valid inside JSON strings per Pi's docs/rpc.md). blank never reads Pi's credentials.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root as defaultRoot } from '../home.mjs';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_PATH = join(HERE, 'pi-blank-ext.mjs');

export const id = 'pi';
export const install = 'npm install -g @earendil-works/pi-coding-agent';

export async function detect() {
  let version = null;
  try {
    version = /\d+\.\d+\.\d+/.exec(execFileSync('pi', ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null;
  } catch {}
  return { installed: Boolean(version), version, can: { steer: true, images: true, subagents: false, limits: false } };
}

const cli = args => new Promise(done => execFile('pi', args, { timeout: 15_000 }, (e, out, err) => done(`${out ?? ''}${err ?? ''}`)));

// `pi --list-models` prints configured models without calling any provider API or reading credentials here.
export const providers = [
  ['openai-codex', 'ChatGPT / Codex'],
  ['openai', 'OpenAI'],
  ['github-copilot', 'GitHub Copilot'],
  ['xai', 'xAI / Grok'],
  ['kimi-coding', 'Kimi Code'],
  ['meta', 'Meta'],
];

export function parseModels(out) {
  const text = String(out ?? '');
  if (!text.trim() || /no models available/i.test(text)) return [];
  const rows = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || /^warning:/i.test(line) || /^provider\s+model/i.test(line) || /^-+$/.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length >= 2) {
      const id = `${cols[0]}/${cols[1]}`;
      if (!rows.some(([v]) => v === id)) rows.push([id, id]);
    }
  }
  return rows;
}

export function signedIn(out) {
  const list = parseModels(out);
  const provs = [...new Set(list.map(([k]) => k.split('/')[0]).filter(Boolean))];
  const plan = provs.length === 1 ? provs[0] : provs.length > 1 ? `${provs.length} providers` : null;
  return { signedIn: list.length > 0, plan };
}

export async function account({ run = () => cli(['--list-models']) } = {}) {
  try { return signedIn(await run()); } catch { return { signedIn: false, plan: null }; }
}

const stripAnsi = s => String(s ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

// Sign in through Pi's own `pi auth login <provider> --no-browser` in a PTY (never reads or stores credentials here).
export function signIn({ provider = 'openai-codex', start } = {}) {
  const prov = String(provider || 'openai-codex').trim();
  if (!/^[a-z0-9-]+$/i.test(prov)) return Promise.reject(new Error(`Unknown Pi provider: ${prov}`));
  const spawnLogin = start ?? (() => {
    const args = process.platform === 'darwin'
      ? ['-q', '/dev/null', 'pi', 'auth', 'login', prov, '--no-browser']
      : ['-qefc', `pi auth login ${prov} --no-browser`, '/dev/null'];
    return spawn('script', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  });
  const child = spawnLogin();
  const close = () => { try { child.kill(); } catch {} };
  let said = '', settled = false, answeredGhe = false;
  let resolveDone, rejectDone;
  const done = new Promise((ok, no) => { resolveDone = ok; rejectDone = no; });
  done.catch(() => {});
  const exited = new Promise(ok => child.on('exit', code => ok(code)));
  exited.then(code => {
    if (code === 0) resolveDone();
    else rejectDone(new Error(stripAnsi(said).trim().split('\n').filter(Boolean).at(-1) || 'Pi sign-in did not complete.'));
  });
  const send = async code => {
    child.stdin.write(`${String(code ?? '').trim()}\n`);
    if (await exited !== 0) throw new Error(stripAnsi(said).trim().split('\n').filter(Boolean).at(-1) || 'Pi did not accept that response.');
  };
  return new Promise((ok, no) => {
    const fail = e => { if (!settled) { settled = true; close(); no(e); } };
    const timer = setTimeout(() => fail(new Error('Pi did not show a sign-in link in time.')), 15_000);
    timer.unref?.();
    const succeed = flow => { if (!settled) { settled = true; clearTimeout(timer); ok(flow); } };
    child.on('error', fail);
    exited.then(code => { if (!settled) fail(new Error(stripAnsi(said).trim().split('\n').filter(Boolean).at(-1) || `Pi sign-in stopped (${code}).`)); });
    const onData = chunk => {
      said += chunk;
      const clean = stripAnsi(said);
      if (!answeredGhe && /GitHub Enterprise URL\/domain/i.test(clean)) {
        answeredGhe = true;
        try { child.stdin.write('\n'); } catch {}
        return;
      }
      const dev = /Open\s+(https:\/\/\S+)\s+and enter code:\s*([A-Z0-9-]{4,})/i.exec(clean);
      if (dev) return succeed({ url: dev[1], code: dev[2], done, close });
      const urlOnly = /Open this URL to sign in:\s*(https:\/\/\S+)/i.exec(clean);
      if (urlOnly && /paste the final redirect URL|Complete (?:sign-in|login) in your browser/i.test(clean)) {
        return succeed({ url: urlOnly[1], paste: true, send, done, close });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
  });
}

export async function signOut({ run = () => cli(['--list-models']), logout = p => cli(['auth', 'logout', p]) } = {}) {
  const list = parseModels(await run().catch(() => ''));
  const provs = [...new Set(list.map(([k]) => k.split('/')[0]).filter(Boolean))];
  for (const p of provs) await logout(p).catch(() => {});
}

const textOf = content => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
};

const thinkingOf = content => {
  if (!Array.isArray(content)) return '';
  return content.filter(b => b?.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('\n\n');
};

const toolTitle = (name, args) => {
  if (!args || typeof args !== 'object') return name;
  if (typeof args.command === 'string' && args.command.trim()) return args.command.trim();
  if (typeof args.path === 'string' && args.path.trim()) return `${name} ${args.path.trim()}`;
  if (typeof args.pattern === 'string' && args.pattern.trim()) return `${name} ${args.pattern.trim()}`;
  return name;
};

const modelKey = m => {
  if (!m || typeof m !== 'object') return null;
  if (m.provider && m.id) return `${m.provider}/${m.id}`;
  return m.id ?? null;
};

const splitModel = value => {
  const s = String(value ?? '').trim();
  const i = s.indexOf('/');
  return i > 0 ? { provider: s.slice(0, i), modelId: s.slice(i + 1) } : { provider: null, modelId: s };
};

// Translate one Pi RPC session event into blank log events.
export function piEvents(rec, ctx = {}) {
  switch (rec?.type) {
    case 'message_update': {
      const ev = rec.assistantMessageEvent;
      if (ev?.type === 'text_delta' && ev.delta) return [{ type: 'message.delta', text: ev.delta }];
      return [];
    }
    case 'message_end': {
      const m = rec.message;
      if (!m || m.role !== 'assistant') return [];
      ctx.lastStopReason = m.stopReason ?? null;
      ctx.lastError = m.errorMessage ?? null;
      const out = [];
      const thinking = thinkingOf(m.content);
      if (thinking) out.push({ type: 'thinking', text: thinking });
      const text = textOf(m.content);
      if (text) out.push({ type: 'message', role: 'assistant', text });
      const u = m.usage;
      if (u && (u.input || u.output || u.cacheRead || u.cacheWrite)) {
        const tokens = {
          in: Math.max(0, Number(u.input) || 0),
          cache: Math.max(0, (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0)),
          out: Math.max(0, Number(u.output) || 0),
        };
        if (tokens.in || tokens.cache || tokens.out) out.push({ type: 'usage', tokens });
      }
      return out;
    }
    case 'tool_execution_start': {
      const name = String(rec.toolName || 'tool');
      return [{ type: 'tool.started', id: rec.toolCallId ?? name, name, title: toolTitle(name, rec.args) }];
    }
    case 'tool_execution_end':
      return [{ type: 'tool.ended', id: rec.toolCallId ?? rec.toolName ?? 'tool', status: rec.isError ? 'error' : 'ok' }];
    case 'compaction_end':
      return !rec.aborted && rec.result ? [{ type: 'compaction' }] : [];
    case 'auto_retry_start':
      return [{ type: 'notice', level: 'warn', text: `retrying (${rec.attempt}/${rec.maxAttempts}): ${rec.errorMessage ?? ''}`.trim() }];
    case 'extension_error':
      return rec.error ? [{ type: 'notice', level: 'warn', text: `Pi extension error: ${rec.error}` }] : [];
    case 'agent_settled': {
      if (rec.aborted) return [{ type: 'turn.ended', reason: 'interrupted' }];
      if (ctx.lastStopReason === 'error') {
        const err = ctx.lastError || 'Pi could not finish this turn';
        const isLimit = /rate.?limit|usage.?limit|quota|429|overloaded/i.test(err);
        return isLimit
          ? [{ type: 'usage', limit: true, resets: null }, { type: 'turn.ended', reason: 'limit' }]
          : [{ type: 'turn.ended', reason: 'error', error: err }];
      }
      return [{ type: 'turn.ended', reason: 'done' }];
    }
    default:
      return [];
  }
}

// Strict LF-only JSONL RPC transport to `pi --mode rpc`.
export function rpcServer({ cwd, args = [], env = {}, onMessage, onExit }) {
  const child = spawn('pi', ['--mode', 'rpc', ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let nextId = 1, closed = false, buf = '';
  const pending = new Map();

  const failAll = err => {
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      let line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === 'response' && rec.id && pending.has(rec.id)) {
        const p = pending.get(rec.id);
        pending.delete(rec.id);
        if (rec.success) p.resolve(rec.data);
        else p.reject(new Error(rec.error || `Pi ${rec.command || 'command'} failed`));
        continue;
      }
      onMessage?.(rec);
    }
  });

  child.on('error', err => {
    if (closed) return;
    closed = true;
    failAll(err);
    onExit?.(err);
  });
  child.on('exit', () => {
    if (closed) return;
    closed = true;
    failAll(new Error('Pi stopped'));
    onExit?.();
  });

  const send = obj => {
    if (closed || !child.stdin.writable) return false;
    child.stdin.write(`${JSON.stringify(obj)}\n`);
    return true;
  };

  const request = (type, payload = {}) => new Promise((resolve, reject) => {
    if (closed) return reject(new Error('Pi is closed'));
    const id = `req-${nextId++}`;
    pending.set(id, { resolve, reject });
    if (!send({ id, type, ...payload })) {
      pending.delete(id);
      reject(new Error('Pi stdin is not writable'));
    }
  });

  const close = () => {
    if (closed) return;
    closed = true;
    failAll(new Error('Pi closed'));
    try { child.stdin.end(); } catch {}
    const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, 2000);
    t.unref?.();
  };

  return { request, send, close };
}

export async function models({ server: makeServer = rpcServer } = {}) {
  const s = makeServer({ cwd: homedir(), args: ['--no-session'], onMessage() {}, onExit() {} });
  const t = setTimeout(() => s.close(), 8000);
  t.unref?.();
  try {
    const r = await s.request('get_available_models');
    return (r?.models ?? []).map(m => [modelKey(m), m.name && m.name !== m.id ? `${m.name} (${m.provider})` : modelKey(m)]).filter(([k]) => k);
  } catch {
    return [];
  } finally {
    clearTimeout(t);
    s.close();
  }
}

export function open({ resume, cwd, model, effort, mode = 'auto', mcp, mcps, hubUrl, secret, emit, loaded = () => {}, server: makeServer = rpcServer }) {
  const ctx = {};
  let server = null, opened = null, running = false, sessionFile = resume ?? null, catalog = [];
  let wantModel = model ?? null, wantEffort = effort ?? null;
  const waiting = new Map();

  function buildPromptAppend() {
    return [openingPrompt(), personInstructions([
      ...globalInstructions({ alreadyRead: [join(homedir(), '.pi', 'agent', 'AGENTS.md')] }),
      ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md']),
    ])].filter(Boolean).join('\n\n');
  }

  function connect() {
    if (server) return server;
    const piMcps = toHarnessMcps('pi', mcp, mcps, { hubUrl, secret });
    const sessionDir = join(defaultRoot, 'pi-sessions');
    try { mkdirSync(sessionDir, { recursive: true, mode: 0o700 }); } catch {}
    const args = ['--extension', EXT_PATH, '--append-system-prompt', buildPromptAppend()];
    if (sessionFile) args.push('--session', sessionFile);
    else args.push('--session-dir', sessionDir);

    const current = server = makeServer({
      cwd,
      args,
      env: { BLANK_PI_MCPS: JSON.stringify(piMcps), BLANK_PI_MODE: mode },
      onMessage: rec => { if (server === current) absorb(rec); },
      onExit: () => {
        if (server !== current) return;
        server = null; opened = null;
        for (const [qid] of waiting) { waiting.delete(qid); emit({ type: 'answered', id: qid, answer: null, cancelled: true }); }
        if (running) { running = false; emit({ type: 'turn.ended', reason: 'error', error: 'Pi stopped' }); }
      },
    });
    return current;
  }

  function absorb(rec) {
    if (rec?.type === 'extension_ui_request') {
      if (rec.method === 'confirm') {
        const qid = rec.id;
        const title = [rec.title, rec.message].filter(Boolean).join(' — ') || 'Allow action?';
        waiting.set(qid, ans => {
          server?.send({ type: 'extension_ui_response', id: qid, confirmed: Boolean(ans && ans !== 'Deny') });
        });
        emit({ type: 'permission.asked', id: qid, title, options: ['Allow', 'Deny'] });
      } else if (rec.id && !['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text'].includes(rec.method)) {
        server?.send({ type: 'extension_ui_response', id: rec.id, cancelled: true });
      }
      return;
    }
    if (rec?.type === 'agent_start') {
      running = true;
      ctx.lastStopReason = null;
      ctx.lastError = null;
      return;
    }
    const events = piEvents(rec, ctx);
    if (rec?.type === 'agent_settled') running = false;
    for (const e of events) emit(e);
  }

  async function applyModel(current, target) {
    if (!target) return null;
    const { provider, modelId } = splitModel(target);
    const match = provider
      ? { provider, id: modelId }
      : catalog.find(m => m.id === modelId || modelKey(m) === target || m.name === target);
    if (!match?.provider || !match?.id) throw new Error(`Unknown Pi model: ${target}`);
    const r = await current.request('set_model', { provider: match.provider, modelId: match.id });
    return modelKey(r) ?? `${match.provider}/${match.id}`;
  }

  function ensureOpen() {
    return opened ??= (async () => {
      const current = connect();
      const [state, avail, levels] = await Promise.all([
        current.request('get_state'),
        current.request('get_available_models').catch(() => ({ models: [] })),
        current.request('get_available_thinking_levels').catch(() => ({ levels: null })),
      ]);
      catalog = Array.isArray(avail?.models) ? avail.models : [];
      sessionFile = state?.sessionFile || state?.sessionId || sessionFile;
      let activeModel = modelKey(state?.model);
      if (wantModel && wantModel !== activeModel) {
        activeModel = await applyModel(current, wantModel).catch(e => {
          emit({ type: 'notice', level: 'warn', text: `Pi did not take model ${wantModel}: ${e.message}` });
          return activeModel;
        });
      }
      if (wantEffort && wantEffort !== state?.thinkingLevel) {
        await current.request('set_thinking_level', { level: wantEffort }).catch(e => {
          emit({ type: 'notice', level: 'warn', text: `Pi did not take effort ${wantEffort}: ${e.message}` });
        });
      }
      const choices = catalog.map(m => [modelKey(m), m.name && m.name !== m.id ? `${m.name} (${m.provider})` : modelKey(m)]).filter(([k]) => k);
      const efforts = Array.isArray(levels?.levels) && levels.levels.length ? levels.levels : null;
      if (mcp) loaded(['show', 'ask', 'notify', 'browser', 'title', 'memory_search', 'mcp_call', 'thread_list', 'thread_read', 'thread_message']);
      emit({
        type: 'thread.started',
        harness: id,
        model: activeModel,
        cwd,
        session: sessionFile,
        ...(choices.length ? { models: choices } : {}),
        ...(state?.thinkingLevel ? { defaultEffort: state.thinkingLevel } : {}),
        ...(efforts ? { efforts } : {}),
        ...(resume ? { resumed: true } : {}),
      });
      return current;
    })().catch(e => { opened = null; throw e; });
  }

  return {
    busy: () => running,
    async prompt(blocks) {
      const current = await ensureOpen();
      const text = blocks.filter(b => b.type !== 'image').map(b => String(b.text ?? '')).join('\n\n').trim();
      const images = blocks.filter(b => b.type === 'image').map(b => ({ type: 'image', data: b.data, mimeType: b.mimeType }));
      const payload = { message: text, ...(images.length ? { images } : {}) };
      if (running) {
        await current.request('steer', payload);
        return;
      }
      running = true;
      ctx.lastStopReason = null;
      ctx.lastError = null;
      try {
        const r = await current.request('prompt', payload);
        if (r?.disposition === 'handled') {
          running = false;
          emit({ type: 'turn.ended', reason: 'done' });
        }
      } catch (e) {
        running = false;
        emit({ type: 'turn.ended', reason: 'error', error: e.message || 'Pi rejected prompt' });
      }
    },
    async interrupt() {
      if (!server) return;
      try { await server.request('clear_queue'); } catch {}
      try { await server.request('abort'); } catch {}
    },
    respond(qid, answer) {
      const fn = waiting.get(qid);
      if (!fn) return;
      waiting.delete(qid);
      fn(answer);
      emit({ type: 'answered', id: qid, answer });
    },
    async set(patch) {
      const rejected = {};
      if ('model' in patch) {
        wantModel = patch.model || null;
        if (server && wantModel) {
          try { await applyModel(server, wantModel); } catch (e) { rejected.model = e.message; }
        }
      }
      if ('effort' in patch) {
        wantEffort = patch.effort || null;
        if (server && wantEffort) {
          try { await server.request('set_thinking_level', { level: wantEffort }); } catch (e) { rejected.effort = e.message; }
        }
      }
      if ('mode' in patch && patch.mode && patch.mode !== mode) {
        mode = patch.mode;
        // Mode is read by the extension at launch; restart cleanly if idle.
        if (server && !running) { server.close(); server = null; opened = null; }
      }
      return rejected;
    },
    close() {
      if (!server) return;
      const s = server;
      server = null; opened = null; running = false;
      s.close();
    },
  };
}
