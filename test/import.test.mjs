import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { importSessions, parseAntigravity, parseClaude, parseCodex } from '../import.mjs';

test('parsers: extract verbatim user prompts and assistant replies, stripping boilerplate and tool noise', () => {
  const claude = parseClaude([
    JSON.stringify({ type: 'user', sessionId: 'c-1', cwd: '/work', timestamp: '2026-12-10T01:00:00Z', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>ignore</system-reminder>\nBuild a clock' }] } }),
    JSON.stringify({ type: 'user', sessionId: 'c-1', timestamp: '2026-12-10T01:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'noisy' }] } }),
    JSON.stringify({ type: 'user', sessionId: 'c-1', isSidechain: true, timestamp: '2026-12-10T01:00:02Z', message: { role: 'user', content: 'subagent noise' } }),
    JSON.stringify({ type: 'assistant', sessionId: 'c-1', timestamp: '2026-12-10T01:00:05Z', message: { model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Clock built.' }] } }),
  ].join('\n'));
  assert.equal(claude.events.length, 4);
  assert.equal(claude.events[0].model, 'claude-opus-5-5');
  assert.equal(claude.events[1].blocks[0].text, 'Build a clock');
  assert.equal(claude.events[2].text, 'Clock built.');

  const codex = parseCodex([
    JSON.stringify({ timestamp: '2026-12-11T02:00:00Z', type: 'session_meta', payload: { session_id: 'x-1', cwd: '/proj' } }),
    JSON.stringify({ timestamp: '2026-12-11T02:00:00Z', type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }),
    JSON.stringify({ timestamp: '2026-12-11T02:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\nboilerplate' }] } }),
    JSON.stringify({ timestamp: '2026-12-11T02:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Ship the landing page' }] } }),
    JSON.stringify({ timestamp: '2026-12-11T02:00:10Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Landing page live.' }] } }),
  ].join('\n'));
  assert.equal(codex.events.length, 4);
  assert.equal(codex.events[0].model, 'gpt-6.3-astra');
  assert.equal(codex.events[1].blocks[0].text, 'Ship the landing page');
  assert.equal(codex.events[2].text, 'Landing page live.');
  // Subagent and non-interactive `codex exec` rollouts are skipped by default.
  assert.equal(parseCodex(JSON.stringify({ type: 'session_meta', payload: { id: 's1', source: { subagent: {} } } }) + '\n' +
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'noise' }] } })), null);
  assert.equal(parseCodex(JSON.stringify({ type: 'session_meta', payload: { id: 's2', source: 'exec' } }) + '\n' +
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'worker' }] } })), null);

  const agy = parseAntigravity([
    JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-12T03:00:00Z', content: '<USER_REQUEST>\nRename the theme\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>' }),
    JSON.stringify({ type: 'GENERIC', created_at: '2026-12-12T03:00:01Z', content: 'shell output noise' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-12T03:00:02Z', model: 'gemini-4-neon', thinking: 'secret', content: 'Theme renamed to Clay.' }),
    JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-12T03:00:03Z', content: '<SYSTEM_MESSAGE>\nrestarted\n</SYSTEM_MESSAGE>' }),
  ].join('\n'), 'a-1');
  assert.equal(agy.events.length, 4);
  assert.equal(agy.events[0].model, 'gemini-4-neon');
  assert.equal(agy.events[1].blocks[0].text, 'Rename the theme');
  assert.equal(agy.events[2].text, 'Theme renamed to Clay.');
});

test('importSessions: discovers all three harnesses, dedupes against threads/ and record/, and search.mjs finds them chronologically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imperfect-import-'));
  try {
    const fakeHome = join(dir, 'home');
    const impHome = join(dir, 'imperfect');
    const recDir = join(impHome, 'record');
    const thrDir = join(impHome, 'threads');
    mkdirSync(join(fakeHome, '.claude', 'projects', 'p1'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex', 'sessions', '2026', '12', '12'), { recursive: true });
    mkdirSync(join(fakeHome, '.gemini', 'antigravity-cli', 'brain', 'agy-uuid-1', '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(thrDir, 't-existing'), { recursive: true });
    mkdirSync(recDir, { recursive: true });

    // One Claude session already owned by threads/ (must be skipped) and one new one.
    writeFileSync(join(thrDir, 't-existing', 'meta.json'), JSON.stringify({ harness: 'claude', session: 'owned-session' }));
    writeFileSync(join(fakeHome, '.claude', 'projects', 'p1', 'owned-session.jsonl'),
      JSON.stringify({ type: 'user', sessionId: 'owned-session', timestamp: '2026-12-10T00:00:00Z', message: { role: 'user', content: 'already in threads' } }) + '\n');
    writeFileSync(join(fakeHome, '.claude', 'projects', 'p1', 'claude-new.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'claude-new', timestamp: '2026-12-10T10:00:00Z', message: { role: 'user', content: 'Alpha ceramic kiln notes' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-new', timestamp: '2026-12-10T10:01:00Z', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Saved kiln schedule.' }] } }),
    ].join('\n') + '\n');

    writeFileSync(join(fakeHome, '.codex', 'sessions', '2026', '12', '12', 'rollout-2026-12-12T00-00-00-11111111-1111-1111-1111-111111111111.jsonl'), [
      JSON.stringify({ timestamp: '2026-12-11T10:00:00Z', type: 'session_meta', payload: { session_id: '11111111-1111-1111-1111-111111111111', cwd: '/proj' } }),
      JSON.stringify({ timestamp: '2026-12-11T10:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Beta ceramic glaze formula' }] } }),
      JSON.stringify({ timestamp: '2026-12-11T10:00:05Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Glaze recorded.' }] } }),
    ].join('\n') + '\n');

    writeFileSync(join(fakeHome, '.gemini', 'antigravity-cli', 'brain', 'agy-uuid-1', '.system_generated', 'logs', 'transcript.jsonl'), [
      JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-12T10:00:00Z', content: '<USER_REQUEST>\nGamma ceramic studio layout\n</USER_REQUEST>' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-12T10:00:04Z', model: 'gemini-4-neon', content: 'Layout sketched.' }),
    ].join('\n') + '\n');

    // Dry run writes nothing.
    const dry = importSessions({ home: fakeHome, env: {}, recordPath: recDir, threadsPath: thrDir, dryRun: true });
    assert.deepEqual([dry.claude.imported, dry.claude.skipped, dry.codex.imported, dry.antigravity.imported], [1, 1, 1, 1]);
    assert.equal(existsSync(join(recDir, 'claude-claude-new')), false);

    // Real run writes all three and skips the owned session.
    const ran = importSessions({ home: fakeHome, env: {}, recordPath: recDir, threadsPath: thrDir });
    assert.deepEqual([ran.claude.imported, ran.claude.skipped, ran.codex.imported, ran.antigravity.imported], [1, 1, 1, 1]);
    assert.equal(existsSync(join(recDir, 'claude-owned-session')), false);
    assert.ok(readFileSync(join(recDir, 'antigravity-agy-uuid-1', 'log.jsonl'), 'utf8').includes('Gamma ceramic studio layout'));

    // Second run is idempotent (0 imported).
    const again = importSessions({ home: fakeHome, env: {}, recordPath: recDir, threadsPath: thrDir });
    assert.deepEqual([again.claude.imported, again.codex.imported, again.antigravity.imported], [0, 0, 0]);

    // search.mjs finds all three newest-first by keyword, and chronologically with --since.
    const byKeyword = execFileSync(process.execPath, ['search.mjs', 'ceramic'], {
      cwd: process.cwd(),
      env: { ...process.env, IMPERFECT_HOME: impHome },
      encoding: 'utf8',
    });
    const g = byKeyword.indexOf('Gamma ceramic'), b = byKeyword.indexOf('Beta ceramic'), a = byKeyword.indexOf('Alpha ceramic');
    assert.ok(g >= 0 && b > g && a > b, `expected newest-first keyword matches across harnesses, got:\n${byKeyword}`);

    const chrono = execFileSync(process.execPath, ['search.mjs', '--since', '2026-12-09', '--until', '2026-12-13'], {
      cwd: process.cwd(),
      env: { ...process.env, IMPERFECT_HOME: impHome },
      encoding: 'utf8',
    });
    const ca = chrono.indexOf('Alpha ceramic'), cb = chrono.indexOf('Beta ceramic'), cg = chrono.indexOf('Gamma ceramic');
    assert.ok(ca >= 0 && cb > ca && cg > cb, `expected chronological order across harnesses, got:\n${chrono}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
