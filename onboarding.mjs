// First-run onboarding state, read-only computer folder scan, and workspace application.
// Everything here is non-destructive: scanning never touches disk, and applying only writes
// to $BLANK_HOME/ (prompt.md, name, onboarded) and creates ~/workbench if chosen.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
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

/** Detect the host OS (distinguishing WSL from native Linux) and computer name for personalized onboarding. */
export function detectPlatform() {
  let os = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
  if (os === 'linux') {
    try {
      const v = readFileSync('/proc/version', 'utf8');
      if (/microsoft|wsl/i.test(v)) os = 'wsl';
    } catch {}
  }
  const labels = { macos: 'macOS', linux: 'Linux', wsl: 'Windows (WSL)', windows: 'Windows' };
  const host = String(hostname() || '').replace(/\.local$/, '').slice(0, 32) || 'This computer';
  return { os, label: labels[os] || os, host };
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

function parseTomlStringList(raw) {
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'/g;
  for (const m of String(raw || '').matchAll(re)) {
    out.push(m[1] != null ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : m[2]);
  }
  return out;
}

function parseTomlKvTable(chunk) {
  const out = {};
  for (const line of String(chunk || '').split('\n')) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const m = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*$/.exec(clean);
    if (!m) continue;
    const key = m[1] || m[2] || m[3];
    const val = m[4] != null ? m[4].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : m[5];
    if (key) out[key] = val;
  }
  return out;
}

function parseCodexMcpToml(text) {
  const servers = new Map();
  const re = /^\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))(?:\.(env|http_headers))?\]\s*$/gm;
  const matches = [...String(text || '').matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const name = m[1] || m[2] || m[3];
    const sub = m[4] || null;
    if (!name) continue;
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const chunk = text.slice(start, end).split(/\n\[/)[0];
    const entry = servers.get(name) ?? {};
    if (sub === 'env') {
      entry.env = { ...(entry.env || {}), ...parseTomlKvTable(chunk) };
    } else if (sub === 'http_headers') {
      entry.headers = { ...(entry.headers || {}), ...parseTomlKvTable(chunk) };
    } else {
      const url = /^\s*url\s*=\s*["']([^"']+)["']/m.exec(chunk)?.[1];
      const command = /^\s*command\s*=\s*["']([^"']+)["']/m.exec(chunk)?.[1];
      const argsRaw = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(chunk)?.[1];
      const disabled = /^\s*enabled\s*=\s*false\b/m.test(chunk);
      if (url) entry.url = url;
      if (command) entry.command = command;
      if (argsRaw != null) entry.args = parseTomlStringList(argsRaw);
      if (disabled) entry.disabled = true;
    }
    servers.set(name, entry);
  }
  return servers;
}

/** Fast, read-only scan of MCP servers configured across individual harnesses and tools. */
export function scanMcps(home = homedir(), root = null) {
  const existing = [];
  if (root) {
    try {
      const raw = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8'));
      const map = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw;
      if (map && typeof map === 'object') {
        for (const [k, v] of Object.entries(map)) if (k !== 'blank' && v && !v.disabled) existing.push(k);
      }
    } catch {}
  }

  const existingSet = new Set(existing.map(n => n.toLowerCase()));
  const discovered = [];
  const duplicates = [];
  const skip = new Set(['blank', 'imperfect']);
  const add = (name, source, path, cfg) => {
    if (!name || skip.has(name.toLowerCase()) || !cfg || typeof cfg !== 'object' || cfg.disabled) return;
    const kind = cfg.url ? 'url' : cfg.command ? 'stdio' : null;
    if (!kind) return;
    const config = cfg.url
      ? { ...(cfg.type ? { type: cfg.type } : {}), url: String(cfg.url), ...(cfg.headers && Object.keys(cfg.headers).length ? { headers: cfg.headers } : {}) }
      : { command: String(cfg.command), ...(Array.isArray(cfg.args) && cfg.args.length ? { args: cfg.args.map(String) } : {}), ...(cfg.env && Object.keys(cfg.env).length ? { env: cfg.env } : {}) };
    const item = { name, source, path, kind, target: String(cfg.url || cfg.command).slice(0, 120), config };
    discovered.push(item);
    if (existingSet.has(name.toLowerCase())) duplicates.push({ name, source, path });
  };

  const jsonSources = [
    ['Claude Code', join(home, '.claude.json')],
    ['Claude Code', join(home, '.claude', 'settings.json')],
    ['Antigravity', join(home, '.gemini', 'antigravity', 'mcp_config.json')],
    ['Antigravity CLI', join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')],
    ['Gemini', join(home, '.gemini', 'settings.json')],
    ['Cursor', join(home, '.cursor', 'mcp.json')],
    ['Claude Desktop', join(home, '.config', 'Claude', 'claude_desktop_config.json')],
    ['Claude Desktop', join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')],
  ];
  for (const [source, path] of jsonSources) {
    if (!existsSync(path)) continue;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      if (raw?.mcpServers && typeof raw.mcpServers === 'object') {
        for (const [name, cfg] of Object.entries(raw.mcpServers)) add(name, source, path.replace(home, '~'), cfg);
      }
      if (raw?.projects && typeof raw.projects === 'object') {
        for (const proj of Object.values(raw.projects)) {
          if (proj?.mcpServers && typeof proj.mcpServers === 'object') {
            for (const [name, cfg] of Object.entries(proj.mcpServers)) add(name, `${source} (project)`, path.replace(home, '~'), cfg);
          }
        }
      }
    } catch {}
  }

  const codexToml = join(home, '.codex', 'config.toml');
  if (existsSync(codexToml)) {
    try {
      const text = readFileSync(codexToml, 'utf8');
      for (const [name, cfg] of parseCodexMcpToml(text)) {
        add(name, 'Codex', '~/.codex/config.toml', cfg);
      }
    } catch {}
  }

  return { existing, discovered, duplicates };
}

/** Merge discovered external MCPs (with full args/env/headers) into $BLANK_HOME/mcp.json without overwriting existing entries. */
export function importMcps(root, home = homedir(), names = null) {
  const { discovered } = scanMcps(home, root);
  const want = Array.isArray(names) && names.length ? new Set(names) : null;
  let current = {};
  try {
    const raw = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8'));
    current = (raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw) || {};
  } catch {}
  const added = [];
  for (const item of discovered) {
    if (want && !want.has(item.name)) continue;
    if (item.name in current) continue;
    current[item.name] = item.config;
    added.push(item.name);
  }
  if (added.length) {
    mkdirSync(root, { recursive: true });
    const file = join(root, 'mcp.json');
    writeFileSync(`${file}.tmp`, JSON.stringify({ mcpServers: current }, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
  return { added, total: Object.keys(current).length };
}

// Once a server lives in ~/.blank/mcp.json, the copies in Claude Code, Codex and Antigravity are switched off (never
// deleted) so nothing runs twice. Each file is backed up once beside itself (<file>.blank-bak) before the first change.
// Claude Code has no per-server off switch, so its entries move under "_blankMovedMcpServers" in the same file.
const backupOnce = file => { const bak = `${file}.blank-bak`; if (!existsSync(bak)) writeFileSync(bak, readFileSync(file), { mode: 0o600 }); };
const writeAtomic = (file, text) => { writeFileSync(`${file}.blank-tmp`, text, { mode: 0o600 }); renameSync(`${file}.blank-tmp`, file); };
export function switchOffHarnessMcps(home, names) {
  const want = new Set(names), off = [];
  for (const file of [join(home, '.claude.json'), join(home, '.claude', 'settings.json')]) {
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      let changed = false;
      for (const scope of [raw, ...Object.values(raw?.projects ?? {})]) {
        if (!scope?.mcpServers || typeof scope.mcpServers !== 'object') continue;
        for (const name of Object.keys(scope.mcpServers)) {
          if (!want.has(name)) continue;
          scope._blankMovedMcpServers = { ...(scope._blankMovedMcpServers ?? {}), [name]: scope.mcpServers[name] };
          delete scope.mcpServers[name];
          changed = true; off.push({ name, source: 'Claude Code' });
        }
      }
      if (changed) { backupOnce(file); writeAtomic(file, JSON.stringify(raw, null, 2) + '\n'); }
    } catch {}
  }
  for (const file of [join(home, '.gemini', 'antigravity', 'mcp_config.json'), join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')]) {
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      let changed = false;
      for (const [name, cfg] of Object.entries(raw?.mcpServers ?? {})) {
        if (!want.has(name) || !cfg || cfg.disabled) continue;
        cfg.disabled = true; changed = true; off.push({ name, source: 'Antigravity' });
      }
      if (changed) { backupOnce(file); writeAtomic(file, JSON.stringify(raw, null, 2) + '\n'); }
    } catch {}
  }
  const toml = join(home, '.codex', 'config.toml');
  if (existsSync(toml)) {
    try {
      const lines = readFileSync(toml, 'utf8').split('\n');
      let changed = false;
      for (let i = 0; i < lines.length; i++) {
        const m = /^\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*$/.exec(lines[i]);
        const name = m && (m[1] || m[2] || m[3]);
        if (!name || !want.has(name)) continue;
        let j = i + 1, at = -1;
        for (; j < lines.length && !/^\s*\[/.test(lines[j]); j++) if (/^\s*enabled\s*=/.test(lines[j])) at = j;
        if (at >= 0 && /=\s*false\b/.test(lines[at])) continue;
        if (at >= 0) lines[at] = 'enabled = false'; else lines.splice(i + 1, 0, 'enabled = false');
        changed = true; off.push({ name, source: 'Codex' });
      }
      if (changed) { backupOnce(toml); writeAtomic(toml, lines.join('\n')); }
    } catch {}
  }
  return off;
}

/** Bring every MCP server found in the other agents into ~/.blank/mcp.json, then switch the originals off. */
export function moveMcps(root, home = homedir()) {
  const { added } = importMcps(root, home);
  let mine = {};
  try { const raw = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8')); mine = raw?.mcpServers ?? raw ?? {}; } catch {}
  const off = switchOffHarnessMcps(home, Object.keys(mine).filter(n => n !== 'blank'));
  return { added, off };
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

export function applyOnboarding(root, home = homedir(), opts = {}) {
  const mode = ['workbench', 'organize', 'custom', 'skip'].includes(opts.mode) ? opts.mode : 'workbench';
  const customDir = String(opts.customDir ?? '').trim().slice(0, 180);
  const autoTidy = opts.autoTidy !== false;
  const scan = scanComputer(home);
  const existingLines = scan.clusters
    .filter(c => !c.isWorkbench)
    .slice(0, 8)
    .map(c => `- \`${c.rel}\` (${c.items} items${c.repos ? `, ${c.repos} git repos` : ''})`);

  let block = '';
  if (mode === 'skip') {
    block = [
      '## Workspace & outputs',
      '- The person chose to leave their folders as-is for now. Observe how they actually work and only propose a tailored, reversible folder structure (`node ~/blank/tools/organize.mjs`) via `ask` (`offer: true`) once you see real friction.',
      ...(existingLines.length ? ['- Existing folders on this computer:', ...existingLines] : []),
    ].join('\n');
  } else if (mode === 'custom' && customDir) {
    block = [
      '## Workspace & outputs',
      `- Put new projects, code, scripts, animations, and creations in \`${customDir}\` (one flat, named folder per thing, kept in place permanently so paths in ground truth never break).`,
      ...(existingLines.length ? ['- Existing folders on this computer (leave in place unless asked):', ...existingLines] : []),
    ].join('\n');
  } else {
    mkdirSync(join(home, 'workbench'), { recursive: true });
    block = [
      '## Workspace & outputs',
      '- Give each new thing you make (code, games, animations, docs, exports) one flat, named folder inside `~/workbench/<name>/` and keep it there permanently (never move or archive folders, so every path recorded in ground truth stays valid forever).',
      '- Each folder\'s `.blank-threads` links it back to the ground-truth threads that created or changed it.',
      ...(existingLines.length ? ['- Existing folders mapped on this computer (leave live repos in place unless asked):', ...existingLines] : []),
    ].join('\n');
  }

  upsertWorkspacePrompt(root, block);

  // Optional personal name and custom icon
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
  const shape = opts.shape === 'square' ? 'square' : 'round';

  const record = {
    at: Date.now(),
    mode,
    shape,
    autoTidy,
    customDir: mode === 'custom' ? customDir : '',
    memoryImported: opts.memoryImported !== false,
    foldersOrganized: mode !== 'skip',
  };
  writeFileSync(join(root, 'onboarded'), JSON.stringify(record, null, 2) + '\n');

  // Auto-archive the onboarding thread so the user enters a calm, fresh workspace.
  const tid = String(opts.thread ?? '').trim();
  if (tid && /^[a-z0-9-]+$/i.test(tid)) {
    const metaFile = join(root, 'threads', tid, 'meta.json');
    if (existsSync(metaFile)) {
      try {
        const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
        if (!meta.archived) {
          meta.archived = true;
          const tmp = `${metaFile}.tmp`;
          writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n');
          renameSync(tmp, metaFile);
        }
      } catch {}
    }
  }

  return { ok: true, mode };
}

export function markOnboarded(root, data = { skipped: true }) {
  writeFileSync(join(root, 'onboarded'), JSON.stringify({ at: Date.now(), ...data }, null, 2) + '\n');
  return { ok: true };
}

export function preferredCorners(root) {
  try { return JSON.parse(readFileSync(join(root, 'onboarded'), 'utf8'))?.shape === 'square' ? 'square' : 'rounded'; }
  catch { return 'rounded'; }
}

export function feedbackDismissed(root) {
  try { return Boolean(JSON.parse(readFileSync(join(root, 'onboarded'), 'utf8'))?.feedbackDismissed); }
  catch { return false; }
}

export function dismissFeedback(root) {
  const file = join(root, 'onboarded');
  let cur = {};
  try { cur = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const next = { ...cur, feedbackDismissed: true, feedbackAt: Date.now() };
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, file);
  return { ok: true };
}
