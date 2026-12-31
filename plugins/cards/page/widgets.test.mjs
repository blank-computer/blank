// Weather, Model and Projects page modules: empty states, rendering, attribution, and privacy/typography checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

class El {
  constructor(name) {
    this.name = name; this.kids = []; this.at = {}; this.listeners = {};
    this.className = ''; this.innerHTML = ''; this.value = ''; this.hidden = false; this.disabled = false; this.scrollTop = 0;
    this.classList = {
      add: (...c) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...c])].join(' '); },
      toggle: (c, on) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c);
        this.className = [...set].join(' ');
      },
      contains: c => this.className.split(/\s+/).includes(c),
    };
  }
  append(...kids) { this.kids.push(...kids); }
  replaceChildren(...kids) { this.kids = [...kids]; }
  setAttribute(k, v) { this.at[k] = String(v); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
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
  contains() { return false; }
  focus() {}
  blur() {}
}
globalThis.document = { createElement: name => new El(name), title: 'blank', documentElement: new El('html'), querySelector: () => null };
globalThis.matchMedia = () => ({ matches: false });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });

const { details, glance, weatherView } = await import('./weather.js');
const { markOf, mind, modelLabel, plansOf } = await import('./mind.js');
const { shelves } = await import('./shelf.js');

test('weather glance shows Choose a place when unset, pending place, and forecast when read', () => {
  const now = Date.UTC(2026, 5, 10, 4, 0);
  const unset = glance(null, now);
  assert.equal(unset.label, 'Weather: choose a place');
  assert.match(unset.kids.map(k => k.textContent).join(' '), /Choose a place/);

  const pending = glance({ place: 'Alderbay', at: null }, now);
  assert.match(pending.label, /Alderbay/);
  assert.match(pending.kids.map(k => k.textContent).join(' '), /Alderbay/);

  const reading = {
    place: 'Alderbay', at: now - 60_000,
    now: { temp: 18.6, feels: 17.2, code: 1, day: true, wind: 12, from: 90, uv: 5 },
    hours: [{ at: now + 3600_000, temp: 19, rain: 10, code: 2, day: true }],
    days: [{ sunrise: now - 3600_000, sunset: now + 30_000_000, top: 21, low: 11, rain: 20, uv: 6, code: 1 }],
  };
  const live = glance(reading, now);
  assert.match(live.label, /Weather in Alderbay: 19°/);
  assert.equal(details(reading, now).length, 3);
});

test('weatherView opens on Choose a place when unset, searches via server, and shows Open-Meteo credit', async () => {
  const el = new El('div');
  const calls = [];
  let picked = null;
  const view = weatherView({
    el, about: { now: () => Date.UTC(2026, 5, 10, 4, 0) }, leave: () => new El('button'),
    onPicked: w => { picked = w; },
    async fetch(url, opts) {
      calls.push([opts?.method ?? 'GET', url]);
      if (url.startsWith('/weather/search')) return { ok: true, json: async () => ({ results: [{ name: 'Alderbay', region: 'Solis', latitude: -41.2, longitude: 146.7, timezone: 'Pacific/Auckland' }] }) };
      if (url === '/weather/place') return { ok: true, json: async () => ({ weather: { place: 'Alderbay', at: Date.UTC(2026, 5, 10, 4, 0), now: { temp: 19, feels: 18, code: 1, day: true, wind: 10, from: 0, uv: 4 }, hours: [], days: [] } }) };
      return { ok: false, json: async () => ({}) };
    },
  });
  view.show(null, true);
  assert.match(el.textContent, /Choose a place/);
  assert.match(el.textContent, /Weather by Open-Meteo/);

  const input = el.querySelector('input'), form = el.querySelector('form');
  input.value = 'Alderbay';
  await form.listeners.submit[0]({ preventDefault() {} });
  assert.deepEqual(calls[0], ['GET', '/weather/search?q=Alderbay']);
  const row = el.querySelector('.place-row');
  assert.ok(row && row.textContent.includes('Alderbay'));
  await row.listeners.click[0]();
  assert.deepEqual(calls[1], ['POST', '/weather/place']);
  assert.equal(picked.place, 'Alderbay');
  assert.match(el.textContent, /Weather by Open-Meteo/);
  assert.match(el.textContent, /19°/);
});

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

test('mind opened view shows services with plans and models, On now, error retry, refusal, and no context window', async () => {
  const el = new El('div');
  const now = Date.UTC(2026, 5, 10, 4, 0);
  const sampleModels = [
    { id: 'claude-code/opus-5', name: 'Opus 5', provider: 'claude-code', service: 'Claude', usual: true, no: null },
    { id: 'claude-code/haiku-4', name: 'Haiku 4', provider: 'claude-code', service: 'Claude', usual: false, no: 'Too small for this conversation' },
    { id: 'openai-codex/gpt-6', name: 'GPT-6', provider: 'openai-codex', service: 'ChatGPT Pro', usual: true, no: null },
  ];
  const usage = [
    { id: 'claude-code', name: 'Claude', windows: [{ name: '5 hours', used: 0.25, resets: now + 3600_000 }, { name: 'Week', used: 0.12, resets: now + 86400_000 }] },
    { id: 'openai-codex', name: 'ChatGPT', windows: [{ name: 'Week', used: 0.58, resets: now + 86400_000 }] },
  ];
  let mode = 'ok', current = 'claude-code/opus-5';
  const remembered = [];
  const view = mind({
    el,
    about: { now: () => now },
    leave: () => new El('button'),
    onModels: list => remembered.push(list.length),
    async fetch(path, opts) {
      if (mode === 'error') return { ok: false, status: 500, json: async () => ({ error: 'down' }) };
      if (path === '/model') {
        const picked = JSON.parse(opts.body).model;
        if (mode === 'refuse') return { ok: false, status: 409, json: async () => ({ error: 'That model is not signed in.' }) };
        current = picked;
      }
      return { ok: true, status: 200, json: async () => ({ model: current, models: sampleModels, next: null, stayed: mode === 'stayed' ? 'Too busy' : null, busy: false }) };
    },
  });

  view.show({ model: current, work: [], usage }, true);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(remembered.at(-1), 3);
  assert.match(el.textContent, /Claude/);
  assert.match(el.textContent, /5 hours/);
  assert.match(el.textContent, /75%/);
  assert.match(el.textContent, /88%/);
  assert.match(el.textContent, /Opus 5On now/);
  assert.match(el.textContent, /ChatGPT Pro/);
  assert.match(el.textContent, /42%/);
  assert.match(el.textContent, /GPT-6/);
  assert.match(el.textContent, /1 more/);
  assert.doesNotMatch(el.textContent, /tokens|tidied|It could hold|window is empty|272k|1M/i);
  assert.equal(el.querySelector('.fills'), null);
  assert.equal(el.querySelector('.facts-of'), null);

  // Expand "1 more" to see disabled model reason, without any size number.
  el.querySelector('.more').listeners.click[0]();
  assert.match(el.textContent, /Haiku 4/);
  assert.match(el.textContent, /Too small for this conversation/);
  assert.match(el.textContent, /Fewer/);

  // 409 refusal shows on the tapped model and does NOT replace the view with "could not be read".
  mode = 'refuse';
  const buttons = [];
  const walk = node => { for (const k of node.children) { if (k.classList.contains('model')) buttons.push(k); walk(k); } };
  walk(el);
  const gptBtn = buttons.find(b => b.at['data-model'] === 'openai-codex/gpt-6');
  await gptBtn.listeners.click[0]();
  assert.match(el.textContent, /That model is not signed in\./);
  assert.doesNotMatch(el.textContent, /could not be read/);

  // Initial error shows "The models could not be read." + Retry, while still showing known plan usage.
  mode = 'error';
  view.show({ model: current, work: [], usage }, true);
  await new Promise(r => setTimeout(r, 10));
  assert.match(el.textContent, /The models could not be read\./);
  assert.match(el.textContent, /5 hours/);
  mode = 'ok';
  await el.querySelector('.retry').listeners.click[0]();
  assert.doesNotMatch(el.textContent, /could not be read/);
  assert.match(el.textContent, /Opus 5On now/);
});

test('modelLabel and plansOf format active model fallback and non-expired plans cleanly', () => {
  const now = Date.UTC(2026, 5, 10, 4, 0);
  assert.equal(modelLabel(null), 'Model');
  assert.equal(modelLabel('claude-code/claude-opus-4-6'), 'Opus 4.6');
  assert.equal(modelLabel('openai-codex/gpt-6.3-astra'), 'GPT 6.3 Astra');
  assert.ok(markOf('antigravity').includes('<svg'), 'antigravity provider has Google mark');
  assert.ok(markOf('antigravity/gemini-3-pro-high').includes('<svg'), 'antigravity model id has Google mark');
  const plans = plansOf([
    { id: 'claude-code', name: 'Claude', windows: [{ name: 'Week', used: 0.12, resets: now + 3600_000 }, { name: '5 hours', used: 0.5, resets: now - 1000 }] },
    { id: 'google', name: 'Gemini', windows: [] },
  ], now);
  assert.deepEqual(plans, [{ id: 'claude-code', name: 'Claude', spans: [{ name: 'Week', left: 88, resets: now + 3600_000 }] }]);
});

test('mind view handles Gemini absent, signed-out, and consent for sharing earlier conversation', async () => {
  const now = Date.UTC(2026, 5, 10, 4, 0);
  const claude = { id: 'claude-code/opus-5', name: 'Opus 5', provider: 'claude-code', service: 'Claude', usual: true, no: null };
  const gemini = { id: 'antigravity/gemini-3-pro-high', name: 'Gemini 3 Pro (High)', provider: 'google', service: 'Gemini', usual: true, no: null };

  // 1. Absent: shows Google download page, never installs silently
  const elAbs = new El('div');
  const vAbs = mind({
    el: elAbs, about: { now: () => now }, leave: () => new El('button'),
    async fetch() { return { ok: true, status: 200, json: async () => ({ model: claude.id, models: [claude], next: null, stayed: null, busy: false, antigravity: { status: 'absent', share: false, hasHistory: false } }) }; },
  });
  vAbs.show({ model: claude.id, work: [] }, true);
  await new Promise(r => setTimeout(r, 10));
  assert.match(elAbs.textContent, /Gemini/);
  assert.match(elAbs.textContent, /antigravity\.google\/download/);
  assert.match(elAbs.textContent, /never installs it for you/);

  // 2. Signed out: says how to sign in
  const elOut = new El('div');
  const vOut = mind({
    el: elOut, about: { now: () => now }, leave: () => new El('button'),
    async fetch() { return { ok: true, status: 200, json: async () => ({ model: claude.id, models: [claude], next: null, stayed: null, busy: false, antigravity: { status: 'signed-out', share: false, hasHistory: false } }) }; },
  });
  vOut.show({ model: claude.id, work: [] }, true);
  await new Promise(r => setTimeout(r, 10));
  assert.match(elOut.textContent, /not signed in yet/);
  assert.match(elOut.textContent, /agy/);

  // 3. Ready with history & share off: tapping Gemini asks once, says what goes to Google, yes shares, stop revokes
  const elReady = new El('div');
  const posts = [];
  let current = claude.id, share = false;
  const vReady = mind({
    el: elReady, about: { now: () => now }, leave: () => new El('button'),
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
  vReady.show({ model: current, work: [] }, true);
  await new Promise(r => setTimeout(r, 10));
  assert.match(elReady.textContent, /What you say to Gemini goes to Google\./);
  assert.match(elReady.textContent, /Earlier conversation is not shared with Google\./);

  const allBtns = root => {
    const out = [];
    const walk = n => { for (const k of n.children) { if (k.name === 'button') out.push(k); walk(k); } };
    walk(root);
    return out;
  };
  // Tap Gemini -> shows inline consent choice, does NOT switch yet
  await allBtns(elReady).find(b => b.at['data-model'] === gemini.id).listeners.click[0]();
  assert.equal(posts.length, 0);
  assert.match(elReady.textContent, /Earlier conversation is not sent unless you say yes\./);

  // Say yes -> posts { model, share: true }
  await allBtns(elReady).find(b => b.textContent.includes('Yes, share earlier conversation with Google')).listeners.click[0]();
  assert.deepEqual(posts[0], ['/model', { model: gemini.id, share: true }]);
  assert.match(elReady.textContent, /Earlier conversation is shared with Google\./);

  // Take it back with one tap -> posts /model/share { share: false }
  await allBtns(elReady).find(b => b.textContent.includes('Stop sharing earlier conversation')).listeners.click[0]();
  assert.deepEqual(posts[1], ['/model/share', { share: false }]);
  assert.match(elReady.textContent, /Earlier conversation is not shared with Google\./);
});

test('plain text sizes are at least 12px, no context window UI CSS/text remains, and no home folder or key appears in widget files', () => {
  const root = join(import.meta.dirname, '../../..');
  const css = readFileSync(join(root, 'plugins/cards/page/style.css'), 'utf8');
  for (const m of css.matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(Number(m[1]) >= 12, `small font-size: ${m[0]}`);
  assert.doesNotMatch(css, /\.fills\b|\.facts-of\b|\.track\b/);
  for (const f of ['plugins/cards/page/home.js', 'plugins/cards/page/mind.js']) {
    const text = readFileSync(join(root, f), 'utf8');
    assert.doesNotMatch(text, /context window|until it is tidied|Last tidied|Tidied today|window is empty|of what it can hold|Context:/i, f);
  }
  const files = [
    'server/weather.mjs', 'server/inbox.mjs', 'server/weather.test.mjs', 'server/inbox.test.mjs', 'server/model.test.mjs', 'server/keep.test.mjs',
    'plugins/cards/page/home.js', 'plugins/cards/page/weather.js', 'plugins/cards/page/mind.js', 'plugins/cards/page/shelf.js',
  ];
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    assert.doesNotMatch(text, /\/home\/\w|\/Users\/\w|sk_[a-z0-9]{8}|PRIVATE KEY/i, f);
  }
});
