// Screenshots of the page for review, into shots/<round>/ (git-ignored), against the running server.
// PLAYWRIGHT=<path to playwright-core> CHROME=<chromium binary> node tools/shots.mjs [round] [name filter]
// Threads are not touched: busy work and usage numbers are patched into this page's own feed.
// CORNERS=square shoots with Settings' Corners on Square. TREE=1 draws this working tree's page/ over the served one (before a release); each picture is followed by the
// alignment check: for every row that mixes icons, words and buttons, the vertical centre of each part (a word's by
// its capital height) against the row's, and the insets of its end buttons. Off by more than 1 px is marked !!.
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright-core');
import { readFileSync, existsSync } from 'node:fs';
const secret = readFileSync(`${process.env.HOME}/.blank/secret`, 'utf8').trim();
const out = new URL(`../shots/${process.argv[2] ?? '1b-2'}/`, import.meta.url).pathname;
import('node:fs').then(fs => fs.mkdirSync(out, { recursive: true }));
// A fulfilled page counts as off the machine, so Chromium's local network checks would refuse its socket.
// ANGLE's SwiftShader: headless Chromium's default software path misplaces a backdrop blur at a scale above 1 (the words
// under the frosted input bar came out sharp), so the phone pictures would not show the frost a phone draws.
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-angle=swiftshader', ...(process.env.TREE ? ['--disable-features=LocalNetworkAccessChecks'] : [])] });
const only = process.argv[3];
const tree = new URL('../page/', import.meta.url).pathname;
const TYPES = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };
const report = [];
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 800 }, BIG = { width: 1920, height: 1080 };
async function shot(name, size, { mut = 'busy', touch = false, act, crop, scale } = {}) {
  if (only && !name.includes(only)) return;
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: scale ?? (touch ? 2 : 1), hasTouch: touch, isMobile: touch });
  if (process.env.TREE) await ctx.route(/^http:\/\/127\.0\.0\.1:5070\/[\w./-]*$/, route => {
    const path = new URL(route.request().url()).pathname, file = tree + (path === '/' ? 'index.html' : path.slice(1));
    return existsSync(file) && !path.includes('..') ? route.fulfill({ body: readFileSync(file), contentType: TYPES[file.split('.').pop()] }) : route.continue();
  });
  await ctx.addInitScript(([secret, mut, corners]) => {
    try { localStorage.secret = secret; } catch { return; } // not in a sandboxed shown page
    if (corners) localStorage.corners = JSON.stringify(corners);
    const WS = WebSocket;
    window.WebSocket = class extends WS { set onmessage(f) { super.onmessage = m => { let d = JSON.parse(m.data);
      if (d.op === 'threads') {
        if (mut === 'empty') d.threads = [];
        const now = Date.now(), at = h => { const x = new Date(); x.setHours(h, 21, 0, 0); return +x; };
        const c = d.threads.find(t => t.harness === 'claude'), x = d.threads.find(t => t.harness === 'codex');
        if (c && mut !== 'empty') c.limits = { t: now - 40 * 60e3, windows: [{ name: '5 hours', used: 0.86, resets: at(23) }, { name: 'Week', used: 0.41, resets: now + 3.2 * 86400e3 }] };
        if (x && mut !== 'empty') x.limits = { t: now - 60e3, windows: [{ name: '5 hours', used: 0.22, resets: at(22) }, { name: 'Week', used: 0.08, resets: now + 5 * 86400e3 }] };
        if (mut === 'ask') { const t = d.threads.find(t => t.title?.startsWith('Small')) ?? d.threads[0]; t.archived = false;
          t.asked = [{ id: 'shot-question', question: 'Which colour for the new button?', options: [{ label: 'Pink', description: 'the brand fill' }, { label: 'Plum' }, { label: 'Graphite' }] },
            { id: 'shot-offer', offer: true, question: 'Keep Claude Code and Codex up to date with a small daily job?', options: [{ label: 'Yes' }, { label: 'No' }] }]; }
        if (mut === 'busy' || mut === 'ask') { const t = d.threads.find(t => t.title?.startsWith('Long')) ?? d.threads[0]; t.archived = false; t.busy = true;
          t.doing = { text: 'Rendering the poster at full size', since: Date.now() - 260e3, agents: [{ title: 'research', since: Date.now() - 100e3 }], jobs: [], at: Date.now() - 190e3 }; }
      }
      f({ data: JSON.stringify(d) }); }; } };
  }, [secret, mut, process.env.CORNERS]);
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log(name, 'PAGE ERROR', e.message));
  await page.goto('http://127.0.0.1:5070/');
  await page.waitForTimeout(900);
  if (act) await act(page);
  await page.waitForTimeout(700);
  const box = crop && await page.locator(crop).first().boundingBox();
  await page.screenshot({ path: out + name + '.png', clip: box ? { x: Math.max(0, box.x - 16), y: Math.max(0, box.y - 16), width: box.width + 32, height: box.height + 32 } : undefined });
  if (!crop) for (const line of await page.evaluate(measure)) report.push(`${name.padEnd(26)} ${line}`);
  // scrollbars: any element whose scrollbar takes room
  const bars = await page.evaluate(() => [...document.querySelectorAll('*')].filter(e => e.tagName !== 'INPUT' && e.offsetWidth - e.clientWidth - (parseFloat(getComputedStyle(e).borderLeftWidth) + parseFloat(getComputedStyle(e).borderRightWidth)) > 0 && getComputedStyle(e).overflowY !== 'visible').map(e => e.tagName + '#' + e.id + '.' + e.className));
  if (bars.length) console.log(name, 'SCROLLBAR', bars);
  await ctx.close();
}
// In the page: every row of mixed parts, its parts' centres against its own, its end buttons' insets.
function measure() {
  const seen = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const pad = (el, side) => parseFloat(getComputedStyle(el)[`padding${side}`]) || 0;
  const metric = el => { const c = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(el);
    c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; const m = c.measureText('H');
    return { a: m.fontBoundingBoxAscent, d: m.fontBoundingBoxDescent, cap: m.actualBoundingBoxAscent }; };
  // A part's centre: an icon's or button's box (its content box when its fill is clipped there); words by their caps.
  const centre = el => {
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) { const r = el.getBoundingClientRect(), cs = getComputedStyle(el), m = metric(el);
      const top = r.top + parseFloat(cs.borderTopWidth) + pad(el, 'Top'), h = r.bottom - parseFloat(cs.borderBottomWidth) - pad(el, 'Bottom') - top;
      const lh = cs.lineHeight === 'normal' ? h : Math.min(h, parseFloat(cs.lineHeight));
      // An input's line sits in the middle of its box; a textarea's first line at its top.
      return top + (el.tagName === 'INPUT' ? (h - lh) / 2 : 0) + (lh - m.a - m.d) / 2 + m.a - m.cap / 2; }
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() && seen(n.parentElement) ? 1 : 3 });
    const t = walk.nextNode();
    if (!t || el.matches('.icon, .mic, .pulse, .dot, .mark, .count, .asked, .rec-dot, .titles, .row-main') || el.querySelector('small')) { const r = el.getBoundingClientRect();
      if (getComputedStyle(el).backgroundClip === 'content-box') return r.top + pad(el, 'Top') + (r.height - pad(el, 'Top') - pad(el, 'Bottom')) / 2;
      return r.top + r.height / 2; }
    const range = document.createRange(); range.selectNodeContents(t); const r = range.getClientRects()[0], m = metric(t.parentElement);
    return r.top + (r.height - m.a - m.d) / 2 + m.a - m.cap / 2;
  };
  const paint = el => { const r = el.getBoundingClientRect(); if (getComputedStyle(el).backgroundClip !== 'content-box') return r;
    return { top: r.top + pad(el, 'Top'), bottom: r.bottom - pad(el, 'Bottom'), left: r.left + pad(el, 'Left'), right: r.right - pad(el, 'Right') }; };
  const out = [];
  const row = (label, box, parts, { ends = [], frame = box, line = box } = {}) => {
    if (!seen(box)) return;
    parts = parts.filter(seen); if (!parts.length) return;
    const b = line.getBoundingClientRect(), mid = b.top + b.height / 2, f = frame.getBoundingClientRect();
    const offs = parts.map(p => centre(p) - mid), bad = offs.some(o => Math.abs(o) > 1);
    let s = `${label.padEnd(22)} centres ${offs.map(o => (o >= 0 ? '+' : '') + o.toFixed(1)).join(' ')}`;
    const insets = [];
    // An inset is measured to the frame's edge where the row runs along it, else to the row's own.
    for (const [el, side] of ends) { if (!seen(el)) continue; const p = paint(el), i = {};
      if (b.top - f.top < 24) i.top = p.top - f.top;
      if (f.bottom - b.bottom < 24) i.bottom = f.bottom - p.bottom;
      i[side] = side === 'left' ? p.left - f.left : f.right - p.right;
      insets.push(i); s += `  ${side} end: ${Object.entries(i).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' ')}`; }
    const vals = insets.flatMap(i => Object.values(i));
    const off = vals.length && Math.max(...vals) - Math.min(...vals) > 1;
    out.push(`${bad || off ? '!!' : 'ok'} ${s}`);
  };
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const send = $('#send'), mic = $('#mic');
  row('composer', $('#composer'), [$('#attach'), $('#text'), send, mic], { ends: [[$('#attach'), 'left'], [seen(mic) ? mic : send, 'right']] });
  if (seen($('#working'))) { const w = $('#working'), r = w.getBoundingClientRect(), d = $('#working .pulse')?.getBoundingClientRect(), st = paint($('#stop'));
    row('working line', w, [$('#working .pulse'), $('#working .what'), ...$$('#working .since, #working .tally, #working .quiet'), $('#stop')], { ends: [[$('#stop'), 'right']] });
    if (d) out.push(`   working line: dot centre ${(d.left + d.width / 2 - r.left).toFixed(1)} from the left, stop centre ${(r.right - (st.left + st.right) / 2).toFixed(1)} from the right`); }
  row('thread head', $('#bar'), [$('#back'), $('#bar-mark'), $('#model').hidden ? $('#title') : $('.titles'), $('#more')]);
  row('dashboard head', $('#dash-bar'), [$('.brand img'), ...$$('#dash-bar .icon')]);
  for (const l of $$('#dash .label')) row(`label ${l.firstChild.textContent.trim()}`, l, [l, ...l.querySelectorAll('.count, #new')]);
  for (const r of $$('.row').slice(0, 3)) row('dashboard row', r, [r.querySelector('.mark'), r.querySelector('.row-main'), r.querySelector('.stop, .asked, .dot')].filter(Boolean));
  for (const a of $$('.ask').filter(seen).slice(0, 2)) {
    const line = a.querySelector('.answer-line');
    if (seen(line)) row('question answer line', line, [...line.children], { frame: a, ends: [[line.querySelector('input'), 'left'], [line.lastElementChild, 'right']] });
    for (const o of [...a.querySelectorAll('.option')].slice(0, 2)) row('question option', o, [o]);
  }
  for (const f of $$('.shown figcaption').filter(seen).slice(0, 2)) row('shown card foot', f, [...f.children], { frame: f.closest('.shown'), ends: [[f.lastElementChild, 'right']] });
  if (seen($('#panel'))) row('floating panel head', $('#panel > header'), [...$$('#panel > header > *, #panel-nav > *')].filter(e => e.id !== 'panel-nav' && e.id !== 'web-go').concat($$('#web-url')),
    { frame: $('#panel'), ends: [[$('#panel-close'), 'right'], ...(seen($('#web-back')) ? [[$('#web-back'), 'left']] : [])] });
  if (seen($('#sheet'))) { const head = $('#sheet > header');
    row('sheet head', head, [...head.children], { frame: $('#sheet'), ends: [[head.querySelector('.close'), 'right']] });
    for (const f of $$('#sheet .field')) row(`sheet field ${f.firstChild.textContent}`, f, [...f.children]);
    for (const p of $$('#sheet .pair')) row('sheet pair', p, [...p.children]);
    for (const b of $$('#sheet .pair button:not(.link), #sheet .wide')) row('sheet button', b, [b]); }
  for (const b of $$('#menu:not([hidden]) button').slice(0, 2)) row('menu item', b, [...b.children].length ? [...b.children] : [b], { frame: $('#menu'), ends: [[b, 'right']] });
  return out;
}
const away = async p => { if (await p.locator('#show-away').isVisible()) { await p.locator('#show-away').click(); await p.waitForTimeout(300); } };
const enter = title => async p => { await p.getByText(title, { exact: false }).first().click(); await p.waitForTimeout(600); };
const openPage = async p => { await enter('Using your blank tools: show dot')(p); };
await shot('phone-dashboard', PHONE, { touch: true });
await shot('phone-dashboard-empty', PHONE, { touch: true, mut: 'empty' });
await shot('phone-dashboard-ask', PHONE, { touch: true, mut: 'ask' });
await shot('desk-1280-dashboard', DESK, { mut: 'ask' });
await shot('desk-1920-dashboard', BIG);
await shot('desk-1280-dashboard-empty', DESK, { mut: 'empty' });
const thr = async p => { await p.locator('.row').filter({ hasText: 'Long thread' }).first().click(); await p.waitForTimeout(800); };
await shot('phone-thread', PHONE, { touch: true, act: thr });
// Typing two lines: the voice button gives way to send, and the plus sits centred (5 Dec).
await shot('phone-thread-typing', PHONE, { touch: true, act: async p => { await thr(p); await p.locator('#text').fill('Why is there something waiting on me, you do it. And this runs onto a second line'); await p.waitForTimeout(300); } });
// The input bar is an island: mid-way, the thread's words run on under and below it.
const midway = async p => { await thr(p); await p.evaluate(() => { const l = document.querySelector('#log'); l.scrollTop = (l.scrollHeight - l.clientHeight) / 2; }); };
await shot('phone-thread-midway', PHONE, { touch: true, act: midway });
await shot('desk-1280-thread-midway', DESK, { act: midway });
// The mic while the microphone is readied (a microphone that never answers), and one refused.
const readying = async p => { await p.evaluate(() => { navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); }); };
await shot('phone-thread-mic-readying', PHONE, { touch: true, act: async p => { await thr(p); await readying(p); await p.locator('#mic').click(); } });
await shot('crop-phone-mic-readying', PHONE, { touch: true, scale: 3, crop: '#composer', act: async p => { await thr(p); await readying(p); await p.locator('#mic').click(); } });
await shot('crop-phone-ask-mic-readying', PHONE, { touch: true, scale: 3, mut: 'ask', crop: '#waiting .ask', act: async p => { await readying(p); await p.locator('#waiting .mic-icon').first().click(); } });
await shot('phone-thread-mic-refused', PHONE, { touch: true, act: async p => { await thr(p); await p.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); }); await p.locator('#mic').click(); } });
await shot('phone-thread-ask', PHONE, { touch: true, act: async p => { await away(p); await p.locator('.row').filter({ hasText: 'Small test of blank; keep replies' }).first().click(); await p.waitForTimeout(900); } });
const shownPage = async p => { await p.evaluate(() => history.replaceState(null, '')); await away(p); await p.locator('.row').filter({ hasText: 'Small test of blank; keep replies' }).first().click(); await p.waitForTimeout(900);
  if (!await p.evaluate(() => { const b = [...document.querySelectorAll('.shown .open')].pop(); b?.click(); return Boolean(b); })) console.log('no page card'); await p.waitForTimeout(600); };
await shot('desk-1280-thread-panel', DESK, { act: shownPage });
await shot('desk-1920-thread-panel', BIG, { act: shownPage });
await shot('desk-1920-dashboard-panel', BIG, { act: async p => { await shownPage(p); await p.locator('#back').click(); } });
await shot('phone-thread-panel', PHONE, { touch: true, act: async p => { await thr(p); await p.evaluate(() => [...document.querySelectorAll('.shown img')].pop()?.click()); } });
await shot('desk-1280-apps', DESK, { act: p => p.locator('#apps').click() });
await shot('desk-1280-settings', DESK, { act: p => p.locator('#settings').click() });
await shot('phone-settings', PHONE, { touch: true, act: p => p.locator('#dash-settings').click() });
await shot('desk-1280-plus-menu', DESK, { act: p => p.locator('#new').click() });
await shot('desk-1280-new-thread', DESK, { act: async p => { await p.locator('#new').click(); await p.locator('#menu button').first().click(); } });
await shot('desk-1280-new-thread-settings', DESK, { act: async p => { await p.locator('#new').click(); await p.locator('#menu button').first().click(); await p.locator('#more').click(); await p.waitForTimeout(300); const s = p.locator('select').first(); const o = await s.locator('option').nth(2).getAttribute('value'); await s.selectOption(o); await p.keyboard.press('Escape'); await p.waitForTimeout(300); await p.locator('#more').click(); await p.waitForTimeout(300); } });
const web = async p => { await p.locator(p.viewportSize().width < 760 ? '#dash-browser' : '#browser').click(); await p.locator('#web-url').fill('localhost:5070/logo.png'); await p.locator('#web-url').press('Enter'); };
await shot('desk-1280-browser', DESK, { act: web });
await shot('desk-1280-browser-full', DESK, { act: async p => { await web(p); await p.locator('#panel-full').click(); } });
await shot('phone-browser', PHONE, { touch: true, act: web });
await shot('desk-1280-usage', DESK, { act: p => p.locator('#usage').click() });
await shot('phone-usage', PHONE, { touch: true, act: p => p.locator('#dash-usage').click() });
// The composer close, at 2x, for judging alignment by eye.
await shot('crop-phone-composer', PHONE, { touch: true, act: thr, crop: '#foot' });
await shot('crop-desk-composer', DESK, { act: thr, crop: '#foot', scale: 2 });
await shot('crop-phone-ask', PHONE, { touch: true, mut: 'ask', crop: '#waiting .ask' });
await browser.close();
console.log(report.join('\n'));
