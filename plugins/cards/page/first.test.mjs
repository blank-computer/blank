// Opening conversation behaviour: delayed audio, failed sound, autoplay/muted, text-only,
// no repeated prompts, and open reply field without losing the first reply.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/core/state.mjs') return nextResolve(new URL('core/state.mjs', root).href, context);
    if (specifier === '/voice/voice.js') return nextResolve(new URL('server/voice/voice.js', root).href, context);
    return nextResolve(specifier, context);
  },
});

// Minimal browser harness for spoken.js, first.js, and dock.js.
const listeners = new Map();
const storage = new Map();
class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...xs) { for (const x of xs) if (x) this.set.add(x); }
  remove(...xs) { for (const x of xs) this.set.delete(x); }
  toggle(x, on) { if (on === undefined) return this.set.has(x) ? (this.set.delete(x), false) : (this.set.add(x), true); on ? this.set.add(x) : this.set.delete(x); return Boolean(on); }
  contains(x) { return this.set.has(x); }
}
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.kids = [];
    this.attrs = {};
    this.dataset = {};
    this.style = { setProperty() {}, removeProperty() {} };
    this.classList = new ClassList(this);
    this.listeners = new Map();
    this.parentElement = null;
    this.isConnected = false;
    this.value = '';
    this.placeholder = '';
    this.hidden = false;
    this._text = '';
  }
  set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classList.set].join(' '); }
  set textContent(v) { this._text = String(v ?? ''); this.kids = []; }
  get textContent() { return this.kids.length ? this.kids.map(k => k.textContent ?? String(k)).join('') : this._text; }
  get lastChild() { return this.kids.at(-1) ?? null; }
  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') { this._text += item; continue; }
      item.parentElement = this;
      item.isConnected = this.isConnected || this === document.body;
      this.kids.push(item);
    }
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.kids = this.parentElement.kids.filter(k => k !== this);
    this.parentElement = null;
    this.isConnected = false;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  querySelector(sel) {
    for (const k of this.kids) {
      if (k.matches?.(sel)) return k;
      const found = k.querySelector?.(sel);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const k of this.kids) {
      if (k.matches?.(sel)) out.push(k);
      if (k.querySelectorAll) out.push(...k.querySelectorAll(sel));
    }
    return out;
  }
  matches(sel) {
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    if (sel.includes(' ')) { const [a, b] = sel.split(' '); return this.matches(b) && Boolean(this.parentElement?.matches(a)); }
    return this.tagName === sel.toUpperCase();
  }
  focus() { document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = document.body; this.onblur?.(); }
  animate() { return { finished: Promise.resolve() }; }
}

const body = new El('body');
body.isConnected = true;
globalThis.document = {
  body,
  title: 'blank',
  activeElement: body,
  documentElement: new El('html'),
  createElement: tag => new El(tag),
  querySelector: () => null,
};
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: false });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.addEventListener = (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); };
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = () => true;
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realSetInterval(...args); id.unref?.(); return id; };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.sessionStorage = {
  getItem: k => storage.has(k) ? storage.get(k) : null,
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: k => storage.delete(k),
};
globalThis.URL.createObjectURL = () => 'blob:test-audio';

let playImpl = async () => {};
let playCount = 0;
let pauseCount = 0;
class FakeAudio {
  constructor() { this.paused = true; this.ended = false; this.currentTime = 0; this.src = ''; }
  async play() { playCount++; await playImpl(this.src); this.paused = false; }
  pause() { pauseCount++; this.paused = true; }
}
globalThis.Audio = FakeAudio;

let fetchImpl = async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(64)], { type: 'audio/wav' }) });
globalThis.fetch = (...args) => fetchImpl(...args);

const spoken = await import('./spoken.js');
const { first } = await import('./first.js');
const { dock } = await import('./dock.js');

const makeView = ({ helloV = '1:0', helloRead = false, helloSay = true, speaks = false, voicePending = false, extraCards = [], work = [] } = {}) => ({
  speaks,
  voicePending,
  work,
  snapshot: {
    cards: [
      ...extraCards,
      { key: 'hello', retired: false, versions: [{ v: helloV, read: helloRead, say: helloSay }] },
    ],
  },
});

test('spoken.js handles autoplay block (NotAllowedError) and AbortError calmly without Try again, and reports real server failures cleanly', async () => {
  const btn = spoken.voiceButton('v-auto');
  btn.isConnected = true;

  // Autoplay blocked -> returns to Play (not Try again)
  fetchImpl = async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(32)], { type: 'audio/wav' }) });
  playImpl = async () => { throw Object.assign(new Error('blocked'), { name: 'NotAllowedError' }); };
  assert.equal(await spoken.speak('v-auto'), false);
  assert.equal(btn.dataset.voice, 'rest');
  assert.equal(btn.lastChild.textContent, 'Play');

  // AbortError -> returns to Play (not Try again)
  playImpl = async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };
  assert.equal(await spoken.speak('v-auto'), false);
  assert.equal(btn.dataset.voice, 'rest');
  assert.equal(btn.lastChild.textContent, 'Play');

  // Server 502 { error: 'down' } -> failed with Try again, and does not keep stale cache entry
  const btnFail = spoken.voiceButton('v-fail');
  btnFail.isConnected = true;
  fetchImpl = async () => ({ ok: false, json: async () => ({ error: 'down' }) });
  assert.equal(await spoken.speak('v-fail'), false);
  assert.equal(btnFail.dataset.voice, 'failed');
  assert.equal(btnFail.lastChild.textContent, 'Try again');

  // Retry succeeds when server recovers
  fetchImpl = async () => ({ ok: true, blob: async () => new Blob([new Uint8Array(32)], { type: 'audio/wav' }) });
  playImpl = async () => {};
  assert.equal(await spoken.speak('v-fail'), true);
  assert.equal(btnFail.dataset.voice, 'playing');
  spoken.hush();
});

test('first.js handles delayed local voice download, speaks once without repeating, and hushes delayed audio on first reply', async () => {
  storage.clear();
  spoken.hush();
  const fetched = [];
  let releaseAudio;
  fetchImpl = async url => {
    fetched.push(url);
    return { ok: true, blob: async () => new Blob([new Uint8Array(32)], { type: 'audio/wav' }) };
  };
  playImpl = async () => {};

  const opened = [];
  const page = new El('main');
  let atRest = true;
  const day = first({
    page,
    deck: { step() {} },
    open: key => opened.push(key),
    tell() {},
    words: () => 'Olive',
    rest: () => atRest,
    again() {},
  });

  // 1. Land while local voice download is still pending: opens hello, does NOT fetch /spoken/ yet
  day.draw(makeView({ helloRead: false, helloSay: true, speaks: false, voicePending: true }), { view: 'home' }, false);
  assert.deepEqual(opened, ['hello']);
  assert.equal(fetched.length, 0);

  // 2. Download finishes while user is still on hello (even after read=true settled): speaks ONCE
  day.draw(makeView({ helloRead: true, helloSay: true, speaks: true, voicePending: false }), { view: 'card', key: 'hello' }, false);
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(fetched, ['/spoken/1%3A0']);

  // 3. Subsequent redraws NEVER repeat the prompt
  day.draw(makeView({ helloRead: true, helloSay: true, speaks: true, voicePending: false }), { view: 'card', key: 'hello' }, false);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(fetched.length, 1);

  // 4. Reloaded session still remembers hello was spoken -> no repeated prompt
  const dayReload = first({
    page: new El('main'),
    deck: { step() {} },
    open() {},
    tell() {},
    words: () => '',
    rest: () => true,
    again() {},
  });
  dayReload.draw(makeView({ helloRead: false, helloSay: true, speaks: true }), { view: 'card', key: 'hello' }, false);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(fetched.length, 1, 'reloaded tab does not repeat hello prompt');

  // 5. Delayed TTS fetch is hushed immediately when the user sends their first reply
  storage.clear();
  spoken.hush();
  let playedAfterReply = 0;
  fetchImpl = url => new Promise(resolve => {
    fetched.push(url);
    releaseAudio = () => resolve({ ok: true, blob: async () => new Blob([new Uint8Array(32)], { type: 'audio/wav' }) });
  });
  playImpl = async () => { playedAfterReply++; };
  const dayDelayed = first({
    page: new El('main'),
    deck: { step() {} },
    open() {},
    tell() {},
    words: () => 'Nova',
    rest: () => true,
    again() {},
  });
  dayDelayed.draw(makeView({ helloV: '2:0', helloRead: false, helloSay: true, speaks: true }), { view: 'card', key: 'hello' }, false);
  assert.equal(spoken.saying(), '2:0');
  // User sends "Nova" before delayed audio resolves
  dayDelayed.draw(makeView({ helloV: '2:0', helloRead: true, helloSay: true, speaks: true }), { view: 'card', key: 'hello' }, true);
  assert.equal(spoken.saying(), null);
  releaseAudio();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(playedAfterReply, 0, 'delayed greeting never plays after user already replied');
});

test('first.js in text-only mode never fetches /spoken/', async () => {
  storage.clear();
  spoken.hush();
  let hits = 0;
  fetchImpl = async () => { hits++; return { ok: true, blob: async () => new Blob([]) }; };
  const day = first({
    page: new El('main'),
    deck: { step() {} },
    open() {},
    tell() {},
    words: () => '',
    rest: () => true,
    again() {},
  });
  day.draw(makeView({ helloRead: false, helloSay: false, speaks: false }), { view: 'card', key: 'hello' }, false);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(hits, 0);
});

test('dock open reply field lets user type immediately, preserves draft across redraws, switches mic/send, and works in text-only mode', () => {
  const page = new El('main');
  const el = new El('footer');
  body.append(page, el);
  const sent = [];
  const d = dock({
    el,
    page,
    back() {},
    say: (msg, more) => sent.push({ msg, more }),
    here: () => ({ visit: 1, top: { view: 'card', key: 'hello', v: '1:0' } }),
    rest() {},
  });
  const field = el.querySelector('textarea');

  // Voice-enabled open reply: field open, mode stays rest while empty, mic says Speak
  d.show({ home: false, voice: true, open: true, placeholder: 'Type a name for me…' });
  assert.equal(el.classList.contains('open-reply'), true);
  assert.equal(d.mode(), 'rest');
  assert.equal(d.mic.getAttribute('aria-label'), 'Speak');
  assert.equal(field.placeholder, 'Type a name for me…');

  // Typing switches to typing mode (Send), redraw does NOT wipe draft, empty blur in open mode keeps open-reply
  field.value = 'Nova';
  field.oninput();
  assert.equal(d.mode(), 'typing');
  assert.equal(d.mic.getAttribute('aria-label'), 'Send');
  d.show({ home: false, voice: true, open: true, placeholder: 'Type a name for me…' });
  assert.equal(field.value, 'Nova', 'redraw never loses typed first reply');

  // Enter sends the first reply cleanly
  let prevented = false, stopped = false;
  field.onkeydown({ key: 'Enter', shiftKey: false, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.text, 'Nova');
  assert.equal(field.value, '');
  assert.equal(d.mode(), 'rest');

  // Text-only open reply: mic button acts as Send (never starts recording when empty)
  d.show({ home: false, voice: false, open: true, placeholder: 'Type a name for me…' });
  assert.equal(el.classList.contains('keys'), true);
  assert.equal(el.classList.contains('empty'), true);
  assert.equal(d.mic.getAttribute('aria-label'), 'Send');
  d.mic.onclick();
  assert.equal(d.mode(), 'rest', 'clicking Send while empty in text-only mode does not start recording');
  assert.equal(document.activeElement, field);

  // Typing in text-only mode lights up Send and submits on click
  field.value = 'Olive';
  field.oninput();
  assert.equal(el.classList.contains('empty'), false);
  d.mic.onclick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].msg.text, 'Olive');
});
