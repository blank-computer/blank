// Pi (earendil-works/pi) through its native RPC mode (`pi --mode rpc`):
// strict LF-framed JSONL over stdin/stdout (never Node readline, since U+2028/U+2029
// are valid inside JSON strings per Pi's docs/rpc.md). blank never reads Pi's credentials.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root as defaultRoot, validId } from '../home.mjs';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_PATH = join(HERE, 'pi-blank-ext.mjs');

export const id = 'pi';
export const install = 'npm install -g @earendil-works/pi-coding-agent';

const defaultAgent = process.env.BLANK_PI_AGENT_DIR || join(homedir(), '.pi', 'agent');
const agentArgs = dir => ['--agent-dir', resolve(dir)];
function piEnv(agentDir, extra = {}) {
  const env = { ...process.env, PI_CODING_AGENT_DIR: resolve(agentDir) };
  for (const k of ['PI_CODING_AGENT_SESSION_DIR', 'BLANK_HUB_URL', 'BLANK_HUB_SECRET', 'BLANK_SECRET',
    'BLANK_THREAD', 'BLANK_FRESH', 'BLANK_PI_MCPS', 'BLANK_PI_MODE']) delete env[k];
  return { ...env, ...extra };
}

function pluginArgs(root) {
  const dir = join(root, 'plugins');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap(name => {
    if (name === 'state') return []; // Superseded by the built-in workbench, never double-mount.
    const ext = join(dir, name, 'pi-ext.mjs');
    return existsSync(ext) && !existsSync(join(dir, name, 'disabled')) ? ['--extension', ext] : [];
  });
}

export async function detect({ agentDir = defaultAgent } = {}) {
  let version = null;
  try {
    version = /\d+\.\d+\.\d+/.exec(execFileSync('pi', [...agentArgs(agentDir), '--version'], { env: piEnv(agentDir), encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null;
  } catch {}
  return { installed: Boolean(version), version, can: { steer: true, images: true, subagents: false, limits: false } };
}

const cli = (args, dir) => new Promise(done => execFile('pi', [...agentArgs(dir), ...args],
  { timeout: 15_000, env: piEnv(dir) }, (e, out) => done(e ? '' : out)));

// `pi --list-models` prints configured models without calling any provider API or reading credentials here.
export const providers = [
  ['openai-codex', 'ChatGPT / Codex'],
  ['openai', 'ChatGPT / OpenAI'],
  ['google-ai-ultra', 'Google AI Ultra'],
  ['xai', 'SuperGrok / X Premium'],
  ['meta', 'Meta Muse'],
  ['kimi-coding', 'Kimi Code'],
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
  const plan = provs.length ? (provs.length <= 3 ? provs.join(', ') : `${provs.length} providers`) : null;
  return { signedIn: list.length > 0, plan };
}

export async function account({ agentDir = defaultAgent, run = () => cli(['--list-models'], agentDir) } = {}) {
  try { return signedIn(await run()); } catch { return { signedIn: false, plan: null }; }
}

const stripAnsi = s => String(s ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

// Sign in through Pi's own `pi auth login <provider> --no-browser` in a PTY (never reads or stores credentials here).
export function signIn({ provider = 'openai-codex', agentDir = defaultAgent, start } = {}) {
  const prov = String(provider || 'openai-codex').trim();
  if (!providers.some(([id]) => id === prov)) return Promise.reject(new Error(`Unknown Pi provider: ${prov}`));
  const cmd = ['pi', ...agentArgs(agentDir), 'auth', 'login', prov, '--no-browser'];
  const quote = word => "'" + word.replaceAll("'", "'\\''") + "'";
  const [bin, args] = process.platform === 'darwin'
    ? ['python3', ['-c', 'import os,pty,select,sys\npid,fd=pty.fork()\nif pid==0: os.execvp(sys.argv[1],sys.argv[1:])\nopen_in=True\nwhile True:\n r,_,_=select.select([fd]+([0] if open_in else []),[],[])\n if fd in r:\n  try: d=os.read(fd,4096)\n  except OSError: break\n  if not d: break\n  os.write(1,d)\n if 0 in r:\n  d=os.read(0,4096)\n  if not d: open_in=False\n  else: os.write(fd,d)\n_,st=os.waitpid(pid,0)\nsys.exit(os.waitstatus_to_exitcode(st))', ...cmd]]
    : ['script', ['-qefc', cmd.map(quote).join(' '), '/dev/null']];
  const child = (start ?? spawn)(bin, args, { env: piEnv(agentDir), stdio: ['pipe', 'pipe', 'pipe'] });
  const close = () => { try { child.kill(); } catch {} };
  let said = '', settled = false;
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
    child.stdin.on?.('error', fail);
    exited.then(code => { if (!settled) fail(new Error(stripAnsi(said).trim().split('\n').filter(Boolean).at(-1) || `Pi sign-in stopped (${code}).`)); });
    const onData = chunk => {
      said += chunk;
      const clean = stripAnsi(said);
      const dev = /Open\s+(https:\/\/\S+)\s+and enter code:\s*([A-Z0-9-]{4,})/i.exec(clean);
      if (dev) return succeed({ url: dev[1], code: dev[2], done, close });
      const urlOnly = /Open this URL to sign in:\s*(https:\/\/\S+)/i.exec(clean);
      if (urlOnly && /paste the final (?:redirect )?URL|(?:Continue with .+?|Complete (?:sign-in|login)) in your browser/i.test(clean)) {
        return succeed({ url: urlOnly[1], paste: true, send, done, close });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
  });
}

export async function signOut({ agentDir = defaultAgent, run = () => cli(['--list-models'], agentDir), logout = p => cli(['auth', 'logout', p], agentDir) } = {}) {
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
      if (text && !['error', 'aborted'].includes(m.stopReason)) {
        const model = m.provider && m.model ? `${m.provider}/${m.model}` : null;
        out.push({ type: 'message', role: 'assistant', text, ...(model ? { model } : {}) });
      }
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
    case 'extension_error':
      return rec.error ? [{ type: 'notice', level: 'warn', text: `Pi extension error: ${rec.error}` }] : [];
    case 'agent_settled': {
      if (rec.aborted || ctx.lastStopReason === 'aborted') return [{ type: 'turn.ended', reason: 'interrupted' }];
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
export function rpcServer({ cwd, args = [], env = {}, agentDir = defaultAgent, onMessage, onExit }) {
  if (!args.includes('--agent-dir')) args = [...agentArgs(agentDir), ...args];
  const child = spawn('pi', ['--mode', 'rpc', ...args], {
    cwd,
    env: piEnv(agentDir, env),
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

  child.stderr.resume();
  const stopped = err => {
    if (closed) return;
    closed = true;
    failAll(err);
    child.kill();
    onExit?.(err);
  };
  child.on('error', stopped);
  child.stdin.on('error', stopped);
  child.on('close', () => stopped(new Error('Pi stopped')));

  // One write in flight. Its callback releases the next frame after the pipe accepts it.
  let writes = Promise.resolve();
  const send = obj => {
    if (closed || !child.stdin.writable) return false;
    const line = JSON.stringify(obj) + '\n';
    writes = writes.then(() => closed || new Promise((ok, no) =>
      child.stdin.write(line, e => e ? no(e) : ok()))).catch(stopped);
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

export async function models({ server: makeServer = rpcServer, agentDir = defaultAgent, root = defaultRoot } = {}) {
  const s = makeServer({ cwd: homedir(), agentDir, args: [...agentArgs(agentDir), '--no-session', ...pluginArgs(root)], onMessage() {}, onExit() {} });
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

function checkKernel(agentDir, cwd, names) {
  for (const path of [join(agentDir, 'mcp.json'), join(cwd, '.pi', 'mcp.json')]) {
    if (!existsSync(path)) continue;
    let config;
    try { config = JSON.parse(readFileSync(path, 'utf8')); }
    catch { throw new Error(`Cannot verify Pi server names in ${path}`); }
    if (Object.hasOwn(config?.mcpServers ?? {}, 'blank')) {
      throw new Error(`Pi server name collision: blank in ${path}`);
    }
  }
  const normalized = names.map(n => n.replace(/[^a-zA-Z0-9_]/g, '_'));
  if (new Set(normalized).size !== names.length) throw new Error('Pi kernel tool name collision');
  return normalized;
}

export function open({ thread, resume, freshAt, reconstruct, cwd, model, effort, mode = 'auto', mcp,
  kernelTools = () => [], emit, loaded = () => {}, server: makeServer = rpcServer,
  root = defaultRoot, agentDir = defaultAgent }) {
  if (!validId(thread)) throw new Error('Invalid Pi thread id');
  const dir = resolve(root, 'pi-sessions', thread);
  let file = resume, current = null, run = null, catalog = [];
  let serial = Promise.resolve(), pending = 0, generation = 0, closed = false;
  const waiting = new Set();
  let startup;
  const busy = () => !!run || pending > 0;
  const enqueue = fn => {
    const task = serial.then(fn);
    serial = task.catch(() => {});
    return task;
  };

  function disconnect() {
    const old = current;
    current = null;
    startup?.resolve();
    old?.close();
    for (const id of waiting) emit({ type: 'answered', id, answer: null, cancelled: true });
    waiting.clear();
  }

  function clearPreview() {
    if (run?.preview) emit({ type: 'message.delta', text: null });
    if (run) run.preview = false;
  }

  function finish(end) {
    clearPreview();
    if (run?.handoff) {
      // Pi recorded setModel, but the destination never answered. Reopen the
      // same history on the previous model next time. Never replay the prompt.
      model = run.handoff.previous;
      disconnect();
      emit({ type: 'model.selected', model, effort });
      emit({ type: 'notice', level: 'warn', text: `Handoff to ${run.handoff.target} did not complete. Next message uses ${model}.` });
    }
    run = null;
    emit({ type: 'turn.ended', ...end });
  }

  function fail(error) {
    generation++;
    pending = 0;
    disconnect();
    finish({ reason: 'error', error: error.message || 'Pi stopped. Check for completed actions before retrying.' });
  }

  function absorb(rec) {
    if (rec.type === 'extension_ui_request') {
      const { id, method } = rec;
      if (method === 'confirm') {
        waiting.add(id);
        const title = [rec.title, rec.message].filter(Boolean).join(' — ') || 'Allow action?';
        emit({ type: 'permission.asked', id, title, options: ['Allow', 'Deny'] });
      } else if (id && !['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text'].includes(method)) {
        current.send({ type: 'extension_ui_response', id, cancelled: true });
      }
      return;
    }
    if (!run && rec.type === 'agent_start') run = {};
    if (!run) return;
    if (rec.type === 'agent_start') {
      clearPreview();
      run.started = true;
      run.lastStopReason = run.lastError = run.answer = null;
    }
    if (rec.type === 'auto_retry_start' || (rec.type === 'message_start' && rec.message?.role === 'assistant')) {
      clearPreview();
      run.answer = null;
    }
    if (rec.type === 'tool_execution_end' && rec.toolName === 'switch_model' && !rec.isError) {
      const details = rec.result?.details;
      if (details?.target && details.previous) run.handoff = details;
    }
    if (rec.type === 'message_end' && rec.message?.role === 'assistant') {
      run.answer = null;
      if (['error', 'aborted'].includes(rec.message.stopReason)) clearPreview();
      else if (run.handoff) {
        // Persist the selected model, not the physical route of a virtual model.
        model = run.handoff.target;
        effort = run.handoff.effort;
        run.handoff = null;
        emit({ type: 'model.selected', model, effort });
      }
    }
    const events = piEvents(rec, run);
    if (rec.type === 'agent_settled') {
      const end = events.pop();
      if (end.reason === 'done' && run.answer) { run.preview = false; emit(run.answer); }
      for (const event of events) emit(event);
      const child = current;
      child.request('get_session_stats').then(({ contextUsage: usage }) => {
        if (current === child && Number.isFinite(usage?.tokens) && usage.contextWindow > 0) {
          emit({ type: 'usage', context: { used: usage.tokens, size: usage.contextWindow } });
        }
      }).catch(() => {});
      finish(end);
      return;
    }
    // Only a successful, settled attempt may become the answer in ground truth.
    for (const event of events) {
      if (event.type === 'message.delta') run.preview = true;
      if (event.type !== 'message') emit(event);
      else if (run.lastStopReason === 'toolUse') {
        run.preview = false;
        emit({ ...event, interim: true });
      } else run.answer = event;
    }
  }

  async function applyModel(child, target) {
    const { provider, modelId } = splitModel(target);
    const match = provider ? { provider, id: modelId } : catalog.find(m => m.id === modelId || m.name === target);
    if (!match?.provider || !match.id) throw new Error(`Unknown Pi model: ${target}`);
    return modelKey(await child.request('set_model', { provider: match.provider, modelId: match.id }));
  }

  async function applyEffort(child, level) {
    await child.request('set_thinking_level', { level });
    const actual = (await child.request('get_state')).thinkingLevel;
    if (actual !== level) throw new Error(`Pi selected ${actual} instead of ${level}`);
  }

  async function connect() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const names = mcp ? kernelTools() : [];
    const expected = mcp ? checkKernel(agentDir, cwd, names) : [];
    const append = [openingPrompt(), personInstructions([
      ...globalInstructions({ alreadyRead: [join(agentDir, 'AGENTS.md')] }),
      ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md']),
    ])].filter(Boolean).join('\n\n');
    // Pi stores sessions as <timestamp>_<id>.jsonl. Our ids contain no underscores.
    const identity = file ? file.slice(file.lastIndexOf('_') + 1, -'.jsonl'.length) : `${thread}-${randomUUID()}`;
    const args = [...agentArgs(agentDir), '--session-dir', dir, ...(file ? ['--session', file] : ['--session-id', identity]),
      '--tools', '+codemode', '--extension', EXT_PATH, ...pluginArgs(root), '--append-system-prompt', append];
    const kernel = startup = Promise.withResolvers();
    const child = current = makeServer({
      cwd, args, agentDir,
      env: { BLANK_THREAD: thread, ...(freshAt ? { BLANK_FRESH: String(freshAt) } : {}),
        BLANK_PI_MCPS: JSON.stringify(toHarnessMcps('pi', mcp)), BLANK_PI_MODE: mode },
      onMessage(rec) {
        if (current !== child) return;
        if (rec.type === 'extension_ui_request' && rec.statusKey === 'blank.kernel') kernel.resolve(rec.statusText);
        else absorb(rec);
      },
      onExit() {
        if (current !== child) return;
        if (busy()) fail(new Error('Pi stopped. Check for completed actions before retrying. No prompt was replayed.'));
        else disconnect();
      },
    });
    const timer = setTimeout(() => {
      if (current === child) fail(new Error('Pi startup timed out waiting for the session or kernel tools'));
    }, 15_000);
    try {
      const [state, avail, report] = await Promise.all([
        child.request('get_state'), child.request('get_available_models'), mcp ? kernel.promise : null,
      ]);
      if (child !== current) return;
      if (!state.sessionFile || dirname(state.sessionFile) !== dir ||
          state.sessionId !== identity || (file && state.sessionFile !== file)) throw new Error('Pi opened the wrong session');
      if (mcp) {
        const actual = JSON.parse(report);
        if (!actual.length || actual.length !== expected.length || !expected.every(n => actual.includes(n))) {
          throw new Error('Pi did not register the expected blank kernel tools');
        }
        loaded(names);
      }
      catalog = avail.models ?? [];
      let active = modelKey(state.model);
      let level = state.thinkingLevel;
      if (model && model !== active) {
        active = await applyModel(child, model);
        level = (await child.request('get_state')).thinkingLevel;
      }
      if (effort && effort !== level) await applyEffort(child, effort);
      const { levels } = await child.request('get_available_thinking_levels');
      if (child !== current) return;
      const resumed = !!file;
      file = state.sessionFile;
      emit({ type: 'thread.started', harness: id, model: active, cwd, session: file,
        models: catalog.map(m => [modelKey(m), m.name && m.name !== m.id ? `${m.name} (${m.provider})` : modelKey(m)]),
        defaultEffort: effort || level, efforts: levels, ...(resumed ? { resumed } : {}) });
    } finally { clearTimeout(timer); startup = null; }
  }

  return {
    busy,
    prompt(blocks) {
      if (closed) return Promise.resolve();
      const queued = busy(), epoch = generation;
      // Capture history before thread.mjs logs this request, never as a second prompt.
      const lost = !queued && !current && file && (dirname(file) !== dir || !existsSync(file));
      const history = lost ? reconstruct?.() : null;
      pending++;
      const task = enqueue(async () => {
        if (closed || epoch !== generation) return;
        const steering = !!run;
        if (!run) run = {};
        pending--;
        const turn = run;
        try {
          if (lost) {
            file = null;
            emit({ type: 'notice', level: 'warn', text: `Pi session lost. ${history ? 'Reconstructing context from the thread log.' : 'Starting with empty context.'} No prior request was replayed.` });
          }
          if (!current) await connect();
          if (turn !== run || epoch !== generation) return;
          const message = [history, ...blocks.filter(b => b.type !== 'image').map(b => b.text)].filter(Boolean).join('\n\n').trim();
          const images = blocks.filter(b => b.type === 'image').map(({ data, mimeType }) => ({ type: 'image', data, mimeType }));
          const result = await current.request(steering ? 'steer' : 'prompt', { message, ...(images.length ? { images } : {}) });
          if (run === turn && !steering) {
            if (result?.disposition === 'handled' && !turn.started) finish({ reason: 'done' });
            else turn.started = true;
          }
        } catch (e) {
          if (epoch !== generation) return;
          if (steering) emit({ type: 'notice', level: 'warn', text: `Pi rejected the steering message: ${e.message}` });
          else if (run === turn) fail(e);
        }
      });
      return Object.assign(task, { queued, steering: queued });
    },
    async interrupt() {
      if (!busy()) return;
      generation++;
      pending = 0;
      if (!current || !run?.started) {
        disconnect();
        finish({ reason: 'interrupted' });
        return;
      }
      const child = current, interrupted = run;
      await child.request('clear_queue').catch(() => {});
      if (run === interrupted) await child.request('abort').catch(e => { if (run === interrupted) fail(e); });
    },
    respond(id, answer) {
      if (!waiting.delete(id)) return;
      current?.send({ type: 'extension_ui_response', id, confirmed: answer === 'Allow' });
      emit({ type: 'answered', id, answer });
    },
    set(patch) {
      const keys = ['model', 'effort', 'mode'].filter(k => k in patch);
      if (busy()) return Object.fromEntries(keys.map(k => [k, 'Wait for Pi to finish']));
      return enqueue(async () => {
        const rejected = {};
        if ('model' in patch) {
          const prev = model;
          try {
            if (current && patch.model) {
              try { await applyModel(current, patch.model); }
              catch {
                disconnect();
                model = patch.model;
                await connect();
              }
            }
            model = patch.model;
          } catch (e) {
            model = prev;
            if (current) disconnect();
            rejected.model = e.message;
          }
        }
        if ('effort' in patch) {
          try {
            if (current && patch.effort) await applyEffort(current, patch.effort);
            effort = patch.effort;
          } catch (e) { rejected.effort = e.message; }
        }
        if (patch.mode && patch.mode !== mode) { mode = patch.mode; disconnect(); }
        return rejected;
      });
    },
    close() {
      closed = true;
      generation++;
      pending = 0;
      run = null;
      disconnect();
    },
  };
}
