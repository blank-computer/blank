import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyOnboarding, isOnboarded, markOnboarded, scanComputer, scanMcps } from '../onboarding.mjs';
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
    const res = applyOnboarding(root, home, { mode: 'organize', autoTidy: true, name: 'studio', theme: 'paper' });
    assert.equal(res.ok, true);
    assert.ok(res.starterPrompt && res.starterPrompt.includes('~/workbench/'));
    assert.equal(isOnboarded(root), true);
    assert.equal(existsSync(join(home, 'workbench')), true);

    const prompt = readFileSync(join(root, 'prompt.md'), 'utf8');
    assert.ok(prompt.includes('# Existing personal note'));
    assert.ok(prompt.includes('~/workbench/<name>/'));
    assert.ok(prompt.includes('~/Projects'));
    assert.equal(readFileSync(join(root, 'name'), 'utf8').trim(), 'studio');
    assert.ok(readFileSync(join(root, 'theme.css'), 'utf8').includes('#E9E4D8'));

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
