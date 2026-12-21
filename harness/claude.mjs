// Claude Code through its Agent SDK, in streaming-input mode: one query lives
// as long as Claude Code does and takes every prompt, mid-turn ones too.
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { needsApproval } from './guard.mjs';
import { ancestors, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const id = 'claude';

// The SDK's own native build when it is installed; otherwise the Claude Code
// the person already has (it must be the version the SDK was made with).
function executable() {
  try { return createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`); } catch {}
  for (const [cmd, args] of [['mise', ['which', 'claude']], ['which', ['claude']]]) {
    try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  }
  return null;
}

// The SDK is made for one Claude Code release (its manifest names it).
export function pairing(version, sdk = JSON.parse(readFileSync(new URL('manifest.json', import.meta.resolve('@anthropic-ai/claude-agent-sdk')), 'utf8')).version) {
  return !version || version === sdk ? null
    : `Claude Code ${version} is installed, but blank's Agent SDK is made for Claude Code ${sdk}; update the SDK (npm install @anthropic-ai/claude-agent-sdk) or Claude Code so they match.`;
}

export async function detect() {
  const exe = executable();
  let version = null, notice = null;
  try { version = /^[\d.]+/.exec(execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[0] ?? null; } catch {}
  try { notice = pairing(version); } catch {}
  return { installed: Boolean(version), version, notice, can: { steer: true, images: true, subagents: true, limits: true } };
}

// Signing in (Settings): Claude Code's own sign-in, started and shown; blank never reads a credential.
export const install = 'curl -fsSL https://claude.ai/install.sh | bash';
const plain = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ANTHROPIC_/.test(k)));
const cli = args => new Promise(done => execFile(executable(), args, { env: plain(), timeout: 20_000 }, (e, out) => done(out)));
export function signedIn(a) {
  return { signedIn: a?.loggedIn === true, plan: a?.loggedIn && a.subscriptionType ? cap(a.subscriptionType) : null,
    ...(a?.loggedIn && a.authMethod !== 'claude.ai' ? { note: 'Not with a Claude subscription: blank will not use it.' } : {}) };
}
export async function account() { return signedIn(JSON.parse(await cli(['auth', 'status', '--json']))); }
export async function signOut() { await cli(['auth', 'logout']); }
// /login's way for a computer without a browser: a link to open anywhere, then the code its page shows, pasted back.
export async function signIn({ query = sdkQuery } = {}) {
  let stop;
  const idle = (async function* () { await new Promise(r => { stop = r; }); })();
  const q = query({ prompt: idle, options: { cwd: homedir(), env: plain(), settingSources: [], pathToClaudeCodeExecutable: executable() ?? undefined } });
  const close = () => { stop?.(); q.close?.(); };
  try {
    const { manualUrl } = await q.claudeAuthenticate(true);
    const state = new URL(manualUrl).searchParams.get('state');
    return { url: manualUrl, paste: true, close, async send(pasted) {
      const [code, given] = String(pasted).trim().split('#');
      await q.claudeOAuthCallback(code, given || state);
      await q.claudeOAuthWaitForCompletion().catch(() => {});
    } };
  } catch (e) { close(); throw e; }
}

// Claude Code says a background agent hit the usage limit only in words.
const LIMITED = /(?:error type |api_error:)rate_limit\b/;
// Claude Code's tools that do nothing in blank or only add noise.
const NOISE = ['Workflow', 'Skill', 'ReportFindings', 'ScheduleWakeup', 'ListAgents', 'PushNotification', 'DesignSync',
  'RemoteTrigger', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree', 'CronCreate', 'CronDelete', 'CronList', 'NotebookEdit',
  'SendToProject', 'SendToProjectContext'];
// Built-in plugins load with every settings source off. agents-md would read
// the instruction files blank already hands over (twice, then).
const PLUGINS_OFF = Object.fromEntries(['agents-md', 'plugin-authoring', 'verbs', 'telemetry', 'privacy', 'tips', 'promos', 'mermaid', 'diff', 'easel', 'responsive-mode', 'title-mark', 'mods-guide']
  .map(name => [`cc-plugin-${name}@builtin`, false]));
// Claude Code gives its reset times in seconds.
const ms = at => at == null ? null : at < 1e12 ? at * 1000 : at;

const titleOf = (name, input = {}) => input.description || input.command || input.file_path || input.pattern || input.url || input.query || name;

// A subscription sign-in, never API billing (v1 claude-runtime.mjs:30).
export function subscription(a) {
  const plan = a?.subscriptionType ?? '';
  const sub = a?.tokenSource === 'claude.ai' || (a?.tokenSource == null && plan.startsWith('Claude ') && plan !== 'Claude API');
  return a?.apiProvider === 'firstParty' && sub && (!a.apiKeySource || a.apiKeySource === 'none');
}

// One SDK frame as log events. ctx carries what spans frames.
export function claudeEvents(msg, ctx) {
  const out = [];
  if (msg.type === 'stream_event') {
    if (!msg.parent_tool_use_id && msg.event?.type === 'content_block_delta' && msg.event.delta?.type === 'text_delta' && msg.event.delta.text)
      return [{ type: 'message.delta', text: msg.event.delta.text }];
    return [];
  }
  if (msg.type === 'system') {
    if (msg.subtype === 'init' && !ctx.announced) {
      ctx.announced = true;
      const defaultEffort = ctx.defaultEffort ?? (!ctx.effort && msg.effort ? msg.effort : null);
      out.push({ type: 'thread.started', harness: 'claude', model: msg.model, cwd: msg.cwd, session: msg.session_id, version: msg.claude_code_version, ...(ctx.models?.length ? { models: ctx.models } : {}), ...(defaultEffort ? { defaultEffort } : {}), ...(ctx.resumed ? { resumed: true } : {}) });
    }
    if (msg.subtype === 'compact_boundary') out.push({ type: 'compaction', before: msg.compact_metadata?.pre_tokens });
    // Tasks are sub-agents and shell commands alike; a shell command sent to
    // the background is a job, one in the foreground is only its tool call.
    if (msg.subtype === 'task_started' && msg.task_type !== 'local_bash') {
      (ctx.agents ??= new Set()).add(msg.task_id);
      out.push({ type: 'subagent.started', id: msg.task_id, title: msg.description ?? '' });
    }
    if (msg.subtype === 'task_started' && msg.task_type === 'local_bash' && msg.is_backgrounded) {
      (ctx.jobs ??= new Set()).add(msg.task_id);
      out.push({ type: 'job.started', id: msg.task_id, title: msg.description ?? '' });
    }
    if (msg.subtype === 'task_notification') {
      if (ctx.agents?.delete(msg.task_id)) out.push({ type: 'subagent.ended', id: msg.task_id, title: msg.summary ?? '', status: msg.status });
      if (ctx.jobs?.delete(msg.task_id)) out.push({ type: 'job.ended', id: msg.task_id, title: msg.summary ?? '', status: msg.status });
      if (msg.status === 'failed' && LIMITED.test(msg.summary ?? '')) out.push({ type: 'usage', limit: true, resets: ctx.resets ?? null });
    }
    if (msg.subtype === 'api_retry') out.push({ type: 'notice', level: 'warn', text: `retrying: ${msg.error ?? ''}`.trim() });
  } else if (msg.type === 'assistant') {
    if (msg.error === 'rate_limit') { ctx.limited = true; return [{ type: 'usage', limit: true, resets: ms(msg.quotaLimits?.resetsAt) ?? ctx.resets ?? null }]; }
    const parent = msg.parent_tool_use_id ? { parent: msg.parent_tool_use_id } : {};
    for (const b of msg.message?.content ?? []) {
      if (b.type === 'text' && b.text) out.push({ type: 'message', role: 'assistant', text: b.text, ...parent });
      if (b.type === 'thinking' && b.thinking) out.push({ type: 'thinking', text: b.thinking, ...parent });
      if (b.type === 'tool_use') out.push({ type: 'tool.started', id: b.id, name: b.name, title: titleOf(b.name, b.input), ...parent });
    }
  } else if (msg.type === 'user') {
    for (const b of Array.isArray(msg.message?.content) ? msg.message.content : []) {
      if (b.type === 'tool_result') out.push({ type: 'tool.ended', id: b.tool_use_id, status: b.is_error ? 'error' : 'ok' });
    }
  } else if (msg.type === 'result') {
    const u = msg.usage ?? {}, last = (u.iterations ?? []).at(-1) ?? u;
    const size = Math.max(0, ...Object.values(msg.modelUsage ?? {}).map(m => Number(m?.contextWindow) || 0));
    const used = (last.input_tokens ?? 0) + (last.cache_read_input_tokens ?? 0) + (last.cache_creation_input_tokens ?? 0);
    const tokens = {
      in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      cache: u.cache_read_input_tokens ?? 0,
      out: u.output_tokens ?? 0,
    };
    const totalCost = typeof msg.total_cost_usd === 'number' && Number.isFinite(msg.total_cost_usd) ? msg.total_cost_usd : null;
    const cost = totalCost != null ? Math.max(0, totalCost - (ctx.cost ?? 0)) : null;
    if (totalCost != null) ctx.cost = totalCost;
    const hasTok = Boolean(tokens.in || tokens.cache || tokens.out);
    out.push({ type: 'usage', context: { used, size: size || null }, ...(hasTok ? { tokens, ...(cost != null ? { cost: Math.round(cost * 1e6) / 1e6 } : {}) } : {}) });
    const reason = ctx.interrupted ? 'interrupted' : ctx.limited ? 'limit' : msg.subtype === 'success' && !msg.is_error ? 'done' : 'error';
    out.push({ type: 'turn.ended', reason, ...(reason === 'error' ? { error: (msg.errors ?? []).join('\n') || msg.result || msg.subtype } : {}) });
    ctx.interrupted = ctx.limited = false;
  } else if (msg.type === 'rate_limit_event') {
    const r = msg.rate_limit_info ?? {};
    if (r.status === 'rejected') ctx.resets = ms(r.resetsAt); // the windows themselves come only from the usage call
  }
  return out;
}

// A window's plain name from the harness's own name for it; nothing is a
// closed list: seven_day_fable is "Week (Fable)", anything else reads as itself.
const words = s => String(s).replace(/[_-]+/g, ' ').trim();
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
export function windowName(key) {
  const k = String(key);
  if (k === 'five_hour' || k === 'session') return '5 hours';
  if (k === 'seven_day' || k === 'weekly' || k === 'weekly_all') return 'Week';
  if (k === 'overage') return 'Extra usage';
  if (k === 'seven_day_overage_included') return 'Week with extra usage'; // the week counting paid extra usage too
  const scoped = /^seven_day_(.+)$/.exec(k);
  return scoped ? `Week (${cap(words(scoped[1]))})` : cap(words(k));
}
const win = (name, used, resets) => typeof used === 'number' && Number.isFinite(used)
  ? { name, used: Math.round(Math.min(1, Math.max(0, used)) * 1e4) / 1e4, resets: ms(typeof resets === 'string' ? Date.parse(resets) || null : resets) } : null;
// A usage event when the windows changed since they were last said (or after a polling interval so the timestamp stays fresh).
const USAGE_POLL_MS = Number(process.env.BLANK_USAGE_POLL_MS) || 10 * 60_000;
function said(ctx, limits, plan) {
  if (!limits.length && !plan) return [];
  const key = JSON.stringify([limits, plan]), now = Date.now();
  if (ctx.said === key && now - (ctx.saidAt ?? 0) < USAGE_POLL_MS) return [];
  ctx.said = key; ctx.saidAt = now;
  return [{ type: 'usage', limits, ...(plan ? { plan } : {}) }];
}

// What Claude Code's /usage knows, through the Agent SDK's EXPERIMENTAL and
// optional usage call (its own interface: it asks, blank never does).
// Percent 0-100. Its list of limits when it has one (per-model weeks scoped by
// display name), else every field holding a utilization. The plan as it names it.
export function claudeUsage(a) {
  try {
    const r = a?.rate_limits && typeof a.rate_limits === 'object' ? a.rate_limits : {};
    let limits = Array.isArray(r.limits) && r.limits.length
      ? r.limits.map(l => {
        const scope = l?.scope?.model?.display_name ?? l?.scope?.surface?.display_name ?? (typeof l?.scope?.surface === 'string' ? l.scope.surface : null);
        const base = windowName(l?.kind === 'weekly_scoped' || l?.kind === 'weekly_all' ? 'weekly' : l?.group ?? l?.kind ?? 'limit');
        return win(scope ? `${base} (${scope})` : base, (l?.percent_precise ?? l?.percent) / 100, l?.resets_at);
      })
      : [...Object.entries(r).map(([key, w]) => win(windowName(key), (w?.utilization_precise ?? w?.utilization) / 100, w?.resets_at)),
        ...(Array.isArray(r.model_scoped) ? r.model_scoped : []).map(m => win(`Week (${m?.display_name})`, (m?.utilization_precise ?? m?.utilization) / 100, m?.resets_at))];
    limits = limits.filter((l, i, all) => l && all.findIndex(o => o?.name === l.name) === i);
    const plan = typeof a?.subscription_type === 'string' && a.subscription_type ? cap(a.subscription_type) : null;
    return { limits: a?.rate_limits_available === false ? [] : limits, plan };
  } catch { return { limits: [], plan: null }; }
}

// Non-overflow models from the SDK's supportedModels(): [resolvedModel, displayName], skipping the redundant 'default' alias.
export function claudeModels(list) {
  if (!Array.isArray(list)) return [];
  const out = [], seen = new Set();
  for (const m of list) {
    if (!m || m.overflow || m.value === 'default') continue;
    const id = m.resolvedModel || m.value;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push([id, m.displayName || id]);
  }
  return out;
}

// Standalone live model probe (zero prompts/tokens).
export async function models({ query = sdkQuery, timeoutMs = 15_000 } = {}) {
  let stop;
  const done = new Promise(r => { stop = r; });
  const q = query({
    prompt: (async function* () { await done; })(),
    options: {
      cwd: homedir(),
      env: { ...plain(), CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', DISABLE_DOCTOR_COMMAND: '1' },
      pathToClaudeCodeExecutable: executable() ?? undefined,
      settingSources: [], skills: [], disallowedTools: NOISE,
      settingsDelivery: 'initialize',
      settings: { disableClaudeAiConnectors: true, autoMemoryEnabled: false, autoDreamEnabled: false, enabledPlugins: PLUGINS_OFF },
    },
  });
  let timer;
  try {
    if (typeof q?.supportedModels !== 'function') return [];
    const raw = await Promise.race([
      Promise.resolve().then(() => q.supportedModels()),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), timeoutMs); }),
    ]);
    return claudeModels(raw);
  } catch { return []; }
  finally { clearTimeout(timer); stop(); q?.close?.(); }
}

// Standalone live usage probe (same SDK call as inside a thread, zero prompts/tokens).
export async function usage({ query = sdkQuery, timeoutMs = 15_000 } = {}) {
  let stop;
  const done = new Promise(r => { stop = r; });
  const q = query({
    prompt: (async function* () { await done; })(),
    options: {
      cwd: homedir(),
      env: { ...plain(), CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', DISABLE_DOCTOR_COMMAND: '1' },
      pathToClaudeCodeExecutable: executable() ?? undefined,
      settingSources: [], skills: [], disallowedTools: NOISE,
      settingsDelivery: 'initialize',
      settings: { disableClaudeAiConnectors: true, autoMemoryEnabled: false, autoDreamEnabled: false, enabledPlugins: PLUGINS_OFF },
    },
  });
  let timer;
  try {
    const ask = q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof ask !== 'function') return { windows: [], plan: null };
    const raw = await Promise.race([
      Promise.resolve().then(() => ask.call(q, { skipBehaviors: true })),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), timeoutMs); }),
    ]);
    const { limits, plan } = claudeUsage(raw);
    return { windows: limits, plan };
  } catch { return { windows: [], plan: null }; }
  finally { clearTimeout(timer); stop(); q?.close?.(); }
}

const toClaude = b => b.type === 'image'
  ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.data } }
  : { type: 'text', text: String(b.text ?? '') };

export function open({ resume, cwd, model, effort, fast = null, mode = 'auto', mcp, mcps, hubUrl, secret, emit, loaded = () => {}, query = sdkQuery }) {
  const record = process.env.BLANK_RECORD ? f => appendFileSync(process.env.BLANK_RECORD, JSON.stringify(f) + '\n') : () => {};
  const ctx = { resumed: Boolean(resume), effort: effort || null };
  let sessionId = resume ?? null;
  let q = null, live = null, wake = null, turn = false, state = 'idle', usageTimer = null;
  const pending = [];          // user messages Claude Code has not been handed yet
  const background = new Set(); // its background tasks: they keep the thread up
  const waiting = new Map();    // question or permission id -> resolve
  const nudge = () => { const w = wake; wake = null; w?.(); };

  const append = [openingPrompt(), personInstructions([
    // With no setting sources Claude Code reads no CLAUDE.md itself (v1 :347).
    ...globalInstructions({ also: [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'CLAUDE.md')] }),
    ...instructionFiles(ancestors(cwd), ['CLAUDE.md', 'AGENTS.md']),
  ])].filter(Boolean).join('\n\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ANTHROPIC_/.test(k)));
  const permission = m => m === 'auto' ? 'bypassPermissions' : 'default';

  function ask(type, fields, signal) {
    const qid = randomUUID();
    return new Promise(resolve => {
      const done = answer => { if (waiting.delete(qid)) resolve(answer); };
      waiting.set(qid, done);
      signal?.addEventListener('abort', () => { if (waiting.has(qid)) { emit({ type: 'answered', id: qid, answer: null, cancelled: true }); done(null); } }, { once: true });
      emit({ type, id: qid, ...fields });
    });
  }

  async function canUseTool(name, input, { signal, title } = {}) {
    record({ canUseTool: name, input });
    if (name === 'AskUserQuestion' && Array.isArray(input?.questions)) {
      const answer = await ask('question.asked', { questions: input.questions }, signal);
      if (answer == null) return { behavior: 'deny', message: 'The person did not answer.' };
      const answers = typeof answer === 'string' ? { [input.questions[0].question]: answer } : answer;
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }
    if (mode === 'auto') return { behavior: 'allow', updatedInput: input };
    if (mode === 'guarded') {
      const check = needsApproval(name, input);
      if (!check.dangerous) return { behavior: 'allow', updatedInput: input };
      const answer = await ask('permission.asked', { title: `${title || `Run ${name}?`} (${check.reason})`, input, options: ['allow', 'deny'] }, signal);
      return answer === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The person declined.' };
    }
    const answer = await ask('permission.asked', { title: title || `Run ${name}?`, input, options: ['allow', 'deny'] }, signal);
    return answer === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The person declined.' };
  }

  async function* outbound(own, ready) {
    if (!(await ready)) return;
    while (own.on) {
      if (pending.length) { const m = pending.shift(); record({ out: m }); yield m; continue; }
      await new Promise(r => { wake = r; });
    }
  }

  function absorb(msg) {
    record(msg);
    // The conversation's id comes only from conversation frames: SessionStart
    // hooks report another (v1 :444).
    if (msg.session_id && (['assistant', 'user', 'result'].includes(msg.type) || msg.subtype === 'init')) sessionId = msg.session_id;
    if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
      background.clear();
      for (const t of msg.tasks ?? []) if (!t.ambient) background.add(t.task_id);
    }
    if (msg.type === 'system' && msg.subtype === 'task_notification') background.delete(msg.task_id);
    if (msg.type === 'system' && msg.subtype === 'session_state_changed') state = msg.state;
    if (msg.type === 'result') turn = false;
    // Which kernel tools Claude Code loaded, from its first frame.
    if (msg.type === 'system' && msg.subtype === 'init' && Array.isArray(msg.tools)) loaded(msg.tools.filter(n => n.startsWith('mcp__blank__')).map(n => n.slice(12)));
    for (const e of claudeEvents(msg, ctx)) emit(e);
    if (msg.type === 'result') usage(q);
  }

  // Asked when Claude Code starts and after each turn. Its list is the whole list (what Claude Code's own /usage
  // shows for this plan), so a window the plan does not have never appears; missing, slow or changed, it says nothing.
  function usage(current) {
    const ask = current?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof ask !== 'function') return;
    let timer;
    Promise.race([Promise.resolve().then(() => ask.call(current, { skipBehaviors: true })), new Promise((_, no) => { timer = setTimeout(no, 20_000); })])
      .then(a => { const { limits, plan } = claudeUsage(a); for (const e of said(ctx, limits, plan)) emit(e); })
      .catch(() => {}).finally(() => clearTimeout(timer));
  }

  function start() {
    const own = live = { on: true };
    let check;
    const ready = new Promise(r => { check = r; });
    const current = q = query({
      prompt: outbound(own, ready),
      options: {
        cwd, env: { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', DISABLE_DOCTOR_COMMAND: '1' },
        pathToClaudeCodeExecutable: executable() ?? undefined,
        ...(sessionId ? { resume: sessionId } : {}),
        ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code', append },
        settingSources: [], skills: [], disallowedTools: NOISE, strictMcpConfig: true,
        // No claude.ai connectors; no memory of Claude Code's own: the record is the memory.
        settingsDelivery: 'initialize',
        settings: { disableClaudeAiConnectors: true, autoMemoryEnabled: false, autoDreamEnabled: false, enabledPlugins: PLUGINS_OFF },
        // The kernel tools plus any shared user MCPs from ~/.blank/mcp.json.
        ...(() => {
          const all = toHarnessMcps('claude', mcp, mcps, { hubUrl, secret });
          return Object.keys(all).length ? { mcpServers: all } : {};
        })(),
        permissionMode: permission(mode), allowDangerouslySkipPermissions: true,
        // Fast mode: on unless the thread says off. The SDK needs the opt-in per session.
        extraArgs: { 'fast-mode': fast === false ? 'off' : 'on' },
        canUseTool, includePartialMessages: true,
      },
    });
    usage(current);
    clearInterval(usageTimer);
    usageTimer = setInterval(() => { if (q === current && (turn || background.size > 0)) usage(current); }, USAGE_POLL_MS);
    usageTimer.unref?.();
    // Nothing is sent until Claude Code is known to bill the subscription.
    // While waiting on that, ask getSettings() for the harness's effective default effort (only when none was chosen)
    // and supportedModels() for the live model list.
    const settings = !effort ? Promise.resolve(current.getSettings?.()).catch(() => null) : null;
    const listed = typeof current.supportedModels === 'function' ? Promise.resolve(current.supportedModels()).then(claudeModels).catch(() => null) : null;
    Promise.all([Promise.resolve(current.accountInfo?.()), settings, listed]).then(([a, s, m]) => {
      if (s?.applied?.effort) ctx.defaultEffort = s.applied.effort;
      if (m?.length) ctx.models = m;
      if (a === undefined || subscription(a)) return check(true);
      throw new Error(`Claude Code is not using a Claude subscription; nothing was sent. (${JSON.stringify({ ...a, email: undefined, organization: undefined })})`);
    }).catch(e => {
      check(false); pending.length = 0;
      emit({ type: 'notice', level: 'error', text: e.message });
      if (turn) { turn = false; emit({ type: 'turn.ended', reason: 'error', error: e.message }); }
      current.close?.();
    });
    (async () => {
      let failed = null;
      try {
        for await (const msg of current) {
          if (msg.type === 'system' && msg.subtype === 'init' && !ctx.announced) {
            if (!ctx.defaultEffort && settings) {
              const s = await settings;
              if (s?.applied?.effort) ctx.defaultEffort = s.applied.effort;
            }
            if (!ctx.models && listed) {
              const m = await listed;
              if (m?.length) ctx.models = m;
            }
          }
          absorb(msg);
        }
      } catch (e) { failed = e.message; }
      if (q !== current) return;
      clearInterval(usageTimer); usageTimer = null;
      q = null; own.on = false; state = 'idle'; background.clear();
      if (turn) { turn = false; emit({ type: 'turn.ended', reason: 'error', error: failed ?? 'Claude Code stopped' }); }
    })();
  }

  return {
    prompt(blocks) {
      // Mid-turn it is taken at Claude Code's next step, as typing into its terminal is (v1 :305).
      pending.push({ type: 'user', message: { role: 'user', content: blocks.map(toClaude) }, parent_tool_use_id: null, session_id: sessionId ?? '', ...(turn || state !== 'idle' ? { priority: 'next' } : {}) });
      turn = true;
      if (!q) start();
      nudge();
      return { queued: false };
    },
    interrupt() {
      if (!turn && state === 'idle' && !background.size && !waiting.size) return;
      ctx.interrupted = true;
      for (const [qid, done] of waiting) { emit({ type: 'answered', id: qid, answer: null, cancelled: true }); done(null); }
      for (const tid of [...background]) {
        if (q?.stopTask) q.stopTask(tid).catch(() => { background.delete(tid); });
        else background.delete(tid);
      }
      if (turn || state !== 'idle') q?.interrupt().catch(() => {});
    },
    respond(qid, answer) {
      const done = waiting.get(qid);
      if (!done) return;
      emit({ type: 'answered', id: qid, answer });
      done(answer);
    },
    // Each setting goes to the live session now (with none live, the next one starts with it). One the session
    // refuses, or does not answer within ten seconds, is put back as it was and named in what this returns
    // ({ mode: 'why' }): the thread then neither keeps nor reports it. Above all the mode: never "asks before acting"
    // on the page while Claude Code still acts without asking, nor the other way round.
    async set(change) {
      const failed = {};
      const live = async (key, undo, send) => {
        if (!q) return;
        let timer;
        try { await Promise.race([send(q), new Promise((_, no) => { timer = setTimeout(() => no(new Error('Claude Code did not answer')), 10_000); })]); }
        catch (e) { undo(); failed[key] = e?.message ?? String(e); }
        finally { clearTimeout(timer); }
      };
      if (change.model) { const was = model; model = change.model; await live('model', () => { model = was; }, q => q.setModel(model)); }
      if ('effort' in change) { const was = effort; effort = change.effort || null; ctx.effort = effort; await live('effort', () => { effort = was; ctx.effort = was; }, q => q.applyFlagSettings({ effortLevel: effort })); }
      if (change.fast != null) { const was = fast; fast = change.fast; await live('fast', () => { fast = was; }, q => q.applyFlagSettings({ fastMode: fast !== false })); }
      if (change.mode) { const was = mode; mode = change.mode; await live('mode', () => { mode = was; }, q => q.setPermissionMode(permission(mode))); }
      return failed;
    },
    busy: () => turn || pending.length > 0 || state !== 'idle' || background.size > 0 || waiting.size > 0,
    async close() { clearInterval(usageTimer); usageTimer = null; if (live) live.on = false; nudge(); const c = q; q = null; c?.close?.(); },
  };
}
