// State plugin for blank (~/.blank/plugins/state/): the routes Mind draws from, and the dock card.
//
//   GET  /mind/api/graph            nodes + edges + rev (also the ETag; If-None-Match answers 304)
//   GET  /mind/api/node/<id>        { id, text, base, threads, links }
//   PUT  /mind/api/node/<id>        { text, base } to change, or { kind, title } / { text } to create
//   POST /mind/api/link             { a, b, on }
//   POST /mind/api/layout           { moves: { id: [x, y] } }
//   GET  /mind/card                 the native dock card
//   GET  /mind/card/project/<slug>  one project: note, threads, file
//   GET  /mind/card/loose           threads that belong to no project yet
//
// There is no prompt() here on purpose: State reaches a Pi thread through pi-ext.mjs, once, not twice.
import { join } from 'node:path';
import { createState, parse, StateError } from './lib.mjs';

const ago = (t, now = Date.now()) => {
  if (!t) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const many = (n, word) => `${n} ${word}`;
const pillsFor = ({ working = 0, waiting = 0 }) => [
  ...(waiting ? [{ text: many(waiting, 'waiting'), tone: 'accent' }] : []),
  ...(working ? [{ text: many(working, 'working'), tone: 'accent' }] : []),
];
const statePill = t => t.state === 'waiting' ? [{ text: 'Waiting on you', tone: 'accent' }] : t.state === 'working' ? [{ text: 'Working', tone: 'accent' }] : [];
const threadRow = (t, now) => ({
  title: t.title, right: ago(t.at, now),
  ...(t.doing ? { meta: t.doing } : {}),
  pills: [...statePill(t), ...(t.workers ? [{ text: many(t.workers, t.workers === 1 ? 'worker' : 'workers') }] : [])],
});

export function makeRoutes(state) {
  const send = (res, status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value)); };
  // A StateError is an answer, not a failure: 400, 404, or 409 with the newer text.
  const answering = fn => async ctx => {
    try { return await fn(ctx); }
    catch (e) {
      if (!(e instanceof StateError)) throw e;
      return send(ctx.res, e.status, e.status === 409 ? { error: 'conflict', current: e.current, base: e.base } : { error: e.message });
    }
  };
  const json = async body => {
    const text = await body();
    if (!text) return {};
    try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : {}; } catch { throw new StateError(400, 'the body is not JSON'); }
  };
  const tail = (url, prefix) => { try { return decodeURIComponent(url.pathname.slice(prefix.length)); } catch { throw new StateError(400, 'bad id'); } };

  async function overview(threads) {
    const now = Date.now(), g = await state.graph(await threads(), now);
    const live = g.nodes.filter(n => n.kind === 'thread');
    const working = live.filter(t => t.state === 'working').length, waiting = live.filter(t => t.state === 'waiting').length;
    const projects = g.nodes.filter(n => n.kind === 'project' && n.status === 'active').sort((a, b) => b.at - a.at);
    const loose = live.filter(t => !t.of);
    const items = projects.map(p => ({
      title: p.title, right: ago(p.at, now), ...(p.note ? { meta: p.note } : {}), pills: pillsFor(p),
      get: `/mind/card/project/${encodeURIComponent(p.id.slice('project:'.length))}`,
    }));
    if (loose.length) items.push({
      title: 'Loose', right: ago(Math.max(...loose.map(t => t.at)), now), meta: `${many(loose.length, loose.length === 1 ? 'thread' : 'threads')} without a project`,
      pills: pillsFor({ working: loose.filter(t => t.state === 'working').length, waiting: loose.filter(t => t.state === 'waiting').length }),
      get: '/mind/card/loose',
    });
    const status = [working && many(working, 'working'), waiting && `${waiting} waiting on you`].filter(Boolean).join(' · ') || 'All quiet';
    return {
      ...(waiting ? { dot: 'accent' } : {}), status,
      actions: [{ label: 'Open Mind', primary: true, href: '/mind.html' }],
      list: { title: 'Projects', empty: 'No active projects yet.', items },
    };
  }

  async function projectCard(slug, threads) {
    const now = Date.now(), id = `project:${slug}`, all = await threads();
    const n = state.node(id, all, now), doc = parse(n.text), g = await state.graph(all, now);
    const live = new Map(g.nodes.filter(t => t.kind === 'thread').map(t => [t.id, t]));
    const shown = n.threads.filter(t => !t.past), past = n.threads.length - shown.length;
    const waiting = shown.filter(t => t.state === 'waiting').length, working = shown.filter(t => t.state === 'working').length;
    return {
      ...(waiting ? { dot: 'accent' } : {}),
      status: [doc.title ?? slug, doc.status !== 'active' && doc.status, working && many(working, 'working'), waiting && `${waiting} waiting on you`].filter(Boolean).join(' · '),
      actions: [{ label: '← Back', get: '/mind/card' }, { label: 'Open Mind', primary: true, href: `/mind.html#${id}` }],
      ...(doc.note ? { note: doc.note } : {}),
      list: { title: 'Threads', empty: 'No live threads on this project.', items: shown.map(t => threadRow({ ...t, doing: live.get(`thread:${t.id}`)?.doing }, now)) },
      body: doc.body.trim() || '(This project file is empty.)',
      footer: [past && `${past} past`, n.links.length && `Linked: ${n.links.map(l => l.split(':')[1]).join(', ')}`].filter(Boolean).join(' · ') || `~/.blank/state/projects/${slug}.md`,
    };
  }

  async function looseCard(threads) {
    const now = Date.now(), g = await state.graph(await threads(), now);
    const loose = g.nodes.filter(t => t.kind === 'thread' && !t.of).sort((a, b) => b.at - a.at);
    const waiting = loose.filter(t => t.state === 'waiting').length;
    return {
      ...(waiting ? { dot: 'accent' } : {}),
      status: `Loose · ${many(loose.length, loose.length === 1 ? 'thread' : 'threads')} without a project`,
      actions: [{ label: '← Back', get: '/mind/card' }, { label: 'Open Mind', primary: true, href: '/mind.html' }],
      list: { title: 'Threads', empty: 'Every recent thread has a project.', items: loose.map(t => threadRow(t, now)) },
      footer: 'Assign one in Mind, or ask an agent to.',
    };
  }

  const fixed = {
    'GET /mind/api/graph': answering(async ({ req, res, threads }) => {
      const g = await state.graph(await threads()), etag = `"${g.rev}"`;
      const asked = String(req.headers['if-none-match'] ?? '').split(',').map(s => s.trim().replace(/^W\//, ''));
      if (asked.includes(etag) || asked.includes(g.rev)) { res.writeHead(304, { etag, 'cache-control': 'no-cache' }).end(); return; }
      return send(res, 200, g, { etag, 'cache-control': 'no-cache' });
    }),
    'POST /mind/api/link': answering(async ({ body }) => {
      const { a, b, on } = await json(body);
      return state.link(a, b, on !== false);
    }),
    'POST /mind/api/layout': answering(async ({ body }) => state.move((await json(body)).moves)),
    'GET /mind/card': answering(({ threads }) => overview(threads)),
    'GET /mind/card/loose': answering(({ threads }) => looseCard(threads)),
  };
  const NODE = '/mind/api/node/', PROJECT = '/mind/card/project/';
  const under = {
    [`GET ${NODE}`]: answering(async ({ url, threads }) => state.node(tail(url, NODE), await threads())),
    [`PUT ${NODE}`]: answering(async ({ url, res, body }) => {
      const out = await state.write(tail(url, NODE), await json(body));
      return out.created ? send(res, 201, out) : out;
    }),
    [`GET ${PROJECT}`]: answering(async ({ url, res, threads }) => {
      try { return await projectCard(tail(url, PROJECT), threads); }
      catch (e) {
        if (!(e instanceof StateError)) throw e;
        return { dot: 'err', status: 'Project not found', actions: [{ label: '← Back', get: '/mind/card' }], error: e.message };
      }
    }),
  };
  // blank looks a route up by its exact 'METHOD /path'. Ids live in the path, so the lookup itself is answered here:
  // an exact route first, then the one whose prefix the path begins with.
  const find = key => {
    if (typeof key !== 'string') return undefined;
    if (Object.hasOwn(fixed, key)) return fixed[key];
    for (const prefix of Object.keys(under)) if (key.length > prefix.length && key.startsWith(prefix)) return under[prefix];
    return undefined;
  };
  return new Proxy(fixed, { get: (_, key) => find(key), has: (_, key) => Boolean(find(key)) });
}

export default blank => ({
  routes: makeRoutes(createState(process.env.BLANK_STATE_DIR || join(blank.home, 'state'))),
});
