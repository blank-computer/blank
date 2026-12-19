// Diagrams: a ```diagram block in a reply, drawn as a calm line drawing that can move, in place of ASCII boxes.
// The text stays the ground truth (it is what is kept on disk); this only reads it. One statement a line:
//
//   title How context flows                    a heading over the drawing
//   direction down                             the top level runs down (default: right)
//   dot|ring|pill|card|stack|plane|note id "Label" "smaller note" flags…          a node
//       flags: accent ghost dashed solid breathe small big huge, meter=60% badge="3"; a plane: items=40 hot=6
//   row / col / group id "Label"               the indented lines beneath run across / down / inside a region
//   a -> b: label                              an edge; also <-> -- ..> and ~> (a flow: packets travel along it)
//   scene "Caption"                            a beat; the lines after it say what it shows:
//       a ~> b: label                          this flow runs (an edge not drawn before appears for the scene)
//       id meter=30% badge="pruned"            a node changes for the scene
//       id into=other                          it settles into that one (seen in space; flat, say it with ghost)
//       show a b / hide a / focus a b / dim a  (a node first shown in a later scene is hidden until then)
//   slider budget "Bench budget" 10..100 = 40  a control under the drawing; toggle id "Label" = off is the other kind
//       bench meter=$budget items=$budget/6    what it drives, there and then, with nothing asked of any agent
//       (any number or flag, as ghost=$on; "$budget" in words; budget = 85 in a scene sets it for that scene)
//   view 3d                                    drawn in space, where a plugin serves /diagram3d.js (else as ever)
//
// What a scene names is lit and the rest dims. Nothing here measures the page: text widths are estimated, the layout
// is plain rows and columns, and all motion is CSS (diagram.css). So a drawing is a pure function of its text:
//
//   renderDiagram(text) -> '<blank-diagram …>' | null (nothing to draw: the block is shown as code)
//
// and <blank-diagram> brings itself to life wherever it lands (a settled turn, the live reply, any page): scenes that
// play while it is in view, their controls, the fit to a narrow window, and a tap to open it large.

const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n1 = n => Math.round(n * 10) / 10;
const key = s => String(s).toLowerCase();
const pretty = id => id.replace(/[_-]+/g, ' ');
const slug = s => key(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'node';
const unquote = s => { const t = s.trim(); return /^".*"$/.test(t) ? t.slice(1, -1).replace(/\\"/g, '"') : t; };
const leaves = it => (it.shape ? [it] : it.kids.flatMap(leaves));
const other = dir => (dir === 'row' ? 'col' : 'row');

// Inter's widths, near enough to size a box around words without asking the page.
function textWidth(text, size = 13, medium = false) {
  let em = 0;
  for (const ch of text) em += /[iljI.,:;'!|]/.test(ch) ? 0.27 : /[ftr()[\]\- "*/]/.test(ch) ? 0.36 : /[mwMW@%—]/.test(ch) ? 0.87 : /[A-Z0-9#&$?+=]/.test(ch) ? 0.66 : ch > '\u2e7f' ? 1 : 0.56;
  return em * size * (medium ? 1.04 : 1);
}
function wrap(text, max, size, medium) {
  const out = [];
  for (const part of String(text ?? '').split(/\\n|\n/)) {
    let line = '';
    for (const word of part.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size, medium) > max) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

const SHAPES = { dot: 'dot', ring: 'ring', circle: 'ring', pill: 'pill', node: 'pill', card: 'card', box: 'card', stack: 'stack', plane: 'plane', layer: 'plane', note: 'note', text: 'note' };
const NODE_FLAGS = ['accent', 'ghost', 'dashed', 'solid', 'breathe', 'small', 'big', 'huge', 'flat', 'standing'];
const EDGE_FLAGS = ['flow', 'dashed', 'accent', 'ghost', 'fast', 'slow'];
const ARROWS = {
  '->': { head: 1 }, '-->': { head: 1 }, '=>': { head: 1 }, '==>': { head: 1 }, '<-': { head: 1, rev: true },
  '<->': { head: 2 }, '<-->': { head: 2 }, '<=>': { head: 2 }, '--': { head: 0 }, '---': { head: 0 },
  '..>': { head: 1, dashed: true }, '-.->': { head: 1, dashed: true }, '..': { head: 0, dashed: true },
  '~>': { head: 1, flow: 1 }, '<~': { head: 1, flow: 1, rev: true }, '<~>': { head: 2, flow: 2 },
};
const ARROW = /\s*(<~>|<-->|<->|<=>|-\.->|-->|==>|\.\.>|->|~>|=>|<~|<-)\s*|\s+(---?|\.\.)\s+/g;
const mask = line => line.replace(/"(?:\\.|[^"\\])*"/g, q => `"${'_'.repeat(q.length - 2)}"`);

function tokens(text) {
  const out = [];
  for (const m of text.matchAll(/([\w-]+)=(?:"((?:\\.|[^"\\])*)"|(\S+))|"((?:\\.|[^"\\])*)"|(\S+)/g)) {
    if (m[1]) out.push({ k: key(m[1]), v: (m[2] ?? m[3]).replace(/\\"/g, '"') });
    else if (m[4] != null) out.push({ s: m[4].replace(/\\"/g, '"') });
    else out.push({ w: m[5] });
  }
  return out;
}
// A setting bound to a control: $budget, or scaled, as $budget/6 and $budget*2.
const bound = v => { const m = /^\$([\w-]+)(?:([*/])(\d*\.?\d+))?$/.exec(v); return m ? { $: key(m[1]), by: m[2] === '/' ? 1 / m[3] : m[2] ? Number(m[3]) : 1 } : null; };
const count = v => Math.min(160, Math.max(0, Number.parseInt(v, 10) || 0));
const shown = n => String(Math.round(n * 100) / 100);
const fill = (text, vars) => String(text ?? '').replace(/\$([A-Za-z][\w-]*)/g, (all, id) => (vars.has(key(id)) ? shown(vars.get(key(id))) : all));
// What a control is set to by a word: a slider's number kept in its range, a toggle's on or off.
const amount = (c, text) => (c.kind === 'toggle' ? Number(/^(on|true|yes|1)$/i.test(text)) : Math.min(c.max, Math.max(c.min, Number.isFinite(Number.parseFloat(text)) ? Number.parseFloat(text) : c.min)));
// Settings with the controls where they stand (vars: id -> number): numbers computed, flags decided, words filled.
function settle(a, vars, m) {
  const out = {};
  for (const [k, v] of Object.entries(a)) {
    if (v && typeof v === 'object') {
      const n = (vars.get(v.$) ?? 0) * v.by, percent = (m.vars.get(v.$)?.max ?? 1) * v.by > 1;
      out[k] = k === 'meter' ? Math.min(1, Math.max(0, percent ? n / 100 : n)) : k === 'items' || k === 'hot' ? count(n) : n !== 0;
    } else out[k] = typeof v === 'string' ? fill(v, vars) : v;
  }
  return out;
}
const ratio = v => { const n = Number.parseFloat(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, /%/.test(v) || n > 1 ? n / 100 : n)) : null; };
// The settings among a line's tokens go into `a`; the words and quoted strings left over are returned.
function settings(toks, flags, a) {
  return toks.filter(t => {
    if (t.k === 'meter') a.meter = bound(t.v) ?? ratio(t.v);
    else if (t.k === 'items' || t.k === 'hot') a[t.k] = bound(t.v) ?? count(t.v);
    else if (t.k === 'badge' || t.k === 'label' || t.k === 'note') a[t.k] = t.v;
    else if (t.k === 'into') a.into = key(t.v); // where it settles for a scene: drawn in space (flat, it stays put)
    else if (t.k && flags.includes(t.k)) a[t.k] = bound(t.v) ?? !/^(off|false|no|0)$/i.test(t.v); // a flag a control decides
    else if (t.w && flags.includes(key(t.w))) a[key(t.w)] = true;
    else return !t.k;
    return false;
  });
}

// "a -> b, c ~> d flow: label": every edge the line draws, its ends still as written.
function edgesIn(line) {
  const masked = mask(line);
  let cuts = [...masked.matchAll(ARROW)], body = line, label;
  if (!cuts.length) return null;
  const colon = masked.indexOf(':', cuts[0].index);
  if (colon >= 0) { label = unquote(line.slice(colon + 1)); body = line.slice(0, colon); cuts = cuts.filter(c => c.index < colon); }
  const names = toks => toks.flatMap(t => (t.s != null ? [{ label: t.s }] : (t.w ?? '').split(',').filter(Boolean).map(id => ({ id }))));
  const lists = [];
  let at = 0;
  for (const c of cuts) { lists.push(names(tokens(body.slice(at, c.index)))); at = c.index + c[0].length; }
  const tail = tokens(body.slice(at));
  let n = 1;
  while (n < tail.length && (/,$/.test(tail[n - 1].w ?? '') || /^,/.test(tail[n].w ?? ''))) n += 1;
  lists.push(names(tail.slice(0, n)));
  if (lists.some(list => !list.length)) return null;
  const a = {};
  for (const t of settings(tail.slice(n), EDGE_FLAGS, a)) if (t.s != null) label ??= t.s;
  label ??= a.label;
  return cuts.flatMap((c, i) => {
    const arrow = ARROWS[c[1] ?? c[2]];
    return lists[i].flatMap(x => lists[i + 1].map(y => ({
      from: arrow.rev ? y : x, to: arrow.rev ? x : y, head: arrow.head, flow: arrow.flow ?? (a.flow ? 1 : 0), label: label ?? '',
      gate: typeof a.flow === 'object' ? a.flow : undefined, // flow=$on: it runs while the control says so
      dashed: arrow.dashed || a.dashed || false, accent: a.accent ?? false, ghost: a.ghost ?? false, speed: a.fast ? 'fast' : a.slow ? 'slow' : '',
    })));
  });
}

// The text as a model: nodes in boxes (rows, columns, groups), edges between them, scenes over them. Lines it cannot
// read are kept in `skipped` and never stop the rest.
export function parseDiagram(text) {
  const m = { title: '', view: '', root: { box: 'row', kids: [], root: true }, items: new Map(), nodes: [], groups: [], edges: [], scenes: [], controls: [], vars: new Map(), skipped: [] };
  const open = [{ indent: -1, box: m.root }];
  let scene = null;
  const place = (it, indent) => { while (open.length > 1 && open.at(-1).indent >= indent) open.pop(); open.at(-1).box.kids.push(it); };
  const find = r => m.items.get(key(r.id ?? '')) ?? [...m.items.values()].find(it => key(it.label ?? '') === key(r.label ?? r.id));
  const unique = id => { let out = id, n = 1; while (m.items.has(key(out))) out = `${id}-${n += 1}`; return out; };
  const add = (n, indent) => {
    const had = n.id != null && m.items.get(key(n.id));
    if (had?.shape) { had.shape = n.shape; had.label = n.label ?? had.label; had.note = n.note ?? had.note; Object.assign(had.a, n.a); return had; }
    n.id = unique(n.id ?? slug(n.label ?? n.shape));
    n.label ??= pretty(n.id);
    n.i = m.nodes.length;
    m.nodes.push(n); m.items.set(key(n.id), n); place(n, indent);
    return n;
  };
  // A node's line, after its shape: an id, "Label", "note", flags and settings in any order.
  const node = (shape, toks, id) => {
    const n = { shape, id, a: {} };
    for (const t of settings(toks, NODE_FLAGS, n.a)) {
      if (t.s != null) { if (n.label == null) n.label = t.s; else n.note ??= t.s; } else if (n.id == null && n.label == null) n.id = t.w;
    }
    for (const k of ['label', 'note']) if (n.a[k] != null) { n[k] = n.a[k]; delete n.a[k]; }
    return n;
  };
  for (const raw of String(text).replace(/[“”]/g, '"').replace(/\t/g, '    ').split('\n')) {
    const body = raw.trim(), indent = scene ? -1 : raw.length - raw.trimStart().length;
    if (!body || /^(#|\/\/)/.test(body)) continue;
    const word = key(/^[\w-]+/.exec(body)?.[0] ?? ''), rest = body.slice(word.length).replace(/^\s*:?\s*/, '');
    const masked = mask(body), arrow = new RegExp(ARROW.source).exec(masked);
    const edgeFirst = arrow && !/\s/.test(masked.slice(0, arrow.index).trim()); // "title -> x" is an edge from a node called title
    if (!edgeFirst && word === 'title') { m.title = unquote(rest); continue; }
    if (!edgeFirst && /^(direction|dir|layout)$/.test(word)) { m.root.box = /^(down|col|vertical|tb|td)/i.test(rest) ? 'col' : 'row'; continue; }
    if (!edgeFirst && word === 'view') { m.view = /3d/i.test(rest) ? '3d' : ''; continue; }
    if (!edgeFirst && (word === 'slider' || word === 'toggle')) {
      const [, id, label, tail] = /^([\w-]+)?\s*(?:"((?:\\.|[^"\\])*)")?(.*)$/.exec(rest);
      if (!id) { m.skipped.push(body); continue; }
      const range = /(-?\d*\.?\d+)\s*\.\.\s*(-?\d*\.?\d+)/.exec(tail), step = /\bstep[= ](\d*\.?\d+)/.exec(tail), unit = /\bunit="?([^"\s]*)"?/.exec(tail);
      const min = word === 'toggle' ? 0 : Number(range?.[1] ?? 0), max = word === 'toggle' ? 1 : Number(range?.[2] ?? 100);
      const c = { kind: word, id: key(id), label: label?.replace(/\\"/g, '"') ?? pretty(id), min: Math.min(min, max), max: Math.max(min, max), step: Number(step?.[1]) || (Math.abs(max - min) > 5 ? 1 : Math.abs(max - min) / 100 || 1), unit: unit?.[1] ?? '' };
      c.value = amount(c, /=\s*(\S+)/.exec(tail.replace(/\b(step|unit)=\S+/g, ''))?.[1] ?? '');
      m.controls.push(c);
      m.vars.set(c.id, c);
      continue;
    }
    const assign = /^\$?([\w-]+)\s*=\s*(\S+)$/.exec(body), ctl = assign && m.vars.get(key(assign[1]));
    if (ctl) { // budget = 85: where a control stands, for this scene or from the start
      if (scene) scene.ops.push({ t: 'var', id: ctl.id, value: amount(ctl, assign[2]) }); else ctl.value = amount(ctl, assign[2]);
      continue;
    }
    if (!edgeFirst && word === 'scene') {
      const toks = tokens(rest), quoted = toks[0]?.s != null;
      const caption = quoted ? toks[0].s : rest, secs = quoted && toks.slice(1).map(t => /^(\d+(?:\.\d+)?)s$/.exec(t.w ?? '')?.[1]).find(Boolean);
      m.scenes.push(scene = { caption, dur: secs ? secs * 1000 : Math.min(8000, Math.max(3400, 2400 + caption.length * 50)), ops: [] });
      continue;
    }
    if (scene && !edgeFirst && /^(show|hide|focus|dim)$/.test(word)) {
      const names = rest.split(/[\s,]+/).filter(Boolean).map(unquote);
      scene.ops.push({ t: word, all: names.some(x => /^(all|\*)$/i.test(x)), nodes: names.flatMap(x => { const it = find({ id: x }); return it ? leaves(it) : []; }) });
      continue;
    }
    if (arrow) {
      const made = edgesIn(body.replace(/^flow\s+/i, '')), flowing = /^flow\s/i.test(body);
      if (!made) { m.skipped.push(body); continue; }
      for (const e of made) {
        e.from = find(e.from) ?? add({ shape: 'pill', id: e.from.id, label: e.from.label, a: {} }, indent);
        e.to = find(e.to) ?? add({ shape: 'pill', id: e.to.id, label: e.to.label, a: {} }, indent);
        if (flowing && !e.flow) e.flow = 1;
        if (!scene) { m.edges.push(e); continue; }
        // In a scene an edge speaks of the one already drawn between those two, or appears for this scene alone.
        let base = m.edges.find(x => (x.from === e.from && x.to === e.to) || (x.from === e.to && x.to === e.from));
        if (!base) m.edges.push(base = { ...e, flow: 0, label: '', only: new Set() });
        base.only?.add(m.scenes.length - 1);
        scene.ops.push({ t: 'edge', e: base, dir: base.from === e.from ? 1 : -1, flow: e.flow, gate: e.gate, label: e.label || null, accent: e.accent, dashed: e.dashed, ghost: e.ghost, speed: e.speed });
      }
      continue;
    }
    if (/^(row|col|column|group)$/.test(word)) {
      const a = {}, toks = settings(tokens(rest), ['accent', 'ghost', 'dashed', 'row', 'col', 'column', 'down', 'right'], a);
      const box = { box: word.startsWith('col') || a.col || a.column || a.down ? 'col' : 'row', kids: [], a };
      if (word === 'group') {
        const id = toks.find(t => t.w)?.w, label = a.label ?? toks.find(t => t.s != null)?.s;
        Object.assign(box, { group: true, id: unique(id ?? slug(label ?? 'group')), label: label ?? (id ? pretty(id) : '') });
        m.items.set(key(box.id), box);
        m.groups.push(box);
      }
      place(box, indent);
      open.push({ indent, box });
      continue;
    }
    if (SHAPES[word]) {
      const n = add(node(SHAPES[word], tokens(rest)), indent);
      if (scene) scene.ops.push({ t: 'show', nodes: [n] }); // a node first drawn in a scene arrives with it
      continue;
    }
    const first = body.split(/\s+/, 1)[0], it = find({ id: first });
    if (it?.shape) { // a node named again: changed for this scene, or for good outside one
      const change = node(it.shape, tokens(body.slice(first.length)), it.id);
      const a = { ...change.a, ...(change.label != null && { label: change.label }), ...(change.note != null && { note: change.note }) };
      if (scene) scene.ops.push({ t: 'set', node: it, a });
      else { it.label = a.label ?? it.label; it.note = a.note ?? it.note; Object.assign(it.a, change.a); }
      continue;
    }
    m.skipped.push(body);
  }
  return m;
}

// What each scene shows, per node, edge and group. A drawing without scenes has one, with everything as written.
function stagesOf(m) {
  const scenes = m.scenes.length ? m.scenes : [{ caption: '', dur: 0, ops: [] }];
  const born = new Map();
  scenes.forEach((s, k) => { for (const o of s.ops) if (o.t === 'show') for (const n of o.nodes) if (!born.has(n)) born.set(n, k); });
  return scenes.map((s, k) => {
    const lit = new Set(), dim = new Set(), off = new Set(), set = new Map(), via = new Map();
    let all = false;
    for (const o of s.ops) {
      if (o.t === 'edge') { via.set(o.e, o); for (const n of [...leaves(o.e.from), ...leaves(o.e.to)]) lit.add(n); }
      else if (o.t === 'set') { set.set(o.node, { ...set.get(o.node), ...o.a }); lit.add(o.node); }
      else if (o.t !== 'var') { all ||= o.all; for (const n of o.nodes) (o.t === 'hide' ? off : o.t === 'dim' ? dim : lit).add(n); }
    }
    const spot = lit.size > 0 && !all;
    const nodes = m.nodes.map(n => ({
      a: { ...n.a, label: n.label, note: n.note, ...set.get(n) },
      vis: off.has(n) || born.get(n) > k ? 'off' : dim.has(n) || (spot && !lit.has(n)) ? 'dim' : 'on',
    }));
    const visOf = it => { const v = leaves(it).map(n => nodes[n.i].vis); return !v.length || v.includes('on') ? 'on' : v.includes('dim') ? 'dim' : 'off'; };
    const edges = m.edges.map(e => {
      const o = via.get(e), ends = [visOf(e.from), visOf(e.to)];
      return {
        flow: o?.flow ? (o.flow === 2 ? 2 : o.flow * o.dir) : e.flow, label: o?.label ?? e.label, gate: o?.gate ?? e.gate,
        accent: e.accent || o?.accent, dashed: e.dashed || o?.dashed, ghost: e.ghost || o?.ghost, speed: o?.speed || e.speed,
        vis: (e.only && !e.only.has(k)) || ends.includes('off') ? 'off' : o ? 'on' : ends.includes('dim') ? 'dim' : 'on',
      };
    });
    return { caption: s.caption, dur: s.dur, nodes, edges, groups: m.groups.map(visOf), vars: new Map(s.ops.filter(o => o.t === 'var').map(o => [o.id, o.value])) };
  });
}

// A node's words: its label and smaller note, wrapped to its shape.
function words(shape, a, beside) {
  const inside = shape === 'card' || shape === 'stack', plain = shape === 'note';
  const L = shape === 'pill' ? [String(a.label ?? '').replace(/\\n|\n/g, ' ')].filter(Boolean) : wrap(a.label, plain ? 190 : inside ? 168 : beside ? 108 : 124, plain ? 12.5 : 13, !plain);
  const N = wrap(a.note, inside ? 176 : beside ? 116 : 136, 11.5);
  const lw = Math.max(0, ...L.map(t => textWidth(t, plain ? 12.5 : 13, !plain))), nw = Math.max(0, ...N.map(t => textWidth(t, 11.5)));
  return { L, N, lw, nw, w: Math.max(lw, nw), h: L.length * 16 + N.length * 14.5 + (L.length && N.length ? 1 : 0) };
}

// A node's box and the shape within it, big enough for every scene's words (and wherever its controls may stand). (ax, ay) is the shape's centre in the
// box: rows and columns line nodes up on it, so edges between them run straight whatever hangs beneath. Words outside
// a shape hang beneath it in a row and stand beside it in a column, clear of the edges either way.
function measure(n, vars, col) {
  const lying = n.a.flat || (!n.a.standing && col);
  const a = n.a, s = a.huge ? 1.7 : a.big ? 1.28 : a.small ? 0.78 : 1;
  const any = k => vars.some(v => v[k] != null && v[k] !== false && v[k] !== '');
  const all = vars.map(v => words(n.shape, v, col)), most = k => Math.max(0, ...all.map(w => w[k]));
  const tw = most('w'), th = most('h'), meter = any('meter');
  const g = { s, meter, halo: any('breathe'), items: Math.max(0, ...vars.map(v => v.items ?? 0)), badge: Math.max(0, ...vars.map(v => (v.badge ? textWidth(String(v.badge), 10.5, true) + 12 : 0))) };
  if (n.shape === 'dot' || n.shape === 'ring') {
    const R = (n.shape === 'dot' ? 7 : 15) * (s > 1 ? 1 + (s - 1) * 0.9 : s), T = R + (meter ? 7 : 0);
    Object.assign(g, { R, round: true, hw: T, hh: T }, col
      ? { w: 2 * T + 2 + (tw ? 9 + tw : 0) + (g.badge ? g.badge + 7 : 0), h: Math.max(2 * T, th), ax: T + 1, textLeft: 2 * T + 11 }
      : { w: Math.max(2 * T + 2, tw), h: 2 * T + (th ? 7 + th : 0), ay: T, textTop: 2 * T + 7 });
  } else if (n.shape === 'pill') {
    const H = Math.round(32 * (s < 1 ? 0.84 : Math.min(s, 1.3))), pw = Math.max(52, most('lw') + 28), below = meter ? 10 : 0, nh = Math.max(0, ...all.map(w => w.N.length)) * 14.5;
    Object.assign(g, { H, pw, hw: pw / 2, hh: H / 2 }, col
      ? { w: pw + (nh ? 10 + most('nw') : 0), h: Math.max(H + below, nh), ax: pw / 2, ay: Math.max(H, nh) / 2, textLeft: pw + 10 }
      : { w: Math.max(pw, most('nw')), h: H + below + (nh ? 5 + nh : 0), ay: H / 2, textTop: H + below + 5 });
  } else if (n.shape === 'card' || n.shape === 'stack') {
    const D = n.shape === 'stack' ? 8 : 0, cw = Math.max(84 * s, tw + 28 * Math.max(1, s)), ch = Math.max(40 * s, th + 22 * Math.max(1, s) + (meter ? 11 : 0));
    Object.assign(g, { D, cw, ch, hw: cw / 2, hh: ch / 2, w: cw + D, h: ch + D, ax: cw / 2, ay: D + ch / 2 });
  } else if (n.shape === 'plane') {
    // A sheet seen at an angle: standing in a row, lying in a column (where a big one grows less, to fit a phone).
    const k = lying ? 1 + (s - 1) * 0.6 : s, pw = (lying ? 150 : 78) * k, ph = (lying ? 56 : 106) * k, lean = lying ? 0.53 : 0.176;
    const bw = lying ? pw + ph * lean : pw, bh = lying ? ph : ph + pw * lean;
    Object.assign(g, { lying, lean, pw, ph, hw: pw / 2, hh: ph / 2 }, col
      ? { w: bw + 6 + (tw ? 10 + tw : 0), h: Math.max(bh + 6, th), ax: bw / 2, ay: Math.max(bh, th) / 2, textLeft: bw + 14 }
      : { w: Math.max(bw + 8, tw), h: bh + 6 + (th ? 5 + th : 0), ay: bh / 2, textTop: bh + 9 });
  } else Object.assign(g, { hw: tw / 2 + 3, hh: th / 2 + 2, w: tw, h: th, ay: th / 2, textTop: 0 });
  g.ax ??= g.w / 2;
  g.ay ??= g.h / 2;
  return g;
}

const bez = (p, t) => { const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t; return [a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0], a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1]]; };
const GAP = 4.5; // between a shape's edge and an edge's end

// Where everything stands. v: 0 as written, 1 with the top level turned (a row down, a column across), 2 with every
// level turned. Rows and columns only: a child follows the last, lined up on centres; what runs between two neighbours
// decides the gap between them.
function layout(m, stages, v, spans) {
  const pos = new Map();
  const dirOf = box => (v === 2 || (v === 1 && box.root) ? other(box.box) : box.box);
  const under = it => (it.under ??= new Set([it, ...(it.kids ?? []).flatMap(k => [...under(k)])]));
  const labelSize = i => { let w = 0, lines = 0; for (const s of stages) for (const vars of spans) { const l = wrap(fill(s.edges[i].label, vars), 120, 11.5); lines = Math.max(lines, l.length); w = Math.max(w, ...l.map(t => textWidth(t, 11.5))); } return { w, lines }; };
  function gap(a, b, dir) {
    let g = 22;
    m.edges.forEach((e, i) => {
      if (!(under(a).has(e.from) && under(b).has(e.to)) && !(under(a).has(e.to) && under(b).has(e.from))) return;
      const { w, lines } = labelSize(i);
      g = Math.max(g, dir === 'row' ? 46 : 38, lines ? (dir === 'row' ? w + 26 : lines * 13.5 + 30) : 0);
    });
    return g;
  }
  function size(it, parentDir) {
    let g;
    if (it.shape) g = measure(it, stages.flatMap(s => spans.map(vars => settle(s.nodes[it.i].a, vars, m))), parentDir === 'col');
    else {
      const row = dirOf(it) === 'row', kids = it.kids.map(k => size(k, row ? 'row' : 'col'));
      const lead = Math.max(0, ...kids.map(k => (row ? k.ay : k.ax))), trail = Math.max(0, ...kids.map(k => (row ? k.h - k.ay : k.w - k.ax)));
      let at = 0;
      const spots = kids.map((k, i) => { const p = row ? [at, lead - k.ay] : [lead - k.ax, at]; at += (row ? k.w : k.h) + (i < kids.length - 1 ? gap(it.kids[i], it.kids[i + 1], row ? 'row' : 'col') : 0); return p; });
      g = row ? { w: at, h: lead + trail, ax: at / 2, ay: lead } : { w: lead + trail, h: at, ax: lead, ay: at / 2 };
      if (it.group) {
        const head = it.label ? 20 : 0, w = Math.max(g.w + 28, textWidth(it.label, 11.5, true) + 28), dx = (w - g.w) / 2;
        g = { w, h: g.h + 28 + head, ax: g.ax + dx, ay: g.ay + 14 + head, spots: spots.map(([x, y]) => [x + dx, y + 14 + head]) };
      } else g.spots = spots;
    }
    pos.set(it, g);
    return g;
  }
  function put(it, x, y) {
    const g = pos.get(it);
    Object.assign(g, { x, y }, it.shape ? { cx: x + g.ax, cy: y + g.ay } : { cx: x + g.w / 2, cy: y + g.h / 2, hw: g.w / 2, hh: g.h / 2 });
    it.kids?.forEach((k, i) => put(k, x + g.spots[i][0], y + g.spots[i][1]));
  }
  size(m.root, 'row');
  put(m.root, 0, 0);

  // Edges: straight between neighbours on a line, a soft S between nodes that are not, an arc over whatever stands
  // between (above a row, left of a column), a small loop from a node to itself.
  const pairs = new Map(), order = new Map([...m.items.values()].map((it, i) => [it, i]));
  for (const e of m.edges) { e.pair = [order.get(e.from), order.get(e.to)].sort().join(); pairs.set(e.pair, (pairs.get(e.pair) ?? 0) + 1); }
  const nth = new Map();
  const plans = m.edges.map((e, i) => {
    const A = pos.get(e.from), B = pos.get(e.to), k = nth.get(e.pair) ?? 0;
    nth.set(e.pair, k + 1);
    const off = (k - (pairs.get(e.pair) - 1) / 2) * 11; // two edges between the same pair run side by side
    if (e.from === e.to) return { kind: 'loop', A };
    const dx = B.cx - A.cx, dy = B.cy - A.cy, gx = Math.abs(dx) - A.hw - B.hw, gy = Math.abs(dy) - A.hh - B.hh;
    const flat = Math.abs(dy) < 3 && gx > 0, upright = Math.abs(dx) < 3 && gy > 0;
    if (flat || upright) {
      const lo = Math.min(flat ? A.cx : A.cy, flat ? B.cx : B.cy), hi = Math.max(flat ? A.cx : A.cy, flat ? B.cx : B.cy);
      // What stands on the line between them; then whatever the arc round those would itself run into.
      const near = P => (flat ? P.y : P.x), far = P => (flat ? P.y + P.h : P.x + P.w), axis = flat ? A.cy : A.cx;
      const span = m.nodes.filter(n => !under(e.from).has(n) && !under(e.to).has(n)).map(n => pos.get(n)).filter(P => (flat ? P.cx > lo && P.cx < hi : P.cy > lo && P.cy < hi));
      const between = span.filter(P => near(P) <= axis + 4 && far(P) >= axis - 4);
      if (!between.length) return { kind: 'line', h: flat, A, B, off };
      let top = Math.min(flat ? A.cy - A.hh : A.cx - A.hw, flat ? B.cy - B.hh : B.cx - B.hw);
      for (let grew = true; grew;) {
        top = Math.min(top, ...between.map(near));
        const more = span.filter(P => !between.includes(P) && far(P) >= top - 22 && near(P) <= axis);
        grew = more.length > 0;
        between.push(...more);
      }
      return { kind: 'arc', h: flat, A, B, top, lo, hi, words: labelSize(i) };
    }
    if (gx >= 18 && gx >= gy) return { kind: 'bend', h: true, A, B, off };
    if (gy >= 14) return { kind: 'bend', h: false, A, B, off };
    return { kind: 'direct', A, B };
  });
  // Arcs over the same stretch nest: the shorter one inside, the next clear of it and of its label.
  const arcs = plans.filter(p => p.kind === 'arc').sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo));
  arcs.forEach((p, i) => {
    p.lift = arcs.slice(0, i).filter(q => q.h === p.h && q.lo < p.hi && q.hi > p.lo)
      .reduce((most, q) => Math.max(most, q.lift + 14 + (q.words.lines ? (q.h ? q.words.lines * 13.5 + 6 : q.words.w + 14) : 0)), 0);
  });
  const rim = (P, tx, ty) => { // where the line from a shape's centre towards a point leaves the shape
    const dx = tx - P.cx, dy = ty - P.cy, d = Math.hypot(dx, dy) || 1;
    const t = P.round ? P.hw + GAP : Math.min((P.hw + GAP) / Math.abs(dx / d), (P.hh + GAP) / Math.abs(dy / d));
    return [P.cx + (dx / d) * t, P.cy + (dy / d) * t];
  };
  const paths = plans.map((p, i) => {
    const e = m.edges[i], { A, B } = p;
    let pts, side = 1;
    // u runs along the edge's main axis and v across it, so one rule draws both a row's edges and a column's.
    const uv = P => (p.h ? { u: P.cx, v: P.cy, hu: P.hw, hv: P.hh } : { u: P.cy, v: P.cx, hu: P.hh, hv: P.hw });
    const xy = (u, w) => (p.h ? [u, w] : [w, u]);
    if (p.kind === 'loop') {
      const top = A.cy - A.hh - GAP;
      pts = [[A.cx - 7, top], [A.cx - 30, top - 34], [A.cx + 30, top - 34], [A.cx + 7, top]];
      side = -1;
    } else if (p.kind === 'direct') {
      const p0 = rim(A, B.cx, B.cy), p3 = rim(B, A.cx, A.cy);
      pts = [p0, [p0[0] + (p3[0] - p0[0]) / 3, p0[1] + (p3[1] - p0[1]) / 3], [p0[0] + (p3[0] - p0[0]) * 2 / 3, p0[1] + (p3[1] - p0[1]) * 2 / 3], p3];
    } else {
      const a = uv(A), b = uv(B), s = Math.sign(b.u - a.u) || 1;
      if (p.kind === 'arc') {
        // A plane's edge leans: the arc meets it where it really is.
        const lean = (P, u) => (P.lean && P.lying === !p.h ? (u - (p.h ? P.cx : P.cy)) * P.lean : 0);
        const u0 = a.u + s * Math.min(a.hu * 0.5, 10), u3 = b.u - s * Math.min(b.hu * 0.5, 10), v0 = a.v - a.hv - GAP - lean(A, u0), v3 = b.v - b.hv - GAP - lean(B, u3);
        const peak = p.top - 22 - p.lift;
        const vc = Math.min(v0, v3) + (Math.min(peak, v0 - 16, v3 - 16) - Math.min(v0, v3)) / 0.75, tuck = Math.min(14, Math.abs(u3 - u0) * 0.08) * s;
        pts = [xy(u0, v0), xy(u0 + tuck, vc), xy(u3 - tuck, vc), xy(u3, v3)];
        side = -1;
      } else {
        const u0 = a.u + s * (a.hu + GAP), u3 = b.u - s * (b.hu + GAP), k = p.kind === 'bend' ? (u3 - u0) / 2 : (u3 - u0) / 3;
        pts = [xy(u0, a.v + p.off), xy(u0 + k, a.v + p.off), xy(u3 - k, b.v + p.off), xy(u3, b.v + p.off)];
        if (p.off < 0) side = -1;
        else if (p.off === 0 && p.h) side = -1; // a lone label rides above its line
      }
    }
    const P = pts.map(q => q.map(n1)), d = q => `M${q[0]} C${q[1]} ${q[2]} ${q[3]}`;
    let len = 0, last = pts[0];
    const samples = [pts[0]];
    for (let t = 1; t <= 16; t++) { const q = bez(pts, t / 16); len += Math.hypot(q[0] - last[0], q[1] - last[1]); samples.push(last = q); }
    const head = (tip, from) => { // an open chevron, in the hand of the dock's icons
      const at = Math.atan2(tip[1] - from[1], tip[0] - from[0]), w = 0.47, l = 6.5;
      return `M${n1(tip[0] - l * Math.cos(at - w))},${n1(tip[1] - l * Math.sin(at - w))} L${n1(tip[0])},${n1(tip[1])} L${n1(tip[0] - l * Math.cos(at + w))},${n1(tip[1] - l * Math.sin(at + w))}`;
    };
    const back = (a, b) => (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.5 ? b : null);
    const mid = bez(pts, 0.5), next = bez(pts, 0.52);
    return {
      kind: p.kind, h: Boolean(p.h), off: p.off ?? 0, lift: p.lift ?? 0, // how it was routed, for whoever draws it otherwise
      d: d(P), rd: d([...P].reverse()), len, samples, mid, side, grad: p.kind === 'loop' ? null : [pts[0], pts[3]],
      heads: [e.head ? head(pts[3], back(pts[3], pts[2]) ?? pts[0]) : '', e.head === 2 ? head(pts[0], back(pts[0], pts[1]) ?? pts[3]) : ''].join(''),
      level: Math.abs(next[0] - mid[0]) >= Math.abs(next[1] - mid[1]), lines: labelSize(i),
    };
  });

  // The frame: everything drawn, and a little air.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (ax, ay, bx, by) => { x0 = Math.min(x0, ax); y0 = Math.min(y0, ay); x1 = Math.max(x1, bx); y1 = Math.max(y1, by); };
  for (const [it, g] of pos) {
    if (it.root || (!it.shape && !it.group)) continue;
    grow(g.x, g.y, g.x + g.w, g.y + g.h);
    if (it.shape) grow(g.cx - g.hw - 2, g.cy - g.hh - (g.badge ? 12 : 2), g.cx + g.hw + (g.badge ? g.badge / 2 + 2 : 2), g.cy + g.hh + 2);
  }
  for (const p of paths) {
    for (const [x, y] of p.samples) grow(x - 5, y - 5, x + 5, y + 5);
    const { w, lines } = p.lines, [x, y] = p.mid;
    if (!lines) continue;
    if (p.level) grow(x - w / 2 - 3, p.side < 0 ? y - 8 - lines * 13.5 : y + 4, x + w / 2 + 3, p.side < 0 ? y : y + 8 + lines * 13.5);
    else grow(p.side < 0 ? x - 10 - w : x, y - lines * 7 - 2, p.side < 0 ? x : x + 10 + w, y + lines * 7 + 2);
  }
  if (x0 === Infinity) grow(0, 0, 1, 1);
  const pad = 10;
  return { pos, paths, x: Math.floor(x0 - pad), y: Math.floor(y0 - pad), W: Math.ceil(x1 - x0 + 2 * pad), H: Math.ceil(y1 - y0 + 2 * pad) };
}

// A seeded scatter (mulberry32), so a plane's marks stand where they stood last time.
function scatter(seed) {
  let s = [...seed].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const bar = (x, y, w) => `<g class="dg-meter"><rect class="dg-track" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="4" rx="2"/><rect class="dg-fill" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="4" rx="2"/></g>`;
const box = (cls, x, y, w, h, rx) => `<rect class="${cls}" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="${n1(rx)}"/>`;
const itemClass = (j, a) => `dg-item${j < (a.hot ?? 0) ? ' dg-hot' : ''}${j >= (a.items ?? 0) ? ' dg-gone' : ''}`;

// The part of a node that never changes: its shape, in place.
function shapeOf(n, g, a) {
  const cx = n1(g.cx), cy = n1(g.cy), at = `cx="${cx}" cy="${cy}"`;
  if (g.round) {
    const arc = g.meter ? `<g class="dg-meter"><circle class="dg-arc-track" ${at} r="${n1(g.R + 5)}"/><circle class="dg-arc" ${at} r="${n1(g.R + 5)}" pathLength="1" transform="rotate(-90 ${cx} ${cy})"/></g>` : '';
    return `${g.halo ? `<circle class="dg-halo" ${at} r="${n1(g.R)}"/>` : ''}<circle class="${n.shape === 'dot' ? 'dg-core' : 'dg-face'}" ${at} r="${n1(g.R)}"/>${arc}`;
  }
  if (n.shape === 'pill') {
    const x = g.cx - g.pw / 2, y = g.cy - g.H / 2, r = g.H / 2;
    return `${g.halo ? box('dg-halo dg-wide', x, y, g.pw, g.H, r) : ''}${box('dg-shadow', x, y + 1.5, g.pw, g.H, r)}${box('dg-face', x, y, g.pw, g.H, r)}${g.meter ? bar(x + 10, y + g.H + 5, g.pw - 20) : ''}`;
  }
  if (n.shape === 'card' || n.shape === 'stack') {
    const x = g.cx - g.cw / 2, y = g.cy - g.ch / 2, r = 10 * Math.min(1.2, Math.max(0.8, g.s));
    const backs = g.D ? [8, 4].map(d => box('dg-back', x + d, y - d, g.cw, g.ch, r)).join('') : '';
    return `${backs}${g.halo ? box('dg-halo dg-wide', x, y, g.cw, g.ch, r) : ''}${box('dg-shadow', x, y + 1.5, g.cw, g.ch, r)}${box('dg-face', x, y, g.cw, g.ch, r)}${g.meter ? bar(x + 14, y + g.ch - 14, g.cw - 28) : ''}`;
  }
  if (n.shape === 'plane') {
    const x = -g.pw / 2, y = -g.ph / 2, rand = scatter(n.id);
    let marks = '';
    if (g.items) {
      const iw = g.pw - 18, ih = g.ph - 18 - (g.meter ? 10 : 0), cols = Math.max(1, Math.round(Math.sqrt(g.items * iw / ih / 2.4))), rows = Math.ceil(g.items / cols);
      const cells = Array.from({ length: cols * rows }, (_, i) => i);
      for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
      const cw = iw / cols, rh = ih / rows, mh = Math.min(3, rh * 0.42);
      for (let j = 0; j < g.items; j++) {
        const c = cells[j] % cols, r = Math.floor(cells[j] / cols), w = Math.min(18, cw * (0.45 + rand() * 0.4));
        marks += `<rect class="${itemClass(j, a)}" x="${n1(x + 9 + c * cw + rand() * (cw - w) * 0.6)}" y="${n1(y + 9 + r * rh + (rh - mh) / 2)}" width="${n1(w)}" height="${n1(mh)}" rx="${n1(mh / 2)}"/>`;
      }
    }
    return `<g transform="translate(${cx} ${cy}) ${g.lying ? 'skewX(-28)' : 'skewY(-10)'}">${box('dg-depth', x + 4, y + 5, g.pw, g.ph, 3)}${g.halo ? box('dg-halo dg-wide', x, y, g.pw, g.ph, 3) : ''}${box('dg-face', x, y, g.pw, g.ph, 3)}${marks}${g.meter ? bar(x + 9, -y - 13, g.pw - 18) : ''}</g>`;
  }
  return '';
}
// The parts a scene can change: a node's words, and its badge.
function textOf(n, g, a) {
  const beside = g.textLeft != null, w = words(n.shape, a, beside);
  const run = (lines, cls, top, lh, drop, out) => lines.map((t, i) => `<text class="${cls}${out && beside ? ' dg-start' : ''}" x="${n1(out && beside ? g.x + g.textLeft : g.cx)}" y="${n1(top + i * lh + drop)}">${esc(t)}</text>`).join('');
  if (n.shape === 'pill') return `<g class="dg-in">${run(w.L, 'dg-label', g.cy - 8, 16, 12.5)}</g>${run(w.N, 'dg-sub', beside ? g.cy - w.N.length * 7.25 : g.y + g.textTop, 14.5, 11, true)}`;
  if (n.shape === 'card' || n.shape === 'stack') {
    const top = g.cy - g.ch / 2 + (g.ch - (g.meter ? 11 : 0) - w.h) / 2;
    return `<g class="dg-in">${run(w.L, 'dg-label', top, 16, 12.5)}${run(w.N, 'dg-sub', top + w.L.length * 16 + (w.L.length ? 1 : 0), 14.5, 11)}</g>`;
  }
  const top = beside ? g.cy - w.h / 2 : g.y + g.textTop;
  return run(w.L, n.shape === 'note' ? 'dg-note' : 'dg-label', top, 16, 12.5, true) + run(w.N, 'dg-sub', top + w.L.length * 16 + (w.L.length ? 1 : 0), 14.5, 11, true);
}
function badgeOf(n, g, a) {
  if (!a.badge) return '';
  const w = textWidth(String(a.badge), 10.5, true) + 12, beside = g.round && g.textLeft != null && words(n.shape, a, true);
  // Beside a dot in a column the badge follows its label, clear of the edges above and below.
  if (beside) return `${box('dg-badge-bg', g.x + g.textLeft + beside.lw + 7, g.cy - beside.h / 2, w, 16, 8)}<text class="dg-badge-t" x="${n1(g.x + g.textLeft + beside.lw + 7 + w / 2)}" y="${n1(g.cy - beside.h / 2 + 11.7)}">${esc(a.badge)}</text>`;
  const x = g.round ? g.cx + g.R * 0.7 + w / 2 - 3 : g.cx + g.hw - 4 + (g.lying ? g.ph * 0.26 : 0), y = g.round ? g.cy - g.R - 8 : g.cy - g.hh - 2 - (n.shape === 'plane' && !g.lying ? g.pw * 0.088 : 0);
  return `${box('dg-badge-bg', x - w / 2, y - 8, w, 16, 8)}<text class="dg-badge-t" x="${n1(x)}" y="${n1(y + 3.7)}">${esc(a.badge)}</text>`;
}
function labelOf(p, text) {
  const lines = wrap(text, 120, 11.5), [x, y] = p.mid, n = lines.length;
  return lines.map((t, j) => (p.level
    ? `<text x="${n1(x)}" y="${n1(p.side < 0 ? y - 7 - (n - 1 - j) * 13.5 : y + 16 + j * 13.5)}">${esc(t)}</text>`
    : `<text class="${p.side < 0 ? 'dg-end' : 'dg-start'}" x="${n1(x + p.side * 9)}" y="${n1(y + 4 - (n - 1) * 6.75 + j * 13.5)}">${esc(t)}</text>`)).join('');
}

let drawn = 0;
// The drawing as HTML for one layout, and state(k, vars): what scene k sets on it with the controls where they stand
// (the element applies it as scenes turn and controls move; a plugin drawing it otherwise reads the same).
function draw(m, stages, L, varsAt) {
  const uid = `dg${drawn += 1}`, vis = v => (v === 'on' ? '' : ` dg-${v}`);
  const state = (k, vars) => ({
    caption: fill(stages[k].caption, vars),
    nodes: m.nodes.map(n => {
      const { a: raw, vis: v } = stages[k].nodes[n.i], a = settle(raw, vars, m), g = L.pos.get(n);
      return {
        cls: `dg-node dg-${n.shape}${['accent', 'ghost', 'dashed', 'solid', 'breathe'].map(f => (a[f] ? ` dg-${f}` : '')).join('')}${a.meter != null ? ' dg-m' : ''}${vis(v)}`,
        m: a.meter ?? 0, text: textOf(n, g, a), badge: badgeOf(n, g, a), a, vis: v,
      };
    }),
    edges: stages[k].edges.map((e, i) => {
      const r = settle({ accent: e.accent, dashed: e.dashed, ghost: e.ghost, gate: e.gate ?? true, label: e.label }, vars, m), flow = r.gate ? e.flow : 0;
      return {
        cls: `dg-edge${['accent', 'ghost', 'dashed'].map(f => (r[f] ? ` dg-${f}` : '')).join('')}${e.speed ? ` dg-${e.speed}` : ''}${flow > 0 ? ' dg-f' : ''}${flow === -1 || flow === 2 ? ' dg-b' : ''}${vis(e.vis)}`,
        label: labelOf(L.paths[i], r.label), text: r.label, flow, accent: r.accent, dashed: r.dashed, ghost: r.ghost, speed: e.speed, vis: e.vis,
      };
    }),
    groups: stages[k].groups.map(v => ({ cls: `dg-group${vis(v)}`, vis: v })),
  });
  const s0 = state(0, varsAt(0));
  const stop = (o, c) => `<stop offset="${o}" class="${c}"/>`;
  let defs = '';
  const edges = m.edges.map((e, i) => {
    const p = L.paths[i], fwd = stages.some(s => s.edges[i].flow > 0), bwd = stages.some(s => s.edges[i].flow === -1 || s.edges[i].flow === 2);
    // Packets: a round-capped dash of no length is a dot, and one path length is one packet's spacing, so a single
    // keyframe moves every flow at the same pace. They fade in and out at the ends.
    if ((fwd || bwd) && p.grad) defs += `<linearGradient id="${uid}-${i}" gradientUnits="userSpaceOnUse" x1="${n1(p.grad[0][0])}" y1="${n1(p.grad[0][1])}" x2="${n1(p.grad[1][0])}" y2="${n1(p.grad[1][1])}">${stop(0, 'dg-g0')}${stop(0.14, 'dg-g1')}${stop(0.86, 'dg-g1')}${stop(1, 'dg-g0')}</linearGradient>`;
    const packets = (dir, d) => { const at = `d="${d}" pathLength="${Math.round(p.len / 66 * 100) / 100 || 1}"${p.grad ? ` stroke="url(#${uid}-${i})"` : ''}`; return `<g class="dg-pk dg-pk-${dir}"><path class="dg-pk-tail" ${at}/><path class="dg-pk-dot" ${at}/></g>`; };
    return `<g class="${s0.edges[i].cls}" data-e="${i}"><path class="dg-line" d="${p.d}"/>${p.heads ? `<path class="dg-head" d="${p.heads}"/>` : ''}${fwd ? packets('f', p.d) : ''}${bwd ? packets('b', p.rd) : ''}<g class="dg-elabel">${s0.edges[i].label}</g></g>`;
  }).join('');
  const groups = m.groups.map((it, i) => {
    const g = L.pos.get(it);
    return `<g class="${s0.groups[i].cls}" data-g="${i}">${box('dg-region', g.x, g.y, g.w, g.h, 14)}${it.label ? `<text class="dg-glabel" x="${n1(g.x + 13)}" y="${n1(g.y + 20)}">${esc(it.label)}</text>` : ''}</g>`;
  }).join('');
  const nodes = m.nodes.map((n, i) => {
    const s = s0.nodes[i], g = L.pos.get(n);
    return `<g class="${s.cls}" data-n="${i}" style="--m:${s.m}">${shapeOf(n, g, s.a)}<g class="dg-text">${s.text}</g><g class="dg-badge">${s.badge}</g></g>`;
  }).join('');
  const says = stages.some(s => s.caption) || stages.length > 1;
  const html = `${m.title ? `<p class="dg-title">${esc(m.title)}</p>` : ''}`
    + `<svg class="dg-svg" viewBox="${L.x} ${L.y} ${L.W} ${L.H}" width="${L.W}" height="${L.H}" role="img" aria-label="${esc(m.title || 'Diagram')}">${defs ? `<defs>${defs}</defs>` : ''}${groups}${edges}${nodes}</svg>`
    + (says ? `<div class="dg-foot"><div class="dg-caps">${stages.map((s, k) => `<p class="dg-cap${k ? '' : ' dg-on'}">${esc(fill(s.caption, varsAt(k)))}</p>`).join('')}</div></div>` : '')
    + (m.skipped.length ? `<details class="dg-skip"><summary>${m.skipped.length === 1 ? '1 line' : `${m.skipped.length} lines`} not drawn</summary>${m.skipped.map(l => `<code>${esc(l)}</code>`).join('')}</details>` : '');
  return { html, state };
}

// A text's model and its layouts, kept: a live reply is drawn again every frame, and each scene asks again.
const kept = new Map();
function prepare(src) {
  let p = kept.get(src);
  if (p) return p;
  const m = parseDiagram(src), stages = stagesOf(m);
  const nested = m.root.kids.some(k => k.kids?.length > 1), stand = at => new Map(m.controls.map(c => [c.id, c[at]]));
  p = {
    m, stages, lay: [], out: [], fits: m.root.kids.length > 1 ? (nested ? [0, 1, 2] : [0, 1]) : nested ? [0, 2] : [0],
    spans: [stand('value'), stand('min'), stand('max')], // where the controls start, and their two ends
    varsAt: k => new Map([...stand('value'), ...stages[k].vars]), // where they stand as scene k opens
  };
  if (kept.size >= 32) kept.delete(kept.keys().next().value);
  kept.set(src, p);
  return p;
}
const layoutOf = (p, v) => (p.lay[v] ??= layout(p.m, p.stages, v, p.spans));
const drawingOf = (p, v) => (p.out[v] ??= draw(p.m, p.stages, layoutOf(p, v), p.varsAt));
// Which layout suits the room: as written while its words stay readable (72% of full size), else whichever turn
// (the top level, or every level) shows it largest. A wide row becomes a column on a phone.
function fitDiagram(p, { width = Infinity, height = Infinity, most = 1 } = {}) {
  const scale = v => { const l = layoutOf(p, v); return Math.min(most, width / l.W, height / l.H); };
  let v = 0, s = scale(0);
  if (s < 0.72) for (const f of p.fits) if (scale(f) > s + 0.04) { v = f; s = scale(f); }
  return { v, scale: s };
}
// The column a reply is read in, before the page says how wide the drawing really is.
const room = () => (globalThis.innerWidth ? Math.min(760, globalThis.innerWidth - 32) - 28 : Infinity);

export const WAITING = '<div class="diagram dg-wait">Drawing…</div>'; // a block still being written, in a live reply
export function renderDiagram(src, opts = {}) {
  try {
    const p = prepare(src);
    if (!p.m.nodes.length) return null;
    const { v } = fitDiagram(p, { width: opts.width ?? room() });
    return `<blank-diagram class="diagram" data-fit="${v}" data-src="${esc(src)}">${drawingOf(p, v).html}</blank-diagram>`;
  } catch { return null; } // a block that cannot be drawn is shown as the code it is
}

// The element: what was drawn, alive. Scenes play only in view and only until he steps or moves a control by hand;
// reduced motion leaves them still for him to step. Everything it knows comes from data-src, so it can be made anywhere.
if (globalThis.customElements && !customElements.get('blank-diagram')) {
  const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/diagram.css' });
  const after = document.querySelector('link[href$="style.css"]');
  if (after) after.after(css); else document.head.prepend(css);

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const seen = new IntersectionObserver(entries => { for (const e of entries) e.target.see(e.isIntersecting); }, { threshold: 0.2 });
  const sized = new ResizeObserver(entries => { for (const e of entries) e.target.fit(e.contentRect.width); });
  const el = (tag, cls, label) => { const b = document.createElement(tag); b.className = cls; if (tag === 'button') b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };
  // The third dimension is not the core's. A plugin may serve /diagram3d.js (PLUGINS.md, page/); it is asked for only
  // when a drawing says `view 3d`, and exports
  //   mount(host, { model, layout, state, wide, reduce, open }) -> { update(state, fly), run(on), dispose(), dead }
  // where model is parseDiagram's, layout the one as written (pos: where each node stands, paths: how each edge was
  // routed) and state what draw() gives for the scene. Absent, or without WebGL, the drawing stays the SVG it is.
  let kit;
  const kit3d = () => (kit ??= import('/diagram3d.js').catch(() => null));

  customElements.define('blank-diagram', class extends HTMLElement {
    connectedCallback() {
      if (!this.p) { this.k ??= 0; this.playing = !reduce.matches; this.draw(); } else this.space();
      seen.observe(this);
      if (!this.wide) sized.observe(this);
    }
    disconnectedCallback() { seen.unobserve(this); sized.unobserve(this); clearTimeout(this.timer); this.inView = false; this.flat(); }
    // Opened large it fills the window; in a reply it takes the column's width, and the page says when that changes.
    draw(width = room()) {
      const p = this.p = prepare(this.dataset.src ?? '');
      const { v, scale } = fitDiagram(p, this.wide ? { width: innerWidth - 68, height: innerHeight - 190 - 44 * p.m.controls.length, most: 1.8 } : { width, most: 1.25 });
      if (this.dataset.fit !== String(v) || !this.querySelector('svg')) { this.flat(); this.dataset.fit = v; this.innerHTML = drawingOf(p, v).html; this.was = this.steps = this.chip = this.inputs = null; }
      const svg = this.querySelector('svg'), l = layoutOf(p, v);
      if (!svg) return;
      // A small drawing may grow a little to sit well in the column; a large one is only ever scaled down (by CSS).
      this.scale = Math.max(1, scale);
      svg.setAttribute('width', Math.round(l.W * (this.wide ? scale : this.scale)));
      svg.setAttribute('height', Math.round(l.H * (this.wide ? scale : this.scale)));
      if (!this.wide) svg.onclick = () => this.open();
      if (p.stages.length > 1 && !this.steps) this.controls();
      if (p.m.controls.length && !this.inputs) this.knobs();
      this.show(this.k);
      this.space();
    }
    fit(width) {
      if (!width || !this.p) return;
      const { v, scale } = fitDiagram(this.p, { width, most: 1.25 });
      if (String(v) !== this.dataset.fit || Math.max(1, scale) !== this.scale) this.draw(width);
    }
    see(inView) {
      this.inView = inView;
      if (inView && this.stage?.dead) this.flat(); // the plugin gave its place to another drawing while this was out of view
      this.stage?.run(inView);
      if (inView) this.space();
      this.plan();
    }
    // The quiet row beside the caption: made when a drawing has scenes to step, or a second view to offer.
    bar() {
      let foot = this.querySelector('.dg-foot');
      if (!foot) this.querySelector('svg').after(foot = el('div', 'dg-foot'));
      return foot.querySelector('.dg-ctl') ?? foot.appendChild(el('div', 'dg-ctl'));
    }
    controls() {
      const press = (cls, label, fn) => { const b = el('button', cls, label); b.onclick = fn; return b; };
      this.play = press('dg-btn dg-play', '', () => { this.playing = !this.playing; this.plan(); });
      this.steps = el('span', 'dg-steps');
      this.steps.append(...this.p.stages.map((_, k) => { const b = press('dg-step', `Scene ${k + 1}`, () => this.step(k)); b.append(document.createElement('i')); return b; }));
      this.bar().append(this.play, press('dg-btn dg-prev', 'Previous scene', () => this.step(this.k - 1)), this.steps, press('dg-btn dg-next', 'Next scene', () => this.step(this.k + 1)));
    }
    // His controls, under the drawing: a slider or a toggle each. Moving one redraws at once, here, with no one asked.
    knobs() {
      const rows = el('div', 'dg-knobs');
      this.inputs = new Map();
      for (const c of this.p.m.controls) {
        const toggle = c.kind === 'toggle', row = el('label', `dg-knob dg-${c.kind}`), name = el('span', 'dg-knob-name'), input = el('input', 'dg-input'), out = el('output', 'dg-knob-value');
        name.textContent = c.label;
        Object.assign(input, toggle ? { type: 'checkbox' } : { type: 'range', min: c.min, max: c.max, step: c.step });
        if (toggle) input.setAttribute('role', 'switch');
        const set = v => {
          if (toggle) { input.checked = v > 0; return; }
          input.value = v;
          input.style.setProperty('--p', (v - c.min) / (c.max - c.min || 1));
          out.textContent = `${shown(v)}${c.unit}`;
        };
        input.oninput = () => { const v = toggle ? Number(input.checked) : Number(input.value); this.vars.set(c.id, v); set(v); this.hold(); this.apply(false); };
        this.inputs.set(c.id, set);
        row.append(name, input, ...(toggle ? [] : [out]));
        rows.append(row);
      }
      const skip = this.querySelector('.dg-skip');
      if (skip) skip.before(rows); else this.append(rows);
    }
    // While he moves a control the scenes wait, and the drawing follows his hand without its usual ease.
    hold() {
      this.playing = false;
      this.classList.add('dg-live');
      clearTimeout(this.settled);
      this.settled = setTimeout(() => this.classList.remove('dg-live'), 500);
      this.plan();
    }
    step(k) { this.playing = false; this.show(k); }
    // Turn to scene k: its controls stand where the scene (or the drawing) put them.
    show(k) {
      const { stages } = this.p, n = stages.length;
      this.k = k = ((k % n) + n) % n;
      this.vars = this.p.varsAt(k);
      for (const [id, set] of this.inputs ?? []) set(this.vars.get(id));
      this.querySelectorAll('.dg-cap').forEach((cap, i) => cap.classList.toggle('dg-on', i === k));
      [...(this.steps?.children ?? [])].forEach((b, i) => b.classList.toggle('dg-on', i === k));
      this.style.setProperty('--dur', `${stages[k].dur}ms`);
      this.apply(true);
      this.plan();
    }
    // What the scene and the controls now say, put on the page: only what differs is touched, so what stays keeps moving.
    apply(fly) {
      const { state } = drawingOf(this.p, Number(this.dataset.fit)), now = state(this.k, this.vars), was = this.was ?? state(0, this.p.varsAt(0));
      const swap = (node, html, old) => { if (node && html !== old) node.innerHTML = html; };
      this.querySelectorAll('[data-n]').forEach((g, i) => {
        const s = now.nodes[i];
        g.setAttribute('class', s.cls);
        g.style.setProperty('--m', s.m);
        swap(g.querySelector('.dg-text'), s.text, was.nodes[i].text);
        swap(g.querySelector('.dg-badge'), s.badge, was.nodes[i].badge);
        g.querySelectorAll('.dg-item').forEach((item, j) => item.setAttribute('class', itemClass(j, s.a)));
      });
      this.querySelectorAll('[data-e]').forEach((g, i) => { g.setAttribute('class', now.edges[i].cls); swap(g.querySelector('.dg-elabel'), now.edges[i].label, was.edges[i].label); });
      this.querySelectorAll('[data-g]').forEach((g, i) => g.setAttribute('class', now.groups[i].cls));
      const cap = this.querySelectorAll('.dg-cap')[this.k];
      if (cap && cap.textContent !== now.caption) cap.textContent = now.caption;
      this.was = now;
      this.stage?.update(now, fly);
    }
    plan() {
      clearTimeout(this.timer);
      const many = this.p.stages.length > 1, run = many && this.playing && this.inView && this.isConnected;
      this.classList.toggle('dg-idle', !this.inView);
      this.classList.toggle('dg-held', !run);
      if (this.play) { this.play.classList.toggle('dg-on', this.playing); this.play.setAttribute('aria-label', this.playing ? 'Pause' : 'Play'); }
      if (run) this.timer = setTimeout(() => this.show(this.k + 1), this.p.stages[this.k].dur);
    }
    // In space: when the drawing asks (`view 3d`) or he does (the chip), and a plugin can, its stage takes the SVG's
    // place. Only while in view; whatever goes wrong leaves the SVG where it was.
    async space() {
      if ((this.view ?? this.p.m.view) !== '3d' || this.stage || this.turn || !this.inView) return;
      const turn = this.turn = {}, mod = await kit3d(), over = () => this.turn !== turn || !this.isConnected;
      if (!mod?.mount || over()) { if (this.turn === turn) this.turn = null; return; }
      if (!this.chip) {
        this.chip = el('button', 'dg-chip', 'Switch between 2D and 3D');
        this.chip.innerHTML = '<span>2D</span><span>3D</span>';
        this.chip.onclick = () => { this.view = this.stage ? '2d' : '3d'; if (this.stage) this.flat(); else this.space(); };
        this.bar().prepend(this.chip);
      }
      const host = el('div', 'dg-3d');
      this.querySelector('svg').before(host);
      const stage = await Promise.resolve().then(() => mod.mount(host, { model: this.p.m, layout: layoutOf(this.p, Number(this.dataset.fit)), state: this.was, wide: Boolean(this.wide), reduce: reduce.matches, open: () => this.open() })).catch(() => null);
      if (!stage || over()) { // no WebGL, or he moved on meanwhile
        stage?.dispose();
        host.remove();
        if (!stage && this.turn === turn) { this.view = '2d'; this.chip.remove(); this.chip = null; }
        if (this.turn === turn) this.turn = null;
        return;
      }
      this.turn = null;
      this.stage = stage;
      this.classList.add('dg-in3d');
      stage.update(this.was, false);
    }
    flat() {
      this.turn = null;
      this.stage?.dispose();
      this.stage = null;
      this.querySelector('.dg-3d')?.remove();
      this.classList.remove('dg-in3d');
    }
    // Opened large, over the page: the same text drawn again to fill the window, with its source to copy.
    open() {
      const dlg = el('dialog', 'dg-modal'), big = el('blank-diagram', 'diagram'), bar = el('div', 'dg-modal-bar');
      const copy = el('button', 'dg-btn dg-copy', 'Copy the diagram\u2019s text'), close = el('button', 'dg-btn dg-close', 'Close');
      Object.assign(big, { wide: true, k: this.k, view: this.view });
      big.dataset.src = this.dataset.src;
      copy.onclick = () => navigator.clipboard?.writeText(this.dataset.src).then(() => { copy.classList.add('dg-done'); setTimeout(() => copy.classList.remove('dg-done'), 1500); }).catch(() => {});
      close.onclick = () => dlg.close();
      bar.append(copy, close);
      dlg.append(big, bar);
      const refit = () => big.draw();
      dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
      dlg.onclose = () => { removeEventListener('resize', refit); dlg.remove(); };
      addEventListener('resize', refit);
      document.body.append(dlg);
      dlg.showModal();
    }
  });
}
