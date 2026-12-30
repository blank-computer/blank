// The line to the server. He never waits for it.
//
// What he does lands on the page at once, is kept on this device and is sent in order. The server says what is true
// after each step it takes, and the core lays what it has not heard yet on top, so a slow or lost line only ever makes
// the server late. His words go beside that: sound and files take longer, and nothing he does waits for them.
//
// What needs his answer is a card like any other, laid over those the core has, which moves as if it were not there.
import { act, BACK, current, front, FORWARD, swipe, sync } from '/core/state.mjs';
import { openBlobStore, recording, recoverDrafts, toWav16k } from '/voice/voice.js';
import { asks } from './bits.js';
import { reading } from './spoken.js';

// How long until he is told, until a line that answers nothing is given up, and until a slow start is.
const LATE = 4000, DEAD = 12000, JOIN = 25000;
const FAILED = 'That didn’t go through.', SILENT = 'I heard no words in that recording.';
const no = (why, refused) => Object.assign(new Error(why), { refused });

// Every window has its own name. It keeps it when the app is closed, and no two open windows share one.
async function own(kind) {
  const all = JSON.parse(localStorage.getItem('blank:windows') ?? '[]'), here = sessionStorage.getItem('blank:window');
  const hold = (name, how) => new Promise(done => navigator.locks.request(`blank:${name}`, how,
    lock => { done(Boolean(lock)); return lock && new Promise(() => {}); }).catch(() => done(false)));
  // A page that was just loaded again gets its name back a moment later.
  let name = here?.startsWith(kind) && await hold(here, { signal: AbortSignal.timeout(1500) }) && here;
  for (const other of all) if (!name && other.startsWith(kind) && await hold(other, { ifAvailable: true })) name = other;
  if (!name) {
    name = `${kind}-${crypto.randomUUID()}`;
    await hold(name, {});
    localStorage.setItem('blank:windows', JSON.stringify([...all, name]));
  }
  sessionStorage.setItem('blank:window', name);
  return name;
}

export async function openLine({ kind, far, draw, sending, late, notify, go }) {
  const device = await own(kind), box = `blank:${device}`, store = openBlobStore('blank-said'), pieces = new Map();
  const left = JSON.parse(localStorage.getItem(box) ?? '{}');
  let page = { through: 0, queue: left.queue ?? [], rejected: [] }, said = left.said ?? [], cut = [];
  // His answers on their way, the questions he has put aside, the one that is in front, and those he has come past, each
  // after the card he was on before it.
  let heard = '';
  let chosen = left.chosen ?? [], aside = left.aside ?? [], asking = null, met = [];
  let view = null, line = null, joined = false, known, sent, tries = 0, patience = DEAD, dead, again, waiting, oldest, speaking, preparing = null, retryTimer = null, retryRef = null, told, played;
  const clearRetry = () => { clearTimeout(retryTimer); retryTimer = retryRef = null; };

  const keep = () => { try { localStorage.setItem(box, JSON.stringify({ queue: page.queue, said, chosen, aside: aside.slice(-50) })); } catch {} };
  const show = () => page.state && draw({ ...view, snapshot: asked(page.state) });

  const visit = () => page.state?.devices.find(d => d.device === device).visit;

  function dial() {
    clearTimeout(again); clearTimeout(dead);
    line?.close();
    joined = false; speaking = null; told = played = null; known = new Map(); sent = new Set();
    const me = line = far.dial();
    me.onopen = () => { me.open = true; me.send(JSON.stringify({ type: 'hello', device })); };
    me.onmessage = ({ data }) => line === me && hear(JSON.parse(data));
    me.onclose = e => line === me && lost(e);
    dead = setTimeout(lost, JOIN);
    watch();
  }
  function lost(end) {
    // Turned away: this device may no longer be paired, or another blank answers here now. Either has a page of its own
    // for him. A line that was only slow is turned away too, so it is asked first, and this page stays if nothing answers.
    if (!line.open || end?.code === 4001) far.fetch('/answers/-').then(r => [401, 404].includes(r.status) && location.reload(), () => {});
    clearTimeout(dead);
    line.close(); line = null; joined = false;
    again = setTimeout(dial, Math.min(10000, 250 * 2 ** tries++));
    watch();
  }

  function hear(msg) {
    clearTimeout(dead); dead = null; patience = DEAD;
    if (msg.type === 'notify') return notify(msg);
    if (msg.type === 'go') return go(msg.to);
    const ref = msg.ack ?? msg.ref, mine = page.queue.findIndex(e => e.id === ref), words = said.find(it => it.ref === ref);
    if (words) { speaking = null; if (msg.error) refuse(words, FAILED); else forget(words); }
    if (msg.snapshot) {
      // An unchanged card is sent as its key alone, and what is left out is as it was.
      const cards = msg.snapshot.cards.map(c => c.key ? c : known.get(c));
      known = new Map(cards.map(c => [c.key, c]));
      view = { ...view, ...msg, snapshot: { ...msg.snapshot, cards }, targets: { ...view?.targets, ...msg.targets } };
      if (!joined) { joined = true; tries = 0; page.through = 0; }
    } else if (msg.type === 'ack' && mine >= 0) {
      // Heard, and nothing else changed: the truth is what it was with this added.
      view.snapshot = sync(view.snapshot, { queue: page.queue.slice(0, mine + 1) }).state;
    }
    page = sync(view.snapshot, page, ref);
    // His answer was taken, or its question still waits and the server says why.
    chosen = chosen.filter(it => it.ref === ref ? msg.error : !it.error || view.waiting?.some(w => w.id === it.id));
    for (const it of chosen) if (it.ref === ref) { it.error = msg.error === 'request failed' ? FAILED : msg.error; aside = aside.filter(key => key !== `?${it.id}`); }
    keep(); flush(); show();
  }

  // Everything is sent once on each line. After a lost one it goes again, and the server knows it by its ref.
  function flush() {
    if (joined) for (const { id: ref, device, by, ...event } of page.queue) if (!sent.has(ref)) {
      sent.add(ref);
      line.send(JSON.stringify({ ...event, ref }));
    }
    if (joined) for (const it of chosen) if (!it.error && !sent.has(it.ref)) { sent.add(it.ref); line.send(JSON.stringify(it)); }
    speak();
    watch();
  }

  // His words go one after the other, the way he said them, each as soon as its sound and files have arrived.
  const next = () => said.find(it => !it.refused);
  async function speak() {
    const it = next(), me = line;
    if (!joined || !it || speaking === me || preparing) return;
    if (retryTimer && retryRef === it.ref) return;
    if (it.wire) {
      speaking = me;
      me.send(it.wire);
      watch();
      return;
    }
    preparing = it.ref;
    try {
      const wire = await ready(it);
      it.wire ??= wire;
      if ((heard = JSON.parse(wire).text) && it.voice) show();
      keep();
      if (preparing === it.ref) preparing = null;
      if (joined && line && speaking !== line && said.includes(it) && !it.refused) {
        speaking = line;
        line.send(it.wire);
        watch();
      }
    } catch (error) {
      if (preparing === it.ref) preparing = null;
      if (error.refused) { clearRetry(); refuse(it, error.refused); speak(); }
      else {
        clearRetry();
        retryRef = it.ref;
        retryTimer = setTimeout(() => { retryTimer = retryRef = null; speak(); }, 3000);
      }
    }
  }
  async function ready(it) {
    const { ref, message, voice, parts } = it, ids = it.ids ? [...it.ids] : [];
    for (let i = ids.length; i < parts.length; i++) {
      const name = parts[i];
      const raw = pieces.get(ref)?.blobs[i] ?? await store.get(`${ref}|${i}`);
      // The piece is no longer on this device, and arrived before: that copy is the one to go on with.
      if (!raw && it.sent?.[i]) { ids.push(it.sent[i]); it.ids = [...ids]; keep(); continue; }
      const body = raw && voice && i === 0 ? await toWav16k(raw) : raw;
      const uploadName = (voice && i === 0 && body?.name) || name;
      const got = body && await far.fetch('/upload', { method: 'POST', headers: { 'x-filename': encodeURIComponent(uploadName) }, body });
      if (!got?.ok) throw no('not taken', (!got || got.status === 400) && FAILED);
      ids.push((await got.json()).id);
      it.ids = [...ids];
      keep();
    }
    if (!voice) return JSON.stringify({ ...message, files: ids, ref });
    const [sound, ...files] = ids;
    const res = await far.fetch('/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sound }),
    });
    const heard = await res.json().catch(() => ({ error: `http_${res.status}` }));
    // The ears may have been started again just now. After three tries he is asked, and what he said is still here.
    if (!res.ok || heard.error) throw no(heard.error ?? `http_${res.status}`, (it.tries = (it.tries ?? 0) + 1) > 2 && FAILED);
    if (!heard.text && !files.length) throw no('silence', SILENT);
    return JSON.stringify({ ...message, text: heard.text, voice: sound, files, ref });
  }
  function forget({ ref, parts }) {
    if (retryRef === ref) clearRetry();
    said = said.filter(it => it.ref !== ref);
    pieces.get(ref)?.clear?.();
    pieces.delete(ref);
    parts.forEach((_, i) => store.del(`${ref}|${i}`).catch(() => {}));
    keep(); show();
  }
  const refuse = (it, why) => { it.refused = why; keep(); show(); };

  // The questions as cards: a recording that was cut off, words that did not get through, and what waits for him on the
  // server. Those he can answer come first. The first sentence is the heading, and the thing itself stands as it was written.
  function questions() {
    const taken = it => { cut = cut.filter(other => other !== it); show(); }, his = id => chosen.find(it => it.id === id);
    return [...cut.map(it => ({ id: it.meta.started, at: it.meta.started, text: 'Your recording was cut off.', choices: [
      { name: 'Send it', go() { say({ type: 'say', text: '', visit: it.meta.visit, top: it.meta.top ?? null, seen: it.meta.seen, spoke: it.meta.device }, { voice: it.file, clear: it.clear }); taken(it); } },
      { name: 'Throw it away', go() { it.clear(); taken(it); } }] })),
    ...said.filter(it => it.refused).map(it => ({ id: it.ref, at: it.at, text: it.refused, detail: it.message.text, choices: [
      { name: 'Try again', go() { clearRetry(); it.sent = it.ids ?? it.sent; it.refused = it.wire = it.ids = it.tries = undefined; heard = it.message.text ?? ''; keep(); show(); speak(); } },
      { name: 'Throw it away', go: () => { forget(it); speak(); } }] })),
    ...(view.waiting ?? []).map(({ id, since, text, detail, choices }) => ({ id, at: since, detail, text: [...new Set([his(id)?.error, text])].join(' ').trim(),
      picked: his(id) && !his(id).error && choices.find(c => c.id === his(id).choice)?.name, choices: choices.map(c => ({ name: c.name, go: () => choose(id, c.id) })) }))]
      .sort((a, b) => !a.choices.length - !b.choices.length).map(({ id, at, text, detail, picked, choices }) => {
        const key = `?${id}`, [title, ...more] = text.split(/(?<=[.!?]) (?=\p{Lu})/u);
        return { key, project: null, target: null, first: true, versions: [{ v: key, at, links: [], read: aside.includes(key), words: { title, body: more.join(' ') }, exact: detail, choices, picked: picked ?? '' }] };
      });
  }
  // One of them can be in front of where he is. It leaves when nothing waits for his answer any more, and for a game.
  function asked(s) {
    const cards = questions();
    if (front(s, device).view === 'stage' || !cards.some(c => c.key === asking)) asking = null;
    return { ...s, cards: cards.length ? [...cards, ...s.cards] : s.cards, devices: s.devices.map(w => w.device === device ? lay(w) : w) };
  }
  const lay = w => ({ ...w, stack: asking ? [...w.stack, { view: 'card', key: asking, project: null }] : w.stack,
    run: met.reduce((run, { key, after }) => after && !run.includes(after) ? run : run.toSpliced(run.indexOf(after) + 1, 0, key), w.run) });
  function choose(id, choice) {
    chosen = [...chosen.filter(it => it.id !== id), { type: 'choose', ref: crypto.randomUUID(), visit: visit(), id, choice }];
    keep(); flush(); show();
  }

  // What he does with a question stays here, and putting it aside is no answer. The core is told the rest.
  function step(e) {
    if (e.type === 'report') return void (page = act(page, device, e));
    const w = lay(page.state.devices.find(d => d.device === device)), was = asking, swipes = e.type === 'swipe', on = e.direction === FORWARD;
    const to = asking = [e.next, e.key].find(key => asks(key) && key !== was) ?? null, under = front(page.state, device);
    // Going back leaves it as it was.
    if (was && !(swipes && !on)) aside.push(was);
    if (to) {
      if (!swipes || !w.run.includes(to)) met = [...met.filter(q => q.key !== to), { key: to, after: w.stack.at(-1).key ?? w.run.at(-1) }];
      if (!was && swipes && on) page = swipe(page, device, { view: 'card', key: e.key, v: e.v }, FORWARD);
    } else if (!was || ['list', 'open'].includes(e.type)) page = act(page, device, e);
    // The card he saw beneath the question, or before it, is not in front yet. A swipe back goes to any card and reads none.
    else if (e.next && e.next !== under.key) {
      const { v, read } = current(page.state.cards.find(c => c.key === e.next));
      page = act(page, device, under.view === 'card' ? { ...e, direction: BACK, key: under.key, v: under.v }
        : read === false ? { type: 'next', key: e.next } : { type: 'open', by: 'user', stage: false, key: e.next, v });
    }
  }

  // After a few seconds without an answer he is told that nothing is lost.
  function watch() {
    const answer = chosen.find(it => !it.error), first = !joined ? 'the line' : page.queue[0]?.id ?? next()?.ref ?? answer?.ref;
    sending(Boolean(next()));
    // An update waits until he has finished speaking and it has all arrived.
    const busy = recording() || Boolean(next());
    if (joined && busy !== told) line.send(JSON.stringify({ type: 'speaking', on: told = busy }));
    // An embedded page can have its own sound that the parent cannot inspect.
    const playing = reading() || Boolean(document.querySelector('.live iframe')) ||
      [...document.querySelectorAll('video, audio')].some(el => !el.paused && !el.ended);
    if (joined && playing !== played) line.send(JSON.stringify({ type: 'playing', on: played = playing }));
    if (joined && (page.queue.length || next()?.wire || answer)) dead ??= setTimeout(lost, patience);
    if (first === oldest) return;
    oldest = first;
    clearTimeout(waiting);
    if (first) waiting = setTimeout(() => late(joined && !page.queue.length && !next()?.wire ? 'slow' : 'lost'), LATE); else late(false);
  }

  // His words, with a recording and files if there are any. `clear` lets go of the recording's own pieces: once all of
  // it is put away here, or else once it has been heard, so nothing he said can be lost.
  function say(message, { voice, files = [], clear } = {}) {
    const ref = crypto.randomUUID(), blobs = [voice, ...files].filter(Boolean);
    pieces.set(ref, { blobs, clear });
    heard = message.text ?? '';
    said.push({ ref, message, at: far.now(), voice: Boolean(voice), parts: blobs.map(b => b.name) });
    flush(); show();
    Promise.all(blobs.map((b, i) => store.put(`${ref}|${i}`, b))).then(() => { keep(); clear?.(); }, keep);
  }

  // The network came back, or he did.
  for (const event of ['play', 'pause', 'ended', 'blank-playback']) addEventListener(event, watch, true);
  addEventListener('online', () => { clearRetry(); dial(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; patience = 4000; if (!joined) { tries = 0; dial(); } });
  const drafts = recoverDrafts(store).then(found => { cut = found; show(); }, () => {});
  dial();

  return {
    device, store, say, visit, watch,
    // His last words as they went out, and whether some are still on their way.
    words: () => heard, sending: () => Boolean(next()),
    act(...events) {
      for (const e of events) try { step(e); } catch (error) { console.error(`${e.type}: ${error.message}`); }
      keep(); flush(); show();
    },
  };
}
