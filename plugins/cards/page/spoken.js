// What a card says aloud. One voice in the page, so a new one ends the last, and it ends with the card it belongs to.
import { h, icon } from './bits.js';

const SAYS = { key: 'New key needed', rights: 'New key needed', voice: 'No voice there', none: 'Give it a voice', missing: 'Voice missing', credits: 'No credits left', busy: 'Busy. Try again', unreachable: 'No connection' };
const SETUP = ['key', 'rights', 'voice', 'none', 'missing', 'credits'];
const audio = new Audio(), sounds = new Map(), buttons = new Map();
let now = null, frame = 0, ended = () => {};

// A browser lets a page speak after a touch, and some want this very sound to have begun in one. So the first touch plays nothing on it.
let open = false;
export function unlock() {
  if (open || now) return;
  open = true;
  const n = 400, wav = new DataView(new ArrayBuffer(44 + n)), put = (at, text) => [...text].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  put(0, 'RIFF'); wav.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, 8000, true); wav.setUint32(28, 8000, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true); put(36, 'data'); wav.setUint32(40, n, true);
  for (let i = 0; i < n; i++) wav.setUint8(44 + i, 128);
  audio.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  audio.play().catch(() => { open = false; });
}
addEventListener('pointerdown', unlock, true);

// How loud it is through its length, thirty times a second, so the button can move with it. Without that it only plays.
async function loudness(bytes) {
  try {
    const { duration, sampleRate, ...it } = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(bytes).then(b => ({ duration: b.duration, sampleRate: b.sampleRate, samples: b.getChannelData(0) }));
    const step = Math.floor(sampleRate / 30), out = [];
    for (let at = 0; at < duration * sampleRate; at += step) { let sum = 0; for (let i = at; i < at + step; i += 4) sum += (it.samples[i] ?? 0) ** 2; out.push(Math.sqrt(sum / (step / 4))); }
    const most = Math.max(...out, .01);
    return out.map(v => v / most);
  } catch { return null; }
}
function get(v) {
  if (!sounds.has(v)) sounds.set(v, (async () => {
    const res = await fetch(`/spoken/${encodeURIComponent(v)}`).catch(() => { throw Error('unreachable'); });
    if (!res.ok) throw Error((await res.json().catch(() => ({}))).error ?? 'down');
    const blob = await res.blob();
    return { url: URL.createObjectURL(blob), levels: await loudness(await blob.arrayBuffer()) };
  })().catch(error => { sounds.delete(v); throw error; }));
  return sounds.get(v);
}

export const reading = () => now?.state === 'playing' || now?.state === 'loading';
function paint() {
  dispatchEvent(new Event('blank-playback'));
  for (const [el, v] of buttons) {
    if (!el.isConnected && el.seen) { buttons.delete(el); continue; }
    el.seen ||= el.isConnected;
    const state = now?.v === v ? now.state : 'rest', fault = now?.v === v && now.fault;
    el.dataset.voice = state;
    el.lastChild.textContent = fault ? SAYS[fault] ?? 'Try again' : state === 'playing' ? 'Pause' : 'Play';
  }
}
function set(state, fault) { if (now) { now.state = state; now.fault = fault; } paint(); }
const NEAR = [.55, .8, 1, .7, .45];
function dance() {
  cancelAnimationFrame(frame);
  if (now?.state !== 'playing') return;
  const loud = now.levels?.[Math.floor(audio.currentTime * 30)] ?? .4;
  for (const [el, v] of buttons) if (v === now.v) [...el.querySelectorAll('.bars i')].forEach((bar, i) => { bar.style.transform = `scaleY(${.2 + .8 * Math.min(1, loud * NEAR[i] * 1.5)})`; });
  frame = requestAnimationFrame(dance);
}
audio.onended = () => { const was = now; now = null; paint(); if (was) ended(was.v); };

// Resolves to whether it is playing. False when the browser first wants a tap: the button is there for it.
export async function speak(v) {
  if (now?.v === v && now.state === 'paused') { set('playing'); await audio.play().catch(() => set('paused')); dance(); return true; }
  hush();
  const mine = now = { v, state: 'loading' };
  paint();
  try {
    const { url, levels } = await get(v);
    if (now !== mine) return false;
    mine.levels = levels;
    audio.src = url;
    await audio.play();
    if (now !== mine) return false;
    set('playing');
    dance();
    return true;
  } catch (error) {
    if (now !== mine) return false;
    if (error.name === 'NotAllowedError' || error.name === 'AbortError') { now = null; paint(); }
    else { sounds.delete(v); set('failed', error.message in SAYS ? error.message : 'down'); }
    return false;
  }
}
export function hush() { if (!now) return; now = null; audio.pause(); paint(); }
export const saying = () => now?.v ?? null;
export const onEnded = then => { ended = then; };
function press(v) {
  if (now?.v !== v || now.state === 'failed' && !SETUP.includes(now.fault)) return void speak(v);
  if (now.state === 'failed') return void (location.href = '/voice');
  if (now.state === 'playing') { audio.pause(); set('paused'); }
  else if (now.state === 'paused') speak(v);
}
export function voiceButton(v) {
  const el = h('button.go.voice', { 'data-voice': 'rest', onclick: () => press(v) }, h('span.sign', { 'aria-hidden': true }, icon('play', 18), h('span.bars', null, NEAR.map(() => h('i')))), h('span', null, 'Play'));
  buttons.set(el, v);
  paint();
  return el;
}
