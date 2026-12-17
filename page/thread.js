// The conversation: a thread's log drawn as turns. His words stand out; everything
// the agent says, and whatever was shown or asked, stays in plain view in order;
// tool steps are not drawn. Nothing is drawn that the log has not said.
import { renderMarkdown } from './markdown.js';
import { harnessName } from './marks.js';

export function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
const pad = n => String(n).padStart(2, '0');
export const clock = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min`;
}
export function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
export const size = n => n < 1e3 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(0)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(1)} GB`;
function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  return Promise.resolve(fallbackCopy(text));
}
function fallbackCopy(text) {
  const ta = Object.assign(document.createElement('textarea'), { value: text });
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(ta); ta.select();
  try { document.execCommand('copy'); } finally { ta.remove(); }
}
const md = (cls, text) => {
  const el = h('div', `md ${cls}`);
  el.innerHTML = renderMarkdown(text);
  for (const pre of el.querySelectorAll('pre')) {
    const code = pre.querySelector('code'), btn = h('button', 'icon copy copy-code');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Copy');
    btn.onclick = () => copyText(code?.textContent ?? '').then(() => {
      btn.classList.add('copied');
      btn.setAttribute('aria-label', 'Copied');
      clearTimeout(btn._t);
      btn._t = setTimeout(() => { btn.classList.remove('copied'); btn.setAttribute('aria-label', 'Copy'); }, 1500);
    });
    pre.append(btn);
  }
  return el;
};
const words = blocks => blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').replace(/\n*\[uploaded: [^\]]*\]/g, '').trim();
const file = (thread, seq) => `/file?thread=${thread}&seq=${seq}`;
export const upload = (thread, path) => `/file?thread=${thread}&upload=${encodeURIComponent(path.split('/').pop())}`;

// A turn runs from a prompt after the last turn ended through its own end.
export function turnsOf(events) {
  const turns = [];
  let turn = null;
  const waiting = [];
  for (const e of events) {
    if (!turn || (turn.ended && e.type === 'prompt')) turns.push(turn = { key: e.seq, events: [], visible: 0, ended: false });
    turn.events.push(e);
    if (!e.parent && (e.type === 'prompt' || e.type === 'message' || pinned(e))) turn.visible++;
    if (e.type === 'prompt') {
      if (!e.queued) waiting.length = 0;
      else waiting.push([turn, e.seq]);
    } else if (e.type === 'turn.ended') {
      turn.ended = true;
      if (waiting.length) waiting.shift();
    }
  }
  for (const [t, seq] of waiting) (t.queued ??= new Set()).add(seq);
  return turns;
}

// Never folded: what was shown or asked, a limit, an error, a notification. Housekeeping (a setting changed, "set
// {...}") is never drawn.
const pinned = e => ['shown', 'question.asked', 'permission.asked', 'notify', 'notice', 'compaction'].includes(e.type)
  && !(e.type === 'notice' && /^set \{/.test(e.text ?? ''))
  || (e.type === 'usage' && e.limit) || (e.type === 'turn.ended' && !['done', 'limit'].includes(e.reason));

// ctx: { thread, keep: Map, answered: Map, waiting: Set, respond, openPage, lightbox, settle }
export function drawTurn(turn, ctx) {
  const el = h('section', 'turn');
  const segments = [];
  for (const e of turn.events) {
    if (e.type === 'prompt' || !segments.length) segments.push({ prompt: e.type === 'prompt' ? e : null, events: [] });
    if (e.type !== 'prompt') segments.at(-1).events.push(e);
  }
  for (const s of segments) {
    if (s.prompt) {
      const pNode = keep(ctx, s.prompt.seq, () => drawPrompt(s.prompt, ctx));
      if (pNode.classList.contains('mine')) {
        const stillQueued = Boolean(ctx.busy && turn.queued?.has(s.prompt.seq));
        const note = pNode.querySelector('.note');
        if (stillQueued && !note) pNode.append(h('div', 'note', 'queued'));
        else if (!stillQueued && note) note.remove();
      }
      el.append(pNode);
    }
    // Only what is said to him: the agent's words, and what was shown or asked. Tool steps and a sub-agent's own
    // events (those with a parent) are never drawn; the working line says that work is going on.
    for (const e of s.events.filter(e => !e.parent)) {
      if (pinned(e)) el.append(drawPinned(e, ctx));
      else if (e.type === 'message') el.append(keep(ctx, e.seq, () => md('reply', e.text)));
    }
  }
  return el;
}

function drawPrompt(e, ctx) {
  const text = words(e.blocks);
  if (e.from === 'agent') return h('p', 'sys', `From an agent · ${text}`);
  if (e.from === 'limit') return h('p', 'sys', 'Continued by itself after the usage limit.');
  if (e.from === 'carry') return h('p', 'sys', 'Carried on.');
  if (e.from === 'welcome') return h('p', 'sys', 'Welcome to blank.');
  if (e.from === 'answer') return h('p', 'sys', text);
  return mine(text, (e.files ?? []).map(path => ({ name: path.split('/').pop().replace(/^[0-9a-f]{8}-/, ''), src: upload(ctx.thread, path), image: /\.(png|jpe?g|gif|webp|avif)$/i.test(path) })), ctx, null);
}

// His words, sent or still on their way (note: "sending", "waiting for the connection").
export function mine(text, files, ctx, note) {
  const el = h('div', 'mine');
  for (const f of files) {
    if (f.image) { const img = h('img', 'thumb'); img.src = f.src; img.alt = f.name; img.onclick = () => ctx.lightbox(f.src, f.name); el.append(img); }
    else el.append(h('span', 'chip', f.name));
  }
  if (text) {
    const w = h('div', 'words', text);
    el.append(w);
    // A long spoken note is clamped to about eight lines; Show all opens it.
    if (text.length > 480 || text.split('\n').length > 8) {
      w.classList.add('clamp');
      const more = h('button', 'more-words', 'Show all');
      more.onclick = () => { more.textContent = w.classList.toggle('clamp') ? 'Show all' : 'Show less'; };
      el.append(more);
    }
  }
  if (note) el.append(note instanceof Node ? note : h('div', 'note', note));
  return el;
}

function drawPinned(e, ctx) {
  if (e.seq === ctx.blocked?.seq) return blockerCard(ctx.blocked.kind, ctx.harness, ctx.carry, ctx.blocked.error);  if (e.type === 'shown') return keep(ctx, e.seq, () => shown(e, ctx));
  if (e.type === 'question.asked' || e.type === 'permission.asked') {
    const q = e.type === 'permission.asked' ? { question: e.title, options: e.options.map(label => ({ label })) } : e.questions[0] ?? { question: '', options: [] };
    const card = keep(ctx, e.seq, () => askCard({ ...q, id: e.id, thread: ctx.thread }, ctx.respond));
    card.update(ctx.answered.has(e.id) ? { answer: ctx.answered.get(e.id) } : { open: ctx.waiting.has(e.id) });
    return card;
  }
  if (e.type === 'notify') return h('p', 'sys', `Notification: ${e.title}${e.body ? ` · ${e.body}` : ''}`);
  if (e.type === 'usage') return h('p', 'sys warn', e.resets ? `Usage limit reached. Continues by itself at ${clock(e.resets)}.` : 'Usage limit reached. It will not continue by itself.');
  if (e.type === 'compaction') return h('p', 'sys', 'Earlier context was compacted.');
  if (e.type === 'notice') return h('p', `sys ${e.level}`, e.text);
  return h('p', `sys${e.reason === 'error' ? ' error' : ''}`, e.reason === 'interrupted' ? e.error ?? 'Stopped.' : `The turn ended with an error: ${e.error ?? e.reason}`);
}

// A drawn node kept by seq, so a film plays on while its turn is drawn again.
function keep(ctx, seq, make) {
  const key = `${ctx.thread}:${seq}`;
  if (!ctx.keep.has(key)) ctx.keep.set(key, make());
  return ctx.keep.get(key);
}

export function shown(e, ctx) {
  const fig = h('figure', `shown ${e.kind}`);
  const src = e.url ?? file(ctx.thread, e.seq), name = e.title || (e.path ?? e.url).split('/').pop();
  const media = { image: 'img', video: 'video', audio: 'audio' }[e.kind];
  if (media && !e.url) {
    const el = h(media);
    el.src = media === 'video' ? `${src}&stream=1` : src;
    if (media === 'img') { el.alt = name; el.loading = 'lazy'; el.decoding = 'async'; el.onclick = () => ctx.lightbox(src, name); el.onload = ctx.settle; }
    else {
      el.controls = true; el.preload = 'none'; el.playsInline = true; el.onloadedmetadata = ctx.settle;
      if (media === 'video') el.poster = `/thumb?thread=${ctx.thread}&seq=${e.seq}`;
    }
    fig.append(el);
  }
  const bar = h('figcaption');
  const label = h('span', 'name', name);
  bar.append(label);
  if (e.kind === 'page') {
    const open = h('button', 'open', 'Open');
    open.onclick = () => ctx.openPage(e);
    bar.append(open);
  }
  if (e.kind === 'file' && !e.url) fetch(src, { method: 'HEAD' }).then(r => { label.textContent = r.ok ? `${name} · ${size(Number(r.headers.get('content-length')))}` : `${name} · no longer there`; });
  if (!e.url) {
    const down = h('a', 'icon download');
    down.href = src; down.download = name; down.title = `Download ${name}`;
    down.setAttribute('aria-label', `Download ${name}`);
    bar.append(down);
  }
  fig.append(bar);
  return fig;
}

// A question with its options to tap and a line for any other answer.
// update({answer} | {open}) says where it stands; respond(thread, id, answer, card).
export function askCard(q, respond) {
  const card = h('div', 'ask');
  card.append(h('p', 'q', q.question));
  const options = h('div', 'options');
  for (const o of q.options ?? []) {
    const b = h('button', 'option');
    b.append(h('span', null, o.label));
    if (o.description && o.description !== o.label) b.append(h('small', null, o.description));
    b.onclick = () => respond(q.thread, q.id, o.label, card);
    options.append(b);
  }
  const line = h('form', 'answer-line');
  const input = h('input');
  input.placeholder = 'Another answer';
  input.enterKeyHint = 'send';
  const go = h('button', 'icon send go');
  go.setAttribute('aria-label', 'Send the answer');
  const mic = h('button', 'icon mic-icon');
  mic.type = 'button';
  mic.setAttribute('aria-label', 'Speak an answer');
  mic.onclick = () => respond(q.thread, q.id, null, card, 'voice');
  line.append(input, mic, go);
  line.onsubmit = ev => { ev.preventDefault(); if (input.value.trim()) respond(q.thread, q.id, input.value.trim(), card); };
  const state = h('p', 'state');
  card.append(options, line, state);
  card.update = ({ answer, open, sending, error }) => {
    const done = answer !== undefined;
    for (const b of options.children) b.classList.toggle('chosen', done && b.firstChild.textContent === answer);
    card.classList.toggle('done', done || open === false);
    line.hidden = done || open === false;
    for (const el of [...options.children, input, go, mic]) el.disabled = done || open === false || Boolean(sending);
    state.textContent = error ?? (sending ? 'Sending…' : done ? (answer == null ? 'Cancelled.' : `Answered: ${typeof answer === 'string' ? answer : JSON.stringify(answer)}`) : open === false ? 'No longer waiting: the harness that asked has stopped.' : '');
    state.hidden = !state.textContent;
  };
  return card;
}

// What stops a thread until he acts, and what to do: a card in place, with Carry on.
export function blockerCard(kind, harness, carry, error) {
  const name = harnessName(harness), card = h('div', 'ask blocker');
  card.append(h('p', 'q', {
    failed: `The last turn failed${error ? `: ${error}` : ''}. Carry on tries again.`,
    signin: `${name} is signed out on this computer. Sign in from Settings, Harnesses, then carry on.`,
    limit: `The usage limit is reached and ${name} does not say when it lifts. Carry on once it has.`,
    interrupted: 'This thread stopped mid-turn: the computer restarted or its process ended. Carry on picks it up where it was.',
  }[kind]));
  const go = h('button', 'option', 'Carry on');
  go.onclick = () => { go.disabled = true; carry(); };
  card.append(go);
  return card;
}
