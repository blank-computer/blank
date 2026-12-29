// A drawing laid out for the size of its card. It is written for a room of 360 by 500 and stands here in one of any shape.
// Boxes and lines are laid out again, across and down each by its own measure. Letters, circles, rings, arrowheads and small
// pictures only move, so they keep their true shape, and what touches them goes with them. This reads a drawing once (from the
// tree of drawing.mjs) and then only counts: it knows no browser, and what it gives back are numbers for attributes.
import { ROOM, wayOf } from '/core/drawing.mjs';

const { w: RW, h: RH } = ROOM;
const NEAR = 2;          // this close is touching
const TICK = 28, HEAD = 44, SMALL = 72, ICON = 90, FIGURE = 220; // how large a swatch, an arrowhead, a part of an icon, an icon and a figure may be
const LOOSER = 1.7;      // how far letters may outgrow the tighter side of the room

const num = (v, em = 16) => v === undefined ? 0 : parseFloat(v) * (/em$/.test(v) ? em : 1) || 0;
const near = (a, b, by = .01) => Math.abs(a - b) <= by;
const round = v => Math.round(v * 100) / 100;

// Boxes: [left, top, right, bottom].
const around = points => [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))];
const join = boxes => around(boxes.flatMap(b => [[b[0], b[1]], [b[2], b[3]]]));
const wide = b => b[2] - b[0], high = b => b[3] - b[1], large = b => Math.max(wide(b), high(b)), area = b => wide(b) * high(b);
const middle = b => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const within = (p, b, by = 0) => p[0] >= b[0] - by && p[0] <= b[2] + by && p[1] >= b[1] - by && p[1] <= b[3] + by;
const inside = (a, b, by = 0) => within([a[0], a[1]], b, by) && within([a[2], a[3]], b, by);
const meet = (a, b, by = 0) => a[0] <= b[2] + by && b[0] <= a[2] + by && a[1] <= b[3] + by && b[1] <= a[3] + by;

// Matrices: [a, b, c, d, e, f] as SVG has them.
const times = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const put = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const straight = m => near(m[1], 0, 1e-6) && near(m[2], 0, 1e-6) && m[0] && m[3];
function undo(m) {
  const d = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
function turned(said = '') {
  let m = [1, 0, 0, 1, 0, 0];
  for (const [, what, list] of said.matchAll(/(translate|scale|rotate)\(([^)]*)\)/g)) {
    const [a = 0, b, c] = (list.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number), r = a * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
    if (what === 'translate') m = times(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (what === 'scale') m = times(m, [a, 0, 0, b ?? a, 0, 0]);
    else m = times(times(times(m, [1, 0, 0, 1, b ?? 0, c ?? 0]), [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -(b ?? 0), -(c ?? 0)]);
  }
  return m;
}

// The lines of a path, each { at: [points it goes through], by: [how it goes from one to the next], closed }, all absolute.
export function lines(d) {
  const all = [], number = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/y, flag = /[\s,]*([01])/y, letter = /[\s,]*([MmLlHhVvCcSsQqTtAaZz])/y;
  let i = 0, x = 0, y = 0, it = null, cmd = '', bend = null;
  const take = re => { re.lastIndex = i; const m = re.exec(d); if (m) i = re.lastIndex; return m?.[1]; };
  const go = (to, by) => { if (!it) all.push(it = { at: [[x, y]], by: [], closed: false }); it.at.push(to); it.by.push(by); [x, y] = to; };
  while (i < d.length) {
    const next = take(letter);
    if (next) cmd = next; else if (!cmd || /z/i.test(cmd)) break;
    const kind = cmd.toUpperCase(), rel = cmd !== kind, bx = rel ? x : 0, by = rel ? y : 0;
    if (kind === 'Z') { if (it) { it.closed = true; [x, y] = it.at[0]; it = null; } bend = null; continue; }
    const n = [];
    for (let k = 0; k < { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 }[kind]; k++) n.push(+take(kind === 'A' && (k === 3 || k === 4) ? flag : number));
    // What a browser cannot read ends the path there, and so it does here.
    if (n.some(Number.isNaN)) break;
    const p = k => [n[k] + bx, n[k + 1] + by], mirror = of => bend?.[0] === of ? [2 * x - bend[1][0], 2 * y - bend[1][1]] : [x, y];
    if (kind === 'M') { [x, y] = p(0); it = { at: [[x, y]], by: [], closed: false }; all.push(it); cmd = rel ? 'l' : 'L'; bend = null; continue; }
    if (kind === 'C' || kind === 'S') { const c = kind === 'C' ? [p(0), p(2)] : [mirror('C'), p(0)]; go(p(kind === 'C' ? 4 : 2), { t: 'C', c }); bend = ['C', c[1]]; continue; }
    if (kind === 'Q' || kind === 'T') { const c = [kind === 'Q' ? p(0) : mirror('Q')]; go(p(kind === 'Q' ? 2 : 0), { t: 'Q', c }); bend = ['Q', c[0]]; continue; }
    bend = null;
    if (kind === 'A') go([n[5] + bx, n[6] + by], n[0] && n[1] ? { t: 'A', c: [], r: [Math.abs(n[0]), Math.abs(n[1])], tilt: n[2], big: n[3], sweep: n[4] } : { t: 'L', c: [] });
    else go(kind === 'H' ? [n[0] + bx, y] : kind === 'V' ? [x, n[0] + by] : p(0), { t: 'L', c: [] });
  }
  return all.filter(l => l.by.length);
}
// The middle of a round arc, and how large it really is.
function hub(a, b, { r: [rx, ry], big, sweep }) {
  if (!near(rx, ry, .02 * rx) || near(a[0], b[0]) && near(a[1], b[1])) return null;
  const dx = b[0] - a[0], dy = b[1] - a[1], long = Math.hypot(dx, dy), r = Math.max(rx, long / 2), up = Math.sqrt(Math.max(0, r * r - long * long / 4)) * (big === sweep ? -1 : 1);
  return { x: (a[0] + b[0]) / 2 - up * dy / long, y: (a[1] + b[1]) / 2 + up * dx / long, r };
}
const arcBox = (a, b, by, { x, y, r }) => {
  const from = Math.atan2(a[1] - y, a[0] - x), to = Math.atan2(b[1] - y, b[0] - x), span = by.sweep ? (to - from + 4 * Math.PI) % (2 * Math.PI) : -((from - to + 4 * Math.PI) % (2 * Math.PI));
  return Array.from({ length: 13 }, (_, i) => [x + r * Math.cos(from + span * i / 12), y + r * Math.sin(from + span * i / 12)]);
};
// Some points on the way from one to the next, to know where a line runs.
function along(a, b, by, all = 8) {
  if (by.t === 'L') return [a, b];
  if (by.t === 'A') { const h = hub(a, b, by); return h ? arcBox(a, b, by, h) : [a, b]; }
  const p = by.t === 'C' ? [a, ...by.c, b] : [a, by.c[0], b];
  return Array.from({ length: all + 1 }, (_, i) => { let q = p; const t = i / all; while (q.length > 1) q = q.slice(1).map((v, k) => [q[k][0] + (v[0] - q[k][0]) * t, q[k][1] + (v[1] - q[k][1]) * t]); return q[0]; });
}

// Where a line turns a rounded corner it is one corner with a radius, and not a curve. Gives the corner, or nothing.
function corner(a, b, by) {
  let c;
  if (by.t === 'Q') [c] = by.c;
  else if (by.t === 'C') { const [p, q] = by.c; c = near(p[0], a[0]) && near(q[1], b[1]) ? [a[0], b[1]] : near(p[1], a[1]) && near(q[0], b[0]) ? [b[0], a[1]] : null; }
  else if (by.t === 'A' && !by.big && near(by.r[0], by.r[1])) { c = [a[0], b[1]]; const h = hub(a, b, by); if (h && Math.hypot(h.x - c[0], h.y - c[1]) < h.r) c = [b[0], a[1]]; if (!near(Math.abs(a[0] - b[0]), by.r[0], .5)) c = null; }
  if (!c || !(near(c[0], a[0]) && near(c[1], b[1]) || near(c[1], a[1]) && near(c[0], b[0]))) return null;
  const one = Math.hypot(a[0] - c[0], a[1] - c[1]), two = Math.hypot(b[0] - c[0], b[1] - c[1]);
  return one > .1 && two > .1 && Math.max(one, two) / Math.min(one, two) < 1.6 && (by.t === 'A' || Math.max(one, two) <= 32) ? c : null;
}
// The bones of a line: its points and its corners, and how it goes from each to the next.
function bones({ at, by, closed }) {
  const all = [{ p: at[0] }], links = [];
  by.forEach((b, i) => {
    const c = corner(at[i], at[i + 1], b), before = i ? by[i - 1] : closed ? null : undefined, after = by[i + 1];
    // An arc that goes on from no straight line is part of something round.
    const ends = b.t !== 'A' || [[before, at[i - 1], at[i], -1], [after, at[i + 2], at[i + 1], 1]].some(([n, far, p]) => n?.t === 'L' && far && c && (near(far[0], p[0]) && near(p[0], c[0]) || near(far[1], p[1]) && near(p[1], c[1])));
    if (!c || !ends) { links.push(b); all.push({ p: at[i + 1] }); return; }
    const node = { p: c, in: at[i], out: at[i + 1], by: b };
    if (i && !all.at(-1).by && links.at(-1).t === 'L') all[all.length - 1] = node;
    else { links.push({ t: 'L', c: [] }); all.push(node); }
    if (!after || after.t !== 'L') { links.push({ t: 'L', c: [] }); all.push({ p: at[i + 1] }); }
    else node.open = true;
  });
  // After a corner the straight line goes on from the corner itself.
  return { all, links };
}

// Reads a drawing. `measure(node)` may give the real box of a <text> in its own space; else it is guessed.
export function plan(tree, measure = () => null) {
  const parts = [], shapes = [], says = [], ways = [];
  const add = (node, kind, m, up, it) => { const part = { node, kind, m, up, ...it }; parts.push(part); return part; };
  const guess = (node, fs) => {
    const x = num(node.at.x, fs), y = num(node.at.y, fs), rows = [''];
    let below = 0, size = fs;
    (function read(n, first) { for (const k of n.kids) if (typeof k === 'string') rows[rows.length - 1] += k.trim() ? k : ''; else { const s = num(k.at['font-size'], size) || size; if (rows.at(-1) && (k.at.dy || k.at.y)) { rows.push(''); below += num(k.at.dy, s) || 1.3 * s; } read(k); } })(node);
    const w = Math.max(...rows.map(r => r.length)) * fs * .53;
    return { x, y: y - fs * .95, w, h: fs * 1.2 + below };
  };
  function subs(part, all, m, close) {
    return all.map(l => {
      const flip = m[0] * m[3] < 0, to = p => put(m, p);
      const line = { closed: l.closed || close, at: l.at.map(to), by: l.by.map(b => ({ ...b, c: b.c.map(to), ...(b.t === 'A' && { r: [b.r[0] * Math.abs(m[0]), b.r[1] * Math.abs(m[3])], sweep: flip ? 1 - b.sweep : b.sweep }) })) };
      const { all: nodes, links } = bones(line), box = around(line.by.flatMap((b, i) => along(line.at[i], line.at[i + 1], b)));
      const arcs = nodes.slice(1).flatMap((n, i) => links[i].t === 'A' ? [hub(nodes[i].out ?? nodes[i].p, n.in ?? n.p, links[i])] : []);
      const flat = links.every((b, i) => b.t === 'L' && (near(nodes[i].p[0], nodes[i + 1].p[0], .1) || near(nodes[i].p[1], nodes[i + 1].p[1], .1)));
      return { part, line, nodes, links, box, arcs, flat, closed: line.closed, kind: 'line', curvy: links.some(b => b.t !== 'L'), ends: [line.at[0], line.at.at(-1)] };
    });
  }
  // What stands turned moves as one.
  function solid(node, m, up) {
    const points = [];
    (function look(n, m) {
      const a = n.at, at = (...p) => points.push(...p.map(q => put(m, q)));
      if (n.name === 'g') for (const k of n.kids) look(k, times(m, turned(k.at.transform)));
      else if (n.name === 'rect') { const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => num(a[k])); at([x, y], [x + w, y], [x, y + h], [x + w, y + h]); }
      else if (n.name === 'circle' || n.name === 'ellipse') { if (!wayOf(n)) { const x = num(a.cx), y = num(a.cy), rx = num(a.r ?? a.rx), ry = num(a.r ?? a.ry); at([x - rx, y], [x + rx, y], [x, y - ry], [x, y + ry]); } }
      else if (n.name === 'text') { const b = guess(n, num(a['font-size']) || 16); const mid = a['text-anchor'] === 'middle' ? b.w / 2 : a['text-anchor'] === 'end' ? b.w : 0; at([b.x - mid, b.y], [b.x - mid + b.w, b.y + b.h]); }
      else for (const l of drawnBy(n)) at(...l.at, ...l.by.flatMap(b => b.c));
    })(node, m);
    if (points.length) shapes.push({ part: add(node, 'moved', m, up), kind: 'solid', box: around(points) });
  }
  const drawnBy = ({ name, at: a }) => {
    if (name === 'path') return a.d ? lines(a.d) : [];
    const n = name === 'line' ? ['x1', 'y1', 'x2', 'y2'].map(k => num(a[k])) : (a.points?.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number), at = [];
    for (let i = 0; i + 1 < n.length; i += 2) at.push([n[i], n[i + 1]]);
    return at.length > 1 ? [{ at, by: at.slice(1).map(() => ({ t: 'L', c: [] })), closed: name === 'polygon' }] : [];
  };
  const groups = [];
  (function look(node, up, look0) {
    for (const kid of node.kids) {
      if (typeof kid === 'string') continue;
      const a = kid.at, m = times(up, turned(a.transform)), as = { ...look0 };
      for (const k of ['fill', 'stroke', 'stroke-width', 'font-size', 'text-anchor', 'dominant-baseline']) if (a[k] !== undefined) as[k] = k === 'font-size' ? num(a[k], as[k]) : a[k];
      const way = wayOf(kid), fat = (as.stroke ?? 'none') === 'none' ? 0 : num(as['stroke-width'] ?? 1) * Math.abs(m[0]) / 2, first = shapes.length;
      if (way) { if (straight(m)) { const part = add(kid, 'way', m, up); part.subs = subs(part, lines(way), m); ways.push(...part.subs); } continue; }
      if (!straight(m)) { solid(kid, m, up); continue; }
      if (kid.name === 'g') { const from = shapes.length, text = says.length; look(kid, m, as); if (says.length === text) groups.push(shapes.slice(from)); continue; }
      if (kid.name === 'rect') {
        const x = num(a.x), y = num(a.y), box = around([put(m, [x, y]), put(m, [x + num(a.width), y + num(a.height)])]);
        if (!wide(box) || !high(box)) continue;
        const r = a.rx === undefined && a.ry === undefined ? 0 : Math.min(num(a.rx ?? a.ry) * Math.abs(m[0]), wide(box) / 2, high(box) / 2);
        const all = inside([0, 0, RW, RH], box, 4) && as.fill !== 'none' && as.fill !== 'transparent';
        const part = add(kid, 'box', m, up, { box, r, pill: r > 0 && near(r, Math.min(wide(box), high(box)) / 2, .5), ground: all && (as.stroke ?? 'none') === 'none' });
        shapes.push(part.shape = { part, kind: 'box', box, ground: all });
      } else if (kid.name === 'circle' || kid.name === 'ellipse') {
        const [x, y] = put(m, [num(a.cx), num(a.cy)]), rx = num(a.r ?? a.rx ?? a.ry) * Math.abs(m[0]), ry = num(a.r ?? a.ry ?? a.rx) * Math.abs(m[3]);
        if (!rx || !ry) continue;
        const box = [x - rx, y - ry, x + rx, y + ry], cover = inside([0, 0, RW, RH], box) || rx > RW * .75 && ry > RW * .75;
        const part = add(kid, cover ? 'cover' : 'moved', m, up, { rx, ry });
        shapes.push({ part, kind: 'round', box, ground: cover, ...(near(rx, ry, .5) && { hub: { x, y, r: rx } }) });
      } else if (kid.name === 'text') {
        const fs = as['font-size'] ?? 16, b = measure(kid), g = b?.width ? { x: b.x, y: b.y, w: b.width, h: b.height, real: true } : guess(kid, fs), anchor = as['text-anchor'] ?? 'start';
        if (!g.real) g.x -= anchor === 'middle' ? g.w / 2 : anchor === 'end' ? g.w : 0;
        if (!g.w) continue;
        const rows = Math.max(1, Math.round((g.h - fs * 1.2) / (fs * 1.2)) + 1), base = as['dominant-baseline'], row = kid.kids.find(k => typeof k !== 'string' || k.trim());
        const x0 = num(a.x ?? row?.at?.x, fs), k = Math.abs(m[3]), rise = base === 'middle' || base === 'central' ? 0 : base === 'hanging' ? -.36 : .36;
        // The box of the letters themselves, without the room a font leaves above and below them.
        const [x, top] = put(m, [x0, g.y]), one = put(m, [0, num(a.y, fs) + num(a.dy, fs) + (a.y === undefined ? num(row?.at?.y, fs) : 0) - rise * fs])[1];
        const sides = around([put(m, [g.x, 0]), put(m, [g.x + g.w, 0])]), last = rows > 1 ? top + (g.h - fs * .6) * k : one;
        const says1 = { part: add(kid, 'text', m, up, { fs, x0 }), kind: 'text', anchor, x, fs: fs * k, box: [sides[0], one - .42 * fs * k, sides[2], Math.max(last, one) + .42 * fs * k] };
        says.push(says1);
      } else {
        const part = add(kid, 'line', m, up);
        part.subs = subs(part, drawnBy(kid), m, false);
        shapes.push(...part.subs);
      }
      for (const s of shapes.slice(first)) s.fat = fat; // how far its line reaches out of it
    }
  })(tree, [1, 0, 0, 1, 0, 0], {});

  // What keeps its shape. Each set moves as one.
  const seen = shapes.filter(s => !s.ground), touches = (p, s) => s.hub && s.kind === 'round' ? Math.hypot(p[0] - s.hub.x, p[1] - s.hub.y) <= s.hub.r + NEAR + 1 : within(p, s.box, NEAR);
  for (const s of seen) if (s.kind === 'line' && !s.closed) {
    const [one, two] = s.ends.map(p => seen.filter(o => o !== s && o.part !== s.part && touches(p, o)));
    s.free = !one.length && !two.length;
    s.ties = one.some(o => !two.includes(o)) && two.some(o => !one.includes(o)); // it ties two things together
  }
  const rigid = s => {
    const { box } = s, big = large(box);
    if (s.kind === 'round' || s.kind === 'solid') return true;
    if (s.kind === 'box') return big <= TICK && Math.min(wide(box), high(box)) > 6;
    if (s.ties) return false;
    if (s.arcs.length && s.arcs.every(h => h && near(h.x, s.arcs[0].x, 1.5) && near(h.y, s.arcs[0].y, 1.5)) && s.line.at.every(p => Math.hypot(p[0] - s.arcs[0].x, p[1] - s.arcs[0].y) <= s.arcs[0].r + NEAR)) { s.hub = { ...s.arcs[0], r: Math.max(...s.arcs.map(h => h.r)) }; return true; }
    if (s.curvy && (s.closed || s.arcs.length)) return big <= FIGURE;
    return !s.flat && big <= (s.closed ? SMALL : HEAD) && (s.closed || s.nodes.length > 2 || !s.free);
  };
  const kept = new Map(seen.filter(rigid).map(s => [s, s])), root = s => { while (kept.get(s) !== s) s = kept.get(s); return s; };
  const tie = all => { for (const s of all) if (!kept.has(s)) kept.set(s, s); for (const s of all) kept.set(root(s), root(all[0])); };
  const shaped = s => s.kind === 'round' || s.kind === 'solid' || s.kind === 'line' && !s.flat; // more than boxes and level lines
  for (const all of groups) if (all.length > 1 && all.some(shaped) && all.every(s => !s.ties && !s.ground) && large(join(all.map(s => s.box))) <= ICON) tie(all);
  const list = [...kept.keys()];
  list.forEach((a, i) => { for (const b of list.slice(i + 1)) if (a.hub && b.hub) {
    const far = Math.hypot(a.hub.x - b.hub.x, a.hub.y - b.hub.y);
    if (far <= 2 || a.kind === 'round' && b.kind === 'round' && far <= a.hub.r + b.hub.r + 1 && far > Math.abs(a.hub.r - b.hub.r)) tie([a, b]);
  } });
  // Small things that touch are one small picture.
  const small = seen.filter(s => large(s.box) <= SMALL && !s.ties && !(s.kind === 'line' && s.flat && !s.closed)), done = new Set();
  for (const s of small) if (!done.has(s)) {
    const all = [s];
    done.add(s);
    for (const a of all) for (const b of small) if (!done.has(b) && meet(a.box, b.box, 1)) { done.add(b); all.push(b); }
    if (all.length > 1 && all.some(shaped) && large(join(all.map(a => a.box))) <= ICON) tie(all);
  }
  // Short strokes that stand free around something round are its rays.
  for (const s of seen) if (s.free && s.flat && !kept.has(s) && large(s.box) <= 16) {
    const sun = list.find(c => c.hub && c.hub.r <= HEAD && meet(s.box, c.box, 14) && (near(middle(s.box)[0], c.hub.x, 1) || near(middle(s.box)[1], c.hub.y, 1)));
    if (sun) tie([sun, s]);
  }
  const by = new Map();
  for (const s of kept.keys()) by.set(root(s), [...by.get(root(s)) ?? [], s]);
  const sets = [...by.values()].map(all => ({ all, box: join(all.map(s => s.box)), hubs: all.every(s => s.hub) && all.map(s => s.hub) })).sort((a, b) => area(b.box) - area(a.box));
  const holds = (set, p, by = NEAR) => set.hubs ? set.hubs.some(h => Math.hypot(p[0] - h.x, p[1] - h.y) <= h.r + by) : within(p, set.box, by);
  // The smallest one a point stands in or on.
  const holder = (p, not) => sets.findLast(s => s !== not && holds(s, p));
  const boxes = seen.filter(s => s.kind === 'box' && !kept.has(s));
  sets.forEach((set, i) => {
    for (const s of set.all) s.set = set;
    const { box } = set, mid = middle(box);
    set.in = sets.slice(0, i).findLast(s => holds(s, mid));
    // It is held where it touches a box, and else by its middle.
    set.by = [0, 1].map(k => {
      const o = 1 - k, beside = boxes.filter(b => !inside(b.box, box) && b.box[o] <= mid[o] && b.box[o + 2] >= mid[o]);
      for (const side of [k, k + 2]) if (beside.some(b => near(b.box[k], box[side], 1.5) || near(b.box[k + 2], box[side], 1.5))) return box[side];
      // A small one at the left edge stays in line with the words there.
      if (!k && box[0] <= HEAD && large(box) <= HEAD && says.some(t => t.anchor === 'start' && near(t.x, box[0], 1.5))) return box[0];
      return mid[k];
    });
  });
  for (const s of boxes) { const set = sets.findLast(c => holds(c, middle(s.box)) && area(c.box) > area(s.box)); if (set) s.set = set; }
  for (const s of [...seen, ...ways]) if (s.kind === 'line' && !s.set) {
    for (const n of s.nodes) { n.set = holder(n.p); if (n.by && !(n.set && holds(n.set, n.in) && holds(n.set, n.out))) n.set = undefined; }
    if (s.nodes[0].set && s.nodes.every(n => n.set === s.nodes[0].set)) s.set = s.nodes[0].set;
  }
  // An arrowhead points where its line goes.
  for (const set of sets) if (set.all.length === 1 && set.all[0].kind === 'line' && !set.all[0].curvy && set.all[0].line.at.length <= 5 && large(set.box) <= HEAD) {
    const to = seen.filter(s => s.kind === 'line' && !s.set && !s.closed).flatMap(s => [[s, s.nodes.length - 1, s.nodes.length - 2], [s, 0, 1]]).filter(([s, end]) => s.nodes[end].set === set);
    if (to.length !== 1) continue;
    const [s, end, last] = to[0], link = s.links[Math.min(end, last)], from = link.c.length ? link.c[end ? link.c.length - 1 : 0] : s.nodes[last].p, p = s.nodes[end].p, way = [p[0] - from[0], p[1] - from[1]];
    if (near(way[0], 0, .1) || near(way[1], 0, .1)) continue;
    const tip = set.all[0].line.at.reduce((a, b) => (b[0] - a[0]) * way[0] + (b[1] - a[1]) * way[1] > 0 ? b : a);
    set.aim = { s, last, link, from, tip, angle: Math.atan2(tip[1] - from[1], tip[0] - from[0]) };
  }

  // Letters go with what they stand in, or right beside. Lines of one paragraph stay together.
  for (const t of says) {
    const mid = middle(t.box);
    t.set = holder(mid);
    if (!t.set && t.anchor !== 'middle') t.set = sets.find(c => high(c.box) <= 64 && Math.abs(middle(c.box)[1] - mid[1]) <= Math.max(high(c.box) / 2, t.fs * .6) && (t.anchor === 'start' ? t.box[0] >= c.box[2] && t.box[0] - c.box[2] <= 26 : c.box[0] >= t.box[2] && c.box[0] - t.box[2] <= 26));
  }
  const rows = [...says].sort((a, b) => a.box[1] - b.box[1]);
  for (const [i, t] of rows.entries()) {
    const over = rows.slice(0, i).findLast(o => o.anchor === t.anchor && near(o.x, t.x, 1) && middle(t.box)[1] - middle(o.box)[1] <= 1.55 * Math.max(o.fs, t.fs));
    if (!over || t.set || boxes.some(b => inside(t.box, b.box, 1) !== inside(over.box, b.box, 1)) || seen.some(s => s.kind === 'line' && s.flat && !s.closed && high(s.box) < 1 && s.box[1] > over.box[3] - 1 && s.box[1] < t.box[1] + 1 && s.box[0] < t.box[2] && s.box[2] > t.box[0])) continue;
    if (over.set) t.set = over.set;
    else (t.block = over.block ??= { all: [over] }).all.push(t);
  }
  for (const t of says) if (t.block) t.block.by ??= [t.x, middle(join(t.block.all.map(o => o.box)))[1]];
  return { parts, says, sets, boxes, seen, shapes };
}

// The drawing in a room of w by h, where letters and line widths are as they were written.
function lay({ sets, says, boxes }, w, h) {
  const kx = w / RW, ky = h / RH, plain = ([x, y]) => [x * kx, y * ky], of = new Map(), at = new Map();
  for (const set of sets) of.set(set, set.in ? of.get(set.in) : [set.by[0] * (kx - 1), set.by[1] * (ky - 1)]);
  const spin = new Map(), move = (set, p) => {
    const [x, y] = of.get(set), s = spin.get(set);
    if (!s) return [p[0] + x, p[1] + y];
    const dx = p[0] - s.tip[0], dy = p[1] - s.tip[1];
    return [s.tip[0] + x + dx * s.cos - dy * s.sin, s.tip[1] + y + dx * s.sin + dy * s.cos];
  };
  for (const set of sets) if (set.aim) {
    const { s, last, link, from, tip, angle } = set.aim, n = s.nodes[last], to = move(set, tip), off = n.set ? move(n.set, n.p).map((v, k) => v - plain(n.p)[k]) : [0, 0];
    const start = link.c.length > 1 || !link.c.length ? plain(from).map((v, k) => v + (link.c.length ? 0 : off[k])) : plain(from), by = Math.atan2(to[1] - start[1], to[0] - start[0]) - angle;
    spin.set(set, { tip, cos: Math.cos(by), sin: Math.sin(by) });
  }
  for (const s of boxes) {
    const { box, set } = s, [x, y] = set ? of.get(set) : [];
    if (set) { at.set(s, [box[0] + x, box[1] + y, box[2] + x, box[3] + y]); continue; }
    const side = (a, b, k) => b - a <= 6 ? [(a + b) / 2 * k - (b - a) / 2, (a + b) / 2 * k + (b - a) / 2] : [a * k, b * k], [l, r] = side(box[0], box[2], kx), [t, b] = side(box[1], box[3], ky);
    at.set(s, [l, t, r, b]);
  }
  for (const t of says) at.set(t, t.set ? of.get(t.set) : [t.x * (kx - 1), (t.block?.by[1] ?? middle(t.box)[1]) * (ky - 1)]);
  // A line, point by point. What stands on something goes with it, and a level or upright stretch stays so.
  const line = s => {
    if (s.set) { const go = p => move(s.set, p); return { from: go(s.line.at[0]), closed: s.closed, by: s.line.by.map((b, i) => ({ ...b, c: b.c.map(go), to: go(s.line.at[i + 1]) })) }; }
    const { nodes, links } = s, f = Math.min(1, kx, ky), p = nodes.map(n => n.set ? move(n.set, n.p) : plain(n.p)), fast = nodes.map(n => [Boolean(n.set), Boolean(n.set)]);
    const pull = (i, j) => { const l = links[Math.min(i, j)]; if (l.t === 'L') for (const k of [0, 1]) if (near(nodes[i].p[k], nodes[j].p[k], .1) && fast[i][k] && !fast[j][k]) { p[j][k] = p[i][k]; fast[j][k] = true; } };
    for (let i = 1; i < nodes.length; i++) pull(i - 1, i);
    for (let i = nodes.length - 1; i; i--) pull(i, i - 1);
    if (s.closed && near(nodes[0].p[0], nodes.at(-1).p[0]) && near(nodes[0].p[1], nodes.at(-1).p[1])) p[0] = p[p.length - 1];
    const off = i => { const q = plain(nodes[i].p); return [p[i][0] - q[0], p[i][1] - q[1]]; }, from = (i, q) => [p[i][0] + (q[0] - nodes[i].p[0]) * f, p[i][1] + (q[1] - nodes[i].p[1]) * f];
    const out = [];
    links.forEach((l, i) => {
      const n = nodes[i + 1], a = off(i), b = off(i + 1), to = n.by ? from(i + 1, n.in) : p[i + 1], add = (q, d) => { const [x, y] = plain(q); return [x + d[0], y + d[1]]; };
      const same = l.t === 'A' && near(p[i + 1][0] - p[i][0], n.p[0] - nodes[i].p[0], .1) && near(p[i + 1][1] - p[i][1], n.p[1] - nodes[i].p[1], .1);
      out.push(l.t === 'C' ? { ...l, c: [add(l.c[0], a), add(l.c[1], b)], to } : l.t === 'Q' ? { ...l, c: [add(l.c[0], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])], to } : l.t === 'A' ? { ...l, r: same ? l.r : [l.r[0] * kx, l.r[1] * ky], to } : { ...l, to });
      if (n.by) out.push({ ...n.by, c: n.by.c.map(q => from(i + 1, q)), ...(n.by.r && { r: n.by.r.map(r => r * f) }), to: from(i + 1, n.out) });
    });
    return { from: p[0], by: out, closed: s.closed };
  };
  return { kx, ky, of, at, line, w, h };
}

// Whether letters and round things have the room there that they had: none runs into another, over a line or out of its box.
function roomy(plan, now) {
  const grown = (b, by) => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
  const { says, sets, boxes, seen } = plan, { of, at, w, h } = now, go = (b, [x, y]) => [b[0] + x, b[1] + y, b[2] + x, b[3] + y];
  const moved = [...says.map(t => ({ was: t.box, is: go(t.box, at.get(t)), set: t.set, block: t.block, text: true })), ...sets.map(s => { const box = grown(s.box, Math.max(0, ...s.all.map(o => o.fat ?? 0))); return { was: box, is: go(box, of.get(s)), set: s.in ?? s }; })];
  const fixed = boxes.map(s => ({ was: s.box, is: at.get(s), set: s.set, box: true })), all = [...moved, ...fixed];
  const gap = (a, b) => Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);
  const pad = (a, b) => Math.min(a[0] - b[0], a[1] - b[1], b[2] - a[2], b[3] - a[3]);
  for (const [i, a] of moved.entries()) {
    const edge = pad(a.was, [0, 0, RW, RH]);
    if (edge >= 0 && pad(a.is, [0, 0, w, h]) < Math.min(edge * .75, 18)) return false;
    for (const b of all.slice(i + 1)) {
      if (a.set && a.set === b.set || a.block && a.block === b.block) continue;
      const held = Math.max(pad(a.was, b.was), pad(b.was, a.was)), apart = gap(a.was, b.was);
      if (held >= 0) { if (Math.max(pad(a.is, b.is), pad(b.is, a.is)) < Math.min(held * .6, 8)) return false; }
      else if (apart > 0 && gap(a.is, b.is) < Math.min(apart * .6, 8)) return false;
    }
  }
  // No letters over a line they stood clear of.
  for (const s of seen) if (s.kind === 'line' && !s.set) {
    const run = l => { let p = l.from; return l.by.flatMap(b => { const a = p; p = b.to; return b.t === 'L' ? [[a, p]] : along(a, p, b).slice(1).map((q, i, all) => [i ? all[i - 1] : a, q]); }); };
    const cuts = (b, [p, q]) => { let lo = 0, hi = 1; for (const k of [0, 1]) { const d = q[k] - p[k]; if (!d) { if (p[k] < b[k] || p[k] > b[k + 2]) return false; continue; } const [s, e] = [(b[k] - p[k]) / d, (b[k + 2] - p[k]) / d].sort((x, y) => x - y); lo = Math.max(lo, s); hi = Math.min(hi, e); } return lo <= hi; };
    const was = run({ from: s.line.at[0], by: s.line.by.map((b, i) => ({ ...b, to: s.line.at[i + 1] })) }), is = run(now.line(s));
    for (const t of moved) if (t.text && is.some(l => cuts([t.is[0] - 3, t.is[1] - 3, t.is[2] + 3, t.is[3] + 3], l)) && !was.some(l => cuts([t.was[0] - 4, t.was[1] - 4, t.was[2] + 4, t.was[3] + 4], l))) return false;
  }
  return true;
}

const say = v => String(round(v));
const written = (l, m) => {
  const back = undo(m), p = q => put(back, q).map(say).join(' '), flip = m[0] * m[3] < 0;
  return `M${p(l.from)}${l.by.map(b => b.t === 'A' ? `A${say(b.r[0] / Math.abs(m[0]))} ${say(b.r[1] / Math.abs(m[3]))} ${say(b.tilt)} ${b.big} ${flip ? 1 - b.sweep : b.sweep} ${p(b.to)}` : `${b.t}${[...b.c, b.to].map(p).join(' ')}`).join('')}${l.closed ? 'Z' : ''}`;
};

// Lays a drawing out for a card of so many pixels. Gives its viewBox, and for each part what is new about it: a Map from the
// node of the tree to its attributes, where `way` is the new way of something that travels.
export function fit(plan, width, height) {
  // The largest letters that leave everything its room, and never smaller than the whole drawing would have been.
  const least = Math.min(width / RW, height / RH), most = Math.min(Math.sqrt(width / RW * height / RH), least * LOOSER);
  let scale = least, now;
  for (let i = 0; i < 10 && most > least * 1.01; i++) {
    const s = most - (most - least) * i / 10, it = lay(plan, width / s, height / s);
    if (roomy(plan, it)) { scale = s; now = it; break; }
  }
  now ??= lay(plan, width / scale, height / scale);
  const { kx, ky, of, at, line, w, h } = now, set = new Map();
  const shift = (part, [x, y]) => { const back = undo(part.up), dx = back[0] * x + back[2] * y, dy = back[1] * x + back[3] * y; return `translate(${say(dx)} ${say(dy)})${part.node.at.transform ? ` ${part.node.at.transform}` : ''}`; };
  for (const s of plan.shapes) if (s.part.kind === 'moved') set.set(s.part.node, { transform: shift(s.part, of.get(s.set)) });
  for (const part of plan.parts) {
    const { node, kind, m } = part, back = undo(m);
    if (kind === 'box') {
      const s = part.shape, own = s.set && of.get(s.set), b = part.ground ? [-1, -1, w + 1, h + 1] : at.get(s) ?? (own ? [part.box[0] + own[0], part.box[1] + own[1], part.box[2] + own[0], part.box[3] + own[1]] : [part.box[0] * kx, part.box[1] * ky, part.box[2] * kx, part.box[3] * ky]);
      const [l, t, r, d] = around([put(back, [b[0], b[1]]), put(back, [b[2], b[3]])]), half = Math.min(wide(b), high(b)) / 2, turn = part.ground ? 0 : part.pill ? half : Math.min(part.r, half);
      set.set(node, { x: say(l), y: say(t), width: say(r - l), height: say(d - t), ...((part.r || part.ground) && { rx: say(turn / Math.abs(m[0])), ry: say(turn / Math.abs(m[3])) }) });
    } else if (kind === 'line') {
      const d = part.subs.map(s => written(line(s), m)).join('');
      if (!part.subs.length) continue;
      if (node.name === 'path') set.set(node, { d });
      else {
        const l = line(part.subs[0]), all = [l.from, ...l.by.map(b => b.to)].map(p => put(back, p).map(say));
        set.set(node, node.name === 'line' ? { x1: all[0][0], y1: all[0][1], x2: all[1][0], y2: all[1][1] } : { points: all.map(p => p.join()).join(' ') });
      }
    } else if (kind === 'way') set.set(node, { way: part.subs.map(s => written(line(s), m)).join('') });
    else if (kind === 'cover') { const [x, y] = put(m, [num(node.at.cx), num(node.at.cy)]), k = Math.max(kx, ky), c = put(back, [x * kx, y * ky]), r = v => say(num(v) * k); set.set(node, { cx: say(c[0]), cy: say(c[1]), ...(node.name === 'circle' ? { r: r(node.at.r) } : { rx: r(node.at.rx ?? node.at.ry), ry: r(node.at.ry ?? node.at.rx) }) }); }
  }
  for (const t of plan.says) {
    const { node, fs, x0, m } = t.part;
    set.set(node, { transform: shift(t.part, at.get(t)) });
    // Columns inside one <text> stand as far apart as everything else.
    if (!t.set) for (const k of node.kids) if (typeof k !== 'string' && k.at.x !== undefined && !near(num(k.at.x, fs), x0, 1)) set.set(k, { x: say(num(k.at.x, fs) + (kx - 1) * (num(k.at.x, fs) - x0)) });
  }
  // Numbers too large to count with stay as they were written.
  for (const [node, now] of set) if (Object.values(now).some(v => /NaN|Infinity/.test(v))) set.delete(node);
  return { viewBox: `0 0 ${say(w)} ${say(h)}`, scale, set };
}
