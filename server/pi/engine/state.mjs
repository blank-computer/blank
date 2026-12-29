// State v2.1 on Pi Durable: tools/context.mjs over a Pi-shaped view
// of Durable's transcript. A release becomes ONE Durable entry (kind `blank.state-index`) that carries both the
// zero-token index cards (`data.cards`) and the native context `edits`, so index and release are a single atomic
// commit. Raw history is never altered; Durable's automatic compaction stays on as the safety net.
import { CompactionTask, defineExtension, defineTool, GenerationTask, hook } from '@earendil-works/pi-durable';
import { calculateContextTokens, estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import register, { weigh } from '../tools/context.mjs';
import { fullAt } from './window.mjs';

export const INDEX_KIND = 'blank.state-index';
export const INPUT_KIND = 'blank.input';
const MESSAGE_KINDS = new Set([INPUT_KIND, 'pi.user', 'pi.assistant', 'pi.tool-result', 'blank.pi']);
// Imported receipts name Pi's original hex ids (which can be all digits). Native ids use a separate namespace.
const stateId = e => e.kind === 'blank.pi' ? e.data?.piId : `d:${e.id}`;
const TOOLS = ['context_inspect', 'context_release', 'context_retrieve', 'switch_model'];

// `pi` is the little of Pi's extension API that switch_model uses: setModel(model) and getThinkingLevel().
export function loadCoreState(pi) {
  const tools = {}, hooks = {};
  register({ ...pi, registerTool: t => { tools[t.name] = t; }, on: (name, fn) => { hooks[name] = fn; } });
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

// Usage describes the prefix the provider saw. A new head invalidates it, as does importing a measurement made with
// another system prompt and tool set. An edit since then only takes away what it removed.
function contextTokens(view, branch) {
  const boundary = view.head?.id ?? 0;
  for (let i = view.entries.length - 1; i >= 0; i--) {
    const e = view.entries[i];
    if (e.id <= boundary) break;
    if (e.kind !== 'pi.assistant') continue;
    const m = e.model?.[0];
    if (!m?.usage || ['aborted', 'error', 'deferred'].includes(m.stopReason)) continue;
    const counted = calculateContextTokens(m.usage);
    if (!counted) continue;
    const later = view.entries.slice(i + 1), weights = weigh(branch);
    const rows = new Map(branch.map(r => [r.id, r]));
    const before = new Map(); // how an entry already stood when that count was made
    for (const x of view.entries.slice(0, i)) for (const d of x.edits ?? []) before.set(d.target, d.action === 'omit' ? 0 : weights.guess(d.messages));
    let tokens = counted;
    for (const x of later) {
      const row = rows.get(stateId(x));
      if (row) tokens += weights.of(row);
    }
    for (const x of later) for (const d of x.edits ?? []) {
      const row = rows.get(`d:${d.target}`) ?? rows.get(stateId(view.entries.find(y => y.id === d.target) ?? {}));
      const next = d.action === 'omit' ? 0 : weights.guess(d.messages);
      tokens += next - (before.get(d.target) ?? (row ? weights.of(row) : next));
      before.set(d.target, next);
    }
    return Math.max(0, Math.round(tokens));
  }
  // The model view includes the summary and system messages, unlike State's editable rows.
  return estimate(view.messages);
}
// What fills the window, for the person to see. The whole is the count above; how it divides is judged by the same weights,
// and made to add up to it. `images`: something in it is a picture.
export async function fills(conversation, context, model) {
  const { usage, ctx } = await piView(conversation, context, { model, meterOnly: true }), view = await conversation.context(context);
  const branch = ctx.sessionManager.getBranch(), rows = new Map(branch.map(r => [r.id, r])), weights = weigh(branch);
  const parts = { instructions: 0, summary: 0, his: 0, answers: 0, tools: 0 };
  view.entries.forEach((e, i) => {
    const messages = view.contributions[i] ?? [], row = rows.get(stateId(e));
    if (!messages.length || messages.every(m => m.role === 'system')) return;
    const whole = row?.message && messages[0] === e.model?.[0] ? weights.of(row) : weights.guess(messages);
    if (e.kind === 'pi.compaction') parts.summary += whole;
    else if (messages[0].role === 'assistant') parts.answers += whole;
    else if (messages[0].role === 'toolResult' || /^AGENT/.test(row?.author)) parts.tools += whole;
    else if (row?.author === 'USER') {
      const text = messages[0].content, all = typeof text === 'string' ? text.length : text.reduce((n, b) => n + (b.text?.length ?? 0), 0);
      const own = all ? 1 - Math.max(0, all - (row.said?.length ?? 0) - (row.uploads?.length ?? 0)) / all : 1;
      parts.his += whole * own; parts.instructions += whole * (1 - own);
    } else parts.instructions += whole;
  });
  parts.instructions += weights.guess(view.messages.filter(m => m.role === 'system'));
  const sum = Object.values(parts).reduce((a, b) => a + b, 0), scale = sum ? usage.tokens / sum : 0;
  return { used: usage.tokens, parts: Object.fromEntries(Object.entries(parts).map(([k, n]) => [k, Math.round(n * scale)])),
    images: view.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'image')) };
}
const estimate = messages => messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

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
      if (message.role === 'user' && !custom) {
        // Older native prompts joined plugin words to the input. The first text block
        // excludes the meter and catch-up, but the author of its parts is unknowable.
        const text = typeof message.content === 'string' ? message.content : message.content[0]?.text ?? '';
        if (e.kind === INPUT_KIND) {
          const { author, start, length, answerStart = 0 } = e.data;
          row.author = author;
          row.said = text.slice(start + answerStart, start + length);
          if (answerStart) row.question = text.slice(start, start + answerStart).trimEnd();
          if (start + length < text.length) row.uploads = text.slice(start + length).trimStart();
        } else {
          row.author = 'LEGACY INPUT (may include added context)';
          if (e.kind === 'pi.user') row.said = text;
        }
      }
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
  const usage = { tokens: contextTokens(view, branch), contextWindow: model?.contextWindow ?? 0 };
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

// Said with the summary a conversation begins with, in the request only, so it holds for those already in the store too.
const SUMMARY = /^(The conversation history before this point was compacted|Earlier conversation summary:)/;
const lookHint = record => hook(GenerationTask, { beforeRequest({ messages }) {
  const first = messages.findIndex(m => m.role !== 'system'), m = messages[first];
  if (m?.role !== 'user') return undefined;
  const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  if (!SUMMARY.test(content[0]?.text)) return undefined;
  const text = `[From blank: this summary leaves things out, but nothing is lost. context_inspect(view="history") lists every earlier turn and context_retrieve quotes one by its id${record ? '; `record` finds his exact words' : ''}. Check the original before relying on a detail. Read what follows first: something called unfinished here may already be answered or done below.]`;
  return { messages: messages.with(first, { ...m, content: [...content, { type: 'text', text }] }) };
} });

// Durable takes the size from the last answer and does not see what was released since. State does: when that made room
// enough, no summary is written, and the request goes out as it is. State's sizes are estimates: after a failed request
// they are not trusted, so a conversation that is too long after all is summarized the next time.
const madeRoom = host => hook(CompactionTask, { async beforeCompact({ reason }, _api, context) {
  const { conversation, model } = host();
  if (reason !== 'threshold' || !conversation || !model?.contextWindow) return undefined;
  const { usage, raw } = await piView(conversation, context, { model, meterOnly: true });
  if (raw.findLast(e => e.kind === 'pi.assistant')?.model?.[0]?.stopReason === 'error') return undefined;
  return usage.tokens <= fullAt(model.contextWindow) ? { kind: 'decline' } : undefined;
} });

// `host()` gives { conversation, model, models, queued }: Durable hands tools no context view.
// `record`: that tool is there to point to.
export function stateExtension(core, host, { without = [], record = false } = {}) {
  const tool = name => defineTool({
    name, description: core.tools[name].description, parameters: core.tools[name].parameters, replay: 'safe',
    async execute(args, api, context) {
      const { conversation, model, models, queued } = host();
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
  return defineExtension({ name: 'blank-state', hooks: [lookHint(record), madeRoom(host)], tools: TOOLS.filter(t => !without.includes(t.name ?? t)).map(tool) });
}
