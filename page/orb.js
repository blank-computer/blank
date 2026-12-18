// Live voice circle: a rock-steady circle whose outer edge never wobbles, filled with soft drifting cobalt-blue and
// ice-white mist/fog inside (like ChatGPT Voice). It is mounted only while Live is on (at rest the dock shows a CSS
// bead instead); listening or speaking, the clouds inside swirl, brighten, and billow to both the mic and Live's voice.
// WebGL where available, layered 2D soft-cloud fallback otherwise; respects prefers-reduced-motion.

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (from, to, dt, up, down) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));

function listener(analyser) {
  if (!analyser) return null;
  try {
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.25;
    const time = new Float32Array(analyser.fftSize);
    return () => {
      analyser.getFloatTimeDomainData(time);
      let sum = 0;
      for (let i = 0; i < time.length; i++) sum += time[i] * time[i];
      const rms = Math.sqrt(sum / Math.max(1, time.length));
      const db = 20 * Math.log10(rms + 1e-6);
      return clamp01((db + 48) / 36);
    };
  } catch { return null; }
}

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uDrift;
uniform float uEnergy;
uniform float uActive;
uniform float uSpeak;
uniform float uCalm;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float edge = 1.0 - smoothstep(0.955, 0.995, r);
  if (edge <= 0.001) discard;

  // Subtle spherical lens curvature inside the still circle
  float z = sqrt(max(0.0, 1.0 - r * r * 0.72));
  vec2 sp = p / (0.62 + 0.38 * z);

  float t = uCalm > 0.5 ? 0.0 : uDrift;
  float turb = 0.85 + uActive * 0.35 + uEnergy * 1.15;

  // Two-pass domain-warped mist/fog clouds
  vec2 q = vec2(
    fbm(sp * 1.45 + vec2(t * 0.28, -t * 0.21)),
    fbm(sp * 1.45 + vec2(-t * 0.24 + 3.4, t * 0.31 + 1.8))
  );
  vec2 w = vec2(
    fbm(sp * 1.85 + 1.45 * turb * q + vec2(t * 0.36, t * 0.24)),
    fbm(sp * 1.85 + 1.45 * turb * q + vec2(-t * 0.31 + 5.2, -t * 0.27 + 2.6))
  );
  float mist = fbm(sp * 1.7 + 1.35 * w - vec2(0.0, t * 0.22));
  float wisps = smoothstep(0.26, 0.82, mist + uEnergy * 0.14);
  float core = smoothstep(0.48, 0.92, mist * 0.85 + length(w) * 0.28 + uSpeak * 0.12);

  // Luminous cobalt & backlit cloud palette
  vec3 deep  = vec3(0.165, 0.255, 0.785); // rich cobalt depth
  vec3 mid   = vec3(0.392, 0.502, 0.980); // blank cobalt #6480FA
  vec3 sky   = vec3(0.680, 0.765, 1.000); // airy periwinkle mist
  vec3 cloud = vec3(0.955, 0.972, 1.000); // soft white fog highlight

  vec3 col = mix(deep, mid, smoothstep(0.12, 0.62, mist + 0.12 * (1.0 - r)));
  col = mix(col, sky, wisps * (0.68 + 0.22 * uActive));
  col = mix(col, cloud, core * (0.58 + 0.34 * uEnergy + 0.14 * uSpeak));

  // Soft top-left diffuse bloom & crisp spherical rim shading
  float light = clamp(1.0 - length(p - vec2(-0.32, -0.34)) * 0.72, 0.0, 1.0);
  col += vec3(0.11, 0.13, 0.18) * light * (0.55 + 0.35 * uEnergy);
  float rim = smoothstep(0.68, 0.98, r);
  col = mix(col, mix(deep, sky, 0.35 + 0.25 * light), rim * 0.36);

  // Subtle top specular inner ring for clean glass depth
  float spec = smoothstep(0.84, 0.96, r) * smoothstep(0.25, -0.65, p.y) * 0.28;
  col += vec3(1.0) * spec;

  gl_FragColor = vec4(col * edge, edge);
}`;

export function createOrb(button) {
  const canvas = document.createElement('canvas');
  canvas.className = 'orb-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  button.append(canvas);

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let gl = null, prog = null, u = null, ctx2d = null, kind = '2d';
  let mic = null, voice = null, muted = false, mode = 'idle';
  let energy = 0, active = 0, speak = 0, drift = Math.random() * 40;
  let visible = true, raf = 0, last = performance.now() / 1000, drawn = 0, dead = false;
  // Its size, kept (read once, then told when it changes): nothing is measured per frame.
  let size = 0;
  const ro = new ResizeObserver(entries => { const w = entries.at(-1).contentRect.width; if (w) size = Math.round(w); });
  ro.observe(canvas);

  function setupGL() {
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false });
      if (!gl) return false;
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { gl.deleteShader(s); return null; }
        return s;
      };
      const vs = compile(gl.VERTEX_SHADER, VERT), fs = compile(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      prog = gl.createProgram();
      gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      u = {
        time: gl.getUniformLocation(prog, 'uTime'),
        drift: gl.getUniformLocation(prog, 'uDrift'),
        energy: gl.getUniformLocation(prog, 'uEnergy'),
        active: gl.getUniformLocation(prog, 'uActive'),
        speak: gl.getUniformLocation(prog, 'uSpeak'),
        calm: gl.getUniformLocation(prog, 'uCalm'),
      };
      kind = 'webgl';
      return true;
    } catch { return false; }
  }

  function setup() {
    if (!setupGL()) {
      ctx2d = canvas.getContext('2d');
      kind = '2d';
    }
    canvas.addEventListener('webglcontextlost', e => { if (dead) return; e.preventDefault(); gl = null; ctx2d = canvas.getContext('2d'); kind = '2d'; });
  }

  function sizeCanvas() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const px = Math.round(Math.max(16, size || 34) * dpr);
    if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
    return px;
  }

  function step(dt) {
    const mLvl = muted ? 0 : (mic?.() ?? 0);
    const vLvl = voice?.() ?? 0;
    const raw = Math.max(mLvl, vLvl);
    const liveOn = mode !== 'idle' ? 1 : 0;
    const isSpeaking = mode === 'speaking' || vLvl > 0.08 ? 1 : 0;
    energy = ease(energy, liveOn ? Math.max(raw, mode === 'connecting' ? 0.22 : 0.08) : 0, dt, 0.06, 0.22);
    active = ease(active, liveOn, dt, 0.25, 0.45);
    speak = ease(speak, isSpeaking, dt, 0.12, 0.35);
    // Mist drifts slowly at rest, speeds up fluidly when Live is active or talking
    const speed = 0.55 + active * 0.65 + energy * 2.6 + speak * 0.7;
    drift += dt * speed;
  }

  function draw2d(px) {
    if (!ctx2d) return;
    const c = ctx2d, r = px / 2;
    c.clearRect(0, 0, px, px);
    c.save();
    c.beginPath(); c.arc(r, r, r - 1, 0, Math.PI * 2); c.clip();
    const base = c.createRadialGradient(r * 0.7, r * 0.65, r * 0.1, r, r, r * 1.15);
    base.addColorStop(0, '#8BA3FF');
    base.addColorStop(0.55, '#5472F5');
    base.addColorStop(1, '#2940BA');
    c.fillStyle = base;
    c.fillRect(0, 0, px, px);
    // Soft drifting mist puffs clipped strictly inside the circle
    const puffs = [
      { a: 0.7, b: 0.5, rad: 0.78, col: `rgba(244, 247, 255, ${0.42 + energy * 0.32})` },
      { a: -0.9, b: 0.8, rad: 0.72, col: `rgba(176, 196, 255, ${0.45 + active * 0.22})` },
      { a: 1.3, b: -0.6, rad: 0.66, col: `rgba(235, 242, 255, ${0.32 + speak * 0.3})` },
    ];
    puffs.forEach((pf, i) => {
      const ang = drift * (0.45 + i * 0.18) + i * 2.1;
      const cx = r + Math.cos(ang * pf.a) * r * (0.34 + energy * 0.14);
      const cy = r + Math.sin(ang * pf.b) * r * (0.34 + energy * 0.14);
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, r * pf.rad);
      g.addColorStop(0, pf.col);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, px, px);
    });
    c.restore();
  }

  function draw(t) {
    const px = sizeCanvas();
    const calm = reduce.matches ? 1 : 0;
    if (kind === 'webgl' && gl && prog) {
      gl.viewport(0, 0, px, px);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(u.time, t % 1000);
      gl.uniform1f(u.drift, drift % 4000);
      gl.uniform1f(u.energy, calm ? 0 : energy);
      gl.uniform1f(u.active, active);
      gl.uniform1f(u.speak, speak);
      gl.uniform1f(u.calm, calm);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      draw2d(px);
    }
    if (!drawn++) button.classList.add('orb-ready');
  }

  function tick(now) {
    raf = 0;
    if (!visible || !button.isConnected) return;
    const t = now / 1000, dt = Math.min(0.1, Math.max(0, t - last));
    const quiet = mode === 'idle' && energy < 0.01;
    if (!(quiet && dt < 1 / 32)) { last = t; step(dt); draw(t); }
    raf = requestAnimationFrame(tick);
  }
  const wake = () => { if (!raf && visible) { last = performance.now() / 1000; raf = requestAnimationFrame(tick); } };
  const io = new IntersectionObserver(entries => { visible = entries.at(-1).isIntersecting; wake(); });
  io.observe(button);

  setup();
  button.dataset.orb = kind;
  wake();

  return {
    listen(next) { mic = listener(next?.mic); voice = listener(next?.voice); muted = Boolean(next?.muted); wake(); },
    mute(on) { muted = Boolean(on); },
    mode(next) { if (next !== mode) { mode = next; wake(); } },
    state: () => ({ kind, mode, drawn, level: +energy.toFixed(3), speaking: +speak.toFixed(2) }),
    // Taken down when Live ends: its frames stop, its GL context is given back and its canvas goes.
    destroy() {
      dead = true; visible = false;
      cancelAnimationFrame(raf); raf = 0;
      io.disconnect(); ro.disconnect();
      try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
      gl = null; ctx2d = null;
      canvas.remove();
      button.classList.remove('orb-ready');
      delete button.dataset.orb;
    },
  };
}
