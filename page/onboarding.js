// The living onboarding: one canvas picture under one frosted pane that glides to wherever the
// picture leaves room. Also a small reusable animation kit: `window.blankStage.setScene(name, data)`,
// or open `/onboarding.html?kit=1&scene=agents|memory|scan|workbench|organize|custom|identity`.
import { harnessName, mark } from './marks.js';
import { renderMarkdown } from './markdown.js';

// Accept #secret on a direct link too, as app.js does
if (location.hash.length > 1) {
  localStorage.secret = decodeURIComponent(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
}

const auth = () => ({ authorization: `Bearer ${localStorage.secret ?? ''}` });
const qs = new URLSearchParams(location.search);
const KIT_MODE = qs.get('kit') === '1';

// The ground of each theme as a lit gradient (top, bottom), matching blank's real cobalt/theme accent.
const THEMES = [
  { id: 'stock', label: 'Light', top: '#CECCCD', bottom: '#E6E5E5', ground: '#E6E5E5', ink: '#121212', accent: '#5A78FF', accentDeep: '#3D5BFF', mark: '#1C2FB0', dot: '#E6E5E5' },
  { id: 'paper', label: 'Paper', top: '#C9BFAE', bottom: '#E9E3D6', ground: '#E9E4D8', ink: '#1B1917', accent: '#3B5BDB', accentDeep: '#2B48BF', mark: '#233D9E', dot: '#E9E4D8' },
  { id: 'slate', label: 'Slate', top: '#959EAB', bottom: '#C4CAD3', ground: '#C6CCD4', ink: '#11161D', accent: '#2F6BFF', accentDeep: '#1E54D9', mark: '#1942AD', dot: '#C6CCD4' },
  { id: 'sage',  label: 'Sage',  top: '#949F93', bottom: '#C6CFC5', ground: '#C9D1C8', ink: '#161B16', accent: '#2D7A57', accentDeep: '#216144', mark: '#1A5238', dot: '#C9D1C8' },
];

const HARN = [
  { id: 'claude', color: '#D97757' },
  { id: 'codex', color: '#121212' },
  { id: 'antigravity', color: '#1C2FB0' },
];

// =============================================================================
// 1. THE STAGE: canvas 2D, springs, light. Pure state -> picture.
// =============================================================================
function createStage(canvas, card) {
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, DPR = 1;
  const resize = () => {
    DPR = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    shadows.clear();
  };

  // ---------- small maths ----------
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = t => 1 - Math.pow(1 - clamp(t), 3);
  const hex = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const mixc = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const seeded = seed => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

  // ---------- springs: every moving thing is a Body ----------
  function body(x, y, o = {}) {
    return { x, y, vx: 0, vy: 0, tx: x, ty: y, s: o.s ?? 1, vs: 0, ts: o.s ?? 1, r: 0, vr: 0, tr: 0,
             a: o.a ?? 0, ta: o.a ?? 0, k: o.k ?? 120, z: o.z ?? 0.78,
             to(tx, ty) { this.tx = tx; this.ty = ty; return this; } };
  }
  function stepBody(b, dt) {
    const k = b.k, c = 2 * Math.sqrt(k) * b.z;
    b.vx += (k * (b.tx - b.x) - c * b.vx) * dt; b.x += b.vx * dt;
    b.vy += (k * (b.ty - b.y) - c * b.vy) * dt; b.y += b.vy * dt;
    b.vs += (k * (b.ts - b.s) - c * b.vs) * dt; b.s += b.vs * dt;
    b.vr += (k * (b.tr - b.r) - c * b.vr) * dt; b.r += b.vr * dt;
    b.a += (b.ta - b.a) * (1 - Math.exp(-dt * 5.5));
  }
  const place = (b, x, y) => { b.x = b.tx = x; b.y = b.ty = y; b.vx = b.vy = 0; };

  // ---------- state ----------
  let scene = 'blank', sceneAt = performance.now(), data = {};
  let pal = { top: hex(THEMES[0].top), bottom: hex(THEMES[0].bottom), ink: hex(THEMES[0].ink), mark: hex(THEMES[0].mark) };
  let palT = { ...pal };
  let mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  let focus = { x: innerWidth / 2, y: innerHeight * 0.42, a: 0.6 };
  const fade = { mem: 0, scan: 0, fil: 0 };   // whole layers dissolve rather than cut
  addEventListener('pointermove', e => { mouse.x = e.clientX / W - 0.5; mouse.y = e.clientY / H - 0.5; });

  const PATHS = Object.fromEntries(HARN.map(h => [h.id, new Path2D(mark(h.id).querySelector('path').getAttribute('d'))]));
  const tokens = HARN.map(h => ({ ...h, b: body(innerWidth / 2, innerHeight * 0.42, { s: 0.55 }), glow: 0, ink: 1 }));

  // ---------- the pane: where it is going (layout) and where it is now (filaments) ----------
  const PANE = { agents: 392, blank: 392, memory: 372, scan: 372, workbench: 384, organize: 384, custom: 384, identity: 420, ready: 420, done: 420 };
  // Where the pane sits follows the scene, unless the page says otherwise (setPane), e.g. while
  // a hovered choice previews another scene and the pane stays put.
  const PLACE_OF = s => s === 'memory' ? 'right' : s === 'scan' ? 'low-left' : ['workbench', 'organize', 'custom'].includes(s) ? 'left'
    : ['identity', 'ready', 'done'].includes(s) ? 'bottom' : 'center';
  let paneAt = null;
  function paneRect() {
    const place = paneAt?.place ?? PLACE_OF(scene);
    const w = W <= 860 ? W - 24 : paneAt?.w ?? PANE[scene] ?? 392;
    const h = parseFloat(card?.style.height) || ({ memory: 330, scan: 220, identity: 300 })[scene] || 380;
    let x, y;
    if (W <= 860) { x = 12; y = Math.max(12, H - h - 12); }
    else if (place === 'right') { x = W - 72 - w; y = Math.max(16, H / 2 - h / 2); }
    else if (place === 'low-left') { x = 64; y = Math.max(16, H - 64 - h); }
    else if (place === 'left') { x = 64; y = Math.max(16, H / 2 - h / 2); }
    else if (place === 'bottom') { x = W / 2 - w / 2; y = Math.max(16, H - 56 - h); }
    else { x = W / 2 - w / 2; y = Math.max(16, Math.min(Math.max(paneAt ? 220 : 260, H * 0.6 - h / 2), H - h - 16)); }
    return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
  }
  function livePane() {
    if (!KIT_MODE && card && !card.classList.contains('away')) {
      const r = card.getBoundingClientRect();
      if (r.width > 0) return r;
    }
    return paneRect();
  }
  // The free part of the screen: beside the pane, or above it when it sits in the middle.
  function freeArea() {
    const p = paneRect();
    if (W > 860 && p.left > W * 0.5) return { x0: 48, x1: p.left - 48, y0: 84, y1: H - 56 };
    if (W > 860 && p.right < W * 0.5) return { x0: p.right + 56, x1: W - 56, y0: 84, y1: H - 56 };
    return { x0: 24, x1: W - 24, y0: 76, y1: p.top - 24 };
  }

  // ---------- drawing primitives ----------
  function rr(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  // Soft shadows are drawn once into sprites and reused: cheap at 60 fps, even without a GPU.
  const shadows = new Map();
  function shadowSprite(w, h, r, blur) {
    w = Math.max(8, Math.round(w / 6) * 6); h = Math.max(8, Math.round(h / 6) * 6); r = Math.round(r);
    const key = `${w}|${h}|${r}|${blur}`;
    let s = shadows.get(key);
    if (s) return s;
    if (shadows.size > 160) shadows.clear();
    const pad = blur * 2;
    const c = document.createElement('canvas');
    c.width = Math.ceil((w + pad * 2) * DPR); c.height = Math.ceil((h + pad * 2) * DPR);
    const o = c.getContext('2d');
    o.scale(DPR, DPR);
    o.shadowColor = 'rgb(30,26,27)'; o.shadowBlur = blur * DPR; o.shadowOffsetX = 10000 * DPR;
    o.beginPath(); o.roundRect(pad - 10000, pad, w, h, r); o.fill();
    s = { c, pad, w, h };
    shadows.set(key, s);
    return s;
  }
  function softShadow(x, y, w, h, r, blur, dy, alpha) {
    if (alpha <= 0.002) return;
    const s = shadowSprite(w, h, r, blur);
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.drawImage(s.c, x - s.pad, y - s.pad + dy, w + s.pad * 2, h + s.pad * 2);
    ctx.restore();
  }

  // A raised pane of glass (tiles, ledger): ambient + contact shadow, luminous body, lit rim.
  function glassRect(x, y, w, h, r, { a = 1, lift = 0, body: fill = 0.6, rim = 1 } = {}) {
    if (a <= 0.002) return;
    ctx.save();
    ctx.globalAlpha *= a;
    softShadow(x, y, w, h, r, 22 + lift * 16, 10 + lift * 12, 0.16 + lift * 0.1);
    softShadow(x, y, w, h, r, 3, 1.5, 0.1);
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, `rgba(252,250,249,${fill + 0.1})`);
    g.addColorStop(1, `rgba(240,236,235,${fill - 0.08})`);
    rr(x, y, w, h, r); ctx.fillStyle = g; ctx.fill();
    const e = ctx.createLinearGradient(0, y, 0, y + h);
    e.addColorStop(0, `rgba(255,255,255,${0.9 * rim})`);
    e.addColorStop(1, `rgba(255,255,255,${0.22 * rim})`);
    rr(x + 0.5, y + 0.5, w - 1, h - 1, r - 0.5); ctx.strokeStyle = e; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
  }
  // A recessed tray: a quiet well the tiles settle into.
  function trayWell(x, y, w, h, r, a, own = 0) {
    if (a <= 0.002) return;
    ctx.save();
    ctx.globalAlpha *= a;
    rr(x, y, w, h, r);
    ctx.fillStyle = 'rgba(255,255,255,0.13)'; ctx.fill();
    ctx.save(); ctx.clip();
    const s = ctx.createLinearGradient(0, y, 0, y + 18);
    s.addColorStop(0, 'rgba(30,26,27,0.13)'); s.addColorStop(1, 'rgba(30,26,27,0)');
    ctx.fillStyle = s; ctx.fillRect(x, y, w, 18);
    ctx.restore();
    const e = ctx.createLinearGradient(0, y, 0, y + h);
    e.addColorStop(0, 'rgba(30,26,27,0.16)'); e.addColorStop(1, 'rgba(255,255,255,0.55)');
    rr(x + 0.5, y + 0.5, w - 1, h - 1, r); ctx.strokeStyle = e; ctx.lineWidth = 1; ctx.stroke();
    if (own > 0.01) { rr(x, y, w, h, r); ctx.strokeStyle = rgba(pal.mark, 0.6 * own); ctx.lineWidth = 1.25; ctx.stroke(); }
    ctx.restore();
  }
  // A glass disc: domed, lit from the upper left, resting on a soft ambient shadow.
  function glassDisc(x, y, r, { a = 1, glow = 0, tint = [255, 255, 255] } = {}) {
    if (a <= 0.002 || r <= 0.5) return;
    ctx.save();
    ctx.globalAlpha *= a;
    if (glow > 0.01) {
      const g = ctx.createRadialGradient(x, y, r * 0.6, x, y, r * 2.3);
      g.addColorStop(0, rgba(tint, 0.28 * glow)); g.addColorStop(1, rgba(tint, 0));
      ctx.fillStyle = g; ctx.fillRect(x - r * 2.4, y - r * 2.4, r * 4.8, r * 4.8);
    }
    softShadow(x - r, y - r, r * 2, r * 2, r, 26, r * 0.42, 0.24);
    softShadow(x - r, y - r, r * 2, r * 2, r, 4, 2, 0.12);
    const b = ctx.createRadialGradient(x - r * 0.38, y - r * 0.5, r * 0.05, x, y, r * 1.08);
    b.addColorStop(0, 'rgba(255,255,255,0.9)');
    b.addColorStop(0.55, 'rgba(248,245,244,0.66)');
    b.addColorStop(1, 'rgba(226,221,220,0.6)');
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = b; ctx.fill();
    const sh = ctx.createRadialGradient(x, y + r * 1.05, r * 0.2, x, y + r * 0.6, r * 1.1);
    sh.addColorStop(0, 'rgba(30,26,27,0.09)'); sh.addColorStop(1, 'rgba(30,26,27,0)');
    ctx.fillStyle = sh; ctx.fill();
    const e = ctx.createLinearGradient(0, y - r, 0, y + r);
    e.addColorStop(0, 'rgba(255,255,255,0.98)'); e.addColorStop(0.6, 'rgba(255,255,255,0.35)'); e.addColorStop(1, 'rgba(255,255,255,0.12)');
    ctx.beginPath(); ctx.arc(x, y, r - 0.6, 0, Math.PI * 2); ctx.strokeStyle = e; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, r + 0.4, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(30,26,27,0.07)'; ctx.lineWidth = 0.8; ctx.stroke();
    const sp = ctx.createRadialGradient(x - r * 0.3, y - r * 0.55, 0, x - r * 0.3, y - r * 0.55, r * 0.5);
    sp.addColorStop(0, 'rgba(255,255,255,0.65)'); sp.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sp; ctx.beginPath(); ctx.ellipse(x - r * 0.3, y - r * 0.55, r * 0.5, r * 0.28, -0.35, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // The real vector mark, pressed into the glass: a faint light edge under it, then the ink.
  function drawMark(id, x, y, size, color, a = 1) {
    const p = PATHS[id];
    if (!p || a <= 0.01) return;
    ctx.save();
    ctx.globalAlpha *= a;
    ctx.translate(x - size / 2, y - size / 2);
    ctx.scale(size / 24, size / 24);
    ctx.save(); ctx.translate(0, 0.6); ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fill(p); ctx.restore();
    ctx.fillStyle = color; ctx.fill(p);
    ctx.restore();
  }
  function text(str, x, y, font, color, align = 'center', alpha = 1) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.fillText(str, x, y);
    ctx.restore();
  }
  const INK = a => rgba(pal.ink, a);
  const MONO = 'ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", monospace';
  const fitText = (str, font, max) => {
    ctx.font = font;
    if (ctx.measureText(str).width <= max) return str;
    while (str.length > 2 && ctx.measureText(str + '…').width > max) str = str.slice(0, -1);
    return str + '…';
  };

  // ---------- the ground: lit warm grey, a pool of light on whatever matters ----------
  function drawGround(t) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba(pal.top)); g.addColorStop(0.3, rgba(mixc(pal.top, pal.bottom, 0.36)));
    g.addColorStop(0.6, rgba(mixc(pal.top, pal.bottom, 0.86))); g.addColorStop(1, rgba(pal.bottom));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const kx = W * (0.5 + Math.sin(t * 0.07) * 0.06);
    const k = ctx.createRadialGradient(kx, -H * 0.2, 0, kx, -H * 0.2, Math.max(W, H) * 0.95);
    k.addColorStop(0, 'rgba(255,249,242,0.2)'); k.addColorStop(1, 'rgba(255,249,242,0)');
    ctx.fillStyle = k; ctx.fillRect(0, 0, W, H);
    const f = ctx.createRadialGradient(focus.x, focus.y, 0, focus.x, focus.y, Math.min(W, H) * 0.62);
    f.addColorStop(0, `rgba(255,251,247,${0.2 * focus.a})`); f.addColorStop(1, 'rgba(255,251,247,0)');
    ctx.fillStyle = f; ctx.fillRect(0, 0, W, H);
    const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.max(W, H) * 0.78);
    v.addColorStop(0, 'rgba(30,26,27,0)'); v.addColorStop(1, 'rgba(30,26,27,0.14)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
  }

  const harnessState = id => (data.harnesses || []).find(h => h.id === id) ||
    { id, installed: true, connected: KIT_MODE && id === 'claude' };
  const tokenR = () => Math.min(40, Math.max(28, W * 0.028));

  // =========================================================================
  // Scene 1: blank -> agents. Glass tokens wake, drift into an arc above the pane,
  // and the connected ones glow and hang a filament of light into it.
  // =========================================================================
  function layoutAgents(sdt) {
    const p = paneRect();
    const gap = Math.min(250, W * 0.19);
    const y = clamp(p.top - 150, 120, H);
    tokens.forEach((tk, i) => {
      const b = tk.b, h = harnessState(tk.id);
      if (scene === 'blank' || sdt < 0.25 + i * 0.16) { b.to(W / 2, H * 0.42); b.ts = 0.55; b.ta = 0; return; }
      b.to(W / 2 + (i - 1) * gap, y - (i === 1 ? 30 : 0));
      b.ts = 1; b.ta = h.installed === false ? 0.38 : h.connected ? 1 : 0.62;
      tk.glow += ((h.connected ? 1 : 0) - tk.glow) * 0.06;
      tk.ink += ((h.installed === false ? 0.35 : h.connected ? 1 : 0.5) - tk.ink) * 0.08;
    });
    focus.tx = W / 2; focus.ty = y + 40; focus.ta = scene === 'blank' ? 0.4 : 1;
  }
  function drawFilaments(t) {
    if (fade.fil < 0.01) return;
    const p = livePane(), r = tokenR();
    tokens.forEach((tk, i) => {
      if (tk.glow < 0.02 || tk.b.a < 0.05) return;
      const b = tk.b, tint = hex(tk.color === '#121212' ? '#4A4A55' : tk.color);
      const x0 = b.x + mouse.sx * 10, y0 = b.y + r * b.s + mouse.sy * 6 + 4;
      const x1 = lerp(p.left + p.width / 2, b.x, 0.42), y1 = p.top + 1;
      const c1y = y0 + (y1 - y0) * 0.55, c2y = y1 - (y1 - y0) * 0.5;
      const a = tk.glow * b.a * fade.fil;
      ctx.save();
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, rgba(tint, 0.55 * a)); g.addColorStop(1, `rgba(255,255,255,${0.75 * a})`);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.bezierCurveTo(x0, c1y, x1, c2y, x1, y1);
      ctx.strokeStyle = `rgba(255,255,255,${0.12 * a})`; ctx.lineWidth = 6; ctx.stroke();
      ctx.strokeStyle = g; ctx.lineWidth = 1.2; ctx.stroke();
      // a bead of light travelling down into the pane
      const u = (t * 0.38 + i * 0.31) % 1, v = 1 - u;
      const bx = v * v * v * x0 + 3 * v * v * u * x0 + 3 * v * u * u * x1 + u * u * u * x1;
      const by = v * v * v * y0 + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * y1;
      const ba = Math.sin(u * Math.PI) * a;
      const bg = ctx.createRadialGradient(bx, by, 0, bx, by, 12);
      bg.addColorStop(0, `rgba(255,255,255,${0.85 * ba})`); bg.addColorStop(0.3, rgba(tint, 0.35 * ba)); bg.addColorStop(1, rgba(tint, 0));
      ctx.fillStyle = bg; ctx.fillRect(bx - 12, by - 12, 24, 24);
      // where the light meets the glass
      const cg = ctx.createRadialGradient(x1, y1, 0, x1, y1, 14);
      cg.addColorStop(0, `rgba(255,255,255,${0.9 * a})`); cg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = cg; ctx.fillRect(x1 - 14, y1 - 14, 28, 28);
      ctx.restore();
    });
  }
  function drawTokens(t) {
    const r = tokenR();
    // draw back to front by y, so lower discs sit over higher ones
    [...tokens].sort((a, b) => a.b.y - b.b.y).forEach((tk) => {
      const b = tk.b;
      if (b.a < 0.01) return;
      const i = HARN.findIndex(h => h.id === tk.id);
      const fx = b.x + mouse.sx * 10, fy = b.y + Math.sin(t * 0.8 + i * 2.1) * 3 + mouse.sy * 6;
      const rad = r * b.s;
      const tint = hex(tk.color === '#121212' ? '#6E6A80' : tk.color);
      glassDisc(fx, fy, rad, { a: b.a, glow: tk.glow * (0.8 + 0.2 * Math.sin(t * 1.6 + i)), tint });
      drawMark(tk.id, fx, fy, rad * 0.98, tk.color, b.a * tk.ink);
    });
  }

  // =========================================================================
  // Scene 2: one memory. The three discs hang above; threads of light weave down
  // into one glass-and-paper ledger. Unify: the streams quicken, then settle with a warm pulse.
  // =========================================================================
  const ledger = { rows: [], scroll: 0, vs: 0, last: 0, pulseAt: -99, was: false, energy: 0.2, motes: HARN.map((_, i) => Array.from({ length: 7 }, (_, k) => (k / 7 + i * 0.13) % 1)) };
  {
    const rnd = seeded(7);
    for (let i = 0; i < 9; i++) ledger.rows.push({ c: hex(HARN[i % 3].color), w: 0.32 + rnd() * 0.52, born: -99 });
  }
  function ledgerRect() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2;
    const w = Math.min(430, (A.x1 - A.x0) * 0.66), h = 176;
    const y = A.y0 + (A.y1 - A.y0) * 0.64 - h / 2;
    return { x: cx - w / 2, y, w, h, cx };
  }
  function layoutMemory() {
    const A = freeArea(), L = ledgerRect();
    const gap = Math.min(200, (A.x1 - A.x0) * 0.26);
    const y = A.y0 + (A.y1 - A.y0) * 0.2;
    const going = data.importing ? 1 : 0;
    tokens.forEach((tk, i) => {
      const b = tk.b, h = harnessState(tk.id);
      b.to(L.cx + (i - 1) * gap, y + (i === 1 ? -10 : 0)); b.ts = 1.08;
      b.ta = h.installed === false ? 0.45 : 1;
      tk.glow += ((data.unified ? 0.55 : going * 0.9) - tk.glow) * 0.05;
      tk.ink += (1 - tk.ink) * 0.08;
    });
    const target = data.importing ? 1 : data.unified ? 0.5 : 0.22;
    ledger.energy += (target - ledger.energy) * (target > ledger.energy ? 0.04 : 0.02);
    if (data.unified && !ledger.was) ledger.pulseAt = performance.now() / 1000;
    ledger.was = Boolean(data.unified);
    focus.tx = L.cx; focus.ty = (y + L.y) / 2 + 30; focus.ta = 1;
  }
  function threadPoint(i, u, t, x0, y0, x1, y1) {
    const v = 1 - u, c1y = y0 + 120, c2y = y1 - 130;
    let x = v * v * v * x0 + 3 * v * v * u * x0 + 3 * v * u * u * x1 + u * u * u * x1;
    const y = v * v * v * y0 + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * y1;
    x += Math.sin(u * Math.PI * 2.6 + t * 0.9 + i * 2.1) * 9 * Math.sin(u * Math.PI);
    return [x, y];
  }
  function drawMemory(t, dt) {
    const L = ledgerRect(), r = tokenR();
    const counts = data.byHarness || {};
    const e = ledger.energy;
    const now = performance.now() / 1000;
    const M = fade.mem;
    ctx.save();
    ctx.globalAlpha = M;
    // threads + motes
    tokens.forEach((tk, i) => {
      const b = tk.b;
      if (b.a < 0.05) return;
      const tint = hex(tk.color === '#121212' ? '#3A3846' : tk.color);
      const x0 = b.x + mouse.sx * 10, y0 = b.y + r * b.s + 8;
      const x1 = L.cx + (i - 1) * L.w * 0.2, y1 = L.y - 2;
      ctx.save();
      ctx.globalAlpha = b.a * M;
      ctx.beginPath();
      for (let k = 0; k <= 48; k++) { const [x, y] = threadPoint(i, k / 48, t, x0, y0, x1, y1); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.strokeStyle = `rgba(255,255,255,${0.1 + 0.16 * e})`; ctx.lineWidth = 5; ctx.stroke();
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, rgba(tint, 0.25 + 0.45 * e)); g.addColorStop(1, `rgba(255,255,255,${0.35 + 0.4 * e})`);
      ctx.strokeStyle = g; ctx.lineWidth = 1.1; ctx.stroke();
      // motes: comets of light; how many and how fast follow the energy
      const shown = Math.round(2 + e * 5);
      ledger.motes[i].forEach((u0, k) => {
        let u = u0 + dt * (0.08 + e * 0.5);
        if (u >= 1) { u -= 1; if (k < shown && e > 0.3 && scene === 'memory') writeRow(tk.color, now); }
        ledger.motes[i][k] = u;
        if (k >= shown) return;
        const fade = Math.pow(Math.sin(u * Math.PI), 0.6);
        for (let s = 5; s >= 0; s--) {
          const [mx, my] = threadPoint(i, Math.max(0, u - s * 0.012 * (0.5 + e)), t, x0, y0, x1, y1);
          const ra = (1 - s / 6) * fade * (0.45 + 0.55 * e);
          const rad = s ? 2.2 - s * 0.25 : 9;
          if (!s) {
            const mg = ctx.createRadialGradient(mx, my, 0, mx, my, rad);
            mg.addColorStop(0, `rgba(255,255,255,${0.95 * ra})`); mg.addColorStop(0.35, rgba(tint, 0.4 * ra)); mg.addColorStop(1, rgba(tint, 0));
            ctx.fillStyle = mg; ctx.fillRect(mx - rad, my - rad, rad * 2, rad * 2);
          } else {
            ctx.fillStyle = `rgba(255,255,255,${0.5 * ra})`; ctx.beginPath(); ctx.arc(mx, my, rad, 0, Math.PI * 2); ctx.fill();
          }
        }
      });
      ctx.restore();
      // the count, above its disc
      const c = counts[tk.id];
      const n = c ? (c.newCount ?? 0) + (c.existing ?? 0) : 0;
      if (n) {
        const ty = b.y - r * b.s - 20;
        ctx.font = `600 15px "Inter Tight", Inter, sans-serif`; const w1 = ctx.measureText(String(n)).width;
        ctx.font = `400 12px Inter, sans-serif`; const w2 = ctx.measureText(' sessions').width;
        const sx = b.x + mouse.sx * 10 - (w1 + w2) / 2;
        text(String(n), sx, ty, `600 15px "Inter Tight", Inter, sans-serif`, INK(0.9), 'left', b.a);
        text(' sessions', sx + w1, ty + 0.5, `400 12px Inter, sans-serif`, INK(0.55), 'left', b.a);
      }
    });

    // the warm pulse when everything has landed
    const pa = now - ledger.pulseAt;
    if (pa < 2.2) {
      const p = ease(pa / 2.2);
      const R = 60 + p * 320;
      const g = ctx.createRadialGradient(L.cx, L.y + L.h / 2, 0, L.cx, L.y + L.h / 2, R);
      g.addColorStop(0, `rgba(255,214,172,${0.4 * (1 - p)})`); g.addColorStop(0.7, `rgba(255,230,205,${0.18 * (1 - p)})`); g.addColorStop(1, 'rgba(255,230,205,0)');
      ctx.fillStyle = g; ctx.fillRect(L.cx - R, L.y + L.h / 2 - R, R * 2, R * 2);
    }

    // the ledger: glass, with a sheet of paper inside where every line is written
    const warm = data.unified ? 0.5 + 0.5 * Math.max(0, 1 - pa / 3) : 0;
    glassRect(L.x, L.y, L.w, L.h, 18, { a: 1, body: 0.56, lift: 0.3 });
    const px = L.x + 9, py = L.y + 9, pw = L.w - 18, ph = L.h - 18;
    ctx.save();
    rr(px, py, pw, ph, 11);
    const pg = ctx.createLinearGradient(0, py, 0, py + ph);
    pg.addColorStop(0, `rgba(253,251,247,${0.82 + warm * 0.1})`); pg.addColorStop(1, `rgba(247,243,237,${0.74 + warm * 0.1})`);
    ctx.fillStyle = pg; ctx.fill();
    if (warm > 0.01) { ctx.strokeStyle = `rgba(232,170,110,${0.45 * warm})`; ctx.lineWidth = 1.2; ctx.stroke(); }
    ctx.clip();
    text('~/.blank/record/', px + 16, py + 21, `500 12px ${MONO}`, INK(0.72), 'left');
    const total = data.total || 0;
    if (total) text(String(total), px + pw - 16, py + 21, `500 12px ${MONO}`, INK(0.5), 'right');
    ctx.fillStyle = INK(0.07); ctx.fillRect(px + 16, py + 38, pw - 32, 1);
    // rows scroll up as new lines are written at the bottom
    ledger.vs += (90 * (0 - ledger.scroll) - 2 * Math.sqrt(90) * 0.9 * ledger.vs) * dt;
    ledger.scroll += ledger.vs * dt;
    const rowH = 17, top = py + 46, bottom = py + ph - 14;
    ctx.beginPath(); ctx.rect(px, top - 4, pw, bottom - top + 12); ctx.clip();
    const rows = ledger.rows;
    for (let k = rows.length - 1, y = bottom + ledger.scroll; k >= 0 && y > top - rowH; k--, y -= rowH) {
      const row = rows[k];
      const grow = ease((now - row.born) / 0.5);
      const fadeTop = clamp((y - top + 6) / 20);
      ctx.globalAlpha = fadeTop * M;
      ctx.fillStyle = rgba(row.c, 0.85); rr(px + 16, y - 3, 6, 6, 2); ctx.fill();
      ctx.fillStyle = INK(0.13); rr(px + 30, y - 2.5, (pw - 62) * row.w * grow, 5, 2.5); ctx.fill();
      if (row.w > 0.55) { ctx.fillStyle = INK(0.07); rr(px + 30 + (pw - 62) * row.w * grow + 6, y - 2.5, 26 * grow, 5, 2.5); ctx.fill(); }
    }
    ctx.restore();
    ctx.restore();
  }
  function writeRow(color, now) {
    ledger.lastBy ??= {};
    if (now - ledger.last < 0.1 || now - (ledger.lastBy[color] ?? 0) < 0.36) return;
    ledger.last = ledger.lastBy[color] = now;
    ledger.rows.push({ c: hex(color), w: 0.28 + Math.random() * 0.56, born: now });
    if (ledger.rows.length > 16) ledger.rows.shift();
    ledger.scroll += 17;
  }

  // =========================================================================
  // Scene 3: your computer. A calm constellation of the folders that are really there:
  // glass orbs sized by what they hold, satellites for their contents, repos lit.
  // =========================================================================
  let orbs = [], orbsKey = '';
  const DEMO_CLUSTERS = [
    { rel: '~/Projects', items: 18, dirs: 14, files: 4, repos: 6 },
    { rel: '~/Desktop', items: 32, dirs: 6, files: 26, repos: 0 },
    { rel: '~/Documents', items: 54, dirs: 12, files: 42, repos: 0 },
    { rel: '~/Downloads', items: 120, dirs: 9, files: 111, repos: 0 },
  ];
  function ensureOrbs() {
    const list = ((data.clusters && data.clusters.length) ? data.clusters : DEMO_CLUSTERS).slice(0, 8);
    const key = list.map(c => c.rel + c.items).join('|');
    if (key === orbsKey) return;
    orbsKey = key;
    const A = freeArea(), cx = (A.x0 + A.x1) / 2, cy = (A.y0 + A.y1) / 2;
    orbs = list.map((c, i) => {
      const rnd = seeded(31 + i * 17);
      const sats = [];
      const nRepo = Math.min(c.repos || 0, 9);
      const nDir = Math.min(Math.max(0, (c.dirs || 0) - (c.repos || 0)), 12);
      const nFile = Math.min(c.files || 0, 10);
      const push = (kind, n) => { for (let k = 0; k < n; k++) sats.push({ kind, R: 12 + rnd() * 30, a0: rnd() * Math.PI * 2, sp: (0.08 + rnd() * 0.1) * (rnd() > 0.5 ? 1 : -1) }); };
      push('repo', nRepo); push('dir', nDir); push('file', nFile);
      return { c, b: body(cx, cy, { s: 0.3, k: 70, z: 0.7 }), r: 26 + 12 * Math.log10((c.items || 1) + 1), sats };
    });
  }
  function scanGeometry() {
    const A = freeArea();
    const cx = (A.x0 + A.x1) / 2, cy = (A.y0 + A.y1) / 2 - 10;
    return { cx, cy, rx: Math.min((A.x1 - A.x0) * 0.34, 320), ry: Math.min((A.y1 - A.y0) * 0.3, 210) };
  }
  function layoutScan(sdt) {
    ensureOrbs();
    const G = scanGeometry(), n = orbs.length;
    orbs.forEach((o, i) => {
      const ang = -Math.PI / 2 + 0.38 + (i / n) * Math.PI * 2;
      const on = sdt > 0.3 + i * 0.12;
      o.ang = ang;
      o.b.to(on ? G.cx + Math.cos(ang) * G.rx : G.cx, on ? G.cy + Math.sin(ang) * G.ry : G.cy);
      o.b.ts = on ? 1 : 0.3; o.b.ta = on ? 1 : 0;
    });
    tokens.forEach(tk => { tk.b.to(tk.b.tx, Math.min(tk.b.ty, 40)); tk.b.ts = 0.5; tk.b.ta = 0; tk.glow *= 0.9; });
    focus.tx = G.cx; focus.ty = G.cy; focus.ta = 1;
  }
  function drawScan(t) {
    const G = scanGeometry();
    const hx = G.cx + mouse.sx * 6, hy = G.cy + mouse.sy * 4;
    ctx.save();
    ctx.globalAlpha = fade.scan;
    // hairlines of light from home to each place
    orbs.forEach((o, i) => {
      if (o.b.a < 0.02) return;
      const ox = o.b.x + mouse.sx * 14, oy = o.b.y + Math.sin(t * 0.55 + i * 1.7) * 5 + mouse.sy * 8;
      o.dx = ox; o.dy = oy;
      const g = ctx.createLinearGradient(hx, hy, ox, oy);
      g.addColorStop(0, `rgba(255,255,255,${0.6 * o.b.a})`); g.addColorStop(1, `rgba(255,255,255,${0.12 * o.b.a})`);
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(ox, oy); ctx.strokeStyle = g; ctx.lineWidth = 1; ctx.stroke();
    });
    glassDisc(hx, hy, 24 * (0.6 + 0.4 * fade.scan), { a: 1 });
    text('~', hx, hy - 1, `500 22px "Inter Tight", Inter, sans-serif`, INK(0.75));
    ctx.restore();
    // orbs, back (higher) to front (lower)
    [...orbs].sort((a, b) => a.b.y - b.b.y).forEach((o) => {
      if (o.b.a < 0.02) return;
      const breathe = 1 + Math.sin(t * 0.9 + o.r) * 0.015;
      const R = o.r * o.b.s * breathe, x = o.dx, y = o.dy;
      const sat = (front) => o.sats.forEach((s) => {
        const a = s.a0 + t * s.sp;
        const fz = Math.sin(a);
        if ((fz > 0) !== front) return;
        const sx = x + Math.cos(a) * (R + s.R), sy = y + fz * (R + s.R) * 0.46;
        const depth = 0.55 + 0.45 * (fz + 1) / 2;
        ctx.save(); ctx.globalAlpha *= o.b.a * depth;
        if (s.kind === 'repo') {
          const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 9);
          g.addColorStop(0, rgba(pal.mark, 0.45)); g.addColorStop(1, rgba(pal.mark, 0));
          ctx.fillStyle = g; ctx.fillRect(sx - 9, sy - 9, 18, 18);
          ctx.fillStyle = rgba(pal.mark, 0.95); ctx.beginPath(); ctx.arc(sx, sy, 3.2, 0, Math.PI * 2); ctx.fill();
        } else if (s.kind === 'dir') {
          ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.beginPath(); ctx.arc(sx, sy, 2.8, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(30,26,27,0.12)'; ctx.lineWidth = 0.6; ctx.stroke();
        } else {
          ctx.fillStyle = INK(0.28); ctx.beginPath(); ctx.arc(sx, sy, 1.8, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      });
      sat(false);
      glassDisc(x, y, R, { a: o.b.a, glow: o.c.isWorkbench ? 0.5 : 0, tint: pal.mark });
      sat(true);
      const ly = y + R + 26;
      text(o.c.rel, x, ly, `600 13.5px "Inter Tight", Inter, sans-serif`, INK(0.88), 'center', o.b.a);
      const detail = `${o.c.items}` + (o.c.repos ? ` · ${o.c.repos} repos` : '');
      text(detail, x, ly + 17, `400 11.5px ${MONO}`, INK(0.5), 'center', o.b.a);
    });
  }

  // =========================================================================
  // Scene 4: where new work goes. Glass tiles driven by the person's actual folders
  // (or whatever items/repos/trays the agent sends in its directive), morphing smoothly:
  //   workbench: calm rows in workbench/ (or agent's `to`), quiet ones drifting to archive/
  //   organize:  loose tiles lift and snap into rows; git repos glow, protected, untouched
  //   custom:    one tray named by the person; nothing moves on its own
  // =========================================================================
  const TW = 140, TH = 42, TG = 12;
  const FALLBACK_WORK = ['notes', 'drafts', 'scripts', 'ideas', 'exports', 'sketches'];
  const out = {
    tiles: FALLBACK_WORK.map(name => ({ name, b: body(0, 0, { k: 150, z: 0.62 }), quiet: 0, hideUntil: 0, moveAt: 0 })),
    repos: [],
    trayA: body(0, 0, { k: 90, z: 0.85 }), sizeA: body(460, 158, { k: 90, z: 0.85 }),
    trayB: body(0, 0, { k: 90, z: 0.85 }), sizeB: body(172, 158, { k: 90, z: 0.85 }),
    label: '', archiveLabel: 'archive/', labelA: 0, mode: '', wb: [], ar: [], cycle: -1, placed: false, scattered: false, itemsKey: '', reposKey: '',
  };
  const SCATTER = [[-330, 190, -9], [-170, 268, 7], [-12, 200, -4], [160, 286, 11], [322, 196, -13], [108, -176, 8], [292, -118, -6], [-300, 318, 5]];
  function outGeometry() {
    const A = freeArea();
    return { cx: (A.x0 + A.x1) / 2, cy: (A.y0 + A.y1) / 2 };
  }
  function syncOutputItems(G) {
    const rawItems = (data.itemNames && data.itemNames.length ? data.itemNames : FALLBACK_WORK).slice(0, 8);
    const iKey = rawItems.join('|');
    if (iKey !== out.itemsKey) {
      out.itemsKey = iKey;
      out.tiles = rawItems.map((name, i) => {
        const prev = out.tiles[i];
        return { name, b: prev ? prev.b : body(G.cx, G.cy, { k: 150, z: 0.62 }), quiet: 0, hideUntil: 0, moveAt: 0 };
      });
      const n = out.tiles.length;
      const arCount = n >= 4 ? Math.min(2, Math.floor(n / 3)) : 0;
      out.wb = out.tiles.map((_, i) => i).slice(0, n - arCount);
      out.ar = out.tiles.map((_, i) => i).slice(n - arCount);
      out.cycle = -1;
    }
    const rawRepos = (data.repoNames || []).slice(0, 3);
    const rKey = rawRepos.join('|');
    if (rKey !== out.reposKey) {
      out.reposKey = rKey;
      out.repos = rawRepos.map((name, i) => {
        const prev = out.repos[i];
        return { name, b: prev ? prev.b : body(G.cx, G.cy - 90, { k: 120, z: 0.8 }), guard: prev ? prev.guard : 0 };
      });
    }
  }
  function slotIn(tray, size, i, cols) {
    const col = i % cols, row = Math.floor(i / cols);
    return [tray.tx + 20 + col * (TW + TG) + TW / 2, tray.ty + 46 + row * (TH + TG) + TH / 2];
  }
  function layoutOutputs(sdt, now) {
    const mode = scene, G = outGeometry();
    syncOutputItems(G);
    const { tiles, repos, trayA, sizeA, trayB, sizeB } = out;
    if (mode !== out.mode) {
      out.mode = mode; out.scattered = false;
      tiles.forEach(t => { t.hideUntil = 0; t.moveAt = 0; t.quiet = 0; });
      out.cycle = -1;
      if (mode === 'workbench') {
        const n = tiles.length;
        const arCount = n >= 4 ? Math.min(2, Math.floor(n / 3)) : 0;
        out.wb = tiles.map((_, i) => i).slice(0, n - arCount);
        out.ar = tiles.map((_, i) => i).slice(n - arCount);
      }
    }
    // trays
    const wbCols = Math.min(3, Math.max(2, Math.ceil(out.wb.length / 2) || 2));
    const orgCols = Math.min(4, Math.max(2, Math.ceil(tiles.length / 2) || 2));
    const wide = orgCols * TW + (orgCols - 1) * TG + 40;
    const wbW = wbCols * TW + (wbCols - 1) * TG + 40;
    const arW = TW + 40;
    const rowsA = Math.max(2, Math.ceil(Math.max(out.wb.length, 1) / wbCols));
    const th = 46 + rowsA * TH + (rowsA - 1) * TG + 20;
    if (mode === 'workbench') {
      const total = wbW + 56 + arW;
      trayA.to(G.cx - total / 2, G.cy - 50); sizeA.to(wbW, th);
      trayB.to(G.cx - total / 2 + wbW + 56, G.cy - 50); sizeB.to(arW, th); trayB.ta = 1;
    } else if (mode === 'organize') {
      const orgRows = Math.max(1, Math.ceil(tiles.length / orgCols));
      const orgH = 46 + orgRows * TH + Math.max(0, orgRows - 1) * TG + 20;
      trayA.to(G.cx - wide / 2, G.cy - 40); sizeA.to(wide, orgH);
      trayB.to(G.cx + wide / 2 + 40, G.cy - 40); sizeB.to(arW, orgH); trayB.ta = 0;
    } else {
      const cCols = Math.min(3, Math.max(2, Math.ceil(tiles.length / 2) || 2));
      const cRows = Math.max(2, Math.ceil(tiles.length / cCols));
      const cW = cCols * TW + (cCols - 1) * TG + 40;
      const th3 = 46 + cRows * TH + (cRows - 1) * TG + 20;
      trayA.to(G.cx - cW / 2, G.cy - th3 / 2 + 20); sizeA.to(cW, th3);
      trayB.to(G.cx + cW / 2 + 40, G.cy - 40); sizeB.to(arW, th3); trayB.ta = 0;
    }
    trayA.ta = 1;
    if (!out.placed) {
      [trayA, trayB, sizeA, sizeB].forEach(b => place(b, b.tx, b.ty));
      tiles.forEach(t => place(t.b, G.cx, G.cy));
      out.placed = true;
    }
    const label = mode === 'custom'
      ? (data.customDir || '~/projects').trim() || '~/projects'
      : (data.toDir || 'workbench/').trim() || 'workbench/';
    if (label !== out.label) { out.label = label; out.labelA = 0; }
    out.archiveLabel = (data.archiveDir || 'archive/').trim() || 'archive/';
    out.labelA += (1 - out.labelA) * 0.08;

    // repos: above the main tray, left where they are
    repos.forEach((r, i) => {
      r.b.to(trayA.tx + 20 + TW / 2 + i * (TW + TG), trayA.ty - 46); r.b.ta = 1;
      r.guard += ((mode === 'organize' ? 1 : 0) - r.guard) * 0.06;
    });

    if (mode === 'workbench') {
      const P = 3.6, c = Math.floor((sdt - 1.4) / P);
      if (out.wb.length > 0 && out.ar.length > 0 && c > out.cycle && c >= 0) {
        out.cycle = c;
        const s = c % out.wb.length, q = out.wb[s], leaving = out.ar[out.ar.length - 1];
        out.ar = [q, ...out.ar.slice(0, -1)];
        out.wb[s] = leaving;
        tiles[q].moveAt = now + 0.9;
        tiles[leaving].hideUntil = now + 1.6;
      }
      tiles.forEach((t, j) => {
        const s = out.wb.indexOf(j), inWb = s >= 0;
        if (t.hideUntil && now < t.hideUntil) { t.b.ta = 0; t.b.ts = 0.94; return; }
        if (t.hideUntil) { const [x, y] = slotIn(trayA, sizeA, s, wbCols); place(t.b, x, y + 8); t.b.y = y + 8; t.hideUntil = 0; t.quiet = 0; }
        if (inWb) {
          const [x, y] = slotIn(trayA, sizeA, s, wbCols);
          t.b.to(x, y); t.b.ta = 1; t.b.ts = 1; t.b.tr = 0; t.quiet += (0 - t.quiet) * 0.05;
        } else {
          const k = out.ar.indexOf(j);
          t.quiet += (1 - t.quiet) * 0.05;
          if (t.moveAt && now < t.moveAt) return;
          t.moveAt = 0;
          const [x, y] = slotIn(trayB, sizeB, Math.max(0, k), 1);
          t.b.to(x, y); t.b.ta = 0.72; t.b.ts = 1; t.b.tr = 0;
        }
      });
    } else if (mode === 'organize') {
      if (sdt < 0.32) tiles.forEach(t => { t.b.ta = 0; });
      else if (!out.scattered) {
        out.scattered = true;
        tiles.forEach((t, i) => { const [dx, dy, rot] = SCATTER[i % SCATTER.length]; place(t.b, G.cx + dx, G.cy + dy); t.b.r = t.b.tr = rot * Math.PI / 180; t.b.ta = 1; t.b.s = t.b.ts = 1; t.quiet = 0.6; });
      } else {
        tiles.forEach((t, i) => {
          if (sdt < 1.0 + i * 0.27) return;
          const [x, y] = slotIn(trayA, sizeA, i, orgCols);
          t.b.to(x, y); t.b.tr = 0; t.quiet += (0 - t.quiet) * 0.08;
          t.b.ts = Math.hypot(t.b.x - x, t.b.y - y) > 10 ? 1.07 : 1;
        });
      }
    } else {
      const cCols = Math.min(3, Math.max(2, Math.ceil(tiles.length / 2) || 2));
      const P = 2.8, c = Math.floor((sdt - 1.6) / P);
      if (tiles.length > 0 && c > out.cycle && c >= 0) { out.cycle = c; tiles[(c * 3) % tiles.length].hideUntil = now + 0.35; }
      tiles.forEach((t, i) => {
        const [x, y] = slotIn(trayA, sizeA, i, cCols);
        if (t.hideUntil && now < t.hideUntil) { t.b.ta = 0; t.b.ts = 0.96; return; }
        if (t.hideUntil) { place(t.b, x, y - 70); t.b.s = 1.08; t.hideUntil = 0; }
        t.b.to(x, y); t.b.ta = 1; t.b.ts = 1; t.b.tr = 0; t.quiet += (0 - t.quiet) * 0.06;
      });
    }
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = G.cx; focus.ty = G.cy + 20; focus.ta = 1;
  }
  function drawTile(t, x, y, { repo = false, guard = 0, time = 0 } = {}) {
    const b = t.b;
    if (b.a < 0.01) return;
    const w = TW * b.s, h = TH * b.s;
    const lift = clamp((b.s - 1) / 0.07) * 0.9 + clamp(Math.hypot(b.vx, b.vy) / 900) * 0.4;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(b.r);
    if (guard > 0.01) {
      const p = 0.75 + 0.25 * Math.sin(time * 2);
      ctx.save(); ctx.globalAlpha = b.a * guard;
      const g = ctx.createRadialGradient(0, 0, 10, 0, 0, w * 0.75);
      g.addColorStop(0, rgba(pal.mark, 0.22 * p)); g.addColorStop(1, rgba(pal.mark, 0));
      ctx.fillStyle = g; ctx.fillRect(-w, -w, w * 2, w * 2);
      rr(-w / 2 - 4.5, -h / 2 - 4.5, w + 9, h + 9, 14); ctx.strokeStyle = rgba(pal.mark, 0.55 * p); ctx.lineWidth = 1.25; ctx.stroke();
      ctx.restore();
    }
    glassRect(-w / 2, -h / 2, w, h, 10, { a: b.a * (1 - t.quiet * 0.25), lift, body: 0.6 - t.quiet * 0.12 });
    ctx.globalAlpha = b.a;
    const label = fitText(t.name, `500 11.5px ${MONO}`, w - (repo ? 62 : 36));
    text(label, -w / 2 + 14, 0.5, `500 11.5px ${MONO}`, INK(0.8 - t.quiet * 0.35), 'left');
    if (repo) text('.git', w / 2 - 12, 0.5, `500 10.5px ${MONO}`, guard > 0.3 ? rgba(pal.mark, 0.9) : INK(0.42), 'right');
    ctx.restore();
  }
  function drawOutputs(t) {
    const { tiles, repos, trayA, sizeA, trayB, sizeB } = out;
    const px = mouse.sx * 8, py = mouse.sy * 5;
    const hero = out.mode === 'custom';
    out.own = (out.own || 0) + ((hero ? 1 : 0) - (out.own || 0)) * 0.08;
    trayWell(trayA.x + px, trayA.y + py, sizeA.x, sizeA.y, 18, trayA.a, out.own);
    text(out.label, trayA.x + px + 20, trayA.y + py + 24, `${hero ? 600 : 500} ${hero ? 13.5 : 12}px ${MONO}`, hero ? rgba(pal.mark, 0.95) : INK(0.6), 'left', trayA.a * out.labelA);
    trayWell(trayB.x + px, trayB.y + py, sizeB.x, sizeB.y, 18, trayB.a);
    text(out.archiveLabel || 'archive/', trayB.x + px + 20, trayB.y + py + 24, `500 12px ${MONO}`, INK(0.5), 'left', trayB.a);
    repos.forEach(r => drawTile({ ...r, quiet: 0 }, r.b.x + px, r.b.y + py, { repo: true, guard: r.guard, time: t }));
    // moving tiles last, so whatever is lifted floats over whatever rests
    [...tiles].sort((a, b) => (a.b.s + Math.hypot(a.b.vx, a.b.vy) / 4000) - (b.b.s + Math.hypot(b.b.vx, b.b.vy) / 4000))
      .forEach(tl => drawTile(tl, tl.b.x + px, tl.b.y + py));
  }

  // =========================================================================
  // Scene 5: make it yours. One breathing blank tile; the ground re-lights to each theme.
  // =========================================================================
  const tile = body(0, 0, { s: 0.8, k: 80, z: 0.7 });
  let tilePlaced = false;
  function layoutIdentity(sdt) {
    const A = freeArea();
    const x = W / 2, y = Math.max(150, (A.y0 + A.y1) / 2 - 10);
    if (!tilePlaced) { place(tile, x, y + 30); tilePlaced = true; }
    tile.to(x, y); tile.ts = 1; tile.ta = 1;
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = x; focus.ty = y; focus.ta = 1.2;
  }
  function drawIdentity(t) {
    const breathe = 1 + Math.sin(t * 1.15) * 0.018;
    const S = 136 * tile.s * breathe, x = tile.x + mouse.sx * 10, y = tile.y + mouse.sy * 6;
    ctx.save(); ctx.globalAlpha = tile.a;
    glassRect(x - S / 2, y - S / 2, S, S, S * 0.26, { a: 1, lift: 0.6 + 0.2 * Math.sin(t * 1.15), body: 0.62 });
    if (data.iconImg && data.iconImg.complete && data.iconImg.naturalWidth > 0) {
      ctx.save();
      rr(x - S / 2, y - S / 2, S, S, S * 0.26);
      ctx.clip();
      ctx.drawImage(data.iconImg, x - S / 2, y - S / 2, S, S);
      ctx.restore();
      rr(x - S / 2 + 0.5, y - S / 2 + 0.5, S - 1, S - 1, S * 0.26 - 0.5);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.restore();
    text(data.name || 'blank', x, tile.y + 68 * breathe + 46, `500 30px "Inter Tight", Inter, sans-serif`, INK(0.9), 'center', tile.a);
  }

  // ---------- the loop ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = now / 1000, sdt = (now - sceneAt) / 1000;
    // palette cross-fade
    const k = 1 - Math.exp(-dt * 4);
    for (const key of Object.keys(pal)) pal[key] = mixc(pal[key], palT[key], k);
    mouse.sx += (mouse.x - mouse.sx) * 0.04; mouse.sy += (mouse.y - mouse.sy) * 0.04;

    if (scene === 'blank' || scene === 'agents') layoutAgents(sdt);
    else if (scene === 'memory') layoutMemory();
    else if (scene === 'scan') layoutScan(sdt);
    else if (['workbench', 'organize', 'custom'].includes(scene)) layoutOutputs(sdt, t);
    else layoutIdentity(sdt);
    if (!['identity', 'ready', 'done'].includes(scene)) { tile.ta = 0; tile.ts = 0.85; }
    if (scene !== 'scan') orbs.forEach(o => { o.b.ta = 0; o.b.ts = 0.4; o.b.to(o.b.tx, o.b.ty); });
    const outputs = ['workbench', 'organize', 'custom'].includes(scene);
    if (!outputs) { out.mode = ''; [...out.tiles, ...out.repos].forEach(x => { x.b.ta = 0; }); out.trayA.ta = 0; out.trayB.ta = 0; }

    const fk = 1 - Math.exp(-dt * 4);
    fade.mem += ((scene === 'memory' ? 1 : 0) - fade.mem) * fk;
    fade.scan += ((scene === 'scan' ? 1 : 0) - fade.scan) * fk;
    fade.fil += ((scene === 'agents' ? 1 : 0) - fade.fil) * fk;
    focus.x += ((focus.tx ?? focus.x) - focus.x) * (1 - Math.exp(-dt * 2.5));
    focus.y += ((focus.ty ?? focus.y) - focus.y) * (1 - Math.exp(-dt * 2.5));
    focus.a += ((focus.ta ?? 1) - focus.a) * (1 - Math.exp(-dt * 2));

    const steps = Math.ceil(dt / (1 / 120));
    for (let s = 0; s < steps; s++) {
      const h = dt / steps;
      tokens.forEach(tk => stepBody(tk.b, h));
      orbs.forEach(o => stepBody(o.b, h));
      [...out.tiles, ...out.repos].forEach(x => stepBody(x.b, h));
      [out.trayA, out.trayB, out.sizeA, out.sizeB, tile].forEach(b => stepBody(b, h));
    }

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawGround(t);
    if (fade.scan > 0.01 || orbs.some(o => o.b.a > 0.02)) drawScan(t);
    if (out.trayA.a > 0.01 || out.tiles.some(x => x.b.a > 0.01)) drawOutputs(t);
    if (fade.mem > 0.01) drawMemory(t, dt);
    drawFilaments(t);
    drawTokens(t);
    if (tile.a > 0.01) drawIdentity(t);
    requestAnimationFrame(frame);
  }
  addEventListener('resize', resize);
  resize();
  requestAnimationFrame(frame);

  return {
    setScene(name, patch = {}) {
      if (name !== scene) { scene = name; sceneAt = performance.now(); }
      data = { ...data, ...patch };
    },
    updateData(patch) { data = { ...data, ...patch }; },
    setTheme(th) {
      if (!th) return;
      palT = { top: hex(th.top), bottom: hex(th.bottom), ink: hex(th.ink), mark: hex(th.mark) };
      const root = document.documentElement.style;
      root.setProperty('--ob-ink', th.ink);
      root.setProperty('--accent', th.accent);
      root.setProperty('--accent-deep', th.accentDeep || th.accent);
      root.setProperty('--accent-mark', th.mark);
    },
    setPane(p) { paneAt = p; },
    hitToken(cx, cy) {
      const r = tokenR();
      for (const tk of tokens) {
        if (tk.b.a < 0.35) continue;
        const tx = tk.b.x + mouse.sx * 10, ty = tk.b.y + mouse.sy * 6;
        if (Math.hypot(cx - tx, cy - ty) <= r * tk.b.s + 10) return tk.id;
      }
      return null;
    },
    get scene() { return scene; },
  };
}

const card = document.getElementById('ob-card');
const stage = createStage(document.getElementById('stage'), card);
window.blankStage = stage;

if (KIT_MODE) {
  document.getElementById('ob-top').style.display = 'none';
  card.style.display = 'none';
  const name = qs.get('scene') || 'workbench';
  stage.setScene(name === 'blank' ? 'agents' : name, {
    byHarness: { claude: { newCount: 61, existing: 501 }, codex: { newCount: 11, existing: 37 }, antigravity: { newCount: 14, existing: 33 } },
    total: 657,
  });
} else {
  runOnboarding();
}

// =============================================================================
// 2. THE FLOW: pick a guide, then a real conversation with it over /ws.
//    The agent moves the picture with one hidden line: <!-- stage: memory -->
// =============================================================================
async function runOnboarding() {
  const $ = id => document.getElementById(id);
  const inner = $('ob-inner'), stepsEl = $('ob-steps');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const rid = () => Math.random().toString(36).slice(2, 10);
  const TOPICS = ['agents', 'memory', 'scan', 'outputs', 'identity'];
  const PLACE = { center: 'at-agents', right: 'at-right', 'low-left': 'at-low-left', left: 'at-left', bottom: 'at-bottom' };
  const placeOf = s => s === 'memory' ? 'right' : s === 'scan' ? 'low-left' : ['workbench', 'organize', 'custom'].includes(s) ? 'left'
    : ['identity', 'done'].includes(s) ? 'bottom' : 'center';
  const DIRECTIVE = /<!--\s*stage:\s*([\s\S]*?)-->/g;

  const st = {
    harnesses: [], chosen: null, memory: { totalNew: 0, totalExisting: 0, byHarness: {} }, scan: { clusters: [], totalRepos: 0 }, mcps: { existing: [], discovered: [] },
    scene: 'agents', mode: null, customDir: '', toDir: '', archiveDir: '', customItems: null, customRepos: null, theme: 'stock', name: '', iconVer: 0, iconImg: null, unified: false, importing: false, done: false,
    ws: null, thread: null, last: 0, kickRef: null, mine: new Set(), busy: false, doing: '', live: '', applied: '', voice: false, hadReply: false, turnMsg: false, pendingAsks: [],
  };

  function syncIcon(ver) {
    const v = Number(ver || 0);
    if (!v) { st.iconVer = 0; st.iconImg = null; stage.updateData({ iconImg: null }); return; }
    if (v === st.iconVer && st.iconImg) return;
    st.iconVer = v;
    const img = new Image();
    img.onload = () => { if (st.iconVer === v) { st.iconImg = img; stage.updateData({ iconImg: img }); } };
    img.src = `/icon?v=${v}`;
    const link = document.querySelector('link[rel="icon"]');
    if (link) link.href = `/icon?v=${v}`;
  }
  function syncOpenBtn() {
    const open = inner.querySelector('#open-btn');
    if (!open) return;
    open.hidden = !st.done;
    open.textContent = `Open ${st.name.trim() || 'blank'}`;
  }
  async function refreshIdentity() {
    const m = await fetch('/manifest.webmanifest', { headers: auth() }).then(r => r.ok ? r.json() : null, () => null);
    if (!m) return;
    const v = Number(/v=(\d+)/.exec(m.icons?.[0]?.src || '')?.[1] || 0);
    syncIcon(v);
    if (m.name && m.name !== 'blank' && !st.name) {
      st.name = m.name;
      stage.updateData({ name: st.name });
      syncOpenBtn();
    }
  }

  // ---------- server ----------
  async function fetchState() {
    const res = await fetch('/onboarding/state', { headers: auth() }).catch(() => null);
    if (!res?.ok) return;
    const d = await res.json();
    st.harnesses = d.harnesses || [];
    st.memory = d.memory || st.memory;
    st.scan = d.scan || st.scan;
    st.mcps = d.mcps || st.mcps;
    if (d.identity?.name && d.identity.name !== 'blank') st.name = d.identity.name;
    if (d.identity?.icon) syncIcon(d.identity.icon);
    st.chosen ??= st.harnesses.find(h => h.signedIn)?.id ?? null;
  }
  async function pollHarnesses() {
    const list = await fetch('/harnesses', { headers: auth() }).then(r => r.ok ? r.json() : null, () => null);
    if (!list) return;
    st.harnesses = list;
    st.chosen ??= list.find(h => h.signedIn)?.id ?? null;
    if (!st.thread) pickView();
  }
  fetch('/voice', { headers: auth() }).then(r => r.ok ? r.json() : null, () => null).then(d => { st.voice = Boolean(d?.available) && Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder); });

  // ---------- the pane ----------
  const fit = () => { card.style.height = Math.min(inner.offsetHeight + 2, innerHeight - 24) + 'px'; };
  new ResizeObserver(fit).observe(inner);
  addEventListener('resize', fit);
  function swap(build, cls) {
    inner.classList.add('out');
    setTimeout(() => { card.className = cls; build(); fit(); requestAnimationFrame(() => inner.classList.remove('out')); }, 260);
  }
  function progress() {
    const at = st.done ? TOPICS.length : Math.max(0, TOPICS.indexOf(['workbench', 'organize', 'custom'].includes(st.scene) ? 'outputs' : st.scene === 'done' ? 'identity' : st.scene));
    stepsEl.replaceChildren(...TOPICS.map((_, i) => {
      const d = document.createElement('span');
      d.className = 'ob-dot' + (i === at ? ' active' : i < at ? ' done' : '');
      return d;
    }));
  }
  const harnessData = () => (st.harnesses.length ? st.harnesses : HARN.map(h => ({ id: h.id, installed: true })))
    .map(h => ({ id: h.id, installed: h.installed !== false, connected: h.id === st.chosen && h.signedIn !== false }));

  // Clicking a floating agent orb on the canvas picks it (before chat) or switches the live guide (during chat).
  const stageEl = document.getElementById('stage');
  stageEl.addEventListener('pointermove', e => {
    const id = stage.hitToken(e.clientX, e.clientY);
    const h = id && st.harnesses.find(x => x.id === id);
    const clickable = Boolean(h && (!st.thread ? h.installed : (h.signedIn && id !== st.chosen)));
    stageEl.style.cursor = clickable ? 'pointer' : '';
  });
  stageEl.addEventListener('click', e => {
    const id = stage.hitToken(e.clientX, e.clientY);
    if (!id) return;
    const h = st.harnesses.find(x => x.id === id);
    if (!h) return;
    if (!st.thread) {
      if (h.signedIn) { st.chosen = id; if (st.signingIn && !st.signingIn.submitting) { clearInterval(signinPoll); signinPoll = null; st.signingIn = null; } pickView(); }
      else signin(h);
    } else if (h.signedIn && id !== st.chosen) {
      switchGuide(id);
    }
  });

  // ---------- phase 1: choose the agent that will set you up ----------
  function pickView() {
    progress();
    stage.setScene('agents', { harnesses: harnessData() });
    const signed = st.harnesses.some(h => h.signedIn);
    const name = st.chosen ? harnessName(st.chosen) : '';
    inner.className = 'ob-inner';
    inner.innerHTML = `
      <h1>Choose your guide</h1>
      <p class="lead">${signed ? 'The agent you pick will talk with you for a few minutes to set up your memory, your folders and your look.'
        : 'blank works through your own subscriptions. Sign in to one agent; it will talk you through the rest.'}</p>
      <div class="rows" id="agent-list"></div>
      <div id="signin-slot"></div>
      <div class="ob-actions"><button class="ob-btn primary wide" id="next-btn" ${st.chosen ? '' : 'disabled'}>${st.chosen ? `Begin with ${esc(name)}` : 'Begin'}</button></div>`;
    const list = inner.querySelector('#agent-list'), slot = inner.querySelector('#signin-slot');
    renderSigninSlot(slot);
    for (const h of st.harnesses) {
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.id = h.id;
      row.className = 'agent-row' + (h.id === st.chosen ? ' connected' : '');
      row.setAttribute('aria-pressed', String(h.id === st.chosen));
      const n = document.createElement('span'); n.className = 'name'; n.textContent = harnessName(h.id);
      const s = document.createElement('span'); s.className = 'state';
      s.textContent = !h.installed ? 'Not installed' : h.signedIn ? (h.plan || 'Signed in') : 'Sign in';
      row.append(mark(h.id), n, s);
      row.onclick = () => {
        if (h.signedIn) {
          st.chosen = h.id;
          if (st.signingIn && !st.signingIn.submitting) { clearInterval(signinPoll); signinPoll = null; st.signingIn = null; }
          pickView();
        } else signin(h);
      };
      list.append(row);
    }
    inner.querySelector('#next-btn').onclick = begin;
    fit();
  }

  let signinPoll = null;
  function renderSigninSlot(slot) {
    if (!slot) return;
    const active = st.signingIn;
    if (!active) { slot.innerHTML = ''; slot.dataset.sig = ''; return; }
    if (active.msg) { slot.innerHTML = `<div class="signin-box">${active.msg}</div>`; slot.dataset.sig = ''; fit(); return; }
    const h = st.harnesses.find(x => x.id === active.id);
    const s = h?.signin;
    if (!s?.url) {
      slot.innerHTML = `<div class="signin-box">${s?.error ? esc(s.error) : `Starting ${esc(harnessName(active.id))} sign-in…`}</div>`;
      slot.dataset.sig = '';
      fit();
      return;
    }
    const sig = `${active.id}|${s.url}|${s.code || ''}|${s.paste ? 1 : 0}|${s.error || ''}`;
    if (slot.dataset.sig === sig) return;
    slot.dataset.sig = sig;
    slot.innerHTML = `<div class="signin-box">Open the <a href="${esc(s.url)}" target="_blank" rel="noopener">sign-in page</a>${s.code ? ` and enter <code>${esc(s.code)}</code>` : ''}.${s.error ? `<div>${esc(s.error)}</div>` : ''}
      ${s.paste ? '<input class="ob-input" id="paste-code" placeholder="Paste the code, then Enter">' : ''}</div>`;
    const inp = slot.querySelector('#paste-code');
    if (inp) inp.onkeydown = async e => {
      if (e.key !== 'Enter' || !inp.value.trim()) return;
      const code = inp.value.trim();
      st.signingIn = { id: active.id, submitting: true, msg: `Finishing ${esc(harnessName(active.id))} sign-in…` };
      renderSigninSlot(inner.querySelector('#signin-slot'));
      const res = await fetch('/signin', {
        method: 'POST',
        headers: { ...auth(), 'content-type': 'application/json' },
        body: JSON.stringify({ harness: active.id, op: 'code', code }),
      }).then(x => x.json()).catch(() => ({ error: 'Could not reach blank.' }));
      if (res?.harnesses) st.harnesses = res.harnesses;
      if (res?.error) {
        st.signingIn = { id: active.id, msg: esc(res.error) };
        renderSigninSlot(inner.querySelector('#signin-slot'));
      } else {
        setTimeout(() => refreshSignin(active.id), 900);
      }
    };
    fit();
  }

  async function refreshSignin(id) {
    const list = await fetch('/harnesses', { headers: auth() }).then(r => r.ok ? r.json() : null, () => null);
    if (!list || st.thread) return;
    st.harnesses = list;
    const h = list.find(x => x.id === id);
    if (h?.signedIn) {
      clearInterval(signinPoll); signinPoll = null;
      st.signingIn = null;
      if (!st.chosen) st.chosen = id;
      pickView();
      return;
    }
    renderSigninSlot(inner.querySelector('#signin-slot'));
  }

  async function signin(h) {
    const slot = inner.querySelector('#signin-slot');
    if (!h.installed) {
      st.signingIn = { id: h.id, msg: `Install <b>${esc(harnessName(h.id))}</b> first, or choose one you already have.` };
      renderSigninSlot(slot);
      return;
    }
    clearInterval(signinPoll); signinPoll = null;
    st.signingIn = { id: h.id, msg: '' };
    if (slot) slot.dataset.sig = '';
    renderSigninSlot(slot);
    const r = await fetch('/signin', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ harness: h.id, op: 'start' }),
    }).then(x => x.json()).catch(() => ({ error: 'Could not reach blank.' }));
    if (r?.harnesses) st.harnesses = r.harnesses;
    if (r?.error) {
      st.signingIn = { id: h.id, msg: esc(r.error) };
      renderSigninSlot(inner.querySelector('#signin-slot'));
      return;
    }
    renderSigninSlot(inner.querySelector('#signin-slot'));
    signinPoll = setInterval(() => refreshSignin(h.id), 2500);
  }

  // ---------- the socket ----------
  const waiting = new Map();
  function connect() {
    return new Promise((ok, fail) => {
      const ws = st.ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
      ws.onopen = () => ws.send(JSON.stringify({ op: 'hello', secret: localStorage.secret ?? '', deltas: true, stream: true }));
      ws.onerror = () => fail(new Error('Could not reach blank.'));
      ws.onclose = () => { if (st.thread) setTimeout(reconnect, 1500); };
      ws.onmessage = ev => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.op === 'hello') return ok(ws);
        if (m.op === 'identity' && m.identity) {
          if (m.identity.icon != null) syncIcon(m.identity.icon);
          if (m.identity.name && m.identity.name !== 'blank') { st.name = m.identity.name; stage.updateData({ name: st.name }); syncOpenBtn(); }
          return;
        }
        if (m.op === 'created') { waiting.get(m.ref)?.(m.thread); waiting.delete(m.ref); return; }
        if (m.thread && m.thread !== st.thread) return;
        if (m.op === 'event') onEvent(m.event);
        else if (m.op === 'delta') onDelta(m.text);
        else if (m.op === 'error' && m.thread) note(m.message, 'warn');
        else if (m.op === 'closed') send({ op: 'sub', thread: st.thread, after: st.last });
      };
    });
  }
  async function reconnect() {
    try { await connect(); send({ op: 'sub', thread: st.thread, after: st.last }); } catch { setTimeout(reconnect, 3000); }
  }
  const send = msg => { if (st.ws?.readyState !== 1) return false; st.ws.send(JSON.stringify(msg)); return true; };

  async function begin() {
    clearInterval(signinPoll); signinPoll = null; st.signingIn = null;
    const btn = inner.querySelector('#next-btn');
    btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span>Waking ${esc(harnessName(st.chosen))}`;
    try {
      await connect();
      const ref = rid();
      st.thread = await new Promise((ok, fail) => {
        waiting.set(ref, ok);
        send({ op: 'new', harness: st.chosen, title: 'Welcome to blank', ref });
        setTimeout(() => { if (waiting.delete(ref)) fail(new Error('blank did not answer.')); }, 10_000);
      });
      send({ op: 'sub', thread: st.thread, after: 0 });
      st.kickRef = rid();
      st.hadReply = false;
      send({ op: 'prompt', thread: st.thread, blocks: [{ type: 'text', text: kickoff() }], from: 'page', ref: st.kickRef });
      st.busy = true; st.doing = '';
      swap(chatView, `ob-card chat ${PLACE.center}`);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = `Begin with ${harnessName(st.chosen)}`;
      inner.querySelector('#signin-slot').innerHTML = `<div class="signin-box">${esc(e.message)}</div>`;
    }
  }

  // What the agent is told, once, hidden from the conversation.
  function kickoff() {
    const by = st.memory.byHarness || {};
    const mem = Object.entries(by).map(([k, v]) => `- ${harnessName(k)}: ${v.newCount} past sessions not yet in blank, ${v.existing} already in`).join('\n') || '- none found';
    const places = (st.scan.clusters || []).slice(0, 10).map(c => {
      const names = (c.sample || []).map(s => s.kind === 'repo' ? `${s.name} (.git)` : s.name).slice(0, 6);
      return `- ${c.rel}: ${c.items} items (${c.dirs} folders, ${c.files} files${c.repos ? `, ${c.repos} git repos` : ''})${names.length ? ` — e.g. ${names.join(', ')}` : ''}`;
    }).join('\n') || '- nothing notable yet';
    const mcpLines = (st.mcps.discovered || []).map(m => `- ${m.name} (${m.kind}: ${m.target}) in ${m.source} (${m.path})`).join('\n') || '- none detected in default paths';
    const existingMcp = (st.mcps.existing || []).join(', ') || 'none yet';
    const agents = st.harnesses.map(h => `${harnessName(h.id)} (${!h.installed ? 'not installed' : h.signedIn ? `signed in${h.plan ? `, ${h.plan}` : ''}` : 'not signed in'})`).join(', ');
    return `You are welcoming me to blank, live, inside its first-run setup screen. I just picked you as my guide.

How it looks to me: your replies appear in a small frosted card over a calm animated stage that YOU direct. Make this feel deeply personal to MY computer — not a rigid checklist. Keep each reply to one to two short, warm, plain sentences, **one clear question per turn**, and make sure \`ask\` options match that exact question. Never repeat your text before and after calling \`ask\` — say it once. I can tap an \`ask\` option or type/speak freely.

Your **animation kit** — put one hidden directive line at the start of any reply to shift or update the live picture BEFORE asking me about it, using MY real folder/project names whenever possible:
<!-- stage: memory -->                                          my past sessions flowing into ~/.blank/record/
<!-- stage: memory unified -->                                  after the import finishes
<!-- stage: scan -->                                            constellation of the folders actually on my computer
<!-- stage: workbench items="a,b,c,d" repos="r1,r2" -->         active work in ~/workbench (or add to="~/path" archive="archive/"), quiet ones drifting to archive
<!-- stage: organize items="a,b,c,d" repos="r1,r2" -->          loose folders/files lifting into calm rows while git repos glow protected
<!-- stage: custom dir="~/path" items="a,b,c" repos="r1" -->    a custom folder of my own; nothing moves automatically
<!-- stage: identity theme=paper name=Studio -->                my app tile, name and light (theme: stock, paper, slate or sage; both optional)
<!-- stage: done -->                                            ready to enter

Core principles to guide a natural, personal setup (adapt the flow to what is actually on my machine):
- **Welcome, one home machine & unified memory (\`memory\`):** Open by greeting me warmly in one sentence mentioning what blank is (**one unified interface and one shared memory across all my AI harnesses**), then ask whether I run agents only on this computer or across other machines too (blank keeps one home machine for \`~/.blank/\` so memory never splits; other devices connect over Tailscale). Once confirmed, offer to copy my past sessions into \`~/.blank/record/\` (originals untouched) by running \`node ~/blank/import.mjs\`, then emit \`<!-- stage: memory unified -->\`.
- **One MCP layer (\`~/.blank/mcp.json\`):** Always mention briefly that in blank, all MCP connections live in one place (\`~/.blank/mcp.json\`) and are shared automatically across Claude Code, Codex, and Antigravity so you never configure an MCP twice. If external MCPs were found below, list them and offer to consolidate them into \`~/.blank/mcp.json\` (and optionally clean duplicates from individual harnesses if asked). If none were found, just note it in one quick line as you move to folders so I know where MCPs belong.
- **Visualize my real folders & clear options (\`scan\` → \`workbench\` / \`organize\` / \`custom\`):** Show \`<!-- stage: scan -->\` first and inspect what is genuinely in my home folders (read-only). Explain blank's folder idea in one plain sentence: *new things your agents create go into \`~/workbench/\` (one flat folder per project), and anything untouched for 2 weeks quietly drifts into \`~/archive/\` — never deleted.* Use the animation kit with MY real folder/file names in \`items="..."\` and \`repos="..."\` to preview the layout, and offer three crystal-clear choices:
  1. \`Use ~/workbench (new work only)\` — leave my existing folders as they are; new agent creations go in \`~/workbench/\` with quiet ones drifting to \`~/archive/\`.
  2. \`Organize my existing folders too\` — set up \`~/workbench/\` and open a guided tidy thread right after setup (proposes a move plan first; git repos stay untouched).
  3. \`Keep my current folder setup\` — I already have a folder system; tell blank where new work goes and don't move anything automatically.
- **Make it mine (\`identity\`):** Preview light (\`Light\`, \`Paper\`, \`Slate\`, \`Sage\`) with \`theme=...\`, then ask if I want to give blank my own name or custom icon. **Fast icon rule:** if I ask for a custom icon, write ONE clean minimal \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\` directly to \`~/.blank/icon.svg\` in a single file write — DO NOT inspect blank's source files or render PNG previews with rsvg/magick; keep it under ~30 lines of crisp bold vector shapes on a transparent background so it appears live on the tile within seconds.
- **Finish (\`done\`):** Confirm what we set up (if I chose \`Organize my existing folders too\`, mention that pressing Open will start a fresh thread ready to plan the tidy), emit \`<!-- stage: done -->\`, and tell me to press **Open <name>** (using the name we chose, or **Open blank**).
Do not write \`~/.blank/prompt.md\`, \`name\`, \`theme.css\`, or \`onboarded\` yourself unless I ask for custom folder notes, a custom icon, or \`~/.blank/mcp.json\`: pressing Open saves my workspace, theme, and name from your directives and archives this setup thread cleanly.

What is on this computer right now (read-only snapshot):
Agents: ${agents}
Past sessions:
${mem}
Folders in my home:
${places}
Existing MCP servers in ~/.blank/mcp.json: ${existingMcp}
MCP servers found in other harnesses:
${mcpLines}

Begin now with \`<!-- stage: memory -->\`: greet me warmly in one sentence mentioning blank's unified interface and shared memory across all my harnesses, and ask whether I run agents only on this computer or across other machines too (with \`ask\`).`;
  }

  // ---------- phase 2: the conversation ----------
  let log, asksEl, live, working, say;
  function renderChatHead() {
    const who = inner.querySelector('.ob-who');
    if (who) {
      who.replaceChildren(mark(st.chosen), Object.assign(document.createElement('span'), { textContent: harnessName(st.chosen) }));
    }
    const sw = inner.querySelector('#ob-switchers');
    if (sw) {
      sw.replaceChildren();
      for (const h of st.harnesses) {
        if (!h.signedIn || h.id === st.chosen) continue;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ob-sw';
        b.title = `Switch guide to ${harnessName(h.id)}`;
        b.setAttribute('aria-label', b.title);
        b.append(mark(h.id));
        b.onclick = () => switchGuide(h.id);
        sw.append(b);
      }
    }
    if (say) {
      const n = harnessName(st.chosen);
      say.placeholder = `Message ${n}…`;
      say.setAttribute('aria-label', `Message ${n}`);
    }
  }
  function backToAgents() {
    if (st.thread) {
      if (st.busy) send({ op: 'interrupt', thread: st.thread });
      if (!st.hadReply) send({ op: 'set', thread: st.thread, archived: true });
    }
    st.thread = null; st.last = 0; st.busy = false; st.doing = ''; st.live = ''; st.hadReply = false; st.applied = '';
    asks.clear();
    st.scene = 'agents';
    stage.setPane(null);
    swap(pickView, 'ob-card at-agents');
  }
  async function switchGuide(nextId) {
    if (!nextId || nextId === st.chosen || !st.thread) return;
    const prevThread = st.thread;
    if (st.busy) send({ op: 'interrupt', thread: prevThread });
    st.chosen = nextId;
    renderChatHead();
    stage.updateData({ harnesses: harnessData() });
    inner.querySelectorAll('.ob-recover').forEach(el => el.remove());
    if (!st.hadReply) {
      send({ op: 'set', thread: prevThread, archived: true });
      st.last = 0; st.live = ''; if (live) { live.hidden = true; live.innerHTML = ''; }
      asks.clear(); if (asksEl) asksEl.innerHTML = '';
      note(`Switched to ${harnessName(nextId)}.`);
      try {
        const ref = rid();
        st.thread = await new Promise((ok, fail) => {
          waiting.set(ref, ok);
          send({ op: 'new', harness: nextId, title: 'Welcome to blank', ref });
          setTimeout(() => { if (waiting.delete(ref)) fail(new Error('blank did not answer.')); }, 10_000);
        });
        send({ op: 'sub', thread: st.thread, after: 0 });
        st.kickRef = rid();
        send({ op: 'prompt', thread: st.thread, blocks: [{ type: 'text', text: kickoff() }], from: 'page', ref: st.kickRef });
        st.busy = true; st.doing = ''; showWorking();
      } catch (e) {
        note(e.message, 'warn');
        offerSwitch();
      }
      return;
    }
    // Mid-conversation handoff using blank's built-in thread switch
    note(`Switched to ${harnessName(nextId)} — carrying on.`);
    send({ op: 'switch', thread: st.thread, harness: nextId });
    const ref = rid();
    st.mine.add(ref);
    setTimeout(() => {
      send({ op: 'prompt', thread: st.thread, blocks: [{ type: 'text', text: 'I just switched to you as my setup guide. Continue smoothly from where we left off (remember to keep using the <!-- stage: ... --> directives).' }], from: 'page', ref });
      st.busy = true; st.doing = ''; showWorking();
    }, 350);
  }
  function offerSwitch() {
    if (!log) return;
    inner.querySelectorAll('.ob-recover').forEach(el => el.remove());
    const box = document.createElement('div');
    box.className = 'ob-ask ob-recover';
    const pills = document.createElement('div');
    pills.className = 'ob-pills';
    for (const h of st.harnesses) {
      if (!h.signedIn || h.id === st.chosen) continue;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ob-pill';
      b.textContent = `Switch to ${harnessName(h.id)}`;
      b.onclick = () => switchGuide(h.id);
      pills.append(b);
    }
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'ob-pill';
    back.textContent = 'Back to agents';
    back.onclick = backToAgents;
    pills.append(back);
    box.append(pills);
    add(box);
  }

  function chatView() {
    const name = harnessName(st.chosen);
    inner.className = 'ob-inner chat';
    inner.innerHTML = `
      <div class="ob-chat-head"><span class="ob-who"></span><div class="ob-switchers" id="ob-switchers"></div><button class="ob-back" id="ob-back" type="button">Back</button><button class="ob-btn primary small" id="open-btn" type="button" hidden>Open blank</button></div>
      <div class="ob-log" id="ob-log"><div class="ob-live md" id="ob-live" hidden></div><div class="ob-asks" id="ob-asks"></div>
        <div class="ob-working" id="ob-working" hidden><span class="ob-breath"><i></i><i></i><i></i></span><span class="ob-doing"></span><button class="ob-link" id="ob-stop" type="button">Stop</button></div></div>
      <form class="ob-composer" id="ob-composer">
        <textarea id="ob-say" rows="1" placeholder="Message ${esc(name)}…" aria-label="Message ${esc(name)}"></textarea>
        <button class="ob-icon ob-mic" id="ob-mic" type="button" aria-label="Speak" hidden><svg viewBox="0 0 20 20"><path d="M3 8.5v3M6.5 6v8M10 3v14M13.5 6v8M17 8.5v3"/></svg></button>
        <button class="ob-icon ob-send" id="ob-send" type="submit" aria-label="Send"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>
      </form>`;
    log = inner.querySelector('#ob-log'); asksEl = inner.querySelector('#ob-asks'); live = inner.querySelector('#ob-live');
    working = inner.querySelector('#ob-working'); say = inner.querySelector('#ob-say');
    const comp = inner.querySelector('#ob-composer');
    renderChatHead();
    inner.querySelector('#ob-back').onclick = backToAgents;
    inner.querySelector('#open-btn').onclick = finish;
    inner.querySelector('#ob-stop').onclick = () => send({ op: 'interrupt', thread: st.thread });
    comp.onsubmit = e => { e.preventDefault(); submit(); };
    say.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } };
    say.oninput = () => {
      say.style.height = 'auto';
      say.style.height = Math.min(say.scrollHeight, 110) + 'px';
      comp.classList.toggle('ready', Boolean(say.value.trim()));
    };
    const mic = inner.querySelector('#ob-mic');
    mic.hidden = !st.voice;
    mic.onclick = () => voice(mic);
    log.addEventListener('scroll', () => {
      const end = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      if (end) stuck = true; else if (log.scrollTop < lastTop - 2) stuck = false;
      lastTop = log.scrollTop;
    }, { passive: true });
    showWorking();
    syncOpenBtn();
    progress();
  }

  // Stay at the newest line unless they scroll up to read; reaching the end again re-attaches.
  let stuck = true, lastTop = 0;
  const near = () => !log || stuck;
  const toEnd = (smooth = true) => log && stuck && requestAnimationFrame(() => log.scrollTo({ top: log.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }));
  function add(el) { log.insertBefore(el, live); toEnd(); }
  function bubble(text) { const b = document.createElement('div'); b.className = 'ob-msg ob-mine'; b.textContent = text; add(b); }
  function note(text, level = '') { if (!log) return; const p = document.createElement('p'); p.className = `ob-sys ${level}`; p.textContent = text; add(p); }
  const strip = text => String(text).replace(DIRECTIVE, '').replace(/<!--\s*stage:[^>]*$/, '').trim();

  let iconPoll = null;
  function showWorking() {
    if (!working) return;
    working.hidden = !st.busy;
    working.querySelector('.ob-doing').textContent = st.doing || 'Thinking';
    if (st.busy && ['identity', 'done'].includes(st.scene)) {
      if (!iconPoll) iconPoll = setInterval(refreshIdentity, 2000);
    } else if (iconPoll) { clearInterval(iconPoll); iconPoll = null; }
    if (st.busy && near()) toEnd();
  }

  function submit() {
    const text = say.value.trim();
    if (!text || !st.thread) return;
    const ref = rid();
    st.mine.add(ref);
    if (!send({ op: 'prompt', thread: st.thread, blocks: [{ type: 'text', text }], from: 'page', ref })) return note('Offline. Try again in a moment.', 'warn');
    for (const id of [...asks.keys()]) settleAsk(id, null);   // words answer whatever was open
    if (st.scene === 'memory' && !st.unified && /\b(yes|copy|import|sure|do it|go ahead)\b/i.test(text)) {
      st.importing = true; stage.updateData({ importing: true });
    }
    stuck = true;
    bubble(text);
    say.value = ''; say.oninput();
    st.busy = true; st.doing = ''; st.turnMsg = false; st.pendingAsks = []; showWorking();
  }

  // ---------- events from the thread ----------
  const asks = new Map();
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function isDupAgent(body) {
    const a = norm(body);
    if (!a) return true;
    const refs = [];
    const openQ = [...asks.values()].at(-1)?.querySelector('.ob-agent')?.textContent;
    if (openQ) refs.push(openQ);
    const kids = [...log.children].filter(el => el !== live && el !== asksEl && el !== working);
    for (let i = kids.length - 1; i >= 0; i--) {
      const el = kids[i];
      if (el.classList.contains('ob-mine')) break;
      if (el.classList.contains('ob-agent')) { refs.push(el.textContent || ''); break; }
      if (el.classList.contains('ob-ask')) {
        const q = el.querySelector('.ob-agent');
        if (q) { refs.push(q.textContent || ''); break; }
      }
    }
    for (const r of refs) {
      const b = norm(r);
      if (!b) continue;
      if (a === b) return true;
      if ((b.includes(a) || a.includes(b)) && Math.min(a.length, b.length) / Math.max(a.length, b.length) > 0.72) return true;
      const wa = new Set(a.split(' ').filter(w => w.length > 2));
      const wb = new Set(b.split(' ').filter(w => w.length > 2));
      if (wa.size >= 5 && wb.size >= 5) {
        let hit = 0;
        for (const w of wa) if (wb.has(w)) hit++;
        if (hit / Math.max(wa.size, wb.size) >= 0.8) return true;
      }
    }
    return false;
  }
  function flushPendingAsks() {
    if (!st.pendingAsks.length) return;
    const items = st.pendingAsks.splice(0);
    for (const it of items) ask(it.id, it.q, it.permission);
  }
  function onEvent(e) {
    if (e.seq) { if (e.seq <= st.last) return; st.last = e.seq; }
    if (e.parent) return;
    if (e.type === 'prompt') {
      st.busy = true; st.doing = ''; st.turnMsg = false; st.pendingAsks = [];
      if (e.ref === st.kickRef || st.mine.has(e.ref) || e.from === 'answer' || e.from === 'welcome') return showWorking();
      const text = (e.blocks || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (text && e.from !== 'agent') bubble(text);
      return showWorking();
    }
    if (e.type === 'tool.ended') {
      st.doing = '';
      if (['identity', 'done'].includes(st.scene)) refreshIdentity();
      return showWorking();
    }
    if (e.type === 'message' && e.text) {
      st.live = ''; live.hidden = true; live.innerHTML = '';
      st.doing = ''; showWorking();
      directives(e.text);
      const body = strip(e.text);
      if (body && !isDupAgent(body)) { st.hadReply = true; st.turnMsg = true; const d = document.createElement('div'); d.className = 'ob-msg ob-agent md'; d.innerHTML = renderMarkdown(body); add(d); }
      flushPendingAsks();
      return;
    }
    if (e.type === 'question.asked' || e.type === 'permission.asked') {
      const q = e.type === 'permission.asked' ? { question: e.title, options: (e.options || []).map(label => ({ label })) } : e.questions?.[0] ?? { question: '', options: [] };
      if (e.type === 'question.asked' && st.busy && !st.turnMsg) { st.pendingAsks.push({ id: e.id, q, permission: false }); return; }
      return ask(e.id, q, e.type === 'permission.asked');
    }
    if (e.type === 'answered') { st.pendingAsks = st.pendingAsks.filter(x => x.id !== e.id); settleAsk(e.id, e.answer); return; }
    if (e.type === 'tool.started') {
      st.doing = String(e.title || e.name || 'Working').replace(/\s+/g, ' ').slice(0, 60);
      if (/import\.mjs/.test(st.doing) && st.scene === 'memory') { st.importing = true; stage.updateData({ importing: true }); }
      return showWorking();
    }
    if (e.type === 'turn.ended') {
      st.busy = false; st.doing = '';
      if (st.importing) { st.importing = false; stage.updateData({ importing: false }); }
      if (['identity', 'done'].includes(st.scene)) refreshIdentity();
      if (st.live) {
        const body = strip(st.live);
        if (body && !isDupAgent(body)) { st.hadReply = true; st.turnMsg = true; const d = document.createElement('div'); d.className = 'ob-msg ob-agent md'; d.innerHTML = renderMarkdown(body); add(d); }
        st.live = ''; live.hidden = true;
      }
      flushPendingAsks();
      if (e.reason === 'error') { note(e.error || 'The agent stopped with an error.', 'warn'); offerSwitch(); }
      return showWorking();
    }
    if (e.type === 'notice' && e.level === 'error') { note(e.text, 'warn'); offerSwitch(); return; }
    if (e.type === 'usage' && e.limit) { note('Usage limit reached for this agent.', 'warn'); offerSwitch(); return; }
  }
  let liveFrame = 0;
  function onDelta(text) {
    if (!text || !live) return;
    st.live += text;
    if (!liveFrame) liveFrame = requestAnimationFrame(() => {
      liveFrame = 0;
      directives(st.live);
      const body = strip(st.live);
      live.hidden = !body;
      const stick = near();
      live.innerHTML = renderMarkdown(body);
      if (stick) toEnd(false);
    });
  }

  // ---------- choices the agent offers, as frosted pills ----------
  function previewOf(label) {
    const l = label.toLowerCase();
    const inIdentity = ['identity', 'done'].includes(st.scene);
    const inFolders = ['scan', 'workbench', 'organize', 'custom'].includes(st.scene);
    const theme = inIdentity ? THEMES.find(t => new RegExp(`\\b(${t.id}|${t.label.toLowerCase()}${t.id === 'stock' ? '|gray|stock' : ''})\\b`).test(l)) : null;
    const scene = inFolders
      ? (/organi[sz]|tidy/.test(l) ? 'organize' : /own folder|current folder|keep my current|custom folder|elsewhere/.test(l) ? 'custom' : /workbench/.test(l) ? 'workbench' : null)
      : null;
    return { theme, scene };
  }
  function ask(id, q, permission) {
    if (asks.has(id)) return;
    const box = document.createElement('div');
    box.className = 'ob-ask';
    const shown = [...log.querySelectorAll('.ob-msg.ob-agent')].at(-1)?.textContent ?? '';
    if (q.question && !shown.includes(q.question.slice(0, 40))) {
      const p = document.createElement('div'); p.className = 'ob-msg ob-agent md'; p.innerHTML = renderMarkdown(q.question); box.append(p);
    }
    const pills = document.createElement('div');
    pills.className = 'ob-pills';
    for (const o of q.options || []) {
      const label = String(o.label ?? o);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ob-pill'; b.textContent = permission ? label[0].toUpperCase() + label.slice(1) : label;
      b.dataset.answer = label;
      if (o.description) b.title = o.description;
      const pv = previewOf(label);
      b.onmouseenter = b.onfocus = () => {
        if (box.classList.contains('settled')) return;
        if (pv.scene) { stage.setScene(pv.scene, sceneData(pv.scene)); stage.setPane({ place: placeOf(st.scene), w: 404 }); }
        if (pv.theme) stage.setTheme(pv.theme);
      };
      b.onmouseleave = b.onblur = () => {
        if (box.classList.contains('settled')) return;
        if (pv.scene) showScene(st.scene, false);
        if (pv.theme) stage.setTheme(THEMES.find(t => t.id === st.theme));
      };
      b.onclick = () => {
        if (!send({ op: 'respond', thread: st.thread, id, answer: label })) return note('Offline. Try again in a moment.', 'warn');
        if (pv.theme) { st.theme = pv.theme.id; stage.setTheme(pv.theme); }
        if (pv.scene) { st.mode = pv.scene; showScene(pv.scene); }
        if (st.scene === 'memory' && !st.unified && /\b(yes|copy|import)\b/i.test(label)) {
          st.importing = true; stage.updateData({ importing: true });
        }
        settleAsk(id, label);
        stuck = true;
        bubble(b.textContent);
        st.busy = true; st.doing = ''; st.turnMsg = false; st.pendingAsks = []; showWorking();
      };
      pills.append(b);
    }
    box.append(pills);
    asks.set(id, box);
    const stick = near();
    asksEl.append(box);
    if (stick) toEnd();
  }
  function settleAsk(id, answer) {
    const box = asks.get(id);
    if (!box) return;
    asks.delete(id);
    box.classList.add('settled');
    for (const b of box.querySelectorAll('.ob-pill')) { b.disabled = true; b.classList.toggle('chosen', b.dataset.answer === answer); }
    // the settled question moves up into the conversation, in order
    log.insertBefore(box, live);
  }

  // ---------- the agent moves the picture ----------
  function directives(text) {
    // only the last directive in a reply counts, and only once
    const spec = [...String(text).matchAll(DIRECTIVE)].map(m => m[1].trim()).at(-1);
    if (!spec || spec === st.applied) return;
    st.applied = spec;
    apply(spec);
  }
  function apply(spec) {
    const kv = {};
    const rest = spec.replace(/(\w+)=("([^"]*)"|'([^']*)'|\S+)/g, (_, k, v, a, b) => { kv[k] = a ?? b ?? v; return ''; }).split(/\s+/).filter(Boolean);
    const scene = rest[0] || st.scene;
    if (kv.dir) st.customDir = kv.dir;
    if (kv.to) st.toDir = kv.to;
    if (kv.archive) st.archiveDir = kv.archive;
    if (kv.items) st.customItems = kv.items.split(',').map(s => s.trim()).filter(Boolean).slice(0, 8);
    if (kv.repos) st.customRepos = kv.repos.split(',').map(s => s.trim()).filter(Boolean).slice(0, 3);
    if (kv.name) { st.name = kv.name; stage.updateData({ name: kv.name }); syncOpenBtn(); }
    if (kv.theme && THEMES.some(t => t.id === kv.theme)) { st.theme = kv.theme; stage.setTheme(THEMES.find(t => t.id === kv.theme)); }
    if (['workbench', 'organize', 'custom'].includes(scene)) st.mode = scene;
    if (scene === 'memory' && rest.includes('unified') && !st.unified) {
      st.unified = true; st.importing = false;
      fetchState().then(() => stage.updateData({ byHarness: st.memory.byHarness, total: st.memory.totalExisting, unified: true }));
    }
    if (scene === 'done') st.done = true;
    if (['identity', 'done'].includes(scene)) refreshIdentity();
    if (['agents', 'memory', 'scan', 'workbench', 'organize', 'custom', 'identity', 'done'].includes(scene)) showScene(scene);
  }
  const repoNames = () => st.customRepos?.length
    ? st.customRepos
    : (st.scan.clusters || []).flatMap(c => (c.sample || []).filter(s => s.kind === 'repo').map(s => s.name)).slice(0, 3);
  const itemNames = () => st.customItems?.length
    ? st.customItems
    : (st.scan.clusters || []).flatMap(c => (c.sample || []).filter(s => s.kind !== 'repo').map(s => s.name)).slice(0, 8);
  function sceneData(scene) {
    if (scene === 'agents') return { harnesses: harnessData() };
    if (scene === 'memory') return { byHarness: st.memory.byHarness, unified: st.unified, importing: st.importing, total: st.memory.totalExisting };
    if (scene === 'scan') return { clusters: st.scan.clusters };
    if (['workbench', 'organize', 'custom'].includes(scene)) {
      return { customDir: st.customDir || '~/projects', toDir: st.toDir || 'workbench/', archiveDir: st.archiveDir || 'archive/', itemNames: itemNames(), repoNames: repoNames() };
    }
    return { name: st.name.trim() || 'blank', iconImg: st.iconImg };
  }
  function showScene(scene, commit = true) {
    if (commit) st.scene = scene;
    stage.setScene(scene, sceneData(scene));
    stage.setPane({ place: placeOf(st.scene), w: 404 });
    if (!commit) return;
    card.className = `ob-card chat ${PLACE[placeOf(scene)]}`;
    syncOpenBtn();
    progress();
  }

  // ---------- voice: the same /transcribe the app uses ----------
  let rec = null;
  async function voice(btn) {
    if (rec) { rec.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }); } catch { return note('The microphone is not available.', 'warn'); }
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      btn.classList.remove('rec'); rec = null;
      st.doing = 'Hearing you'; st.busy = true; showWorking();
      const blob = new Blob(chunks, { type: chunks[0]?.type || 'audio/webm' });
      const r = await fetch('/transcribe', { method: 'POST', body: blob, headers: auth() }).catch(() => null);
      const words = r?.ok ? (await r.json()).text?.trim() : '';
      st.busy = false; st.doing = ''; showWorking();
      if (!words) return note('No words were heard.', 'warn');
      say.value = words; submit();
    };
    rec.start();
    btn.classList.add('rec');
  }
  addEventListener('keydown', e => { if (e.key === 'Escape' && rec) { rec.onstop = () => { rec.stream?.getTracks().forEach(t => t.stop()); }; rec.stop(); } });

  // ---------- leaving ----------
  async function finish() {
    const open = inner.querySelector('#open-btn');
    if (open) { open.disabled = true; open.innerHTML = '<span class="spin"></span>Opening'; }
    if (st.thread) send({ op: 'set', thread: st.thread, archived: true });
    const chose = st.done || st.mode || st.theme !== 'stock' || st.name;
    if (chose) {
      const res = await fetch('/onboarding/apply', {
        method: 'POST', headers: { ...auth(), 'content-type': 'application/json' },
        body: JSON.stringify({ mode: st.mode || 'workbench', autoTidy: true, customDir: st.customDir, otherTools: false, name: st.name, theme: st.theme, thread: st.thread }),
      }).then(r => r.json()).catch(() => null);
      if (res?.starterPrompt) {
        sessionStorage.setItem('blank.starterPrompt', res.starterPrompt);
        if (st.chosen) sessionStorage.setItem('blank.starterHarness', st.chosen);
      }
    } else await fetch('/onboarding/skip', { method: 'POST', headers: auth() }).catch(() => {});
    location.href = '/';
  }

  // Open on nothing but the lit ground for a breath, then let the agents wake.
  stage.setScene('blank', {});
  const opened = performance.now();
  await fetchState();
  await new Promise(r => setTimeout(r, Math.max(0, 900 - (performance.now() - opened))));
  card.className = 'ob-card at-agents';
  pickView();
  requestAnimationFrame(() => inner.classList.remove('out'));
}
