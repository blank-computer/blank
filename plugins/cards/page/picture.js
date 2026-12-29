// One picture, two sizes. The same picture is the tile on Home and the picture on a card.
// Going in brings it nearer and Back takes it one step away, so where he lands is never a surprise.
import { calm, ease, h, T } from './bits.js';

export function pic(p, tag = 'div.pic', ...on) {
  const el = h(p ? tag : `${tag}.bare`, p && { style: `--x:${p.x}%;--y:${p.y}%;--tone:${p.tone};--ratio:${p.w / p.h}` },
    h('div.well', null, p && h('img', { src: p.src, alt: '', draggable: 'false' })), ...on);
  el.picture = p;
  return el;
}

let flying = null;
const box = el => {
  const target = el.querySelector('.well') ?? el, r = target.getBoundingClientRect();
  const raw = getComputedStyle(target).borderBottomLeftRadius.split(' ')[0];
  const radius = Math.min(raw.endsWith('%') ? parseFloat(raw) / 100 * Math.min(r.width, r.height) : parseFloat(raw) || 0, r.width / 2, r.height / 2);
  return { left: r.left, top: r.top, width: r.width, height: r.height, radius };
};

// Compositor-only transform + clip-path keyframe mapping `base` cleanly onto `rect` with uniform scale (no aspect stretch).
function clipFrame(rect, base, focal) {
  const s = Math.max(rect.width / base.width, rect.height / base.height);
  const ew = Math.max(0, base.width - rect.width / s), eh = Math.max(0, base.height - rect.height / s);
  const cl = ew * ((focal?.x ?? 50) / 100), cr = ew - cl, ct = eh * ((focal?.y ?? 50) / 100), cb = eh - ct;
  const tx = rect.left - base.left - cl * s, ty = rect.top - base.top - ct * s;
  return { transform: `translate3d(${tx}px, ${ty}px, 0) scale(${s})`, clipPath: `inset(${ct}px ${cr}px ${cb}px ${cl}px round ${rect.radius / s}px)` };
}

// Take hold of a picture where it stands now, so everything around it can change.
export function lift(el) {
  flying?.();
  const rect = box(el);
  return rect.width && rect.height && !calm.matches ? { el, picture: el.picture, rect } : null;
}
// Carry it to where it belongs now. Anything he does in the meantime ends the flight at once.
export function land(held, to, duration = T.move) {
  const dest = box(to);
  if (!dest.width || !dest.height || !(to.picture ?? held.picture)) return Promise.resolve();
  const p = to.picture ?? held.picture, flyer = pic(p, 'div.pic.flyer');
  const base = { left: dest.left, top: dest.top, width: Math.max(held.rect.width, dest.width), height: Math.max(held.rect.height, dest.height) };
  Object.assign(flyer.style, { left: `${base.left}px`, top: `${base.top}px`, width: `${base.width}px`, height: `${base.height}px`, transformOrigin: '0 0' });
  if (held.picture && to.picture && held.picture.src !== to.picture.src) {
    const old = h('img', { src: held.picture.src, alt: '', style: `object-position:${held.picture.x}% ${held.picture.y}%` });
    flyer.firstChild.append(old);
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * .6, fill: 'both' });
  }
  document.body.append(flyer);
  held.el.classList.add('away'); to.classList.add('away');
  const flight = flyer.animate([clipFrame(held.rect, base, held.picture ?? p), clipFrame(dest, base, p)], { duration, easing: ease, fill: 'both' });
  return new Promise(done => {
    const end = flying = () => { if (flying === end) flying = null; held.el.classList.remove('away'); to.classList.remove('away'); flyer.remove(); done(); };
    flight.finished.then(end, end);
  });
}
