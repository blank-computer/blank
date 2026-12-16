// Plugins ($IMPERFECT_HOME/plugins): the example one whole (a route, a tool through the stdio MCP server, a prompt, an
// event, a page file), and broken ones that are said and left out while the server and its threads carry on.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'imperfect-plugins-'));
const code = new URL('..', import.meta.url).pathname;
let server, base, auth, env;
const meta = id => JSON.parse(readFileSync(join(home, 'threads', id, 'meta.json'), 'utf8'));

before(async () => {
  cpSync(join(code, 'examples', 'plugins', 'hello'), join(home, 'plugins', 'hello'), { recursive: true });
  const plugin = (name, text) => { mkdirSync(join(home, 'plugins', name, 'page'), { recursive: true }); writeFileSync(join(home, 'plugins', name, 'plugin.mjs'), text); };
  plugin('broken', 'throw new Error("it broke")');
  plugin('sloppy', `export default { prompt() { throw new Error('no words') }, tools() { throw new Error('no tools') }, event() { throw new Error('no ears') },
    routes: { 'GET /sloppy': () => { throw new Error('no route') }, 'GET /health': () => 'never', 'POST /echo': async ({ body, res }) => { res.writeHead(201).end(await body()) } } }`);
  writeFileSync(join(home, 'plugins', 'broken', 'page', 'broken.txt'), 'not served');
  writeFileSync(join(home, 'plugins', 'sloppy', 'page', 'style.css'), 'body { color: plum }');
  mkdirSync(join(home, 'plugins', 'empty'));        // no plugin.mjs: not a plugin
  env = { ...process.env, HOME: home, IMPERFECT_HOME: home, IMPERFECT_V2_PORT: '0', IMPERFECT_MODELS: join(home, 'no-models'),
    IMPERFECT_ADAPTER: join(code, 'tools/fake-claude.mjs'), IMPERFECT_LAUNCHER: '', IMPERFECT_IDLE_MS: '1000' };
  server = spawn(process.execPath, [join(code, 'server.mjs')], { env });
  server.stderr.on('data', d => { server.said = (server.said ?? '') + d; });
  const line = await new Promise(resolve => server.stdout.once('data', d => resolve(String(d))));
  base = /http:\/\/(127\.0\.0\.1:\d+)/.exec(line)[1];
  env.IMPERFECT_V2_PORT = base.split(':')[1];
  auth = { authorization: `Bearer ${readFileSync(join(home, 'secret'), 'utf8').trim()}` };
});
after(() => server?.kill());

const outside = async (name, args) => (await fetch(`http://${base}/mcp`, { method: 'POST', headers: auth,
  body: JSON.stringify({ id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then(r => r.json())).result.content[0].text;

test('a broken plugin is said, on the dashboard and in the log, and the server carries on with the rest', async () => {
  assert.equal((await fetch(`http://${base}/notices`)).status, 401);
  const notices = await fetch(`http://${base}/notices`, { headers: auth }).then(r => r.json());
  assert.equal(notices.length, 1);
  assert.match(notices[0], /The plugin "broken" did not load: it broke/);
  assert.match(server.said, /the plugin "broken" did not load: it broke/);
  assert.equal((await fetch(`http://${base}/health`)).status, 200);
  assert.notEqual(await fetch(`http://${base}/health`).then(r => r.text()), '"never"'); // the core's own routes come first
  assert.equal((await fetch(`http://${base}/broken.txt`)).status, 401);                  // what did not load serves nothing
});

test('a plugin\'s routes: behind the secret, JSON from what it returns, or its own answer; one that throws is a 500', async () => {
  assert.equal((await fetch(`http://${base}/hello`)).status, 401);
  assert.deepEqual(await fetch(`http://${base}/hello?name=you`, { headers: auth }).then(r => r.json()), { hello: 'you', threads: 0, home });
  assert.equal((await fetch(`http://${base}/hello`, { method: 'POST', headers: auth })).status, 404);
  const echo = await fetch(`http://${base}/echo`, { method: 'POST', headers: auth, body: 'said' });
  assert.deepEqual([echo.status, await echo.text()], [201, 'said']);
  const bad = await fetch(`http://${base}/sloppy`, { headers: auth });
  assert.deepEqual([bad.status, (await bad.json()).error], [500, 'no route']);
  assert.equal((await fetch(`http://${base}/hello`, { headers: auth })).status, 200);
});

test('a plugin\'s page files: served like the core\'s, before the core\'s own, after the person\'s', async () => {
  assert.match(await fetch(`http://${base}/hello.html`).then(r => r.text()), /fetch\('\/hello\?name=you'/);
  assert.equal(await fetch(`http://${base}/style.css`).then(r => r.text()), 'body { color: plum }');
  mkdirSync(join(home, 'page'));
  writeFileSync(join(home, 'page', 'style.css'), 'body { color: teal }');
  assert.equal(await fetch(`http://${base}/style.css`).then(r => r.text()), 'body { color: teal }');
  assert.equal((await fetch(`http://${base}/plugin.mjs`)).status, 401); // only what is in page/
});

test('in a thread: the plugin\'s prompt goes before each message and not into the log, its events are heard, its tool is named and answers; a plugin that throws stops nothing', async () => {
  const first = await outside('prompt', { text: 'say hello' });
  const id = /^thread (\w+)/.exec(first)[1];
  assert.equal(first, `thread ${id}\n\nheard: say hello`);                 // no title yet: not a hello thread
  const second = await outside('prompt', { thread: id, text: 'and again' });
  assert.match(second, /heard: The hello plugin is on in this thread: you have a `turns` tool\.\n\s*and again$/);
  const log = readFileSync(join(home, 'threads', id, 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(log.filter(e => e.type === 'prompt').map(e => e.blocks), [[{ type: 'text', text: 'say hello' }], [{ type: 'text', text: 'and again' }]]);
  assert.equal(meta(id).turns, 2);

  // The thread's tool server names the plugin's tool beside the core's, and the thread runs it.
  const mcp = spawn(process.execPath, [join(code, 'tools/mcp.mjs'), id], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  createInterface({ input: mcp.stdout }).on('line', l => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let n = 0;
  const call = (method, params) => new Promise(done => { waiting.set(++n, done); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  try {
    assert.deepEqual((await call('tools/list')).result.tools.map(t => t.name), ['show', 'ask', 'notify', 'browser', 'title', 'turns']);
    assert.deepEqual((await call('tools/call', { name: 'turns', arguments: {} })).result, { content: [{ type: 'text', text: '2 finished' }] });
    assert.equal((await call('tools/call', { name: 'title', arguments: {} })).result.content[0].text, 'say hello');
    assert.equal((await call('tools/call', { name: 'nonesuch', arguments: {} })).error.code, -32602);
  } finally { mcp.kill(); }
});
