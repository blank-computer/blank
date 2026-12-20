// State: a folder of plain Markdown files, and the graph derived from them on every read.
//
//   <root>/principles.md
//   <root>/projects/<slug>.md
//   <root>/people/<slug>.md
//   <root>/threads/<id>.md      working context of one thread (project: <slug> in its header)
//   <root>/layout.json          canvas-only places: { "project:blank": [0, 0.6] }
//
// A node is its file. There is no graph file, no revision counter and no log: edges, backlinks and `rev` are worked
// out from the files, layout.json and the live threads each time they are asked for.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const WEEK = 7 * 24 * 60 * 60 * 1000;
export const STATUSES = ['active', 'paused', 'done'];
export const PRINCIPLES_POS = [0, 3];
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const THREAD = /^[A-Za-z0-9][\w-]{0,63}$/;

export const hash = text => createHash('sha256').update(String(text)).digest('hex');
export const slugify = s => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);

// A stale write, a bad id, a missing node: each carries the HTTP status the route answers with.
export class StateError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

// ---------------------------------------------------------------------------------------------------------------
// Ids: 'project:<slug>', 'person:<slug>', 'thread:<id>', 'principles'.
export function parseId(id) {
  const s = String(id ?? '');
  if (s === 'principles') return { id: s, kind: 'principles', name: null };
  const at = s.indexOf(':'), kind = s.slice(0, at), name = s.slice(at + 1);
  if ((kind === 'project' || kind === 'person') && SLUG.test(name)) return { id: s, kind, name };
  if (kind === 'thread' && THREAD.test(name)) return { id: s, kind, name };
  return null;
}
const need = id => parseId(id) ?? (() => { throw new StateError(400, `not a State id: ${String(id).slice(0, 80)}`); })();

// ---------------------------------------------------------------------------------------------------------------
// The header. Small on purpose: `key: value` lines, lists as [a, b] (or YAML dashes, since people write those too).
const HEAD = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;
const unquote = s => { const t = s.trim(); return /^(".*"|'.*')$/.test(t) ? t.slice(1, -1) : t; };
const listOf = v => Array.isArray(v) ? v.map(String).filter(Boolean) : v == null || v === '' ? [] : [String(v)];

export function parse(text) {
  const src = String(text ?? ''), m = HEAD.exec(src), meta = {};
  if (m) {
    let key = null;
    for (const line of m[1].split(/\r?\n/)) {
      const item = /^\s*-\s+(.*)$/.exec(line);
      if (item && key) { (Array.isArray(meta[key]) ? meta[key] : (meta[key] = [])).push(unquote(item[1])); continue; }
      const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
      if (!kv) continue;
      key = kv[1];
      const v = kv[2].trim();
      if (v === '') meta[key] = '';
      else if (v.startsWith('[') && v.endsWith(']')) meta[key] = v.slice(1, -1).split(',').map(unquote).filter(Boolean);
      else meta[key] = unquote(v);
    }
  }
  const body = m ? src.slice(m[0].length) : src;
  const first = body.split(/\r?\n/).find(l => l.trim()) ?? '';
  const note = first.trim().replace(/^#+\s*/, '').slice(0, 200);
  const status = STATUSES.includes(String(meta.status ?? '').toLowerCase()) ? String(meta.status).toLowerCase() : 'active';
  return {
    meta, body, note, status,
    title: typeof meta.title === 'string' && meta.title ? meta.title : null,
    links: listOf(meta.links), sources: listOf(meta.sources),
    project: typeof meta.project === 'string' && meta.project ? meta.project.replace(/^project:/, '') : null,
  };
}

const fmt = v => Array.isArray(v) ? `[${v.join(', ')}]` : String(v);
// One header key set (or, with null, removed); every other line of the file is left exactly as it was.
export function setMeta(text, key, value) {
  const src = String(text ?? ''), m = HEAD.exec(src);
  const line = value == null ? null : `${key}: ${fmt(value)}`;
  if (!m) return line ? `---\n${line}\n---\n${src}` : src;
  const lines = m[1].split(/\r?\n/), out = [];
  let done = false;
  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`^${key}\\s*:`).test(lines[i])) {
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) i++; // its YAML dash items go with it
      if (line && !done) out.push(line);
      done = true;
    } else out.push(lines[i]);
  }
  if (line && !done) out.push(line);
  return `---\n${out.join('\n')}\n---\n${src.slice(m[0].length)}`;
}

export const template = ({ kind, title, note = '' }) => kind === 'thread'
  ? `---\ntitle: ${title}\nsources: []\n---\n${note}\n`
  : `---\ntitle: ${title}\nstatus: active\nlinks: []\nsources: []\n---\n${note}\n`;

// ---------------------------------------------------------------------------------------------------------------
// Placement: the next free place on a slow spiral out from the centre. The same layout always gives the same place.
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
export function spiralSlot(k) {
  const r = 1.5 * Math.sqrt(k), a = k * GOLDEN;
  return [Math.round(r * Math.cos(a) * 100) / 100, Math.round(r * Math.sin(a) * 100) / 100];
}
export function nextFree(taken, gap = 1.2) {
  for (let k = 0; ; k++) {
    const [x, y] = spiralSlot(k);
    if (taken.every(([tx, ty]) => Math.hypot(tx - x, ty - y) >= gap)) return [x, y];
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Writes. One at a time per file, to a temp name in the same folder and then renamed over the real one.
const queues = new Map();
function locked(paths, fn) {
  const keys = [...new Set(paths)].sort();
  const run = async () => fn();
  const next = Promise.all(keys.map(k => queues.get(k) ?? Promise.resolve())).then(run, run);
  const settled = next.catch(() => {});
  for (const k of keys) {
    queues.set(k, settled);
    settled.then(() => { if (queues.get(k) === settled) queues.delete(k); });
  }
  return next;
}
export function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  try { writeFileSync(tmp, text); renameSync(tmp, path); }
  catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}
const read = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const mtime = path => { try { return Math.round(statSync(path).mtimeMs); } catch { return 0; } };

// ---------------------------------------------------------------------------------------------------------------
// Live threads, as blank's threads() gives them.
const isWaiting = t => (Array.isArray(t.asked) && t.asked.length > 0) || Boolean(t.blocked);
const lastAt = t => Number(t.last?.t ?? t.created ?? 0) || 0;
const doingText = t => typeof t.doing === 'string' ? t.doing : t.doing?.text ? String(t.doing.text).slice(0, 120) : null;

export function createState(root) {
  const dirs = { project: join(root, 'projects'), person: join(root, 'people'), thread: join(root, 'threads') };
  const layoutPath = join(root, 'layout.json');
  const pathOf = id => {
    const p = need(id);
    return p.kind === 'principles' ? join(root, 'principles.md') : join(dirs[p.kind], `${p.name}.md`);
  };
  const names = kind => { try { return readdirSync(dirs[kind]).filter(f => f.endsWith('.md') && !f.startsWith('.')).map(f => f.slice(0, -3)).filter(n => parseId(`${kind}:${n}`)).sort(); } catch { return []; } };

  function readLayout() {
    try {
      const raw = JSON.parse(readFileSync(layoutPath, 'utf8')), out = {};
      for (const [id, p] of Object.entries(raw ?? {})) if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) out[id] = [p[0], p[1]];
      return out;
    } catch { return {}; }
  }
  const saveLayout = layout => atomicWrite(layoutPath, `{\n${Object.entries(layout).sort(([a], [b]) => a < b ? -1 : 1).map(([id, p]) => `  ${JSON.stringify(id)}: [${p[0]}, ${p[1]}]`).join(',\n')}\n}\n`);

  // Every project and person without a place is given one, once, and it is saved. Nothing that has a place moves.
  async function place(ids) {
    const missing = l => ids.filter(id => !l[id]).sort((a, b) => Number(a.startsWith('person:')) - Number(b.startsWith('person:')) || (a < b ? -1 : 1)); // projects first, from the centre out
    if (!missing(readLayout()).length) return readLayout();
    return locked([layoutPath], () => {
      const layout = readLayout(), todo = missing(layout);
      if (!todo.length) return layout;
      const taken = [...Object.values(layout)];
      if (!layout.principles) taken.push(PRINCIPLES_POS);
      for (const id of todo) { layout[id] = nextFree(taken); taken.push(layout[id]); }
      saveLayout(layout);
      return layout;
    });
  }

  // The files, read once: what each says of itself, and which project each thread file names.
  function files() {
    const docs = new Map();
    for (const kind of ['project', 'person']) for (const name of names(kind)) {
      const path = join(dirs[kind], `${name}.md`), text = read(path);
      if (text != null) docs.set(`${kind}:${name}`, { id: `${kind}:${name}`, kind, name, at: mtime(path), ...parse(text) });
    }
    const assigned = new Map(); // thread id -> 'project:<slug>'
    for (const name of names('thread')) {
      const slug = parse(read(join(dirs.thread, `${name}.md`)) ?? '').project;
      if (slug && docs.has(`project:${slug}`)) assigned.set(name, `project:${slug}`);
    }
    return { docs, assigned };
  }
  // A link written on either end counts once. Only between projects and people that exist.
  function edgesOf(docs) {
    const seen = new Map();
    for (const d of docs.values()) for (const to of d.links) {
      const other = parseId(to)?.id;
      if (!other || other === d.id || !docs.has(other)) continue;
      const pair = [d.id, other].sort();
      seen.set(pair.join(' '), pair);
    }
    return [...seen.keys()].sort().map(k => seen.get(k));
  }
  const neighbours = (edges, id) => edges.filter(e => e.includes(id)).map(([a, b]) => a === id ? b : a);

  // Sub-threads are rolled into the top thread they work for; what is left is what the person would recognise.
  function live(threads, assigned, now) {
    const byId = new Map(threads.map(t => [t.id, t]));
    const top = t => { const seen = new Set(); let c = t; while (c.parent && byId.has(c.parent) && !seen.has(c.id)) { seen.add(c.id); c = byId.get(c.parent); } return c; };
    const kids = new Map();
    for (const t of threads) if (t.parent && !t.archived) { const p = top(t); if (p !== t) (kids.get(p.id) ?? kids.set(p.id, []).get(p.id)).push(t); }
    return threads.filter(t => !t.parent || !byId.has(t.parent)).map(t => {
      const under = kids.get(t.id) ?? [], workers = under.filter(k => k.busy).length;
      const state = !t.archived && (isWaiting(t) || under.some(isWaiting)) ? 'waiting' : t.busy ? 'working' : 'idle';
      const at = Math.max(lastAt(t), ...under.map(lastAt));
      const past = Boolean(t.archived) || (state === 'idle' && !workers && now - at > WEEK);
      return { id: t.id, title: t.title || `Thread ${t.id}`, of: assigned.get(t.id) ?? null, state, at, workers, past, doing: state === 'working' ? doingText(t) : null, under };
    });
  }

  async function graph(threads = [], now = Date.now()) {
    const { docs, assigned } = files();
    const layout = await place([...docs.keys()]);
    const edges = edgesOf(docs), tops = live(threads, assigned, now);
    const tally = new Map();
    for (const t of tops) if (t.of) {
      const c = tally.get(t.of) ?? tally.set(t.of, { working: 0, waiting: 0, past: 0, at: 0 }).get(t.of);
      if (t.past) c.past++; else if (t.state !== 'idle') c[t.state]++;
      c.at = Math.max(c.at, t.at);
    }
    const nodes = [];
    const projectAt = new Map();
    for (const d of docs.values()) if (d.kind === 'project') {
      const c = tally.get(d.id) ?? { working: 0, waiting: 0, past: 0, at: 0 }, at = c.at || d.at;
      projectAt.set(d.id, at);
      nodes.push({ id: d.id, kind: 'project', title: d.title ?? d.name, note: d.note, status: d.status, pos: layout[d.id], at, working: c.working, waiting: c.waiting, past: c.past });
    }
    for (const d of docs.values()) if (d.kind === 'person') {
      const at = Math.max(0, ...neighbours(edges, d.id).map(n => projectAt.get(n) ?? 0)) || d.at;
      nodes.push({ id: d.id, kind: 'person', title: d.title ?? d.name, note: d.note, pos: layout[d.id], at });
    }
    nodes.push({ id: 'principles', kind: 'principles', title: 'Principles', pos: layout.principles ?? PRINCIPLES_POS });
    for (const t of tops) if (!t.past) nodes.push({
      id: `thread:${t.id}`, kind: 'thread', title: t.title, of: t.of, state: t.state,
      ...(t.doing ? { doing: t.doing } : {}), ...(t.workers ? { workers: t.workers } : {}), at: t.at,
    });
    const rev = hash(JSON.stringify([nodes, edges])).slice(0, 12);
    return { rev, nodes, edges };
  }

  const order = { waiting: 0, working: 1, idle: 2 };
  const row = t => ({ id: t.id, title: t.title, state: t.state, at: t.at, ...(t.workers ? { workers: t.workers } : {}), ...(t.past ? { past: true } : {}) });
  const sortRows = list => list.sort((a, b) => Number(a.past) - Number(b.past) || order[a.state] - order[b.state] || b.at - a.at).map(row);

  // One node: its raw file, the hash a later write must name, its threads (past ones too) and its neighbours.
  function node(id, threads = [], now = Date.now()) {
    const p = need(id), text = read(pathOf(id));
    const { docs, assigned } = files();
    if (p.kind === 'thread') {
      const tops = live(threads, assigned, now), me = tops.find(t => t.id === p.name);
      const raw = threads.find(t => t.id === p.name);
      if (text == null && !raw) throw new StateError(404, `no such thread: ${p.name}`);
      const under = me ? sortRows(live(me.under.map(k => ({ ...k, parent: null })), assigned, now)) : [];
      return { id, kind: 'thread', text: text ?? '', base: text == null ? null : hash(text), exists: text != null,
        title: raw?.title || parse(text ?? '').title || `Thread ${p.name}`, of: assigned.get(p.name) ?? null,
        ...(me ? { state: me.state, at: me.at, ...(me.doing ? { doing: me.doing } : {}) } : raw?.parent ? { parent: raw.parent } : {}),
        threads: under, links: assigned.has(p.name) ? [assigned.get(p.name)] : [] };
    }
    if (text == null) {
      if (p.kind !== 'principles') throw new StateError(404, `no such node: ${id}`);
      return { id, kind: 'principles', text: '', base: null, exists: false, threads: [], links: [] };
    }
    const mine = p.kind === 'project' ? sortRows(live(threads, assigned, now).filter(t => t.of === id)) : [];
    return { id, kind: p.kind, text, base: hash(text), exists: true, threads: mine, links: p.kind === 'principles' ? [] : neighbours(edgesOf(docs), id) };
  }

  // Write a node's whole file. An existing file is only replaced by someone who names the hash of what is there now;
  // otherwise the answer is 409 with the newer text, and nothing is written.
  function write(id, { text, base, kind, title, note } = {}) {
    const p = need(id), path = pathOf(id);
    return locked([path], async () => {
      const current = read(path);
      if (current != null) {
        if (typeof text !== 'string') throw new StateError(400, 'text is required to change an existing node');
        if (base !== hash(current)) throw new StateError(409, 'conflict', { current, base: hash(current) });
        if (text !== current) atomicWrite(path, text);
        return { id, base: hash(text), created: false };
      }
      if (kind != null && kind !== p.kind) throw new StateError(400, `kind "${kind}" does not match id ${id}`);
      const made = typeof text === 'string' ? text
        : template({ kind: p.kind, title: String(title ?? '').trim() || (p.kind === 'principles' ? 'Principles' : p.name), note: String(note ?? '').trim() });
      atomicWrite(path, made);
      const placed = p.kind === 'project' || p.kind === 'person' ? (await place([id]))[id] : undefined;
      return { id, base: hash(made), created: true, ...(placed ? { pos: placed } : {}) };
    });
  }

  // Link or unlink two of projects and people; or, with a thread as `a`, say which project it belongs to.
  function link(a, b, on = true) {
    const pa = need(a), pb = need(b);
    if (pa.kind === 'thread') {
      if (pb.kind !== 'project') throw new StateError(400, 'a thread is assigned to a project');
      if (on && !existsSync(pathOf(b))) throw new StateError(404, `no such node: ${b}`);
      const path = pathOf(a);
      return locked([path], () => {
        const current = read(path), was = parse(current ?? '').project;
        if (on ? was === pb.name : was !== pb.name) return { ok: true, changed: false };
        if (current == null && !on) return { ok: true, changed: false };
        atomicWrite(path, setMeta(current ?? '', 'project', on ? pb.name : null));
        return { ok: true, changed: true };
      });
    }
    const linkable = k => k === 'project' || k === 'person';
    if (!linkable(pa.kind) || !linkable(pb.kind) || a === b) throw new StateError(400, 'links join two different projects or people');
    const fa = pathOf(a), fb = pathOf(b);
    return locked([fa, fb], () => {
      const ta = read(fa), tb = read(fb);
      if (ta == null) throw new StateError(404, `no such node: ${a}`);
      if (tb == null) throw new StateError(404, `no such node: ${b}`);
      const la = parse(ta).links, lb = parse(tb).links;
      const has = (list, id) => list.some(l => parseId(l)?.id === id);
      let changed = false;
      if (on) {
        if (!has(la, b) && !has(lb, a)) { atomicWrite(fa, setMeta(ta, 'links', [...la, b])); changed = true; }
      } else {
        if (has(la, b)) { atomicWrite(fa, setMeta(ta, 'links', la.filter(l => parseId(l)?.id !== b))); changed = true; }
        if (has(lb, a)) { atomicWrite(fb, setMeta(tb, 'links', lb.filter(l => parseId(l)?.id !== a))); changed = true; }
      }
      return { ok: true, changed };
    });
  }

  // Where the person put things. Only the canvas calls this; threads have no saved place.
  function move(moves) {
    if (!moves || typeof moves !== 'object' || Array.isArray(moves)) throw new StateError(400, 'moves must be { id: [x, y] }');
    const clean = {};
    for (const [id, p] of Object.entries(moves)) {
      const k = parseId(id)?.kind;
      if (!k || k === 'thread') throw new StateError(400, `cannot place ${String(id).slice(0, 80)}`);
      if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new StateError(400, `bad position for ${id}`);
      clean[id] = [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];
    }
    return locked([layoutPath], () => {
      const layout = { ...readLayout(), ...clean };
      if (Object.keys(clean).length) saveLayout(layout);
      return { ok: true, layout };
    });
  }

  return { root, pathOf, graph, node, write, link, move, readLayout, place };
}
