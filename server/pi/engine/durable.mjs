// The one engine: Pi Durable over one SQLite store, and in it the one conversation, which is the store's root.
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { createRegistry, defineExtension, defineSignal, defineTool, Harness, hook, LiveDoc, ROOT_CONVERSATION_ID, ToolTask } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { bool, obj } from '@earendil-works/pi-schema';
import { needsApproval } from '../tools/guard.mjs';
import { mask } from '../mask.mjs';
import { piCredentials } from './credentials.mjs';
import { available, defaultAgent, defaultFallbackAgent, modelKey, openModels } from './models.mjs';
import { missing } from './found.mjs';
import { helperModels, helperOf, helperResult, helperTask, oneConversation, only, startHelper, stopHelper, textOf, toolTitle } from './helper.mjs';
import { fills, INPUT_KIND, loadCoreState, meter, piView, stateExtension } from './state.mjs';
import { compaction } from './window.mjs';
import { clock, LIMIT, messageUsage, openRooms, SPENT, SUBSCRIPTIONS } from './usage.mjs';

const OWED_KIND = 'blank.owed'; // blank 2 counted here; now only { owed: 0 }, where he stopped a turn. Never shown to a model
const toolName = name => `mcp__blank__${name}`;

const thinkingOf = content => Array.isArray(content)
  ? content.filter(b => b?.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('\n\n') : '';
const splitModel = value => {
  const s = String(value ?? '').trim(), i = s.indexOf('/');
  return i > 0 ? { provider: s.slice(0, i), modelId: s.slice(i + 1) } : null;
};
// His answer to a question about one tool call. It is kept in that call's own task.
const Allow = defineSignal({ name: 'blank.allow', version: 1, schema: obj({ yes: bool() }) });
const MODELS_MS = 5 * 60_000;
const inUse = new Set(); // stores open in this process: one engine each

function defaultModel(agentDir) {
  try {
    const s = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'));
    return s.defaultProvider && s.defaultModel ? `${s.defaultProvider}/${s.defaultModel}` : null;
  } catch { return null; }
}

export function openStore(file, options) {
  return openNodeSqliteStorage(file).then(storage => Harness.open(storage, { ...options, conversationCreated: oneConversation }, ctx));
}

// kernel: { tools(): [{ name, description, inputSchema }], call(name, args) -> { text, image?, mimeType?, error? } }.
// `resume`: there has been a conversation, so an empty store is a loss and not a beginning. `after`: the last `entry`
// the record has; what the store holds beyond it is told again.
// `bare`: no shell, files or programs, and no other model, for the mind or a helper.
// `models`, `prompt` and `subscriptions` are given by tests (scripted models, fixed instructions, made-up limits).
export function createEngine({ root, cwd = root, model, effort, mode = 'auto', emit, resume = false, after, agentDir = defaultAgent, models: givenModels, prompt: givenPrompt, settings = {}, kernel = null, bare = false, subscriptions = givenModels ? {} : SUBSCRIPTIONS, onWarn = () => {} }) {
  const dir = join(root, 'pi-durable'), file = join(dir, 'one.sqlite');
  if (inUse.has(file)) throw new Error('This conversation is already open.');
  inUse.add(file);
  const credentials = givenModels ? null : piCredentials(agentDir, { fallbackDir: defaultFallbackAgent(agentDir) });
  let shared = null, store = null, catalog = null, openingCatalog = null, listed = null, registry = null; // store: the last one opened, for the gate
  let mcpDefs = [], mcpMeta = new Map();
  function ensureCatalog() {
    if (catalog) return Promise.resolve(catalog);
    if (!openingCatalog) {
      openingCatalog = Promise.resolve(givenModels ?? openModels({ agentDir, credentials, onWarn }))
        .then(c => (catalog = c))
        .finally(() => { openingCatalog = null; });
    }
    return openingCatalog;
  }
  const rooms = openRooms(subscriptions, { auth: async provider => (await ensureCatalog()).getAuth(provider) });
  let harness = null, conversation = null, watch = null, active = null, list = [];
  let run = null, pending = 0, epoch = 0, closed = false, lastId = 0, preview = 0, lastError = null, marked = null, toldLimits = '', toldLow = '';
  const queued = new Map();  // State: releases submitted but not yet placed
  let serial = Promise.resolve();
  const enqueue = fn => { const task = serial.then(fn); serial = task.catch(() => {}); return task; };
  const busy = () => !!run || pending > 0;
  const core = loadCoreState({
    async setModel(next) {
      if (!await catalog.checkAuth(next.provider).catch(() => null)) return false;
      await conversation.configure({ model: { provider: next.provider, modelId: next.id } }, ctx);
      active = next;
      return true;
    },
    getThinkingLevel: () => effort ?? null,
  });
  const state = stateExtension(core, () => ({ conversation, model: active, models: catalog, queued }), { without: bare ? ['switch_model'] : [], record: !!kernel?.tools().some(t => t.name === 'record') });

  // blank's modes: `ask` asks before anything but plain reads and answering on a card, `guarded` only before what guard.mjs calls dangerous;
  // both always ask before tools that dispatch other actions, and before a handoff. Any unrecognised mode behaves like `ask`.
  // The call sleeps in the store until his answer reaches it, so a restart loses neither: it asks again under the same id. A helper's calls ask the same way.
  const gate = defineExtension({ name: 'blank-approvals', hooks: [hook(ToolTask, {
    async beforeTool(call, api) {
      if (mode === 'auto') return undefined;
      const mcpInfo = mcpMeta.get(call.name);
      if (mcpInfo) {
        if (mcpInfo.readOnly) return undefined;
        const said = await api.readSignal(Allow, 'answer', ctx);
        if (said) return said.value?.yes ? undefined : { block: 'Denied by user' };
        const helper = await helperOf(store, api.conversationId, ctx);
        emit({ type: 'permission.asked', id: `allow-${api.taskId}`, ...(helper ? { helper } : {}),
          wants: `use ${mcpInfo.toolName} on ${mcpInfo.serverName}`,
          why: 'It can send, buy, delete or change something outside blank.',
          detail: mask(JSON.stringify(call.arguments ?? {})).slice(0, 4000) });
        return { sleep: { signals: [Allow.key('answer')] } };
      }
      const name = call.name.replace(/^mcp__blank__/, ''), input = call.arguments ?? {};
      const check = needsApproval(call.name, input);
      const indirect = { browser: 'It works in your browser.', mcp_call: 'It uses a tool outside blank.', codemode: 'It is a small program that can use the other tools.' }[name];
      const switching = name === 'switch_model' && input.target;
      if (!check.dangerous && !indirect && !switching && (mode === 'guarded' || /^(read|ls|find|grep|mcp__blank__(card|keep|record|look|known|setup|mcp))$/.test(call.name))) return undefined;
      const said = await api.readSignal(Allow, 'answer', ctx);
      if (said) return said.value?.yes ? undefined : { block: 'Denied by user' };
      const helper = await helperOf(store, api.conversationId, ctx);
      emit({ type: 'permission.asked', id: `allow-${api.taskId}`, ...(helper ? { helper } : {}),
        wants: switching ? `move this whole conversation to ${input.target}` : name === 'bash' ? 'run a command'
          : /^(write|edit)$/.test(name) ? 'change a file' : name === 'read' ? 'read a file' : `use ${name.replaceAll('_', ' ')}`,
        why: check.reason ?? indirect ?? null, detail: String(input.command ?? input.path ?? JSON.stringify(input)).slice(0, 4000) });
      return { sleep: { signals: [Allow.key('answer')] } };
    },
  })] });

  function buildMcpExtension(defs = []) {
    const nextMeta = new Map();
    const tools = defs.map(d => {
      nextMeta.set(d.fullName, { serverName: d.serverName, toolName: d.toolName, readOnly: Boolean(d.readOnly) });
      return defineTool({
        name: d.fullName,
        description: d.description ?? d.toolName,
        parameters: d.inputSchema?.type === 'object' ? d.inputSchema : { type: 'object', properties: {} },
        async execute(args) {
          const r = await d.execute(args ?? {});
          return { output: [{ type: 'text', text: String(r.text ?? '') }], ...(r.isError ? { isError: true } : {}) };
        },
      });
    });
    mcpMeta = nextMeta;
    return defineExtension({ name: 'blank-mcp', tools });
  }

  // blank's tools, under the names the transcript has always had them by: mcp__blank__<tool>.
  const kernelExtension = defineExtension({ name: 'blank-kernel', tools: (kernel?.tools() ?? []).map(t => defineTool({
    name: toolName(t.name), description: t.description ?? t.name,
    parameters: t.inputSchema?.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    async execute(args) {
      const r = await kernel.call(t.name, args ?? {});
      return { output: [{ type: 'text', text: String(r.text ?? '') }, ...(r.image ? [{ type: 'image', data: r.image, mimeType: r.mimeType ?? 'image/png' }] : [])], ...(r.error ? { isError: true } : {}) };
    },
  })) });
  const coding = only(CodingTools), sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 }), codemode = only(createCodemodeExtension({ sandbox }));
  const working = bare ? [] : [codemode, coding];
  const Helper = helperTask([...working, gate]);

  async function models() {
    await ensureCatalog();
    if (!listed || Date.now() - listed.at > MODELS_MS) listed = { at: Date.now(), list: await available(catalog, { onWarn }) };
    return listed.list;
  }

  function connect() {
    if (shared) return shared;
    const promise = (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await models();
      registry = createRegistry();
      for (const ext of [...working, state, gate, kernelExtension, buildMcpExtension(mcpDefs), defineExtension({ name: 'blank-helpers', tasks: [Helper] })]) registry.install(ext);
      const known = helperModels(catalog);
      const harness = store = await openStore(file, {
        models: known, registry, settings: { ...settings, compaction: { ...compaction(known), ...settings.compaction } },
        env: target => new NodeExecutionEnv({ cwd: target.cwd ?? cwd, ...(process.env.BLANK_COMMANDS && { shellPath: join(import.meta.dirname, '../tools/shell') }) }),
        onReport: report => { if (['storage_failed', 'task_faulted'].includes(report.kind)) onWarn(`Pi Durable ${report.kind}: ${report.error?.message ?? report.error}`); },
      });
      harness.closed.then(end => {
        if (shared !== promise) return;
        shared = null;
        lost(end.kind === 'failed' ? end.error : null);
      });
      return harness;
    })();
    promise.catch(() => { if (shared === promise) shared = null; });
    return shared = promise;
  }

  function clearPreview() {
    if (preview) emit({ type: 'message.delta', text: null });
    preview = 0;
  }

  function absorbEntry(e) {
    if (e.id <= lastId) return;
    lastId = e.id;
    const m = e.model?.[0];
    if (e.kind === 'pi.compaction') return emit({ type: 'compaction' });
    if (e.kind === 'pi.tool-result' && m) {
      // switch_model changed the conversation's model: it counts only once the destination has answered.
      if (run && m.toolName === 'switch_model' && !m.isError && m.details?.target && m.details.previous) run.handoff = m.details;
      return emit({ type: 'tool.ended', id: m.toolCallId ?? m.toolName ?? 'tool', status: m.isError ? 'error' : 'ok' });
    }
    if (e.kind !== 'pi.assistant' || !m) return;
    const failed = ['error', 'aborted'].includes(m.stopReason);
    lastError = failed ? (m.errorMessage ?? null) : null;
    const thinking = thinkingOf(m.content), text = textOf(m.content);
    const calls = Array.isArray(m.content) ? m.content.filter(b => b?.type === 'toolCall') : [];
    if (failed) clearPreview();
    preview = 0;
    if (!failed && run?.handoff) {
      model = run.handoff.target;
      effort = run.handoff.effort ?? effort;
      run.handoff = null;
      emit({ type: 'model.selected', model, effort });
    }
    if (thinking) emit({ type: 'thinking', text: thinking });
    if (text && !failed) {
      const by = m.provider && m.model ? `${m.provider}/${m.model}` : null;
      emit({ type: 'message', role: 'assistant', text, ...(by ? { model: by } : {}), ...(calls.length ? { interim: true } : {}) });
    }
    const usage = messageUsage(m);
    if (usage?.quota && run) run.quota = usage;
    if (usage?.limits) rooms.heard(m.provider, usage.limits);
    if (usage) emit({ ...usage, entry: e.id });
    if (!failed) for (const c of calls) emit({ type: 'tool.started', id: c.id ?? c.name, name: String(c.name || 'tool'), title: toolTitle(String(c.name || 'tool'), c.arguments) });
  }

  // The partial answer Durable keeps in `pi.live`, as text deltas.
  function absorbLive(live) {
    const partial = live?.generation?.message;
    if (!partial || !run) return;
    const text = textOf(partial.content);
    if (text.length < preview) clearPreview();
    if (text.length > preview) { emit({ type: 'message.delta', text: text.slice(preview) }); preview = text.length; }
  }

  // Everything committed since the last entry seen, read straight from storage: a turn never ends on a watch that lags.
  async function drain() {
    for (let cursor; ;) {
      const page = await conversation.entries({ order: 'ascending', minEntryId: lastId + 1 }, 200, cursor, ctx);
      for (const e of page.items) absorbEntry(e);
      if (!(cursor = page.next)) break;
    }
  }

  function finish(end) {
    if (end.reason !== 'done') clearPreview();
    preview = 0;
    run = null;
    if (end.reason === 'interrupted') marked = conversation?.submit({ type: 'write', entry: { kind: OWED_KIND, data: { owed: 0 } } }, ctx).catch(() => {}); // he wants no answer
    if (end.reason === 'done' && here()) rooms.answered(here());
    emit({ type: 'turn.ended', ...end, entry: lastId });
  }

  async function disconnect() {
    const oldWatch = watch;
    harness = conversation = watch = null;
    await oldWatch?.stop().catch(() => {});
  }

  // The store closed under the conversation.
  function lost(error) {
    if (closed || !conversation) return;
    if (busy()) return fail(error);
    epoch++;
    void disconnect();
  }

  function fail(error) {
    epoch++;
    pending = 0;
    void disconnect();
    finish({ reason: 'error', error: error?.message || 'Pi Durable stopped. Check for completed actions before retrying.' });
  }

  // Subscriptions run out (usage.mjs). Everything here is plain code: it has to work when no model can.
  const nameOf = m => String(catalog.getModel(m.provider, m.id)?.name ?? m.id).replace(/ \(.*\)$/, '').replace(/^Claude /, '');
  const whoOf = m => [nameOf(m), rooms.service(m.provider)].filter(Boolean).join(' on ');
  const spanOf = w => w.name.replace(/^Week/, 'week');
  const here = () => { const m = splitModel(model); return active ?? (m && { provider: m.provider, id: m.modelId }); };
  const budgetOf = m => { const size = catalog.getModel(m.provider, m.id)?.contextWindow ?? 0; return Math.max(0, Math.min(Math.floor(size * 0.8), size - 16384)); }; // as switch_model has it
  const k = n => `${Math.round(n / 1000)}k`;
  const sizeNow = async () => (await piView(conversation, ctx, { model: active, meterOnly: true })).usage.tokens ?? 0;
  const whyOf = (m, r) => r.busy ? `${nameOf(m)} is too busy` : r.state === 'low' ? `${nameOf(m)} has ${Math.round((1 - r.tight.used) * 100)}% of its ${spanOf(r.tight)} left`
    : `${nameOf(m)} has run out${r.back ? `, back ${clock(r.back)}` : ''}`;
  const shutOf = r => r.busy ? `Too busy, tried again ${clock(r.again)}` : `Used up${r.back ? `, back ${clock(r.back)}` : ''}`;

  // Who takes the next turn: null to go on as things are, { to } to move, { text, resets } when nothing can answer.
  async function choose(tokens, { fresh = false } = {}) {
    const from = here();
    if (!from) return null;
    await rooms.read(from, { fresh });
    const now = rooms.room(from);
    if (['room', 'unknown'].includes(now.state)) return null;
    const others = rooms.drivers().filter(m => modelKey(m) !== modelKey(from));
    await Promise.all(others.map(m => rooms.read(m, { fresh: true })));
    const signedIn = (await models()).map(([key]) => key), can = [], unread = [], said = [whyOf(from, now)], backs = [now];
    for (const m of others) {
      const r = rooms.room(m);
      if (!signedIn.includes(modelKey(m)) || !await catalog.checkAuth(m.provider).catch(() => null)) said.push(`${nameOf(m)} is not signed in`);
      else if (tokens > budgetOf(m)) said.push(`this conversation is too large for ${nameOf(m)} (${k(tokens)} tokens, it takes ${k(budgetOf(m))})`);
      else if (r.state === 'room') can.push({ m, left: r.left });
      else if (r.state === 'unknown') { unread.push(m); said.push(`what ${nameOf(m)} has left could not be read`); }
      else { said.push(whyOf(m, r)); backs.push(r); }
    }
    if (can.length) return { to: can.sort((a, b) => b.left - a.left)[0].m, why: said[0] };
    if (now.state === 'low') { // the last of it is still his to use, and moving to another that is as empty helps nobody
      const about = `${modelKey(from)} ${now.back}`;
      if (toldLow !== about) emit({ type: 'notice', level: 'warn', text: `Staying on ${whoOf(from)} until it runs out: ${said.join('; ')}.` });
      toldLow = about;
      return null;
    }
    if (unread.length) return { to: unread[0], why: said[0] }; // better tried than locked out; it is tried once
    const first = backs.filter(r => r.again > Date.now()).sort((a, b) => a.again - b.again)[0], resets = first?.again ?? null;
    return { resets, text: `Nothing can answer right now: ${said.join('; ')}. Your messages are kept${resets ? ` and will be ${first.back ? 'answered' : 'tried again'} ${clock(resets)}` : ', but no reset time is known'}.` };
  }

  async function moveTo({ to, why }) {
    await conversation.configure({ model: { provider: to.provider, modelId: to.id } }, ctx);
    active = catalog.getModel(to.provider, to.id);
    model = modelKey(to);
    emit({ type: 'model.selected', model, effort });
    emit({ type: 'notice', level: 'info', text: `Now on ${whoOf(to)}: ${why}.` });
  }

  // The model's own plan and what is left of it, beside State's meter.
  async function planLine(tokens) {
    const m = here();
    if (!m || !rooms.known(m.provider)) return null;
    const r = rooms.room(m), others = rooms.drivers().filter(o => o.provider !== m.provider && catalog.getModel(o.provider, o.id));
    const told = JSON.stringify([m.provider, r.plan, r.windows]);
    if (r.windows.length && told !== toldLimits) emit({ type: 'usage', provider: m.provider, limits: r.windows, ...(r.plan ? { plan: r.plan } : {}) });
    toldLimits = told;
    const left = r.windows.map(w => `${Math.round((1 - w.used) * 100)}% of its ${spanOf(w)}${w.resets ? ` (resets ${clock(w.resets)})` : ''}`).join(', ');
    const tight = others.length && others.every(o => tokens > budgetOf(o))
      ? ` If this runs out the conversation cannot move to ${others.map(nameOf).join(' or ')}: it is ~${k(tokens)} tokens and must be under ${k(Math.max(...others.map(budgetOf)))}. Release finished work.` : '';
    return `[You are ${whoOf(m)}. Left: ${left || 'could not be read just now'}.${tight}]`;
  }
  // Said while the last turn ran, and first heard now: nothing was begun for them.
  const batchLine = n => `[From blank, not the person: ${n === 1 ? 'the message' : `the ${n} messages`} before this came while you worked, and ${n === 1 ? 'is' : 'are'} new to you. Answer all of it in this turn, as one conversation.]`;
  const owedLine = n => n ? `[From blank, not the person: ${n === 1 ? 'the message' : `the ${n} messages`} before this got no answer. Answer ${n === 1 ? 'it' : 'every one of them'} now. Tool actions shown above already happened; do not repeat them. One shown as interrupted may have happened in part: look before doing it again.]` : null;

  // How many messages the conversation holds since the last answer. Read from it, so no crash can make it wrong.
  async function owed() {
    await marked;
    for (let n = 0, cursor; ;) {
      const page = await conversation.entries({ order: 'descending' }, 100, cursor, ctx);
      for (const e of page.items) {
        if (e.kind === OWED_KIND && !e.data?.owed) return n;
        if (e.kind === 'pi.assistant' && !['error', 'aborted', 'toolUse'].includes(e.model?.[0]?.stopReason)) return n;
        if (e.kind === INPUT_KIND && e.data?.author !== 'SYSTEM') n++;
      }
      if (!(cursor = page.next)) return n;
    }
  }

  // Every other model he is signed in to that can hold this conversation, the likeliest first.
  async function others() {
    const tokens = await sizeNow(), usual = defaultModel(agentDir), drivers = rooms.drivers().map(modelKey), now = modelKey(here());
    const rank = id => id === usual ? 0 : drivers.includes(id) ? 1 : 2;
    return (await models()).flatMap(([id]) => {
      const { provider, modelId } = splitModel(id), m = { provider, id: modelId };
      if (id === now || tokens > budgetOf(m) || rooms.room(m).state === 'empty') return [];
      return [{ id, name: `${nameOf(m)} on ${rooms.service(provider) || (catalog.getProvider(provider)?.name ?? provider)}` }];
    }).sort((a, b) => rank(a.id) - rank(b.id));
  }

  async function endOnLimit(turn, { error, resets, text }) {
    if (text) emit({ type: 'notice', level: 'warn', text });
    const choices = await others();
    if (run !== turn) return;
    const back = resets > Date.now() ? resets : null;
    text ??= `${nameOf(here())} cannot answer right now${back ? `, back ${clock(back)}` : ''}. Your messages are kept${back ? ` and will be answered ${clock(back)}` : ', but it is not known when it is back; say anything to try again'}.`;
    emit({ type: 'usage', limit: true, resets: back });
    finish({ reason: 'limit', error, ...(back ? { resets: back } : {}), text, choices });
  }

  // Asks a model with room, or ends the turn on the limit with everything kept. `prompt` is what is new; without it
  // the words are in the conversation already, and only the answer is missing.
  async function ask(turn, at, prompt, error) {
    const stands = () => run === turn && !!conversation;
    const next = await choose(await sizeNow() + Math.ceil((prompt?.text.length ?? 0) / 4));
    if (!stands()) return;
    if (next?.text || at !== epoch) {
      if (prompt) await keep(prompt.id, prompt);
      await conversation.waitForIdle(ctx); // words still queued from a failed turn are placed with it
      await drain();
      if (stands()) at !== epoch ? finish({ reason: 'interrupted' }) : await endOnLimit(turn, { error: error ?? next.text, ...next });
      return;
    }
    if (next) await moveTo(next);
    const { content, entry, id } = prompt ?? compose([{ type: 'text', text: owedLine(await owed() || 1) }], { author: 'SYSTEM' });
    const view = await piView(conversation, ctx, { model: active, meterOnly: true });
    const lines = [meter(core, view), await planLine(view.usage.tokens ?? 0), prompt && (n => n && n <= (turn.fresh ?? 0) ? batchLine(n) : owedLine(n))(await owed())].filter(Boolean);
    if (!stands()) return;
    if (at !== epoch) return ask(turn, at, prompt);
    Object.assign(turn, { ending: false, quota: null });
    const submission = await conversation.submit({ type: 'input', ...(id ? { requestId: id } : {}), content: [...content, ...lines.map(text => ({ type: 'text', text }))], entry, whenBusy: 'steer' }, ctx);
    follow(turn, submission);
  }
  const follow = (turn, submission) => { submission.wait(ctx).then(record => settled(turn, record), e => { if (run === turn) fail(e); }); };

  // A turn ended on a limit: the same turn goes on with a model that has room. What it already did stays done. One that
  // refused is not asked again before its time, so each is asked once at most.
  async function afterLimit(turn, at, { asked, error }) {
    await conversation.waitForIdle(ctx); // his words may have reached the conversation as it stopped
    if (!asked || !rooms.drivers().length) return at === epoch ? endOnLimit(turn, { error, resets: turn.quota?.resets }) : finish({ reason: 'interrupted' });
    await rooms.read(asked, { fresh: true });
    if (SPENT.test(error) || ['low', 'empty'].includes(rooms.room(asked).state)) rooms.refuse(asked, turn.quota?.resets);
    else rooms.pause(asked);
    await ask(turn, at, null, error);
  }

  async function open() {
    if (conversation) return;
    if (closed) throw new Error('This conversation is closed.');
    // Never replace a lost conversation (and its State) with a blank one behind his back, and leave every file as it is.
    const lack = !shared && (resume || existsSync(file)) && missing(file, resume ? ROOT_CONVERSATION_ID : undefined);
    if (lack) throw new Error(lack);
    const store = await connect();
    list = await models();
    const want = splitModel(model) ?? splitModel(defaultModel(agentDir)) ?? splitModel(list[0]?.[0]);
    if (!want) throw new Error('No Pi model is signed in. Sign in to a provider.');
    const instructions = givenPrompt ?? 'Use the available tools for cards and opens. Only a window report can confirm what is visible.';
    const agent = { model: want, cwd, instructions };
    const found = await store.root(ctx, { agent });
    await found.configure({ ...agent, ...(effort ? { thinkingLevel: effort } : {}) }, ctx);
    harness = store;
    conversation = found;
    active = catalog.getModel(want.provider, want.modelId) ?? null;
    const resolved = await conversation.agent(ctx);
    watch = await conversation.watch(ctx, { min: 200, max: 400 });
    lastId ||= after ?? watch.value.entries.at(-1)?.id ?? 0;
    const recent = (await conversation.entries({ order: 'descending' }, 200, undefined, ctx)).items;
    // What a provider last said is left still counts after a restart.
    for (const e of recent.toReversed()) {
      const m = e.kind === 'pi.assistant' && e.model?.[0], said = m && messageUsage(m)?.limits;
      if (said) rooms.heard(m.provider, said, m.timestamp);
    }
    emit({ type: 'engine.started', model: modelKey({ provider: want.provider, id: want.modelId }), cwd, models: list, entry: lastId,
      defaultEffort: effort || resolved.thinkingLevel, efforts: active ? getSupportedThinkingLevels(active) : [], ...(resume ? { resumed: true } : {}) });
    effort ||= resolved.thinkingLevel;
    resume = true;
    const mine = watch;
    watch.start(call => {
      if (call.kind !== 'value' || watch !== mine || !run) return; // between turns nobody is told; the next one drains
      for (const e of call.value.entries) absorbEntry(e);
      absorbLive(call.value.docs['pi.live']);
    });
  }

  // Opens the conversation now, and says whether a cut-off turn is carrying on from its last committed step. Nothing
  // already done is done twice; a tool that was running and cannot be replayed is reported to the model as interrupted.
  async function carryOn() {
    if (closed || run) return false;
    await open();
    await drain();
    const cut = (await harness.snapshot(LiveDoc, conversation.id, ctx))?.run;
    if (cut) {
      const turn = run = { resumed: true };
      emit({ type: 'notice', level: 'info', text: 'Carrying on the turn that was cut off. Nothing already done is repeated.' });
      harness.resume();
      const inputs = (await Promise.all(cut.inputs.map(sid => harness.submission(sid, ctx)))).filter(Boolean);
      if (inputs.length) for (const sub of inputs) follow(turn, sub);
      else conversation.waitForIdle(ctx).then(() => settled(turn, { status: 'done' }), e => { if (run === turn) fail(e); });
      return true;
    }
    return false;
  }

  // One settled submission of a run. The run is over once the conversation is idle; the first to see that ends it.
  async function settled(turn, record) {
    let over;
    try {
      // Words on their way into this turn belong to it.
      for (let last; ;) { last = turn.placing; await last; await conversation?.waitForIdle(ctx); if (last === turn.placing) break; }
      if (run !== turn || turn.ending || !conversation) return;
      turn.ending = true; // a steer settles with its turn: only the first of them ends it
      turn.over = new Promise(ok => { over = ok; }); // and what comes now is a turn of its own
      await drain();
      const view = await piView(conversation, ctx, { model: active, meterOnly: true });
      if (view.usage.tokens && view.usage.contextWindow) emit({ type: 'usage', context: { used: view.usage.tokens, size: view.usage.contextWindow } });
      // Who was asked this turn, before a failed handoff puts the old model back: a limit is that provider's.
      const asked = here();
      if (turn.handoff) {
        // The destination never answered: this conversation goes back to the model it came from. Nothing is replayed.
        const { target, previous } = turn.handoff;
        turn.handoff = null;
        const back = splitModel(previous);
        await conversation.configure({ model: back }, ctx);
        active = catalog.getModel(back.provider, back.modelId) ?? active;
        model = previous;
        emit({ type: 'model.selected', model, effort });
        emit({ type: 'notice', level: 'warn', text: `Handoff to ${target} did not complete. Next message uses ${model}.` });
      }
      if (record.status === 'done') return finish({ reason: 'done' });
      if (record.reason === 'aborted') return finish({ reason: 'interrupted' });
      const live = await harness.snapshot(LiveDoc, conversation.id, ctx);
      const error = live?.runFailure?.detail || lastError || `Pi could not finish this turn (${record.reason ?? 'unanswered'})`;
      // The provider's own words go with it: which allowance ran out, and what it suggests.
      if (LIMIT.test(error)) {
        // A limit that came without a failed answer of its own is still the asked model's provider speaking.
        if (asked && !turn.quota) emit({ type: 'usage', provider: asked.provider, quota: error });
        return await afterLimit(turn, epoch, { asked, error });
      }
      finish({ reason: 'error', error });
    } catch (e) { if (run === turn) fail(e); }
    finally { over?.(); }
  }

  // One prompt as the transcript has it: what blank says ahead of his words, his words, and his uploads.
  function compose(blocks, { author = 'USER', first = 0, count = blocks.length, answerStart = 0 } = {}) {
    const words = part => part.filter(b => b.type !== 'image').map(b => b.text).filter(Boolean).join('\n\n');
    const prefix = words(blocks.slice(0, first));
    const said = words(blocks.slice(first, first + count));
    const uploads = words(blocks.slice(first + count));
    const text = [prefix, said, uploads].filter(Boolean).join('\n\n');
    const start = prefix ? prefix.length + (said || uploads ? 2 : 0) : 0;
    return { author, text, entry: { kind: INPUT_KIND, data: { author, start, length: said.length, ...(answerStart ? { answerStart } : {}) } },
      content: [{ type: 'text', text }, ...blocks.filter(b => b.type === 'image').map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))] };
  }
  // His words go into the conversation, and nothing is sent.
  const keep = (id, { content, entry }) => conversation.submit({ type: 'write', ...(id ? { requestId: `${id}:kept` } : {}),
    entry: { ...entry, model: [{ role: 'user', content, timestamp: Date.now() }] } }, ctx);
  // What already happened to the prompt with this number: `answered`, `asked` (a model is at it, or about to be), `kept`
  // (its words are in the conversation and have no answer), or `new`. Everything done with a prompt starts from this.
  const fate = id => harness.commit(async tx => {
    const asked = await tx.submissionByRequest(ROOT_CONVERSATION_ID, id);
    if (asked?.status === 'done') return 'answered';
    if (['queued', 'placed'].includes(asked?.status)) return 'asked';
    return asked?.entry !== undefined || await tx.submissionByRequest(ROOT_CONVERSATION_ID, `${id}:kept`) ? 'kept' : 'new';
  }, ctx);

  return {
    busy, models,
    setMcpTools(defs = []) {
      mcpDefs = Array.isArray(defs) ? defs : [];
      const ext = buildMcpExtension(mcpDefs);
      if (registry) registry.install(ext);
    },
    model: () => active && modelKey(active),
    // Every signed-in model; `no` is why one cannot take this conversation now.
    async look() {
      const list = await models(), now = here(), usual = [...rooms.drivers().map(modelKey), defaultModel(agentDir)];
      const filled = conversation && active ? await fills(conversation, ctx, active) : { used: null, images: false };
      return { model: now && modelKey(now),
        models: list.map(([id]) => {
          const { provider, modelId } = splitModel(id), m = { provider, id: modelId }, known = catalog.getModel(provider, modelId), r = rooms.room(m);
          return { id, name: nameOf({ provider, id: modelId }), provider, service: rooms.service(provider) || String(catalog.getProvider(provider)?.name ?? provider).replace(/ \(.*\)$/, ''),
            usual: usual.includes(id),
            no: filled.used > budgetOf(m) ? 'Too small for this conversation' : filled.images && !known?.input?.includes('image') ? 'Cannot see the pictures in it' : r.state === 'empty' ? shutOf(r) : null };
        }) };
    },
    // What is left of each subscription, read again where it can be: [{ provider, windows }].
    async left() {
      const all = rooms.drivers();
      if (all.some(m => subscriptions[m.provider]?.read)) await ensureCatalog().catch(() => null);
      await Promise.all(all.map(m => rooms.read(m)));
      return all.map(m => ({ provider: m.provider, windows: rooms.room(m).windows }));
    },
    // Opens the conversation, or rejects with why it cannot be opened, in words for him.
    ready: () => enqueue(() => open().catch(e => { void disconnect(); throw e; })),
    // With `id`, only when that turn is the one that has this prompt. If not, the prompt still has to be said.
    carryOn: id => enqueue(async () => await carryOn() && (!id || !!await harness.commit(tx => tx.submissionByRequest(ROOT_CONVERSATION_ID, id), ctx)))
      .catch(() => { void disconnect(); return false; }),
    // Hands work to the helper with this id, once. Resolves when it is stored; `result` is { status, text }.
    async help(id, brief) {
      await enqueue(() => open().catch(e => { void disconnect(); throw e; }));
      const store = harness, task = await startHelper(store, Helper, id, brief, ctx);
      const result = helperResult(store, task, ctx);
      result.catch(() => {});
      return { result };
    },
    // Stops it and what it is running; its `result` then says what it had finished. False: there is no such helper.
    async stop(id) {
      await enqueue(() => open());
      return stopHelper(harness, id, ctx);
    },
    // `id` names the prompt in the record. One the store already has is waited for, never asked again.
    // `before`: earlier ones without an answer, [{ blocks, input, id }]. Those the store never got are put in ahead of it.
    // `waited`: said while the last turn ran, and not left over from one that broke off.
    prompt(blocks, { input, id, before = [] } = {}) {
      if (closed) return Promise.resolve(false);
      const waits = busy(), at = epoch;
      pending++;
      const task = enqueue(async () => {
        while (run?.ending) await run.over;
        if (closed || at !== epoch) return false;
        const steering = !!run;
        if (!run) run = {};
        pending--;
        const turn = run;
        let stored = false, placed;
        if (steering) turn.placing = new Promise(ok => { placed = ok; });
        try {
          await open();
          if (turn !== run || at !== epoch) return false;
          for (const old of before) if (await fate(old.id) === 'new') { await keep(old.id, compose(old.blocks, old.input)); if (old.waited) turn.fresh = (turn.fresh ?? 0) + 1; }
          const words = { id, ...compose(blocks, input) }, was = id ? await fate(id) : 'new';
          if (turn !== run || !conversation) return false;
          stored = was !== 'new';
          if (steering || was === 'asked') {
            if (was === 'answered' || was === 'kept') return true; // the turn that is running has it in front of it
            const submission = await conversation.submit({ type: 'input', ...(id ? { requestId: id } : {}), content: words.content, entry: words.entry, whenBusy: 'steer' }, ctx);
            follow(turn, submission);
          } else if (was === 'answered') {
            await drain(); // the record may have missed it
            if (turn === run) finish({ reason: 'done' });
          } else {
            if (words.author !== 'SYSTEM') rooms.retry();
            await ask(turn, at, was === 'kept' ? null : words);
          }
          return true;
        } catch (e) {
          if (at !== epoch) return stored;
          if (steering) emit({ type: 'notice', level: 'warn', text: `Pi rejected the steering message: ${e.message}` });
          else if (run === turn) fail(e);
          return stored;
        } finally { placed?.(); }
      });
      return Object.assign(task, { queued: waits, steering: waits });
    },
    async interrupt() {
      if (!busy()) return;
      epoch++;
      pending = 0;
      if (!conversation) { await disconnect(); return finish({ reason: 'interrupted' }); }
      const turn = run;
      await conversation.abort(ctx).catch(e => { if (run === turn) fail(e); });
    },
    // What has no answer needs none: the next turn is not told to make up for it.
    letGo() { marked = conversation?.submit({ type: 'write', entry: { kind: OWED_KIND, data: { owed: 0 } } }, ctx).catch(() => {}); },
    // His answer to `permission.asked`. False: nothing waits for it any more.
    async respond(id, yes) {
      await enqueue(() => open());
      return ['delivered', 'duplicate'].includes(await harness.signal(Number(id.slice('allow-'.length)), Allow, 'answer', { yes }, ctx));
    },
    set(patch) {
      const keys = ['model', 'effort', 'mode'].filter(k => k in patch);
      if (busy()) return Object.fromEntries(keys.map(k => [k, 'Wait for the turn to finish']));
      return enqueue(async () => {
        const rejected = {};
        if ('model' in patch && patch.model) {
          try {
            const want = splitModel(patch.model);
            if (!want || !(await models()).some(([k]) => k === patch.model)) throw new Error(`Unknown model: ${patch.model}`);
            if (conversation) {
              await conversation.configure({ model: want }, ctx);
              active = catalog.getModel(want.provider, want.modelId) ?? active;
            }
            rooms.allow({ provider: want.provider, id: want.modelId });
            model = patch.model;
            emit({ type: 'model.selected', model, effort });
          } catch (e) { rejected.model = e.message; }
        } else if ('model' in patch) model = patch.model;
        if ('effort' in patch) {
          try {
            if (conversation && patch.effort) await conversation.configure({ thinkingLevel: patch.effort }, ctx);
            effort = patch.effort;
          } catch (e) { rejected.effort = e.message; }
        }
        if ('mode' in patch && patch.mode !== undefined) mode = patch.mode; // read at each tool call
        return rejected;
      });
    },
    // A running turn stays in the store, cut off, and so does a helper; both carry on when it is next opened.
    async close() {
      closed = true;
      epoch++;
      pending = 0;
      run = null;
      const was = shared;
      shared = null;
      await disconnect();
      await (await was?.catch(() => null))?.close(ctx).catch(() => {});
      await sandbox.close();
      inUse.delete(file);
    },
  };
}
