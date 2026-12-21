// One-time transition from a Blank Pi CLI session to Durable. Only the selected branch comes across;
// the JSONL (including other branches) is never written. No history is submitted as a new input.
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { defineDoc } from '@earendil-works/pi-durable';
import { toDurableEntry } from './state.mjs';

// If Blank stops after the SQLite commit but before thread.started saves meta.session, reuse that exact import.
const imports = defineDoc({ kind: 'blank.pi-imports', scope: 'session', version: 1,
  initial: () => ({}), checkpointWhen: () => true });

export async function readPiBranch(root, thread, file) {
  const dir = resolve(root, 'pi-sessions', thread);
  if (dirname(resolve(file)) !== dir || !file.endsWith('.jsonl') ||
      await realpath(file) !== join(await realpath(dir), basename(file))) throw new Error('Not this thread’s Pi session');
  const [header, ...rows] = (await readFile(file, 'utf8')).trimEnd().split('\n').map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Error(`Invalid Pi session at line ${i + 1}`); }
  });
  if (header.type !== 'session' || header.version !== 3 || !header.id?.startsWith(`${thread}-`) || !file.endsWith(`_${header.id}.jsonl`)) {
    throw new Error('Wrong Pi session identity or version');
  }
  const byId = new Map(rows.map(e => [e.id, e]));
  if (byId.size !== rows.length) throw new Error('Duplicate Pi entry id');
  const branch = [];
  for (let id = rows.at(-1)?.id ?? null; id !== null;) {
    const e = byId.get(id);
    if (!e || typeof id !== 'string') throw new Error('Broken Pi branch');
    byId.delete(id);
    branch.push(e);
    id = e.parentId;
  }
  return { key: `${header.id}:${branch[0]?.id ?? 'empty'}`, branch: branch.reverse() };
}

// No old system prompts or obsolete tool declarations. Durable prepares its own baseline. Keep the original
// message (incl. images and tool result details) under its Pi id, and apply the edits separately, just like State.
function message(e) {
  if (e.type === 'message' && ['user', 'assistant', 'toolResult'].includes(e.message.role)) return e.message;
  if (e.type === 'custom_message' && e.customType !== 'blank-state') {
    return { role: 'user', content: e.content, timestamp: Date.parse(e.timestamp) };
  }
}

export async function importPi(harness, source, create, ctx) {
  const { key, branch } = source;
  const prior = (await harness.snapshot(imports, ctx))?.[key];
  if (prior) return harness.conversation(prior, ctx);
  const dest = await create();
  const compact = branch.findLast(e => e.type === 'compaction');
  const cut = compact ? branch.findIndex(e => e.id === compact.firstKeptEntryId) : -1;
  if (compact && (cut < 0 || cut > branch.indexOf(compact))) throw new Error('Missing Pi compaction boundary');
  await dest.commit(async tx => {
    if (await tx.latestEntryId(dest.id) != null) throw new Error('Pi import needs a new conversation');
    (await tx.doc(imports))[key] = dest.id;
    const raw = [], cards = [], edits = new Map();
    for (const [i, e] of branch.entries()) {
      if (i === cut || (i >= cut && e.type === 'branch_summary')) {
        const summary = i === cut ? compact : e;
        await tx.appendEntry(dest.id, { kind: 'blank.pi-summary', ...(i === cut ? { head: 'self' } : {}),
          model: [{ role: 'user', content: `Earlier conversation summary:\n${summary.summary}`, timestamp: Date.parse(summary.timestamp) }] });
      }
      const m = message(e);
      if (m) {
        const data = { piId: e.id, ...(e.type === 'custom_message' ? { customType: e.customType } : {}) };
        raw.push(await tx.appendEntry(dest.id, { kind: 'blank.pi', data, model: [m] }));
      } else if (e.type === 'custom' && e.customType === 'state-index') cards.push(e);
      else if (e.type === 'context_edit') edits.set(e.targetId, e);
    }
    const state = toDurableEntry([...cards, ...edits.values()], { raw });
    if (state) await tx.appendEntry(dest.id, state);
  }, ctx);
  return dest;
}
