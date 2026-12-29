// The net under the model's own housekeeping: when the old part of a conversation becomes a summary, and what that does
// to the turn under way, to waiting words, to what was released, and to a move to another model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { HELPER } from '../engine/helper.mjs';
import { fullAt } from '../engine/window.mjs';
import { call, fauxAssistantMessage, flat, home, idIn, lastResult, scripted, session } from './durable-helper.mjs';

const text = tokens => 'x'.repeat(tokens * 3.5); // as pi-ai counts words no answer has counted yet; the stand-in counts 4 to one
const print = tokens => `head -c ${tokens * 3.5} /dev/zero | tr '\\0' y`;
const summarizing = c => flat(c.messages[0]).includes('summarization assistant');
const kernel = { tools: () => [{ name: 'record' }], call: async () => ({ text: '' }) };
const compactions = t => t.events.filter(e => e.type === 'compaction').length;
const done = ev => assert.equal(ev.at(-1).reason, 'done', ev.at(-1).error);
const of = contextWindow => ({ models: [{ id: 'm', contextWindow, maxTokens: 128_000 }] });
const open = (t, options) => {
  const base = home(), all = [], start = more => { const s = session(base, { kernel, ...options, ...more }); all.push(s); return s; };
  t.after(async () => { for (const s of all) await s.close(); base.done(); });
  return start;
};

test('the limit: 200k where it fits, always with room for a reply, and never nothing', () => {
  for (const [size, full] of [[1_048_576, 200_000], [1_000_000, 200_000], [500_000, 200_000], [272_000, 200_000], [200_000, 163_136], [128_000, 91_136], [32_000, 16_000], [100, 50]]) {
    assert.equal(fullAt(size), full, String(size));
  }
});

for (const [size, room] of [[1_000_000, 128_000], [272_000, 57_600], [200_000, 29_491], [100_000, 29_491]]) {
  const full = fullAt(size);
  test(`a window of ${size / 1000}k is summarized at ${Math.round(full / 1000)}k and not before, and not again the next turn`, async t => {
    const { faux, models, model } = scripted(of(size)), s = open(t, { models, model })();
    let source, asked, seen;
    faux.setResponses(Array(9).fill((c, options) => {
      if (summarizing(c)) { source = flat(c); asked = options.maxTokens; return fauxAssistantMessage('WHAT-MATTERED'); }
      seen = flat(c);
      return fauxAssistantMessage('OK');
    }));
    done(await s.turn('OLDEST ' + text(full * 0.72)));
    done(await s.turn('MIDDLE ' + text(full * 0.28)));
    assert.equal(compactions(s), 0, 'at about nine tenths of it');
    assert.doesNotMatch(seen, /this summary leaves things out|your window is large/);
    const ev = await s.turn('NEWEST ' + text(full * 0.19));
    done(ev);
    assert.equal(compactions(s), 1);
    assert.deepEqual(ev.filter(e => e.type === 'message').map(e => e.text), ['OK'], 'the summary is no answer');
    assert.ok(source.includes('OLDEST') && !source.includes('NEWEST'));
    assert.equal(asked, room, 'what the summary may use');
    assert.ok(!seen.includes('OLDEST') && seen.includes('MIDDLE') && seen.includes('NEWEST'));
    assert.match(seen, /WHAT-MATTERED.*this summary leaves things out.*context_retrieve.*`record`.*already be answered or done below/);
    const { used } = ev.findLast(e => e.context).context;
    assert.ok(used < full / 2, `${used} after it`);
    for (const words of ['and on', 'and on again']) done(await s.turn(words));
    assert.equal(compactions(s), 1);
    assert.equal(seen.match(/this summary leaves things out/g).length, 1);
  });
}

// Two models: `big` with a million, `small` with 100k, so full at 63k and open to a move below 80k.
function two(t) {
  const models = createModels(), big = fauxProvider({ provider: 'big', models: [{ id: 'm', contextWindow: 1_000_000 }] });
  const small = fauxProvider({ provider: 'small', models: [{ id: 'm', contextWindow: 100_000 }] });
  models.setProvider(big.provider); models.setProvider(small.provider);
  return { big, small, s: open(t, { models, model: 'big/m' })() };
}

test('after a move to a smaller model its own limit holds, in that turn already, and the large one is back after the way back', async t => {
  const { big, small, s } = two(t);
  let seen;
  big.setResponses([fauxAssistantMessage('OK'), fauxAssistantMessage('OK'), call('switch_model', { target: 'small/m' })]);
  small.setResponses([c => { assert.ok(summarizing(c)); return fauxAssistantMessage('SHORT'); }, c => { seen = flat(c); return fauxAssistantMessage('FROM-SMALL'); }]);
  done(await s.turn('OLDEST ' + text(60_000)));
  done(await s.turn('MIDDLE ' + text(12_000)));
  assert.equal(compactions(s), 0);
  const ev = await s.turn('please move');
  done(ev);
  assert.equal(compactions(s), 1);
  assert.equal(ev.findLast(e => e.type === 'message').text, 'FROM-SMALL');
  assert.ok(!seen.includes('OLDEST') && seen.includes('please move'));
  await s.s.set({ model: 'big/m' });
  big.setResponses([fauxAssistantMessage('OK')]);
  done(await s.turn(text(80_000)));
  assert.equal(compactions(s), 1);
});

test('switch_model refuses a model this conversation is too big for, and takes it after a release', async t => {
  const { big, small, s } = two(t);
  let refused, id;
  big.setResponses([fauxAssistantMessage('OK'), call('switch_model', { target: 'small/m' }),
    c => { refused = lastResult(c); return call('context_inspect', { view: 'turns' }); },
    c => { id = idIn(lastResult(c), /can release/); return call('context_release', { ids: [id], note: 'done' }); },
    call('switch_model', { target: 'small/m' })]);
  small.setResponses([c => { assert.ok(!summarizing(c) && !flat(c).includes('OLDEST')); return fauxAssistantMessage('FROM-SMALL'); }]);
  done(await s.turn('OLDEST ' + text(110_000)));
  const ev = await s.turn('please move');
  done(ev);
  assert.match(refused, /Not switched: ~\d+ source tokens; target budget 80000 of 100000/);
  assert.equal(ev.findLast(e => e.type === 'message').text, 'FROM-SMALL');
  assert.equal(compactions(s), 0);
});

test('in the middle of a turn: no tool runs twice, and words that came meanwhile are heard once', async t => {
  const { faux, models, model } = scripted(of(100_000)), s = open(t, { models, model })();
  const command = `printf RAN; ${print(12_000)}`;
  let started, go, after, last;
  const waits = new Promise(ok => { started = ok; }), held = new Promise(ok => { go = ok; });
  faux.setResponses([fauxAssistantMessage('OK'), call('bash', { command }),
    async c => { assert.ok(summarizing(c)); started(); await held; return fauxAssistantMessage('SHORT'); },
    c => { after = flat(c); return call('bash', { command: 'true' }); },
    c => { last = flat(c); return fauxAssistantMessage('BOTH'); }]);
  done(await s.turn('OLDEST ' + text(59_000)));
  const from = s.events.length;
  s.s.prompt([{ type: 'text', text: 'WORK' }]);
  await waits;
  s.s.prompt([{ type: 'text', text: 'WAITING-WORDS' }]);
  await new Promise(ok => setTimeout(ok, 100));
  go();
  done([await s.until(e => e.type === 'turn.ended' && s.events.indexOf(e) >= from)]);
  assert.equal(compactions(s), 1);
  assert.ok(!after.includes('OLDEST') && after.includes('RAN') && after.includes('WORK'), 'the work in hand is still there');
  assert.equal(last.split('WAITING-WORDS').length, 2);
  assert.equal(s.events.filter(e => e.type === 'tool.started' && e.title === command).length, 1);
  assert.equal(s.events.filter(e => e.type === 'turn.ended').length, 2);
});

test('stopped, failed or cut off by a restart while the summary is written: nothing is lost, and it is written after all', async t => {
  const { faux, models, model } = scripted(of(100_000)), start = open(t, { models, model });
  let s = start(), started, seen;
  const stuck = (c, options) => { assert.ok(summarizing(c)); started(); return new Promise((_, no) => options.signal.addEventListener('abort', () => no(new Error('stopped')))); };
  const begun = () => new Promise(ok => { started = ok; });
  faux.setResponses([fauxAssistantMessage('OK'), stuck]);
  done(await s.turn('OLDEST ' + text(60_000)));
  let on = begun();
  const turn = s.turn('FIRST-WORDS ' + text(14_000));
  await on; await s.s.interrupt();
  assert.equal((await turn).at(-1).reason, 'interrupted');

  faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'not today' })]);
  const failed = (await s.turn('SECOND-WORDS')).at(-1);
  assert.deepEqual([failed.reason, compactions(s)], ['error', 0]);
  assert.match(failed.error, /Compaction failed.*not today/);

  faux.setResponses([stuck]);
  on = begun();
  s.s.prompt([{ type: 'text', text: 'THIRD-WORDS' }]);
  await on; await s.close();
  faux.setResponses([fauxAssistantMessage('SHORT'), c => { seen = flat(c); return fauxAssistantMessage('AT-LAST'); }]);
  s = start({ resume: true });
  assert.equal(await s.s.carryOn(), true);
  done([await s.until(e => e.type === 'turn.ended')]);
  assert.equal(compactions(s), 1);
  for (const words of ['FIRST-WORDS', 'SECOND-WORDS', 'THIRD-WORDS']) assert.ok(seen.includes(words), words);
});

test('what was released stays out of the summary, and both it and what was summarized can be retrieved', async t => {
  const { faux, models, model } = scripted(of(100_000)), s = open(t, { models, model })();
  let id, source, history, seen, released, summarized;
  faux.setResponses([call('bash', { command: 'printf SEC%s RET' }), fauxAssistantMessage('OK'),
    call('context_inspect', { view: 'turns' }),
    c => { id = idIn(lastResult(c), /can release/); return call('context_release', { ids: [id], note: 'first job' }); },
    fauxAssistantMessage('PUT-AWAY'), fauxAssistantMessage('OK'),
    c => { assert.ok(summarizing(c)); source = flat(c); return fauxAssistantMessage('SHORT'); },
    c => { seen = flat(c); return call('context_inspect', { view: 'history', contains: 'OLDEST' }); },
    c => { history = lastResult(c); return call('context_retrieve', { id: idIn(history, /compacted/), limit: 40 }); },
    c => { summarized = lastResult(c); return call('context_retrieve', { id }); },
    c => { released = lastResult(c); return fauxAssistantMessage('FOUND'); }]);
  done(await s.turn('FIRST-JOB'));
  done(await s.turn('put it away'));
  done(await s.turn('OLDEST ' + text(58_000)));
  done(await s.turn('NEWEST ' + text(16_000)));
  assert.equal(compactions(s), 1);
  assert.ok(source.includes('OLDEST') && source.includes(`context_retrieve ${id}`));
  for (const c of [source, seen]) assert.doesNotMatch(c, /SECRET|FIRST-JOB/);
  assert.match(summarized, /USER:\nOLDEST x/);
  assert.match(released, /USER:\nFIRST-JOB/);
});

test('a release that makes room in time is enough: no summary is written on top of it', async t => {
  const { faux, models, model } = scripted(of(100_000)), s = open(t, { models, model })();
  let id, seen;
  faux.setResponses([fauxAssistantMessage('OK'), call('context_inspect', { view: 'turns' }),
    c => { id = idIn(lastResult(c), /can release/);
      return fauxAssistantMessage([...call('context_release', { ids: [id], note: 'done' }).content, ...call('bash', { command: print(13_000) }).content], { stopReason: 'toolUse' }); },
    c => { assert.ok(!summarizing(c), 'summarized all the same'); seen = flat(c); return fauxAssistantMessage('ROOM'); }]);
  done(await s.turn('OLDEST ' + text(59_000)));
  done(await s.turn('go on'));
  assert.ok(!seen.includes('OLDEST'));
  assert.equal(compactions(s), 0);
});

test('a release that did not make room enough after all: the provider refuses once, and the next turn is summarized', async t => {
  const { faux, models, model } = scripted(of(100_000)), s = open(t, { models, model })();
  let summaries = 0;
  faux.setResponses([fauxAssistantMessage('OK'), call('context_inspect', { view: 'turns' }),
    c => fauxAssistantMessage([...call('context_release', { ids: [idIn(lastResult(c), /can release/)], note: 'done' }).content, ...call('bash', { command: print(13_000) }).content], { stopReason: 'toolUse' }),
    c => { assert.ok(!summarizing(c)); return fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'prompt is too long: 100001 tokens > 100000 maximum' }); },
    c => { assert.ok(summarizing(c)); summaries++; return fauxAssistantMessage('SHORT'); }, fauxAssistantMessage('ON-AGAIN')]);
  done(await s.turn('OLDEST ' + text(59_000)));
  assert.equal((await s.turn('go on')).at(-1).reason, 'error');
  const ev = await s.turn('and now');
  done(ev);
  assert.equal(summaries, 1);
  assert.equal(ev.findLast(e => e.type === 'message').text, 'ON-AGAIN');
});

test('a helper has the same limit, and is not told of tools it does not have', async t => {
  const { faux, models, model } = scripted(of(100_000)), s = open(t, { models, model })();
  let seen, steps = 0, summaries = 0;
  faux.setResponses(Array(20).fill(c => {
    if (summarizing(c)) { summaries++; return fauxAssistantMessage('SHORT'); }
    assert.ok(flat(c).includes(HELPER));
    seen = flat(c);
    return steps++ < 6 ? call('bash', { command: print(13_000) }) : fauxAssistantMessage('HELPED');
  }));
  assert.deepEqual(await (await s.s.help('w-1', 'BRIEF')).result, { status: 'done', text: 'HELPED' });
  assert.equal(summaries, 1);
  assert.match(seen, /SHORT/);
  assert.doesNotMatch(seen, /this summary leaves things out/);
});

test('look names which model is too small for this conversation, and sends no context window numbers', async t => {
  const { big, s } = two(t);
  big.setResponses(Array(9).fill(c => fauxAssistantMessage(summarizing(c) ? 'WHAT-MATTERED '.repeat(200) : 'OK')));
  done(await s.turn('FIRST ' + text(90_000)));
  let it = await s.s.look();
  assert.deepEqual(Object.keys(it).sort(), ['model', 'models']);
  assert.equal(it.model, 'big/m');
  for (const m of it.models) assert.deepEqual(Object.keys(m).sort(), ['id', 'name', 'no', 'provider', 'service', 'usual']);
  assert.match(it.models.find(m => m.id === 'small/m').no, /Too small/);
  assert.equal(it.models.find(m => m.id === 'big/m').no, null);
  done(await s.turn('SECOND ' + text(100_000)));
  done(await s.turn('THIRD ' + text(60_000)));
  assert.equal(compactions(s), 1);
  it = await s.s.look();
  assert.deepEqual(Object.keys(it).sort(), ['model', 'models']);
  assert.equal(it.models.find(m => m.id === 'small/m').no, null);
});
