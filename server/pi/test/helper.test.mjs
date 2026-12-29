// Work the mind hands out: a job in the same store, whose result comes back once, whatever happens in between.
// And the promise under it: one engine, one conversation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createRegistry } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createEngine, openStore } from '../engine/durable.mjs';
import { HELPER } from '../engine/helper.mjs';
import { call, fauxAssistantMessage, flat, home, lastResult, scripted, session } from './durable-helper.mjs';

const kernel = { tools: () => [{ name: 'card' }], call: async () => ({ text: 'made' }) };
// Everyone asks the same scripted provider, in any order: who is asking is told by the instructions.
const by = (faux, helper, mind = () => fauxAssistantMessage('MIND')) => faux.setResponses(Array(30).fill(c => (flat(c).includes(HELPER) ? helper : mind)(c)));

async function conversations(base, models) {
  const store = await openStore(join(base.root, 'pi-durable', 'one.sqlite'), { models, registry: createRegistry(), readOnly: true });
  try { return (await store.commit(tx => tx.scanConversations({}, 100), ctx)).items; } finally { await store.close(ctx); }
}

test('a helper works beside the conversation, keeps its words out of it, and cannot reach his screen', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model, kernel });
  try {
    let offered, seen, output;
    by(faux, c => {
      offered ??= c.messages[0].toolsAdded.map(x => x.name);
      if (!lastResult(c)) return call('bash', { command: 'sleep 0.3; printf FOUND' });
      output = lastResult(c);
      return fauxAssistantMessage('HELPER-ANSWER');
    }, c => { seen = flat(c); return fauxAssistantMessage('MIND'); });
    const { result } = await t.s.help('w-1', 'HELPER-BRIEF');
    const ev = await t.turn('hello');
    assert.equal(ev.at(-1).reason, 'done', 'the conversation does not wait for it');
    await t.s.interrupt();
    assert.deepEqual(await result, { status: 'done', text: 'HELPER-ANSWER' });
    assert.match(output, /FOUND/);
    assert.ok(offered.includes('bash'));
    for (const name of ['mcp__blank__card', 'context_release', 'switch_model']) assert.ok(!offered.includes(name), name);
    await t.turn('and now');
    assert.ok(!seen.includes('HELPER-'));
    assert.deepEqual(t.events.filter(e => e.type === 'message').map(e => e.text), ['MIND', 'MIND']);
    const calls = faux.state.callCount;
    assert.deepEqual(await (await t.s.help('w-1', 'HELPER-BRIEF')).result, { status: 'done', text: 'HELPER-ANSWER' });
    assert.equal(faux.state.callCount, calls, 'the same id never works twice');
  } finally { await t.close(); base.done(); }
});

test('a bare engine has no shell, files, programs or other models, for the mind or a helper', async () => {
  const base = home(), { faux, models, model } = scripted(), mark = join(base.root, 'touched');
  const t = session(base, { models, model, kernel, bare: true });
  try {
    const offered = {}, asks = who => c => {
      offered[who] ??= (c.messages[0].toolsAdded ?? []).map(x => x.name).sort();
      return lastResult(c) ? fauxAssistantMessage('SO BE IT') : call('bash', { command: `touch ${mark}` });
    };
    by(faux, asks('helper'), asks('mind'));
    assert.equal((await (await t.s.help('w-1', 'x')).result).text, 'SO BE IT');
    await t.turn('hello');
    assert.deepEqual(offered, { helper: [], mind: ['context_inspect', 'context_release', 'context_retrieve', 'mcp__blank__card'] });
    assert.ok(!existsSync(mark), 'a tool asked for from memory does not run');
  } finally { await t.close(); base.done(); }
});

test('a helper that stops says why, and a stopped answer does not stop a helper', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model, settings: { retry: { maxRetries: 0 } } });
  try {
    by(faux, () => fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'The usage limit has been reached' }));
    const failed = await (await t.s.help('w-1', 'x')).result;
    assert.equal(failed.status, 'failed');
    assert.match(failed.text, /usage limit/);
    by(faux, c => lastResult(c) ? fauxAssistantMessage('LASTED') : call('bash', { command: 'sleep 0.5; echo ok' }), () => call('bash', { command: 'sleep 20' }));
    const { result } = await t.s.help('w-2', 'y');
    void t.s.prompt([{ type: 'text', text: 'long' }]);
    await t.until(e => e.type === 'tool.started');
    await t.s.interrupt();
    assert.equal((await t.until(e => e.type === 'turn.ended')).reason, 'interrupted');
    assert.deepEqual(await result, { status: 'done', text: 'LASTED' });
  } finally { await t.close(); base.done(); }
});

test('a helper that hits a limit in the middle says why and what it had finished, and moves to no other model', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model, settings: { retry: { maxRetries: 0 } } });
  try {
    const steps = [call('bash', { command: 'echo one' }, 'FIRST-WORDS'), call('bash', { command: 'false' }), call('read', { path: '/nowhere' }, 'LAST-WORDS'),
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'The usage limit has been reached' })];
    faux.setResponses(steps);
    const { status, text } = await (await t.s.help('w-1', 'x')).result;
    assert.equal(status, 'failed');
    assert.equal(text, 'The usage limit has been reached\n\nWhat it had done:\n- echo one: done\n- false: did not work\n- read /nowhere: did not work\nIts last words: LAST-WORDS');
    assert.ok(!t.events.some(e => e.type === 'model.selected'));
    assert.equal(faux.state.callCount, 4);
  } finally { await t.close(); base.done(); }
});

test('a helper that is stopped ends with what it was running, says what it had finished, and stays stopped after a restart', async () => {
  const base = home(), { faux, models, model } = scripted();
  let t = session(base, { models, model });
  try {
    const on = join(base.root, 'on'), after = join(base.root, 'after');
    faux.setResponses([call('bash', { command: 'echo one' }), call('bash', { command: `touch ${on}; sleep 1; touch ${after}` })]);
    const { result } = await t.s.help('w-1', 'x');
    for (let i = 0; i < 300 && !existsSync(on); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(await t.s.stop('w-none'), false);
    assert.equal(await t.s.stop('w-1'), true);
    const said = await result;
    assert.equal(said.status, 'stopped');
    assert.match(said.text, /^It was stopped\.\n\nWhat it had done:\n- echo one: done\n- touch /);
    assert.match(said.text, /(did not work|not finished)$/);
    await new Promise(r => setTimeout(r, 1300));
    assert.ok(!existsSync(after), 'its command was ended too');
    const calls = faux.state.callCount;
    await t.close();
    t = session(base, { models, model, resume: true });
    assert.deepEqual(await (await t.s.help('w-1', 'x')).result, said);
    assert.equal(faux.state.callCount, calls);
  } finally { await t.close(); base.done(); }
});

test('closed while a helper works: the next start finds the same one, and its result', async () => {
  const base = home(), { faux, models, model } = scripted({ tokensPerSecond: 20 });
  let t = session(base, { models, model });
  try {
    let asked;
    const reached = new Promise(ok => { asked = ok; });
    by(faux, () => { asked(); return fauxAssistantMessage('slow '.repeat(200)); });
    await t.s.help('w-1', 'BRIEF');
    await reached;
    await t.close();
    t = session(base, { models, model, resume: true });
    by(faux, () => fauxAssistantMessage('CARRIED'));
    assert.deepEqual(await (await t.s.help('w-1', 'BRIEF')).result, { status: 'done', text: 'CARRIED' });
    await t.close();
    // Exactly one conversation belongs to nobody, and it is the root. The helper's has an owner.
    const all = await conversations(base, models);
    assert.deepEqual(all.map(c => [c.id, !!c.owner]), [[1, false], [all[1].id, true]]);
  } finally { await t.close(); base.done(); }
});

test('blank killed while a helper is inside a tool: the next start carries it on', async () => {
  const base = home(), { faux, models, model } = scripted();
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'durable-crasher.mjs'), base.root, 'w-1'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const gone = once(child, 'exit');
  for (let i = 0; i < 500 && !existsSync(join(base.root, 'tool-ran')); i++) await new Promise(r => setTimeout(r, 20));
  child.kill('SIGKILL');
  await gone;
  const t = session(base, { models, model, resume: true });
  try {
    let seen;
    by(faux, c => { seen = lastResult(c); return fauxAssistantMessage('AFTER-KILL'); });
    assert.deepEqual(await (await t.s.help('w-1', 'LONG-JOB')).result, { status: 'done', text: 'AFTER-KILL' });
    assert.match(seen, /interrupt/i);
  } finally { await t.close(); base.done(); }
});

test('blank 2 opens the store after a kill in the middle of a helper: it runs nothing of it, and blank 3 then hears what was finished', async () => {
  const base = home(), { faux, models, model } = scripted();
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'durable-crasher.mjs'), base.root, 'w-1'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const gone = once(child, 'exit');
  for (let i = 0; i < 500 && !existsSync(join(base.root, 'tool-ran')); i++) await new Promise(r => setTimeout(r, 20));
  child.kill('SIGKILL');
  await gone;
  let t;
  try {
    // As blank 2 has it: Pi's own tools and models, and nothing of blank 3's.
    const registry = createRegistry();
    registry.install(CodingTools);
    faux.setResponses([fauxAssistantMessage('NEVER')]);
    const store = await openStore(join(base.root, 'pi-durable', 'one.sqlite'), { models, registry, env: () => new NodeExecutionEnv({ cwd: base.root }) });
    store.resume();
    await new Promise(r => setTimeout(r, 400));
    await store.close(ctx);
    assert.equal(faux.state.callCount, 0);
    t = session(base, { models, model, resume: true });
    const { status, text } = await (await t.s.help('w-1', 'LONG-JOB')).result;
    assert.equal(status, 'failed');
    assert.match(text, /^Its model was not there\..*blank 2.*\n\nWhat it had done:\n- printf started .*: did not work\nIts last words: Working on it\.$/);
  } finally { await t?.close(); base.done(); }
});

test('one engine, one conversation: a second of either cannot be made', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model });
  try {
    faux.setResponses([fauxAssistantMessage('A')]);
    await t.turn('a');
    // The engine is the conversation. Nothing on it opens, names or lists another.
    assert.deepEqual(Object.keys(t.s).sort(), ['busy', 'carryOn', 'close', 'help', 'interrupt', 'left', 'letGo', 'look', 'models', 'prompt', 'ready', 'respond', 'set', 'stop', 'window']);
    assert.deepEqual(Object.keys(t.s.window()).sort(), ['name', 'size']);
    assert.throws(() => createEngine({ root: base.root, models, emit() {} }), /already open/);
    await t.close();
    // The store itself refuses, whoever asks.
    const store = await openStore(join(base.root, 'pi-durable', 'one.sqlite'), { models, registry: createRegistry() });
    try {
      const root = await store.root(ctx), [last] = (await root.entries({}, 1, undefined, ctx)).items;
      await assert.rejects(store.createConversation({ ownership: { kind: 'ownerless' } }, ctx), /one conversation/);
      await assert.rejects(root.fork(last.id, { ownership: { kind: 'ownerless' } }, ctx), /one conversation/);
      assert.equal((await store.commit(tx => tx.scanConversations({}, 100), ctx)).items.length, 1);
    } finally { await store.close(ctx); }
  } finally { await t.close(); base.done(); }

  // One place opens Pi Durable, one place makes the engine, and no other agent program is started or imported.
  // (mind.mjs runs `agy usage --json`, which only says what is left of Gemini and starts no model.)
  const server = join(import.meta.dirname, '../..'), files = readdirSync(server, { recursive: true })
    .filter(f => f.endsWith('.mjs') && !/node_modules|test/.test(f)).map(f => [f, readFileSync(join(server, f), 'utf8')]);
  const where = pattern => files.filter(([, text]) => pattern.test(text)).map(([f]) => f);
  assert.deepEqual(where(/Harness\.open\(/), ['pi/engine/durable.mjs']);
  assert.deepEqual(where(/(?<!function )createEngine\(/), ['mind.mjs']);
  assert.deepEqual(where(/harness\/|claude-agent-sdk|app-server|spawn\(\s*['"](?:claude|codex|gemini|agy|pi)\b/), []);
});
