// The one row of controls, at the bottom, always the same: speaking in the middle with adding a file and typing beside it.
// Negative space around cards, tray details and opened media goes back; a visually hidden Back button stays for keyboards
// and screen readers.
import { calm, ease, h, icon, tick } from './bits.js';
import { accent, called } from './look.js';
import { hush } from './spoken.js';
import { startRecording, stopRecording } from '/voice/voice.js';

const LATE = { lost: 'No connection. What you do here is kept.', slow: 'Still sending. What you do here is kept.' };

export function dock({ el, back: goBack, say, here, page, rest }) {
  const back = h('button.round.back', { 'aria-label': 'Back', onclick: () => goBack() }, 'Back'), wave = h('canvas');
  const pulse = h('i.pulse', { 'aria-hidden': true }), mic = h('button.mic', null, pulse, icon('mic', 26), icon('send', 26));
  const file = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { add(file.files); file.value = ''; } });
  const plus = h('button.side.plus', { 'aria-label': 'Add a picture or file', onclick: () => file.click() }, icon('plus', 26));
  const cancel = h('button.side.cancel', { 'aria-label': 'Throw this away', onclick: () => quit() }, icon('close'));
  const aa = h('button.side.aa', { 'aria-label': 'Type', onclick: () => type() }, 'Aa');
  const field = h('textarea', { rows: 1, 'aria-label': `Type to ${called()}` }), told = h('div.told', { role: 'status', hidden: true });
  el.append(told, back, h('div.speak', null, wave, cancel, plus, mic, aa, field, file));
  let mode, files = [], late = false, trouble = '', passing = 0, loud = 0, take = null, line = null;
  let open = false, canSpeak = true, autoFocused = false;
  const hasDraft = () => Boolean(field.value.trim() || files.length);

  function syncAction() {
    mic.setAttribute('aria-label', mode === 'rest' && !(open && !canSpeak) ? 'Speak' : 'Send');
    el.classList.toggle('empty', open && !canSpeak && mode === 'rest' && !hasDraft());
  }
  function go(to) {
    mode = el.dataset.mode = to;
    page.classList.toggle('speaking', to === 'speaking');
    if (to !== 'rest' && passing) { clearTimeout(passing); passing = 0; trouble = ''; }
    if (to === 'rest') {
      if (!open || !hasDraft()) { field.value = ''; field.style.height = ''; room(0); }
      if (!open || document.activeElement !== field) rest();
    }
    syncAction();
    paint();
  }
  const quit = () => { stopRecording(true); files = []; field.value = ''; gone(false); if (open && document.activeElement === field) field.blur(); };
  function type() { go('typing'); field.focus(); }
  function speak() {
    hush(); // else the microphone hears blank
    tick(8);
    loud = 0; trouble = '';
    // Each recording has its own screen and files: the one before may still be on its way.
    const mine = take = { sent: null, files: null };
    go('speaking');
    listen();
    startRecording((voice, info) => heard(mine, voice, info), mic, { store: line.store, meta: { ...here(), device: line.device }, see: () => here().top, onEnd() { line.watch(); if (take === mine && mode === 'speaking') gone(false); },
      onLevel: level => { loud = Math.max(loud, level); }, onQuiet: quiet => { trouble = quiet ? 'I can’t hear you.' : ''; paint(); } })
      .catch(error => { line.watch(); trouble = /not allowed/.test(error.message) ? 'The microphone is blocked for this page. Type here, or allow it in the browser and press again.' : 'There is no microphone here. You can type.'; if (mode === 'speaking') type(); });
    line.watch();
  }
  // The recording goes with what was in front of him when he let it go, and with what came before that while he spoke.
  function heard(mine, voice, { clearDraft, seen }) {
    if (!mine.files) { mine.files = files; files = []; }
    say({ text: '', ...(mine.sent ?? here()), seen }, { voice, files: mine.files, clear: clearDraft });
  }
  function send() {
    const text = field.value.trim(), speaking = mode === 'speaking';
    let going = false;
    if (speaking) { const was = files; Object.assign(take, { sent: here(), files: was }); files = []; if (!(going = stopRecording(false))) files = was; }
    else if (text || files.length) { hush(); say({ text, ...here() }, { files }); files = []; field.value = ''; }
    // Pressed again before the microphone was open, or with nothing written: there is nothing to send.
    gone(speaking ? going : text || plus.dataset.n);
  }
  function gone(said) {
    delete plus.dataset.n;
    trouble = '';
    go('rest');
    if (!said) return;
    tick(6);
    if (!calm.matches) pulse.animate([{ opacity: .5, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.5, 1.75)' }], { duration: 360, easing: ease });
  }
  function add(more) {
    files.push(...more);
    if (files.length) {
      plus.dataset.n = files.length;
      if (open && mode === 'rest') go('typing');
    }
  }
  mic.onclick = () => {
    if (mode !== 'rest') return send();
    if (open && !canSpeak) return hasDraft() ? send() : field.focus();
    speak();
  };
  field.oninput = () => {
    if (open) {
      if (hasDraft() && mode === 'rest') go('typing');
      else if (!hasDraft() && mode === 'typing') go('rest');
    }
    field.style.height = '';
    if (page.classList.contains('wide')) return room(0);
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 150)}px`;
    room(field.offsetHeight - 54);
  };
  field.onblur = () => !open && !hasDraft() && mode === 'typing' && go('rest');
  field.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } if (e.key === 'Escape') quit(); };
  // On the laptop a picture can also be pasted or dropped anywhere.
  addEventListener('paste', e => add(e.clipboardData.files));
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); add(e.dataTransfer.files); });

  function listen() {
    const bars = [], g = wave.getContext('2d'), d = devicePixelRatio;
    const red = accent();
    let last = 0, cw = 0, ch = 0;
    requestAnimationFrame(function draw(t) {
      if (mode !== 'speaking') return;
      if (t - last > 55) { bars.unshift(loud); loud = 0; last = t; }
      const w = wave.clientWidth, tall = wave.clientHeight;
      if (!w || !tall) return void requestAnimationFrame(draw);
      if (w !== cw || tall !== ch) { cw = w; ch = tall; wave.width = w * d; wave.height = tall * d; }
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, tall);
      const middle = w / 2, room = Math.max(0, middle - 62);
      bars.length = Math.min(bars.length, Math.ceil(room / 6));
      for (let i = 0; i < bars.length; i++) {
        const x = 46 + (i + (t - last) / 55) * 6, size = 3 + bars[i] * 30;
        g.fillStyle = red;
        g.globalAlpha = Math.max(0, Math.min(1, (room - x) / 50));
        for (const side of [-1, 1]) { g.beginPath(); g.roundRect(middle + side * x - 1.5, (tall - size) / 2, 3, size, 1.5); g.fill(); }
      }
      requestAnimationFrame(draw);
    });
  }

  // Whatever he was reading makes room for what grows out of this row.
  const room = high => page.style.setProperty('--grown', `${Math.max(0, high)}px`);
  function paint() {
    told.textContent = trouble || LATE[late] || '';
    told.hidden = !told.textContent;
  }
  go('rest');

  return {
    mic, quit, mode: () => mode,
    compose(prefill = '') {
      go('typing');
      if (prefill && !field.value.trim()) {
        field.value = prefill;
        field.oninput();
      }
      field.focus();
      const end = field.value.length;
      field.setSelectionRange?.(end, end);
    },
    keep(to) { line = to; },
    // The red button breathes until what he said has arrived.
    sending(on) { mic.classList.toggle('sending', on); },
    late(how) { late = how; paint(); },
    // A short answer to a tap, and then it is quiet again.
    tell(text, ms = 3200) { clearTimeout(passing); passing = 0; trouble = text; paint(); if (text) passing = setTimeout(() => { passing = 0; if (trouble === text) { trouble = ''; paint(); } }, ms); },
    show({ home, voice, open: isOpen = false, placeholder = '' }) {
      canSpeak = Boolean(voice);
      const wasOpen = open;
      open = Boolean(isOpen);
      el.classList.toggle('keys', !voice);
      el.classList.toggle('open-reply', open);
      back.classList.toggle('none', home);
      field.placeholder = placeholder;
      field.setAttribute('aria-label', placeholder || `Type to ${called()}`);
      if (!open) {
        autoFocused = false;
        if (mode === 'typing' && !hasDraft() && document.activeElement !== field) go('rest');
      } else if (!wasOpen && !autoFocused && mode === 'rest' && !matchMedia('(pointer: coarse)').matches) {
        autoFocused = true;
        queueMicrotask(() => { if (open && mode === 'rest' && (!document.activeElement || document.activeElement === document.body)) field.focus({ preventScroll: true }); });
      }
      syncAction();
    },
  };
}
