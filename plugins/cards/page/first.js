// The first day. blank says hello, and what the person says next becomes their first card, which comes by itself: until
// they have met it nobody has shown them how. Each answer after it comes by itself too, so the talk of the start goes on
// without a swipe, until they first go Home. A step that loads the page again (connecting mail) goes on where it was.
import { asks, calm, ease, h, T } from './bits.js';
import { current } from '/core/state.mjs';
import { hush, onEnded, saying, speak } from './spoken.js';

const HELLO = 'hello', UNDERSTOOD = 'understood', SLOW = 45000, GREETING = 6000, KEPT = 'blank-first-day', SPOKEN = 'blank-hello-spoken', SWIPED = 'blank-swipe-taught';
const kept = on => { try { if (on === undefined) return sessionStorage.getItem(KEPT) === '1'; if (on) sessionStorage.setItem(KEPT, '1'); else sessionStorage.removeItem(KEPT); } catch { return false; } };
const heardHello = v => { try { if (v === undefined) return sessionStorage.getItem(SPOKEN); if (v) sessionStorage.setItem(SPOKEN, v); else sessionStorage.removeItem(SPOKEN); } catch { return null; } };
const taughtSwipe = on => { try { if (on === undefined) return sessionStorage.getItem(SWIPED) === '1'; if (on) sessionStorage.setItem(SWIPED, '1'); else sessionStorage.removeItem(SWIPED); } catch { return false; } };
const swipeHint = () => matchMedia('(pointer: coarse)').matches ? 'Swipe to go to the next card' : 'Swipe or press the right arrow for the next card';

export function first({ page, deck, open, tell, words, rest, again }) {
  let on = null, met = null, over = null, since = 0, greeted = 0, idle = 0, soon = 0, swipeTimer = 0, busy = false;
  let spokenHello = heardHello(), waitedForVoice = false;
  const shown = new Set();
  const cards = view => view.snapshot.cards.filter(c => !c.retired && !asks(c.key));

  // What waits for its card is a card too, still blank, with the person's own words on it.
  function wait(working) {
    if (!working) return;
    if (!over) {
      since = Date.now();
      over = h('article.card.making', { role: 'status', 'aria-live': 'polite' }, h('div.words', null, h('div.text', null, h('h2')), h('div.coming', { 'aria-hidden': true }, h('i'), h('i'), h('i')), h('footer', null, h('span'))));
      page.append(over);
      if (!calm.matches) over.animate([{ opacity: 0, transform: 'translate3d(0, 24px, 0)' }, { opacity: 1, transform: 'none' }], { duration: T.travel, easing: ease });
    }
    const said = words();
    if (over.said !== said) { over.said = said; over.querySelector('h2').textContent = said; over.classList.toggle('long', said.length > 90); }
    over.querySelector('footer span').textContent = !said
      ? 'Listening to it'
      : Date.now() - since > SLOW
        ? (met ? 'Still making it. This one is taking a little longer.' : 'Still making it. The first one can take a minute or two.')
        : (met ? 'Making your next card' : 'Making your first card');
  }
  // It goes the way every card goes, and what it was waiting for lies under it.
  function away(then = () => {}) {
    const el = over;
    over = null;
    clearTimeout(idle); idle = 0;
    if (!el) return then();
    if (calm.matches) { el.remove(); return then(); }
    el.animate([{ transform: 'none' }, { transform: `translate3d(${-(innerWidth / 2 + el.offsetWidth)}px, 0, 0) rotate(-6deg)` }], { duration: 420, delay: 260, easing: 'cubic-bezier(.5, 0, .8, .5)', fill: 'forwards' })
      .finished.finally(() => { el.remove(); then(); });
  }
  const hint = (name, text) => { if (!shown.has(name) && rest()) { shown.add(name); tell(text, 7000); } };
  setInterval(() => on && over && wait(true), 5000);

  return {
    // After everything is drawn. `sending`: words of his are on their way.
    draw(view, place, sending) {
      const all = cards(view), hello = all.find(c => c.key === HELLO), mine = all.find(c => c.key !== HELLO && (!over || c.first !== undefined)); // while his words wait for a card, only their answer is it
      busy = Boolean(sending || view.work.some(w => w.id === 'one'));
      // What it understood may be there before the page is. The hello still comes first.
      on ??= Boolean(hello) && (!mine || mine.key === UNDERSTOOD && current(hello).read === false && current(mine).read === false);
      // Loaded again in the middle of the start: the card in front, or the newest they have read, is the one they were at.
      if (!on && over === null && !met && hello && (kept() || (view.onboarding && place.view === 'card'))) { met = (place.view === 'card' && place.key) || all.find(c => current(c).read)?.key || HELLO; on = true; }
      page.classList.toggle('first-day', on);
      if (!on) return;
      kept(true);
      const asked = view.snapshot.cards.find(c => asks(c.key) && !current(c).read);
      if (asked) {
        waitedForVoice = false;
        away();
        if (place.view === 'card' && place.key !== asked.key) deck.step(true);
        else if (place.view === 'home') open(asked.key);
        return;
      }
      const trySpeakHello = () => {
        if (!hello || !view.speaks || !current(hello).say || !rest()) return;
        const v = current(hello).v;
        if (spokenHello === v) return;
        const onHello = place.key === HELLO && place.view === 'card';
        const unreadHello = current(hello).read === false;
        if (!(unreadHello || (waitedForVoice && onHello))) return;
        waitedForVoice = false;
        spokenHello = v;
        heardHello(v);
        speak(v);
      };
      const greet = () => {
        greeted = Date.now();
        if (place.view === 'home' && current(hello).read === false) open(HELLO);
        if (view.voicePending && !view.speaks) waitedForVoice = true;
        trySpeakHello();
      };
      // What it understood comes by itself too: after the hello, and never while the person is speaking or typing.
      if (mine && !met && !over && mine.key === UNDERSTOOD) {
        if (!greeted) greet();
        else {
          if (view.voicePending && !view.speaks) waitedForVoice = true;
          trySpeakHello();
        }
        const left = greeted + GREETING - Date.now();
        if (left > 0 || !rest()) { clearTimeout(soon); soon = setTimeout(again, Math.max(left, 500)); return; }
      }
      if (mine && !met) {
        met = mine.key;
        waitedForVoice = false;
        // Dealt from the pile, so that Home is what lies behind it and not the hello.
        if (place.key === HELLO && place.view === 'card') deck.step(true); else open(met);
        const v = current(mine).v, next = () => { if (on && met === mine.key) hint('turn', 'Tap the card to read it'); };
        onEnded(endedV => { if (endedV === v) next(); });
        away(() => (view.speaks && current(mine).say ? speak(v) : Promise.resolve(false)).then(plays => plays || setTimeout(next, 2500)));
        return;
      }
      if (met) {
        const answer = all.find(c => c.first === true && c.key !== met && c.key !== place.key && current(c).read === false);
        if (answer) {
          // Never while the person is speaking or typing.
          if (!rest()) { clearTimeout(soon); soon = setTimeout(again, 500); return; }
          met = answer.key;
          clearTimeout(swipeTimer); swipeTimer = 0;
          if (place.view === 'card') deck.step(true); else open(met);
          const v = current(answer).v, teach = !taughtSwipe();
          const showSwipe = () => {
            if (taughtSwipe() || !on || met !== answer.key) return;
            if (!rest() || busy) { clearTimeout(swipeTimer); swipeTimer = setTimeout(showSwipe, 500); return; }
            taughtSwipe(true);
            tell(swipeHint(), 7000);
          };
          if (teach) onEnded(endedV => { if (endedV === v) showSwipe(); });
          away(() => (view.speaks && current(answer).say ? speak(v) : Promise.resolve(false))
            .then(plays => { if (teach && !plays && on && met === answer.key) { clearTimeout(swipeTimer); swipeTimer = setTimeout(showSwipe, 2500); } }));
          return;
        }
        const working = sending || view.work.some(w => w.id === 'one');
        if (working) {
          clearTimeout(idle); idle = 0; wait(true);
        } else if (over) {
          idle ||= setTimeout(away, 1500);
        } else if (place.view === 'home') {
          on = false; kept(false); clearTimeout(swipeTimer); swipeTimer = 0; page.classList.remove('first-day'); tell('');
        }
        return;
      }
      const working = sending || view.work.some(w => w.id === 'one');
      // Between his words arriving and the work on them there is a moment with neither.
      if (working) {
        waitedForVoice = false;
        if (hello && saying() === current(hello).v) hush();
        clearTimeout(idle); idle = 0; wait(true);
      } else if (over) idle ||= setTimeout(away, 1500);
      if (!working) {
        if (!greeted) greet();
        else {
          if (view.voicePending && !view.speaks) waitedForVoice = true;
          trySpeakHello();
        }
      }
    },
    turned() { if (on && met) hint('home', 'Tap beside the card to go Home'); },
  };
}
