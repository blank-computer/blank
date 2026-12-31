// What runs inside a card, where its picture was: a game, a page, a film or a sound. The picture stays until there is
// something real to see. One thing at a time, and it is never moved or loaded again while it runs; Back ends it and leaves the
// front of its card. So does a tap on a film or a picture. Everything he does in a game or page is its own, and there the bar
// beneath it is the way back. When he turns the card to its words it runs on behind them.
import { h, icon } from './bits.js';

const PATIENCE = 12000;

export function media({ act, live, answers, back, feedGo }) {
  // Where he left each film, for as long as this page is open.
  const spots = new Map(), slides = new Map();
  let on = null;

  addEventListener('message', e => {
    if (!on?.feed || on.state !== 'live' || on.thing.kind !== 'page' || on.media?.tagName !== 'IFRAME') return;
    if (e.source !== on.media.contentWindow || !on.media.isConnected) return;
    const msg = e.data?.feed;
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.at === 'number' && Number.isInteger(msg.at) && msg.at >= 0 && typeof msg.name === 'string') {
      const name = msg.name.trim().slice(0, 80);
      slides.set(on.target, { at: msg.at, name });
      on.part = name || null;
    } else if (msg.go === 1 || msg.go === -1) {
      feedGo?.(msg.go);
    }
  });

  const saveOf = (url, name) => url && h('a.save', { href: `${url}${url.startsWith('/shown/') ? '?save' : ''}`, download: name || '', 'aria-label': 'Download', onclick: e => e.stopPropagation() }, icon('save', 20));

  function film(url, shown, inFeed, name) {
    const video = h('video', { src: url, playsinline: true, preload: 'auto' }), done = h('i'), bar = h('div.scrub', null, done);
    const go = h('button.paused', { 'aria-label': 'Play' }, icon('play', 34)), toggle = () => video.paused ? video.play() : video.pause();
    const save = shown && saveOf(url, name);
    const box = h('div.film', { onclick: e => !bar.contains(e.target) && !e.target.closest('.save') && (shown && !inFeed && e.target !== go ? back() : toggle()) }, video, go, bar, save);
    const move = () => { done.style.transform = `scaleX(${video.currentTime / (video.duration || 1)})`; if (!video.paused && !video.ended && video.isConnected) requestAnimationFrame(move); };
    const seek = e => { video.currentTime = Math.max(0, Math.min(1, e.offsetX / bar.offsetWidth)) * (video.duration || 0); };
    video.onplay = () => { box.classList.remove('still'); move(); };
    video.onpause = () => box.classList.add('still');
    video.onseeked = move;
    bar.onpointerdown = e => { e.stopPropagation(); bar.setPointerCapture(e.pointerId); seek(e); };
    bar.onpointermove = e => e.buttons && seek(e);
    return [box, video];
  }

  function load() {
    const me = on, { name, kind, url, missing } = me.thing, plays = kind === 'video' || kind === 'audio';
    const say = (...what) => me.box.append(h('div.note', { role: 'alert' }, ...what));
    const end = (state, code) => {
      if (on !== me || me.state !== 'opening') return;
      clearTimeout(me.wait);
      me.state = me.card.dataset.state = state;
      if (state === 'live') return live();
      me.box.replaceChildren();
      dispatchEvent(new Event('blank-playback'));
      say(h('p', null, `${name || 'This'} isn’t answering.`), h('button.go', { onclick: load }, 'Try again'));
      act({ type: 'fail', code });
    };
    me.state = me.card.dataset.state = 'opening';
    me.box.replaceChildren();
    me.wait = setTimeout(() => end('failed', 'slow'), PATIENCE);
    if (missing || !url) return queueMicrotask(() => end('failed', 'missing'));
    if (kind === 'file') { say(h('p', null, name), h('a.go', { href: url, download: name }, 'Save')); return queueMicrotask(() => end('live')); }
    // A browser calls an error page loaded, so the server is asked whether anything answers there.
    let left = kind === 'page' ? 2 : 1;
    const well = () => { if (!--left) end('live'); };
    if (kind === 'page') answers(me.target).then(ok => ok ? well() : end('failed', 'missing'), well);
    // Full screen is not among what it may do: it stays in its card.
    const saved = me.feed && kind === 'page' ? slides.get(me.target) : null;
    const src = saved ? `${url.split('#')[0]}#${saved.at}` : url;
    if (saved?.name) me.part = saved.name;
    const still = h(kind === 'image' ? 'img.whole' : 'iframe', { src, title: name, allow: 'autoplay; gamepad; accelerometer; gyroscope; clipboard-write' });
    if (kind === 'image' && !me.feed) still.onclick = back;
    const [box, it] = plays ? film(url, kind === 'video', me.feed, name) : [still, still];
    if (kind === 'video') it.currentTime = spots.get(me.target) ?? 0;
    me.media = it;
    it.addEventListener(plays ? 'playing' : 'load', well);
    it.addEventListener('error', () => end('failed', 'error'));
    if (kind === 'audio') say(icon('mic', 60));
    me.box.append(box, ...(kind === 'image' ? [saveOf(url, name)].filter(Boolean) : []));
    dispatchEvent(new Event('blank-playback'));
    // A picture larger than the card is moved by his finger, and begins at what matters in it.
    if (kind === 'image') { const { x = 50, y = 50 } = me.thing.picture ?? {}; me.box.scrollTo((me.box.scrollWidth - me.box.clientWidth) * x / 100, (me.box.scrollHeight - me.box.clientHeight) * y / 100); }
    // A browser that will not start a film by itself still has it ready: it waits for his tap.
    it.play?.().catch(e => { box.classList.add('still'); if (e.name === 'NotAllowedError') well(); });
  }

  return {
    // While a game is open the keys are its own, also after he has spoken over it or made it bigger.
    focus() { if (on?.state === 'live' && on.thing.kind === 'page') on.media.focus(); },
    // It has been played once it has been seen running.
    played() { if (!on.played) { on.played = true; act({ type: 'play' }); } },
    part() { return on?.feed && on.state === 'live' && on.part ? on.part : null; },
    show(place, thing, card, inFeed = false) {
      if (on?.key === place?.key && on?.v === place?.v && on?.card === card && Boolean(on?.feed) === Boolean(inFeed)) return;
      if (on) {
        clearTimeout(on.wait);
        if (on.thing.kind === 'video') spots.set(on.target, on.media?.ended ? 0 : on.media?.currentTime);
        on.media?.pause?.();
        on.box.remove();
        dispatchEvent(new Event('blank-playback'));
        delete on.card.dataset.state;
      }
      if (!inFeed) slides.clear();
      on = null;
      if (!place) return;
      on = { ...place, thing, card, feed: Boolean(inFeed), part: null, box: h('div.live') };
      card.querySelector('.well').append(on.box);
      load();
    },
  };
}
