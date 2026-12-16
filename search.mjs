// Long-term memory is the record: ground truth (the person's prompts, agents'
// replies, shown artifacts, and questions/answers) across every thread in
// threads/ and imported history in record/. Secrets are masked on output.
//   node search.mjs <words…>                              find across ground truth (person's words first, newest first)
//   node search.mjs --thread <id>                         read one thread's ground truth without tool noise
//   node search.mjs --since <when> [--until <when>]       read ground truth chronologically (24h, 7d, 2w, YYYY-MM-DD)
//   node search.mjs --since <when> --until <when> <words…>  keyword search restricted to a time window
import { mask } from './mask.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { recordDir, root, threadsDir } from './home.mjs';

const args = process.argv.slice(2);
const usageText = 'usage: node search.mjs [--since <when>] [--until <when>] [<words…>] | --thread <id>\n  <when>: 24h, 7d, 2w, or YYYY-MM-DD';
const usage = (code = 2) => { (code ? console.error : console.log)(usageText); process.exit(code); };
if (!args.length) usage();
if (args[0] === '--help' || args[0] === '-h') usage(0);

function parseTime(raw, endOfDay = false) {
  if (!raw) return NaN;
  const rel = /^(\d+)([hdw])$/i.exec(raw);
  if (rel) return Date.now() - Number(rel[1]) * { h: 36e5, d: 864e5, w: 7 * 864e5 }[rel[2].toLowerCase()];
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (day) return new Date(+day[1], +day[2] - 1, +day[3], ...(endOfDay ? [23, 59, 59, 999] : [0, 0, 0, 0])).getTime();
  return Date.parse(raw);
}

let threadRef = null, minT = -Infinity, maxT = Infinity;
const terms = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--help' || args[i] === '-h') usage(0);
  else if (args[i] === '--thread') threadRef = args[++i]?.replace(/\/$/, '') || usage();
  else if (args[i] === '--since') { minT = parseTime(args[++i], false); if (!Number.isFinite(minT)) usage(); }
  else if (args[i] === '--until') { maxT = parseTime(args[++i], true); if (!Number.isFinite(maxT)) usage(); }
  else terms.push(args[i]);
}
const hasWindow = minT !== -Infinity || maxT !== Infinity;
const inWindow = e => !hasWindow || (e.t >= minT && e.t <= maxT);

const stamp = t => t ? new Date(t).toLocaleString('sv').slice(0, 16) : '';
const short = (text, n = 600) => { text = mask(text); return resolveMoved(text.length > n ? text.slice(0, n) + '…' : text); };
const his = e => e.type === 'prompt' && !['limit', 'agent', 'welcome'].includes(e.from);
const shownLabel = e => [e.title, e.path ?? e.url].filter(Boolean).join(' — ');

// Old paths from previous machines (/home/olduser/...) or projects tidy moved from ~/workbench/ into ~/archive/:
// keep the verbatim text intact and append where the file or folder lives now.
const HOME_PATH = /(?:(?<![\w/])~\/|(?<![\w/:])\/(?:home|Users)\/[^/\s'"`<>)\]]+\/)[^\s'"`<>)\]]+/g;
const resolvedCache = new Map();
let archiveDirs = null;
function archiveRoots(home) {
  if (archiveDirs) return archiveDirs;
  const base = join(home, 'archive');
  let entries = [];
  try { entries = readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch {}
  const dated = entries.filter(n => /^workbench-\d{4}-\d{2}-\d{2}/.test(n)).sort().reverse().map(n => join(base, n));
  const other = entries.filter(n => !/^workbench-\d{4}-\d{2}-\d{2}/.test(n)).sort().reverse().map(n => join(base, n));
  return archiveDirs = [...dated, base, ...other];
}
function findMoved(raw) {
  if (resolvedCache.has(raw)) return resolvedCache.get(raw);
  const home = homedir();
  const full = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  let note = '';
  if (!existsSync(full)) {
    const rel = raw.startsWith('~/') ? raw.slice(2) : raw.replace(/^\/(?:home|Users)\/[^/]+\//, '');
    const same = join(home, rel);
    if (same !== full && existsSync(same)) note = ` [now: ${same}]`;
    else {
      const wb = /^workbench\/([^/]+)(?:\/(.*))?$/.exec(rel);
      if (wb) {
        const [, proj, rest = ''] = wb;
        const roots = [join(home, 'workbench'), ...archiveRoots(home)];
        const exact = roots.map(d => rest ? join(d, proj, rest) : join(d, proj)).find(p => p !== full && existsSync(p));
        if (exact) note = ` [now: ${exact}]`;
        else if (rest) {
          const folder = roots.map(d => join(d, proj)).find(p => existsSync(p));
          if (folder) note = ` [folder now: ${folder}]`;
        }
      } else {
        const inArchive = join(home, 'archive', rel);
        if (existsSync(inArchive)) note = ` [now: ${inArchive}]`;
      }
    }
  }
  resolvedCache.set(raw, note);
  return note;
}
const resolveMoved = text => text.replace(HOME_PATH, match => {
  const clean = match.replace(/[.,;:!?]+$/, ''), trail = match.slice(clean.length);
  return clean + findMoved(clean) + trail;
});

// Ground-truth events as { who, person, text } (null for tool steps, thinking, housekeeping).
function entryOf(e) {
  if (e.type === 'prompt' && e.from !== 'limit' && e.from !== 'welcome') {
    const text = (e.blocks ?? []).map(b => b.text ?? (b.path ? `[${b.type}: ${b.path}]` : `[${b.type}]`)).join('\n').trim();
    return text ? { who: e.from === 'agent' ? 'agent' : e.from === 'answer' ? 'answer' : 'person', person: his(e), text } : null;
  }
  if (e.type === 'message' && e.role === 'assistant' && e.text?.trim()) return { who: 'agent', person: false, text: e.text };
  if (e.type === 'shown') { const s = shownLabel(e); return s ? { who: 'shown', person: false, text: s } : null; }
  if (e.type === 'question.asked') {
    const text = (e.questions ?? []).map(q => q.question).filter(Boolean).join('; ');
    return text ? { who: 'asked', person: false, text } : null;
  }
  if (e.type === 'answered' && e.answer != null) return { who: 'answer', person: true, text: typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer) };
  return null;
}

// A line that does not parse is skipped alone, and said so: the rest of its log still counts.
// Well-formed exhaust lines (thinking, tool steps, usage, notices) are skipped before JSON.parse.
const EXHAUST = /"type":"(?:thinking|tool\.started|tool\.ended|usage|subagent\.started|subagent\.ended|job\.started|job\.ended|notice|compaction)"/;
const skipped = new Map();
function parseLog(raw, file) {
  const events = [];
  for (const l of raw.split('\n')) {
    if (!l) continue;
    if (l.charCodeAt(0) === 123 && l.charCodeAt(l.length - 1) === 125 && EXHAUST.test(l.slice(0, 120))) continue;
    try { events.push(JSON.parse(l)); } catch { skipped.set(file, (skipped.get(file) ?? 0) + 1); }
  }
  return events;
}
process.on('exit', () => {
  for (const [file, n] of skipped) console.error(`warning: skipped ${n} unreadable line${n === 1 ? '' : 's'} in ${relative(root, file)}`);
});
function readEvents(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch { return null; }
  return parseLog(raw, file);
}

function printGroundTruth(events, out = []) {
  for (const e of events) {
    if (!inWindow(e)) continue;
    const item = entryOf(e);
    if (!item) continue;
    out.push(`${stamp(e.t)}  ${item.who}:\n  ${resolveMoved(mask(item.text)).replaceAll('\n', '\n  ')}`);
  }
  return out;
}

// Mode 1: read one thread's ground truth cleanly.
if (threadRef) {
  const candidates = threadRef.includes('/') ? [join(root, threadRef, 'log.jsonl')] : [join(threadsDir, threadRef, 'log.jsonl'), join(recordDir, threadRef, 'log.jsonl')];
  const file = candidates.find(f => existsSync(f));
  const events = file && readEvents(file);
  if (!events) { console.error(`no thread ${threadRef}`); process.exit(1); }
  const out = [`=== ${relative(root, join(file, '..'))} ===`];
  printGroundTruth(events, out);
  process.stdout.write(out.join('\n') + '\n');
} else if (!terms.length) {
  // Mode 2: read ground truth chronologically across all threads in a time window.
  if (!hasWindow) usage();
  const threads = [];
  for (const dir of [threadsDir, recordDir]) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = join(dir, name, 'log.jsonl');
      if (Number.isFinite(minT)) { try { if (statSync(file).mtimeMs < minT) continue; } catch { continue; } }
      const events = readEvents(file);
      if (!events) continue;
      const matched = events.filter(e => inWindow(e) && entryOf(e));
      if (matched.length) threads.push({ where: relative(root, join(dir, name)), t: matched[0].t, events: matched });
    }
  }
  threads.sort((a, b) => a.t - b.t);
  const out = [];
  for (const th of threads) {
    out.push(`=== ${th.where} ===`);
    printGroundTruth(th.events, out);
  }
  if (out.length) process.stdout.write(out.join('\n') + '\n');
} else {
  // Mode 3: keyword search across all ground truth (person's words first, newest first).
  const escape = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Each word matches at the start of a word: "pear" finds "pears", not "appeared".
  const words = terms.map(w => new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}`, 'iu'));
  // A log without every word anywhere in it (as JSON writes it) is not parsed.
  // Non-Unicode /i is much faster in V8 for ASCII terms.
  const literals = terms.map(w => JSON.stringify(w).slice(1, -1));
  const anywhere = literals.map(lit => new RegExp(escape(lit), /^[\x00-\x7f]*$/.test(lit) ? 'i' : 'iu'));
  const LIMIT = 20;

  // When ripgrep is installed, let it pre-filter candidate files across threads/ and record/ in parallel (~9ms vs reading 75MB).
  const dirs = [threadsDir, recordDir].filter(d => existsSync(d));
  let files = null;
  const best = [...literals].sort((a, b) => b.length - a.length)[0];
  if (dirs.length && best && /^[\x20-\x7e]+$/.test(best)) {
    try {
      const out = execFileSync('rg', ['-ilF', '--no-ignore', '--hidden', '--glob', 'log.jsonl', '--', best, ...dirs], { encoding: 'utf8', maxBuffer: 10e6, stdio: ['ignore', 'pipe', 'ignore'] });
      files = out ? out.trim().split('\n').filter(Boolean) : [];
    } catch (e) {
      if (e.status === 1) files = []; // ripgrep ran and found zero matches
    }
  }
  if (!files) {
    files = [];
    for (const dir of dirs) {
      let names = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const name of names) files.push(join(dir, name, 'log.jsonl'));
    }
  }

  // Sort candidate files newest-first so common words can stop early once LIMIT recent person-hits are newer than older files.
  const ranked = [];
  for (const file of files) {
    try {
      const mtimeMs = statSync(file).mtimeMs;
      if (Number.isFinite(minT) && mtimeMs < minT) continue;
      ranked.push({ file, mtimeMs });
    } catch {}
  }
  ranked.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const hits = [];
  let personCount = 0, cutoffT = -Infinity, skippedOlder = 0;
  for (const { file, mtimeMs } of ranked) {
    if (personCount >= LIMIT && mtimeMs + 864e5 < cutoffT) { skippedOlder++; continue; }
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch { continue; }
    if (!anywhere.every(w => w.test(raw))) continue;
    const events = parseLog(raw, file);
    const where = relative(root, join(file, '..'));
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!inWindow(e)) continue;
      const item = entryOf(e);
      if (!item || !words.every(w => w.test(item.text))) continue;
      // A prompt's reply is the last message of its turn (plus any shown artifacts); an agent message's is the next prompt.
      let reply = null;
      const shown = [];
      for (let j = i + 1; j < events.length; j++) {
        const next = events[j];
        if (item.person && next.type === 'shown') shown.push(shownLabel(next));
        if (item.person && next.type === 'message' && next.role === 'assistant') reply = next.text;
        if (item.person && next.type === 'turn.ended' && (reply || shown.length)) break;
        if (item.person && his(next) && (reply || shown.length)) break;
        if (!item.person && his(next)) { reply = entryOf(next)?.text ?? null; break; }
      }
      hits.push({ person: item.person, who: item.who, t: e.t, where, text: item.text, reply, shown });
      if (item.person) personCount++;
    }
    if (personCount >= LIMIT) {
      const pt = hits.filter(h => h.person).map(h => h.t).sort((a, b) => b - a);
      cutoffT = pt[LIMIT - 1] ?? -Infinity;
    }
  }
  hits.sort((a, b) => (b.person - a.person) || (b.t - a.t));
  const out = [];
  for (const h of hits.slice(0, LIMIT)) {
    out.push(`${stamp(h.t)}  ${h.where}  ${h.who}:`);
    out.push(`  ${short(h.text).replaceAll('\n', '\n  ')}`);
    for (const s of h.shown) out.push(`  [shown] ${short(s, 200)}`);
    if (h.reply) out.push(`  → ${short(h.reply, 300).replaceAll('\n', '\n    ')}`);
  }
  if (hits.length > LIMIT || skippedOlder) out.push(`(${hits.length > LIMIT ? `${hits.length - LIMIT}+` : 'more'} matches; add words to narrow)`);
  if (out.length) process.stdout.write(out.join('\n') + '\n');
}
