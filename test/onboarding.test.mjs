import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyOnboarding, isOnboarded, markOnboarded, preferredCorners, scanComputer, scanMcps } from '../onboarding.mjs';
import { appendLiveLog, liveInstructions, liveStatus, saveLiveConfig } from '../live.mjs';
import { setupNote } from '../harness/instructions.mjs';
import { moveItem, moveStatus, undoMoves } from '../tools/organize.mjs';
import { tidy } from '../tools/tidy.mjs';

test('tidy moves only untouched folders from workbench to archive and never deletes', () => {
  const home = mkdtempSync(join(tmpdir(), 'blank-tidy-'));
  try {
    const wb = join(home, 'workbench');
    const oldDir = join(wb, 'old-experiment');
    const freshDir = join(wb, 'active-game');
    mkdirSync(oldDir, { recursive: true });
    mkdirSync(freshDir, { recursive: true });
    writeFileSync(join(oldDir, 'readme.txt'), 'old');
    writeFileSync(join(freshDir, 'readme.txt'), 'fresh');

    const now = Date.now();
    const twentyDaysAgo = new Date(now - 20 * 86_400_000);
    utimesSync(join(oldDir, 'readme.txt'), twentyDaysAgo, twentyDaysAgo);
    utimesSync(oldDir, twentyDaysAgo, twentyDaysAgo);

    const dry = tidy({ home, days: 14, dryRun: true, now, checkServices: false });
    assert.deepEqual(dry.moved, ['old-experiment']);
    assert.equal(existsSync(oldDir), true);

    const run = tidy({ home, days: 14, dryRun: false, now, checkServices: false });
    assert.deepEqual(run.moved, ['old-experiment']);
    assert.equal(existsSync(oldDir), false);
    assert.equal(existsSync(join(run.dest, 'old-experiment', 'readme.txt')), true);
    assert.equal(existsSync(freshDir), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('onboarding scans home read-only and applies workspace rules non-destructively', () => {
  const home = mkdtempSync(join(tmpdir(), 'blank-ob-'));
  const root = join(home, '.blank');
  mkdirSync(root, { recursive: true });
  try {
    mkdirSync(join(home, 'Projects', 'my-repo', '.git'), { recursive: true });
    mkdirSync(join(home, 'Desktop'), { recursive: true });
    writeFileSync(join(home, 'Desktop', 'notes.txt'), 'hi');
    writeFileSync(join(root, 'prompt.md'), '# Existing personal note\n');

    const scan = scanComputer(home);
    assert.equal(scan.totalRepos, 1);
    assert.ok(scan.clusters.some(c => c.name === 'Projects' && c.repos === 1));
    assert.ok(scan.clusters.some(c => c.name === 'Desktop' && c.files === 1));

    assert.equal(isOnboarded(root), false);
    const res = applyOnboarding(root, home, { mode: 'organize', autoTidy: true, name: 'studio' });
    assert.equal(res.ok, true);
    assert.equal(res.starterPrompt, undefined);
    assert.equal(isOnboarded(root), true);
    assert.equal(existsSync(join(home, 'workbench')), true);

    const prompt = readFileSync(join(root, 'prompt.md'), 'utf8');
    assert.ok(prompt.includes('# Existing personal note'));
    assert.ok(prompt.includes('~/workbench/<name>/'));
    assert.ok(prompt.includes('~/Projects'));
    assert.equal(readFileSync(join(root, 'name'), 'utf8').trim(), 'studio');
    assert.equal(existsSync(join(root, 'theme.css')), false);

    // Re-applying replaces only the workspace block cleanly without duplicating it.
    applyOnboarding(root, home, { mode: 'custom', customDir: '~/code' });
    const prompt2 = readFileSync(join(root, 'prompt.md'), 'utf8');
    assert.equal(prompt2.split('<!-- blank:workspace:start -->').length - 1, 1);
    assert.ok(prompt2.includes('~/code'));

    markOnboarded(root, { skipped: true });
    assert.equal(isOnboarded(root), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('onboarding discovers external MCPs, archives setup thread, and syncs custom desktop icon', () => {
  const home = mkdtempSync(join(tmpdir(), 'blank-mcp-'));
  const root = join(home, '.blank');
  mkdirSync(join(root, 'threads', 'abc12345'), { recursive: true });
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(join(home, '.local', 'share', 'applications'), { recursive: true });
  try {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({
      mcpServers: {
        linear: { url: 'https://mcp.linear.app/sse' },
        blank: { command: 'node', args: ['mcp.mjs'] },
      },
    }));
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.postgres]\ncommand = "npx"\nargs = ["-y", "pg-mcp"]\n');
    writeFileSync(join(root, 'mcp.json'), JSON.stringify({ mcpServers: { github: { url: 'https://api.github.com/mcp' } } }));
    writeFileSync(join(root, 'threads', 'abc12345', 'meta.json'), JSON.stringify({ title: 'Welcome', archived: false }));
    writeFileSync(join(root, 'icon.svg'), '<svg/>');
    const desk = join(home, '.local', 'share', 'applications', 'blank-desk.desktop');
    writeFileSync(desk, '[Desktop Entry]\nName=Blank\nIcon=/old/icon.png\n');

    const mcps = scanMcps(home, root);
    assert.deepEqual(mcps.existing, ['github']);
    assert.ok(mcps.discovered.some(m => m.name === 'linear' && m.source === 'Claude Code'));
    assert.ok(mcps.discovered.some(m => m.name === 'postgres' && m.source === 'Codex'));
    assert.ok(!mcps.discovered.some(m => m.name === 'blank'));

    applyOnboarding(root, home, { mode: 'workbench', name: 'ground', thread: 'abc12345' });
    const meta = JSON.parse(readFileSync(join(root, 'threads', 'abc12345', 'meta.json'), 'utf8'));
    assert.equal(meta.archived, true);
    const deskText = readFileSync(desk, 'utf8');
    assert.ok(deskText.includes('Name=ground'));
    assert.ok(deskText.includes(`Icon=${join(root, 'icon.svg')}`));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('organize move logs every batch and undo restores original paths cleanly', () => {
  const home = mkdtempSync(join(tmpdir(), 'blank-org-'));
  const root = join(home, '.blank');
  mkdirSync(root, { recursive: true });
  mkdirSync(join(home, 'Desktop', 'loose-dir'), { recursive: true });
  writeFileSync(join(home, 'Desktop', 'loose-dir', 'a.txt'), 'hello');
  writeFileSync(join(home, 'Desktop', 'notes.txt'), 'notes');
  try {
    moveItem('~/Desktop/loose-dir', '~/workbench/loose-dir', { root, home, batch: 'tidy-1' });
    moveItem('~/Desktop/notes.txt', '~/workbench/desktop-notes/notes.txt', { root, home, batch: 'tidy-1' });
    assert.equal(existsSync(join(home, 'Desktop', 'loose-dir')), false);
    assert.equal(existsSync(join(home, 'workbench', 'loose-dir', 'a.txt')), true);
    assert.equal(moveStatus({ root }).lastCount, 2);

    const res = undoMoves({ root });
    assert.equal(res.undone.length, 2);
    assert.equal(res.skipped.length, 0);
    assert.equal(existsSync(join(home, 'Desktop', 'loose-dir', 'a.txt')), true);
    assert.equal(readFileSync(join(home, 'Desktop', 'notes.txt'), 'utf8'), 'notes');
    assert.equal(existsSync(join(home, 'workbench', 'loose-dir')), false);
    assert.equal(moveStatus({ root }).total, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('onboarding defaults to rounded corners, records square choice, and surfaces non-prescriptive deferred setup notes', () => {
  const home = mkdtempSync(join(tmpdir(), 'blank-ob-shape-'));
  const root = join(home, '.blank');
  mkdirSync(root, { recursive: true });
  try {
    assert.equal(preferredCorners(root), 'rounded');
    applyOnboarding(root, home, { mode: 'skip', shape: 'square', memoryImported: false });
    assert.equal(preferredCorners(root), 'square');
    assert.equal(existsSync(join(root, 'theme.css')), false);
    const ob = JSON.parse(readFileSync(join(root, 'onboarded'), 'utf8'));
    assert.equal(ob.shape, 'square');
    assert.equal(ob.memoryImported, false);
    assert.equal(ob.foldersOrganized, false);
    const note = setupNote(root);
    assert.ok(note.includes('siloed inside individual harnesses'));
    assert.ok(note.includes('tailored specifically to their workflow'));
    assert.ok(note.includes('offer: true'));

    applyOnboarding(root, home, { mode: 'workbench', shape: 'round', memoryImported: true });
    assert.equal(preferredCorners(root), 'rounded');
    assert.equal(setupNote(root), '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('live voice config saves locally with masked status and logs spoken turns to ground truth', async () => {
  const prevEnv = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const root = mkdtempSync(join(tmpdir(), 'blank-live-'));
  try {
    assert.equal(liveStatus(root).configured, false);
    const saved = await saveLiveConfig(root, { apiKey: 'sk-proj-testkey1234567890abcd', voice: 'cedar', validate: false });
    assert.equal(saved.ok, true);
    assert.equal(saved.configured, true);
    assert.equal(saved.voice, 'cedar');
    assert.equal(saved.keyHint, 'sk-pro…abcd');
    assert.equal('apiKey' in saved, false);

    appendLiveLog(root, { role: 'user', text: 'Use key sk-proj-secret12345678901234 to deploy' });
    appendLiveLog(root, { role: 'assistant', text: 'Started a Claude thread on it.' });
    const day = new Date().toLocaleDateString('sv');
    const logRaw = readFileSync(join(root, 'record', `live-${day}`, 'log.jsonl'), 'utf8');
    assert.ok(logRaw.includes('[redacted]'));
    assert.ok(!logRaw.includes('secret12345678901234'));
    assert.ok(logRaw.includes('Started a Claude thread on it.'));

    const inst = liveInstructions({ appName: 'blank', harnesses: ['claude'], threads: [] });
    assert.ok(inst.includes('show_in_view'));
    assert.ok(inst.includes('start_thread'));

    const removed = await saveLiveConfig(root, { remove: true });
    assert.equal(removed.configured, false);
  } finally {
    if (prevEnv !== undefined) process.env.OPENAI_API_KEY = prevEnv;
    rmSync(root, { recursive: true, force: true });
  }
});

test('moveMcps brings harness MCP servers into blank and switches the originals off with backups', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { moveMcps } = await import('../onboarding.mjs');
  const home = mkdtempSync(join(tmpdir(), 'blank-mv-')), root = join(home, '.blank');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { higgs: { command: 'higgs', args: ['mcp'] } }, other: 1 }));
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "x"\n\n[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n\n[mcp_servers.higgs]\ncommand = "higgs"\nenabled = true\n');
  mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'antigravity', 'mcp_config.json'), JSON.stringify({ mcpServers: { linear: { serverUrl: 'x', url: 'https://mcp.linear.app/mcp' } } }));

  const r = moveMcps(root, home);
  assert.deepEqual(r.added.sort(), ['higgs', 'linear']);
  const mine = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8')).mcpServers;
  assert.equal(mine.higgs.command, 'higgs');
  const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));
  assert.deepEqual(claude.mcpServers, {});
  assert.equal(claude._blankMovedMcpServers.higgs.command, 'higgs');
  assert.equal(claude.other, 1);
  const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /\[mcp_servers\.linear\]\nenabled = false\n/);
  assert.match(toml, /\[mcp_servers\.higgs\]\ncommand = "higgs"\nenabled = false\n/);
  assert.equal(JSON.parse(readFileSync(join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8')).mcpServers.linear.disabled, true);
  for (const f of ['.claude.json', '.codex/config.toml', '.gemini/antigravity/mcp_config.json']) assert.ok(existsSync(join(home, f + '.blank-bak')));
  // Running again changes nothing and keeps the first backups.
  assert.deepEqual(moveMcps(root, home), { added: [], off: [] });
  rmSync(home, { recursive: true, force: true });
});
