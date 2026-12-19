// Google Antigravity through its own CLI's ACP server, `agy acp`, unmodified. Google's terms allow exactly this
// (a third-party UI over the Agent Client Protocol); blank never touches its sign-in or its tokens.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { acpServer, mcpServers, openAcp } from './acp.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const id = 'antigravity';

export async function detect() {
  let version = null;
  try { version = /\d+\.\d+\.\d+/.exec(execFileSync('agy', ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null; } catch {}
  return { installed: Boolean(version), version, can: { steer: true, images: true, subagents: true, limits: true } };
}

// Signing in (Settings): Antigravity's own sign-in, started and shown; blank never reads a credential.
export const install = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
const cli = args => new Promise(done => execFile('agy', args, { timeout: 30_000 }, (e, out, err) => done(`${out ?? ''}${err ?? ''}`)));
const planOf = a => [a?.tier, a?.plan, a?.subscription, a?.userTier].find(v => typeof v === 'string' && v) ?? a?.tier?.name ?? null;
// `agy usage --json` answers with the account's quota when signed in, and asks to sign in when not.
export function signedIn(out) {
  let a;
  try { a = JSON.parse(out); } catch { return { signedIn: /sign in|log ?in|authenticat/i.test(out) ? false : null, plan: null }; }
  return { signedIn: true, plan: planOf(a) };
}
let cachedPlan = null, cachedModels = null;
// One throwaway ACP session tells both the plan and the models this account can use.
async function fetchMeta(server = acpServer('Antigravity', 'agy', ['acp', '--disable-telemetry'])) {
  let s, timer;
  try {
    s = server({ onMessage: () => {}, onExit: () => {} });
    return await Promise.race([
      (async () => {
        await s.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
        const r = await s.request('session/new', { cwd: '/tmp', mcpServers: [] });
        const opt = (r?.configOptions ?? []).find(o => o.id === 'model' || o.category === 'model');
        const models = opt?.options?.length ? opt.options.map(v => [v.value, v.name ?? v.value])
          : (r?.models?.availableModels ?? []).map(m => [m.modelId ?? m.id, m.name ?? m.modelId ?? m.id]).filter(m => m[0]);
        if (models.length) cachedModels = models;
        return r?._meta?.antigravity?.tier?.name ?? null;
      })(),
      new Promise(r => { timer = setTimeout(() => r(null), 6000); timer.unref?.(); }),
    ]);
  } catch { return null; }
  finally { clearTimeout(timer); s?.close(); }
}
const fetchPlan = fetchMeta;
export async function models({ server } = {}) {
  if (!cachedModels) { const plan = await fetchMeta(server); if (plan) cachedPlan ||= plan; }
  return cachedModels ?? [];
}
export async function account({ server } = {}) {
  const res = signedIn(await cli(['usage', '--json']));
  if (!res.signedIn) { cachedPlan = null; return res; }
  if (!res.plan) res.plan = cachedPlan ||= await fetchPlan(server);
  return res;
}

// What `agy usage --json` reports: per-group 5-hour and weekly buckets, each with remaining_fraction and reset_time.
const windowLabel = (w, name) => w === '5h' ? '5 hours' : w === 'weekly' ? 'Week' : String(w || name || 'Limit');
export function antigravityUsage(raw, fallbackPlan = null) {
  try {
    const a = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const groups = Array.isArray(a?.command?.data?.groups) ? a.command.data.groups : [];
    const limits = [];
    for (const g of groups) {
      const scope = groups.length > 1 && typeof g?.name === 'string' ? g.name.replace(/\s+models$/i, '').trim() : '';
      const buckets = (Array.isArray(g?.buckets) ? g.buckets : [])
        .filter(b => typeof b?.remaining_fraction === 'number' && Number.isFinite(b.remaining_fraction))
        .sort((x, y) => (x.window === '5h' ? 0 : 1) - (y.window === '5h' ? 0 : 1));
      for (const b of buckets) {
        const base = windowLabel(b.window, b.name);
        const used = Math.round(Math.min(1, Math.max(0, 1 - b.remaining_fraction)) * 1e4) / 1e4;
        const resets = typeof b.reset_time === 'string' && b.reset_time ? (Date.parse(b.reset_time) || null) : null;
        limits.push({ name: scope ? `${base} (${scope})` : base, used, resets });
      }
    }
    return { limits, plan: planOf(a) ?? fallbackPlan ?? null };
  } catch { return { limits: [], plan: fallbackPlan ?? null }; }
}
export async function usage({ run = () => cli(['usage', '--json']), server } = {}) {
  try {
    const { limits, plan } = antigravityUsage(await run(), cachedPlan);
    return { windows: limits, plan: plan ?? (limits.length ? (cachedPlan ||= await fetchPlan(server)) : null) };
  } catch { return { windows: [], plan: null }; }
}
// Out: its ACP server's own logout.
export async function signOut({ server = acpServer('Antigravity', 'agy', ['acp']) } = {}) {
  cachedPlan = null;
  const s = server({ onMessage: () => {}, onExit: () => {} });
  try { await s.request('initialize', { protocolVersion: 1, clientCapabilities: {} }); await s.request('logout', {}); } finally { s.close(); }
}
// In: `agy acp --login` prints a Google link and waits for the code Google's page shows; it ends once signed in.
export function signIn({ start = () => spawn('agy', ['acp', '--login'], { stdio: ['pipe', 'pipe', 'pipe'] }) } = {}) {
  const child = start(), close = () => child.kill();
  let said = '';
  const exited = new Promise(ok => child.on('exit', code => ok(code)));
  const send = async code => {
    child.stdin.write(`${code.trim()}\n`);
    if (await exited !== 0) throw new Error(said.trim().split('\n').at(-1) || 'Google did not take that code.');
  };
  return new Promise((ok, no) => {
    child.on('error', no);
    exited.then(() => no(new Error('Antigravity gave no sign-in link.')));
    for (const out of [child.stdout, child.stderr]) out.on('data', chunk => {
      const url = /(https:\/\/accounts\.google\.com\/\S+)\s/.exec(said += chunk)?.[1];
      if (url) ok({ url, paste: true, send, close });
    });
  });
}

// Antigravity's own built-in tools overlap with blank's kernel; keep one mental model.
const RECONCILE = 'In blank, prefer blank\'s `ask` and `show` tools over `ask_question`, artifacts, or `update_steps`, and write plain paths instead of `file://` links.';

const USAGE_POLL_MS = Number(process.env.BLANK_USAGE_POLL_MS) || 10 * 60_000;
function pollUsage(ctx, emit, fetchUsage) {
  if (!fetchUsage) return;
  Promise.resolve().then(fetchUsage).then(out => {
    const { limits, plan } = antigravityUsage(out, ctx.plan);
    if (!limits.length && !plan) return;
    const key = JSON.stringify([limits, plan]), now = Date.now();
    if (ctx.said === key && now - (ctx.saidAt ?? 0) < USAGE_POLL_MS) return;
    ctx.said = key; ctx.saidAt = now;
    emit({ type: 'usage', limits, ...(plan ? { plan } : {}) });
  }).catch(() => {});
}

function makeHarness(fetchUsage) {
  return {
    id, name: 'Antigravity', server: acpServer('Antigravity', 'agy', ['acp', '--disable-telemetry']), autoAllow: true,
    // The folder, the kernel tools, and blank's prompt (with the person's instruction files above the project, which
    // Antigravity does not read itself) appended to its own system prompt.
    session: ({ cwd, mcp, mcps, hubUrl, secret }) => ({ cwd, mcpServers: mcpServers(mcp, mcps, { hubUrl, secret }), _meta: { antigravity: { systemPrompt: {
      append: [openingPrompt(), RECONCILE, personInstructions([
        ...globalInstructions({ alreadyRead: [join(homedir(), '.gemini', 'config', 'AGENTS.md'), join(homedir(), '.gemini', 'GEMINI.md')] }),
        ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md', 'GEMINI.md']),
      ])].filter(Boolean).join('\n\n') } } } }),
    opened(r, ctx, emit) {
      ctx.plan = r?._meta?.antigravity?.tier?.name ?? null;
      if (ctx.plan) cachedPlan = ctx.plan;
      pollUsage(ctx, emit, fetchUsage);
    },
    afterTurn(ctx, emit) { pollUsage(ctx, emit, fetchUsage); },
    // Model by its config option (keeping thinking level intact) or session/set_model; effort by its thinking-level option.
    async settle(current, sessionId, want, set, emit) {
      const warn = (what, e) => emit({ type: 'notice', level: 'warn', text: `Antigravity did not take ${what}: ${e.message}` });
      if (want.model && set.model !== want.model) {
        set.model = want.model;
        const opt = set.options.find(o => o.id === 'model' || o.category === 'model');
        const value = opt?.options?.find(v => [v.value, v.name].some(x => String(x).toLowerCase() === want.model.toLowerCase()))?.value;
        const r = opt && value
          ? await current.request('session/set_config_option', { sessionId, configId: opt.id, value }).catch(e => { warn(`model ${want.model}`, e); })
          : await current.request('session/set_model', { sessionId, modelId: want.model }).catch(e => { warn(`model ${want.model}`, e); });
        if (Array.isArray(r?.configOptions)) set.options = r.configOptions;
      }
      const targetEffort = want.effort || (set.effort && set.defaultEffort ? set.defaultEffort : null);
      if (targetEffort && set.effort !== targetEffort) {
        set.effort = targetEffort;
        const option = set.options.find(o => o.category === 'thought_level' || /thought|thinking|effort|reason/i.test(`${o.id} ${o.name}`));
        const value = option?.options?.find(v => [v.value, v.name].some(x => String(x).toLowerCase() === targetEffort.toLowerCase()))?.value;
        if (option && value) {
          const r = await current.request('session/set_config_option', { sessionId, configId: option.id, value }).catch(e => { warn(`effort ${targetEffort}`, e); });
          if (Array.isArray(r?.configOptions)) set.options = r.configOptions;
        }
      }
    },
  };
}
export const open = options => openAcp(makeHarness(options.usage === undefined ? (options.server ? null : () => cli(['usage', '--json'])) : options.usage), options);
