// Projects, inside Home's tray: finished work kept on three shelves (Games, Animations, Videos).
// The assistant puts things there when asked (the tool `keep`). Items kept under one name are one thing,
// and only the latest stands here.
import { h, icon } from './bits.js';
import { called } from './look.js';
import { pic } from './picture.js';

const day = at => new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const SHELVES = [['games', 'Games'], ['animations', 'Animations'], ['videos', 'Videos']];

export function shelves({ el, about, open, leave }) {
  el.classList.add('shelves');
  let now = null, was = '';
  const things = shelf => [...Map.groupBy((now.kept ?? []).filter(k => k.shelf === shelf && about.thing(k.key)), k => k.name.toLowerCase()).values()];

  function tile(k, under) {
    const { picture, failed, kind } = about.thing(k.key);
    const thumb = picture ? pic(picture) : pic(null, 'span.pic', h('span.sign', null, icon(kind === 'audio' ? 'mic' : ['page', 'file'].includes(kind) ? 'open' : 'play', 30)));
    thumb?.querySelector('img')?.setAttribute('decoding', 'async');
    return h('button.tile', { 'data-card-key': k.key, onclick: () => open(k.key, picture ? thumb : null, true) },
      h('span.sheet', null, h('span.says', null, h('b', null, k.name), h('small', null, failed ? 'Didn’t open' : under)), thumb));
  }
  function draw() {
    const kids = SHELVES.map(([id, name]) => [name, id, things(id)]).filter(([, , all]) => all.length)
      .map(([name, id, all]) => h('section', null, h('h3', null, name), h('div.shelf', { 'data-shelf': id }, all.map(([k]) => h('div', null, tile(k, day(k.at)))))));
    const emptyText = `Ask ${called()} to keep a game, an animation or a video, and it stands here.`;
    const says = kids.length ? kids.map(k => k.outerHTML).join() : emptyText;
    if (says === was && el.children.length > 1) return;
    was = says;
    el.replaceChildren(leave(), ...kids.length ? kids : [h('p.plain', null, emptyText)]);
  }
  return { show(view) { now = view; draw(); } };
}
