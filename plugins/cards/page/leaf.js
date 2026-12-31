// A card with something to see has two sides: that on its front, and the words on its back. This makes the two sides, and
// the drawing on the first, and turns them. The drawing is read by its own short list (drawing.mjs) and made here element by
// element: its markup never reaches the browser as HTML. It is laid out for the size of the card (fit.mjs), again whenever that changes.
import { calm, h } from './bits.js';
import { readDrawing, wayOf } from '/core/drawing.mjs';
import { fit, plan } from './fit.mjs';
import { dyed } from './look.js';

const SVG = 'http://www.w3.org/2000/svg', TRAVEL = 2800, STEPS = 48;

// What travels goes along its path by steps of a transform, which the browser can do without the page.
function steps(d) {
  const way = document.createElementNS(SVG, 'path');
  way.setAttribute('d', d);
  // A path no browser can follow has no length, and then the dot stays where it is.
  const long = way.getTotalLength(), point = part => { const { x, y } = way.getPointAtLength(long * part); return `translate(${x}px, ${y}px)`; };
  return long ? { half: () => point(.5), all: () => Array.from({ length: STEPS + 1 }, (_, i) => ({ transform: point(i / STEPS) })) } : null;
}
// Gives what moves it, and what brings it onto a new way without starting again.
function travel(el, d) {
  const way = steps(d);
  if (!way) return { flights: [], to() {} };
  if (calm.matches) { el.style.transform = way.half(); return { flights: [], to(d) { el.style.transform = steps(d)?.half() ?? ''; } }; }
  const each = { duration: TRAVEL, iterations: Infinity }, easing = 'cubic-bezier(.22,.61,.36,1)', trip = el.animate(way.all(), { ...each, easing });
  return {
    flights: [trip, el.animate([{ opacity: 0, easing }, { opacity: 1, offset: .12 }, { opacity: 1, offset: .85, easing }, { opacity: 0 }], each)],
    to(d) { const way = steps(d); if (way) trip.effect.setKeyframes(way.all()); },
  };
}
function make(it, moves, made) {
  if (typeof it === 'string') return it;
  const el = document.createElementNS(SVG, it.name), way = wayOf(it);
  for (const [k, v] of Object.entries(it.at)) if (k !== 'class' && k !== 'style') el.setAttribute(k, k === 'fill' || k === 'stroke' ? dyed(v) : v);
  el.append(...it.kids.map(kid => make(kid, moves, made)));
  if (way) moves.push([it, el, way]);
  made.set(it, el);
  return el;
}

// The drawing as a tree, or nothing where there is none or it is not one the page would draw.
export function drawn(source) {
  if (!source) return null;
  try { return readDrawing(source); } catch { return null; }
}

export function leaf() {
  const front = h('div.obverse'), back = h('div.reverse');
  const el = h('div.leaf', null, front, back);
  let flights = [], runs = false, lay = () => {};
  back.inert = true;
  // Its size before it is turned or drawn aside, which is what the drawing is laid out for.
  const room = new ResizeObserver(() => lay());
  room.observe(front);
  const me = {
    el, front, back, over: false,
    draw(tree, label) {
      const moves = [], made = new Map(), svg = make(tree, moves, made), says = tree.at['aria-label'] ?? label;
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', says);
      for (const f of flights) f.cancel();
      front.replaceChildren(svg);
      const trips = new Map(moves.map(([it, el, d]) => [it, travel(el, d)]));
      flights = [...trips.values()].flatMap(t => t.flights);
      const qr = says.startsWith('QR code');
      let read = null, was = '';
      lay = fresh => {
        if (qr) return;
        const w = front.clientWidth, h = front.clientHeight, size = `${w} ${h}`;
        if (!w || !h || !fresh && size === was) return;
        was = size;
        try {
          if (fresh || !read) {
            // Letters are measured as they were written, and again once their font is there.
            for (const [it, el] of made) if (it.name === 'tspan' && it.at.x) el.setAttribute('x', it.at.x);
            read = plan(tree, it => made.get(it).getBBox());
            if (document.fonts.status === 'loading') document.fonts.ready.then(() => { if (svg.isConnected) lay(true); });
          }
          const now = fit(read, w, h);
          for (const [it, at] of now.set) for (const [k, v] of Object.entries(at)) if (k === 'way') trips.get(it).to(v); else made.get(it).setAttribute(k, v);
          svg.setAttribute('viewBox', now.viewBox);
        } catch (e) { console.warn('the drawing stands as it was written', e); }
      };
      lay();
      for (const f of flights) f.pause();
      me.stir(runs);
    },
    // It moves only while he can see it.
    stir(on) {
      runs = on;
      for (const f of flights) if (on && !me.over) f.play(); else f.pause();
    },
    turn() {
      const over = me.over = !me.over;
      front.inert = over;
      back.inert = !over;
      me.stir(runs);
      return over;
    },
  };
  return me;
}
