// Onboarding setup.js behavior: always show "What should think first in blank?" when !state.way?.step,
// show Signed in badges on already-signed-in providers, one-tap advance straight to Voice, sign-in flow
// for unsigned providers, and clean mid-onboarding resume when state.way.step is set.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const cardsPage = new URL('../cards/page/', import.meta.url);
const root = new URL('../../', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/core/')) return nextResolve(new URL(specifier.slice(1), root).href, context);
    if (specifier.startsWith('/') && !specifier.startsWith('/home/') && !specifier.startsWith('/tmp/')) {
      return nextResolve(new URL(specifier.slice(1), cardsPage).href, context);
    }
    return nextResolve(specifier, context);
  },
});

class El {
  constructor(name) {
    this.name = name; this.tagName = name.toUpperCase(); this.kids = []; this.at = {}; this.dataset = {}; this.listeners = {};
    this.className = ''; this.innerHTML = ''; this.value = ''; this.hidden = false; this.disabled = false; this.inert = false;
    this.parentNode = null; this.tabIndex = 0; this.isConnected = true;
    this.style = { setProperty() {}, removeProperty() {} };
    this.classList = {
      add: (...c) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...c])].join(' '); },
      remove: (...c) => { this.className = this.className.split(/\s+/).filter(x => x && !c.includes(x)).join(' '); },
      toggle: (c, on) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c);
        this.className = [...set].join(' ');
      },
      contains: c => this.className.split(/\s+/).includes(c),
    };
  }
  append(...kids) {
    for (const k of kids) {
      if (k instanceof El) { k.parentNode = this; k.isConnected = true; }
      this.kids.push(k);
    }
  }
  before(...kids) {
    if (!this.parentNode) return;
    const idx = this.parentNode.kids.indexOf(this);
    if (idx < 0) return;
    for (const k of kids) if (k instanceof El) { k.parentNode = this.parentNode; k.isConnected = true; }
    this.parentNode.kids.splice(idx, 0, ...kids);
  }
  after(...kids) {
    if (!this.parentNode) return;
    const idx = this.parentNode.kids.indexOf(this);
    if (idx < 0) return;
    for (const k of kids) if (k instanceof El) { k.parentNode = this.parentNode; k.isConnected = true; }
    this.parentNode.kids.splice(idx + 1, 0, ...kids);
  }
  replaceWith(...kids) {
    if (!this.parentNode) return;
    const idx = this.parentNode.kids.indexOf(this);
    if (idx < 0) return;
    for (const k of kids) if (k instanceof El) { k.parentNode = this.parentNode; k.isConnected = true; }
    this.parentNode.kids.splice(idx, 1, ...kids);
    this.parentNode = null; this.isConnected = false;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.kids = this.parentNode.kids.filter(k => k !== this);
    this.parentNode = null; this.isConnected = false;
  }
  replaceChildren(...kids) {
    for (const k of this.kids) if (k instanceof El) { k.parentNode = null; k.isConnected = false; }
    this.kids = [];
    this.append(...kids);
  }
  setAttribute(k, v) { this.at[k] = String(v); }
  getAttribute(k) { return this.at[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(x => x !== fn); }
  get children() { return this.kids.filter(k => k instanceof El); }
  get textContent() { return this.kids.map(k => k instanceof El ? k.textContent : String(k)).join(''); }
  set textContent(v) { this.kids = [String(v)]; }
  matches(sel) {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.name === sel;
  }
  querySelector(sel) {
    for (const k of this.children) {
      if (k.matches(sel)) return k;
      const deep = k.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const k of this.children) {
      if (k.matches(sel)) out.push(k);
      out.push(...k.querySelectorAll(sel));
    }
    return out;
  }
  focus() {}
  blur() {}
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
}

const flush = async (ms = 25) => new Promise(r => setTimeout(r, ms));

let caseNum = 0;
async function mountSetup({ state, models, signInState, onPost } = {}) {
  const page = new El('main'); page.id = 'page';
  const deck = new El('section'); deck.id = 'deck';
  const dock = new El('footer'); dock.id = 'dock';
  page.append(deck, dock);

  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const posts = [];
  const winListeners = {};
  let currentModels = typeof models === 'function' ? models : () => models;
  let currentSignIn = typeof signInState === 'function' ? signInState : () => signInState ?? { id: null, at: 'none' };

  globalThis.document = {
    createElement: name => new El(name),
    title: 'blank',
    hidden: false,
    documentElement: new El('html'),
    body: new El('body'),
    querySelector: sel => sel === '#page' ? page : page.querySelector(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = globalThis;
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 800;
  globalThis.location = { pathname: '/', search: '', href: 'http://127.0.0.1:5070/', replace() {} };
  globalThis.history = {
    pushState() {},
    replaceState() {},
    back() { for (const fn of winListeners.popstate ?? []) fn({}); },
  };
  globalThis.addEventListener = (t, fn) => { (winListeners[t] ??= []).push(fn); };
  globalThis.removeEventListener = (t, fn) => { winListeners[t] = (winListeners[t] ?? []).filter(x => x !== fn); };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  globalThis.Audio = class { addEventListener() {} pause() {} play() { return Promise.resolve(); } };
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = realSetTimeout(fn, ms, ...args);
    id.unref?.();
    timers.push(id);
    return id;
  };
  globalThis.clearTimeout = id => realClearTimeout(id);
  globalThis.fetch = async (path, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (method === 'POST') {
      posts.push([path, body]);
      if (onPost) {
        const custom = await onPost(path, body);
        if (custom) return { ok: true, status: 200, json: async () => custom };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (path === '/onboarding/state') return { ok: true, status: 200, json: async () => ({ ok: true, ready: false, ui: 'cards', voice: false, pending: false, hears: false, kind: 'none', opens: false, quiet: false, phone: false, name: 'blank', way: null, ...state }) };
    if (path === '/onboarding/models') return { ok: true, status: 200, json: async () => ({ ok: true, models: currentModels(), pi: true, antigravity: 'ready' }) };
    if (path === '/onboarding/sign-in') return { ok: true, status: 200, json: async () => currentSignIn() };
    if (path === '/voice/state') return { ok: true, status: 200, json: async () => ({ kind: 'none', local: { ready: false, size: 10 }, hearing: { ready: false, size: 10 } }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };

  await import(`./setup.js?case=${++caseNum}`);
  await flush(30);

  return {
    page,
    deck,
    posts,
    cleanup() {
      for (const id of timers) realClearTimeout(id);
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

test('always shows "What should think first in blank?" when !state.way?.step even with already-signed-in models, with Signed in badges and one-tap advance to Voice', async t => {
  const mounted = await mountSetup({
    state: { way: null, quiet: true },
    models: [
      ['claude-code/claude-opus-5-6', 'Opus 5.6 (claude-code)'],
      ['antigravity/gemini-3-pro-high', 'Gemini 3 Pro (High) (Gemini)'],
    ],
  });
  t.after(() => mounted.cleanup());

  const front = mounted.deck.querySelector('.obverse');
  const h1 = front.querySelector('h1');
  assert.equal(h1.textContent, 'What should think first in blank?');
  assert.match(front.textContent, /Already signed in on this computer — tap one to start, or sign in to another\./);

  const buttons = front.querySelectorAll('button');
  assert.equal(buttons.length, 3);
  const byProvider = Object.fromEntries(buttons.map(b => [b.at['data-provider'], b]));
  assert.equal(byProvider['claude-code'].at['data-signed-in'], 'true');
  assert.match(byProvider['claude-code'].textContent, /Signed in/);
  assert.ok(byProvider['claude-code'].querySelector('.signed-badge'));

  assert.equal(byProvider['openai-codex'].at['data-signed-in'], 'false');
  assert.doesNotMatch(byProvider['openai-codex'].textContent, /Signed in/);

  assert.equal(byProvider.google.at['data-signed-in'], 'true');
  assert.match(byProvider.google.textContent, /Signed in/);

  // Tapping an already-signed-in provider (Gemini) skips sign-in and goes straight to Voice with top Gemini model.
  byProvider.google.listeners.click[0]();
  await flush(30);
  const card = mounted.deck.querySelector('.setup');
  assert.equal(card.classList.contains('over'), false, 'zero sign-in screen opened');
  assert.deepEqual(mounted.posts[0], ['/onboarding/way', { step: 'voice', model: 'antigravity/gemini-3-pro-high' }]);
  assert.ok(mounted.page.querySelector('.thinks'), 'selected model pill shown at top');
  assert.match(mounted.page.querySelector('.thinks').textContent, /Gemini 3 Pro/);
});

test('tapping a not-signed-in provider opens sign-in, and auto-advances to Voice once its model appears', async t => {
  let available = [['claude-code/claude-opus-5-6', 'Opus 5.6']];
  let signStatus = { id: null, at: 'none' };
  const mounted = await mountSetup({
    state: { way: null, quiet: true },
    models: () => available,
    signInState: () => signStatus,
    onPost(path, body) {
      if (path === '/onboarding/sign-in' && body.id === 'openai-codex') {
        signStatus = { id: 'openai-codex', at: 'done' };
        available = [
          ['claude-code/claude-opus-5-6', 'Opus 5.6'],
          ['openai-codex/gpt-6.3-astra', 'Astra'],
        ];
        return { ok: true };
      }
      return null;
    },
  });
  t.after(() => mounted.cleanup());

  const front = mounted.deck.querySelector('.obverse');
  const chatgptBtn = front.querySelectorAll('button').find(b => b.at['data-provider'] === 'openai-codex');
  assert.equal(chatgptBtn.at['data-signed-in'], 'false');

  // Tap ChatGPT -> opens sign-in back face.
  chatgptBtn.listeners.click[0]();
  await flush(20);
  const card = mounted.deck.querySelector('.setup');
  const back = mounted.deck.querySelector('.reverse');
  assert.equal(card.classList.contains('over'), true, 'sign-in card flipped over');
  assert.match(back.textContent, /Sign in to ChatGPT/);

  // Click Sign in -> finishes and automatically picks ChatGPT's top-ranked model and advances to Voice!
  const signInBtn = back.querySelector('.do');
  await signInBtn.listeners.click[0]();
  await flush(40);
  assert.equal(card.classList.contains('over'), false, 'card flips back after sign-in finishes');
  assert.ok(mounted.posts.some(([p, b]) => p === '/onboarding/way' && b.step === 'voice' && b.model === 'openai-codex/gpt-6.3-astra'));
});

test('shows calm default subtext with zero Signed in badges when no provider is signed in yet', async t => {
  const mounted = await mountSetup({ state: { way: null }, models: [] });
  t.after(() => mounted.cleanup());

  const front = mounted.deck.querySelector('.obverse');
  assert.equal(front.querySelector('h1').textContent, 'What should think first in blank?');
  assert.match(front.textContent, /It uses a plan you already pay for\. Tap yours\./);
  assert.equal(front.querySelectorAll('.signed-badge').length, 0);
});

test('resumes saved state.way.step cleanly on reload without jumping back to thinkers', async t => {
  const mounted = await mountSetup({
    state: { way: { step: 'name', model: 'claude-code/claude-opus-5-6' } },
    models: [['claude-code/claude-opus-5-6', 'Opus 5.6']],
  });
  t.after(() => mounted.cleanup());

  const front = mounted.deck.querySelector('.obverse');
  assert.equal(front.querySelector('h1').textContent, 'What would you like to call your exocortex?');
});
