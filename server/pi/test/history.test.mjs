// Blank 2 once moved the conversation from the Pi CLI into this store, as `blank.pi` entries under their old ids.
// They are his history, so they must stay readable, releasable and out of the way.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createRegistry } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { openStore } from '../engine/durable.mjs';
import { toDurableEntry } from '../engine/state.mjs';
import { call, fauxAssistantMessage, flat, home, lastResult, scripted, session } from './durable-helper.mjs';

async function fixture(base, models) {
  mkdirSync(join(base.root, 'pi-durable'));
  const entries = [];
  const timestamp = '2026-12-01T08:09:10.000Z';
  const add = (id, fields) => { entries.push({ id, timestamp, ...fields }); };
  const msg = (id, message) => add(id, { type: 'message', message: { timestamp: Date.parse(timestamp), ...message } });
  const user = (id, content) => msg(id, { role: 'user', content });
  const edit = (id, targetId, content) => add(id, { type: 'context_edit', targetId, replacement: content == null ? null : { content } });
  const card = (id, turn, note, ...ids) => add(id, { type: 'custom', customType: 'state-index', data: { id: turn, kind: 'turn', note, entryIds: [turn, ...ids] } });
  user('aaa00001', 'DROPPED-PROMPT');
  msg('a1', fauxAssistantMessage('DROPPED-ANSWER'));
  card('card1', 'aaa00001', 'remember pine', 'a1');
  edit('e1', 'aaa00001', 'SUPERSEDED-EDIT');
  edit('e2', 'aaa00001'); edit('e3', 'a1');
  user('forgot', 'COMPACTED-PROMPT');
  msg('a2', fauxAssistantMessage('COMPACTED-ANSWER'));
  user('aaa00002', 'SHELVED-PROMPT');
  msg('a3', fauxAssistantMessage('SHELVED-ANSWER'));
  card('card2', 'aaa00002', 'remember fir', 'a3');
  edit('e4', 'aaa00002', '[Released: context_retrieve aaa00002 · turn ~9 tok · remember fir]');
  edit('e5', 'a3', [{ type: 'text', text: '[Shelved — context_retrieve aaa00002]' }]);
  add('compact', { type: 'compaction', summary: 'COMPACTION-KEPT', firstKeptEntryId: 'aaa00002' });
  user('89058163', 'ACTIVE-PROMPT');
  add('legacy', { type: 'custom_message', customType: 'blank-state', content: 'OLD_MOUNT' });
  add('meter', { type: 'custom_message', customType: 'state-meter', content: 'HISTORIC-METER' });
  const tool = call('bash', { command: 'echo NO-EXECUTION' });
  msg('a4', tool);
  msg('bbb00001', { role: 'toolResult', toolName: 'bash', toolCallId: tool.content[0].id, content: [
    { type: 'text', text: 'TOOL-ORIGINAL' }, { type: 'image', data: 'VGVzdA==', mimeType: 'image/png' }], isError: false });
  edit('e6', 'bbb00001', [{ type: 'text', text: '[Released: context_retrieve bbb00001 · bash ~4 tok · receipt]' }]);
  const answer = fauxAssistantMessage('ACTIVE-ANSWER');
  msg('a5', { ...answer, usage: { ...answer.usage, totalTokens: 99000, input: 99000 } });
  const store = await openStore(join(base.root, 'pi-durable', 'one.sqlite'), { models, registry: createRegistry() });
  const root = await store.root(ctx);
  await root.commit(async tx => {
    const raw = [], cards = [], edits = new Map(), compact = entries.find(e => e.type === 'compaction');
    for (const e of entries) {
      if (e.id === compact.firstKeptEntryId) await tx.appendEntry(root.id, { kind: 'blank.pi-summary', head: 'self', model: [{ role: 'user', content: `Earlier conversation summary:\n${compact.summary}`, timestamp: Date.parse(timestamp) }] });
      if (e.message || (e.type === 'custom_message' && e.customType !== 'blank-state')) raw.push(await tx.appendEntry(root.id, { kind: 'blank.pi', data: { piId: e.id, ...(e.customType ? { customType: e.customType } : {}) },
        model: [e.message ?? { role: 'user', content: e.content, timestamp: Date.parse(timestamp) }] }));
      else if (e.customType === 'state-index') cards.push(e);
      else if (e.type === 'context_edit') edits.set(e.targetId, e);
    }
    await tx.appendEntry(root.id, toDurableEntry([...cards, ...edits.values()], { raw }));
  }, ctx);
  await store.close(ctx);
}

test('its edits, compaction and index hold, through new edits and a reopen', async t => {
  const base = home(), { faux, models, model } = scripted();
  await fixture(base, models);
  let s;
  t.after(async () => { await s?.close(); base.done(); });
  const open = () => session(base, { models, model, resume: true });
  s = open();
  let first, list, turn, original, image, after;
  faux.setResponses([
    c => { first = flat(c); return call('context_inspect', { view: 'released' }); },
    c => { list = lastResult(c); return call('context_retrieve', { id: 'aaa00001' }); },
    c => { turn = lastResult(c); return call('context_retrieve', { id: 'bbb00001' }); },
    c => { original = lastResult(c); return call('context_retrieve', { id: 'bbb00001', image: 0 }); },
    c => { image = flat(c.messages.at(-1)); return call('context_release', { ids: ['89058163'], note: 'new card' }); },
    c => { after = flat(c); return fauxAssistantMessage('OK'); },
  ]);
  const events = await s.turn('NEXT');
  assert.equal(events.at(-1).reason, 'done', events.at(-1).error);
  assert.equal(events.filter(e => e.type === 'message').length, 1);
  assert.ok(!events.some(e => e.type === 'tool.started' && e.name === 'bash'));
  assert.doesNotMatch(first, /DROPPED-|SHELVED-|OLD_MOUNT|COMPACTED-|SUPERSEDED|TOOL-ORIGINAL/);
  assert.match(first, /COMPACTION-KEPT.*context_retrieve aaa00002.*ACTIVE-PROMPT.*context_retrieve bbb00001.*ACTIVE-ANSWER.*2 active turns · 2 indexed/);
  assert.doesNotMatch(first, /State before prompt: ~99000/);
  assert.match(list, /aaa00001 .*turn · dropped · LEGACY INPUT.*remember pine/);
  assert.match(list, /aaa00002 .*turn · shelved · LEGACY INPUT.*remember fir/);
  assert.match(turn, /DROPPED-PROMPT[\s\S]*DROPPED-ANSWER/);
  assert.match(original, /TOOL-ORIGINAL/);
  assert.match(image, /VGVzdA==/);
  assert.doesNotMatch(after, /ACTIVE-ANSWER|ACTIVE-PROMPT|HISTORIC-METER/);
  assert.match(after, /context_retrieve 89058163 .*new card/);
  await s.close();
  s = open();
  let reopened, recovered, history, old;
  faux.setResponses([c => { reopened = flat(c); return call('context_retrieve', { id: '89058163' }); },
    c => { recovered = lastResult(c); return call('context_inspect', { view: 'history', excerpts: true }); },
    c => { history = lastResult(c); return call('context_retrieve', { id: 'forgot' }); },
    c => { old = lastResult(c); return fauxAssistantMessage('OK2'); }]);
  await s.turn('NEXT-AGAIN');
  assert.equal(reopened.match(/COMPACTION-KEPT/g)?.length, 1);
  assert.match(reopened, /3 indexed/);
  assert.match(recovered, /ACTIVE-PROMPT[\s\S]*ACTIVE-ANSWER/);
  assert.match(history, /id=forgot .*compacted.*LEGACY INPUT.*COMPACTED-PROMPT/);
  assert.doesNotMatch(history, /OLD_MOUNT|HISTORIC-METER/);
  assert.match(old, /LEGACY INPUT.*\nCOMPACTED-PROMPT[\s\S]*COMPACTED-ANSWER/);
});

test('a lost store is said, never replaced by an empty conversation', async t => {
  const base = home(), { models, model } = scripted(), s = session(base, { models, model, resume: true });
  t.after(async () => { await s.close(); base.done(); });
  assert.match((await s.turn('NO')).at(-1).error, /one\.sqlite, is missing/);
  assert.match((await s.turn('NO')).at(-1).error, /one\.sqlite, is missing/);
});
