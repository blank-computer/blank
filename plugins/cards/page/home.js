// Home: one sheet parted by hair lines. Weather, Model, Usage, Projects, Inbox, Browser, Feed when it has something,
// and Cards open inside the same tray; a tap on the empty space round it, or Back, returns.
// The places of the pieces are in style.css (.pieces).
import { current, FEED, unread } from '/core/state.mjs';
import { calm, day, h, time, when } from './bits.js';
import { browse } from './browser.js';
import { cards as rows } from './list.js';
import { marks } from './marks.js';
import { allowance, markOf, mind, modelLabel, plansOf, weekday } from './mind.js';
import { shelves } from './shelf.js';
import { glance, weatherView } from './weather.js';

const START = 'Ask a question or share an idea. Tap Aa below to type.';
const svg = (it, inside) => { it.innerHTML = inside; return it; };
const draw = (box, width, height, inside) => `<svg class="drawn" viewBox="0 0 ${box}" width="${width}" height="${height}" aria-hidden="true">${inside}</svg>`;
const ART = {
  feed: draw('42 48', 33, 38, '<rect class="w line" x="6" y="4" width="30" height="40" rx="7"/><path class="a" d="m16 16 13 8-13 8z"/>'),
  inbox: draw('24 24', 26, 26, '<g class="r"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></g>'),
  browser: draw('48 40', 32, 27, '<rect class="w line" x="3" y="3" width="42" height="34" rx="8"/><path stroke-width="2.6" d="M3 14h42"/><rect class="a" x="9" y="6.5" width="13" height="4.5" rx="2.2"/>'),
  projects: draw('48 40', 32, 27, '<rect class="w line" x="3" y="3" width="18" height="14" rx="4"/><rect class="w line" x="27" y="3" width="18" height="14" rx="4"/><rect class="a" x="2" y="22" width="20" height="16" rx="5"/><rect class="w line" x="27" y="23" width="18" height="14" rx="4"/>'),
  cards: draw('78 92', 76, 90, '<rect class="g" x="25" y="8" width="46" height="62" rx="11" transform="rotate(12 48 39)"/><rect class="w line" x="10" y="14" width="48" height="66" rx="11"/><path d="M22 32h24M22 43h24M22 54h14"/>'),
};
const FEED_KINDS = new Set(['page', 'video', 'audio', 'image']);

export function home({ el, about, cards: list, card, film, turned, back: goBack, fetch: load }) {
  const named = (key, name, go) => h(`button.piece.${key}`, { onclick: go }, svg(h('span.art'), ART[key]), h('span', null, name));
  const weather = h('button.piece.weather', { onclick: () => into('weather'), 'aria-label': 'Weather' });
  const brainy = h('button.piece.mind', { onclick: () => into('mind'), 'aria-label': 'Model' }, h('b', null, 'Model'));
  const usage = h('button.piece.usage', { onclick: () => into('usage'), 'aria-label': 'Usage' });
  const projects = named('projects', 'Projects', () => into('projects'));
  const inboxLabel = h('span', null, 'Connect Gmail');
  const inbox = h('button.piece.inbox', { onclick: () => now.inbox?.connected ? into('inbox') : (location.href = '/connect') }, svg(h('span.art'), ART.inbox), inboxLabel);
  const browser = named('browser', 'Browser', () => into('browser'));
  if (!window.blankShell) browser.setAttribute('aria-label', 'Search or open a new tab');
  const feed = named('feed', 'Feed', () => film(feed));
  // Always asks for the list, also with no cards yet.
  const count = h('b'), hint = h('small.hint'), cards = named('cards', 'Cards', () => list(null));
  cards.firstChild.append(count);
  cards.append(hint);
  const pieces = h('div.view.pieces', null, weather, brainy, usage, projects, inbox, browser, cards);

  // Feed is in the sheet only while it has something to show.
  function offer(name, piece, after, on) {
    if ((piece.parentNode === pieces) === on) return;
    if (on) after.after(piece); else piece.remove();
    pieces.classList.toggle(`with-${name}`, on);
  }

  // Each opened widget has the whole tray while it is open.
  const view = label => h('div.view', { 'aria-label': label, role: 'region', tabindex: -1, inert: true });
  const views = {
    weather: view('Weather'),
    mind: view('Model'),
    usage: view('Usage'),
    projects: view('Projects'),
    inbox: view('Inbox'),
    cards: view('Cards'),
  };
  views.weather.classList.add('sky-view');
  views.usage.classList.add('limits');
  views.inbox.classList.add('inbox-view');
  Object.assign(views.cards, { id: 'list', className: 'view rows' }).dataset.cardList = '';

  const into = to => { go(to); turned(); };
  const leave = (label = 'Back to Home') => h('button.leave', { onclick: () => goBack() }, label);
  const listed = rows({ el: views.cards, about, open: card, go: list, leave: leave('Back') });
  const kept = shelves({ el: views.projects, about, open: card, leave });
  const modelNames = new Map();
  let askedModel = null;
  function rememberModels(list) {
    let changed = false;
    for (const m of list ?? []) if (m?.id && m.name && modelNames.get(m.id) !== m.name) { modelNames.set(m.id, m.name); changed = true; }
    if (changed) paint();
  }
  const brain = mind({ el: views.mind, about, leave, fetch: load, onModels: rememberModels });
  const sky = weatherView({ el: views.weather, about, leave, fetch: load, onPicked(w) { now = { ...now, weather: w }; paint(); } });
  const web = browse({ leave: leave() });
  views.browser = web.el;
  const tray = h('div.tray', null, h('div.floor', null, pieces, ...Object.values(views)));
  el.append(tray);

  function ensureModelName(id) {
    if (!id || modelNames.has(id) || askedModel === id || !load) return;
    askedModel = id;
    Promise.resolve().then(() => load('/window', { cache: 'no-store' }))
      .then(async r => {
        if (!r?.ok) { if (askedModel === id) askedModel = null; return; }
        const said = await r.json().catch(() => null);
        if (said?.models) rememberModels(said.models);
      })
      .catch(() => { if (askedModel === id) askedModel = null; });
  }
  function paintModel(id, usageData, t) {
    ensureModelName(id);
    const name = id ? (modelNames.get(id) ?? modelLabel(id)) : 'Model';
    const provider = id?.includes('/') ? id.slice(0, id.indexOf('/')) : '';
    const icon = provider ? markOf(provider) : '';
    const plans = plansOf(usageData, t);
    const summary = plans.length
      ? h('span.mind-plans', null, plans.map(({ id: pid, name: pname, spans }) => {
        const it = spans.find(w => w.name === 'Week') ?? spans[0], low = it.left <= 10, pIcon = markOf(pid);
        return h(`span.plan${low ? '.low' : ''}`, { 'aria-label': `${pname}: ${it.left}% left` }, pIcon && svg(h('span.pmark', { 'aria-hidden': true }), pIcon), `${it.left}%`);
      }))
      : id ? h('span.mind-plans', null, 'Model') : null;
    const label = plans.length
      ? `${name} · ${plans.map(({ name: pname, spans }) => { const it = spans.find(w => w.name === 'Week') ?? spans[0]; return `${pname} ${it.left}% left`; }).join(', ')}`
      : name;
    brainy.title = label;
    say(brainy, [icon && svg(h('span.art', { 'aria-hidden': true }), icon), h('b', null, name), summary].filter(Boolean), label);
  }

  const drawn = new Map();
  let now = {}, inside = null, holding = false, pending = null;
  let lastCards = null, lastTargets = null, feedKeys = [], newest = null;
  let uRef, uStr = '', uKey = '', wRef, wStr = '', wKey = '', mKey = '';
  let mailData = null, mailState = 'idle', mailMsg = null, mailScroll = 0, mailReq = 0, mailAbort = null;

  function abortMail() { mailAbort?.abort(); mailAbort = null; }
  function clearMail() { abortMail(); mailReq++; mailData = null; mailState = 'idle'; mailMsg = null; mailScroll = 0; views.inbox.replaceChildren(); }
  function drawInbox() {
    const t = about.now(), box = views.inbox;
    if (mailMsg) {
      const m = mailMsg.meta;
      const body = mailMsg.state === 'loading' ? h('div.mail-state', null, 'Loading…')
        : mailMsg.state === 'error' ? h('div.mail-state', null, h('p', null, 'Couldn’t load message.'), h('button.retry', { onclick: () => openMail(m) }, 'Retry'))
        : h('div.mail-body', null, mailMsg.text || '(Empty message)');
      box.replaceChildren(leave('Back to Inbox'), h('div.mail-msg', null,
        h('h3', null, m.subject || '(No subject)'),
        h('div.mail-meta', null, h('span', null, m.from || ''), m.date ? h('span', null, when(m.date, t)) : null),
        body));
      return;
    }
    if (mailState === 'loading') return void box.replaceChildren(leave(), h('div.mail-state', null, 'Loading…'));
    if (mailState === 'disconnected') return void box.replaceChildren(leave(), h('div.mail-state', null,
      h('p', null, 'Connect Gmail to read your inbox.'),
      h('a.retry', { href: '/connect' }, 'Connect Gmail')));
    if (mailState === 'error') return void box.replaceChildren(leave(), h('div.mail-state', null,
      h('p', null, 'Inbox isn’t available.'), h('button.retry', { onclick: loadInbox }, 'Retry')));
    if (mailState !== 'ready') return void box.replaceChildren(leave());
    const kids = [leave()];
    if (mailData?.address) kids.push(h('div.mail-head', null, mailData.address));
    const msgs = mailData?.messages ?? [];
    if (!msgs.length) kids.push(h('div.mail-state', null, 'No messages.'));
    else for (const m of msgs) kids.push(h(`button.mail-row${m.unread ? '.unread' : ''}`, { onclick: () => openMail(m) },
      h('span.mail-from', null, m.unread && h('i.mail-dot', { 'aria-label': 'Unread' }), h('span', null, m.from || '')),
      m.date ? h('span.mail-time', null, when(m.date, t)) : null,
      h('span.mail-sub', null, m.subject || '(No subject)')));
    box.replaceChildren(...kids);
  }
  function loadInbox() {
    abortMail();
    const req = ++mailReq, ac = mailAbort = new AbortController();
    mailState = 'loading'; mailMsg = null;
    drawInbox();
    Promise.resolve().then(() => load('/inbox', { cache: 'no-store', signal: ac.signal }))
      .then(async r => ({ status: r.status, ok: r.ok, data: await r.json().catch(() => null) }))
      .then(({ status, ok, data }) => {
        if (req !== mailReq || inside !== 'inbox') return;
        if (status === 409 && data?.connected === false) { mailState = 'disconnected'; return drawInbox(); }
        if (!ok) { mailState = 'error'; return drawInbox(); }
        const messages = Array.isArray(data?.messages) ? data.messages.toSorted((a, b) => (b.date ?? 0) - (a.date ?? 0)) : [];
        mailData = { address: typeof data?.address === 'string' ? data.address : '', messages };
        mailState = 'ready';
        drawInbox();
      })
      .catch(err => {
        if (err?.name === 'AbortError' || req !== mailReq || inside !== 'inbox') return;
        mailState = 'error';
        drawInbox();
      });
  }
  function openMail(meta) {
    if (!mailMsg) mailScroll = views.inbox.scrollTop;
    const fresh = !mailMsg;
    abortMail();
    const req = ++mailReq, ac = mailAbort = new AbortController();
    mailMsg = { meta, state: 'loading', text: '' };
    if (fresh) turned();
    drawInbox();
    views.inbox.scrollTop = 0;
    views.inbox.focus({ preventScroll: true });
    Promise.resolve().then(() => load(`/inbox?text=${encodeURIComponent(meta.id)}`, { cache: 'no-store', signal: ac.signal }))
      .then(async r => ({ status: r.status, ok: r.ok, data: await r.json().catch(() => null) }))
      .then(({ status, ok, data }) => {
        if (req !== mailReq || inside !== 'inbox' || !mailMsg) return;
        if (status === 409 && data?.connected === false) { mailMsg = null; mailState = 'disconnected'; return drawInbox(); }
        if (!ok) { mailMsg.state = 'error'; return drawInbox(); }
        mailMsg.state = 'ready';
        mailMsg.text = typeof data?.text === 'string' ? data.text : '';
        drawInbox();
      })
      .catch(err => {
        if (err?.name === 'AbortError' || req !== mailReq || inside !== 'inbox' || !mailMsg) return;
        mailMsg.state = 'error';
        drawInbox();
      });
  }

  // Drawn anew only when it says something else, so nothing under a finger is swapped for its twin.
  const say = (it, kids, label) => {
    const text = kids.map(k => k.outerHTML ?? k).join();
    if (drawn.get(it) !== text) { drawn.set(it, text); it.replaceChildren(...kids); }
    if (label) it.setAttribute('aria-label', label);
  };
  // A column for each connected account, as full as what is left. With no reading yet the piece stands there quietly.
  function gauge(said, t) {
    const plans = plansOf(said, t);
    usage.classList.toggle('empty', !plans.length);
    if (inside === 'usage') say(views.usage, [leave(), ...plans.length ? plans.map(({ id, name, spans }) =>
      h('div.plate', null, h('h3', null, svg(h('span'), marks[id] ?? ''), name), spans.map(w => allowance(w, t))))
      : [h('div.plate', null, h('p', null, 'No reading yet.'), h('small', null, 'Usage appears here once a subscription reports its allowance.'))]]);
    if (!plans.length) return say(usage, [h('span', null, 'Usage'), h('small', null, 'No reading yet')], 'Usage: no reading yet');
    say(usage, plans.map(({ id, name, spans }) => {
      const it = spans.find(w => w.name === 'Week') ?? spans[0], low = it.left <= 10;
      const today = low && it.resets && day(it.resets, t) === 'Today';
      const back = low && it.resets && (today ? time(it.resets) : weekday(it.resets));
      return h(`div.level${low ? '.low' : it.left > 55 ? '.brim' : ''}`, { style: `--v:${it.left}`, role: 'img', 'aria-label': `${name}, ${it.name}: ${it.left}% left${back ? `, back ${back}` : ''}` },
        h('i'), h('b', null, `${it.left}`, h('small', null, '%')), svg(h('span.mark'), marks[id] ?? ''), back && h(`small.back${today ? '.hour' : ''}`, null, back));
    }), 'Usage');
  }

  function scan({ snapshot, targets }) {
    if (snapshot.cards === lastCards && targets === lastTargets) return;
    lastCards = snapshot.cards; lastTargets = targets;
    const keptCards = lastCards.filter(c => !c.retired);
    newest = keptCards.reduce((a, b) => !a || current(b).at > current(a).at ? b : a, null);
    const films = keptCards.filter(c => c.project === FEED && FEED_KINDS.has(targets[c.target]?.kind) && !targets[c.target].missing);
    feedKeys = films.map(c => c.key);
    feed.film = films.reduce((a, b) => !a || b.versions[0].at > a.versions[0].at ? b : a, null)?.key;
    offer('feed', feed, browser, films.length > 0);
  }
  function titleOf(c) {
    const { title, body = '' } = current(c).words ?? {};
    return title || body.replace(/[*`#>|]/g, '').trim().slice(0, 90) || about.target(c.target)?.name || '';
  }
  function lead(snapshot, waits) {
    const n = waits.length, c = waits[0] ?? newest, text = c ? titleOf(c) : snapshot.cards.length ? '' : START;
    count.textContent = n > 99 ? '99+' : n || '';
    if (hint.textContent !== text) hint.textContent = text;
    hint.hidden = !text;
    cards.setAttribute('aria-label', `${n ? `Cards, ${n} waiting` : 'Cards'}${text ? `. ${text}` : ''}`);
  }

  function paint() {
    const t = about.now(), min = Math.floor(t / 60000);
    if (now.usage !== uRef) { uRef = now.usage; uStr = JSON.stringify(uRef); }
    const nextU = `${inside === 'usage'}|${min}|${uStr}`;
    if (nextU !== uKey) { uKey = nextU; gauge(now.usage, t); }
    const nextM = `${now.model ?? ''}|${modelNames.get(now.model) ?? ''}|${min}|${uStr}`;
    if (nextM !== mKey) { mKey = nextM; paintModel(now.model, now.usage, t); if (inside === 'mind') brain.show(now); }
    if (now.weather !== wRef) { wRef = now.weather; wStr = JSON.stringify(wRef); }
    const nextW = `${inside === 'weather'}|${min}|${wStr}`;
    if (nextW !== wKey) {
      wKey = nextW;
      const { label, kids } = glance(now.weather, t);
      say(weather, kids.filter(Boolean), label);
      if (inside === 'weather') sky.show(now.weather, false);
    }
    const mailOn = Boolean(now.inbox?.connected);
    const label = mailOn ? 'Inbox' : 'Connect Gmail';
    if (inboxLabel.textContent !== label) inboxLabel.textContent = label;
    inbox.classList.toggle('empty', !mailOn);
    inbox.setAttribute('aria-label', label);
  }

  const GROW = { duration: 260, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'both' };
  let settle = null;
  const shown = () => holding ? 'cards' : inside;
  function grow(name, change) {
    settle?.();
    if (calm.matches || document.hidden || el.inert) return change();
    tray.classList.add('growing');
    change();
    const at = { weather, mind: brainy, usage, projects, inbox, browser, cards }[name]?.getBoundingClientRect();
    const all = pieces.parentNode.getBoundingClientRect();
    if (!at?.width || !all.width) return void tray.classList.remove('growing');
    const opens = Boolean(shown()), plate = h('div.grower', { 'aria-hidden': true });
    const small = { transform: `translate3d(${at.left - all.left}px, ${at.top - all.top}px, 0) scale(${at.width / all.width}, ${at.height / all.height})` }, full = { transform: 'none' };
    pieces.after(plate);
    const moves = opens
      ? [plate.animate([small, full], GROW), views[name].animate([{ opacity: 0, transform: 'translate3d(0, 8px, 0)' }, { opacity: 1, transform: 'none' }], { duration: 190, delay: 40, easing: 'ease-out', fill: 'both' }),
        pieces.animate([{ opacity: 1, visibility: 'visible' }, { opacity: 0, visibility: 'visible' }], { duration: 120, easing: 'ease-out', fill: 'both' })]
      : [plate.animate([{ ...full, opacity: 1 }, { ...small, opacity: 1, offset: .7 }, { ...small, opacity: 0 }], GROW),
        pieces.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 190, delay: 40, easing: 'ease-out', fill: 'both' })];
    const done = settle = () => {
      if (settle !== done) return;
      settle = null;
      for (const move of moves) move.cancel();
      plate.remove();
      tray.classList.remove('growing');
    };
    Promise.allSettled(moves.map(move => move.finished)).then(done);
  }
  function go(to) {
    if (to !== inside) grow(to ?? inside, () => turn(to));
  }
  function turn(to) {
    const from = inside;
    if (from === 'inbox') clearMail();
    if (from === 'weather') sky.close();
    if (from === 'mind') brain.close();
    inside = to;
    if (to === 'usage') paint();
    if (to === 'weather') sky.show(now.weather, true);
    if (to === 'inbox') loadInbox();
    if (to === 'projects') kept.show(now);
    if (to === 'mind') brain.show(now, true);
    if (to) views[to].scrollTop = 0;
    stand({ weather, mind: brainy, usage, projects, inbox, browser }[from]);
  }
  function stand(piece) {
    const to = shown(), next = to ? views[to] : piece && (piece.isConnected ? piece : cards);
    pieces.inert = Boolean(to);
    for (const [name, it] of Object.entries(views)) it.inert = name !== to;
    web.show(to === 'browser');
    if (!next) return;
    if (!to) { next.classList.add('returned'); next.addEventListener('blur', () => next.classList.remove('returned'), { once: true }); }
    next.focus({ preventScroll: true });
    if (to === 'browser') web.ready();
  }
  function hold({ view, project }, looking) {
    const on = view === 'list', turns = on !== holding, change = () => { holding = on; stand(cards); };
    el.dataset.place = view;
    el.dataset.scope = project ?? '';
    if (on) listed.show(now, project, turns);
    if (turns) looking ? grow('cards', change) : change();
  }
  setInterval(() => now.snapshot && !el.inert && paint(), 60000);

  function render(view, { fresh: waits, looking, holds }) {
    now = view;
    scan(view);
    lead(view.snapshot, waits);
    feed.classList.toggle('look', unread(view.snapshot, FEED).some(c => feedKeys.includes(c.key)));
    if (inside === 'projects') kept.show(view);
    if (inside === 'mind') brain.show(view);
    paint();
    hold(holds, looking);
  }

  return {
    inside: () => inside,
    depth: () => inside === 'inbox' && mailMsg ? 2 : inside ? 1 : 0,
    leave(steps = 1) {
      if (inside === 'inbox' && mailMsg && steps === 1) {
        abortMail(); mailReq++; mailMsg = null;
        drawInbox();
        views.inbox.scrollTop = mailScroll;
        views.inbox.focus({ preventScroll: true });
        return;
      }
      go(null);
    },
    sync() { if (pending) { const next = pending; pending = null; render(next.view, next); } },
    step(way) {
      const box = views[shown()] ?? pieces;
      const all = [...box.querySelectorAll(shown() === 'cards' ? 'button.row' : 'button:not(.leave)')].filter(e => e.checkVisibility?.() ?? !e.hidden);
      const at = all.indexOf(document.activeElement);
      if (all.length) all[at < 0 ? 0 : Math.max(0, Math.min(all.length - 1, at + way))]?.focus(); else box.scrollBy({ top: way * 80 });
    },
    show(view, opts) {
      web.show(opts.visible && shown() === 'browser');
      if (!opts.visible) { pending = { view, ...opts }; return; }
      pending = null;
      render(view, opts);
    },
  };
}
