#!/usr/bin/env node
// tidy.mjs: move quiet folders out of ~/workbench into ~/archive/workbench-YYYY-MM-DD/. Never deletes.
// A folder is quiet when no file inside it changed in the last N days (default 14, ignoring .git and node_modules)
// and no local service (systemd on Linux, LaunchAgents on macOS) references its path.
//
// usage: node tools/tidy.mjs [--dry-run] [--days N] [--dir PATH]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function serviceText(home) {
  let out = '';
  if (process.platform === 'linux') {
    for (const scope of [['--user'], []]) {
      try { out += execFileSync('systemctl', [...scope, 'cat', '*'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
    }
    for (const dir of [join(home, '.config/systemd/user'), '/etc/systemd/system', '/etc/systemd/user']) {
      out += readTree(dir, 2);
    }
  } else if (process.platform === 'darwin') {
    for (const dir of [join(home, 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons']) {
      out += readTree(dir, 1);
    }
  }
  return out;
}

function readTree(dir, depth) {
  if (depth < 0 || !existsSync(dir)) return '';
  let out = '';
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) out += readTree(p, depth - 1);
      else if (e.isFile()) { try { out += '\n' + readFileSync(p, 'utf8'); } catch {} }
    }
  } catch {}
  return out;
}

function touchedSince(target, cutoffMs) {
  try {
    const st = lstatSync(target);
    if (st.mtimeMs > cutoffMs) return true;
    if (!st.isDirectory()) return false;
  } catch { return false; }
  const stack = [target];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = join(cur, e.name);
      try {
        const st = lstatSync(p);
        if (st.mtimeMs > cutoffMs) return true;
        if (st.isDirectory()) stack.push(p);
      } catch {}
    }
  }
  return false;
}

// Rename, or copy then remove when ~/archive lives on another disk (EXDEV).
function move(src, target) {
  try { renameSync(src, target); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    cpSync(src, target, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    rmSync(src, { recursive: true, force: true });
  }
}

function escapeReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function tidy({
  home = homedir(),
  workbench = join(home, 'workbench'),
  archiveRoot = join(home, 'archive'),
  days = 14,
  dryRun = false,
  now = Date.now(),
  checkServices = true,
} = {}) {
  if (!existsSync(workbench)) return { moved: [], dest: null };
  const cutoff = now - days * 86_400_000;
  const used = checkServices ? serviceText(home) : '';
  const day = new Date(now).toISOString().slice(0, 10);
  const dest = join(archiveRoot, `workbench-${day}`);
  const moved = [];

  for (const name of readdirSync(workbench).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(workbench, name);
    if (used && new RegExp(escapeReg(src) + '(?![\\w.-])').test(used)) continue;
    if (touchedSince(src, cutoff)) continue;
    moved.push(name);
    if (!dryRun) {
      mkdirSync(dest, { recursive: true });
      const target = join(dest, name);
      move(src, existsSync(target) ? `${target}-${Date.now()}` : target);
    }
  }
  return { moved, dest };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    console.log('usage: node tools/tidy.mjs [--dry-run] [--days N] [--dir PATH]');
    process.exit(0);
  }
  const dryRun = args.includes('--dry-run');
  const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) || 14 : 14;
  const workbench = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : join(homedir(), 'workbench');
  const { moved, dest } = tidy({ workbench, days, dryRun });
  for (const name of moved) console.log(`${dryRun ? 'would move' : 'moved'} ${name} -> ${dest}/`);
}
