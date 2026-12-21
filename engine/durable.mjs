// Pi Durable, inside Blank's existing thread worker. Each worker owns its SQLite
// store; the stable pointer in meta.session selects a conversation in that store.
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { createRegistry, defineExtension, defineTool, Harness, hook, LiveDoc, ToolTask } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { root as defaultRoot, validId } from '../home.mjs';
import { needsApproval } from '../harness/guard.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from '../harness/instructions.mjs';
import { piCredentials } from './credentials.mjs';
import { available, defaultAgent, modelKey, openModels } from './models.mjs';
import { loadCoreState, meter, piView, stateExtensions } from './state.mjs';
import { importPi, readPiBranch } from './import-pi.mjs';
import { LIMIT, messageUsage } from './usage.mjs';

export const SESSION = 'pi-durable:';
export const toolName = name => `mcp__blank__${name}`;

const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('') : '';
const thinkingOf = content => Array.isArray(content)
  ? content.filter(b => b?.type === 'thinking' && typeof b.thinking === 'string').map(b => b.thinking).join('\n\n') : '';
const toolTitle = (name, args) => {
  if (!args || typeof args !== 'object') return name;
  for (const [key, prefix] of [['command', ''], ['path', `${name} `], ['pattern', `${name} `]]) {
    if (typeof args[key] === 'string' && args[key].trim()) return prefix + args[key].trim();
  }
  return name;
};
const splitModel = value => {
  const s = String(value ?? '').trim(), i = s.indexOf('/');
  return i > 0 ? { provider: s.slice(0, i), modelId: s.slice(i + 1) } : null;
};
const MODELS_MS = 5 * 60_000;

function defaultModel(agentDir) {
  try {
    const s = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'));
    return s.defaultProvider && s.defaultModel ? `${s.defaultProvider}/${s.defaultModel}` : null;
  } catch { return null; }
}

// kernel: { tools(): [{ name, description, inputSchema }], call(thread, name, args) -> { text, image?, error? } }.
// `models` and `prompt` are given by tests (a scripted model, fixed instructions).
export function createEngine({ root = defaultRoot, store = 'blank', agentDir = defaultAgent, models: givenModels, prompt: givenPrompt, settings = {}, kernel = null, onWarn = () => {} } = {}) {
  if (!validId(store)) throw new Error('Invalid Pi store');
  const dir = join(root, 'pi-durable'), file = join(dir, `${store}.sqlite`);
  const credentials = givenModels ? null : piCredentials(agentDir);
  const byConversation = new Map(); // conversation id -> that thread's session
  const open = new Set();
  let shared = null, catalog = null, listed = null, asks = 0;

  const of = id => { const s = byConversation.get(id); if (!s) throw new Error('This conversation belongs to no open blank thread.'); return s; };
  const shape = loadCoreState({ handoff: true });
  const state = stateExtensions(shape, id => of(id).host());

  // blank's modes: `ask` asks before anything but plain reads, `guarded` only before what guard.mjs calls dangerous;
  // both always ask before tools that dispatch other actions, and before a handoff. The question waits in this
  // process (blank's own permission card answers it); a restart asks it again.
  const gate = defineExtension({ name: 'blank-approvals', hooks: [hook(ToolTask, {
    async beforeTool(call, api) {
      const s = of(api.conversationId);
      const mode = s.mode();
      if (mode !== 'ask' && mode !== 'guarded') return undefined;
      const name = call.name, input = call.arguments;
      const check = needsApproval(name, input);
      const indirect = /^(?:mcp__blank__)?(?:browser|mcp_call|codemode)$/.test(name);
      const switching = name === 'switch_model' && input?.target;
      if (!check.dangerous && !indirect && !switching && (mode === 'guarded' || /^(read|ls|find|grep)$/.test(name))) return undefined;
      const summary = input?.command || input?.path || JSON.stringify(input ?? {}).slice(0, 1000);
      const title = switching ? `Send this working context to ${input.target}?` : `Allow ${name}?`;
      return await s.approve(`approve-${++asks}-${call.id ?? name}`, [title, summary].filter(Boolean).join(' — ')) ? undefined : { block: 'Denied by user' };
    },
  })] });

  // blank's tools and the plugins' tools, under the names every harness has offered them by: mcp__blank__<tool>.
  const kernelExtension = () => defineExtension({ name: 'blank-kernel', tools: (kernel?.tools() ?? []).map(t => defineTool({
    name: toolName(t.name), description: t.description ?? t.name,
    parameters: t.inputSchema?.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    async execute(args, api) {
      const r = await kernel.call(of(api.conversationId).thread, t.name, args ?? {});
      return { output: [{ type: 'text', text: String(r.text ?? '') }, ...(r.image ? [{ type: 'image', data: r.image, mimeType: 'image/png' }] : [])], ...(r.error ? { isError: true } : {}) };
    },
  })) });

  async function models({ fresh = false } = {}) {
    catalog ??= givenModels ?? await openModels({ agentDir, credentials, onWarn });
    if (fresh || !listed || Date.now() - listed.at > MODELS_MS) listed = { at: Date.now(), list: await available(catalog) };
    return listed.list;
  }

  function connect() {
    if (shared) return shared;
    const promise = (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await models();
      const registry = createRegistry();
      const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
      registry.install(createCodemodeExtension({ sandbox }));
      for (const ext of [CodingTools, state.state, state.handoff, gate, kernelExtension()]) registry.install(ext);
      const harness = await Harness.open(await openNodeSqliteStorage(file), {
        models: catalog, registry, settings,
        env: target => new NodeExecutionEnv({ cwd: target.cwd ?? root }),
        onReport: report => { if (['storage_failed', 'task_faulted'].includes(report.kind)) onWarn(`Pi Durable ${report.kind}: ${report.error?.message ?? report.error}`); },
      }, ctx);
      harness.closed.then(end => {
        void sandbox.close();
        if (shared !== promise) return;
        shared = null;
        for (const s of [...open]) s.lost(end.kind === 'failed' ? end.error : new Error('Pi Durable closed.'));
      });
      return { harness, registry };
    })();
    promise.catch(() => { if (shared === promise) shared = null; });
    return shared = promise;
  }

  function session({ thread, resume, cwd, model, effort, mode = 'auto', emit, loaded = () => {}, onImport, handoff = thread === 'one' }) {
    if (!validId(thread)) throw new Error('Invalid thread id');
    let harness = null, conversation = null, watch = null, active = null, list = [];
    let run = null, pending = 0, epoch = 0, closed = false, lastId = 0, preview = 0, lastError = null;
    const waiting = new Map(); // approval id -> answer(allowed)
    const queued = new Map();  // State: releases submitted but not yet placed
    let serial = Promise.resolve();
    const enqueue = fn => { const task = serial.then(fn); serial = task.catch(() => {}); return task; };
    const busy = () => !!run || pending > 0;
    // Each thread has its own instance of core State; only `one` may hand its context to another model.
    const core = loadCoreState({ handoff, pi: {
      async setModel(next) {
        if (!await catalog.checkAuth(next.provider).catch(() => null)) return false;
        await conversation.configure({ model: { provider: next.provider, modelId: next.id } }, ctx);
        active = next;
        return true;
      },
      getThinkingLevel: () => effort ?? null,
    } });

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
      if (usage) emit(usage);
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
      emit({ type: 'turn.ended', ...end });
    }

    function cancelAsks() {
      for (const [id, answer] of waiting) { answer(false); emit({ type: 'answered', id, answer: null, cancelled: true }); }
      waiting.clear();
    }

    async function disconnect() {
      const oldWatch = watch, id = conversation?.id;
      harness = conversation = watch = null;
      if (id != null && byConversation.get(id) === me) byConversation.delete(id);
      cancelAsks();
      await oldWatch?.stop().catch(() => {});
    }

    function fail(error) {
      epoch++;
      pending = 0;
      void disconnect();
      finish({ reason: 'error', error: error?.message || 'Pi Durable stopped. Check for completed actions before retrying.' });
    }

    async function connectThread() {
      const sh = await connect();
      list = await models();
      const want = splitModel(model) ?? splitModel(defaultModel(agentDir)) ?? splitModel(list[0]?.[0]);
      if (!want) throw new Error('No Pi model is signed in. Sign in to a provider in Settings.');
      const instructions = givenPrompt ?? [openingPrompt(), personInstructions([
        ...globalInstructions({ also: [join(agentDir, 'AGENTS.md')] }),
        ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md']),
      ])].filter(Boolean).join('\n\n');
      const agent = { model: want, cwd, instructions, ...(handoff ? {} : { extensions: { remove: [state.handoff] } }) };
      const create = async () => {
        if (thread === 'one') {
          const first = await sh.harness.root(ctx, { agent });
          if (!(await first.entries({}, 1, undefined, ctx)).items.length) return first;
        }
        return sh.harness.createConversation({ ownership: { kind: 'ownerless' }, agent }, ctx);
      };
      // Do not overwrite a session pointer with a blank conversation. A failed import can be retried in place.
      let found;
      if (!resume) found = await create();
      else if (String(resume).startsWith(SESSION)) {
        const id = Number(resume.slice(SESSION.length));
        if (Number.isSafeInteger(id)) found = await sh.harness.conversation(id, ctx);
      } else {
        const source = await readPiBranch(root, thread, resume);
        found = await importPi(sh.harness, source, create, ctx);
        if (found) onImport?.(source);
      }
      if (!found) throw new Error('Pi Durable conversation missing. Restore the database or explicitly start fresh.');
      await found.configure({ model: want, cwd, instructions, ...(effort ? { thinkingLevel: effort } : {}) }, ctx);
      harness = sh.harness;
      conversation = found;
      byConversation.set(found.id, me);
      active = catalog.getModel(want.provider, want.modelId) ?? null;
      const resolved = await conversation.agent(ctx);
      watch = await conversation.watch(ctx, { min: 200, max: 400 });
      lastId = watch.value.entries.at(-1)?.id ?? 0;
      const mine = watch;
      watch.start(call => {
        if (call.kind !== 'value' || watch !== mine) return;
        for (const e of call.value.entries) absorbEntry(e);
        absorbLive(call.value.docs['pi.live']);
      });
      if (kernel) loaded(kernel.tools().map(t => t.name));
      emit({ type: 'thread.started', harness: 'pi', model: modelKey({ provider: want.provider, id: want.modelId }), cwd, session: SESSION + found.id, models: list,
        defaultEffort: effort || resolved.thinkingLevel, efforts: active ? getSupportedThinkingLevels(active) : [], ...(resume ? { resumed: true } : {}) });
      effort ||= resolved.thinkingLevel;
      resume = SESSION + found.id;
      // A cut-off turn carries on from its last committed step. Nothing already done is done twice; a tool that was
      // running and cannot be replayed is reported to the model as interrupted.
      const cut = (await harness.snapshot(LiveDoc, conversation.id, ctx))?.run;
      if (cut && !run) {
        const turn = run = { resumed: true };
        emit({ type: 'notice', level: 'info', text: 'Carrying on the turn that was cut off. Nothing already done is repeated.' });
        harness.resume();
        const inputs = (await Promise.all(cut.inputs.map(sid => harness.submission(sid, ctx)))).filter(Boolean);
        if (inputs.length) for (const sub of inputs) sub.wait(ctx).then(record => settled(turn, record), e => { if (run === turn) fail(e); });
        else conversation.waitForIdle(ctx).then(() => settled(turn, { status: 'done' }), e => { if (run === turn) fail(e); });
        return true;
      }
      return false;
    }

    // One settled submission of a run. The run is over once the conversation is idle; the first to see that ends it.
    async function settled(turn, record) {
      try {
        await conversation?.waitForIdle(ctx);
        if (run !== turn || turn.ending || !conversation) return;
        turn.ending = true; // a steer settles with its turn: only the first of them ends it
        await drain();
        const view = await piView(conversation, ctx, { model: active, meterOnly: true });
        if (view.usage.tokens && view.usage.contextWindow) emit({ type: 'usage', context: { used: view.usage.tokens, size: view.usage.contextWindow } });
        // Who was asked this turn, before a failed handoff puts the old model back: a limit is that provider's.
        const asked = active?.provider ?? splitModel(turn.handoff?.target ?? model)?.provider;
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
          if (asked && !turn.quota) emit({ type: 'usage', provider: asked, quota: error });
          emit({ type: 'usage', limit: true, resets: turn.quota?.resets > Date.now() ? turn.quota.resets : null });
          return finish({ reason: 'limit', error });
        }
        finish({ reason: 'error', error });
      } catch (e) { if (run === turn) fail(e); }
    }

    const me = {
      thread, busy,
      retool: async () => { if (shared) (await shared.catch(() => null))?.registry.install(kernelExtension()); },
      mode: () => mode,
      host: () => ({ core, conversation, model: active, models: catalog, queued }),
      approve: (id, title) => new Promise(answer => {
        waiting.set(id, answer);
        emit({ type: 'permission.asked', id, title, options: ['Allow', 'Deny'] });
      }),
      // The Harness closed under this thread (its store failed, or blank is stopping).
      lost(error) {
        if (closed || !conversation) return;
        const working = busy();
        epoch++;
        pending = 0;
        void disconnect();
        if (working && error) finish({ reason: 'error', error: error.message || 'Pi Durable stopped. Check for completed actions before retrying.' });
        else run = null;
      },
      // Opens the conversation now, and says whether a cut-off turn is carrying on.
      carryOn: () => enqueue(async () => (closed || harness) ? false : connectThread()).catch(() => { void disconnect(); return false; }),
      prompt(blocks, { catchUp } = {}) {
        if (closed) return Promise.resolve();
        const waits = busy(), at = epoch;
        pending++;
        const task = enqueue(async () => {
          if (closed || at !== epoch) return;
          const steering = !!run;
          if (!run) run = {};
          pending--;
          const turn = run;
          try {
            if (!harness) await connectThread();
            if (turn !== run || at !== epoch) return;
            const text = blocks.filter(b => b.type !== 'image').map(b => b.text).filter(Boolean).join('\n\n').trim();
            const content = [{ type: 'text', text }, ...blocks.filter(b => b.type === 'image').map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))];
            if (!steering) {
              const line = meter(core, await piView(conversation, ctx, { model: active, meterOnly: true }));
              if (line) content.push({ type: 'text', text: line });
            }
            // Supplement, never replace or rewrite, the person's first message back.
            const delta = steering ? null : catchUp?.();
            if (delta?.text) content.push({ type: 'text', text: delta.text });
            const submission = await conversation.submit({ type: 'input', content, whenBusy: 'steer' }, ctx);
            delta?.accepted();
            submission.wait(ctx).then(record => settled(turn, record), e => { if (run === turn) fail(e); });
          } catch (e) {
            if (at !== epoch) return;
            if (steering) emit({ type: 'notice', level: 'warn', text: `Pi rejected the steering message: ${e.message}` });
            else if (run === turn) fail(e);
          }
        });
        return Object.assign(task, { queued: waits, steering: waits });
      },
      async interrupt() {
        if (!busy()) return;
        epoch++;
        pending = 0;
        if (!conversation) { await disconnect(); return finish({ reason: 'interrupted' }); }
        const turn = run;
        cancelAsks();
        await conversation.abort(ctx).catch(e => { if (run === turn) fail(e); });
      },
      respond(id, answer) {
        const settle = waiting.get(id);
        if (!settle) return;
        waiting.delete(id);
        settle(answer === 'Allow');
        emit({ type: 'answered', id, answer });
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
              model = patch.model;
            } catch (e) { rejected.model = e.message; }
          } else if ('model' in patch) model = patch.model;
          if ('effort' in patch) {
            try {
              if (conversation && patch.effort) await conversation.configure({ thinkingLevel: patch.effort }, ctx);
              effort = patch.effort;
            } catch (e) { rejected.effort = e.message; }
          }
          if (patch.mode) mode = patch.mode; // read at each tool call
          return rejected;
        });
      },
      close() {
        closed = true;
        epoch++;
        pending = 0;
        run = null;
        open.delete(me);
        return disconnect();
      },
    };
    open.add(me);
    return me;
  }

  return {
    session, models,
    busy: () => [...open].some(s => s.busy()),
    // Running turns stay in the store, cut off; they carry on when their thread is next opened.
    async close() {
      const was = shared;
      shared = null;
      for (const s of [...open]) await s.close();
      await (await was?.catch(() => null))?.harness.close(ctx).catch(() => {});
    },
  };
}
