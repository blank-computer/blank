// The voice: one calm choice between a free on-device download (speaking and hearing apart) and an ElevenLabs account.
// Used in the way in, and by itself at /voice later. Never starts a download without a tap.
import { h, icon } from '/bits.js';
import { unlock } from '/spoken.js';
import { called } from '/look.js';

const KEYS = 'https://elevenlabs.io/app/developers/api-keys';
const WRONG = {
  shape: ['That is not a whole key.', 'It begins with sk_ and is one long word. Copy it again and paste only that.'],
  key: ['ElevenLabs doesn’t know that key.', 'It may be cut short, or deleted. Copy it again, or make a new one.'],
  rights: ['That key may not speak.', 'It was made with limits. Make one with no restrictions, or allow Text to Speech, Speech to Text and Voices.'],
  credits: ['That account has no credits left.', 'The key is right. Add credits in ElevenLabs, or wait for the new month, then send it again.'],
  voice: ['That account has no voice to use.', 'The key is right. Add a voice to My Voices in ElevenLabs, then send it again. Some voices need a paid plan.'],
  busy: ['ElevenLabs is busy.', 'Nothing is wrong with your key. Send it again in a moment.'],
  unreachable: ['ElevenLabs can’t be reached.', `Is the computer running ${called()} online? Then send the key again.`],
  down: ['ElevenLabs had a fault.', 'Nothing is wrong with your key. Send it again in a moment.'],
  line: [`${called()} doesn’t answer.`, 'Is it still running, and are you connected? Then send the key again.'],
};
WRONG.model = WRONG.rights;

const FAULT = {
  unreachable: 'Couldn’t reach the download server. Check your connection and try again.',
  checksum: 'The download didn’t match its check. Try again.',
  unpack: 'Couldn’t unpack the files. Check free disk space and try again.',
  archive: 'The download was incomplete. Try again.',
  https: 'The download link wasn’t secure. Try again.',
  download: 'The download stopped before it finished. Try again.',
  line: `${called()} didn’t answer. Check that it’s running and try again.`,
};

const draw = (d, more = '') => {
  const it = h('span.sign');
  it.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/>${more}</svg>`;
  return it;
};
const SIGN = {
  free: () => draw('M4 6.5h16v10H4zM8.5 20h7M12 16.5V20'),
  cloud: () => draw('M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 8.7 3.8 3.8 0 0 0 7 18Z'),
};

const running = part => part?.state === 'downloading' || part?.state === 'unpacking';
function size(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}
function percent(part) {
  if (part?.state === 'unpacking') return 100;
  const total = part?.total || part?.size || 0;
  if (!total || !part?.received) return 0;
  return Math.max(0, Math.min(100, Math.round(part.received / total * 100)));
}
const faultText = code => FAULT[code] ?? 'Something went wrong with the download. Try again.';

export async function voice(ctx) {
  const { card, dock, state, face, over, forth, named, get, post, done } = ctx;
  let vs = null, shown = 0, view = '', pollTimer = null, choseFree = false, activating = false, actionError = '';

  const scene = (of, ...kids) => { const it = h('div.scene.reads', null, kids); it.dataset.of = of; return it; };
  const stopPoll = () => { clearTimeout(pollTimer); pollTimer = null; };
  const leave = (after = 0) => { stopPoll(); dock.replaceChildren(); done(after); };
  const backHome = () => { stopPoll(); location.replace('/'); };

  async function refresh() {
    const res = await get('/voice/state').catch(() => null);
    if (!res?.ok) return false;
    vs = res;
    if (vs.local?.pending) choseFree = true;
    state.voice = Boolean(vs.connected);
    state.hears = Boolean(vs.hears);
    if (vs.local?.ready && (choseFree || vs.local?.pending) && vs.kind !== 'local' && !activating) {
      activating = true;
      const picked = await post('/voice/choice', { kind: 'local' }).catch(() => null);
      activating = false;
      if (picked?.ok) {
        choseFree = false;
        vs.kind = picked.kind ?? 'local';
        vs.connected = picked.connected ?? true;
        vs.hears = picked.hears ?? vs.hears;
        if (vs.local) vs.local.pending = false;
        state.voice = Boolean(vs.connected);
        state.hears = Boolean(vs.hears);
      }
    }
    return true;
  }

  function schedulePoll(mine, onTick) {
    stopPoll();
    if (!vs || (!running(vs.local) && !running(vs.hearing))) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (mine !== shown) return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', () => mine === shown && schedulePoll(mine, onTick), { once: true });
        return;
      }
      if (await refresh() && mine === shown) onTick();
      if (mine === shown) schedulePoll(mine, onTick);
    }, 700);
  }

  async function pickKind(kind) {
    actionError = '';
    const res = await post('/voice/choice', { kind }).catch(() => ({ error: 'line' }));
    if (!res?.ok) {
      actionError = res?.error === 'missing' ? 'The free voice files are missing. Download Speaking first.'
        : res?.error === 'none' ? 'No ElevenLabs key is saved.'
        : `${called()} didn’t answer. Try again.`;
      return false;
    }
    if (kind !== 'local') choseFree = false;
    await refresh();
    return true;
  }

  function licences() {
    const licUrl = vs?.hearing?.licence?.url || 'https://creativecommons.org/licenses/by/4.0/';
    return h('div.licences', null,
      h('button.quiet.tiny', { onclick: openLicence }, 'Supertonic · OpenRAIL-M'),
      h('a.quiet.tiny', { href: licUrl, target: '_blank', rel: 'noopener' }, 'Parakeet by NVIDIA · CC-BY-4.0'));
  }

  async function openLicence() {
    const box = h('div.fill', null, h('p.small', { role: 'status' }, 'Loading licence…'));
    const ext = vs?.licence?.url;
    over(
      h('h2', { tabindex: -1 }, 'Supertonic · OpenRAIL-M'),
      box,
      h('div.foot', null,
        ext ? h('a.quiet', { href: ext, target: '_blank', rel: 'noopener' }, 'Original licence', icon('open', 14)) : h('span'),
        h('button.do', { onclick: forth }, 'Back')),
    );
    const res = await fetch(vs?.licence?.textUrl || '/voice/local/license', { cache: 'no-store' }).catch(() => null);
    if (res?.ok) {
      box.replaceChildren(
        vs?.licence?.line && h('p.small', null, vs.licence.line),
        h('pre.licence-text', null, await res.text()),
      );
    } else {
      box.replaceChildren(
        h('p', null, vs?.licence?.line || 'Supertonic 3 is under the OpenRAIL-M licence, which includes use restrictions.'),
        h('p.small.wrong', { role: 'alert' }, 'Couldn’t load the full licence text right now.'),
      );
    }
  }

  function freeSummary() {
    const l = vs.local, hr = vs.hearing;
    const ls = size(l?.size), hs = size(hr?.size);
    if (running(l) || running(hr)) {
      const parts = [];
      if (running(l)) parts.push(`Speaking ${l.state === 'unpacking' ? 'unpacking' : `${percent(l)}%`}`);
      if (running(hr)) parts.push(`Hearing ${hr.state === 'unpacking' ? 'unpacking' : `${percent(hr)}%`}`);
      return { text: `Downloading · ${parts.join(', ')}`, bad: false };
    }
    if (vs.kind === 'local' && !l?.ready) return { text: 'Chosen, but files are missing. Tap to download again.', bad: true };
    if (l?.state === 'error' || hr?.state === 'error') return { text: 'Download failed. Tap to try again.', bad: true };
    if (vs.kind === 'local' && l?.ready) {
      return { text: hr?.ready ? 'Chosen now · speaks and hears on this computer.' : 'Chosen now · speaks on this computer.', bad: false };
    }
    if (l?.ready && hr?.ready) return { text: 'Downloaded · the sound stays on this computer.', bad: false };
    if (l?.ready) return { text: `Speaking ready · ${hs ? `${hs} to hear` : 'hearing optional'}.`, bad: false };
    if (hr?.ready) return { text: `Hearing ready · ${ls ? `${ls} to speak` : 'speaking optional'}.`, bad: false };
    const sizes = [ls && `${ls} to speak`, hs && `${hs} to hear`].filter(Boolean).join(', ');
    return { text: `No account. The sound stays here.${sizes ? ` ${sizes}.` : ''}`, bad: false };
  }

  function elevenSummary() {
    if (vs.kind === 'elevenlabs' && vs.connected) {
      return vs.practice ? 'Chosen now · practice voice.' : 'Chosen now · your ElevenLabs account.';
    }
    if (vs.elevenlabs) return 'Key saved · speech goes to ElevenLabs.';
    return 'Your account. What is said and spoken goes there.';
  }

  /* Screen 1: One calm choice of two. */
  function choice(focus = false) {
    view = 'choice';
    const mine = ++shown;
    stopPoll();
    dock.replaceChildren();
    card.classList.remove('has', 'tries', 'wakes', 'falls');

    const fs = freeSummary();
    const freeBroken = vs.kind === 'local' && !vs.local?.ready && !running(vs.local);
    const freeActive = vs.kind === 'local' && vs.local?.ready;
    const elevenActive = vs.kind === 'elevenlabs' && vs.connected;
    const anyRunning = running(vs.local) || running(vs.hearing);
    const anyReady = Boolean(vs.local?.ready || vs.hearing?.ready || elevenActive);

    let title, desc;
    if (!state.ready) {
      title = `Give ${called()} a voice.`;
      desc = 'Choose a free download on this computer, or your own ElevenLabs account.';
    } else if (freeBroken) {
      title = 'The free voice isn’t ready.';
      desc = 'Its files are missing, so it can’t speak right now. Download it again, or switch to ElevenLabs.';
    } else if (freeActive) {
      title = 'Using the free voice.';
      desc = `${vs.hearing?.ready ? 'Speaking and hearing stay on this computer.' : 'Speaking stays on this computer.'} Switching keeps your downloads and key.`;
    } else if (elevenActive) {
      title = 'Using ElevenLabs.';
      desc = `What is said and spoken goes to ElevenLabs.${vs.hearing?.ready ? ' Hearing runs on this computer.' : ''} Switching keeps your downloads and key.`;
    } else {
      title = 'No voice chosen.';
      desc = vs.hearing?.ready
        ? 'It can hear you on this computer, and answers in cards without speaking.'
        : `${called()} answers in cards without speaking. Choose one anytime.`;
    }

    const freeSub = h('small', freeBroken || fs.bad ? { class: 'wrong' } : null, fs.text);
    const elevenSub = h('small', null, elevenSummary());
    const freeRow = h('button.line', { onclick: () => free(true) },
      SIGN.free(),
      h('span', null, h('b', null, 'Free, on this computer'), freeSub),
      freeActive ? h('i.on', { role: 'img', 'aria-label': 'Chosen' }) : icon('open', 16));
    const elevenRow = h('button.line', { onclick: () => key(undefined, true) },
      SIGN.cloud(),
      h('span', null, h('b', null, 'ElevenLabs'), elevenSub),
      elevenActive ? h('i.on', { role: 'img', 'aria-label': 'Chosen' }) : icon('open', 16));

    const does = [];
    if (state.ready) {
      does.push(h('button.do', { onclick: backHome }, `Back to ${called()}`));
      if (vs.kind !== 'none') {
        does.push(h('button.quiet', {
          async onclick(e) {
            e.currentTarget.disabled = true;
            await pickKind('none');
            if (mine === shown) choice(true);
          },
        }, 'Turn off voice'));
      }
    } else {
      if (anyRunning || anyReady) does.push(h('button.do', { onclick: () => leave() }, 'Go on'));
      does.push(h('button.quiet', { onclick: () => without() }, 'Go on without'));
    }

    const heading = h('h1', { tabindex: -1 }, title);
    face(
      scene('voice-choice ' + [vs.kind, vs.local?.state, vs.local?.ready, vs.hearing?.state, vs.hearing?.ready, vs.elevenlabs, anyRunning].join(':'),
        h('div.lines.voice-lines', null, freeRow, elevenRow, licences())),
      heading,
      h('p', freeBroken ? { class: 'wrong', role: 'alert' } : null, desc),
      actionError && h('p.small.wrong', { role: 'alert' }, actionError),
      h('div.does', null, does),
    );
    if (focus) heading.focus({ preventScroll: true });

    schedulePoll(mine, () => {
      if (view !== 'choice') return;
      const next = freeSummary();
      freeSub.textContent = next.text;
      freeSub.className = next.bad ? 'wrong' : '';
      if (!running(vs.local) && !running(vs.hearing)) choice(false);
    });
  }

  /* Screen 2: Free, on this computer — Speaking and Hearing separately. */
  function free(focus = false) {
    view = 'free';
    const mine = ++shown;
    stopPoll();
    dock.replaceChildren();
    card.classList.remove('has', 'tries', 'wakes', 'falls');
    actionError = '';

    const rows = {
      local: makeModelRow('local', 'Speaking', 'Speaks English best', '/voice/local/download'),
      hearing: makeModelRow('hearing', 'Hearing', 'Understands only English', '/voice/local/hearing'),
    };
    const heading = h('h1', { tabindex: -1 });
    const copy = h('p');
    const errLine = h('p.small.wrong', { role: 'alert', hidden: true });
    const does = h('div.does');

    function paint() {
      rows.local.update();
      rows.hearing.update();
      const l = vs.local, hr = vs.hearing;
      const anyRunning = running(l) || running(hr);
      const anyReady = Boolean(l?.ready || hr?.ready);
      const freeBroken = vs.kind === 'local' && !l?.ready && !running(l);

      if (freeBroken) {
        heading.textContent = 'The free voice is missing.';
        copy.textContent = 'Its files aren’t here anymore. Download Speaking again, or go back to choose ElevenLabs.';
        copy.className = 'wrong';
        copy.setAttribute('role', 'alert');
      } else {
        copy.className = '';
        copy.removeAttribute('role');
        if (anyRunning) {
          heading.textContent = 'Downloading.';
          copy.textContent = 'Go on whenever you like. It keeps downloading.';
        } else if (l?.ready && hr?.ready) {
          heading.textContent = 'Free voice is ready.';
          copy.textContent = 'The sound stays on this computer. The words still go to the AI you chose.';
        } else if (l?.ready) {
          heading.textContent = 'Speaking is ready.';
          copy.textContent = 'Speaks English best on this computer. Hearing is optional and can be added anytime.';
        } else if (hr?.ready) {
          heading.textContent = 'Hearing is ready.';
          copy.textContent = 'Understands only English on this computer. Speaking is optional and can be added anytime.';
        } else {
          heading.textContent = 'Free, on this computer.';
          copy.textContent = 'No account. The sound stays on this computer, the words still go to the AI you chose. Take speaking, hearing, or both.';
        }
      }

      errLine.textContent = actionError;
      errLine.hidden = !actionError;

      const btns = [];
      if (state.ready) {
        btns.push(h('button.do', { onclick: backHome }, `Back to ${called()}`));
        btns.push(h('button.quiet', { onclick: () => choice(true) }, 'Back'));
      } else {
        if (anyRunning || anyReady) btns.push(h('button.do', { onclick: () => leave() }, 'Go on'));
        btns.push(h('button.quiet', { onclick: () => choice(true) }, 'Back'));
        if (!anyRunning && !anyReady) btns.push(h('button.quiet', { onclick: () => without() }, 'Go on without'));
      }
      does.replaceChildren(...btns);
    }

    function makeModelRow(id, label, truth, endpoint) {
      const actionSlot = h('span.model-act');
      const note = h('small.model-note');
      const fill = h('i');
      const bar = h('div.bar', { role: 'progressbar', 'aria-label': `${label} download`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', hidden: true }, fill);
      const box = h('div.model', null,
        h('div.model-head', null,
          h('span.model-title', null, h('b', null, label), h('span.model-truth', null, truth)),
          actionSlot),
        note,
        bar);
      let curMode = '';

      async function startDl() {
        actionError = '';
        if (id === 'local') choseFree = true;
        const btn = actionSlot.querySelector('button');
        if (btn) btn.disabled = true;
        const res = await get(endpoint, { method: 'POST' }).catch(() => ({ ok: false, error: 'line' }));
        if (mine !== shown) return;
        if (!res.ok) {
          if (id === 'local') choseFree = false;
          vs[id] = { ...vs[id], state: 'error', error: res.error || 'line' };
          paint();
          return;
        }
        await refresh();
        if (mine !== shown) return;
        paint();
        schedulePoll(mine, paint);
      }

      async function cancelDl() {
        actionError = '';
        if (id === 'local') choseFree = false;
        const btn = actionSlot.querySelector('button');
        if (btn) btn.disabled = true;
        const res = await get(endpoint, { method: 'DELETE' }).catch(() => ({ ok: false }));
        if (mine !== shown) return;
        if (res.ok) await refresh();
        else actionError = FAULT.line;
        if (mine !== shown) return;
        paint();
        schedulePoll(mine, paint);
      }

      async function useLocal() {
        const btn = actionSlot.querySelector('button');
        if (btn) btn.disabled = true;
        await pickKind('local');
        if (mine === shown) paint();
      }

      function update() {
        const part = vs[id] || {};
        const sz = size(part.size);
        const total = part.total || part.size || 0;
        const active = running(part);
        const ready = Boolean(part.ready);
        const isActiveChoice = id === 'local' && ready && vs.kind === 'local';

        // Only replace the action control when its mode changes so taps aren't dropped mid-poll.
        const mode = active ? 'cancel'
          : ready ? (id === 'local' ? (isActiveChoice ? 'active' : 'use') : 'ready')
          : part.state === 'error' ? 'retry'
          : 'download';
        if (mode !== curMode) {
          curMode = mode;
          if (mode === 'cancel') actionSlot.replaceChildren(h('button.quiet.stop', { 'aria-label': `Cancel ${label.toLowerCase()} download`, onclick: cancelDl }, 'Cancel'));
          else if (mode === 'active') actionSlot.replaceChildren(h('span.badge', null, h('i.on', { 'aria-hidden': true }), 'Active'));
          else if (mode === 'ready') actionSlot.replaceChildren(h('span.badge', null, h('i.on', { 'aria-hidden': true }), 'Ready'));
          else if (mode === 'use') actionSlot.replaceChildren(h('button.chip', { 'aria-label': 'Use free speaking voice', onclick: useLocal }, 'Use'));
          else if (mode === 'retry') actionSlot.replaceChildren(h('button.chip', { 'aria-label': `Try ${label.toLowerCase()} download again`, onclick: startDl }, 'Try again'));
          else actionSlot.replaceChildren(h('button.chip', { 'aria-label': `Download ${label.toLowerCase()}`, onclick: startDl }, 'Download'));
        }

        if (active) {
          const pct = percent(part);
          bar.hidden = false;
          bar.classList.toggle('unpacking', part.state === 'unpacking');
          bar.setAttribute('aria-valuenow', String(pct));
          fill.style.transform = `scaleX(${part.state === 'unpacking' ? 1 : pct / 100})`;
          note.className = 'model-note';
          note.removeAttribute('role');
          if (part.state === 'unpacking') {
            note.textContent = 'Unpacking on this computer…';
          } else if (total > 0 && part.received > 0) {
            note.textContent = `Downloading · ${size(part.received)} of ${size(total)} (${pct}%)`;
          } else {
            note.textContent = total > 0 ? `Starting download · ${size(total)}` : 'Starting download…';
          }
        } else {
          bar.hidden = true;
          bar.classList.remove('unpacking');
          if (part.state === 'error') {
            note.className = 'model-note wrong';
            note.setAttribute('role', 'alert');
            note.textContent = faultText(part.error);
          } else if (ready) {
            note.className = 'model-note';
            note.removeAttribute('role');
            note.textContent = id === 'local'
              ? (isActiveChoice ? 'Chosen now, on this computer.' : 'Downloaded. Tap Use to speak with it.')
              : 'Ready on this computer.';
          } else if (part.state === 'cancelled') {
            note.className = 'model-note';
            note.removeAttribute('role');
            note.textContent = sz ? `Cancelled. ${sz} download when you’re ready.` : 'Cancelled.';
          } else {
            note.className = 'model-note';
            note.removeAttribute('role');
            note.textContent = sz ? `${sz} download · stays on this computer` : 'Stays on this computer';
          }
        }
      }

      return { box, update };
    }

    paint();
    face(
      scene('voice-free', h('div.lines.voice-models', null, rows.local.box, rows.hearing.box, licences())),
      heading,
      copy,
      errLine,
      does,
    );
    if (focus) heading.focus({ preventScroll: true });
    schedulePoll(mine, paint);
  }

  /* Screen 3: ElevenLabs — works exactly as before, plus Back and Use saved key when already stored. */
  function key(wrong, focus = false) {
    view = 'elevenlabs';
    const mine = ++shown;
    stopPoll();
    const [title, why] = WRONG[wrong] ?? [];
    const savedUnused = Boolean(vs?.elevenlabs && vs?.kind !== 'elevenlabs');
    const heading = h('h1', { tabindex: -1 }, title ?? (state.ready && vs?.elevenlabs ? (savedUnused ? 'Use ElevenLabs.' : 'Change the voice key.') : `Give ${called()} a voice.`));
    const does = [];
    if (savedUnused && !wrong) {
      does.push(h('button.do', {
        async onclick(e) {
          e.currentTarget.disabled = true;
          if (await pickKind('elevenlabs')) {
            if (mine === shown) state.ready ? choice(true) : leave();
          } else if (mine === shown) {
            key(undefined, true);
          }
        },
      }, 'Use saved key'));
      does.push(h('a.quiet', { href: KEYS, target: '_blank', rel: 'noopener' }, 'New key', icon('open', 14)));
    } else {
      does.push(h('a.do', { href: KEYS, target: '_blank', rel: 'noopener' }, 'Get your key', icon('open', 14)));
    }
    does.push(h('button.quiet', { onclick: () => choice(true) }, 'Back'));
    if (!state.ready) does.push(h('button.quiet', { onclick: () => without() }, 'Go on without'));
    else does.push(h('button.quiet', { onclick: backHome }, `Back to ${called()}`));

    face(named(), heading,
      h('p', null, why ?? (savedUnused
        ? ['Your ElevenLabs key is still saved. What is said and spoken goes to ', h('b', null, 'your ElevenLabs account'), '. Paste a new key below to replace it.']
        : ['It speaks through ', h('b', null, 'your own ElevenLabs account'), '. You need one. Make a key there and paste it below.'])),
      state.practice && h('p.small', null, 'This is a test copy. The key ', h('b', null, 'practice'), ' gives a stand-in voice that hums.'),
      actionError && h('p.small.wrong', { role: 'alert' }, actionError),
      h('div.does', null, does));
    if (wrong) return;
    const pulse = h('i.pulse'), send = h('button.mic', { 'aria-label': 'Send the key', disabled: true, onclick: () => give() }, pulse, icon('send', 26));
    const field = h('input', {
      type: 'password',
      placeholder: savedUnused ? 'Or paste a new ElevenLabs key' : 'Paste your ElevenLabs key',
      'aria-label': 'Your ElevenLabs key',
      autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'send',
      'data-1p-ignore': true, 'data-lpignore': true,
      oninput: () => { send.disabled = !field.value.trim(); card.classList.toggle('has', !send.disabled); },
      onkeydown: e => e.key === 'Enter' && give(),
    });
    dock.replaceChildren(h('div.keyline', null, field, send));
    if (!matchMedia('(pointer: coarse)').matches) field.focus({ preventScroll: true });
    else if (focus) heading.focus({ preventScroll: true });

    let busy = false;
    async function give() {
      const key_ = field.value.trim();
      if (!key_ || busy) return;
      unlock();
      busy = true;
      field.blur(); field.readOnly = true; send.classList.add('sending');
      card.classList.add('tries');
      const said = await post('/onboarding/voice', { key: key_ }).catch(() => ({ error: 'line' }));
      busy = false;
      field.readOnly = false; send.classList.remove('sending'); card.classList.remove('tries');
      if (!said.ok) {
        const kept = ['credits', 'voice', 'busy', 'unreachable', 'down', 'line'].includes(said.error);
        if (!kept) { field.value = ''; send.disabled = true; card.classList.remove('has'); }
        card.classList.add('falls');
        setTimeout(() => card.classList.remove('falls'), 400);
        return key(WRONG[said.error] ? said.error : 'down');
      }
      choseFree = false;
      field.value = '';
      state.voice = true;
      card.classList.add('wakes');
      leave(900);
    }
  }

  function without() {
    const canHear = Boolean(vs?.hears || state.hears);
    over(
      h('h2', { tabindex: -1 }, 'Without a voice'),
      h('div.fill', null,
        h('p', null, `${called()} still answers in cards. You see them and read them, and hear nothing.`),
        !canHear && h('p', null, 'It can’t hear you either: this computer has no speech model of its own, so you type.'),
        h('p', null, 'To give it a voice later, press Play on a card, or just ask.')),
      h('div.foot', null,
        h('button.do', {
          async onclick() {
            choseFree = false;
            await post('/voice/choice', { kind: 'none' }).catch(() => {});
            forth();
            leave();
          },
        }, 'Go on without'),
        h('button.quiet', { onclick: forth }, 'Back')));
  }

  async function begin() {
    const mine = ++shown;
    if (!await refresh()) {
      if (mine !== shown) return;
      return face(named(),
        h('h1', { tabindex: -1 }, `${called()} doesn’t answer.`),
        h('p', null, 'Is it still running, and are you connected?'),
        h('div.does', null,
          h('button.do', { onclick: begin }, 'Look again'),
          state.ready
            ? h('button.quiet', { onclick: backHome }, `Back to ${called()}`)
            : h('button.quiet', { onclick: () => without() }, 'Go on without')));
    }
    if (mine !== shown) return;
    // Coming back to /voice while a download is running shows where it stands right away.
    if (running(vs.local) || running(vs.hearing)) return free(false);
    choice(false);
  }

  await begin();
}
