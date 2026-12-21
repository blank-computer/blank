import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { call, fauxAssistantMessage, flat, home, lastResult, scripted, session } from './durable-helper.mjs';

function fixture(base) {
  const dir = join(base.root, 'pi-sessions', 'one');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'time_one-abc.jsonl');
  const entries = [{ type: 'session', version: 3, id: 'one-abc' }];
  const timestamp = '2026-12-01T08:09:10.000Z';
  let leaf = null;
  const add = (id, fields) => { entries.push({ id, parentId: leaf, timestamp, ...fields }); leaf = id; };
  const msg = (id, message) => add(id, { type: 'message', message: { timestamp: Date.parse(timestamp), ...message } });
  const user = (id, content) => msg(id, { role: 'user', content });
  const edit = (id, targetId, content) => add(id, { type: 'context_edit', targetId, replacement: content == null ? null : { content } });
  const card = (id, turn, note, ...ids) => add(id, { type: 'custom', customType: 'state-index', data: { id: turn, kind: 'turn', note, entryIds: [turn, ...ids] } });
  msg('sys', { role: 'system', content: 'STALE-SYSTEM' });
  user('skip', 'WRONG-BRANCH');
  leaf = 'sys';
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
  add('meter', { type: 'custom_message', customType: 'state-meter', content: 'HISTORIC-METER' });
  const tool = call('bash', { command: 'echo NO-EXECUTION' });
  msg('a4', tool);
  msg('bbb00001', { role: 'toolResult', toolName: 'bash', toolCallId: tool.content[0].id, content: [
    { type: 'text', text: 'TOOL-ORIGINAL' }, { type: 'image', data: 'VGVzdA==', mimeType: 'image/png' }], isError: false });
  edit('e6', 'bbb00001', [{ type: 'text', text: '[Released: context_retrieve bbb00001 · bash ~4 tok · receipt]' }]);
  msg('a5', fauxAssistantMessage('ACTIVE-ANSWER'));
  const source = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(file, source);
  return { file, source };
}

test('CLI branch, edits, compaction and index survive migration, retry, new edits and SQLite reopen', async t => {
  const base = home(), { file, source } = fixture(base), { faux, models, model } = scripted();
  let s;
  t.after(async () => { await s?.close(); base.done(); });
  const open = resume => session(base, { models, model, thread: 'one', resume });
  s = open(file);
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
  assert.doesNotMatch(first, /DROPPED-|SHELVED-|WRONG-BRANCH|STALE-SYSTEM|COMPACTED-|SUPERSEDED|TOOL-ORIGINAL/);
  assert.match(first, /COMPACTION-KEPT.*context_retrieve aaa00002.*ACTIVE-PROMPT.*context_retrieve bbb00001.*ACTIVE-ANSWER.*2 active turns · 2 indexed/);
  assert.match(list, /aaa00001 .*turn · dropped · remember pine/);
  assert.match(list, /aaa00002 .*turn · shelved · remember fir/);
  assert.match(turn, /DROPPED-PROMPT[\s\S]*DROPPED-ANSWER/);
  assert.match(original, /TOOL-ORIGINAL/);
  assert.match(image, /VGVzdA==/);
  assert.doesNotMatch(after, /ACTIVE-ANSWER|ACTIVE-PROMPT|HISTORIC-METER/);
  assert.match(after, /context_retrieve 89058163 .*new card/);
  assert.equal(readFileSync(file, 'utf8'), source);
  const stored = s.stored();
  await s.close();
  // A crash between commit and saving the new id leaves the source pointer in meta.json.
  s = open(file);
  assert.equal(await s.s.carryOn(), false);
  assert.equal(s.stored(), stored);
  await s.close();
  unlinkSync(file);
  s = open(stored);
  let reopened, recovered;
  faux.setResponses([c => { reopened = flat(c); return call('context_retrieve', { id: '89058163' }); },
    c => { recovered = lastResult(c); return fauxAssistantMessage('OK2'); }]);
  await s.turn('NEXT-AGAIN');
  assert.equal(reopened.match(/COMPACTION-KEPT/g)?.length, 1);
  assert.match(reopened, /3 indexed/);
  assert.match(recovered, /ACTIVE-PROMPT[\s\S]*ACTIVE-ANSWER/);
});

test('a broken branch or a different thread’s file never becomes an empty replacement session', async t => {
  const base = home(), { file, source } = fixture(base), { models, model } = scripted();
  const s = session(base, { models, model, thread: 'one', resume: file });
  const other = session(base, { engine: s.engine, model, thread: 'other', resume: file });
  t.after(async () => { await other.close(); await s.close(); base.done(); });
  assert.match((await other.turn('NO')).at(-1).error, /Not this thread/);
  writeFileSync(file, source + '{"id":"bad","parentId":"absent"}\n');
  assert.match((await s.turn('NO')).at(-1).error, /Broken Pi branch/);
  assert.equal(s.stored(), undefined);
  assert.equal(other.stored(), undefined);
});
