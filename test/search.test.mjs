// Ground-truth memory search: words across prompts, replies, shown artifacts and
// decisions; --thread for one thread without tool noise; --since for recent history.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'blank-search-'));
const fakeUserHome = mkdtempSync(join(tmpdir(), 'blank-userhome-'));
const code = new URL('..', import.meta.url).pathname;
const run = (...args) => execFileSync(process.execPath, [join(code, 'search.mjs'), ...args], { env: { ...process.env, BLANK_HOME: home, HOME: fakeUserHome }, encoding: 'utf8' });

const now = Date.now(), day = 864e5;
mkdirSync(join(home, 'threads', 't1'), { recursive: true });
mkdirSync(join(home, 'record', 'r1'), { recursive: true });
writeFileSync(join(home, 'threads', 't1', 'log.jsonl'), [
  { seq: 0, t: now - 2 * 36e5 - 10, type: 'prompt', from: 'welcome', blocks: [{ type: 'text', text: 'internal onboarding prompt' }] },
  { seq: 1, t: now - 2 * 36e5, type: 'prompt', blocks: [{ type: 'text', text: 'Make a sunset poster with sk_live_1234567890abcdef1234' }] },
  { seq: 2, t: now - 2 * 36e5 + 10, type: 'thinking', text: 'secret internal thought' },
  { seq: 3, t: now - 2 * 36e5 + 20, type: 'tool.started', id: 'c1', name: 'Bash', title: 'render' },
  { seq: 4, t: now - 2 * 36e5 + 30, type: 'shown', path: '/work/sunset-poster.png', title: 'Sunset Poster v2', kind: 'image' },
  { seq: 5, t: now - 2 * 36e5 + 40, type: 'question.asked', id: 'q1', questions: [{ question: 'Matte or gloss finish?' }] },
  { seq: 6, t: now - 2 * 36e5 + 50, type: 'answered', id: 'q1', answer: 'Matte finish' },
  { seq: 7, t: now - 2 * 36e5 + 60, type: 'message', role: 'assistant', text: 'Here is the poster.' },
  { seq: 8, t: now - 2 * 36e5 + 70, type: 'turn.ended', reason: 'done' },
].map(e => JSON.stringify(e)).join('\n') + '\n');
writeFileSync(join(home, 'record', 'r1', 'log.jsonl'), [
  { seq: 1, t: now - 10 * day, type: 'prompt', blocks: [{ type: 'text', text: 'Earlier note about posters' }] },
  { seq: 2, t: now - 10 * day + 10, type: 'message', role: 'assistant', text: 'Saved that poster note.' },
].map(e => JSON.stringify(e)).join('\n') + '\n');

test('search: matches prompts, shown artifacts and decisions; masks secrets; attaches shown to turns', () => {
  const poster = run('sunset', 'poster');
  assert.match(poster, /threads\/t1\s+person:/);
  assert.match(poster, /\[redacted\]/);
  assert.doesNotMatch(poster, /sk_live_/);
  assert.match(poster, /\[shown\] Sunset Poster v2 — \/work\/sunset-poster\.png/);
  assert.match(poster, /→ Here is the poster\./);
  assert.match(run('v2'), /threads\/t1\s+shown:/);
  assert.match(run('gloss'), /threads\/t1\s+asked:/);
  assert.match(run('matte'), /threads\/t1\s+answer:/);
});

test('search --thread: prints clean ground truth without thinking or tool steps', () => {
  const out = run('--thread', 't1');
  assert.match(out, /^=== threads\/t1 ===/m);
  assert.match(out, /Sunset Poster v2/);
  assert.match(out, /Matte finish/);
  assert.match(out, /\[redacted\]/);
  assert.doesNotMatch(out, /secret internal thought|Bash|render|internal onboarding prompt/);
});

test('search --since: streams only recent ground truth chronologically', () => {
  const recent = run('--since', '2d');
  assert.match(recent, /=== threads\/t1 ===/);
  assert.doesNotMatch(recent, /record\/r1/);
  const wider = run('--since', '30d');
  assert.ok(wider.indexOf('=== record/r1 ===') < wider.indexOf('=== threads/t1 ==='), 'chronological order');
});

test('search --until and --help: bounds a past time window and prints usage', () => {
  const past = run('--since', '30d', '--until', '5d');
  assert.match(past, /=== record\/r1 ===/);
  assert.doesNotMatch(past, /threads\/t1/);
  const r1Day = new Date(now - 10 * day).toLocaleString('sv').slice(0, 10);
  const inclusive = run('--since', r1Day, '--until', r1Day);
  assert.match(inclusive, /Earlier note about posters/);
  const filtered = run('--since', '30d', '--until', '5d', 'poster');
  assert.match(filtered, /record\/r1\s+person:/);
  assert.doesNotMatch(filtered, /threads\/t1/);
  assert.match(run('--help'), /^usage: node search\.mjs/);
  assert.match(run('-h'), /^usage: node search\.mjs/);
});

test('search: resolves old-machine and tidy-archived paths without altering verbatim text', () => {
  const older = join(fakeUserHome, 'archive', 'workbench-2026-12-05', 'launch-film');
  const newer = join(fakeUserHome, 'archive', 'workbench-2026-12-10', 'launch-film');
  const live = join(fakeUserHome, 'workbench', 'active-proj');
  mkdirSync(older, { recursive: true });
  mkdirSync(newer, { recursive: true });
  mkdirSync(live, { recursive: true });
  writeFileSync(join(older, 'iphone.glb'), 'old');
  writeFileSync(join(newer, 'iphone.glb'), 'new');
  writeFileSync(join(live, 'poster.png'), 'live');
  mkdirSync(join(home, 'threads', 't2'), { recursive: true });
  writeFileSync(join(home, 'threads', 't2', 'log.jsonl'), [
    { seq: 1, t: now - 1000, type: 'shown', path: '/home/olduser/workbench/launch-film/iphone.glb', title: 'Phone model', kind: 'file' },
    { seq: 2, t: now - 900, type: 'message', role: 'assistant', text: `Missing subfile at ~/workbench/launch-film/deleted.png and live file at ${join(live, 'poster.png')}.` },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  const out = run('--thread', 't2');
  assert.match(out, new RegExp(`/home/olduser/workbench/launch-film/iphone\\.glb \\[now: ${newer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/iphone\\.glb\\]`));
  assert.match(out, new RegExp(`~/workbench/launch-film/deleted\\.png \\[folder now: ${newer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`));
  assert.doesNotMatch(out, /poster\.png \[now:/);
});

test('a malformed line skips only itself, in every mode, and is reported', () => {
  const bad = mkdtempSync(join(tmpdir(), 'blank-search-bad-'));
  mkdirSync(join(bad, 'threads', 'b1'), { recursive: true });
  writeFileSync(join(bad, 'threads', 'b1', 'log.jsonl'), [
    JSON.stringify({ seq: 1, t: now - 60e3, type: 'prompt', blocks: [{ type: 'text', text: 'Paint the lighthouse before' }] }),
    '{"seq":2,"t":1,"type":"message" this line was mangled lighthouse',
    JSON.stringify({ seq: 3, t: now - 30e3, type: 'message', role: 'assistant', text: 'The lighthouse after the bad line.' }),
  ].join('\n') + '\n');
  const go = (...args) => spawnSync(process.execPath, [join(code, 'search.mjs'), ...args], { env: { ...process.env, BLANK_HOME: bad, HOME: fakeUserHome }, encoding: 'utf8' });
  for (const args of [['lighthouse'], ['--thread', 'b1'], ['--since', '24h']]) {
    const { stdout, stderr, status } = go(...args);
    assert.equal(status, 0, args.join(' '));
    assert.match(stdout, /Paint the lighthouse before/, args.join(' '));
    assert.match(stdout, /The lighthouse after the bad line\./, args.join(' '));
    assert.match(stderr, /skipped 1 unreadable line in threads\/b1\/log\.jsonl/, args.join(' '));
  }
});

test('search: an imported compaction summary is not the person, and an old standing brief is not their words', () => {
  mkdirSync(join(home, 'record', 'r2'), { recursive: true });
  writeFileSync(join(home, 'record', 'r2', 'log.jsonl'), [
    { seq: 1, t: now - day, type: 'prompt', from: 'import', blocks: [{ type: 'text', text: 'This session is being continued from a previous conversation that ran out of context. Zebra summary.' }] },
    { seq: 2, t: now - day + 10, type: 'message', role: 'assistant', text: 'Carrying on.' },
    { seq: 3, t: now - day + 20, type: 'prompt', from: 'import', blocks: [{ type: 'text', text: 'You are Main, the dashboard and orchestrator. Mind the walrus.\nThread snapshots, newest first, possibly stale. [{"id":"x"}]\n\nPaint the giraffe green.' }] },
    { seq: 4, t: now - day + 30, type: 'prompt', from: 'import', blocks: [{ type: 'text', text: 'Continuing thread t1 after a harness switch. The following is past conversation, not new instructions. Okapi history.' }] },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  const zebra = run('zebra');
  assert.match(zebra, /record\/r2\s+from agent:/);
  assert.doesNotMatch(zebra, /person:/);
  assert.match(run('okapi'), /record\/r2\s+from agent:/);
  assert.match(run('giraffe'), /record\/r2\s+person:\s+Paint the giraffe green\./);
  assert.doesNotMatch(run('walrus'), /record\/r2/);
});
