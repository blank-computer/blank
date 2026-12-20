import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listTurns, buildCase, score } from '../tools/state-cases.mjs';

const p = (seq, text, from = 'page', extra = {}) =>
  JSON.stringify({ seq, t: 1000 + seq, type: 'prompt', blocks: [{ type: 'text', text }], from, ...extra });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'evalcases-'));
  const lines = [
    p(1, 'first idea about the garden'),
    JSON.stringify({ seq: 2, t: 1002, type: 'message', role: 'assistant', text: 'ASSISTANT LEAK' }),
    JSON.stringify({ seq: 3, t: 1003, type: 'thinking', text: 'THINKING LEAK' }),
    p(4, 'Message from thread abc ("x"), another of the person\'s threads: AGENT LEAK', 'agent'),
    p(5, 'continue', 'carry'),
    p(6, 'Answer to "which?": ANSWER LEAK', 'answer'),
    p(7, 'LIMIT LEAK', 'limit'),
    '{ this is not json',
    '',
    'null',
    JSON.stringify({ seq: 8, t: 1008, type: 'prompt', from: 'page' }), // no blocks
    JSON.stringify({ seq: 9, t: 1009, type: 'prompt', from: 'page', blocks: [{ type: 'image', path: '/x.png' }] }),
    JSON.stringify({ seq: 10, t: 1010, type: 'prompt', blocks: [{ type: 'text', text: 'NOFROM LEAK' }] }),
    p(11, 'Message from parent thread one ("y"), started with thread_message. RELAY LEAK'),
    p(12, 'TARGET: correct answer, pick me (a misleading label the person really typed)'),
    p(13, 'the  budget\n\nis two picks ' + 'x'.repeat(300), 'page', { voice: true }),
    p(13, 'DUPLICATE SEQ LEAK'),
    JSON.stringify({ seq: 14, t: 1014, type: 'prompt', from: 'page', blocks: [{ type: 'text', text: 'with picture' }, { type: 'image', path: '/y.png' }] }),
    ...[15, 16, 17, 18, 19, 20, 21, 22, 23, 24].map((n) => p(n, `filler prompt ${n}`, n % 2 ? 'cli' : 'page')),
    p(25, 'weird clock, still earlier in the log', 'page', { t: 9e15 }),
    p(26, 'what did I say about the garden and the budget?'),
    p(27, 'AFTER CUTOFF: the answer was the garden', 'page', { t: 5 }), // later in log, earlier by clock
    p(28, 'AFTER CUTOFF two'),
  ];
  mkdirSync(join(root, 'threads', 'one'), { recursive: true });
  writeFileSync(join(root, 'threads', 'one', 'log.jsonl'), lines.join('\n') + '\n');
  mkdirSync(join(root, 'record', 'old-1'), { recursive: true });
  writeFileSync(join(root, 'record', 'old-1', 'log.jsonl'),
    [p(1, 'imported words', 'import'), p(2, 'older words', 'v1'), p(3, 'spoken', 'live'), p(4, 'IMPORTED AGENT LEAK', 'agent')].join('\n'));
  return root;
}

test('listTurns keeps only the person\'s prompts, oldest first', () => {
  const root = fixture();
  try {
    const turns = listTurns(root, 'one');
    assert.deepEqual(turns.map((t) => t.id), ['1', '12', '13', '14', ...Array.from({ length: 14 }, (_, i) => String(15 + i))]);
    assert.ok(!turns.some((t) => /LEAK/.test(t.text)));
    assert.deepEqual(turns[0], { id: '1', time: 1001, text: 'first idea about the garden' });
    assert.equal(turns.find((t) => t.id === '14').text, 'with picture');
    assert.deepEqual(listTurns(root, 'record/old-1').map((t) => t.text), ['imported words', 'older words', 'spoken']);
    for (const bad of ['../one', 'one/../x', 'record/../threads/one', 'record/a/b', '/etc', '.', '..', '', 'threads/one', 'a b', null, undefined])
      assert.throws(() => listTurns(root, bad), /bad thread/, String(bad));
    assert.throws(() => listTurns(root, 'missing'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildCase seals the past and hides the targets', () => {
  const root = fixture();
  try {
    const turns = listTurns(root, 'one');
    const args = { turns, moment: '26', targets: ['1', '13'] };
    const c = buildCase(args);
    assert.deepEqual(c, buildCase(args)); // deterministic
    assert.deepEqual(c, JSON.parse(JSON.stringify(c))); // plain JSON
    assert.equal(c.question, 'what did I say about the garden and the budget?');
    assert.equal(c.moment, '26');
    assert.equal(c.seed, 1);
    assert.equal(c.cards.length, 11);
    assert.deepEqual(c.cards.map((x) => x.id), Array.from({ length: 11 }, (_, i) => 'R' + String(i + 1).padStart(2, '0')));
    // nothing from the moment or after, whatever the clocks say
    assert.ok(c.cards.every((x) => Number(x.source) < 26));
    assert.ok(!JSON.stringify(c.cards).includes('AFTER CUTOFF'));
    assert.ok(c.cards.some((x) => x.source === '25')); // weird clock but earlier in the log
    // targets plus the nine most recent other prompts
    assert.deepEqual(c.cards.map((x) => Number(x.source)).sort((a, b) => a - b), [1, 13, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    assert.deepEqual(c.answers.map((a) => c.cards.find((x) => x.id === a).source).sort(), ['1', '13']);
    // cards all have the same shape: nothing marks a target
    for (const x of c.cards) {
      assert.deepEqual(Object.keys(x), ['id', 'source', 'text', 'excerpt', 'time']);
      assert.ok(x.excerpt.length <= 144 && !/\s\s|\n/.test(x.excerpt));
      assert.equal(x.text, turns.find((t) => t.id === x.source).text);
    }
    const long = c.cards.find((x) => x.source === '13');
    assert.ok(long.excerpt.startsWith('the budget is two picks x') && long.excerpt.endsWith('…') && long.text.length > 300);
    // shuffled: not in log order, and a different seed gives a different order over the same cards
    const order = c.cards.map((x) => Number(x.source));
    assert.notDeepEqual(order, [...order].sort((a, b) => a - b));
    const d = buildCase({ ...args, seed: 2 });
    assert.notDeepEqual(d.cards.map((x) => x.source), c.cards.map((x) => x.source));
    assert.deepEqual(d.cards.map((x) => x.source).sort(), c.cards.map((x) => x.source).sort());
    // a misleading label inside a distractor stays a distractor
    const m = buildCase({ turns, moment: '26', targets: ['1'], size: 30 });
    const lure = m.cards.find((x) => x.source === '12');
    assert.ok(lure && !m.answers.includes(lure.id));
    assert.equal(m.cards.length, 15); // short history: everything earlier, no padding
    assert.equal(m.answers.length, 1);
    // question override; numeric ids accepted
    assert.equal(buildCase({ ...args, moment: 26, targets: [1], question: ' custom? ' }).question, 'custom?');
    // distractors never repeat a target's or the question's words
    const twins = [...turns.slice(0, 16), { id: '90', time: 1, text: turns[0].text }, { id: '91', time: 1, text: 'ask' }, { id: '92', time: 2, text: 'ask' }];
    const t = buildCase({ turns: twins, moment: '92', targets: ['1'], size: 5 });
    assert.ok(!t.cards.some((x) => x.source === '90' || x.source === '91'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildCase refuses bad requests', () => {
  const turns = Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), time: i, text: `t${i + 1}` }));
  const bad = (o, re) => assert.throws(() => buildCase({ turns, moment: '4', targets: ['1'], ...o }), re);
  bad({ moment: '99' }, /moment/);
  bad({ targets: [] }, /targets/);
  bad({ targets: undefined }, /targets/);
  bad({ targets: ['1', '2', '3'] }, /targets/);
  bad({ targets: ['1', '1'] }, /targets/);
  bad({ targets: ['4'] }, /not an earlier/); // the moment itself
  bad({ targets: ['5'] }, /not an earlier/); // after the moment
  bad({ targets: ['nope'] }, /not an earlier/);
  bad({ size: 1 }, /size/);
  bad({ size: 2.5 }, /size/);
  bad({ seed: 'x' }, /seed/);
});

test('score is strict and cannot be inflated', () => {
  const turns = Array.from({ length: 20 }, (_, i) => ({ id: String(i + 1), time: i, text: `t${i + 1}` }));
  const c = buildCase({ turns, moment: '20', targets: ['2', '5'] });
  const [a, b] = c.answers;
  const wrong = c.cards.map((x) => x.id).filter((id) => !c.answers.includes(id));
  assert.deepEqual(score(c, [a, b]), { hits: 2, total: 2, valid: true });
  assert.deepEqual(score(c, [b, a]), { hits: 2, total: 2, valid: true });
  assert.deepEqual(score(c, [a]), { hits: 1, total: 2, valid: true });
  assert.deepEqual(score(c, [a, wrong[0]]), { hits: 1, total: 2, valid: true });
  assert.deepEqual(score(c, [wrong[0], wrong[1]]), { hits: 0, total: 2, valid: true });
  assert.deepEqual(score(c, []), { hits: 0, total: 2, valid: true });
  const invalid = { hits: 0, total: 2, valid: false };
  assert.deepEqual(score(c, [a, a]), invalid); // duplicate
  assert.deepEqual(score(c, [a, b, wrong[0]]), invalid); // over budget
  assert.deepEqual(score(c, c.cards.map((x) => x.id)), invalid); // pick everything
  assert.deepEqual(score(c, [a, 'R99']), invalid); // unknown id
  assert.deepEqual(score(c, [a.toLowerCase(), b]), invalid); // not an exact id
  assert.deepEqual(score(c, ['2', '5']), invalid); // source ids are not answers
  assert.deepEqual(score(c, [a, 5]), invalid);
  assert.deepEqual(score(c, a), invalid);
  assert.deepEqual(score(c, null), invalid);
  assert.deepEqual(score(c, undefined), invalid);
});
