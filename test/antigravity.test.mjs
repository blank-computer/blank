// The antigravity adapter against a stand-in for `agy acp` that speaks the Agent Client Protocol as Antigravity
// 1.5.25 announced itself (its initialize answer, recorded on 8 Dec with no account) and as ACP defines the rest.
// Every session, id and word here is invented: no real Antigravity session has been recorded yet.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture } from '../tools/replay.mjs';
const { open, signedIn, signIn, antigravityUsage, usage } = await import('../harness/antigravity.mjs');
const { globalInstructions } = await import('../harness/instructions.mjs');

const tick = () => new Promise(r => setImmediate(r));
const idle = async session => { while (session.busy()) await tick(); await tick(); };
const text = t => [{ type: 'text', text: t }];

// Answers each request from `answers`; on session/prompt it plays the fixture's updates and requests first.
function standIn(answers, play = []) {
  const asked = [], replies = [];
  return { asked, replies, answers, server: ({ onMessage }) => ({
    async request(method, params) {
      asked.push([method, params]);
      if (method === 'session/prompt') for (const m of play) { onMessage(m); await tick(); }
      if (answers[method] instanceof Error) throw answers[method];
      return answers[method] ?? {};
    },
    notify() {}, respond: (id, result) => replies.push([id, result]), refuse() {}, close() {},
  }) };
}
const hello = fixture('antigravity.initialize.json')[0];
const turn = fixture('antigravity.turn.jsonl');

test('antigravity: a new session gets the folder, the kernel tools and blank\'s prompt; a turn becomes the log\'s events', async () => {
  const agy = standIn({ initialize: hello, 'session/new': { sessionId: 'agy-session-1', models: { currentModelId: 'gemini-test' } }, 'session/prompt': { stopReason: 'end_turn' } }, turn);
  const events = [];
  const session = open({ cwd: '/tmp', mode: 'auto', emit: e => events.push(e), server: agy.server, mcp: { command: 'node', args: ['mcp.mjs', 't1'], env: { BLANK_HOME: '/h' } } });
  session.prompt(text('Show me the plan.'));
  await idle(session);
  const [, [, made]] = agy.asked;
  assert.deepEqual(agy.asked.map(([m]) => m), ['initialize', 'session/new', 'session/prompt']); // no authenticate: the sign-in Antigravity holds
  assert.deepEqual(made.mcpServers, [{ name: 'blank', command: 'node', args: ['mcp.mjs', 't1'], env: [{ name: 'BLANK_HOME', value: '/h' }] }]);
  assert.match(made._meta.antigravity.systemPrompt.append, /blank/);
  assert.match(made._meta.antigravity.systemPrompt.append, /ask_question/);
  assert.deepEqual(events.filter(e => e.type !== 'message.delta').map(e => [e.type, e.text ?? e.name ?? e.status ?? e.reason ?? e.context?.used ?? null]), [
    ['thread.started', null], ['thinking', 'Looking for the plan first.'], ['tool.started', 'show'], ['tool.ended', 'ok'],
    ['message', 'Here is the plan, on your screen.'], ['usage', 2048], ['turn.ended', 'done']]);
  assert.equal(events.filter(e => e.type === 'message.delta').map(e => e.text).join(''), 'Here is the plan, on your screen.');
  assert.equal(events[0].harness, 'antigravity');
  assert.equal('input' in events.find(e => e.type === 'tool.started'), false);
  assert.equal('output' in events.find(e => e.type === 'tool.ended'), false);
  // In mode auto blank answers Antigravity's permission request itself, with its allow option.
  assert.deepEqual(agy.replies, [[7, { outcome: { outcome: 'selected', optionId: 'allow-once' } }]]);
});

test('antigravity: live model options from configOptions, set via set_config_option, and quotas from agy usage', async () => {
  const options = [
    { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
    { id: 'thought_level', category: 'thought_level', name: 'Thinking Level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] },
  ];
  const afterModel = [options[0], { id: 'thought_level', name: 'Thinking Level', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }];
  const usageJson = JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { window: 'weekly', remaining_fraction: 0.99, reset_time: '2026-12-17T04:35:44Z' },
      { window: '5h', remaining_fraction: 0.95, reset_time: '2026-12-10T09:35:44Z' },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { window: 'weekly', remaining_fraction: 1 },
      { window: '5h', remaining_fraction: 0.8 },
    ] },
  ] } } });
  const agy = standIn({
    initialize: hello,
    'session/new': { sessionId: 'agy-s2', configOptions: options, _meta: { antigravity: { tier: { name: 'Google AI Pro' } } } },
    'session/set_config_option': { configOptions: afterModel },
    'session/prompt': { stopReason: 'end_turn' },
  });
  const events = [];
  let polls = 0;
  const session = open({ cwd: '/tmp', model: 'gemini-4-carbon', effort: 'medium', emit: e => events.push(e), server: agy.server, usage: async () => { polls++; return usageJson; } });
  session.prompt(text('hi'));
  await idle(session);
  await new Promise(r => setTimeout(r, 10));
  const started = events.find(e => e.type === 'thread.started');
  assert.equal(started.model, 'gemini-4-neon');
  assert.deepEqual(started.models, [['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-carbon', 'Gemini 4 Carbon']]);
  assert.equal(started.defaultEffort, 'high');
  assert.deepEqual(started.efforts, ['low', 'high', 'xhigh']);
  assert.deepEqual(agy.asked.filter(([m]) => m === 'session/set_config_option').map(([, p]) => [p.configId, p.value]), [['model', 'gemini-4-carbon'], ['thought_level', 'medium']]);
  const quotas = events.filter(e => e.type === 'usage' && e.limits);
  assert.equal(polls, 2, 'polled at session start and after the turn');
  assert.equal(quotas.length, 1, 'identical quotas are emitted once');
  assert.equal(quotas[0].plan, 'Google AI Pro');
  assert.deepEqual(quotas[0].limits, [
    { name: '5 hours (Gemini)', used: 0.05, resets: Date.parse('2026-12-10T09:35:44Z') },
    { name: 'Week (Gemini)', used: 0.01, resets: Date.parse('2026-12-17T04:35:44Z') },
    { name: '5 hours (Claude and GPT)', used: 0.2, resets: null },
    { name: 'Week (Claude and GPT)', used: 0, resets: null },
  ]);
  // Clearing effort back to default restores the harness's reported default on the next prompt.
  session.set({ effort: '' });
  session.prompt(text('back to default'));
  await idle(session);
  assert.deepEqual(agy.asked.filter(([m]) => m === 'session/set_config_option').at(-1)[1], { sessionId: 'agy-s2', configId: 'thought_level', value: 'high' });
  for (const odd of [null, '', '{bad', { command: { data: { groups: 'x' } } }]) assert.deepEqual(antigravityUsage(odd).limits, []);
});

test('antigravity: asking first, the permission waits for the person; model and effort go with the next turn', async () => {
  const options = [{ id: 'thinking_level', name: 'Thinking level', options: [{ value: 'LEVEL_HIGH', name: 'High' }, { value: 'LEVEL_MAX', name: 'Max' }] }];
  const agy = standIn({ initialize: hello, 'session/resume': { configOptions: options }, 'session/prompt': { stopReason: 'end_turn' } }, turn);
  const events = [];
  const session = open({ resume: 'agy-session-1', cwd: '/tmp', mode: 'ask', emit: e => events.push(e), server: agy.server });
  session.set({ model: 'gemini-other', effort: 'max' });
  session.prompt(text('again'));
  while (!events.some(e => e.type === 'permission.asked')) await tick();
  const asked = events.find(e => e.type === 'permission.asked');
  assert.equal(asked.title, 'Write plan.md?');
  session.respond(asked.id, 'deny');
  await idle(session);
  assert.deepEqual(agy.replies, [[7, { outcome: { outcome: 'selected', optionId: 'reject-once' } }]]);
  assert.deepEqual(agy.asked.map(([m]) => m), ['initialize', 'session/resume', 'session/set_model', 'session/set_config_option', 'session/prompt']);
  assert.deepEqual(agy.asked[2][1], { sessionId: 'agy-session-1', modelId: 'gemini-other' });
  assert.deepEqual(agy.asked[3][1], { sessionId: 'agy-session-1', configId: 'thinking_level', value: 'LEVEL_MAX' });
});

test('antigravity: signed out, the turn ends with its words, which mark the thread for sign-in', async () => {
  const agy = standIn({ initialize: hello, 'session/new': new Error('Authentication required') });
  const events = [];
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server: agy.server });
  session.prompt(text('hello'));
  await idle(session);
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'error', error: 'Authentication required' });
});

// Settings, Harnesses: `agy usage --json`, and `agy acp --login`, which prints Google's link and waits for its code.
test('antigravity: signed in or not from its usage; sign-in gives Google\'s link and hands over the pasted code', async () => {
  assert.deepEqual(signedIn('Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n'), { signedIn: false, plan: null }); // as 1.5.25 printed it
  assert.deepEqual(signedIn('{"tier": "Google AI Pro", "models": []}'), { signedIn: true, plan: 'Google AI Pro' });
  const login = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { got: '', write(s) { this.got += s; } }, kill() { this.emit('exit', null); } });
  for (const code of [0, 1]) {
    const child = login(), flow = signIn({ start: () => child });
    child.stdout.emit('data', 'Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=invented');
    child.stdout.emit('data', '&state=xyz\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n');
    const { url, paste, send } = await flow;
    assert.deepEqual([url, paste], ['https://accounts.google.com/o/oauth2/auth?client_id=invented&state=xyz', true]);
    const sent = send(' 4/invented-code ');
    assert.equal(child.stdin.got, '4/invented-code\n');
    if (code) child.stdout.emit('data', 'login failed: invalid_grant\n');
    child.emit('exit', code);
    if (code === 0) await sent; else await assert.rejects(sent, /invalid_grant/);
  }
  const child = login(), flow = signIn({ start: () => child });
  child.kill();
  await assert.rejects(flow, /no sign-in link/);
});

test('antigravity: signOut clears cached plan and calls ACP logout', async () => {
  const { signOut } = await import('../harness/antigravity.mjs');
  const asked = [];
  await signOut({ server: () => ({ request: async m => { asked.push(m); return {}; }, close: () => asked.push('closed') }) });
  assert.deepEqual(asked, ['initialize', 'logout', 'closed']);
});

test('instructions: ~/.agents/AGENTS.md is delivered without symlinks and deduplicated when symlinked', () => {
  const prevHome = process.env.HOME;
  const fake = mkdtempSync(join(tmpdir(), 'blank-agents-'));
  try {
    process.env.HOME = fake;
    mkdirSync(join(fake, '.agents'), { recursive: true });
    mkdirSync(join(fake, '.codex'), { recursive: true });
    const agentsFile = join(fake, '.agents', 'AGENTS.md');
    writeFileSync(agentsFile, '# Standing rules\nMove forward via subtraction.\n');
    // Without a vendor symlink, ~/.agents/AGENTS.md is delivered automatically.
    const noLink = globalInstructions({ alreadyRead: [join(fake, '.codex', 'AGENTS.md')] });
    assert.equal(noLink.length, 1);
    assert.match(noLink[0].text, /Move forward via subtraction/);
    // With a vendor symlink pointing to the same file, it is skipped (no duplication).
    symlinkSync(agentsFile, join(fake, '.codex', 'AGENTS.md'));
    const withLink = globalInstructions({ alreadyRead: [join(fake, '.codex', 'AGENTS.md')] });
    assert.equal(withLink.length, 0);
  } finally {
    process.env.HOME = prevHome;
  }
});

test('antigravity: refreshes usage meters mid-turn during long runs', async () => {
  const prev = process.env.BLANK_USAGE_POLL_MS;
  process.env.BLANK_USAGE_POLL_MS = '30';
  let calls = 0, release;
  const hold = new Promise(r => { release = r; });
  const events = [];
  const session = open({
    cwd: '/tmp',
    emit: e => events.push(e),
    usage: async () => {
      calls++;
      return JSON.stringify({ command: { data: { groups: [{ name: 'Gemini models', buckets: [{ window: '5h', remaining_fraction: Math.max(0, 1 - calls * 0.1) }] }] } } });
    },
    server: () => ({
      async request(method) {
        if (method === 'initialize') return {};
        if (method === 'session/new') return { sessionId: 's-poll' };
        if (method === 'session/prompt') { await hold; return { stopReason: 'end_turn' }; }
        return {};
      },
      notify() {}, respond() {}, refuse() {}, close() {},
    }),
  });
  try {
    session.prompt(text('long run'));
    await new Promise(r => setTimeout(r, 120));
    const midTurn = events.filter(e => e.type === 'usage');
    assert.ok(midTurn.length >= 2, `expected mid-turn usage refresh, got ${midTurn.length}`);
    release();
    await idle(session);
  } finally {
    await session.close();
    if (prev === undefined) delete process.env.BLANK_USAGE_POLL_MS; else process.env.BLANK_USAGE_POLL_MS = prev;
  }
});

test('antigravity: a prompt sent while an earlier turn stays open for a background task dispatches immediately without a premature turn.ended', async () => {
  const prompts = [];
  let onMessage;
  const session = open({
    cwd: '/tmp',
    emit: e => events.push(e),
    server: o => {
      onMessage = o.onMessage;
      return {
        request(method, params) {
          if (method === 'initialize') return Promise.resolve({});
          if (method === 'session/new') return Promise.resolve({ sessionId: 's-bg' });
          if (method === 'session/prompt') {
            return new Promise(resolve => {
              // Mirrors `agy acp`: a concurrent prompt hands off the earlier open RPC with end_turn.
              if (prompts.length) prompts.at(-1).resolve({ stopReason: 'end_turn' });
              prompts.push({ text: params.prompt[0].text, resolve });
            });
          }
          return Promise.resolve({});
        },
        notify() {}, respond() {}, refuse() {}, close() {},
      };
    },
  });
  const events = [];
  assert.deepEqual(session.prompt(text('start background job')), { queued: false });
  while (prompts.length < 1) await tick();
  onMessage({ method: 'session/update', params: { sessionId: 's-bg', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Started job.' } } } });
  // First prompt stays open while the background job runs; a second prompt must dispatch right away.
  assert.deepEqual(session.prompt(text('answer something else')), { queued: false });
  while (prompts.length < 2) await tick();
  assert.deepEqual(prompts.map(p => p.text), ['start background job', 'answer something else']);
  assert.equal(session.busy(), true);
  assert.equal(events.filter(e => e.type === 'turn.ended').length, 0, 'handoff of P1 must not emit turn.ended while P2 is in flight');
  onMessage({ method: 'session/update', params: { sessionId: 's-bg', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Second answer.' } } } });
  prompts[1].resolve({ stopReason: 'end_turn' });
  await idle(session);
  assert.deepEqual(events.filter(e => e.type === 'message').map(e => e.text), ['Started job.', 'Second answer.']);
  assert.equal(events.filter(e => e.type === 'turn.ended').length, 1);
  assert.equal(session.busy(), false);
  await session.close();
});

test('antigravity: standalone usage() returns normalized windows and plan', async () => {
  const res = await usage({
    run: async () => JSON.stringify({
      plan: 'Google AI Ultra',
      command: { data: { groups: [{ name: 'Gemini models', buckets: [{ window: '5h', remaining_fraction: 0.8, reset_time: '2026-12-18T12:00:00Z' }] }] } },
    }),
  });
  assert.equal(res.plan, 'Google AI Ultra');
  assert.deepEqual(res.windows, [{ name: '5 hours', used: 0.2, resets: Date.parse('2026-12-18T12:00:00Z') }]);
});
