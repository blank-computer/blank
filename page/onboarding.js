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
  { id: 'stock', label: 'Light', top: '#CECCCD', bottom: '#E6E5E5', ground: '#E6E5E5', ink: '#121212', accent: '#6480FA', accentDeep: '#4A66EC', mark: '#1929A2', dot: '#E6E5E5' },
  { id: 'paper', label: 'Paper', top: '#C9BFAE', bottom: '#E9E3D6', ground: '#E9E4D8', ink: '#1B1917', accent: '#6B86F5', accentDeep: '#4F6BE0', mark: '#233D9E', dot: '#E9E4D8' },
  { id: 'slate', label: 'Slate', top: '#959EAB', bottom: '#C4CAD3', ground: '#C6CCD4', ink: '#11161D', accent: '#6F96FF', accentDeep: '#4E78EB', mark: '#1942AD', dot: '#C6CCD4' },
  { id: 'sage',  label: 'Sage',  top: '#949F93', bottom: '#C6CFC5', ground: '#C9D1C8', ink: '#161B16', accent: '#5DA683', accentDeep: '#438A68', mark: '#1A5238', dot: '#C9D1C8' },
];

const HARN = [
  { id: 'claude', color: '#D97757' },
  { id: 'codex', color: '#121212' },
  { id: 'antigravity', color: '#1C2FB0' },
  { id: 'pi', color: '#C88D3E' },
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
  const fade = { mem: 0, mcp: 0, phone: 0, live: 0, tour: 0, scan: 0, fil: 0 };   // whole layers dissolve rather than cut
  addEventListener('pointermove', e => { mouse.x = e.clientX / W - 0.5; mouse.y = e.clientY / H - 0.5; });

  const PATHS = Object.fromEntries(HARN.map(h => [
    h.id,
    Array.from(mark(h.id).querySelectorAll('path'), el => [el.getAttribute('fill'), new Path2D(el.getAttribute('d'))]),
  ]));
  const tokens = HARN.map(h => ({ ...h, b: body(innerWidth / 2, innerHeight * 0.42, { s: 0.55 }), glow: 0, ink: 1 }));

  // ---------- the pane: where it is going (layout) and where it is now (filaments) ----------
  const PANE = { agents: 392, blank: 392, memory: 372, mcp: 372, phone: 372, live: 372, tour: 372, scan: 372, workbench: 384, organize: 384, custom: 384, identity: 420, ready: 420, done: 420 };
  // Where the pane sits follows the scene, unless the page says otherwise (setPane), e.g. while
  // a hovered choice previews another scene and the pane stays put.
  const PLACE_OF = s => (s === 'memory' || s === 'mcp' || s === 'phone' || s === 'live' || s === 'tour') ? 'right' : s === 'scan' ? 'low-left' : ['workbench', 'organize', 'custom'].includes(s) ? 'left'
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
  // A glass disc: domed, lit from the upper left, resting on a soft ambient shadow (no colored haze).
  function glassDisc(x, y, r, { a = 1, glow = 0 } = {}) {
    if (a <= 0.002 || r <= 0.5) return;
    ctx.save();
    ctx.globalAlpha *= a;
    softShadow(x - r, y - r, r * 2, r * 2, r, 24 + glow * 8, r * 0.4, 0.2 + glow * 0.06);
    softShadow(x - r, y - r, r * 2, r * 2, r, 4, 2, 0.1);
    const b = ctx.createRadialGradient(x - r * 0.38, y - r * 0.5, r * 0.05, x, y, r * 1.08);
    b.addColorStop(0, 'rgba(255,255,255,0.92)');
    b.addColorStop(0.55, 'rgba(248,245,244,0.68)');
    b.addColorStop(1, 'rgba(226,221,220,0.6)');
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = b; ctx.fill();
    const sh = ctx.createRadialGradient(x, y + r * 1.05, r * 0.2, x, y + r * 0.6, r * 1.1);
    sh.addColorStop(0, 'rgba(30,26,27,0.08)'); sh.addColorStop(1, 'rgba(30,26,27,0)');
    ctx.fillStyle = sh; ctx.fill();
    const e = ctx.createLinearGradient(0, y - r, 0, y + r);
    e.addColorStop(0, 'rgba(255,255,255,0.98)'); e.addColorStop(0.6, 'rgba(255,255,255,0.38)'); e.addColorStop(1, 'rgba(255,255,255,0.14)');
    ctx.beginPath(); ctx.arc(x, y, r - 0.6, 0, Math.PI * 2); ctx.strokeStyle = e; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, r + 0.4, 0, Math.PI * 2); ctx.strokeStyle = glow > 0.2 ? INK(0.14 * glow) : 'rgba(30,26,27,0.07)'; ctx.lineWidth = glow > 0.2 ? 1.1 : 0.8; ctx.stroke();
    const sp = ctx.createRadialGradient(x - r * 0.3, y - r * 0.55, 0, x - r * 0.3, y - r * 0.55, r * 0.5);
    sp.addColorStop(0, 'rgba(255,255,255,0.65)'); sp.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sp; ctx.beginPath(); ctx.ellipse(x - r * 0.3, y - r * 0.55, r * 0.5, r * 0.28, -0.35, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // The real vector mark, pressed into the glass: a faint light edge under it, then the ink.
  function drawMark(id, x, y, size, color, a = 1) {
    const parts = PATHS[id];
    if (!parts?.length || a <= 0.01) return;
    ctx.save();
    ctx.globalAlpha *= a;
    ctx.translate(x - size / 2, y - size / 2);
    ctx.scale(size / 24, size / 24);
    ctx.save(); ctx.translate(0, 0.6); ctx.fillStyle = 'rgba(255,255,255,0.7)'; for (const [, p] of parts) ctx.fill(p); ctx.restore();
    for (const [fill, p] of parts) {
      ctx.fillStyle = !fill || fill === 'currentColor' ? color : fill;
      ctx.fill(p);
    }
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
    const p = paneRect(), mid = (tokens.length - 1) / 2;
    const gap = Math.min(186, Math.max(76, (W - 140) / Math.max(1, tokens.length - 1)));
    const y = clamp(p.top - 140, 118, H);
    tokens.forEach((tk, i) => {
      const b = tk.b, h = harnessState(tk.id), u = i - mid;
      if (scene === 'blank' || sdt < 0.25 + i * 0.14) { b.to(W / 2, H * 0.42); b.ts = 0.55; b.ta = 0; return; }
      const arch = mid > 0 ? 22 * (1 - (u / mid) ** 2) : 0;
      b.to(W / 2 + u * gap, y - arch);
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
      const b = tk.b;
      const x0 = b.x + mouse.sx * 10, y0 = b.y + r * b.s + mouse.sy * 6 + 6;
      const x1 = lerp(p.left + p.width / 2, b.x, 0.42), y1 = p.top + 1;
      const c1y = y0 + (y1 - y0) * 0.55, c2y = y1 - (y1 - y0) * 0.5;
      const a = tk.glow * b.a * fade.fil;
      ctx.save();
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.bezierCurveTo(x0, c1y, x1, c2y, x1, y1);
      ctx.strokeStyle = INK(0.18 * a); ctx.lineWidth = 1.15; ctx.stroke();
      // One crisp minimal bead gliding down the hairline (no fuzzy halo).
      const u = (t * 0.36 + i * 0.31) % 1, v = 1 - u;
      const bx = v * v * v * x0 + 3 * v * v * u * x0 + 3 * v * u * u * x1 + u * u * u * x1;
      const by = v * v * v * y0 + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * y1;
      ctx.fillStyle = INK(0.45 * Math.sin(u * Math.PI) * a);
      ctx.beginPath(); ctx.arc(bx, by, 2.2, 0, Math.PI * 2); ctx.fill();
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
    for (let i = 0; i < 9; i++) ledger.rows.push({ c: hex(HARN[i % HARN.length].color), w: 0.32 + rnd() * 0.52, born: -99 });
  }
  const SILO_LABELS = ['~/.claude/', '~/.codex/', '~/.gemini/', '~/.pi/'];
  const SILO_ROWS = [
    [0.72, 0.48, 0.64, 0.38],
    [0.54, 0.78, 0.42, 0.62],
    [0.66, 0.40, 0.74, 0.50],
    [0.58, 0.70, 0.46, 0.64],
  ];
  function ledgerRect() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2;
    const w = Math.min(440, Math.max(320, (A.x1 - A.x0) * 0.68)), h = 184;
    const y = A.y0 + (A.y1 - A.y0) * 0.72 - h / 2;
    return { x: cx - w / 2, y, w, h, cx };
  }
  function layoutMemory() {
    const A = freeArea(), L = ledgerRect(), mid = (tokens.length - 1) / 2;
    const gap = Math.min(144, (A.x1 - A.x0) * 0.21);
    const y = A.y0 + (A.y1 - A.y0) * 0.14;
    const going = data.importing ? 1 : 0;
    tokens.forEach((tk, i) => {
      const b = tk.b, h = harnessState(tk.id), u = i - mid;
      b.to(L.cx + u * gap, y - (mid > 0 ? 6 * (1 - (u / mid) ** 2) : 0)); b.ts = 1.02;
      b.ta = h.installed === false ? 0.45 : 1;
      tk.glow += ((data.unified ? 0.45 : going * 0.75) - tk.glow) * 0.05;
      tk.ink += (1 - tk.ink) * 0.08;
    });
    const target = data.importing ? 1 : data.unified ? 0.55 : 0;
    ledger.energy += (target - ledger.energy) * (target > ledger.energy ? 0.05 : 0.03);
    if (data.unified && !ledger.was) ledger.pulseAt = performance.now() / 1000;
    ledger.was = Boolean(data.unified);
    focus.tx = L.cx; focus.ty = (y + L.y) / 2 + 24; focus.ta = 1;
  }
  function threadPoint(i, u, t, x0, y0, x1, y1) {
    const v = 1 - u, dy = y1 - y0, c1y = y0 + dy * 0.48, c2y = y1 - dy * 0.48;
    const x = v * v * v * x0 + 3 * v * v * u * x0 + 3 * v * u * u * x1 + u * u * u * x1;
    const y = v * v * v * y0 + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * y1;
    return [x, y];
  }
  function drawMemory(t, dt) {
    const L = ledgerRect(), r = tokenR();
    const counts = data.byHarness || {};
    const e = ledger.energy;
    const now = performance.now() / 1000;
    const M = fade.mem;
    const px = mouse.sx * 8, py = mouse.sy * 5;
    // siloA: 1 when isolated before import, 0.72 while pulling out, 0 once unified
    const targetSilo = data.unified ? 0 : data.importing ? 0.72 : 1;
    ledger.silo = (ledger.silo ?? 1) + (targetSilo - (ledger.silo ?? 1)) * (1 - Math.exp(-dt * 4));
    const siloA = ledger.silo;
    // ledgerA: quiet faint outline when still siloed, full luminous glass once pulling out / unified
    const targetLed = (data.unified || data.importing) ? 1 : 0.24;
    ledger.ledA = (ledger.ledA ?? 0.24) + (targetLed - (ledger.ledA ?? 0.24)) * (1 - Math.exp(-dt * 4));
    const ledA = ledger.ledA;
    const sw = Math.min(132, (L.w + 70) / 3 - 14), sh = 82;

    ctx.save();
    ctx.globalAlpha = M;

    // 1. Isolated per-harness silos (visible before unification, draining during import, gone once unified)
    tokens.forEach((tk, i) => {
      const b = tk.b;
      if (b.a < 0.05) return;
      const tint = hex(tk.color === '#121212' ? '#121212' : tk.color);
      const tx = b.x + mouse.sx * 10, discBot = b.y + r * b.s + 10;
      const sy = discBot + 14;

      if (siloA > 0.02) {
        ctx.save();
        ctx.globalAlpha = b.a * siloA * M;
        glassRect(tx - sw / 2, sy, sw, sh, 12, { a: 1, lift: 0.18, body: 0.56 });
        text(SILO_LABELS[i] || '', tx - sw / 2 + 11, sy + 16, `500 10.5px ${MONO}`, INK(0.55), 'left');
        ctx.fillStyle = INK(0.07); ctx.fillRect(tx - sw / 2 + 10, sy + 26, sw - 20, 1);
        const rows = SILO_ROWS[i] || SILO_ROWS[0];
        rows.forEach((rw, ri) => {
          const ry = sy + 36 + ri * 11;
          const drain = data.importing ? (0.4 + 0.6 * Math.abs(Math.sin(t * 2.2 + i + ri))) : 1;
          ctx.fillStyle = rgba(tint, 0.72 * drain);
          rr(tx - sw / 2 + 11, ry - 2.5, 4.5, 4.5, 1.5); ctx.fill();
          ctx.fillStyle = INK(0.14 * drain);
          rr(tx - sw / 2 + 21, ry - 2, (sw - 34) * rw, 4, 2); ctx.fill();
        });
        ctx.restore();
        // Subtle dashed barrier between silos when isolated
        if (i < 2 && !data.importing && !data.unified) {
          const nextB = tokens[i + 1].b;
          const mx = (tx + nextB.x + mouse.sx * 10) / 2;
          ctx.save();
          ctx.globalAlpha = siloA * M * 0.45;
          ctx.setLineDash([3, 4]);
          ctx.beginPath(); ctx.moveTo(mx, sy + 8); ctx.lineTo(mx, sy + sh - 8);
          ctx.strokeStyle = INK(0.32); ctx.lineWidth = 1; ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // 2. Pulling out / unified hairlines into ~/.blank/record/
      if (data.importing || data.unified || e > 0.05) {
        const y0 = data.unified ? discBot : lerp(discBot, sy + sh + 4, siloA);
        const x1 = L.cx + (i - (tokens.length - 1) / 2) * L.w * 0.19, y1 = L.y - 4;
        const lineA = clamp(e * 1.4) * b.a * M;
        ctx.save();
        ctx.globalAlpha = lineA;
        const dy = y1 - y0;
        ctx.beginPath();
        ctx.moveTo(tx, y0);
        ctx.bezierCurveTo(tx, y0 + dy * 0.48, x1, y1 - dy * 0.48, x1, y1);
        ctx.strokeStyle = data.unified ? rgba(pal.mark, 0.24) : INK(0.18 + 0.12 * e);
        ctx.lineWidth = 1.15; ctx.stroke();
        ctx.fillStyle = INK(0.24);
        ctx.beginPath(); ctx.arc(tx, y0, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x1, y1, 1.8, 0, Math.PI * 2); ctx.fill();
        // Crisp sliding signal ticks (flowing down during import, bidirectional read/write once unified)
        const shown = data.importing ? 4 : 2;
        ledger.motes[i].forEach((u0, k) => {
          let u = u0 + dt * (data.importing ? 0.56 : 0.24);
          if (u >= 1) { u -= 1; if (k < shown && (data.importing || data.unified) && scene === 'memory') writeRow(tk.color, now); }
          ledger.motes[i][k] = u;
          if (k >= shown) return;
          const dir = (data.unified && k % 2 === 1) ? 1 - u : u;
          const uA = Math.max(0, dir - 0.055), uB = Math.min(1, dir + 0.015);
          const [ax, ay] = threadPoint(i, uA, t, tx, y0, x1, y1);
          const [bx, by] = threadPoint(i, uB, t, tx, y0, x1, y1);
          const fa = Math.pow(Math.sin(u * Math.PI), 0.55) * (data.importing ? 0.9 : 0.65);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
          ctx.strokeStyle = rgba(tint, fa); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.stroke();
        });
        ctx.restore();
      }

      // Session count above each harness disc
      const c = counts[tk.id];
      const n = c ? (c.newCount ?? 0) + (c.existing ?? 0) : 0;
      if (n) {
        const ty = b.y - r * b.s - 20;
        ctx.font = `600 15px "Inter Tight", Inter, sans-serif`; const w1 = ctx.measureText(String(n)).width;
        ctx.font = `400 12px Inter, sans-serif`; const w2 = ctx.measureText(' sessions').width;
        const sx = tx - (w1 + w2) / 2;
        text(String(n), sx, ty, `600 15px "Inter Tight", Inter, sans-serif`, INK(0.9), 'left', b.a);
        text(' sessions', sx + w1, ty + 0.5, `400 12px Inter, sans-serif`, INK(0.55), 'left', b.a);
      }
    });

    // Subtle caption when isolated
    if (siloA > 0.35 && !data.importing && !data.unified) {
      text('Isolated per harness', L.cx, L.y - 16, `500 11.5px ${MONO}`, INK(0.45 * siloA), 'center');
    }

    // 3. The unified ~/.blank/record/ ledger below
    const pa = now - ledger.pulseAt;
    const warm = data.unified ? 0.4 + 0.6 * Math.max(0, 1 - pa / 2.4) : 0;
    ctx.save();
    ctx.globalAlpha = ledA * M;
    glassRect(L.x + px * 0.4, L.y + py * 0.4, L.w, L.h, 18, { a: 1, body: 0.56, lift: data.unified ? 0.35 : 0.15 });
    const lpx = L.x + px * 0.4 + 9, lpy = L.y + py * 0.4 + 9, lpw = L.w - 18, lph = L.h - 18;
    ctx.save();
    rr(lpx, lpy, lpw, lph, 11);
    const pg = ctx.createLinearGradient(0, lpy, 0, lpy + lph);
    pg.addColorStop(0, `rgba(253,251,247,${0.84 + warm * 0.08})`); pg.addColorStop(1, `rgba(247,243,237,${0.76 + warm * 0.08})`);
    ctx.fillStyle = pg; ctx.fill();
    if (warm > 0.01) { ctx.strokeStyle = rgba(pal.mark, 0.28 * warm); ctx.lineWidth = 1.2; ctx.stroke(); }
    ctx.clip();
    text('~/.blank/record/', lpx + 16, lpy + 21, `500 12px ${MONO}`, INK(0.76), 'left');
    const total = data.total || 0;
    const rightTxt = data.unified ? (total ? `${total} shared` : 'shared') : data.importing ? 'unifying…' : 'waiting';
    text(rightTxt, lpx + lpw - 16, lpy + 21, `500 11.5px ${MONO}`, data.unified ? rgba(pal.mark, 0.85) : INK(0.45), 'right');
    ctx.fillStyle = INK(0.07); ctx.fillRect(lpx + 16, lpy + 38, lpw - 32, 1);
    if (data.importing || data.unified) {
      ledger.vs += (90 * (0 - ledger.scroll) - 2 * Math.sqrt(90) * 0.9 * ledger.vs) * dt;
      ledger.scroll += ledger.vs * dt;
      const rowH = 17, top = lpy + 46, bottom = lpy + lph - 14;
      ctx.beginPath(); ctx.rect(lpx, top - 4, lpw, bottom - top + 12); ctx.clip();
      const rows = ledger.rows;
      for (let k = rows.length - 1, y = bottom + ledger.scroll; k >= 0 && y > top - rowH; k--, y -= rowH) {
        const row = rows[k];
        const grow = ease((now - row.born) / 0.5);
        const fadeTop = clamp((y - top + 6) / 20);
        ctx.globalAlpha = fadeTop * ledA * M;
        ctx.fillStyle = rgba(row.c, 0.85); rr(lpx + 16, y - 3, 6, 6, 2); ctx.fill();
        ctx.fillStyle = INK(0.13); rr(lpx + 30, y - 2.5, (lpw - 62) * row.w * grow, 5, 2.5); ctx.fill();
        if (row.w > 0.55) { ctx.fillStyle = INK(0.07); rr(lpx + 30 + (lpw - 62) * row.w * grow + 6, y - 2.5, 26 * grow, 5, 2.5); ctx.fill(); }
      }
    }
    ctx.restore();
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
  // Scene 2b: one MCP layer. Before: each harness wired separately (with duplicates).
  // After (unified): one frosted ~/.blank/mcp.json hub in the middle shared by all harnesses.
  // =========================================================================
  const mcpState = { nodes: [], key: '', hub: body(0, 0, { k: 85, z: 0.78 }), blend: 0, ticks: [0.1, 0.45, 0.78, 0.25, 0.62] };
  const mcpSourceIdx = src => /claude/i.test(src) ? 0 : /codex/i.test(src) ? 1 : /anti|gemini/i.test(src) ? 2 : 0;
  function mcpGeometry() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2;
    const topY = A.y0 + (A.y1 - A.y0) * 0.16;
    const hubY = A.y0 + (A.y1 - A.y0) * 0.50;
    const botY = A.y0 + (A.y1 - A.y0) * 0.80;
    const hubW = clamp((A.x1 - A.x0) * 0.46, 220, 300), hubH = 54;
    return { A, cx, topY, hubY, botY, hubW, hubH };
  }
  function ensureMcpNodes(G) {
    const disc = Array.isArray(data.discovered) ? data.discovered : [];
    const ex = Array.isArray(data.existing) ? data.existing : [];
    const custom = Array.isArray(data.mcpNames) ? data.mcpNames : [];
    const byName = new Map();
    for (const d of disc) {
      if (!d?.name) continue;
      const arr = byName.get(d.name) || [];
      const hi = mcpSourceIdx(d.source || '');
      if (!arr.includes(hi)) arr.push(hi);
      byName.set(d.name, arr);
    }
    for (const name of [...ex, ...custom]) if (name && !byName.has(name)) byName.set(name, []);
    if (!byName.size) { byName.set('linear', [0, 1]); byName.set('github', [1]); byName.set('filesystem', [0]); }
    const entries = [...byName.entries()].slice(0, 5);
    const key = entries.map(([n, s]) => `${n}:${s.join('')}`).join('|');
    if (key === mcpState.key) return;
    mcpState.key = key;
    mcpState.nodes = entries.map(([name, sources]) => ({
      name,
      sources: sources.length ? sources : [0, 1, 2],
      dup: sources.length > 1,
      b: body(G.cx, G.botY + 24, { k: 95, z: 0.74 }),
    }));
    place(mcpState.hub, G.cx, G.hubY + 14);
  }
  function layoutMcp(sdt) {
    const G = mcpGeometry(), mid = (tokens.length - 1) / 2, gap = Math.min(126, (G.A.x1 - G.A.x0) * 0.21);
    ensureMcpNodes(G);
    tokens.forEach((tk, i) => {
      const h = harnessState(tk.id), u = i - mid;
      tk.b.to(G.cx + u * gap, G.topY - (mid > 0 ? 6 * (1 - (u / mid) ** 2) : 0));
      tk.b.ts = 1.02; tk.b.ta = h.installed === false ? 0.45 : 1;
      tk.glow += ((data.mcpUnified ? 0.35 : 0.15) - tk.glow) * 0.05;
      tk.ink += (1 - tk.ink) * 0.08;
    });
    const n = mcpState.nodes.length, nw = 122, ng = Math.min(16, Math.max(8, (G.A.x1 - G.A.x0 - n * nw) / Math.max(1, n + 1)));
    const totalW = n * nw + (n - 1) * ng;
    mcpState.nodes.forEach((nd, i) => {
      const on = sdt > 0.12 + i * 0.08;
      nd.b.to(G.cx - totalW / 2 + nw / 2 + i * (nw + ng), G.botY);
      nd.b.ts = on ? 1 : 0.85; nd.b.ta = on ? 1 : 0;
    });
    mcpState.hub.to(G.cx, G.hubY);
    mcpState.hub.ta = data.mcpUnified ? 1 : 0;
    mcpState.hub.ts = data.mcpUnified ? 1 : 0.92;
    focus.tx = G.cx; focus.ty = G.hubY; focus.ta = 1;
  }
  function drawMcp(t, dt) {
    const G = mcpGeometry(), r = tokenR(), M = fade.mcp;
    const targetB = data.mcpUnified ? 1 : 0;
    mcpState.blend += (targetB - mcpState.blend) * (1 - Math.exp(-dt * 4.5));
    const uB = mcpState.blend, tB = 1 - uB;
    const px = mouse.sx * 8, py = mouse.sy * 5;
    const nw = 122, nh = 38;
    mcpState.ticks = mcpState.ticks.map((v, idx) => (v + dt * (0.28 + idx * 0.03)) % 1);

    const drawCurve = (x0, y0, x1, y1, color, alpha, tickPhase, isAccent = false) => {
      if (alpha < 0.01) return;
      const dy = y1 - y0;
      ctx.save();
      ctx.globalAlpha = alpha * M;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(x0, y0 + dy * 0.48, x1, y1 - dy * 0.48, x1, y1);
      ctx.strokeStyle = isAccent ? rgba(color, 0.34) : INK(0.16);
      ctx.lineWidth = isAccent ? 1.35 : 1.1;
      ctx.stroke();
      ctx.fillStyle = INK(0.22);
      ctx.beginPath(); ctx.arc(x0, y0, 1.7, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x1, y1, 1.7, 0, Math.PI * 2); ctx.fill();
      const u = tickPhase, uA = Math.max(0, u - 0.05), uB2 = Math.min(1, u + 0.015);
      const pt = k => {
        const v = 1 - k;
        return [
          v * v * v * x0 + 3 * v * v * k * x0 + 3 * v * k * k * x1 + k * k * k * x1,
          v * v * v * y0 + 3 * v * v * k * (y0 + dy * 0.48) + 3 * v * k * k * (y1 - dy * 0.48) + k * k * k * y1,
        ];
      };
      const [ax, ay] = pt(uA), [bx, by] = pt(uB2);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.strokeStyle = rgba(color, Math.pow(Math.sin(u * Math.PI), 0.55) * 0.78);
      ctx.lineWidth = 2.1; ctx.lineCap = 'round'; ctx.stroke();
      ctx.restore();
    };

    // 1. Before unification: direct tangled per-harness wires to each MCP
    if (tB > 0.01) {
      mcpState.nodes.forEach((nd, ni) => {
        if (nd.b.a < 0.05) return;
        const nx = nd.b.x + px, ny = nd.b.y + py - nh / 2 - 4;
        nd.sources.forEach((hi, si) => {
          const tk = tokens[hi];
          if (!tk || tk.b.a < 0.05) return;
          const x0 = tk.b.x + mouse.sx * 10 + (ni - (mcpState.nodes.length - 1) / 2) * 5;
          const y0 = tk.b.y + r * tk.b.s + 10;
          const tint = hex(tk.color === '#121212' ? '#121212' : tk.color);
          drawCurve(x0, y0, nx + (si - (nd.sources.length - 1) / 2) * 10, ny, tint, tB * nd.b.a, (mcpState.ticks[(ni + si) % 5] + hi * 0.2) % 1, nd.dup);
        });
      });
    }

    // 2. Unified: 3 harnesses -> ~/.blank/mcp.json -> each unique MCP once
    if (uB > 0.01) {
      const hx = mcpState.hub.x + px, hy = mcpState.hub.y + py;
      const hw = G.hubW * mcpState.hub.s, hh = G.hubH * mcpState.hub.s;
      tokens.forEach((tk, i) => {
        if (tk.b.a < 0.05) return;
        const tint = hex(tk.color === '#121212' ? '#121212' : tk.color);
        drawCurve(tk.b.x + mouse.sx * 10, tk.b.y + r * tk.b.s + 10, hx + (i - (tokens.length - 1) / 2) * hw * 0.2, hy - hh / 2 - 4, tint, uB * tk.b.a, mcpState.ticks[i]);
      });
      mcpState.nodes.forEach((nd, ni) => {
        if (nd.b.a < 0.05) return;
        const n = mcpState.nodes.length;
        const sx = hx + (n > 1 ? ((ni / (n - 1)) - 0.5) * hw * 0.62 : 0);
        drawCurve(sx, hy + hh / 2 + 4, nd.b.x + px, nd.b.y + py - nh / 2 - 4, pal.mark, uB * nd.b.a, (mcpState.ticks[ni % 5] + 0.35) % 1);
      });
      // The frosted ~/.blank/mcp.json hub
      ctx.save();
      ctx.globalAlpha = uB * M;
      glassRect(hx - hw / 2, hy - hh / 2, hw, hh, 15, { a: 1, lift: 0.45, body: 0.64 });
      text('~/.blank/mcp.json', hx - 6, hy + 0.5, `500 13px ${MONO}`, INK(0.86), 'center');
      ctx.fillStyle = rgba(pal.mark, 0.85);
      ctx.beginPath(); ctx.arc(hx + hw / 2 - 20, hy, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // 3. Bottom MCP server pills
    mcpState.nodes.forEach(nd => {
      if (nd.b.a < 0.01) return;
      const x = nd.b.x + px, y = nd.b.y + py;
      const w = nw * nd.b.s, h = nh * nd.b.s;
      ctx.save();
      ctx.globalAlpha = nd.b.a * M;
      glassRect(x - w / 2, y - h / 2, w, h, 10, { a: 1, lift: 0.25, body: 0.6 });
      const label = fitText(nd.name, `500 12px ${MONO}`, w - 22);
      text(label, x, y + 0.5, `500 12px ${MONO}`, INK(0.84), 'center');
      if (nd.dup && tB > 0.08) {
        text(`${nd.sources.length}×`, x, y + h / 2 + 15, `500 11px ${MONO}`, INK(0.48 * tB), 'center');
      }
      ctx.restore();
    });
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
  // Scene 4: one unmoving folder for creations. Paths never move, so every link
  // in ground truth stays valid forever and each folder links back via .blank-threads.
  //   workbench: calm rows settling into one ~/workbench/ tray
  //   organize:  loose tiles lift and snap into ~/workbench/; git repos glow protected
  //   custom:    one tray named by the person; nothing moves on its own
  // =========================================================================
  const TW = 140, TH = 42, TG = 12;
  const FALLBACK_WORK = ['notes', 'drafts', 'scripts', 'ideas', 'exports', 'sketches'];
  const out = {
    tiles: FALLBACK_WORK.map(name => ({ name, b: body(0, 0, { k: 150, z: 0.62 }), quiet: 0, hideUntil: 0, moveAt: 0 })),
    repos: [],
    trayA: body(0, 0, { k: 90, z: 0.85 }), sizeA: body(460, 158, { k: 90, z: 0.85 }),
    label: '', labelA: 0, mode: '', cycle: -1, placed: false, scattered: false, itemsKey: '', reposKey: '',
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
    const { tiles, repos, trayA, sizeA } = out;
    if (mode !== out.mode) {
      out.mode = mode; out.scattered = false;
      tiles.forEach(t => { t.hideUntil = 0; t.moveAt = 0; t.quiet = 0; });
      out.cycle = -1;
    }
    const cols = mode === 'organize'
      ? Math.min(4, Math.max(2, Math.ceil(tiles.length / 2) || 2))
      : Math.min(3, Math.max(2, Math.ceil(tiles.length / 2) || 2));
    const rows = Math.max(2, Math.ceil(Math.max(tiles.length, 1) / cols));
    const w = cols * TW + (cols - 1) * TG + 40;
    const h = 46 + rows * TH + (rows - 1) * TG + 20;
    trayA.to(G.cx - w / 2, G.cy - h / 2 + 12);
    sizeA.to(w, h);
    trayA.ta = 1;
    if (!out.placed) {
      [trayA, sizeA].forEach(b => place(b, b.tx, b.ty));
      tiles.forEach(t => place(t.b, G.cx, G.cy));
      out.placed = true;
    }
    const label = mode === 'custom'
      ? (data.customDir || '~/projects').trim() || '~/projects'
      : (data.toDir || '~/workbench/').trim() || '~/workbench/';
    if (label !== out.label) { out.label = label; out.labelA = 0; }
    out.labelA += (1 - out.labelA) * 0.08;

    // repos: above the main tray, left safely in place
    repos.forEach((r, i) => {
      r.b.to(trayA.tx + 20 + TW / 2 + i * (TW + TG), trayA.ty - 46); r.b.ta = 1;
      r.guard += ((mode === 'organize' ? 1 : 0) - r.guard) * 0.06;
    });

    if (mode === 'organize') {
      if (sdt < 0.32) tiles.forEach(t => { t.b.ta = 0; });
      else if (!out.scattered) {
        out.scattered = true;
        tiles.forEach((t, i) => { const [dx, dy, rot] = SCATTER[i % SCATTER.length]; place(t.b, G.cx + dx, G.cy + dy); t.b.r = t.b.tr = rot * Math.PI / 180; t.b.ta = 1; t.b.s = t.b.ts = 1; t.quiet = 0.6; });
      } else {
        tiles.forEach((t, i) => {
          if (sdt < 1.0 + i * 0.27) return;
          const [x, y] = slotIn(trayA, sizeA, i, cols);
          t.b.to(x, y); t.b.tr = 0; t.quiet += (0 - t.quiet) * 0.08;
          t.b.ts = Math.hypot(t.b.x - x, t.b.y - y) > 10 ? 1.07 : 1;
        });
      }
    } else {
      const P = 3.0, c = Math.floor((sdt - 1.5) / P);
      if (tiles.length > 0 && c > out.cycle && c >= 0) { out.cycle = c; tiles[(c * 3) % tiles.length].hideUntil = now + 0.35; }
      tiles.forEach((t, i) => {
        const [x, y] = slotIn(trayA, sizeA, i, cols);
        if (t.hideUntil && now < t.hideUntil) { t.b.ta = 0; t.b.ts = 0.96; return; }
        if (t.hideUntil) { place(t.b, x, y - 56); t.b.s = 1.07; t.hideUntil = 0; }
        t.b.to(x, y); t.b.ta = 1; t.b.ts = 1; t.b.tr = 0; t.quiet += (0 - t.quiet) * 0.06;
      });
    }
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = G.cx; focus.ty = G.cy + 16; focus.ta = 1;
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
    const { tiles, repos, trayA, sizeA } = out;
    const px = mouse.sx * 8, py = mouse.sy * 5;
    const hero = out.mode === 'custom';
    out.own = (out.own || 0) + ((hero ? 1 : 0) - (out.own || 0)) * 0.08;
    trayWell(trayA.x + px, trayA.y + py, sizeA.x, sizeA.y, 18, trayA.a, out.own);
    text(out.label, trayA.x + px + 20, trayA.y + py + 24, `${hero ? 600 : 500} ${hero ? 13.5 : 12}px ${MONO}`, hero ? rgba(pal.mark, 0.95) : INK(0.6), 'left', trayA.a * out.labelA);
    repos.forEach(r => drawTile({ ...r, quiet: 0 }, r.b.x + px, r.b.y + py, { repo: true, guard: r.guard, time: t }));
    [...tiles].sort((a, b) => (a.b.s + Math.hypot(a.b.vx, a.b.vy) / 4000) - (b.b.s + Math.hypot(b.b.vx, b.b.vy) / 4000))
      .forEach(tl => drawTile(tl, tl.b.x + px, tl.b.y + py));
  }

  // =========================================================================
  // Scene 4b: Phone & Tailscale. Computer on left, phone on right, private HTTPS bridge.
  // =========================================================================
  const phoneState = { comp: body(0, 0, { k: 85, z: 0.78 }), mob: body(0, 0, { k: 85, z: 0.78 }), placed: false, blend: 0, ticks: [0.15, 0.65] };
  function phoneGeometry() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2, cy = (A.y0 + A.y1) / 2;
    const gap = Math.min(200, (A.x1 - A.x0) * 0.25);
    return { A, cx, cy, lx: cx - gap, rx: cx + gap };
  }
  function layoutPhone(sdt) {
    const G = phoneGeometry();
    if (!phoneState.placed) { place(phoneState.comp, G.lx - 18, G.cy + 14); place(phoneState.mob, G.rx + 18, G.cy + 14); phoneState.placed = true; }
    phoneState.comp.to(G.lx, G.cy); phoneState.comp.ta = 1; phoneState.comp.ts = 1;
    phoneState.mob.to(G.rx, G.cy); phoneState.mob.ta = sdt > 0.14 ? 1 : 0; phoneState.mob.ts = sdt > 0.14 ? 1 : 0.9;
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = G.cx; focus.ty = G.cy; focus.ta = 1;
  }
  function drawPhone(t, dt) {
    const G = phoneGeometry(), M = fade.phone;
    const connected = Boolean(data.phoneConnected || data.pairOrigin);
    phoneState.blend += ((connected ? 1 : 0) - phoneState.blend) * (1 - Math.exp(-dt * 4));
    const cB = phoneState.blend;
    const px = mouse.sx * 8, py = mouse.sy * 5;
    phoneState.ticks = phoneState.ticks.map(v => (v + dt * 0.38) % 1);

    const lx = phoneState.comp.x + px, ly = phoneState.comp.y + py;
    const rx = phoneState.mob.x + px, ry = phoneState.mob.y + py;
    const cw = 152, ch = 104, pw = 76, ph = 136;

    // Private Tailscale bridge between computer and phone
    const x0 = lx + cw / 2 + 12, x1 = rx - pw / 2 - 12, y = (ly + ry) / 2;
    if (x1 > x0 + 20) {
      ctx.save();
      ctx.globalAlpha = M * Math.min(phoneState.comp.a, phoneState.mob.a);
      ctx.beginPath();
      if (cB < 0.5) ctx.setLineDash([4, 5]);
      ctx.moveTo(x0, y); ctx.lineTo(x1, y);
      ctx.strokeStyle = cB > 0.5 ? rgba(pal.mark, 0.35) : INK(0.2);
      ctx.lineWidth = cB > 0.5 ? 1.3 : 1.1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = cB > 0.5 ? rgba(pal.mark, 0.85) : INK(0.26);
      ctx.beginPath(); ctx.arc(x0, y, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x1, y, 2.2, 0, Math.PI * 2); ctx.fill();
      if (cB > 0.08) {
        phoneState.ticks.forEach((u, idx) => {
          const dir = idx % 2 === 0 ? u : 1 - u;
          const ax = lerp(x0, x1, Math.max(0, dir - 0.06)), bx = lerp(x0, x1, Math.min(1, dir + 0.02));
          ctx.beginPath(); ctx.moveTo(ax, y); ctx.lineTo(bx, y);
          ctx.strokeStyle = rgba(pal.mark, Math.pow(Math.sin(u * Math.PI), 0.55) * 0.85 * cB);
          ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.stroke();
        });
      }
      const bridgeLabel = data.pairOrigin ? String(data.pairOrigin).replace(/^https?:\/\//, '') : 'Tailscale · private HTTPS';
      text(fitText(bridgeLabel, `500 11.5px ${MONO}`, Math.max(120, x1 - x0 + 40)), (x0 + x1) / 2, y + 22, `500 11.5px ${MONO}`, cB > 0.5 ? rgba(pal.mark, 0.85) : INK(0.5), 'center');
      ctx.restore();
    }

    // Computer frosted tile (labelled with their real OS / hostname)
    ctx.save();
    ctx.globalAlpha = phoneState.comp.a * M;
    const cs = phoneState.comp.s;
    glassRect(lx - (cw * cs) / 2, ly - (ch * cs) / 2, cw * cs, ch * cs, 16, { a: 1, lift: 0.4, body: 0.64 });
    // minimal screen inner bezel + stand line
    rr(lx - (cw * cs) / 2 + 12, ly - (ch * cs) / 2 + 12, cw * cs - 24, ch * cs - 30, 7);
    ctx.strokeStyle = INK(0.18); ctx.lineWidth = 1.1; ctx.stroke();
    const osBadge = data.hostOsLabel || 'Computer';
    text(fitText(osBadge, `500 11px ${MONO}`, cw * cs - 32), lx, ly - 3, `500 11px ${MONO}`, INK(0.5), 'center');
    ctx.beginPath(); ctx.moveTo(lx - 24, ly + (ch * cs) / 2 + 10); ctx.lineTo(lx + 24, ly + (ch * cs) / 2 + 10);
    ctx.strokeStyle = INK(0.28); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
    text(fitText(data.hostName || 'This computer', `500 12.5px "Inter Tight", Inter, sans-serif`, 170), lx, ly + (ch * cs) / 2 + 30, `500 12.5px "Inter Tight", Inter, sans-serif`, INK(0.8), 'center');
    ctx.restore();

    // Phone frosted tile (adapts to Android pinhole vs iPhone Dynamic Island)
    ctx.save();
    ctx.globalAlpha = phoneState.mob.a * M;
    const ms = phoneState.mob.s;
    const phoneOs = String(data.phoneOs || '').toLowerCase();
    glassRect(rx - (pw * ms) / 2, ry - (ph * ms) / 2, pw * ms, ph * ms, 18, { a: 1, lift: 0.45, body: 0.64 });
    if (phoneOs === 'iphone' || phoneOs === 'ios') {
      rr(rx - 13, ry - (ph * ms) / 2 + 9, 26, 7, 3.5);
      ctx.fillStyle = INK(0.28); ctx.fill();
    } else if (phoneOs === 'android') {
      ctx.fillStyle = INK(0.28);
      ctx.beginPath(); ctx.arc(rx, ry - (ph * ms) / 2 + 12, 2.6, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath(); ctx.moveTo(rx - 10, ry - (ph * ms) / 2 + 12); ctx.lineTo(rx + 10, ry - (ph * ms) / 2 + 12);
      ctx.strokeStyle = INK(0.22); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(rx - 14, ry + (ph * ms) / 2 - 10); ctx.lineTo(rx + 14, ry + (ph * ms) / 2 - 10);
    ctx.strokeStyle = INK(0.22); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
    if (cB > 0.1) {
      ctx.fillStyle = rgba(pal.mark, 0.85 * cB);
      ctx.beginPath(); ctx.arc(rx, ry, 4.5, 0, Math.PI * 2); ctx.fill();
    }
    const mobLabel = (phoneOs === 'iphone' || phoneOs === 'ios') ? 'iPhone · Safari' : phoneOs === 'android' ? 'Android · app' : 'Your phone';
    text(mobLabel, rx, ry + (ph * ms) / 2 + 24, `500 12.5px "Inter Tight", Inter, sans-serif`, INK(0.8), 'center');
    ctx.restore();
  }

  // =========================================================================
  // Scene 4c: Live Speech-to-Speech Front Door — central voice orb orchestrating your threads.
  // =========================================================================
  const liveOrb = body(0, 0, { k: 85, z: 0.78 });
  let livePlaced = false, liveBlend = 0, livePulses = [0.1, 0.55];
  function liveGeometry() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2, cy = (A.y0 + A.y1) / 2;
    const span = Math.min(185, (A.x1 - A.x0) * 0.28);
    return { A, cx, cy: cy - 18, span, agentY: cy + 126 };
  }
  function layoutLive(sdt) {
    const G = liveGeometry();
    if (!livePlaced) { place(liveOrb, G.cx, G.cy + 14); livePlaced = true; }
    liveOrb.to(G.cx, G.cy); liveOrb.ta = 1; liveOrb.ts = 1;
    tokens.forEach((tk, i) => {
      const tx = G.cx + (i - (tokens.length - 1) / 2) * (G.span * 0.8);
      tk.b.to(tx, G.agentY); tk.b.ta = sdt > 0.1 ? 1 : 0; tk.b.ts = 0.74; tk.ink = 1; tk.glow *= 0.9;
    });
    focus.tx = G.cx; focus.ty = G.cy; focus.ta = 1.15;
  }
  function drawLive(t, dt) {
    const G = liveGeometry(), M = fade.live;
    const active = Boolean(data.liveActive);
    liveBlend += ((active ? 1 : 0) - liveBlend) * (1 - Math.exp(-dt * 4));
    livePulses = livePulses.map(v => (v + dt * (active ? 0.48 : 0.28)) % 1);
    const px = mouse.sx * 8, py = mouse.sy * 5;
    const cx = liveOrb.x + px, cy = liveOrb.y + py;
    const r = 46 + Math.sin(t * 2.2) * 2.2;

    // Crisp hairline links from Live voice orb down to each harness
    const cubicPt = (a, b, c, d, u) => {
      const m = 1 - u;
      return [
        m * m * m * a[0] + 3 * m * m * u * b[0] + 3 * m * u * u * c[0] + u * u * u * d[0],
        m * m * m * a[1] + 3 * m * m * u * b[1] + 3 * m * u * u * c[1] + u * u * u * d[1],
      ];
    };
    ctx.save();
    ctx.globalAlpha = M * liveOrb.a;
    tokens.forEach((tk, i) => {
      const ax = tk.b.x + mouse.sx * 10, ay = tk.b.y + mouse.sy * 6 - tokenR() * tk.b.s - 6;
      const sx = cx + (i - (tokens.length - 1) / 2) * 14, sy = cy + r + 8;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(sx, lerp(sy, ay, 0.55), ax, lerp(sy, ay, 0.45), ax, ay);
      ctx.strokeStyle = liveBlend > 0.4 ? rgba(pal.mark, 0.34) : INK(0.18);
      ctx.lineWidth = liveBlend > 0.4 ? 1.25 : 1;
      ctx.stroke();
      livePulses.forEach((u, idx) => {
        const uu = (u + i * 0.27) % 1;
        const p = cubicPt([sx, sy], [sx, lerp(sy, ay, 0.55)], [ax, lerp(sy, ay, 0.45)], [ax, ay], uu);
        const p2 = cubicPt([sx, sy], [sx, lerp(sy, ay, 0.55)], [ax, lerp(sy, ay, 0.45)], [ax, ay], Math.min(1, uu + 0.05));
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p2[0], p2[1]);
        ctx.strokeStyle = rgba(pal.mark, Math.sin(uu * Math.PI) * (0.35 + liveBlend * 0.55));
        ctx.lineWidth = 2.1; ctx.lineCap = 'round'; ctx.stroke();
      });
    });

    // Concentric subtle acoustic ripples
    for (let i = 1; i <= 3; i++) {
      const wave = (t * 0.45 + i * 0.33) % 1;
      const rrWave = r + 10 + wave * 56;
      ctx.beginPath(); ctx.arc(cx, cy, rrWave, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(pal.mark, (1 - wave) * (0.2 + liveBlend * 0.25));
      ctx.lineWidth = 1.2; ctx.stroke();
    }

    // Central frosted Live voice orb + crisp 5-bar waveform icon
    const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, 6, cx, cy, r * 1.15);
    if (liveBlend > 0.4) {
      grad.addColorStop(0, 'rgba(138, 160, 255, 0.95)');
      grad.addColorStop(1, 'rgba(74, 102, 236, 0.88)');
    } else {
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      grad.addColorStop(1, 'rgba(224, 226, 234, 0.72)');
    }
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)'; ctx.lineWidth = 1.3; ctx.stroke();

    // 5 animated sound bars inside orb
    const bars = [0.42, 0.78, 1.0, 0.72, 0.44];
    bars.forEach((h, idx) => {
      const bx = cx + (idx - 2) * 7;
      const bh = (8 + h * 15) * (0.78 + 0.26 * Math.sin(t * (active ? 5.2 : 2.6) + idx * 1.1));
      ctx.beginPath(); ctx.moveTo(bx, cy - bh / 2); ctx.lineTo(bx, cy + bh / 2);
      ctx.strokeStyle = liveBlend > 0.4 ? 'rgba(12, 14, 22, 0.9)' : INK(0.75);
      ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.stroke();
    });

    text(active ? 'Live · ready to talk' : 'Live · real-time speech-to-speech', cx, cy - r - 64, `500 12.5px ${MONO}`, liveBlend > 0.4 ? rgba(pal.mark, 0.92) : INK(0.55), 'center');
    ctx.restore();
  }

  // =========================================================================
  // Scene 4d: Visual Tour — calm voice-first dashboard, bottom dock & malleable layers.
  // =========================================================================
  const tourWin = body(0, 0, { k: 85, z: 0.78 });
  let tourPlaced = false;
  function layoutTour() {
    const A = freeArea(), cx = (A.x0 + A.x1) / 2, cy = (A.y0 + A.y1) / 2;
    if (!tourPlaced) { place(tourWin, cx, cy + 16); tourPlaced = true; }
    tourWin.to(cx, cy); tourWin.ta = 1; tourWin.ts = 1;
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = cx; focus.ty = cy; focus.ta = 1;
  }
  function drawTour(t) {
    const A = freeArea(), M = fade.tour;
    const Ww = clamp((A.x1 - A.x0) * 0.74, 390, 510), Hw = 336;
    const x = tourWin.x + mouse.sx * 8 - Ww / 2, y = tourWin.y + mouse.sy * 5 - Hw / 2;
    const isSq = data.shape === 'square';
    const rad = isSq ? 0 : 20;
    const f = String(data.tourFocus || 'all').toLowerCase();
    ctx.save();
    ctx.globalAlpha = tourWin.a * M;
    glassRect(x, y, Ww, Hw, rad, { a: 1, lift: 0.45, body: 0.58 });

    // Top compact collapsible Threads pill
    const pw = 178, ph = 30, px0 = x + Ww / 2 - pw / 2, py0 = y + 18;
    const hiThreads = f === 'threads' || (f === 'all' && Math.floor(t / 2.2) % 3 === 0);
    glassRect(px0, py0, pw, ph, isSq ? 0 : 15, { a: 1, lift: 0.2, body: hiThreads ? 0.78 : 0.64 });
    text('Threads · tap to expand', x + Ww / 2, py0 + ph / 2, `500 11.5px "Inter Tight", Inter, sans-serif`, hiThreads ? rgba(pal.mark, 0.95) : INK(0.68), 'center');

    // Center calm open stage + malleable layers card
    const lx = x + 24, ly = y + 72, lw = Ww - 48, lh = 166;
    glassRect(lx, ly, lw, lh, isSq ? 0 : 14, { a: 1, lift: 0.22, body: 0.68 });
    text('Open center stage', lx + 16, ly + 22, `500 11.5px ${MONO}`, INK(0.48), 'left');
    const layers = [
      { path: 'Live voice', desc: 'pulls visuals & questions into view' },
      { path: '⋯ Switch agent', desc: 'swap Claude, Codex & AGY mid-thread' },
      { path: '~/.blank/plugins/', desc: 'add tools & automations by asking' },
      { path: '~/.blank/page/', desc: 'reshape the interface by asking' },
    ];
    layers.forEach((lr, idx) => {
      const ry = ly + 52 + idx * 28;
      const hi = (f === 'plugins' && idx >= 2) || (f === 'all' && Math.floor(t / 2.2) % 3 === 1 && idx === 0);
      text(lr.path, lx + 16, ry, `500 11.5px ${MONO}`, hi ? rgba(pal.mark, 0.95) : INK(0.86), 'left');
      text(lr.desc, lx + lw - 16, ry, `400 11px "Inter", sans-serif`, INK(0.55), 'right');
    });

    // Bottom centered floating dock with Live conversational hero button in the middle
    const dw = 248, dh = 44, dx0 = x + Ww / 2 - dw / 2, dy0 = y + Hw - dh - 18;
    const hiDock = f === 'dock' || (f === 'all' && Math.floor(t / 2.2) % 3 === 2);
    glassRect(dx0, dy0, dw, dh, isSq ? 0 : 22, { a: 1, lift: 0.35, body: 0.72 });
    const dcx = x + Ww / 2, dcy = dy0 + dh / 2;
    // Left icons (+, Apps, Browser) & Right icons (Settings, Usage)
    const dots = [-88, -56, -28, 36, 72];
    dots.forEach(off => {
      ctx.beginPath(); ctx.arc(dcx + off, dcy, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = INK(0.45); ctx.fill();
    });
    // Center Live hero orb
    ctx.beginPath();
    if (isSq) ctx.rect(dcx - 16, dcy - 16, 32, 32);
    else ctx.arc(dcx, dcy, 16, 0, Math.PI * 2);
    ctx.fillStyle = hiDock ? rgba(pal.mark, 0.9) : 'rgba(100, 128, 250, 0.92)';
    ctx.fill();
    [-4, 0, 4].forEach((bx, bi) => {
      const bh = bi === 1 ? 11 : 6;
      ctx.beginPath(); ctx.moveTo(dcx + bx, dcy - bh / 2); ctx.lineTo(dcx + bx, dcy + bh / 2);
      ctx.strokeStyle = '#121212'; ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.stroke();
    });
    ctx.restore();
  }

  // =========================================================================
  // Scene 5: make it yours. One breathing blank tile; rounded by default, morphs to square if chosen.
  // =========================================================================
  const tile = body(0, 0, { s: 0.8, k: 80, z: 0.7 });
  let tilePlaced = false, tileRound = 1;
  function layoutIdentity(sdt) {
    const A = freeArea();
    const x = W / 2, y = Math.max(150, (A.y0 + A.y1) / 2 - 10);
    if (!tilePlaced) { place(tile, x, y + 30); tilePlaced = true; }
    tile.to(x, y); tile.ts = 1; tile.ta = 1;
    tokens.forEach(tk => { tk.b.ta = 0; tk.b.ts = 0.5; tk.glow *= 0.9; });
    focus.tx = x; focus.ty = y; focus.ta = 1.2;
  }
  function drawIdentity(t, dt) {
    const breathe = 1 + Math.sin(t * 1.15) * 0.018;
    const S = 136 * tile.s * breathe, x = tile.x + mouse.sx * 10, y = tile.y + mouse.sy * 6;
    tileRound += ((data.shape === 'square' ? 0 : 1) - tileRound) * (1 - Math.exp(-dt * 7));
    const rad = S * 0.26 * tileRound;
    ctx.save(); ctx.globalAlpha = tile.a;
    glassRect(x - S / 2, y - S / 2, S, S, rad, { a: 1, lift: 0.6 + 0.2 * Math.sin(t * 1.15), body: 0.62 });
    if (data.iconImg && data.iconImg.complete && data.iconImg.naturalWidth > 0) {
      ctx.save();
      rr(x - S / 2, y - S / 2, S, S, rad);
      ctx.clip();
      ctx.drawImage(data.iconImg, x - S / 2, y - S / 2, S, S);
      ctx.restore();
      rr(x - S / 2 + 0.5, y - S / 2 + 0.5, S - 1, S - 1, Math.max(0, rad - 0.5));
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
    else if (scene === 'mcp') layoutMcp(sdt);
    else if (scene === 'phone') layoutPhone(sdt);
    else if (scene === 'live') layoutLive(sdt);
    else if (scene === 'tour') layoutTour();
    else if (scene === 'scan') layoutScan(sdt);
    else if (['workbench', 'organize', 'custom'].includes(scene)) layoutOutputs(sdt, t);
    else layoutIdentity(sdt);
    if (!['identity', 'ready', 'done'].includes(scene)) { tile.ta = 0; tile.ts = 0.85; }
    if (scene !== 'scan') orbs.forEach(o => { o.b.ta = 0; o.b.ts = 0.4; o.b.to(o.b.tx, o.b.ty); });
    if (scene !== 'mcp') { mcpState.nodes.forEach(nd => { nd.b.ta = 0; }); mcpState.hub.ta = 0; }
    if (scene !== 'phone') { phoneState.comp.ta = 0; phoneState.mob.ta = 0; }
    if (scene !== 'live') liveOrb.ta = 0;
    if (scene !== 'tour') tourWin.ta = 0;
    const outputs = ['workbench', 'organize', 'custom'].includes(scene);
    if (!outputs) { out.mode = ''; [...out.tiles, ...out.repos].forEach(x => { x.b.ta = 0; }); out.trayA.ta = 0; }

    const fk = 1 - Math.exp(-dt * 4);
    fade.mem += ((scene === 'memory' ? 1 : 0) - fade.mem) * fk;
    fade.mcp += ((scene === 'mcp' ? 1 : 0) - fade.mcp) * fk;
    fade.phone += ((scene === 'phone' ? 1 : 0) - fade.phone) * fk;
    fade.live += ((scene === 'live' ? 1 : 0) - fade.live) * fk;
    fade.tour += ((scene === 'tour' ? 1 : 0) - fade.tour) * fk;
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
      mcpState.nodes.forEach(nd => stepBody(nd.b, h));
      stepBody(mcpState.hub, h);
      stepBody(phoneState.comp, h);
      stepBody(phoneState.mob, h);
      stepBody(liveOrb, h);
      stepBody(tourWin, h);
      [...out.tiles, ...out.repos].forEach(x => stepBody(x.b, h));
      [out.trayA, out.sizeA, tile].forEach(b => stepBody(b, h));
    }

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawGround(t);
    if (fade.scan > 0.01 || orbs.some(o => o.b.a > 0.02)) drawScan(t);
    if (out.trayA.a > 0.01 || out.tiles.some(x => x.b.a > 0.01)) drawOutputs(t);
    if (fade.mem > 0.01) drawMemory(t, dt);
    if (fade.mcp > 0.01 || mcpState.nodes.some(nd => nd.b.a > 0.02)) drawMcp(t, dt);
    if (fade.phone > 0.01 || phoneState.comp.a > 0.02) drawPhone(t, dt);
    if (fade.live > 0.01 || liveOrb.a > 0.02) drawLive(t, dt);
    if (fade.tour > 0.01 || tourWin.a > 0.02) drawTour(t);
    drawFilaments(t);
    drawTokens(t);
    if (tile.a > 0.01) drawIdentity(t, dt);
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
    setShape(sh) {
      const sq = sh === 'square';
      data = { ...data, shape: sq ? 'square' : 'round' };
      document.body.classList.toggle('square', sq);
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
    importing: qs.get('importing') === '1',
    unified: qs.get('unified') === '1',
    discovered: [
      { name: 'linear', source: 'Claude Code' },
      { name: 'filesystem', source: 'Claude Code' },
      { name: 'linear', source: 'Codex' },
      { name: 'github', source: 'Codex' },
    ],
    mcpUnified: qs.get('unified') === '1',
    phoneConnected: qs.get('connected') === '1',
    pairOrigin: qs.get('connected') === '1' ? 'https://my-computer.tailnet.ts.net' : null,
    phoneOs: qs.get('phone') || '',
    hostOsLabel: qs.get('os') || 'Linux',
    hostName: qs.get('host') || 'laptop-1',
    liveActive: qs.get('active') === '1',
    shape: qs.get('shape') === 'square' ? 'square' : 'round',
    tourFocus: qs.get('focus') || 'all',
  });
  if (qs.get('shape') === 'square') document.body.classList.add('square');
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
  const TOPICS = ['agents', 'memory', 'mcp', 'scan', 'outputs', 'phone', 'live', 'identity', 'tour'];
  const PLACE = { center: 'at-agents', right: 'at-right', 'low-left': 'at-low-left', left: 'at-left', bottom: 'at-bottom' };
  const placeOf = s => (s === 'memory' || s === 'mcp' || s === 'phone' || s === 'live' || s === 'tour') ? 'right' : s === 'scan' ? 'low-left' : ['workbench', 'organize', 'custom'].includes(s) ? 'left'
    : ['identity', 'done'].includes(s) ? 'bottom' : 'center';
  const DIRECTIVE = /<!--\s*stage:\s*([\s\S]*?)-->/g;

  const st = {
    harnesses: [], chosen: null, memory: { totalNew: 0, totalExisting: 0, byHarness: {} }, scan: { clusters: [], totalRepos: 0 }, mcps: { existing: [], discovered: [] }, pair: { tailscale: false, origin: null, port: 5070 }, platform: { os: 'linux', label: 'Linux', host: 'This computer' }, liveVoice: { configured: false, voice: 'marin' },
    scene: 'agents', mode: null, customDir: '', toDir: '', customItems: null, customRepos: null, mcpItems: null, mcpUnified: false, phoneConnected: false, phoneOs: '', liveActive: false, tourFocus: 'all', theme: 'stock', shape: 'round', name: '', iconVer: 0, iconImg: null, unified: false, importing: false, done: false,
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
  async function fetchState(fresh = false) {
    const res = await fetch(fresh ? '/onboarding/state?fresh=1' : '/onboarding/state', { headers: auth() }).catch(() => null);
    if (!res?.ok) return;
    const d = await res.json();
    st.harnesses = d.harnesses || [];
    st.memory = d.memory || st.memory;
    st.scan = d.scan || st.scan;
    st.mcps = d.mcps || st.mcps;
    if (d.pair) { st.pair = d.pair; if (d.pair.origin) st.phoneConnected = true; }
    if (d.platform) st.platform = d.platform;
    if (d.live) { st.liveVoice = d.live; if (d.live.configured) st.liveActive = true; }
    if (d.identity?.name && d.identity.name !== 'blank') st.name = d.identity.name;
    if (d.identity?.icon) syncIcon(d.identity.icon);
    if (typeof d.voice === 'boolean') {
      st.voice = d.voice && Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
      const mic = inner.querySelector('#ob-mic');
      if (mic) mic.hidden = !st.voice;
    }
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
      <div id="model-slot"></div>
      <div id="signin-slot"></div>
      <div class="ob-actions"><button class="ob-btn primary wide" id="next-btn" ${st.chosen ? '' : 'disabled'}>${st.chosen ? `Begin with ${esc(name)}` : 'Begin'}</button></div>`;
    const list = inner.querySelector('#agent-list'), slot = inner.querySelector('#signin-slot'), modelSlot = inner.querySelector('#model-slot');
    renderSigninSlot(slot);
    renderModelSlot(modelSlot);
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
          if (st.chosen !== h.id) { st.chosen = h.id; st.model = ''; }
          if (st.signingIn && !st.signingIn.submitting) { clearInterval(signinPoll); signinPoll = null; st.signingIn = null; }
          pickView();
        } else signin(h);
      };
      list.append(row);
    }
    inner.querySelector('#next-btn').onclick = begin;
    fit();
  }

  const modelCache = new Map();
  function renderModelSlot(slot) {
    if (!slot) return;
    const h = st.chosen;
    if (!h) { slot.innerHTML = ''; return; }
    const draw = models => {
      if (!slot.isConnected || st.chosen !== h) return;
      if (Array.isArray(models) && models.length) {
        const opts = [['', 'Default'], ...models.map(m => Array.isArray(m) ? [m[0], m[1] || m[0]] : [String(m), String(m)])];
        slot.innerHTML = `<label class="ob-model"><span>Model</span><select class="ob-select" id="ob-model-select">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === (st.model || '') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
        slot.querySelector('#ob-model-select').onchange = e => { st.model = e.target.value; };
      } else {
        slot.innerHTML = `<label class="ob-model"><span>Model</span><input class="ob-input" id="ob-model-input" value="${esc(st.model || '')}" placeholder="Default (leave blank or type model)"></label>`;
        slot.querySelector('#ob-model-input').oninput = e => { st.model = e.target.value.trim(); };
      }
      fit();
    };
    if (modelCache.has(h)) return draw(modelCache.get(h));
    slot.innerHTML = `<label class="ob-model"><span>Model</span><select class="ob-select" disabled><option>Loading models…</option></select></label>`;
    fetch(`/models?harness=${encodeURIComponent(h)}`, { headers: auth() })
      .then(r => r.ok ? r.json() : [])
      .catch(() => [])
      .then(models => { modelCache.set(h, Array.isArray(models) ? models : []); draw(modelCache.get(h)); });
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
      body: JSON.stringify({ harness: h.id, op: 'start', ...(h.providers?.[0]?.[0] ? { provider: h.providers[0][0] } : {}) }),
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
        send({ op: 'new', harness: st.chosen, ...(st.model ? { model: st.model } : {}), title: 'Welcome to blank', ref });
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
    const tailscaleLine = st.pair?.origin
      ? `installed and serving blank privately at ${st.pair.origin}`
      : st.pair?.tailscale
        ? `installed, not yet serving port ${st.pair.port || 5070} (run: tailscale serve --bg http://127.0.0.1:${st.pair.port || 5070})`
        : 'not installed yet';
    const agents = st.harnesses.map(h => `${harnessName(h.id)} (${!h.installed ? 'not installed' : h.signedIn ? `signed in${h.plan ? `, ${h.plan}` : ''}` : 'not signed in'})`).join(', ');
    return `You are welcoming me to blank, live, inside its first-run setup screen. I just picked you as my guide.

How it looks to me: your replies appear in a small frosted card over a calm animated stage that YOU direct. Make this feel deeply personal to MY computer — not a rigid checklist. Keep each reply to one to two short, warm, plain sentences, **one clear question per turn**, and make sure \`ask\` options match that exact question. Never repeat your text before and after calling \`ask\` — say it once. I can tap an \`ask\` option or type/speak freely.

Your **animation kit** — put one hidden directive line at the start of any reply to shift or update the live picture BEFORE asking me about it, using MY real folder/project names whenever possible:
<!-- stage: memory -->                                          my past sessions flowing into ~/.blank/record/
<!-- stage: memory unified -->                                  after the import finishes
<!-- stage: mcp -->                                             scattered/duplicate MCPs wired per-harness
<!-- stage: mcp unified -->                                     all harnesses sharing one clean ~/.blank/mcp.json layer
<!-- stage: scan -->                                            constellation of the folders actually on my computer
<!-- stage: workbench items="a,b,c,d" repos="r1,r2" -->         one permanent ~/workbench/ folder for creations (never moved, linked to ground truth)
<!-- stage: organize items="a,b,c,d" repos="r1,r2" -->          loose folders/files lifting into ~/workbench/ while git repos glow protected
<!-- stage: custom dir="~/path" items="a,b,c" repos="r1" -->    a custom folder of my own; nothing moved automatically
<!-- stage: phone os=android|iphone -->                          computer & phone awaiting private Tailscale link (set os once known)
<!-- stage: phone os=android|iphone connected -->                computer & phone bridged over private Tailscale HTTPS
<!-- stage: live -->                                             optional real-time speech-to-speech Live front door (OpenAI API key)
<!-- stage: live active -->                                      Live voice connected and orchestrating threads
<!-- stage: identity theme=paper shape=square name=Studio -->    my app tile, corners (round default or square), light (stock/paper/slate/sage) and name
<!-- stage: tour focus=all|threads|dock|plugins -->              visual tour of the calm voice-first dashboard, bottom dock & malleable layers
<!-- stage: done -->                                            ready to enter

Core principles to guide a natural, personal setup (adapt the flow to what is actually on my machine):
- **Welcome, one home machine & unified memory (\`memory\`):** Open by greeting me warmly in one sentence mentioning what blank is (**one unified interface and one shared memory across all my AI harnesses**), then ask whether I run agents only on this computer or across other machines too (blank keeps one home machine for \`~/.blank/\` so memory never splits; other devices connect over Tailscale). Once confirmed, point out how my past sessions are currently siloed inside separate harnesses and offer to pull them out into one shared \`~/.blank/record/\` (originals untouched) via \`node ~/blank/import.mjs\`, then emit \`<!-- stage: memory unified -->\`. If I prefer to skip importing for now, respect it warmly — blank will remember and only offer again later if missing older context comes up.
- **One MCP layer (\`mcp\` → \`mcp unified\`):** All MCP connections in blank live once in \`~/.blank/mcp.json\` and are shared automatically across Claude Code, Codex, and Antigravity so nothing is duplicated per harness. If external MCPs were found below, emit \`<!-- stage: mcp -->\` first so I can see my scattered/duplicate connections live, list what you found, and offer to consolidate them into \`~/.blank/mcp.json\` (and optionally clean duplicates from individual harnesses if asked); once consolidated, emit \`<!-- stage: mcp unified -->\`. If none were found, emit \`<!-- stage: mcp unified -->\` and explain in one crisp line that any future MCPs belong in \`~/.blank/mcp.json\` once for every agent.
- **One unmoving folder for creations (\`scan\` → \`workbench\` / \`organize\` / \`custom\`):** Show \`<!-- stage: scan -->\` first and inspect what is genuinely in my home folders (read-only). Explain blank's simple agent-first rule in one plain sentence: *everything your agents create gets one flat folder inside \`~/workbench/<name>/\` and stays there permanently — nothing moves or archives, so ground-truth paths never break and every folder links back to the threads that built it.* Also reassure me plainly that **any folder organization is 100% reversible** — every move is logged so if I don't like the layout, one command (\`node ~/blank/tools/organize.mjs undo\`) or asking any agent to undo puts everything right back where it was. Use the animation kit with MY real folder/file names in \`items="..."\` and \`repos="..."\` and offer clear, zero-pressure choices:
  1. \`Use ~/workbench (new work only)\` — leave my existing folders untouched; new agent creations live permanently in \`~/workbench/\`.
  2. \`Organize my existing folders too\` — set up \`~/workbench/\` and open a guided tidy thread right after setup (proposes a plan first, git repos untouched, every move logged & easily undoable).
  3. \`Keep my current setup / skip for now\` — leave everything as-is; blank will learn how I work and can propose a tailored, reversible structure later if things get messy (emit \`<!-- stage: custom dir=skip -->\` if skipped, or \`dir="~/path"\` if they name a folder).
- **Phone, Tailscale & 24/7 host (\`phone\` → \`phone connected\`):** Emit \`<!-- stage: phone -->\` (or \`<!-- stage: phone connected -->\` if Tailscale Serve is already active). Mention plainly that **because blank runs on your own computer (not a cloud server), your main computer ideally stays on 24/7 for the phone app to stay reachable anytime** (a laptop works great too — just keep in mind the phone app connects only while the laptop is open and awake). Ask which phone I want to connect (\`Android\`, \`iPhone\`, or \`Later\`), tailoring strictly to MY computer OS (**${st.platform?.label || 'this computer'}**) and chosen phone:
  - **Tailscale on ${st.platform?.label || 'this computer'}:** ${st.platform?.os === 'macos' ? 'if not installed, install Tailscale via Homebrew (`brew install --cask tailscale`) or the Mac App Store, sign in, then run `tailscale serve --bg http://127.0.0.1:' + (st.pair?.port || 5070) + '`.' : st.platform?.os === 'wsl' || st.platform?.os === 'windows' ? 'install Tailscale inside WSL (or on Windows with WSL forwarding), sign in, then run `tailscale serve --bg http://127.0.0.1:' + (st.pair?.port || 5070) + '`.' : 'if not installed, install via `curl -fsSL https://tailscale.com/install.sh | sh` and `sudo tailscale up`, then run `tailscale serve --bg http://127.0.0.1:' + (st.pair?.port || 5070) + '`.'}
  - **Android (\`<!-- stage: phone os=android connected -->\`):** Install Tailscale on Android (same account), install \`https://github.com/blank-computer/blank/releases/latest/download/blank-android.apk\`, and paste the private pairing link from **Settings → Pair your phone** (native Android app + notifications; can also build \`shell/android\` with custom name/icon later).
  - **iPhone (\`<!-- stage: phone os=iphone connected -->\`):** Install Tailscale on iPhone (same account), open the private pairing link from **Settings → Pair your phone** in **Safari**, and tap **Share → Add to Home Screen** (full-screen web app with custom icon; native \`shell/ios\` build is available if they have a Mac + Apple Developer account).
  - **Offline voice-to-text in the input bar:** ${st.voice ? 'Already installed and ready!' : 'Not installed yet — ask briefly if I want local offline speech-to-text in the input bar (Parakeet via sherpa-onnx + ffmpeg, ~480 MB download, zero cloud audio). If I say yes, check/install `ffmpeg` if missing, download & extract `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` into `~/.blank/models/parakeet-tdt-0.6b-v2-int8/`, and confirm voice is live!'}
- **Live speech-to-speech front door (\`live\` → \`live active\`):** Emit \`<!-- stage: live -->\` (or \`<!-- stage: live active -->\` if already connected: ${st.liveVoice?.configured ? 'already connected!' : 'not connected yet'}). Explain in one warm sentence that blank has a built-in **Live** real-time voice orchestrator — you can talk to it out loud with instant feedback, and it spawns threads, relays prompts, pulls visuals/questions into view, and closes finished threads. ${st.liveVoice?.configured ? 'Confirm Live voice is already ready to go!' : 'Offer to connect it now using an OpenAI API key (a secure masked key box appears right in this card so the key never enters chat) or **Skip for now** — totally optional, they can always add it later in Settings → Live voice.'}
- **Make it mine (\`identity\`):** Preview light (\`Light\`, \`Paper\`, \`Slate\`, \`Sage\`) with \`theme=...\`, and corners (\`Rounded\` default vs \`Square\`) with \`shape=round\` / \`shape=square\` (hovering \`Rounded\` / \`Square\` morphs the tile and UI live!). Then ask if I want to give blank my own name or custom icon. **Fast icon rule:** if I ask for a custom icon, write ONE clean minimal \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\` directly to \`~/.blank/icon.svg\` in a single file write — DO NOT inspect blank's source files or render PNG previews with rsvg/magick; keep it under ~30 lines of crisp bold vector shapes on a transparent background so it appears live on the tile within seconds.
- **Quick visual tour of blank (\`tour\`) & finish (\`done\`):** Emit \`<!-- stage: tour -->\` and give me a crisp 2-sentence visual overview of blank's calm voice-first dashboard — your **Threads** tucked into one expandable card up top, open center space where **Live** pulls visuals & questions into view, the floating **bottom dock** with **Live** right in the center, \`⋯ → Switch agent\` mid-thread, and asking any agent to reshape \`~/.blank/page/\` or build a plugin in \`~/.blank/plugins/\`. Then emit \`<!-- stage: done -->\` and tell me to press **Open <name>** (using the name we chose, or **Open blank**; if I chose \`Organize my existing folders too\`, mention Open starts a fresh thread ready to plan the reversible tidy).
Do not write \`~/.blank/prompt.md\`, \`name\`, \`theme.css\`, or \`onboarded\` yourself unless I ask for custom folder notes, a custom icon, or \`~/.blank/mcp.json\`: pressing Open saves my workspace, theme, and name from your directives and archives this setup thread cleanly.

What is on this computer right now (read-only snapshot):
Computer: ${st.platform?.label || 'Unknown OS'} (${st.platform?.host || 'local'})
Agents: ${agents}
Tailscale: ${tailscaleLine}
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
      <form class="ob-live-key" id="ob-live-key" hidden>
        <input id="ob-live-in" type="password" autocomplete="off" spellcheck="false" placeholder="OpenAI API key (sk-…) — saved locally only">
        <button type="submit" id="ob-live-save">Connect</button>
      </form>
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
    const liveForm = inner.querySelector('#ob-live-key');
    if (liveForm) {
      liveForm.onsubmit = async e => {
        e.preventDefault();
        const inp = inner.querySelector('#ob-live-in'), btn = inner.querySelector('#ob-live-save');
        const key = inp.value.trim();
        if (!key) return;
        btn.disabled = true; btn.textContent = 'Checking…';
        const r = await fetch('/live/config', { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: key }) }).then(x => x.json()).catch(() => ({ ok: false, error: 'Could not reach blank.' }));
        btn.disabled = false; btn.textContent = 'Connect';
        if (!r?.ok) { note(r?.error || 'OpenAI rejected that key.', 'warn'); return; }
        inp.value = '';
        st.liveVoice = r; st.liveActive = true;
        liveForm.hidden = true;
        stage.updateData({ liveActive: true });
        note('Live speech-to-speech connected.');
        if (st.thread) {
          const openAsk = [...asks.entries()].find(([, a]) => !a.el.classList.contains('settled'));
          if (openAsk) {
            const [qid, a] = openAsk;
            settleAsk(qid, 'Connected Live voice');
            send({ op: 'respond', thread: st.thread, id: qid, answer: 'Connected my OpenAI API key for Live voice!' });
          } else {
            const ref = rid(); st.mine.add(ref);
            send({ op: 'prompt', thread: st.thread, blocks: [{ type: 'text', text: 'I connected my OpenAI API key for Live voice — ready for the next step.' }], from: 'page', ref });
          }
          st.busy = true; st.doing = ''; showWorking();
        }
      };
    }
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
      if (st.scene === 'phone') fetchState();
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
      if (st.scene === 'phone') fetchState();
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
    const shape = inIdentity ? (/\bround(ed)?\b/.test(l) ? 'round' : /\bsquare|sharp\b/.test(l) ? 'square' : null) : null;
    const scene = inFolders
      ? (/organi[sz]|tidy/.test(l) ? 'organize' : /own folder|current folder|keep my current|custom folder|elsewhere/.test(l) ? 'custom' : /workbench/.test(l) ? 'workbench' : null)
      : null;
    return { theme, shape, scene };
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
        if (pv.shape) stage.setShape(pv.shape);
      };
      b.onmouseleave = b.onblur = () => {
        if (box.classList.contains('settled')) return;
        if (pv.scene) showScene(st.scene, false);
        if (pv.theme) stage.setTheme(THEMES.find(t => t.id === st.theme));
        if (pv.shape) stage.setShape(st.shape);
      };
      b.onclick = () => {
        if (!send({ op: 'respond', thread: st.thread, id, answer: label })) return note('Offline. Try again in a moment.', 'warn');
        if (pv.theme) { st.theme = pv.theme.id; stage.setTheme(pv.theme); }
        if (pv.shape) { st.shape = pv.shape; stage.setShape(pv.shape); }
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
    if (kv.dir) {
      if (kv.dir.toLowerCase() === 'skip') { st.mode = 'skip'; st.customDir = ''; }
      else st.customDir = kv.dir;
    }
    if (kv.to) st.toDir = kv.to;
    if (kv.archive) st.archiveDir = kv.archive;
    if (kv.items) {
      const list = kv.items.split(',').map(s => s.trim()).filter(Boolean).slice(0, 8);
      if (scene === 'mcp') st.mcpItems = list; else st.customItems = list;
    }
    if (kv.repos) st.customRepos = kv.repos.split(',').map(s => s.trim()).filter(Boolean).slice(0, 3);
    if (kv.name) { st.name = kv.name; stage.updateData({ name: kv.name }); syncOpenBtn(); }
    if (kv.theme && THEMES.some(t => t.id === kv.theme)) { st.theme = kv.theme; stage.setTheme(THEMES.find(t => t.id === kv.theme)); }
    if (kv.shape && ['square', 'round'].includes(kv.shape.toLowerCase())) { st.shape = kv.shape.toLowerCase(); stage.setShape(st.shape); }
    if (kv.focus) st.tourFocus = kv.focus;
    if (['workbench', 'organize', 'custom'].includes(scene)) st.mode = scene;
    if (scene === 'memory' && rest.includes('unified') && !st.unified) {
      st.unified = true; st.importing = false;
      fetchState().then(() => stage.updateData({ byHarness: st.memory.byHarness, total: st.memory.totalExisting, unified: true }));
    }
    if (scene === 'mcp') {
      if (rest.includes('unified')) {
        st.mcpUnified = true;
        fetchState().then(() => stage.updateData({ discovered: st.mcps.discovered, existing: st.mcps.existing, mcpUnified: true }));
      } else {
        st.mcpUnified = false;
      }
    }
    if (scene === 'phone') {
      if (kv.os) st.phoneOs = kv.os.toLowerCase();
      if (rest.includes('connected')) {
        st.phoneConnected = true;
        fetchState(true).then(() => stage.updateData({ phoneConnected: true, pairOrigin: st.pair?.origin || null, phoneOs: st.phoneOs, hostOsLabel: st.platform?.label, hostName: st.platform?.host }));
      } else {
        st.phoneConnected = Boolean(st.pair?.origin);
      }
    }
    if (scene === 'live') {
      if (rest.includes('active')) st.liveActive = true;
    }
    if (scene === 'done') st.done = true;
    if (['identity', 'done'].includes(scene)) refreshIdentity();
    if (['agents', 'memory', 'mcp', 'scan', 'workbench', 'organize', 'custom', 'phone', 'live', 'tour', 'identity', 'done'].includes(scene)) showScene(scene);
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
    if (scene === 'mcp') return { discovered: st.mcps.discovered, existing: st.mcps.existing, mcpNames: st.mcpItems, mcpUnified: st.mcpUnified };
    if (scene === 'phone') return { phoneConnected: st.phoneConnected, pairOrigin: st.pair?.origin || null, phoneOs: st.phoneOs, hostOsLabel: st.platform?.label, hostName: st.platform?.host };
    if (scene === 'live') return { liveActive: st.liveActive || st.liveVoice?.configured };
    if (scene === 'tour') return { shape: st.shape, tourFocus: st.tourFocus };
    if (scene === 'scan') return { clusters: st.scan.clusters };
    if (['workbench', 'organize', 'custom'].includes(scene)) {
      return { customDir: st.customDir || '~/projects', toDir: st.toDir || '~/workbench/', itemNames: itemNames(), repoNames: repoNames() };
    }
    return { name: st.name.trim() || 'blank', iconImg: st.iconImg, shape: st.shape };
  }
  function showScene(scene, commit = true) {
    if (commit) st.scene = scene;
    stage.setScene(scene, sceneData(scene));
    stage.setPane({ place: placeOf(st.scene), w: 404 });
    if (!commit) return;
    card.className = `ob-card chat ${PLACE[placeOf(scene)]}`;
    const liveForm = inner.querySelector('#ob-live-key');
    if (liveForm) liveForm.hidden = !(scene === 'live' && !st.liveVoice?.configured && !st.liveActive);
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
        body: JSON.stringify({ mode: st.mode || 'workbench', shape: st.shape, autoTidy: true, customDir: st.customDir, otherTools: false, name: st.name, theme: st.theme, thread: st.thread, memoryImported: st.unified || !(st.memory?.totalNew > 0) }),
      }).then(r => r.json()).catch(() => null);
      if (res?.starterPrompt) {
        sessionStorage.setItem('blank.starterPrompt', res.starterPrompt);
        if (st.chosen) sessionStorage.setItem('blank.starterHarness', st.chosen);
      }
    } else await fetch('/onboarding/skip', { method: 'POST', headers: auth() }).catch(() => {});
    try { localStorage.setItem('corners', JSON.stringify(st.shape === 'round' ? 'rounded' : 'square')); } catch {}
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
