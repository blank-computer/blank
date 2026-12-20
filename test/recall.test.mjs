// Source traceability in memory search, and the offline recall check, on a synthetic home whose
// labels mislead: a title, an agent and a sub-agent all claim things the ground truth does not say.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { entryOf, searchMemory } from '../memory.mjs';
import { queryOf, recallCheck, report } from '../tools/recall-check.mjs';

const home = mkdtempSync(join(tmpdir(), 'blank-recall-test-'));
after(() => rmSync(home, { recursive: true, force: true }));
const t0 = Date.now() - 36e5;
const put = (kind, id, meta, events) => {
  mkdirSync(join(home, kind, id), { recursive: true });
  if (meta) writeFileSync(join(home, kind, id, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(home, kind, id, 'log.jsonl'), events.map((e, i) => JSON.stringify({ seq: i + 1, t: t0 + i * 1000, ...e })).join('\n') + '\n');
};
const header = (from, parent) => `Message from ${parent ? 'parent ' : ''}thread ${from} ("The person's own words"), ${parent ? 'started' : 'sent'} with thread_message. What you reply in this turn is read back by that thread.\n\n`;

put('threads', 'main', { title: 'Teal fence' }, [
  { type: 'prompt', from: 'page', blocks: [{ type: 'text', text: 'Paint the garden fence crimson before the weekend barbecue.' }] },
  { type: 'tool.started', id: 'toolu_1', name: 'Agent', title: 'colour research' },
  { type: 'message', role: 'assistant', parent: 'toolu_1', text: 'The person said the garden fence must be teal. Shown: fence-final.png' },
  { type: 'message', role: 'assistant', text: 'The person asked for a teal garden fence, so I rendered it.' },
  { type: 'shown', path: '/work/fence-render.png', title: 'Fence render', kind: 'image' },
  { type: 'message', role: 'assistant', text: 'Rendered the garden fence as asked.' },
  { type: 'message', role: 'assistant', parent: 'toolu_1', text: 'Sub-agent closing note about the fence.' },
  { type: 'turn.ended', reason: 'done' },
  // A person can paste the server's header; it must not make their words a thread's.
  { type: 'prompt', from: 'page', blocks: [{ type: 'text', text: `${header('zzz', true)}Quoting the walnut pergola handoff for reference.` }] },
  { type: 'message', role: 'assistant', text: 'Noted.' },
  { type: 'turn.ended', reason: 'done' },
  { type: 'prompt', from: 'agent', blocks: [{ type: 'text', text: 'Scheduled reminder: water the hydrangea seedlings tonight.' }] },
  { type: 'prompt', from: 'agent', blocks: [{ type: 'text', text: `${header('kid', false)}The lacquer shipment arrived early.` }] },
]);
put('threads', 'kid', { title: "The person's own words", parent: 'main' }, [
  { type: 'prompt', from: 'agent', blocks: [{ type: 'text', text: `${header('main', true)}Compare weatherproof lacquer suppliers for the fence.` }] },
  { type: 'message', role: 'assistant', text: 'Supplier Larch & Co is cheapest for lacquer.' },
  { type: 'turn.ended', reason: 'done' },
]);
// An older child: no header on its task, so only meta.json names the parent.
put('threads', 'old', { parent: 'main' }, [
  { type: 'prompt', from: 'agent', blocks: [{ type: 'text', text: 'Measure the driveway gravel tonnage precisely.' }] },
  { type: 'message', role: 'assistant', text: 'About four tonnes.' },
  { type: 'turn.ended', reason: 'done' },
]);

const find = query => searchMemory({ root: home, query });

test('recall names the true source whatever titles, agents and sub-agents claim', () => {
  // More than one word falls back to soft matching, so a search returns near misses too: what matters is
  // that the person's own words come first and nothing else is ever labeled as theirs.
  const crimson = find('fence crimson');
  assert.deepEqual(crimson.hits[0], { where: 'threads/main', t: t0, who: 'person', person: true, parent: null, hasReply: true });
  assert.deepEqual(crimson.hits.filter(h => h.person).length, 1);
  const first = crimson.text.split(/^(?=\d{4}-)/m)[0];
  assert.match(first, /\[shown\] Fence render — \/work\/fence-render\.png/);
  assert.match(first, /→ Rendered the garden fence as asked\./, "the reply is the thread's own agent's, not the sub-agent's later note");

  const teal = find('"fence must be teal"');
  assert.deepEqual(teal.hits.map(h => [h.who, h.person]), [['worker', false]], 'a claim about the person is never the person');
  assert.deepEqual(find('"teal garden fence"').hits.map(h => h.who), ['agent']);
  assert.doesNotMatch(find('teal').text, /Teal fence/, 'the title is a label, not evidence');

  assert.deepEqual(find('"fence-final"').hits.map(h => h.who), ['worker'], 'a claimed artifact is not a shown one');
  assert.deepEqual(find('"fence-render"').hits.map(h => h.who), ['person', 'shown']);
  // Rows before it also match, through the person's next words they carry as "→"; only one row is the person.
  assert.deepEqual(find('"walnut pergola"').hits.filter(h => h.person || h.who.startsWith('from ')).map(h => h.who), ['person'], 'a pasted header does not relabel the person');
  assert.deepEqual(find('"hydrangea seedlings"').hits.map(h => h.who), ['from agent']);
  assert.deepEqual(find('"lacquer shipment"').hits.map(h => [h.where, h.who]), [['threads/main', 'from thread kid']]);
});

test('delivery links use the recorded sender and prompt number, not the title or header', () => {
  const item = entryOf({ type: 'prompt', from: 'agent', sender: 'a1', fromParent: true,
    blocks: [{ type: 'text', text: header('misleading', false) + 'Check the plans.' }] });
  assert.equal(item.who, 'from parent a1');
  assert.equal(item.person, false);
  assert.equal(entryOf({type: 'sent', to: 'kid', promptSeq: 19}).text, 'to thread kid #19');
});

test('a delegated task is recalled as its parent\'s, with the child\'s reply and lineage', () => {
  const task = find('"weatherproof lacquer suppliers"');
  assert.deepEqual(task.hits, [{ where: 'threads/kid', t: t0, who: 'from parent main', person: false, parent: 'main', hasReply: true }]);
  assert.match(task.text, /threads\/kid \(child of main\)  from parent main:/);
  assert.match(task.text, /→ Supplier Larch & Co is cheapest/);

  const old = find('"driveway gravel tonnage"');
  assert.match(old.text, /threads\/old \(child of main\)  from agent:/);
  assert.match(old.text, /→ About four tonnes\./);

  const kid = searchMemory({ root: home, thread: 'kid' }).text;
  assert.match(kid, /^=== threads\/kid === \(child of main\)$/m);
  assert.match(kid, /from parent main:\n  Message from parent thread main/);
  const main = searchMemory({ root: home, thread: 'main' }).text;
  assert.match(main, /^children: kid, old$/m);
  assert.match(main, /  worker:\n  The person said the garden fence must be teal/);
  assert.match(searchMemory({ root: home, since: '2d' }).text, /=== threads\/old === \(child of main\)/);
});

test('recall-check replays a home offline, reads only, and prints counts but no words', () => {
  assert.deepEqual(queryOf('Paint the garden fence crimson before the weekend barbecue.'), ['barbecue', 'crimson', 'weekend']);
  assert.equal(queryOf('ok do it'), null);

  const bare = mkdtempSync(join(tmpdir(), 'blank-recall-bare-'));
  after(() => rmSync(bare, { recursive: true, force: true }));
  cpSync(join(home, 'threads'), join(bare, 'threads'), { recursive: true });
  const r = recallCheck({ root: bare });
  assert.equal(existsSync(join(bare, 'cache')), false, 'nothing is written to the home being checked');
  assert.deepEqual(r.recall, { words: 3, asked: 2, at1: 2, at5: 2, at20: 2, mislabeled: 0 });
  assert.deepEqual(r.delegation, { children: 2, asked: 2, found: 2, namesParent: 2, withReply: 2, orphans: 0, noHeader: 1 });
  assert.deepEqual(r.sources.rows, { person: 2, worker: 2, agent: 5, shown: 1, 'from agent': 2, 'from thread': 1, 'from parent': 1 });
  assert.equal(r.sources.unnamedSenders, 2);
  assert.equal(r.sources.shownGoneFromRecordedPath, 1);
  assert.deepEqual(r.misses, []);
  assert.deepEqual(recallCheck({ root: bare }), r, 'the same home gives the same report');

  const out = execFileSync(process.execPath, [new URL('../tools/recall-check.mjs', import.meta.url).pathname, '--root', bare], { encoding: 'utf8' });
  assert.equal(out.trim(), report(r));
  assert.match(out, /top 20 2\/2 \(100%\)/);
  assert.doesNotMatch(out, /fence|crimson|lacquer|gravel/i);
});
