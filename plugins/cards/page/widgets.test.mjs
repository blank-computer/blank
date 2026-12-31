// Home screen widgets: combined Usage (home bars + opened model switcher), Messages (envelope icon + in-tray connect),
// Cards (clean icon + unread badge, no subtitle text), Projects shelves, and privacy/typography checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/core/state.mjs') return nextResolve(new URL('core/state.mjs', root).href, context);
    return nextResolve(specifier, context);
  },
});

class El {
  constructor(name) {
    this.name = name; this.tagName = name.toUpperCase(); this.kids = []; this.at = {}; this.dataset = {}; this.listeners = {};
    this.className = ''; this.innerHTML = ''; this.value = ''; this.hidden = false; this.disabled = false; this.inert = false; this.scrollTop = 0;
    this.parentNode = null;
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
      if (k instanceof El) k.parentNode = this;
      this.kids.push(k);
    }
  }
  after(...kids) {
    if (!this.parentNode) return;
    const idx = this.parentNode.kids.indexOf(this);
    if (idx < 0) return;
    for (const k of kids) if (k instanceof El) k.parentNode = this.parentNode;
    this.parentNode.kids.splice(idx + 1, 0, ...kids);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.kids = this.parentNode.kids.filter(k => k !== this);
    this.parentNode = null;
  }
  replaceChildren(...kids) {
    for (const k of this.kids) if (k instanceof El) k.parentNode = null;
    this.kids = [];
    this.append(...kids);
  }
  setAttribute(k, v) { this.at[k] = String(v); }
  getAttribute(k) { return this.at[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  get firstChild() { return this.kids[0] ?? null; }
  get children() { return this.kids.filter(k => k instanceof El); }
  get textContent() { return this.kids.map(k => k instanceof El ? k.textContent : String(k)).join(''); }
  set textContent(v) { this.kids = [String(v)]; }
  get outerHTML() { return `<${this.name} class="${this.className}">${this.innerHTML || this.kids.map(k => k instanceof El ? k.outerHTML : String(k)).join('')}</${this.name}>`; }
  querySelector(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (const k of this.children) {
      if (cls ? k.classList.contains(cls) : k.name === sel) return k;
      const deep = k.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [], cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (const k of this.children) {
      if (cls ? k.classList.contains(cls) : k.name === sel) out.push(k);
      out.push(...k.querySelectorAll(sel));
    }
    return out;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; }
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
  contains() { return false; }
  focus() {}
  blur() {}
}
globalThis.document = { createElement: name => new El(name), title: 'blank', documentElement: new El('html'), hidden: false, querySelector: () => null };
globalThis.window = globalThis;
globalThis.location = { href: 'http://127.0.0.1:5070/', origin: 'http://127.0.0.1:5070', pathname: '/', search: '' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = () => true;
globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realSetInterval(...args); id.unref?.(); return id; };

const { markOf, plansOf, usage } = await import('./usage.js');
const { relativeTime, shelves } = await import('./shelf.js');
const { home } = await import('./home.js');

test('shelves shows empty hint without private names, deduplicates by name, and opens stage', () => {
  const el = new El('div'), opened = [];
  const shelf = shelves({
    el,
    about: { thing: k => ({ k1: { picture: null, failed: false, kind: 'page' }, k2: { picture: null, failed: false, kind: 'page' } }[k]) },
    open: (...a) => opened.push(a),
    leave: () => new El('button'),
  });
  shelf.show({ kept: [] });
  assert.match(el.textContent, /Ask blank to keep a game, an animation or a video/);

  shelf.show({ kept: [
    { key: 'k2', shelf: 'games', name: 'Orbit', at: Date.UTC(2026, 5, 10) },
    { key: 'k1', shelf: 'games', name: 'orbit', at: Date.UTC(2026, 5, 9) },
  ] });
  assert.match(el.textContent, /Games/);
  const btn = el.querySelector('.tile');
  assert.equal(btn.at['data-card-key'], 'k2');
  btn.listeners.click[0]();
  assert.deepEqual(opened, [['k2', null, true]]);
});

test('shelves renders card projects, discovered work folders, and quiet connect prompt', async () => {
  const now = Date.UTC(2026, 5, 10, 12, 0);
  assert.equal(relativeTime(now - 3600_000, now), 'Today');
  assert.equal(relativeTime(now - 86_400_000, now), 'Yesterday');
  assert.equal(relativeTime(now - 3 * 86_400_000, now), '3d ago');

  const el = new El('div'), openedProjects = [], composed = [];
  let payload = {
    connected: false,
    groups: [{ slug: 'boat-build', name: 'Boat build', count: 3, updatedAt: now - 1000, latestKey: 'k9', latestTitle: 'Keel plan' }],
    folders: [],
  };
  const shelf = shelves({
    el,
    about: { now: () => now, thing: () => null },
    open: () => {},
    openProject: slug => openedProjects.push(slug),
    compose: text => composed.push(text),
    leave: () => new El('button'),
    fetch: async () => ({ ok: true, status: 200, json: async () => payload }),
  });

  // Disconnected: renders card project AND quiet connect prompt plate with link to /connect/work.
  shelf.open({ kept: [] });
  await new Promise(r => setTimeout(r, 15));
  assert.match(el.textContent, /Boat build/);
  assert.match(el.textContent, /3 cards/);
  assert.match(el.textContent, /Keel plan/);
  assert.match(el.textContent, /Connect your work folders so blank sees what you’re working on\./);
  const link = el.querySelector('.proj-link');
  assert.equal(link.at.href, '/connect/work');

  // Clicking card project opens its card list.
  el.querySelector('.proj-row').listeners.click[0]();
  assert.deepEqual(openedProjects, ['boat-build']);

  // Connected with work folders: renders Working on plates, hides connect prompt, clicking opens composer.
  payload = {
    connected: true,
    groups: payload.groups,
    folders: [
      { id: 'f1', name: 'alpha-app', parent: 'Projects', marker: 'git', updatedAt: now - 1800_000 },
      { id: 'f2', name: 'notes-kit', parent: 'Work', marker: 'node', updatedAt: now - 2 * 86_400_000 },
    ],
  };
  shelf.open({ kept: [] });
  await new Promise(r => setTimeout(r, 15));
  assert.match(el.textContent, /Working on/);
  assert.match(el.textContent, /alpha-app/);
  assert.match(el.textContent, /Today/);
  assert.match(el.textContent, /Projects/);
  assert.match(el.textContent, /2d ago/);
  assert.equal(el.querySelector('.proj-connect'), null, 'connect prompt hidden once folders are connected');

  el.querySelector('.work-plate').listeners.click[0]();
  assert.equal(composed.length, 1);
  assert.match(composed[0], /alpha-app/);
});

test('combined usage tile shows vertical bars on Home and opens unified allowances + model switcher', async () => {
  const el = new El('div');
  const now = Date.UTC(2026, 5, 10, 4, 0);
  const sampleModels = [
    { id: 'claude-code/opus-5', name: 'Opus 5', provider: 'claude-code', service: 'Claude', usual: true, no: null },
    { id: 'claude-code/haiku-4', name: 'Haiku 4', provider: 'claude-code', service: 'Claude', usual: false, no: 'Too small for this conversation' },
    { id: 'openai-codex/gpt-6', name: 'GPT-6', provider: 'openai-codex', service: 'ChatGPT Pro', usual: true, no: null },
  ];
  const usageData = [
    { id: 'claude-code', name: 'Claude', windows: [{ name: '5 hours', used: 0.25, resets: now + 3600_000 }, { name: 'Week', used: 0.12, resets: now + 86400_000 }] },
    { id: 'openai-codex', name: 'ChatGPT', windows: [{ name: 'Week', used: 0.58, resets: now + 86400_000 }] },
    { id: 'google', name: 'Gemini', windows: [] },
  ];
  let mode = 'ok', current = 'claude-code/opus-5', openedCount = 0;
  const u = usage({
    el,
    about: { now: () => now },
    leave: () => new El('button'),
    open: () => { openedCount++; },
    async fetch(path, opts) {
      if (mode === 'error') return { ok: false, status: 500, json: async () => ({ error: 'down' }) };
      if (path === '/model') {
        const picked = JSON.parse(opts.body).model;
        if (mode === 'refuse') return { ok: false, status: 409, json: async () => ({ error: 'That model is not signed in.' }) };
        current = picked;
      }
      return { ok: true, status: 200, json: async () => ({ model: current, models: sampleModels, next: null, stayed: null, busy: false }) };
    },
  });

  // Home tile shows vertical allowance bars for Claude, ChatGPT, Gemini.
  u.show({ model: current, work: [], usage: usageData });
  const cols = u.piece.querySelectorAll('.level');
  assert.equal(cols.length, 3);
  assert.match(cols[0].at['aria-label'], /Claude: 88% left/);
  assert.match(cols[1].at['aria-label'], /ChatGPT: 42% left/);
  assert.match(cols[2].at['aria-label'], /Gemini: could not be read/);
  u.piece.listeners.click[0]();
  assert.equal(openedCount, 1);

  // Opened view shows allowances + models + On now, with no spending breakdown or context window.
  u.open({ model: current, work: [], usage: usageData });
  await new Promise(r => setTimeout(r, 10));
  assert.match(el.textContent, /Claude/);
  assert.match(el.textContent, /5 hours/);
  assert.match(el.textContent, /75%/);
  assert.match(el.textContent, /88%/);
  assert.match(el.textContent, /Opus 5On now/);
  assert.match(el.textContent, /ChatGPT Pro/);
  assert.match(el.textContent, /42%/);
  assert.match(el.textContent, /GPT-6/);
  assert.match(el.textContent, /1 more/);
  assert.doesNotMatch(el.textContent, /This week|tokens|tidied|It could hold|window is empty|272k|1M/i);

  // Expand "1 more" to see disabled model reason.
  el.querySelector('.more').listeners.click[0]();
  assert.match(el.textContent, /Haiku 4/);
  assert.match(el.textContent, /Too small for this conversation/);
  assert.match(el.textContent, /Fewer/);

  // 409 refusal shows on tapped model without breaking the view.
  mode = 'refuse';
  const gptBtn = el.querySelectorAll('.model').find(b => b.at['data-model'] === 'openai-codex/gpt-6');
  await gptBtn.listeners.click[0]();
  assert.match(el.textContent, /That model is not signed in\./);
  assert.doesNotMatch(el.textContent, /could not be read/);

  // Initial error shows Retry while still displaying known allowance bars.
  mode = 'error';
  u.open({ model: current, work: [], usage: usageData });
  await new Promise(r => setTimeout(r, 10));
  assert.match(el.textContent, /The models could not be read\./);
  assert.match(el.textContent, /5 hours/);
  mode = 'ok';
  await el.querySelector('.retry').listeners.click[0]();
  assert.doesNotMatch(el.textContent, /could not be read/);
  assert.match(el.textContent, /Opus 5On now/);
});

test('usage view handles Gemini standalone agy CLI note, signed-out, and consent for sharing earlier conversation', async () => {
  const now = Date.UTC(2026, 5, 10, 4, 0);
  const claude = { id: 'claude-code/opus-5', name: 'Opus 5', provider: 'claude-code', service: 'Claude', usual: true, no: null };
  const gemini = { id: 'antigravity/gemini-3-pro-high', name: 'Gemini 3 Pro (High)', provider: 'google', service: 'Gemini', usual: true, no: null };

  // 1. Absent: shows standalone agy CLI install command, NEVER telling user to download full desktop app.
  const elAbs = new El('div');
  const uAbs = usage({
    el: elAbs, about: { now: () => now }, leave: () => new El('button'), open() {},
    async fetch() { return { ok: true, status: 200, json: async () => ({ model: claude.id, models: [claude], next: null, stayed: null, busy: false, antigravity: { status: 'absent', share: false, hasHistory: false } }) }; },
  });
  uAbs.open({ model: claude.id, work: [] });
  await new Promise(r => setTimeout(r, 10));
  assert.match(elAbs.textContent, /Gemini/);
  assert.match(elAbs.textContent, /antigravity\.google\/cli\/install\.sh/);
  assert.doesNotMatch(elAbs.textContent, /antigravity\.google\/download/);

  // 2. Signed out: says how to sign in with agy.
  const elOut = new El('div');
  const uOut = usage({
    el: elOut, about: { now: () => now }, leave: () => new El('button'), open() {},
    async fetch() { return { ok: true, status: 200, json: async () => ({ model: claude.id, models: [claude], next: null, stayed: null, busy: false, antigravity: { status: 'signed-out', share: false, hasHistory: false } }) }; },
  });
  uOut.open({ model: claude.id, work: [] });
  await new Promise(r => setTimeout(r, 10));
  assert.match(elOut.textContent, /not signed in yet/);
  assert.match(elOut.textContent, /agy/);

  // 3. Ready with history & share off: inline consent prompt, yes shares, stop revokes.
  const elReady = new El('div');
  const posts = [];
  let current = claude.id, share = false;
  const uReady = usage({
    el: elReady, about: { now: () => now }, leave: () => new El('button'), open() {},
    async fetch(path, opts) {
      if (opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        posts.push([path, body]);
        if (typeof body.share === 'boolean') share = body.share;
        if (body.model) current = body.model;
      }
      return { ok: true, status: 200, json: async () => ({ model: current, models: [claude, gemini], next: null, stayed: null, busy: false, antigravity: { status: 'ready', share, hasHistory: true } }) };
    },
  });
  uReady.open({ model: current, work: [] });
  await new Promise(r => setTimeout(r, 10));
  assert.match(elReady.textContent, /What you say to Gemini goes to Google\./);
  assert.match(elReady.textContent, /Earlier conversation is not shared with Google\./);

  const btnBy = pred => elReady.querySelectorAll('button').find(pred);
  await btnBy(b => b.at['data-model'] === gemini.id).listeners.click[0]();
  assert.equal(posts.length, 0);
  assert.match(elReady.textContent, /Earlier conversation is not sent unless you say yes\./);

  await btnBy(b => b.textContent.includes('Yes, share earlier conversation with Google')).listeners.click[0]();
  assert.deepEqual(posts[0], ['/model', { model: gemini.id, share: true }]);
  assert.match(elReady.textContent, /Earlier conversation is shared with Google\./);

  await btnBy(b => b.textContent.includes('Stop sharing earlier conversation')).listeners.click[0]();
  assert.deepEqual(posts[1], ['/model/share', { share: false }]);
  assert.match(elReady.textContent, /Earlier conversation is not shared with Google\./);
});

test('Home has 5 clean pieces (no Weather, no separate Model), Messages envelope icon + in-tray connect, and no Cards subtitle text', () => {
  const el = new El('section');
  let waited = 0, listed = 0, turned = 0;
  const hView = home({
    el,
    about: { now: () => Date.UTC(2026, 5, 10, 4, 0), target: () => null, thing: () => null },
    cards: () => { listed++; },
    waiting: () => { waited++; },
    card: () => {},
    film: () => {},
    turned: () => { turned++; },
    back: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ address: 'me@example.com', messages: [] }) }),
  });

  const snap = {
    cards: [{ key: 'hello', retired: false, project: null, versions: [{ v: '1:0', at: 1, read: false, words: { title: 'Welcome', body: 'Hello' } }] }],
  };
  hView.show({ snapshot: snap, targets: {}, kept: [], usage: null, inbox: { connected: false } }, {
    fresh: snap.cards,
    visible: true,
    looking: true,
    holds: { view: 'home', project: null },
  });

  const pieces = el.querySelector('.pieces').children;
  assert.equal(pieces.length, 5, 'Home has exactly 5 pieces without Feed');
  assert.equal(el.querySelector('.weather'), null, 'Weather tile is gone');
  assert.equal(el.querySelector('.mind'), null, 'Separate Model tile is gone');

  // Messages tile uses exact envelope icon and opens in-tray connect prompt when disconnected.
  const msgTile = el.querySelector('.inbox');
  assert.equal(msgTile.textContent, 'Messages');
  assert.match(msgTile.outerHTML, /viewBox="0 0 48 40"/);
  assert.match(msgTile.outerHTML, /<circle class="a" cx="24" cy="21" r="5\.5"\/>/);
  msgTile.listeners.click[0]();
  assert.equal(hView.inside(), 'inbox');
  const inboxView = el.querySelector('.inbox-view');
  assert.match(inboxView.textContent, /Connect Gmail/);
  assert.match(inboxView.textContent, /MCP/);
  assert.equal(turned, 1);

  // Cards tile has badge 1, NO subtitle/hint text, and tapping opens waiting card when count > 0, list when 0.
  const cardsTile = el.querySelector('.cards');
  assert.equal(cardsTile.querySelector('.hint'), null, 'no subtitle hint element on Cards tile');
  assert.equal(cardsTile.querySelector('b').textContent, '1');
  assert.equal(cardsTile.textContent, '1Cards');
  cardsTile.listeners.click[0]();
  assert.equal(waited, 1, 'tapping Cards with unread badge opens waiting card');
  assert.equal(listed, 0);

  hView.show({ snapshot: snap, targets: {}, kept: [], usage: null, inbox: { connected: false } }, {
    fresh: [],
    visible: true,
    looking: true,
    holds: { view: 'home', project: null },
  });
  assert.equal(cardsTile.querySelector('b').textContent, '');
  cardsTile.listeners.click[0]();
  assert.equal(listed, 1, 'tapping Cards with no unread badge opens card list');
});

test('markOf and plansOf handle provider icons and expired windows cleanly', () => {
  const now = Date.UTC(2026, 5, 10, 4, 0);
  assert.ok(markOf('antigravity').includes('<svg'));
  assert.ok(markOf('antigravity/gemini-3-pro-high').includes('<svg'));
  const plans = plansOf([
    { id: 'claude-code', name: 'Claude', windows: [{ name: 'Week', used: 0.12, resets: now + 3600_000 }, { name: '5 hours', used: 0.5, resets: now - 1000 }] },
    { id: 'google', name: 'Gemini', windows: [] },
  ], now);
  assert.deepEqual(plans, [
    { id: 'claude-code', name: 'Claude', spans: [{ name: 'Week', left: 88, resets: now + 3600_000 }, { name: '5 hours', left: 100, resets: null }] },
    { id: 'google', name: 'Gemini', spans: [] },
  ]);
});

test('plain text sizes are at least 12px, no context window UI CSS/text remains, and no home folder or key appears in widget files', () => {
  const codeRoot = join(import.meta.dirname, '../../..');
  const css = readFileSync(join(codeRoot, 'plugins/cards/page/style.css'), 'utf8');
  for (const m of css.matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(Number(m[1]) >= 12, `small font-size: ${m[0]}`);
  assert.doesNotMatch(css, /\.fills\b|\.facts-of\b|\.track\b/);
  for (const f of ['plugins/cards/page/home.js', 'plugins/cards/page/usage.js']) {
    const text = readFileSync(join(codeRoot, f), 'utf8');
    assert.doesNotMatch(text, /context window|until it is tidied|Last tidied|Tidied today|window is empty|of what it can hold|Context:/i, f);
  }
  const files = [
    'server/inbox.mjs', 'server/inbox.test.mjs', 'server/model.test.mjs', 'server/keep.test.mjs',
    'server/projects.mjs', 'server/projects.test.mjs',
    'plugins/cards/page/home.js', 'plugins/cards/page/usage.js', 'plugins/cards/page/shelf.js',
    'plugins/onboarding/setup.js', 'plugins/onboarding/setup.css',
  ];
  for (const f of files) {
    const text = readFileSync(join(codeRoot, f), 'utf8');
    assert.doesNotMatch(text, /\/home\/\w|\/Users\/\w|sk_[a-z0-9]{8}|PRIVATE KEY/i, f);
  }
});
