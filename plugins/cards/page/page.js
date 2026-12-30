// The page. The server says what is true and the core lays his own last moves on top; this draws it: one place in
// front, and one way in and out of it.
import { asks, calm, h, icon } from './bits.js';
import { current, FEED, front, list, observed, unread } from '/core/state.mjs';
import { openLine } from './line.js';
import { land, lift } from './picture.js';
import { seen } from './seen.js';
import { home } from './home.js';
import { deck } from './card.js';
import { dock } from './dock.js';
import { first } from './first.js';
import { called, wear } from './look.js';

const asked = new URLSearchParams(location.search);
const far = { now: Date.now, fetch: (...what) => fetch(...what), dial: () => new WebSocket(`${location.origin.replace('http', 'ws')}/ws`) };
const page = document.querySelector('#page'), part = id => page.querySelector(`#${id}`);
const depth = { home: 0, list: 1, card: 2, history: 2, stage: 3 };

let line = null, view = null, was = null, tapped = null, inHand = null;
let landing = Promise.resolve(), turn = 0, checking = 0;
let cardMap = new Map(), projectMap = new Map(), indexedCards = null, indexedProjects = null;
function index() {
  if (view.snapshot.cards !== indexedCards) { indexedCards = view.snapshot.cards; cardMap = new Map(indexedCards.map(c => [c.key, c])); }
  if (view.projects !== indexedProjects) { indexedProjects = view.projects; projectMap = new Map(indexedProjects.map(p => [p.id, p])); }
}
const card = key => cardMap.get(key);
const mine = () => view.snapshot.devices.find(d => d.device === line.device), places = () => mine().stack;
// What is on top as the server knows it. A question is not in its record of cards.
const top = () => { const it = seen(); return asks(it?.key) ? null : it; };
const here = () => { const t = view && top(), part = t?.view === 'stage' ? deckView.part() : null; return { visit: line?.visit(), top: part ? { ...t, part } : t }; };
const FEED_KINDS = new Set(['page', 'video', 'audio', 'image']);
const inFeed = (stack = places()) => stack.length >= 2 && stack.at(-1).view === 'stage' && stack.at(-2).view === 'card' && stack.at(-2).project === FEED;
const feedList = () => view.snapshot.cards.filter(c => c.project === FEED && !c.retired && FEED_KINDS.has(view.targets[c.target]?.kind) && !view.targets[c.target]?.missing)
  .toSorted((a, b) => b.versions[0].at - a.versions[0].at || a.key.localeCompare(b.key));

const about = {
  now: far.now,
  card,
  target: id => view.targets[id],
  // What can be opened, by the card it belongs to. Its button says Play, so its name does not, and an address is no name.
  thing(key, v) {
    const c = card(key), t = about.target(c?.target);
    return t && { ...t, key, target: c.target, v: v ?? current(c).v, failed: c.failed, title: t.name,
      name: /^(image|[\w-]+(\.[\w-]+)+)$/i.test(t.name) ? '' : t.name.replace(/^Play (.)/, (_, first) => first.toUpperCase()) };
  },
  project: id => projectMap.get(id),
};

// Whatever he does himself comes before opening the next card for him.
const act = (...events) => line.act(...events);
const say = (message, more) => line.say({ type: 'say', ...message }, more);
// `from` is what he tapped. It grows into what opens, and what closes on Home or the list shrinks back into it.
function open(key, { from = null, stage = false, project, v } = {}) {
  tapped = from;
  if (from && depth[was.view] < 2) inHand = from;
  act({ type: 'open', by: 'user', key, v: v ?? current(card(key)).v, stage, project });
}

const keyBack = () => dockView.mode() === 'rest' && !deckView.held() && (was?.view !== 'home' || homeView.inside()) && pop();
const homeView = home({ el: part('home'), about, back: keyBack, fetch: far.fetch,
  cards: project => act({ type: 'list', project }), card: (key, from, stage = false) => open(key, { from, stage }),
  film(from) { if (from.film) open(from.film, { from, project: FEED, stage: true }); else dockView.tell('No film yet.'); },
  tell: text => dockView.tell(text), turned: () => remember(behind()) });
function feedGo(dir) {
  if (!inFeed()) return false;
  const items = feedList(), idx = items.findIndex(c => c.key === was?.key), next = items[idx + dir];
  if (!next) return false;
  act({ type: 'back' }, { type: 'back' }, { type: 'open', by: 'user', key: next.key, v: current(next).v, stage: true, project: FEED });
  return true;
}
const deckView = deck({ el: part('deck'), about, act, say: (text, top) => say({ text, ...here(), top }),
  turned: () => day.turned(), open, beneath: () => { homeView.sync(); return part('home'); }, shape: () => ({ wide: wide() }), back: leave, feedGo,
  live: () => { landing.then(deckView.focus); settle(); },
  answers: id => far.fetch(`/answers/${encodeURIComponent(id)}`).then(r => r.json()).then(r => r.ok) });
const dockView = dock({ el: part('dock'), back: keyBack, say, here, page, rest() { deckView.focus(); if (view) draw(view); } });
const day = first({ page, deck: deckView, open: key => open(key), tell: (text, ms) => dockView.tell(text, ms), words: () => line.words(), rest: () => dockView.mode() === 'rest', again: () => view && line && day.draw(view, front(view.snapshot, line.device), line.sending()) });
const belongs = h('button.belongs', { 'aria-label': 'All cards of this project', hidden: true }, h('span'), icon('open', 16));
part('deck').append(belongs);
function next() { act({ type: 'next', key: unread(view.snapshot)[0]?.key ?? null }); }

// Tapping negative space goes back once via history: around any card, tray detail or opened media. Never while
// speaking, typing, dragging, swiping, or over selected text or controls.
const empty = el => el === page || el === part('home') || el === part('deck');
const placeId = () => `${was?.view ?? ''}:${was?.key ?? ''}:${homeView.inside() ?? ''}:${homeView.depth()}`;
let press = {};
addEventListener('pointerdown', e => {
  press = { rest: dockView.mode() === 'rest', empty: e.button === 0 && empty(e.target) && getSelection().isCollapsed, at: placeId(), x: e.clientX, y: e.clientY };
}, true);
function leave() { if (press.rest && dockView.mode() === 'rest' && !deckView.held() && (was?.view !== 'home' || homeView.inside())) pop(); }

const spot = place => depth[place.view] > 1 ? deckView.pic() : inHand?.isConnected ? inHand : null;
const wide = () => innerWidth > 900 || innerWidth > innerHeight, shape = () => page.classList.toggle('wide', wide());

function draw(latest) {
  view = latest;
  index();
  window.blankOpen ??= tapped => notice(tapped);
  // Nothing changes under his finger. Letting go of the card draws what came meanwhile.
  if (deckView.held()) return;
  const s = view.snapshot, stack = places(), place = front(s, line.device), fresh = unread(s);
  // A question comes forward by itself where nothing is in front, and never while he speaks or types.
  if (place.view === 'home' && asks(fresh[0]?.key) && dockView.mode() === 'rest') return next();
  const moved = !was || ['view', 'key', 'project'].some(k => was[k] !== place[k]);
  const swiped = moved && depth[was?.view] > 1 && !deckView.front();
  // What opens or closes in its own card stays where it is.
  const inside = moved && was?.key && was.key === place.key && was.view !== 'history' && place.view !== 'history';

  // Home's tray holds the list, so either is Home in front. What the tray holds waits there under a card.
  const home = depth[place.view] < 2, looking = Boolean(was) && depth[was.view] < 2;

  // Take hold of the picture where it is now, change everything, then let it land where it belongs.
  const from = was && moved && !swiped && !inside && !(home && looking) && (tapped?.isConnected ? tapped : spot(was) ?? (place.view === 'stage' && dockView.mic));
  const held = from && lift(from);
  tapped = null;
  page.classList.toggle('still', Boolean(held));
  shape();
  homeView.show(view, { fresh, visible: home, looking: looking && home, holds: stack.findLast(p => depth[p.view] < 2) });
  const shown = stack.findLastIndex(p => depth[p.view] === 2), scope = stack[shown]?.project ?? null, feed = inFeed(stack);
  deckView.show(s, { ...mine(), stack: stack.slice(0, shown + 1) }, { rise: moved && !held && !swiped, opened: place.view === 'stage' ? place : null, feed, speaks: Boolean(view.speaks), voicePending: Boolean(view.voicePending) });

  for (const [name, on] of [['home', home], ['deck', !home]]) {
    part(name).classList.toggle('on', on);
    part(name).inert = !on;
  }
  part('home').classList.toggle('near', !home);
  // Inside a project its name stands over the card, and opens the list of its cards.
  const inProject = place.view !== 'stage' && list(s, scope).length > 1 && about.project(scope);
  belongs.hidden = !inProject;
  if (inProject) { belongs.firstChild.textContent = inProject.name; belongs.onclick = () => act({ type: 'list', project: scope }); }
  deckView.stir(!home);
  if (view.look) wear(view.look);
  const openReply = place.view === 'card' && place.key === 'hello'
    && !s.cards.some(c => !c.retired && !asks(c.key) && c.key !== 'hello' && c.key !== 'understood')
    && !line.sending() && !view.work.some(w => w.id === 'one');
  const placeholder = openReply ? (called() === 'blank' ? 'Type a name for me…' : `Type to ${called()}…`) : '';
  dockView.show({ home, voice: view.voice, open: openReply, placeholder });
  page.classList.toggle('first', !s.cards.length);
  page.classList.toggle('preview', Boolean(view.preview));
  page.classList.toggle('practice', view.speaks === 'practice');
  document.title = view.preview ? `${called()} · preview` : called();

  was = place;
  const to = held && spot(place);
  if (to) landing = land(held, to);
  page.classList.remove('still');
  if (home) inHand = null;
  remember(behind());
  if (moved || (!checking && !same(front(s, line.device), observed(s, line.device)))) settle();
  if (line) queueMicrotask(() => view === latest && day.draw(view, front(view.snapshot, line.device), line.sending()));
}

// Tell the server what is really on top once it has stopped moving, whenever that is not what it already knows. A page
// put out of sight says so at once, because it may be stopped the next moment.
const same = (a, b) => a === b || Boolean(a && b) && ['view', 'key', 'v', 'project', 'target'].every(k => a[k] === b[k]);
function settle() {
  const mine = checking = ++turn;
  // Wait for active sheet/section/card animations rather than a long blind timer, so we never report prematurely.
  const moving = () => {
    if (document.hidden) return Promise.resolve();
    const els = [part('home'), part('deck'), ...part('deck').querySelectorAll('.gone, .sunk')];
    return Promise.allSettled(els.flatMap(e => e.getAnimations()).map(a => a.finished));
  };
  landing.then(moving).then(() => setTimeout(() => {
    if (mine !== checking) return;
    checking = 0;
    const s = view.snapshot, now = top(), sure = same(now, front(s, line.device)) ? now : null;
    if (!same(sure, observed(s, line.device))) line.act({ type: 'report', top: sure });
    if (sure?.view === 'stage') deckView.played();
  }, document.hidden || calm.matches ? 0 : 60));
}

// One Back. Tapping negative space, the phone's own Back, Esc and the hidden keyboard route all come through this one
// listener. The browser keeps a step for every place behind the one in front, and takes its time over each change, so the
// next one waits for the last and never double-pops.
let steps = history.state?.steps ?? 0, want = steps, going = false, popping = false, popTimer = 0;
// The apps open this page with the secret behind the #. It has done its work, and leaves the address.
history.replaceState(history.state ?? { steps }, '', location.pathname + location.search);
// What is open inside Home's tray is a step too, under whatever he opened from there.
// Feed opens a stage over its card as one step so a single Back returns where he came from.
const behind = () => places().length - 1 - (inFeed() ? 1 : 0) + homeView.depth();
const go = by => { going = true; history.go(by); };
function pop(by = -1) {
  if (going || popping || steps <= 0) return;
  popping = true;
  clearTimeout(popTimer);
  popTimer = setTimeout(() => { popping = false; }, 400);
  by === -1 ? history.back() : history.go(by);
}
function remember(places = want) {
  want = places;
  if (going) return;
  while (steps < want) history.pushState({ steps: ++steps }, '');
  if (want < steps) go(want - steps);
}
addEventListener('popstate', e => {
  clearTimeout(popTimer);
  popping = false;
  const to = e.state?.steps ?? 0;
  if (going) { going = false; steps = to; return remember(); }
  if (dockView.mode() !== 'rest') { dockView.quit(); return history.pushState({ steps }, ''); }
  if (to > steps) return go(steps - to); // there is no forward here
  const by = steps - to, feed = inFeed(), deep = places().length - 1 - (feed ? 1 : 0);
  steps = to;
  if (by > deep) homeView.leave(by - deep);
  if (deep) act(...Array(Math.min(by, deep) + (feed ? 1 : 0)).fill({ type: 'back' }));
});
addEventListener('keydown', e => {
  if (e.key === 'Escape') dockView.mode() !== 'rest' ? dockView.quit() : (was?.view !== 'home' || homeView.inside()) && pop();
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') deckView.step(e.key === 'ArrowRight');
  if (was?.key && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'PageDown' || e.key === 'PageUp')) {
    const dir = e.key === 'ArrowDown' || e.key === 'PageDown' ? 1 : -1;
    if (inFeed()) { e.preventDefault(); deckView.feedStep(dir); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); deckView.read(dir); }
  }
  if (depth[was?.view] < 2 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); homeView.step(e.key === 'ArrowDown' ? 1 : -1); }
});
addEventListener('resize', () => { shape(); if (view) draw(view); });
document.addEventListener('visibilitychange', () => {
  if (view) settle();
});

// He tapped a notice of the phone app: it names a card, or only says that something waits for him.
function notice(id) {
  const key = card(id) ? id : unread(view.snapshot)[0]?.key;
  if (key && was.view === 'stage') act({ type: 'back' });
  if (key) open(key);
}
// A step of the way in, asked for in the conversation. It waits until he is done speaking or typing.
function away(to) { if (dockView.mode() === 'rest' && !line.sending()) location.href = to; else setTimeout(away, 400, to); }
// A notice while blank is out of sight opens the card it is about.
function notify({ key, title, body }) {
  if (!document.hidden || globalThis.Notification?.permission !== 'granted') return;
  const note = new Notification(title, { body, tag: key });
  note.onclick = () => { focus(); note.close(); open(key); };
}

addEventListener('click', e => { if (!e.button && press.empty && empty(e.target) && press.at === placeId() && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) leave(); });

shape();
line = await openLine({ kind: asked.get('device') ?? (matchMedia('(pointer: coarse)').matches ? 'phone' : 'laptop'),
  far, draw, sending: dockView.sending, late: dockView.late, notify, go: away });
dockView.keep(line);
// For the walk that takes the pictures.
window.blank3 = { far, line, seen, view: () => view };

// The time, on the laptop only: a phone has it in its own bar. It is set again as each minute turns, and when he comes back.
{
  const face = document.createElement('time'), show = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit' });
  let next = 0;
  const tell = () => {
    clearTimeout(next);
    const now = new Date();
    face.textContent = show.format(now);
    next = setTimeout(tell, 60_050 - now.getTime() % 60_000);
  };
  face.className = 'clock';
  page.append(face);
  document.addEventListener('visibilitychange', () => document.hidden || tell());
  tell();
}
