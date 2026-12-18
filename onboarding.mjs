// First-run onboarding state, read-only computer folder scan, and workspace/theme application.
// Everything here is non-destructive: scanning never touches disk, and applying only writes
// to $BLANK_HOME/ (prompt.md, name, theme.css, onboarded) and creates ~/workbench if chosen.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { importSessions } from './import.mjs';

const WORKSPACE_BEGIN = '<!-- blank:workspace:start -->';
const WORKSPACE_END = '<!-- blank:workspace:end -->';

const CANDIDATE_DIRS = [
  'workbench', 'Projects', 'projects', 'Code', 'code', 'src', 'dev', 'Developer',
  'work', 'Work', 'Repos', 'repos', 'Desktop', 'Documents', 'Downloads',
];

const IGNORE_NAMES = new Set(['node_modules', '.git', '.cache', '.Trash', 'Library', 'Applications']);

function countFolder(dir) {
  let items = 0, dirs = 0, files = 0, repos = 0;
  const sample = [];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (e.name.startsWith('.') || IGNORE_NAMES.has(e.name)) continue;
    items++;
    if (e.isDirectory()) {
      dirs++;
      const isRepo = existsSync(join(dir, e.name, '.git'));
      if (isRepo) repos++;
      if (sample.length < 6) sample.push({ name: e.name, kind: isRepo ? 'repo' : 'dir' });
    } else if (e.isFile()) {
      files++;
      if (sample.length < 6) sample.push({ name: e.name, kind: 'file' });
    }
  }
  if (items === 0) return null;
  return { items, dirs, files, repos, sample };
}

/** Fast, read-only scan of the user's home directory so onboarding can visualize existing folders. */
export function scanComputer(home = homedir()) {
  const clusters = [];
  const seen = new Set();
  for (const name of CANDIDATE_DIRS) {
    const full = join(home, name);
    if (seen.has(name.toLowerCase()) || !existsSync(full)) continue;
    try { if (!statSync(full).isDirectory()) continue; } catch { continue; }
    seen.add(name.toLowerCase());
    const info = countFolder(full);
    if (!info) continue;
    clusters.push({
      name,
      path: full,
      rel: `~/${name}`,
      isWorkbench: name === 'workbench',
      ...info,
    });
  }
  const totalRepos = clusters.reduce((s, c) => s + c.repos, 0);
  const totalItems = clusters.reduce((s, c) => s + c.items, 0);
  return { home, clusters, totalRepos, totalItems };
}

export function isOnboarded(root) {
  return existsSync(join(root, 'onboarded'));
}

export function previewMemory(root, home = homedir()) {
  try {
    const summary = importSessions({
      home,
      recordPath: join(root, 'record'),
      threadsPath: join(root, 'threads'),
      dryRun: true,
    });
    let totalNew = 0, totalExisting = 0;
    const byHarness = {};
    for (const [k, s] of Object.entries(summary)) {
      byHarness[k] = { found: s.found, newCount: s.imported, existing: s.skipped };
      totalNew += s.imported;
      totalExisting += s.skipped;
    }
    return { totalNew, totalExisting, byHarness };
  } catch {
    return { totalNew: 0, totalExisting: 0, byHarness: {} };
  }
}

export function runMemoryImport(root, home = homedir()) {
  const summary = importSessions({
    home,
    recordPath: join(root, 'record'),
    threadsPath: join(root, 'threads'),
    dryRun: false,
  });
  let imported = 0, skipped = 0;
  for (const s of Object.values(summary)) { imported += s.imported; skipped += s.skipped; }
  return { imported, skipped, summary };
}

function upsertWorkspacePrompt(root, block) {
  const file = join(root, 'prompt.md');
  let cur = '';
  try { cur = readFileSync(file, 'utf8'); } catch {}
  const wrapped = `${WORKSPACE_BEGIN}\n${block.trim()}\n${WORKSPACE_END}`;
  const re = new RegExp(`${WORKSPACE_BEGIN}[\\s\\S]*?${WORKSPACE_END}`, 'm');
  const next = re.test(cur) ? cur.replace(re, wrapped) : (cur.trim() ? `${cur.trim()}\n\n${wrapped}\n` : `${wrapped}\n`);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, next);
  renameSync(tmp, file);
}

const THEMES = {
  stock: null,
  paper: `:root {\n  --ground: #E9E4D8;\n  --ink: #1B1917;\n  --muted: #57524B;\n  --accent: #3B5BDB;\n  --accent-deep: #2B48BF;\n  --accent-mark: #233D9E;\n}\n`,
  slate: `:root {\n  --ground: #C6CCD4;\n  --ink: #11161D;\n  --muted: #454E5A;\n  --accent: #2F6BFF;\n  --accent-deep: #1E54D9;\n  --accent-mark: #1942AD;\n}\n`,
  sage: `:root {\n  --ground: #C9D1C8;\n  --ink: #161B16;\n  --muted: #475247;\n  --accent: #2D7A57;\n  --accent-deep: #216144;\n  --accent-mark: #1A5238;\n}\n`,
};

export function applyOnboarding(root, home = homedir(), opts = {}) {
  const mode = ['workbench', 'organize', 'custom'].includes(opts.mode) ? opts.mode : 'workbench';
  const customDir = String(opts.customDir ?? '').trim().slice(0, 180);
  const autoTidy = opts.autoTidy !== false;
  const scan = scanComputer(home);
  const existingLines = scan.clusters
    .filter(c => !c.isWorkbench)
    .slice(0, 8)
    .map(c => `- \`${c.rel}\` (${c.items} items${c.repos ? `, ${c.repos} git repos` : ''})`);

  let block = '';
  if (mode === 'custom' && customDir) {
    block = [
      '## Workspace & outputs',
      `- Put new projects, code, scripts, animations, and creations in \`${customDir}\` (one clear folder per thing).`,
      ...(existingLines.length ? ['- Existing folders on this computer (leave in place unless asked):', ...existingLines] : []),
    ].join('\n');
  } else {
    mkdirSync(join(home, 'workbench'), { recursive: true });
    block = [
      '## Workspace & outputs',
      '- Give each new thing you make (code, games, animations, docs, exports) one flat, named folder inside `~/workbench/<name>/` and keep everything for it inside.',
      autoTidy
        ? '- Run `node ~/blank/tools/tidy.mjs` before starting new work so folders quiet for 14+ days drift calmly into `~/archive/` (never delete).'
        : '- Do not auto-archive folders in `~/workbench/` unless asked.',
      ...(existingLines.length ? ['- Existing folders mapped on this computer (leave live repos in place unless asked):', ...existingLines] : []),
    ].join('\n');
  }

  upsertWorkspacePrompt(root, block);

  // Optional personal name, custom icon & theme swatch
  const name = String(opts.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (name && name.toLowerCase() !== 'blank') {
    writeFileSync(join(root, 'name'), name + '\n');
  }
  // Keep the Linux desktop app launcher name and icon in sync if installed.
  const deskEntry = join(home, '.local', 'share', 'applications', 'blank-desk.desktop');
  if (existsSync(deskEntry)) {
    try {
      let raw = readFileSync(deskEntry, 'utf8');
      if (name && name.toLowerCase() !== 'blank' && /^Name=.*$/m.test(raw)) {
        raw = raw.replace(/^Name=.*$/m, `Name=${name.replace(/[\r\n]/g, ' ')}`);
      }
      const customIcon = ['icon.png', 'icon.svg'].map(f => join(root, f)).find(f => existsSync(f));
      if (customIcon && /^Icon=.*$/m.test(raw)) {
        raw = raw.replace(/^Icon=.*$/m, `Icon=${customIcon}`);
      }
      writeFileSync(deskEntry, raw);
    } catch {}
  }
  const themeKey = String(opts.theme ?? '');
  if (themeKey && Object.hasOwn(THEMES, themeKey) && THEMES[themeKey]) {
    writeFileSync(join(root, 'theme.css'), THEMES[themeKey]);
  }

  const record = { at: Date.now(), mode, autoTidy, customDir: mode === 'custom' ? customDir : '' };
  writeFileSync(join(root, 'onboarded'), JSON.stringify(record, null, 2) + '\n');

  // If the user asked for guided organization of existing chaos or importing external tool history,
  // return a crisp opening prompt so blank drops them right into a helpful agent thread.
  const tasks = [];
  if (mode === 'organize') {
    tasks.push(
      'I just finished onboarding and want your help organizing the existing folders on my computer into ~/workbench/ (with older quiet stuff in ~/archive/). ' +
      'First inspect my existing folders (especially loose generated outputs and Desktop/Downloads/Projects clutter), keep active git repos and running services safe, ' +
      'and propose a clear move plan using `ask` before moving anything. Never delete files.'
    );
  }
  if (opts.otherTools) {
    tasks.push(
      'I also want to bring in past conversation history from another tool (like ChatGPT, Claude.ai, Cursor, Pi, or OpenCode) into ~/.blank/record/ using the verbatim JSONL format from `node ~/blank/import.mjs --help`.'
    );
  }
  return { ok: true, mode, starterPrompt: tasks.length ? tasks.join('\n\n') : null };
}

export function markOnboarded(root, data = { skipped: true }) {
  writeFileSync(join(root, 'onboarded'), JSON.stringify({ at: Date.now(), ...data }, null, 2) + '\n');
  return { ok: true };
}
