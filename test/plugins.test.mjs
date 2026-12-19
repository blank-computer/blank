// Plugins ($BLANK_HOME/plugins): the example one whole (a route, a tool through the stdio MCP server, a prompt, an
// event, a page file), and broken ones that are said and left out while the server and its threads carry on.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';

// The data folder is reached through a symlink, as a Mac's temporary folder is and many a home folder: a plugin must
// reload whole there too.
const real = mkdtempSync(join(tmpdir(), 'blank-plugins-')), home = real + '-link';
symlinkSync(real, home);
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
  env = { ...process.env, HOME: home, BLANK_HOME: home, BLANK_PORT: '0', BLANK_MODELS: join(home, 'no-models'),
    BLANK_ADAPTER: join(code, 'tools/fake-harness.mjs'), BLANK_LAUNCHER: '', BLANK_IDLE_MS: '1000' };
  server = spawn(process.execPath, [join(code, 'server.mjs')], { env });
  server.stderr.on('data', d => { server.said = (server.said ?? '') + d; });
  const line = await new Promise(resolve => server.stdout.once('data', d => resolve(String(d))));
  base = /http:\/\/(127\.0\.0\.1:\d+)/.exec(line)[1];
  env.BLANK_PORT = base.split(':')[1];
  auth = { authorization: `Bearer ${readFileSync(join(home, 'secret'), 'utf8').trim()}` };
});
after(() => { server?.kill(); rmSync(home, { force: true }); rmSync(real, { recursive: true, force: true }); });

const outside = async (name, args) => (await fetch(`http://${base}/mcp`, { method: 'POST', headers: auth,
  body: JSON.stringify({ id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then(r => r.json())).result.content[0].text;

test('a broken plugin is said, on the dashboard and in the log, and the server carries on with the rest', async () => {
  assert.equal((await fetch(`http://${base}/notices`)).status, 401);
  const notices = await fetch(`http://${base}/notices`, { headers: auth }).then(r => r.json());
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
    assert.deepEqual((await call('tools/list')).result.tools.map(t => t.name), ['show', 'ask', 'notify', 'browser', 'title', 'thread_list', 'thread_read', 'thread_message', 'memory_search', 'mcp_call', 'turns']);
    assert.deepEqual((await call('tools/call', { name: 'turns', arguments: {} })).result, { content: [{ type: 'text', text: '2 finished' }] });
    assert.equal((await call('tools/call', { name: 'title', arguments: {} })).result.content[0].text, 'say hello');
    assert.equal((await call('tools/call', { name: 'nonesuch', arguments: {} })).error.code, -32602);
  } finally { mcp.kill(); }
});

// tools/plugins.mjs, as the person or an agent runs it.
const cli = (...args) => new Promise(done => execFile(process.execPath, [join(code, 'tools/plugins.mjs'), ...args], { env }, (e, out, err) => done({ code: e?.code ?? 0, out, err })));
const plugins = () => fetch(`http://${base}/plugins`, { headers: auth }).then(r => r.json());
const state = async name => { const p = (await plugins()).find(p => p.name === name); return p && (!p.enabled ? 'disabled' : p.error ? 'failed' : p.loaded ? 'running' : 'not loaded'); };

test('a plugin\'s life: started where it runs, reloaded whole without a restart, its earlier version kept when the new one breaks, stopped when disabled', async () => {
  // It writes down each start and stop, and answers with what its own second module holds.
  const dir = join(home, 'plugins', 'life'), said = () => readFileSync(join(home, 'life.log'), 'utf8').trim().split('\n');
  const write = (answer, extra = '') => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'answer.mjs'), `export default ${JSON.stringify(answer)};`);
    writeFileSync(join(dir, 'plugin.mjs'), `import { appendFileSync } from 'node:fs';\nimport answer from './answer.mjs';\n${extra}
      export default blank => { const say = (what, { where, reason }) => appendFileSync(blank.home + '/life.log', what + ' ' + where + ' ' + reason + ' ' + answer + '\\n');
        return { start: a => say('start', a), stop: a => say('stop', a), routes: { 'GET /life': () => answer }, prompt: t => t.meta.cwd === blank.home ? 'life is ' + answer : null }; };`);
  };
  write('one');
  assert.equal((await fetch(`http://${base}/plugins`)).status, 401);
  assert.match((await cli('reload')).out, /hello: running\n[\s\S]*life: running/);
  assert.equal(await fetch(`http://${base}/life`, { headers: auth }).then(r => r.json()), 'one');
  assert.deepEqual(said().filter(l => l.includes(' server ')), ['start server reload one']);
  // A running thread has it too, and takes the next version when its turn is over; no thread is restarted.
  const id = /^thread (\w+)/.exec(await outside('prompt', { text: 'a thread', cwd: home }))[1];
  write('two');                                              // its second module changed, not only plugin.mjs
  const slow = outside('prompt', { thread: id, text: 'slow 2' });
  await new Promise(r => setTimeout(r, 500));
  assert.match((await cli('reload')).out, /life: running/);
  assert.equal(await fetch(`http://${base}/life`, { headers: auth }).then(r => r.json()), 'two');     // the server at once
  await slow;
  await new Promise(r => setTimeout(r, 300));
  assert.match(await outside('prompt', { thread: id, text: 'after' }), /heard: life is two\n/);          // the thread after its turn
  assert.ok(said().includes('stop server reload one') && said().includes('start server reload two'));
  assert.ok(said().indexOf('stop thread reload one') < said().indexOf('start thread reload two') && said().includes('start thread reload two'), said().join(' | '));
  // A version that does not load changes nothing: the one before keeps running, and it is said.
  write('three', 'throw new Error("typo");');
  assert.match((await cli('reload')).out, /life: FAILED, did not reload \(its earlier version keeps running\): typo/);
  assert.equal(await fetch(`http://${base}/life`, { headers: auth }).then(r => r.json()), 'two');
  assert.ok((await fetch(`http://${base}/notices`, { headers: auth }).then(r => r.json())).some(n => /"life" did not reload/.test(n)));
  write('three');
  await cli('reload');
  assert.equal(await state('life'), 'running');
  assert.equal(await fetch(`http://${base}/life`, { headers: auth }).then(r => r.json()), 'three');
  // Disabled: stopped, its routes and pages gone, the folder untouched; enabled: back.
  assert.match((await cli('disable', 'life')).out, /life: disabled/);
  assert.equal((await fetch(`http://${base}/life`, { headers: auth })).status, 404);
  assert.equal(said().at(-1).replace('thread', 'server'), 'stop server disabled three');
  assert.ok(existsSync(join(dir, 'plugin.mjs')));
  assert.equal(await fetch(`http://${base}/hello`, { headers: auth }).then(r => r.status), 200);       // the others never noticed
  assert.match((await cli('enable', 'life')).out, /life: running/);
  assert.equal(await fetch(`http://${base}/life`, { headers: auth }).then(r => r.json()), 'three');
  assert.equal((await cli('enable', 'nonesuch')).code, 1);
  assert.equal((await fetch(`http://${base}/plugins`, { method: 'POST', headers: auth, body: '{"name":"../x","enabled":false}' })).status, 404);
  rmSync(dir, { recursive: true });
  await cli('reload');
  assert.equal(await state('life'), undefined);
  assert.ok(said().some(l => l.startsWith('stop server removed')));
});

test('sharing: install fetches a plugin from a folder or a git address and leaves it disabled until it is enabled', async () => {
  const from = join(home, 'shared', 'blank-plugin-greet');
  mkdirSync(join(from, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(from, 'plugin.mjs'), `export default { routes: { 'GET /greet': () => 'hi' } }`);
  const first = await cli('install', from);
  assert.match(first.out, /Installed in .*plugins\/greet, disabled\. A plugin runs as you/);
  assert.ok(!existsSync(join(home, 'plugins', 'greet', 'node_modules')));
  assert.equal(await state('greet'), 'disabled');
  assert.equal((await fetch(`http://${base}/greet`, { headers: auth })).status, 404);
  await cli('enable', 'greet');
  assert.equal(await fetch(`http://${base}/greet`, { headers: auth }).then(r => r.json()), 'hi');
  assert.equal((await cli('install', from)).code, 1);                               // never over one that is there
  assert.equal((await cli('install', join(home, 'shared'), 'empty2')).code, 1);     // no plugin.mjs in it: nothing is left behind
  assert.ok(!existsSync(join(home, 'plugins', 'empty2')));
  // From a git address (here a repository on this disk).
  const git = (...a) => new Promise((ok, no) => execFile('git', ['-C', from, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], e => e ? no(e) : ok()));
  await git('init', '-q'); await git('add', 'plugin.mjs'); await git('commit', '-qm', 'one');
  assert.equal((await cli('install', `file://${from}`, 'greet2')).code, 0);
  assert.equal(await state('greet2'), 'disabled');
  assert.ok(existsSync(join(home, 'plugins', 'greet2', '.git')));                   // git pull in it updates it
});
