// The way in, on blank's own page: one traditional tap-through card (Model -> Voice -> Name -> Phone -> Swipe to reveal)
// that lands directly on Home with one static welcome card waiting. No AI turn, no "Making a card..." screen.
import { calm, h, icon } from '/bits.js';
import { marks } from '/marks.js';
import { letters } from '/mark.mjs';
import { called, wear } from '/look.js';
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
const AGY_INSTALL = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
const TAILSCALE_URL = 'https://tailscale.com/download';
const ANDROID_APK_URL = 'https://blank.computer/android.apk';

const THINKERS = [
  { id: 'claude-code', name: 'Claude', needs: 'With your Claude Pro or Max plan, through Claude Code.', run: 'claude auth login' },
  { id: 'openai-codex', name: 'ChatGPT', needs: 'With your ChatGPT plan.', run: 'pi auth login openai-codex' },
  { id: 'google', name: 'Gemini', needs: 'With your own Google plan, through the Antigravity CLI. What you say to Gemini goes to Google. blank never reads, copies or stores your Google sign-in.', run: 'agy login' },
];

const front = h('div.obverse'), back = h('div.reverse', { inert: true }), card = h('article.setup.card', { 'aria-live': 'polite' }, h('div.leaf', null, front, back));
deck.append(card);
let state = null, models = [], model = null, step = '', busy = false, caption = null, asking = 0;
let signingIn = null; // { id, at } while actively signing in inside inBrowser()
let pendingProvider = null; // thinker id while user is signing into a not-yet-signed-in provider
let thinkersPoll = 0;
const stopThinkersPoll = () => { clearTimeout(thinkersPoll); thinkersPoll = 0; };
let phonePoll = 0;
const stopPhonePoll = () => { clearTimeout(phonePoll); phonePoll = 0; };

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
  if (!on) {
    delete back.dataset.of;
    signingIn = null;
    pendingProvider = null;
  }
  (on ? back.querySelector('h2') : front.querySelector('h1'))?.focus({ preventScroll: true });
}
const forth = () => card.classList.contains('over') && history.back();
addEventListener('popstate', () => turn(false));
addEventListener('keydown', e => e.key === 'Escape' && forth());
// Beside the card is empty space, and that goes back, as everywhere in blank.
page.addEventListener('click', e => { if (e.target === page || e.target === deck) forth(); });

/* Step 1: Something to think with. */
const provider = key => key.slice(0, key.indexOf('/')), plain = label => label.replace(/ \([\w-]+\)$/, '').replace(/^[\w-]+\//, '');
const thinkerOf = key => {
  const p = provider(key);
  if (p === 'claude-code' || p === 'anthropic') return 'claude-code';
  if (p === 'openai-codex' || p === 'openai') return 'openai-codex';
  if (p === 'antigravity' || p === 'google' || p === 'google-ai-ultra') return 'google';
  return p;
};
const topModelFor = (id, list = models) => list.find(([key]) => thinkerOf(key) === id) ?? null;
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
function pickModel(key, nextStep = 'voice') {
  stopThinkersPoll();
  model = key;
  thinks();
  if (card.classList.contains('over')) history.back();
  return go(nextStep);
}
async function look(first = true) {
  stopThinkersPoll();
  const mine = ++asking;
  let said;
  try { said = await get('/onboarding/models'); } catch { said = { status: 0 }; }
  if (mine !== asking) return;
  if (said.status === 409) return location.replace('/');
  if (!said.ok) {
    if (first || step === 'lost') lost(said.status);
    else if (step === 'thinkers') later();
    return;
  }
  const found = Array.isArray(said.models) ? said.models : [];
  // Do not silently yank the user away mid-flow while actively fetching or signing in in the browser.
  if (signingIn && ['fetching', 'browser'].includes(signingIn.at)) {
    later();
    return;
  }
  models = found;
  thinkers.pi = said.pi ?? thinkers.pi;
  thinkers.antigravity = said.antigravity ?? thinkers.antigravity;

  // Resume mid-onboarding if the user already chose who thinks first before a reload.
  if (state.way?.step && models.length) {
    const chosen = models.some(([key]) => key === state.way?.model) ? state.way.model : models[0][0];
    return pickModel(chosen, WAY[state.way.step] ? state.way.step : 'voice');
  }

  // After completing sign-in for a chosen provider, pick its top-ranked model and advance to voice.
  if (pendingProvider) {
    const hit = topModelFor(pendingProvider, models);
    if (hit) {
      pendingProvider = null;
      return pickModel(hit[0], 'voice');
    }
  }

  // Always show "What should think first in blank?" until the user picks one.
  const signedKey = THINKERS.map(it => topModelFor(it.id, models)?.[0] ?? '').join('|');
  if (first || step !== 'thinkers' || thinkers.signedKey !== signedKey) {
    thinkers(said.pi, said.antigravity, signedKey);
  }
  if (step === 'thinkers') later();
}
// It looks again by itself, and only while somebody looks at it.
const later = () => {
  stopThinkersPoll();
  thinkersPoll = setTimeout(() => {
    thinkersPoll = 0;
    if (step !== 'thinkers') return;
    document.hidden ? document.addEventListener('visibilitychange', () => step === 'thinkers' && look(false), { once: true }) : look(false);
  }, 4000);
};
function lost(status) {
  step = 'lost';
  face(named(), h('h1', { tabindex: -1 }, status ? 'Your models didn’t load.' : `${called()} doesn’t answer.`), h('p', null, status ? 'Pi, which keeps your sign-ins, gave no answer.' : 'Is it still running on your computer, and are you connected?'),
    h('div.does', null, h('button.do', { onclick: e => { e.target.textContent = 'Looking…'; state ? look() : begin(); } }, 'Look again')));
}
function thinkers(pi, antigravity, signedKey = '') {
  step = 'thinkers';
  thinkers.pi = pi;
  thinkers.antigravity = antigravity;
  thinkers.signedKey = signedKey;
  const availableThinkers = THINKERS.map(it => ({ it, top: topModelFor(it.id, models) }));
  const signedCount = availableThinkers.filter(({ top }) => Boolean(top)).length;
  const scene = h('div.scene', null, h('div.thinkers', null, availableThinkers.map(({ it, top }, i) => {
    const signed = Boolean(top);
    return h(`button${signed ? '.signed-in' : ''}`, {
      style: `--i:${i}`,
      'data-provider': it.id,
      'data-signed-in': signed ? 'true' : 'false',
      onclick: () => signed ? pickModel(top[0], 'voice') : (pendingProvider = it.id, signIn(it)),
    },
      svg(h('span'), marks[it.id]),
      h('span.thinker-name', null, it.name),
      signed && h('span.signed-badge', null, h('i', { 'aria-hidden': true }), 'Signed in'));
  })));
  scene.dataset.of = 'thinkers:' + signedKey;
  const subtext = signedCount === THINKERS.length
    ? 'Already signed in on this computer — tap one to start.'
    : signedCount > 0
      ? 'Already signed in on this computer — tap one to start, or sign in to another.'
      : 'It uses a plan you already pay for. Tap yours.';
  face(scene, h('h1', { tabindex: -1 }, `What should think first in ${called()}?`), h('p', null, subtext));
}
function signIn({ id, name, needs, run }) {
  if (state.quiet) return inBrowser(id, name, needs);
  if (state.opens) return opened(id, name, needs);
  const text = id === 'google'
    ? (thinkers.antigravity === 'signed-out' ? run : `${AGY_INSTALL} && ${run}`)
    : (thinkers.pi === false ? `${INSTALL} && ${run}` : run);
  const copy = navigator.clipboard && !matchMedia('(pointer: coarse)').matches && h('button.do', { onclick: async e => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { getSelection().selectAllChildren(back.querySelector('.command')); } } }, 'Copy');
  const extra = id === 'google'
    ? (thinkers.antigravity === 'signed-out' ? '' : ' This installs the standalone Antigravity CLI (~/.local/bin/agy) and opens Google sign-in.')
    : (thinkers.pi === false ? ' This also installs Pi, which keeps your sign-ins.' : '');
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, `On the computer running ${called()}, open a second terminal and run:`), h('div.command', null, text), h('p.small', null, needs, extra),
    h('p.waits', { role: 'status' }, h('i'), 'This page goes on by itself.')), h('div.foot', null, copy || h('span'), h('button.quiet', { onclick: forth }, 'Back')));
}

// These sign-ins need no Terminal window: blank fetches what it needs and the browser asks. This page says how far it is.
function inBrowser(id, name, needs) {
  back.dataset.of = id;
  const from = { 'claude-code': 'Claude', 'openai-codex': 'OpenAI', google: 'Google' }[id];
  const SAYS = {
    fetching: id === 'google' ? 'Getting the standalone Antigravity CLI ready.' : 'Getting Claude Code ready. The first time this takes a few minutes.',
    browser: 'Sign in on the page your browser opened. This goes on by itself.',
    done: 'Signed in. One moment.',
    window: 'Sign in through the Terminal window that opened. This goes on by itself.',
    offline: id === 'google' ? 'The Antigravity CLI did not arrive. Is this computer online?' : 'Claude Code did not arrive. Is this computer online?',
    ended: 'The sign-in did not finish.',
    lost: `${called()} doesn’t answer.`,
  };
  const words = h('span'), waits = h('p.waits', { role: 'status', hidden: true }, h('i'), words);
  const say = at => {
    signingIn = { id, at };
    waits.hidden = at === 'none';
    waits.classList.toggle('still', ['offline', 'ended', 'lost'].includes(at));
    if (words.textContent !== (SAYS[at] ?? '')) words.textContent = SAYS[at] ?? '';
    go.disabled = at === 'fetching' || at === 'done';
    go.textContent = ['browser', 'window'].includes(at) ? 'Open it again' : ['offline', 'ended', 'lost'].includes(at) ? 'Try again' : 'Sign in';
  };
  const go = h('button.do', { async onclick() {
    say(id === 'claude-code' || (id === 'google' && thinkers.antigravity !== 'signed-out') ? 'fetching' : 'browser');
    const said = await post('/onboarding/sign-in', { id }).catch(() => ({}));
    if (!said.ok) say('lost'); else follow();
  } }, 'Sign in');
  let round = 0;
  async function follow() {
    const mine = ++round;
    while (mine === round) {
      const said = await get('/onboarding/sign-in').catch(() => ({}));
      if (mine !== round || (follow.seen ||= go.isConnected) && !go.isConnected) return;
      const at = said.at && said.id !== id ? 'none' : said.at; // how far another one is, is not said here
      say(at ?? 'lost');
      if (at === 'done') { look(false); return; }
      if (!['fetching', 'browser'].includes(at)) return;
      await new Promise(done => setTimeout(done, 1200));
    }
  }
  const extra = id === 'claude-code'
    ? ' The first time it also fetches Claude Code, about 340 MB on the disk.'
    : id === 'google' && thinkers.antigravity !== 'signed-out'
      ? ' The first time it installs the standalone Antigravity CLI (~/.local/bin/agy).'
      : '';
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, `Your browser opens a page from ${from}. Sign in there with your own account.`),
    h('p.small', null, needs, extra), waits), h('div.foot', null, go, h('button.quiet', { onclick: forth }, 'Back')));
  follow();
}

// Where blank is an app without quiet sign-in, it opens a Terminal sign-in itself.
function opened(id, name, needs) {
  const waits = h('p.waits', { role: 'status', hidden: true }, h('i'), 'This page goes on by itself.');
  const go = h('button.do', { async onclick() {
    go.disabled = true;
    const said = await post('/onboarding/sign-in', { id }).catch(() => ({}));
    go.disabled = false;
    go.textContent = said.ok ? 'Open it again' : 'Terminal didn’t open. Try again';
    waits.hidden = !said.ok;
  } }, 'Open the sign-in');
  const extra = id === 'claude-code'
    ? ' The first time it also fetches Claude Code, about 340 MB on the disk.'
    : id === 'google'
      ? ' The first time it installs the standalone Antigravity CLI (~/.local/bin/agy).'
      : '';
  over(h('h2', { tabindex: -1 }, `Sign in to ${name}`), h('div.fill', null, h('p', null, 'A Terminal window opens on this computer, and then your browser asks you to sign in.'),
    h('p.small', null, needs, extra), waits), h('div.foot', null, go, h('button.quiet', { onclick: forth }, 'Back')));
}

/* Step 3: Name. */
function nameStep() {
  let saving = false;
  const initial = called() !== 'blank' ? called() : '';
  const preview = h('div.name-preview', null, name(initial || 'blank'));
  const err = h('p.small.wrong', { role: 'alert', hidden: true });
  const input = h('input.name-input', {
    type: 'text',
    maxlength: 24,
    value: initial,
    placeholder: 'Nova, Olive, blank…',
    'aria-label': 'Name for your exocortex',
    autocomplete: 'off',
    autocapitalize: 'words',
    spellcheck: 'false',
    enterkeyhint: 'next',
    oninput() {
      err.hidden = true;
      const v = input.value.trim();
      preview.replaceChildren(name(v || 'blank'));
    },
    onkeydown(e) {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    },
  });
  const nextStep = () => go(state.phone ? 'phone' : 'reveal');
  async function submit() {
    if (saving) return;
    const val = input.value.trim();
    if (!val || val === called()) return nextStep();
    saving = true;
    cont.disabled = true;
    const res = await post('/onboarding/name', { name: val }).catch(() => ({ status: 0 }));
    saving = false;
    cont.disabled = false;
    if (!res.ok) {
      err.textContent = res.status === 422 ? (res.error || 'Use 1 to 24 letters, numbers, or spaces.') : `${called()} didn’t answer. Try again.`;
      err.hidden = false;
      return;
    }
    wear(res);
    document.title = called();
    nextStep();
  }
  async function keepBlank() {
    if (saving) return;
    if (called() !== 'blank') {
      saving = true;
      const res = await post('/onboarding/name', { name: 'blank' }).catch(() => null);
      saving = false;
      if (res?.ok) { wear(res); document.title = called(); }
    }
    nextStep();
  }
  const cont = h('button.do', { onclick: submit }, 'Continue');
  const scene = h('div.scene.name-step', null, preview, input, err);
  scene.dataset.of = 'name-step';
  face(
    scene,
    h('h1', { tabindex: -1 }, 'What would you like to call your exocortex?'),
    h('p', null, 'The part of your mind that lives outside your head. This will rename it from blank.'),
    h('div.does', null, cont, h('button.quiet', { onclick: keepBlank }, 'Keep blank')),
  );
  if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
}

/* Step 4: Phone (macOS only; Linux skips automatically). */
function phoneStep() {
  stopPhonePoll();
  if (!state.phone) return go('reveal');
  let shown = 0;

  const drawPhone = (d, more = '') => {
    const it = h('span.sign');
    it.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/>${more}</svg>`;
    return it;
  };
  const phoneIcon = () => drawPhone('M7 2.5h10a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 20V4A1.5 1.5 0 0 1 7 2.5Z', '<line x1="10.5" y1="18.5" x2="13.5" y2="18.5"/>');

  function askWhich() {
    stopPhonePoll();
    const mine = ++shown;
    const row = (kind, label, sub) => h('button.line', { onclick: () => checkTailscale(kind) },
      phoneIcon(),
      h('span', null, h('b', null, label), h('small', null, sub)),
      icon('open', 16));
    const scene = h('div.scene.reads', null, h('div.lines.phone-lines', null,
      row('iphone', 'iPhone', 'Safari · Add to Home Screen'),
      row('android', 'Android', 'Direct app install')));
    scene.dataset.of = 'phone-ask-' + mine;
    face(
      scene,
      h('h1', { tabindex: -1 }, `Do you want ${called()} on your phone too?`),
      h('p', null, `With Tailscale, the phone app becomes a portal into ${called()} on this Mac from anywhere.`),
      h('div.does', null, h('button.quiet', { onclick: () => { stopPhonePoll(); go('reveal'); } }, 'Skip for now')),
    );
  }

  async function checkTailscale(kind) {
    stopPhonePoll();
    const mine = ++shown;
    const waiting = h('div.scene.reads', null, h('p.waits', { role: 'status' }, h('i'), 'Checking Tailscale on this Mac…'));
    waiting.dataset.of = 'phone-check-' + mine;
    face(
      waiting,
      h('h1', { tabindex: -1 }, 'Checking Tailscale'),
      h('p', null, 'Making sure Tailscale is running on this Mac.'),
      h('div.does', null, h('button.quiet', { onclick: askWhich }, 'Back'), h('button.quiet', { onclick: () => go('reveal') }, 'Skip for now')),
    );
    const res = await post('/onboarding/phone', { check: true, phone: kind }).catch(() => ({ ok: false, message: `${called()} didn’t answer.` }));
    if (mine !== shown) return;
    if (!res.ok || !res.ready) {
      const needsDownload = ['absent', 'store', 'missing', 'appstore'].includes(res.missing);
      const steps = h('ol.steps', null,
        needsDownload && h('li', null, 'Download Tailscale from ', h('a', { href: TAILSCALE_URL, target: '_blank', rel: 'noopener' }, 'tailscale.com/download'), ' (not the Mac App Store).'),
        h('li', null, 'Open Tailscale, sign in with your account, and switch it on.'),
        h('li', null, 'Come back here and tap Check again.'),
      );
      const scene = h('div.scene.reads', null, h('div.phone-guide', null, h('p.small', null, res.message || 'Tailscale is not ready yet.'), steps));
      scene.dataset.of = 'phone-ts-' + mine;
      face(
        scene,
        h('h1', { tabindex: -1 }, 'Tailscale on this Mac'),
        h('p', null, 'Your phone connects privately through Tailscale.'),
        h('div.does', null,
          h('button.do', { onclick: () => checkTailscale(kind) }, 'Check again'),
          h('button.quiet', { onclick: () => go('reveal') }, 'Skip for now'),
          h('button.quiet', { onclick: askWhich }, 'Back')),
      );
      return;
    }
    await showPairCode(kind);
  }

  async function showPairCode(kind) {
    stopPhonePoll();
    const mine = ++shown;
    const waiting = h('div.scene.reads', null, h('p.waits', { role: 'status' }, h('i'), 'Creating a private code for your phone…'));
    waiting.dataset.of = 'phone-pair-wait-' + mine;
    face(
      waiting,
      h('h1', { tabindex: -1 }, kind === 'android' ? 'Connect your Android' : 'Connect your iPhone'),
      h('p', null, 'Setting up your private Tailscale address…'),
      h('div.does', null, h('button.quiet', { onclick: askWhich }, 'Back'), h('button.quiet', { onclick: () => go('reveal') }, 'Skip for now')),
    );
    const res = await post('/onboarding/phone', { phone: kind }).catch(() => ({ ok: false, message: `${called()} didn’t answer.` }));
    if (mine !== shown) return;
    if (!res.ok) {
      const scene = h('div.scene.reads', null, h('p.small.wrong', { role: 'alert' }, res.message || 'Could not create pairing code.'));
      scene.dataset.of = 'phone-err-' + mine;
      face(
        scene,
        h('h1', { tabindex: -1 }, 'Couldn’t set up phone link'),
        h('p', null, 'Make sure Tailscale is connected on this Mac and try again.'),
        h('div.does', null,
          h('button.do', { onclick: () => showPairCode(kind) }, 'Try again'),
          h('button.quiet', { onclick: () => go('reveal') }, 'Skip for now'),
          h('button.quiet', { onclick: askWhich }, 'Back')),
      );
      return;
    }
    const qrWrap = h('div.qr-box');
    if (res.qrSvg) qrWrap.innerHTML = res.qrSvg;
    const statusLine = h('p.small.phone-status', { role: 'status' }, 'Single-use code · Tailscale must be on.');
    const steps = kind === 'android'
      ? h('ol.steps.phone-steps', null,
        h('li', null, 'Install Tailscale from the Play Store, sign in, and switch it on.'),
        h('li', null, 'Install ', h('a', { href: ANDROID_APK_URL, target: '_blank', rel: 'noopener' }, 'blank.computer/android.apk'), ' and open it.'),
        h('li', null, 'Scan this code in the app.'))
      : h('ol.steps.phone-steps', null,
        h('li', null, 'Install Tailscale from the App Store, sign in, and switch it on.'),
        h('li', null, 'Scan this code with your camera — it opens in Safari, then tap Share → Add to Home Screen.'));
    const scene = h('div.scene.reads', null, h('div.phone-pair', null, qrWrap, steps, statusLine));
    scene.dataset.of = 'phone-qr-' + mine;
    face(
      scene,
      h('h1', { tabindex: -1 }, kind === 'android' ? 'Connect your Android' : 'Connect your iPhone'),
      h('p', null, `With Tailscale on, the phone app becomes a portal into ${called()} on this Mac.`),
      h('div.does', null,
        h('button.do', { onclick: () => { stopPhonePoll(); go('reveal'); } }, 'Continue'),
        h('button.quiet', { onclick: askWhich }, 'Back')),
    );
    const poll = async () => {
      if (mine !== shown || step !== 'phone') return;
      const st = await get('/onboarding/phone').catch(() => null);
      if (mine !== shown || step !== 'phone') return;
      if (st?.used) {
        statusLine.textContent = 'Phone connected.';
        qrWrap.classList.add('connected');
        return;
      }
      phonePoll = setTimeout(poll, 2000);
    };
    phonePoll = setTimeout(poll, 2000);
  }

  askWhich();
}

/* Step 5: Swipe to reveal your first card. */
let detachReveal = null;
function clearReveal() { detachReveal?.(); detachReveal = null; card.style.transform = ''; card.classList.remove('dragging'); }

function revealStep() {
  clearReveal();
  const who = called();
  const hint = h('div.swipe-hint', { 'aria-hidden': true }, h('span', null, '←'), h('span', null, 'Swipe card'), h('span', null, '→'));
  const scene = h('div.scene.reveal-scene', null, name(who), hint);
  scene.dataset.of = 'reveal-' + who;
  face(
    scene,
    h('h1', { tabindex: -1 }, `${who} is ready.`),
    h('p', null, 'Swipe to reveal your first card.'),
    h('div.does', null, h('button.do', { onclick: () => finish(-1) }, 'Reveal first card')),
  );

  // Real pointer/touch drag AND trackpad horizontal wheel swipe on .setup.card.
  let hold = null, wheelDx = 0, wheelReset = 0;
  const tilt = dx => `translate3d(${dx}px, 0, 0) rotate(${Math.max(-6, Math.min(6, dx * 0.022))}deg)`;
  const onDown = e => {
    if (busy || step !== 'reveal' || card.classList.contains('over')) return;
    if (e.button || e.target.closest('button, a, input')) return;
    hold = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, speed: 0, t: performance.now(), going: false };
  };
  const onMove = e => {
    if (!hold || hold.id !== e.pointerId) return;
    const dx = e.clientX - hold.x, dy = e.clientY - hold.y;
    if (!hold.going) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { hold = null; return; }
      if (Math.abs(dx) < 8) return;
      hold.going = true;
      card.classList.add('dragging');
      card.setPointerCapture?.(e.pointerId);
    }
    const t = performance.now();
    hold.speed = 0.7 * (dx - hold.dx) / Math.max(1, t - hold.t) + 0.3 * hold.speed;
    hold.dx = dx; hold.t = t;
    card.style.transform = tilt(dx);
  };
  const onUp = e => {
    if (!hold || hold.id !== e.pointerId) return;
    const { going, dx, speed } = hold;
    hold = null;
    card.classList.remove('dragging');
    if (!going) return;
    const commit = Math.abs(dx) > 64 || (Math.abs(dx) > 20 && Math.abs(speed) > 0.35);
    if (commit) {
      finish(Math.sign(dx) || -1, dx);
    } else {
      const from = card.style.transform;
      card.style.transform = '';
      if (!calm.matches && from) card.animate([{ transform: from }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.22,.61,.36,1)' });
    }
  };
  const onWheel = e => {
    if (busy || step !== 'reveal' || card.classList.contains('over')) return;
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 3) return;
    e.preventDefault();
    clearTimeout(wheelReset);
    wheelDx -= e.deltaX;
    card.style.transform = tilt(wheelDx * 0.6);
    if (Math.abs(wheelDx) > 120) {
      const dir = Math.sign(wheelDx) || -1;
      const fromDx = wheelDx * 0.6;
      wheelDx = 0;
      finish(dir, fromDx);
      return;
    }
    wheelReset = setTimeout(() => {
      const from = card.style.transform;
      wheelDx = 0;
      card.style.transform = '';
      if (!calm.matches && from) card.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.22,.61,.36,1)' });
    }, 120);
  };
  const onKey = e => {
    if (busy || step !== 'reveal' || card.classList.contains('over')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      finish(e.key === 'ArrowRight' ? 1 : -1);
    }
  };
  card.addEventListener('pointerdown', onDown);
  card.addEventListener('pointermove', onMove);
  card.addEventListener('pointerup', onUp);
  card.addEventListener('pointercancel', onUp);
  card.addEventListener('wheel', onWheel, { passive: false });
  addEventListener('keydown', onKey);
  detachReveal = () => {
    clearTimeout(wheelReset);
    card.removeEventListener('pointerdown', onDown);
    card.removeEventListener('pointermove', onMove);
    card.removeEventListener('pointerup', onUp);
    card.removeEventListener('pointercancel', onUp);
    card.removeEventListener('wheel', onWheel);
    removeEventListener('keydown', onKey);
  };
}

/* One step after the other. Each runs inside the same card and advances cleanly. */
const ctx = () => ({ card, face, over, forth, named, name, dock, page, state, get, post, reader: () => state.reader ?? { key: model, name: plain(models.find(([key]) => key === model)[1]) } });
const WAY = {
  voice: () => voice({ ...ctx(), done: (after = 0) => setTimeout(() => go('name'), calm.matches ? 0 : after) }),
  name: () => nameStep(),
  phone: () => phoneStep(),
  reveal: () => revealStep(),
};
function go(to) {
  stopPhonePoll();
  stopThinkersPoll();
  clearReveal();
  step = WAY[to] ? to : 'voice';
  if (state) state.way = { step, model };
  dock.replaceChildren();
  post('/onboarding/way', { step, model }).catch(() => {});
  WAY[step]();
}

/* And then this page is blank — landing directly on Home with badge 1 on Cards. */
async function finish(dir = -1, fromDx = 0) {
  if (busy) return;
  busy = true;
  stopPhonePoll();
  clearReveal();
  const said = await post('/onboarding/finish', { model }).catch(() => ({ status: 0 }));
  if (!said.ok && said.status !== 409) { busy = false; return lost(said.status); }
  if (state.ui !== 'cards') return location.replace('/');
  asking++;
  const at = card.getBoundingClientRect(), lookStyle = getComputedStyle(page), still = card;
  still.classList.add('leaving');
  still.classList.toggle('wide-one', wide());
  for (const k of ['--corner', '--rim', '--r', '--k', '--m']) still.style.setProperty(k, lookStyle.getPropertyValue(k));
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
  // Wait for Home tray to render before swiping the onboarding card away to reveal Home.
  for (let i = 0; i < 60 && !page.querySelector('#home .tray'); i++) await new Promise(done => setTimeout(done, 50));
  await new Promise(done => setTimeout(done, 120));
  const startTransform = fromDx ? `translate3d(${fromDx}px, 0, 0) rotate(${Math.max(-6, Math.min(6, fromDx * 0.022))}deg)` : 'none';
  const endX = dir * (innerWidth / 2 + at.width);
  if (!calm.matches) {
    await still.animate(
      [{ transform: startTransform }, { transform: `translate3d(${endX}px, 0, 0) rotate(${dir * 6}deg)` }],
      { duration: 380, easing: 'cubic-bezier(.5, 0, .8, .5)', fill: 'forwards' },
    ).finished.catch(() => {});
  }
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
