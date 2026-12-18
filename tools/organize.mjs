#!/usr/bin/env node
// Reversible folder moves for blank: every `move` is logged to ~/.blank/moves.jsonl
// so `undo` puts everything right back where it came from. Never deletes or overwrites.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const expand = (p, home = homedir()) => resolve(String(p || '').replace(/^~(?=\/|$)/, home));
const logFile = (root) => join(root, 'moves.jsonl');

function readMoves(root) {
  const file = logFile(root);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

function writeMoves(root, rows) {
  mkdirSync(root, { recursive: true });
  const file = logFile(root), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.length ? rows.map(r => JSON.stringify(r)).join('\n') + '\n' : '');
  renameSync(tmp, file);
}

export function moveItem(src, dst, { root = process.env.BLANK_HOME || join(homedir(), '.blank'), home = homedir(), batch = null } = {}) {
  const from = expand(src, home);
  const to = expand(dst, home);
  if (!existsSync(from)) throw new Error(`Source does not exist: ${from}`);
  if (existsSync(to)) throw new Error(`Destination already exists (refusing to overwrite): ${to}`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  const rows = readMoves(root);
  const entry = { batch: batch || `b-${Date.now()}`, at: Date.now(), from, to };
  rows.push(entry);
  writeMoves(root, rows);
  return entry;
}

export function undoMoves({ root = process.env.BLANK_HOME || join(homedir(), '.blank'), all = false } = {}) {
  const rows = readMoves(root);
  if (!rows.length) return { undone: [], skipped: [], remaining: 0 };
  const targetBatch = all ? null : rows[rows.length - 1].batch;
  const toUndo = (all ? rows : rows.filter(r => r.batch === targetBatch)).slice().reverse();
  const kept = all ? [] : rows.filter(r => r.batch !== targetBatch);
  const undone = [], skipped = [];

  for (const r of toUndo) {
    if (!existsSync(r.to) || existsSync(r.from)) {
      skipped.push(r);
      kept.push(r);
      continue;
    }
    mkdirSync(dirname(r.from), { recursive: true });
    renameSync(r.to, r.from);
    undone.push(r);
  }
  writeMoves(root, kept);
  return { undone, skipped, remaining: kept.length };
}

export function moveStatus({ root = process.env.BLANK_HOME || join(homedir(), '.blank') } = {}) {
  const rows = readMoves(root);
  const lastBatch = rows.length ? rows[rows.length - 1].batch : null;
  const lastCount = lastBatch ? rows.filter(r => r.batch === lastBatch).length : 0;
  return { total: rows.length, lastBatch, lastCount, rows };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const root = process.env.BLANK_HOME || join(homedir(), '.blank');
  if (cmd === 'move') {
    const batchIdx = rest.indexOf('--batch');
    let batch = process.env.BLANK_MOVE_BATCH || null;
    const args = [];
    for (let i = 0; i < rest.length; i++) {
      if (i === batchIdx) { batch = rest[++i]; continue; }
      args.push(rest[i]);
    }
    if (args.length < 2) { console.error('usage: organize.mjs move [--batch ID] <src> <dst>'); process.exit(2); }
    const entry = moveItem(args[0], args[1], { root, batch });
    console.log(`moved ${entry.from} -> ${entry.to} (batch ${entry.batch})`);
  } else if (cmd === 'undo') {
    const all = rest.includes('--all');
    const res = undoMoves({ root, all });
    console.log(`undone ${res.undone.length} move(s)${res.skipped.length ? `, skipped ${res.skipped.length}` : ''}${res.remaining ? `, ${res.remaining} remaining` : ''}`);
  } else if (cmd === 'status') {
    const s = moveStatus({ root });
    console.log(JSON.stringify({ total: s.total, lastBatch: s.lastBatch, lastCount: s.lastCount }, null, 2));
  } else {
    console.log([
      'usage:',
      '  node ~/blank/tools/organize.mjs move [--batch <id>] <src> <dst>   move and log for undo (never overwrites)',
      '  node ~/blank/tools/organize.mjs status                            show logged reversible moves',
      '  node ~/blank/tools/organize.mjs undo [--all]                      put the last batch (or all) right back',
    ].join('\n'));
  }
}
