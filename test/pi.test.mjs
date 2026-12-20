// Offline unit tests for the Pi (earendil-works/pi) RPC adapter, MCP formatting, and session importer.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import extension from '../harness/pi-blank-ext.mjs';
const root = process.env.BLANK_HOME = mkdtempSync(join(tmpdir(), 'blank-pi-'));
after(() => rmSync(root, { force: true, recursive: true }));
const { parsePi } = await import('../import.mjs');
const { toHarnessMcps } = await import('../mcp-hub.mjs');
const { account, open, parseModels, piEvents, signIn, signedIn, providers, models, detect, signOut, rpcServer } = await import('../harness/pi.mjs');

const tick = () => new Promise(r => setImmediate(r));

function fakeRpc(handlers = {}) {
  const sent = [], requests = [];
  let emitMsg = null, emitExit = null, lastOpts = null;
  const factory = opts => {
    lastOpts = opts;
    emitMsg = opts.onMessage;
    emitExit = opts.onExit;
    const arg = key => opts.args.includes(key) ? opts.args[opts.args.indexOf(key) + 1] : null;
    const sessionId = arg('--session-id') ?? arg('--session')?.split('_').at(-1).slice(0, -6);
    const sessionFile = arg('--session') || join(arg('--session-dir') || root, 'time_' + sessionId + '.jsonl');
    if (opts.env?.BLANK_PI_MCPS) queueMicrotask(() => opts.onMessage({
      type: 'extension_ui_request', method: 'setStatus', statusKey: 'blank.kernel', statusText: '["show"]',
    }));
    return {
      async request(type, payload = {}) {
        requests.push({ type, payload });
        const fn = handlers[type];
        if (typeof fn === 'function') return fn(payload, { emitMsg, emitExit });
        if (type === 'get_state') return { ...fn, sessionId, sessionFile };
        if (fn !== undefined) return fn;
        return {};
      },
      send(obj) { sent.push(obj); return true; },
      close() {},
    };
  };
  return { factory, requests, sent, push: rec => emitMsg?.(rec), exit: () => emitExit?.(), opts: () => lastOpts };
}

test('pi: opens session with extension + prompt, streams deltas, tools, usage, and settles cleanly', async () => {
  const rpc = fakeRpc({
    get_state: {
      model: { provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
      thinkingLevel: 'medium',
    },
    get_available_models: {
      models: [
        { provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
        { provider: 'openai', id: 'gpt-5', name: 'GPT-5' },
      ],
    },
    get_available_thinking_levels: { levels: ['off', 'low', 'medium', 'high'] },
    prompt: (_payload, { emitMsg }) => {
      queueMicrotask(() => {
        emitMsg({ type: 'agent_start' });
        emitMsg({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hi ' } });
        emitMsg({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'there' } });
        emitMsg({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'bash', args: { command: 'ls -la' } });
        emitMsg({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'bash', isError: false });
        emitMsg({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [
              { type: 'thinking', thinking: 'checking files' },
              { type: 'text', text: 'Hi there' },
            ],
            usage: { input: 120, output: 14, cacheRead: 30, cacheWrite: 0 },
          },
        });
        emitMsg({ type: 'agent_settled', aborted: false });
      });
      return { disposition: 'started' };
    },
  });

  const events = [], loaded = [];
  const session = open({ thread: 't1', kernelTools: () => ['show'],
    cwd: '/tmp',
    mcp: { command: 'node', args: ['tools/mcp.mjs'], env: { BLANK_THREAD: 't1' } },
    emit: e => events.push(e),
    loaded: names => loaded.push(...names),
    server: rpc.factory,
  });

  await session.prompt([{ type: 'text', text: 'List files' }]);
  await tick();

  const opts = rpc.opts();
  assert.ok(opts.args.includes('--extension'));
  assert.ok(opts.args.includes('--append-system-prompt'));
  const envMcps = JSON.parse(opts.env.BLANK_PI_MCPS);
  assert.equal(envMcps.blank.exposure, 'direct');
  assert.equal(envMcps.blank.command, 'node');
  assert.ok(loaded.includes('show'));

  const started = events.find(e => e.type === 'thread.started');
  assert.equal(started.harness, 'pi');
  assert.equal(started.model, 'anthropic/claude-sonnet-4-5');
  assert.equal(started.session, join(root, 'pi-sessions', 't1', 'time_' + opts.args[opts.args.indexOf('--session-id') + 1] + '.jsonl'));
  assert.deepEqual(started.efforts, ['off', 'low', 'medium', 'high']);
  assert.equal(started.models.length, 2);

  assert.deepEqual(events.filter(e => e.type === 'message.delta').map(e => e.text), ['Hi ', 'there']);
  assert.deepEqual(events.find(e => e.type === 'tool.started'), { type: 'tool.started', id: 'tc-1', name: 'bash', title: 'ls -la' });
  assert.deepEqual(events.find(e => e.type === 'tool.ended'), { type: 'tool.ended', id: 'tc-1', status: 'ok' });
  assert.deepEqual(events.find(e => e.type === 'thinking'), { type: 'thinking', text: 'checking files' });
  assert.deepEqual(events.find(e => e.type === 'message'), { type: 'message', role: 'assistant', text: 'Hi there' });
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', tokens: { in: 120, cache: 30, out: 14 } });
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'done' });
  assert.equal(session.busy(), false);
});

test('pi: steers when busy with images, sets model/effort, aborts, and bridges extension confirm UI', async () => {
  const rpc = fakeRpc({
    get_state: { model: { provider: 'anthropic', id: 'claude-sonnet-4-5' }, thinkingLevel: 'low' },
    get_available_models: { models: [{ provider: 'openai', id: 'gpt-5', name: 'GPT-5' }] },
    get_available_thinking_levels: { levels: ['off', 'low', 'high'] },
    prompt: { disposition: 'started' },
    steer: { disposition: 'queued' },
    set_model: { provider: 'openai', id: 'gpt-5' },
    set_thinking_level: {},
    clear_queue: { steering: [], followUp: [] },
    abort: {},
  });

  const events = [];
  const session = open({ thread: 't1', kernelTools: () => ['show'], cwd: '/tmp', emit: e => events.push(e), server: rpc.factory });

  await session.prompt([{ type: 'text', text: 'First' }]);
  assert.equal(session.busy(), true);

  await session.prompt([
    { type: 'text', text: 'Actually do this' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
  ]);
  const steerReq = rpc.requests.find(r => r.type === 'steer');
  assert.equal(steerReq.payload.message, 'Actually do this');
  assert.deepEqual(steerReq.payload.images, [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }]);

  rpc.push({ type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Allow bash?', message: 'rm -rf tmp' });
  const asked = events.find(e => e.type === 'permission.asked');
  assert.equal(asked.id, 'ui-1');
  assert.deepEqual(asked.options, ['Allow', 'Deny']);
  session.respond('ui-1', 'Allow');
  assert.deepEqual(rpc.sent.at(-1), { type: 'extension_ui_response', id: 'ui-1', confirmed: true });

  assert.match((await session.set({ model: 'openai/gpt-5' })).model, /finish/);
  assert.ok(!rpc.requests.some(r => r.type === 'set_model'));
  await session.interrupt();
  assert.ok(rpc.requests.some(r => r.type === 'clear_queue'));
  assert.ok(rpc.requests.some(r => r.type === 'abort'));
  rpc.push({ type: 'agent_settled', aborted: true });
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'interrupted' });
  assert.match((await session.set({ effort: 'high' })).effort, /selected low/);
  const rej = await session.set({ model: 'openai/gpt-5' });
  assert.deepEqual(rej, {});
  assert.deepEqual(rpc.requests.find(r => r.type === 'set_model').payload, { provider: 'openai', modelId: 'gpt-5' });
  assert.deepEqual(rpc.requests.find(r => r.type === 'set_thinking_level').payload, { level: 'high' });
});

test('pi: persist a handoff only after the destination answers, revert on failure without replay', async () => {
  for (const ok of [true, false]) {
    const rpc = fakeRpc({get_state:{ model:{provider:'local',id:'alpha'}, thinkingLevel:'low' }});
    const events = [];
    const session = open({ thread:'one', model:'local/alpha', effort:'low', cwd:'/tmp', emit:e=>events.push(e), server:rpc.factory });
    await session.prompt([{type:'text',text:'switch to beta'}]);
    rpc.push({type:'agent_start'});
    rpc.push({type:'tool_execution_end',toolName:'switch_model',result:{details:{previous:'local/alpha',target:'local/beta',effort:'medium'}}});
    assert.ok(!events.some(e=>e.type==='model.selected'));
    rpc.push({type:'message_end',message:{role:'assistant',provider:'local',model:'beta',content:[],stopReason:ok?'stop':'error'}});
    rpc.push({type:'agent_settled'});
    assert.deepEqual(events.filter(e=>e.type==='model.selected'), [{type:'model.selected', model:ok?'local/beta':'local/alpha', effort:ok?'medium':'low'}]);
    assert.equal(events.at(-1).reason,ok?'done':'error');
    assert.equal(rpc.requests.filter(r=>r.type==='prompt').length,1);
    session.close();
  }
});

test('pi: signedIn, piEvents rate limits, MCP formatting, and Pi session import', async () => {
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

  const ctx = {};
  piEvents({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '429 rate limit exceeded', content: [] } }, ctx);
  assert.deepEqual(piEvents({ type: 'agent_settled', aborted: false }, ctx), [
    { type: 'usage', limit: true, resets: null },
    { type: 'turn.ended', reason: 'limit' },
  ]);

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

const blocks = text => [{ type: 'text', text }];
function setup(handlers, options) {
  const rpc = fakeRpc(handlers), events = [];
  const session = open({ thread: 'demo', cwd: root, server: rpc.factory, emit: e => events.push(e), ...options });
  return { rpc, events, session };
}
const arg = (rpc, key) => rpc.opts().args[rpc.opts().args.indexOf(key) + 1];

test('pi: exact idle resume, fresh generation, lost session reconstruction, stale exits', async () => {
  const { rpc, events, session } = setup({ prompt: { disposition: 'handled' } }, { reconstruct: () => 'history' });
  await session.prompt(blocks('first'));
  const file = events[0].session, old = rpc.opts();
  assert.equal(old.env.BLANK_THREAD, 'demo');
  assert.equal(arg(rpc, '--tools'), '+codemode');
  assert.equal(arg(rpc, '--session-dir'), join(root, 'pi-sessions', 'demo'));
  writeFileSync(file, 'test');
  rpc.exit();
  await session.prompt(blocks('second'));
  assert.equal(arg(rpc, '--session'), file);
  assert.equal(events.at(-2).resumed, true);
  old.onExit();
  old.onMessage({ type: 'agent_settled' });
  assert.equal(events.filter(e => e.type === 'turn.ended').length, 2);
  rpc.exit();
  rmSync(file);
  await session.prompt(blocks('third'));
  assert.ok(events.some(e => e.type === 'notice' && /reconstructing/i.test(e.text)));
  assert.deepEqual(rpc.requests.filter(r => r.type === 'prompt').map(r => r.payload.message), ['first', 'second', 'history\n\nthird']);
  const fresh = setup({}, { freshAt: 10 });
  await fresh.session.prompt(blocks('start'));
  assert.notEqual(arg(fresh.rpc, '--session-id'), arg(rpc, '--session-id'));
  assert.equal(fresh.rpc.opts().env.BLANK_FRESH, '10');
  assert.equal(fresh.rpc.requests.at(-1).payload.message, 'start');
});

test('pi: synchronous busy, serialized startup, steer rejection, crash after write and late rejection', async () => {
  const ack = Promise.withResolvers();
  const { session, events, rpc } = setup({ prompt: () => ack.promise, steer: () => { throw new Error('too late'); } });
  const a = session.prompt(blocks('go'));
  assert.ok(session.busy());
  const b = session.prompt(blocks('wait'));
  assert.equal(b.queued, true);
  await tick();
  assert.equal(rpc.requests.at(-1).type, 'prompt');
  ack.resolve({ disposition: 'started' });
  await Promise.all([a, b]);
  assert.equal(rpc.requests.at(-1).type, 'steer');
  assert.match(events.at(-1).text, /too late/);
  assert.ok(session.busy());
  rpc.exit();
  assert.equal(events.at(-1).reason, 'error');
  assert.equal(session.busy(), false);
  assert.equal(rpc.requests.filter(r => r.type === 'prompt').length, 1);

  const rejected = setup({ get_state: (_, { emitExit }) => { emitExit(); throw new Error('closed'); } });
  await Promise.all([rejected.session.prompt([]), rejected.session.prompt([])]);
  assert.deepEqual(rejected.events.map(e => e.type), ['turn.ended']);
  assert.equal(rejected.session.busy(), false);
  assert.ok(!rejected.rpc.requests.some(r => r.type === 'prompt'));
});

test('pi: cancel startup before any write and reject the wrong session', async () => {
  const cancelled = setup();
  const task = cancelled.session.prompt([]);
  await cancelled.session.interrupt();
  await task;
  assert.deepEqual(cancelled.events, [{ type: 'turn.ended', reason: 'interrupted' }]);
  assert.equal(cancelled.rpc.requests.length, 0);
  const bad = setup({ get_state: () => ({ sessionFile: '/outside.jsonl' }) });
  await bad.session.prompt([]);
  assert.match(bad.events.at(-1).error, /wrong session/);
  assert.ok(!bad.session.busy());
});

test('pi: only settled answers persist, physical model and post-settlement context, null after compaction', async () => {
  let tokens = 123;
  const { session, events, rpc } = setup({ get_session_stats: () => ({ contextUsage: { tokens, contextWindow: 4096 } }) });
  const answer = (content, stopReason) => rpc.push({ type: 'message_end', message: {
    role: 'assistant', provider: 'test', model: 'physical', content, stopReason,
  } });
  await session.prompt([]);
  rpc.push({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } });
  answer('failed', 'error');
  assert.deepEqual(events.at(-1), { type: 'message.delta', text: null });
  rpc.push({ type: 'auto_retry_start' });
  answer('superseded', 'stop');
  rpc.push({ type: 'agent_end' });
  assert.ok(!events.some(e => ['message', 'notice', 'turn.ended'].includes(e.type)));
  rpc.push({ type: 'agent_start' });
  answer('final', 'stop');
  rpc.push({ type: 'agent_settled' });
  rpc.push({ type: 'agent_settled' });
  await tick();
  assert.deepEqual(events.filter(e => e.type === 'message'), [{ type: 'message', role: 'assistant', text: 'final', model: 'test/physical' }]);
  assert.equal(events.filter(e => e.type === 'turn.ended').length, 1);
  assert.deepEqual(events.at(-1).context, { used: 123, size: 4096 });
  tokens = null;
  await session.prompt([]);
  answer('discard', 'stop');
  rpc.push({ type: 'agent_settled', aborted: true });
  await tick();
  assert.equal(events.at(-1).reason, 'interrupted');
  assert.equal(events.filter(e => e.context).length, 1);
  assert.equal(events.filter(e => e.type === 'message').length, 1);
});

test('pi: both sessions and model discovery load only enabled extensions', async () => {
  const agentDir = join(root, 'pi agent');
  for (const folder of ['enabled', 'off', 'empty']) {
    const path = join(root, 'plugins', folder);
    mkdirSync(path, { recursive: true });
    if (folder !== 'empty') writeFileSync(join(path, 'pi-ext.mjs'), '');
    if (folder === 'off') writeFileSync(join(path, 'disabled'), '');
  }
  const { rpc, session } = setup({}, { agentDir });
  await session.prompt([]);
  const lookup = fakeRpc();
  await models({ server: lookup.factory, agentDir });
  for (const r of [rpc, lookup]) {
    assert.equal(arg(r, '--agent-dir'), agentDir);
    assert.deepEqual(r.opts().args.filter(a => a.endsWith('/pi-ext.mjs')), [join(root, 'plugins/enabled/pi-ext.mjs')]);
  }
  assert.deepEqual(providers, [
    ['openai-codex', 'ChatGPT / Codex'],
    ['openai', 'ChatGPT / OpenAI'],
    ['google-ai-ultra', 'Google AI Ultra'],
    ['xai', 'SuperGrok / X Premium'],
    ['meta', 'Meta Muse'],
    ['kimi-coding', 'Kimi Code'],
  ]);
  assert.deepEqual(signedIn('provider model\ngoogle-ai-ultra gemini-4-neon\nopenai-codex gpt-5\n'), {
    signedIn: true, plan: 'google-ai-ultra, openai-codex',
  });
  await assert.rejects(signIn({ provider: 'github-copilot' }), /Unknown/);
});

test('pi: live set(model) reconnects on newly added provider and rolls back on unknown model', async () => {
  let launches = 0;
  const rpc = fakeRpc({
    get_state: { model: { provider: 'google-ai-ultra', id: 'gemini-4-neon' }, thinkingLevel: 'medium' },
    get_available_models: () => ({
      models: launches < 2
        ? [{ provider: 'google-ai-ultra', id: 'gemini-4-neon' }]
        : [{ provider: 'google-ai-ultra', id: 'gemini-4-neon' }, { provider: 'openai-codex', id: 'gpt-5' }],
    }),
    get_available_thinking_levels: { levels: ['low', 'medium', 'high'] },
    prompt: { disposition: 'handled' },
    set_model: ({ provider, modelId }) => {
      if (provider === 'openai-codex' && launches >= 2) return { provider, id: modelId };
      throw new Error(`Model not found: ${provider}/${modelId}`);
    },
  });
  const factory = opts => { launches++; return rpc.factory(opts); };
  const events = [];
  const session = open({ thread: 'reconn', cwd: root, server: factory, emit: e => events.push(e) });
  await session.prompt(blocks('hi'));
  const sessionFile = events[0].session;
  assert.equal(launches, 1);
  // Newly added provider: first set_model fails on stale RPC process, reconnects resuming same session file and succeeds.
  assert.deepEqual(await session.set({ model: 'openai-codex/gpt-5' }), {});
  assert.equal(launches, 2);
  assert.equal(arg(rpc, '--session'), sessionFile);
  // Truly unknown model: fails and rejects cleanly.
  const bad = await session.set({ model: 'missing/model' });
  assert.match(bad.model, /Model not found/);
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

test('pi: guarded allows safe commands, asks on dangerous and nested calls, fails closed without UI', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  for (const mode of ['guarded', 'ask']) {
    process.env = { ...env, BLANK_PI_MODE: mode, BLANK_PI_MCPS: '{}' };
    let call;
    extension({ registerTool() {}, on: (name, fn) => { if (name === 'tool_call') call = fn; } });
    const denied = { hasUI: true, ui: { confirm: async () => false } };
    assert.equal(await call({ toolName: 'read', input: { path: 'README.md' } }, denied), undefined);
    if (mode === 'guarded') assert.equal(await call({ toolName: 'bash', input: { command: 'pwd' } }, denied), undefined);
    for (const toolName of ['mcp__blank__browser', 'mcp__blank__mcp_call', 'codemode']) {
      assert.ok((await call({ toolName, input: {} }, denied)).block);
    }
    assert.ok((await call({ toolName: 'switch_model', input: { target: 'local/alpha' } }, denied)).block);
    assert.ok((await call({ toolName: 'bash', input: { command: 'git reset --hard' } }, {})).block);
    assert.ok((await call({ toolName: 'mcp__blank__custom', input: { path: '~/.ssh/config' } }, denied)).block);
  }
});

test('pi: kernel collisions or missing registered tools stop startup before prompt', async () => {
  const agentDir = join(root, 'collision');
  mkdirSync(agentDir);
  for (const names of [['a-b', 'a_b'], ['missing'], ['show']]) {
    if (names[0] === 'show') writeFileSync(join(agentDir, 'mcp.json'), '{"mcpServers":{"blank":{}}}');
    const { session, events, rpc } = setup({}, { agentDir, mcp: { command: 'node' }, kernelTools: () => names });
    await session.prompt([]);
    assert.match(events.at(-1).error, /collision|register/);
    assert.ok(!rpc.requests.some(r => r.type === 'prompt'));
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
