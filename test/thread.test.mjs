// A real thread process over a stand-in harness (tools/fake-harness.mjs): the bind
// lock, the kernel tools through the stdio MCP server, questions and their
// answers, uploads in a prompt, the summary in meta.json, the limit wait.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';

const home = process.env.BLANK_HOME = mkdtempSync(join(tmpdir(), 'blank-thread-'));
const { alive, readMeta, sockPath, threadDir, writeMeta } = await import('../home.mjs');
const code = new URL('..', import.meta.url).pathname;
const env = { ...process.env, BLANK_HOME: home, BLANK_ADAPTER: join(code, 'tools/fake-harness.mjs'), BLANK_LIMIT_MARGIN_MS: '50' };
// Register a plugin harness ('fake') alongside built-in 'pi' so non-Pi lifecycle & switching are both exercised.
mkdirSync(join(home, 'plugins', 'fake'), { recursive: true });
writeFileSync(join(home, 'plugins', 'fake', 'harness.mjs'), `export * from ${JSON.stringify(join(code, 'tools/fake-harness.mjs'))};\n`);
const cwd = join(home, 'work');
mkdirSync(cwd);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
writeFileSync(join(cwd, 'dot.png'), PNG);

const id = 'test1';
mkdirSync(threadDir(id), { recursive: true });
writeMeta(id, { harness: 'fake', cwd, created: Date.now() });
const start = () => spawn(process.execPath, [join(code, 'thread.mjs'), id], { env, stdio: 'ignore' });
const exited = child => new Promise(r => child.once('exit', r));

// One window on the thread: every event, and the lines that answer commands.
const events = [], answers = [];
let socket, waiters = [];
const check = () => { waiters = waiters.filter(w => !w()); };
function until(find) {
  return new Promise((resolve, reject) => {
    // Looked at with each line, and every 50 ms for what is not a line (meta.json).
    const timer = setTimeout(() => { clearInterval(poll); reject(new Error(`timed out waiting: ${find}`)); }, 5000);
    const poll = setInterval(() => look(), 50);
    const look = () => { const hit = find(); if (hit) { clearTimeout(timer); clearInterval(poll); resolve(hit); } return hit; };
    if (!look()) waiters.push(look);
  });
}
async function running() {
  for (let i = 0; i < 50; i++) { if (await alive(id)) return; await new Promise(r => setTimeout(r, 100)); }
  throw new Error('the thread did not start');
}
const event = (type, pred = () => true) => until(() => events.find(e => e.type === type && pred(e)));
const send = msg => socket.write(JSON.stringify(msg) + '\n');
let processes = [];
after(() => { socket?.destroy(); for (const p of processes) p.kill('SIGTERM'); });

test('two starts at the same moment: one process', async () => {
  const [a, b] = processes = [start(), start()];
  const loser = await Promise.race([exited(a).then(() => a), exited(b).then(() => b)]);
  const winner = loser === a ? b : a;
  await running();
  socket = connect(sockPath(id));
  createInterface({ input: socket }).on('line', line => { const m = JSON.parse(line); (m.seq ? events : answers).push(m); check(); });
  send({ op: 'status' });
  assert.equal((await until(() => answers.find(m => m.op === 'status'))).pid, winner.pid);
  send({ op: 'sub', after: 0 });
});

test('a prompt, its title and its last message', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'tools first, please' }] });
  await event('message', e => e.text === 'heard: tools first, please');
  await event('turn.ended');
  const meta = await until(() => { const m = readMeta(id); return m.last && m; });
  assert.equal(meta.title, 'tools first, please');
  assert.equal(meta.last.text, 'heard: tools first, please');
});

test('the thread says when the harness did not load all kernel tools', async () => {
  assert.match((await event('notice', e => /kernel|blank's/.test(e.text))).text, /blank's notify, browser, title, thread_list, thread_read, thread_message, memory_search, mcp_call tools/);
});

test('the working line: what it is doing, since his prompt, its agents and jobs; then nothing', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'work please' }], ref: 'r1', voice: '/tmp/said.webm' });
  const p = await event('prompt', e => e.ref === 'r1');
  assert.equal(p.voice, '/tmp/said.webm');
  const doing = await until(() => { const d = readMeta(id).doing; return d?.agents.length && d.jobs.length && d; });
  assert.deepEqual([doing.text, doing.since, doing.agents[0].title, doing.jobs[0].title], ['Bash: Build it', p.t, 'Look around', 'Serve']);
  // Tool steps are kept as one-line breadcrumbs without raw input/output payloads.
  const started = await event('tool.started', e => e.name === 'Bash');
  assert.equal('input' in started, false);
  const finished = await event('tool.ended', e => e.id === started.id);
  assert.equal('output' in finished, false);
  await until(() => readMeta(id).busy);
  assert.equal((await event('job.ended', e => e.id === 'j1')).title, 'Served');
  await event('turn.ended', e => e.seq > p.seq);
  await until(() => readMeta(id).doing === null && readMeta(id).busy === false);
});

test('a blocker that needs him: signed out, said in the summary until the next prompt', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'signout now' }] });
  const ended = await event('turn.ended', e => e.reason === 'error');
  await until(() => readMeta(id).blocked?.seq === ended.seq && readMeta(id).blocked.kind === 'signin');
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'and now?' }] });
  await event('message', e => e.text === 'heard: and now?');
  assert.equal(readMeta(id).blocked, null);
});

test('a stale session that says signed out restarts once and recovers without blocking', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'stale-signin please' }] });
  await event('message', e => e.text === 'heard: stale-signin please');
  assert.equal(readMeta(id).blocked, null);
});

test('put away, then a prompt: back in the list', async () => {
  send({ op: 'set', archived: true });
  await until(() => readMeta(id).archived === true);
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'back again' }] });
  await event('message', e => e.text === 'heard: back again');
  assert.equal(readMeta(id).archived, false);
});

test('his own message settles the agent\'s open questions, not its offers; any card can be discarded unanswered', async () => {
  const ask = (call, args) => { send({ op: 'tool', call, name: 'ask', args }); return until(() => answers.find(m => m.op === 'tool' && m.call === call)); };
  await ask(901, { question: 'Fig or date?' });
  await ask(902, { question: 'Tidy the logs?', offer: true });
  await until(() => readMeta(id).asked.length === 2);
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'fig, obviously' }], from: 'agent' });
  await event('message', e => e.text === 'heard: fig, obviously');
  assert.equal(readMeta(id).asked.length, 2, 'an agent\'s prompt is not his answer');
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'fig, I said' }], from: 'page' });
  await until(() => readMeta(id).asked.length === 1);
  const [offer] = readMeta(id).asked;
  assert.equal(offer.offer, true, 'the offer stays');
  send({ op: 'dismiss', id: offer.id });
  await event('answered', e => e.id === offer.id && e.cancelled);
  await until(() => readMeta(id).asked.length === 0);
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'signout now' }] });
  await event('turn.ended', e => e.reason === 'error' && e.seq > offer.seq);
  await until(() => readMeta(id).blocked?.kind === 'signin');
  send({ op: 'dismiss', id: 'stop' });
  await until(() => readMeta(id).blocked === null);
});

test('a failed turn waits on him until he carries on or discards it', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'fail please' }] });
  const ended = await event('turn.ended', e => e.reason === 'error' && /crashed/.test(e.error ?? ''));
  await until(() => readMeta(id).blocked?.seq === ended.seq);
  assert.deepEqual([readMeta(id).blocked.kind, readMeta(id).blocked.error], ['failed', ended.error]);
  send({ op: 'dismiss', id: 'stop' });
  await until(() => readMeta(id).blocked === null);
});

test('a setting the harness fails to apply is neither kept nor reported as set, and is said; the mode above all', async () => {
  const notices = () => events.filter(e => e.type === 'notice').map(e => e.text), title = readMeta(id).title;
  // Applied: kept and said, as before.
  send({ op: 'set', mode: 'ask' });
  await until(() => notices().includes('set {"mode":"ask"}'));
  assert.equal(readMeta(id).mode, 'ask');
  // The live session refuses: the summary still says what is in force, nothing claims otherwise, and the failure is plain.
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'break settings' }] });
  await event('message', e => e.text === 'heard: break settings');
  const before = notices().length;
  send({ op: 'set', mode: 'auto', title: 'kept anyway' });
  await until(() => notices().some(n => /^Could not set mode to "auto": the session refused it\. It stays "ask"\.$/.test(n)));
  assert.deepEqual([readMeta(id).mode, readMeta(id).title], ['ask', 'kept anyway']);       // what did apply is not lost with it
  assert.deepEqual(notices().slice(before).filter(n => n.startsWith('set ')), ['set {"title":"kept anyway"}']);
  assert.equal(events.findLast(e => e.type === 'notice' && /Could not set mode/.test(e.text)).level, 'error');
  const model = readMeta(id).model;
  send({ op: 'set', model: 'other', effort: 'low' });
  await until(() => notices().some(n => /Could not set effort to "low"/.test(n)));
  assert.deepEqual([readMeta(id).model, readMeta(id).effort], [model, undefined]);
  // Mended: it applies again, and the thread is put back as the other tests expect it.
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'mend settings' }] });
  await event('message', e => e.text === 'heard: mend settings');
  const expected = `set ${JSON.stringify({ mode: 'auto', title })}`;
  send({ op: 'set', mode: 'auto', title });
  await until(() => readMeta(id).mode === 'auto' && notices().at(-1) === expected);
  assert.equal(notices().at(-1), expected);
});

test('read: log lines from..to in one answer, or the last ones', async () => {
  send({ op: 'read', from: 2, to: 3 });
  const part = await until(() => answers.find(m => m.op === 'read' && m.from === 2));
  assert.deepEqual(part.events.map(e => e.seq), [2, 3]);
  assert.equal(part.last, events.length);
  send({ op: 'read', to: 5 });
  const tail = await until(() => answers.find(m => m.op === 'read' && m.to === 5));
  assert.deepEqual([tail.from, tail.events.length, tail.events[4].type], [1, 5, events[4].type]);
});

// What a harness does: starts the MCP server and speaks JSON-RPC to it.
function mcp(more = {}) {
  const child = spawn(process.execPath, [join(code, 'tools/mcp.mjs'), id], { env: { PATH: process.env.PATH, BLANK_HOME: home, ...more } });
  processes.push(child);
  const replies = new Map();
  createInterface({ input: child.stdout }).on('line', line => { const m = JSON.parse(line); replies.set(m.id, m); check(); });
  let n = 0;
  return (method, params) => { const rpc = ++n; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: rpc, method, params }) + '\n'); return until(() => replies.get(rpc)); };
}

test('the kernel tools through the stdio MCP server', async () => {
  const call = mcp();
  assert.equal((await call('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'blank');
  assert.deepEqual((await call('tools/list')).result.tools.map(t => t.name), ['show', 'ask', 'notify', 'browser', 'title', 'thread_list', 'thread_read', 'thread_message', 'memory_search', 'mcp_call']);
  assert.equal((await call('tools/call', { name: 'title', arguments: {} })).result.content[0].text, 'tools first, please');
  assert.equal((await call('tools/call', { name: 'title', arguments: { title: 'Shift phone reel' } })).result.content[0].text, 'titled: Shift phone reel');
  assert.equal(readMeta(id).title, 'Shift phone reel');
  assert.equal((await call('tools/call', { name: 'title', arguments: {} })).result.content[0].text, 'Shift phone reel');
  const shown = await call('tools/call', { name: 'show', arguments: { path: 'dot.png', title: 'a dot' } });
  assert.equal(shown.result.content[0].text, 'shown');
  const shownEvent = await event('shown');
  assert.deepEqual(shownEvent, { ...events.find(e => e.type === 'shown'), path: join(cwd, 'dot.png'), kind: 'image', title: 'a dot' });
  assert.ok(shownEvent.kept, 'non-page shown file is kept in thread shown/');
  assert.equal((await import('node:fs')).readFileSync(join(threadDir(id), 'shown', shownEvent.kept)).equals(PNG), true);
  assert.deepEqual(readMeta(id).shown, [{ seq: shownEvent.seq, kind: 'image', title: 'a dot' }]);
  const missing = await call('tools/call', { name: 'show', arguments: { path: 'nothing.png' } });
  assert.equal(missing.result.isError, true);
  await call('tools/call', { name: 'notify', arguments: { title: 'Done', body: 'the render finished' } });
  const told = await event('notify');
  assert.equal(told.body, 'the render finished');
  // The newest notification is in the summary, for the phone's notification service.
  assert.deepEqual(await until(() => readMeta(id).notified), { seq: told.seq, title: 'Done', body: 'the render finished', t: told.t });

  const asked = await call('tools/call', { name: 'ask', arguments: { question: 'Pear or plum?', options: [{ label: 'Pear' }, { label: 'Plum' }] } });
  assert.match(asked.result.content[0].text, /carry on/);
  const q = await event('question.asked', e => e.questions[0].question === 'Pear or plum?');
  assert.equal(q.by, 'agent');
  assert.deepEqual(readMeta(id).asked, [{ id: q.id, question: 'Pear or plum?', options: [{ label: 'Pear' }, { label: 'Plum' }], seq: q.seq, by: 'agent' }]);
  send({ op: 'respond', id: q.id, answer: 'Pear' });
  await event('answered', e => e.id === q.id);
  assert.equal((await event('prompt', e => e.from === 'answer')).blocks[0].text, 'Answer to "Pear or plum?": Pear');
  await event('message', e => e.text === 'heard: Answer to "Pear or plum?": Pear');
  assert.deepEqual(readMeta(id).asked, []);
});

test('the browser through the MCP server: see answers with the picture as an image', async () => {
  writeFileSync(join(home, 'secret'), 'test-secret');
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    asked.push({ auth: req.headers.authorization, path: req.url, action: JSON.parse(body) });
    res.end(JSON.stringify({ result: { text: 'What the browser shows. Now at x.', image: PNG.toString('base64') } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const call = mcp({ BLANK_PORT: String(server.address().port) });
  const seen = await call('tools/call', { name: 'browser', arguments: { action: 'see', ref: 4 } });
  server.close();
  assert.deepEqual(asked, [{ auth: 'Bearer test-secret', path: '/browse', action: { action: 'see', ref: 4 } }]);
  assert.deepEqual(seen.result.content, [{ type: 'text', text: 'What the browser shows. Now at x.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }]);
});

test('uploads in a prompt: a picture as a picture, other files by their path', async () => {
  mkdirSync(join(threadDir(id), 'uploads'), { recursive: true });
  const pic = join(threadDir(id), 'uploads', 'a-dot.png'), notes = join(threadDir(id), 'uploads', 'b-notes.txt');
  writeFileSync(pic, PNG);
  writeFileSync(notes, 'notes');
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'look' }], files: [pic, notes] });
  const p = await event('prompt', e => e.files);
  assert.deepEqual(p.blocks, [{ type: 'text', text: 'look' }, { type: 'image', mimeType: 'image/png', path: pic }, { type: 'text', text: `[uploaded: ${notes}]` }]);
  await event('message', e => e.text === `heard: look\n[uploaded: ${notes}] +1 image`);
});

test('a usage limit with its reset known: "continue" by itself just after it', async () => {
  send({ op: 'prompt', blocks: [{ type: 'text', text: 'limit me' }] });
  const usage = await event('usage', e => e.limit);
  assert.ok(usage.resets > Date.now() - 1000 && usage.resets < Date.now() + 3000);
  await event('turn.ended', e => e.reason === 'limit');
  const carried = await event('prompt', e => e.from === 'limit');
  assert.equal(carried.blocks[0].text, 'continue');
  assert.ok(carried.t >= usage.resets);
  await event('message', e => e.text === 'heard: continue');
});

test('stopped: not busy, socket gone; a stale socket file does not stop the next start', async () => {
  const winner = processes.find(p => p.exitCode === null && p.spawnargs[1].endsWith('thread.mjs'));
  winner.kill('SIGTERM');
  await exited(winner);
  assert.equal(readMeta(id).busy, false);
  assert.equal(await alive(id), false);
  writeFileSync(sockPath(id), ''); // what a crash leaves
  processes.push(start());
  await running();
});

test('a log cut off mid-turn: the next start says it was interrupted', async () => {
  const cutId = 'test2';
  mkdirSync(threadDir(cutId), { recursive: true });
  writeMeta(cutId, { harness: 'fake', cwd, created: Date.now(), busy: true });
  writeFileSync(join(threadDir(cutId), 'log.jsonl'), JSON.stringify({ seq: 1, t: 1, type: 'prompt', blocks: [{ type: 'text', text: 'long job' }] }) + '\n');
  processes.push(spawn(process.execPath, [join(code, 'thread.mjs'), cutId], { env, stdio: 'ignore' }));
  const meta = await until(() => { try { const m = readMeta(cutId); return m.interrupted && m; } catch {} });
  assert.equal(meta.busy, false);
  const log = (await import('node:fs')).readFileSync(join(threadDir(cutId), 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual([log.length, log[1].type, log[1].reason], [2, 'turn.ended', 'interrupted']);
});

test('switch refuses live work and passes history once without changing the log', async () => {
  const target = 'handoff';
  mkdirSync(threadDir(target));
  writeMeta(target, { harness: 'fake', cwd, model: 'old', created: Date.now() });
  processes.push(spawn(process.execPath, [join(code, 'thread.mjs'), target], { env }));
  for (let i = 0; i < 50 && !await alive(target); i++) await new Promise(r => setTimeout(r, 100));
  const s = connect(sockPath(target)), got = [];
  createInterface({ input: s }).on('line', line => got.push(JSON.parse(line)));
  const post = msg => s.write(JSON.stringify(msg) + '\n');
  post({ op: 'sub' });
  post({ op: 'prompt', text: 'slow 1' });
  post({ op: 'switch', harness: 'pi' });
  await until(() => got.find(e => e.op === 'error' && /stop/.test(e.message)));
  await until(() => got.find(e => e.type === 'turn.ended'));
  post({ op: 'switch', harness: 'pi' });
  await until(() => got.find(e => e.op === 'switched'));
  assert.equal(readMeta(target).session, undefined);
  assert.equal(readMeta(target).model, undefined);
  post({ op: 'prompt', text: 'resume now' });
  const result = await until(() => got.find(e => e.type === 'message' && e.text.includes('resume now')));
  assert.match(result.text, /person: slow 1/);
  assert.deepEqual(got.filter(e => e.type === 'prompt').map(e => e.blocks[0].text), ['slow 1', 'resume now']);
  await until(() => !readMeta(target).handoff);
  post({ op: 'prompt', text: 'next' });
  await until(() => got.find(e => e.type === 'message' && e.text === 'heard: next'));
  s.destroy();
});

test('a fresh start carries nothing earlier, now or in a later handoff, and waits for open questions', async () => {
  const target = 'fresh1';
  mkdirSync(threadDir(target));
  writeMeta(target, { harness: 'fake', cwd, model: 'kept', created: Date.now() });
  processes.push(spawn(process.execPath, [join(code, 'thread.mjs'), target], { env }));
  for (let i = 0; i < 50 && !await alive(target); i++) await new Promise(r => setTimeout(r, 100));
  const s = connect(sockPath(target)), got = [];
  createInterface({ input: s }).on('line', line => got.push(JSON.parse(line)));
  const post = msg => s.write(JSON.stringify(msg) + '\n');
  post({ op: 'sub' });
  post({ op: 'prompt', text: 'old idea' });
  await until(() => got.find(e => e.type === 'turn.ended'));
  post({ op: 'tool', call: 1, name: 'ask', args: { question: 'which?' } });
  post({ op: 'fresh' });
  await until(() => got.find(e => e.op === 'error' && /questions/.test(e.message)));
  post({ op: 'dismiss', id: readMeta(target).asked[0].id });
  post({ op: 'fresh', effort: 'low' });
  await until(() => got.find(e => e.op === 'switched'));
  assert.deepEqual([readMeta(target).model, readMeta(target).effort, readMeta(target).session, readMeta(target).handoff], ['kept', 'low', undefined, undefined]);
  post({ op: 'prompt', text: 'new idea' });
  const reply = await until(() => got.find(e => e.type === 'message' && e.text.includes('new idea')));
  assert.equal(reply.text, 'heard: new idea');
  post({ op: 'switch', harness: 'pi' });
  await until(() => got.filter(e => e.op === 'switched').length === 2);
  post({ op: 'prompt', text: 'after switch' });
  const handed = await until(() => got.find(e => e.type === 'message' && e.text.includes('after switch')));
  assert.match(handed.text, /new idea/);
  assert.doesNotMatch(handed.text, /old idea/);
  s.destroy();
});

test('a thread whose harness blank does not have still reads; a message says so, and Switch agent carries it on', async () => {
  const target = 'otherharness';
  mkdirSync(threadDir(target));
  writeFileSync(join(threadDir(target), 'log.jsonl'), [
    { seq: 1, t: 1, type: 'prompt', blocks: [{ type: 'text', text: 'plan a hike' }], from: 'page' },
    { seq: 2, t: 2, type: 'message', role: 'assistant', text: 'the coastal loop' },
    { seq: 3, t: 3, type: 'turn.ended', reason: 'done' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  writeMeta(target, { harness: 'other', cwd, session: 'other-session', created: Date.now() });
  processes.push(spawn(process.execPath, [join(code, 'thread.mjs'), target], { env }));
  for (let i = 0; i < 50 && !await alive(target); i++) await new Promise(r => setTimeout(r, 100));
  const s = connect(sockPath(target)), got = [];
  createInterface({ input: s }).on('line', line => got.push(JSON.parse(line)));
  const post = msg => s.write(JSON.stringify(msg) + '\n');
  post({ op: 'sub' });
  post({ op: 'prompt', text: 'and now?' });
  const ended = await until(() => got.find(e => e.type === 'turn.ended' && e.reason === 'error'));
  assert.match(ended.error, /other is not a harness blank has.*Switch agent/);
  post({ op: 'switch', harness: 'other' });
  await until(() => got.find(e => e.op === 'error' && /Unknown harness/.test(e.message)));
  post({ op: 'switch', harness: 'pi' });
  await until(() => got.find(e => e.op === 'switched'));
  post({ op: 'prompt', text: 'carry on' });
  const reply = await until(() => got.find(e => e.type === 'message' && e.text.includes('carry on')));
  assert.match(reply.text, /agent: the coastal loop/);
  s.destroy();
});

// The log is the conversation kept verbatim: starting a thread never loses any of it.
const startWith = (logId, bytes, mode = 0o600) => {
  mkdirSync(threadDir(logId), { recursive: true });
  writeMeta(logId, { harness: 'fake', cwd, created: Date.now() });
  writeFileSync(join(threadDir(logId), 'log.jsonl'), bytes, { mode });
  const child = spawn(process.execPath, [join(code, 'thread.mjs'), logId], { env, stdio: 'ignore' });
  processes.push(child);
  return child;
};
const logBytes = logId => readFileSync(join(threadDir(logId), 'log.jsonl'));
// Started past its log: meta says busy: false only after the log is read and mended.
const started = logId => until(() => { try { return readMeta(logId).busy === false; } catch {} });
const entry = (seq, text) => JSON.stringify({ seq, t: seq, type: 'message', role: 'assistant', text }) + '\n';

test('a log it cannot read is left untouched: no truncation, and the thread says why', { skip: process.getuid?.() === 0 && 'root reads any file' }, async () => {
  const logId = 'unreadable', original = entry(1, 'first') + entry(2, 'second');
  const child = startWith(logId, original, 0o200); // there, but every read fails
  assert.equal(await exited(child), 1);
  chmodSync(join(threadDir(logId), 'log.jsonl'), 0o600);
  assert.equal(logBytes(logId).toString(), original);
  assert.equal(readMeta(logId).blocked.kind, 'failed');
  assert.match(readMeta(logId).blocked.error, /Could not read this thread's log \(EACCES\).*untouched/);
});

test('an incomplete final write: only the cut line goes, every whole line stays byte for byte', async () => {
  const logId = 'cutline', whole = entry(1, 'héllo 🌅 first') + entry(2, 'second ✓');
  startWith(logId, whole + '{"seq":3,"t":3,"type":"message","text":"cut sh');
  await started(logId);
  assert.equal(logBytes(logId).toString(), whole);
});

test('a whole final line that lost its newline is kept, and the next event follows it', async () => {
  const logId = 'nonewline', whole = entry(1, 'first') + entry(2, 'second 🌅');
  startWith(logId, whole.slice(0, -1));
  await started(logId);
  const s = connect(sockPath(logId)), got = [];
  createInterface({ input: s }).on('line', l => got.push(JSON.parse(l)));
  s.write(JSON.stringify({ op: 'read' }) + '\n');
  await until(() => got.find(m => m.op === 'read'));
  s.destroy();
  assert.ok(logBytes(logId).toString().startsWith(whole));
  assert.deepEqual(got.find(m => m.op === 'read').events.map(e => e.seq), [1, 2]);
});

test('a malformed line in the middle: the thread starts, and every line is still there', async () => {
  const logId = 'malformed', original = entry(1, 'before') + '{"seq":2,"type":"notify" garbage\n' + entry(3, 'after');
  startWith(logId, original);
  await started(logId);
  assert.ok(logBytes(logId).toString().startsWith(original));
  const s = connect(sockPath(logId)), got = [];
  createInterface({ input: s }).on('line', l => got.push(JSON.parse(l)));
  s.write(JSON.stringify({ op: 'read' }) + '\n');
  const read = await until(() => got.find(m => m.op === 'read'));
  s.destroy();
  assert.deepEqual(read.events.map(e => e.text), ['before', 'after']);
  assert.equal(read.last, 3);
});

test('recycle: exits immediately when idle, or waits for a live turn to finish first', async () => {
  // Idle: exits at once and reports now: true.
  const idleId = 'rec-idle';
  const idleChild = startWith(idleId, '');
  const idleDone = exited(idleChild);
  for (let i = 0; i < 50 && !await alive(idleId); i++) await new Promise(r => setTimeout(r, 50));
  const s1 = connect(sockPath(idleId)), got1 = [];
  createInterface({ input: s1 }).on('line', l => got1.push(JSON.parse(l)));
  s1.write(JSON.stringify({ op: 'status' }) + '\n');
  const st = await until(() => got1.find(m => m.op === 'status'));
  assert.ok(typeof st.version === 'string' && st.version.length > 0);
  s1.write(JSON.stringify({ op: 'recycle' }) + '\n');
  const ack1 = await until(() => got1.find(m => m.op === 'recycle'));
  assert.equal(ack1.now, true);
  assert.equal(await idleDone, 0);
  s1.destroy();

  // Busy: waits for the running turn to complete, then exits cleanly.
  const busyId = 'rec-busy';
  const busyChild = startWith(busyId, '');
  const busyDone = exited(busyChild);
  for (let i = 0; i < 50 && !await alive(busyId); i++) await new Promise(r => setTimeout(r, 50));
  const s2 = connect(sockPath(busyId)), got2 = [];
  createInterface({ input: s2 }).on('line', l => got2.push(JSON.parse(l)));
  s2.write(JSON.stringify({ op: 'sub' }) + '\n');
  s2.write(JSON.stringify({ op: 'prompt', blocks: [{ type: 'text', text: 'slow 1' }] }) + '\n');
  s2.write(JSON.stringify({ op: 'recycle' }) + '\n');
  const ack2 = await until(() => got2.find(m => m.op === 'recycle'));
  assert.equal(ack2.now, false);
  await until(() => got2.some(m => m.type === 'turn.ended' && m.reason === 'done'));
  assert.equal(await busyDone, 0);
  s2.destroy();
  assert.equal(readMeta(busyId).busy, false);
});
