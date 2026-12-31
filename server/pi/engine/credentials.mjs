// Pi is the only owner of its sign-ins. blank never opens, locks or writes ~/.pi/agent/auth.json: it asks the
// Pi CLI, which refreshes OAuth tokens itself with its own approved clients (Google AI Ultra included):
//   pi --list-models                                         which providers are configured at all
//   pi auth check --provider <id> --json --credentials       ready or not, OAuth or API key (and the key)
//   pi auth print-bearer-token --provider <id> --min-expiry  a bearer token Pi guarantees for at least that long
// Answers are kept in memory only, and only for a few minutes: a token is asked for again well before the validity
// Pi promised runs out, so pi-ai (which wants five minutes) never has cause to refresh anything itself.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const MIN_EXPIRY_MIN = 15;         // what Pi is asked to guarantee
const KEEP_MS = 5 * 60_000;        // how long an answer is reused; it then still has ten of the fifteen minutes
const PROVIDERS_MS = 5 * 60_000;   // how long "which providers are configured" is reused

export function piCredentials(agentDir, { command = 'pi', now = Date.now, run, fallbackDir } = {}) {
  const dir = resolve(agentDir);
  const fallback = fallbackDir && resolve(fallbackDir) !== dir ? resolve(fallbackDir) : null;
  const customRun = Boolean(run);
  const runAt = (targetDir, args) => {
    if (customRun) return run(args, targetDir);
    // The folder is always named: this process's own PI_CODING_AGENT_DIR may point somewhere else.
    const env = { ...process.env, PI_CODING_AGENT_DIR: targetDir };
    return new Promise(done => execFile(command, ['--agent-dir', targetDir, ...args], { env, timeout: 60_000, maxBuffer: 4 << 20 },
      (error, stdout, stderr) => done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })));
  };
  const hasFallback = () => Boolean(fallback) && (customRun || existsSync(fallback));

  const kept = new Map(); // provider id -> { at, credential } (credential undefined: Pi has none)
  const asking = new Map();
  const configured = new Map(); // targetDir -> { at, ids }

  async function providers(targetDir = dir) {
    const cached = configured.get(targetDir);
    if (cached && now() - cached.at < PROVIDERS_MS) return cached.ids;
    const { stdout } = await runAt(targetDir, ['--list-models']);
    const ids = new Set();
    for (const raw of stdout.split('\n')) {
      const cols = raw.trim().split(/\s+/);
      if (cols.length >= 2 && !/^warning:/i.test(cols[0]) && !/^provider$/i.test(cols[0]) && !/^-+$/.test(cols[0])) ids.add(cols[0]);
    }
    configured.set(targetDir, { at: now(), ids });
    return ids;
  }

  async function ask(targetDir, id, minutes) {
    const check = await runAt(targetDir, ['auth', 'check', '--provider', id, '--json', '--credentials']);
    let said;
    try { said = JSON.parse(check.stdout); } catch { said = null; }
    if (said?.status !== 'ready') return undefined;
    if (said.authType !== 'oauth') return { type: 'api_key', key: said.credentials };
    const token = await runAt(targetDir, ['auth', 'print-bearer-token', '--provider', id, '--min-expiry', `${minutes}m`]);
    const access = token.stdout.trim();
    if (token.code !== 0 || !access) throw new Error(`Pi could not give a ${id} token: ${token.stderr.trim().split('\n').at(-1) || 'no token'}. Sign in again from blank's settings.`);
    // `refresh` is a marker, never a token: only Pi refreshes. `expires` is the least Pi promised.
    return { type: 'oauth', access, refresh: 'held-by-pi', expires: now() + minutes * 60_000 };
  }

  function read(id, { fresh = false, minutes = MIN_EXPIRY_MIN } = {}) {
    const have = kept.get(id);
    if (!fresh && have && now() - have.at < KEEP_MS) return Promise.resolve(have.credential && { ...have.credential });
    if (!fresh && asking.has(id)) return asking.get(id);
    const task = (async () => {
      let credential = (await providers(dir)).has(id) ? await ask(dir, id, minutes) : undefined;
      if (!credential && hasFallback()) {
        credential = (await providers(fallback)).has(id) ? await ask(fallback, id, minutes) : undefined;
      }
      kept.set(id, { at: now(), credential });
      return credential && { ...credential };
    })().finally(() => { if (asking.get(id) === task) asking.delete(id); });
    asking.set(id, task);
    return task;
  }

  return {
    read: id => read(id),
    async list() {
      const ids = new Set(await providers(dir));
      if (hasFallback()) for (const id of await providers(fallback)) ids.add(id);
      const out = [];
      for (const id of ids) { const c = await read(id).catch(() => undefined); if (c) out.push({ providerId: id, type: c.type }); }
      return out;
    },
    // pi-ai comes here to refresh or to save a login. Neither is done here: its function is never run, and it gets
    // whatever Pi holds now, asked for anew.
    modify: (id, _fn) => read(id, { fresh: true }),
    async delete() { throw new Error('Sign out through Pi (`pi auth logout <provider>`); blank does this from its settings.'); },
    // For a check by hand: make Pi guarantee a longer validity than usual, which makes it refresh now.
    renew: (id, minutes) => read(id, { fresh: true, minutes }),
    forget() { kept.clear(); configured.clear(); },
  };
}
