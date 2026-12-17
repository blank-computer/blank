// Replays an app-server conversation recorded from the real Codex (proofs b,
// c, f) through the codex adapter, with no Codex running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adapterMade, essence, fixture } from '../tools/replay.mjs';
const { open, codexEvents, codexLimits, codexResetCredits, usage } = await import('../harness/codex.mjs');

const blocksOf = input => input.map(b => b.type === 'image' ? { type: 'image', mimeType: /^data:([^;]+)/.exec(b.url)[1], data: b.url.split(',')[1] } : { type: 'text', text: b.text });
const tick = () => new Promise(r => setImmediate(r));

// A stand-in for `codex app-server`: each request the adapter makes is found
// in the recording, then what Codex sent after it is played until Codex next
// waited on the client. Where the person spoke, the test says the same words.
function fakeServer(stream, say) {
  let at = 0, first = true, answered = null, playing = Promise.resolve();
  const pending = new Map();
  return ({ onMessage }) => {
    async function play() {
      // Codex was restarted in the live run (idle exits); its handshakes are skipped.
      while (at < stream.length && !/^turn\/(start|steer)$/.test(stream[at].out?.method ?? '')) {
        const rec = stream[at++];
        if (rec.out) continue; // a handshake, or the adapter's own answer (checked in respond())
        if (!rec.in.method) { pending.get(rec.in.id)?.(rec.in.result); pending.delete(rec.in.id); }
        else {
          onMessage(rec.in);
          if (rec.in.id != null) await new Promise(r => { answered = r; });
        }
        await tick();
      }
      const next = stream[at]?.out;
      if (/^turn\/(start|steer)$/.test(next?.method ?? '') && !first) say(next.params.input);
      if (next?.method === 'turn/start') first = false;
    }
    return {
      // One play at a time: a request is looked up only once the last play is done.
      request(method, params) {
        // Recorded before the adapter asked which kernel tools Codex loaded.
        if (method === 'mcpServerStatus/list') return Promise.resolve({ data: [{ name: params.serverName, tools: { show: {}, ask: {}, notify: {} } }] });
        // Recorded before the adapter read the limits or model catalog when it opens.
        if (method === 'account/rateLimits/read' || method === 'model/list') return Promise.reject(new Error('not recorded'));
        return new Promise(resolve => {
          playing = playing.then(() => {
            while (at < stream.length && stream[at].out?.method !== method) at++;
            const rec = stream[at++];
            assert.ok(rec, `recorded ${method}`);
            if (method.startsWith('turn/')) assert.deepEqual(params.input, rec.out.params.input);
            if (method === 'turn/start') first = false;
            pending.set(rec.out.id, resolve);
            return play();
          });
        });
      },
      respond(id, result) {
        assert.deepEqual(result, stream[at].out.result); // play() is paused just before Codex's recorded answer
        answered?.();
      },
      refuse() {}, close() {},
    };
  };
}

for (const name of ['codex', 'codex.tools']) test(`codex: the recorded stream gives the events the live thread logged (${name})`, async () => {
  const stream = fixture(`${name}.stream.jsonl`);
  const live = adapterMade(fixture(`${name}.log.jsonl`));
  const events = [], loaded = [];
  let session;
  const turns = live.filter(e => e.type === 'turn.ended').length;
  const ended = new Promise(resolve => {
    session = open({
      resume: null, cwd: '/tmp', mode: 'auto',
      emit: e => {
        events.push(e);
        if (e.type === 'question.asked') setImmediate(() => session.respond(e.id, live.find(l => l.type === 'answered').answer));
        if (e.type === 'turn.ended' && events.filter(x => x.type === 'turn.ended').length === turns) resolve();
      },
      server: fakeServer(stream, input => session.prompt(blocksOf(input))),
      loaded: names => loaded.push(names),
    });
  });
  session.prompt(blocksOf(stream.find(r => r.out?.method === 'turn/start').out.params.input));
  await ended;
  assert.deepEqual(essence(events), essence(live));
  assert.equal(events.filter(e => e.type === 'thread.started').length, 1);
  assert.equal(session.busy(), false);
  // Once its blank server was ready, the adapter asked which tools it loaded.
  if (stream.some(r => r.in?.params?.status === 'ready')) assert.deepEqual(loaded, [['show', 'ask', 'notify']]);
});

test('codex: its limits, read when the thread opens and then as Codex reports them; a full one says when the limit lifts', async () => {
  const [read, ...updates] = fixture('codex.usage.jsonl'), events = [];
  let onMessage;
  open({ cwd: '/tmp', emit: e => events.push(e), server: o => { onMessage = o.onMessage; return { request: async () => read.result, close() {} }; } });
  await tick();
  for (const u of updates) onMessage(u); // the same twice: said once
  onMessage({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex_spark', limitName: 'Spark', primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1796900000 } } } });
  onMessage({ method: 'turn/completed', params: { turn: { status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded' } } } });
  assert.deepEqual(events.filter(e => e.limits).map(e => e.limits), [
    [{ name: '5 hours', used: 0.83, resets: 1796307689000 }, { name: 'Week', used: 0.13, resets: 1796894489000 }],
    [{ name: '5 hours', used: 0.55, resets: 1796307689000 }, { name: 'Week', used: 0.09, resets: 1796894489000 }],
    [{ name: 'Week (Spark)', used: 1, resets: 1796900000000 }],
  ]);
  assert.deepEqual(events.find(e => e.limit), { type: 'usage', limit: true, resets: 1796900000000 });
});

test('codex: the plan as Codex names it; an unknown limit id is kept by a readable name; a shape not understood gives nothing', () => {
  const [read] = fixture('codex.usage.jsonl');
  assert.equal(codexLimits([read.result.rateLimits], {})[0].plan, 'Plus');
  assert.deepEqual(codexLimits([{ limitId: 'gpt_nova_mini', limitName: null, extra: 1, primary: { usedPercent: 40, windowDurationMins: 43200, resetsAt: null } }], {})[0].limits, [{ name: '30 days (Gpt nova mini)', used: 0.4, resets: null }]);
  for (const odd of [[null], [5], [{ primary: 'x' }], [{ primary: { usedPercent: 'lots' } }]]) assert.deepEqual(codexLimits(odd, {}), []);
});

// Settings, Harnesses: account/read, and the device code sign-in through the app server.
test('signed in or not, and the plan, from account/read', async () => {
  const { signedIn, account, signOut } = await import('../harness/codex.mjs');
  assert.deepEqual(signedIn({ account: null, requiresOpenaiAuth: true }), { signedIn: false, plan: null });
  assert.deepEqual(signedIn({ account: { type: 'chatgpt', email: 'x@y', planType: 'pro' } }), { signedIn: true, plan: 'Pro' });
  assert.equal(signedIn({ account: { type: 'apiKey' } }).note, 'Not with a ChatGPT subscription.');
  const asked = [];
  const server = () => ({ request: async m => { asked.push(m); return { account: { type: 'chatgpt', planType: 'plus' } }; }, close: () => asked.push('closed') });
  assert.deepEqual(await account({ server }), { signedIn: true, plan: 'Plus' });
  await signOut({ server });
  assert.deepEqual(asked, ['account/read', 'closed', 'account/logout', 'closed']);
});

test('sign-in: the device code and its link; done when Codex says the login completed', async () => {
  const { signIn } = await import('../harness/codex.mjs');
  for (const success of [true, false]) {
    let said, closed = false;
    const server = ({ onMessage }) => { said = onMessage; return {
      request: async (m, p) => { assert.equal(m, 'account/login/start'); assert.deepEqual(p, { type: 'chatgptDeviceCode' }); return { type: 'chatgptDeviceCode', loginId: 'L1', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'AB12-CD34' }; },
      close: () => { closed = true; } }; };
    const flow = await signIn({ server });
    assert.deepEqual([flow.url, flow.code, flow.paste], ['https://auth.openai.com/codex/device', 'AB12-CD34', undefined]);
    said({ method: 'account/login/completed', params: { loginId: 'other', success: false } }); // another login's end is not this one's
    said({ method: 'account/login/completed', params: { loginId: 'L1', success, error: success ? null : 'Login was not completed' } });
    if (success) await flow.done; else await assert.rejects(flow.done, /not completed/);
    flow.close();
    assert.ok(closed);
  }
});

test('codex: thread.started reports active model default effort and supported efforts from model/list', async () => {
  const events = [], sent = [];
  const server = ({ onMessage }) => ({
    async request(method, params) {
      sent.push([method, params]);
      if (method === 'account/rateLimits/read') throw new Error('none');
      if (method === 'thread/start') return { thread: { id: 't1' }, model: 'gpt-6.3-astra', reasoningEffort: null };
      if (method === 'model/list') return { data: [{ model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }, { reasoningEffort: 'xhigh' }] }] };
      if (method === 'turn/start') { setImmediate(() => onMessage({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'completed' } } })); return { turn: { id: 'u1' } }; }
      return {};
    },
    close() {},
  });
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server });
  session.prompt([{ type: 'text', text: 'hi' }]);
  for (let i = 0; i < 40 && !events.some(e => e.type === 'turn.ended'); i++) await new Promise(r => setTimeout(r, 5));
  const started = events.find(e => e.type === 'thread.started');
  assert.equal(started.defaultEffort, 'low');
  assert.deepEqual(started.efforts, ['low', 'medium', 'high', 'xhigh']);
  session.set({ effort: 'high' });
  session.set({ effort: '' });
  session.prompt([{ type: 'text', text: 'again' }]);
  for (let i = 0; i < 40 && events.filter(e => e.type === 'turn.ended').length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal('effort' in sent.filter(([m]) => m === 'turn/start').at(-1)[1], false);
  await session.close();
});

test('codex: emits ephemeral message.delta on item/agentMessage/delta', () => {
  assert.deepEqual(codexEvents({ method: 'item/agentMessage/delta', params: { delta: 'Hello ' } }, {}), [{ type: 'message.delta', text: 'Hello ' }]);
  assert.deepEqual(codexEvents({ method: 'item/agentMessage/delta', params: { delta: '' } }, {}), []);
});

test('codex: available rate-limit reset credits are extracted, preserved across updates, and returned by usage()', async () => {
  const credit = { id: 'c1', resetType: 'codexRateLimits', status: 'available', grantedAt: 1795664573, expiresAt: 1798256573, title: 'Full reset (Weekly + 5 hr)', description: 'One free reset' };
  const used = { id: 'c2', resetType: 'codexRateLimits', status: 'redeemed', grantedAt: 1795000000, expiresAt: 1798000000, title: 'Old reset', description: null };
  assert.deepEqual(codexResetCredits({ availableCount: 1, credits: [credit, used] }), {
    available: 1,
    items: [{ id: 'c1', title: 'Full reset (Weekly + 5 hr)', expires: 1798256573000 }],
  });
  assert.deepEqual(codexResetCredits({ availableCount: 2, credits: null }), { available: 2, items: [] });
  for (const empty of [null, undefined, {}, { availableCount: 0, credits: [] }, { availableCount: 0, credits: null }]) {
    assert.equal(codexResetCredits(empty), null);
  }

  const [read] = fixture('codex.usage.jsonl');
  const withReset = { ...read.result, rateLimitResetCredits: { availableCount: 1, credits: [credit] } };
  const live = await usage({ server: () => ({ request: async () => withReset, close() {} }) });
  assert.equal(live.plan, 'Plus');
  assert.equal(live.windows.length, 2);
  assert.deepEqual(live.resetCredits, { available: 1, items: [{ id: 'c1', title: 'Full reset (Weekly + 5 hr)', expires: 1798256573000 }] });

  // A subsequent rateLimits/updated notification (which omits rateLimitResetCredits) preserves known reset credits.
  const events = [];
  let onMessage;
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server: o => { onMessage = o.onMessage; return { request: async () => withReset, close() {} }; } });
  await tick();
  onMessage({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1796307689 } } } });
  const usageEvents = events.filter(e => e.limits);
  assert.equal(usageEvents.length, 2);
  assert.deepEqual(usageEvents[0].resetCredits, usageEvents[1].resetCredits);
  await session.close();
});
