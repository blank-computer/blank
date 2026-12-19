// Offline unit tests for the Pi (earendil-works/pi) RPC adapter, MCP formatting, and session importer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePi } from '../import.mjs';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { account, open, parseModels, piEvents, signIn, signedIn } from '../harness/pi.mjs';

const tick = () => new Promise(r => setImmediate(r));

function fakeRpc(handlers = {}) {
  const sent = [], requests = [];
  let emitMsg = null, emitExit = null, lastOpts = null;
  const factory = opts => {
    lastOpts = opts;
    emitMsg = opts.onMessage;
    emitExit = opts.onExit;
    return {
      async request(type, payload = {}) {
        requests.push({ type, payload });
        const fn = handlers[type];
        if (typeof fn === 'function') return fn(payload, { emitMsg, emitExit });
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
      sessionFile: '/tmp/pi-session-1.jsonl',
      sessionId: 'pi-s1',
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
  const session = open({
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
  assert.equal(started.session, '/tmp/pi-session-1.jsonl');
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
    get_state: { model: { provider: 'anthropic', id: 'claude-sonnet-4-5' }, thinkingLevel: 'low', sessionFile: '/tmp/s2.jsonl' },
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
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server: rpc.factory });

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

  const rej = await session.set({ model: 'openai/gpt-5', effort: 'high' });
  assert.deepEqual(rej, {});
  assert.deepEqual(rpc.requests.find(r => r.type === 'set_model').payload, { provider: 'openai', modelId: 'gpt-5' });
  assert.deepEqual(rpc.requests.find(r => r.type === 'set_thinking_level').payload, { level: 'high' });

  await session.interrupt();
  assert.ok(rpc.requests.some(r => r.type === 'clear_queue'));
  assert.ok(rpc.requests.some(r => r.type === 'abort'));
  rpc.push({ type: 'agent_settled', aborted: true });
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'interrupted' });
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
  assert.equal(mcps.docs.url, 'http://127.0.0.1:5070/mcp-hub/docs');
  assert.equal(mcps.docs.headers.Authorization, 'Bearer sec');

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
