// All his cards, inside Home's tray, looked at in one of three ways. Time: those that wait first, in the order they come, and
// then every other one under its day, the newest idea first and in its place whatever is written on it later. Project: under
// the name of each project, the one with the newest words first. Made: only what opens. Nothing in the record is changed by it.
// Work in progress takes one line until asked for.
import { asks, day, h, icon, since, time, when } from './bits.js';
import { current, list, unread } from '/core/state.mjs';
import { pic } from './picture.js';

// Rows are drawn as he nears them, this many at a time.
const FIRST = 16, MORE = 40;
const WAYS = { time: 'Time', project: 'Project', made: 'Made' }, OPENS = new Set(['page', 'video', 'audio']);

export function cards({ el, about, open, go, leave }) {
  const every = h('button.every', { onclick: () => go(null) }, 'All cards'), end = h('i'), label = h('span'), tasks = h('div');
  const busy = h('details.busy', { 'data-working': true }, h('summary', null, label, icon('open', 16)), tasks);
  const drawn = new Map(), near = new IntersectionObserver(([e]) => e.isIntersecting && lay(shown + MORE), { root: el, rootMargin: '500px' });
  // Where he was in each list while they are open: that of a project can stand over all of them.
  const spots = new Map(), kept = 'blank:cards';
  let way = WAYS[localStorage.getItem(kept)] ? localStorage.getItem(kept) : 'time', last = null;
  const ways = h('div.ways', { role: 'group', 'aria-label': 'Look at the cards by' }, Object.entries(WAYS).map(([id, name]) => h('button', { 'data-way': id, onclick: () => { localStorage.setItem(kept, way = id); show(...last); } }, name)));
  let tops = [], mine = [], waits = new Set(), jobs = [], shown = 0, scope, at = '', clock;

  function tick() {
    jobs.forEach((j, i) => {
      const at = tasks.children[i].lastChild, elapsed = since(j.since, about.now());
      if (at.textContent !== elapsed) at.textContent = elapsed;
    });
  }
  function details() {
    tasks.replaceChildren(...jobs.map(j => h('p', null, j.what, h('time'))));
    tick();
  }
  busy.ontoggle = () => {
    clearInterval(clock);
    if (busy.open) { details(); clock = setInterval(() => { if (!el.inert) tick(); }, 1000); }
  };

  // When its idea first came up. When it last changed stands on the card.
  const came = c => c.versions[0].at;
  function row(c) {
    const v = current(c), own = about.thing(c.key), { title, body = '' } = v.words ?? {}, waiting = waits.has(c.key);
    const picture = about.target(v.choices?.[0]?.target)?.picture ?? own?.picture ?? v.links.map(key => about.thing(key)?.picture).find(Boolean);
    const name = own && (!title || title === own.title) ? own.name || own.title : title || body.replace(/[*`#>|]/g, '').trim().slice(0, 90);
    const under = [waiting || at === '/project' ? when(came(c), about.now()) : time(came(c)), c.failed ? 'Didn’t open' : c.retired && 'Put away', own?.name && own.name !== name ? own.name : c.project !== scope && at !== '/project' && about.project(c.project)?.name].filter(Boolean).join(' · ');
    const mark = JSON.stringify([name, under, picture?.src, waiting]), old = drawn.get(c.key);
    if (old?.mark === mark) return old;
    const thumb = picture ? pic(picture) : h('span.pic.lines', null, h('i'), h('i'), h('i'));
    thumb.querySelector('img')?.setAttribute('loading', 'lazy');
    const it = h('button.row', { 'data-card-key': c.key, onclick: () => open(c.key, picture ? thumb : null) },
      thumb, h('span', null, h('b', null, name), h('small', null, under)));
    it.classList.toggle('look', waiting);
    it.classList.toggle('past', Boolean(c.retired));
    drawn.set(c.key, Object.assign(it, { mark, waiting }));
    return it;
  }

  // The projects by their newest words. In each its top card leads, then what changed last. Cards of none come at the end.
  function grouped(cards) {
    const said = c => current(c).at, newest = new Map(), top = c => c.key === `top-${c.project}`;
    for (const c of cards) newest.set(c.project, Math.max(newest.get(c.project) ?? 0, said(c)));
    return cards.toSorted((a, b) => asks(b.key) - asks(a.key) || !a.project - !b.project || newest.get(b.project) - newest.get(a.project)
      || (a.project ?? '').localeCompare(b.project ?? '') || top(b) - top(a) || said(b) - said(a));
  }

  // A line or a row that says the same as before is the same one, so nothing jumps and nothing is loaded twice.
  const line = (tag, text) => drawn.get(tag + text) ?? drawn.set(tag + text, h(tag, null, text)).get(tag + text);
  // What a card stands under. The name of a project opens the list of that project.
  function head(c) {
    if (asks(c.key) || waits.has(c.key) && at !== '/project' && at !== '/made') return line('h3', 'Waiting');
    if (at !== '/project') return line('h3', day(came(c), about.now()));
    if (!c.project) return line('h3', 'No project');
    const name = about.project(c.project)?.name ?? c.project, id = `project ${c.project} ${name}`;
    return drawn.get(id) ?? drawn.set(id, h('h3', null, h('button.group', { 'data-project': c.project, onclick: () => go(c.project) }, name, icon('open', 14)))).get(id);
  }
  function lay(n) {
    const kids = [...tops], waiting = line('h3', 'Waiting');
    let last = null, working = jobs.length > 0 && at !== '/made';
    for (const c of mine.slice(0, n)) {
      const it = head(c);
      if (it !== last && it !== waiting && working) { kids.push(busy); working = false; }
      if (it !== last) kids.push(last = it);
      kids.push(row(c));
    }
    if (working) kids.push(busy);
    if (!mine.length) kids.push(line('p', at === '/made' ? 'Nothing that opens yet.' : 'No cards yet.'));
    kids.push(end);
    shown = n;
    // A row that stays is not touched, so the one under his finger is still there when he lets go.
    kids.forEach((kid, i) => { if (el.children[i] !== kid) el.insertBefore(kid, el.children[i] ?? null); });
    while (el.children.length > kids.length) el.lastChild.remove();
    near.disconnect();
    if (n < mine.length) near.observe(end);
  }

  // `anew` is when he opens it, and it begins at the top.
  function show({ snapshot, work }, project, anew) {
    const p = about.project(project), all = list(snapshot, project), now = project ?? `/${way}`, other = anew || at !== now, waiting = unread(snapshot, project);
    if (anew) spots.clear(); else if (other) spots.set(at, [el.scrollTop, shown]);
    const [y0, many] = spots.get(now) ?? [0, FIRST];
    last = [{ snapshot, work }, project]; at = now; scope = project;
    waits = new Set(waiting.map(c => c.key));
    mine = now === '/project' ? grouped(all) : now === '/made' ? all.filter(c => !c.retired && OPENS.has(about.target(c.target)?.kind) && !about.target(c.target).missing)
      : [...waiting, ...all.filter(c => !waits.has(c.key))];
    jobs = work.filter(j => !project || j.project === project);
    if (other || !jobs.length) busy.open = false;
    if (jobs.length) label.textContent = `${jobs.length} in progress`;
    if (busy.open) details();
    for (const b of ways.children) b.setAttribute('aria-pressed', String(b.dataset.way === way));
    tops = [leave, ...project ? [line('h1', p?.name ?? project), every] : [ways]];
    // What he is looking at stays where it is when something new comes in above it, or when a card he has read leaves those that wait.
    const y = other ? y0 : el.scrollTop, held = !other && y > 0 && [...el.children].find(r => r.offsetTop >= y && r.mark && r.waiting === waits.has(r.dataset.cardKey)), was = held?.offsetTop;
    lay(other ? many : Math.max(shown, FIRST));
    el.scrollTop = held?.isConnected ? y + held.offsetTop - was : y;
  }
  return { show };
}
