// Home: one sheet parted by hair lines. Usage (combined allowances + model switcher), Projects, Messages,
// Browser, Feed when it has something, and Cards open inside the same tray; a tap on the empty space round it,
// or Back, returns. The places of the pieces are in style.css (.pieces).
import { FEED, unread } from '/core/state.mjs';
import { calm, h, when } from './bits.js';
import { browse } from './browser.js';
import { cards as rows } from './list.js';
import { called } from './look.js';
import { shelves } from './shelf.js';
import { usage as spending } from './usage.js';

const svg = (it, inside) => { it.innerHTML = inside; return it; };
const draw = (box, width, height, inside) => `<svg class="drawn" viewBox="0 0 ${box}" width="${width}" height="${height}" aria-hidden="true">${inside}</svg>`;
const ART = {
  feed: draw('42 48', 33, 38, '<rect class="w line" x="6" y="4" width="30" height="40" rx="7"/><path class="a" d="m16 16 13 8-13 8z"/>'),
  inbox: draw('48 40', 32, 27, '<rect class="w line" x="3" y="3" width="42" height="34" rx="8"/><path stroke-width="2.6" d="m5.5 6.5 15.5 13.5a4.6 4.6 0 0 0 6 0L42.5 6.5"/><circle class="a" cx="24" cy="21" r="5.5"/>'),
  browser: draw('48 40', 32, 27, '<rect class="w line" x="3" y="3" width="42" height="34" rx="8"/><path stroke-width="2.6" d="M3 14h42"/><rect class="a" x="9" y="6.5" width="13" height="4.5" rx="2.2"/>'),
  projects: draw('48 40', 32, 27, '<rect class="w line" x="3" y="3" width="18" height="14" rx="4"/><rect class="w line" x="27" y="3" width="18" height="14" rx="4"/><rect class="a" x="2" y="22" width="20" height="16" rx="5"/><rect class="w line" x="27" y="23" width="18" height="14" rx="4"/>'),
  cards: draw('78 92', 76, 90, '<rect class="g" x="25" y="8" width="46" height="62" rx="11" transform="rotate(12 48 39)"/><rect class="w line" x="10" y="14" width="48" height="66" rx="11"/><path d="M22 32h24M22 43h24M22 54h14"/>'),
};
const FEED_KINDS = new Set(['page', 'video', 'audio', 'image']);

export function home({ el, about, cards: list, waiting, card, film, turned, back: goBack, fetch: load, compose }) {
  const named = (key, name, go) => h(`button.piece.${key}`, { onclick: go }, svg(h('span.art'), ART[key]), h('span', null, name));
  const projects = named('projects', 'Projects', () => into('projects'));
  const inbox = named('inbox', 'Messages', () => into('inbox'));
  const browser = named('browser', 'Browser', () => into('browser'));
  if (!window.blankShell) browser.setAttribute('aria-label', 'Search or open a new tab');
  const feed = named('feed', 'Feed', () => film(feed));
  // The card always stands on it, and beside it how many wait. A tap opens the waiting card, and with none all cards.
  const count = h('b'), cards = named('cards', 'Cards', () => count.textContent && waiting ? waiting() : list(null));
  cards.firstChild.append(count);

  // Each opened widget has the whole tray while it is open.
  const view = label => h('div.view', { 'aria-label': label, role: 'region', tabindex: -1, inert: true });
  const views = {
    usage: view('Usage'),
    projects: view('Projects'),
    inbox: view('Messages'),
    cards: view('Cards'),
  };
  views.inbox.classList.add('inbox-view');
  Object.assign(views.cards, { id: 'list', className: 'view rows' }).dataset.cardList = '';

  const into = to => { go(to); turned(); };
  const leave = (label = 'Back to Home') => h('button.leave', { onclick: () => goBack() }, label);
  const listed = rows({ el: views.cards, about, open: card, go: list, leave: leave('Back') });
  const kept = shelves({ el: views.projects, about, open: card, openProject: slug => list(slug), compose, leave, fetch: load });
  const plans = spending({ el: views.usage, about, leave, open: () => into('usage'), fetch: load }), usage = plans.piece;
  const web = browse({ leave: leave() });
  views.browser = web.el;

  const pieces = h('div.view.pieces', null, usage, projects, inbox, browser, cards);
  const tray = h('div.tray', null, h('div.floor', null, pieces, ...Object.values(views)));
  el.append(tray);

  // Feed is in the sheet only while it has something to show.
  function offer(name, piece, after, on) {
    if ((piece.parentNode === pieces) === on) return;
    if (on) after.after(piece); else piece.remove();
    pieces.classList.toggle(`with-${name}`, on);
  }

  let now = {}, inside = null, holding = false, pending = null;
  let lastCards = null, lastTargets = null, feedKeys = [];
  let mailData = null, mailState = 'idle', mailMsg = null, mailScroll = 0, mailReq = 0, mailAbort = null;

  function abortMail() { mailAbort?.abort(); mailAbort = null; }
  function clearMail() { abortMail(); mailReq++; mailData = null; mailState = 'idle'; mailMsg = null; mailScroll = 0; views.inbox.replaceChildren(); }
  function drawInbox() {
    const t = about.now(), box = views.inbox, who = called();
    if (mailMsg) {
      const m = mailMsg.meta;
      const body = mailMsg.state === 'loading' ? h('div.mail-state', null, 'Loading…')
        : mailMsg.state === 'error' ? h('div.mail-state', null, h('p', null, 'Couldn’t load message.'), h('button.retry', { onclick: () => openMail(m) }, 'Retry'))
        : h('div.mail-body', null, mailMsg.text || '(Empty message)');
      box.replaceChildren(leave('Back to Messages'), h('div.mail-msg', null,
        h('h3', null, m.subject || '(No subject)'),
        h('div.mail-meta', null, h('span', null, m.from || ''), m.date ? h('span', null, when(m.date, t)) : null),
        body));
      return;
    }
    if (mailState === 'loading') return void box.replaceChildren(leave(), h('div.mail-state', null, 'Loading…'));
    if (mailState === 'disconnected') return void box.replaceChildren(leave(),
      h('div.plate.mail-connect', null,
        h('h3', null, 'Connect your email'),
        h('p', null, `Connect Gmail so ${who} can read your inbox without sending or changing anything.`),
        h('a.retry', { href: '/connect' }, 'Connect Gmail')),
      h('div.plate.mail-connect', null,
        h('h3', null, 'Messaging services & MCP'),
        h('p', null, `Connect Slack, Discord, Telegram, or other messaging tools that work well for agents via MCP servers or APIs. Just ask ${who} to connect one.`)));
    if (mailState === 'error') return void box.replaceChildren(leave(), h('div.mail-state', null,
      h('p', null, 'Messages aren’t available right now.'), h('button.retry', { onclick: loadInbox }, 'Retry')));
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
    if (!now.inbox?.connected) {
      mailState = 'disconnected'; mailMsg = null;
      drawInbox();
      return;
    }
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

  function scan({ snapshot, targets }) {
    if (snapshot.cards === lastCards && targets === lastTargets) return;
    lastCards = snapshot.cards; lastTargets = targets;
    const keptCards = lastCards.filter(c => !c.retired);
    const films = keptCards.filter(c => c.project === FEED && FEED_KINDS.has(targets[c.target]?.kind) && !targets[c.target].missing);
    feedKeys = films.map(c => c.key);
    feed.film = films.reduce((a, b) => !a || b.versions[0].at > a.versions[0].at ? b : a, null)?.key;
    offer('feed', feed, browser, films.length > 0);
  }

  function paint() {
    plans.show(now);
    if (inside === 'inbox' && now.inbox?.connected && mailState === 'disconnected') loadInbox();
  }

  const GROW = { duration: 260, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'both' };
  let settle = null;
  const shown = () => holding ? 'cards' : inside;
  function grow(name, change) {
    settle?.();
    if (calm.matches || document.hidden || el.inert) return change();
    tray.classList.add('growing');
    change();
    const at = { usage, projects, inbox, browser, cards }[name]?.getBoundingClientRect();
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
    if (from === 'usage') plans.close();
    if (from === 'projects') kept.close();
    inside = to;
    if (to === 'usage') plans.open(now);
    if (to === 'inbox') loadInbox();
    if (to === 'projects') kept.open(now);
    if (to) views[to].scrollTop = 0;
    stand({ usage, projects, inbox, browser }[from]);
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
    const n = waits.length;
    count.textContent = n > 99 ? '99+' : n || '';
    cards.setAttribute('aria-label', n ? `Cards, ${n} waiting` : 'Cards');
    feed.classList.toggle('look', unread(view.snapshot, FEED).some(c => feedKeys.includes(c.key)));
    if (inside === 'projects') kept.show(view);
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
