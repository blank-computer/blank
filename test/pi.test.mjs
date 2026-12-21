// Offline unit tests for the Pi sign-ins, offline eval transport, MCP formatting, and session importer.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = process.env.BLANK_HOME = mkdtempSync(join(tmpdir(), 'blank-pi-'));
after(() => rmSync(root, { force: true, recursive: true }));
const { parsePi } = await import('../import.mjs');
const { toHarnessMcps } = await import('../mcp-hub.mjs');
const { account, parseModels, signIn, signedIn, detect, signOut } = await import('../harness/pi.mjs');
const { rpcServer } = await import('../tools/pi-rpc.mjs');

test('pi: signedIn, MCP formatting, and Pi session import', async () => {
  assert.deepEqual(signedIn('Warning: No models available. Use /login to log into a provider.'), { signedIn: false, plan: null });
  assert.deepEqual(parseModels('provider   model\nanthropic  claude-sonnet-4-5\nopenai     gpt-5\n'), [
    ['anthropic/claude-sonnet-4-5', 'anthropic/claude-sonnet-4-5'],
    ['openai/gpt-5', 'openai/gpt-5'],
  ]);
  assert.deepEqual(await account({ run: async () => 'provider   model\nanthropic  claude-sonnet-4-5\n' }), { signedIn: true, plan: 'anthropic' });
  const { EventEmitter } = await import('node:events');
  const fakeChild = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { write() {} }, kill() {} });
  const flowP = signIn({ provider: 'openai-codex', start: () => fakeChild });
  fakeChild.stdout.emit('data', 'Open https://auth.openai.com/codex/device and enter code: ABCD-1234\nWaiting...\n');
  const flow = await flowP;
  assert.equal(flow.url, 'https://auth.openai.com/codex/device');
  assert.equal(flow.code, 'ABCD-1234');
  fakeChild.emit('exit', 0);
  await flow.done;


  const mcps = toHarnessMcps('pi', { command: 'node', args: ['mcp.mjs'] }, { docs: { url: 'https://example.com/mcp' } }, { hubUrl: 'http://127.0.0.1:5070/mcp-hub', secret: 'sec' });
  assert.equal(mcps.blank.exposure, 'direct');
  assert.deepEqual(Object.keys(mcps), ['blank']);
  assert.doesNotMatch(JSON.stringify(mcps), /Bearer|sec|mcp-hub/);

  const raw = [
    JSON.stringify({ type: 'session', version: 3, id: 'abc-123', cwd: '/proj', timestamp: '2026-12-19T00:00:00Z' }),
    JSON.stringify({ type: 'message', timestamp: '2026-12-19T00:00:01Z', message: { role: 'user', content: 'Hello Pi', timestamp: 1797600001000 } }),
    JSON.stringify({ type: 'message', timestamp: '2026-12-19T00:00:02Z', message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'Hello back' }], timestamp: 1797600002000 } }),
  ].join('\n');
  const parsed = parsePi(raw, 'fallback');
  assert.equal(parsed.harness, 'pi');
  assert.equal(parsed.session, 'abc-123');
  assert.equal(parsed.events.some(e => e.type === 'prompt' && e.blocks?.[0]?.text === 'Hello Pi'), true);
  assert.equal(parsed.events.some(e => e.type === 'message' && e.text === 'Hello back'), true);
});
test('pi: CLI, sign-in and LF-only RPC isolate the agent directory, drain stderr and serialize large writes', async t => {
  const agentDir = join(root, "pi's agent");
  writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(join(root, 'pi'), `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(process.env.BLANK_HOME + '/calls', JSON.stringify([args,process.env.PI_CODING_AGENT_DIR,process.env.BLANK_HUB_SECRET])+'\\n');
if (args.includes('--version')) console.log('1.10.0');
if (args.includes('--list-models')) console.log('openai-codex test');
if (args.includes('login')) console.log('Open https://example.com and enter code: TEST-1234');
if (args.includes('rpc')) {
  process.stderr.write('x'.repeat(1000000));
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,n}=JSON.parse(line);
    console.log(JSON.stringify({id,type:'response',success:true,data:n+'\\u2028ok'}));
  });
}`, { mode: 0o755 });
  const env = process.env;
  process.env = { ...env, PATH: root + ':' + env.PATH, PI_CODING_AGENT_DIR: 'wrong', BLANK_HUB_SECRET: 'private' };
  t.after(() => { process.env = env; });
  assert.ok((await detect({ agentDir })).installed);
  assert.ok((await account({ agentDir })).signedIn);
  await signOut({ agentDir });
  await (await signIn({ agentDir, provider: 'google-ai-ultra' })).done;
  const child = rpcServer({ cwd: root, agentDir });
  t.after(child.close);
  assert.deepEqual(await Promise.all([1, 2, 3].map(n => child.request('echo', { n, text: 'x'.repeat(500000) }))),
    [1, 2, 3].map(n => n + '\u2028ok'));
  const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 6);
  for (const [args, dir, secret] of calls) {
    assert.equal(args[args.indexOf('--agent-dir') + 1], agentDir);
    assert.equal(dir, agentDir);
    assert.equal(secret, null);
  }
});

test('pi: real thread never replays on sign-in, runs a limit timer or invokes Bench reset hooks', async t => {
  const { spawn } = await import('node:child_process');
  const { connect } = await import('node:net');
  const { createInterface } = await import('node:readline');
  const { alive, sockPath, threadDir, writeMeta } = await import('../home.mjs');
  const id = 'retry';
  mkdirSync(threadDir(id));
  writeMeta(id, { harness: 'pi', cwd: root, created: Date.now() });
  const bench = join(root, 'plugins', 'bench');
  mkdirSync(bench, { recursive: true });
  writeFileSync(join(bench, 'plugin.mjs'), `import { writeFileSync } from 'node:fs';
    export default { prompt: () => 'bench', event: () => writeFileSync(process.env.BLANK_HOME + '/reset', 'called') };`);
  const adapter = join(root, 'fake.mjs');
  writeFileSync(adapter, `import { appendFileSync } from 'node:fs';
    export function open({ emit, thread, freshAt }) {
      return { busy: () => false, close() {}, prompt(blocks) {
        const text = blocks.map(b => b.text).join(' ');
        appendFileSync(process.env.BLANK_HOME + '/trace', JSON.stringify({ thread, text, freshAt }) + '\\n');
        queueMicrotask(() => {
          if (text === 'limit') emit({ type: 'usage', limit: true, resets: Date.now() });
          emit({ type: 'turn.ended', reason: text === 'limit' ? 'limit' : 'error', error: 'Invalid API key' });
        });
      } };
    }`);
  const child = spawn(process.execPath, [new URL('../thread.mjs', import.meta.url).pathname, id],
    { env: { ...process.env, BLANK_ADAPTER: adapter, BLANK_LIMIT_MARGIN_MS: '1' }, stdio: 'inherit' });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
  });
  for (let i = 0; i < 100 && !await alive(id); i++) await new Promise(r => setTimeout(r, 20));
  const socket = connect(sockPath(id));
  t.after(() => socket.destroy());
  const stream = createInterface({ input: socket })[Symbol.asyncIterator]();
  const send = obj => socket.write(JSON.stringify(obj) + '\n');
  send({ op: 'sub' });
  for (const text of ['signin', 'limit']) {
    send({ op: 'prompt', text });
    while (JSON.parse((await stream.next()).value).type !== 'turn.ended') {}
    if (text === 'signin') send({ op: 'fresh' });
  }
  await new Promise(r => setTimeout(r, 100));
  const trace = readFileSync(join(root, 'trace'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(trace.map(r => [r.thread, r.text]), [[id, 'signin'], [id, 'limit']]);
  assert.ok(trace[1].freshAt > 0);
  assert.throws(() => readFileSync(join(root, 'reset')), { code: 'ENOENT' });
});
