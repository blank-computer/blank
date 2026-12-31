// The way in, on blank's own page: something to think with, which is found and picked by itself where it can be, and a voice.
// Then this same document becomes blank, so what the person touched here lets the hello be heard.
import { calm, h, icon } from '/bits.js';
import { marks } from '/marks.js';
import { letters } from '/mark.mjs';
import { called } from '/look.js';
import { connect, PROVIDERS } from './connect.js';
import { voice } from './voice.js';

const page = document.querySelector('#page'), deck = page.querySelector('#deck'), dock = page.querySelector('#dock');
const wide = () => innerWidth > 900 || innerWidth > innerHeight, shape = () => page.classList.toggle('wide', wide());
shape();
addEventListener('resize', shape);

const svg = (el, inside) => { el.innerHTML = inside; return el; };
const name = (said = called(), all = letters(said)) => !all ? h('span.said', null, said) : svg(h('span', { role: 'img', 'aria-label': said }), `<svg class="mark" viewBox="${all.x} ${all.y} ${all.w} ${all.h}" shape-rendering="crispEdges">${all.rects.map(([x, y, w, t], i) => `<rect style="--i:${i}" x="${x}" y="${y}" width="${w}" height="${t}"/>`).join('')}</svg>`);
const flat = () => h('div.row-of', { 'aria-hidden': true }, Array.from({ length: 19 }, (_, i) => h('i', { style: `--i:${i};--n:${(.35 + .65 * Math.abs(Math.sin(i * 1.9 + 1))).toFixed(2)}` })));

const INSTALL = 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent';
const ANTIGRAVITY_URL = 'https://antigravity.google/download';
const THINKERS = [
  { id: 'claude-code', name: 'Claude', needs: 'With your Claude Pro or Max plan, through Claude Code.', run: 'claude auth login' },
  { id: 'openai-codex', name: 'ChatGPT', needs: 'With your ChatGPT plan.', run: 'pi auth login openai-codex' },
  { id: 'google', name: 'Gemini', needs: 'With your own Google plan, through Antigravity. What you say to Gemini goes to Google.' },
];

const front = h('div.obverse'), back = h('div.reverse', { inert: true }), card = h('article.setup.card', { 'aria-live': 'polite' }, h('div.leaf', null, front, back));
deck.append(card);
let state = null, models = [], model = null, step = '', busy = false, caption = null, asking = 0;

const get = async (path, options) => {
  const res = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(60000), ...options });
  return { status: res.status, ok: res.ok, ...(await res.json().catch(() => ({}))) };
};
const post = (path, it) => get(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it) });

function face(scene, ...ask) {
  const old = front.querySelector('.scene');
  // The name stays where it is while the words beside it change.
  const keep = old && old.dataset.of === scene.dataset.of;
  const idx = ask.findIndex(el => el?.classList?.contains('does'));
  const head = idx >= 0 ? ask.slice(0, idx) : ask;
  const foot = idx >= 0 ? ask.slice(idx) : [];
  front.querySelector('.ask')?.remove();
  front.querySelector('.actions')?.remove();
  if (!keep) {
    if (old) old.replaceWith(scene);
    else front.append(scene);
  }
  const target = keep ? old : scene;
  if (head.length) target.before(h('div.ask', null, head));
  if (foot.length) target.after(h('div.actions', null, foot));
  front.classList.toggle('bare', !head.length && !foot.length);
}
const named = () => { const it = h('div.scene', null, name(), flat()); it.dataset.of = 'name'; return it; };

// Turning the card is a step the browser knows, so its own Back turns it again.
function over(...kids) {
  back.replaceChildren(...kids);
  if (!card.classList.contains('over')) history.pushState({ over: true }, '');
  turn(true);
}
function turn(on) {
  card.classList.toggle('over', on);
  front.inert = on; back.inert = !on;
  if (!on) delete back.dataset.of;
  (on ? back.querySelector('h2') : front.querySelector('h1'))?.focus({ preventScroll: true });
}
const forth = () => card.classList.contains('over') && history.back();
addEventListener('popstate', () => turn(false));
addEventListener('keydown', e => e.key === 'Escape' && forth());
// Beside the card is empty space, and that goes back, as everywhere in blank.
page.addEventListener('click', e => { if (e.target === page || e.target === deck) forth(); });

/* Something to think with. */
const provider = key => key.slice(0, key.indexOf('/')), plain = label => label.replace(/ \([\w-]+\)$/, '').replace(/^[\w-]+\//, '');
const markOf = key => marks[{ openai: 'openai-codex', anthropic: 'claude-code', antigravity: 'google' }[provider(key)] ?? provider(key)] ?? '';
function thinks() {
  caption?.remove();
  const [key, label] = models.find(([key]) => key === model);
  caption = h('button.thinks', { 'aria-label': `${plain(label)} answers. Choose another`, onclick: choose }, svg(h('i'), markOf(key)), h('span', null, plain(label)), icon('open', 14));
  page.append(caption);
}
function choose() {
  if (busy) return;
  const groups = Map.groupBy(models, ([key]) => provider(key));
  over(h('h2', { tabindex: -1 }, 'Who answers you'), h('div.fill.models', { role: 'radiogroup', 'aria-label': 'Model' }, [...groups].map(([id, all]) => [h('h3', null, PROVIDERS[id] ?? id),
    all.map(([key, label]) => h('button', { role: 'radio', 'aria-checked': String(key === model), onclick: () => { model = key; thinks(); forth(); } }, plain(label)))])),
    h('div.foot', null, h('p.small', null, 'You can switch later. The conversation stays.')));
}
async function look(first = true) {
  const mine = ++asking;
  let said;
  try { said = await get('/onboarding/models'); } catch { said = { status: 0 }; }
  if (mine !== asking) return;
  if (said.status === 409) return location.replace('/');
  if (said.models?.length) {
    models = said.models;
    model = models.some(([key]) => key === state.way?.model) ? state.way.model : models[0][0];
    thinks();
    if (card.classList.contains('over')) { history.back(); }
    return go(WAY[state.way?.step] ? state.way.step : 'voice');
  }
  if (first || step === 'lost') said.ok ? thinkers(said.pi, said.antigravity) : lost(said.status);
  if (step === 'thinkers') {
    const prevAgy = thinkers.antigravity;
    thinkers.pi = said.pi ?? thinkers.pi;
    thinkers.antigravity = said.antigravity ?? thinkers.antigravity;
    if (back.dataset.of === 'google' && prevAgy !== thinkers.antigravity) geminiSignIn(THINKERS.find(t => t.id === 'google').needs);
    later();
  }
}
// It looks again by itself, and only while somebody looks at it.
const later = () => setTimeout(() => document.hidden ? document.addEventListener('visibilitychange', () => look(false), { once: true }) : look(false), 4000);
function lost(status) {
  step = 'lost';
  face(named(), h('h1', { tabindex: -1 }, status ? 'Your models didn’t load.' : `${called()} doesn’t answer.`), h('p', null, status ? 'Pi, which keeps your sign-ins, gave no answer.' : 'Is it still running on your computer, and are you connected?'),
    h('div.does', null, h('button.do', { onclick: e => { e.target.textContent = 'Looking…'; state ? look() : begin(); } }, 'Look again')));
}
function thinkers(pi, antigravity) {
  step = 'thinkers';
  thinkers.pi = pi;
  thinkers.antigravity = antigravity;
  const scene = h('div.scene', null, h('div.thinkers', null, THINKERS.map((it, i) => h('button', { style: `--i:${i}`, onclick: () => signIn(it) }, svg(h('span'), marks[it.id]), h('span', null, it.name)))));
  scene.dataset.of = 'thinkers';
  face(scene, h('h1', { tabindex: -1 }, `What should think for ${called()}?`), h('p', null, 'It uses a plan you already pay for. Tap yours.'),
    h('div.does', null, h('button.quiet', { onclick: () => signIn({ id: 'other', name: 'something else', needs: 'Type /login there, and pick yours — Grok (X), for example.', run: 'pi' }) }, 'Something else')));
}
function geminiSignIn(needs) {
  back.dataset.of = 'google';
  const signedOut = thinkers.antigravity === 'signed-out';
  const copy = signedOut && navigator.clipboard && !matchMedia('(pointer: coarse)').matches && h('button.do', { onclick: async e => { try { await navigator.clipboard.writeText('agy'); e.target.textContent = 'Copied'; } catch { getSelection().selectAllChildren(back.querySelector('.command')); } } }, 'Copy');
  const link = h('a', { href: ANTIGRAVITY_URL, target: '_blank', rel: 'noopener' }, 'antigravity.google/download');
  over(
    h('h2', { tabindex: -1 }, 'Sign in to Gemini'),
    h('div.fill', null,
      signedOut
        ? [h('p', null, 'Antigravity is on this computer, but not signed in yet. Open Antigravity and sign in with Google in its own window, or run:'), h('div.command', null, 'agy')]
        : h('p', null, 'Gemini uses your own Antigravity app, signed in by you in Google’s own window. Install it from ', link, ', then open it and sign in with Google.'),
      h('p.small', null, needs, signedOut ? ' blank never reads, copies or stores your Google sign-in.' : ' blank never installs Antigravity for you, and never reads, copies or stores your Google sign-in.'),
      h('p.waits', { role: 'status' }, h('i'), 'This page goes on by itself.')),
    h('div.foot', null,
      signedOut ? (copy || h('span')) : h('a.do', { href: ANTIGRAVITY_URL, target: '_blank', rel: 'noopener' }, 'Download Antigravity'),
      h('button.quiet', { onclick: forth }, 'Back')));
}
function signIn({ id, name, needs, run }) {
  if (id === 'google') return geminiSignIn(needs);
  if (state.quiet && id !== 'other') return inBrowser(id, name, needs);
  if (state.opens) return opened(id, name, needs);
  const text = thinkers.pi === false ? `${INSTALL} && ${run}` : run;
  const copy = navigator.clipboard && !matchMedia('(pointer: coarse)').matches && h('button.do', { onclick: async e => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { getSelection().selectAllChildren(back.querySelector('.command')); } } }, 'Copy');
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, `On the computer running ${called()}, open a second terminal and run:`), h('div.command', null, text), h('p.small', null, needs, thinkers.pi === false && ' This also installs Pi, which keeps your sign-ins.'),
    h('p.waits', { role: 'status' }, h('i'), 'This page goes on by itself.')), h('div.foot', null, copy || h('span'), h('button.quiet', { onclick: forth }, 'Back')));
}

// These sign-ins need no Terminal window: blank fetches what it needs and the browser asks. This page says how far it is.
function inBrowser(id, name, needs) {
  const from = { 'claude-code': 'Claude', 'openai-codex': 'OpenAI' }[id];
  const SAYS = { fetching: 'Getting Claude Code ready. The first time this takes a few minutes.', browser: 'Sign in on the page your browser opened. This goes on by itself.', done: 'Signed in. One moment.', window: 'Sign in through the Terminal window that opened. This goes on by itself.',
    offline: 'Claude Code did not arrive. Is this computer online?', ended: 'The sign-in did not finish.', lost: `${called()} doesn’t answer.` };
  const words = h('span'), waits = h('p.waits', { role: 'status', hidden: true }, h('i'), words);
  const say = at => { waits.hidden = at === 'none'; waits.classList.toggle('still', ['offline', 'ended', 'lost'].includes(at)); if (words.textContent !== (SAYS[at] ?? '')) words.textContent = SAYS[at] ?? '';
    go.disabled = at === 'fetching' || at === 'done'; go.textContent = ['browser', 'window'].includes(at) ? 'Open it again' : ['offline', 'ended', 'lost'].includes(at) ? 'Try again' : 'Sign in'; };
  const go = h('button.do', { async onclick() { say(id === 'claude-code' ? 'fetching' : 'browser'); const said = await post('/onboarding/sign-in', { id }).catch(() => ({})); if (!said.ok) say('lost'); else follow(); } }, 'Sign in');
  let round = 0;
  async function follow() {
    const mine = ++round;
    while (mine === round) {
      const said = await get('/onboarding/sign-in').catch(() => ({}));
      if (mine !== round || (follow.seen ||= go.isConnected) && !go.isConnected) return;
      const at = said.at && said.id !== id ? 'none' : said.at; // how far another one is, is not said here
      say(at ?? 'lost');
      if (!['fetching', 'browser'].includes(at)) return;
      await new Promise(done => setTimeout(done, 1200));
    }
  }
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, `Your browser opens a page from ${from}. Sign in there with your own account.`),
    h('p.small', null, needs, id === 'claude-code' && ' The first time it also fetches Claude Code, about 340 MB on the disk.'), waits), h('div.foot', null, go, h('button.quiet', { onclick: forth }, 'Back')));
  follow();
}

// Where blank is an app, it opens the sign-in itself. What is typed and shown there stays between the person and the provider.
function opened(id, name, needs) {
  const waits = h('p.waits', { role: 'status', hidden: true }, h('i'), 'This page goes on by itself.');
  const go = h('button.do', { async onclick() {
    go.disabled = true;
    const said = await post('/onboarding/sign-in', { id }).catch(() => ({}));
    go.disabled = false;
    go.textContent = said.ok ? 'Open it again' : 'Terminal didn’t open. Try again';
    waits.hidden = !said.ok;
  } }, 'Open the sign-in');
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, id === 'other' ? 'A Terminal window opens on this computer.' : 'A Terminal window opens on this computer, and then your browser asks you to sign in.'),
    h('p.small', null, needs, id === 'claude-code' && ' The first time it also fetches Claude Code, about 340 MB on the disk.'), waits), h('div.foot', null, go, h('button.quiet', { onclick: forth }, 'Back')));
}

/* One step after the other. Each is a page of its own that is given the card and says when it is done. */
const ctx = () => ({ card, face, over, forth, named, name, dock, page, state, get, post, reader: () => state.reader ?? { key: model, name: plain(models.find(([key]) => key === model)[1]) } });
const WAY = {
  voice: () => voice({ ...ctx(), done: (after = 0) => setTimeout(finish, calm.matches ? 0 : after) }),
};
function go(to) {
  step = WAY[to] ? to : 'voice';
  dock.replaceChildren();
  post('/onboarding/way', { step, model }).catch(() => {});
  WAY[step]();
}

/* And then this page is blank. */
async function finish() {
  if (busy) return;
  busy = true;
  const said = await post('/onboarding/finish', { model }).catch(() => ({ status: 0 }));
  if (!said.ok && said.status !== 409) { busy = false; return lost(said.status); }
  if (state.ui !== 'cards') return location.replace('/');
  asking++;
  const at = card.getBoundingClientRect(), look = getComputedStyle(page), still = card;
  still.classList.add('leaving');
  still.classList.toggle('wide-one', wide());
  for (const k of ['--corner', '--rim', '--r', '--k', '--m']) still.style.setProperty(k, look.getPropertyValue(k));
  Object.assign(still.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
  const shelf = h('div', { class: page.className });
  shelf.className = page.className;
  shelf.append(still);
  document.body.append(shelf);
  caption?.remove();
  dock.replaceChildren();
  delete dock.dataset.mode;
  deck.className = '';
  removeEventListener('resize', shape);
  // The page keeps its own count of steps from here.
  history.replaceState(null, '', '/');
  await import('/page.js');
  for (let i = 0; i < 60 && !page.querySelector('.card.front'); i++) await new Promise(done => setTimeout(done, 50));
  await new Promise(done => setTimeout(done, 250));
  if (!calm.matches) await still.animate([{ transform: 'none' }, { transform: `translate3d(${-(innerWidth / 2 + at.width)}px, 0, 0) rotate(-6deg)` }], { duration: 420, easing: 'cubic-bezier(.5, 0, .8, .5)', fill: 'forwards' }).finished.catch(() => {});
  shelf.remove();
}

async function begin() {
  if (!state) face(named());
  try { state = await get('/onboarding/state'); if (!state.ok) throw 0; } catch { state = null; return lost(0); }
  // A step asked for again, later: it stands by itself, and goes back to the conversation.
  const again = /^\/(voice|connect)(?:\/(\w+))?$/.exec(location.pathname);
  if (again) { if (!state.ready) return location.replace('/'); return { voice, connect }[again[1]]({ ...ctx(), at: again[2], settled() {}, done: (after = 0) => setTimeout(() => location.replace('/'), after) }); }
  if (state.ready) return location.replace('/');
  look();
}
begin();
