// Codex through `codex app-server`: JSON-RPC, one message a line, over stdio.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mask } from '../mask.mjs';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { needsApproval } from './guard.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const id = 'codex';

export async function detect() {
  let version = null;
  try { version = /\d+\.\d+\.\d+/.exec(execFileSync('codex', ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[0] ?? null; } catch {}
  return { installed: Boolean(version), version, can: { steer: true, images: true, subagents: true, limits: true } };
}

// Signing in (Settings): Codex's own sign-in through its app server; blank never reads a credential.
export const install = 'npm install -g @openai/codex';
export function signedIn(r) {
  const a = r?.account;
  return { signedIn: Boolean(a), plan: a?.planType && a.planType !== 'unknown' ? readable(a.planType) : null,
    ...(a && a.type !== 'chatgpt' ? { note: 'Not with a ChatGPT subscription.' } : {}) };
}
async function once(method, params, server = appServer, timeoutMs) {
  const s = server({ onMessage: () => {}, onExit: () => {} });
  const timeout = timeoutMs && setTimeout(() => s.close(), timeoutMs);
  try { return await s.request(method, params); } finally { clearTimeout(timeout); s.close(); }
}
export async function account({ server } = {}) { return signedIn(await once('account/read', {}, server)); }
export async function signOut({ server } = {}) { await once('account/logout', {}, server); }
export async function models() {
  const s = appServer({ onMessage() {}, onExit() {} });
  const timeout = setTimeout(() => s.close(), 8000);
  const choices = [];
  let cursor;
  try {
    do {
      const page = await s.request('model/list', { cursor, limit: 100 });
      for (const { model, displayName, isDefault, defaultReasoningEffort, supportedReasoningEfforts } of page.data) {
        const efforts = Array.isArray(supportedReasoningEfforts) && supportedReasoningEfforts.length
          ? supportedReasoningEfforts.map(e => typeof e === 'string' ? e : e?.reasoningEffort).filter(Boolean) : null;
        choices.push([model, isDefault ? `${displayName} (default)` : displayName, ...(defaultReasoningEffort || efforts ? [defaultReasoningEffort ?? null, efforts] : [])]);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return choices;
  } finally {
    clearTimeout(timeout);
    s.close();
  }
}
// The device code way: a link to open anywhere and a code to type there; nothing comes back to type here.
export async function signIn({ server = appServer } = {}) {
  let loginId = null, finish;
  const done = new Promise((ok, no) => { finish = p => p.success ? ok() : no(new Error(p.error || 'Codex stopped before the sign-in finished.')); });
  done.catch(() => {});
  const s = server({ onMessage: m => { if (m.method === 'account/login/completed' && (!loginId || m.params?.loginId === loginId)) finish(m.params); }, onExit: () => finish({}) });
  try {
    const r = await s.request('account/login/start', { type: 'chatgptDeviceCode' });
    loginId = r.loginId;
    return { url: r.verificationUrl, code: r.userCode, done, close: () => s.close() };
  } catch (e) { s.close(); throw e; }
}

// The app server, started for one thread. Every line in and out is recorded
// when BLANK_RECORD names a file (the replay tests' fixtures).
export function appServer({ onMessage, onExit }) {
  const record = process.env.BLANK_RECORD ? f => appendFileSync(process.env.BLANK_RECORD, JSON.stringify(f) + '\n') : () => {};
  const child = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  const stderrTail = [];
  let seq = 0, buffer = '', errBuf = '', ended = null;
  const end = error => {
    if (ended) return;
    ended = error;
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    onExit(error);
  };
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', chunk => {
    errBuf += chunk;
    for (let at; (at = errBuf.indexOf('\n')) >= 0;) {
      const line = errBuf.slice(0, at).trim();
      errBuf = errBuf.slice(at + 1);
      if (line) { stderrTail.push(mask(line).slice(0, 300)); if (stderrTail.length > 20) stderrTail.shift(); }
    }
  });
  child.on('error', e => end(new Error(`Codex could not start${e?.message ? `: ${e.message}` : ''}`)));
  child.on('exit', code => {
    if (errBuf.trim()) { stderrTail.push(mask(errBuf.trim()).slice(0, 300)); errBuf = ''; }
    const detail = stderrTail.slice(-2).join(' | ');
    end(new Error(`Codex stopped${code && code !== 0 ? ` (${code})` : ''}${detail ? `: ${detail}` : ''}`));
  });
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      record({ in: msg });
      if (msg.method) onMessage(msg);
      else if (waiting.has(msg.id)) {
        const { resolve, reject } = waiting.get(msg.id);
        waiting.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || 'Codex refused')) : resolve(msg.result);
      }
    }
  });
  const write = msg => { if (!ended) { record({ out: msg }); child.stdin.write(JSON.stringify(msg) + '\n'); } };
  const call = (method, params) => ended ? Promise.reject(ended) : new Promise((resolve, reject) => {
    const rpc = ++seq;
    waiting.set(rpc, { resolve, reject });
    write({ id: rpc, method, params });
  });
  const ready = call('initialize', { clientInfo: { name: 'blank', title: 'blank', version: '2' }, capabilities: { experimentalApi: true } })
    .then(r => { write({ method: 'initialized' }); return r; });
  ready.catch(() => {});
  return {
    request: async (method, params = {}) => { await ready; return call(method, params); },
    respond: (rpc, result) => write({ id: rpc, result }),
    refuse: (rpc, message) => write({ id: rpc, error: { code: -32603, message } }),
    close() { if (ended) return; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 2000).unref(); end(new Error('Codex closed')); },
  };
}

// Codex's extras that add only noise here, its own memory
// (one memory, not four), and its question tool switched on outside plan mode.
const FEATURES = Object.fromEntries([
  'goals', 'sleep_tool', 'apps', 'plugins', 'remote_plugin', 'plugin_sharing', 'tool_suggest', 'skill_search',
  'skill_mcp_dependency_install', 'image_generation', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access',
  'in_app_browser', 'computer_use', 'worktrees', 'realtime_conversation', 'memories',
].map(f => [f, false]).concat([['default_mode_request_user_input', true]]));

const joined = parts => (Array.isArray(parts) ? parts : []).filter(p => typeof p === 'string' && p).join('\n\n');

// What an item is as a tool call: [name, title], or null. A command's
// title is what was run, without the shell Codex wraps it in.
const unwrap = command => /^\S*\bbash -lc '(.*)'$/s.exec(command ?? '')?.[1] ?? command;
function toolOf(item) {
  switch (item.type) {
    case 'commandExecution': return ['shell', unwrap(item.command)];
    case 'fileChange': return ['apply_patch', (item.changes ?? []).map(c => c.path).join(', ')];
    case 'mcpToolCall': return [`mcp__${item.server}__${item.tool}`, item.tool];
    case 'dynamicToolCall': return [item.tool, item.tool];
    case 'webSearch': return ['web_search', item.query];
    case 'imageView': return ['view_image', item.path];
    default: return null;
  }
}
const failed = item => ['failed', 'declined'].includes(item.status) || Boolean(item.error) || item.result?.isError === true || item.success === false;

// One notification from Codex's own thread as log events.
export function codexEvents(msg, ctx) {
  const p = msg.params ?? {}, item = p.item;
  switch (msg.method) {
    case 'item/started': {
      if (item?.type === 'collabAgentToolCall') return [{ type: 'subagent.started', id: item.id, title: item.prompt ?? item.tool ?? '' }];
      const tool = item && toolOf(item);
      return tool ? [{ type: 'tool.started', id: item.id, name: tool[0], title: tool[1] ?? tool[0] }] : [];
    }
    case 'item/agentMessage/delta': return p.delta ? [{ type: 'message.delta', text: p.delta }] : [];
    case 'item/completed': {
      if (item?.type === 'agentMessage') return item.text ? [{ type: 'message', role: 'assistant', text: item.text }] : [];
      if (item?.type === 'reasoning') { const t = joined(item.summary) || joined(item.content); return t ? [{ type: 'thinking', text: t }] : []; }
      if (item?.type === 'contextCompaction') return [{ type: 'compaction' }];
      if (item?.type === 'collabAgentToolCall') return [{ type: 'subagent.ended', id: item.id, title: item.prompt ?? '', status: item.status }];
      if (!item || !toolOf(item)) return [];
      return [{ type: 'tool.ended', id: item.id, status: failed(item) ? 'error' : 'ok' }];
    }
    case 'thread/tokenUsage/updated': ctx.usage = p.tokenUsage; return [];
    case 'account/rateLimits/updated': return codexLimits([p.rateLimits], ctx);
    case 'turn/completed': {
      const u = ctx.usage, out = [];
      if (u) {
        const tot = u.total ?? {}, prev = ctx.prevTotal ?? { in: 0, cache: 0, out: 0 };
        const curIn = Math.max(0, (tot.inputTokens ?? 0) - (tot.cachedInputTokens ?? 0));
        const curCache = tot.cachedInputTokens ?? 0;
        const curOut = tot.outputTokens ?? 0;
        const tokens = { in: Math.max(0, curIn - prev.in), cache: Math.max(0, curCache - prev.cache), out: Math.max(0, curOut - prev.out) };
        ctx.prevTotal = { in: curIn, cache: curCache, out: curOut };
        out.push({ type: 'usage', context: { used: (u.last?.inputTokens ?? 0) + (u.last?.outputTokens ?? 0), size: u.modelContextWindow ?? null }, ...(tokens.in || tokens.cache || tokens.out ? { tokens } : {}) });
      }
      const status = p.turn?.status, info = p.turn?.error?.codexErrorInfo;
      // When it lifts: the latest reset of the windows that are full.
      const resets = Math.max(0, ...(ctx.full ?? [])) || null;
      if ((typeof info === 'string' ? info : Object.keys(info ?? {})[0]) === 'usageLimitExceeded') out.push({ type: 'usage', limit: true, resets }, { type: 'turn.ended', reason: 'limit' });
      else if (status === 'failed') out.push({ type: 'turn.ended', reason: 'error', error: p.turn?.error?.message ?? 'Codex could not finish this turn' });
      else out.push({ type: 'turn.ended', reason: status === 'interrupted' ? 'interrupted' : 'done' });
      return out;
    }
    case 'error': return p.willRetry ? [{ type: 'notice', level: 'warn', text: `retrying: ${p.error?.message ?? ''}` }] : [];
    case 'model/rerouted': return [{ type: 'notice', level: 'info', text: `model rerouted to ${p.toModel}` }];
    default: return [];
  }
}

// Codex's limit snapshots (one per metered limit id, its primary and secondary
// windows, either may be missing) as one usage event, with the plan as Codex
// names it and any available rate-limit reset credits. Percent, reset in seconds.
// Every limit id is kept, known or not; a shape not understood gives nothing.
const span = m => m === 300 ? '5 hours' : m === 10080 ? 'Week' : !m ? 'Limit' : m % 1440 === 0 ? `${m / 1440} days` : m % 60 === 0 ? `${m / 60} hours` : `${m} minutes`;
const readable = s => { const w = String(s).replace(/[_-]+/g, ' ').trim(); return w.charAt(0).toUpperCase() + w.slice(1); };
export function codexResetCredits(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const raw = Array.isArray(summary.credits) ? summary.credits : null;
  const items = (raw ?? [])
    .filter(c => c && typeof c === 'object' && (!c.status || c.status === 'available'))
    .map(c => ({
      ...(typeof c.id === 'string' && c.id ? { id: c.id } : {}),
      ...(typeof c.title === 'string' && c.title ? { title: c.title } : {}),
      expires: typeof c.expiresAt === 'number' && Number.isFinite(c.expiresAt) ? c.expiresAt * 1000 : null,
    }));
  const n = Number(summary.availableCount);
  const available = Number.isFinite(n) && n >= 0 ? Math.floor(n) : items.length;
  return available > 0 ? { available, items } : null;
}
export function codexLimits(snapshots, ctx, resetCredits) {
  const limits = [];
  let plan = null;
  try {
    for (const s of snapshots) {
      if (typeof s?.planType === 'string' && s.planType && s.planType !== 'unknown') plan = readable(s.planType);
      for (const w of [s?.primary, s?.secondary]) {
        if (typeof w?.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
        const other = s.limitId && s.limitId !== 'codex' ? ` (${s.limitName || readable(s.limitId)})` : '';
        limits.push({ name: span(w.windowDurationMins) + other, used: Math.min(1, Math.max(0, w.usedPercent / 100)), resets: w.resetsAt ? w.resetsAt * 1000 : null });
      }
    }
  } catch { return []; }
  if (resetCredits !== undefined) ctx.resetCredits = resetCredits;
  const curCredits = ctx.resetCredits ?? null;
  ctx.full = limits.filter(l => l.used >= 1 && l.resets).map(l => l.resets);
  const key = JSON.stringify([limits, plan, curCredits]), now = Date.now();
  if ((!limits.length && !curCredits) || (key === ctx.limits && now - (ctx.limitsAt ?? 0) < USAGE_POLL_MS)) return [];
  ctx.limits = key; ctx.limitsAt = now;
  return [{ type: 'usage', limits, ...(plan ? { plan } : {}), ...(resetCredits !== undefined || curCredits ? { resetCredits: curCredits } : {}) }];
}
const USAGE_POLL_MS = Number(process.env.BLANK_USAGE_POLL_MS) || 10 * 60_000;

function rateLimits(r, ctx) {
  const byId = Object.values(r?.rateLimitsByLimitId ?? {});
  const resetCredits = r && typeof r === 'object' && 'rateLimitResetCredits' in r ? codexResetCredits(r.rateLimitResetCredits) : undefined;
  return codexLimits(byId.length ? byId : [r?.rateLimits], ctx, resetCredits);
}
export async function usage({ server = appServer } = {}) {
  const [event] = rateLimits(await once('account/rateLimits/read', {}, server, 8000), {});
  return { windows: event?.limits ?? [], plan: event?.plan ?? null, resetCredits: event?.resetCredits ?? null };
}

const toCodex = b => b.type === 'image' ? { type: 'image', url: `data:${b.mimeType};base64,${b.data}` } : { type: 'text', text: String(b.text ?? ''), text_elements: [] };

export function open({ resume, cwd, model, effort, mode = 'auto', mcp, mcps, hubUrl, secret, emit, loaded = () => {}, server: makeServer = appServer }) {
  const ctx = {};
  let server = null, threadId = resume ?? null, opened = null, turnId = null, ended = null, chain = Promise.resolve(), sending = 0;
  const waiting = new Map(); // question or permission id -> answer(answer)

  const policy = () => mode === 'auto'
    ? { approvalPolicy: 'never', sandbox: 'danger-full-access' }
    : mode === 'guarded'
      ? { approvalPolicy: 'on-request', sandbox: 'danger-full-access' }
      : { approvalPolicy: 'on-request', sandbox: 'workspace-write' };

  function connect() {
    if (server) return server;
    const current = server = makeServer({
      onMessage: msg => { if (server === current) absorb(msg); },
      onExit: () => {
        if (server !== current) return;
        server = null; opened = null; ctx.checked = false;
        for (const [qid] of waiting) { waiting.delete(qid); emit({ type: 'answered', id: qid, answer: null, cancelled: true }); }
        if (turnId) { turnId = null; emit({ type: 'turn.ended', reason: 'error', error: 'Codex stopped' }); }
      },
    });
    return current;
  }

  // The thread, live in this app server: started, or resumed by its id.
  function thread() {
    return opened ??= (async () => {
      const current = connect();
      const developerInstructions = [openingPrompt(), personInstructions([
        ...globalInstructions({ alreadyRead: [join(homedir(), '.codex', 'AGENTS.override.md'), join(homedir(), '.codex', 'AGENTS.md')] }),
        ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.override.md', 'AGENTS.md']),
      ])].filter(Boolean).join('\n\n');
      // The kernel tools plus any shared user MCPs from ~/.blank/mcp.json; a call may take a day.
      const allMcp = toHarnessMcps('codex', mcp, mcps, { hubUrl, secret });
      const tools = Object.keys(allMcp).length ? { mcp_servers: allMcp } : {};
      const params = { cwd, ...policy(), config: { features: FEATURES, skills: { bundled: { enabled: false } }, suppress_unstable_features_warning: true, ...tools }, developerInstructions, ...(model ? { model } : {}) };
      const r = threadId
        ? await current.request('thread/resume', { threadId, ...params, excludeTurns: true })
        : await current.request('thread/start', params);
      if (threadId && r.thread.id !== threadId) throw new Error(`Codex resumed ${r.thread.id}, not ${threadId}`);
      threadId = r.thread.id;
      const list = await current.request('model/list', { limit: 100 }).catch(() => null);
      const activeModel = r.model ?? model;
      const info = list?.data?.find(m => m.model === activeModel) ?? list?.data?.find(m => m.isDefault);
      const defaultEffort = r.reasoningEffort ?? info?.defaultReasoningEffort ?? null;
      const efforts = Array.isArray(info?.supportedReasoningEfforts) && info.supportedReasoningEfforts.length
        ? info.supportedReasoningEfforts.map(e => typeof e === 'string' ? e : e?.reasoningEffort).filter(Boolean) : null;
      emit({ type: 'thread.started', harness: 'codex', model: activeModel, cwd: r.cwd ?? cwd, session: threadId, ...(defaultEffort ? { defaultEffort } : {}), ...(efforts ? { efforts } : {}), ...(resume ? { resumed: true } : {}) });
      return current;
    })().catch(e => { opened = null; throw e; });
  }

  function absorb(msg) {
    const p = msg.params ?? {};
    if (msg.id != null) return ask(msg);
    if (msg.method === 'mcpServer/startupStatus/updated' && p.name === 'blank') return check(p);
    // A sub-agent's thread reports through the same app server (v1 :311).
    if (p.threadId && p.threadId !== threadId) return;
    if (msg.method === 'turn/started') turnId = p.turn?.id ?? turnId;
    if (msg.method === 'turn/completed') { if (turnId && p.turn?.id !== turnId) return; turnId = null; ended = p.turn?.id; refreshLimits(); }
    for (const e of codexEvents(msg, ctx)) emit(e);
  }

  // Which kernel tools Codex loaded, once its blank server is up (or failed).
  function check(p) {
    if (ctx.checked || !['ready', 'failed'].includes(p.status)) return;
    ctx.checked = true;
    if (p.status === 'failed') return loaded([]);
    server?.request('mcpServerStatus/list', { threadId: p.threadId ?? threadId, serverName: 'blank', detail: 'toolsAndAuthOnly' })
      .then(r => loaded(Object.keys(r?.data?.find(s => s.name === 'blank')?.tools ?? {}).map(n => n.replace(/^.*__/, ''))))
      .catch(() => {});
  }

  // What Codex asks: its own questions, or an approval when mode is not auto.
  function ask({ id: rpc, method, params = {} }) {
    const qid = randomUUID();
    if (method === 'item/tool/requestUserInput') {
      const questions = (params.questions ?? []).map(q => ({ id: q.id, header: q.header, question: q.question, options: q.options ?? [] }));
      waiting.set(qid, answer => {
        const given = typeof answer === 'string' ? { [questions[0]?.id]: answer } : answer ?? {};
        server?.respond(rpc, { answers: Object.fromEntries(questions.map(q => {
          const a = given[q.id] ?? given[q.question];
          return [q.id, { answers: a == null ? [] : [].concat(a).map(String) }];
        })) });
      });
      return emit({ type: 'question.asked', id: qid, questions });
    }
    if (/requestApproval$/.test(method)) {
      if (mode === 'guarded') {
        const check = needsApproval(params.command ? 'shell' : 'apply_patch', params);
        if (!check.dangerous) { server?.respond(rpc, { decision: 'accept' }); return; }
        waiting.set(qid, answer => server?.respond(rpc, { decision: answer === 'allow' ? 'accept' : 'decline' }));
        return emit({ type: 'permission.asked', id: qid, title: `${params.command ? `Run ${params.command}?` : 'Let Codex change these files?'} (${check.reason})`, options: ['allow', 'deny'] });
      }
      waiting.set(qid, answer => server?.respond(rpc, { decision: answer === 'allow' ? 'accept' : 'decline' }));
      return emit({ type: 'permission.asked', id: qid, title: params.command ? `Run ${params.command}?` : 'Let Codex change these files?', options: ['allow', 'deny'] });
    }
    server?.refuse(rpc, `blank does not answer ${method}`);
  }

  // One prompt after another: mid-turn it steers the turn, else starts one.
  function send(blocks) {
    const input = blocks.map(toCodex);
    const start = async current => {
      const r = await current.request('turn/start', { threadId, input, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...policy() });
      // A turn so short it ended before its own answer arrived is not running.
      if (r?.turn?.id !== ended) turnId ??= r?.turn?.id ?? null;
    };
    return async () => {
      try {
        const current = await thread();
        if (!turnId) return await start(current);
        // The turn may end before the steer lands; then it starts the next.
        await current.request('turn/steer', { threadId, expectedTurnId: turnId, input }).catch(() => start(current));
      } catch (e) {
        emit({ type: 'notice', level: 'error', text: e.message });
        emit({ type: 'turn.ended', reason: 'error', error: e.message });
      }
    };
  }

  // The limits as they stand: at start, after each turn, and periodically during long turns so they never go stale.
  function refreshLimits() {
    connect().request('account/rateLimits/read').then(r => {
      for (const e of rateLimits(r, ctx)) emit(e);
    }).catch(() => {});
  }
  refreshLimits();
  const usageTimer = setInterval(() => { if (server && (turnId || sending > 0)) refreshLimits(); }, USAGE_POLL_MS);
  usageTimer.unref?.();

  return {
    prompt(blocks) {
      sending++;
      chain = chain.then(send(blocks)).finally(() => { sending--; });
      return { queued: false };
    },
    interrupt() {
      if (server && threadId && turnId) server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
    },
    respond(qid, answer) {
      const answerIt = waiting.get(qid);
      if (!answerIt) return;
      waiting.delete(qid);
      emit({ type: 'answered', id: qid, answer });
      answerIt(answer);
    },
    // Taken with the next turn (turn/start carries the model, effort and approval policy each time): nothing is
    // applied here that could fail unseen. A turn Codex refuses to start with them ends in its own error.
    set(change) {
      if (change.model) model = change.model;
      if ('effort' in change) effort = change.effort || null;
      if (change.mode) mode = change.mode;
    },
    busy: () => Boolean(turnId) || sending > 0 || waiting.size > 0,
    async close() { clearInterval(usageTimer); const s = server; server = null; s?.close(); },
  };
}
