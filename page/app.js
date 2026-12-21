// blank's page: one owner of the connection; the dashboard (Waiting on
// you, Working, Threads) and the thread entered from it, in the main panel; the
// working line, the composer and its mic; the floating panel; settings. The log is the truth: what he sends shows as "sending" until
// it comes back from the log, and what is not known is not drawn.
import { h, ago, clock, span, turnsOf, drawTurn, mine, askCard, shown, blockerCard } from './thread.js';
import { renderMarkdown } from './markdown.js';
import { mark, harnessName } from './marks.js';
import { canRecord, startRecording, stopRecording, recording, readying } from './voice.js';
import { makeBrowser } from './browse.js';

const $ = id => document.getElementById(id);
const store = {
  get: (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
};
const rid = () => Math.random().toString(36).slice(2, 10);
const wide = () => innerWidth >= 900;

// The secret arrives once in the link's fragment, then lives on this device.
if (location.hash.length > 1) { localStorage.secret = location.hash.slice(1); history.replaceState(null, '', location.pathname); }
const secret = localStorage.secret ?? '';
document.cookie = `blank=${secret}; SameSite=Strict; path=/`; // <img> and <video> send no header
const auth = { authorization: `Bearer ${secret}` };

const state = { threads: [], limits: {}, voice: null, online: false, view: null, stuck: true, gaps: 0, page: null, stateMode: false, autoOpenedOne: false };
// The harnesses there are to choose from. Pi belongs to State alone: with State off it is in no picker, list or switch
// (threads it already holds stay as they are).
let installed;
Object.defineProperty(state, 'harnesses', { get: () => state.stateMode ? installed : installed?.filter(id => id !== 'pi'), set: v => { installed = v; } });
const keep = new Map(), nodes = new Map(), waitingCards = new Map(), answering = new Map();
const seen = store.get('seen', {});
let seenReady = localStorage.getItem('seen') !== null;
// What he sent that the log has not yet said; kept across reloads. Its bytes not yet on the PC (a recording, a file)
// wait in this device's IndexedDB until the log confirms the message, so closing the app, a reload or a crash
// mid-upload loses nothing; the next start sends them again.
const kept = (() => {
  let db;
  const open = () => db ??= new Promise((ok, no) => { const r = indexedDB.open('blank-kept', 1); r.onupgradeneeded = () => r.result.createObjectStore('blobs'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const tx = async (mode, fn) => { const d = await open(); return new Promise((ok, no) => { const t = d.transaction('blobs', mode), r = fn(t.objectStore('blobs')); t.oncomplete = () => ok(r?.result); t.onerror = () => no(t.error); }); };
  return { put: (k, b) => tx('readwrite', s => s.put(b, k)), get: k => tx('readonly', s => s.get(k)), keys: () => tx('readonly', s => s.getAllKeys()), del: k => tx('readwrite', s => s.delete(k)) };
})();
const keyOf = (o, name) => `${o.ref}|${name}`;
const needsBytes = o => (o.voice && !o.voice.path && !o.heard) || o.files.some(f => !f.path);
const revive = o => ({ ...o, state: o.state === 'sending' ? 'unconfirmed' : o.state === 'hearing' ? 'waiting' : o.state });
const stored = store.get('outbox', []);
let outbox = stored.filter(o => !needsBytes(o)).map(revive), restored = false;
const save = () => {
  store.set('outbox', outbox.map(({ busy, ...o }) => ({ ...o, files: o.files.map(({ blob, url, ...f }) => f), voice: o.voice && { name: o.voice.name, path: o.voice.path } })));
  // Bytes whose message has left the outbox (confirmed, cancelled, discarded) are let go.
  if (restored) kept.keys().then(ks => { const live = new Set(outbox.map(o => o.ref)); for (const k of ks) if (!live.has(String(k).split('|')[0])) kept.del(k); }).catch(() => {});
};
const keepBytes = item => {
  if (item.voice?.blob) kept.put(keyOf(item, item.voice.name), item.voice.blob).catch(() => {});
  for (const f of item.files) if (f.blob) kept.put(keyOf(item, f.name), f.blob).catch(() => {});
};
// What was still on its way when the app last closed: its bytes back from IndexedDB, then sent again.
(async () => {
  await null; // after the rest of this file has run
  for (const o of stored.filter(needsBytes)) {
    try {
      if (o.voice && !o.voice.path && !o.heard && !(o.voice.blob = await kept.get(keyOf(o, o.voice.name)))) continue;
      for (const f of o.files) if (!f.path) { f.blob = await kept.get(keyOf(o, f.name)); if (!f.blob) throw new Error('gone'); f.url = URL.createObjectURL(f.blob); }
      outbox.push(revive(o));
    } catch {}
  }
  restored = true; save(); drawPending(); flush();
})();

// ---- the connection: one owner, probed before it is replaced ----
let ws = null, heard = 0, retry = 0, retryTimer = null, offlineTimer = null;
function connect() {
  clearTimeout(retryTimer);
  const sock = ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
  sock.onopen = () => sock.send(JSON.stringify({ op: 'hello', secret, deltas: true, stream: streamOn(), shell: globalThis.blankShell?.kind === 'electron' ? 'desk' : globalThis.blankShell?.viewEval ? 'phone' : false, local: ['127.0.0.1', 'localhost'].includes(location.hostname), focused: document.hasFocus() })); // a shell that can carry the agent's browser, and which kind
  sock.onmessage = m => { if (ws === sock) { heard = Date.now(); receive(JSON.parse(m.data)); } };
  sock.onclose = ev => {
    if (ws !== sock) return;
    ws = null;
    setOnline(false, ev.code === 4001);
    if (ev.code !== 4001) retryTimer = setTimeout(connect, Math.min(4000, 400 * 2 ** retry++));
  };
}
const send = msg => { if (!state.online) return false; try { ws.send(JSON.stringify(msg)); return true; } catch { return false; } };
function probe() {
  if (!ws || ws.readyState > 1) return connect();
  if (!state.online) return;
  const asked = Date.now();
  send({ op: 'threads' });
  setTimeout(() => { if (heard < asked && ws) { const old = ws; ws = null; old.close(); setOnline(false); connect(); } }, 2500);
}
const syncViewing = () => send({ op: 'viewing', thread: (!document.hidden && document.hasFocus()) ? (state.view?.id ?? null) : null });
addEventListener('online', probe);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { probe(); markSeen(); } syncViewing(); });
addEventListener('focus', syncViewing);
addEventListener('blur', syncViewing);
setInterval(() => { if (!document.hidden) probe(); }, 25_000);

function setOnline(on, unpaired) {
  state.online = on;
  clearTimeout(offlineTimer);
  const say = text => { $('offline').textContent = text; $('offline').hidden = false; };
  if (on) $('offline').hidden = true;
  else if (unpaired) say('This device is not paired. Open the pairing link from settings on a paired device.');
  else offlineTimer = setTimeout(() => say('Offline. It reconnects by itself; what you send waits here.'), 2000);
  if (state.view) state.view.subscribed = false;
  drawWorking();
  drawPending();
}

// Their system's name and icon, from the data folder (or an agent); "blank" until chosen.
// Shown only outside the page (the tab, the installed web app, the home screen): no logo or wordmark inside.
function ownIdentity(id) {
  state.identity = id;
  document.title = id.name;
  const src = `/icon?v=${id.icon}`;
  for (const rel of ['icon', 'apple-touch-icon']) document.querySelector(`link[rel="${rel}"]`)?.setAttribute('href', src);
}
function receive(msg) {
  if (msg.op === 'hello') {
    // A different version on reconnect: reload once nothing he is writing or saying would be lost.
    if (state.version && msg.version !== state.version) state.stale = true;
    syncViewing();
    state.version ??= msg.version;
    if (msg.identity) ownIdentity(msg.identity);
    if (msg.corners) { state.corners = msg.corners; corners(); }
    if (typeof msg.stateMode === 'boolean') applyStateMode(msg.stateMode);
    retry = 0; state.voice = msg.voice; state.harnesses = msg.harnesses; setOnline(true); syncDockSlots(); send({ op: 'threads' }); resume(); flush();
    if (!state.welcomed) { state.welcomed = true; welcome(); } }
  else if (msg.op === 'stateMode') { applyStateMode(Boolean(msg.enabled), { live: true }); send({ op: 'threads' }); }
  else if (msg.op === 'threads') {
    if (msg.limits) for (const [h, l] of Object.entries(msg.limits)) if (l && !(state.limits[h]?.t >= l.t)) state.limits[h] = l;
    gotThreads(msg.threads, true);
  }
  else if (msg.op === 'thread') gotThread(msg.thread);
  else if (msg.op === 'identity') ownIdentity(msg.identity);
  else if (msg.op === 'created') { creating.get(msg.ref)?.(msg.thread); creating.delete(msg.ref); }
  else if (msg.op === 'switched') flash(`Switched to ${harnessName(msg.harness)}. Send a message to continue.`);
  else if (msg.op === 'read') gotRead(msg);
  else if (msg.op === 'event') gotEvent(msg.thread, msg.event);
  else if (msg.op === 'delta') gotDelta(msg.thread, msg.text);
  else if (msg.op === 'closed' && state.view?.id === msg.thread) state.view.subscribed = false;
  else if (msg.op === 'browse') browse(msg);
  else if (msg.op === 'error') flash(msg.message);
}

// ---- the dashboard: Waiting on you, Working, Threads ----
function gotThread(updated) {
  const idx = state.threads.findIndex(t => t.id === updated.id);
  if (idx >= 0) state.threads[idx] = updated; else state.threads.unshift(updated);
  gotThreads(state.threads);
}
function gotThreads(threads, full = false) {
  state.threads = threads;
  if (full && !seenReady) {
    // A fresh device starts clean: threads quiet for over a day stay off the dashboard instead of lighting up as unread.
    seenReady = true;
    const cutoff = Date.now() - 864e5;
    for (const t of threads) if ((t.last?.t ?? t.created ?? 0) <= cutoff) seen[t.id] = newestSeq(t);
    store.set('seen', seen);
  }
  markSeen();
  if (home()) drawDash();
  drawWorking(); drawBar(); drawUsage();
  if (state.stateMode && !state.autoOpenedOne && home() && !history.state?.thread && !history.state?.panel && threads.some(t => t.id === 'one')) {
    state.autoOpenedOne = true;
    openThread('one');
  }
  const v = state.view;
  if (v?.ready) {
    const t = thread(v.id);
    if (!v.subscribed && (t?.busy || newestSeq(t) > v.last)) subscribe();
    const metaSig = JSON.stringify([t?.busy, t?.blocked, t?.interrupted, t?.asked]);
    if (v.metaSig !== metaSig) { v.metaSig = metaSig; render({}); }
  }
}
const thread = id => state.threads.find(t => t.id === id);
const newestSeq = t => Math.max(t?.last?.seq ?? 0, ...(t?.shown ?? []).map(s => s.seq));
function markSeen() {
  const t = state.view && thread(state.view.id), top = newestSeq(t);
  if (top && !document.hidden && seen[t.id] !== top) { seen[t.id] = top; store.set('seen', seen); if (home()) drawDash(); }
}
const doingLine = (d, el) => {
  // The turn has ended but work runs on: name it, the first running agent or job.
  const running = [...(d?.agents ?? []), ...(d?.jobs ?? [])];
  const what = d?.text ?? (running.length ? `${running[0].title || 'background work'}${running.length > 1 ? ` +${running.length - 1} more` : ''}` : 'working');
  el.append(h('span', 'pulse'), h('span', 'what', what));
  if (d?.since) { const t = h('span', 'since'); t.dataset.since = d.since; t.textContent = span(Date.now() - d.since); el.append(t); }
  const n = [d?.agents.length && `${d.agents.length} agent${d.agents.length > 1 ? 's' : ''}`, d?.jobs.length && `${d.jobs.length} job${d.jobs.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  if (n) el.append(h('span', 'tally', n));
  if (d?.at) { const q = h('span', 'quiet', quiet(d.at)); q.dataset.at = d.at; el.append(q); }
  return el;
};
// Compact thumbnail strip for unread shown visuals (dashboard rows and Waiting on you cards); tapping opens it directly.
function previewStrip(threadId, items) {
  if (!items?.length) return null;
  const shown = items.slice(-4), extra = items.length - shown.length, strip = h('div', 'previews');
  for (const s of shown) {
    const b = h('button', s.kind === 'video' ? 'preview video' : 'preview');
    b.type = 'button';
    b.setAttribute('aria-label', s.title || (s.kind === 'video' ? 'Open video' : 'Open image'));
    const img = h('img');
    img.src = `/thumb?thread=${threadId}&seq=${s.seq}`;
    img.alt = s.title || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onerror = () => img.remove();
    b.append(img);
    b.onclick = e => { e.stopPropagation(); openItem({ thread: threadId, seq: s.seq, kind: s.kind, title: s.title }); };
    strip.append(b);
  }
  if (extra > 0) strip.append(h('span', 'preview-more', `+${extra}`));
  return strip;
}
// One way a row looks: the harness's mark, the title on one line, one quiet line under it, what it needs at its end.
function row(t, line, end, extra) {
  const el = h('div', 'row'), main = h('span', 'row-main'), top = h('span', 'row-top');
  el.tabIndex = 0; el.setAttribute('role', 'link');
  top.append(h('span', 'row-title', t.title || 'New thread'));
  if (!t.busy) top.append(h('span', 'row-time', ago(t.last?.t ?? t.created)));
  main.append(top, line, ...(extra ? [extra] : []));
  el.append(mark(t.harness), main, end ?? '');
  el.onclick = () => morph(() => openThread(t.id));
  el.onkeydown = e => { if (e.key === 'Enter') morph(() => openThread(t.id)); };
  return el;
}
// An idle row swiped (or dragged on desktop) left or right glides out, collapses its space, and is put away;
// a quick flick counts too, and anything short springs back.
const archiving = new Set();
function swipeAway(el, t, free) {
  let x0 = null, y0 = 0, t0 = 0, lastX = 0, lastT = 0, vx = 0, dx = 0, dir = 0, sideways = false;
  const reset = () => {
    x0 = null;
    el.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease-out';
    el.style.transform = ''; el.style.opacity = '';
  };
  const start = (x, y) => {
    if (archiving.has(t.id)) return;
    x0 = lastX = x; y0 = y; t0 = lastT = performance.now(); vx = 0; dx = 0; dir = 0; sideways = false;
    el.style.transition = 'none';
  };
  const move = (x, y, e) => {
    if (x0 == null) return;
    const mx = x - x0, my = y - y0;
    if (!sideways) {
      if ((Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) || (free && !free())) { x0 = null; return; } // vertical scroll, or the drum has the finger
      if (Math.abs(mx) > 10) { sideways = true; dir = mx > 0 ? 1 : -1; }
      else return;
    }
    e.preventDefault();
    const now = performance.now(), dt = now - lastT;
    if (dt > 0) vx = 0.6 * vx + 0.4 * ((x - lastX) / dt);
    lastX = x; lastT = now;
    dx = mx - dir * 10;
    const w = el.offsetWidth || 320;
    el.style.transform = `translate3d(${dx}px, 0, 0)`;
    el.style.opacity = String(Math.max(0.15, 1 - Math.abs(dx) / (w * 0.9)));
  };
  const end = () => {
    if (x0 == null) return; x0 = null;
    const w = el.offsetWidth || 320, sign = dx >= 0 ? 1 : -1;
    const flung = Math.abs(vx) > 0.38 && Math.sign(vx) === sign && Math.abs(dx) > 28;
    if (sideways && (Math.abs(dx) > w * 0.32 || flung)) {
      archiving.add(t.id);
      haptic('open');
      const h0 = el.offsetHeight;
      el.style.height = `${h0}px`; el.style.minHeight = '0'; el.style.overflow = 'hidden'; el.style.pointerEvents = 'none';
      el.style.transition = 'transform 0.18s cubic-bezier(0.2, 0, 0, 1), opacity 0.16s ease-out';
      el.style.transform = `translate3d(${sign * (w + 24)}px, 0, 0)`; el.style.opacity = '0';
      if (!send({ op: 'set', thread: t.id, archived: true })) {
        archiving.delete(t.id);
        el.style.height = ''; el.style.minHeight = ''; el.style.overflow = ''; el.style.pointerEvents = '';
        flash('Offline: put it away once it is back.');
        reset();
        return;
      }
      setTimeout(() => {
        el.style.transition = 'height 0.16s cubic-bezier(0.2, 0, 0, 1), padding 0.16s cubic-bezier(0.2, 0, 0, 1), margin 0.16s cubic-bezier(0.2, 0, 0, 1)';
        el.style.height = '0px'; el.style.paddingTop = '0px'; el.style.paddingBottom = '0px'; el.style.marginTop = '0px'; el.style.marginBottom = '0px';
      }, 110);
      setTimeout(() => { archiving.delete(t.id); drawDash(); }, 280);
    } else reset();
  };
  el.addEventListener('touchstart', e => start(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
  el.addEventListener('touchmove', e => move(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', reset);
  el.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    start(e.clientX, e.clientY);
    const mm = e => move(e.clientX, e.clientY, e);
    const mu = () => { removeEventListener('mousemove', mm); removeEventListener('mouseup', mu); end(); };
    addEventListener('mousemove', mm); addEventListener('mouseup', mu);
  });
  // A swipe is not a tap.
  el.addEventListener('click', e => { if (sideways) { e.stopImmediatePropagation(); e.preventDefault(); sideways = false; } }, true);
}
let lastShelfSig = '';
function drawDash() {
  // Child threads are owned by the parent thread that spawned them: never clutter the dashboard with them.
  // They remain accessible via the parent's ⋯ → Related sheet (or Waiting on you if one explicitly asks).
  const active = t => !t.archived && !archiving.has(t.id) && (t.busy || t.asked.length || t.blocked || t.interrupted || interruptedKids(t.id).length > 0
    || newestSeq(t) > (seen[t.id] ?? 0) || Date.now() - Math.max(t.last?.t ?? t.created, t.restored ?? 0) < 864e5);
  const top = state.threads.filter(t => !t.parent && active(t));
  const busyKidsOf = parentId => state.online ? state.threads.filter(c => c.parent === parentId && !c.archived && c.busy).length : 0;
  const busy = top.filter(t => state.online && (t.busy || busyKidsOf(t.id) > 0));
  const shelf = top.filter(t => !busy.includes(t)).sort((a, b) => (b.last?.t ?? b.created) - (a.last?.t ?? a.created));

  $('busy').hidden = !busy.length;
  $('busy-rows').replaceChildren(...busy.map(t => {
    const kids = busyKidsOf(t.id);
    if (!t.busy && kids) {
      const line = h('span', 'row-line');
      line.append(h('span', 'pulse'), h('span', 'what', `${kids} helper${kids === 1 ? '' : 's'} working`));
      return row(t, line);
    }
    const stop = h('button', 'icon stop');
    stop.setAttribute('aria-label', 'Stop');
    stop.onclick = e => { e.stopPropagation(); send({ op: 'interrupt', thread: t.id }) || flash('Offline: stop once it is back.'); };
    return row(t, doingLine(t.doing, h('span', 'row-line')), stop);
  }));
  const quietRow = t => {
    const line = h('span', 'row-line'), cutKids = !t.busy && interruptedKids(t.id).length > 0;
    if (t.blocked || t.interrupted || cutKids) line.append(h('span', 'needs', ({ signin: 'signed out', limit: 'usage limit', failed: 'failed' })[t.blocked?.kind] ?? 'interrupted'));
    else line.append(h('span', 'what', t.last?.text.replace(/\s+/g, ' ') ?? ''));
    const needs = t.asked.filter(q => !q.offer).length + (t.blocked || ((t.interrupted || cutKids) && !t.busy) ? 1 : 0);
    const unread = newestSeq(t) > (seen[t.id] ?? 0);
    const visuals = (t.shown ?? []).filter(s => s.seq > (seen[t.id] ?? 0));
    const el = row(t, line, needs ? h('span', 'asked', String(needs)) : unread ? h('span', 'dot') : null, previewStrip(t.id, visuals));
    if (!t.archived && !t.busy) swipeAway(el, t);
    return el;
  };
  if (!archiving.size) {
    const keyOf = t => [t.id, t.title, t.harness, t.last?.seq, t.last?.t, t.last?.text, t.blocked?.kind, t.interrupted, interruptedKids(t.id).length, t.asked.length, seen[t.id], t.shown?.length];
    const shelfSig = JSON.stringify(shelf.map(keyOf));
    if (shelfSig !== lastShelfSig) {
      lastShelfSig = shelfSig;
      $('threads').replaceChildren(...shelf.map(quietRow));
    }
  } else lastShelfSig = '';
  const waiting = drawWaiting();
  const realCount = state.threads.filter(t => !t.parent && !t.archived && t.last).length;
  const fb = $('feedback');
  if (fb) fb.hidden = state.feedbackDismissed !== false || realCount < 10;
  const empty = !busy.length && !shelf.length;
  $('invite').hidden = !empty;
  drumThreads = { busy, shelf, waiting };
  drawDrum('threads');
}

function interruptedKids(parentId) {
  return state.threads.filter(c => c.parent === parentId && !c.archived && c.interrupted && !c.busy);
}

function drawWaiting() {
  // His open questions, and top-level threads stopped until he acts (blocked, interrupted, or carrying interrupted children).
  // Child threads never flood the Threads panel with their own interrupt cards; carrying on the parent resumes them.
  const asked = state.threads.filter(t => !t.archived).flatMap(t => {
    const stop = !t.parent && (t.blocked || (!t.busy && (t.interrupted || interruptedKids(t.id).length > 0)));
    return [
      ...(stop ? [{ id: `stop:${t.id}:${t.blocked?.seq ?? 'cut'}`, stop: t.blocked?.kind ?? 'interrupted', seq: t.blocked?.seq, error: t.blocked?.error }] : []),
      ...t.asked,
    ].map(q => ({ ...q, thread: t.id, title: t.title, harness: t.harness, shown: t.shown ?? [] }));
  });
  // What an agent offered to improve waits apart, under Offered; it does not count as waiting on him.
  const offers = asked.filter(q => q.offer), waiting = asked.filter(q => !q.offer);
  $('waiting').hidden = !waiting.length;
  $('offered').hidden = !offers.length;
  // The count of what waits on him rides on a thread's back button (top on desk, bottom-left in input bar on phone).
  for (const b of ['waiting-count', 'comp-badge']) if ($(b)) $(b).textContent = waiting.length;
  for (const b of ['comp-badge']) if ($(b)) $(b).hidden = !waiting.length;
  for (const id of waitingCards.keys()) if (!asked.some(q => q.id === id)) waitingCards.delete(id);
  const cardOf = q => {
    if (!waitingCards.has(q.id)) {
      const card = q.stop ? blockerCard(q.stop, q.harness, () => carry(q.thread), q.error) : askCard(q, respond), from = h('button', 'from');
      card.update ??= () => {};
      from.append(mark(q.harness), h('span', null, q.title || 'New thread'));
      from.onclick = () => morph(() => openThread(q.thread, q.seq));
      // Discarded without an answer (his word, 6 Dec).
      const discard = h('button', 'icon close discard');
      discard.setAttribute('aria-label', 'Discard');
      discard.onclick = () => {
        if (q.stop) for (const c of interruptedKids(q.thread)) send({ op: 'dismiss', thread: c.id, id: 'stop' });
        if (send({ op: 'dismiss', thread: q.thread, id: q.stop ? 'stop' : q.id })) card.remove();
      };
      card.prepend(from, discard);
      waitingCards.set(q.id, card);
    }
    const card = waitingCards.get(q.id);
    const label = card.querySelector('.from > span:last-child');
    if (label) label.textContent = q.title || 'New thread';
    if (!q.stop) {
      const key = (q.shown ?? []).map(s => s.seq).join(',');
      if (card.dataset.shownKey !== key) {
        card.dataset.shownKey = key;
        card.querySelector('.previews')?.remove();
        const strip = previewStrip(q.thread, q.shown);
        if (strip) { const qEl = card.querySelector('.q'); qEl ? qEl.after(strip) : card.append(strip); }
      }
    }
    if (!answering.has(q.id)) card.update({ open: true });
    return card;
  };
  $('waiting-cards').replaceChildren(...waiting.map(cardOf));
  $('offered-cards').replaceChildren(...offers.map(cardOf));
  return waiting;
}

// An answer from a card, in the thread or on the dashboard; null with 'voice' records one.
function respond(threadId, id, answer, card, how) {
  if (how === 'voice') return listen(async file => {
    card.update({ sending: true });
    try { respond(threadId, id, await hear(file), card); } catch (e) { card.update({ open: true, error: e.message }); }
  }, card.querySelector('.mic-icon'));
  if (!send({ op: 'respond', thread: threadId, id, answer })) return card.update({ open: true, error: 'Offline: answer again once it is back.' });
  answering.set(id, card);
  card.update({ sending: true });
  setTimeout(() => { if (answering.get(id) === card && thread(threadId)?.asked.some(q => q.id === id)) { answering.delete(id); card.update({ open: true, error: 'Not confirmed: answer again.' }); } }, 15_000);
}

// Carry on: the prompt "continue", sent as anything he sends is. On a parent thread, also automatically resumes
// any interrupted child threads so the person never has to chase child interrupts one by one.
function carry(threadId) {
  const kids = interruptedKids(threadId), t = thread(threadId);
  for (const c of kids) queue({ ref: rid(), thread: c.id, harness: null, text: 'continue', from: 'carry', files: [], state: 'waiting', at: Date.now() });
  if (!kids.length || t?.blocked || (t?.interrupted && !t?.busy)) {
    queue({ ref: rid(), thread: threadId, harness: null, text: 'continue', from: 'carry', files: [], state: 'waiting', at: Date.now() });
  }
}

// ---- entering and leaving a thread: a history entry each, so back returns to the dashboard ----
const home = () => $('app').classList.contains('home');
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// One surface becomes the next: the card in the middle grows into the page it opens, and that folds back onto the card.
// (Threads are the exception: they open and close at once.)
// Pure GPU FLIP (transform + opacity only): zero View Transition snapshot stall, zero per-frame shadow repaints.
let morphCancel = null;
// The browser opened from the drum is a window like the rest (beside a thread it stays the panel it was).
const browserWin = () => home() && !$('panel').hidden && $('panel').classList.contains('is-browser') && !web.mini && !web.bg;
const heroEl = () => !home() ? $('thread-win') : browserWin() ? $('panel-body') : state.page ? $('page-body') : drum.cards[drum.at]?.el;
const shutBrowser = () => history.state?.panel && !web.bg ? history.back() : morph(() => closePanel());
function morph(change) {
  morphCancel?.();
  if (reduced() || document.hidden) return change();
  const from = heroEl(), r0 = from?.getBoundingClientRect(), round0 = from && getComputedStyle(from).borderTopLeftRadius;
  change();
  const to = heroEl(), r1 = to?.getBoundingClientRect();
  if (!to || !r0 || !r1 || !r0.width || !r0.height || !r1.width || !r1.height) return;
  const anims = [], EASE = 'cubic-bezier(0.22, 1, 0.36, 1)', DUR = 260;
  const dx = (r0.left + r0.width / 2) - (r1.left + r1.width / 2);
  const dy = (r0.top + r0.height / 2) - (r1.top + r1.height / 2);
  const sx = r0.width / r1.width, sy = r0.height / r1.height;
  // A thread has no box to grow into. Opening one, the card it came from expands into nothing: a plate at the card's
  // own place grows past the screen's edges as it fades, leaving the bare ground, and the thread comes in over that.
  // Folding back, the thread is simply gone and the card and its neighbours settle in.
  const flat = from?.id === 'thread-win' || to.id === 'thread-win', wipes = flat && to.id === 'thread-win' && from !== to;
  let wipe = null;
  if (wipes) {
    wipe = h('div', 'morph-wipe');
    Object.assign(wipe.style, { left: `${r0.left}px`, top: `${r0.top}px`, width: `${r0.width}px`, height: `${r0.height}px`, borderRadius: round0 });
    $('main').append(wipe);
    const k = Math.max(innerWidth / r0.width, innerHeight / r0.height) * 1.12;
    anims.push(wipe.animate(
      [{ transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 }, { transform: `translate3d(${(innerWidth / 2 - r0.left - r0.width / 2).toFixed(1)}px, ${(innerHeight / 2 - r0.top - r0.height / 2).toFixed(1)}px, 0) scale(${k.toFixed(3)})`, opacity: 0 }],
      { duration: DUR, easing: EASE, fill: 'both' }
    ));
    anims.push($('foot').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 190, delay: 70, easing: 'ease-out', fill: 'both' }));
  }
  const moved = !flat && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01);
  let plate = null;
  if (moved) {
    plate = h('div', 'morph-plate');
    to.classList.add('morph-host');
    to.prepend(plate);
    anims.push(plate.animate(
      [{ transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` }, { transform: 'translate3d(0, 0, 0) scale(1, 1)' }],
      { duration: DUR, easing: EASE, fill: 'both' }
    ));
  }
  const kids = [...to.children].filter(el => el !== plate && !el.classList.contains('dc-lift'));
  for (const el of kids) {
    anims.push(el.animate(
      [{ opacity: 0, transform: `translate3d(0, ${wipes || (moved && sy < 1) ? 8 : 4}px, 0)` }, { opacity: 1, transform: 'translate3d(0, 0, 0)' }],
      { duration: moved || wipes ? 190 : 160, delay: wipes ? 70 : moved ? 40 : 0, easing: 'ease-out', fill: 'both' }
    ));
  }
  if (!state.page && from !== to) {
    for (const c of drum.cards) {
      if (c.el === to || c.away) continue;
      const op = Number(c.el.style.opacity || 0);
      if (op > 0.01) anims.push(c.el.animate([{ opacity: 0 }, { opacity: op }], { duration: 190, delay: 40, easing: 'ease-out', fill: 'both' }));
    }
  }
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    if (morphCancel === finish) morphCancel = null;
    for (const a of anims) a.cancel();
    plate?.remove(); wipe?.remove();
    to.classList.remove('morph-host');
  };
  morphCancel = finish;
  Promise.allSettled(anims.map(a => a.finished)).then(finish);
}
function enter(entry, pop) {
  hidePage();
  $('text')?.blur();
  if (!pop) history.state?.fresh ? history.replaceState(entry, '') : history.pushState(entry, '');
  saveDraft();
  $('app').classList.add('entering');
  $('app').classList.remove('home');
  requestAnimationFrame(() => requestAnimationFrame(() => $('app').classList.remove('entering')));
  nodes.clear(); keep.clear();
  clearLive();
  $('turns').replaceChildren(); $('cut').replaceChildren();
  state.stuck = true; lastTop = 0; barDir = 0; barAnchor = 0; barAway(false);
}
addEventListener('message', e => { if (e.origin === location.origin && e.data?.blank === 'thread') openThread(e.data.id); });
function openThread(id, seq, pop) {
  if (state.view?.id === id && !home()) return seq && reveal(seq);
  enter({ thread: id }, pop);
  state.view = { id, events: [], first: 1, last: 0, done: false, ready: false, subscribed: false, reveal: seq };
  syncViewing();
  send({ op: 'read', thread: id });
  loadDraft(); drawBar(); drawWorking(); drawPending(); markSeen();
}
// A new thread: its composer, ready; it is made when the first words are sent (in the folder New thread always used).
function openFresh(harness) {
  store.set('harness', harness);
  enter({ fresh: true });
  state.view = { fresh: harness };
  syncViewing();
  $('older').hidden = true;
  loadDraft(); drawBar(); drawWorking(); drawPending();
  // Only where there is no on-screen keyboard: on the phone only his tap opens it.
  if (matchMedia('(pointer: fine)').matches) { openField(true); $('text').focus(); }
}
function goHome(pop) {
  if (!pop && (history.state?.thread || history.state?.fresh)) return history.back();
  $('text')?.blur();
  openField(false, false);
  saveDraft();
  clearLive();
  state.view = null;
  syncViewing();
  $('app').classList.add('home');
  drawBar(); drawWorking(); drawDash();
  comeHome();
}
addEventListener('popstate', e => {
  const s = e.state ?? {};
  if (web.mini?.pop) { web.mini.pop = false; return; }
  const shut = !s.panel && !wide() && !$('panel').hidden && !web.mini && !web.bg;
  const go = () => {
    if (shut) closePanel(true);
    if (s.thread) return openThread(s.thread, null, true);
    if (!s.fresh || !state.view?.fresh) goHome(true);
    if (s.page && !s.fresh) openPage(s.page, true, s.sub); else hidePage();
    chooseThread(Boolean(s.choose) && home() && !state.page, true);
  };
  // Choosing a harness happens inside the card, so there is nothing to carry anywhere.
  if (!shut && home() && !state.page && !s.thread && !s.page && !s.fresh) return go();
  morph(go);
});
if ($('comp-back')) $('comp-back').onclick = () => goHome();
// The plus: straight into a new thread if there is one harness, else a sheet to pick which (the Threads card picks inside itself).
const harnessChoices = () => { const last = store.get('harness', 'claude'); return [...(state.harnesses?.length ? state.harnesses : ['claude', 'codex'])].sort((a, b) => (b === last) - (a === last)); };
function newThread() {
  if (Array.isArray(state.harnesses) && !state.harnesses.length) return welcome(true);
  const list = harnessChoices();
  if (list.length === 1) return openFresh(list[0]);
  const box = h('div', 'pick');
  box.append(...list.map(id => {
    const b = h('button', null);
    b.type = 'button';
    b.append(mark(id), h('span', null, harnessName(id)));
    b.onclick = () => { closeSheet(); openFresh(id); };
    return b;
  }));
  sheet('New thread', [box]);
}
const subscribe = () => { const v = state.view; if (v?.ready && send({ op: 'sub', thread: v.id, after: v.last })) v.subscribed = true; };
function resume() {
  const v = state.view;
  if (v?.ready) { if (thread(v.id)?.busy) subscribe(); }
  else if (v?.id) send({ op: 'read', thread: v.id });
}

let renderFrame = 0, liveText = '', liveFrame = 0;
const streamOn = () => store.get('replies', 'whole') === 'live';
function clearLive() {
  liveText = '';
  if (liveFrame) { cancelAnimationFrame(liveFrame); liveFrame = 0; }
  $('live').hidden = true;
  $('live').innerHTML = '';
}
function drawLive() {
  liveFrame = 0;
  if (!liveText || !streamOn() || !state.view?.ready) return clearLive();
  $('live').innerHTML = renderMarkdown(liveText, { live: true });
  $('live').hidden = false;
  settle();
}
function gotDelta(id, text) {
  if (text === null && state.view?.id === id) return clearLive();
  if (!streamOn() || !text || state.view?.id !== id || !state.view?.ready) return;
  liveText += text;
  if (!liveFrame) liveFrame = requestAnimationFrame(drawLive);
}
function scheduleRender() {
  if (renderFrame) return;
  renderFrame = requestAnimationFrame(() => { renderFrame = 0; if (state.view?.ready) render({}); });
}
function gotRead(msg) {
  for (const e of msg.events) if (e.type === 'prompt' && e.ref) confirm(e.ref);
  const v = state.view;
  if (!v || v.id !== msg.thread) return;
  if (!v.ready) {
    Object.assign(v, { events: msg.events, first: msg.from, last: msg.to, done: msg.from <= 1, ready: true });
    if (thread(v.id)?.busy) subscribe();
    render({ bottom: true });
    if (v.reveal) reveal(v.reveal);
  } else if (msg.to === v.first - 1 && v.loading) {
    Object.assign(v, { events: msg.events.concat(v.events), first: msg.from, done: msg.from <= 1, loading: false });
    render({ held: true });
  }
}
function gotEvent(id, e) {
  if (e.type === 'prompt' && e.ref) confirm(e.ref);
  const v = state.view;
  if (!v || v.id !== id || !v.ready || e.seq <= v.last) return;
  if (e.type === 'message' || e.type === 'turn.ended') clearLive();
  v.events.push(e);
  v.last = e.seq;
  scheduleRender();
}

let lastTop = 0, barDir = 0, barAnchor = 0;
function barAway(on) {
  $('bar').classList.toggle('away', on);
  $('log').classList.toggle('bar-away', on);
}
$('bar').addEventListener('click', e => { if (!e.target.closest('button')) $('more').click(); });
$('log').addEventListener('scroll', () => {
  const log = $('log'), v = state.view, top = log.scrollTop;
  const near = log.scrollHeight - top - log.clientHeight < 80;
  const delta = top - lastTop;
  // Scroll up hides the floating model pill so incoming text is clear right at the top; scroll down brings it back.
  if (near) { barDir = 0; barAnchor = top; barAway(false); }
  else if (delta < 0) {
    if (barDir !== -1) { barDir = -1; barAnchor = lastTop; }
    if (barAnchor - top >= 14) barAway(true);
  } else if (delta > 0) {
    if (barDir !== 1) { barDir = 1; barAnchor = lastTop; }
    if (top - barAnchor >= 10) barAway(false);
  }
  // Layout growth (e.g. a video poster or lazy image expanding) does not lower scrollTop; only user upward scroll unsticks.
  if (near || top < lastTop) state.stuck = near;
  lastTop = top;
  if (v?.ready && !v.done && !v.loading && top < 800) {
    v.loading = true;
    send({ op: 'read', thread: v.id, to: v.first - 1 }) || (v.loading = false);
  }
}, { passive: true });
const settle = () => { if (!state.stuck) return; const log = $('log'); log.scrollTop = log.scrollHeight; lastTop = log.scrollTop; };
function reveal(seq) {
  const el = [...keep.entries()].find(([k]) => k === `${state.view.id}:${seq}`)?.[1];
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  const log = $('log');
  state.stuck = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  lastTop = log.scrollTop;
}

// Turns are drawn again only when their events change; the rest stay as they
// are, so nothing above moves and a playing film plays on.
function render({ bottom, held }) {
  const log = $('log'), v = state.view, t = thread(v.id);
  const stuck = bottom || state.stuck, fromEnd = log.scrollHeight - log.scrollTop, top = log.scrollTop;
  const answered = new Map(v.events.filter(e => e.type === 'answered').map(e => [e.id, e.cancelled ? null : e.answer]));
  const waiting = new Set((t?.asked ?? []).map(q => q.id));
  // A blocker, or the cut a restart left (including interrupted child threads on a parent), is a card in place with Carry on.
  const hasCutKids = !t?.parent && !t?.busy && interruptedKids(v.id).length > 0;
  const blocked = t?.blocked ?? ((t?.interrupted || hasCutKids) && !t?.busy ? { kind: 'interrupted', seq: t?.interrupted ? v.events.findLast(e => e.type === 'turn.ended' && e.reason === 'interrupted')?.seq : undefined } : null);
  const ctx = { thread: v.id, harness: t?.harness, busy: Boolean(t?.busy), blocked, carry: () => carry(v.id), keep, answered, waiting, respond, openPage: openItem, settle,
    lightbox: (src, name) => openItem({ kind: 'image', src, title: name }) };
  const sig = [...waiting].join() + [...answering.keys()].join() + JSON.stringify(blocked);
  let prev = null;
  const live = new Set();
  for (const turn of turnsOf(v.events)) {
    let node = nodes.get(turn.key);
    const mine = `${turn.visible}|${t?.busy && turn.queued ? [...turn.queued].join(',') : ''}|${sig}`;
    if (!node || node.sig !== mine) {
      const fresh = drawTurn(turn, ctx);
      fresh.sig = mine;
      if (node) node.replaceWith(fresh);
      nodes.set(turn.key, node = fresh);
    }
    if ((prev ? prev.nextSibling : $('turns').firstChild) !== node) prev ? prev.after(node) : $('turns').prepend(node);
    prev = node;
    live.add(turn.key);
  }
  for (const [key, node] of nodes) if (!live.has(key)) { node.remove(); nodes.delete(key); }
  for (const [id, card] of answering) if (answered.has(id) || !waiting.has(id)) answering.delete(id), card.update({ answer: answered.get(id) ?? undefined, open: waiting.has(id) });
  // Cut off and not yet started again: its log does not say so yet, so the card goes at the end.
  $('cut').replaceChildren(...(blocked && blocked.seq == null ? [blockerCard('interrupted', t.harness, ctx.carry)] : []));
  $('older').hidden = v.done;
  log.scrollTop = stuck ? log.scrollHeight : held ? log.scrollHeight - fromEnd : top;
  lastTop = log.scrollTop;
  state.stuck = stuck;
}

// ---- the bar and the working line ----
function modelLabel(t, fresh) {
  const harness = fresh ?? t?.harness;
  const raw = t?.routed ?? t?.model ?? t?.using ?? '';
  const known = t?.models ?? state.threads.find(x => x.harness === harness && x.models?.length)?.models ?? MODELS[harness];
  const label = (raw && known?.find(([v]) => v === raw)?.[1]) || raw || harnessName(harness ?? 'claude');
  const effort = t?.effort || t?.defaultEffort || state.threads.find(x => x.harness === harness && x.defaultEffort)?.defaultEffort || '';
  return effort ? `${label} · ${effort}` : label;
}
function drawBar() {
  const v = state.view, t = v?.id && thread(v.id);
  $('title').textContent = v?.fresh ? 'New thread' : t?.title || 'New thread';
  // Only the centered model name + thinking effort shows in the floating top pill.
  $('model').textContent = modelLabel(t, v?.fresh);
  $('model').hidden = !$('model').textContent;
  $('bar-mark').replaceChildren(...(v?.fresh || t ? [mark(v.fresh ?? t.harness)] : []));
  $('text').placeholder = `Message ${harnessName(v?.fresh ?? t?.harness ?? 'claude')}`;
}
// One quiet line at the end of the chat while anything runs: the agent, its sub-agents or its background jobs.
// Only that it is going, never the harness's own task title (that one goes stale).
function drawWorking() {
  const t = state.view?.id && thread(state.view.id), d = t?.doing;
  $('working').hidden = !(t?.busy && state.online);
  if ($('working').hidden) return;
  const a = d?.agents.length ?? 0, j = d?.jobs.length ?? 0;
  const parts = [a && `${a} ${a > 1 ? 'agents' : 'agent'}`, j && `${j} ${j > 1 ? 'jobs' : 'job'}`].filter(Boolean);
  const words = parts.length ? `${parts.join(' · ')} running` : 'Working';
  const line = h('span', 'line'); line.append(h('span', 'pulse'), h('span', 'what', words));
  $('working-what').replaceChildren(line);
  settle();
}
$('working-what').onclick = () => {
  const t = thread(state.view?.id), d = t?.doing;
  if (!d) return;
  const list = (name, items) => items.length ? [h('h3', null, name), ...items.map(a => { const r = h('p', 'running'); r.append(h('span', null, a.title || 'untitled'), h('span', 'since', span(Date.now() - a.since))); r.lastChild.dataset.since = a.since; return r; })] : [];
  sheet('Working', [doingLine(d, h('p', 'line')), ...list('Agents', d.agents), ...list('Background jobs', d.jobs),
    ...(d.agents.length || d.jobs.length ? [] : [h('p', 'hint', 'No agents or background jobs are running.')])]);
};
$('stop').onclick = () => { if (state.view?.id) send({ op: 'interrupt', thread: state.view.id }) || flash('Offline: stop once it is back.'); };
let touched = 0; for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => { touched = Date.now(); }, true);
setInterval(() => {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = span(Date.now() - el.dataset.since);
  for (const el of document.querySelectorAll('[data-at]')) el.textContent = quiet(el.dataset.at);
  // Never while something of his is still on its way: a reload drops bytes not yet uploaded (a recording just sent).
  // With the browser or an app open, only once he has left the window alone a minute (a sign-in half done there would
  // be lost), and the browser comes back where it was (his word, 4 Dec: windows take a new version by themselves).
  if (state.stale && !$('text').value && !attachments.length && !recording() && !readying() && !outbox.length && $('panel-agent').hidden && ($('panel').hidden || web.bg || Date.now() - touched > 60_000)) {
    if (!$('panel').hidden && !web.bg && $('browser').classList.contains('in') && web.url) store.set('reopen', web.url);
    location.reload();
  }
}, 1000);
// The truth about silence: nothing logged for two minutes or more.
const quiet = at => Date.now() - at >= 120_000 ? `quiet for ${Math.floor((Date.now() - at) / 60_000)} min` : '';

// ---- sending: the outbox, sent once, shown as sending until the log says it ----
const creating = new Map();
const create = (harness, ref, pick) => new Promise((ok, fail) => {
  creating.set(ref, ok);
  if (!send({ op: 'new', harness, ref, ...pick })) { creating.delete(ref); fail(new Error('offline')); }
  setTimeout(() => { if (creating.delete(ref)) fail(new Error('offline')); }, 10_000);
});
async function put(threadId, blob, name) {
  const r = await fetch(`/upload?thread=${threadId}&name=${encodeURIComponent(name)}`, { method: 'PUT', body: blob, headers: auth });
  if (!r.ok) throw new Error(`The upload of ${name} failed.`);
  return (await r.json()).path;
}
async function hear(file) {
  const r = await fetch('/transcribe', { method: 'POST', body: file, headers: auth });
  if (r.status === 501) throw new Error('Voice is not installed on this computer.');
  const words = r.ok ? (await r.json()).text?.trim() : null;
  if (!words) throw new Error('No words were heard in the recording.');
  return words;
}
function queue(item) {
  outbox.push(item);
  keepBytes(item);
  save();
  state.stuck = true;
  drawPending();
  deliver(item);
}
const flush = () => { for (const item of outbox) if (item.state === 'waiting') deliver(item); };
async function deliver(item) {
  if (item.busy || !state.online) return;
  item.busy = true;
  try {
    if (!item.thread) {
      item.thread = await create(item.harness, item.ref, item.pick);
      if (state.view?.fresh && state.view.ref === item.ref) openThread(item.thread);
    }
    for (const f of item.files) f.path ??= await put(item.thread, f.blob, f.name);
    if (item.voice && !item.heard) {
      item.state = 'hearing';
      drawPending();
      item.voice.path ??= await put(item.thread, item.voice.blob, item.voice.name);
      item.text = [item.text, await hear(item.voice.blob)].filter(Boolean).join('\n\n');
      item.heard = true;
    }
    if (state.view?.id === item.thread && !state.view.subscribed) subscribe();
    const sent = send({ op: 'prompt', thread: item.thread, blocks: [{ type: 'text', text: item.text }], files: item.files.map(f => f.path),
      from: item.from ?? 'page', ref: item.ref, ...(item.voice ? { voice: item.voice.path } : {}) });
    if (!sent) throw new Error('offline');
    item.state = 'sending';
    // Its own event normally says it arrived; if not, the log is asked.
    setTimeout(() => outbox.includes(item) && send({ op: 'read', thread: item.thread }), 3000);
    setTimeout(() => { if (outbox.includes(item) && item.state === 'sending') { item.state = 'unconfirmed'; save(); drawPending(); } }, 20_000);
  } catch (e) {
    const offline = !state.online || e.message === 'offline' || e instanceof TypeError;
    Object.assign(item, offline ? { state: 'waiting' } : { state: 'failed', error: e.message });
  } finally { item.busy = false; save(); drawPending(); }
}
function confirm(ref) {
  const item = outbox.find(o => o.ref === ref);
  if (!item) return;
  outbox = outbox.filter(o => o !== item);
  save();
  drawPending();
}
function drawPending() {
  const v = state.view;
  const mineHere = outbox.filter(o => v && (o.thread ? o.thread === v.id : v.fresh && o.ref === v.ref));
  $('pending').replaceChildren(...mineHere.map(o => {
    const note = h('div', 'note'), act = (label, fn) => { const b = h('button', 'act', label); b.onclick = fn; note.append(b); };
    const status = { waiting: state.online ? 'Sending…' : 'Waiting for the connection', hearing: 'Hearing the recording…', sending: 'Sending…',
      unconfirmed: 'Not confirmed by the thread', failed: o.error }[o.state];
    note.append(h('span', null, status));
    if (['waiting', 'unconfirmed', 'failed'].includes(o.state)) {
      if (o.state !== 'waiting') act(o.state === 'failed' ? 'Retry' : 'Send again', () => { o.state = 'waiting'; save(); drawPending(); deliver(o); });
      act(o.state === 'failed' && o.voice ? 'Discard' : 'Cancel', () => { outbox = outbox.filter(x => x !== o); save(); drawPending(); });
    }
    if (o.from === 'welcome') return h('p', 'sys', o.state === 'failed' ? o.error : 'Starting your welcome thread…');
    const files = o.files.map(f => ({ name: f.name, image: f.image, src: f.url ?? (f.path ? `/file?thread=${o.thread}&upload=${encodeURIComponent(f.path.split('/').pop())}` : '') }));
    const el = mine(o.text || (o.voice ? 'Voice message' : ''), files, { lightbox: () => {} }, note);
    el.classList.add('pending', o.state);
    return el;
  }));
  settle();
}

// ---- the composer: the home dock's twin; words, attachments, the mic ----
let attachments = [];
const draftKey = () => `draft:${state.view?.id ?? 'fresh'}`;
const saveDraft = () => { if (state.view) localStorage.setItem(draftKey(), $('text').value); };
const loadDraft = () => { $('text').value = localStorage.getItem(draftKey()) ?? ''; openField(false, false); };
// Open (a field) while it is typed in or holds words or attachments; otherwise at rest, voice first. Its own items
// slide to their places (FLIP); the plate's clip carries the rest (style.css).
let resting = 0;
function openField(want = false, animate = true) {
  clearTimeout(resting);
  const t = $('text'), comp = $('composer');
  const open = want || document.activeElement === t || Boolean(t.value.trim()) || attachments.length > 0;
  if (comp.classList.contains('open') === open) return fit();
  const change = () => { comp.classList.toggle('open', open); $('foot').classList.toggle('open', open); fit(); };
  animate && !home() && !reduced() ? slideBar(change) : change();
}
// The bar moves as one (its foot's padding changed: from the dock's height to 16px) and its own items slide within it
// to their places: transforms only, from one layout read after the change.
function slideBar(change, duration = 420) {
  const comp = $('composer'), items = [$('comp-back'), $('attach'), $('mic')];
  const c0 = comp.getBoundingClientRect(), first = items.map(el => el.getBoundingClientRect());
  for (const el of [comp, ...items]) for (const a of el.getAnimations()) if (a.id === 'flip') a.cancel();
  change();
  const c1 = comp.getBoundingClientRect(), easing = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const dy = c0.bottom - c1.bottom;
  if (Math.abs(dy) > 0.5) comp.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration, easing }).id = 'flip';
  items.forEach((el, i) => {
    const a = first[i], b = el.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const x = (a.left - c0.left) - (b.left - c1.left), y = (a.bottom - c0.bottom) - (b.bottom - c1.bottom);
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return;
    el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], { duration, easing }).id = 'flip';
  });
}
// The one cobalt button: Speak while there is nothing to send (or the field is closed), the arrow once there is.
function fit() {
  const t = $('text'), comp = $('composer');
  if (comp.classList.contains('open')) {
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, innerHeight * 0.4)}px`;
  }
  const ready = Boolean(t.value.trim() || attachments.length), sends = ready || !canRecord;
  comp.classList.toggle('ready', ready);
  comp.classList.toggle('sends', sends);
  $('mic').setAttribute('aria-label', sends ? 'Send' : 'Speak');
}
$('text').addEventListener('input', () => { fit(); saveDraft(); });
$('text').addEventListener('focus', () => openField(true));
// A moment's grace, so a tap on the bar's own buttons lands before it comes to rest.
$('text').addEventListener('blur', () => { clearTimeout(resting); resting = setTimeout(() => openField(), 150); });
$('type').onclick = () => { openField(true); $('text').focus(); };
$('comp-more').onclick = () => $('more').onclick();
// A tap on the open bar's own ground goes to its field; tapping the chat log or header dismisses typing mode back to dock look.
$('composer').addEventListener('click', e => { if (e.target === $('composer')) $('text').focus(); });
for (const area of [$('log'), $('bar')]) {
  area?.addEventListener('pointerdown', () => {
    if ($('composer').classList.contains('open') && !$('text').value.trim() && !attachments.length) {
      $('text').blur();
      openField(false);
    }
  }, { passive: true });
}
// Sending keeps the keyboard up (the field keeps its focus); speaking lets it go.
$('mic').addEventListener('mousedown', e => { if ($('composer').classList.contains('ready') && document.activeElement === $('text')) e.preventDefault(); });
// On a keyboard, typing in a thread goes to its field when nothing else is taking the keys.
addEventListener('keydown', e => {
  if (home() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key.length !== 1 || e.key === ' ') return;
  const a = document.activeElement;
  if (a && (a.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName))) return;
  if (!$('sheet').hidden || !$('recorder').hidden || $('welcome').hidden === false) return;
  openField(true);
  $('text').focus();
});
// The input bar floats over the thread: the thread keeps the bar's height free at its end (written on the thread
// itself, and only when it changed), and stays at its end when the bar grows (a longer message, attachments).
let footH = -1;
new ResizeObserver(() => {
  const fh = $('foot').offsetHeight;
  if (fh !== footH) { footH = fh; $('log').style.setProperty('--foot-h', `${fh}px`); }
  settle();
}).observe($('foot'));
new ResizeObserver(settle).observe($('turns'));
// Enter sends, on every device (his word, 5 Dec); Shift+Enter is a new line on a keyboard. A phone keyboard's Enter may
// arrive only as an input event, so that is caught too.
let newLine = false;
$('text').addEventListener('keydown', e => {
  newLine = e.key === 'Enter' && e.shiftKey;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
});
$('text').addEventListener('beforeinput', e => {
  if (['insertLineBreak', 'insertParagraph'].includes(e.inputType) && !newLine) { e.preventDefault(); submit(); }
  newLine = false;
});
$('text').addEventListener('paste', e => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); attach(files); } });
$('attach').onclick = () => $('files').click();
$('files').onchange = () => { attach([...$('files').files]); $('files').value = ''; };
function attach(files) {
  for (const f of files) attachments.push({ name: f.name || 'pasted.png', blob: f, image: f.type.startsWith('image/'), url: f.type.startsWith('image/') ? URL.createObjectURL(f) : null });
  drawTray();
}
function drawTray() {
  $('tray').hidden = !attachments.length;
  $('tray').replaceChildren(...attachments.map(a => {
    const el = h('span', 'tray-item');
    el.append(a.image ? Object.assign(h('img'), { src: a.url, alt: a.name }) : h('span', 'chip', a.name));
    const x = h('button', 'icon close');
    x.setAttribute('aria-label', `Remove ${a.name}`);
    x.onclick = () => { attachments = attachments.filter(b => b !== a); drawTray(); };
    el.append(x);
    return el;
  }));
  openField();
}
function take(view) {
  const item = { ref: rid(), thread: view.fresh ? null : view.id, harness: view.fresh ?? null, pick: view.fresh ? view.pick : undefined, text: '', files: [], state: 'waiting', at: Date.now() };
  if (state.view === view) {
    item.text = $('text').value.trim();
    item.files = attachments;
    attachments = [];
    $('text').value = '';
    saveDraft(); drawTray();
  }
  if (view.fresh) view.ref = item.ref;
  return item;
}
function submit() {
  if (!state.view || (!$('text').value.trim() && !attachments.length)) return;
  queue(take(state.view));
}
$('composer').onsubmit = e => { e.preventDefault(); submit(); };

// The mic: where the words go is bound now, before the permission prompt. While the
// microphone is readied the pressed button turns; pressed again, it lets go.
async function listen(deliver, button) {
  if (readying()) return stopRecording(true);
  if (state.voice === false) {
    const ok = await fetch('/voice', { headers: auth }).then(r => r.ok ? r.json() : null, () => null).then(d => Boolean(d?.available));
    if (!ok) return flash('Local voice is not set up yet. Ask any agent to set up voice (downloads a ~480 MB offline speech model).');
    state.voice = true;
  }
  startRecording(deliver, button).catch(e => flash(e.message));
}
$('mic').onclick = () => {
  const view = state.view;
  if (!view) return;
  if ($('composer').classList.contains('sends')) return submit();
  listen(file => { const item = take(view); item.voice = { name: file.name, blob: file }; queue(item); }, $('mic'));
};
fit();
$('rec-cancel').onclick = () => stopRecording(true);
$('rec-send').onclick = () => stopRecording(false);

let flashTimer = null;
function flash(text) {
  $('flash').textContent = text;
  $('flash').hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $('flash').hidden = true; }, 6000);
}

// ---- the floating panel: the window's, not a thread's; anything fills it ----
let shownKey = null;
async function shownAt(threadId, e) {
  shownKey ??= await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', shownKey, new TextEncoder().encode(`${threadId}/${e.seq}`)));
  const mac = [...sig].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  return `/shown/${threadId}/${e.seq}.${mac}/${encodeURIComponent(e.path.split('/').pop())}`;
}
// A page in a frame: its scripts run; only a site of another origin keeps its own origin (no reach into this page).
function frame(src) {
  const f = h('iframe');
  f.sandbox = `allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock${new URL(src, location.href).origin !== location.origin ? ' allow-same-origin' : ''}`;
  f.allow = 'pointer-lock; fullscreen; autoplay; gamepad';
  f.src = src;
  return f;
}
function fill(body, { name = '', tab, down, browser = false, app = false, full = false }) {
  const wasHidden = $('panel').hidden || Boolean(web.bg) || Boolean(web.mini);
  web.bg = false; syncBg();
  const mainEl = Array.isArray(body) ? web.el : body;
  $('panel').classList.toggle('chromeless', app);
  $('panel').classList.toggle('is-browser', browser);
  $('settings').classList.toggle('on', mainEl?.classList?.contains('settings') ?? false);
  $('panel-nav').hidden = $('web-go').hidden = !browser;
  $('web-foot').hidden = !browser;
  if (!browser) closeTabSwitcher();
  $('panel-name').hidden = browser;
  $('panel-name').textContent = name;
  $('panel-tab').hidden = !tab;
  $('panel-tab').href = tab ?? '';
  $('panel-down').hidden = !down;
  $('panel-down').href = down ?? '';
  $('panel-down').download = name;
  $('browser').classList.toggle('in', browser);
  if (!browser) for (const t of web.tabs) if (t.el && !t.el.isConnected) t.el = null;
  if (!browser && shell?.kind !== 'android') for (const t of web.tabs) if (t.el?.parentElement === $('panel-body')) { t.el._ro?.disconnect(); t.el = null; }
  const nodes = Array.isArray(body) ? body : body ? [body] : [];
  $('panel-body').replaceChildren(...nodes);
  // On the phone it covers the dashboard or thread: back closes it.
  if (wasHidden && !wide()) history.pushState({ ...history.state, panel: true }, '');
  $('panel').hidden = false;
  $('panel-full').hidden = !(wide() && shell?.kind !== 'android');
  $('panel-mini').hidden = !(shell && mainEl?.matches?.('webview, .native'));
  unmini();
  setPanelFull(Boolean(full) && wide() && shell?.kind !== 'android');
  $('app').classList.add('with-panel');
  place();
}
async function openItem(e) {
  const threadId = e.thread ?? state.view?.id, name = e.title || (e.path ?? e.url ?? '').split('/').pop();
  const file = e.src ?? `/file?thread=${threadId}&seq=${e.seq}`;
  // A real address takes the shell's web view; a registered app opens directly in app mode (and a sign-in link that
  // redirects into one switches into app mode on arrival). What an agent made keeps its sandboxed frame in every shell.
  if (e.kind === 'page' && e.url && shell) {
    if (!appsCache.length) await loadApps();
    const app = appFor(e.url);
    if (app) return openApp(app.name, e.url, app);
    openBrowser(e.url);
    web.fromShown = true;
    return;
  }
  if (e.kind === 'page') { const src = e.url ?? await shownAt(threadId, e); return fill(frame(src), { name, tab: src, down: !e.url && file }); }
  let body;
  if (e.kind === 'file') body = shown(e, { thread: threadId, settle, openPage: () => {}, lightbox: () => {} });
  else {
    body = h({ image: 'img', video: 'video', audio: 'audio' }[e.kind]);
    body.src = e.kind === 'video' && !e.src ? `${file}&stream=1` : file;
    if (e.kind !== 'image') { body.controls = true; body.playsInline = true; }
    if (e.kind === 'video' && e.seq) body.poster = `/thumb?thread=${threadId}&seq=${e.seq}`;
  }
  fill(body, { name, tab: file, down: file });
}
function closePanel(popped) {
  if (!popped && !web.bg && history.state?.panel) return history.back();
  web.fromShown = false;
  web.bg = false; syncBg();
  unmini();
  const closingBrowser = $('browser').classList.contains('in') && !web.el?.key;
  if (!closingBrowser) {
    web.el?._ro?.disconnect();
    $('panel-body').replaceChildren();
  }
  $('panel').hidden = true;
  $('panel').classList.remove('is-browser');
  $('web-foot').hidden = true;
  closeTabSwitcher();
  $('settings').classList.remove('on');
  setPanelFull(false);
  $('browser').classList.remove('in');
  $('app').classList.remove('with-panel');
  place();
}
$('panel-close').onclick = () => closePanel();
// On the desk the panel floats beside the chat; this fills the window with it and back (his word, 4 Dec).
function setPanelFull(on) {
  const full = Boolean(on);
  $('app').classList.toggle('app-full', full);
  const label = full ? 'Exit full screen' : 'Full screen';
  $('panel-full').setAttribute('aria-label', label);
  $('panel-full').title = `${label} (Ctrl+F)`;
}
$('panel-full').onclick = () => { setPanelFull(!$('app').classList.contains('app-full')); place(); };
$('panel').addEventListener('animationend', place); // placed again once its entrance has settled
// Minimized (his word, 8 Dec): the panel's web view shrinks to a small window over the screen, like a phone's
// picture-in-picture; the page in it keeps running and the agent's browser still works it. While it is small the
// thread and the dashboard are his as if no panel were open; a tap on it brings it back as it was. The web view keeps
// the size it had and is only drawn smaller (9 Dec): laid out small, a shop said "Please rotate your device".
function minimize() {
  const app = $('app'), { width: w, height: h } = $('panel-body').getBoundingClientRect();
  const k = Math.min(Math.min(innerWidth * 0.42, 360) / w, innerHeight * 0.4 / h);
  const mw = w * k, mh = h * k, pad = 14;
  web.mini = { full: app.classList.contains('app-full'), w, h };
  const p = $('panel');
  for (const [name, v] of [['w', `${w}px`], ['h', `${h}px`], ['k', k]]) p.style.setProperty(`--mini-${name}`, v);
  p.style.right = p.style.bottom = 'auto';
  p.style.left = `${Math.max(pad, innerWidth - mw - pad)}px`;
  p.style.top = `${Math.max(pad + 64, innerHeight - mh - pad - 96)}px`;
  app.classList.remove('with-panel', 'app-full');
  app.classList.add('mini');
  $('panel-grip').hidden = false;
  if (history.state?.panel) { web.mini.pop = true; history.back(); } // back now leaves the thread, not the small window
  place();
}
function unmini() {
  if (!web.mini) return;
  const { full } = web.mini;
  web.mini = null;
  $('app').classList.remove('mini');
  $('panel').classList.remove('dragging');
  setPanelFull(full);
  $('panel').style.left = $('panel').style.top = $('panel').style.right = $('panel').style.bottom = '';
  $('panel-grip').hidden = true;
}
function restore() {
  if (!web.mini) return;
  const wasFull = Boolean(web.mini.full);
  unmini();
  if (shell?.kind === 'android') $('app').classList.add('app-full');
  else setPanelFull(wasFull && wide());
  $('app').classList.add('with-panel');
  if (!wide()) history.pushState({ ...history.state, panel: true }, '');
  place();
}
const clampMini = (x, y, snapEdge = false) => {
  const p = $('panel'), pad = 14, topMin = 68, botPad = 104;
  const w = p.offsetWidth, h = p.offsetHeight;
  const maxX = Math.max(pad, innerWidth - w - pad), maxY = Math.max(topMin, innerHeight - h - botPad);
  let nx = Math.max(pad, Math.min(maxX, x));
  const ny = Math.max(topMin, Math.min(maxY, y));
  if (snapEdge) nx = nx + w / 2 < innerWidth / 2 ? pad : maxX;
  return { x: nx, y: ny };
};
const moveMini = (x, y, snapEdge = false) => {
  const p = $('panel'), { x: nx, y: ny } = clampMini(x, y, snapEdge);
  p.style.right = p.style.bottom = 'auto';
  p.style.left = `${nx}px`; p.style.top = `${ny}px`;
  place();
};
$('panel-mini').onclick = minimize;
// The desk: momentum flick + magnetic sticky side-edge snap; a tap brings it back.
$('panel-grip').onpointerdown = e => {
  const g = $('panel-grip'), p = $('panel'), r = p.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  let moved = false, lx = e.clientX, ly = e.clientY, lt = performance.now(), vx = 0, vy = 0;
  g.setPointerCapture(e.pointerId);
  g.onpointermove = m => {
    if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 4) {
      if (!moved) { moved = true; p.classList.add('dragging'); }
    }
    if (moved) {
      const now = performance.now(), dt = Math.max(1, now - lt);
      vx = vx * 0.55 + ((m.clientX - lx) / dt) * 0.45;
      vy = vy * 0.55 + ((m.clientY - ly) / dt) * 0.45;
      lx = m.clientX; ly = m.clientY; lt = now;
      moveMini(m.clientX - dx, m.clientY - dy, false);
    }
  };
  g.onpointerup = g.onpointercancel = m => {
    g.onpointermove = g.onpointerup = g.onpointercancel = null;
    p.classList.remove('dragging');
    if (!moved) return restore();
    const cur = p.getBoundingClientRect();
    moveMini(cur.left + vx * 180, cur.top + vy * 180, true);
  };
};
// The phone: its shell drags its own view with native spring + momentum and reports the resting corner, or tap to restore.
globalThis.blankViewMini = at => at ? moveMini(at.x, at.y, false) : restore();

// The browser: tabs, an address line, back, forward, reload. Each tab owns its own webView() so forms and state stay live.
const shell = globalThis.blankShell, web = { el: null, list: [], at: -1, bg: false, tabs: [], activeTab: null };
let nextTabId = 1;
if (shell?.kind === 'android') $('app').classList.add('android');
function syncBg() {
  const bg = Boolean(web.bg);
  $('app').classList.toggle('bg-browser', bg);
  for (const id of ['browser', 'bar-browser']) $(id)?.classList.toggle('has-bg', bg);
  if ($('bar-browser')) $('bar-browser').hidden = !bg;
}
function webView(src, tab = null) {
  if (shell?.kind === 'electron') {
    const v = document.createElement('webview');
    v.setAttribute('partition', 'persist:blank');
    v.setAttribute('allowpopups', '');
    const said = () => {
      if (!v.ready) return;
      const info = { url: v.getURL(), title: v.getTitle(), canBack: v.canGoBack(), canForward: v.canGoForward(), loading: v.isLoading() };
      if (tab) {
        Object.assign(tab, info);
        if (web.activeTab === tab) globalThis.blankView(info);
        else renderTabs();
      } else globalThis.blankView(info);
    };
    for (const e of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) v.addEventListener(e, said);
    v.addEventListener('did-fail-load', e => { if (e.isMainFrame && e.validatedURL) catchSigninRedirect(e.validatedURL); });
    v.src = src || 'about:blank';
    // Its methods throw until the guest's first dom-ready: an address typed before it waits for it.
    const load = u => v.loadURL(u).catch(() => {});
    v.addEventListener('dom-ready', () => { v.ready = true; if (v.pending) load(v.pending); }, { once: true });
    v.nav = { back: () => v.goBack(), forward: () => v.goForward(), reload: () => v.reload(), load: u => v.ready ? load(u) : (v.pending = u) };
    return v;
  }
  if (shell?.kind === 'android') {
    const p = h('div', 'native');
    p.url = src || ''; p.load = Boolean(src);   // load: the view is to load p.url at its next placing; a move alone never reloads
    p.tabId = tab ? `tab:${tab.id}` : 'app';
    p._ro = new ResizeObserver(() => place());
    p._ro.observe(p);
    p.nav = { back: () => shell.viewDo('back'), forward: () => shell.viewDo('forward'), reload: () => shell.viewDo('reload'), load: u => { p.url = u; p.load = true; place(); } };
    return p;
  }
  return src ? frame(src) : h('div', 'web-blank');
}
// Android: where the native view goes, or null while the panel is closed or the page draws over it.
let placed = null;
function place() {
  if (shell?.kind !== 'android') return;
  // there: the panel shows the browser. open: and nothing of the page is drawn over it (a sheet or a menu only hides it).
  // In background mode (web.bg), the native view stays live off-screen at full size so agents can browse silently.
  const p = web.el, there = Boolean(p?.isConnected && !$('panel').hidden);
  const open = there && (web.bg || ($('sheet').hidden && $('web-switcher').hidden));
  const r = open ? (web.bg ? { left: -10000, top: 0, width: Math.max(360, innerWidth), height: Math.max(640, innerHeight) } : $('panel-body').getBoundingClientRect()) : null;
  const rect = r && { x: r.left, y: r.top, w: r.width, h: r.height };
  // The address goes with a placing only when a load is wanted. Sent with every move, it took him back to the page
  // he started from the moment the keyboard opened and the rectangle changed (3 Dec).
  const url = open && p.load ? p.url : undefined;
  const tab = p?.tabId || p?.key || 'default';
  const radius = web.bg || document.documentElement.dataset.corners === 'square' ? 0 : browserWin() ? Math.round(parseFloat(getComputedStyle($('panel-body')).borderTopLeftRadius) || 0) : $('app').classList.contains('app-full') || ($('panel').classList.contains('chromeless') && !wide()) ? 0 : 14;
  const said = JSON.stringify({ tab, url, rect, there, radius, mini: Boolean(web.mini), bg: Boolean(web.bg) });
  if (said === placed) return;
  placed = said;
  if (!there) { shell.viewDo('close'); if (p?.url) p.load = true; }   // closed for real: it comes back where it was
  if (url) p.load = false;
  // Minimized, the view keeps its full size (full) and is drawn at the small rectangle's scale.
  shell.view(JSON.stringify({ tab, ...(url ? { url } : {}), rect, radius, mini: Boolean(web.mini), ...(web.mini && { full: { w: web.mini.w, h: web.mini.h } }) }));
}
// What the shell's web view says: the address line and the three icons follow it.
let pendingSignin = null;
function signinRedirectPrefix(url) {
  try {
    const r = new URL(url).searchParams.get('redirect_uri');
    if (r && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(r)) return r;
  } catch {}
  return null;
}
function catchSigninRedirect(url) {
  const p = pendingSignin;
  if (!p || !url) return false;
  const matched = p.prefix
    ? url.startsWith(p.prefix) && (url.includes('?') || url.includes('#'))
    : /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/.*[?&#](?:code|error)=/i.test(url);
  if (!matched) return false;
  pendingSignin = null;
  const tab = web.activeTab;
  if (tab) closeTab(tab.id);
  closePanel();
  flash(`Finishing ${harnessName(p.harness)} sign-in…`);
  fetch('/signin', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ harness: p.harness, op: 'code', code: url }) })
    .then(r => r.json(), () => null)
    .then(r => {
      if (!r) return flash('Offline: try again once it is back.');
      if (r.harnesses) {
        settingsCache.harnesses = r.harnesses;
        state.harnesses = r.harnesses.filter(x => x.installed).map(x => x.id);
        state.signedIn = r.harnesses.filter(x => x.signedIn).map(x => x.id);
        if (p.box?.isConnected) harnesses(p.box, r.harnesses);
      }
      if (r.error) return flash(r.error);
      const err = r.harnesses?.find(x => x.id === p.harness)?.signin?.error;
      flash(err || `Signed in to ${harnessName(p.harness)}.`);
    });
  return true;
}
globalThis.blankView = ({ url, title, canBack, canForward, loading }) => {
  if (catchSigninRedirect(url)) return;
  Object.assign(web, { url, title, loading: Boolean(loading) });
  if (web.activeTab && !web.el?.key) {
    Object.assign(web.activeTab, {
      ...(url && url !== 'about:blank' ? { url } : {}),
      ...(title != null ? { title } : {}),
      canBack: Boolean(canBack),
      canForward: Boolean(canForward),
      loading: Boolean(loading),
    });
    renderTabs();
  }
  // (The browser fills the window on the phone; on the desk it floats beside the chat, his word 4 Dec.)
  // Only the browser's own page is remembered as the browser's last; an app's address stays the app's (4 Dec).
  if (url && url !== 'about:blank' && web.fromShown && $('panel-agent').hidden && $('browser').classList.contains('in')) {
    const app = appFor(url);
    if (app) {
      web.fromShown = false;
      if (web.el) web.el.key = `app:${app.name}`;
      $('panel-nav').hidden = $('web-go').hidden = $('web-foot').hidden = true;
      closeTabSwitcher();
      $('panel').classList.add('chromeless');
      $('panel').classList.remove('is-browser');
      $('browser').classList.remove('in');
      if (app.full && wide() && shell?.kind !== 'android') { setPanelFull(true); place(); }
    }
  }
  if (url && url !== 'about:blank' && !web.el?.key) store.set('browser', url);
  if (url && url !== 'about:blank') { if (web.el && 'load' in web.el) web.el.url = url; $('panel-tab').href = url; $('panel-tab').hidden = Boolean(shell); setUrlBar(url); }
  $('web-back').disabled = !canBack; $('web-fwd').disabled = !canForward;
  $('web-reload').classList.toggle('loading', Boolean(loading));
};
function formatHost(u) {
  if (!u) return '';
  try {
    const p = new URL(u);
    return p.hostname.replace(/^www\./, '') + (p.port ? `:${p.port}` : '');
  } catch { return u; }
}
function tabLabel(t) {
  const title = String(t?.title || '').trim();
  if (title && title !== 'about:blank') return title;
  return formatHost(t?.url) || 'New tab';
}
function setTabSwitcher(open) {
  const sw = $('web-switcher'), btn = $('web-switcher-btn');
  if (!sw) return;
  const on = Boolean(open);
  sw.hidden = !on;
  btn?.classList.toggle('open', on);
  btn?.setAttribute('aria-expanded', String(on));
  if (on) renderTabs();
  place();
}
function closeTabSwitcher() { setTabSwitcher(false); }
function renderTabs() {
  drawDrum('browser'); // the drum's Browser card lists them too
  const foot = $('web-foot'), grid = $('web-switcher-grid'), count = $('web-tab-count'), headCount = $('web-switcher-count');
  const isBrowser = $('panel').classList.contains('is-browser');
  if (foot) foot.hidden = !isBrowser;
  const n = Math.max(1, web.tabs.length);
  if (count) count.textContent = n > 99 ? ':D' : String(n);
  if (headCount) headCount.textContent = `${web.tabs.length} ${web.tabs.length === 1 ? 'tab' : 'tabs'}`;
  if (!grid) return;
  grid.replaceChildren(...web.tabs.map(t => {
    const active = t === web.activeTab;
    const card = h('button', active ? 'tab-card active' : 'tab-card');
    card.type = 'button';
    card.role = 'tab';
    card.setAttribute('aria-selected', String(active));
    card.onclick = () => { activateTab(t.id); closeTabSwitcher(); };
    const head = h('div', 'tab-card-head');
    head.append(h('span', 'tab-card-host', formatHost(t.url) || 'New tab'));
    const x = h('span', 'tab-card-close', '×');
    x.setAttribute('role', 'button');
    x.setAttribute('aria-label', `Close ${tabLabel(t)}`);
    x.onclick = e => { e.stopPropagation(); closeTab(t.id); };
    head.append(x);
    const body = h('div', 'tab-card-body');
    const title = t.title && t.title !== 'about:blank' ? t.title : (formatHost(t.url) || 'Blank tab');
    body.append(h('span', 'tab-card-title', title), h('span', 'tab-card-url', t.url || 'Type an address or search'));
    card.append(head, body);
    return card;
  }));
}
function mountTabs() {
  const body = $('panel-body');
  const els = web.tabs.map(t => {
    if (!t.el) t.el = webView(t.url, t);
    t.el.classList.toggle('tab-inactive', t !== web.activeTab);
    return t.el;
  });
  const alreadyMounted = els.length > 0 && els.every(el => el.parentElement === body) && body.children.length === els.length;
  if (!alreadyMounted) body.replaceChildren(...els);
  return els;
}
function syncActiveTab(tab) {
  web.activeTab = tab ?? null;
  web.el = tab?.el ?? null;
  web.url = tab?.url ?? '';
  web.title = tab?.title ?? '';
  web.loading = Boolean(tab?.loading);
  web.list = tab?.list ?? [];
  web.at = tab?.at ?? -1;
  for (const t of web.tabs) t.el?.classList.toggle('tab-inactive', t !== web.activeTab);
  const u = tab?.url || '';
  setUrlBar(u);
  $('panel-tab').href = u;
  $('panel-tab').hidden = Boolean(shell) || !u;
  $('web-back').disabled = !tab?.canBack;
  $('web-fwd').disabled = !tab?.canForward;
  $('web-reload').classList.toggle('loading', Boolean(tab?.loading));
  if (u && u !== 'about:blank') store.set('browser', u);
  renderTabs();
  place();
}
function createTab(src = '', { activate = true, focusUrl = false } = {}) {
  const u = src || '';
  const tab = { id: nextTabId++, url: u, title: '', loading: Boolean(u), canBack: false, canForward: false, list: u ? [u] : [], at: u ? 0 : -1, el: null };
  tab.el = webView(u, tab);
  tab.el.classList.toggle('tab-inactive', !activate);
  web.tabs.push(tab);
  if ($('browser').classList.contains('in')) $('panel-body').append(tab.el);
  if (activate) syncActiveTab(tab);
  else renderTabs();
  if (focusUrl) requestAnimationFrame(() => $('web-url')?.focus());
  return tab;
}
function activateTab(id) {
  const tab = web.tabs.find(t => t.id === Number(id));
  if (!tab) return null;
  if ($('browser').classList.contains('in')) {
    if (!tab.el) tab.el = webView(tab.url, tab);
    if (tab.el.parentElement !== $('panel-body')) mountTabs();
  }
  syncActiveTab(tab);
  return tab;
}
function closeTab(id) {
  const i = web.tabs.findIndex(t => t.id === Number(id));
  if (i < 0) return false;
  const [tab] = web.tabs.splice(i, 1);
  tab.el?._ro?.disconnect();
  tab.el?.remove();
  if (shell?.kind === 'android') shell.viewDo(`closeTab:tab:${tab.id}`);
  if (!web.tabs.length) {
    createTab('', { activate: true, focusUrl: !$('panel').hidden && !web.bg });
    return true;
  }
  if (web.activeTab === tab) syncActiveTab(web.tabs[Math.min(i, web.tabs.length - 1)]);
  else renderTabs();
  return true;
}
function listTabs() {
  return web.tabs.map(t => ({ id: t.id, active: t === web.activeTab, title: t.title || '', url: t.url || '' }));
}
function setUrlBar(u) {
  const input = $('web-url');
  if (!input) return;
  input.dataset.full = u || '';
  if (document.activeElement !== input) input.value = formatHost(u || '');
}
function address(words) {
  const w = words.trim();
  if (/^[a-z][\w+.-]*:\/\//i.test(w)) return w;
  if (/^(localhost|127\.|10\.|192\.168\.|\[?::1)/.test(w)) return `http://${w}`;
  if (/^[^\s/]+\.[^\s/]{2,}(\/\S*)?$/.test(w)) return `https://${w}`;
  return `https://www.google.com/search?q=${encodeURIComponent(w)}`;
}
// A frame keeps its own list of addresses (a frame of another site cannot be asked for its history).
function go(src, step) {
  const tab = web.activeTab;
  if (web.el?.nav) {
    if (step == null && src && tab) { tab.url = src; tab.loading = true; renderTabs(); }
    return step == null ? web.el.nav.load(src) : web.el.nav[['back', 'reload', 'forward'][step + 1]]();
  }
  if (step == null) { web.list.splice(web.at + 1, Infinity, src); web.at = web.list.length - 1; }
  if (tab) { tab.list = web.list; tab.at = web.at; tab.url = src; tab.title = ''; }
  store.set('browser', src);
  setUrlBar(src);
  $('panel-tab').hidden = Boolean(shell);
  $('panel-tab').href = src;
  const view = webView(src, tab);
  web.el?.replaceWith(view);
  web.el = view;
  if (tab) tab.el = view;
  renderTabs();
}
function openBackgroundBrowser(src, { newTab = false } = {}) {
  web.fromShown = false;
  const last = store.get('browser', null), initial = src ?? last ?? '';
  let navigated = false;
  if (!web.tabs.length) { createTab(initial, { activate: true }); navigated = Boolean(initial); }
  else if (newTab) { createTab(src ?? '', { activate: true }); navigated = Boolean(src); }
  $('app').classList.remove('app-full', 'with-panel');
  $('panel').classList.remove('chromeless');
  $('panel').classList.add('is-browser');
  $('settings').classList.remove('on');
  $('panel-nav').hidden = $('web-go').hidden = false;
  $('web-foot').hidden = false;
  closeTabSwitcher();
  $('panel-name').hidden = true;
  $('panel-tab').hidden = Boolean(shell) || !(web.activeTab?.url || initial);
  $('panel-tab').href = web.activeTab?.url || initial;
  $('panel-down').hidden = true;
  $('browser').classList.add('in');
  mountTabs();
  syncActiveTab(web.activeTab ?? web.tabs[0]);
  $('panel').hidden = false;
  unmini();
  web.bg = true; syncBg();
  place();
  if (src && !navigated) go(src);
  setUrlBar(src ?? web.url ?? web.list[web.at] ?? last ?? '');
}
function openBrowser(src, { newTab = false } = {}) {
  web.fromShown = false;
  if (web.mini && $('browser').classList.contains('in')) {
    restore();
    if (newTab) createTab(src ?? '', { activate: true, focusUrl: !src });
    else if (src) go(src);
    setUrlBar(src ?? web.url ?? web.list[web.at] ?? store.get('browser', '') ?? '');
    return;
  }
  if (web.bg && $('browser').classList.contains('in')) {
    web.bg = false; syncBg();
    if (!wide()) history.pushState({ ...history.state, panel: true }, '');
    $('panel').classList.add('is-browser');
    $('web-foot').hidden = false;
    closeTabSwitcher();
    $('app').classList.add('with-panel');
    if (shell?.kind === 'android') $('app').classList.add('app-full');
    $('panel-full').hidden = !(wide() && shell?.kind !== 'android');
    $('panel-mini').hidden = !(shell && web.el?.matches('webview, .native'));
    if (newTab) createTab(src ?? '', { activate: true, focusUrl: !src });
    else if (src) go(src);
    renderTabs();
    place();
    setUrlBar(src ?? web.url ?? web.list[web.at] ?? store.get('browser', '') ?? '');
    return;
  }
  if (!src && !newTab && !$('panel').hidden && $('browser').classList.contains('in')) return closePanel();
  const last = store.get('browser', null);
  let navigated = false;
  if (!web.tabs.length) { createTab(src ?? last ?? '', { activate: true }); navigated = Boolean(src ?? last); }
  else if (newTab) { createTab(src ?? '', { activate: true }); navigated = Boolean(src); }
  if (!$('browser').classList.contains('in')) {
    const body = $('panel-body');
    const els = web.tabs.map(t => { if (!t.el) t.el = webView(t.url, t); t.el.classList.toggle('tab-inactive', t !== web.activeTab); return t.el; });
    const sameNodes = els.length > 0 && els.every(el => el.parentElement === body) && body.children.length === els.length;
    if (sameNodes) {
      // Already mounted in #panel-body from before closePanel(): reveal without detaching live webviews.
      web.bg = false; syncBg();
      $('panel').classList.remove('chromeless');
      $('panel').classList.add('is-browser');
      $('settings').classList.remove('on');
      $('panel-nav').hidden = $('web-go').hidden = $('web-foot').hidden = false;
      closeTabSwitcher();
      $('panel-name').hidden = true;
      $('panel-tab').hidden = Boolean(shell) || !(web.activeTab?.url);
      $('panel-tab').href = web.activeTab?.url ?? '';
      $('panel-down').hidden = true;
      $('browser').classList.add('in');
      if (!wide()) history.pushState({ ...history.state, panel: true }, '');
      $('panel').hidden = false;
      $('panel-full').hidden = !(wide() && shell?.kind !== 'android');
      $('panel-mini').hidden = !(shell && web.el?.matches('webview, .native'));
      unmini();
      $('app').classList.add('with-panel');
      if (shell?.kind === 'android') $('app').classList.add('app-full');
      syncActiveTab(web.activeTab ?? web.tabs[0]);
    } else {
      fill(els, { browser: true, tab: shell ? null : (web.activeTab?.url || last) });
      if (shell?.kind === 'android') $('app').classList.add('app-full');
      syncActiveTab(web.activeTab ?? web.tabs[0]);
    }
  }
  if (src && !navigated) go(src);
  setUrlBar(src ?? web.url ?? web.list[web.at] ?? last ?? '');
  if (!web.activeTab?.url && !src) $('web-url').focus();
}
const spawnBlankTab = () => { closeTabSwitcher(); createTab('', { activate: true, focusUrl: true }); };
$('web-new-tab').onclick = spawnBlankTab;
$('web-switcher-new').onclick = spawnBlankTab;
$('web-home').onclick = () => browserWin() ? shutBrowser() : closePanel();
$('panel').addEventListener('click', e => { if (e.target === $('panel') && browserWin()) shutBrowser(); });
$('web-switcher-btn').onclick = () => setTabSwitcher($('web-switcher').hidden);
$('web-switcher-close').onclick = () => closeTabSwitcher();
$('web-more').onclick = () => {
  const items = [];
  if (web.activeTab?.canForward || (!web.el?.nav && web.at < web.list.length - 1)) {
    const b = h('button', 'wide', 'Forward');
    b.onclick = () => { closeSheet(); $('web-fwd').click(); };
    items.push(b);
  }
  const rel = h('button', 'wide', 'Reload page');
  rel.onclick = () => { closeSheet(); $('web-reload').click(); };
  items.push(rel);
  if (shell && web.el?.matches?.('webview, .native')) {
    const min = h('button', 'wide', 'Minimize window');
    min.onclick = () => { closeSheet(); minimize(); };
    items.push(min);
  }
  const url = web.activeTab?.url || web.url;
  if (url && url !== 'about:blank') {
    const cp = h('button', 'wide', 'Copy link');
    cp.onclick = async () => { try { await navigator.clipboard.writeText(url); flash('Link copied.'); } catch {} closeSheet(); };
    items.push(cp);
  }
  if (web.tabs.length > 1) {
    const all = h('button', 'wide', `Close all ${web.tabs.length} tabs`);
    all.onclick = () => {
      closeSheet(); closeTabSwitcher();
      for (const t of [...web.tabs]) { t.el?._ro?.disconnect(); t.el?.remove(); if (shell?.kind === 'android') shell.viewDo(`closeTab:tab:${t.id}`); }
      web.tabs = [];
      createTab('', { activate: true, focusUrl: true });
    };
    items.push(all);
  }
  sheet('Browser', items);
};
$('browser').onclick = () => openBrowser();
if ($('bar-browser')) $('bar-browser').onclick = () => openBrowser();
$('web-url').addEventListener('focus', () => {
  const input = $('web-url');
  if (input.dataset.full) input.value = input.dataset.full;
  requestAnimationFrame(() => input.select());
});
$('web-url').addEventListener('blur', () => {
  const input = $('web-url');
  if (input.dataset.full) input.value = formatHost(input.dataset.full);
});
$('web-go').onsubmit = e => { e.preventDefault(); if ($('web-url').value.trim()) go(address($('web-url').value)); $('web-url').blur(); };
$('web-back').onclick = () => web.el?.nav ? go(null, -1) : web.at > 0 && go(web.list[--web.at], -1);
$('web-fwd').onclick = () => web.el?.nav ? go(null, 1) : web.at < web.list.length - 1 && go(web.list[++web.at], 1);
// Pressed, it turns at once and for at least a beat, so even a quick reload shows (his word, 4 Dec); then as long as the page loads.
$('web-reload').onclick = () => {
  const b = $('web-reload');
  b.classList.add('turning'); clearTimeout(b.done); b.done = setTimeout(() => b.classList.remove('turning'), 600);
  web.el?.nav ? go(null, 0) : web.list[web.at] && go(web.list[web.at], 0);
};

const browse = makeBrowser({ $, shell, web, store, send, address, openBrowser, openBackgroundBrowser, go, createTab, activateTab, closeTab, listTabs });

// ---- sheets and the two settings: the thread's (its ⋯) and the window's (the dock) ----
function scrim() { $('scrim').hidden = $('sheet').hidden; place(); }
$('scrim').onclick = () => closeSheet();
function sheet(title, content) {
  const head = h('header'), close = h('button', 'icon close'), body = h('div', 'sheet-body');
  close.setAttribute('aria-label', 'Close');
  close.onclick = closeSheet;
  head.append(h('h2', null, title), close);
  body.append(...content);
  $('sheet').replaceChildren(head, body);
  $('sheet').hidden = false;
  scrim();
}
function subcard(title, ...els) {
  const card = h('section', 'subcard');
  if (title) card.append(h('h3', 'subcard-title', title));
  card.append(...els.filter(Boolean));
  return card;
}
function closeSheet() { $('sheet').hidden = true; scrim(); }
addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    if (!$('panel').hidden && !web.mini && !web.bg && wide() && shell?.kind !== 'android') {
      e.preventDefault();
      setPanelFull(!$('app').classList.contains('app-full'));
      place();
    }
    return;
  }
  if (e.key !== 'Escape') return;
  if (stopRecording(true) || !$('sheet').hidden) closeSheet();
  else if (state.page && home()) closePage();
  else if (browserWin() && $('web-switcher').hidden) shutBrowser();
  else if (!home() && !$('text').value && $('panel').hidden) goHome();
  else if (drum.choosing && history.state?.choose) history.back();
  else if ($('app').classList.contains('app-full')) { setPanelFull(false); place(); }
  else if (!$('panel').hidden && !web.mini && !web.bg && (!wide() || $('panel').classList.contains('chromeless'))) closePanel();
});

const EFFORTS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'], antigravity: ['low', 'medium', 'high', 'xhigh'], pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] };
const MODELS = { claude: [['claude-opus-5-6', 'Opus 5.6'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-fable-5-2', 'Fable 5.2'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']] };
function field(label, control) { const l = h('label', 'field'); l.append(h('span', null, label), control); return l; }
function choice(values, current, onpick) {
  const s = h('select');
  for (const [value, label] of values) s.append(Object.assign(h('option', null, label), { value, selected: value === (current ?? '') }));
  s.onchange = () => onpick(s.value);
  return s;
}
$('more').onclick = () => {
  // A new thread, before its first message: the choices are kept on the view and go with the message that makes it
  // (his word, 5 Dec: pick the model before typing).
  const v = state.view, fresh = v?.fresh;
  const t = fresh ? { harness: fresh, ...(v.pick ??= {}) } : thread(v?.id);
  const set = fresh ? change => Object.assign(v.pick, change) : change => send({ op: 'set', thread: t.id, ...change }) || flash('Offline: change it once it is back.');
  if (!t) return;
  const started = t.handoff ? null : v.events?.findLast?.(e => e.type === 'thread.started' && e.harness === t.harness);
  const switcher = h('button', 'wide', 'Switch agent');
  switcher.onclick = () => sheet('Switch agent', [
    h('p', 'hint', 'Finish or stop the current turn first. Your next message shares recent conversation and file paths with the chosen provider. Older history stays available on this computer.'),
    ...(state.harnesses ?? []).map(harness => {
      const b = h('button', 'wide', harnessName(harness));
      b.disabled = harness === t.harness;
      if (state.signedIn?.length && !state.signedIn.includes(harness)) {
        b.textContent += ' · Sign in first';
        b.disabled = true;
      }
      b.onclick = () => {
        if (!send({ op: 'switch', thread: t.id, harness })) return flash('Offline');
        closeSheet();
      };
      return b;
    }),
  ]);
  const name = Object.assign(h('input'), { value: t.title ?? '', placeholder: 'Name this thread' });
  name.onchange = () => name.value.trim() && set({ title: name.value.trim() });
  // A list where the harness reported its models (live, from ACP) or where they are known; the one in use stays on it.
  const known = t.models ?? started?.models ?? state.threads.find(x => x.harness === t.harness && x.models?.length)?.models ?? MODELS[t.harness];
  const using = t.model ?? started?.model ?? t.using ?? '';
  let modelControl = known
    ? choice([...(using ? [] : [['', 'Use default']]), ...known, ...(using && !known.some(([v]) => v === using) ? [[using, using]] : [])], using, model => model && set({ model }))
    : Object.assign(h('input'), { value: t.model ?? '', placeholder: started?.model ?? 'default' });
  if (!known) modelControl.onchange = () => modelControl.value.trim() && set({ model: modelControl.value.trim() });
  const defaultEffort = t.defaultEffort ?? started?.defaultEffort ?? state.threads.find(x => x.harness === t.harness && x.defaultEffort)?.defaultEffort ?? null;
  const knownEfforts = t.efforts ?? started?.efforts ?? state.threads.find(x => x.harness === t.harness && x.efforts?.length)?.efforts ?? EFFORTS[t.harness] ?? [];
  const effortSelect = (def, list) => {
    const opts = t.effort && !list.includes(t.effort) ? [...list, t.effort] : list;
    return choice([['', def ? `default (${def})` : 'default'], ...opts.map(e => [e, e])], t.effort, effort => set({ effort }));
  };
  let effortControl = effortSelect(defaultEffort, knownEfforts);
  if (t.harness === 'pi' || t.harness === 'claude') {
    fetch(`/models?harness=${encodeURIComponent(t.harness)}`, { headers: auth }).then(r => r.ok ? r.json() : null).then(models => {
      if (!models?.length || !modelControl.isConnected || $('sheet').hidden || state.view !== v) return;
      const cur = modelControl.value;
      if (cur !== (using ?? '') && cur !== (t.model ?? '')) return;
      const options = using && !models.some(([id]) => id === using) ? [...models, [using, using]] : models;
      const nextOpts = using ? options : [['', t.harness === 'pi' ? 'Use Pi default' : 'Use default'], ...options];
      if (modelControl.tagName === 'SELECT' && JSON.stringify([...modelControl.options].map(o => [o.value, o.textContent])) === JSON.stringify(nextOpts)) return;
      const select = choice(nextOpts, using, picked => { if (picked) set({ model: picked }); });
      const focused = document.activeElement === modelControl;
      modelControl.replaceWith(select);
      modelControl = select;
      if (focused) select.focus();
    }).catch(() => {});
  }
  if (t.harness === 'codex' && !known) {
    fetch('/codex/models', { headers: auth }).then(r => r.ok ? r.json() : null).then(models => {
      if (!models?.length || !modelControl.isConnected || $('sheet').hidden || state.view !== v || modelControl.value !== (t.model ?? '')) return;
      const syncEffort = id => {
        const row = models.find(([m]) => m === id) ?? models.find(([, label]) => /\(default\)$/.test(label)) ?? models[0];
        if (!row || (!row[2] && !row[3]?.length) || !effortControl.isConnected) return;
        const next = effortSelect(row[2] ?? defaultEffort, row[3]?.length ? row[3] : knownEfforts);
        const focused = document.activeElement === effortControl;
        effortControl.replaceWith(next);
        effortControl = next;
        if (focused) effortControl.focus();
      };
      const options = using && !models.some(([id]) => id === using) ? [...models, [using, using]] : models;
      const select = choice(using ? options : [['', 'Use Codex default'], ...options], using, picked => { if (picked) { set({ model: picked }); syncEffort(picked); } });
      if (!using) select.options[0].disabled = true;
      const focused = document.activeElement === modelControl;
      modelControl.replaceWith(select);
      modelControl = select;
      if (focused) select.focus();
      syncEffort(using);
    }).catch(() => {}); // Keep manual entry if Codex cannot list models.
  }
  const away = h('button', 'wide', t.archived ? 'Bring it back to the list' : 'Put it away');
  away.onclick = () => { set({ archived: !t.archived }); closeSheet(); };
  const resets = h('div', 'window');
  const showResets = windows => resets.replaceChildren(...windows.filter(w => w.resets > Date.now()).map(w => {
    const row = h('p', 'line');
    row.append(h('span', 'what', w.name), h('span', 'since', `Resets ${when(w.resets)}`));
    return row;
  }));
  showResets(limitsOf().get(t.harness)?.windows ?? []);
  fetch(`/limits?harness=${encodeURIComponent(t.harness)}`, { headers: auth }).then(r => r.ok ? r.json() : null).then(d => {
    const live = d?.[t.harness];
    if (!live) return;
    state.limits[t.harness] = { ...live, plan: live.plan ?? state.limits[t.harness]?.plan ?? null };
    drawUsage();
    if (resets.isConnected && !$('sheet').hidden && state.view === v) showResets(live.windows ?? []);
  }).catch(() => {}); // Keep the last reported reset times if the harness is unavailable.
  const threadStats = [];
  if (t.context?.used) {
    const pct = t.context.size ? ` (${Math.round((t.context.used / t.context.size) * 100)}%)` : '';
    const line = h('p', 'line');
    line.append(h('span', 'what', 'Context'), h('span', 'since', `${fmtTokens(t.context.used)}${t.context.size ? ` / ${fmtTokens(t.context.size)}` : ''}${pct}`));
    threadStats.push(line);
  }
  if (t.tokens) {
    const total = (t.tokens.in ?? 0) + (t.tokens.cache ?? 0) + (t.tokens.out ?? 0);
    if (total) {
      const line = h('p', 'line');
      line.append(h('span', 'what', 'This thread'), h('span', 'since', `${fmtTokens(total)} tok`));
      threadStats.push(line);
    }
  }
  const statsBox = threadStats.length ? Object.assign(h('div', 'window'), {}) : null;
  if (statsBox) statsBox.append(...threadStats);
  const kids = fresh ? [] : state.threads.filter(c => c.parent === t.id && !c.archived);
  const family = [];
  if (!fresh && t.parent && thread(t.parent)) {
    const p = thread(t.parent);
    const b = h('button', 'wide', `Parent: ${p.title || 'New thread'}`);
    b.onclick = () => { closeSheet(); openThread(p.id); };
    family.push(b);
  }
  if (kids.length) {
    const box = h('div', 'window');
    for (const c of kids) {
      const st = c.busy ? 'working' : c.blocked ? ({ signin: 'signed out', limit: 'usage limit', failed: 'failed' })[c.blocked.kind] ?? 'blocked' : c.interrupted ? 'interrupted' : 'idle';
      const b = h('button', 'wide', `${c.title || 'Child thread'} · ${harnessName(c.harness)} (${st})`);
      b.onclick = () => { closeSheet(); openThread(c.id); };
      box.append(b);
    }
    family.push(field('Child threads', box));
  }
  const mainCard = subcard('Thread',
    field('Name', name),
    field('Model', modelControl),
    field('Effort', effortControl),
    t.harness === 'claude' ? field('Fast', choice([['on', 'on'], ['off', 'off']], t.fast === false ? 'off' : 'on', v => set({ fast: v === 'on' }))) : null,
    field('Mode', choice([['auto', 'Acts without asking'], ['ask', 'Asks before acting']], t.mode ?? 'auto', mode => set({ mode }))),
  );
  const piProviders = t.harness === 'pi' ? h('button', 'wide', 'Providers') : null;
  if (piProviders) piProviders.onclick = () => {
    const box = h('div');
    box.filter = x => x.id === 'pi';
    box.append(h('p', 'hint', 'Loading…'));
    sheet('Pi providers', [
      subcard(null, box),
      h('p', 'hint page-note', 'Sign in with your own subscriptions to switch models inside Pi. blank never sees a password or a token.'),
    ]);
    harnesses(box);
  };
  const parts = [mainCard];
  if (statsBox || resets.childElementCount) {
    parts.push(subcard('Activity', statsBox, resets));
  } else {
    // Keep resets attached invisibly so async /limits update renders cleanly if windows arrive.
    const actCard = subcard('Activity', resets);
    actCard.hidden = true;
    const origShow = showResets;
    parts.push(actCard);
    const mo = new MutationObserver(() => { actCard.hidden = !resets.childElementCount; });
    mo.observe(resets, { childList: true });
  }
  if (family.length) parts.push(subcard('Related', ...family));
  const oneThread = state.stateMode && t.id === 'one';
  if (!fresh || piProviders) {
    const acts = h('div', 'sub-actions');
    if (piProviders) acts.append(piProviders);
    if (!fresh && !oneThread) acts.append(switcher, away);
    if (acts.childElementCount) parts.push(acts);
  }
  sheet('This thread', parts);
};
// One row of choices, the chosen one filled; kept on this device.
function seg(key, fallback, values, apply) {
  const row = h('div', 'seg');
  for (const [value, label] of values) {
    const b = h('button', 'option', label), show = () => b.setAttribute('aria-pressed', b.classList.toggle('chosen', value === store.get(key, fallback)));
    b.onclick = () => { store.set(key, value); apply(); for (const o of row.children) o.show(); };
    b.show = show; show(); row.append(b);
  }
  return row;
}
// Corners: rounded by default, or square if chosen during setup / Settings; index.html sets it before the first paint.
const corners = () => { document.documentElement.dataset.corners = store.get('corners', state.corners || 'rounded'); place(); };
corners();
const APK_URL = 'https://github.com/blank-computer/blank/releases/latest/download/blank-android.apk';
const isLocal = () => ['127.0.0.1', 'localhost', '::1'].includes(location.hostname);
function drawPair(wrap, info) {
  const origin = info?.origin || (!isLocal() ? location.origin : null);
  const link = `${origin ?? location.origin}/#${secret}`;
  const copyOf = (text, label = 'Copy') => {
    const b = h('button', null, label);
    b.onclick = () => navigator.clipboard?.writeText(text).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 1500); }, () => flash('Copy it by hand.'));
    return b;
  };
  const showLink = h('button', 'link', 'Show link');
  showLink.onclick = () => showLink.replaceWith(h('code', null, link));
  // The native Android app comes first: it is the way in on a phone; the link is what it asks for.
  const parts = shell?.kind === 'android' ? [] : [h('p', 'hint', 'On Android, install the app first, then paste the link into it.'),
    pairOf(Object.assign(h('a', 'link', 'Get the Android app (APK)'), { href: APK_URL, target: '_blank', rel: 'noopener' }))];
  if (origin) {
    parts.push(pairOf(showLink, copyOf(link, 'Copy link')));
  } else {
    const cmd = `tailscale serve --bg http://127.0.0.1:${info?.port ?? 5070}`;
    parts.push(pairOf(h('code', null, cmd), copyOf(cmd)), pairOf(showLink, copyOf(link, 'Copy local')));
  }
  wrap.replaceChildren(...parts);
}

const settingsCache = { harnesses: null, instructions: null, pair: null, mcps: null, plugins: null };
function drawInstructions(instBox, files) {
  if (!files.length) return instBox.replaceChildren(h('p', 'hint', 'No global AGENTS.md yet.'));
  instBox.replaceChildren(...files.map(f => {
    const el = h('details', 'instructions');
    el.append(h('summary', null, f.path), h('pre', null, f.text));
    return el;
  }));
}
// Settings (his pick, 19 Dec): a calm grouped list; a row with more behind it slides its page in from the right.
// Built once and kept, at home in the dock's card and in a thread's sheet alike; opening it again only asks for what
// may have changed, and draws again only what did, once the card has finished opening.
let settingsView = null;
function applyStateMode(on, { live = false } = {}) {
  const next = Boolean(on);
  const changed = state.stateMode !== next;
  state.stateMode = next;
  document.body.classList.toggle('state-mode', next);
  if (changed) {
    settingsCache.harnesses = null;
    settingsView?.syncStateMode?.();
  }
  buildDrum();
  if (home()) drawDash();
  drawUsage();
  if (live && changed) {
    flash(next ? 'State on · one continuous conversation.' : 'State off · all your threads are back.');
  }
}
function buildSettingsContent() {
  const pairBox = h('div');
  drawPair(pairBox, settingsCache.pair);
  const box = h('div');
  box.append(h('p', 'hint', 'Asking them…'));
  const statePiBox = h('div');
  statePiBox.filter = x => x.id === 'pi';
  const statePiCard = subcard('Pi providers', statePiBox);
  statePiCard.hidden = !state.stateMode;
  const stateSeg = h('div', 'seg soft');
  let stateSaving = false;
  const stateOpts = [[false, 'Off'], [true, 'On']].map(([val, label]) => {
    const b = h('button', 'option', label);
    b.type = 'button';
    const sync = () => {
      const chosen = Boolean(state.stateMode) === val;
      b.classList.toggle('chosen', chosen);
      b.setAttribute('aria-pressed', String(chosen));
      b.disabled = stateSaving;
    };
    b.onclick = async () => {
      if (stateSaving || Boolean(state.stateMode) === val) return;
      stateSaving = true;
      syncStateSeg();
      const r = await fetch('/state-mode', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: val }) })
        .then(x => x.ok ? x.json() : null, () => null);
      stateSaving = false;
      if (!r) { syncStateSeg(); return flash('Offline: try again once it is back.'); }
      applyStateMode(r.enabled, { live: true });
      if (r.harnesses) {
        harnesses(box, r.harnesses);
        harnesses(statePiBox, r.harnesses);
      }
      send({ op: 'threads' });
      syncStateSeg();
    };
    b._sync = sync;
    stateSeg.append(b);
    return b;
  });
  const syncStateSeg = () => {
    for (const b of stateOpts) b._sync();
    statePiCard.hidden = !state.stateMode;
    if (state.stateMode && statePiBox.isConnected) harnesses(statePiBox, settingsCache.harnesses ?? undefined);
    drawValues();
  };
  const instBox = h('div');
  if (settingsCache.instructions) drawInstructions(instBox, settingsCache.instructions);
  else instBox.append(h('p', 'hint', 'Loading…'));
  const mcpBox = h('div', 'mcp-list');
  drawMcps(mcpBox, settingsCache.mcps);
  const localVoice = h('p', 'hint');
  const ver = h('p', 'ver'), verText = h('span'), setupBtn = h('button', 'link', 'Setup & onboarding');
  setupBtn.type = 'button';
  setupBtn.onclick = () => { location.href = '/onboarding.html'; };
  ver.append(verText, setupBtn);
  const vals = {};
  // The words at each row's end: what is behind it, at a glance.
  const drawValues = () => {
    const hs = settingsCache.harnesses, signed = hs?.filter(x => x.signedIn).length;
    if (vals.agents) vals.agents.textContent = hs ? `${signed} signed in` : '';
    if (vals.state) vals.state.textContent = state.stateMode ? 'On · One thread' : 'Off';
    if (vals.voice) vals.voice.textContent = state.voice == null ? '' : state.voice ? 'On' : 'Not set up';
    const m = settingsCache.mcps;
    if (vals.mcp) vals.mcp.textContent = m ? `${1 + (m.servers?.length ?? 0)} · shared` : '';
    const inst = settingsCache.instructions;
    if (vals.instructions) vals.instructions.textContent = inst ? inst.length ? `${inst[0].path.split('/').pop()}${inst.length > 1 ? ` +${inst.length - 1}` : ''}` : 'None' : '';
    const pair = settingsCache.pair;
    if (vals.devices) vals.devices.textContent = pair ? pair.origin ? 'Phone · Desk' : 'This computer' : '';
    const parts = [`blank${state.version ? ` ${state.version.slice(0, 7)}` : ''}`, state.voice == null ? null : state.voice ? 'voice on' : 'voice off',
      shell?.kind === 'android' ? `app ${shell.version ?? 'old'}` : null].filter(Boolean);
    verText.textContent = `${parts.join(' · ')} · `;
    localVoice.textContent = state.voice == null ? 'Checking…' : state.voice
      ? 'On: recordings are heard on this computer, offline.'
      : 'Not set up yet. Ask any agent to set up voice (it downloads a ~480 MB offline speech model).';
  };
  const stateRow = h('div', 'rowi');
  stateRow.append(h('span', 'icon state-ico'), h('span', 'lab', 'Use State'), stateSeg);
  const stateAbout = h('div');
  stateAbout.append(
    h('p', 'hint', 'Experimental, and off unless you turn it on. Off is blank as you know it: separate threads with Claude Code, Codex and Antigravity.'),
    h('p', 'hint', 'On replaces the thread list with one continuous conversation, run by Pi, that looks after its own working context: it lets finished turns go and brings the originals back when they are needed.'),
    h('p', 'hint', 'Not sure? Ask any agent “what does State do in blank?” before turning it on. It is reversible at any time: Off brings every thread back untouched.'),
  );
  const pages = {
    agents: ['Agents', [subcard(null, box), h('p', 'hint page-note', 'Each signs in with your own subscription. blank never sees a password or a token.')]],
    state: ['State (Experimental)', [
      subcard(null, stateRow),
      subcard('What is State?', stateAbout),
      statePiCard,
    ]],
    voice: ['Dictation', [subcard('Local voice', localVoice)]],
    mcp: ['MCP servers', [subcard(null, mcpBox), h('p', 'hint page-note', 'Set once in ~/.blank/mcp.json and shared by every agent on this computer. Ask any agent to add a server.')]],
    instructions: ['Instructions', [subcard(null, instBox)]],
    devices: ['Devices', [subcard(null, pairBox)]],
  };
  const look = [
    ['look-ico', 'Corners', seg('corners', state.corners || 'rounded', [['rounded', 'Rounded'], ['square', 'Square']], corners)],
    ['replies-ico', 'Replies', seg('replies', 'whole', [['whole', 'Whole'], ['live', 'Live']], () => { const on = streamOn(); send({ op: 'stream', on }); if (!on) clearLive(); })],
  ];
  // Asked at once; what comes back is drawn once the card has finished opening, so nothing is laid out while it moves.
  let calm = 0;
  const soon = fn => v => setTimeout(() => fn(v), Math.max(0, calm - Date.now()));
  const ask = path => fetch(path, { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  let pluginDraw = null;
  const setPluginDraw = fn => { pluginDraw = fn; if (settingsCache.plugins) fn(settingsCache.plugins); };
  const hydrate = () => {
    calm = Date.now() + 550;
    syncStateSeg();
    ask('/harnesses').then(soon(list => {
      harnesses(box, list ?? undefined).then(drawValues);
      if (state.stateMode) harnesses(statePiBox, list ?? undefined);
    }));
    const got = (path, key, draw) => ask(path).then(soon(d => {
      if (!d) return;
      const v = key === 'instructions' ? d.files ?? [] : d;
      if (JSON.stringify(v) === JSON.stringify(settingsCache[key])) return;
      settingsCache[key] = v;
      draw(v);
      drawValues();
    }));
    got('/instructions', 'instructions', files => drawInstructions(instBox, files));
    got('/pair', 'pair', d => drawPair(pairBox, d));
    got('/mcps', 'mcps', d => drawMcps(mcpBox, d));
    got('/plugins', 'plugins', d => pluginDraw?.(d));
    ask('/voice').then(soon(d => {
      if (!d) return;
      state.voice = Boolean(d.available);
      drawValues();
    }));
  };
  return { pages, look, ver, vals, drawValues, hydrate, setPluginDraw, syncStateMode: () => { syncStateSeg(); ask('/harnesses').then(list => { if (list) { harnesses(box, list); if (state.stateMode) harnesses(statePiBox, list); drawValues(); } }); } };
}
// The MCP servers every harness is given: blank's own (built in) and each one in ~/.blank/mcp.json, as /mcps says,
// with how each stands in the shared hub (connected, waiting to be used, off, or its error).
function drawMcps(box, d) {
  if (!d) return box.replaceChildren(h('p', 'hint', 'Loading…'));
  const hub = new Map((d.hub ?? []).map(x => [x.name, x]));
  const row = (name, detail, status, label) => {
    const r = h('div', 'mcp-row'), lab = h('span', 'lab', name), st = h('span', 'mcp-state');
    const small = h('small', null, detail);
    small.title = detail;
    lab.append(small);
    st.append(h('span', `mcp-dot ${status}`), h('span', null, label));
    r.append(h('span', 'icon plug'), lab, st);
    return r;
  };
  const kinds = { stdio: 'Local', http: 'Remote', sse: 'Remote (SSE)' };
  const LABEL = { connected: 'Connected', idle: 'On', connecting: 'Connecting', disabled: 'Off', error: 'Error' };
  const tools = n => n ? ` · ${n} tool${n === 1 ? '' : 's'}` : '';
  const rows = [row('blank', `Built in${tools(hub.get('blank')?.toolCount ?? d.blank?.tools?.length)}`, 'on', 'On')];
  for (const s of d.servers ?? []) {
    const x = hub.get(s.name), status = !s.enabled ? 'disabled' : x?.status ?? 'idle';
    const detail = [kinds[s.kind] ?? 'Unknown', s.target, x?.error && status === 'error' ? x.error : null].filter(Boolean).join(' · ');
    rows.push(row(s.name, `${detail}${tools(x?.toolCount)}`, status === 'connected' || status === 'idle' ? 'on' : status === 'error' ? 'err' : 'off', LABEL[status] ?? (s.enabled ? 'On' : 'Off')));
  }
  if (d.error) rows.push(h('p', 'needs', `~/.blank/mcp.json could not be read: ${d.error}`));
  else if (!d.servers?.length) rows.push(h('p', 'hint mcp-empty', 'Only blank so far.'));
  box.replaceChildren(...rows);
}
function settingsPanel() {
  if (settingsView) return settingsView;
  const { pages, look, ver, vals, drawValues, hydrate, setPluginDraw, syncStateMode } = buildSettingsContent();
  const el = h('div', 'settings-rise'), list = h('div', 'settings-list'), shown = {};
  const pluginGroup = h('div', 'group'); pluginGroup.hidden = true;
  const group = (...rows) => { const g = h('div', 'group'); g.append(...rows); return g; };
  const back = () => {
    for (const p of Object.values(shown)) p.classList.remove('in');
    list.classList.remove('away');
    list.inert = false;
  };
  const push = (id, quiet) => {
    const page = shown[id];
    if (!page) return;
    if (quiet !== true) settingsView?.onPush?.(id);
    const frame = page.querySelector('iframe.settings-frame');
    if (frame && frame.dataset.src && frame.getAttribute('src') !== frame.dataset.src) frame.src = frame.dataset.src;
    list.classList.add('away');
    list.inert = true;
    page.classList.add('in');
    page.scrollTop = 0;
    el.closest('#page-view, .sheet-body')?.scrollTo({ top: 0 });
    page.querySelector('.page-head .back')?.focus({ preventScroll: true });
  };
  const row = (id, icon, label) => {
    const b = h('button', 'rowi'), val = h('span', 'val');
    b.type = 'button';
    b.append(h('span', `icon ${icon}`), h('span', 'lab', label), val, h('span', 'icon forward'));
    b.onclick = () => state.page === 'settings' && home() ? morph(() => push(id)) : push(id);
    vals[id] = val;
    return b;
  };
  const mountPage = (id, title, els) => {
    const page = h('div', 'settings-page'), head = h('div', 'page-head'), b = h('button', 'icon back');
    b.type = 'button';
    b.setAttribute('aria-label', 'Back to Settings');
    b.onclick = () => history.state?.sub ? history.back() : back();
    head.append(b, h('h3', null, title));
    page.append(head, ...els);
    shown[id] = page;
    return page;
  };
  for (const [id, [title, els]] of Object.entries(pages)) mountPage(id, title, els);
  const lookRow = ([icon, label, control]) => { const r = h('div', 'rowi'); control.classList.add('soft'); r.append(h('span', `icon ${icon}`), h('span', 'lab', label), control); return r; };
  list.append(
    group(row('agents', 'agents-ico', 'Agents'), row('state', 'state-ico', 'State'), row('voice', 'voice-ico', 'Dictation'), row('mcp', 'plug', 'MCP servers')),
    group(...look.map(lookRow)),
    group(row('instructions', 'doc-ico', 'Instructions'), row('devices', 'phone-ico', 'Devices')),
    pluginGroup,
    ver,
  );
  el.append(list, ...Object.values(shown));
  setPluginDraw(items => {
    const withPanel = (Array.isArray(items) ? items : []).filter(p => p?.loaded && p?.settings?.path);
    pluginGroup.hidden = !withPanel.length;
    const keep = new Set(withPanel.map(p => `plugin:${p.name}`));
    for (const k of Object.keys(shown)) {
      if (k.startsWith('plugin:') && !keep.has(k)) { shown[k].remove(); delete shown[k]; }
    }
    const rows = [];
    for (const p of withPanel) {
      const pid = `plugin:${p.name}`;
      const r = row(pid, 'plug', p.settings.title || p.name);
      vals[pid].textContent = p.settings.summary || '';
      rows.push(r);
      if (!shown[pid]) {
        const frame = Object.assign(h('iframe', 'settings-frame'), { title: p.settings.title || p.name });
        frame.dataset.src = p.settings.path;
        el.append(mountPage(pid, p.settings.title || p.name, [frame]));
      }
    }
    pluginGroup.replaceChildren(...rows);
  });
  drawValues();
  // Each time it opens it starts at its list.
  settingsView = { title: 'Settings', el, opened: () => { back(); drawValues(); hydrate(); }, syncStateMode, push };
  return settingsView;
}
function openSettings() {
  const view = settingsPanel();
  if (home()) return openPage('settings');
  sheet('Settings', [view.el]);
  view.opened();
}
// Harnesses (his word, 4 Dec): each one signed in or not, and its own sign-in started here: its link, and its code to
// type there or a field for the code its page shows. blank never sees a password or a token.
async function harnesses(box, list) {
  list ??= await fetch('/harnesses', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  if (!box.isConnected) return;
  if (list) {
    settingsCache.harnesses = list;
    state.harnesses = list.filter(x => x.installed).map(x => x.id);
    state.signedIn = list.filter(x => x.signedIn).map(x => x.id);
  }
  clearTimeout(box.again);
  if (list?.some(x => x.signin && !x.signin.error)) box.again = setTimeout(() => harnesses(box), 3000); // until it is done
  else if (box.watch) box.again = setTimeout(() => harnesses(box), 5000); // the first screen: one signed in from a terminal shows too
  box.onlist?.(list);
  const shown = list && box.filter ? list.filter(box.filter) : list;
  const sig = JSON.stringify(shown);
  if (sig === box.sig) return; // the same: a code being typed stays
  box.sig = sig;
  box.replaceChildren(...shown ? shown.map(x => harnessRow(box, x)) : [h('p', 'hint', 'Not known while offline.')]);
}
const pairOf = (...els) => { const p = h('div', 'pair'); p.append(...els); return p; };
function harnessRow(box, x) {
  const row = h('div', 'harness'), name = h('p', 'from'), s = x.signin, NAME = harnessName(x.id);
  let chosenProvider = x.providers?.[0]?.[0];
  const act = async (op, code) => {
    if (op === 'cancel' && pendingSignin?.harness === x.id) pendingSignin = null;
    const r = await fetch('/signin', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ harness: x.id, op, code, ...(op === 'start' && chosenProvider ? { provider: chosenProvider } : {}) }) })
      .then(r => r.json(), () => null);
    if (!r) return flash('Offline: try again once it is back.');
    if (r.error) flash(r.error);
    harnesses(box, r.harnesses);
  };
  const button = (label, op, cls = 'wide') => { const b = h('button', cls, label); b.onclick = () => { b.disabled = true; act(op); }; return b; };
  name.append(mark(x.id), h('span', null, NAME));
  row.append(name);
  if (x.role === 'worker') row.append(h('p', 'hint', 'Background specialist — Pi invokes Claude Code behind the scenes when you want Claude.'));
  if (!x.installed) {
    const copy = h('button', null, 'Copy');
    copy.onclick = () => navigator.clipboard?.writeText(x.install).then(() => { copy.textContent = 'Copied'; }, () => flash('Copy it by hand.'));
    return row.append(h('p', 'hint', 'Not installed. To install it, in a terminal on this computer:'), pairOf(h('code', null, x.install), copy)), row;
  }
  if (x.signedIn != null) row.append(h('p', x.signedIn ? 'hint' : 'needs', x.signedIn ? `Signed in${x.plan ? ` · ${x.plan}` : ''}` : 'Not signed in'));
  if (x.note) row.append(h('p', 'hint', x.note));
  if (s && !s.error) {
    const open = h('a', 'link', shell ? 'Open in the browser' : 'Open the sign-in page'), copy = h('button', null, 'Copy link');
    Object.assign(open, { href: s.url, target: '_blank', rel: 'noopener' });
    if (shell) open.onclick = e => {
      e.preventDefault();
      pendingSignin = s.paste ? { harness: x.id, prefix: signinRedirectPrefix(s.url), box } : null;
      closeSheet();
      openBrowser(s.url, { newTab: web.tabs.length > 0 });
    };
    copy.onclick = () => navigator.clipboard?.writeText(s.url).then(() => { copy.textContent = 'Copied'; }, () => flash('Copy it by hand.'));
    row.append(h('p', 'hint', `Sign in to ${NAME} with your subscription on its own page (here, or on any device).`), pairOf(open, copy));
    if (s.code) row.append(h('p', 'hint', 'Then type this code there:'), pairOf(h('code', null, s.code)),
      ...(x.id === 'codex' || /openai\.com/i.test(s.url ?? '') ? [h('p', 'hint', 'If it says this way of signing in is off, turn on device code sign-in in ChatGPT\'s security settings and press Sign in again.')] : []));
    if (s.paste) {
      const code = Object.assign(h('input'), { placeholder: 'Paste redirect URL or code', autocomplete: 'off', spellcheck: false });
      const go = h('button', 'wide', 'Send the code');
      go.onclick = () => { if (!code.value.trim()) return code.focus(); go.disabled = true; act('code', code.value); };
      code.onkeydown = e => { if (e.key === 'Enter') go.click(); };
      row.append(h('p', 'hint', 'If the page does not finish automatically, copy the code or redirect URL and paste it here:'), field('Code', code), go);
    }
    return row.append(button('Cancel', 'cancel', 'link')), row;
  }
  if (s?.error) row.append(h('p', 'needs', s.error));
  if (x.providers?.length) {
    row.append(field('Provider', choice(x.providers, chosenProvider, v => { chosenProvider = v; })));
  }
  if (x.signedIn !== true || s?.error || x.providers?.length) row.append(button(s?.error ? 'Sign in again' : x.signedIn && x.providers?.length ? 'Add provider' : 'Sign in', 'start'));
  if (x.signedIn) {
    const out = h('button', 'link', 'Sign out');
    // Twice, so a stray tap does nothing.
    out.onclick = () => { if (out.armed) { out.disabled = true; act('out'); } else { out.armed = true; out.textContent = `Sign ${NAME} out on this computer? Press again.`; } };
    row.append(out);
  }
  return row;
}
// First-run onboarding: once they sign in to one agent, that agent welcomes them inside their first thread
// and offers to set up the rest of the system (local voice, desk app, phone pairing, other harnesses).
// The first screen (his word, 9 Dec): with no harness signed in (a fresh install), the window opens on signing in to
// them, the same rows as Settings, kept up to date; Continue once one is. Settings brings it back. A harness whose state
// is not known does not bring it up by itself.
async function welcome(asked) {
  if (!asked) {
    const ob = await fetch('/onboarding/state', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
    if (ob) {
      state.feedbackDismissed = Boolean(ob.feedbackDismissed);
      drawDash();
    }
    if (ob && !ob.onboarded && !ob.hasThreads) {
      location.href = '/onboarding.html';
      return;
    }
  }
  const list = await fetch('/harnesses', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  if (list) state.signedIn = list.filter(x => x.signedIn).map(x => x.id);
  if (!asked && (!list || list.some(x => x.signedIn !== false && x.installed))) return;
  const box = h('div'), go = h('button', 'fill wide', 'Continue');
  let signed = [];
  box.watch = true;
  box.onlist = l => { signed = (l ?? []).filter(x => x.signedIn); go.disabled = !signed.length; };
  go.onclick = () => {
    clearTimeout(box.again); $('welcome').replaceChildren(); $('welcome').hidden = true; $('app').classList.remove('welcome');
  };
  const col = h('div', 'settings');
  col.append(h('h1', null, 'Sign in to your agents'),
    h('p', 'hint', 'blank works through the coding agents on this computer, each with your own subscription. Sign in to at least one to start. blank never sees a password or a token.'),
    box, go, h('p', 'hint', 'Settings, Agents brings this back.'));
  $('welcome').replaceChildren(col);
  $('welcome').hidden = false;
  $('app').classList.add('welcome');
  harnesses(box, list);
}
const dismissFounderCard = () => {
  state.feedbackDismissed = true;
  if ($('feedback')) $('feedback').hidden = true;
  fetch('/onboarding/feedback', { method: 'POST', headers: auth }).catch(() => {});
};
if ($('feedback-dismiss')) $('feedback-dismiss').onclick = dismissFounderCard;
if ($('feedback-book')) $('feedback-book').onclick = dismissFounderCard;
$('settings').onclick = openSettings;

// ---- usage: one ring in the dock, filled to the fullest window of any harness; horizontal bars in its panel ----
// Each harness's windows as its newest report lists them, whichever thread heard it: the harness says which windows
// the plan has, and no list of windows is assumed or kept. A window past its reset has renewed and shows empty.
const fmtTokens = n => !n ? '0' : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n));
function activeResetCredits(rc) {
  if (!rc || !(rc.available > 0)) return null;
  const now = Date.now();
  const hasList = Array.isArray(rc.items) && rc.items.length > 0;
  const items = hasList ? rc.items.filter(c => !c.expires || c.expires > now) : [];
  if (hasList && !items.length) return null;
  const available = hasList ? Math.max(items.length, rc.available - (rc.items.length - items.length)) : rc.available;
  return available > 0 ? { available, items } : null;
}
function limitsOf() {
  const by = new Map();
  for (const id of state.signedIn ?? state.harnesses ?? []) by.set(id, null);
  const take = (harness, l) => {
    if (!by.has(harness)) by.set(harness, null);
    const m = by.get(harness);
    if (l?.windows && !(m?.t >= l.t)) by.set(harness, {
      t: l.t,
      plan: l.plan ?? m?.plan ?? null,
      windows: l.windows.filter(w => w?.name).map(w => ({ ...w, used: Number(w.used) || 0 })),
      resetCredits: activeResetCredits(l.resetCredits),
    });
  };
  for (const [h, l] of Object.entries(state.limits ?? {})) take(h, l);
  for (const t of state.threads) take(t.harness, t.limits);
  for (const [k, m] of by) if (m) m.windows = m.windows.map(w => w.resets && w.resets < Date.now() ? { ...w, used: 0, resets: null } : w);
  return by;
}
function drawUsage() {
  const most = Math.max(0, ...[...limitsOf().values()].flatMap(l => l?.windows.map(w => w.used) ?? []));
  const r = 8.25, c = 2 * Math.PI * r;
  const b = $('usage');
  b.classList.toggle('high', most >= 0.8);
  b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="${r}" opacity="0.4"/>${most ? `<circle cx="12" cy="12" r="${r}" stroke-linecap="round" stroke-dasharray="${(Math.min(1, most) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 12 12)"/>` : ''}</svg>`;
  drawDrum('usage');
  usageWarm();
}
const when = t => { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(t)}`; };
const expiresWhen = t => {
  if (!t) return '';
  const d = new Date(t);
  return t - Date.now() < 6 * 864e5 ? when(t) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const leftOf = w => Math.max(0, Math.round((1 - w.used) * 100));
function spanOf(name) {
  const n = String(name).replace(/\s*\(.*\)$/, ''), m = /^(\d+) (minute|hour|day)s?$/.exec(n);
  return /^Week\b/i.test(n) ? 7 * 864e5 : m ? m[1] * { minute: 6e4, hour: 36e5, day: 864e5 }[m[2]] : null;
}
function subscriptionName(id, plan) {
  const brand = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Antigravity' }[id];
  if (!brand || !plan) return brand || harnessName(id);
  return plan.toLowerCase().startsWith(brand.toLowerCase()) ? plan : `${brand} ${plan}`;
}
function usageGroup(harness, live) {
  const card = h('section', 'subcard usage-group');
  card.dataset.harness = harness;
  const head = h('div', 'usage-head'), who = h('div', 'usage-who');
  who.append(mark(harness), h('span', 'usage-name', subscriptionName(harness, live?.plan)));
  head.append(who);
  card.append(head);
  const windows = live?.windows ?? [];
  if (!windows.length) {
    card.append(h('p', 'usage-empty', 'No numbers yet'));
  } else {
    const bars = h('div', 'usage-bars');
    const now = Date.now();
    for (const w of windows) {
      const left = leftOf(w), low = left < 20, hit = w.used >= 1;
      const row = h('div', `usage-row${low ? ' high' : ''}`);
      row.dataset.harness = harness;
      row.dataset.window = w.name;
      const top = h('div', 'usage-row-head'), right = h('div', 'usage-row-right');
      top.append(h('span', 'usage-win', w.name));
      if (hit && w.resets) right.append(h('span', 'usage-reset', `Continues ${when(w.resets)}`));
      else if (w.resets) right.append(h('span', 'usage-reset', `Resets ${when(w.resets)}`));
      right.append(h('b', 'usage-pct', `${left}%`));
      top.append(right);
      const track = h('div', 'usage-track'), fill = h('div', 'usage-fill');
      fill.style.width = `${left}%`;
      track.append(fill);
      const span = w.resets > now ? spanOf(w.name) : null;
      if (span) {
        const pace = Math.max(0, Math.min(1, (w.resets - now) / span));
        if (pace > 0.02 && pace < 0.98) {
          const tick = h('span', 'usage-pace');
          tick.style.left = `${(pace * 100).toFixed(1)}%`;
          tick.title = `Linear pace · ${Math.round(pace * 100)}% of window left`;
          track.append(tick);
        }
      }
      row.append(top, track);
      bars.append(row);
    }
    card.append(bars);
  }
  const meta = [];
  const rc = live?.resetCredits;
  if (rc?.available > 0) {
    const soonest = (rc.items ?? []).map(c => c.expires).filter(Boolean).sort((a, b) => a - b)[0];
    meta.push(`${rc.available === 1 ? '1 reset saved' : `${rc.available} resets saved`}${soonest ? ` · expires ${expiresWhen(soonest)}` : ''}`);
  }
  if (live && Date.now() - live.t > 600_000) meta.push(`Updated ${ago(live.t)} ago`);
  if (meta.length) card.append(h('p', 'usage-meta', meta.join(' · ')));
  return card;
}
function usageDetail() {
  const limits = [...limitsOf()].filter(([harness]) => harness !== 'pi');
  if (!limits.length) return [h('p', 'hint', 'No signed-in agents yet.')];
  return limits.map(([harness, live]) => usageGroup(harness, live));
}
// Usage, built once and kept warm off the tap frame: drawn again only when what it shows has changed, and refreshed
// over the wire only after the expand animation has settled so tapping Usage has zero DOM or network work on frame 0.
let usageView = null, usageWarmTimer = 0;
function usageWarm() {
  clearTimeout(usageWarmTimer);
  usageWarmTimer = setTimeout(() => { usagePanel().draw(); }, 60);
}
function usagePanel() {
  if (usageView) return usageView;
  const el = h('div', 'usage-card');
  let sig = '', fetchTimer = 0;
  const draw = () => {
    const next = JSON.stringify([[...limitsOf()], Math.floor(Date.now() / 60_000)]);
    if (next === sig) return;
    sig = next;
    el.replaceChildren(...usageDetail());
  };
  const opened = () => {
    draw();
    clearTimeout(fetchTimer);
    fetchTimer = setTimeout(() => {
      if (state.page !== 'usage') return;
      fetch('/limits', { headers: auth }).then(r => r.ok ? r.json() : null).then(d => {
        if (!d || typeof d !== 'object') return;
        for (const [h, live] of Object.entries(d)) {
          if (!live || (!live.windows?.length && !(live.resetCredits?.available > 0))) continue;
          state.limits[h] = { ...live, plan: live.plan ?? state.limits[h]?.plan ?? null };
        }
        drawUsage(); draw();
      }).catch(() => {});
    }, 320);
  };
  usageView = { title: 'Usage', el, draw, opened };
  return usageView;
}
// Apps: the person's own, from apps.json in their data folder (see server.mjs). A program runs on the computer
// itself, so it is offered only in the desk app on that computer.
async function launch(app) {
  const r = await fetch('/launch', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ app }) }).then(r => r.json(), () => null);
  flash(r?.error ?? (r ? 'Opening…' : 'Offline: try again once it is back.'));
}
let appsCache = store.get('apps', []), appsLoaded = false;
const appIconSrc = a => a.icon ? `/apps/${encodeURIComponent(a.icon)}` : '/app-default.svg';
function appIconEl(a) {
  const icon = String(a?.icon || '');
  if (!icon || /\.svg$/i.test(icon)) {
    const el = h('span', 'app-ico');
    el.style.setProperty('--app-i', `url("${icon ? appIconSrc(a) : '/app-default.svg'}")`);
    return el;
  }
  return Object.assign(h('img'), { src: appIconSrc(a), alt: '', decoding: 'async' });
}
// The rail's Apps is there only when there is an app.
function syncDockSlots() { $('apps').hidden = appsLoaded && !visibleApps(appsCache).length; }
async function loadApps() {
  const fresh = await fetch('/apps', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  appsLoaded = true;
  if (!fresh) { syncDockSlots(); return appsCache; }
  appsCache = fresh;
  store.set('apps', fresh);
  for (const a of fresh) if (a.icon) new Image().src = appIconSrc(a);
  syncDockSlots();
  buildDrum();
  return appsCache;
}
function appFor(url) {
  try {
    const u = new URL(url);
    return appsCache.find(a => {
      if (!a.url) return false;
      try {
        const b = new URL(a.url, location.origin), p = b.pathname.replace(/\/+$/, '');
        return u.origin === b.origin && (!p || u.pathname === p || u.pathname.startsWith(`${p}/`));
      } catch { return false; }
    }) ?? null;
  } catch { return null; }
}
loadApps();
function visibleApps(list) {
  const here = shell?.kind === 'electron' && ['127.0.0.1', 'localhost'].includes(location.hostname);
  return list.filter(a => a.card || a.url || (a.program && here));
}
function launchOrOpenApp(a) {
  if (a.card) return openAppCard(a);
  closeSheet();
  return a.url ? openApp(a.name, a.url, a) : launch(a.name);
}
function renderAppGrid(list) {
  const apps = visibleApps(list);
  if (!apps.length) return h('p', 'hint', 'No apps yet. An agent can add one to apps.json in your data folder.');
  const grid = h('div', 'app-grid');
  grid.append(...apps.map(a => {
    const b = h('button');
    b.append(appIconEl(a), h('span', null, a.name));
    b.onclick = () => launchOrOpenApp(a);
    return b;
  }));
  return grid;
}
// Native app card renderer: fetches live JSON from a PC route (`app.card`) into blank's own morph container
// (just like Usage and Settings) without opening a separate web page or iframe.
const appCards = new Map();
function appCardRing(r) {
  const max = Number(r.max) || 100, val = r.value == null ? null : Math.max(0, Math.min(max, Number(r.value)));
  const rad = 37, c = 2 * Math.PI * rad, pct = val == null ? 0 : val / max;
  const tone = ['ok', 'warn', 'low', 'accent', 'deep', 'muted'].includes(r.tone) ? `tone-${r.tone}` : 'tone-accent';
  const wrap = h('div', 'rg-wrap');
  wrap.innerHTML = `<svg viewBox="0 0 88 88" aria-hidden="true"><circle class="tr" cx="44" cy="44" r="${rad}"${r.dashed ? ' stroke-dasharray="4 4"' : ''}/>${
    val != null ? `<circle class="${tone}" cx="44" cy="44" r="${rad}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct)).toFixed(1)}"/>` : ''}</svg>`;
  wrap.append(h('span', `app-ring-val${val == null ? ' muted' : ''}`, r.display ?? (val == null ? '—' : String(Math.round(val)))));
  const el = h('div', 'rg');
  el.append(wrap, h('span', 'rg-name', r.label || ''));
  if (r.detail) el.append(h('span', 'rg-sub', r.detail));
  if (r.sub) el.append(h('span', 'rg-sub', r.sub));
  return el;
}
function appCardPanel(app) {
  if (appCards.has(app.name)) return appCards.get(app.name);
  const el = h('div', 'app-card');
  let currentUrl = app.card, data = null, calm = 0, busy = false;
  const runAction = async (act, btn) => {
    if (act.copy) {
      try { await navigator.clipboard.writeText(act.copy); } catch {}
      flash(act.copied || 'Copied.');
      return;
    }
    if (act.open?.url) {
      const target = new URL(act.open.url, location.origin).href;
      closeSheet();
      openApp(act.open.title || app.name, target, { frame: act.open.frame ?? app.frame, full: Boolean(act.open.full) });
      return;
    }
    if (act.href) {
      const target = new URL(act.href, location.origin).href;
      if (act.href.startsWith('sms:') || act.href.startsWith('mailto:')) { location.href = act.href; return; }
      if (app.frame && new URL(target).origin === location.origin) { closeSheet(); openApp(app.name, target, app); return; }
      window.open(target, '_blank', 'noopener');
      return;
    }
    if (act.get) {
      currentUrl = act.get;
      await refresh(true);
      return;
    }
    if (act.bridge) {
      const [obj, fn] = String(act.bridge).split('.');
      const target = globalThis[obj];
      if (target && typeof target[fn] === 'function') {
        try {
          if (btn) { btn.disabled = true; btn.textContent = act.busy || 'Working…'; }
          const reset = () => { if (btn) { btn.disabled = false; btn.textContent = act.label; } };
          let fallback = setTimeout(() => { reset(); refresh(true); }, 15000);
          if (act.bridgeEvent) {
            globalThis[act.bridgeEvent] = ev => {
              if (!ev) return;
              clearTimeout(fallback);
              reset();
              if (ev.result?.error) flash(ev.result.error);
              else if (ev.result?.ok && act.done) flash(act.done);
              refresh(true);
            };
          }
          const args = Array.isArray(act.bridgeArgs) ? act.bridgeArgs : [];
          target[fn](...args);
          flash(act.pending || 'Working…');
          return;
        } catch {}
      }
    }
    if (act.post) {
      if (btn) { btn.disabled = true; btn.textContent = act.busy || 'Working…'; }
      try {
        const r = await fetch(act.post, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(act.body ?? {}) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
        if (out.card) { data = out.card; currentUrl = app.card; draw(); said(); }
        else await refresh(true);
        if (out.message || act.done) flash(out.message || act.done);
      } catch (e) { flash(e.message || 'Action failed.'); }
      finally { if (btn) { btn.disabled = false; btn.textContent = act.label; } }
    }
  };
  const makeBtn = act => {
    const b = h('button', `app-btn${act.primary ? ' primary' : ''}${act.active ? ' active' : ''}`, act.label || '');
    b.type = 'button';
    b.onclick = () => runAction(act, b);
    return b;
  };
  const draw = () => {
    if (!data) { el.replaceChildren(h('p', 'hint', 'Loading…')); return; }
    if (data.error && !data.rings && !data.stats && !data.list) { el.replaceChildren(h('p', 'hint', data.error)); return; }
    const nodes = [];
    if (data.status || data.actions?.length) {
      const top = h('div', 'app-card-top');
      if (data.status) {
        const st = h('span', 'app-status');
        if (data.dot) st.append(h('span', `app-dot ${data.dot}`));
        st.append(h('span', null, data.status));
        top.append(st);
      }
      if (data.actions?.length) {
        const acts = h('div', 'app-actions');
        acts.append(...data.actions.map(makeBtn));
        top.append(acts);
      }
      nodes.push(top);
    }
    if (data.banner) nodes.push(h('p', 'app-note warn', data.banner));
    if (data.rings?.length) {
      const rings = h('div', 'rings');
      rings.append(...data.rings.map(appCardRing));
      nodes.push(rings);
    }
    if (data.note) nodes.push(h('p', 'app-note', data.note));
    if (data.stats?.length) {
      const grid = h('div', `app-stats${data.stats.length === 3 ? ' cols-3' : ''}`);
      for (const s of data.stats) {
        const box = h('div', 'app-stat');
        box.append(h('b', null, String(s.value ?? '—')), h('span', null, s.label || ''));
        grid.append(box);
      }
      nodes.push(grid);
    }
    if (data.chips?.length) {
      const strip = h('div', 'app-chips');
      for (const ch of data.chips) {
        const chip = ch.get || ch.post ? h('button', `app-chip${ch.active ? ' active' : ''}`) : h('span', `app-chip${ch.active ? ' active' : ''}`);
        if (chip.tagName === 'BUTTON') { chip.type = 'button'; chip.onclick = () => runAction(ch, chip); }
        if (ch.bold) chip.append(h('b', null, ch.bold));
        if (ch.label) chip.append(document.createTextNode(ch.bold ? ` ${ch.label}` : ch.label));
        strip.append(chip);
      }
      nodes.push(strip);
    }
    if (data.body) {
      const box = h('div', 'app-body');
      const parts = String(data.body).split(/(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'\])}])/g);
      for (let i = 0; i < parts.length; i++) {
        if (i % 2 === 1) {
          const a = Object.assign(h('a', 'app-link', parts[i]), { href: parts[i], target: '_blank', rel: 'noopener' });
          box.append(a);
        } else if (parts[i]) {
          box.append(document.createTextNode(parts[i]));
        }
      }
      nodes.push(box);
    }
    if (data.form) {
      const f = h('form', 'app-form');
      const inputs = {};
      for (const fld of data.form.fields || []) {
        const ctrl = fld.type === 'textarea'
          ? Object.assign(h('textarea', 'app-input'), { name: fld.name, placeholder: fld.placeholder || '', rows: fld.rows || 4, value: fld.value || '' })
          : Object.assign(h('input', 'app-input'), { type: fld.type || 'text', name: fld.name, placeholder: fld.placeholder || '', value: fld.value || '' });
        if (fld.required) ctrl.required = true;
        inputs[fld.name] = ctrl;
        if (fld.label) {
          const wrap = h('label', 'app-field');
          wrap.append(h('span', null, fld.label), ctrl);
          f.append(wrap);
        } else f.append(ctrl);
      }
      const bar = h('div', 'app-actions');
      const submit = h('button', 'app-btn primary', data.form.submit || 'Send');
      submit.type = 'submit';
      bar.append(submit);
      if (data.form.cancel) bar.append(makeBtn({ label: 'Cancel', get: data.form.cancel }));
      f.append(bar);
      f.onsubmit = async e => {
        e.preventDefault();
        const body = { ...(data.form.hidden || {}) };
        for (const [k, c] of Object.entries(inputs)) body[k] = c.value;
        await runAction({ post: data.form.post, body, busy: data.form.busy || 'Sending…', done: data.form.done || 'Sent.', label: data.form.submit || 'Send' }, submit);
      };
      nodes.push(f);
    }
    if (data.bars?.rows?.length) {
      const sec = h('section', 'app-sec');
      if (data.bars.title) sec.append(h('h3', 'app-sec-head', data.bars.title));
      const bars = h('div', 'app-bars');
      for (const row of data.bars.rows) {
        const r = h('div', 'app-bar-row');
        r.append(h('span', null, row.label || ''), h('span', 'app-row-right', row.value || ''));
        const tr = h('div', 'app-bar-track'), fill = h('div', 'app-bar-fill');
        fill.style.width = `${Math.max(0, Math.min(100, Number(row.pct) || 0))}%`;
        tr.append(fill); r.append(tr); bars.append(r);
      }
      sec.append(bars); nodes.push(sec);
    }
    if (data.list) {
      const sec = h('section', 'app-sec');
      if (data.list.title) sec.append(h('h3', 'app-sec-head', data.list.title));
      const items = data.list.items || [];
      if (!items.length) {
        sec.append(h('p', 'hint', data.list.empty || 'Nothing here yet.'));
      } else {
        const list = h('div', 'app-list');
        for (const it of items) {
          const tapAction = it.open?.url ? { open: it.open } : it.get ? { get: it.get } : null;
          const row = h('article', `app-row${tapAction ? ' tap' : ''}`);
          if (tapAction) {
            row.tabIndex = 0;
            row.onclick = e => { if (!e.target.closest('a,button,audio,input,textarea')) runAction(tapAction, row); };
            row.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); runAction(tapAction, row); } };
          }
          const top = h('div', 'app-row-top');
          const titleEl = it.href ? Object.assign(h('a', 'app-row-title', it.title || ''), { href: it.href }) : h('span', 'app-row-title', it.title || '');
          top.append(titleEl);
          if (it.right) top.append(h('span', 'app-row-right', it.right));
          if (it.thumb) {
            const media = h('div', 'app-row-media'), body = h('div', 'app-row-body');
            media.append(Object.assign(h('img', 'app-row-thumb'), { src: it.thumb, alt: '', loading: 'lazy', decoding: 'async' }));
            body.append(top);
            if (it.meta) body.append(h('div', 'app-row-meta', it.meta));
            media.append(body);
            if (it.actions?.length) {
              const acts = h('div', 'app-actions');
              acts.append(...it.actions.map(makeBtn));
              media.append(acts);
            }
            row.append(media);
          } else {
            row.append(top);
            if (it.meta) row.append(h('div', 'app-row-meta', it.meta));
            if (it.actions?.length) {
              const acts = h('div', 'app-actions');
              acts.append(...it.actions.map(makeBtn));
              row.append(acts);
            }
          }
          if (it.pills?.length) {
            const ps = h('div', 'app-pills');
            for (const p of it.pills) ps.append(h('span', `app-pill${p.tone ? ` ${p.tone}` : ''}`, p.text || ''));
            row.append(ps);
          }
          if (it.callout) {
            const c = h('div', `app-callout${it.callout.soon ? ' soon' : ''}`);
            if (it.callout.title) c.append(h('div', 'app-callout-title', it.callout.title));
            if (it.callout.sub) c.append(h('div', 'app-callout-sub', it.callout.sub));
            if (it.callout.actions?.length) {
              const a = h('div', 'app-actions');
              a.append(...it.callout.actions.map(makeBtn));
              c.append(a);
            }
            if (it.callout.audio?.length) {
              for (const rec of it.callout.audio) {
                const wrap = h('div', 'app-audio');
                const au = Object.assign(h('audio'), { controls: true, preload: 'none', src: rec.src });
                wrap.append(au);
                if (rec.meta) wrap.append(h('span', null, rec.meta));
                c.append(wrap);
              }
            }
            row.append(c);
          }
          if (it.actions?.length) {
            const a = h('div', 'app-actions');
            a.append(...it.actions.map(makeBtn));
            row.append(a);
          }
          list.append(row);
        }
        sec.append(list);
      }
      nodes.push(sec);
    }
    if (data.footer) nodes.push(h('p', 'app-foot', data.footer));
    el.replaceChildren(...nodes);
  };
  const said = () => { if (currentUrl === app.card) view.onData?.(data); };
  const refresh = async (immediate = false) => {
    if (busy) return;
    busy = true;
    try {
      const r = await fetch(currentUrl, { headers: auth, cache: 'no-store' });
      const next = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      const apply = () => { data = next; draw(); said(); };
      const wait = immediate ? 0 : Math.max(0, calm - Date.now());
      if (wait) setTimeout(apply, wait); else apply();
    } catch {
      data = { error: 'Could not reach the computer.' };
      draw(); said();
    } finally { busy = false; }
  };
  const opened = () => {
    calm = Date.now() + 550;
    draw();
    refresh(false);
  };
  // rest(): back to the card's first page, read again quietly (what the drum's card shows is that page).
  const rest = () => { currentUrl = app.card; return refresh(true); };
  const view = { title: app.name, el, opened, refresh, rest };
  appCards.set(app.name, view);
  return view;
}
function openAppCard(app) {
  if (home()) { closeSheet(); return openPage(`app:${app.name}`); }
  const view = appCardPanel(app);
  sheet(app.name, [view.el]);
  view.opened();
}
function appGrid() {
  const snap = JSON.stringify(appsCache);
  const el = renderAppGrid(appsCache);
  loadApps().then(fresh => {
    if (el.isConnected && JSON.stringify(fresh) !== snap) el.replaceWith(renderAppGrid(fresh));
  });
  return el;
}
// An app opens like an installed one: on the desk floating beside the chat like the browser, with no address bar,
// back or reload; its name, full screen and a close. Its own web view, apart from the browser's (with the same
// session, so a sign-in in one holds in the other). On the phone in the
// panel's one web view, full screen like the browser.
// A plain browser tab has no web view of its own to give it (Gmail and the rest refuse to be framed): a new tab.
function openApp(name, url, opts = {}) {
  const full = Boolean(opts?.full), useFrame = Boolean(opts?.frame);
  const resolved = new URL(url, location.origin).href;
  if (useFrame && shell?.kind !== 'android') {
    const f = h('iframe');
    f.allow = 'pointer-lock; fullscreen; autoplay; gamepad; microphone';
    f.src = resolved;
    web.el = f;
    web.el.key = `app:${name}`;
    return fill(f, { app: true, full });
  }
  if (!['electron', 'android'].includes(shell?.kind)) return window.open(resolved, '_blank', 'noopener');
  web.el = webView(resolved);
  web.el.key = `app:${name}`;
  fill(web.el, { app: true, full });
}
function openApps() { sheet('Apps', [appGrid()]); }
function openUsage() {
  if (home()) return openPage('usage');
  const view = usagePanel();
  sheet('Usage', [view.el]);
  view.opened();
}
// In a thread, the left dock's icons open a sheet; at home each of these is a card on the drum.
$('apps').onclick = openApps;
$('usage').onclick = openUsage;

// The keyboard covers the page rather than shrinking it (the Android shell):
// the page fits itself to what is visible.
const vv = globalThis.visualViewport;
// Written only when it changed: the viewport's scroll fires on every frame of a scroll, and a write to the root
// restyles the whole page.
let viewport = '', fullVvH = 0, kbWasOpen = false;
const fitViewport = () => {
  const next = `${vv.height}/${vv.offsetTop}`;
  if (next === viewport) return;
  viewport = next;
  if (vv.height > fullVvH) fullVvH = vv.height;
  document.documentElement.style.setProperty('--app-h', `${vv.height}px`);
  document.documentElement.style.setProperty('--app-top', `${vv.offsetTop}px`);
  // On Android WebView, dismissing the soft keyboard restores visualViewport.height without always blurring #text.
  // Detect that transition so the input bar smoothly collapses back into the dock-twin pill when empty.
  if (!home() && $('composer').classList.contains('open')) {
    if (fullVvH - vv.height > 120) kbWasOpen = true;
    else if (kbWasOpen && fullVvH - vv.height < 80) {
      kbWasOpen = false;
      if (!$('text').value.trim() && !attachments.length) {
        $('text').blur();
        openField(false);
      }
    }
  } else {
    kbWasOpen = false;
  }
  settle();
};
if (vv) {
  vv.addEventListener('resize', fitViewport);
  vv.addEventListener('scroll', fitViewport);
  addEventListener('orientationchange', () => { fullVvH = 0; kbWasOpen = false; });
  fitViewport();
}

globalThis.blank = { state, web, outbox: () => outbox, queue }; // for the proofs: gaps counted, what waits
// A tapped notification (the phone's shell) enters its thread or opens an app directly (app:<name>).
globalThis.blankOpen = id => {
  if (typeof id === 'string' && id.startsWith('app:')) {
    const want = id.slice(4).toLowerCase();
    return loadApps().then(list => {
      const a = list.find(x => x.name?.toLowerCase() === want && (x.card || x.url));
      if (a) { closeSheet(); if (a.card) openAppCard(a); else openApp(a.name, a.url, a); }
    });
  }
  return openThread(id);
};
// ---- home: the drum, and the page a card opens into ----
// Home is one wheel of cards of one size, Threads in the middle and the rest spread above and below it. The wheel is
// one number (which card is in the middle, as a fraction while it turns): a finger moves it one to one, a release
// carries it on and a critically damped spring settles it on a card; each frame only moves, scales and fades the
// cards (never tilts them). A tap on the card in the middle steps into its page; back returns to the drum at that card.
function haptic(kind) {
  try {
    if (shell?.haptic) return void shell.haptic(kind);
    navigator.vibrate?.(kind === 'open' ? 6 : 2);
  } catch {}
}
// Which cards are on the drum is this device's own choice (Settings, Cards); until chosen, an app's card is there
// when apps.json marks it "widget": true.
function drumChoices() {
  const chosen = store.get('drum', {});
  return [
    ...visibleApps(appsCache).filter(a => a.card).map(a => ({ key: `app:${a.name}`, name: a.name, app: a, on: chosen[`app:${a.name}`] ?? Boolean(a.widget) })),
    { key: 'usage', name: 'Usage', icon: 'usage', on: chosen.usage ?? true },
    { key: 'browser', name: 'Browser', icon: 'sites', on: chosen.browser ?? true },
  ];
}
function drumIcon(c) {
  if (c.app) return appIconEl(c.app);
  const el = h('span', `icon ${c.icon}`);
  if (c.icon === 'usage') el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25" opacity="0.4"/><path d="M12 3.75a8.25 8.25 0 0 1 7.1 12.45"/></svg>';
  return el;
}
function drumSwitch(c, then) {
  const b = h('button', `sw${c.on ? ' on' : ''}`);
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(c.on));
  b.setAttribute('aria-label', `${c.name} on the drum`);
  b.append(h('i'));
  b.onclick = e => {
    e.stopPropagation();
    store.set('drum', { ...store.get('drum', {}), [c.key]: !c.on });
    buildDrum();
    then?.();
  };
  return b;
}
const drum = { cards: [], at: -1, key: 'threads', pos: 0, to: 0, vel: 0, raf: 0, h: 252, slot: 264, sig: '', read: 0, noClick: false };
let drumThreads = { busy: [], shelf: [], waiting: [] };
// One line of a card: what leads it, its words, quieter words, and what stands at its end.
function drumLine(lead, a, b, end, go) {
  const el = h(go ? 'button' : 'div', 'ln');
  if (go) { el.type = 'button'; el.onclick = e => { e.stopPropagation(); haptic('open'); go(); }; }
  if (lead) { const l = h('span', 'ln-lead'); l.append(lead); el.append(l); }
  el.append(h('span', 'ln-a', a));
  el.append(h('span', 'ln-b', b || ''));
  if (end) { const t = h('span', 'ln-t'); t.append(...[].concat(end)); el.append(t); }
  return el;
}
function drumSay(card, text, dot) {
  card.sum.replaceChildren(...(dot ? [h('span', `app-dot ${dot}`)] : []), ...(text ? [h('span', null, text)] : []));
}
function drumCard(key, name, icon, open) {
  const el = h('article', 'dc'), lift = h('span', 'dc-lift'), head = h('header', 'dc-head'), lead = h('span', 'dc-lead'), nameEl = h('span', 'dc-name', name), sum = h('span', 'dc-sum'), acts = h('span', 'dc-acts'), body = h('div', 'dc-in');
  el.dataset.key = key;
  el.tabIndex = -1;
  el.setAttribute('role', 'link');
  el.setAttribute('aria-label', name);
  if (icon) lead.append(icon);
  head.append(lead, nameEl, sum, acts);
  el.append(lift, head, body);
  const card = { key, el, lift, lead, nameEl, sum, acts, body, open, draw: () => {} };
  // A card off the middle rolls to it; the one in the middle opens, if it opens as a whole at all.
  el.onclick = () => {
    const i = drum.cards.indexOf(card);
    if (i !== drum.at) return rollDrum(i);
    if (!open) return;
    haptic('open');
    morph(open);
  };
  return card;
}
function threadsCard() {
  // The card itself opens nothing: each line is one thread, the plus a new one, the small list button the rest.
  const card = drumCard('threads', 'Threads', null, state.stateMode ? () => openThread('one') : null);
  if (!state.stateMode) card.el.removeAttribute('role');
  const btn = (cls, label, go) => { const b = h('button', `icon ${cls}`); b.type = 'button'; b.setAttribute('aria-label', label); b.onclick = e => { e.stopPropagation(); haptic('open'); go(); }; return b; };
  const add = btn('plus dc-add', 'New thread', () => {
    if (Array.isArray(state.harnesses) && !state.harnesses.length) return welcome(true);
    const list = harnessChoices();
    if (list.length === 1) return morph(() => openFresh(list[0]));
    history.pushState({ choose: true }, '');
    chooseThread(true);
  });
  const all = btn('replies-ico dc-more', 'All threads', () => morph(() => openPage('threads')));
  const cancel = btn('close dc-more', 'Back to threads', () => history.back());
  const list = card.body, pick = h('div', 'dc-in dc-pick');
  pick.inert = true;
  card.el.append(pick);
  // Which harness: the same choices the sheet gives, here in the card's own place. The step of history under it goes
  // with the choice, so Back out of the new thread lands on the list.
  card.choose = on => {
    card.el.classList.toggle('choosing', on);
    list.inert = on; pick.inert = !on;
    if (on) {
      pick.replaceChildren(...harnessChoices().map(id => drumLine(mark(id), harnessName(id), '', h('span', 'icon forward'), () => { history.replaceState(null, ''); chooseThread(false, true); morph(() => openFresh(id)); })));
      pick.scrollTop = 0;
    }
    card.draw();
  };
  card.draw = () => {
    if (drum.choosing) {
      card.lead.replaceChildren();
      card.nameEl.textContent = 'New thread';
      drumSay(card, '');
      card.acts.replaceChildren(cancel);
      return;
    }
    const { busy, shelf, waiting } = drumThreads, every = [...busy, ...shelf];
    // Let an actual question take priority over a stopped run, even from a child thread.
    const first = waiting.find(q => !q.stop) ?? waiting[0];
    const preview = first && (first.question || ({ signin: 'Sign in to continue', limit: 'Usage limit reached', failed: 'Run failed' })[first.stop] || 'Run interrupted');
    if (state.stateMode && !first) {
      const one = thread('one');
      card.lead.replaceChildren(mark('pi'));
      card.nameEl.textContent = one?.title || 'One';
      drumSay(card, one?.busy ? 'Working' : '', one?.busy ? 'accent' : null);
      card.acts.replaceChildren();
      const say = h('p', 'dc-say', one?.busy ? (one.doing?.text || 'Working…') : (one?.last?.text?.replace(/\s+/g, ' ') || 'One conversation that holds everything. Tap to step in.'));
      card.body.replaceChildren(say);
      return;
    }
    card.lead.replaceChildren(...[...new Set(every.map(t => t.harness))].slice(0, 3).map(id => mark(id)));
    card.nameEl.textContent = every.length ? `${every.length} ${every.length === 1 ? 'thread' : 'threads'}` : 'Threads';
    const fresh = shelf.filter(t => newestSeq(t) > (seen[t.id] ?? 0)).length;
    if (first) drumSay(card, `${waiting.length} waiting`, 'accent');
    else if (busy.length) drumSay(card, `${busy.length} working`, 'accent');
    else drumSay(card, fresh ? `${fresh} new` : '', fresh ? 'deep' : null);
    const more = first || every.length > 4 || state.threads.some(t => !t.archived && t.asked.some(q => q.offer));
    card.acts.replaceChildren(...(more ? [all] : []), add);
    if (!every.length && !first) return card.body.replaceChildren(h('p', 'dc-say', 'Nothing here yet. Press plus to start a thread.'));
    const lines = [];
    if (first) {
      const row = drumLine(mark(first.harness), preview, '', h('span', 'icon forward'), () => morph(() => openThread(first.thread, first.seq)));
      row.classList.add('ln-question');
      row.querySelector('.ln-a').prepend(h('small', null, first.title || 'New thread'));
      lines.push(row);
    }
    const rest = every.filter(t => t.id !== first?.thread);
    lines.push(...rest.slice(0, first ? 2 : 4).map(t => {
      const needs = t.asked.filter(q => !q.offer).length + (t.blocked || ((t.interrupted || interruptedKids(t.id).length > 0) && !t.busy) ? 1 : 0);
      const end = [];
      if (!busy.includes(t)) end.push(h('span', 'ln-when', ago(t.last?.t ?? t.created)));
      end.push(needs ? h('span', 'asked', String(needs)) : busy.includes(t) ? h('span', 'pulse') : h('span', `dot${newestSeq(t) > (seen[t.id] ?? 0) ? '' : ' off'}`));
      const line = drumLine(mark(t.harness), t.title || 'New thread', '', end, () => morph(() => openThread(t.id)));
      // An idle thread is put away with a sideways swipe; the drum keeps to up and down.
      if (!busy.includes(t)) { line.classList.add('ln-swipe'); swipeAway(line, t, () => !drum.drag?.moved); }
      return line;
    }));
    card.body.replaceChildren(...lines);
  };
  return card;
}
// An app's card, in a few lines: its numbers large, then the top of its list.
function appCard(c) {
  const card = drumCard(c.key, c.name, drumIcon(c), () => openPage(c.key)), view = appCardPanel(c.app);
  card.body.replaceChildren(h('p', 'dc-say', 'Loading…'));
  view.onData = d => {
    if (!d) return;
    const down = d.error && !d.status && !d.stats && !d.list && !d.rings;
    drumSay(card, down ? 'Not reachable' : String(d.summary ?? String(d.status ?? '').split(' · ')[0] ?? ''), down ? 'low' : d.dot);
    if (down) return card.body.replaceChildren(h('p', 'dc-say', d.error));
    const nodes = [], figures = (d.stats?.length ? d.stats.map(x => [x.value, x.label]) : (d.rings ?? []).map(r => [r.display ?? (r.value == null ? '—' : Math.round(r.value)), r.label])).slice(0, 3);
    if (figures.length) {
      const nums = h('div', 'nums');
      for (const [value, label] of figures) { const n = h('div'); n.append(h('b', null, String(value ?? '—')), h('span', null, String(label ?? '').toLowerCase())); nums.append(n); }
      nodes.push(nums);
    }
    const items = (d.list?.items ?? []).slice(0, figures.length ? 3 : 4);
    if (items.length) {
      const rows = h('div', 'dc-rows');
      rows.append(...items.map(it => drumLine(null, it.title || '', String(it.meta ?? '').split(' · ')[0], it.right ? h('span', 'ln-when', it.right) : null)));
      nodes.push(rows);
    }
    if (!nodes.length) nodes.push(h('p', 'dc-say', String(d.note ?? d.body ?? d.list?.empty ?? d.footer ?? '')));
    card.body.replaceChildren(...nodes);
  };
  card.read = () => view.rest();
  return card;
}
function usageCard(c) {
  const card = drumCard(c.key, c.name, drumIcon(c), () => openPage('usage'));
  card.draw = () => {
    const rows = [...limitsOf()].filter(([id, l]) => id !== 'pi' && l?.windows.length).slice(0, 3);
    if (!rows.length) { drumSay(card, ''); return card.body.replaceChildren(h('p', 'dc-say', 'No numbers yet. They arrive with the first turn of each agent.')); }
    // The week is what the drum shows, one line an agent (the longest window where there is no weekly one); the
    // shorter windows are on the Usage page.
    const week = l => [...l.windows].sort((a, b) => (/^week/i.test(b.name) - /^week/i.test(a.name)) || ((spanOf(b.name) ?? 0) - (spanOf(a.name) ?? 0)))[0];
    drumSay(card, rows.every(([, l]) => /^week/i.test(week(l).name)) ? 'This week' : '');
    card.body.replaceChildren(...rows.map(([id, l]) => {
      const w = week(l), left = leftOf(w);
      const el = h('div', `use${left < 20 ? ' high' : ''}`), name = h('span', 'use-a', subscriptionName(id, l.plan)), bar = h('div', 'use-bar'), fill = h('i');
      name.append(h('span', null, w.name));
      fill.style.width = `${left}%`;
      bar.append(fill);
      el.append(mark(id), name, h('span', 'use-p', `${left}% left`), bar);
      return el;
    }));
  };
  return card;
}
// The browser's open tabs, the one in view first; a line opens the browser on that tab, the plus on a new one.
function browserCard(c) {
  const card = drumCard(c.key, c.name, drumIcon(c), () => openBrowser());
  const add = h('button', 'icon plus dc-add');
  add.type = 'button';
  add.setAttribute('aria-label', 'New tab');
  add.onclick = e => { e.stopPropagation(); haptic('open'); morph(() => openBrowser(undefined, { newTab: true })); };
  card.acts.replaceChildren(add);
  card.draw = () => {
    const tabs = web.tabs.filter(t => t.url && t.url !== 'about:blank').sort((a, b) => (b === web.activeTab) - (a === web.activeTab));
    drumSay(card, tabs.length ? `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}` : '');
    if (!tabs.length) return card.body.replaceChildren(drumLine(null, 'No open tabs', '', [h('span', 'ln-when', 'Open browser'), h('span', 'icon forward')], () => morph(() => openBrowser())));
    card.body.replaceChildren(...tabs.slice(0, 4).map(t => {
      const named = t.title && t.title !== 'about:blank';
      return drumLine(null, named ? t.title : formatHost(t.url), '', named ? h('span', 'ln-when', formatHost(t.url)) : null, () => morph(() => { openBrowser(); activateTab(t.id); }));
    }));
  };
  return card;
}
function openChoice(c) {
  haptic('open');
  if (c.key === 'browser') return openBrowser();
  openPage(c.key);
}
function widgetDrumLine(c) {
  const row = h('div', 'ln');
  const go = h('button', 'ln-go');
  go.type = 'button';
  const lead = h('span', 'ln-lead'); lead.append(drumIcon(c));
  go.append(lead, h('span', 'ln-a', c.name));
  go.onclick = e => { e.stopPropagation(); morph(() => openChoice(c)); };
  const tail = h('span', 'ln-t'); tail.append(drumSwitch(c));
  row.append(go, tail);
  return row;
}
function widgetsCard() {
  const card = drumCard('widgets', 'Panels', h('span', 'icon apps'), () => openPage('widgets'));
  const settings = h('button', 'icon cog');
  settings.type = 'button';
  settings.setAttribute('aria-label', 'Settings');
  settings.onclick = e => { e.stopPropagation(); haptic('open'); morph(() => openPage('settings')); };
  card.acts.append(settings);
  card.draw = () => {
    const choices = drumChoices();
    const active = choices.filter(c => c.on).length;
    drumSay(card, `${active} on`);
    card.body.replaceChildren(
      ...choices.slice(0, 3).map(widgetDrumLine),
      drumLine(h('span', 'icon apps'), `All ${choices.length} panels`, '', h('span', 'icon forward'), () => morph(() => openPage('widgets'))),
    );
  };
  return card;
}
let widgetsView = null;
function widgetsPanel() {
  if (widgetsView) return widgetsView;
  const el = h('div', 'settings-cards');
  const draw = () => {
    const choices = drumChoices(), other = visibleApps(appsCache).filter(a => !a.card);
    const toggles = h('div', 'sgroup');
    for (const c of choices) {
      const r = h('div', 'rowi'), go = h('button', 'widget-go');
      go.type = 'button';
      go.append(drumIcon(c), h('span', 'lab', c.name));
      go.onclick = () => morph(() => openChoice(c));
      r.append(go, drumSwitch(c, draw));
      toggles.append(r);
    }
    const open = other.length ? h('div', 'sgroup') : null;
    if (open) for (const a of other) {
      const b = h('button', 'rowi');
      b.type = 'button';
      b.append(appIconEl(a), h('span', 'lab', a.name), h('span', 'val', 'Open'), h('span', 'icon forward'));
      b.onclick = () => launchOrOpenApp(a);
      open.append(b);
    }
    el.replaceChildren(
      h('p', 'hint', 'Tap a panel to open it, or switch it on to keep it on your home drum.'),
      toggles,
      ...(open ? [h('p', 'hint', 'Other tools open from here.'), open] : []),
    );
  };
  draw();
  widgetsView = { title: 'Panels', el, opened: draw };
  return widgetsView;
}
function buildDrum() {
  const el = $('drum'), choices = drumChoices().filter(c => c.on);
  const sig = JSON.stringify([choices.map(c => [c.key, c.app]), state.stateMode]);
  if (sig === drum.sig) return drum.cards.find(c => c.key === 'widgets')?.draw();
  drum.sig = sig;
  for (const c of drum.cards) if (c.key.startsWith('app:')) { const v = appCards.get(c.key.slice(4)); if (v) v.onData = null; }
  // Threads in the middle; the rest go, nearest first, to whichever side holds fewer (Apps is the last one below).
  const above = [], below = [];
  for (const c of choices) {
    const card = c.app ? appCard(c) : c.key === 'usage' ? usageCard(c) : browserCard(c);
    if (above.length <= below.length) above.unshift(card); else below.push(card);
  }
  drum.cards = [...above, threadsCard(), ...below, widgetsCard()];
  el.replaceChildren(...drum.cards.map(c => c.el));
  $('drum-pips').replaceChildren(...drum.cards.map(() => h('i')));
  for (const c of drum.cards) { c.draw(); c.read?.(); }
  drum.read = Date.now();
  drum.at = -1;
  centreDrum();
}
function drawDrum(key) { drum.cards.find(c => c.key === key)?.draw(); }
// Where each card stands for the wheel's place: the middle one whole, its neighbours smaller, fainter and drawn in
// toward it, the ones past them all but gone. Only transform and opacity are written, so the compositor does the rest.
function drawWheel(quiet) {
  const { pos, h: hgt, slot } = drum;
  for (let i = 0; i < drum.cards.length; i++) {
    const c = drum.cards[i], d = i - pos, a = Math.abs(d);
    if (a > 2.7) { if (!c.away) { c.away = true; c.el.style.visibility = 'hidden'; } continue; }
    if (c.away) { c.away = false; c.el.style.visibility = ''; }
    const near = Math.min(a, 1), far = Math.max(0, Math.min(a - 1, 1));
    const scale = 1 - 0.12 * near - 0.1 * far;
    const y = Math.sign(d) * (a * slot - (1 - scale) * hgt / 2 - 46 * far);
    c.el.style.transform = `translate3d(0,${y.toFixed(2)}px,0) scale(${scale.toFixed(4)})`;
    c.el.style.opacity = (a <= 1 ? 1 - 0.44 * a : Math.max(0, 0.56 - 0.5 * (a - 1))).toFixed(3);
    c.lift.style.opacity = Math.max(0, 1 - a * 2.2).toFixed(3);
  }
  // The card nearest the middle is the live one; each time that changes there is one tick.
  const at = Math.max(0, Math.min(drum.cards.length - 1, Math.round(pos)));
  if (at === drum.at) return;
  if (drum.choosing && history.state?.choose) history.back();
  drum.at = at;
  drum.key = drum.cards[at].key;
  drum.cards.forEach((c, i) => { c.el.classList.toggle('at', i === at); c.el.setAttribute('aria-current', String(i === at)); });
  [...$('drum-pips').children].forEach((p, i) => p.classList.toggle('on', i === at));
  if (!quiet) haptic('tick');
}
const drumEnd = () => Math.max(0, drum.cards.length - 1);
// Past either end the wheel gives, a third as far as it is pulled.
const drumGive = x => x < 0 ? x * 0.32 : x > drumEnd() ? drumEnd() + (x - drumEnd()) * 0.32 : x;
function haltDrum() { cancelAnimationFrame(drum.raf); drum.raf = 0; }
// The spring: critically damped, so it arrives without a bounce (and carries a release's speed into the glide).
function spinDrum() {
  if (drum.raf) return;
  let last = performance.now();
  const K = 150, C = 2 * Math.sqrt(K);
  const frame = now => {
    let dt = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
    last = now;
    for (; dt > 0; dt -= 0.004) {
      const s = Math.min(dt, 0.004);
      drum.vel += (-K * (drum.pos - drum.to) - C * drum.vel) * s;
      drum.pos += drum.vel * s;
    }
    if (Math.abs(drum.pos - drum.to) < 0.0006 && Math.abs(drum.vel) < 0.006) { drum.pos = drum.to; drum.vel = 0; drum.raf = 0; return drawWheel(); }
    drawWheel();
    drum.raf = requestAnimationFrame(frame);
  };
  drum.raf = requestAnimationFrame(frame);
}
function rollDrum(i) {
  drum.to = Math.max(0, Math.min(drumEnd(), Math.round(i)));
  if (reduced() || (Math.abs(drum.pos - drum.to) < 0.0006 && Math.abs(drum.vel) < 0.006)) { haltDrum(); drum.pos = drum.to; drum.vel = 0; return drawWheel(true); }
  spinDrum();
}
// Puts the wheel on the card it was last on, at once (coming home, or after the cards changed).
function centreDrum() {
  const i = Math.max(0, drum.cards.findIndex(c => c.key === drum.key)), c = drum.cards[i]?.el;
  if (c?.offsetHeight) { drum.h = c.offsetHeight; drum.slot = drum.h + 12; }
  haltDrum();
  drum.pos = drum.to = i; drum.vel = 0;
  drawWheel(true);
}
new ResizeObserver(() => { if (home() && !state.page && !drum.drag) centreDrum(); }).observe($('drum'));
// A finger (or the mouse) on the wheel: it follows one to one once it has moved 8px (less is a tap, and goes to what
// was tapped); let go, it carries on by its speed and settles on a card.
$('drum').addEventListener('pointerdown', e => {
  if (e.button || drum.drag) return;
  const moving = Boolean(drum.raf) && Math.abs(drum.pos - drum.to) > 0.02;
  haltDrum();
  drum.vel = 0;
  drum.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, pos: drum.pos, t: e.timeStamp, moved: false, caught: moving, row: !moving && Boolean(e.target.closest?.('.dc.at .ln-swipe')) };
});
$('drum').addEventListener('pointermove', e => {
  const g = drum.drag;
  if (!g || e.pointerId !== g.id) return;
  if (!g.moved) {
    // One axis a gesture: sideways on a thread's line is that line's swipe, and the drum lets go of it whole.
    const dx = Math.abs(e.clientX - g.x), dy = Math.abs(e.clientY - g.y);
    if (g.row && dx > 10 && dx > dy) { drum.drag = null; return; }
    if (dy < 8) return;
    g.moved = true; g.y = e.clientY; g.t = e.timeStamp;
    try { $('drum').setPointerCapture(g.id); } catch {}
  }
  const raw = g.pos - (e.clientY - g.y) / drum.slot, next = drumGive(raw), dt = (e.timeStamp - g.t) / 1000;
  if (dt > 0.001) { const k = Math.min(1, dt / 0.05); drum.vel += ((next - drum.pos) / dt - drum.vel) * k; g.t = e.timeStamp; }
  drum.pos = next;
  drawWheel();
});
const dropDrum = e => {
  const g = drum.drag;
  if (!g || e.pointerId !== g.id) return;
  drum.drag = null;
  if (g.moved || g.caught) { drum.noClick = true; setTimeout(() => { drum.noClick = false; }, 350); }
  if (!g.moved) { drum.vel = 0; return rollDrum(drum.pos); }
  if (e.timeStamp - g.t > 90) drum.vel = 0; // held still before letting go
  let to = Math.round(drum.pos + drum.vel * 0.24);
  if (to === Math.round(g.pos) && Math.abs(drum.vel) > 0.9) to += Math.sign(drum.vel); // a short quick flick is one card
  drum.vel = Math.max(-14, Math.min(14, drum.vel));
  rollDrum(to);
};
$('drum').addEventListener('pointerup', dropDrum);
$('drum').addEventListener('pointercancel', dropDrum);
// A drag is not a tap.
$('drum').addEventListener('click', e => { if (drum.noClick) { drum.noClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
// A mouse wheel turns the drum a card a notch; a trackpad moves it as the fingers do, and it settles when they stop.
let drumWheel = 0;
$('drum').addEventListener('wheel', e => {
  if (e.ctrlKey) return;
  e.preventDefault();
  if (e.deltaMode === 1 || (Math.abs(e.deltaY) >= 60 && Number.isInteger(e.deltaY))) return rollDrum(drum.to + Math.sign(e.deltaY));
  haltDrum();
  drum.vel = 0;
  drum.pos = Math.max(-0.3, Math.min(drumEnd() + 0.3, drum.pos + e.deltaY / drum.slot));
  drawWheel();
  clearTimeout(drumWheel);
  drumWheel = setTimeout(() => rollDrum(drum.pos), 140);
}, { passive: false });
addEventListener('keydown', e => {
  if (!home() || state.page || !$('sheet').hidden || !$('panel').hidden || e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rollDrum(drum.to + (e.key === 'ArrowDown' ? 1 : -1)); }
  else if (e.key === 'Enter' && !e.target.closest?.('button, a')) drum.cards[drum.at]?.el.click();
});
// Home again: the wheel where it was, and what the cards say read afresh (at most twice a minute).
// The Threads card turns to the choice of harness and back, in place. Leaving it any way puts the list back.
function chooseThread(on, quiet) {
  if (Boolean(drum.choosing) === on) return;
  drum.choosing = on;
  const card = drum.cards.find(c => c.key === 'threads');
  quiet ? card?.choose?.(on) : morph(() => card?.choose?.(on));
}
let homeRefreshTimer = 0;
function comeHome() {
  if (state.page) return;
  centreDrum();
  clearTimeout(homeRefreshTimer);
  homeRefreshTimer = setTimeout(() => {
    if (state.page || !home()) return;
    drawDrum('browser'); drawDrum('usage'); drawDrum('widgets');
    if (Date.now() - (drum.read ?? 0) < 30_000) return;
    drum.read = Date.now();
    for (const c of drum.cards) c.read?.();
  }, 280);
}
addEventListener('visibilitychange', () => { if (!document.hidden && home()) comeHome(); });

// A page: what a card opens into. One header (back, its name, its own buttons) over one scroller; a history entry
// each, so back (the button's or the system's) returns to the drum.
function pageFor(key) {
  if (key === 'threads') {
    const add = h('button', 'icon plus');
    add.type = 'button';
    add.setAttribute('aria-label', 'New thread');
    add.onclick = newThread;
    return { title: 'Threads', threads: true, acts: [add] };
  }
  if (key === 'usage') return { title: 'Usage', view: usagePanel() };
  if (key === 'widgets') return { title: 'Panels', view: widgetsPanel() };
  if (key === 'settings') {
    // A page of Settings is a step of history too, so Back (its own or the system's) steps up one level.
    const view = settingsPanel();
    view.onPush = id => {
      if (state.page !== 'settings' || !home()) return;
      history.pushState({ page: 'settings', sub: id }, '');
    };
    return { title: 'Settings', view };
  }
  const app = key.startsWith('app:') && visibleApps(appsCache).find(a => a.card && a.name === key.slice(4));
  if (!app) return null;
  const acts = [];
  if (app.url) {
    const full = h('button', 'icon expand');
    full.type = 'button';
    full.setAttribute('aria-label', `Open ${app.name}`);
    full.onclick = () => openApp(app.name, app.url, app);
    acts.push(full);
  }
  return { title: app.name, view: appCardPanel(app), acts };
}
function openPage(key, pop, sub) {
  const p = pageFor(key);
  if (!p || !home()) return;
  closeSheet();
  if (!pop && history.state?.page !== key) history.state?.page ? history.replaceState({ page: key }, '') : history.pushState({ page: key }, '');
  state.page = key;
  $('page').dataset.key = key;
  $('page-title').textContent = p.title;
  $('page-acts').replaceChildren(...(p.acts ?? []));
  $('page-head').hidden = !p.acts?.length;
  $('threads-page').hidden = !p.threads;
  $('page-view').hidden = Boolean(p.threads);
  if (p.view && $('page-view').firstElementChild !== p.view.el) $('page-view').replaceChildren(p.view.el);
  $('page').hidden = false;
  $('app').classList.add('paged');
  (p.threads ? $('threads-page') : $('page-view')).scrollTop = 0;
  p.view?.opened?.();
  if (sub && p.view?.push) p.view.push(sub, true);
  if (p.threads) drawDash();
}
// Leaves the page without touching history (a thread is being entered, or history has already moved).
function hidePage() {
  const key = state.page;
  if (!key) return;
  state.page = null;
  $('page').hidden = true;
  $('app').classList.remove('paged');
  if (key.startsWith('app:')) appCards.get(key.slice(4))?.rest();
  if (home()) comeHome();
}
function closePage() {
  if (!state.page) return;
  if (history.state?.page) return history.back();
  hidePage();
}
// Every window folds back onto the drum on a tap on the ground around it (Usage, having nothing to press, on any tap).
$('page').addEventListener('click', e => {
  if (e.target !== $('page') && !(state.page === 'usage' && !e.target.closest('button, a, input'))) return;
  history.state?.sub ? history.go(-2) : closePage();
});
// A thread has no frame: a click on the bare ground beside its column (the wide margins of a desk) folds it home.
// Never from inside the column, and never at the end of selecting words.
$('main').addEventListener('click', e => {
  if (home() || !['main', 'thread-win', 'log', 'foot'].includes(e.target.id) || !getSelection().isCollapsed) return;
  const r = $('turns').getBoundingClientRect();
  if (e.clientX < r.left - 12 || e.clientX > r.right + 12) goHome();
});
buildDrum();

drawUsage();
// A reload in a thread stays in it; otherwise he starts at home.
if (history.state?.thread) openThread(history.state.thread, null, true);
else { const page = history.state?.page; history.replaceState(page ? { page } : null, ''); goHome(true); if (page) openPage(page, true); }
connect();

// After a reload for a new version: the browser he had open, where it was.
const reopen = store.get('reopen', null); if (reopen) { store.set('reopen', null); setTimeout(() => openBrowser(reopen), 0); }
