// Living Landscape Onboarding Stage + Reusable Visual Animation Kit (`window.blankStage`).
// Zero external dependencies. Runs inside blank on first setup (and replayable anytime via /onboarding.html).
// Agents can also drive `window.blankStage.setScene(name, data)` or open `/onboarding.html?kit=1&scene=...`.
import { harnessName, mark } from './marks.js';

// Accept #secret on direct link too, matching app.js
if (location.hash.length > 1) {
  localStorage.secret = decodeURIComponent(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
}

const auth = () => ({ authorization: `Bearer ${localStorage.secret ?? ''}` });
const qs = new URLSearchParams(location.search);
const KIT_MODE = qs.get('kit') === '1';

const THEMES = [
  { id: 'stock', label: 'Stock Grey', ground: '#BFBDBD', ink: '#121212', accent: '#5A78FF', mark: '#1C2FB0' },
  { id: 'paper', label: 'Warm Paper', ground: '#E9E4D8', ink: '#1B1917', accent: '#3B5BDB', mark: '#233D9E' },
  { id: 'slate', label: 'Cool Slate', ground: '#C6CCD4', ink: '#11161D', accent: '#2F6BFF', mark: '#1942AD' },
  { id: 'sage',  label: 'Soft Sage',  ground: '#C9D1C8', ink: '#161B16', accent: '#2D7A57', mark: '#1A5238' },
];

// =============================================================================
// 1. REUSABLE LANDSCAPE ANIMATION KIT (Canvas 2D, 60 fps, pure state -> visual)
// =============================================================================
function createStage(canvas) {
  const ctx = canvas.getContext('2d');
  let W = innerWidth, H = innerHeight, DPR = Math.min(2, devicePixelRatio || 1);
  let scene = 'blank';
  let sceneStart = performance.now();
  let sceneData = {};
  let palette = THEMES[0];

  const resize = () => {
    DPR = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
  };
  addEventListener('resize', resize);
  resize();

  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOut = t => 1 - Math.pow(1 - clamp(t), 3);
  const easeInOut = t => { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };

  function rrect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function frostedCard(x, y, w, h, r, { stroke = 'rgba(0,0,0,0.12)', fill = 'rgba(255,255,255,0.48)', shadow = 0.1 } = {}) {
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${shadow})`;
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = fill;
    rrect(x, y, w, h, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  }

  function drawGrid(alpha = 0.06) {
    ctx.save();
    ctx.strokeStyle = `rgba(18,18,18,${alpha})`;
    ctx.lineWidth = 1;
    const step = 44;
    for (let x = (W % step) / 2; x < W; x += step) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = (H % step) / 2; y < H; y += step) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    ctx.restore();
  }

  function drawBlankTile(cx, cy, size, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    frostedCard(cx - size / 2, cy - size / 2, size, size, size * 0.24, { fill: 'rgba(255,255,255,0.68)' });
    ctx.strokeStyle = palette.mark;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    rrect(cx - size * 0.28, cy - size * 0.28, size * 0.56, size * 0.56, size * 0.1);
    ctx.stroke();
    ctx.restore();
  }

  // ---- Scene: blank / agents ----
  function drawAgents(t, dt) {
    drawGrid(0.045);
    const cx = W * 0.5, cy = H * 0.5;
    const harnesses = sceneData.harnesses || [
      { id: 'claude', label: 'Claude Code', connected: true, color: '#D97757' },
      { id: 'codex', label: 'Codex', connected: false, color: '#121212' },
      { id: 'antigravity', label: 'Antigravity', connected: false, color: '#1C2FB0' },
    ];
    // Calm ambient ripples radiating from center
    for (let i = 0; i < 3; i++) {
      const p = ((t * 0.22 + i / 3) % 1);
      const rad = lerp(90, Math.min(W, H) * 0.46, p);
      ctx.save();
      ctx.strokeStyle = `rgba(28,47,176,${(1 - p) * 0.14})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }

    // Orbiting harness nodes around the periphery of the centered card
    const rx = Math.min(W * 0.36, 460), ry = Math.min(H * 0.34, 290);
    const angles = [-Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.18];
    harnesses.forEach((h, i) => {
      const a = angles[i % angles.length] + Math.sin(t * 0.45 + i * 2) * 0.05;
      const nx = cx + Math.cos(a) * rx;
      const ny = cy + Math.sin(a) * ry;
      const enter = easeOut((dt - i * 0.12) / 0.6);
      const px = lerp(cx, nx, enter), py = lerp(cy, ny, enter);

      // Connection arc
      ctx.save();
      ctx.strokeStyle = h.connected ? palette.accent : 'rgba(18,18,18,0.14)';
      ctx.lineWidth = h.connected ? 2.5 : 1.5;
      if (!h.connected) ctx.setLineDash([6, 6]);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
      ctx.restore();

      if (h.connected) {
        const u = (t * 0.65 + i * 0.33) % 1;
        const dx = lerp(px, cx, u), dy = lerp(py, cy, u);
        ctx.save();
        ctx.fillStyle = h.color || palette.accent;
        ctx.beginPath(); ctx.arc(dx, dy, 5, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      // Node pill
      frostedCard(px - 74, py - 24, 148, 48, 24, {
        fill: h.connected ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.42)',
        stroke: h.connected ? palette.mark : 'rgba(0,0,0,0.1)',
      });
      ctx.save();
      ctx.fillStyle = h.connected ? (h.color || palette.mark) : 'rgba(18,18,18,0.35)';
      ctx.beginPath(); ctx.arc(px - 48, py, 7, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = palette.ink;
      ctx.font = '600 13px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(h.label, px - 32, py + 0.5);
      ctx.restore();
    });
  }

  // ---- Scene: memory (walled silos dissolving into one open local JSONL ledger) ----
  function drawMemory(t, dt) {
    drawGrid(0.055);
    const areaW = W > 860 ? W * 0.58 : W;
    const cx = areaW * 0.5, cy = H * 0.52;
    const unified = Boolean(sceneData.unified);
    const byH = sceneData.byHarness || {};
    const silos = [
      { id: 'claude', label: 'Claude Code', col: '#D97757', count: (byH.claude?.newCount ?? 0) + (byH.claude?.existing ?? 0) },
      { id: 'codex', label: 'Codex', col: '#222226', count: (byH.codex?.newCount ?? 0) + (byH.codex?.existing ?? 0) },
      { id: 'antigravity', label: 'Antigravity', col: '#1C2FB0', count: (byH.antigravity?.newCount ?? 0) + (byH.antigravity?.existing ?? 0) },
    ];

    const topY = cy - Math.min(185, H * 0.22);
    const botY = cy + Math.min(125, H * 0.16);
    const span = Math.min(areaW * 0.3, 215);

    silos.forEach((s, i) => {
      const sx = cx + (i - 1) * span;
      const enter = easeOut((dt - i * 0.1) / 0.55);
      const sy = lerp(topY - 30, topY, enter);

      // Flowing curve into unified ledger
      ctx.save();
      ctx.strokeStyle = unified ? s.col : 'rgba(18,18,18,0.18)';
      ctx.globalAlpha = unified ? 0.65 : 0.45;
      ctx.lineWidth = unified ? 2.5 : 1.5;
      if (!unified) ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(sx, sy + 52);
      ctx.bezierCurveTo(sx, cy, cx, cy - 20, cx, botY - 68);
      ctx.stroke();
      ctx.restore();

      // Animated memory packets flowing from silos into local JSONL
      const nDots = unified ? 5 : 2;
      for (let k = 0; k < nDots; k++) {
        const u = ((t * (unified ? 0.55 : 0.25) + i * 0.27 + k / nDots) % 1);
        const inv = 1 - u;
        const bx = inv * inv * inv * sx + 3 * inv * inv * u * sx + 3 * inv * u * u * cx + u * u * u * cx;
        const by = inv * inv * inv * (sy + 52) + 3 * inv * inv * u * cy + 3 * inv * u * u * (cy - 20) + u * u * u * (botY - 68);
        ctx.save();
        ctx.fillStyle = s.col;
        ctx.globalAlpha = Math.sin(u * Math.PI) * 0.9;
        ctx.beginPath(); ctx.arc(bx, by, unified ? 5.5 : 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      // Silo box
      frostedCard(sx - 76, sy - 46, 152, 96, 18, {
        fill: 'rgba(255,255,255,0.6)',
        stroke: unified ? s.col : 'rgba(0,0,0,0.14)',
      });
      ctx.save();
      ctx.fillStyle = s.col;
      rrect(sx - 76, sy - 46, 152, 10, 4);
      ctx.fill();
      ctx.fillStyle = palette.ink;
      ctx.font = '600 13.5px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(s.label, sx, sy - 6);
      ctx.fillStyle = 'rgba(18,18,18,0.58)';
      ctx.font = '500 12px Inter, system-ui, sans-serif';
      ctx.fillText(s.count ? `${s.count} sessions` : 'ready', sx, sy + 20);
      ctx.restore();
    });

    // Unified local JSONL ledger at bottom
    const lw = Math.min(areaW * 0.72, 430), lh = 138;
    frostedCard(cx - lw / 2, botY - 68, lw, lh, 22, {
      fill: unified ? 'rgba(255,255,255,0.82)' : 'rgba(255,255,255,0.62)',
      stroke: unified ? palette.mark : 'rgba(0,0,0,0.14)',
      shadow: 0.14,
    });
    ctx.save();
    ctx.fillStyle = palette.mark;
    ctx.font = '700 11.5px "SF Mono", monospace';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('~/.blank/record/ · PLAIN LOCAL JSONL', cx - lw / 2 + 22, botY - 38);

    // Animated verbatim log lines
    const lines = [
      '{"role":"person", "text":"Switch to Claude and finish…"}',
      '{"role":"agent",  "text":"Picked right up with full history."}',
      '{"shown":"preview.mp4", "owned_by":"you"}',
    ];
    lines.forEach((txt, idx) => {
      const pulse = 0.55 + 0.45 * Math.sin(t * 2.2 - idx * 0.8);
      ctx.fillStyle = idx === 0 ? palette.ink : 'rgba(18,18,18,0.62)';
      ctx.globalAlpha = unified ? 0.95 : 0.45 + pulse * 0.25;
      ctx.font = '500 12px "SF Mono", monospace';
      ctx.fillText(txt, cx - lw / 2 + 22, botY - 4 + idx * 24, lw - 44);
    });
    ctx.restore();
  }

  // ---- Scene: scan (real blueprint map of their existing computer folders) ----
  function drawScan(t, dt) {
    drawGrid(0.065);
    const clusters = (sceneData.clusters || []).slice(0, 7);
    const cx = W > 860 ? W * 0.56 : W * 0.5;
    const cy = W > 860 ? H * 0.43 : H * 0.34;

    // Central computer root node (~/)
    frostedCard(cx - 58, cy - 30, 116, 60, 18, { fill: 'rgba(255,255,255,0.82)', stroke: palette.mark });
    ctx.save();
    ctx.fillStyle = palette.ink;
    ctx.font = '700 16px "SF Mono", monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('~/', cx, cy);
    ctx.restore();

    const list = clusters.length ? clusters : [
      { rel: '~/Desktop', items: 14, repos: 0 },
      { rel: '~/Projects', items: 8, repos: 5 },
      { rel: '~/Documents', items: 22, repos: 0 },
      { rel: '~/Downloads', items: 41, repos: 0 },
    ];
    const rx = Math.min(W * 0.32, 340), ry = Math.min(H * 0.24, 200);

    list.forEach((c, i) => {
      const ang = -Math.PI * 0.85 + (i / Math.max(1, list.length - 1)) * Math.PI * 1.45;
      const enter = easeOut((dt - i * 0.08) / 0.55);
      const bob = Math.sin(t * 1.1 + i * 1.4) * 4;
      const nx = cx + Math.cos(ang) * rx * enter;
      const ny = cy + Math.sin(ang) * ry * enter + bob;

      ctx.save();
      ctx.strokeStyle = c.isWorkbench ? palette.accent : 'rgba(18,18,18,0.18)';
      ctx.lineWidth = c.isWorkbench ? 2.4 : 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(nx, ny); ctx.stroke();
      ctx.restore();

      const cw = 166, ch = 66;
      frostedCard(nx - cw / 2, ny - ch / 2, cw, ch, 16, {
        fill: c.isWorkbench ? 'rgba(90,120,255,0.18)' : 'rgba(255,255,255,0.68)',
        stroke: c.isWorkbench ? palette.mark : 'rgba(0,0,0,0.13)',
      });
      ctx.save();
      ctx.fillStyle = palette.ink;
      ctx.font = '650 13.5px "SF Mono", monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(c.rel, nx - cw / 2 + 14, ny - 10, cw - 28);
      ctx.fillStyle = 'rgba(18,18,18,0.62)';
      ctx.font = '500 12px Inter, system-ui, sans-serif';
      const detail = `${c.items} items` + (c.repos ? ` · ${c.repos} git` : '');
      ctx.fillText(detail, nx - cw / 2 + 14, ny + 14, cw - 28);
      ctx.restore();
    });
  }

  // ---- Scene: outputs (live visual comparison of workbench | organize | custom!) ----
  function drawOutputs(t, dt, mode) {
    drawGrid(0.055);
    const leftPad = W > 860 ? 520 : 20;
    const areaW = Math.max(320, W - leftPad - 36);
    const cx = leftPad + areaW * 0.5;
    const cy = H * 0.51;
    const enter = easeOut(dt / 0.5);

    if (mode === 'custom') {
      const boxW = Math.min(areaW * 0.72, 420), boxH = 260;
      frostedCard(cx - boxW / 2, cy - boxH / 2, boxW, boxH, 24, { fill: 'rgba(255,255,255,0.72)', stroke: palette.mark });
      ctx.save();
      ctx.fillStyle = palette.mark;
      ctx.font = '700 12px "SF Mono", monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('YOUR FOLDER RULE', cx - boxW / 2 + 24, cy - boxH / 2 + 34);
      ctx.fillStyle = palette.ink;
      ctx.font = '600 18px "SF Mono", monospace';
      ctx.fillText(sceneData.customDir || '~/projects/<name>/', cx - boxW / 2 + 24, cy - boxH / 2 + 66, boxW - 48);
      const items = ['game-prototype/', 'client-deck/', 'video-edit/', 'automation/'];
      items.forEach((it, i) => {
        const ix = cx - boxW / 2 + 24 + (i % 2) * (boxW * 0.45);
        const iy = cy + 8 + Math.floor(i / 2) * 58;
        frostedCard(ix, iy, boxW * 0.41, 44, 12, { fill: 'rgba(255,255,255,0.85)', shadow: 0.05 });
        ctx.fillStyle = palette.ink;
        ctx.font = '500 13px "SF Mono", monospace';
        ctx.fillText(it, ix + 14, iy + 22);
      });
      ctx.restore();
      return;
    }

    // Workbench vs Organize — 3 clear visual columns: Existing -> ~/workbench -> ~/archive
    const colW = Math.min(areaW * 0.29, 210);
    const gap = Math.min(areaW * 0.045, 28);
    const x1 = cx - colW - gap;
    const x2 = cx;
    const x3 = cx + colW + gap;
    const boxH = Math.min(H * 0.58, 430);
    const top = cy - boxH / 2;

    // Column 1: Existing folders
    frostedCard(x1 - colW / 2, top, colW, boxH, 20, {
      fill: mode === 'organize' ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.62)',
      stroke: 'rgba(0,0,0,0.12)',
    });
    // Column 2: ~/workbench/ (Hero active desk)
    frostedCard(x2 - colW / 2, top - 14, colW, boxH + 28, 22, {
      fill: 'rgba(255,255,255,0.82)',
      stroke: palette.mark,
      shadow: 0.14,
    });
    // Column 3: ~/archive/ (Calm quiet drift)
    frostedCard(x3 - colW / 2, top + 14, colW, boxH - 28, 20, {
      fill: 'rgba(255,255,255,0.46)',
      stroke: 'rgba(0,0,0,0.1)',
    });

    const head = (x, y, title, sub, accent) => {
      ctx.save();
      ctx.fillStyle = accent || palette.ink;
      ctx.font = '700 13px "SF Mono", monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(title, x, y);
      ctx.fillStyle = 'rgba(18,18,18,0.55)';
      ctx.font = '500 11.5px Inter, system-ui, sans-serif';
      ctx.fillText(sub, x, y + 18);
      ctx.restore();
    };
    head(x1, top + 28, 'EXISTING', mode === 'organize' ? 'repos safe · clutter sorted' : 'mapped · untouched');
    head(x2, top + 16, '~/workbench/', 'one folder per thing', palette.mark);
    head(x3, top + 40, '~/archive/', 'quiet 14d · never deleted');

    // Existing folder tiles (Column 1)
    const existItems = [
      { label: 'my-app (.git)', repo: true },
      { label: 'client-site (.git)', repo: true },
      { label: 'loose-demo/', repo: false },
      { label: 'random-notes/', repo: false },
    ];
    existItems.forEach((it, i) => {
      const baseY = top + 76 + i * 64;
      let tx = x1, ty = baseY, alpha = 1;
      if (mode === 'organize' && !it.repo) {
        // Animate loose generated folders gliding cleanly into ~/workbench/!
        const cyc = easeInOut(((t * 0.28 + i * 0.18) % 1));
        tx = lerp(x1, x2, cyc);
        ty = lerp(baseY, top + 220 + (i - 2) * 58, cyc) - Math.sin(cyc * Math.PI) * 26;
      }
      ctx.save();
      ctx.globalAlpha = alpha * enter;
      frostedCard(tx - colW * 0.41, ty, colW * 0.82, 46, 12, {
        fill: it.repo ? 'rgba(255,255,255,0.86)' : 'rgba(90,120,255,0.14)',
        stroke: it.repo ? 'rgba(35,133,81,0.45)' : 'rgba(28,47,176,0.32)',
        shadow: 0.06,
      });
      ctx.fillStyle = palette.ink;
      ctx.font = '500 12px "SF Mono", monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(it.label, tx, ty + 23, colW * 0.74);
      ctx.restore();
    });

    // Active workbench tiles (Column 2) + gentle drift into ~/archive/ (Column 3)
    const activeItems = ['splat-scouts/', 'launch-reel/', 'voice-tool/'];
    activeItems.forEach((name, i) => {
      const y = top + 66 + i * 58;
      frostedCard(x2 - colW * 0.42, y, colW * 0.84, 46, 12, {
        fill: 'rgba(255,255,255,0.92)',
        stroke: 'rgba(28,47,176,0.28)',
        shadow: 0.06,
      });
      ctx.save();
      ctx.fillStyle = palette.mark;
      ctx.beginPath(); ctx.arc(x2 - colW * 0.32, y + 23, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = palette.ink;
      ctx.font = '600 12.5px "SF Mono", monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(name, x2 - colW * 0.24, y + 23, colW * 0.6);
      ctx.restore();
    });

    // Quiet folder drifting smoothly from ~/workbench/ -> ~/archive/
    const driftU = easeInOut((t * 0.24) % 1);
    const dx = lerp(x2, x3, driftU);
    const dy = lerp(top + boxH - 86, top + 100, driftU) - Math.sin(driftU * Math.PI) * 20;
    ctx.save();
    ctx.strokeStyle = 'rgba(18,18,18,0.2)';
    ctx.setLineDash([5, 5]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x2 + colW / 2, cy); ctx.lineTo(x3 - colW / 2, cy); ctx.stroke();
    ctx.restore();

    frostedCard(dx - colW * 0.4, dy, colW * 0.8, 44, 12, {
      fill: 'rgba(255,255,255,0.72)',
      stroke: 'rgba(0,0,0,0.16)',
      shadow: 0.05,
    });
    ctx.save();
    ctx.fillStyle = 'rgba(18,18,18,0.62)';
    ctx.font = '500 12px "SF Mono", monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('oct-prototype/', dx, dy + 22);
    ctx.restore();

    // Archived settled items
    ['old-drafts/', 'aug-sketch/'].forEach((name, i) => {
      const y = top + 168 + i * 58;
      frostedCard(x3 - colW * 0.4, y, colW * 0.8, 44, 12, { fill: 'rgba(255,255,255,0.52)', shadow: 0.03 });
      ctx.save();
      ctx.fillStyle = 'rgba(18,18,18,0.48)';
      ctx.font = '500 12px "SF Mono", monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(name, x3, y + 22);
      ctx.restore();
    });
  }

  // ---- Scene: identity / ready ----
  function drawIdentity(t) {
    drawGrid(0.045);
    const cx = W * 0.5, cy = H * 0.36;
    const breath = 1 + Math.sin(t * 1.4) * 0.03;
    drawBlankTile(cx, cy, 118 * breath, 1);
    ctx.save();
    ctx.fillStyle = palette.ink;
    ctx.font = '500 28px "Inter Tight", Inter, system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(sceneData.name || 'blank', cx, cy + 92);
    ctx.restore();
  }

  function frame(now) {
    const t = now / 1000;
    const dt = (now - sceneStart) / 1000;
    ctx.save();
    ctx.scale(DPR, DPR);
    ctx.clearRect(0, 0, W, H);

    if (scene === 'agents' || scene === 'blank') drawAgents(t, dt);
    else if (scene === 'memory') drawMemory(t, dt);
    else if (scene === 'scan') drawScan(t, dt);
    else if (scene === 'workbench' || scene === 'organize' || scene === 'custom') drawOutputs(t, dt, scene);
    else if (scene === 'identity' || scene === 'ready') drawIdentity(t, dt);

    ctx.restore();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    setScene(name, data = {}) {
      scene = name;
      sceneStart = performance.now();
      sceneData = { ...sceneData, ...data };
    },
    updateData(patch) {
      sceneData = { ...sceneData, ...patch };
    },
    setTheme(themeObj) {
      if (!themeObj) return;
      palette = themeObj;
      document.documentElement.style.setProperty('--ground', themeObj.ground);
      document.documentElement.style.setProperty('--ink', themeObj.ink);
      document.documentElement.style.setProperty('--accent', themeObj.accent);
      document.documentElement.style.setProperty('--accent-mark', themeObj.mark);
    },
  };
}

const stage = createStage(document.getElementById('stage'));
window.blankStage = stage;

// Pure animation kit mode (for agents driving visual walkthroughs directly)
if (KIT_MODE) {
  document.getElementById('ob-top').style.display = 'none';
  document.getElementById('bubble-layer').style.display = 'none';
  stage.setScene(qs.get('scene') || 'workbench', {});
} else {
  runOnboarding();
}

// =============================================================================
// 2. INTERACTIVE FLOATING-BUBBLE ONBOARDING FLOW
// =============================================================================
async function runOnboarding() {
  const card = document.getElementById('ob-card');
  const stepsEl = document.getElementById('ob-steps');
  const skipBtn = document.getElementById('ob-skip');

  const STEPS = ['agents', 'memory', 'scan', 'outputs', 'identity'];
  const state = {
    step: 0,
    harnesses: [],
    selectedAgents: new Set(),
    signingIn: null,
    memory: { totalNew: 0, totalExisting: 0, byHarness: {} },
    memoryUnified: false,
    importing: false,
    otherTools: false,
    scan: { clusters: [], totalRepos: 0, totalItems: 0 },
    outputMode: 'workbench',
    autoTidy: true,
    customDir: '~/projects',
    name: '',
    theme: 'stock',
    saving: false,
  };

  async function fetchState() {
    const res = await fetch('/onboarding/state', { headers: auth() });
    if (!res.ok) return;
    const d = await res.json();
    state.harnesses = d.harnesses || [];
    for (const h of state.harnesses) {
      if (h.signedIn) state.selectedAgents.add(h.id);
    }
    state.memory = d.memory || state.memory;
    state.scan = d.scan || state.scan;
    if (d.identity?.name && d.identity.name !== 'blank') state.name = d.identity.name;
  }

  async function pollHarnesses() {
    const list = await fetch('/harnesses', { headers: auth() }).then(r => r.ok ? r.json() : null, () => null);
    if (!list) return;
    state.harnesses = list;
    for (const h of list) {
      if (h.signedIn) state.selectedAgents.add(h.id);
    }
    if (STEPS[state.step] === 'agents') render();
  }

  function renderSteps() {
    stepsEl.replaceChildren(...STEPS.map((name, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ob-dot' + (i === state.step ? ' active' : i < state.step ? ' done' : '');
      b.title = name;
      b.onclick = () => { state.step = i; render(); };
      return b;
    }));
  }

  function setCardPos(posClass) {
    card.className = `ob-card ${posClass}`;
  }

  function stageHarnessData() {
    const cols = { claude: '#D97757', codex: '#121212', antigravity: '#1C2FB0' };
    return (state.harnesses.length ? state.harnesses : [
      { id: 'claude', installed: true, signedIn: false },
      { id: 'codex', installed: true, signedIn: false },
      { id: 'antigravity', installed: true, signedIn: false },
    ]).map(h => ({
      id: h.id,
      label: harnessName(h.id),
      connected: Boolean(h.signedIn && state.selectedAgents.has(h.id)),
      color: cols[h.id] || '#1C2FB0',
    }));
  }

  function render() {
    renderSteps();
    const cur = STEPS[state.step];

    if (cur === 'agents') {
      setCardPos('pos-center');
      stage.setScene('agents', { harnesses: stageHarnessData() });

      const signedCount = state.harnesses.filter(h => h.signedIn).length;
      card.innerHTML = `
        <div class="ob-kicker"><span class="pip"></span> Welcome to blank</div>
        <h1>Connect your agents</h1>
        <p class="lead">${signedCount
          ? 'Your existing logins on this computer are ready — no keys or passwords to copy. Pick the agents you want connected.'
          : 'blank works through the coding agents installed on this computer using your own subscriptions. Sign in to at least one to begin.'}</p>
        <div class="agent-list" id="agent-list"></div>
        <div id="signin-slot"></div>
        <div class="ob-actions">
          <span class="ob-note" style="margin:0;">blank never sees a password or token.</span>
          <button class="ob-btn primary" id="next-btn" ${signedCount ? '' : 'disabled'}>Begin →</button>
        </div>
      `;

      const listEl = card.querySelector('#agent-list');
      const slotEl = card.querySelector('#signin-slot');

      for (const h of state.harnesses) {
        const row = document.createElement('button');
        row.type = 'button';
        const isConn = h.signedIn && state.selectedAgents.has(h.id);
        row.className = 'agent-row' + (isConn ? ' connected' : '');
        const sub = !h.installed ? 'Not installed yet'
          : h.signedIn ? `${h.plan ? h.plan + ' · ' : ''}Already signed in on this computer`
          : 'Click to sign in';
        const pill = !h.installed ? 'Install' : isConn ? 'Connected ✓' : h.signedIn ? 'Connect' : 'Sign in';
        row.append(mark(h.id));
        const info = document.createElement('div');
        info.className = 'info';
        info.innerHTML = `<div class="name">${harnessName(h.id)}</div><div class="sub">${sub}</div>`;
        const tag = document.createElement('span');
        tag.className = 'pill';
        tag.textContent = pill;
        row.append(info, tag);

        row.onclick = async () => {
          if (!h.installed) {
            slotEl.innerHTML = `<div class="signin-box">Install <b>${harnessName(h.id)}</b> first, or connect another agent you already have.</div>`;
            return;
          }
          if (h.signedIn) {
            if (state.selectedAgents.has(h.id) && state.selectedAgents.size > 1) state.selectedAgents.delete(h.id);
            else state.selectedAgents.add(h.id);
            render();
            return;
          }
          // Kick off blank's built-in sign-in flow right here
          slotEl.innerHTML = `<div class="signin-box">Starting ${harnessName(h.id)} sign-in…</div>`;
          const r = await fetch('/signin', {
            method: 'POST', headers: { ...auth(), 'content-type': 'application/json' },
            body: JSON.stringify({ harness: h.id }),
          }).then(x => x.json()).catch(() => ({ error: 'Could not reach server.' }));
          if (r.error) {
            slotEl.innerHTML = `<div class="signin-box">${r.error}</div>`;
            return;
          }
          await pollHarnesses();
          const updated = state.harnesses.find(x => x.id === h.id);
          if (updated?.signin?.url) {
            slotEl.innerHTML = `<div class="signin-box">
              Open <a href="${updated.signin.url}" target="_blank" rel="noopener">sign-in page</a>${updated.signin.code ? ` and enter <code>${updated.signin.code}</code>` : ''}.
              ${updated.signin.paste ? `<input class="ob-input" id="paste-code" placeholder="Paste the code here and press Enter">` : ''}
            </div>`;
            const inp = slotEl.querySelector('#paste-code');
            if (inp) inp.onkeydown = async e => {
              if (e.key !== 'Enter' || !inp.value.trim()) return;
              await fetch('/signin', {
                method: 'POST', headers: { ...auth(), 'content-type': 'application/json' },
                body: JSON.stringify({ harness: h.id, code: inp.value.trim() }),
              });
              setTimeout(pollHarnesses, 900);
            };
            const poll = setInterval(async () => {
              await pollHarnesses();
              if (state.harnesses.find(x => x.id === h.id)?.signedIn) clearInterval(poll);
            }, 2500);
          }
        };
        listEl.append(row);
      }

      card.querySelector('#next-btn').onclick = () => { state.step = 1; render(); };
      return;
    }

    if (cur === 'memory') {
      setCardPos('pos-right');
      stage.setScene('memory', { byHarness: state.memory.byHarness, unified: state.memoryUnified });

      const foundNew = state.memory.totalNew || 0;
      const existing = state.memory.totalExisting || 0;
      const summaryLine = state.memoryUnified
        ? 'Your conversation history is now unified in ~/.blank/record/ — plain local JSONL owned by you.'
        : foundNew > 0
          ? `Found <b>${foundNew}</b> past sessions across your agents${existing ? ` (${existing} already unified)` : ''}. Bring them into one private local memory so any agent can search them — without touching the originals.`
          : existing > 0
            ? `<b>${existing}</b> past sessions are already unified in your local memory. Everything new stays here too.`
            : 'Every conversation you have in blank is saved as plain local JSONL in ~/.blank/ — switch labs anytime without losing context.';

      card.innerHTML = `
        <div class="ob-kicker"><span class="pip"></span> Step 1 · Own your memory</div>
        <h1>One memory across every lab</h1>
        <p class="lead">${summaryLine}</p>
        ${foundNew > 0 && !state.memoryUnified ? `
          <div class="choice-list">
            <button type="button" class="choice-card selected" id="unify-now">
              <div class="c-head"><span class="c-title">Unify ${foundNew} past sessions now</span><span class="c-tag">Non-destructive</span></div>
              <div class="c-desc">Copies verbatim prompts and replies into ~/.blank/record/. Original agent stores stay untouched.</div>
            </button>
          </div>
        ` : ''}
        ${state.importing ? '<div class="ob-status">Unifying sessions into ~/.blank/record/…</div>' : ''}
        <label class="ob-check">
          <input type="checkbox" id="other-tools" ${state.otherTools ? 'checked' : ''}>
          <span>I also want to import history from ChatGPT, Claude.ai, Cursor, or another tool afterwards</span>
        </label>
        <div class="ob-actions">
          <button class="ob-btn subtle" id="back-btn">← Back</button>
          <button class="ob-btn primary" id="next-btn">${foundNew > 0 && !state.memoryUnified ? 'Skip for now →' : 'Continue →'}</button>
        </div>
      `;

      const unifyBtn = card.querySelector('#unify-now');
      if (unifyBtn) {
        unifyBtn.onclick = async () => {
          state.importing = true;
          render();
          const res = await fetch('/onboarding/import', { method: 'POST', headers: auth() }).then(r => r.json()).catch(() => null);
          state.importing = false;
          state.memoryUnified = true;
          if (res) state.memory.totalExisting = (state.memory.totalExisting || 0) + (res.imported || 0);
          state.memory.totalNew = 0;
          render();
        };
      }
      card.querySelector('#other-tools').onchange = e => { state.otherTools = e.target.checked; };
      card.querySelector('#back-btn').onclick = () => { state.step = 0; render(); };
      card.querySelector('#next-btn').onclick = () => { state.step = 2; render(); };
      return;
    }

    if (cur === 'scan') {
      setCardPos('pos-bottom-left');
      stage.setScene('scan', { clusters: state.scan.clusters });

      const nClusters = state.scan.clusters.length;
      const nRepos = state.scan.totalRepos;
      card.innerHTML = `
        <div class="ob-kicker"><span class="pip"></span> Step 2 · Your computer</div>
        <h1>Here’s what’s already here</h1>
        <p class="lead">${nClusters
          ? `We scanned your home folder read-only and spotted <b>${nClusters}</b> active areas${nRepos ? ` including <b>${nRepos}</b> git repositories` : ''}. Nothing has been moved or touched.`
          : 'Your home folder looks clean and ready. Let’s set up one simple rule so every project, script, game, and animation stays organized.'}</p>
        <div class="ob-actions">
          <button class="ob-btn subtle" id="back-btn">← Back</button>
          <button class="ob-btn primary" id="next-btn">Choose how outputs live →</button>
        </div>
      `;
      card.querySelector('#back-btn').onclick = () => { state.step = 1; render(); };
      card.querySelector('#next-btn').onclick = () => { state.step = 3; render(); };
      return;
    }

    if (cur === 'outputs') {
      setCardPos('pos-left');
      stage.setScene(state.outputMode, { customDir: state.customDir });

      const modes = [
        {
          id: 'workbench',
          title: 'Workbench + Auto-Archive',
          tag: 'Recommended',
          desc: 'Leave existing messy folders safely mapped in place. Every new creation gets one flat folder in ~/workbench/<name>/, and quiet ones drift calmly to ~/archive/.',
        },
        {
          id: 'organize',
          title: 'Organize my existing chaos',
          tag: 'Agent-guided',
          desc: 'Start with ~/workbench/ AND open a guided agent right after setup to review your messy folders, keep live git repos safe, and propose a clean move plan before touching anything.',
        },
        {
          id: 'custom',
          title: 'Keep my own folder system',
          tag: 'Custom',
          desc: 'Tell blank’s agents exactly where you want new code, media, and projects saved.',
        },
      ];

      card.innerHTML = `
        <div class="ob-kicker"><span class="pip"></span> Step 3 · Outputs & creations</div>
        <h1>Organize everything you make</h1>
        <p class="lead">Hover or click an option to watch how your computer stays calm as you create.</p>
        <div class="choice-list" id="mode-list"></div>
        <div id="mode-extra"></div>
        <div class="ob-actions">
          <button class="ob-btn subtle" id="back-btn">← Back</button>
          <button class="ob-btn primary" id="next-btn">Continue →</button>
        </div>
      `;

      const listEl = card.querySelector('#mode-list');
      const extraEl = card.querySelector('#mode-extra');

      for (const m of modes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'choice-card' + (state.outputMode === m.id ? ' selected' : '');
        b.innerHTML = `<div class="c-head"><span class="c-title">${m.title}</span><span class="c-tag">${m.tag}</span></div><div class="c-desc">${m.desc}</div>`;
        b.onmouseenter = () => stage.setScene(m.id, { customDir: state.customDir });
        b.onmouseleave = () => stage.setScene(state.outputMode, { customDir: state.customDir });
        b.onclick = () => { state.outputMode = m.id; render(); };
        listEl.append(b);
      }

      if (state.outputMode === 'custom') {
        extraEl.innerHTML = `<input class="ob-input" id="custom-dir" value="${state.customDir.replace(/"/g, '&quot;')}" placeholder="~/projects">`;
        extraEl.querySelector('#custom-dir').oninput = e => {
          state.customDir = e.target.value;
          stage.updateData({ customDir: state.customDir });
        };
      } else {
        extraEl.innerHTML = `
          <label class="ob-check">
            <input type="checkbox" id="auto-tidy" ${state.autoTidy ? 'checked' : ''}>
            <span>Automatically drift folders quiet for 14+ days into ~/archive/ (never delete)</span>
          </label>`;
        extraEl.querySelector('#auto-tidy').onchange = e => { state.autoTidy = e.target.checked; };
      }

      card.querySelector('#back-btn').onclick = () => { state.step = 2; render(); };
      card.querySelector('#next-btn').onclick = () => { state.step = 4; render(); };
      return;
    }

    if (cur === 'identity') {
      setCardPos('pos-bottom');
      const curTheme = THEMES.find(x => x.id === state.theme) || THEMES[0];
      stage.setTheme(curTheme);
      stage.setScene('identity', { name: state.name || 'blank' });

      card.innerHTML = `
        <div class="ob-kicker"><span class="pip"></span> Step 4 · Make it yours</div>
        <h1>Ready when you are</h1>
        <p class="lead">Give your system a name or colour if you like — you can reshape anything later just by asking.</p>
        <input class="ob-input" id="sys-name" value="${state.name.replace(/"/g, '&quot;')}" placeholder="Name (default: blank)">
        <div class="swatches" id="swatches"></div>
        <div class="ob-actions">
          <button class="ob-btn subtle" id="back-btn">← Back</button>
          <button class="ob-btn primary" id="finish-btn" ${state.saving ? 'disabled' : ''}>${state.saving ? 'Setting up…' : 'Open blank →'}</button>
        </div>
      `;

      const swEl = card.querySelector('#swatches');
      for (const th of THEMES) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch' + (state.theme === th.id ? ' selected' : '');
        b.innerHTML = `<span class="sw-dot" style="background:${th.ground};box-shadow:inset 0 0 0 3px ${th.accent}"></span>${th.label}`;
        b.onclick = () => { state.theme = th.id; render(); };
        swEl.append(b);
      }
      card.querySelector('#sys-name').oninput = e => {
        state.name = e.target.value;
        stage.updateData({ name: state.name.trim() || 'blank' });
      };
      card.querySelector('#back-btn').onclick = () => { state.step = 3; render(); };
      card.querySelector('#finish-btn').onclick = async () => {
        state.saving = true;
        render();
        const res = await fetch('/onboarding/apply', {
          method: 'POST',
          headers: { ...auth(), 'content-type': 'application/json' },
          body: JSON.stringify({
            mode: state.outputMode,
            autoTidy: state.autoTidy,
            customDir: state.customDir,
            otherTools: state.otherTools,
            name: state.name,
            theme: state.theme,
          }),
        }).then(r => r.json()).catch(() => ({ ok: true }));

        if (res?.starterPrompt) {
          sessionStorage.setItem('blank.starterPrompt', res.starterPrompt);
          const firstAgent = [...state.selectedAgents][0] || state.harnesses.find(h => h.signedIn)?.id || '';
          if (firstAgent) sessionStorage.setItem('blank.starterHarness', firstAgent);
        }
        location.href = '/';
      };
    }
  }

  skipBtn.onclick = async () => {
    await fetch('/onboarding/skip', { method: 'POST', headers: auth() }).catch(() => {});
    location.href = '/';
  };

  // Start literally blank for a calm half-second breath, then glide in!
  stage.setScene('blank', {});
  await fetchState();
  setTimeout(() => render(), 240);
}
