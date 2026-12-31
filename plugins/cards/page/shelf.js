// Projects, inside Home's tray: active card projects, discovered work folders (strictly from connected.json),
// and finished work kept on three shelves (Games, Animations, Videos).
import { FEED } from '/core/state.mjs';
import { h, icon } from './bits.js';
import { called } from './look.js';
import { pic } from './picture.js';

const day = at => new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const SHELVES = [['games', 'Games'], ['animations', 'Animations'], ['videos', 'Videos']];

export function relativeTime(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return '';
  const d = new Date(at), cur = new Date(now);
  if (d.getFullYear() === cur.getFullYear() && d.getMonth() === cur.getMonth() && d.getDate() === cur.getDate()) return 'Today';
  const yest = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() - 1);
  if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) return 'Yesterday';
  const diffDays = Math.max(1, Math.floor((now - at) / 86_400_000));
  if (diffDays < 30) return `${diffDays}d ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function cardGroupsFromView(view) {
  const cards = view?.snapshot?.cards;
  if (!Array.isArray(cards)) return [];
  const names = new Map((view.projects ?? []).map(p => [p.id, p.name]));
  const bySlug = new Map();
  for (const c of cards) {
    if (c.retired || !c.project || c.project === FEED) continue;
    const cur = c.versions?.at(-1);
    const at = Number.isFinite(cur?.at) ? cur.at : 0;
    const title = (cur?.words?.title || (cur?.words?.body ? cur.words.body.slice(0, 72) : '') || c.key).trim();
    let g = bySlug.get(c.project);
    if (!g) {
      const pretty = String(c.project).replace(/[-_]+/g, ' ').trim();
      g = {
        slug: c.project,
        name: names.get(c.project) || (pretty ? pretty[0].toUpperCase() + pretty.slice(1) : c.project),
        count: 0,
        updatedAt: -Infinity,
        latestKey: c.key,
        latestTitle: title,
      };
      bySlug.set(c.project, g);
    }
    g.count++;
    if (at >= g.updatedAt) { g.updatedAt = at; g.latestKey = c.key; g.latestTitle = title; }
  }
  return [...bySlug.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name))
    .map(g => ({ ...g, updatedAt: Number.isFinite(g.updatedAt) ? g.updatedAt : 0 }));
}

export function shelves({ el, about, open, openProject, compose, leave, fetch: load }) {
  el.classList.add('shelves');
  let now = null, fetched = null, was = '', reqId = 0, abort = null;
  const things = shelf => [...Map.groupBy((now?.kept ?? []).filter(k => k.shelf === shelf && about.thing(k.key)), k => k.name.toLowerCase()).values()];

  function tile(k, under) {
    const { picture, failed, kind } = about.thing(k.key);
    const thumb = picture ? pic(picture) : pic(null, 'span.pic', h('span.sign', null, icon(kind === 'audio' ? 'mic' : ['page', 'file'].includes(kind) ? 'open' : 'play', 30)));
    thumb?.querySelector('img')?.setAttribute('decoding', 'async');
    return h('button.tile', { 'data-card-key': k.key, onclick: () => open(k.key, picture ? thumb : null, true) },
      h('span.sheet', null, h('span.says', null, h('b', null, k.name), h('small', null, failed ? 'Didn’t open' : under)), thumb));
  }

  function draw() {
    const t = about.now?.() ?? Date.now();
    const who = called();
    const groups = fetched?.groups ?? cardGroupsFromView(now);
    const folders = fetched?.folders ?? [];
    const connected = Boolean(fetched?.connected);
    const kids = [];

    if (groups.length) {
      kids.push(h('section.proj-section', { 'data-section': 'projects' },
        h('h3', null, 'Projects'),
        h('div.proj-list', null, groups.map(g => h('button.proj-row', {
          'data-project': g.slug,
          onclick: () => openProject?.(g.slug),
        },
          h('span.proj-main', null,
            h('b', null, g.name),
            g.latestTitle && h('small', null, g.latestTitle)),
          h('span.proj-meta', null,
            h('span.proj-count', null, `${g.count} ${g.count === 1 ? 'card' : 'cards'}`),
            g.updatedAt ? h('small', null, relativeTime(g.updatedAt, t)) : null))))));
    }

    if (folders.length) {
      kids.push(h('section.proj-section', { 'data-section': 'working-on' },
        h('h3', null, 'Working on'),
        h('div.work-grid', null, folders.map(f => h('button.work-plate', {
          'data-work-folder': f.name,
          onclick: () => compose?.(`Let’s work on ${f.name}: `),
        },
          h('span.work-top', null,
            h('b', null, f.name),
            f.updatedAt ? h('span.work-when', null, relativeTime(f.updatedAt, t)) : null),
          f.parent && h('small.work-parent', null, f.parent))))));
    }

    const keptSections = SHELVES.map(([id, name]) => [name, id, things(id)]).filter(([, , all]) => all.length)
      .map(([name, id, all]) => h('section', null, h('h3', null, name), h('div.shelf', { 'data-shelf': id }, all.map(([k]) => h('div', null, tile(k, day(k.at)))))));
    kids.push(...keptSections);

    const emptyText = `Ask ${who} to keep a game, an animation or a video, and it stands here.`;
    if (!kids.length) {
      kids.push(h('p.plain.proj-empty', null, emptyText));
    }
    if (!connected) {
      kids.push(h('div.plate.proj-connect', null,
        h('p', null, `Connect your work folders so ${who} sees what you’re working on.`),
        h('a.proj-link', { href: '/connect/work' }, 'Connect work folders')));
    }

    const says = kids.map(k => k.outerHTML).join();
    if (says === was && el.children.length > 1) return;
    was = says;
    el.replaceChildren(leave(), ...kids);
  }

  function refresh() {
    if (!load) return;
    abort?.abort();
    const id = ++reqId, ac = abort = new AbortController();
    Promise.resolve().then(() => load('/projects', { cache: 'no-store', signal: ac.signal }))
      .then(async r => r.ok ? r.json().catch(() => null) : null)
      .then(data => {
        if (id !== reqId || !data || typeof data !== 'object') return;
        fetched = {
          connected: Boolean(data.connected),
          groups: Array.isArray(data.groups) ? data.groups : [],
          folders: Array.isArray(data.folders) ? data.folders : [],
        };
        draw();
      })
      .catch(() => {});
  }

  return {
    show(view, data) {
      now = view;
      if (data !== undefined) fetched = data;
      draw();
    },
    open(view) {
      now = view;
      draw();
      refresh();
    },
    close() {
      abort?.abort();
      abort = null;
      reqId++;
    },
  };
}
