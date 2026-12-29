// Sign-ins come from the Pi CLI and nowhere else: auth.json is never opened, and pi-ai is never allowed to refresh.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { piCredentials } from '../engine/credentials.mjs';
import { available, openModels } from '../engine/models.mjs';

// A Pi that answers like `pi --list-models`, `pi auth check` and `pi auth print-bearer-token`, and counts its calls.
function fakePi({ ready = { 'openai-codex': 'oauth', 'google-ai-ultra': 'oauth', anthropic: 'api_key' } } = {}) {
  const calls = [];
  let issued = 0;
  const run = async args => {
    calls.push(args.join(' '));
    if (args[0] === '--list-models') return { code: 0, stderr: '', stdout: ['provider   model', '--------  -----', ...Object.keys(ready).map(p => `${p}   some-model   yes`), 'claude-code   claude-x   yes'].join('\n') };
    const id = args[args.indexOf('--provider') + 1];
    if (args[1] === 'check') {
      if (!ready[id]) return { code: 1, stderr: '', stdout: JSON.stringify({ status: 'not_ready', provider: id, reason: id === 'claude-code' ? 'provider_not_found' : 'credentials_not_configured' }) };
      return { code: 0, stderr: '', stdout: JSON.stringify({ status: 'ready', provider: id, authType: ready[id], credentials: ready[id] === 'oauth' ? 'ignored-here' : `key-for-${id}` }) };
    }
    if (args[1] === 'print-bearer-token') {
      if (ready[id] !== 'oauth') return { code: 1, stdout: '', stderr: `Error: Provider "${id}" is not configured with an OAuth bearer token` };
      return { code: 0, stderr: '', stdout: `token-${++issued}-${id}\n` };
    }
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
  return { run, calls, ready, tokens: () => calls.filter(c => c.includes('print-bearer-token')) };
}

test('a token is asked of Pi with a guaranteed validity, kept a few minutes, then asked again', async () => {
  const pi = fakePi();
  let clock = 1_000_000;
  const store = piCredentials('/nowhere', { run: pi.run, now: () => clock });
  const first = await store.read('google-ai-ultra');
  assert.deepEqual(first, { type: 'oauth', access: 'token-1-google-ai-ultra', refresh: 'held-by-pi', expires: clock + 15 * 60_000 });
  assert.deepEqual(pi.tokens(), ['auth print-bearer-token --provider google-ai-ultra --min-expiry 15m']);
  // Within five minutes nothing is asked again, even by many at once; what is handed out is a copy.
  first.access = 'tampered';
  clock += 4 * 60_000;
  const again = await Promise.all([store.read('google-ai-ultra'), store.read('google-ai-ultra')]);
  assert.deepEqual(again.map(c => c.access), ['token-1-google-ai-ultra', 'token-1-google-ai-ultra']);
  assert.equal(pi.tokens().length, 1);
  // pi-ai refreshes when under five minutes remain: the kept token always has ten or more.
  assert.ok(again[0].expires - clock >= 10 * 60_000);
  clock += 61_000;
  assert.equal((await store.read('google-ai-ultra')).access, 'token-2-google-ai-ultra');
  assert.equal(pi.tokens().length, 2);
  // Many askers at once, with nothing kept: Pi is asked once.
  store.forget();
  const many = await Promise.all(Array.from({ length: 6 }, () => store.read('openai-codex')));
  assert.equal(new Set(many.map(c => c.access)).size, 1);
  assert.equal(pi.tokens().filter(c => c.includes('openai-codex')).length, 1);
});

test('API keys, providers Pi has nothing for, and providers Pi does not know', async () => {
  const pi = fakePi();
  const store = piCredentials('/nowhere', { run: pi.run });
  assert.deepEqual(await store.read('anthropic'), { type: 'api_key', key: 'key-for-anthropic' });
  assert.equal(await store.read('claude-code'), undefined, 'Claude Code owns its own login');
  const before = pi.calls.length;
  assert.equal(await store.read('xai'), undefined);
  assert.equal(pi.calls.length, before, 'a provider Pi does not list is not even asked about');
  assert.deepEqual(await store.list(), [{ providerId: 'openai-codex', type: 'oauth' }, { providerId: 'google-ai-ultra', type: 'oauth' }, { providerId: 'anthropic', type: 'api_key' }]);
  // Signed in elsewhere but Pi cannot produce a token: said plainly, never a silent empty credential.
  pi.ready['openai-codex'] = 'oauth';
  const broken = piCredentials('/nowhere', { run: async args => args[1] === 'print-bearer-token' ? { code: 1, stdout: '', stderr: 'Error: refresh failed' } : pi.run(args) });
  await assert.rejects(broken.read('openai-codex'), /Pi could not give a openai-codex token: Error: refresh failed/);
});

test('pi-ai can never refresh or save a sign-in here: its function is not run, Pi is asked anew instead', async () => {
  const pi = fakePi();
  const store = piCredentials('/nowhere', { run: pi.run });
  await store.read('google-ai-ultra');
  let ran = false;
  const got = await store.modify('google-ai-ultra', async () => { ran = true; return { type: 'oauth', access: 'from-pi-ai', refresh: 'x', expires: 1 }; });
  assert.equal(ran, false);
  assert.equal(got.access, 'token-2-google-ai-ultra');
  await assert.rejects(store.delete('google-ai-ultra'), /Sign out through Pi/);

  // Through pi-ai itself: it resolves Pi's token as the request's bearer, and when it wants more validity than Pi
  // ever promises it comes here to refresh, its own refresh never runs, and it fails in words instead.
  const models = await openModels({ agentDir: '/nowhere', claude: false, credentials: piCredentials('/nowhere', { run: pi.run }) });
  assert.equal((await models.checkAuth('google-ai-ultra'))?.type, 'oauth');
  assert.equal(await models.checkAuth('xai'), undefined);
  assert.match((await models.getAuth('google-ai-ultra')).auth.headers.Authorization, /^Bearer token-\d+-google-ai-ultra$/);
  const asked = pi.tokens().length;
  await assert.rejects(models.getAuth('google-ai-ultra', { minOAuthValidityMs: 3 * 3600_000 }), /expires too soon/);
  assert.equal(pi.tokens().length, asked + 1, 'the "refresh" was one more question to Pi');
});

test('one sign-in that Pi can no longer renew takes only its own models away', async () => {
  const pi = fakePi({ ready: { 'openai-codex': 'oauth', 'google-ai-ultra': 'oauth' } });
  const run = async args => args[1] === 'print-bearer-token' && args.includes('google-ai-ultra') ? { code: 1, stdout: '', stderr: 'Error: Failed to resolve credential' } : pi.run(args);
  const warned = [];
  const models = await openModels({ agentDir: '/nowhere', claude: false, credentials: piCredentials('/nowhere', { run }) });
  const list = (await available(models, { network: false, onWarn: text => warned.push(text) })).map(([key]) => key);
  assert.ok(list.some(key => key.startsWith('openai-codex/')), 'the others can still answer');
  assert.ok(!list.some(key => key.startsWith('google-ai-ultra/')));
  assert.match(warned.join('\n'), /google-ai-ultra/);
});

test('the real command: Pi is run with its agent folder named, whatever this process inherited, and no file is touched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'blank-pi-agent-'));
  try {
    writeFileSync(join(dir, 'auth.json'), '{"secret":"never read"}', { mode: 0o600 });
    const seen = join(dir, 'seen.log');
    const bin = join(dir, 'pi');
    writeFileSync(bin, `#!/bin/sh
echo "$PI_CODING_AGENT_DIR :: $*" >> ${seen}
case "$*" in
  *--list-models*) printf 'provider  model\\ngoogle-ai-ultra  gemini  yes\\n' ;;
  *"auth check"*) printf '{"status":"ready","provider":"google-ai-ultra","authType":"oauth","credentials":"x"}' ;;
  *print-bearer-token*) echo real-token ;;
esac
`);
    chmodSync(bin, 0o755);
    const inherited = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = '/somewhere/else';
    const before = statSync(join(dir, 'auth.json'));
    try {
      const store = piCredentials(dir, { command: bin });
      assert.equal((await store.read('google-ai-ultra')).access, 'real-token');
    } finally { if (inherited == null) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = inherited; }
    const lines = readFileSync(seen, 'utf8').trim().split('\n');
    assert.deepEqual(lines, [
      `${dir} :: --agent-dir ${dir} --list-models`,
      `${dir} :: --agent-dir ${dir} auth check --provider google-ai-ultra --json --credentials`,
      `${dir} :: --agent-dir ${dir} auth print-bearer-token --provider google-ai-ultra --min-expiry 15m`,
    ]);
    const after = statSync(join(dir, 'auth.json'));
    assert.deepEqual([after.mtimeMs, after.atimeMs, after.size], [before.mtimeMs, before.atimeMs, before.size], 'auth.json was neither written nor read');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
