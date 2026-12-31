// Antigravity ACP main-turn wrapper tests with a fake `agy` script (no real model, no credentials).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { empty } from '../../../core/state.mjs';
import { record } from '../../log.mjs';
import { mind } from '../../mind.mjs';
import {
  clearAntigravityCache,
  findAgy,
  probeAntigravity,
  readShareSetting,
  recordAccount,
  startMcpSocket,
  withAntigravity,
  writeShareSetting,
} from '../antigravity.mjs';
import { createEngine, fauxAssistantMessage, home, scripted } from './durable-helper.mjs';

const FAKE_AGY = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));

function makeFakeState() {
  const dir = mkdtempSync(join(tmpdir(), 'fake-agy-'));
  const writeCfg = cfg => writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  const readLog = () => {
    const f = join(dir, 'fake-agy.jsonl');
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  };
  return { dir, writeCfg, readLog, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeWrapped(base, fake, opts = {}) {
  const events = [], waiters = [];
  const emit = e => { events.push(e); for (const w of [...waiters]) w(); };
  const pi = createEngine({
    root: base.root,
    agentDir: join(base.root, 'no-agent'),
    prompt: opts.prompt ?? 'TEST-GIVEN-PROMPT',
    emit,
    models: opts.models,
    model: opts.piModel ?? opts.model,
    mode: opts.mode ?? 'guarded',
    kernel: opts.kernel ?? null,
    resume: opts.resume ?? false,
  });
  const s = withAntigravity(pi, {
    root: base.root,
    cwd: base.cwd,
    model: opts.initialModel ?? opts.model,
    mode: opts.mode ?? 'guarded',
    emit,
    prompt: opts.prompt ?? 'TEST-GIVEN-PROMPT',
    kernel: opts.kernel ?? null,
    account: opts.account,
    enabled: true,
    command: process.execPath,
    args: [FAKE_AGY, fake.dir],
    now: opts.now,
  });
  const until = (pred, ms = 10_000) => new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error(`timed out; saw ${events.map(e => e.type).join(' ')}`)), ms);
    const check = () => { const hit = events.find(pred); if (hit) { clearTimeout(timer); waiters.splice(waiters.indexOf(check), 1); ok(hit); } };
    waiters.push(check);
    check();
  });
  const turn = async (text, pOpts = {}) => {
    const from = events.length;
    const p = s.prompt([{ type: 'text', text }], pOpts);
    await until(e => e.type === 'turn.ended' && events.indexOf(e) >= from);
    await p;
    return events.slice(from);
  };
  return { s, pi, events, until, turn, close: () => s.close() };
}

function sqliteEntries(root) {
  const file = join(root, 'pi-durable', 'one.sqlite');
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT id, record FROM entries ORDER BY id').all(); }
  finally { db.close(); }
}

test('turn: exact start args, Google-only models in look(), system prompt, deltas, usage, turn.ended', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { faux, models, model } = scripted();
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', prompt: 'CUSTOM-SYSTEM-PROMPT' });
  try {
    assert.deepEqual(Object.keys(t.s).sort(), ['busy', 'carryOn', 'close', 'help', 'interrupt', 'left', 'letGo', 'look', 'model', 'models', 'prompt', 'ready', 'respond', 'set', 'setMcpTools', 'stop']);
    faux.setResponses([fauxAssistantMessage('PI-NEVER-CALLED')]);
    const looked = await t.s.look();
    const agyIds = looked.models.filter(m => m.id.startsWith('antigravity/')).map(m => m.id);
    assert.deepEqual(agyIds, ['antigravity/gemini-3-pro-high', 'antigravity/gemini-3-flash']);
    assert.ok(!looked.models.some(m => /claude|gpt/i.test(m.id)), 'third-party models are excluded');
    const row = looked.models.find(m => m.id === 'antigravity/gemini-3-pro-high');
    assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'no', 'provider', 'service', 'usual']);
    assert.equal(row.provider, 'google');
    assert.equal(row.service, 'Gemini');
    assert.deepEqual(looked.antigravity, { status: 'ready', share: false });

    const ev = await t.turn('hello gemini', { id: 'prompt:1' });
    assert.ok(ev.some(e => e.type === 'engine.started' && e.model === 'antigravity/gemini-3-pro-high'));
    assert.ok(ev.some(e => e.type === 'thinking' && e.text === 'Thinking.'));
    assert.ok(ev.filter(e => e.type === 'message.delta').length >= 2);
    const msg = ev.find(e => e.type === 'message');
    assert.match(msg.text, /ECHO\[gemini-3-pro-high\]: hello gemini/);
    assert.ok(ev.some(e => e.type === 'usage' && e.tokens?.out === 150));
    assert.ok(ev.some(e => e.type === 'usage' && e.context?.used === 500 && e.context?.size === 1_000_000));
    assert.equal(ev.at(-1).type, 'turn.ended');
    assert.equal(ev.at(-1).reason, 'done');

    const log = fake.readLog();
    const acpSpawn = log.find(r => r.kind === 'spawn' && r.args.includes('acp'));
    assert.deepEqual(acpSpawn.args, ['--settings', '{"useG1Credits":false}', 'acp']);
    const promptLog = log.find(r => r.kind === 'prompt');
    assert.equal(promptLog.systemPrompt, 'CUSTOM-SYSTEM-PROMPT');
    assert.equal(sqliteEntries(base.root), null, 'Pi store was never opened or created');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('tool call once, image result, helperNotice, after, and 0600 unix socket token auth', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  let calls = 0, noticePending = true;
  const kernel = {
    tools: () => [
      { name: 'card', description: 'Make a card', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } },
    ],
    call: async (name, args) => {
      calls++;
      return { text: `saved ${name}:${args.key}`, image: 'iVBORw0KGgo=', mimeType: 'image/png' };
    },
    after: async step => `AFTER:${step.name}`,
    helperNotice: () => noticePending ? { text: 'HELPER-DONE-NOTICE', heard() { noticePending = false; } } : null,
  };

  // Verify 0600 unix socket mode and bad-token rejection directly.
  const sock = await startMcpSocket({ kernel });
  try {
    assert.equal(statSync(sock.sockPath).mode & 0o777, 0o600);
    const closedOnBadToken = await new Promise(resolve => {
      const c = createConnection(sock.sockPath);
      c.on('close', () => resolve(true));
      c.on('error', () => resolve(true));
      c.write(JSON.stringify({ token: 'wrong-token', msg: { jsonrpc: '2.0', id: 1, method: 'ping' } }) + '\n');
    });
    assert.equal(closedOnBadToken, true);
  } finally {
    await sock.close();
  }

  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', kernel });
  try {
    const ev = await t.turn('CALL-TOOL:card {"key":"k1"}', { id: 'prompt:2' });
    assert.equal(calls, 1, 'tool called exactly once');
    assert.equal(noticePending, false, 'helperNotice was delivered and marked heard');
    assert.ok(ev.some(e => e.type === 'tool.started' && e.name === 'mcp__blank__card'));
    assert.ok(ev.some(e => e.type === 'tool.ended' && e.status === 'ok'));
    assert.equal(ev.at(-1).reason, 'done');

    const mcpRes = fake.readLog().find(r => r.kind === 'mcp.result')?.res;
    assert.ok(mcpRes);
    assert.equal(mcpRes.content[0].text, 'saved card:k1');
    assert.deepEqual(mcpRes.content[1], { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
    assert.equal(mcpRes.content[2].text, 'AFTER:mcp__blank__card');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('interrupt sends session/cancel and ends as interrupted; next turn works', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high' });
  try {
    t.s.prompt([{ type: 'text', text: 'SLOW-TURN' }], { id: 'prompt:1' });
    await t.until(e => e.type === 'message.delta');
    await t.s.interrupt();
    const ended = await t.until(e => e.type === 'turn.ended');
    assert.equal(ended.reason, 'interrupted');
    assert.equal(t.s.busy(), false);

    const ev = await t.turn('after interrupt', { id: 'prompt:2' });
    assert.equal(ev.at(-1).reason, 'done');
    assert.match(ev.find(e => e.type === 'message').text, /after interrupt/);
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('queued words: prompt(join:true) returns false so mind.mjs queues new words for the next turn', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high' });
  try {
    t.s.prompt([{ type: 'text', text: 'SLOW-TURN' }], { id: 'prompt:1' });
    await t.until(e => e.type === 'message.delta');
    const joined = await t.s.prompt([{ type: 'text', text: 'QUEUED-WORD' }], { id: 'prompt:2', join: true });
    assert.equal(joined, false);
    await t.s.interrupt();
    await t.until(e => e.type === 'turn.ended');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }

  // Also test through mind.mjs end-to-end: words sent during an active agy turn wait and run next.
  const fake2 = makeFakeState();
  const root = mkdtempSync(join(tmpdir(), 'mind-agy-queue-'));
  const dir = join(root, 'threads/one');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'log.jsonl'), '');
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}');
  const store = record(dir, () => ({ state: empty, words: new Map(), targets: new Map() }));
  const brain = mind(root, store, () => false, () => {}, [], { openWait: 50 }, undefined, undefined, null, {
    antigravity: { command: process.execPath, args: [FAKE_AGY, fake2.dir] },
  });
  try {
    const untilRow = async pred => {
      for (let i = 0; i < 400; i++) { const hit = store.events.find(pred); if (hit) return hit; await wait(20); }
      throw new Error('timeout');
    };
    await untilRow(e => e.type === 'engine.started');
    await brain.pick('antigravity/gemini-3-pro-high');
    const p1 = store.commit({ type: 'prompt', from: 'page', device: 'd', blocks: [{ type: 'text', text: 'SLOW-TURN' }] });
    brain.submit(p1);
    await untilRow(e => e.type === 'turn.began' && e.prompt === p1.seq);
    await wait(150);
    const p2 = store.commit({ type: 'prompt', from: 'page', device: 'd', blocks: [{ type: 'text', text: 'NEXT-QUEUED' }] });
    brain.submit(p2);
    await wait(100);
    // p2 must not be swallowed into p1's turn; it waits for p1 to end and runs next.
    assert.equal(store.events.filter(e => e.type === 'turn.began' && e.answers.includes(p2.seq)).length, 0);
  } finally {
    await brain.close();
    store.close();
    fake2.done();
    rmSync(root, { recursive: true, force: true });
  }
});

test('model there and back leaves Pi store unchanged, and choice survives restart via model.selected', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { faux, models, model } = scripted();
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: model });
  try {
    faux.setResponses([fauxAssistantMessage('PI-ONE'), fauxAssistantMessage('PI-TWO')]);
    const ev1 = await t.turn('first on pi', { id: 'prompt:1' });
    assert.equal(ev1.find(e => e.type === 'message').text, 'PI-ONE');
    const beforeSwitch = sqliteEntries(base.root);
    assert.ok(beforeSwitch && beforeSwitch.length > 0);

    // Switch Pi -> Antigravity
    const rej1 = await t.s.set({ model: 'antigravity/gemini-3-flash' });
    assert.deepEqual(rej1, {});
    assert.equal(t.s.model(), 'antigravity/gemini-3-flash');
    assert.equal(t.events.findLast(e => e.type === 'model.selected')?.model, 'antigravity/gemini-3-flash');

    const ev2 = await t.turn('on agy', { id: 'prompt:2' });
    assert.match(ev2.find(e => e.type === 'message').text, /ECHO\[gemini-3-flash\]: on agy/);

    // Pi's SQLite store must be completely untouched by Antigravity.
    const duringAgy = sqliteEntries(base.root);
    assert.deepEqual(duringAgy, beforeSwitch);

    // Switch Antigravity -> Pi
    const rej2 = await t.s.set({ model });
    assert.deepEqual(rej2, {});
    assert.equal(t.s.model(), model);
    assert.deepEqual(sqliteEntries(base.root), beforeSwitch, 'switching back did not alter Pi entries');

    const ev3 = await t.turn('back on pi', { id: 'prompt:3' });
    assert.equal(ev3.find(e => e.type === 'message').text, 'PI-TWO');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }

  // Choice survives restart through mind.mjs (`model.selected` in the record).
  const fake2 = makeFakeState();
  const root = mkdtempSync(join(tmpdir(), 'mind-agy-persist-'));
  const dir = join(root, 'threads/one');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'log.jsonl'), '');
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}');
  const startMind = () => {
    const store = record(dir, () => ({ state: empty, words: new Map(), targets: new Map() }));
    const brain = mind(root, store, () => false, () => {}, [], { openWait: 50 }, undefined, undefined, null, {
      antigravity: { command: process.execPath, args: [FAKE_AGY, fake2.dir] },
    });
    return { store, brain };
  };
  let m = startMind();
  try {
    for (let i = 0; i < 200 && !m.store.events.some(e => e.type === 'engine.started'); i++) await wait(20);
    await m.brain.pick('antigravity/gemini-3-flash');
    assert.equal(m.brain.model(), 'antigravity/gemini-3-flash');
    await m.brain.close();
    m.store.close();

    m = startMind();
    for (let i = 0; i < 200 && m.store.events.filter(e => e.type === 'engine.started').length < 2; i++) await wait(20);
    assert.equal(m.brain.model(), 'antigravity/gemini-3-flash');
    assert.equal((await m.brain.look()).model, 'antigravity/gemini-3-flash');
  } finally {
    await m.brain.close();
    m.store.close();
    fake2.done();
    rmSync(root, { recursive: true, force: true });
  }
});

test('failure to start agy stays on Pi and reports why', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { faux, models, model } = scripted();
  fake.writeCfg({ crashOnStart: 'not signed in to Antigravity', crashCode: 1 });
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: model });
  try {
    faux.setResponses([fauxAssistantMessage('PI-STILL-HERE')]);
    await t.s.ready();
    const rej = await t.s.set({ model: 'antigravity/gemini-3-pro-high' });
    assert.ok(rej.model, 'returns rejection reason');
    assert.match(rej.model, /not signed in|terminated/i);
    assert.equal(t.s.model(), model, 'stayed on Pi');

    const ev = await t.turn('still on pi', { id: 'prompt:1' });
    assert.equal(ev.find(e => e.type === 'message').text, 'PI-STILL-HERE');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('restart in mid turn runs no tool twice: resumes when possible, else ends interrupted', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  let toolRuns = 0;
  const kernel = {
    tools: () => [{ name: 'card', description: 'card', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } }],
    call: async (name, args) => { toolRuns++; return { text: `made ${args.key}` }; },
  };

  // Run 1: agy calls `card` once and crashes before turn finishes.
  const t1 = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', kernel });
  try {
    const ev = await t1.turn('CALL-TOOL:card {"key":"once"} CRASH-AFTER-TOOL', { id: 'prompt:42' });
    assert.equal(toolRuns, 1);
    assert.equal(ev.at(-1).reason, 'error');
  } finally {
    await t1.close();
  }

  // Simulate process killed mid-turn before ended was written (force journal.ended = null as in hard kill).
  const statePath = join(base.root, 'antigravity-state.json');
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.journal.id, 'prompt:42');
  assert.ok(saved.journal.tools.some(x => x.name === 'mcp__blank__card' && x.status === 'ok'));
  saved.journal.ended = null;
  writeFileSync(statePath, JSON.stringify(saved));

  // Subcase A: resume succeeds -> carryOn returns true, tells agy card is done, does NOT re-run tool.
  const t2 = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', kernel });
  try {
    const carried = await t2.s.carryOn('prompt:42');
    assert.equal(carried, true, 'carryOn returns true so mind.mjs does not re-ask blindly');
    const ended = await t2.until(e => e.type === 'turn.ended');
    assert.equal(ended.reason, 'done');
    assert.equal(toolRuns, 1, 'tool was NOT executed a second time');
    const msg = t2.events.find(e => e.type === 'message');
    assert.match(msg.text, /RESUMED-OK/);
    assert.match(msg.text, /mcp__blank__card/);
  } finally {
    await t2.close();
  }

  // Subcase B: resume fails AFTER ready() (exact mind.mjs startup sequence: ready() then carryOn())
  // -> carryOn STILL returns true, ends as interrupted with plain notice, never re-runs tool.
  saved.journal.ended = null;
  writeFileSync(statePath, JSON.stringify(saved));
  fake.writeCfg({ failResume: true });
  const t3 = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', kernel });
  try {
    await t3.s.ready();
    const carried = await t3.s.carryOn('prompt:42');
    assert.equal(carried, true, 'carryOn returns true even when resume fails after ready()');
    const ended = await t3.until(e => e.type === 'turn.ended');
    assert.equal(ended.reason, 'interrupted');
    assert.ok(t3.events.some(e => e.type === 'notice' && /could not be resumed/i.test(e.text)));
    assert.equal(toolRuns, 1, 'tool was STILL never executed twice');
  } finally {
    await t3.close();
    fake.done();
    base.done();
  }
});

test('limit: empty usage window ends with reason limit without calling session/prompt, cached 60s', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  let clockNow = Date.now();
  const resetAt = new Date(clockNow + 3600_000).toISOString();
  fake.writeCfg({
    usage: {
      command: {
        data: {
          groups: [{
            name: 'Gemini',
            buckets: [{ window: '5h', remaining_fraction: 0, reset_time: resetAt }],
          }],
        },
      },
    },
  });
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', now: () => clockNow });
  try {
    const ev1 = await t.turn('hello', { id: 'prompt:1' });
    assert.equal(ev1.at(-1).reason, 'limit');
    assert.ok(ev1.at(-1).choices.some(c => c.id === model), 'offers Pi model as fallback choice');
    assert.equal(fake.readLog().filter(r => r.kind === 'prompt').length, 0, 'never sent session/prompt');
    const usageRuns1 = fake.readLog().filter(r => r.kind === 'spawn' && r.args[0] === 'usage').length;
    assert.equal(usageRuns1, 1);

    // Within 60s: uses cache, does NOT re-run `agy usage --json`.
    clockNow += 30_000;
    const ev2 = await t.turn('hello again', { id: 'prompt:2' });
    assert.equal(ev2.at(-1).reason, 'limit');
    const usageRuns2 = fake.readLog().filter(r => r.kind === 'spawn' && r.args[0] === 'usage').length;
    assert.equal(usageRuns2, 1, 'usage read was cached for 60s');

    // After 60s with quota restored: refreshes and runs turn.
    clockNow += 35_000;
    fake.writeCfg({});
    const ev3 = await t.turn('quota back', { id: 'prompt:3' });
    assert.equal(ev3.at(-1).reason, 'done');
    const usageRuns3 = fake.readLog().filter(r => r.kind === 'spawn' && r.args[0] === 'usage').length;
    assert.equal(usageRuns3, 2);
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('privacy: share off by default, saying yes enables account + record, taking it back disables both immediately', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const bigEvents = Array.from({ length: 80 }, (_, i) => ({
    seq: i + 1,
    type: 'prompt',
    from: 'page',
    blocks: [{ type: 'text', text: `SECRET-HISTORY-${i + 1}: ` + 'x'.repeat(1000) }],
  }));
  const accountFn = () => recordAccount(bigEvents);
  const fullAccount = accountFn();
  assert.ok(fullAccount.length > 0 && fullAccount.length <= 48_000, `account length ${fullAccount.length} <= 48000`);

  const kernel = {
    tools: () => [
      { name: 'card', description: 'card', inputSchema: { type: 'object', properties: {} } },
      { name: 'record', description: 'record', inputSchema: { type: 'object', properties: { find: { type: 'string' } } } },
    ],
    call: async (name, args) => ({ text: `${name}:${JSON.stringify(args)}` }),
  };

  // 1. Share OFF by default (antigravity.json absent)
  assert.equal(readShareSetting(base.root), false);
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', kernel, account: accountFn });
  try {
    const ev1 = await t.turn('CALL-TOOL:record {"find":"secret"}', { id: 'prompt:100' });
    assert.equal(ev1.at(-1).reason, 'done');
    const log1 = fake.readLog();
    assert.deepEqual(log1.find(r => r.kind === 'mcp.tools').tools, ['card'], 'record tool is NOT offered when share is off');
    assert.ok(!log1.find(r => r.kind === 'prompt').text.includes('SECRET-HISTORY'), 'fresh session gets NO earlier conversation when share is off');

    // 2. User says YES (share: true) -> next turn gets bounded account + record tool is offered and works!
    await t.s.set({ share: true });
    assert.equal(readShareSetting(base.root), true);
    const ev2 = await t.turn('CALL-TOOL:record {"find":"secret"}', { id: 'prompt:101' });
    assert.equal(ev2.at(-1).reason, 'done');
    const log2 = fake.readLog();
    assert.deepEqual(log2.filter(r => r.kind === 'mcp.tools').at(-1).tools.sort(), ['card', 'record'], 'record tool IS offered after saying yes');
    const sent2 = log2.filter(r => r.kind === 'prompt').at(-1).text;
    assert.ok(sent2.includes('SECRET-HISTORY-80'), 'receives recent account once after saying yes');
    const mcpRes2 = log2.filter(r => r.kind === 'mcp.result').at(-1)?.res;
    assert.equal(mcpRes2.isError, undefined);
    assert.match(mcpRes2.content[0].text, /record:\{"find":"secret"\}/);

    // 3. User takes it back (share: false) -> record tool is hidden & denied immediately, and a fresh switch gets NO earlier conversation!
    await t.s.set({ share: false });
    assert.equal(readShareSetting(base.root), false);
    const ev3 = await t.turn('CALL-TOOL:record {"find":"again"}', { id: 'prompt:102' });
    assert.equal(ev3.at(-1).reason, 'done');
    const log3 = fake.readLog();
    assert.deepEqual(log3.filter(r => r.kind === 'mcp.tools').at(-1).tools, ['card'], 'record tool is hidden again after taking consent back');
    assert.match(ev3.findLast(e => e.type === 'message').text, /Permission denied/);
    assert.equal(log3.filter(r => r.kind === 'mcp.result').length, 1, 'record was NOT called after taking consent back');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }

  // Also verify writeShareSetting persistence directly.
  const base2 = home();
  try {
    assert.equal(readShareSetting(base2.root), false);
    assert.equal(writeShareSetting(base2.root, true), true);
    assert.equal(readShareSetting(base2.root), true);
    assert.equal(writeShareSetting(base2.root, false), false);
    assert.equal(readShareSetting(base2.root), false);
  } finally {
    base2.done();
  }
});

test('permissions: agy own tools and blank tools follow auto/guarded/ask and unrecognised mode behaves like ask', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const kernel = {
    tools: () => [
      { name: 'card', description: 'card', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } },
      { name: 'open', description: 'open', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } },
    ],
    call: async (name, args) => ({ text: `${name}:${args.key}` }),
  };
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', mode: 'guarded', kernel });
  try {
    // guarded: known safe execute is allowed without asking
    const ev1 = await t.turn('NATIVE-TOOL:run_cmd:execute:{"command":"echo hi"}', { id: 'prompt:1' });
    assert.match(ev1.find(e => e.type === 'message').text, /ALLOWED:run_cmd/);
    assert.ok(!ev1.some(e => e.type === 'permission.asked'));

    // guarded: unknown kind asks and obeys Deny
    const p2 = t.turn('NATIVE-TOOL:mystery_tool:weird_kind:{}', { id: 'prompt:2' });
    const asked1 = await t.until(e => e.type === 'permission.asked');
    assert.equal(await t.s.respond(asked1.id, false), true);
    const ev2 = await p2;
    assert.match(ev2.find(e => e.type === 'message').text, /DENIED:mystery_tool/);

    // ask: read and safe blank `card` are allowed; execute and blank `open` ask
    await t.s.set({ mode: 'ask' });
    const ev3 = await t.turn('NATIVE-TOOL:view_file:read:{"path":"a.txt"}', { id: 'prompt:3' });
    assert.match(ev3.find(e => e.type === 'message').text, /ALLOWED:view_file/);

    const ev3b = await t.turn('CALL-TOOL:card {"key":"ok"}', { id: 'prompt:3b' });
    assert.ok(!ev3b.some(e => e.type === 'permission.asked'));
    assert.match(ev3b.findLast(e => e.type === 'message').text, /TOOL-RESULT/);

    const fromOpen = t.events.length;
    const p3c = t.turn('CALL-TOOL:open {"key":"site"}', { id: 'prompt:3c' });
    const askedOpen = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= fromOpen);
    assert.equal(await t.s.respond(askedOpen.id, false), true);
    const ev3c = await p3c;
    assert.match(ev3c.findLast(e => e.type === 'message').text, /Permission denied/);

    const from = t.events.length;
    const p4 = t.turn('NATIVE-TOOL:run_cmd:execute:{"command":"ls"}', { id: 'prompt:4' });
    const asked2 = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= from);
    assert.equal(await t.s.respond(asked2.id, true), true);
    const ev4 = await p4;
    assert.match(ev4.find(e => e.type === 'message').text, /ALLOWED:run_cmd/);

    // unrecognised mode behaves like ask (execute asks, read is allowed)
    await t.s.set({ mode: 'custom-choice' });
    const fromCustom = t.events.length;
    const p4b = t.turn('NATIVE-TOOL:run_cmd:execute:{"command":"ls"}', { id: 'prompt:4b' });
    const askedCustom = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= fromCustom);
    assert.equal(await t.s.respond(askedCustom.id, false), true);
    const ev4b = await p4b;
    assert.match(ev4b.find(e => e.type === 'message').text, /DENIED:run_cmd/);

    // auto: even unknown kind is allowed without asking
    await t.s.set({ mode: 'auto' });
    const ev5 = await t.turn('NATIVE-TOOL:mystery_tool:weird_kind:{}', { id: 'prompt:5' });
    assert.match(ev5.find(e => e.type === 'message').text, /ALLOWED:mystery_tool/);
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('findAgy locates agy via PATH and macOS/Linux usual places, skips dirs/non-exec, honours BLANK_AGY', () => {
  const dir = mkdtempSync(join(tmpdir(), 'find-agy-'));
  try {
    const pathBin = join(dir, 'path-bin');
    const localBin = join(dir, 'home', '.local', 'bin');
    const macAppBin = join(dir, 'home', 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin');
    const badDir = join(dir, 'bad-bin');
    mkdirSync(pathBin, { recursive: true });
    mkdirSync(localBin, { recursive: true });
    mkdirSync(macAppBin, { recursive: true });
    mkdirSync(join(badDir, 'agy'), { recursive: true }); // directory named agy, must be skipped!

    // Absent everywhere
    assert.equal(findAgy(undefined, { env: { PATH: badDir }, home: join(dir, 'home'), dirs: [badDir, localBin, macAppBin] }), null);

    // Non-executable file is skipped
    const nonExec = join(localBin, 'agy');
    writeFileSync(nonExec, '#!/bin/sh\n', { mode: 0o644 });
    assert.equal(findAgy(undefined, { env: { PATH: '' }, home: join(dir, 'home'), dirs: [badDir, localBin, macAppBin] }), null);

    // macOS Applications bundle bin found when executable
    const macBin = join(macAppBin, 'agy');
    writeFileSync(macBin, '#!/bin/sh\n', { mode: 0o755 });
    chmodSync(macBin, 0o755);
    assert.equal(findAgy(undefined, { env: { PATH: '' }, home: join(dir, 'home') }), macBin);

    // ~/.local/bin found once executable
    chmodSync(nonExec, 0o755);
    assert.equal(findAgy(undefined, { env: { PATH: '' }, home: join(dir, 'home') }), nonExec);

    // PATH wins over fallback dirs
    const onPath = join(pathBin, 'agy');
    writeFileSync(onPath, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findAgy(undefined, { env: { PATH: pathBin }, home: join(dir, 'home') }), onPath);

    // BLANK_AGY override and empty-string disable
    assert.equal(findAgy(undefined, { env: { PATH: pathBin, BLANK_AGY: macBin }, home: join(dir, 'home') }), macBin);
    assert.equal(findAgy(undefined, { env: { PATH: pathBin, BLANK_AGY: '' }, home: join(dir, 'home') }), null);
    assert.equal(findAgy(undefined, { env: { PATH: pathBin, BLANK_AGY: join(dir, 'missing') }, home: join(dir, 'home') }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('probeAntigravity reports found (ready), absent, and signed-out cleanly', async () => {
  clearAntigravityCache();
  // Absent
  const absent = await probeAntigravity({ command: '/nonexistent-agy-binary-for-test' });
  assert.deepEqual(absent, { status: 'absent', models: [] });

  // Signed out (crashes with auth error)
  const fakeOut = makeFakeState();
  fakeOut.writeCfg({ crashOnStart: 'Please run agy to sign in', crashCode: 1 });
  try {
    const signedOut = await probeAntigravity({ command: process.execPath, args: [FAKE_AGY, fakeOut.dir], force: true });
    assert.equal(signedOut.status, 'signed-out');
    assert.deepEqual(signedOut.models, []);
  } finally {
    fakeOut.done();
  }

  // Signed out (no Google models returned)
  const fakeEmpty = makeFakeState();
  fakeEmpty.writeCfg({ models: [] });
  try {
    const emptyRes = await probeAntigravity({ command: process.execPath, args: [FAKE_AGY, fakeEmpty.dir], force: true });
    assert.equal(emptyRes.status, 'signed-out');
    assert.deepEqual(emptyRes.models, []);
  } finally {
    fakeEmpty.done();
  }

  // Found (ready, Google-only models)
  const fakeOk = makeFakeState();
  try {
    const ready = await probeAntigravity({ command: process.execPath, args: [FAKE_AGY, fakeOk.dir], force: true });
    assert.equal(ready.status, 'ready');
    assert.deepEqual(ready.models.map(m => m.id), ['antigravity/gemini-3-pro-high', 'antigravity/gemini-3-flash']);
  } finally {
    fakeOk.done();
  }
});

test('left() returns Gemini allowance windows when Antigravity is enabled', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high' });
  try {
    const left = await t.s.left();
    const g = left.find(p => p.provider === 'google');
    assert.ok(g, 'includes google provider allowance');
    assert.equal(g.windows.length, 2);
    assert.equal(g.windows[0].name, '5 hours');
    assert.equal(g.windows[1].name, 'Week');
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('setMcpTools exposes external MCP tools to Gemini with read-only auto-allow and mutating write-approval gating', async () => {
  clearAntigravityCache();
  const base = home(), fake = makeFakeState(), { models, model } = scripted();
  const calls = [];
  const t = makeWrapped(base, fake, { models, piModel: model, initialModel: 'antigravity/gemini-3-pro-high', mode: 'guarded' });
  try {
    t.s.setMcpTools([
      {
        fullName: 'mcp__notes__read_note',
        serverId: 'notes',
        serverName: 'Notes',
        toolName: 'read_note',
        readOnly: true,
        description: '[MCP: Notes] Read a note',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
        async execute(args) { calls.push(['read', args]); return { text: `NOTE:${args.id}` }; },
      },
      {
        fullName: 'mcp__notes__send_note',
        serverId: 'notes',
        serverName: 'Notes',
        toolName: 'send_note',
        readOnly: false,
        description: '[MCP: Notes] Send a note',
        inputSchema: { type: 'object', properties: { to: { type: 'string' } } },
        async execute(args) { calls.push(['send', args]); return { text: `SENT:${args.to}` }; },
      },
    ]);

    // 1. read-only MCP tool runs without asking in guarded mode and tools/list includes both external MCP tools
    const evRead = await t.turn('CALL-TOOL:mcp__notes__read_note {"id":"42"}', { id: 'prompt:mcp-2' });
    const listed = fake.readLog().find(e => e.kind === 'mcp.tools')?.tools ?? [];
    assert.ok(listed.includes('mcp__notes__read_note'), `expected read_note in ${listed}`);
    assert.ok(listed.includes('mcp__notes__send_note'), `expected send_note in ${listed}`);
    assert.ok(!evRead.some(e => e.type === 'permission.asked'));
    assert.match(evRead.findLast(e => e.type === 'message').text, /NOTE:42/);
    assert.deepEqual(calls, [['read', { id: '42' }]]);

    // 3. mutating MCP tool asks in guarded mode and blocks on Deny
    const fromDeny = t.events.length;
    const pDeny = t.turn('CALL-TOOL:mcp__notes__send_note {"to":"sam"}', { id: 'prompt:mcp-3' });
    const askedDeny = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= fromDeny);
    assert.match(askedDeny.wants, /send_note.*Notes/);
    assert.equal(await t.s.respond(askedDeny.id, false), true);
    const evDeny = await pDeny;
    assert.match(evDeny.findLast(e => e.type === 'message').text, /Permission denied/);
    assert.equal(calls.length, 1, 'denied mutating MCP tool must not execute');

    // 4. mutating MCP tool asks in ask mode and executes on Allow
    await t.s.set({ mode: 'ask' });
    const fromAllow = t.events.length;
    const pAllow = t.turn('CALL-TOOL:mcp__notes__send_note {"to":"alex"}', { id: 'prompt:mcp-4' });
    const askedAllow = await t.until(e => e.type === 'permission.asked' && t.events.indexOf(e) >= fromAllow);
    assert.equal(await t.s.respond(askedAllow.id, true), true);
    const evAllow = await pAllow;
    assert.match(evAllow.findLast(e => e.type === 'message').text, /SENT:alex/);
    assert.deepEqual(calls[1], ['send', { to: 'alex' }]);

    // 5. mutating MCP tool runs without asking in auto mode
    await t.s.set({ mode: 'auto' });
    const evAuto = await t.turn('CALL-TOOL:mcp__notes__send_note {"to":"pat"}', { id: 'prompt:mcp-5' });
    assert.ok(!evAuto.some(e => e.type === 'permission.asked'));
    assert.match(evAuto.findLast(e => e.type === 'message').text, /SENT:pat/);
    assert.deepEqual(calls[2], ['send', { to: 'pat' }]);
  } finally {
    await t.close();
    fake.done();
    base.done();
  }
});

test('findAgy discovers ~/.local/bin/agy even when macOS GUI PATH omits ~/.local/bin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-home-'));
  try {
    const localBin = join(dir, '.local', 'bin');
    mkdirSync(localBin, { recursive: true });
    const agyPath = join(localBin, 'agy');
    writeFileSync(agyPath, '#!/bin/sh\nexit 0\n');
    chmodSync(agyPath, 0o755);
    assert.equal(findAgy(undefined, { env: { HOME: dir, PATH: '/usr/bin:/bin' } }), agyPath);
    assert.equal(findAgy(undefined, { env: { HOME: dir, PATH: '' } }), agyPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
