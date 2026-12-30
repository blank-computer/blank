// The card in front, the one waiting under it, the swipe, and the pull that makes what is open in a card larger.
import { calm, day, ease, easeGo, h, icon, ms, noClick, T, tick, time, when } from './bits.js';
import { ahead, BACK, behind, current, FORWARD } from '/core/state.mjs';
import { drawn, leaf } from './leaf.js';
import { media } from './media.js';
import { pic } from './picture.js';
import { hush, saying, voiceButton } from './spoken.js';
import { typeset } from './words.js';

// How far he drags before the card commits without a flick, and how fast a flick has to be.
const COMMIT = 56, FLICK = .42;
// The side a card goes to when he goes on, and comes back in from.
const ON = FORWARD === 'left' ? -1 : 1;
// Up to here words stand large by themselves.
const FEW = 200;

export function deck({ el, about, act, say, open, beneath, live, answers, back, shape, feedGo, turned = () => {} }) {
  const pile = h('div.pile', null, h('i'), h('i')), running = media({ act, live, answers, back, feedGo: dir => stepFeed(dir) });
  el.append(pile);
  // `last` is the card he was on before, there only while it comes in. `before` is its key, and null when there is none.
  let front = null, next = null, last = null, before = null, seen = null, scope = null, hold = null, leaving = [], feedDir = 0;
  let voiceState = { speaks: true, pending: false };
  const inFeed = () => Boolean(front?.opened && front.el.hasAttribute('data-feed'));
  function stepFeed(dir) {
    if (!inFeed() || !dir) return false;
    if (feedGo?.(dir)) { feedDir = dir; return true; }
    if (!calm.matches) front.el.animate([{ transform: 'none' }, { transform: `translate3d(0, ${-dir * 14}px, 0)` }, { transform: 'none' }], { duration: T.move, easing: ease });
    return false;
  }

  // What there is to see is on the front, and all words are on the back: what is open, the thing the card is about, a drawing
  // made for it, or up to four things it names. With nothing to see the words are its one side, and so are a question's,
  // which has its answers among them.
  function face(card, v, opened) {
    const own = about.thing(card.key, opened?.v ?? v.v), named = v.links.map(key => about.thing(key)).filter(Boolean);
    const asks = (v.choices ?? []).map(c => ({ ...c, picture: about.target(c.target)?.picture }));
    const drawing = own || asks.length ? null : drawn(v.drawing);
    const shown = opened ? [own] : asks.length || drawing ? [] : (own ? [own] : named).filter(t => t.picture).slice(0, 4);
    return { own, named, asks, drawing, shown };
  }

  // A picture, and on it the one button that opens it. Everywhere else a tap turns the card. A still picture is seen whole.
  function tile(it, t, many) {
    const still = t.kind === 'image', small = still || many, says = still ? 'See it large' : t.failed ? 'Try again' : t.act;
    const made = pic(t.picture, still && !many ? 'div.pic.entire' : 'div.pic', h(small ? 'button.go.small' : 'button.go', { 'data-play': t.act.toLowerCase(), 'aria-label': `${says}: ${t.name || t.title}`,
      onclick: () => open(t.key, { stage: true, v: t.key === it.key ? it.v : undefined, from: made }) }, icon(still ? 'large' : t.act.toLowerCase(), 18), !small && says));
    return made;
  }

  // Tapping an answer says it, the same as speaking it, unless it has something of its own to do. A card that has only
  // just come under his finger takes none.
  function answer(it, { name, go }) {
    if (it.picked || performance.now() - it.since < T.move) return;
    tick(8);
    mark(it, name, true);
    if (go) go(); else say(name, { view: 'card', project: scope, key: it.key, v: it.v });
  }
  function mark(it, name, force = false) {
    if (!force && it.picked === name && it.el.hasAttribute('data-picked') === Boolean(name)) return;
    it.picked = name;
    it.el.toggleAttribute('data-picked', Boolean(name));
    for (const one of it.el.querySelectorAll('[data-name]')) one.classList.toggle('picked', one.dataset.name === name);
  }

  function words(card, v, { own, named, asks, shown }, canVoice) {
    const now = about.now(), old = [], said = [when(v.at, now)];
    // On its face a card has its words and its time. The things it names and the last few versions it was before, each by
    // its time, come when he asks for them. A day is said once, and so is its half.
    if (v === current(card)) for (const x of card.versions.toReversed()) {
      const at = when(x.at, now), before = old.at(-1)?.at ?? v.at, [hour, half] = time(x.at).split(' ');
      if (x.shell || old.length > 2 || said.includes(at)) continue;
      said.push(at);
      old.push({ at: x.at, v: x.v, text: day(x.at, now) !== day(before, now) ? at : time(before).endsWith(half) ? hour : `${hour} ${half}` });
    }
    const link = t => {
      const mine = t === own, verb = t.act.toLowerCase(), small = !mine && t.picture ? pic(t.picture) : icon(verb, mine ? 18 : 14);
      const pill = h(mine ? 'button.go' : 'button.pill', { 'data-play': mine && verb, onclick: () => open(t.key, { stage: true, v: mine ? v.v : undefined, from: small.matches('.pic') ? small : pill }) },
        small, h('span', null, !mine ? t.name || t.act : t.failed ? 'Try again' : v.words?.title === t.title ? t.act : `${t.act} ${t.name}`));
      return pill;
    };
    const more = named.length + old.length > 0, bare = asks.some(a => !a.picture);
    return h('div.words', null,
      v.words ? h('div.text', null, v.words.title && h('h2', null, v.words.title), typeset(v.words.body), v.exact && h('p.exact', null, v.exact))
        : h('div.coming', { role: 'status', 'aria-label': 'The words are on their way' }, h('i'), h('i')),
      asks.length > 0 && h(!bare ? 'div.asks.tiled' : asks.length > 5 ? 'div.asks.some' : 'div.asks', { 'data-n': !bare && asks.length },
        asks.map(a => bare ? h('button', { 'data-name': a.name, onclick: () => answer(front, a) }, a.name) : ask(a)),
        bare && asks.length > 5 && h('button.more', { onclick: e => all(e.target) }, 'More')),
      h(more ? 'footer.some' : 'footer', null,
        canVoice && !own && !v.drawing && !shown.length && voiceButton(v.v),
        own && !shown.length && link(own),
        own?.name && shown.length > 0 && !`${v.words?.title} ${v.words?.body}`.includes(own.name) && h('b', null, own.name),
        h('time', null, v === current(card) ? when(v.at, now) : `As it was at ${when(v.at, now)}`),
        more && h('button.all', { 'aria-label': 'More', onclick: e => all(e.target) }, '···'),
        more && h('div.rest', null, named.map(link),
          old.length > 0 && h('span.earlier', null, 'Earlier', old.map(({ v, text }) => h('button', { onclick: () => act({ type: 'history', v }) }, text))))));
  }
  function ask(a) {
    const made = pic(a.picture, 'button.pic', h('span.name', null, a.name));
    made.dataset.name = a.name;
    made.onclick = () => answer(front, a);
    return made;
  }
  const all = button => button.parentElement.classList.remove('some');

  function build(s, place, opened) {
    const it = { key: place.key, view: place.view, el: h('article.card', { 'data-place': place.view, 'data-card-key': place.key }) };
    fill(it, s, place, opened);
    return it;
  }

  // The same card with something new on it. What is open in it is `opened`: it runs where its picture is, and nothing that
  // comes meanwhile touches it. Returns whether its words or its size are new.
  function fill(it, s, place, opened) {
    const card = about.card(place.key) ?? s.cards.find(c => c.key === place.key);
    const v = card.versions.find(x => x.v === place.v) ?? current(card), shows = face(card, v, opened), sized = `${innerWidth}x${innerHeight}`;
    let changed = it.sized !== sized;
    Object.assign(it, { card, sized, v: v.v });
    Object.assign(it.el.dataset, { place: opened ? 'stage' : it.view, cardV: opened?.v ?? v.v });
    if (opened) Object.assign(it.el.dataset, { target: opened.target, openSurface: shows.own.kind });
    else for (const k of ['target', 'openSurface']) delete it.el.dataset[k];
    if (!(opened && it.opened)) sides(it, v, shows);
    if (opened && !it.opened && it.leaf.over) turn(it);
    it.el.classList.toggle('open', it.opened = Boolean(opened));
    if (!opened) enlarge(it);
    it.el.classList.toggle('few', (v.words?.title ?? '').length + (v.words?.body ?? '').length + (v.exact ?? '').length < FEW);
    const canVoice = Boolean(v.say && (card.key === 'hello' ? voiceState.speaks : (voiceState.speaks || !voiceState.pending)));
    const text = JSON.stringify([v.v, v.words, canVoice, v === current(card), card.versions.length, shows.asks, shows.shown.length, [shows.own, ...shows.named].map(t => t && [t.name, t.failed, t.picture?.src])]);
    if (it.text !== text) {
      const old = it.el.querySelector('.words'), made = words(card, v, shows, canVoice);
      changed = true;
      it.text = text;
      if (!old) (it.leaf?.back ?? it.el).prepend(made);
      else if (old.innerHTML !== made.innerHTML) {
        old.replaceWith(made);
        if (!calm.matches) for (const kid of made.children) kid.animate([{ opacity: 0, transform: 'translate3d(0, 4px, 0)' }, { opacity: 1, transform: 'none' }], { duration: T.move, easing: ease, fill: 'backwards' });
      }
    }
    mark(it, v.choices && (v.picked ?? it.picked), changed);
    return changed;
  }

  // Its front, when it has something to see. What comes new to a card he has turned leaves it as he turned it.
  function sides(it, v, { drawing, shown }) {
    const kind = drawing ? 'drawing' : shown.length ? 'pictures' : '', words = it.el.querySelector('.words');
    if (it.kind !== kind) {
      it.leaf?.stir(false);
      const was = it.leaf?.el;
      it.kind = kind; it.look = null;
      it.leaf = kind ? leaf() : null;
      if (words) (it.leaf?.back ?? it.el).prepend(words);
      was?.remove();
      if (kind) {
        it.leaf.el.append(h('button.pull', { 'aria-label': 'Back to the front of the card', onclick: () => act({ type: 'back' }) }));
        it.leaf.el.append(Object.assign(turner(it, 'Turn over to read'), { className: 'turner low' }));
        it.leaf.back.append(turner(it, 'Turn back to the front'));
        it.el.prepend(it.leaf.el);
      }
      it.el.classList.toggle('turns', Boolean(kind));
      it.el.classList.remove('over');
    }
    const said = v.words?.title ?? v.words?.body?.slice(0, 120) ?? 'A drawing';
    const look = JSON.stringify(drawing ? [v.v, v.drawing, said] : shown.map(t => [t.key, t.name, t.act, t.failed, t.picture?.src]));
    if (it.look === look) return;
    it.look = look; it.pic = null;
    if (!kind) return;
    if (drawing) { it.leaf.draw(drawing, said); if (v.say) it.leaf.front.append(voiceButton(v.v)); }
    else {
      const made = shown.map(t => tile(it, t, shown.length > 1));
      it.pic = made.length > 1 ? null : made[0];
      it.leaf.front.replaceChildren(it.pic ?? h('div.tiled', { 'data-n': made.length }, made));
    }
    it.leaf.front.append(turner(it, 'Turn over to read'));
  }
  // Turning is neither reading nor going anywhere: nobody is told, and every card he comes to shows its front.
  // The mark of it stands in the same corner of either side.
  const turner = (it, says) => h('button.turner', { 'aria-label': says, onclick: () => turns() && turn(it) }, icon('turn', 22));
  function turn(it) {
    const keys = it.leaf.el.contains(document.activeElement);
    getSelection().removeAllRanges();
    if (!it.leaf.over) it.el.querySelector('.text')?.scrollTo(0, 0);
    const over = it.leaf.turn();
    it.el.classList.toggle('over', over);
    if (keys) it.leaf[over ? 'back' : 'front'].querySelector('.turner').focus({ preventScroll: true });
    if (it.opened && !over) running.focus();
    if (over) turned();
  }
  // What is open runs on while he reads, and is neither moved nor loaded again. A picture seen large and the Feed have no words to turn to.
  const turns = () => Boolean(front?.leaf) && !(front.opened && (front.el.dataset.openSurface === 'image' || inFeed())) && !el.inert && !hold;

  // Only what is open in a card can be another size than all others, and what waits under it has the same edges.
  function enlarge(it, high) {
    for (const el of it === front ? [it.el, pile] : [it.el]) if (high) el.style.setProperty('--tall', `${high}px`); else el.style.removeProperty('--tall');
  }

  // Where a card stands `n` to the side, and how far it leans there. A flight is given whole to the browser, which then needs
  // nothing from the page: it goes straight on where the lean has reached its end.
  const LEAN = 6 / .022;
  const at = n => ({ transform: `translate3d(${n}px, 0, 0) rotate(${Math.max(-6, Math.min(6, n * .022))}deg)` });
  const path = (from, to) => [from, ...[-LEAN, LEAN].filter(n => (n - from) * (n - to) < 0).sort((a, b) => (a - b) * (to - from)), to].map(n => ({ ...at(n), offset: (n - from) / (to - from) }));
  const put = (it, n) => { it.n = n; it.el.style.transform = n ? at(n).transform : ''; }, out = it => ON * ((innerWidth + it.el.offsetWidth) / 2 + 60);
  function slide(it, from, to, how) {
    const flight = it.el.animate(from === to ? [at(from), at(to)] : path(from, to), how);
    it.el.classList.add('moving');
    // He may have taken hold of it in the air, and then it is still on its way.
    flight.finished.finally(() => { if (it !== front || !hold?.going) it.el.classList.remove('moving'); });
    return flight;
  }

  function bring() {
    last = build(seen, { view: 'card', key: before });
    last.el.classList.add('last');
    last.el.inert = true;
    pile.before(last.el);
    last.out = out(last);
  }

  // How far his hand has gone. Going on, the card tracks 1:1 with his finger and what is under it rises smoothly.
  // Going back, the card before it tracks 1:1 over this one. With none before it, it gives a little.
  function lean(n) {
    const on = n * ON > 0, comes = !on && n !== 0 && Boolean(before), under = hold?.under ?? next?.el ?? beneath();
    if (comes && !last) bring();
    if (last) put(last, last.out + (comes ? n : 0));
    put(front, on ? n : comes ? 0 : n / (1 + Math.abs(n) / 40));
    const p = on ? Math.min(1, Math.abs(n) / 160) : 0;
    if (under.classList.contains('next')) {
      under.style.opacity = on ? Math.min(1, p * 2.4) : '';
      under.style.transform = on ? `translate3d(0, ${(1 - p) * 9}px, 0) scale(${.955 + p * .045})` : '';
    } else {
      under.style.opacity = on ? p : '';
      under.style.transform = on ? `scale(${1.04 - p * .04})` : '';
    }
    under.classList.toggle('rising', on);
  }

  // It is his the moment he lets go. The card in his hand and the one he saw under it, or coming in, are what the swipe
  // means, so nothing has to answer before the next card is his to swipe.
  function fly(on, from = 0, speed = 0) {
    if (!on && !last) bring();
    const gone = front, came = last, to = on ? next : came, far = on ? (hold?.out ?? out(gone)) : came.out, way = on ? far - from : far + from;
    const duration = calm.matches ? 1 : Math.max(130, Math.min(T.move, Math.abs(way) / Math.max(2.2, Math.abs(speed) * 1.4)));
    const riseP = on ? Math.min(1, Math.abs(from) / 160) : 1;
    lean(0);
    hold = front = last = null;
    gone.leaf?.stir(false);
    gone.el.classList.replace('front', on ? 'gone' : 'sunk');
    (on ? came : next)?.el.remove();
    if (!on) { next = came; put(next, 0); slide(next, way, 0, { duration, easing: ease }); }
    else if (to && riseP < 1 && !calm.matches) to.el.animate([{ opacity: Math.min(1, riseP * 2.4), transform: `translate3d(0, ${(1 - riseP) * 9}px, 0) scale(${.955 + riseP * .045})` }, { opacity: 1, transform: 'none' }], { duration: T.fast, easing: ease });
    const left = on ? slide(gone, from, far, { duration, easing: speed ? easeGo : ease, fill: 'forwards' })
      : gone.el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.96)' }], { duration, easing: ease, fill: 'forwards' });
    left.finished.finally(() => gone.el.remove());
    // What is open in a card ends with it.
    act(...gone.opened ? [{ type: 'back' }] : [], { type: 'swipe', key: gone.key, v: gone.v, direction: on ? FORWARD : BACK, next: !on || to?.waits ? to.key : null });
  }

  const grip = (id, x, y) => { hold = { id, x, y, dx: 0, n: 0, speed: 0, t: performance.now() }; };
  function pull(dx) {
    const t = performance.now();
    hold.speed = .7 * (dx - hold.dx) / Math.max(1, t - hold.t) + .3 * hold.speed;
    Object.assign(hold, { dx, t, n: dx });
    if (!hold.off && Math.abs(dx) > COMMIT && (dx * ON > 0 || before)) { hold.off = true; tick(10); }
    lean(dx);
  }
  function release(his = true) {
    const { n, speed, dx } = hold, on = dx * ON > 0, from = front.n ?? 0, came = last;
    // Brought back or thrown the other way, it stays, and so it does when the phone took the touch for its own Back.
    front.el.classList.remove('moving');
    const far = Math.abs(dx) > COMMIT, goes = his && (on || before) && (far ? speed * Math.sign(dx) > -.2 : Math.abs(dx) > 18 && speed * Math.sign(dx) > FLICK);
    if (goes) { if (!hold.off) tick(10); return fly(on, n, speed); }
    lean(0);
    hold = null;
    if (from) slide(front, from, 0, { duration: ms(T.move), easing: ease });
    last = null;
    if (came) slide(came, came.out + (on ? 0 : n), came.out, { duration: ms(T.fast + 40), easing: ease }).finished.finally(() => came.el.remove());
    act(); // what came while it was in his hand
  }

  // What starts on an open game stays the game's: the page never hears of it. On the card, sideways is always the swipe.
  // On the phone, up and down on its bottom edge makes what is open smaller or larger.
  const ready = () => front?.view === 'card' && !el.inert && !hold;
  // A card that is still coming in is there at once when he takes hold of it.
  function begin() {
    hold.going = true;
    front.el.classList.add('moving');
    for (const flight of front.el.getAnimations()) flight.finish();
    hold.out = out(front);
    hold.under = next?.el ?? beneath();
  }
  el.addEventListener('pointerdown', e => {
    if (inFeed()) {
      if (e.button || el.inert || hold || !e.target.closest('.front') || e.target.closest('.scrub')) return;
      hold = { id: e.pointerId, x: e.clientX, y: e.clientY, dy: 0, speed: 0, t: performance.now(), feed: true };
      return;
    }
    // With a mouse, dragging across the words selects them. A wide table or a line of code moves by itself.
    if (e.button || !ready() || !e.target.closest('.front, .sunk') || e.pointerType === 'mouse' && e.target.closest('.text')) return;
    grip(e.pointerId, e.clientX, e.clientY);
    hold.wide = e.target.closest('.wider, .belongs');
    // The game keeps the keys.
    if (!e.target.closest('.pull')) return;
    e.preventDefault();
    if (!shape().wide) hold.edge = { high: front.el.offsetHeight };
  });
  el.addEventListener('pointermove', e => {
    if (hold?.id !== e.pointerId) return;
    const dx = e.clientX - hold.x, dy = e.clientY - hold.y, { edge } = hold;
    if (hold.feed) {
      if (!hold.going) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { hold.going = true; el.setPointerCapture(e.pointerId); }
        else if (Math.abs(dx) > 12) hold = null;
        if (!hold?.going) return;
      }
      const t = performance.now();
      hold.speed = .7 * (dy - hold.dy) / Math.max(1, t - hold.t) + .3 * hold.speed;
      Object.assign(hold, { dy, t });
      front.el.style.transform = `translate3d(0, ${dy * .4}px, 0)`;
      return;
    }
    if (!hold.going) {
      if (Math.abs(dy) > (edge ? 4 : 10) && Math.abs(dy) > Math.abs(dx)) {
        if (!edge) return void (hold = null);
        hold.sizing = true;
      }
      else if (Math.abs(dx) < 6) return;
      else if (hold.wide) return void (hold = null);
      begin();
      el.setPointerCapture(e.pointerId);
    }
    if (!hold.sizing) return pull(dx);
    // The card stands in the middle, so it grows at both ends for its edge to stay under his finger.
    enlarge(front, Math.max(180, Math.min(innerHeight, edge.high + 2 * dy)));
  });
  for (const end of ['pointerup', 'pointercancel']) el.addEventListener(end, e => {
    if (hold?.id !== e.pointerId) return;
    if (hold.feed) {
      const { going, dy, speed } = hold;
      hold = null;
      if (!going) return;
      noClick();
      front.el.style.transform = '';
      if (end === 'pointerup' && (Math.abs(dy) > 48 || Math.abs(speed) > .35)) stepFeed(dy < 0 ? 1 : -1);
      else if (!calm.matches && dy) front.el.animate([{ transform: `translate3d(0, ${dy * .4}px, 0)` }, { transform: 'none' }], { duration: T.fast, easing: ease });
      return;
    }
    if (!hold.going) return void (hold = null);
    noClick();
    if (!hold.sizing) return release(end === 'pointerup');
    hold = null;
    front.el.classList.remove('moving');
    act();
  });
  // A tap on a card turns it, on either side. A drag is no tap, wherever it ends, and neither is one on a link or a button, or
  // that marks words or lets go of marked ones, or that has just closed what was open. A screen reader has the mark for it.
  let press = null;
  addEventListener('pointerdown', e => { press = e.isPrimary && !e.button && { it: front, x: e.clientX, y: e.clientY, clean: getSelection().isCollapsed }; }, true);
  addEventListener('pointermove', e => { if (press && e.isPrimary && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) press = null; }, true);
  el.addEventListener('click', e => {
    const was = press;
    press = null;
    if ((!e.detail || was?.clean && was.it === front) && turns() && (!front.opened || front.leaf.over) && e.target.isConnected && e.target.closest('.front') && !e.target.closest('a, button') && getSelection().isCollapsed) turn(front);
  });
  // Enter and Space do it when nothing else has the keys.
  addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target !== document.body || !turns() || front.opened) return;
    e.preventDefault();
    turn(front);
  });
  addEventListener('turn', () => front && enlarge(front));
  // Two fingers sideways on the laptop's pad. The pad keeps rolling after he stops, so one push is one card.
  let still = 0, spent = false, feedWheelLock = 0, feedWheelReset = 0;
  addEventListener('wheel', e => {
    if (inFeed() && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.ctrlKey && !el.inert && e.target.closest?.('.front')) {
      e.preventDefault();
      clearTimeout(feedWheelReset);
      feedWheelReset = setTimeout(() => { feedWheelLock = 0; }, 180);
      if (!feedWheelLock && Math.abs(e.deltaY) > 4) { feedWheelLock = 1; stepFeed(Math.sign(e.deltaY)); }
      return;
    }
    if (Math.abs(e.deltaX) < Math.abs(e.deltaY) || !(ready() || hold?.id === 'pad' || spent) || e.target.closest?.('.belongs')) return;
    e.preventDefault();
    clearTimeout(still);
    still = setTimeout(() => { spent = false; if (hold?.id === 'pad') release(); }, 90);
    if (spent) return;
    if (!hold) { grip('pad'); begin(); }
    pull(hold.dx - e.deltaX);
    if (Math.abs(hold.dx) > 150) { spent = true; release(); }
  }, { passive: false });

  return {
    ...running,
    feedStep: stepFeed,
    read(way) { if (ready() && (!front.leaf || front.leaf.over)) front.el.querySelector('.text')?.scrollBy({ top: way * 90, behavior: calm.matches ? 'auto' : 'smooth' }); },
    step(on) {
      if (!ready() || front.opened) return;
      if (on || before) return fly(on);
      if (!calm.matches) front.el.animate([at(0), at(-ON * 12), at(0)], { duration: T.move, easing: ease });
    },
    // Behind his words there is no picture to carry anywhere.
    pic: () => front?.leaf?.over ? null : front?.pic,
    front: () => front,
    // Whether he can see the card: only then does its drawing move.
    stir(on) { for (const it of [front, next, last]) it?.leaf?.stir(on && it === front); },
    held: () => Boolean(hold?.going),
    // Draw the card in front with what is open in it, and lay under it the one that comes next, or the card he came from.
    // It rises into place unless its picture is being carried in.
    show(s, w, { rise, opened, feed = false, speaks = true, voicePending = false }) {
      const old = front, place = w.stack.at(-1), deals = place?.view === 'card';
      seen = s;
      voiceState = { speaks: Boolean(speaks), pending: Boolean(voicePending) };
      before = deals ? behind(s, w) : null;
      if (!opened) running.show(null);
      // A voice belongs to the card in front.
      if (saying() && !(place && s.cards.find(c => c.key === place.key)?.versions.some(v => v.v === saying()))) hush();
      for (const it of leaving) it.el.remove();
      leaving = [];
      if (!place) {
        front = null;
        leaving = [old, next].filter(Boolean);
        next = null;
        pile.dataset.n = 0;
        const gone = leaving;
        setTimeout(() => { for (const it of gone) it.el.remove(); if (leaving === gone) leaving = []; }, calm.matches ? 0 : T.travel + 20);
        return;
      }
      scope = place.project ?? null;
      let freshFront = false, built = false;
      if (front?.key !== place.key || front.view !== place.view) {
        freshFront = true;
        hold = null;
        built = !(!old && next?.key === place.key && place.view === 'card');
        front = built ? build(s, place, opened) : next;
        // The edges of what waits hang on the card in front, and the browser finds it only if it comes before them.
        if (front === next) next = null; else pile.before(front.el);
        front.el.inert = false;
        front.el.classList.remove('next', 'last', 'rising');
        front.el.classList.add('front');
        front.since = performance.now();
        // What waits under it has the edges of this card, and not of the larger one that was open before it.
        enlarge(front, parseFloat(front.el.style.getPropertyValue('--tall')));
        front.el.style.opacity = front.el.style.transform = '';
        if (old) old.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms(T.fast), fill: 'forwards' }).finished.finally(() => old.el.remove());
        if (feed && feedDir && !calm.matches) {
          const d = feedDir; feedDir = 0;
          front.el.animate([{ opacity: .25, transform: `translate3d(0, ${d * 32}px, 0)` }, { opacity: 1, transform: 'none' }], { duration: T.move, easing: ease });
        } else if (rise && !calm.matches) front.el.animate([{ opacity: 0, transform: 'translate3d(0, 24px, 0)' }, { opacity: 1, transform: 'none' }], { duration: T.travel, easing: ease });
      }
      front.el.dataset.scope = place.project ?? '';
      front.el.toggleAttribute('data-feed', Boolean(opened && feed));
      const changed = built || fill(front, s, place, opened);
      // He asked for an earlier version among its words, so those are what he sees first.
      if (freshFront && place.view === 'history' && front.leaf && !opened) turn(front);
      if (freshFront || changed) for (const it of front.el.querySelectorAll('pre, .table')) it.classList.toggle('wider', it.scrollWidth > it.clientWidth);
      if (opened) running.show(opened, about.thing(opened.key, opened.v), front.el, Boolean(feed));
      const more = deals ? ahead(s, w).filter(key => key !== place.key) : [], from = w.stack.at(-2);
      const then = more[0] ?? (deals && from.view === 'card' ? from.key : undefined);
      if (next?.key !== then) {
        next?.el.remove();
        next = then ? build(s, { view: 'card', key: then }) : null;
        if (next) { next.el.classList.add('next'); next.el.inert = true; el.prepend(next.el); }
      } else if (next && (next.card !== about.card(then) || next.sized !== `${innerWidth}x${innerHeight}`)) fill(next, s, { key: then });
      if (next) next.waits = more.length > 0;
      pile.dataset.n = Math.min(2, more.length);
    },
  };
}
