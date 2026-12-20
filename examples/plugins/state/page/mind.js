// Mind: the canvas over State. This file is the model, the polling, the gestures, the sheet and the 2D board (DOM, with
// one SVG for the hairlines). The 3D stage is another file, ./mind3d.js, fetched only when 3D is first switched on:
//
//   mount(host, { graph, focusedId, onFocus, onMove }) -> { update(graph), focus(id), fit(), transitionIn(), transitionOut(), dispose() }
//
// The page holds no data: everything personal comes from /mind/api/* behind the pairing secret.
// The calm rules (VISUAL_MIND.md): nothing moves unless he moves it; the blue means alive or waiting on him.

let initialFocus = null;
if (location.hash.length > 1) {
  const h = decodeURIComponent(location.hash.slice(1));
  if (/^(project:|person:|thread:|principles$)/.test(h)) initialFocus = h;
  else localStorage.secret = h;
  history.replaceState(null, '', location.pathname + location.search);
}
const secret = localStorage.secret ?? '';
if (secret) document.cookie = `blank=${secret}; SameSite=Strict; path=/`;
const auth = secret ? { authorization: `Bearer ${secret}` } : {};

const U = 180, DAY = 864e5, MODE = 'mind.mode', POLL = 4000;
const $ = s => document.querySelector(s);
const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => innerWidth < 720;
const bare = id => String(id).replace(/^thread:/, '');
const nodeUrl = id => '/mind/api/node/' + encodeURIComponent(id).replace(/%3A/g, ':');
const ago = at => { if (!at) return ''; const m = Math.max(0, Date.now() - at) / 6e4; return m < 1 ? 'now' : m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };

const board = $('#board'), stage3d = $('#stage3d'), sheet = $('#sheet'), hint = $('#hint');
const api = (path, init = {}) => fetch(path, { ...init, headers: { ...auth, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });

let graph = null, etag = '', scene = { items: [], byId: new Map(), links: [], strings: [] };
let view = { x: 0, y: 0, k: 1 }, focusId = null, lifted = null, mode = '2d', ctrl3d = null, opened = false;
const moved = new Map(); // places he has just set, held over the server's until it has them

// ── The model: what is drawn, and where ────────────────────────────────────────────────────────────────────────────
// Projects, people and Principles stand where layout.json says. A thread has no saved place: it hangs beneath its
// project on one string, in order of creation. Threads with no project hang from one fixed "Loose".
const LOOSE = [-3, -2.2];
const EXT = { project: [84, 27], person: [14, 14], principles: [44, 13], loose: [30, 13], thread: [3, 3] }; // half sizes, px
const hang = (kind, i) => { const [hw, hh] = EXT[kind]; const ax = kind === 'project' ? -hw + 16 : 0; return { ax, ay: hh, dx: ax + 6 + 2 * i + 0.9 * i * i, dy: hh + 18 + 19 * i }; };

function derive(g) {
  const nodes = (g?.nodes ?? []).filter(n => !(n.kind === 'project' && n.status === 'done'));
  const items = [], byId = new Map(), add = it => { items.push(it); byId.set(it.id, it); return it; };
  for (const n of nodes) if (n.kind !== 'thread' && n.kind !== 'loose') add({ id: n.id, kind: n.kind === 'person' || n.kind === 'principles' ? n.kind : 'project', node: n, kids: [] });
  const threads = nodes.filter(n => n.kind === 'thread').sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : 1));
  const stray = threads.filter(t => byId.get(t.of)?.kind !== 'project');
  const looseNode = nodes.find(n => n.kind === 'loose') ?? { id: 'loose', kind: 'loose', title: 'Loose', pos: LOOSE };
  if (stray.length) add({ id: 'loose', kind: 'loose', node: { ...looseNode, id: 'loose', title: 'Loose' }, kids: [] });
  for (const t of threads) { const owner = byId.get(t.of)?.kind === 'project' ? byId.get(t.of) : byId.get('loose'); const it = add({ id: t.id, kind: 'thread', node: t, owner, idx: owner.kids.length }); owner.kids.push(it); }
  const links = [], seen = new Set();
  for (const [a, b] of g?.edges ?? []) { const key = a < b ? `${a}|${b}` : `${b}|${a}`; if (a !== b && byId.has(a) && byId.has(b) && !seen.has(key)) { seen.add(key); links.push([a, b]); } }
  // Depth is derived (front: alive today, middle: this week, back: older). 2D does not draw it; it opens fitted to the near two.
  const shelf = at => at == null ? 2 : Date.now() - at < DAY ? 0 : Date.now() - at < 7 * DAY ? 1 : 2;
  for (const it of items) if (it.kind === 'project' || it.kind === 'loose') it.shelf = shelf(Math.max(it.node.at ?? 0, ...it.kids.map(k => k.node.at ?? 0)) || null);
  for (const it of items) {
    if (it.kind === 'thread') it.shelf = it.owner.shelf;
    else if (it.kind === 'principles') it.shelf = 3;
    else if (it.kind === 'person') { const near = links.filter(l => l.includes(it.id)).map(([a, b]) => byId.get(a === it.id ? b : a)).filter(o => o.kind === 'project').map(o => o.shelf); it.shelf = near.length ? Math.min(...near) : shelf(it.node.at); }
  }
  const s = { items, byId, links };
  place(s);
  return s;
}
function place(s) {
  for (const it of s.items) if (it.kind !== 'thread') { const p = moved.get(it.id) ?? it.node.pos ?? [0, 0]; it.x = +p[0] || 0; it.y = +p[1] || 0; }
  for (const it of s.items) if (it.kind === 'thread') { const h = hang(it.owner.kind, it.idx); it.x = it.owner.x + h.dx / U; it.y = it.owner.y - h.dy / U; }
}
// Who stays lit when one is focused: itself, what it is linked to, and its threads (a thread: itself and its project).
function hood(id) {
  const it = scene.byId.get(id);
  if (!it) return null;
  const s = new Set([id]);
  if (it.kind === 'thread') { s.add(it.owner.id); return s; }
  for (const [a, b] of scene.links) { if (a === id) s.add(b); if (b === id) s.add(a); }
  for (const k of it.kids) s.add(k.id);
  return s;
}
// The graph as the server would give it once it has his latest moves: what the 3D stage is handed.
const shared = () => graph && { ...graph, nodes: graph.nodes.map(n => moved.has(n.id) ? { ...n, pos: moved.get(n.id) } : n) };

// ── The 2D board ───────────────────────────────────────────────────────────────────────────────────────────────────
const m2 = el('div', 'm2');
m2.innerHTML = '<svg class="lines" aria-hidden="true"><g></g></svg><div class="world"></div>';
board.append(m2);
const world = m2.querySelector('.world'), lines = m2.querySelector('g'), els = new Map();

function nodeHTML(it) {
  const n = it.node;
  if (it.kind === 'project') {
    const quiet = [n.status === 'paused' ? 'paused' : '', n.past ? `${n.past} past` : ''].filter(Boolean).join(' · ');
    return `<div class="face"><div class="row"><span class="t">${esc(n.title)}</span>${quiet ? `<span class="past">${quiet}</span>` : ''}</div><div class="note">${esc(n.note)}</div></div>`;
  }
  if (it.kind === 'person') return `<i class="ring"></i><span class="name">${esc(n.title)}</span>`;
  if (it.kind === 'thread') return `<i class="dot"></i>${n.state === 'waiting' ? '<b class="badge" title="Waiting on you">?</b>' : n.workers > 0 ? `<b class="badge" title="Workers running">${+n.workers}</b>` : ''}<span class="tt">${esc(n.title)}</span>`;
  return `<span class="pill">${esc(n.title)}</span>`;
}
function draw() {
  const live = new Set();
  for (const it of scene.items) {
    let e = els.get(it.id);
    if (!e) { e = el('div'); e.dataset.id = it.id; world.append(e); els.set(it.id, e); }
    const html = nodeHTML(it);
    if (e._html !== html) { e.innerHTML = html; e._html = html; }
    live.add(it.id);
  }
  for (const [id, e] of els) if (!live.has(id)) { e.remove(); els.delete(id); }
  hint.hidden = scene.items.length > 0 || !graph;
  if (!hint.hidden) hint.textContent = 'Nothing here yet. Press + to add a project or a person.';
  paint();
}
// Places, lines, and who is lit. Cheap enough to run on every move of a drag.
function paint() {
  const lit = focusId ? hood(focusId) : null, on = id => !lit || lit.has(id), px = it => [it.x * U, -it.y * U];
  for (const it of scene.items) {
    const e = els.get(it.id), [x, y] = px(it), n = it.node;
    e.style.left = `${x}px`; e.style.top = `${y}px`;
    const cls = ['n', it.kind];
    if (it.kind === 'thread') { cls.push(n.state === 'working' || n.state === 'waiting' ? n.state : 'idle'); if (n.state === 'working' || (lit && lit.has(it.id))) cls.push('show'); }
    if (n.status === 'paused') cls.push('paused');
    if (!on(it.id)) cls.push('dim');
    if (it.id === focusId) cls.push('focus');
    if (it.id === lifted) cls.push('lift');
    const name = cls.join(' ');
    if (e.className !== name) e.className = name;
  }
  let out = '';
  for (const [a, b] of scene.links) {
    const A = scene.byId.get(a), B = scene.byId.get(b);
    let [x1, y1] = px(A), [x2, y2] = px(B);
    const d = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / d, uy = (y2 - y1) / d; // a ring is hollow: the line stops at its edge
    if (A.kind === 'person') { x1 += ux * 15; y1 += uy * 15; }
    if (B.kind === 'person') { x2 -= ux * 15; y2 -= uy * 15; }
    out += `<line${on(a) && on(b) && (!lit || a === focusId || b === focusId) ? '' : ' class="dim"'} x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }
  for (const it of scene.items) {
    if (!it.kids?.length) continue;
    const [x, y] = px(it), h = hang(it.kind, 0), pts = [[x + h.ax, y + h.ay], ...it.kids.map(k => px(k))], str = p => p.map(q => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' ');
    out += `<polyline${on(it.id) ? '' : ' class="dim"'} points="${str(pts)}"/>`;
    // What is working flows up its string into the project.
    it.kids.forEach((k, i) => { if (k.node.state === 'working') out += `<polyline class="flow${on(k.id) ? '' : ' dim'}" points="${str(pts.slice(0, i + 2).reverse())}"/>`; });
  }
  if (lines._html !== out) { lines.innerHTML = out; lines._html = out; }
}
function applyView() {
  const W = board.clientWidth, H = board.clientHeight, tx = W / 2 - view.x * U * view.k, ty = H / 2 + view.y * U * view.k;
  world.style.transform = `translate(${tx}px, ${ty}px) scale(${view.k})`;
  lines.setAttribute('transform', `translate(${tx} ${ty}) scale(${view.k})`);
}
const toWorld = (cx, cy) => { const r = board.getBoundingClientRect(); return [view.x + (cx - r.left - r.width / 2) / (U * view.k), view.y - (cy - r.top - r.height / 2) / (U * view.k)]; };
const pick = (cx, cy) => document.elementFromPoint(cx, cy)?.closest?.('.m2 [data-id]')?.dataset.id ?? null;

// ── The camera: it moves only when he asks (a gesture, a focus, a fit) ─────────────────────────────────────────────
let flying = 0;
const stopFly = () => { cancelAnimationFrame(flying); flying = 0; };
function fly(to, ms = 460) {
  stopFly();
  if (reduce || !ms) { view = to; applyView(); return; }
  const from = { ...view }, t0 = performance.now();
  const step = now => {
    const u = Math.min(1, (now - t0) / ms), e = 1 - (1 - u) ** 3;
    view = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k * (to.k / from.k) ** e };
    applyView();
    flying = u < 1 ? requestAnimationFrame(step) : 0;
  };
  flying = requestAnimationFrame(step);
}
// The part of the board the sheet and the controls leave free.
function free() {
  const W = board.clientWidth, H = board.clientHeight, r = { l: 28, t: 72, r: W - 28, b: H - 28 };
  if (!sheet.hidden) { if (phone()) r.b = H - Math.min(sheet.offsetHeight, H * 0.5) - 20; else r.r = W - sheet.offsetWidth - 40; }
  return r;
}
function frame(ids, { min = 0.2, max = 1.15 } = {}) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const id of ids) {
    const it = scene.byId.get(id);
    if (!it) continue;
    const [hw, hh] = EXT[it.kind], x = it.x * U, y = -it.y * U;
    x0 = Math.min(x0, x - hw); x1 = Math.max(x1, x + (it.kind === 'thread' ? 150 : hw)); y0 = Math.min(y0, y - hh); y1 = Math.max(y1, y + hh + (it.kind === 'person' ? 24 : 0));
  }
  if (x0 === Infinity) return null;
  const r = free(), W = board.clientWidth, H = board.clientHeight;
  const k = clamp(Math.min((r.r - r.l) / Math.max(1, x1 - x0), (r.b - r.t) / Math.max(1, y1 - y0)), min, max);
  return { k, x: ((x0 + x1) / 2 - ((r.l + r.r) / 2 - W / 2) / k) / U, y: -((y0 + y1) / 2 - ((r.t + r.b) / 2 - H / 2) / k) / U };
}
function fitAll(ms) { if (mode === '3d') return ctrl3d?.fit(); const to = frame(scene.items.map(i => i.id)); if (to) fly(to, ms); }
function zoomAt(cx, cy, f) {
  const r = board.getBoundingClientRect(), ox = cx - r.left - r.width / 2, oy = cy - r.top - r.height / 2, k = clamp(view.k * f, 0.2, 3);
  view = { k, x: view.x + ox / (U * view.k) - ox / (U * k), y: view.y - oy / (U * view.k) + oy / (U * k) };
  applyView();
}

// ── Focus ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function focus(id, { from3d = false } = {}) {
  if (id && !scene.byId.has(id)) id = null;
  if (id === focusId) return;
  focusId = id;
  if (id) openSheet(id); else closeSheet();
  paint();
  if (!from3d) ctrl3d?.focus(id);
  if (id && mode === '2d') { const to = frame(hood(id), { max: Math.max(1, Math.min(view.k, 1.15)) }); if (to) fly(to); }
}

// ── Gestures on the 2D board (the 3D stage listens for its own, with the same meanings) ────────────────────────────
const pts = new Map();
let g = null, lastTap = null;
const movable = id => { const k = scene.byId.get(id)?.kind; return Boolean(k) && k !== 'thread'; };
const pinchOf = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
function startDrag(e) {
  const it = scene.byId.get(g.id), p = toWorld(e.x, e.y);
  g.kind = 'drag'; g.off = [it.x - p[0], it.y - p[1]]; lifted = g.id;
  if (g.touch) navigator.vibrate?.(8);
  paint();
}
function endDrag() {
  const id = g.id, pos = moved.get(id);
  lifted = null; paint();
  if (!pos) return;
  ctrl3d?.update(shared());
  api('/mind/api/layout', { method: 'POST', body: JSON.stringify({ moves: { [id]: pos } }) })
    .then(r => { if (!r.ok) throw 0; return refresh(true); })
    .then(() => { if (moved.get(id) === pos) moved.delete(id); })
    .catch(() => { if (moved.get(id) === pos) { moved.delete(id); place(scene); paint(); } });
}
board.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  board.setPointerCapture(e.pointerId);
  stopFly(); closeCreate();
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 2) { clearTimeout(g?.timer); if (g?.kind === 'drag') endDrag(); g = { kind: 'pinch', last: pinchOf() }; return; }
  if (pts.size > 2) return;
  const id = pick(e.clientX, e.clientY);
  g = { kind: 'press', id, x0: e.clientX, y0: e.clientY, lx: e.clientX, ly: e.clientY, touch: e.pointerType !== 'mouse' };
  // On glass a finger pans by default; holding still on a node picks it up.
  if (g.touch && movable(id)) { const press = g; g.timer = setTimeout(() => { if (g === press && g.kind === 'press') startDrag({ x: g.lx, y: g.ly }); }, 380); }
});
board.addEventListener('pointermove', e => {
  const p = pts.get(e.pointerId);
  if (!p || !g) return;
  p.x = e.clientX; p.y = e.clientY;
  if (g.kind === 'pinch') {
    if (pts.size < 2) return;
    const now = pinchOf();
    view.x -= (now.x - g.last.x) / (U * view.k); view.y += (now.y - g.last.y) / (U * view.k);
    zoomAt(now.x, now.y, now.d / g.last.d);
    g.last = now;
    return;
  }
  const dx = e.clientX - g.lx, dy = e.clientY - g.ly;
  g.lx = e.clientX; g.ly = e.clientY;
  if (g.kind === 'press' && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > (g.touch ? 9 : 4)) {
    clearTimeout(g.timer);
    if (!g.touch && movable(g.id)) startDrag({ x: g.x0, y: g.y0 }); else { g.kind = 'pan'; board.classList.add('panning'); }
  }
  if (g.kind === 'pan') { view.x -= dx / (U * view.k); view.y += dy / (U * view.k); applyView(); }
  if (g.kind === 'drag') { const w = toWorld(e.clientX, e.clientY); moved.set(g.id, [+(w[0] + g.off[0]).toFixed(3), +(w[1] + g.off[1]).toFixed(3)]); place(scene); paint(); }
});
function release(e) {
  if (!pts.delete(e.pointerId) || !g) return;
  clearTimeout(g.timer);
  board.classList.remove('panning');
  if (g.kind === 'pinch') { const rest = [...pts.values()][0]; g = rest ? { kind: 'pan', lx: rest.x, ly: rest.y, x0: rest.x, y0: rest.y, touch: true } : null; return; }
  if (g.kind === 'drag') endDrag();
  else if (g.kind === 'press' && e.type === 'pointerup') tap(g.id, e.clientX, e.clientY);
  g = null;
}
board.addEventListener('pointerup', release);
board.addEventListener('pointercancel', release);
board.addEventListener('contextmenu', e => e.preventDefault());
board.addEventListener('wheel', e => { e.preventDefault(); stopFly(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))); }, { passive: false });
function tap(id, x, y) {
  const now = performance.now();
  if (id) { lastTap = null; focus(id); return; }
  if (lastTap && now - lastTap.t < 340 && Math.hypot(x - lastTap.x, y - lastTap.y) < 28) { lastTap = null; fitAll(); return; }
  lastTap = { t: now, x, y };
  focus(null);
}
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#create').hidden) return closeCreate();
  if (e.target.closest?.('textarea, input')) return e.target.blur();
  focus(null);
});
new ResizeObserver(() => applyView()).observe(board);

// ── The sheet ──────────────────────────────────────────────────────────────────────────────────────────────────────
let cur = null, markdown = null;
const drafts = new Map(); // what he was writing, kept if he looks at something else meanwhile
const split = text => { const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text ?? ''); return m ? { head: m[1], body: text.slice(m[0].length) } : { head: null, body: text ?? '' }; };
const statusOf = text => /^status:\s*(\w+)/m.exec(split(text).head ?? '')?.[1] ?? 'active';
function withStatus(text, s) {
  const { head, body } = split(text);
  if (head == null) return `---\nstatus: ${s}\n---\n${text}`;
  return `---\n${/^status:.*$/m.test(head) ? head.replace(/^status:.*$/m, `status: ${s}`) : `${head}\nstatus: ${s}`}\n---\n${body}`;
}
async function load(id) { const r = await api(nodeUrl(id)); if (!r.ok) throw new Error(String(r.status)); return r.json(); }

async function openSheet(id) {
  const it = scene.byId.get(id);
  cur = { id, kind: it.kind, title: it.node.title, loading: it.kind !== 'loose', threads: [] };
  const kept = drafts.get(id);
  if (kept != null) { cur.editing = true; cur.draft = kept; }
  sheet.hidden = false; sheet.classList.remove('full');
  drawSheet();
  if (it.kind === 'loose') return;
  markdown ??= import('/markdown.js').catch(() => null);
  try { const data = await load(id); if (cur?.id !== id) return; Object.assign(cur, { text: data.text ?? '', base: data.base, threads: data.threads ?? [], loading: false }); }
  catch { if (cur?.id !== id) return; cur.loading = false; cur.failed = true; }
  drawSheet();
}
function closeSheet() {
  if (cur?.editing && cur.draft != null && cur.draft !== cur.text) drafts.set(cur.id, cur.draft);
  cur = null; sheet.hidden = true; sheet.innerHTML = '';
}
// When State changes under an open sheet, read the file again (never while he is writing).
async function resync() {
  if (!cur || cur.loading || cur.editing || cur.kind === 'loose') return drawSheet();
  const id = cur.id;
  try { const data = await load(id); if (cur?.id !== id || cur.editing) return; Object.assign(cur, { text: data.text ?? '', base: data.base, threads: data.threads ?? [] }); } catch {}
  drawSheet();
}

function drawSheet() {
  if (!cur) return;
  const c = cur, it = scene.byId.get(c.id), n = it?.node ?? {}, isThread = c.kind === 'thread', keep = sheet.querySelector('.s-body')?.scrollTop ?? 0;
  const title = n.title ?? c.title, st = c.text != null ? statusOf(c.text) : n.status;
  const mark = s => `<i class="mark ${s === 'working' || s === 'waiting' ? s : s === 'past' ? 'past' : ''}"></i>`;
  let h = `<button type="button" class="grab" data-act="grab" aria-label="Resize"></button><header><h2>${esc(title)}</h2>`;
  if (c.kind === 'project' && st) h += `<button type="button" class="status" data-act="status" data-s="${esc(st)}" ${c.editing || c.loading ? 'disabled' : ''} aria-label="Status: ${esc(st)}. Tap to change">${esc(st)}</button>`;
  else if (c.kind !== 'project') h += `<span class="kind">${{ person: 'Person', thread: n.state === 'working' ? 'Working' : n.state === 'waiting' ? 'Waiting on you' : 'Thread', principles: '', loose: 'No project yet' }[c.kind] ?? ''}</span>`;
  h += '<button type="button" class="close" data-act="close" aria-label="Close"></button></header><div class="s-body">';

  if (isThread) h += `<section>${n.doing ? `<p class="doing">${mark(n.state)}${esc(n.doing)}</p>` : ''}<button type="button" class="btn solid big" data-act="open" data-id="${esc(c.id)}" style="margin-top:10px">Open thread</button></section>`;

  if (c.kind === 'loose') h += '<section><p class="quiet-line">Threads that belong to no project yet. Tap one, then give it a project.</p></section>';
  else if (c.loading) h += '<section><p class="quiet-line">Reading…</p></section>';
  else if (c.failed) h += '<section><p class="quiet-line">This file could not be read.</p></section>';
  else if (c.editing) {
    h += `<section><div class="s-head"><h3>${isThread ? 'Working context' : 'File'}</h3></div>`;
    if (c.conflict) h += `<div class="conflict"><p>This file changed while you were writing. Your draft is kept below; this is the newer version:</p><pre>${esc(c.conflict.text)}</pre><div class="acts"><button type="button" class="btn" data-act="mine">Save mine over it</button><button type="button" class="btn" data-act="theirs">Use the newer one</button></div></div>`;
    h += `<textarea id="draft" spellcheck="false" aria-label="The file">${esc(c.draft)}</textarea><div class="edit-acts">${c.note ? `<span class="quiet-line">${esc(c.note)}</span>` : ''}<button type="button" class="btn" data-act="cancel">Cancel</button><button type="button" class="btn solid" data-act="save" ${c.saving ? 'disabled' : ''}>${c.saving ? 'Saving' : 'Save'}</button></div></section>`;
  } else {
    h += `<section><div class="s-head"><h3>${isThread ? 'Working context' : 'File'}</h3><div class="acts"><button type="button" class="btn quiet" data-act="edit">Edit</button></div></div><div class="md" id="file"></div></section>`;
  }

  if (!isThread) {
    const live = it?.kids?.map(k => ({ id: k.id, title: k.node.title, state: k.node.state, at: k.node.at })) ?? [];
    const liveIds = new Set(live.map(t => bare(t.id)));
    const all = c.kind === 'loose' ? live : [...(c.threads ?? [])];
    for (const t of live) if (!all.some(a => bare(a.id) === bare(t.id))) all.push(t);
    const rank = t => t.state === 'working' ? 0 : t.state === 'waiting' ? 1 : 2;
    const recent = t => t.state === 'working' || t.state === 'waiting' || liveIds.has(bare(t.id)) || (t.at && Date.now() - t.at < 7 * DAY);
    all.sort((a, b) => rank(a) - rank(b) || (b.at ?? 0) - (a.at ?? 0));
    const now = all.filter(recent), past = all.filter(t => !recent(t));
    const row = (t, old) => `<button type="button" class="trow" data-act="${c.kind === 'loose' ? 'go' : 'open'}" data-id="${esc(c.kind === 'loose' ? t.id : bare(t.id))}">${mark(old ? 'past' : t.state)}<span class="tn">${esc(t.title || 'Untitled')}</span><span class="ts">${ago(t.at)}</span></button>`;
    if (all.length) {
      h += `<section><div class="s-head"><h3>Threads</h3></div>${now.map(t => row(t)).join('')}`;
      if (past.length) h += c.pastOpen ? past.map(t => row(t, true)).join('') : `<button type="button" class="trow more" data-act="past"><i class="mark past"></i><span class="tn">${past.length} past</span></button>`;
      h += '</section>';
    }
  }

  // Linked: the neighbours as pills, and a small picker of what exists. A thread has one link: its project.
  if (c.kind !== 'loose' && it) {
    const mine = isThread ? (it.owner.kind === 'project' ? [it.owner.id] : []) : scene.links.filter(l => l.includes(c.id)).map(([a, b]) => a === c.id ? b : a);
    h += `<section><div class="s-head"><h3>${isThread ? 'Project' : 'Linked'}</h3></div><div class="pills">${mine.map(id => `<button type="button" class="lp" data-act="go" data-id="${esc(id)}">${esc(scene.byId.get(id)?.node.title)}</button>`).join('')}<button type="button" class="lp add" data-act="pick" aria-expanded="${Boolean(c.picking)}">${isThread ? (mine.length ? 'move' : '+ project') : '+ link'}</button></div>`;
    if (c.picking) {
      const q = (c.query ?? '').toLowerCase();
      const opts = scene.items.filter(o => o.id !== c.id && (isThread ? o.kind === 'project' : ['project', 'person', 'principles'].includes(o.kind)) && (o.node.title ?? '').toLowerCase().includes(q));
      h += `<div class="picker"><input id="pick-q" type="text" placeholder="Find" aria-label="Find" value="${esc(c.query ?? '')}"><div class="opts">${opts.map(o => `<button type="button" class="opt" data-act="link" data-id="${esc(o.id)}" data-on="${mine.includes(o.id) ? 0 : 1}"><span>${esc(o.node.title)}</span><small>${mine.includes(o.id) ? (isThread ? 'here' : 'linked · remove') : o.kind === 'person' ? 'person' : ''}</small></button>`).join('') || '<p class="quiet-line" style="padding:6px 8px">Nothing by that name.</p>'}</div></div>`;
    }
    h += '</section>';
  }
  sheet.innerHTML = h + '</div>';
  sheet.querySelector('.s-body').scrollTop = keep;
  const file = sheet.querySelector('#file');
  if (file) {
    const body = split(c.text).body.trim();
    if (!body) file.innerHTML = '<p class="quiet-line">Nothing written yet.</p>';
    else { file.textContent = body; file.style.whiteSpace = 'pre-wrap'; markdown?.then(m => { if (m && file.isConnected) { file.style.whiteSpace = ''; file.innerHTML = m.renderMarkdown(body); } }); }
  }
}

async function save(text, quiet) {
  const c = cur;
  c.saving = true; c.note = '';
  if (!quiet) drawSheet();
  let r = null, data = {};
  try { r = await api(nodeUrl(c.id), { method: 'PUT', body: JSON.stringify({ text, base: c.base }) }); data = await r.json().catch(() => ({})); } catch {}
  c.saving = false;
  if (r?.status === 409) {
    // Someone else wrote first. Nothing of his is lost: the draft stays in the box, the newer text is shown beside it.
    let newer = data.current ?? data.text, base = data.base;
    if (newer == null || base == null) { try { const now = await load(c.id); newer ??= now.text; base ??= now.base; } catch {} }
    c.conflict = { text: newer ?? '', base };
    if (!c.editing) { c.editing = true; c.draft = text; }
    if (cur === c) drawSheet();
    return false;
  }
  if (!r?.ok) { c.note = 'Not saved. Try again.'; if (cur === c) drawSheet(); return false; }
  Object.assign(c, { text, base: data.base ?? c.base, editing: false, draft: null, conflict: null });
  drafts.delete(c.id);
  if (data.base == null) { try { c.base = (await load(c.id)).base; } catch {} }
  if (cur === c) drawSheet();
  refresh(true);
  return true;
}
const openThread = id => parent.postMessage({ blank: 'thread', id: bare(id) }, location.origin);

sheet.addEventListener('input', e => {
  if (e.target.id === 'draft' && cur) cur.draft = e.target.value;
  if (e.target.id === 'pick-q' && cur) { cur.query = e.target.value; drawSheet(); const q = sheet.querySelector('#pick-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
});
sheet.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'), c = cur;
  if (!b || !c) return;
  const act = b.dataset.act, id = b.dataset.id;
  if (act === 'close') focus(null);
  else if (act === 'grab') { if (!grabbed) sheet.classList.toggle('full'); }
  else if (act === 'open') openThread(id);
  else if (act === 'go') focus(id);
  else if (act === 'past') { c.pastOpen = true; drawSheet(); }
  else if (act === 'edit') { c.editing = true; c.draft = c.text; c.note = ''; drawSheet(); if (phone()) sheet.classList.add('full'); sheet.querySelector('#draft')?.focus({ preventScroll: true }); }
  else if (act === 'cancel') { c.editing = false; c.draft = null; c.conflict = null; drafts.delete(c.id); drawSheet(); resync(); }
  else if (act === 'save') save(c.draft);
  else if (act === 'mine') { c.base = c.conflict.base; c.conflict = null; save(c.draft); }
  else if (act === 'theirs') { Object.assign(c, { text: c.conflict.text, base: c.conflict.base, conflict: null, editing: false, draft: null }); drafts.delete(c.id); drawSheet(); }
  else if (act === 'status') {
    const next = { active: 'paused', paused: 'done', done: 'active' }[statusOf(c.text)] ?? 'active';
    if (!await save(withStatus(c.text, next), true) && c.conflict) { // an agent wrote meanwhile: the status goes onto its text
      Object.assign(c, { text: c.conflict.text, base: c.conflict.base, conflict: null, editing: false, draft: null });
      await save(withStatus(c.text, next), true);
    }
  }
  else if (act === 'pick') { c.picking = !c.picking; c.query = ''; drawSheet(); if (c.picking && !phone()) sheet.querySelector('#pick-q')?.focus(); }
  else if (act === 'link') {
    c.picking = false;
    try { await api('/mind/api/link', { method: 'POST', body: JSON.stringify({ a: c.id, b: id, on: b.dataset.on === '1' }) }); } catch {}
    await refresh(true);
    if (cur === c) drawSheet();
  }
});
// The phone's sheet: drag its top up to fill, down to half, down again to put it away.
let grabbed = false;
sheet.addEventListener('pointerdown', e => {
  if (!phone() || !e.target.closest('.grab, header') || e.target.closest('.status, .close')) return;
  const y0 = e.clientY, h0 = sheet.offsetHeight, max = innerHeight - 64;
  grabbed = false;
  const move = m => { const dy = m.clientY - y0; if (Math.abs(dy) > 6) grabbed = true; if (grabbed) { sheet.classList.add('dragging'); sheet.style.height = `${clamp(h0 - dy, 80, max)}px`; } };
  const up = m => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    sheet.classList.remove('dragging'); sheet.style.height = '';
    const dy = m.clientY - y0, full = sheet.classList.contains('full');
    if (grabbed) { if (dy < -40) sheet.classList.add('full'); else if (dy > 40) { if (full && dy < h0 * 0.6) sheet.classList.remove('full'); else focus(null); } }
    setTimeout(() => { grabbed = false; }, 0);
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
});

// ── The two controls: 2D / 3D, and + ───────────────────────────────────────────────────────────────────────────────
const segs = [...document.querySelectorAll('#controls [data-mode]')];
const showMode = m => segs.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
let switching = false, said = 0;
function say(text) { hint.textContent = text; hint.hidden = false; clearTimeout(said); said = setTimeout(() => { hint.hidden = scene.items.length > 0; }, 2600); }
async function setMode(m) {
  if (switching || m === mode) return;
  switching = true;
  try {
    if (m === '3d') {
      if (!ctrl3d) {
        const { mount } = await import('./mind3d.js');
        stage3d.hidden = false;
        ctrl3d = await mount(stage3d, { graph: shared(), focusedId: focusId, onFocus: id => focus(id, { from3d: true }), onMove: move3d });
      } else { stage3d.hidden = false; ctrl3d.update(shared()); ctrl3d.focus(focusId); }
      mode = '3d'; showMode(m); m2.classList.add('off');
      await ctrl3d.transitionIn?.();
    } else {
      showMode(m);
      await ctrl3d?.transitionOut?.();
      mode = '2d'; m2.classList.remove('off'); stage3d.hidden = true;
    }
    localStorage[MODE] = mode;
  } catch (err) {
    // No 3D here (the file is not there yet, or no WebGL): the board stays as it is, in 2D.
    console.warn('mind: 3D is not available', err?.message ?? err);
    mode = '2d'; showMode('2d'); m2.classList.remove('off'); stage3d.hidden = true;
    if (!ctrl3d) stage3d.replaceChildren();
    say('3D is not available here yet.');
  }
  switching = false;
}
function move3d(id, pos) {
  if (!id || !Array.isArray(pos)) return;
  const at = [+(+pos[0]).toFixed(3), +(+pos[1]).toFixed(3)];
  moved.set(id, at); place(scene); paint();
  api('/mind/api/layout', { method: 'POST', body: JSON.stringify({ moves: { [id]: at } }) }).then(() => refresh(true)).catch(() => {}).finally(() => { if (moved.get(id) === at) moved.delete(id); });
}
segs.forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

const create = $('#create'), addBtn = $('#add'), kinds = [...create.querySelectorAll('[data-kind]')];
let kind = 'project';
function closeCreate() { if (create.hidden) return; create.hidden = true; addBtn.setAttribute('aria-expanded', 'false'); }
addBtn.addEventListener('click', () => { const open = create.hidden; create.hidden = !open; addBtn.setAttribute('aria-expanded', String(open)); if (open) { $('#create-title').value = ''; $('#create-title').focus(); } });
kinds.forEach(b => b.addEventListener('click', () => { kind = b.dataset.kind; kinds.forEach(k => k.setAttribute('aria-pressed', String(k === b))); $('#create-title').focus(); }));
create.addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#create-title').value.trim(), slug = title.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
  if (!slug) return;
  const id = `${kind}:${slug}`;
  if (scene.byId.has(id)) { closeCreate(); return focus(id); } // it exists: show it, never write over it
  try {
    const r = await api(nodeUrl(id), { method: 'PUT', body: JSON.stringify({ kind, title }) });
    if (!r.ok) throw 0;
    closeCreate();
    await refresh(true);
    focus(id);
  } catch { say('Could not create that.'); }
});

// ── The graph: asked for every 4 seconds while the page is seen, and only redrawn when it changed ──────────────────
let timer = 0, asking = null;
function refresh(force) {
  if (asking && !force) return asking;
  const mine = asking = (async () => {
    let r;
    try { r = await api('/mind/api/graph', { headers: etag && !force ? { 'if-none-match': etag } : {}, cache: 'no-store' }); }
    catch { return; }
    if (r.status === 304) return;
    if (!r.ok) { if (!graph) { hint.hidden = false; hint.textContent = r.status === 401 || r.status === 403 ? 'Open Mind from blank to connect.' : 'Mind could not be read.'; } return; }
    const next = await r.json();
    etag = r.headers.get('etag') ?? (next.rev ? `"${next.rev}"` : '');
    if (g?.kind === 'drag') return; // never under his finger; the next ask brings it
    const same = graph && next.rev && next.rev === graph.rev;
    graph = next;
    if (same) return;
    scene = derive(graph);
    if (focusId && !scene.byId.has(focusId)) { focusId = null; ctrl3d?.focus(null); } // gone from the canvas; the open sheet stays until he closes it
    draw();
    ctrl3d?.update(shared());
    if (!opened) {
      // Opens fitted to what is alive (the front and middle shelves), in the mode last used on this device.
      opened = true;
      const near = scene.items.filter(i => i.shelf < 2).map(i => i.id);
      view = frame(near.length ? near : scene.items.map(i => i.id), { max: 1 }) ?? view;
      applyView();
      if (localStorage[MODE] === '3d') setMode('3d');
      if (initialFocus && scene.byId.has(initialFocus)) { focus(initialFocus); initialFocus = null; }
    } else resync();
  })().finally(() => { if (asking === mine) asking = null; });
  return mine;
}
function poll() { clearInterval(timer); if (document.hidden) return; refresh(); timer = setInterval(refresh, POLL); }
document.addEventListener('visibilitychange', poll);
applyView();
poll();

