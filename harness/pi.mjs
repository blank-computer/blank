// Pi Durable owns all live Pi conversations. The CLI is used for provider sign-in only.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createEngine } from '../engine/durable.mjs';
import { root as defaultRoot, validId } from '../home.mjs';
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

export async function models({ agentDir = defaultAgent } = {}) {
  const { openModels, available } = await import('../engine/models.mjs');
  return available(await openModels({ agentDir }));
}

// One worker process and store per Pi thread. Keep the native adapters independent;
// a restart of the UI server does not interrupt a run. A fresh session gets a new
// Durable conversation in the same store, not a new runtime.
export function open({ thread, root = defaultRoot, kernel, agentDir = defaultAgent, ...options }) {
  if (!validId(thread)) throw new Error('Invalid Pi thread');
  const engine = createEngine({ root, agentDir, kernel, store: thread,
    onWarn: text => options.emit({ type: 'notice', level: 'warn', text }) });
  const session = engine.session({ thread, ...options });
  return { ...session, close: () => engine.close() };
}
