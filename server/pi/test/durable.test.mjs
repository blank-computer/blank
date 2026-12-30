// The engine behind the events the conversation is made of: one store, steering, stopping,
// failures, blank's tools, approvals, handing the context to another model, and carrying on after a crash.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { claudeWindows } from '../engine/usage.mjs';
import { call, fauxAssistantMessage, flat, home, lastResult, scripted, session } from './durable-helper.mjs';

const types = events => events.map(e => e.type);

test('a turn with a tool emits blank\'s events in order, and nothing of the prompt itself', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    faux.setResponses([call('bash', { command: 'printf HELLO-OUT' }, 'Let me look.'), fauxAssistantMessage('ANSWER-ONE')]);
    const t = session(base, { models, model });
    const ev = await t.turn('FIRST-PROMPT');
    const started = ev[0];
    assert.equal(started.type, 'engine.started');
    assert.deepEqual([started.model, started.cwd], [model, base.cwd]);
    assert.deepEqual(started.models, [[model, 'Faux Model (faux)']]);
    assert.ok(started.efforts.includes(started.defaultEffort));
    assert.equal(started.resumed, undefined);
    assert.deepEqual(types(ev), ['engine.started', 'message', 'usage', 'tool.started', 'tool.ended', 'message', 'usage', 'usage', 'turn.ended']);
    assert.deepEqual(ev[1], { type: 'message', role: 'assistant', text: 'Let me look.', model, interim: true });
    assert.equal(ev[3].name, 'bash');
    assert.equal(ev[3].title, 'printf HELLO-OUT');
    assert.deepEqual(ev[4], { type: 'tool.ended', id: ev[3].id, status: 'ok' });
    assert.deepEqual(ev[5], { type: 'message', role: 'assistant', text: 'ANSWER-ONE', model });
    assert.ok(ev[6].tokens.out > 0);
    assert.ok(ev[7].context.used > 0 && ev[7].context.size > 0);
    assert.deepEqual(ev.at(-1), { type: 'turn.ended', reason: 'done', entry: ev[6].entry });
    assert.equal(t.s.busy(), false);
    assert.ok(!flat(ev).includes('FIRST-PROMPT'));
    assert.ok(existsSync(join(base.root, 'pi-durable', 'one.sqlite')));
    await t.close();
  } finally { base.done(); }
});

test('an answer streams as deltas before it is committed as the message', async () => {
  const base = home(), { faux, models, model } = scripted({ tokensPerSecond: 150 });
  try {
    const answer = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen';
    faux.setResponses([fauxAssistantMessage(answer)]);
    const t = session(base, { models, model, settings: { progress: { partialIntervalMs: 10 } } });
    const ev = await t.turn('count');
    const deltas = ev.filter(e => e.type === 'message.delta');
    assert.ok(deltas.length >= 2, `streamed in ${deltas.length} deltas`);
    assert.ok(answer.startsWith(deltas.map(d => d.text).join('')));
    assert.ok(ev.indexOf(deltas.at(-1)) < ev.findIndex(e => e.type === 'message'));
    assert.equal(ev.find(e => e.type === 'message').text, answer);
    await t.close();
  } finally { base.done(); }
});

test('the conversation survives close and reopen on SQLite, and is said to be resumed', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    let seen;
    faux.setResponses([fauxAssistantMessage('ANSWER-ONE'), c => { seen = flat(c); return fauxAssistantMessage('ANSWER-TWO'); }]);
    const first = session(base, { models, model });
    await first.turn('FIRST-PROMPT');
    await first.close();
    const again = session(base, { models, model, resume: true });
    const ev = await again.turn('SECOND-PROMPT');
    assert.equal(again.events.find(e => e.type === 'engine.started').resumed, true);
    assert.ok(seen.includes('FIRST-PROMPT') && seen.includes('ANSWER-ONE') && seen.includes('SECOND-PROMPT'));
    assert.ok(seen.includes('TEST-INSTRUCTIONS'));
    // Only the new turn is emitted: nothing stored earlier is said twice.
    assert.deepEqual(ev.filter(e => e.type === 'message').map(e => e.text), ['ANSWER-TWO']);
    await again.close();
  } finally { base.done(); }
});

test('a message while busy steers the running turn; one turn ends once', async () => {
  const base = home(), { faux, models, model } = scripted({ tokensPerSecond: 200 });
  try {
    let seen;
    faux.setResponses([call('bash', { command: 'sleep 0.3; printf SLOW' }), c => { seen = flat(c); return fauxAssistantMessage('DONE'); }]);
    const t = session(base, { models, model });
    const a = t.s.prompt([{ type: 'text', text: 'START' }]);
    assert.deepEqual([a.queued, a.steering], [false, false]);
    await t.until(e => e.type === 'tool.started');
    const b = t.s.prompt([{ type: 'text', text: 'STEER-THIS' }]);
    assert.deepEqual([b.queued, b.steering], [true, true]);
    await t.until(e => e.type === 'turn.ended');
    await new Promise(r => setTimeout(r, 100));
    assert.ok(seen.includes('STEER-THIS'));
    assert.equal(t.events.filter(e => e.type === 'turn.ended').length, 1);
    assert.equal(t.s.busy(), false);
    await t.close();
  } finally { base.done(); }
});

test('interrupt stops the turn as interrupted, and the next turn works', async () => {
  const base = home(), { faux, models, model } = scripted({ tokensPerSecond: 20 });
  try {
    faux.setResponses([fauxAssistantMessage('slow '.repeat(200)), fauxAssistantMessage('OK')]);
    const t = session(base, { models, model, settings: { progress: { partialIntervalMs: 10 } } });
    t.s.prompt([{ type: 'text', text: 'go' }]);
    await t.until(e => e.type === 'message.delta');
    await t.s.interrupt();
    const end = await t.until(e => e.type === 'turn.ended');
    assert.equal(end.reason, 'interrupted');
    assert.ok(!t.events.some(e => e.type === 'message'), 'a stopped answer is never said as the answer');
    assert.equal(t.s.busy(), false);
    const ev = await t.turn('again');
    assert.equal(ev.at(-1).reason, 'done');
    await t.close();
  } finally { base.done(); }
});

test('a model failure ends the turn with its error; a usage limit ends it as a limit', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    const fails = text => fauxAssistantMessage('', { stopReason: 'error', errorMessage: text });
    faux.setResponses([fails('boom: bad request'), fails('429 usage limit reached')]);
    const t = session(base, { models, model, settings: { retry: { maxRetries: 0 } } });
    const one = await t.turn('a');
    assert.equal(one.at(-1).reason, 'error');
    assert.match(one.at(-1).error, /boom/);
    assert.ok(!one.some(e => e.type === 'message'));
    const two = await t.turn('b');
    assert.equal(two.at(-1).reason, 'limit');
    assert.ok(two.some(e => e.type === 'usage' && e.limit));
    await t.close();
  } finally { base.done(); }
});

test('settings: an unknown model is refused, a mode is taken', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    faux.setResponses([fauxAssistantMessage('A')]);
    const t = session(base, { models, model });
    await t.turn('a');
    assert.deepEqual(await t.s.set({ model }), {});
    assert.match((await t.s.set({ model: 'faux/nope' })).model, /Unknown model/);
    assert.deepEqual(await t.s.set({ mode: 'ask' }), {});
    await t.close();
  } finally { base.done(); }
});

// A stand-in for blank's kernel (kernel.mjs): three tools, and what each was called with.
const kernel = () => ({
  tools: () => [
    { name: 'show', description: 'Show a file to the person.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' } }, required: ['path'] } },
    { name: 'memory_search', description: 'Search memory.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
    { name: 'mcp_call', description: 'Call a shared server.', inputSchema: { type: 'object' } },
    { name: 'card', description: 'Make a card.', inputSchema: { type: 'object' } },
  ],
  call: async (name, args) => name === 'memory_search' ? { text: 'memory is offline', error: true } : { text: `${name}: ${JSON.stringify(args)}` },
});

test('blank\'s kernel tools reach the model as mcp__blank__<name>, and a call goes to the kernel and back', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    let offered, shown, failed;
    faux.setResponses([
      c => { offered = c.messages[0].toolsAdded.map(t => t.name); return call('mcp__blank__show', { path: '/tmp/a.png', title: 'A' }); },
      c => { shown = lastResult(c); return call('mcp__blank__memory_search', { query: 'x' }); },
      c => { failed = lastResult(c); return fauxAssistantMessage('DONE'); },
    ]);
    const t = session(base, { models, model, kernel: kernel() });
    const ev = await t.turn('show it');
    for (const name of ['mcp__blank__show', 'mcp__blank__memory_search', 'mcp__blank__mcp_call', 'bash', 'context_release']) assert.ok(offered.includes(name), name);
    assert.equal(shown, 'show: {"path":"/tmp/a.png","title":"A"}');
    assert.match(failed, /memory is offline/);
    assert.deepEqual(ev.filter(e => e.type === 'tool.started').map(e => e.name), ['mcp__blank__show', 'mcp__blank__memory_search']);
    assert.deepEqual(ev.filter(e => e.type === 'tool.ended').map(e => e.status), ['ok', 'error']);
    assert.equal(ev.at(-1).reason, 'done');
    await t.close();
  } finally { base.done(); }
});

test('modes: ask asks before a command and obeys the answer; guarded asks only before what is dangerous or indirect', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    const results = [];
    const keep = c => results.push(lastResult(c));
    const t = session(base, { models, model, mode: 'ask', kernel: kernel() });
    const answering = async (answer, from) => {
      const asked = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
      assert.equal(await t.s.respond(asked.id, answer === 'Allow'), true);
      return asked;
    };

    // ask: reading and answering on a card are free; a command waits for the person; Allow runs it, Deny blocks it with blank's words.
    faux.setResponses([
      call('read', { path: join(base.root, 'note.txt') }),
      c => { keep(c); return call('mcp__blank__card', { text: 'An answer' }); },
      c => { assert.match(lastResult(c), /card: .*An answer/); return call('bash', { command: `printf ran > ${base.root}/allowed` }); },
      c => { keep(c); return call('bash', { command: `printf ran > ${base.root}/denied` }); },
      c => { keep(c); return fauxAssistantMessage('DONE'); },
    ]);
    writeFileSync(join(base.root, 'note.txt'), 'NOTE-CONTENT');
    let from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'go' }]);
    const first = await answering('Allow', from);
    assert.equal(first.wants, 'run a command');
    assert.match(first.detail, /^printf ran > .*allowed$/);
    const second = await t.until(e => e.type === 'permission.asked' && e.id !== first.id);
    await t.s.respond(second.id, false);
    await t.until(e => e.type === 'turn.ended');
    assert.equal(t.events.filter(e => e.type === 'permission.asked').length, 2, 'neither the read nor the card was asked about');
    assert.match(results[0], /NOTE-CONTENT/);
    assert.ok(existsSync(join(base.root, 'allowed')) && !existsSync(join(base.root, 'denied')));
    assert.match(results[2], /Denied by user/);

    // guarded: an everyday command just runs; sudo and an indirect kernel tool ask.
    assert.deepEqual(await t.s.set({ mode: 'guarded' }), {});
    faux.setResponses([
      call('bash', { command: `printf ran > ${base.root}/everyday` }),
      call('bash', { command: 'sudo true' }),
      c => { keep(c); return call('mcp__blank__mcp_call', { server: 'x', tool: 'y' }); },
      c => { keep(c); return fauxAssistantMessage('DONE'); },
    ]);
    from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'again' }]);
    const sudo = await answering('Deny', from);
    assert.deepEqual([sudo.detail, sudo.why], ['sudo true', 'It runs with full rights over this computer.']);
    const indirect = await t.until(e => e.type === 'permission.asked' && e.id !== sudo.id && t.events.indexOf(e) >= from);
    assert.equal(indirect.wants, 'use mcp call');
    await t.s.respond(indirect.id, true);
    await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.ok(existsSync(join(base.root, 'everyday')));
    assert.match(results.at(-2), /Denied by user/);
    assert.match(results.at(-1), /^mcp_call: /);

    // Stopping while a question waits withdraws it and ends the turn as interrupted.
    faux.setResponses([call('bash', { command: 'sudo true' }), fauxAssistantMessage('LATER')]);
    from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'third' }]);
    const open = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    await t.s.interrupt();
    const end = await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.equal(end.reason, 'interrupted');
    assert.equal(await t.s.respond(open.id, true), false, 'nothing waits for it any more');
    await t.close();
  } finally { base.done(); }
});

test('modes: an unrecognised mode asks like ask at startup and after runtime settings, alongside valid modes', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    let seen;
    const t = session(base, { models, model, mode: 'aks', kernel: kernel() });
    const askedFrom = from => t.events.slice(from).filter(e => e.type === 'permission.asked');
    writeFileSync(join(base.root, 'note.txt'), 'NOTE');

    // Typo at startup behaves like ask: plain reads pass, a command asks and obeys Deny.
    faux.setResponses([
      call('read', { path: join(base.root, 'note.txt') }),
      call('bash', { command: `printf ran > ${base.root}/startup-typo` }),
      c => { seen = lastResult(c); return fauxAssistantMessage('DONE'); },
    ]);
    let from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'startup typo' }]);
    const startupAsked = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    assert.equal(startupAsked.wants, 'run a command');
    assert.equal(await t.s.respond(startupAsked.id, false), true);
    await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.equal(askedFrom(from).length, 1);
    assert.equal(existsSync(join(base.root, 'startup-typo')), false);
    assert.match(seen, /Denied by user/);

    // Valid guarded via runtime settings: everyday command runs, indirect tool asks.
    assert.deepEqual(await t.s.set({ mode: 'guarded' }), {});
    faux.setResponses([
      call('bash', { command: `printf ran > ${base.root}/guarded-ok` }),
      call('mcp__blank__mcp_call', { server: 'x', tool: 'y' }),
      c => { seen = lastResult(c); return fauxAssistantMessage('DONE'); },
    ]);
    from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'guarded' }]);
    const guardedAsked = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    assert.equal(guardedAsked.wants, 'use mcp call');
    assert.equal(await t.s.respond(guardedAsked.id, true), true);
    await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.equal(askedFrom(from).length, 1);
    assert.equal(existsSync(join(base.root, 'guarded-ok')), true);
    assert.match(seen, /^mcp_call: /);

    // Valid auto via runtime settings: command and indirect tool run without asking.
    assert.deepEqual(await t.s.set({ mode: 'auto' }), {});
    faux.setResponses([
      call('bash', { command: `printf ran > ${base.root}/auto-ok` }),
      call('mcp__blank__mcp_call', { server: 'x', tool: 'y' }),
      c => { seen = lastResult(c); return fauxAssistantMessage('DONE'); },
    ]);
    const autoEvents = await t.turn('auto');
    assert.equal(autoEvents.filter(e => e.type === 'permission.asked').length, 0);
    assert.equal(existsSync(join(base.root, 'auto-ok')), true);
    assert.match(seen, /^mcp_call: /);

    // Typo via runtime settings (leaving auto) fails closed to ask.
    assert.deepEqual(await t.s.set({ mode: 'auot' }), {});
    faux.setResponses([
      call('bash', { command: `printf ran > ${base.root}/runtime-typo` }),
      c => { seen = lastResult(c); return fauxAssistantMessage('DONE'); },
    ]);
    from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'runtime typo' }]);
    const runtimeAsked = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    assert.equal(runtimeAsked.wants, 'run a command');
    assert.equal(await t.s.respond(runtimeAsked.id, false), true);
    await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.equal(askedFrom(from).length, 1);
    assert.equal(existsSync(join(base.root, 'runtime-typo')), false);
    assert.match(seen, /Denied by user/);

    // Valid ask via runtime settings still asks and obeys Allow.
    assert.deepEqual(await t.s.set({ mode: 'ask' }), {});
    faux.setResponses([
      call('bash', { command: `printf ran > ${base.root}/ask-ok` }),
      fauxAssistantMessage('DONE'),
    ]);
    from = t.events.length;
    t.s.prompt([{ type: 'text', text: 'ask' }]);
    const askAsked = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    assert.equal(askAsked.wants, 'run a command');
    assert.equal(await t.s.respond(askAsked.id, true), true);
    await t.until(e => e.type === 'turn.ended' && t.events.indexOf(e) >= from);
    assert.equal(askedFrom(from).length, 1);
    assert.equal(existsSync(join(base.root, 'ask-ok')), true);

    await t.close();
  } finally { base.done(); }
});

function twoModels() { // two providers, as two sign-ins
  const a = fauxProvider({ provider: 'fauxa', models: [{ id: 'a-1', name: 'Model A' }] });
  const b = fauxProvider({ provider: 'fauxb', models: [{ id: 'b-1', name: 'Model B' }] });
  const models = createModels();
  models.setProvider(a.provider);
  models.setProvider(b.provider);
  return { a, b, models };
}

test('switch_model previews, hands the same context to the destination, and is selected once it answers', async () => {
  const base = home(), { a, b, models } = twoModels();
  try {
    let preview, switched, seenByB;
    a.setResponses([
      fauxAssistantMessage('FROM-A'),
      () => call('switch_model', { query: 'model b' }),
      c => { preview = lastResult(c); return call('switch_model', { target: 'fauxb/b-1' }); },
    ]);
    b.setResponses([c => { switched = lastResult(c); seenByB = flat(c); return fauxAssistantMessage('FROM-B'); }, fauxAssistantMessage('STILL-B')]);
    const t = session(base, { models, model: 'fauxa/a-1' });
    await t.turn('FIRST-PROMPT');
    const ev = await t.turn('please switch to model b');
    assert.match(preview, /^Current: fauxa\/a-1 · ~\d+ tokens\. 1 matches/);
    assert.match(preview, /fauxb\/b-1 · Model B · window \d+ · aim below \d+/);
    assert.match(switched, /^Switched to fauxb\/b-1\. Answer the person's current request now\./);
    assert.ok(seenByB.includes('FIRST-PROMPT') && seenByB.includes('FROM-A'), 'the destination received the active context');
    assert.deepEqual(ev.find(e => e.type === 'model.selected'), { type: 'model.selected', model: 'fauxb/b-1', effort: 'off' });
    assert.deepEqual(ev.find(e => e.type === 'message' && !e.interim), { type: 'message', role: 'assistant', text: 'FROM-B', model: 'fauxb/b-1' });
    assert.ok(ev.findIndex(e => e.type === 'model.selected') < ev.findIndex(e => e.type === 'message' && !e.interim) + 1);
    assert.equal(ev.at(-1).reason, 'done');
    assert.deepEqual(ev.filter(e => e.tokens).map(e => e.provider), ['fauxa', 'fauxa', 'fauxb']);
    assert.equal((await t.turn('and now?')).find(e => e.type === 'message').model, 'fauxb/b-1');
    await t.close();
  } finally { base.done(); }
});

test('a handoff whose destination never answers is rolled back: the old model is selected again and nothing is replayed', async () => {
  const base = home(), { a, b, models } = twoModels();
  try {
    a.setResponses([() => call('switch_model', { target: 'fauxb/b-1' }), fauxAssistantMessage('BACK-ON-A')]);
    b.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'destination is down' })]);
    const t = session(base, { models, model: 'fauxa/a-1', settings: { retry: { maxRetries: 0 } } });
    const ev = await t.turn('switch to b');
    assert.equal(ev.at(-1).reason, 'error');
    assert.match(ev.at(-1).error, /destination is down/);
    assert.deepEqual(ev.filter(e => e.type === 'model.selected'), [{ type: 'model.selected', model: 'fauxa/a-1', effort: 'off' }]);
    assert.match(ev.find(e => e.type === 'notice').text, /Handoff to fauxb\/b-1 did not complete\. Next message uses fauxa\/a-1\./);
    assert.ok(!ev.some(e => e.type === 'message'));
    const next = await t.turn('are you there?');
    assert.deepEqual(next.find(e => e.type === 'message'), { type: 'message', role: 'assistant', text: 'BACK-ON-A', model: 'fauxa/a-1' });
    assert.equal(b.getPendingResponseCount(), 0);
    await t.close();
  } finally { base.done(); }
});

test('a quota failure on a handoff belongs to the destination, never to the provider that takes back over', async () => {
  const base = home(), { a, b, models } = twoModels();
  const t = session(base, { models, model: 'fauxa/a-1', settings: { retry: { maxRetries: 0 } } });
  try {
    a.setResponses([call('switch_model', { target: 'fauxb/b-1' })]);
    b.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 monthly allowance exhausted' })]);
    const ev = await t.turn('switch to b');
    assert.equal(ev.at(-1).reason, 'limit');
    assert.deepEqual(ev.filter(e => e.quota).map(e => e.provider), ['fauxb']);
    assert.equal(ev.find(e => e.type === 'model.selected').model, 'fauxa/a-1');
  } finally { await t.close(); base.done(); }
});

test('blank killed mid-tool: the next process carries the same turn on to its answer, by itself', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    // A real crash: a separate process, SIGKILLed while its bash tool sleeps.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // the child is a plain process, not a test file
    const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'durable-crasher.mjs'), base.root], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error(`the tool never started: ${out}`)), 15_000);
      child.stdout.on('data', d => { out += d; });
      const poll = setInterval(() => { if (out.includes('"tool.started"') && existsSync(join(base.root, 'tool-ran'))) { clearTimeout(timer); clearInterval(poll); ok(); } }, 20);
    });
    child.kill('SIGKILL');
    await new Promise(ok => child.on('exit', ok));
    assert.ok(!out.includes('"turn.ended"'));

    // The next process only opens the conversation. No prompt is sent.
    let seen;
    faux.setResponses([c => { seen = c; return fauxAssistantMessage('FINISHED-AFTER-CRASH'); }]);
    const t = session(base, { models, model, resume: true });
    assert.equal(await t.s.carryOn(), true);
    const end = await t.until(e => e.type === 'turn.ended');
    assert.equal(end.reason, 'done');
    assert.equal(t.events.find(e => e.type === 'engine.started').resumed, true);
    assert.match(t.events.find(e => e.type === 'notice').text, /Carrying on the turn that was cut off/);
    assert.deepEqual(t.events.filter(e => e.type === 'message').map(e => e.text), ['FINISHED-AFTER-CRASH'], 'what was said before the crash is not said again');
    // The model saw its own request once, and the tool reported as interrupted rather than run a second time.
    assert.equal(seen.messages.filter(m => m.role === 'user').length, 1);
    assert.ok(flat(seen).includes('LONG-JOB'));
    const result = seen.messages.find(m => m.role === 'toolResult');
    assert.equal(result.isError, true);
    assert.match(lastResult(seen), /interrupt/i);
    assert.equal(t.events.filter(e => e.type === 'tool.ended').length, 1);
    assert.equal(t.s.busy(), false);
    // And it is simply usable afterwards.
    faux.setResponses([fauxAssistantMessage('NEXT')]);
    assert.equal((await t.turn('next')).at(-1).reason, 'done');
    await t.close();
  } finally { base.done(); }
});

test('closed mid-answer: reopening sends the request again and the answer arrives once', async () => {
  const base = home(), { faux, models, model } = scripted({ tokensPerSecond: 20 });
  try {
    faux.setResponses([fauxAssistantMessage('slow '.repeat(100)), fauxAssistantMessage('SECOND-ATTEMPT')]);
    const first = session(base, { models, model, settings: { progress: { partialIntervalMs: 10 } } });
    first.s.prompt([{ type: 'text', text: 'ANSWER-ME' }]);
    await first.until(e => e.type === 'message.delta');
    await first.close();
    assert.ok(!first.events.some(e => e.type === 'turn.ended' || e.type === 'message'));
    const again = session(base, { models, model, resume: true });
    assert.equal(await again.s.carryOn(), true);
    const end = await again.until(e => e.type === 'turn.ended');
    assert.equal(end.reason, 'done');
    assert.deepEqual(again.events.filter(e => e.type === 'message').map(e => e.text), ['SECOND-ATTEMPT']);
    await again.close();
  } finally { base.done(); }
});

test('Claude Code\'s own windows become blank\'s usage windows', () => {
  assert.deepEqual(claudeWindows({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1797782400 }, seven_day: { utilization: 0.26, resetsAt: 1798196400 }, seven_day_fable: { utilization: 2 }, odd: {} } }), [
    { name: '5 hours', used: 0.5, resets: 1797782400000 },
    { name: 'Week', used: 0.26, resets: 1798196400000 },
    { name: 'Week (fable)', used: 1, resets: null },
  ]);
  assert.deepEqual(claudeWindows({ status: 'allowed' }), []);
});


test('words said in the instant a turn ends join it or start their own: no answer falls outside a turn', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model });
  try {
    faux.setResponses(Array.from({ length: 12 }, (_, i) => fauxAssistantMessage(`A${i}`)));
    for (let i = 0; i < 12; i++) {
      await t.s.prompt([{ type: 'text', text: `Q${i}` }]);
      await t.until(e => e.type === 'message' && e.text === `A${i}`);
    }
    await t.until(() => !t.s.busy());
    let inside = 0;
    for (const e of t.events) { if (e.type === 'message') inside++; if (e.type === 'turn.ended') { assert.ok(inside > 0 && e.reason === 'done'); inside = 0; } }
    assert.equal(inside, 0);
    assert.equal(t.events.filter(e => e.type === 'message').length, 12);
  } finally { await t.close(); base.done(); }
});
