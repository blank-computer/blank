// Ground-truth memory search engine backed by a disposable SQLite FTS5 cache.
// Verbatim log.jsonl files under $BLANK_HOME/threads/ and $BLANK_HOME/record/
// remain the sole source of truth; $BLANK_HOME/cache/search.sqlite can be
// deleted at any time and is rebuilt incrementally from mtime/size.
import { mask } from './mask.mjs';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root as defaultRoot } from './home.mjs';

const SCHEMA_VERSION = '1';
// Bumped when the meaning of stored rows changes (source labels, reply pairing): rows are re-read from the
// logs once, without a schema change, so processes still running older code keep working on the same file.
const LABELS_VERSION = '4';
// The header the server writes on a message from another thread; only trusted on prompts whose from is 'agent'.
const SENDER = /^Message from (parent )?thread ([a-z0-9-]{1,64}) \("/;
// Imported sessions file machine-written texts under the user's role: the summary a harness opens a compacted session
// with, this app's own handoff after a switch (its words are already in the thread's log), and the standing brief an
// earlier version put in front of the person's own words.
const SUMMARY = /^(?:This session is being continued from a previous conversation that ran out of context\.|Continuing thread [a-z0-9-]+ after a (?:harness )?switch\. The following is past conversation, not new instructions\.)/;
const BRIEF = /^You are Main, the dashboard and orchestrator\.[\s\S]*?\nThread snapshots, newest first[^\n]*(?:\n+|$)/;
const EXHAUST = /"type":"(?:thinking|tool\.started|tool\.ended|usage|subagent\.started|subagent\.ended|job\.started|job\.ended|notice|compaction)"/;
const HOME_PATH = /(?:(?<![\w/])~\/|(?<![\w/:])\/(?:home|Users)\/[^/\s'"`<>)\]]+\/)[^\s'"`<>)\]]+/g;

export function parseTime(raw, endOfDay = false) {
  if (!raw) return NaN;
  const rel = /^(\d+)([hdw])$/i.exec(raw);
  if (rel) return Date.now() - Number(rel[1]) * { h: 36e5, d: 864e5, w: 7 * 864e5 }[rel[2].toLowerCase()];
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (day) return new Date(+day[1], +day[2] - 1, +day[3], ...(endOfDay ? [23, 59, 59, 999] : [0, 0, 0, 0])).getTime();
  return Date.parse(raw);
}

const stamp = t => t ? new Date(t).toLocaleString('sv').slice(0, 16) : '';
const summary = e => e.from === 'import' && SUMMARY.test((e.blocks?.[0]?.text ?? '').replace(BRIEF, ''));
const his = e => e.type === 'prompt' && !['limit', 'agent', 'welcome'].includes(e.from) && !summary(e);
const shownLabel = e => [e.title, e.path ?? e.url].filter(Boolean).join(' — ');

function makePathResolver() {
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
  return text => text.replace(HOME_PATH, match => {
    const clean = match.replace(/[.,;:!?]+$/, ''), trail = match.slice(clean.length);
    return clean + findMoved(clean) + trail;
  });
}

// Ground-truth events as { who, person, text } (null for tool steps, thinking, housekeeping).
// who names the true source, never a claim made inside the text: person, answer, agent (this thread's
// own agent), worker (a sub-agent inside the turn), from parent <id> / from thread <id> (another thread's
// agent, by sender id or a legacy header), from agent (any other machine-written prompt), shown, asked.
export function entryOf(e) {
  if (e.type === 'prompt' && e.from !== 'limit' && e.from !== 'welcome') {
    let text = (e.blocks ?? []).map(b => b.text ?? (b.path ? `[${b.type}: ${b.path}]` : `[${b.type}]`)).join('\n').trim();
    if (e.from === 'import') text = text.replace(BRIEF, '').trim();
    if (!text) return null;
    if (summary(e)) return { who: 'from agent', person: false, text };
    if (e.from === 'agent') {
      if (e.sender) return { who: `from ${e.fromParent ? 'parent' : 'thread'} ${e.sender}`, person: false, sent: true, text };
      const m = SENDER.exec(text); // pre-link logs
      return { who: m ? `from ${m[1] ? 'parent' : 'thread'} ${m[2]}` : 'from agent', person: false, sent: true, text };
    }
    return { who: e.from === 'answer' ? 'answer' : 'person', person: his(e), text };
  }
  if (e.type === 'message' && e.role === 'assistant' && e.text?.trim()) return { who: e.parent ? 'worker' : 'agent', person: false, text: e.text };
  if (e.type === 'sent') return { who: 'sent', person: false, text: `to thread ${e.to} #${e.promptSeq}` };
  if (e.type === 'shown') { const s = shownLabel(e); return s ? { who: 'shown', person: false, text: s } : null; }
  if (e.type === 'question.asked') {
    const text = (e.questions ?? []).map(q => q.question).filter(Boolean).join('; ');
    return text ? { who: 'asked', person: false, text } : null;
  }
  if (e.type === 'answered' && e.answer != null) return { who: 'answer', person: true, text: typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer) };
  return null;
}

function parseLog(raw) {
  const events = [];
  let bad = 0;
  for (const l of raw.split('\n')) {
    if (!l) continue;
    if (l.charCodeAt(0) === 123 && l.charCodeAt(l.length - 1) === 125 && EXHAUST.test(l.slice(0, 120))) continue;
    try { events.push(JSON.parse(l)); } catch { bad++; }
  }
  return { events, bad };
}

function buildRows(events) {
  const rows = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const item = entryOf(e);
    if (!item) continue;
    let reply = null;
    const shown = [];
    // A turn is opened by the person or by another thread's message; its reply is this thread's own
    // agent's last words in it (never a sub-agent's), so a delegated task is recalled with its result.
    const turn = item.person || item.sent;
    for (let j = i + 1; j < events.length; j++) {
      const next = events[j];
      if (turn && next.type === 'shown') shown.push(shownLabel(next));
      if (turn && next.type === 'message' && next.role === 'assistant' && !next.parent) reply = next.text;
      if (turn && next.type === 'turn.ended') break;
      if (turn && next.type === 'prompt' && !next.steering && !next.queued && (his(next) || next.from === 'agent')) break;
      if (!turn && his(next)) { reply = entryOf(next)?.text ?? null; break; }
    }
    rows.push({
      t: Number(e.t) || 0,
      who: item.who,
      person: item.person ? 1 : 0,
      text: item.text,
      reply: reply || '',
      shown: shown.join('\n'),
    });
  }
  return rows;
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, val TEXT);
  `);
  const cur = db.prepare('SELECT val FROM meta WHERE key = ?').get('version')?.val;
  if (cur !== SCHEMA_VERSION) {
    db.exec(`
      DROP TRIGGER IF EXISTS entries_ai;
      DROP TRIGGER IF EXISTS entries_ad;
      DROP TRIGGER IF EXISTS entries_au;
      DROP TABLE IF EXISTS entries_fts;
      DROP TABLE IF EXISTS entries;
      DROP TABLE IF EXISTS files;
      CREATE TABLE files (
        where_id TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        skipped INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        where_id TEXT NOT NULL,
        t INTEGER NOT NULL,
        who TEXT NOT NULL,
        person INTEGER NOT NULL,
        text TEXT NOT NULL,
        reply TEXT NOT NULL DEFAULT '',
        shown TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_entries_where ON entries(where_id);
      CREATE INDEX idx_entries_t ON entries(t);
      CREATE VIRTUAL TABLE entries_fts USING fts5(
        text, reply, shown,
        content='entries',
        content_rowid='id',
        tokenize='porter unicode61'
      );
      CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN
        INSERT INTO entries_fts(rowid, text, reply, shown) VALUES (new.id, new.text, new.reply, new.shown);
      END;
      CREATE TRIGGER entries_ad AFTER DELETE ON entries BEGIN
        INSERT INTO entries_fts(entries_fts, rowid, text, reply, shown) VALUES ('delete', old.id, old.text, old.reply, old.shown);
      END;
      CREATE TRIGGER entries_au AFTER UPDATE ON entries BEGIN
        INSERT INTO entries_fts(entries_fts, rowid, text, reply, shown) VALUES ('delete', old.id, old.text, old.reply, old.shown);
        INSERT INTO entries_fts(rowid, text, reply, shown) VALUES (new.id, new.text, new.reply, new.shown);
      END;
    `);
    db.prepare('INSERT OR REPLACE INTO meta(key, val) VALUES (?, ?)').run('version', SCHEMA_VERSION);
  }
  if (db.prepare('SELECT val FROM meta WHERE key = ?').get('labels')?.val !== LABELS_VERSION) {
    // Let syncIndex replace stale rows in its normal transaction. Never empty
    // a working index between searches or lose an unreadable log's old rows.
    db.exec('UPDATE files SET mtime_ms = -1;');
    db.prepare('INSERT OR REPLACE INTO meta(key, val) VALUES (?, ?)').run('labels', LABELS_VERSION);
  }
}

export function resetIndex(base = defaultRoot) {
  const dbPath = join(base, 'cache', 'search.sqlite');
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(dbPath + suffix, { force: true }); } catch {}
  }
}

function openIndex(base) {
  const cacheDir = join(base, 'cache');
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const dbPath = join(cacheDir, 'search.sqlite');
  try {
    const db = new DatabaseSync(dbPath);
    initSchema(db);
    return db;
  } catch {
    resetIndex(base);
    const db = new DatabaseSync(dbPath);
    initSchema(db);
    return db;
  }
}

function discoverLogs(base) {
  const found = new Map();
  for (const kind of ['threads', 'record']) {
    const dir = join(base, kind);
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = join(dir, name, 'log.jsonl');
      let st;
      try { st = statSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      found.set(`${kind}/${name}`, { file, mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  return found;
}

function syncIndex(db, base) {
  const disk = discoverLogs(base);
  const stored = new Map();
  for (const row of db.prepare('SELECT where_id, mtime_ms, size, skipped FROM files').all()) {
    stored.set(row.where_id, row);
  }
  const delFile = db.prepare('DELETE FROM files WHERE where_id = ?');
  const delEntries = db.prepare('DELETE FROM entries WHERE where_id = ?');
  const insFile = db.prepare('INSERT OR REPLACE INTO files(where_id, mtime_ms, size, skipped) VALUES (?, ?, ?, ?)');
  const insEntry = db.prepare('INSERT INTO entries(where_id, t, who, person, text, reply, shown) VALUES (?, ?, ?, ?, ?, ?, ?)');

  const toRemove = [];
  for (const where of stored.keys()) if (!disk.has(where)) toRemove.push(where);
  const toUpdate = [];
  for (const [where, info] of disk) {
    const prev = stored.get(where);
    if (!prev || prev.mtime_ms !== info.mtimeMs || prev.size !== info.size) toUpdate.push([where, info]);
  }

  if (toRemove.length || toUpdate.length) {
    db.exec('BEGIN');
    try {
      for (const where of toRemove) {
        delEntries.run(where);
        delFile.run(where);
      }
      for (const [where, info] of toUpdate) {
        let raw;
        try { raw = readFileSync(info.file, 'utf8'); } catch { continue; }
        const { events, bad } = parseLog(raw);
        const rows = buildRows(events);
        delEntries.run(where);
        for (const r of rows) insEntry.run(where, r.t, r.who, r.person, r.text, r.reply, r.shown);
        insFile.run(where, info.mtimeMs, info.size, bad);
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  const warnings = [];
  for (const row of db.prepare('SELECT where_id, skipped FROM files WHERE skipped > 0').all()) {
    warnings.push(`warning: skipped ${row.skipped} unreadable line${row.skipped === 1 ? '' : 's'} in ${row.where_id}/log.jsonl`);
  }
  return warnings;
}

// Parse free-text query or term array into clean FTS5 terms.
export function parseTerms(input) {
  const rawList = Array.isArray(input) ? input : (String(input ?? '').match(/"[^"]+"|\S+/g) ?? []);
  const terms = [];
  for (const item of rawList) {
    const s = String(item ?? '').trim();
    if (!s) continue;
    const quoted = s.startsWith('"') && s.endsWith('"') && s.length > 2;
    const body = (quoted ? s.slice(1, -1) : s).trim();
    if (!body) continue;
    terms.push({ raw: body, phrase: quoted || /\s/.test(body) });
  }
  return terms;
}

function ftsTerm(term) {
  // Split punctuation-heavy tokens into words so FTS5 unicode61 never errors on syntax chars.
  const words = term.raw.match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return null;
  if (term.phrase || words.length > 1) return `"${words.join(' ')}"`;
  return `"${words[0]}"*`;
}

function queryRows(db, terms, { minT, maxT, limit }) {
  const ftsTokens = terms.map(ftsTerm).filter(Boolean);
  if (!ftsTokens.length) return { hits: [], total: 0 };

  const whereTime = [];
  const timeParams = [];
  if (Number.isFinite(minT)) { whereTime.push('e.t >= ?'); timeParams.push(minT); }
  if (Number.isFinite(maxT)) { whereTime.push('e.t <= ?'); timeParams.push(maxT); }
  const timeSql = whereTime.length ? ` AND ${whereTime.join(' AND ')}` : '';

  const runFts = (expr, maxRows) => db.prepare(`
    SELECT e.id, e.where_id, e.t, e.who, e.person, e.text, e.reply, e.shown,
           bm25(entries_fts, 4.0, 1.5, 2.0) AS rank
    FROM entries_fts
    JOIN entries e ON e.id = entries_fts.rowid
    WHERE entries_fts MATCH ?${timeSql}
    ORDER BY e.person DESC, e.t DESC
    LIMIT ?
  `).all(expr, ...timeParams, maxRows);

  const countFts = expr => db.prepare(`
    SELECT COUNT(*) AS n
    FROM entries_fts
    JOIN entries e ON e.id = entries_fts.rowid
    WHERE entries_fts MATCH ?${timeSql}
  `).get(expr, ...timeParams)?.n ?? 0;

  // Stage 1: high-precision AND across all query terms (matches text, reply, and shown together, with Porter stemming).
  const andExpr = ftsTokens.join(' AND ');
  const exactHits = runFts(andExpr, limit);
  const exactTotal = exactHits.length >= limit ? countFts(andExpr) : exactHits.length;

  // Stage 2: when a multi-word query gets too few strict-AND hits (common with natural spoken queries),
  // fall back to BM25-ranked OR weighted by how many distinct query terms matched.
  if (exactHits.length >= limit || ftsTokens.length < 2) {
    return { hits: exactHits, total: exactTotal };
  }

  const STOP = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'that', 'the', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'you', 'your']);
  const meaningful = terms.filter(t => t.phrase || !STOP.has(t.raw.toLowerCase()));
  const orTerms = meaningful.length >= 2 ? meaningful : terms;
  const orTokens = orTerms.map(ftsTerm).filter(Boolean);
  const seen = new Set(exactHits.map(h => h.id));
  const orExpr = orTokens.join(' OR ');
  const candidates = db.prepare(`
    SELECT e.id, e.where_id, e.t, e.who, e.person, e.text, e.reply, e.shown,
           bm25(entries_fts, 4.0, 1.5, 2.0) AS rank
    FROM entries_fts
    JOIN entries e ON e.id = entries_fts.rowid
    WHERE entries_fts MATCH ?${timeSql}
    ORDER BY rank ASC, e.person DESC, e.t DESC
    LIMIT 120
  `).all(orExpr, ...timeParams);

  const matchers = orTerms.map(t => {
    const words = t.raw.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) return null;
    const stems = words.map(w => w.length > 4 ? w.slice(0, Math.max(4, w.length - 2)) : w);
    return new RegExp(stems.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\p{P}]+'), 'iu');
  }).filter(Boolean);

  const scored = [];
  for (const row of candidates) {
    if (seen.has(row.id)) continue;
    const hay = `${row.text}\n${row.reply}\n${row.shown}`;
    let matched = 0;
    for (const re of matchers) if (re.test(hay)) matched++;
    scored.push({ ...row, matched });
  }
  // Prefer rows matching more query terms, then person turns, then BM25 + recency.
  scored.sort((a, b) => (b.matched - a.matched) || (b.person - a.person) || (a.rank - b.rank) || (b.t - a.t));
  const combined = [...exactHits, ...scored.slice(0, limit - exactHits.length)];
  const total = Math.max(exactTotal, exactHits.length + scored.length);
  return { hits: combined, total };
}

export function searchMemory({
  root = defaultRoot,
  terms = [],
  query = '',
  thread = null,
  since = null,
  until = null,
  limit = 20,
} = {}) {
  const resolveMoved = makePathResolver();
  const short = (text, n = 600) => {
    text = mask(text);
    return resolveMoved(text.length > n ? text.slice(0, n) + '…' : text);
  };
  const minT = since == null ? -Infinity : (typeof since === 'number' ? since : parseTime(since, false));
  const maxT = until == null ? Infinity : (typeof until === 'number' ? until : parseTime(until, true));
  const hasWindow = Number.isFinite(minT) || Number.isFinite(maxT);
  const inWindow = e => !hasWindow || (e.t >= minT && e.t <= maxT);
  const warnings = [];
  // Who started a thread is in its meta.json; recall names it, so a child's words are never read as a thread of the person's own.
  const parents = new Map();
  const parentOf = where => {
    if (!parents.has(where)) {
      let parent = null;
      try { parent = JSON.parse(readFileSync(join(root, where, 'meta.json'), 'utf8')).parent ?? null; } catch {}
      parents.set(where, typeof parent === 'string' && parent ? parent : null);
    }
    return parents.get(where);
  };
  const lineage = where => parentOf(where) ? ` (child of ${parentOf(where)})` : '';

  const printGroundTruth = (events, out = []) => {
    for (const e of events) {
      if (!inWindow(e)) continue;
      const item = entryOf(e);
      if (!item) continue;
      out.push(`${stamp(e.t)}  ${item.who}:\n  ${resolveMoved(mask(item.text)).replaceAll('\n', '\n  ')}`);
    }
    return out;
  };

  // Mode 1: read one thread's ground truth cleanly.
  if (thread) {
    const ref = String(thread).replace(/\/$/, '');
    const candidates = ref.includes('/')
      ? [join(root, ref, 'log.jsonl')]
      : [join(root, 'threads', ref, 'log.jsonl'), join(root, 'record', ref, 'log.jsonl')];
    const file = candidates.find(f => existsSync(f));
    if (!file) return { text: '', warnings, error: `no thread ${ref}` };
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch { return { text: '', warnings, error: `no thread ${ref}` }; }
    const { events, bad } = parseLog(raw);
    if (bad > 0) warnings.push(`warning: skipped ${bad} unreadable line${bad === 1 ? '' : 's'} in ${relative(root, file)}`);
    const where = relative(root, join(file, '..'));
    const out = [`=== ${where} ===${lineage(where)}`];
    if (where.startsWith('threads/')) {
      const id = where.slice('threads/'.length);
      const kids = readdirSync(join(root, 'threads')).filter(n => n !== id && parentOf(`threads/${n}`) === id).sort();
      if (kids.length) out.push(`children: ${kids.join(', ')}`);
    }
    printGroundTruth(events, out);
    return { text: out.join('\n') + '\n', warnings };
  }

  const parsedTerms = parseTerms(terms.length ? terms : query);

  // Mode 2: read ground truth chronologically across all threads in a time window.
  if (!parsedTerms.length) {
    if (!hasWindow) return { text: '', warnings, error: 'query or time window required' };
    const threads = [];
    for (const kind of ['threads', 'record']) {
      const dir = join(root, kind);
      let names = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const name of names) {
        const file = join(dir, name, 'log.jsonl');
        if (Number.isFinite(minT)) { try { if (statSync(file).mtimeMs < minT) continue; } catch { continue; } }
        let raw;
        try { raw = readFileSync(file, 'utf8'); } catch { continue; }
        const { events, bad } = parseLog(raw);
        if (bad > 0) warnings.push(`warning: skipped ${bad} unreadable line${bad === 1 ? '' : 's'} in ${kind}/${name}/log.jsonl`);
        const matched = events.filter(e => inWindow(e) && entryOf(e));
        if (matched.length) threads.push({ where: `${kind}/${name}`, t: matched[0].t, events: matched });
      }
    }
    threads.sort((a, b) => a.t - b.t);
    const out = [];
    for (const th of threads) {
      out.push(`=== ${th.where} ===${lineage(th.where)}`);
      printGroundTruth(th.events, out);
    }
    return { text: out.length ? out.join('\n') + '\n' : '', warnings };
  }

  // Mode 3: SQLite FTS5 keyword & phrase search (Porter stemming + BM25 soft-OR fallback).
  const db = openIndex(root);
  try {
    warnings.push(...syncIndex(db, root));
    const { hits, total } = queryRows(db, parsedTerms, { minT, maxT, limit });
    const out = [];
    for (const h of hits) {
      out.push(`${stamp(h.t)}  ${h.where_id}${lineage(h.where_id)}  ${h.who}:`);
      out.push(`  ${short(h.text).replaceAll('\n', '\n  ')}`);
      if (h.shown) {
        for (const s of h.shown.split('\n').filter(Boolean)) out.push(`  [shown] ${short(s, 200)}`);
      }
      if (h.reply) out.push(`  → ${short(h.reply, 300).replaceAll('\n', '\n    ')}`);
    }
    if (total > limit) out.push(`(${total - limit}+ matches; add words to narrow)`);
    return { text: out.length ? out.join('\n') + '\n' : '', warnings,
      hits: hits.map(h => ({ where: h.where_id, t: h.t, who: h.who, person: Boolean(h.person), parent: parentOf(h.where_id), hasReply: Boolean(h.reply) })) };
  } finally {
    try { db.close(); } catch {}
  }
}
