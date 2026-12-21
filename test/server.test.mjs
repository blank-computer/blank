// The server on a spare port with no harness and no voice model: the secret
// only in a header or the hello, shown files with byte ranges, uploads, 501
// for voice, and the summaries in its threads answer.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';

const home = mkdtempSync(join(tmpdir(), 'blank-server-'));
const code = new URL('..', import.meta.url).pathname;
let server, base, secret;
const auth = { authorization: '' };

before(async () => {
  const id = 'shown1', dir = join(home, 'threads', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'film.mp4'), Buffer.from('0123456789abcdef'));
  writeFileSync(join(dir, 'Résumé "final".zip'), 'zip');
  // A page an agent made, with its neighbours, and things it must not reach.
  mkdirSync(join(dir, 'site', 'js'), { recursive: true });
  writeFileSync(join(dir, 'site', 'index.html'), '<link rel="stylesheet" href="look.css"><script src="js/run.js"></script>');
  writeFileSync(join(dir, 'site', 'look.css'), 'body { color: plum }');
  writeFileSync(join(dir, 'site', 'js', 'run.js'), 'document.title = "ran"');
  writeFileSync(join(dir, 'site', '.env'), 'TOKEN=no');
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ harness: 'claude', cwd: dir, created: 1, title: 'a film', asked: [{ id: 'q1', question: 'Which?', options: [], seq: 2, by: 'agent' }],
    notified: { seq: 3, title: 'Done', body: 'The film is ready', t: 3 }, limits: { t: 3, windows: [{ name: 'Week', used: 0.4, resets: null }] }, later: 'a field not yet named' }));
  mkdirSync(join(dir, 'shown'), { recursive: true });
  writeFileSync(join(dir, 'shown', 'a1b2c3d4-moved.png'), Buffer.from('kept-bytes'));
  writeFileSync(join(dir, 'log.jsonl'), [
    { seq: 1, t: 1, type: 'prompt', blocks: [{ type: 'text', text: 'show me' }] },
    { seq: 2, t: 2, type: 'shown', path: join(dir, 'film.mp4'), kind: 'video' },
    { seq: 3, t: 3, type: 'shown', path: join(dir, 'site', 'index.html'), kind: 'page' },
    { seq: 4, t: 4, type: 'shown', path: join(dir, 'Résumé "final".zip'), kind: 'file' },
    { seq: 5, t: 5, type: 'shown', path: join(dir, 'gone', 'moved.png'), kept: 'a1b2c3d4-moved.png', kind: 'image' },
    { seq: 6, t: 6, type: 'turn.ended', reason: 'done' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  // A thread whose summary says busy, with no process: interrupted.
  mkdirSync(join(home, 'threads', 'gone1'), { recursive: true });
  writeFileSync(join(home, 'threads', 'gone1', 'meta.json'), JSON.stringify({ harness: 'codex', cwd: dir, created: 0, busy: true, doing: { text: 'x' } }));
  server = spawn(process.execPath, [join(code, 'server.mjs')], { env: { ...process.env, HOME: home, BLANK_HOME: home, BLANK_PORT: '0', BLANK_MODELS: join(home, 'no-models'),
    BLANK_ADAPTER: join(code, 'tools/fake-claude.mjs'), BLANK_LAUNCHER: '', BLANK_IDLE_MS: '1000', BLANK_BROWSE_MS: '1500' } });
  const line = await new Promise(resolve => server.stdout.once('data', d => resolve(String(d))));
  base = /http:\/\/(127\.0\.0\.1:\d+)/.exec(line)[1];
  assert.match(line, /voice off/);
  secret = readFileSync(join(home, 'secret'), 'utf8').trim();
  auth.authorization = `Bearer ${secret}`;
});
after(() => { server?.kill(); rmSync(home, { recursive: true, force: true }); });

test('HTTP without the secret in a header is refused', async () => {
  assert.equal((await fetch(`http://${base}/file?thread=shown1&seq=2`)).status, 401);
  assert.equal((await fetch(`http://${base}/file?thread=shown1&seq=2&secret=${secret}`)).status, 401);
  assert.equal((await fetch(`http://${base}/file?thread=shown1&seq=2`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await fetch(`http://${base}/`)).status, 200);
  assert.match(await fetch(`http://${base}/index.html`).then(r => r.headers.get("content-type")), /html/);
  assert.notEqual((await fetch(`http://${base}/../server.mjs`)).status, 200);
});

test('a shown page and its neighbours, under the key only the secret makes; nothing above or hidden', async () => {
  const key = createHmac('sha256', secret).update('shown1/3').digest('hex').slice(0, 32);
  const at = path => fetch(`http://${base}/shown/shown1/3.${key}/${path}`);
  const page = await at('index.html');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.match(await page.text(), /^<style>\*\{scrollbar-width:none\}.*<\/style><link/); // no scrollbar in a shown page
  assert.equal(await at('look.css').then(r => r.text()), 'body { color: plum }');
  assert.equal(await at('js/run.js').then(r => r.text()), 'document.title = "ran"');
  for (const path of ['.env', '..%2Ffilm.mp4', '%2E%2E/film.mp4', 'nothing.css']) assert.notEqual((await at(path)).status, 200, path);
  assert.equal((await fetch(`http://${base}/shown/shown1/3.${'0'.repeat(32)}/look.css`)).status, 404);
  assert.equal((await fetch(`http://${base}/shown/shown1/2.${createHmac('sha256', secret).update('shown1/2').digest('hex').slice(0, 32)}/meta.json`)).status, 404);
});

test('HEAD names a shown file\'s size', async () => {
  const r = await fetch(`http://${base}/file?thread=shown1&seq=2`, { method: 'HEAD', headers: auth });
  assert.deepEqual([r.status, r.headers.get('content-length')], [200, '16']);
});

test('a shown file, whole and in a range; nothing that was not shown', async () => {
  const whole = await fetch(`http://${base}/file?thread=shown1&seq=2`, { headers: auth });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(await whole.text(), '0123456789abcdef');
  const part = await fetch(`http://${base}/file?thread=shown1&seq=2`, { headers: { ...auth, range: 'bytes=4-7' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 4-7/16');
  assert.equal(await part.text(), '4567');
  assert.equal((await fetch(`http://${base}/file?thread=shown1&seq=2`, { headers: { cookie: `blank=${secret}`, range: 'bytes=-3' } }).then(r => r.text())), 'def');
  assert.equal((await fetch(`http://${base}/file?thread=shown1&seq=1`, { headers: auth })).status, 404);
  assert.equal((await fetch(`http://${base}/file?thread=shown1&upload=../meta.json`, { headers: auth })).status, 404);
  // A shown file whose original path moved or disappeared still serves from its kept copy under its original name.
  const kept = await fetch(`http://${base}/file?thread=shown1&seq=5`, { headers: auth });
  assert.equal(kept.status, 200);
  assert.equal(await kept.text(), 'kept-bytes');
  assert.match(kept.headers.get('content-disposition'), /filename="moved\.png"/);
  // /thumb serves shown images (including kept copies) and refuses non-visual files or unauthenticated requests.
  assert.equal((await fetch(`http://${base}/thumb?thread=shown1&seq=5`)).status, 401);
  const thumb = await fetch(`http://${base}/thumb?thread=shown1&seq=5`, { headers: auth });
  assert.equal(thumb.status, 200);
  assert.equal(await thumb.text(), 'kept-bytes');
  assert.equal((await fetch(`http://${base}/thumb?thread=shown1&seq=4`, { headers: auth })).status, 404);
});

test('an upload lands in the thread\'s uploads and can be fetched back', async () => {
  const r = await fetch(`http://${base}/upload?thread=shown1&name=${encodeURIComponent('../My notes.txt')}`, { method: 'PUT', body: 'hello', headers: auth });
  const { path } = await r.json();
  assert.match(path, new RegExp(`^${join(home, 'threads', 'shown1', 'uploads')}/[0-9a-f]{8}-My_notes\\.txt$`));
  assert.equal(readFileSync(path, 'utf8'), 'hello');
  const back = await fetch(`http://${base}/file?thread=shown1&upload=${path.split('/').pop()}`, { headers: auth });
  assert.equal(await back.text(), 'hello');
  assert.equal(back.headers.get('content-disposition'), `inline; filename="My_notes.txt"; filename*=UTF-8''My_notes.txt`); // its own name, not the stored one
});

test('a shown file is saved under its own name: inline when shown, safely encoded', async () => {
  const film = await fetch(`http://${base}/file?thread=shown1&seq=2`, { method: 'HEAD', headers: auth });
  assert.equal(film.headers.get('content-disposition'), `inline; filename="film.mp4"; filename*=UTF-8''film.mp4`);
  const zip = await fetch(`http://${base}/file?thread=shown1&seq=4`, { headers: auth });
  assert.equal(zip.headers.get('content-disposition'), `attachment; filename="R_sum_ _final_.zip"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22.zip`);
  assert.equal(await zip.text(), 'zip');
});

test('voice without its model answers 501 and /voice reports unavailable', async () => {
  assert.equal((await fetch(`http://${base}/voice`)).status, 401);
  assert.deepEqual(await fetch(`http://${base}/voice`, { headers: auth }).then(r => r.json()), { available: false });
  assert.equal((await fetch(`http://${base}/transcribe`, { method: 'POST', body: 'x', headers: auth })).status, 501);
  assert.equal((await fetch(`http://${base}/pair`)).status, 401);
  const pair = await fetch(`http://${base}/pair`, { headers: auth }).then(r => r.json());
  assert.equal(typeof pair.tailscale, 'boolean');
  assert.equal(pair.origin, null); // spare test port is not served by Tailscale
});

test('Settings, MCP: blank\'s own with its tools, then each server in mcp.json by kind and target, never a secret', async () => {
  assert.equal((await fetch(`http://${base}/mcps`)).status, 401);
  const none = await fetch(`http://${base}/mcps`, { headers: auth }).then(r => r.json());
  assert.equal(none.blank.name, 'blank');
  assert.equal(none.blank.builtin, true);
  for (const t of ['show', 'ask', 'notify', 'browser', 'title', 'thread_list', 'thread_read', 'thread_message']) assert.ok(none.blank.tools.includes(t), t);
  assert.deepEqual([none.servers, none.exists, none.error], [[], false, null]);
  const file = join(home, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: {
    blank: { command: 'node', args: ['not-this-one'] },
    github: { url: 'https://api.githubcopilot.com/mcp/?token=sekrit-query', headers: { Authorization: 'Bearer sekrit-header' } },
    files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '--api-key', 'sekrit-flag', 'TOKEN=sekrit-pair', 'ghp_sekritsekritsekrit'], env: { SECRET: 'sekrit-env' }, disabled: true },
    odd: { note: 'neither a command nor an address' },
  } }));
  try {
    const got = await fetch(`http://${base}/mcps`, { headers: auth }).then(r => r.text());
    assert.doesNotMatch(got, /sekrit/);
    const d = JSON.parse(got);
    assert.equal(d.exists, true);
    assert.deepEqual(d.servers, [
      { name: 'github', kind: 'http', target: 'api.githubcopilot.com/mcp/', enabled: true },
      { name: 'files', kind: 'stdio', target: 'npx -y @modelcontextprotocol/server-filesystem --api-key … TOKEN=… …', enabled: false },
      { name: 'odd', kind: 'unknown', target: null, enabled: true },
    ]);
    writeFileSync(file, '{ not json');
    const broken = await fetch(`http://${base}/mcps`, { headers: auth }).then(r => r.json());
    assert.deepEqual([broken.servers, broken.error], [[], 'it is not valid JSON']);
  } finally { unlinkSync(file); }
});

function window(first) {
  const ws = new WebSocket(`ws://${base}/ws`);
  const got = [];
  ws.on('open', () => first && ws.send(JSON.stringify(first)));
  ws.on('message', d => got.push(JSON.parse(d)));
  return { ws, got, closed: new Promise(r => ws.on('close', code => r(code))) };
}

test('a window that does not say hello with the secret is closed', async () => {
  assert.equal(await window({ op: 'threads' }).closed, 4001);
  assert.equal(await window({ op: 'hello', secret: 'wrong' }).closed, 4001);
});

test('after hello, threads are the summaries with their open questions', async () => {
  const w = window({ op: 'hello', secret });
  await new Promise(r => w.ws.on('message', r));
  w.ws.send(JSON.stringify({ op: 'threads' }));
  for (let i = 0; i < 50 && !w.got.some(m => m.op === 'threads'); i++) await new Promise(r => setTimeout(r, 20));
  const [t, gone] = w.got.find(m => m.op === 'threads').threads;
  assert.deepEqual([gone.id, gone.busy, gone.interrupted, gone.doing], ['gone1', false, true, null]);
  assert.match(w.got.find(m => m.op === 'hello').version, /^[0-9a-f]{7,}$|^\d/);
  assert.deepEqual([t.id, t.title, t.asked[0].question, t.busy, t.doing, t.archived], ['shown1', 'a film', 'Which?', false, null, false]);
  // What the phone announces and the usage ring reads, and any field still to come, pass through.
  assert.deepEqual([t.notified, t.limits.windows[0].used, t.later], [{ seq: 3, title: 'Done', body: 'The film is ready', t: 3 }, 0.4, 'a field not yet named']);
  assert.deepEqual([gone.notified, gone.limits], [null, null]);
  // A summary that changes reaches every window by itself, every time (it is replaced, as the thread writes it).
  for (const title of ['renamed', 'renamed again']) {
    const seen = w.got.filter(m => m.op === 'threads').length, file = join(home, 'threads', 'shown1', 'meta.json');
    writeFileSync(`${file}.tmp`, JSON.stringify({ harness: 'claude', cwd: home, created: 1, title, asked: [] }));
    renameSync(`${file}.tmp`, file);
    for (let i = 0; i < 100 && w.got.filter(m => m.op === 'threads').length === seen; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(w.got.filter(m => m.op === 'threads').at(-1)?.threads.find(t => t.id === 'shown1').title, title);
  }
  // read goes through to the thread (started for it) and its answer comes back.
  w.ws.send(JSON.stringify({ op: 'read', thread: 'shown1', from: 2 }));
  for (let i = 0; i < 200 && !w.got.some(m => m.op === 'read'); i++) await new Promise(r => setTimeout(r, 20));
  const read = w.got.find(m => m.op === 'read');
  assert.deepEqual([read.thread, read.events.map(e => e.seq), read.last], ['shown1', [2, 3, 4, 5, 6], 6]);
  w.ws.close();
});

const browse = action => fetch(`http://${base}/browse`, { method: 'POST', headers: auth, body: JSON.stringify(action) }).then(async r => ({ status: r.status, ...await r.json() }));
const shellWindow = async (shell, answer, extra = {}) => {
  const ws = new WebSocket(`ws://${base}/ws`), got = [];
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ op: 'hello', secret, shell, ...extra }));
  ws.on('message', d => { const m = JSON.parse(d); if (m.op !== 'browse') return; got.push(m); if (answer) ws.send(JSON.stringify({ op: 'browsed', id: m.id, result: `${answer} did ${m.action}` })); });
  await new Promise(r => ws.once('message', r));
  return { ws, got, used: () => new Promise(r => { ws.send(JSON.stringify({ op: 'used' })); setTimeout(r, 50); }) };
};

test('the agent\'s browser: to the device named, else local PC desk, else remote desk (laptop), else phone; none open is said plainly; one that does not answer times out', async () => {
  assert.equal((await fetch(`http://${base}/browse`, { method: 'POST', body: '{"action":"look"}' })).status, 401);
  const tab = await shellWindow(false, 'tab');
  const none = await browse({ action: 'look' });
  assert.equal(none.status, 503);
  assert.match(none.error, /No blank window with a browser is open/);
  const desk = await shellWindow('desk', 'desk', { local: true }), phone = await shellWindow('phone', 'phone', { local: false });
  assert.equal((await browse({ action: 'look' })).result, 'desk did look', 'defaults to PC desk even when phone opened later');
  await phone.used();
  assert.deepEqual(await browse({ action: 'open', url: 'example.com' }), { status: 200, result: 'desk did open' }, 'picking up phone does not pull browser off PC');
  assert.equal(desk.got.at(-1).url, 'example.com');
  assert.equal(desk.got.at(-1).window, undefined);
  assert.equal((await browse({ action: 'look', window: 'phone' })).result, 'phone did look', 'named: phone');
  const phone2 = await shellWindow('phone', 'phone2', { local: false });
  assert.equal((await browse({ action: 'look', window: 'phone' })).result, 'phone did look', 'named: phone used last wins over newer unused phone2');
  const laptop = await shellWindow('desk', 'laptop', { local: false });
  assert.equal((await browse({ action: 'look' })).result, 'desk did look', 'local PC wins over newer remote laptop');
  await laptop.used();
  assert.equal((await browse({ action: 'look' })).result, 'desk did look', 'typing on laptop does not pull default browser off local PC');
  assert.equal((await browse({ action: 'look', window: 'laptop' })).result, 'laptop did look', 'named laptop hits remote desk');
  const desk2 = await shellWindow('desk', 'desk2', { local: true, focused: true });
  assert.equal((await browse({ action: 'look' })).result, 'desk2 did look', 'two local PC desks: focused/used one wins');
  await desk.used();
  assert.equal((await browse({ action: 'look', window: 'desk' })).result, 'desk did look', 'two local PC desks: used last wins');
  assert.equal((await browse({ action: 'look', window: 'tablet' })).status, 400);
  desk.ws.close();
  desk2.ws.close();
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await browse({ action: 'look' })).result, 'laptop did look', 'no local PC desk open: falls back to laptop');
  laptop.ws.close();
  await new Promise(r => setTimeout(r, 50));
  const gone = await browse({ action: 'look', window: 'desk' });
  assert.equal(gone.status, 503);
  assert.match(gone.error, /No desk window/);
  const noLaptop = await browse({ action: 'look', window: 'laptop' });
  assert.equal(noLaptop.status, 503);
  assert.match(noLaptop.error, /No laptop window/);
  assert.equal((await browse({ action: 'look' })).result, 'phone did look', 'no desk open: falls back to phone (used last)');
  phone.ws.close();
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await browse({ action: 'look' })).result, 'phone2 did look', 'the one used last closed: the newest');
  assert.equal(tab.got.length, 0, 'a plain tab is never asked');
  phone2.ws.close();
  // A window that never answers: 504 after the wait (1.5 s here, 45 s in use); its socket closing ends one at once.
  const mute = await shellWindow('desk', null);
  const slow = await browse({ action: 'look' });
  assert.equal(slow.status, 504);
  assert.match(slow.error, /did not answer/);
  const closing = browse({ action: 'look' });
  await new Promise(r => setTimeout(r, 100));
  mute.ws.close();
  assert.equal((await closing).status, 502);
  tab.ws.close();
  await new Promise(r => setTimeout(r, 50));
});

test('the agent\'s browser, upload: files under the home folder go to the window inline; anything else is refused', async () => {
  const w = await shellWindow('phone', 'phone');
  mkdirSync(join(home, 'pics'), { recursive: true });
  writeFileSync(join(home, 'pics', 'a.png'), Buffer.from([137, 80, 78, 71, 0, 255]));
  writeFileSync(join(home, 'pics', 'b.txt'), 'bee');
  assert.equal((await browse({ action: 'upload', ref: 3, path: join(home, 'pics', 'a.png') })).result, 'phone did upload');
  assert.deepEqual(w.got.at(-1).files, [{ name: 'a.png', type: 'image/png', data: Buffer.from([137, 80, 78, 71, 0, 255]).toString('base64') }]);
  assert.equal(w.got.at(-1).ref, 3);
  await browse({ action: 'upload', paths: [join(home, 'pics', 'a.png'), join(home, 'pics', 'b.txt')] });
  assert.deepEqual(w.got.at(-1).files.map(f => [f.name, Buffer.from(f.data, 'base64').toString('latin1')]), [['a.png', '\x89PNG\x00\xff'], ['b.txt', 'bee']]);
  const sent = w.got.length;
  for (const [action, why] of [[{ action: 'upload' }, /needs path/], [{ action: 'upload', path: '/etc/hosts' }, /not under the home folder/],
    [{ action: 'upload', path: join(home, 'pics', '..', '..', 'x') }, /No file|not under/], [{ action: 'upload', path: join(home, 'pics') }, /not a file/],
    [{ action: 'upload', path: join(home, 'nothing.png') }, /No file/]]) {
    const r = await browse(action);
    assert.equal(r.status, 400, JSON.stringify(action));
    assert.match(r.error, why);
  }
  assert.equal(w.got.length, sent, 'nothing refused reaches the window');
  w.ws.close();
});

test('the phone app\'s update: 404 until published, then its version and the APK, behind the secret', async () => {
  assert.equal((await fetch(`http://${base}/app/android.json`, { headers: auth })).status, 404);
  mkdirSync(join(home, 'app'), { recursive: true });
  writeFileSync(join(home, 'app', 'android.apk'), 'not really an apk');
  writeFileSync(join(home, 'app', 'android.json'), JSON.stringify({ versionCode: 7, versionName: '2.0.7', size: 17 }));
  assert.equal((await fetch(`http://${base}/app/android.json`)).status, 401);
  assert.deepEqual(await fetch(`http://${base}/app/android.json`, { headers: auth }).then(r => r.json()), { versionCode: 7, versionName: '2.0.7', size: 17 });
  assert.equal(await fetch(`http://${base}/app/android.apk`, { headers: auth }).then(r => r.text()), 'not really an apk');
});

test('blank\'s own MCP (outside.mjs): only with the secret in the header; threads, read, prompt with its reply, search', async () => {
  const mcp = (msg, headers = auth) => fetch(`http://${base}/mcp`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', ...msg }) });
  const tool = async (name, args) => (await mcp({ id: 9, method: 'tools/call', params: { name, arguments: args } }).then(r => r.json())).result;
  assert.equal((await mcp({ id: 1, method: 'tools/list' }, {})).status, 401);
  assert.equal((await mcp({ id: 1, method: 'tools/list' }, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await mcp({ id: 1, method: 'tools/list' }, { cookie: `blank=${secret}` })).status, 401, 'the page\'s cookie is not enough');
  assert.equal((await fetch(`http://${base}/mcp`, { headers: auth })).status, 405);
  const init = await mcp({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }).then(r => r.json());
  assert.match(init.result.instructions, /blank/);
  assert.equal((await mcp({ method: 'notifications/initialized' })).status, 202);
  const { tools } = (await mcp({ id: 2, method: 'tools/list' }).then(r => r.json())).result;
  assert.deepEqual(tools.map(t => t.name), ['threads', 'read', 'prompt', 'answer', 'search']);
  const list = JSON.parse((await tool('threads', {})).content[0].text);
  assert.ok(list.threads.some(t => t.id === 'shown1') && Array.isArray(list.harnesses));
  assert.match((await tool('read', { thread: 'shown1' })).content[0].text, /#1 person: show me\n#2 shown: .*film\.mp4/);
  assert.equal((await tool('read', { thread: '../x' })).isError, true);
  assert.match((await tool('prompt', { thread: 'shown1', text: 'hello from outside' })).content[0].text, /^thread shown1\n\nheard: hello from outside$/);
  assert.match((await tool('read', { thread: 'shown1', after: 5 })).content[0].text, /an agent: hello from outside[\s\S]*agent: heard: hello from outside/);
  assert.equal((await tool('prompt', { text: 'hi', harness: 'nonesuch' })).isError, true);
  // A new thread on a harness found here (the stand-in answers for any): its log does not exist until it is ready.
  if (list.harnesses.length) assert.match((await tool('prompt', { text: 'reply ok', cwd: home })).content[0].text, /^thread [0-9a-f]{8}\n\nheard: reply ok$/);
  assert.match((await tool('search', { words: 'hello outside' })).content[0].text, /threads\/shown1  agent:/);
});

test('Settings, Harnesses: sign-in needs the secret, and a harness it knows', async () => {
  assert.equal((await fetch(`http://${base}/harnesses`)).status, 401);
  assert.equal((await fetch(`http://${base}/signin`, { method: 'POST', body: '{"harness":"claude","op":"start"}' })).status, 401);
  const r = await fetch(`http://${base}/signin`, { method: 'POST', headers: auth, body: '{"harness":"nonesuch","op":"start"}' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /not installed/);
  // The first screen asks this: Claude Code and Codex (plus Antigravity and Pi only when installed), each installed or not, and each installed one signed in, not, or not known.
  const list = await fetch(`http://${base}/harnesses`, { headers: auth }).then(r => r.json());
  assert.deepEqual(list.filter(x => !['antigravity', 'pi'].includes(x.id)).map(x => x.id), ['claude', 'codex']);
  for (const opt of ['antigravity', 'pi']) {
    const entry = list.find(x => x.id === opt);
    if (entry) assert.equal(entry.installed, true, `${opt} is only shown when installed`);
  }
  assert.ok(list.every(x => x.installed === false ? x.install : [true, false, null].includes(x.signedIn)), JSON.stringify(list));
  assert.match(await fetch(`http://${base}/`).then(r => r.text()), /id="welcome"/);
});

test('apps: the person\'s own list and icons from the data folder; a program starts only by its name', async () => {
  assert.deepEqual(await fetch(`http://${base}/apps`, { headers: auth }).then(r => r.json()), []);
  mkdirSync(join(home, 'apps'), { recursive: true });
  writeFileSync(join(home, 'apps', 'mail.png'), 'png');
  writeFileSync(join(home, 'apps.json'), JSON.stringify([{ name: 'Mail', url: 'https://mail.example/', icon: 'mail.png' }, { name: 'Clock', command: [process.execPath, '-e', ''] }]));
  assert.deepEqual(await fetch(`http://${base}/apps`, { headers: auth }).then(r => r.json()),
    [{ name: 'Mail', url: 'https://mail.example/', icon: 'mail.png', program: false }, { name: 'Clock', program: true }]);
  // A card may ask for a place on the home screen; only a card can.
  writeFileSync(join(home, 'apps.json'), JSON.stringify([{ name: 'Post', card: '/post/card', widget: true }, { name: 'Site', url: 'https://site.example/', widget: true }, { name: 'Clock', command: [process.execPath, '-e', ''] }]));
  assert.deepEqual((await fetch(`http://${base}/apps`, { headers: auth }).then(r => r.json())).map(a => [a.name, a.widget]), [['Post', true], ['Site', undefined], ['Clock', undefined]]);
  assert.equal(await fetch(`http://${base}/apps/mail.png`, { headers: auth }).then(r => r.text()), 'png');
  assert.equal((await fetch(`http://${base}/apps/mail.png`)).status, 401);
  const launch = app => fetch(`http://${base}/launch`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ app }) });
  assert.equal((await launch('Clock')).status, 200);
  assert.equal((await launch('Mail')).status, 400);
  assert.equal((await launch('rm')).status, 400);
});

test('Settings, Instructions: requires the secret and returns standing instruction files', async () => {
  assert.equal((await fetch(`http://${base}/instructions`)).status, 401);
  writeFileSync(join(home, 'prompt.md'), 'Always be brief.');
  const { files } = await fetch(`http://${base}/instructions`, { headers: auth }).then(r => r.json());
  assert.ok(Array.isArray(files) && files.some(f => f.text === 'Always be brief.'));
});

test('their own name and icon: neutral until chosen, the name behind the secret, set from the page or the data folder', async () => {
  const at = (path, init = {}) => fetch(`http://${base}${path}`, { ...init, headers: { ...auth, ...init.headers } });
  const blank = await fetch(`http://${base}/icon`);
  assert.equal(blank.status, 200);
  assert.match(blank.headers.get('content-type'), /svg/);
  assert.match(await blank.text(), /blank tile/);
  assert.equal((await fetch(`http://${base}/manifest.webmanifest`)).status, 401);
  assert.equal((await at('/manifest.webmanifest').then(r => r.json())).name, 'blank');
  assert.equal((await fetch(`http://${base}/identity`, { method: 'POST', body: '{"name":"x"}' })).status, 401);
  assert.deepEqual(await at('/identity', { method: 'POST', body: JSON.stringify({ name: '  Fern\n  Desk ' }) }).then(r => r.json()), { name: 'Fern Desk', icon: 0 });
  assert.equal(readFileSync(join(home, 'name'), 'utf8').trim(), 'Fern Desk');
  assert.equal((await at('/manifest.webmanifest').then(r => r.json())).short_name, 'Fern Desk');
  assert.equal((await at('/icon', { method: 'PUT', headers: { 'content-type': 'text/html' }, body: '<p>' })).status, 415);
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const set = await at('/icon', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png }).then(r => r.json());
  assert.ok(set.icon > 0);
  const mine = await fetch(`http://${base}/icon`);
  assert.match(mine.headers.get('content-type'), /png/);
  assert.deepEqual(Buffer.from(await mine.arrayBuffer()), png);
  assert.deepEqual(await at('/icon', { method: 'DELETE' }).then(r => r.json()), { name: 'Fern Desk', icon: 0 });
  writeFileSync(join(home, 'name'), 'Workshop\n'); // an agent writes the file
  assert.equal((await at('/manifest.webmanifest').then(r => r.json())).name, 'Workshop');
  assert.equal((await at('/identity', { method: 'POST', body: '{"name":""}' }).then(r => r.json())).name, 'blank');
});

test('their theme: theme.css from the data folder, empty until made', async () => {
  assert.equal(await fetch(`http://${base}/theme.css`).then(r => r.text()), '');
  writeFileSync(join(home, 'theme.css'), ':root { --accent: #2B6CB0; }');
  const r = await fetch(`http://${base}/theme.css`);
  assert.match(r.headers.get('content-type'), /css/);
  assert.match(await r.text(), /--accent: #2B6CB0/);
});

test('their own page: a file in the data folder\'s page/ is served instead of the core\'s, one only they have too; nothing above it', async () => {
  const core = readFileSync(join(code, 'page', 'style.css'), 'utf8');
  assert.equal(await fetch(`http://${base}/style.css`).then(r => r.text()), core);
  mkdirSync(join(home, 'page', 'mine'), { recursive: true });
  writeFileSync(join(home, 'page', 'style.css'), 'body { color: teal }');
  writeFileSync(join(home, 'page', 'mine', 'extra.js'), 'export const mine = 1');
  writeFileSync(join(home, 'page', 'index.html'), '<title>theirs</title>');
  const r = await fetch(`http://${base}/style.css`);
  assert.equal(await r.text(), 'body { color: teal }');
  assert.match(r.headers.get('content-type'), /css/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal(await fetch(`http://${base}/mine/extra.js`).then(r => r.text()), 'export const mine = 1');
  assert.equal(await fetch(`http://${base}/`).then(r => r.text()), '<title>theirs</title>');
  assert.equal(await fetch(`http://${base}/app.js`).then(r => r.text()), readFileSync(join(code, 'page', 'app.js'), 'utf8')); // the rest is still the core's
  renameSync(join(home, 'page', 'index.html'), join(home, 'page', 'was.html'));
  // Out of page/: the secret sits one folder up. A raw request, since fetch would tidy the dots away.
  const raw = path => new Promise(done => request({ host: '127.0.0.1', port: base.split(':')[1], path }, res => { let all = ''; res.on('data', d => all += d).on('end', () => done({ status: res.statusCode, text: all })); }).end());
  assert.equal((await raw('/style.css')).text, 'body { color: teal }');
  for (const path of ['/../secret', '/mine/../../secret', '/%2e%2e/secret', '/..%2fsecret', '/mine/..%2f..%2fsecret', '/mine%5c..%5c..%5csecret']) {
    const got = await raw(path);
    assert.ok(got.status !== 200 && !got.text.includes(secret), `${path} answered ${got.status}`);
  }
});

test('an update that changed a core page file they have their own version of: listed for the dashboard, and told to every thread\'s agent', async () => {
  const notices = () => fetch(`http://${base}/notices`, { headers: auth }).then(r => r.json());
  assert.deepEqual(await notices(), []);
  writeFileSync(join(home, 'page-updates'), 'aaa111 bbb222 page/style.css\nbbb222 ccc333 page/style.css\naaa111 bbb222 page/gone.js\nnot a line\n');
  assert.deepEqual((await notices()).map(n => /your own version of (.*?)\. Yours/.exec(n)[1]), ['page/style.css']); // gone.js is no longer theirs: nothing to merge
  const prompt = execFileSync(process.execPath, ['-e', 'import("./harness/instructions.mjs").then(m => console.log(m.openingPrompt()))'], { cwd: code, env: { ...process.env, BLANK_HOME: home }, encoding: 'utf8' });
  assert.ok(prompt.includes(`diff aaa111 ccc333 -- page/style.css`), prompt);
  assert.ok(prompt.includes(join(home, 'page', 'style.css')) && prompt.includes(`${join(home, 'page')}/<path>`));
  assert.doesNotMatch(prompt, /gone\.js/);
  unlinkSync(join(home, 'page-updates'));
  assert.deepEqual(await notices(), []);
});

test('state.md is injected into openingPrompt only when State mode is enabled', () => {
  const read = () => execFileSync(process.execPath, ['-e', 'import("./harness/instructions.mjs").then(m => console.log(m.openingPrompt()))'], { cwd: code, env: { ...process.env, BLANK_HOME: home }, encoding: 'utf8' });
  const modeFile = join(home, 'state-mode');
  try { unlinkSync(modeFile); } catch {}
  assert.doesNotMatch(read(), /context_release/);
  writeFileSync(modeFile, '1\n');
  try {
    assert.match(read(), /context_release/);
  } finally {
    try { unlinkSync(modeFile); } catch {}
  }
});

test('slim windows omit archived threads (keeping freshest per-harness limits) and filter hidden events on read', async () => {
  mkdirSync(join(home, 'threads', 'arch1'), { recursive: true });
  writeFileSync(join(home, 'threads', 'arch1', 'meta.json'), JSON.stringify({
    harness: 'codex', cwd: home, created: 1, archived: true,
    limits: { t: 9999, windows: [{ name: '5 hours', used: 0.25, resets: 9999999999999 }] },
  }));
  writeFileSync(join(home, 'threads', 'arch1', 'log.jsonl'), [
    { seq: 1, t: 1, type: 'prompt', blocks: [{ type: 'text', text: 'hi' }] },
    { seq: 2, t: 2, type: 'thinking', text: 'hidden thought' },
    { seq: 3, t: 3, type: 'tool.started', id: 't1', name: 'Bash', title: 'ls' },
    { seq: 4, t: 4, type: 'message', role: 'assistant', text: 'subagent msg', parent: 'sub1' },
    { seq: 5, t: 5, type: 'message', role: 'assistant', text: 'visible reply' },
    { seq: 6, t: 6, type: 'usage', context: { used: 100, size: 1000 } },
    { seq: 7, t: 7, type: 'turn.ended', reason: 'done' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  const w = window({ op: 'hello', secret, deltas: true });
  for (let i = 0; i < 50 && !w.got.some(m => m.op === 'hello'); i++) await new Promise(r => setTimeout(r, 20));
  w.ws.send(JSON.stringify({ op: 'threads' }));
  for (let i = 0; i < 50 && !w.got.some(m => m.op === 'threads'); i++) await new Promise(r => setTimeout(r, 20));
  const msg = w.got.find(m => m.op === 'threads');
  assert.ok(!msg.threads.some(t => t.id === 'arch1'), 'archived threads omitted from slim dashboard payload');
  assert.equal(msg.limits.codex.windows[0].used, 0.25, 'archived thread limits preserved for usage rings');
  w.ws.send(JSON.stringify({ op: 'read', thread: 'arch1' }));
  for (let i = 0; i < 50 && !w.got.some(m => m.op === 'read'); i++) await new Promise(r => setTimeout(r, 20));
  const read = w.got.find(m => m.op === 'read');
  assert.deepEqual(read.events.map(e => e.seq), [1, 5, 7], 'only visible events sent to slim windows');
  w.ws.close();
});

test('POST /notify: behind the secret, broadcasts direct app alerts to connected and reconnecting windows without touching any thread', async () => {
  const waitFor = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 20)); } throw new Error('timed out'); };
  assert.equal((await fetch(`http://${base}/notify`, { method: 'POST', body: '{"title":"Hi"}' })).status, 401);
  assert.equal((await fetch(`http://${base}/notify`, { method: 'POST', headers: auth, body: '{}' })).status, 400);
  const w1 = window({ op: 'hello', secret });
  await waitFor(() => w1.got.some(m => m.op === 'hello'));
  const r = await fetch(`http://${base}/notify`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'New lead', body: 'BLK-123456', app: 'Leads', tag: 'leads:1' }),
  });
  assert.equal(r.status, 200);
  const res = await r.json();
  assert.equal(res.ok, true);
  const live = await waitFor(() => w1.got.find(m => m.op === 'notify' && m.id === res.id));
  assert.deepEqual([live.title, live.body, live.app, live.tag], ['New lead', 'BLK-123456', 'Leads', 'leads:1']);
  w1.ws.close();
  // A phone reconnecting right after still gets the recent alert.
  const w2 = window({ op: 'hello', secret });
  const replayed = await waitFor(() => w2.got.find(m => m.op === 'notify' && m.id === res.id));
  assert.equal(replayed.app, 'Leads');
  w2.ws.close();
});

test('cross-thread kernel tools (thread_list, thread_read, thread_message): behind the secret, masked, and rate-limited', async () => {
  assert.equal((await fetch(`http://${base}/threads/list`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await fetch(`http://${base}/threads/message`, { method: 'POST', body: '{}' })).status, 401);

  // Two live threads: sender calls tools/mcp.mjs against peer1 and shown1.
  const port = base.split(':')[1];
  const makeThread = (id, title) => {
    mkdirSync(join(home, 'threads', id), { recursive: true });
    writeFileSync(join(home, 'threads', id, 'meta.json'), JSON.stringify({ harness: 'claude', cwd: home, mode: 'auto', created: Date.now(), title }));
  };
  makeThread('sender1', 'Coordinate work');
  makeThread('peer1', 'API key sk-ant-api03-1234567890abcdef1234567890');
  // Boot sender1's process so thread_read (which runs in thread.mjs) can answer over its socket.
  const outside = (name, args) => fetch(`http://${base}/mcp`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }).then(r => r.json());
  assert.match((await outside('prompt', { thread: 'sender1', text: 'wake up' })).result.content[0].text, /heard: wake up/);

  const mcp = spawn(process.execPath, [join(code, 'tools/mcp.mjs'), 'sender1'], {
    env: { ...process.env, HOME: home, BLANK_HOME: home, BLANK_PORT: port },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = new Map();
  createInterface({ input: mcp.stdout }).on('line', line => { const m = JSON.parse(line); replies.set(m.id, m); });
  let seq = 0;
  const call = (name, args = {}) => new Promise(done => {
    const id = ++seq;
    const poll = setInterval(() => { if (replies.has(id)) { clearInterval(poll); done(replies.get(id)); } }, 10);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });

  try {
    // thread_list: excludes self and archived by default, masks secrets; all: true includes archived.
    const listed = JSON.parse((await call('thread_list')).result.content[0].text);
    assert.ok(!listed.some(t => t.id === 'sender1'), 'excludes self');
    assert.ok(!listed.some(t => t.id === 'arch1'), 'excludes archived by default');
    const peer = listed.find(t => t.id === 'peer1');
    assert.ok(peer && !peer.title.includes('sk-ant-api03'), 'masks secrets in list');
    const listedAll = JSON.parse((await call('thread_list', { all: true })).result.content[0].text);
    assert.ok(listedAll.some(t => t.id === 'arch1'), 'all: true includes archived');

    // thread_read: reads another thread, respects `after`, errors on unknown thread.
    const read = (await call('thread_read', { thread: 'shown1' })).result.content[0].text;
    assert.match(read, /#1 person: show me/);
    assert.match(read, /#6 \(turn ended: done\)/);
    const readAfter = (await call('thread_read', { thread: 'shown1', after: 5 })).result.content[0].text;
    assert.doesNotMatch(readAfter, /#1 /);
    assert.match(readAfter, /#6 /);
    assert.equal((await call('thread_read', { thread: 'nope99' })).result.isError, true);

    // thread_message: validation errors.
    assert.equal((await call('thread_message', { thread: 'sender1', text: 'hi' })).result.isError, true);
    assert.equal((await call('thread_message', { thread: 'nope99', text: 'hi' })).result.isError, true);
    assert.equal((await call('thread_message', { thread: 'peer1', text: '   ' })).result.isError, true);

    // thread_message: delivers message to peer1 and returns its reply.
    const sent = await call('thread_message', { thread: 'peer1', text: 'check port 5070' });
    assert.ok(!sent.result.isError);
    assert.match(sent.result.content[0].text, /thread peer1/);
    assert.match(sent.result.content[0].text, /Message from thread sender1 \("Coordinate work"\)/);
    assert.match(sent.result.content[0].text, /check port 5070/);

    // thread_message: omitting `thread` starts a new child thread (with parent, model, title) and returns its id + reply.
    const badHarness = await call('thread_message', { harness: 'not-a-harness', text: 'hi' });
    assert.equal(badHarness.result.isError, true);
    const spawned = await call('thread_message', { harness: 'claude', model: 'claude-sonnet-4-6', title: 'Child task', text: 'render preview' });
    assert.ok(!spawned.result.isError, 'child thread spawn should succeed');
    const childId = spawned.result.content[0].text.match(/^thread ([a-f0-9]+)/)?.[1];
    assert.ok(childId, 'returns new child thread id');
    assert.match(spawned.result.content[0].text, /Message from parent thread sender1 \("Coordinate work"\)/);
    assert.match(spawned.result.content[0].text, /render preview/);
    const childMeta = JSON.parse(readFileSync(join(home, 'threads', childId, 'meta.json'), 'utf8'));
    assert.equal(childMeta.parent, 'sender1');
    const log = id => readFileSync(join(home,'threads',id,'log.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    for (const to of ['peer1', childId]) {
      const prompt = log(to).find(e => e.type === 'prompt');
      assert.equal(prompt.sender, 'sender1');
      assert.equal(!!prompt.fromParent, to === childId);
      assert.ok(log('sender1').some(e => e.type === 'sent' && e.to === to && e.promptSeq === prompt.seq));
    }
    assert.equal(childMeta.model, 'claude-sonnet-4-6');
    assert.equal(childMeta.title, 'Child task');
    const listedWithChild = JSON.parse((await call('thread_list')).result.content[0].text);
    const childEntry = listedWithChild.find(t => t.id === childId);
    assert.equal(childEntry?.parent, 'sender1');
    assert.equal(childEntry?.model, 'claude-sonnet-4-6');

    // Rate limit: 8 messages allowed in 10 minutes (2 already sent above + 6 more), 9th refused.
    for (let i = 0; i < 6; i++) {
      const r = await call('thread_message', { thread: 'peer1', text: `ping ${i}` });
      assert.ok(!r.result.isError, `message ${i + 3} should succeed`);
    }
    const ninth = await call('thread_message', { thread: 'peer1', text: 'too many' });
    assert.equal(ninth.result.isError, true);
    assert.match(ninth.result.content[0].text, /8 messages/);
  } finally { mcp.kill(); }
});

test('GET /limits: behind the secret, universal across harnesses, and 404 on unknown harness', async () => {
  assert.equal((await fetch(`http://${base}/limits`)).status, 401);
  const bad = await fetch(`http://${base}/limits?harness=nope`, { headers: auth });
  assert.equal(bad.status, 404);
  const all = await fetch(`http://${base}/limits`, { headers: auth });
  assert.equal(all.status, 200);
  const body = await all.json();
  assert.equal(typeof body, 'object');
});

test('State mode (experimental): default off, live toggle via POST /state-mode broadcasts to windows and swaps harnesses cleanly', async () => {
  assert.equal((await fetch(`http://${base}/state-mode`)).status, 401);
  assert.deepEqual(await fetch(`http://${base}/state-mode`, { headers: auth }).then(r => r.json()), { enabled: false });
  const w = window({ op: 'hello', secret, deltas: true });
  try {
    for (let i = 0; i < 50 && !w.got.some(m => m.op === 'hello'); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(w.got.find(m => m.op === 'hello').stateMode, false);

    // Toggle ON: switches /harnesses to [pi, claude (worker)], ensures thread 'one', broadcasts op:'stateMode' live.
    const on = await fetch(`http://${base}/state-mode`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) }).then(r => r.json());
    assert.equal(on.enabled, true);
    assert.deepEqual(on.harnesses.map(h => h.id), ['pi', 'claude']);
    assert.equal(on.harnesses.find(h => h.id === 'claude').role, 'worker');
    assert.equal(JSON.parse(readFileSync(join(home, 'threads', 'one', 'meta.json'), 'utf8')).harness, 'pi');
    for (let i = 0; i < 50 && !w.got.some(m => m.op === 'stateMode' && m.enabled === true); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(w.got.some(m => m.op === 'stateMode' && m.enabled === true));

    // Toggle OFF: restores classic harnesses and broadcasts live without losing any threads.
    const off = await fetch(`http://${base}/state-mode`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) }).then(r => r.json());
    assert.equal(off.enabled, false);
    assert.ok(off.harnesses.some(h => h.id === 'claude') && off.harnesses.some(h => h.id === 'codex'));
    assert.ok(!off.harnesses.some(h => h.id === 'pi'));
    for (let i = 0; i < 50 && !w.got.some(m => m.op === 'stateMode' && m.enabled === false); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(w.got.some(m => m.op === 'stateMode' && m.enabled === false));
  } finally { w.ws.close(); }
});
