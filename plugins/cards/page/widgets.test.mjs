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
const { short } = await import('./mind.js');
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

test('short formats token counts cleanly', () => {
  assert.deepEqual([short(500), short(12400), short(1_000_000)], ['500', '12k', '1M']);
});

test('plain text sizes are at least 12px and no home folder or key appears in widget files', () => {
  const root = join(import.meta.dirname, '../../..');
  const css = readFileSync(join(root, 'plugins/cards/page/style.css'), 'utf8');
  for (const m of css.matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(Number(m[1]) >= 12, `small font-size: ${m[0]}`);
  const files = [
    'server/weather.mjs', 'server/inbox.mjs', 'server/weather.test.mjs', 'server/inbox.test.mjs', 'server/model.test.mjs', 'server/keep.test.mjs',
    'plugins/cards/page/home.js', 'plugins/cards/page/weather.js', 'plugins/cards/page/mind.js', 'plugins/cards/page/shelf.js',
  ];
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    assert.doesNotMatch(text, /\/home\/\w|\/Users\/\w|sk_[a-z0-9]{8}|PRIVATE KEY/i, f);
  }
});
