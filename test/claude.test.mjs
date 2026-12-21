// Replays streams recorded from the real Claude Code through the claude
// adapter, with no Claude Code running: stage 0's proofs (a, c, d, f), and
// 1a's (the kernel tools, an answer as a prompt, an uploaded picture).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adapterMade, essence, fixture } from '../tools/replay.mjs';
const { open, claudeEvents, claudeModels, claudeUsage, models, usage } = await import('../harness/claude.mjs');
import { readFileSync } from 'node:fs';

const blocksOf = content => content.map(b => b.type === 'image' ? { type: 'image', mimeType: b.source.media_type, data: b.source.data } : { type: 'text', text: b.text });

// A stand-in for the SDK's query(): it plays the recorded frames, and where
// the person spoke it has the test say the same words and checks what the
// adapter handed Claude Code.
function fakeQuery(stream, say) {
  return ({ prompt, options }) => {
    const input = prompt[Symbol.asyncIterator]();
    async function* play() {
      let first = true; // the test said the first one itself, which started this query
      for (const rec of stream) {
        if (rec.out) {
          if (!first) say(rec.out.message.content);
          first = false;
          const { value } = await input.next();
          assert.deepEqual(value.message.content, rec.out.message.content);
          assert.equal(value.priority, rec.out.priority);
        } else if (rec.canUseTool) {
          const r = await options.canUseTool(rec.canUseTool, rec.input, {});
          assert.equal(r.behavior, 'allow');
        } else yield rec;
      }
    }
    return Object.assign(play(), {
      accountInfo: async () => ({ subscriptionType: 'Claude Ultra', apiProvider: 'firstParty' }),
      interrupt: async () => {}, close() {},
    });
  };
}

for (const name of ['claude', 'claude.tools']) test(`claude: the recorded stream gives the events the live thread logged (${name})`, async () => {
  const stream = fixture(`${name}.stream.jsonl`);
  const live = adapterMade(fixture(`${name}.log.jsonl`));
  const events = [];
  let session;
  const ended = new Promise(resolve => {
    session = open({
      resume: null, cwd: '/tmp', mode: 'auto',
      emit: e => {
        events.push(e);
        // Answer as the person did.
        if (e.type === 'question.asked') setImmediate(() => session.respond(e.id, live.find(l => l.type === 'answered').answer));
        if (e.type === 'turn.ended' && events.filter(x => x.type === 'turn.ended').length === live.filter(x => x.type === 'turn.ended').length) resolve();
      },
      query: fakeQuery(stream, content => session.prompt(blocksOf(content))),
    });
  });
  const words = stream.find(r => r.out).out.message.content;
  session.prompt(blocksOf(words));
  await ended;
  // Claude Code says it is idle a frame after the turn's result.
  for (let i = 0; i < 20 && session.busy(); i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(essence(events), essence(live));
  assert.equal(events.filter(e => e.type === 'thread.started').length, 1);
  assert.ok(!events.some(e => e.type.startsWith('subagent.')), 'shell tasks are not sub-agents');
  assert.equal(session.busy(), false);
});

test('claude: a usage limit is a usage event (its reset in ms) and the turn ends on it', () => {
  const ctx = {};
  claudeEvents({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000 } }, ctx);
  assert.deepEqual(claudeEvents({ type: 'assistant', error: 'rate_limit', message: { content: [] } }, ctx), [{ type: 'usage', limit: true, resets: 1800000000000 }]);
  assert.equal(claudeEvents({ type: 'result', subtype: 'success', usage: {} }, ctx).at(-1).reason, 'limit');
});

test('claude: a backgrounded shell command is a job, a foreground one only its tool call', () => {
  const ctx = {}, out = fixture('claude.stream.jsonl').filter(r => !r.out && !r.canUseTool).flatMap(f => claudeEvents(f, ctx));
  assert.deepEqual(out.filter(e => e.type.startsWith('job.')).map(e => [e.type, e.id]), [['job.started', 'f1e20069'], ['job.ended', 'f1e20069']]);
  assert.match(out.find(e => e.type === 'job.started').title, /Wait 20 seconds/);
});

test('claude: which kernel tools Claude Code loaded, from its first frame', async () => {
  const loaded = [], events = [], applied = [];
  const query = ({ prompt }) => Object.assign((async function* () {
    yield { type: 'system', subtype: 'init', session_id: 's', tools: ['Bash', 'mcp__blank__show', 'mcp__blank__ask', 'mcp__other__x'] };
    for await (const _ of prompt) yield { type: 'result', subtype: 'success', usage: {}, session_id: 's' };
  })(), {
    accountInfo: async () => undefined,
    getSettings: async () => ({ applied: { effort: 'medium' } }),
    applyFlagSettings: async s => { applied.push(s); },
    close() {},
  });
  const session = open({ cwd: '/tmp', emit: e => events.push(e), loaded: names => loaded.push(names), query });
  session.prompt([{ type: 'text', text: 'hi' }]);
  for (let i = 0; i < 20 && !loaded.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(loaded, [['show', 'ask']]);
  assert.equal(events.find(e => e.type === 'thread.started')?.defaultEffort, 'medium');
  await session.set({ effort: 'high' });
  await session.set({ effort: '' });
  assert.deepEqual(applied, [{ effortLevel: 'high' }, { effortLevel: null }]);
  await session.close();
});

test('claude: a rate_limit_event names no windows (only the usage call does), even the week with extra usage', () => {
  const ctx = {};
  for (const frame of fixture('claude.usage.jsonl')) assert.deepEqual(claudeEvents(frame, ctx), []);
  assert.deepEqual(claudeEvents({ type: 'rate_limit_event', rate_limit_info: 7 }, {}), []);
});

const call = JSON.parse(readFileSync(new URL('fixtures/claude.usage-call.json', import.meta.url), 'utf8'));
const weeks = [{ name: 'Week', used: 0.856, resets: Date.parse('2026-12-04T11:00:00.418146Z') }, { name: 'Week (Fable)', used: 0.935, resets: Date.parse('2026-12-04T11:00:00.418310Z') }];
test('claude: the usage call (recorded answer): every window it lists, Fable\'s week by name, and the plan', () => {
  assert.deepEqual(claudeUsage(call), { limits: weeks, plan: 'Max' });
  // Without its list of limits, every field holding a utilization, and the per-model weeks.
  const { limits, ...older } = call.rate_limits;
  assert.deepEqual(claudeUsage({ ...call, rate_limits: older }), { limits: weeks, plan: 'Max' });
  // An API key: no plan windows at all.
  assert.deepEqual(claudeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null }), { limits: [], plan: null });
});

test('claude: an unknown window and an unknown field survive; a shape not understood gives nothing and never throws', () => {
  assert.deepEqual(claudeUsage({ subscription_type: 'team', rate_limits: { limits: [{ kind: 'monthly_cap', group: 'monthly', percent: 12, resets_at: null, scope: { surface: 'cowork' }, novel: 1 }] } }),
    { limits: [{ name: 'Monthly (cowork)', used: 0.12, resets: null }], plan: 'Team' });
  for (const odd of [null, 5, { rate_limits: { limits: 'x' } }, { rate_limits: { limits: [null, 3] } }]) assert.deepEqual(claudeUsage(odd).limits, []);
});

test('claude: the usage call is asked when Claude Code starts and after each turn; without it there are no windows, and nothing breaks', async () => {
  for (const has of [true, false]) {
    const events = [];
    let asked = 0;
    const query = ({ prompt }) => Object.assign((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's', tools: [] };
      for await (const m of prompt) { yield fixture('claude.usage.jsonl')[2]; yield { type: 'result', subtype: 'success', usage: {}, session_id: 's' }; break; }
    })(), { accountInfo: async () => undefined, close() {}, ...(has ? { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { if (asked++) throw new Error('changed'); return call; } } : {}) });
    const session = open({ cwd: '/tmp', emit: e => events.push(e), query });
    session.prompt([{ type: 'text', text: 'hi' }]);
    for (let i = 0; i < 40 && !events.some(e => e.type === 'turn.ended'); i++) await new Promise(r => setTimeout(r, 5));
    await new Promise(r => setTimeout(r, 10));
    const said = events.filter(e => e.limits).map(e => [e.plan ?? null, e.limits.map(l => l.name)]);
    assert.deepEqual(said, has
      ? [['Max', ['Week', 'Week (Fable)']]]
      : []);
    if (has) assert.equal(asked, 2, 'asked at the start and after the turn (that one failed, and nothing broke)');
    await session.close();
  }
});

// Settings, Harnesses: what `claude auth status --json` says, and /login's paste-a-code way through the SDK.
test('signed in or not, and the plan, from claude auth status', async () => {
  const { signedIn } = await import('../harness/claude.mjs');
  assert.deepEqual(signedIn({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }), { signedIn: false, plan: null });
  assert.deepEqual(signedIn({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'x@y' }), { signedIn: true, plan: 'Max' });
  assert.equal(signedIn({ loggedIn: true, authMethod: 'api_key' }).note, 'Not with a Claude subscription: blank will not use it.');
});

test('sign-in: the link to open, then the pasted code (code#state) handed to Claude Code', async () => {
  const { signIn } = await import('../harness/claude.mjs');
  const calls = [];
  let closed = false;
  const query = () => ({
    claudeAuthenticate: async claudeAi => { calls.push(['auth', claudeAi]); return { manualUrl: 'https://claude.com/cai/oauth/authorize?code=true&state=S1', automaticUrl: 'http://localhost:1/callback' }; },
    claudeOAuthCallback: async (code, state) => { calls.push(['callback', code, state]); if (code === 'bad') throw new Error("That code wasn't accepted."); },
    claudeOAuthWaitForCompletion: async () => { calls.push(['wait']); },
    close: () => { closed = true; },
  });
  const flow = await signIn({ query });
  assert.equal(flow.url, 'https://claude.com/cai/oauth/authorize?code=true&state=S1');
  assert.equal(flow.paste, true);
  await flow.send(' abc#S2 ');
  await flow.send('def');
  await assert.rejects(flow.send('bad'), /wasn't accepted/);
  assert.deepEqual(calls, [['auth', true], ['callback', 'abc', 'S2'], ['wait'], ['callback', 'def', 'S1'], ['wait'], ['callback', 'bad', 'S1']]);
  flow.close();
  assert.ok(closed);
});

test('claude: leaves auto-compact to lab default', async () => {
  let seenEnv = null;
  const query = ({ prompt, options }) => {
    seenEnv = options.env;
    return Object.assign((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's', tools: [] };
      for await (const _ of prompt) yield { type: 'result', subtype: 'success', usage: {}, session_id: 's' };
    })(), { accountInfo: async () => undefined, close() {} });
  };
  const session = open({ cwd: '/tmp', emit: () => {}, query });
  session.prompt([{ type: 'text', text: 'hi' }]);
  for (let i = 0; i < 20 && !seenEnv; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(seenEnv.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, undefined);
  await session.close();
});

test('claude: emits ephemeral message.delta only for top-level text deltas', () => {
  assert.deepEqual(claudeEvents({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } }, {}), [{ type: 'message.delta', text: 'Hel' }]);
  assert.deepEqual(claudeEvents({ type: 'stream_event', parent_tool_use_id: 'sub1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'sub' } } }, {}), []);
  assert.deepEqual(claudeEvents({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } } }, {}), []);
});

test('claude: accepts prompts while background tasks run and steers a background wakeup with priority next', async () => {
  const sent = [], events = [];
  let releaseWakeup;
  const query = ({ prompt }) => Object.assign((async function* () {
    const it = prompt[Symbol.asyncIterator]();
    yield { type: 'system', subtype: 'init', session_id: 's-bg', tools: [] };
    sent.push((await it.next()).value);
    yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg1' }] };
    yield { type: 'result', subtype: 'success', usage: {}, session_id: 's-bg' };
    yield { type: 'system', subtype: 'session_state_changed', state: 'idle' };
    sent.push((await it.next()).value);
    yield { type: 'result', subtype: 'success', usage: {}, session_id: 's-bg' };
    yield { type: 'system', subtype: 'session_state_changed', state: 'idle' };
    // Background task finishes and wakes Claude up without a user prompt (turn=false, state=running).
    yield { type: 'system', subtype: 'task_notification', task_id: 'bg1', status: 'completed', summary: 'done' };
    yield { type: 'system', subtype: 'session_state_changed', state: 'running' };
    await new Promise(r => { releaseWakeup = r; });
    sent.push((await it.next()).value);
    yield { type: 'result', subtype: 'success', usage: {}, session_id: 's-bg' };
    yield { type: 'system', subtype: 'session_state_changed', state: 'idle' };
  })(), { accountInfo: async () => undefined, close() {} });
  const session = open({ cwd: '/tmp', emit: e => events.push(e), query });
  assert.deepEqual(session.prompt([{ type: 'text', text: 'start bg' }]), { queued: false });
  for (let i = 0; i < 40 && events.filter(e => e.type === 'turn.ended').length < 1; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(session.busy(), true, 'background task keeps the session busy');
  assert.deepEqual(session.prompt([{ type: 'text', text: 'during bg idle' }]), { queued: false });
  for (let i = 0; i < 40 && !releaseWakeup; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(session.prompt([{ type: 'text', text: 'during bg wakeup' }]), { queued: false });
  releaseWakeup();
  for (let i = 0; i < 40 && events.filter(e => e.type === 'turn.ended').length < 3; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(sent.map(m => m.priority), [undefined, undefined, 'next']);
  await session.close();
});

test('claude: standalone usage() probes limits without sending a prompt and closes cleanly', async () => {
  let closed = false, delivery = null;
  const res = await usage({
    query: ({ options }) => {
      delivery = options.settingsDelivery;
      return {
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
          subscription_type: 'max',
          rate_limits: { five_hour: { utilization: 25, resets_at: '2026-12-18T12:00:00Z' } },
        }),
        close() { closed = true; },
      };
    },
  });
  assert.equal(closed, true);
  assert.equal(delivery, 'initialize');
  assert.equal(res.plan, 'Max');
  assert.deepEqual(res.windows, [{ name: '5 hours', used: 0.25, resets: Date.parse('2026-12-18T12:00:00Z') }]);
});

test('claude: claudeModels(), standalone models(), and open() report live non-overflow models and deliver settings via initialize', async () => {
  const sample = [
    { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)' },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' },
    { value: 'claude-opus-5', resolvedModel: 'claude-opus-5', displayName: 'Opus 5', overflow: true },
  ];
  assert.deepEqual(claudeModels(sample), [['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6']]);
  let closed = false, delivery = null;
  const listed = await models({
    query: ({ options }) => {
      delivery = options.settingsDelivery;
      return { supportedModels: async () => sample, close() { closed = true; } };
    },
  });
  assert.equal(closed, true);
  assert.equal(delivery, 'initialize');
  assert.deepEqual(listed, [['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6']]);

  const events = [];
  let openDelivery = null;
  const session = open({
    cwd: '/tmp',
    emit: e => events.push(e),
    query: ({ prompt, options }) => {
      openDelivery = options.settingsDelivery;
      return Object.assign((async function* () {
        yield { type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-6', tools: [] };
        for await (const _ of prompt) yield { type: 'result', subtype: 'success', usage: {}, session_id: 's' };
      })(), {
        accountInfo: async () => undefined,
        supportedModels: async () => sample,
        close() {},
      });
    },
  });
  session.prompt([{ type: 'text', text: 'hi' }]);
  for (let i = 0; i < 40 && !events.some(e => e.type === 'thread.started'); i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(openDelivery, 'initialize');
  assert.deepEqual(events.find(e => e.type === 'thread.started')?.models, [['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6']]);
  await session.close();
});
