// What waits over a restart, and a store that is not there: never begun again in silence, and no file touched.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { missing } from '../engine/found.mjs';
import { call, fauxAssistantMessage, home, lastResult, scripted, session } from './durable-helper.mjs';

const files = dir => existsSync(dir) ? Object.fromEntries(readdirSync(dir).map(f => [f, [statSync(join(dir, f)).mtimeMs, createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')]])) : null;

test('a store that is missing, empty, damaged or without the conversation is refused, and every file stays as it was', async () => {
  const base = home(), { faux, models, model } = scripted(), dir = join(base.root, 'pi-durable'), file = join(dir, 'one.sqlite');
  let t = session(base, { models, model });
  try {
    faux.setResponses([fauxAssistantMessage('A')]);
    await t.turn('a');
    await t.close();
    cpSync(dir, join(base.root, 'good'), { recursive: true });
    const cases = {
      missing: [/is missing/, () => rmSync(file, { force: true })],
      folder: [/is missing/, () => rmSync(dir, { recursive: true })],
      empty: [/is empty/, () => truncateSync(file)],
      log: [/one\.sqlite-wal, is damaged/, () => writeFileSync(file + '-wal', 'x'.repeat(5000))],
      stub: [/one\.sqlite-wal, is damaged/, () => writeFileSync(file + '-wal', 'x')],
      damaged: [/does not open/, () => writeFileSync(file, 'x'.repeat(9000))],
      other: [/does not have it/, () => { rmSync(file); const d = new DatabaseSync(file); d.exec('CREATE TABLE a (b)'); d.close(); }],
    };
    for (const [name, [why, spoil]] of Object.entries(cases)) {
      rmSync(dir, { recursive: true, force: true });
      cpSync(join(base.root, 'good'), dir, { recursive: true });
      spoil();
      const before = files(dir);
      t = session(base, { models, model, resume: true });
      await assert.rejects(t.s.ready(), why, name);
      const ev = await t.turn('b');
      assert.equal(ev.at(-1).reason, 'error', name);
      assert.match(ev.at(-1).error, why);
      await assert.rejects(t.s.help('w-1', 'x'), why);
      assert.deepEqual(files(dir), before, name);
      // Put back: the same engine looks again and goes on.
      rmSync(dir, { recursive: true, force: true });
      cpSync(join(base.root, 'good'), dir, { recursive: true });
      await t.s.ready();
      faux.setResponses([fauxAssistantMessage('BACK')]);
      assert.equal((await t.turn('c')).find(e => e.type === 'message').text, 'BACK', name);
      await t.close();
    }
  } finally { await t.close(); base.done(); }
});

test('a conversation that is still only in the write-ahead log is found', () => {
  const base = home(), file = join(base.root, 'one.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE conversations (id INTEGER PRIMARY KEY); INSERT INTO conversations VALUES (1)');
    mkdirSync(join(base.root, 'copy'));
    for (const end of ['', '-wal']) cpSync(file + end, join(base.root, 'copy', 'one.sqlite' + end)); // as a kill leaves it
    assert.equal(missing(join(base.root, 'copy', 'one.sqlite'), 1), null);
    assert.match(missing(join(base.root, 'copy', 'one.sqlite'), 2), /does not have it/);
  } finally { db.close(); base.done(); }
});

test('a command that waits for his yes is asked about again after a restart, under the same id, and runs once', async () => {
  const base = home(), { faux, models, model } = scripted(), ran = join(base.root, 'ran');
  const options = { models, model, mode: 'ask' };
  let t = session(base, options), seen;
  const asked = e => e.type === 'permission.asked';
  try {
    for (const yes of [true, false]) {
      faux.setResponses([call('bash', { command: `echo x >> ${ran}` }), c => { seen = lastResult(c); return fauxAssistantMessage('ON'); }]);
      const from = t.events.length;
      void t.s.prompt([{ type: 'text', text: 'go' }], { id: `prompt:${yes}` });
      const { id } = await t.until(e => asked(e) && t.events.indexOf(e) >= from);
      await t.close();
      t = session(base, { ...options, resume: true });
      assert.equal(await t.s.carryOn(`prompt:${yes}`), true);
      assert.equal((await t.until(asked)).id, id);
      assert.equal(await t.s.respond(id, yes), true);
      assert.equal((await t.until(e => e.type === 'turn.ended')).reason, 'done');
      assert.equal(await t.s.respond(id, !yes), false, 'a second answer changes nothing');
      assert.equal(readFileSync(ran, 'utf8'), 'x\n');
      if (!yes) assert.match(seen, /Denied by user/);
    }
  } finally { await t.close(); base.done(); }
});

test('a helper asks too, says which one it is, and stopping the answer leaves its question', async () => {
  const base = home(), { faux, models, model } = scripted();
  const t = session(base, { models, model, mode: 'guarded' });
  try {
    faux.setResponses([call('bash', { command: 'rm -rf ./nothing-here' }), fauxAssistantMessage('HELPED')]);
    const { result } = await t.s.help('w-1', 'x');
    const asked = await t.until(e => e.type === 'permission.asked');
    assert.deepEqual([asked.helper, asked.wants, asked.why, asked.detail], ['w-1', 'run a command', 'It deletes a whole folder for good.', 'rm -rf ./nothing-here']);
    await t.s.interrupt();
    assert.equal(await t.s.respond(asked.id, true), true);
    assert.deepEqual(await result, { status: 'done', text: 'HELPED' });
  } finally { await t.close(); base.done(); }
});

test('a log cut off by a kill is read, one damaged in the middle is refused, and looking leaves nothing behind', () => {
  const base = home(), dir = join(base.root, 'store'), file = join(dir, 'one.sqlite'), copy = join(base.root, 'copy'), at = join(copy, 'one.sqlite');
  mkdirSync(dir);
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE conversations (id INTEGER PRIMARY KEY, x); INSERT INTO conversations VALUES (1, 1)');
    // A second round over the same log: frames of the first one stay behind the new ones.
    for (let i = 0; i < 20; i++) db.exec(`UPDATE conversations SET x = ${i}`);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_checkpoint(RESTART)');
    for (let i = 0; i < 20; i++) db.exec(`UPDATE conversations SET x = ${i}`);
    db.exec('PRAGMA wal_checkpoint(RESTART)');
    for (let i = 0; i < 6; i++) db.exec(`UPDATE conversations SET x = ${i}`);
    const wal = readFileSync(file + '-wal'), frame = 24 + 4096;
    const after = change => {
      rmSync(copy, { recursive: true, force: true });
      mkdirSync(copy);
      cpSync(file, at);
      writeFileSync(at + '-wal', change(Buffer.from(wal)));
      const before = files(copy), said = missing(at, 1);
      assert.deepEqual(files(copy), before);
      assert.deepEqual(readdirSync(base.root).sort(), ['copy', 'store']);
      return said;
    };
    assert.equal(after(b => b), null);
    assert.equal(after(b => b.subarray(0, 32 + 5 * frame + 100)), null, 'killed inside the last frame');
    assert.equal(after(b => { b.fill(7, 32 + 5 * frame + 24, 32 + 6 * frame); return b; }), null, 'its header was written, its page was not');
    assert.match(after(b => { b[32 + 2 * frame + 500] ^= 1; return b; }), /wal, is damaged/, 'one bit in the middle');
    assert.match(after(b => { b.fill(0, 32 + 2 * frame, 32 + 3 * frame); return b; }), /wal, is damaged/, 'a frame wiped');
    assert.match(after(b => { b[20] ^= 1; return b; }), /wal, is damaged/, 'its head');
  } finally { db.close(); base.done(); }
});
