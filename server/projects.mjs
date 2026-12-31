// Active projects for the Projects view, built from two safe sources:
//   1) Card projects: active non-retired cards in the thread with a project slug (excluding blank-feed).
//   2) Active work folders: strictly inside user-consented folders listed in <home>/connected.json,
//      reading only directory names, marker names, and modification timestamps — never file contents.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { current, FEED } from '../core/state.mjs';
import { mask } from './pi/mask.mjs';
import { humanize, words } from './view.mjs';

const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_STAT_ENTRIES = 64;
const DEFAULT_LIMIT = 8;

const SKIP = new Set([
  'node_modules', 'dist', 'build', 'target', 'vendor', 'venv', '__pycache__',
  'Library', 'Applications', 'Pictures', 'Music', 'Movies', 'Videos',
  'Public', 'Templates', 'snap', 'out', 'coverage', 'Pods', 'DerivedData',
]);

const EXACT_MARKERS = [
  ['.git', 'git'],
  ['package.json', 'node'],
  ['pyproject.toml', 'python'],
  ['Cargo.toml', 'rust'],
  ['go.mod', 'go'],
  ['Makefile', 'make'],
];

const isSkipped = name => !name || name.startsWith('.') || SKIP.has(name);

function markerFromEntries(entries) {
  const names = new Set(entries.map(e => e.name));
  for (const [file, kind] of EXACT_MARKERS) {
    if (names.has(file)) return kind;
  }
  for (const e of entries) {
    if (e.name.endsWith('.xcodeproj')) return 'xcode';
  }
  for (const e of entries) {
    if (e.name.toLowerCase() === 'readme.md') return 'readme';
  }
  return null;
}

function folderMtime(dir, entries) {
  let latest = 0;
  try { latest = statSync(dir).mtimeMs || 0; } catch { return 0; }
  let checked = 0;
  for (const e of entries) {
    if (isSkipped(e.name)) continue;
    if (++checked > MAX_STAT_ENTRIES) break;
    try {
      const m = statSync(join(dir, e.name)).mtimeMs || 0;
      if (m > latest) latest = m;
    } catch {}
  }
  return Math.round(latest);
}

// Read user-consented folder paths from <home>/connected.json (`folders` / `read.folders`).
// Never scans anything outside what is explicitly listed in connected.json.
export function consentedFolders(home) {
  let raw;
  try { raw = JSON.parse(readFileSync(join(home, 'connected.json'), 'utf8')); } catch { return []; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const listed = [
    ...(Array.isArray(raw.folders) ? raw.folders : []),
    ...(Array.isArray(raw.read?.folders) ? raw.read.folders : []),
  ];
  const seen = new Set(), out = [];
  for (const item of listed) {
    if (typeof item !== 'string' || !item.trim()) continue;
    let real;
    try {
      real = realpathSync(item);
      if (!statSync(real).isDirectory()) continue;
    } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(real);
  }
  return out;
}

// Discover active work folders strictly inside user-consented folders (and up to 1 level of subdirectories).
// Reads ONLY directory names, marker presence, and modification timestamps — never file contents.
export function discoverWorkFolders(home, { now = Date.now(), limit = DEFAULT_LIMIT, userHome = homedir() } = {}) {
  const roots = consentedFolders(home);
  if (!roots.length) return { connected: false, folders: [] };
  let realHome = null;
  try { realHome = realpathSync(userHome); } catch {}

  const byReal = new Map();
  const add = (realPath, entry) => {
    const prev = byReal.get(realPath);
    if (!prev || entry.updatedAt > prev.updatedAt || (entry.updatedAt === prev.updatedAt && entry.marker && !prev.marker)) {
      byReal.set(realPath, entry);
    }
  };

  for (const root of roots) {
    let rootEntries;
    try { rootEntries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    const rootMarker = markerFromEntries(rootEntries);
    const rootName = basename(root);
    const markedSubs = [];
    const unmarkedSubs = [];

    for (const entry of rootEntries) {
      if (isSkipped(entry.name)) continue;
      let isDir = entry.isDirectory();
      const subPath = join(root, entry.name);
      if (!isDir && entry.isSymbolicLink()) {
        try { isDir = statSync(subPath).isDirectory(); } catch { isDir = false; }
      }
      if (!isDir) continue;
      let realSub;
      try { realSub = realpathSync(subPath); } catch { continue; }
      let subEntries;
      try { subEntries = readdirSync(realSub, { withFileTypes: true }); } catch { continue; }
      const marker = markerFromEntries(subEntries);
      const updatedAt = folderMtime(realSub, subEntries);
      const item = { realPath: realSub, name: entry.name, parent: rootName, marker, updatedAt };
      if (marker) markedSubs.push(item);
      else unmarkedSubs.push(item);
    }

    if (markedSubs.length) {
      for (const item of markedSubs) add(item.realPath, item);
    } else if (rootMarker) {
      const parentDir = dirname(root);
      const parent = realHome && parentDir === realHome ? '~' : basename(parentDir) || rootName;
      add(root, { realPath: root, name: rootName, parent, marker: rootMarker, updatedAt: folderMtime(root, rootEntries) });
    } else {
      for (const item of unmarkedSubs) {
        if (item.updatedAt > 0 && now - item.updatedAt <= RECENT_MS) add(item.realPath, item);
      }
    }
  }

  const folders = [...byReal.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(item => ({
      id: createHash('sha256').update(item.realPath).digest('hex').slice(0, 12),
      name: mask(item.name),
      parent: mask(item.parent),
      marker: item.marker,
      updatedAt: item.updatedAt,
    }));

  return { connected: true, folders };
}

// Group active non-retired thread cards by project slug (excluding blank-feed).
export function cardProjectGroups(store, projectNames = new Map()) {
  if (!store?.state?.cards) return [];
  const names = projectNames instanceof Map ? projectNames : new Map();
  const catalogNames = new Map();
  for (const p of store.catalog?.projects ?? []) {
    if (typeof p?.id === 'string' && p.id && typeof p.name === 'string' && p.name.trim()) {
      catalogNames.set(p.id, p.name.trim());
    }
  }
  const bySlug = new Map();
  for (const c of store.state.cards) {
    if (c.retired || !c.project || c.project === FEED) continue;
    const cur = current(c);
    const word = store.catalog?.words?.get(cur?.v);
    const at = Number.isFinite(word?.at) ? word.at : 0;
    const seq = Number.parseInt(cur?.v, 10) || 0;
    const said = words(word?.text);
    const title = (said?.title || (said?.body ? said.body.slice(0, 72) : '') || c.key).trim();
    let group = bySlug.get(c.project);
    if (!group) {
      group = {
        slug: c.project,
        name: mask(names.get(c.project) || catalogNames.get(c.project) || humanize(c.project)),
        count: 0,
        updatedAt: -Infinity,
        latestSeq: -Infinity,
        latestKey: c.key,
        latestTitle: mask(title),
      };
      bySlug.set(c.project, group);
    }
    group.count++;
    if (at > group.updatedAt || (at === group.updatedAt && seq > group.latestSeq)) {
      group.updatedAt = at;
      group.latestSeq = seq;
      group.latestKey = c.key;
      group.latestTitle = mask(title);
    }
  }
  return [...bySlug.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name))
    .map(({ latestSeq: _, ...g }) => ({ ...g, updatedAt: Number.isFinite(g.updatedAt) ? g.updatedAt : 0 }));
}

export function discoverProjects({ home, store, projectNames = new Map(), now = Date.now(), limit = DEFAULT_LIMIT, userHome = homedir() } = {}) {
  const { connected, folders } = home ? discoverWorkFolders(home, { now, limit, userHome }) : { connected: false, folders: [] };
  const groups = cardProjectGroups(store, projectNames);
  return { connected, groups, folders };
}
