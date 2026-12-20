#!/usr/bin/env node
// Replays ground truth against memory search, offline and deterministically: no model, no network,
// and nothing written to the home it reads (the index is built in a temp folder over symlinks).
// It prints counts only, never anyone's words, so the report is safe to paste.
//   node tools/recall-check.mjs [--root <home>] [--sample <n>] [--words <n>] [--json] [--misses]
// Three questions:
//   recall      can a thing the person said be found again from its own distinctive words?
//   delegation  is a task handed to a child thread found again, named as its parent's, with the child's reply?
//   sources     who does each indexed row say it is from, and what cannot be traced?
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { entryOf, searchMemory } from '../memory.mjs';

const STOP = new Set('about after again also because been before being could does doing done from have here into just like make more most much need only other over please really should some than that thats their them then there these they thing think this those very want what when where which while will with would your youre'.split(' '));

// The few longest distinct words of a text: a query anyone could have typed, made the same way every run.
export function queryOf(text, n = 3) {
  const seen = new Set(), words = [];
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
    if (STOP.has(w) || seen.has(w) || w.length > 24) continue;
    seen.add(w); words.push(w);
  }
  if (words.length < n) return null;
  return words.map((w, i) => [w, i]).sort((a, b) => b[0].length - a[0].length || a[1] - b[1]).slice(0, n).map(x => x[0]);
}

function readHome(root) {
  const threads = [];
  let unreadable = 0, noMeta = 0;
  for (const kind of ['threads', 'record']) {
    let names = [];
    try { names = readdirSync(join(root, kind)).sort(); } catch { continue; }
    for (const name of names) {
      let raw;
      try { raw = readFileSync(join(root, kind, name, 'log.jsonl'), 'utf8'); } catch { continue; }
      let meta = null;
      try { meta = JSON.parse(readFileSync(join(root, kind, name, 'meta.json'), 'utf8')); } catch { noMeta++; }
      const events = [];
      for (const l of raw.split('\n')) { if (l) try { events.push(JSON.parse(l)); } catch { unreadable++; } }
      threads.push({ where: `${kind}/${name}`, id: name, kind, meta: meta ?? {}, events });
    }
  }
  return { threads, unreadable, noMeta };
}

export function recallCheck({ root, sample = 200, words = 3 } = {}) {
  const { threads, unreadable, noMeta } = readHome(root);
  const ids = new Set(threads.filter(t => t.kind === 'threads').map(t => t.id));

  // sources: every indexed row by who it is from, and the links that cannot be followed.
  const sources = {}, said = [], children = [];
  let shown = 0, shownGone = 0, kept = 0, sentUnnamed = 0, noHeader = 0, orphans = 0, attempts = 0, links = 0;
  for (const th of threads) {
    const parent = th.kind === 'threads' && typeof th.meta.parent === 'string' ? th.meta.parent : null;
    if (parent && !ids.has(parent)) orphans++;
    let first = null;
    for (const e of th.events) {
      if (e.type === 'tool.started' && /thread_message$/.test(e.name ?? '')) attempts++;
      if (e.type === 'sent') links++;
      if (/^(thinking|tool\.|usage|subagent\.|job\.|notice|compaction)/.test(e.type ?? '')) continue;
      const item = entryOf(e);
      if (!item) continue;
      const kind = item.who.replace(/^(from (?:parent|thread)) .*/, '$1');
      sources[kind] = (sources[kind] ?? 0) + 1;
      if (item.who === 'from agent') sentUnnamed++;
      if (item.sent && !first) first = { e, item };
      if (e.type === 'shown' && e.path) {
        shown++;
        if (!existsSync(e.path.replace(/^~(?=\/)/, homedir()))) {
          shownGone++;
          if (e.kept && existsSync(join(root, th.where, 'shown', basename(e.kept)))) kept++;
        }
      }
      if (item.who === 'person') said.push({ where: th.where, t: Number(e.t) || 0, text: item.text });
    }
    if (parent) {
      if (first && first.item.who !== `from parent ${parent}`) noHeader++;
      children.push({ where: th.where, parent, first });
    }
  }

  // The index lives beside symlinks to the logs, so the home being checked is only ever read.
  const scratch = mkdtempSync(join(tmpdir(), 'blank-recall-'));
  try {
    for (const kind of ['threads', 'record']) if (existsSync(join(root, kind))) symlinkSync(join(root, kind), join(scratch, kind));
    mkdirSync(join(scratch, 'cache'), { recursive: true });
    const find = (terms, where, t) => {
      const hits = searchMemory({ root: scratch, terms, limit: 20 }).hits ?? [];
      const at = hits.findIndex(h => h.where === where && h.t === t);
      return { at, hit: hits[at] ?? null };
    };

    // recall: an even, fixed spread of what the person said, each looked up by its own longest words.
    const eligible = said.map(s => ({ ...s, terms: queryOf(s.text, words) })).filter(s => s.terms);
    const step = Math.max(1, Math.floor(eligible.length / Math.max(1, sample)));
    const picked = eligible.filter((_, i) => i % step === 0).slice(0, sample);
    const recall = { words, asked: picked.length, at1: 0, at5: 0, at20: 0, mislabeled: 0 };
    const misses = [];
    for (const s of picked) {
      const { at, hit } = find(s.terms, s.where, s.t);
      if (at === 0) recall.at1++;
      if (at >= 0 && at < 5) recall.at5++;
      if (at >= 0) recall.at20++; else misses.push({ where: s.where, t: s.t });
      if (hit && !(hit.person && hit.who === 'person')) recall.mislabeled++;
    }

    // delegation: each child thread's first task, looked up by its own words (the server's header left out).
    const delegation = { children: children.length, asked: 0, found: 0, namesParent: 0, withReply: 0, orphans, noHeader };
    for (const c of children) {
      if (!c.first) continue;
      const body = c.first.item.text.split('\n\n').slice(1).join('\n\n') || c.first.item.text;
      const terms = queryOf(body, words);
      if (!terms) continue;
      delegation.asked++;
      const t = Number(c.first.e.t) || 0;
      const { at, hit } = find(terms, c.where, t);
      if (at < 0) { misses.push({ where: c.where, t, delegated: true }); continue; }
      delegation.found++;
      if (hit.parent === c.parent && !hit.person && hit.who.startsWith('from ')) delegation.namesParent++;
      if (hit.hasReply) delegation.withReply++;
    }

    return {
      logs: threads.length, unreadableLines: unreadable, withoutMeta: noMeta,
      recall, delegation,
      sources: { rows: sources, unnamedSenders: sentUnnamed, threadMessageCalls: attempts, deliveryLinks: links, shown, shownGoneFromRecordedPath: shownGone, keptCopies: kept },
      misses,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const pct = (a, b) => b ? `${a}/${b} (${Math.round(100 * a / b)}%)` : '0/0';
export function report(r) {
  const s = r.sources;
  return [
    `logs read: ${r.logs} (${r.unreadableLines} unreadable lines, ${r.withoutMeta} without meta.json)`,
    `recall of the person's own words, by their ${r.recall.words} longest words: top 1 ${pct(r.recall.at1, r.recall.asked)}, top 5 ${pct(r.recall.at5, r.recall.asked)}, top 20 ${pct(r.recall.at20, r.recall.asked)}; found but not labeled person: ${r.recall.mislabeled}`,
    `delegation: ${r.delegation.children} child threads; first task found ${pct(r.delegation.found, r.delegation.asked)}, named as its parent's ${pct(r.delegation.namesParent, r.delegation.found)}, with the child's reply ${pct(r.delegation.withReply, r.delegation.found)}; parent missing ${r.delegation.orphans}, first task without the server's header (parent known from meta.json alone) ${r.delegation.noHeader}`,
    `sources: ${Object.entries(s.rows).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `traceability: ${s.unnamedSenders} machine prompts without sender, ${s.threadMessageCalls} thread message calls, ${s.deliveryLinks} delivery links (new logs only), ${pct(s.shownGoneFromRecordedPath, s.shown)} shown files absent from recorded path (of those, ${s.keptCopies} kept in thread)`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node tools/recall-check.mjs [--root <home>] [--sample <n>] [--words <n>] [--json] [--misses]\n  Replays ground truth against memory search, offline. Reads only; prints counts, never words.\n  --misses also lists where and when (not what) each miss was said.');
    process.exit(0);
  }
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const root = opt('--root') ?? process.env.BLANK_HOME ?? join(homedir(), '.blank');
  const r = recallCheck({ root, sample: Math.max(1, Number(opt('--sample')) || 200), words: Math.max(1, Number(opt('--words')) || 3) });
  const { misses, ...counts } = r;
  if (args.includes('--json')) console.log(JSON.stringify(args.includes('--misses') ? r : counts, null, 2));
  else {
    console.log(report(r));
    if (args.includes('--misses')) for (const m of misses) console.log(`miss  ${m.where}  ${new Date(m.t).toISOString()}${m.delegated ? '  delegated' : ''}`);
  }
}
