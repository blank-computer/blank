// State: Pi's own session is the workbench. No second store, memory prompt or pruning schedule.
// A release changes only future model requests. The original result stays on the current branch.
const legacy = 'blank-state';
const isResult = e => e?.type === 'message' && e.message.role === 'toolResult';
const answer = (text, details) => ({ content: [{ type: 'text', text }], details });
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const idSchema = { type: 'string', minLength: 1, maxLength: 64 };
const REDACT = /\b(?:Bearer\s+\S+|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|AUTH)[A-Z0-9_]*=\S+)/gi;

const clean = (s, max = 72) => {
  const flat = String(s ?? '').replace(REDACT, '[redacted]').replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

const fmtSize = chars => chars >= 4000 ? `~${(chars / 4000).toFixed(1)}k tok` : `~${Math.ceil(chars / 4)} tok`;

// Only identify the operation. Never reprint arbitrary shell/script text, URL paths,
// queries, tool output or arguments containing credentials into the index or a receipt.
function callCue(call) {
  const a = call?.arguments;
  if (!a || typeof a !== 'object') return '';
  if (['read', 'edit', 'write'].includes(call.name) && typeof a.path === 'string')
    return clean(a.path.split(/[\\/]/).pop());
  if (call.name === 'web_fetch') {
    try { return new URL(a.url).hostname; } catch { return ''; }
  }
  if (call.name === 'bash') return a.command?.trim().match(/^[a-z][\w.-]*(?=\s|$)/i)?.[0]?.slice(0, 32) ?? '';
  if (call.name === 'codemode') return [...new Set(Array.from(String(a.code).matchAll(/\btools\.(\w+)\(/g), m => m[1]))].slice(0, 3).map(x => x.slice(0, 20)).join(', ');
  return '';
}

// Only follow references created by this tool, never text embedded in results.
function originalId(e) {
  return e.message.toolName === 'context_retrieve' && !e.message.isError && e.message.details?.original || e.id;
}

const isReceipt = (text, id) => typeof text === 'string' &&
  (text === `[Released: context_retrieve ${id}]` ||
    (text.startsWith(`[Released: context_retrieve ${id} · `) && text.endsWith(']')));

function receipt(orig, call, note) {
  const { chars, images } = measure([orig.message]);
  const parts = [`context_retrieve ${orig.id}`, `${orig.message.toolName} ${fmtSize(chars)}${images ? ` +${images}img` : ''}`];
  const detail = clean(note, 140) || callCue(call);
  if (detail) parts.push(detail);
  return `[Released: ${parts.join(' · ')}]`;
}

function receiptNote(editText, id) {
  const prefix = `[Released: context_retrieve ${id} · `;
  if (typeof editText !== 'string' || !editText.startsWith(prefix) || !editText.endsWith(']')) return '';
  const parts = editText.slice(prefix.length, -1).split(' · ');
  return parts.length >= 2 ? parts.slice(1).join(' · ') : '';
}

function snapshot(ctx) {
  const branch = ctx.sessionManager.getBranch();
  const byId = new Map(), edits = new Map(), calls = new Map();
  for (const e of branch) {
    byId.set(e.id, e);
    if (e.type === 'context_edit') edits.set(e.targetId, e);
    if (e.type === 'message' && e.message.role === 'assistant' && Array.isArray(e.message.content)) {
      for (const b of e.message.content) if (b?.type === 'toolCall' && b.id) calls.set(b.id, b);
    }
  }
  const editText = e => {
    const c = edits.get(e?.id)?.replacement?.content;
    return Array.isArray(c) && c.length === 1 ? c[0].text : null;
  };
  const released = e => isResult(e) && isReceipt(editText(e), originalId(e));
  const rows = ctx.sessionManager.buildSessionProjection().entries.filter(r => r.messages.length);
  const active = new Set(rows.map(r => r.sourceEntry.id));
  // Never touch a sibling result from the assistant message currently executing.
  const boundary = branch.findLastIndex(e => e.type === 'message' && e.message.role === 'assistant');
  const pending = new Set(branch.slice(boundary + 1).map(e => e.id));
  const eligible = e => isResult(e) && active.has(e.id) && !edits.has(e.id) &&
    !pending.has(e.id) && e.message.toolName !== 'context_release';
  return { byId, calls, rows, active, editText, released, eligible };
}

// Rank by approximate text volume, not provider billing. Never echo prompts, raw payloads,
// private thinking, signatures, or extension details into the index.
function measure(messages) {
  let chars = 0, images = 0;
  for (const m of messages) {
    if (m.role === 'system') chars += JSON.stringify([m.sections, m.toolsAdded, m.toolsRemoved]).length;
    if (typeof m.content === 'string') chars += m.content.length;
    else for (const b of m.content ?? []) {
      if (b.type === 'text') chars += b.text.length;
      if (b.type === 'toolCall') chars += JSON.stringify(b.arguments ?? {}).length;
      if (b.type === 'image') images++;
    }
    if (m.summary) chars += m.summary.length;
  }
  return { chars, images };
}

function inspect({ view = 'largest', offset = 0, limit = 16, tool, contains }, ctx) {
  const { rows, byId, calls, active, editText, released, eligible } = snapshot(ctx);
  const usage = ctx.getContextUsage();
  const history = view === 'released';
  // A release is still discoverable after compaction consumes its receipt.
  const entries = history ? [...byId.values()].filter(e => released(e) && originalId(e) === e.id)
    .map(e => ({ sourceEntry: e, messages: [e.message] })) : rows;
  const index = [];
  let turn = 0;
  for (const [i, { sourceEntry: e, messages }] of entries.entries()) {
    if (messages.some(m => m.role === 'user')) turn++;
    const result = isResult(e);
    const orig = result ? (byId.get(originalId(e)) ?? e) : null;
    const note = result && released(e) ? receiptNote(editText(e), orig.id) : '';
    const cue = result ? (note || callCue(calls.get(orig.message.toolCallId))) : '';
    if (contains) {
      const inMsg = messages.some(m => m.role !== 'system' && (typeof m.content === 'string'
        ? m.content.includes(contains) : m.content?.some(b => b.type === 'text' && b.text.includes(contains))));
      if (!inMsg && !cue.includes(contains)) continue;
    }
    if (tool && (!result || e.message.toolName !== tool)) continue;
    const can = eligible(e);
    if (view === 'releasable' && !can) continue;
    const name = result ? e.message.toolName : e.type === 'message' ? e.message.role : e.type;
    const state = history ? (active.has(e.id) ? 'released' : 'compacted') :
      released(e) ? `released→${orig.id}` : can ? 'can release' : 'protected';
    const { chars, images } = measure(messages);
    index.push({ i, id: e.id, name, state, chars, images, turn, cue });
  }
  if (history || view === 'recent') index.reverse();
  else index.sort((a, b) => b.chars - a.chars || b.images - a.images);
  const page = index.slice(offset, offset + limit), next = offset + page.length;
  return answer([
    `Pi session projection: ${rows.length} entries · usage ${usage?.tokens ?? '?'} / ${usage?.contextWindow ?? ctx.model?.contextWindow ?? '?'} tokens (may lag edits).`,
    `${view}: ${index.length} matches${next < index.length ? `; next offset ${next}` : ''}. # = ${history ? 'original order' : 'position, u = user turn in projection'}; ~text tokens exclude images and reasoning.`,
    ...page.map(r => `#${r.i + 1}${history ? '' : ` u${r.turn}`} ${r.id} ${r.name} ~${Math.ceil(r.chars / 4)}${r.images ? ` +${r.images}img` : ''} ${r.state}${r.cue ? ` · ${r.cue}` : ''}`),
  ].join('\n'));
}

function release({ ids, note }, ctx) {
  const { byId, eligible, released } = snapshot(ctx);
  const targets = [];
  for (const id of new Set(ids)) {
    const e = byId.get(id);
    if (released(e)) continue;
    if (!eligible(e)) throw new Error(`${id} is not a releasable tool result here. No changes; use context_inspect.`);
    targets.push(id);
  }
  const cleanNote = note ? clean(note, 140) : '';
  return answer(targets.length ? `Queued for next request: ${targets.join(', ')}.` : 'Already released.',
    { targets, ...(cleanNote ? { note: cleanNote } : {}) });
}

function retrieve({ id, offset = 0, limit = 8000, image }, ctx) {
  const { byId, released } = snapshot(ctx);
  const source = byId.get(id);
  if (!released(source)) throw new Error('No such released result on this branch. Use context_inspect with view=released.');
  const e = byId.get(originalId(source));
  if (!released(e)) throw new Error('Original unavailable on this branch.');
  const blocks = e.message.content;
  const images = blocks.filter(b => b.type === 'image');
  const label = `Original ${e.id} · ${e.message.toolName}${e.message.isError ? ' (error)' : ''}`;
  const details = { original: e.id };
  if (image !== undefined) {
    if (!images[image]) throw new Error(`No image ${image}; ${images.length} available (zero-based).`);
    const out = answer(`${label} · image ${image}`, details);
    out.content.push(images[image]);
    return out;
  }
  const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
  if (offset > text.length) throw new Error(`Offset exceeds text length ${text.length}.`);
  let end = Math.min(offset + limit, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++; // don't split a code point across pages
  return answer(`${label} · ${offset}:${end}/${text.length}${end < text.length ? ` · next offset ${end}` : ''}${images.length ? ` · ${images.length} images (image=0 first)` : ''}\n${text.slice(offset, end)}`, details);
}

export default function state(pi) {
  if (!/^[\w-]+$/.test(process.env.BLANK_THREAD ?? '')) return;
  const add = (name, description, parameters, run) => pi.registerTool({
    name, label: name.replaceAll('_', ' '), description, parameters, exposure: 'model-only',
    async execute(_call, params, signal, _update, ctx) {
      signal?.throwIfAborted();
      return run(params, ctx);
    },
  });
  add('context_inspect', 'Inspect your working context by size or recency without copying the contents. view=releasable lists completed outputs with compact call cues; released finds originals even after compaction. Filter by exact tool name or literal text (contains); zero-based offset. For other history use memory_search; the session index is branch-local.',
    schema({ view: { type: 'string', enum: ['largest', 'recent', 'releasable', 'released'] }, tool: { type: 'string' }, contains: { type: 'string', maxLength: 160 }, offset: integer(0, 10000000), limit: integer(1, 40) }), inspect);
  add('context_release', 'Put away completed tool outputs by entry ids from context_inspect. Replaces only their payloads with self-describing retrievable receipts (tool, size, call cue or optional short note) on the next request. Batch large, finished outputs when worthwhile: editing early history can invalidate the cached prefix. Never changes source history.',
    schema({ ids: { type: 'array', items: idSchema, minItems: 1, maxItems: 64 }, note: { type: 'string', maxLength: 160 } }, ['ids']), release);
  add('context_retrieve', 'Bring back a released output as a new result by entry id on this branch. Text: zero-based character offset, limit (default 8000). For one original image pass image (zero-based). Does not rerun the tool.',
    schema({ id: idSchema, offset: integer(0, 100000000), limit: integer(1, 24000), image: integer(0, 10000) }, ['id']), retrieve);

  // On old sessions only: retire v1's injected custom messages, not anything Noah typed.
  // Filter the first outgoing request too, before Pi can persist the omissions at turn_end.
  let retiring = false;
  pi.on('session_start', (_, ctx) => {
    retiring = ctx.sessionManager.buildSessionProjection().entries.some(({ sourceEntry: e, messages }) =>
      messages.length && e.type === 'custom_message' && e.customType === legacy);
  });
  pi.on('context', ({ messages }) => {
    if (retiring) return { messages: messages.filter(m => m.role !== 'custom' || m.customType !== legacy) };
  });
  pi.on('turn_end', (event, ctx) => {
    if (event.outcome !== 'completed') return;
    // Use only successful results of this exact turn, never a mutable intent queue.
    const notes = new Map();
    for (const r of event.toolResults) {
      if (r.toolName !== 'context_release' || r.isError) continue;
      for (const id of r.details?.targets ?? []) if (!notes.has(id)) notes.set(id, r.details?.note ?? '');
    }
    if (!notes.size && !retiring) return;
    const { byId, calls, rows, eligible } = snapshot(ctx);
    const entries = [...event.entries];
    const edited = new Set(entries.filter(e => e.type === 'context_edit').map(e => e.targetId));
    if (retiring) {
      for (const { sourceEntry: e } of rows) if (e.type === 'custom_message' && e.customType === legacy && !edited.has(e.id)) {
        entries.push({ type: 'context_edit', targetId: e.id, replacement: null });
      }
      retiring = false;
    }
    for (const [targetId, note] of notes) {
      const e = byId.get(targetId);
      if (eligible(e) && !edited.has(targetId)) {
        const orig = byId.get(originalId(e)) ?? e;
        entries.push({ type: 'context_edit', targetId,
          replacement: { content: receipt(orig, calls.get(orig.message.toolCallId), note) } });
      }
    }
    if (entries.length !== event.entries.length) return { entries };
  });
}
