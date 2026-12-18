// The Live orb: Kinso's molten orb (its drawing's "Molten" look, moved by its whole body's springs and its ears, ported
// whole) in blank's cobalt, as the dashboard dock's centre button: the one orb, no second one in the middle when it is
// tapped; this one moves (his word, 18 Dec). At rest it breathes and its metal drifts. While Live is on it follows the
// voices it hears (the person's microphone and Live's own, through their AnalyserNodes): louder is larger, a voice's
// weight swells it, its vowels roll waves over it, each syllable sends a wave through it, a sibilant shimmers it, and it
// settles in the pauses. A press wobbles it. WebGL where there is WebGL, a plain canvas painting where there is not;
// under Reduce Motion it is a still ball and only its light follows the voice. It is a ball with either corners
// (Settings), as the usage ring is.

const TAU = Math.PI * 2;
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth01 = x => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const easeTo = (from, to, dt, up, down) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));
const easeBack = t => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
const easeInOut = t => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const vec3 = h => `vec3(${hex(h).map(v => v.toFixed(4)).join(', ')})`;

// Molten's metal in cobalt: its bands along the studio's gradient line, deep and pale in turn as Kinso's oranges were
// (light for light), the accent (#6480FA) its middle and the deep blue (#1929A2) under its horizon.
const DEEP = '#2C45D2';
const BANDS = [[0, '#3955E3'], [.22, '#A8B8FF'], [.42, '#4A66EC'], [.62, '#B9C6FF'], [.82, '#3F5CE8'], [1, '#6480FA']];
const PALE = '#D9E0FF', KEY = '#C3CEFF', UNDER = '#2234B4';
// Its size and motion in the dock: radius at rest as a share of its canvas, how much the voice grows it and its breath
// at rest swings it. At rest it is Kinso's own; while Live is on, and the more as a voice comes in, its swells, waves and
// rings grow toward AMP times Kinso's (the dock's orb is a fifth the size of the desktop's, so they would not otherwise
// be seen).
const REST = .23, SWELL = .16, BREATH = .028, AMP = 2;

// ---- the ears (voice.mjs): a frame of sound as its loudness, three bands and eight finer ones, 0..1 ----
const BANDS_HZ = { low: [70, 350], mid: [350, 2500], high: [4000, 11000] };
const SPECTRUM = [80, 150, 280, 520, 950, 1750, 3200, 6000, 11000];
const RANGE = { rms: [-46, -8], low: [-50, -14], mid: [-54, -20], high: [-60, -28], tilt: [2, 16],
  bands: [[-64, -23], [-57, -18], [-57, -22], [-61, -25], [-60, -28], [-60, -31], [-62, -33], [-75, -38]], bright: [1.2, 5.6] };
const FOLLOW = { level: [.035, .17], weight: [.11, .5], mid: [.03, .13], hiss: [.02, .11], rest: [1.4, .25], quiet: .06 };
const ONSET = { rise: .16, floor: .3, gap: .12, tau: .12, keep: 6, life: 1.6 };
const scale = (db, [lo, hi]) => clamp01((db - lo) / (hi - lo));
const smoothstep = (a, b, x) => smooth01((x - a) / (b - a));

function measure(time, db, rate) {
  let sum = 0;
  for (let i = 0; i < time.length; i++) sum += time[i] * time[i];
  const out = { rms: 10 * Math.log10(sum / Math.max(1, time.length) + 1e-12) }, size = db.length * 2;
  for (const name of ['low', 'mid', 'high']) {
    const [a, b] = BANDS_HZ[name], from = Math.max(1, Math.ceil(a * size / rate)), to = Math.min(db.length - 1, Math.floor(b * size / rate));
    let power = 0;
    for (let k = from; k <= to; k++) if (Number.isFinite(db[k])) power += 10 ** (db[k] / 10);
    out[name] = 10 * Math.log10(power + 1e-12);
  }
  out.bands = new Array(SPECTRUM.length - 1).fill(0);
  for (let b = 0; b < SPECTRUM.length - 1; b++) {
    const from = Math.max(1, Math.ceil(SPECTRUM[b] * size / rate)), to = Math.min(db.length - 1, Math.ceil(SPECTRUM[b + 1] * size / rate) - 1);
    let power = 0;
    for (let k = from; k <= to; k++) if (Number.isFinite(db[k])) power += 10 ** (db[k] / 10);
    out.bands[b] = 10 * Math.log10(power + 1e-12);
  }
  return out;
}
function normalise(m) {
  const level = scale(m.rms, RANGE.rms);
  return { level, low: scale(m.low, RANGE.low), mid: scale(m.mid, RANGE.mid), high: scale(m.high, RANGE.high),
    sib: smoothstep(RANGE.tilt[0], RANGE.tilt[1], m.high - m.mid) * smoothstep(-58, -44, m.high),
    bands: m.bands.map((db, i) => scale(db, RANGE.bands[i])) };
}
// An analyser's frame now, normalised (read as Kinso's ears read: a fine spectrum, unsmoothed, the full range of dB);
// null without one.
function listener(analyser) {
  if (!analyser) return null;
  try {
    analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0; analyser.minDecibels = -120; analyser.maxDecibels = 0;
    const time = new Float32Array(analyser.fftSize), db = new Float32Array(analyser.frequencyBinCount), rate = analyser.context.sampleRate;
    return () => {
      analyser.getFloatTimeDomainData(time); analyser.getFloatFrequencyData(db);
      return normalise(measure(time, db, rate));
    };
  } catch { return null; }
}
// Two voices heard at once (the person's and Live's): the louder of each reading.
const louder = (a, b) => (!a ? b : !b ? a : { level: Math.max(a.level, b.level), low: Math.max(a.low, b.low), mid: Math.max(a.mid, b.mid),
  high: Math.max(a.high, b.high), sib: Math.max(a.sib, b.sib), bands: a.bands.map((v, i) => Math.max(v, b.bands[i])) });

// What the orb draws from the frames: level, weight, mid, hiss, rest, and a ripple for each syllable's onset.
function follow() {
  const s = { level: 0, weight: 0, mid: 0, hiss: 0, rest: 1, quiet: 9, ripples: [], onset: -9, vowels: 0, armed: true };
  const ease = (from, to, dt, [up, down]) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));
  return {
    state: s,
    step(raw, dt, t) {
      const r = raw ?? { level: 0, low: 0, mid: 0, high: 0, sib: 0 };
      s.level = ease(s.level, r.level, dt, FOLLOW.level);
      s.weight = ease(s.weight, Math.max(r.low, r.level * .8), dt, FOLLOW.weight);
      s.mid = ease(s.mid, r.mid, dt, FOLLOW.mid);
      s.hiss = ease(s.hiss, r.sib, dt, FOLLOW.hiss);
      s.quiet = s.level < FOLLOW.quiet ? s.quiet + dt : 0;
      s.rest = ease(s.rest, s.quiet > .3 ? 1 : 0, dt, s.quiet > .3 ? [FOLLOW.rest[0], FOLLOW.rest[0]] : [FOLLOW.rest[1], FOLLOW.rest[1]]);
      const jump = r.mid - s.vowels;
      s.vowels += (r.mid - s.vowels) * (1 - Math.exp(-dt / ONSET.tau));
      if (jump < ONSET.rise * .4) s.armed = true;
      if (s.armed && jump > ONSET.rise && r.mid > ONSET.floor && t - s.onset > ONSET.gap) {
        s.onset = t; s.armed = false; s.ripples.unshift({ t, strength: clamp01(jump * 1.6 + r.level * .35) });
        s.ripples.length = Math.min(s.ripples.length, ONSET.keep);
      }
      while (s.ripples.length && t - s.ripples.at(-1).t > ONSET.life) s.ripples.pop();
      return s;
    },
  };
}

// ---- the body (orb-sync.mjs): damped springs, so the metal has mass and rings a little ----
const BODY = { size: [3.2, .5], swell: [1.7, .34], gain: .075, rest: .016, waves: [.035, .16], wave: .018, speed: 7, shimmer: .0012, kick: .55, turn: [.08, .32], pitch: .05 };
const spring = (x, v, target, [hz, damping], dt) => {
  const w = TAU * hz, n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
  for (let i = 0; i < n; i++) { v += (w * w * (target - x) - 2 * damping * w * v) * h; x += v * h; }
  return [x, v];
};
const fract = x => x - Math.floor(x);
const landing = t => ({ angle: fract(t * 4.3891) * TAU - Math.PI, polar: .45 + .6 * fract(t * 2.7183 + .31) });
function createBody(c = BODY) {
  const b = { size: 0, sv: 0, a: c.rest, av: 0, b: 0, bv: 0, l3: 0, l3v: 0, waves: 0, colour: .5, phase: 0, shimmer: 0, yaw: .9 + Math.random() * 3, roll: .4, kicks: 0 };
  const out = { size: 0, modes: [c.rest, 0, 0, 0], wave: [0, .5, 0, 0], rot: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const Y = [1, 0, 0, 0, 1, 0, 0, 0, 1], X = Y.slice(), Z = Y.slice(), XY = Y.slice();
  const mul = (A, B, dest) => {
    for (let col = 0; col < 9; col += 3) for (let r = 0; r < 3; r++) dest[col + r] = A[r] * B[col] + A[3 + r] * B[col + 1] + A[6 + r] * B[col + 2];
  };
  return {
    state: out,
    step(d, dt, kicks = []) {
      const on = clamp01(d.speaking ?? 0), swell = clamp01(d.swell) * c.gain;
      for (const k of kicks) {
        const push = clamp01(k.strength) * c.kick, side = ++b.kicks % 2 ? 1 : -1;
        b.av -= push; b.bv += push * .6 * side; b.l3v += push * .45 * -side;
      }
      [b.size, b.sv] = spring(b.size, b.sv, clamp01(d.size), c.size, dt);
      [b.a, b.av] = spring(b.a, b.av, c.rest + swell, c.swell, dt);
      [b.b, b.bv] = spring(b.b, b.bv, (c.rest * .7 + swell * .55) * Math.sin(b.yaw * 1.7), c.swell, dt);
      [b.l3, b.l3v] = spring(b.l3, b.l3v, (c.rest * .5 + swell * .4 + clamp01(d.waves) * c.gain * .25) * Math.cos(b.yaw * 1.3 + 1), c.swell, dt);
      b.waves = easeTo(b.waves, clamp01(d.waves) * c.wave, dt, c.waves[0], c.waves[1]);
      b.colour = easeTo(b.colour, clamp01(d.colour ?? .5), dt, .08, .08);
      b.phase += dt * c.speed * (.2 + .8 * clamp01(d.size));
      b.shimmer = easeTo(b.shimmer, clamp01(d.shimmer) * c.shimmer, dt, .015, .09);
      b.yaw += dt * (c.turn[0] + (c.turn[1] - c.turn[0]) * on); b.roll += dt * .61 * (c.turn[0] + (c.turn[1] - c.turn[0]) * on);
      const tilt = .5 * Math.sin(b.yaw * .41 + .7), cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), cx = Math.cos(tilt), sx = Math.sin(tilt), cz = Math.cos(b.roll), sz = Math.sin(b.roll);
      Y[0] = cy; Y[2] = -sy; Y[6] = sy; Y[8] = cy;
      X[4] = cx; X[5] = sx; X[7] = -sx; X[8] = cx;
      Z[0] = cz; Z[1] = sz; Z[3] = -sz; Z[4] = cz;
      mul(X, Y, XY); mul(Z, XY, out.rot);
      out.size = b.size;
      out.modes[0] = b.a; out.modes[1] = b.b; out.modes[2] = b.l3; out.modes[3] = 0;
      out.wave[0] = b.waves; out.wave[1] = b.colour; out.wave[2] = b.phase; out.wave[3] = b.shimmer;
      return out;
    },
  };
}
// What drives the body: how loud (its size), the weight under 520 Hz (its swells), the vowels' formants (its waves)
// and their colour, the sibilants (its shimmer).
function drivesOf(r) {
  if (!r) return { size: 0, swell: 0, waves: 0, colour: .5, shimmer: 0 };
  const gate = smooth01((r.level - .04) / .2), b = r.bands;
  return { size: r.level, swell: (.3 * b[0] + .45 * b[1] + .25 * b[2]) * gate, waves: (.2 * b[2] + .3 * b[3] + .3 * b[4] + .2 * b[5]) * gate,
    colour: clamp01((b[4] + b[5] + .02) / (b[2] + b[3] + b[4] + b[5] + .04)), shimmer: r.sib };
}

// ---- the look: Molten (orb-looks.mjs `morph`, its waves [3.2, 5.5], ring [2.6, .38, 1.7, .03], shimmer 22, glint 60,
// folds [1, .02, .07]), its metal in cobalt ----
const VERTEX = 'attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0., 1.); }';
const FRAGMENT = /* glsl */`
precision highp float;
uniform vec2 uCentre;
uniform float uR, uTime, uFlow, uLevel, uWeight, uHiss, uPresence, uGather, uCalm, uGlow, uVoice;
uniform vec3 uPoke;
uniform vec4 uRip[4];
uniform mat3 uRot;
uniform vec4 uModes, uWave;
const vec3 K1 = vec3(.8, .45, .4), K2 = vec3(-.3, .85, -.43), K3 = vec3(.25, -.38, .89), K4 = vec3(.58, -.71, .4), K5 = vec3(-.66, -.2, .72);
// Its shadow on the dock's glass: soft, a little below it, cool.
float shade(vec2 p, vec2 c, float r) {
  float d = length((p - (c - vec2(0., r * .14))) / (r * vec2(.98, .84)));
  return .2 * exp(-max(0., d - .62) * max(0., d - .62) * 9.) * smoothstep(1.6, 1.05, d);
}
vec4 over(vec3 col, float a, vec3 ink, float s) { return vec4(col * a + ink * s * (1. - a), a + s * (1. - a)); }
float shape(vec3 d, vec3 a) {
  return uModes.x * (1.5 * a.y * a.y - .5) + uModes.y * (a.x * a.x - a.z * a.z) + uModes.z * a.x * (a.x * a.x - 3. * a.z * a.z) * 1.4;
}
float field(vec3 d, float fine, out float whole, out float fold) {
  vec3 a = uRot * d;
  whole = shape(d, a);
  fold = sin(dot(a, K1) * 3.6 + uFlow * .31 + 1.1 * sin(dot(a, K3) * 2.3 - uFlow * .23)) * .5
    + sin(dot(a, K2) * 5.1 - uFlow * .27 + 1.3) * .32 + sin(dot(a, K5) * 6.6 + uFlow * .41 + 2.) * .18;
  float f = mix(3.2, 5.5, uWave.y), ph = uWave.z;
  float D = whole + .02 * (1. + .6 * uWeight) * fold
    + uWave.x * (sin(dot(a, K1) * f + ph) + sin(dot(a, K2) * f * 1.13 - ph * 1.21 + 1.7) + sin(dot(a, K3) * f * .91 + ph * .87 + 4.1)) * .4;
  if (fine > 0. && uWave.w > 1e-5) D += uWave.w * (sin(dot(a, K4) * 22. + uTime * 11.) * sin(dot(a, K5) * 19.1 - uTime * 8.3)
    + .7 * sin(dot(a, K3) * 24.9 + 2. * sin(dot(a, K1) * 5. + uTime * 3.) - uTime * 9.7));
  for (int i = 0; i < 4; i++) {
    vec4 rp = uRip[i];
    if (rp.x < 0.) continue;
    vec3 u = vec3(sin(rp.w) * cos(rp.z), sin(rp.w) * sin(rp.z), cos(rp.w));
    float g = acos(clamp(dot(d, u), -1., 1.)), w = .38 + rp.x * .25, x = (g - rp.x * 2.6) / w, y = (g + rp.x * 2.6) / w;
    D += rp.y * .03 * exp(-rp.x * 1.7) * smoothstep(0., .08, rp.x) * (exp(-x * x) * cos(x * 1.5) + exp(-y * y) * cos(y * 1.5));
  }
  if (abs(uPoke.z) > .0001) {
    float g = acos(clamp(dot(d, normalize(vec3(uPoke.xy, .35))), -1., 1.));
    D -= uPoke.z * (.08 * exp(-g * g * 2.) - .03 * exp(-(g - 1.4) * (g - 1.4) * 4.));
  }
  whole *= 1. - uCalm;
  return clamp(D, -.28, .34) * (1. - uCalm);
}
vec3 chrome(float u) {
  vec3 c = ${vec3(DEEP)};
  ${BANDS.map(([o, c], i) => `c = mix(c, ${vec3(c)}, smoothstep(${(i ? BANDS[i - 1][0] : 0).toFixed(3)}, ${o.toFixed(3)}, u));`).join('\n  ')}
  return c;
}
void main() {
  vec2 p = gl_FragCoord.xy;
  float R = uR;
  vec2 q = (p - uCentre) / R;
  float nq = length(q), aa = 1.3 / R, whole, fold, F1, F2;
  float s = shade(p, uCentre, uR) * uPresence;
  vec3 ink = vec3(.1, .12, .3);
  if (nq > 1.36 + 3. * aa) { gl_FragColor = vec4(ink * s, s); return; }
  float edge = nq;
  if (nq > .66) {
    edge = nq / (1. + field(vec3(q / max(nq, 1e-4), 0.), 0., whole, fold));
    if (edge > 1. + 3. * aa) { gl_FragColor = vec4(ink * s, s); return; }
  }
  vec3 dir = normalize(vec3(q, sqrt(max(1. - nq * nq, 0.))));
  float r = 1. + shape(dir, uRot * dir) * (1. - uCalm);
  dir = normalize(vec3(q, sqrt(max(r * r - nq * nq, 0.))));
  r = 1. + field(dir, 0., whole, fold);
  dir = normalize(vec3(q, sqrt(max(r * r - nq * nq, 0.))));
  vec3 t1 = normalize(cross(dir, abs(dir.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), t2 = cross(dir, t1);
  float e = .02, D1 = field(normalize(dir + t1 * e), 1., whole, F1), D2 = field(normalize(dir + t2 * e), 1., whole, F2), D0 = field(dir, 1., whole, fold);
  float bend = .07 * (1. + .6 * uWeight) * (1. - uCalm * .6) * smoothstep(0., .5, dir.z);
  vec3 n = normalize(dir - (t1 * (D1 - D0 + bend * (F1 - fold)) + t2 * (D2 - D0 + bend * (F2 - fold))) / (e * (1. + D0)));
  // The studio in the metal: its bands along the gradient line, a big soft light top left, the floor deep below.
  vec3 refl = reflect(vec3(0., 0., -1.), n);
  vec3 Lk = normalize(vec3(-.48, .6, .64));
  float u = clamp(.5 + .44 * (-refl.x * .6 - refl.y * .8) + .06 * sin(refl.x * 4. + refl.y * 3. + uFlow * .2), 0., 1.);
  vec3 col = chrome(u);
  float above = smoothstep(-.12, .1, refl.y + .08 * sin(refl.x * 3. + uFlow * .1));
  col = mix(col * .9, mix(col, ${vec3(PALE)}, .22), above);
  float key = max(dot(refl, Lk), 0.);
  col = mix(col, ${vec3(KEY)}, smoothstep(.6, .92, key) * .5);
  col = mix(col, ${vec3(UNDER)}, smoothstep(.0, -.8, refl.y) * smoothstep(.25, .9, 1. - n.z) * .45);
  col *= mix(.87, 1., smoothstep(.0, .5, n.z));
  float gathered = (smoothstep(-.3, -.75, fold) + smoothstep(-.008, -.025, D0 - whole - .02 * (1. + .6 * uWeight) * fold)) * smoothstep(.2, .6, dir.z) * (.7 + .6 * uWeight);
  col = mix(col, vec3(.9, .93, 1.), clamp(gathered, 0., 1.) * (.38 + .2 * uLevel));
  float glint = pow(key, 60. + 50. * uHiss) * (.5 + .55 * uHiss + .2 * uLevel);
  col += vec3(.95, .97, 1.) * (glint + smoothstep(.93, .99, key) * .12);
  col = mix(col, vec3(.86, .9, 1.), smoothstep(.93, 1., edge) * smoothstep(.0, .6, -refl.x - refl.y) * .18);
  // Live's own voice lifts its light a little, cool; gathering (connecting) brightens it.
  col = mix(col, col * vec3(1.03, 1.05, 1.08) + vec3(.03, .04, .07), uVoice * .6);
  col = mix(col, vec3(.93, .95, 1.), uGather * .25);
  col *= uGlow;
  float a = (1. - smoothstep(1. - aa, 1. + aa, edge)) * smoothstep(0., .3, uPresence);
  gl_FragColor = over(col, a, ink, s);
}`;
const UNIFORMS = ['uCentre', 'uR', 'uTime', 'uFlow', 'uLevel', 'uWeight', 'uHiss', 'uPresence', 'uGather', 'uCalm', 'uGlow', 'uVoice', 'uPoke', 'uRip', 'uRot', 'uModes', 'uWave'];

// The plain painting, where WebGL is missing: its shadow, its outline from the body's shape now, the metal's bands, the
// rim deep, a soft light top left.
function paint(ctx, f) {
  const { x, y, r, body: b } = f;
  const sr = r * 1.1, sy = y + r * .16, sh = ctx.createRadialGradient(x, sy, r * .5, x, sy, sr);
  sh.addColorStop(0, `rgba(26, 31, 77, ${.2 * f.presence})`); sh.addColorStop(.55, `rgba(26, 31, 77, ${.12 * f.presence})`); sh.addColorStop(1, 'rgba(26, 31, 77, 0)');
  ctx.fillStyle = sh; ctx.beginPath(); ctx.ellipse(x, sy, sr, sr * .9, 0, 0, TAU); ctx.fill();
  const [m0, m1, m2] = b.modes.map(m => m * f.amp), [w, , phase] = b.wave, turn = Math.atan2(b.rot[3], b.rot[0]), path = new Path2D();
  for (let i = 0; i <= 120; i++) {
    const th = i / 120 * TAU, c = Math.cos(th), s = Math.sin(th);
    const k = 1 + .75 * m0 * Math.cos(2 * (th - turn)) + .6 * m1 * Math.sin(2 * th + turn) + m2 * Math.cos(3 * (th - turn)) + .9 * w * f.amp * Math.sin(5 * th + phase)
      - f.poke * .08 * Math.cos(th - f.pokeAt);
    if (i) path.lineTo(x + c * r * k, y + s * r * k); else path.moveTo(x + c * r * k, y + s * r * k);
  }
  ctx.save(); ctx.globalAlpha = Math.min(1, f.presence * 3.3);
  const metal = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
  for (const [o, c] of BANDS) metal.addColorStop(o, c);
  ctx.fillStyle = metal; ctx.fill(path); ctx.clip(path);
  const rim = ctx.createRadialGradient(x, y, r * .55, x, y, r * 1.08);
  rim.addColorStop(0, 'rgba(34, 52, 180, 0)'); rim.addColorStop(1, 'rgba(34, 52, 180, .4)');
  ctx.fillStyle = rim; ctx.fillRect(x - r * 1.3, y - r * 1.3, r * 2.6, r * 2.6);
  const key = ctx.createRadialGradient(x - r * .4, y - r * .45, 0, x - r * .4, y - r * .45, r * .5);
  key.addColorStop(0, `rgba(242, 245, 255, ${.8 + .2 * f.hiss})`); key.addColorStop(1, 'rgba(242, 245, 255, 0)');
  ctx.fillStyle = key; ctx.fillRect(x - r * 1.3, y - r * 1.3, r * 2.6, r * 2.6);
  ctx.restore();
}

// The orb in a button: listen({ mic, voice, muted }) gives it the analysers to follow (null: none); mode('idle' |
// 'connecting' | 'live').
export function createOrb(button) {
  let surface = Object.assign(document.createElement('canvas'), { className: 'orb-canvas' });
  surface.setAttribute('aria-hidden', 'true');
  button.prepend(surface);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const ears = follow(), body = createBody();
  let gl = null, ctx2d = null, prog = null, compiling = null, u = {}, kind = 'none', size = [0, 0];
  let mic = null, voice = null, muted = false, mode = 'idle', raf = 0, last = 0, drawn = 0, visible = true;
  let flow = Math.random() * 60, presence = 0, lift = 0, gather = 0, speaking = 0, kicked = -Infinity, v = ears.state, b = body.state;
  const poke = { x: 0, y: -1, v: 0, p: 0 };
  const rip = new Float32Array(16);

  function setup() {
    try {
      gl = surface.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!gl) throw new Error('no webgl');
      const shaders = [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]].map(([type, source]) => {
        const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s;
      });
      const p = gl.createProgram();
      for (const s of shaders) gl.attachShader(p, s);
      gl.linkProgram(p);
      const parallel = gl.getExtension('KHR_parallel_shader_compile');
      compiling = { p, shaders, done: () => !parallel || gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR) };
      kind = 'compiling';
      surface.addEventListener('webglcontextlost', e => { e.preventDefault(); fallback(); }, { once: true });
    } catch { fallback(); }
  }
  function ready() {
    if (kind !== 'compiling' || !compiling.done()) return;
    const { p, shaders } = compiling;
    compiling = null;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('orb:', shaders.map(s => gl.getShaderInfoLog(s)).join(' ') || gl.getProgramInfoLog(p));
      return fallback();
    }
    prog = p; gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, 'aPos'); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    u = Object.fromEntries(UNIFORMS.map(name => [name, gl.getUniformLocation(prog, name)]));
    kind = 'webgl';
  }
  // A canvas that has had a WebGL context cannot give a 2D one: a fresh one takes its place.
  function fallback() {
    const plain = Object.assign(document.createElement('canvas'), { className: 'orb-canvas' });
    plain.setAttribute('aria-hidden', 'true');
    surface.replaceWith(plain); surface = plain; gl = null; prog = null; size = [0, 0];
    ctx2d = plain.getContext('2d'); kind = ctx2d ? 'canvas' : 'none';
  }
  function fit() {
    const r = surface.getBoundingClientRect(), dpr = Math.min(3, globalThis.devicePixelRatio || 1);
    const w = Math.max(2, Math.round(r.width * dpr)), h = Math.max(2, Math.round(r.height * dpr));
    if (w !== size[0] || h !== size[1]) { size = [w, h]; surface.width = w; surface.height = h; }
    return { w, h };
  }

  function step(dt, t) {
    const calm = reduce.matches;
    const mine = muted ? null : mic?.() ?? null, theirs = voice?.() ?? null, heard = louder(mine, theirs);
    v = ears.step(heard, dt, t);
    const d = drivesOf(heard); d.speaking = 1 - v.rest;
    const ripples = v.ripples.map(r => ({ ...r, ...landing(r.t) }));
    const fresh = ripples.filter(r => r.t > kicked);
    for (const r of fresh) kicked = Math.max(kicked, r.t);
    b = body.step(d, dt, fresh);
    v.list = ripples;
    // Whose voice: Live's own (louder than the person's) lifts its light a little.
    const said = theirs?.level ?? 0;
    speaking = easeTo(speaking, said > .08 && said >= (mine?.level ?? 0) ? 1 : 0, dt, .12, .45);
    presence = Math.min(1, presence + dt / .95);
    lift = easeTo(lift, mode === 'live' ? 1 : 0, dt, .35, .6);
    gather = easeTo(gather, mode === 'connecting' ? .55 + .45 * Math.sin(t * 4.2) : 0, dt, .1, .3);
    if (!calm) flow += dt * (.35 + .45 * lift + 1.1 * Math.max(v.level, d.size * .8));
    const w0 = TAU * 2.3;
    poke.v += (-w0 * w0 * poke.p - 2 * .16 * w0 * poke.v) * dt; poke.p += poke.v * dt;
    if (Math.abs(poke.p) < 1e-4 && Math.abs(poke.v) < 1e-3) { poke.p = 0; poke.v = 0; }
  }
  function draw(t) {
    ready();
    if (kind !== 'webgl' && kind !== 'canvas') return;
    const { w, h } = fit(), calm = reduce.matches;
    const breath = BREATH * Math.sin(t * TAU / 4.8) * (.35 + .65 * v.rest);
    const come = calm ? 1 : .2 + .8 * easeBack(presence);
    const R = REST * w * come * (1 + (calm ? 0 : SWELL * b.size + breath) + .075 * easeInOut(gather) + .05 * lift);
    const glow = calm ? .92 + .2 * v.level : 1 + .03 * b.size + .03 * lift;
    const amp = calm ? 1 : 1 + (AMP - 1) * clamp01(.35 * lift + 1.4 * b.size);
    if (kind === 'canvas') {
      ctx2d.setTransform(1, 0, 0, 1, 0, 0); ctx2d.clearRect(0, 0, w, h);
      paint(ctx2d, { x: w / 2, y: h / 2, r: R, presence, amp, hiss: calm ? 0 : v.hiss, body: calm ? { modes: [0, 0, 0, 0], wave: [0, .5, 0, 0], rot: [1, 0, 0, 0] } : b,
        poke: calm ? 0 : poke.p, pokeAt: Math.atan2(poke.y, poke.x) });
    } else {
      for (let i = 0; i < 4; i++) {
        const r = v.list?.[i];
        if (!r || calm) { rip[i * 4] = -1; continue; }
        rip[i * 4] = Math.max(0, t - r.t); rip[i * 4 + 1] = r.strength * amp; rip[i * 4 + 2] = r.angle; rip[i * 4 + 3] = r.polar;
      }
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.uCentre, w / 2, h / 2); gl.uniform1f(u.uR, R);
      gl.uniform1f(u.uTime, calm ? 0 : t % 1000); gl.uniform1f(u.uFlow, flow % 2000);
      gl.uniform1f(u.uLevel, calm ? 0 : v.level); gl.uniform1f(u.uWeight, calm ? 0 : v.weight); gl.uniform1f(u.uHiss, calm ? 0 : v.hiss);
      gl.uniform1f(u.uPresence, presence); gl.uniform1f(u.uGather, calm ? 0 : gather); gl.uniform1f(u.uCalm, calm ? 1 : 0); gl.uniform1f(u.uGlow, glow);
      gl.uniform1f(u.uVoice, speaking);
      gl.uniform3f(u.uPoke, poke.x, -poke.y, calm ? 0 : poke.p); gl.uniform4fv(u.uRip, rip);
      gl.uniformMatrix3fv(u.uRot, false, b.rot);
      gl.uniform4f(u.uModes, b.modes[0] * amp, b.modes[1] * amp, b.modes[2] * amp, 0);
      gl.uniform4f(u.uWave, b.wave[0] * amp, b.wave[1], b.wave[2], b.wave[3] * amp);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (!drawn++) button.classList.add('orb-ready');
  }
  // Every frame while it moves for a voice, wobbles or comes in; about thirty a second at rest (it drifts slowly);
  // none while the dock is out of sight.
  function tick(now) {
    raf = 0;
    if (!visible || !button.isConnected) return;
    const t = now / 1000, dt = Math.min(.1, Math.max(0, t - last));
    const quiet = mode === 'idle' && presence >= 1 && !poke.p && v.level < .01;
    if (!(quiet && dt < 1 / 32)) { last = t; step(dt, t); draw(t); }
    raf = requestAnimationFrame(tick);
  }
  const wake = () => { if (!raf && visible) { last = performance.now() / 1000; raf = requestAnimationFrame(tick); } };
  new IntersectionObserver(entries => { visible = entries.at(-1).isIntersecting; wake(); }).observe(button);
  // A press: it gives where it was pressed and springs back.
  button.addEventListener('pointerdown', e => {
    if (reduce.matches) return;
    const r = button.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), len = Math.hypot(dx, dy);
    if (len > 1) { poke.x = dx / len; poke.y = dy / len; } else { poke.x = 0; poke.y = -1; }
    poke.v += 9 * (len < r.width * .15 ? .7 : 1);
    wake();
  }, { passive: true });
  setup();
  button.dataset.orb = kind === 'compiling' ? 'webgl' : kind;
  wake();

  return {
    listen(next) {
      mic = listener(next?.mic); voice = listener(next?.voice); muted = Boolean(next?.muted);
      wake();
    },
    mute(on) { muted = Boolean(on); },
    mode(next) { if (next !== mode) { mode = next; wake(); } },
    state: () => ({ kind, mode, drawn, level: +v.level.toFixed(3), size: +b.size.toFixed(3), speaking: +speaking.toFixed(2) }),
  };
}
