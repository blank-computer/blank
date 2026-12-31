// Subscriptions that run out: the conversation moves to one with room by itself, and no message is lost.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { chatgpt, gemini, LIMIT, openRooms, SPENT, SUBSCRIPTIONS } from '../engine/usage.mjs';
import { call, fauxAssistantMessage, flat, home, session } from './durable-helper.mjs';

const SAID = 'Codex error: The usage limit has been reached';
const HOUR = 3600_000;
const spent = (text = SAID) => fauxAssistantMessage('', { stopReason: 'error', errorMessage: text });
const windows = (five, week, more = []) => [{ name: '5 hours', used: five, resets: Date.now() + 2 * HOUR }, { name: 'Week', used: week, resets: Date.now() + 50 * HOUR }, ...more];

// Two subscriptions, `a` and `b`, each with one driver. `left.a` is what a reading of it gives (null: it cannot be read).
function pair(base, { left, size = {} } = {}) {
  const models = createModels(), subscriptions = {}, out = { left, models };
  for (const name of ['a', 'b']) {
    out[name] = fauxProvider({ provider: `sub-${name}`, models: [{ id: `${name}-1`, name: `Model ${name.toUpperCase()}`, contextWindow: size[name] ?? 1_000_000 }] });
    models.setProvider(out[name].provider);
    subscriptions[`sub-${name}`] = { service: `Service ${name.toUpperCase()}`, driver: `${name}-1`,
      read: async () => { if (!left[name]) throw new Error('unreadable'); return { plan: 'Plus', windows: left[name] }; } };
  }
  out.open = extra => session(base, { model: 'sub-a/a-1', models, subscriptions, settings: { retry: { maxRetries: 0 } }, ...extra });
  return out;
}
const answers = ev => ev.filter(e => e.type === 'message' && !e.interim).map(e => [e.model, e.text]);
const moves = ev => ev.filter(e => e.type === 'model.selected').map(e => e.model);
const notices = ev => ev.filter(e => e.type === 'notice').map(e => e.text);
const calls = f => f.state.callCount;

test('at 5% of the 5 hours or 2% of the week the next turn runs elsewhere; just above, it stays', async () => {
  for (const [five, week, moved] of [[0.95, 0.1, true], [0.94, 0.1, false], [0.1, 0.98, true], [0.1, 0.97, false]]) {
    const base = home(), p = pair(base, { left: { a: windows(five, week), b: windows(0.2, 0.2) } }), t = p.open();
    try {
      let seen;
      const reply = c => { seen = flat(c); return fauxAssistantMessage('OK'); };
      p.a.setResponses([reply]); p.b.setResponses([reply]);
      const ev = await t.turn('HELLO');
      assert.deepEqual(answers(ev), [[moved ? 'sub-b/b-1' : 'sub-a/a-1', 'OK']], `${five} ${week}`);
      assert.equal(calls(p.a), moved ? 0 : 1);
      assert.deepEqual(moves(ev), moved ? ['sub-b/b-1'] : []);
      if (moved) assert.match(notices(ev).join(), new RegExp(`^Now on Model B on Service B Plus: Model A has ${five > 0.9 ? 5 : 2}% of its ${five > 0.9 ? '5 hours' : 'week'} left\\.$`));
      assert.ok(seen.includes(`You are Model ${moved ? 'B on Service B' : 'A on Service A'} Plus. Left: ${moved ? 80 : Math.round((1 - five) * 100)}% of its 5 hours`), seen);
    } finally { await t.close(); base.done(); }
  }
});

test('a week for one model says nothing about another', () => {
  const rooms = openRooms({ 'claude-code': { service: 'Claude', driver: 'claude-opus-5-6', read: async () => ({}) } });
  rooms.heard('claude-code', windows(0.1, 0.1, [{ name: 'Week (Fable)', used: 0.99, resets: null }]));
  assert.equal(rooms.room({ provider: 'claude-code', id: 'claude-opus-5-6' }).state, 'room');
  assert.equal(rooms.room({ provider: 'claude-code', id: 'claude-fable-5-2' }).state, 'low');
});

test('only Claude and ChatGPT are ever moved to, and limits are told from passing refusals', () => {
  assert.deepEqual(Object.entries(SUBSCRIPTIONS).map(([k, v]) => `${k}/${v.driver}`), ['claude-code/claude-opus-5-6', 'openai-codex/gpt-6.3-astra']);
  for (const text of [SAID, "You've hit your session limit", "You've reached your Fable limit for this week", "429 You've reached your monthly Google AI Ultra allowance", 'Claude Code billing: not accepted']) assert.ok(SPENT.test(text) && LIMIT.test(text), text);
  for (const text of ['429 overloaded', 'rate limit exceeded, slow down']) assert.ok(!SPENT.test(text) && LIMIT.test(text), text);
});

test('a limit in the middle of a turn: the same turn goes on elsewhere, and no tool runs twice', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.5, 0.1), b: windows(0.2, 0.2) } }), t = p.open();
  try {
    let seen;
    p.a.setResponses([call('bash', { command: `echo ran >> ${base.root}/ran` }), () => { p.left.a = windows(1, 0.2); return spent(); }]);
    p.b.setResponses([c => { seen = flat(c); return fauxAssistantMessage('FINISHED'); }]);
    const ev = await t.turn('DO-IT');
    assert.deepEqual(answers(ev), [['sub-b/b-1', 'FINISHED']]);
    assert.equal(readFileSync(join(base.root, 'ran'), 'utf8'), 'ran\n');
    assert.equal(ev.filter(e => e.type === 'turn.ended').length, 1);
    assert.equal(ev.at(-1).reason, 'done');
    assert.ok(!ev.some(e => e.limit));
    assert.ok(seen.includes('DO-IT') && seen.includes('the message before this got no answer') && seen.includes('do not repeat them'));
    assert.match(notices(ev).join(), /^Now on Model B on Service B Plus: Model A has run out, back /);
  } finally { await t.close(); base.done(); }
});

test('both refuse: each is asked once, the turn ends, and nothing loops', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.5, 0.1), b: windows(0.5, 0.2) } }), t = p.open();
  try {
    p.a.setResponses([spent(), spent(), spent()]); p.b.setResponses([spent(), spent(), spent()]);
    const ev = await t.turn('HELLO');
    assert.equal(ev.at(-1).reason, 'limit');
    assert.deepEqual([calls(p.a), calls(p.b)], [1, 1]);
    assert.match(notices(ev).at(-1), /^Nothing can answer right now/);
    assert.ok(ev.find(e => e.limit).resets > Date.now());
    assert.deepEqual(ev.at(-1).choices, [], 'neither of them is offered again');
  } finally { await t.close(); base.done(); }
});

test('both empty: said with the earliest reset, no model is asked, and every message is answered when one is back, after a restart too', async () => {
  const base = home(), p = pair(base, { left: { a: windows(1, 0.1), b: windows(0.1, 1) } });
  let t = p.open();
  try {
    for (const text of ['FIRST', 'SECOND', 'THIRD']) {
      const ev = await t.turn(text);
      assert.equal(ev.at(-1).reason, 'limit');
      assert.match(notices(ev).join(), /^Nothing can answer right now: Model A has run out, back .*; Model B has run out, back .* Your messages are kept and will be answered /);
      assert.equal(ev.find(e => e.limit).resets, p.left.a[0].resets);
      assert.equal(ev.at(-1).resets, p.left.a[0].resets, 'the server is told when to ask again');
    }
    assert.deepEqual([calls(p.a), calls(p.b)], [0, 0]);
    await t.close();
    p.left.a = windows(0, 0.1);
    let seen;
    p.a.setResponses([c => { seen = flat(c); return fauxAssistantMessage('ALL-THREE'); }, c => { seen = flat(c.messages.at(-1)); return fauxAssistantMessage('NEXT'); }]);
    t = p.open({ resume: true });
    assert.deepEqual(answers(await t.turn('continue')), [['sub-a/a-1', 'ALL-THREE']]);
    for (const text of ['FIRST', 'SECOND', 'THIRD', 'the 3 messages before this got no answer']) assert.ok(seen.includes(text), text);
    await t.turn('more');
    assert.ok(!seen.includes('got no answer'), 'once answered, nothing is owed');
  } finally { await t.close(); base.done(); }
});

test('messages sent into a turn that then hits its limit are all heard by the next model', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.5, 0.1), b: windows(0.2, 0.2) } }), t = p.open();
  try {
    const seen = [];
    p.a.setResponses([async () => { await new Promise(r => setTimeout(r, 400)); return spent(); }, spent(), spent(), spent()]);
    p.b.setResponses(Array.from({ length: 5 }, () => c => { seen.push(flat(c)); return fauxAssistantMessage('OK'); }));
    t.s.prompt([{ type: 'text', text: 'FIRST' }]);
    await new Promise(r => setTimeout(r, 200));
    t.s.prompt([{ type: 'text', text: 'SECOND' }]);
    t.s.prompt([{ type: 'text', text: 'THIRD' }]);
    const end = await t.until(e => e.type === 'turn.ended');
    assert.equal(end.reason, 'done');
    for (const text of ['FIRST', 'SECOND', 'THIRD']) assert.ok(seen.at(-1).includes(text), text);
    assert.equal(t.s.busy(), false);
  } finally { await t.close(); base.done(); }
});

test('the same with nowhere to go: they are kept, and heard when there is room', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.5, 0.1), b: windows(1, 0.2) } }), t = p.open();
  try {
    p.a.setResponses([async () => { await new Promise(r => setTimeout(r, 400)); p.left.a = windows(1, 0.1); return spent(); }, spent(), spent(), spent(), spent()]);
    t.s.prompt([{ type: 'text', text: 'FIRST' }]);
    await new Promise(r => setTimeout(r, 200));
    for (const text of ['SECOND', 'THIRD']) t.s.prompt([{ type: 'text', text }]);
    assert.equal((await t.until(e => e.type === 'turn.ended')).reason, 'limit');
    assert.equal((await t.turn('FOURTH')).at(-1).reason, 'limit');
    p.left.b = windows(0, 0.2);
    const seen = [];
    p.b.setResponses(Array.from({ length: 5 }, () => c => { seen.push(flat(c)); return fauxAssistantMessage('OK'); }));
    assert.equal((await t.turn('FIFTH')).at(-1).reason, 'done');
    for (const text of ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH']) assert.ok(seen.at(-1).includes(text), text);
  } finally { await t.close(); base.done(); }
});

test('it stays where it moved when the old subscription refills, and never goes back and forth between two nearly empty ones', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.96, 0.1), b: windows(0.5, 0.2) } }), t = p.open();
  try {
    const ok = Array.from({ length: 9 }, () => fauxAssistantMessage('OK'));
    p.a.setResponses(ok); p.b.setResponses(ok);
    assert.deepEqual(moves(await t.turn('one')), ['sub-b/b-1']);
    p.left.a = windows(0, 0);
    assert.deepEqual(moves(await t.turn('two')), []);
    // Now both are nearly empty: it stays, says so once, and uses what is left.
    p.left.a = windows(0.97, 0.1); p.left.b = windows(0.96, 0.2);
    await t.s.set({ model: 'sub-a/a-1' });
    await t.close();
    const again = p.open({ model: 'sub-b/b-1', resume: true });
    const said = [];
    for (const text of ['three', 'four', 'five']) { const ev = await again.turn(text); assert.deepEqual([moves(ev), answers(ev)], [[], [['sub-b/b-1', 'OK']]]); said.push(...notices(ev)); }
    assert.equal(said.length, 1);
    assert.match(said[0], /^Staying on Model B on Service B Plus until it runs out: /);
    await again.close();
  } finally { base.done(); }
});

test('a model he picks is kept while it has room', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.96, 0.1), b: windows(0.5, 0.2) } }), t = p.open();
  try {
    p.a.setResponses([fauxAssistantMessage('A')]); p.b.setResponses([fauxAssistantMessage('B')]);
    await t.turn('one');
    p.left.a = windows(0.9, 0.1);
    await t.s.set({ model: 'sub-a/a-1' });
    assert.deepEqual(answers(await t.turn('two')), [['sub-a/a-1', 'A']]);
  } finally { await t.close(); base.done(); }
});

test('a limit met while a summary is written moves the turn to the other model too', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.1, 0.1), b: windows(0.1, 0.2) }, size: { a: 100_000 } }), t = p.open();
  try {
    let source, seen;
    p.a.setResponses([fauxAssistantMessage('A'), c => { source = flat(c); return spent(); }]);
    p.b.setResponses([c => { seen = flat(c); return fauxAssistantMessage('B'); }]);
    await t.turn('x'.repeat(200_000));
    const ev = await t.turn('NEXT-WORDS ' + 'y'.repeat(60_000));
    assert.match(source, /summarization assistant/);
    assert.deepEqual(answers(ev), [['sub-b/b-1', 'B']]);
    assert.ok(seen.includes('NEXT-WORDS'));
    assert.equal(ev.at(-1).reason, 'done');
  } finally { await t.close(); base.done(); }
});

test('a conversation too large for the other model stays, is told so, and is kept when its own runs out', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.96, 0.1), b: windows(0.1, 0.2) }, size: { b: 30_000 } }), t = p.open();
  try {
    let seen;
    p.a.setResponses([c => { seen = flat(c); return fauxAssistantMessage('A'); }]);
    const ev = await t.turn('word '.repeat(20_000));
    assert.deepEqual(answers(ev), [['sub-a/a-1', 'A']]);
    assert.match(notices(ev).join(), /too large for Model B \(\d+k tokens, it takes 14k\)/);
    p.left.a = windows(1, 0.1);
    await t.s.set({ model: 'sub-a/a-1' }); // reads it anew
    const end = await t.turn('next');
    assert.equal(end.at(-1).reason, 'limit', JSON.stringify(end));
    assert.match(notices(end).join(), /^Nothing can answer right now: .*too large for Model B/);
    assert.equal(calls(p.b), 0);
    assert.ok(seen.includes('State before prompt'));
  } finally { await t.close(); base.done(); }
});

test('a subscription that cannot be read is tried only when the current one is really out', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.96, 0.1), b: null } }), t = p.open();
  try {
    p.a.setResponses([fauxAssistantMessage('A'), spent()]); p.b.setResponses([fauxAssistantMessage('B')]);
    assert.deepEqual(answers(await t.turn('one')), [['sub-a/a-1', 'A']]);
    assert.deepEqual(answers(await t.turn('two')), [['sub-b/b-1', 'B']]);
  } finally { await t.close(); base.done(); }
});

test('what is left on ChatGPT is read with the sign-in Pi holds; Claude is known by what it said with its last answer', async () => {
  const token = `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct' } })).toString('base64url')}.y`;
  let asked;
  const read = body => chatgpt(async id => id === 'openai-codex' && { auth: { apiKey: token } }, async (url, options) => { asked = { url, ...options.headers }; return { ok: true, json: async () => body }; });
  assert.deepEqual(await read({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_at: 1797782400 }, secondary_window: { used_percent: 26, limit_window_seconds: 604800 } },
    additional_rate_limits: [{ limit_name: 'Spark', rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 604800 }, secondary_window: null } }] }),
  { plan: 'Plus', windows: [{ name: '5 hours', used: 1, resets: 1797782400000 }, { name: 'Week', used: 0.26, resets: null }, { name: 'Week (Spark)', used: 0.05, resets: null }] });
  assert.deepEqual(asked, { url: 'https://chatgpt.com/backend-api/wham/usage', authorization: `Bearer ${token}`, 'chatgpt-account-id': 'acct' });
  assert.deepEqual((await read({})).windows, []);

  assert.equal(SUBSCRIPTIONS['claude-code'].read, undefined);
  const rooms = openRooms(SUBSCRIPTIONS), claude = { provider: 'claude-code', id: 'claude-opus-5-6' };
  await rooms.read(claude, { fresh: true });
  assert.equal(rooms.room(claude).state, 'unknown');
  rooms.heard('claude-code', [{ name: '5 hours', used: 1, resets: Date.now() + HOUR }], Date.now() - HOUR);
  assert.equal(rooms.room(claude).state, 'empty');
});

test('a model that only says what is left with its answers is still known after a restart', async () => {
  const base = home(), p = pair(base, { left: { a: null, b: windows(0.1, 0.1) } });
  let t = p.open();
  try {
    const reset = Math.round(Date.now() / 1000) + 7200;
    p.a.setResponses([{ ...fauxAssistantMessage('A'), diagnostics: [{ type: 'claude-code.rate-limit', timestamp: Date.now(), details: { unifiedWindows: { five_hour: { utilization: 0.97, resetsAt: reset } } } }] }]);
    await t.turn('one');
    await t.close();
    t = p.open({ resume: true });
    p.b.setResponses([fauxAssistantMessage('B')]);
    assert.deepEqual(answers(await t.turn('two')), [['sub-b/b-1', 'B']]);
  } finally { await t.close(); base.done(); }
});

test('at a limit he is offered every other model that is signed in, fits and is not known to be empty; the one he picks answers and is kept', async () => {
  const base = home(), p = pair(base, { left: { a: windows(1, 0.1), b: windows(1, 0.1) } });
  for (const [provider, contextWindow] of [['c', 1_000_000], ['tiny', 100], ['usual', 1_000_000]]) {
    p[provider] = fauxProvider({ provider, models: [{ id: `${provider}-1`, name: `Model ${provider}`, contextWindow }] });
    p.models.setProvider(p[provider].provider);
  }
  mkdirSync(join(base.root, 'no-agent'));
  writeFileSync(join(base.root, 'no-agent', 'settings.json'), JSON.stringify({ defaultProvider: 'usual', defaultModel: 'usual-1' }));
  let t = p.open();
  try {
    const end = (await t.turn('HELLO')).at(-1);
    assert.equal(end.reason, 'limit');
    assert.match(end.text, /^Nothing can answer right now: /);
    assert.deepEqual(end.choices.map(c => c.id), ['usual/usual-1', 'c/c-1']);
    assert.match(end.choices[1].name, /^Model c on /);
    assert.deepEqual(await t.s.set({ model: 'c/none' }), { model: 'Unknown model: c/none' });
    assert.deepEqual(await t.s.set({ model: 'c/c-1' }), {});
    assert.deepEqual(moves(t.events), ['c/c-1'], 'the record keeps it');
    let seen;
    p.c.setResponses([c => { seen = flat(c); return fauxAssistantMessage('C'); }]);
    assert.deepEqual(answers(await t.turn('continue')), [['c/c-1', 'C']]);
    assert.ok(seen.includes('HELLO') && seen.includes('got no answer'));
  } finally { await t.close(); base.done(); }
});

// Everything that can have happened to one message when blank dies before the record has it, and every way the
// subscriptions can stand when it is back.
test('whatever happened before a crash, a message is in the conversation once and is answered once', async () => {
  const full = () => windows(0.1, 0.1), empty = () => windows(1, 0.1);
  const first = { answers: () => fauxAssistantMessage('ANSWER'), spent: () => spent(), busy: () => spent('429 overloaded') };
  let cases = 0;
  for (const [a1, b1] of [[1, 1], [1, 0], [0, 1], [0, 0]]) for (const [name, said] of Object.entries(first)) for (const [a2, b2] of [[1, 1], [1, 0], [0, 1], [0, 0]]) {
    const base = home(), p = pair(base, { left: { a: a1 ? full() : empty(), b: b1 ? full() : empty() } }), of = `${a1}${b1} ${name} ${a2}${b2}`;
    let t = p.open();
    const finals = [];
    const turn = async (text, id, input) => {
      const from = t.events.length;
      if (!await t.s.carryOn(id)) void t.s.prompt([{ type: 'text', text }], { id, input });
      const end = await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
      return end;
    };
    try {
      p.a.setResponses([said, ...Array(3).fill(fauxAssistantMessage('ANSWER'))]); p.b.setResponses([said, ...Array(3).fill(fauxAssistantMessage('ANSWER'))]);
      await turn('THE-MESSAGE', 'prompt:5');
      await t.close();
      p.left.a = a2 ? full() : empty(); p.left.b = b2 ? full() : empty();
      let seen = '';
      const answer = c => { seen = flat(c); return fauxAssistantMessage('ANSWER'); };
      p.a.setResponses(Array(5).fill(answer)); p.b.setResponses(Array(5).fill(answer));
      t = p.open({ resume: true, after: 0 });
      let end = await turn('THE-MESSAGE', 'prompt:5');
      if (end.reason === 'limit') {
        assert.ok(!a2 && !b2, `${of}: it waits only when nothing has room`);
        assert.ok(end.resets, of);
        await t.close();
        p.left.a = full();
        t = p.open({ resume: true, after: 0 });
        end = await turn('continue', 'prompt:6', { author: 'SYSTEM' });
      }
      assert.equal(end.reason, 'done', of);
      finals.push(...t.events.filter(e => e.type === 'message' && !e.interim));
      assert.equal(finals.length, 1, `${of}: ${finals.length} answers`);
      await t.close();
      p.left.a = full();
      t = p.open({ resume: true });
      await turn('NEXT', 'prompt:7');
      assert.equal(seen.split('THE-MESSAGE').length - 1, 1, `${of}: in the conversation once`);
      assert.ok(!seen.slice(seen.lastIndexOf('NEXT')).includes('got no answer'), `${of}: nothing is owed`);
      cases++;
    } finally { await t.close(); base.done(); }
  }
  assert.equal(cases, 48);
});

test('too busy and nowhere else to go: it says when it tries again, waits longer each time, and new words are tried at once', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.1, 0.1), b: windows(1, 0.1) } }), t = p.open();
  try {
    p.a.setResponses([spent('429 overloaded'), spent('429 overloaded'), fauxAssistantMessage('A')]);
    const end = (await t.turn('ONE')).at(-1);
    assert.match(end.text, /Model A is too busy; Model B has run out.*and will be tried again /);
    assert.ok(Math.abs(end.resets - Date.now() - 300_000) < 5000);
    assert.equal((await t.turn('TWO')).at(-1).reason, 'limit');
    assert.equal(calls(p.a), 2);
    assert.deepEqual(answers(await t.turn('THREE')), [['sub-a/a-1', 'A']]);
  } finally { await t.close(); base.done(); }
  const rooms = openRooms({}, { now: () => 0 }), m = { provider: 'x', id: 'y' }, waits = [];
  for (let i = 0; i < 6; i++) { rooms.pause(m); waits.push(rooms.room(m).again / 60_000); }
  assert.deepEqual(waits, [5, 10, 20, 40, 60, 60]);
});

test('a turn he stopped is not owed an answer, also after a restart', async () => {
  const base = home(), p = pair(base, { left: { a: windows(0.1, 0.1), b: windows(0.1, 0.1) } });
  let t = p.open(), seen;
  try {
    p.a.setResponses([call('bash', { command: 'sleep 20' }), c => { seen = flat(c); return fauxAssistantMessage('A'); }]);
    void t.s.prompt([{ type: 'text', text: 'STOP-ME' }]);
    await t.until(e => e.type === 'tool.started');
    await t.s.interrupt();
    assert.equal((await t.until(e => e.type === 'turn.ended')).reason, 'interrupted');
    await t.close();
    t = p.open({ resume: true });
    await t.turn('next');
    assert.ok(seen.includes('STOP-ME') && !seen.includes('got no answer'));
  } finally { await t.close(); base.done(); }
});

test("Gemini's own windows are read from what Antigravity says, and never those of the other models there", () => {
  const buckets = [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-30T03:21:08Z' }, { window: '5h', remaining_fraction: 1 }, { window: 'odd' }];
  const said = groups => JSON.stringify({ command: { data: { groups } } });
  assert.deepEqual(gemini(said([{ name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 0 }] }, { name: 'Gemini Models', buckets }])),
    [{ name: 'Week', used: 0.25, resets: Date.parse('2026-12-30T03:21:08Z') }, { name: '5 hours', used: 0, resets: null }]);
  assert.deepEqual(gemini(said([])), []);
});

test('left() polls subscription usage before open() or models() has run (e.g. while Gemini drives)', async () => {
  const base = home();
  const seen = [];
  const models = { getAuth: async provider => { seen.push(provider); return { auth: { apiKey: 'tok' } }; } };
  const t = session(base, {
    models,
    subscriptions: {
      'openai-codex': {
        service: 'ChatGPT',
        driver: 'gpt-6.3-astra',
        read: async auth => {
          const got = await auth('openai-codex');
          assert.equal(got?.auth?.apiKey, 'tok');
          return { windows: [{ name: '5 hours', used: 0.1, resets: null }], plan: 'Plus' };
        },
      },
    },
  });
  try {
    const out = await t.s.left();
    assert.deepEqual(seen, ['openai-codex']);
    assert.deepEqual(out, [{ provider: 'openai-codex', windows: [{ name: '5 hours', used: 0.1, resets: null }] }]);
  } finally {
    await t.close();
    base.done();
  }
});
