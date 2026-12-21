// State v2.1 on Pi Durable. Nothing is ported: blank's own harness/state.mjs runs unchanged, over a Pi-shaped view
// of Durable's transcript. A release becomes ONE Durable entry (kind `blank.state-index`) that carries both the
// zero-token index cards (`data.cards`) and the native context `edits`, so index and release are a single atomic
// commit. Raw history is never altered; Durable's automatic compaction stays on as the safety net.
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import register from '../harness/state.mjs';

export const INDEX_KIND = 'blank.state-index';
const MESSAGE_KINDS = new Set(['pi.user', 'pi.assistant', 'pi.tool-result', 'blank.pi']);
// Imported receipts name Pi's original hex ids (which can be all digits). Native ids use a separate namespace.
const stateId = e => e.kind === 'blank.pi' ? e.data.piId : `d:${e.id}`;
const TOOLS = ['context_inspect', 'context_release', 'context_retrieve'];

// `handoff` adds blank's switch_model, which core State registers only for thread `one`. `pi` is the little of Pi's
// extension API that tool uses: setModel(model) and getThinkingLevel().
export function loadCoreState({ handoff = false, pi = {} } = {}) {
  const tools = {}, hooks = {};
  const saved = process.env.BLANK_THREAD;
  process.env.BLANK_THREAD = handoff ? 'one' : 'durable';
  try { register({ ...pi, registerTool: t => { tools[t.name] = t; }, on: (name, fn) => { hooks[name] = fn; } }); }
  finally { if (saved == null) delete process.env.BLANK_THREAD; else process.env.BLANK_THREAD = saved; }
  for (const name of TOOLS) if (!tools[name]) throw new Error(`blank's State no longer registers ${name}`);
  if (handoff && !tools.switch_model) throw new Error("blank's State no longer registers switch_model");
  return { tools, hooks };
}

const replacementOf = messages => {
  const c = messages?.[0]?.content;
  return { content: typeof c === 'string' ? c : Array.isArray(c) ? c : '' };
};

// For the prompt meter the only thing needed from before compaction is the set of indexed turns. Keep
// those ids, not old outputs. A tool requesting original history still reads it from the transcript.
const earlierCards = new WeakMap();
async function beforeHead(conversation, head, context, meterOnly) {
  const memo = earlierCards.get(conversation);
  if (meterOnly && memo?.head === head) return memo.cards;
  const rows = [], ids = new Set();
  for (let cursor; ;) {
    const page = await conversation.entries({ order: 'ascending', maxEntryId: head - 1 }, 500, cursor, context);
    if (!meterOnly) rows.push(...page.items);
    for (const e of page.items) if (e.kind === INDEX_KIND) for (const card of e.data.cards) ids.add(card.id);
    if (!(cursor = page.next)) break;
  }
  const cards = [{ kind: INDEX_KIND, data: { cards: [...ids].map(id => ({ id })) } }];
  earlierCards.set(conversation, { head, cards });
  return meterOnly ? cards : rows;
}

// Durable's transcript as core State reads Pi's: the branch (raw history), and the projection (active context).
// `pi.system` entries are left out on purpose, so no turn can ever own one and no release can omit one.
export async function piView(conversation, context, { model, queued = [], models, meterOnly = false } = {}) {
  // Durable already keeps this range incrementally. Only compaction can leave older State cards outside it.
  const view = await conversation.context(context);
  const raw = view.head?.head > 1
    ? (await beforeHead(conversation, view.head.head, context, meterOnly)).concat(view.entries)
    : view.entries;
  const branch = [], byId = new Map();
  for (const e of raw) {
    if (MESSAGE_KINDS.has(e.kind) && e.model?.length) {
      const message = e.model[0];
      const custom = e.kind === 'blank.pi' && e.data.customType;
      const row = { id: stateId(e), ...(custom ? { type: 'custom_message', customType: custom, content: message.content } : { type: 'message', message }),
        timestamp: Number.isFinite(message.timestamp) ? new Date(message.timestamp).toISOString() : undefined };
      branch.push(row);
      byId.set(e.id, row);
    } else if (e.kind === INDEX_KIND) {
      for (const card of e.data?.cards ?? []) branch.push({ type: 'custom', id: `${e.id}:${card.id}`, customType: 'state-index', data: card });
      for (const edit of e.edits ?? []) branch.push({ type: 'context_edit', id: `${e.id}>${edit.target}`, targetId: byId.get(edit.target)?.id,
        replacement: edit.action === 'omit' ? null : replacementOf(edit.messages) });
    }
  }
  const entries = [];
  view.entries.forEach((e, i) => { const row = byId.get(e.id); if (row) entries.push({ sourceEntry: row, messages: view.contributions[i] ?? [] }); });
  // The newest answer's own count is what the provider last saw; anything after it is estimated by size.
  let tokens = 0, after = 0;
  for (const { messages } of entries) for (const m of messages) {
    const u = m.role === 'assistant' && !['error', 'aborted'].includes(m.stopReason) ? m.usage : null;
    if (u && (u.input || u.output || u.cacheRead || u.cacheWrite)) { tokens = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0); after = 0; }
    else after += JSON.stringify(m.content ?? '').length;
  }
  const usage = { tokens: tokens + Math.ceil(after / 4), contextWindow: model?.contextWindow ?? 0 };
  return {
    usage, raw,
    ctx: {
      model,
      modelRegistry: { getAvailable: async () => (models ? [...await models.getAvailable()] : []) },
      getContextUsage: () => (usage.tokens ? usage : null),
      sessionManager: { getBranch: () => [...branch, ...queued], buildSessionProjection: () => ({ entries }) },
    },
  };
}

// Core State's turn_end output (Pi context_edit + state-index entries) as one Durable entry draft.
export function toDurableEntry(piEntries, view) {
  const rawById = new Map(view.raw.map(e => [stateId(e), e]));
  const cards = [], edits = [];
  for (const e of piEntries) {
    if (e.type === 'custom' && e.customType === 'state-index') cards.push(e.data);
    if (e.type !== 'context_edit') continue;
    const orig = rawById.get(String(e.targetId));
    if (!orig || !MESSAGE_KINDS.has(orig.kind)) continue; // never a system entry, never something not on this branch
    if (!e.replacement) { edits.push({ target: orig.id, action: 'omit' }); continue; }
    const m = orig.model[0], c = e.replacement.content;
    const content = typeof c === 'string' && m.role !== 'user' ? [{ type: 'text', text: c }] : c;
    const message = m.role === 'toolResult'
      ? { role: m.role, toolCallId: m.toolCallId, toolName: m.toolName, content, isError: m.isError, timestamp: m.timestamp }
      : { ...m, content };
    // A provider's native replay payload can contain the entire original answer. Never put it on a receipt.
    delete message.diagnostics;
    edits.push({ target: orig.id, action: 'replace', messages: [message] });
  }
  return edits.length || cards.length ? { kind: INDEX_KIND, data: { cards }, edits } : null;
}

// The meter line the host appends to each prompt, as core State words it.
export function meter(core, view) {
  return core.hooks.before_agent_start?.({ messageType: 'user' }, view.ctx)?.message?.content ?? null;
}

// One extension for every conversation of the Harness. `host(conversationId)` gives that thread's own
// { core, conversation, model, models, queued }: each thread runs its own instance of core State, and Durable hands
// tools no context view. `shape` is any instance, for the tools' names, descriptions and parameters.
export function stateExtensions(shape, host) {
  const tool = name => defineTool({
    name, description: shape.tools[name].description, parameters: shape.tools[name].parameters, replay: 'safe',
    async execute(args, api, context) {
      const { core, conversation, model, models, queued } = host(api.conversationId);
      if (!core.tools[name]) throw new Error(`${name} is not available in this thread`);
      const view = await piView(conversation, context, { model, models, queued: [...queued.values()] });
      const result = await core.tools[name].execute(api.callId, args, undefined, undefined, view.ctx);
      if (name === 'context_release' && result.details?.items?.length) {
        const before = [...queued.values()];
        const out = core.hooks.turn_end({ outcome: 'completed', entries: before,
          toolResults: [{ toolName: 'context_release', isError: false, details: result.details }] }, view.ctx);
        const fresh = out?.entries?.slice(before.length) ?? [];
        const draft = toDurableEntry(fresh, view);
        if (draft) {
          const targets = fresh.filter(e => e.type === 'context_edit').map(e => e.targetId);
          // Until the release is placed, the next listing already shows these as released.
          for (const id of targets) queued.set(id, { type: 'context_edit', id: `queued>${id}`, targetId: id, replacement: null, queued: true });
          const handle = await api.conversation(api.conversationId, context);
          // A write that edits context is placed at the next boundary of this run, like a steer.
          const sub = await handle.submit({ type: 'write', requestId: `state-release:${api.callId}`, entry: draft }, context);
          sub.wait(context).catch(() => {}).then(() => { for (const id of targets) queued.delete(id); });
        }
      }
      return { output: result.content, ...(result.details ? { details: result.details } : {}) };
    },
  });
  return {
    state: defineExtension({ name: 'blank-state', tools: TOOLS.map(tool) }),
    handoff: defineExtension({ name: 'blank-handoff', tools: [tool('switch_model')] }),
  };
}
