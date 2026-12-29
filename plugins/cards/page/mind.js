// Behind the Model piece on Home, inside its tray: how full the window is and with what, and every signed-in model,
// grouped by service. One tap moves the conversation. What is not known is not shown.
import { h, when } from './bits.js';
import { marks } from './marks.js';

const PARTS = [['instructions', 'Instructions'], ['summary', 'Summary of before'], ['tools', 'What tools brought'], ['answers', 'Its thinking and answers'], ['his', 'Your words']];
export const short = n => n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
const lasted = ms => ms < 6e4 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 36e5 ? `${Math.round(ms / 6e4)} min` : `${(ms / 36e5).toFixed(1)} h`;

export function mind({ el, about, leave, fetch: load }) {
  el.classList.add('mind-view');
  let it = null, failed = false, asked = 0, key = '', opened = new Set(), going = null, refused = null;
  const line = (name, says) => h('p.fact', null, h('span', null, name), h('b', null, says));

  function windowPlate() {
    const { used, parts, full, size, tidied, last } = it, t = about.now();
    if (used == null || !full) return h('div.plate', null, h('p', null, 'Nothing has been said yet, so its window is empty.'));
    const end = Math.max(full, used), all = PARTS.filter(([id]) => parts?.[id] > 0), of = n => `${(n / end * 100).toFixed(2)}%`;
    return h('div.plate.fills', null,
      h('h3', null, `${short(used)} of ${short(full)}`, h('small', null, used < full ? `about ${short(full - used)} until it is tidied` : 'tidied with the next answer')),
      h('div.bar', { role: 'img', 'aria-label': all.map(([id, name]) => `${name}: about ${short(parts[id])}`).join(', ') }, all.map(([id]) => h(`i.${id}`, { style: `width:${of(parts[id])}` }))),
      h('ul', null, all.toSorted((a, b) => parts[b[0]] - parts[a[0]]).map(([id, name]) => h('li', null, h(`i.${id}`), h('span', null, name), h('b', null, `~${short(parts[id])}`)))),
      h('div.facts-of', null,
        tidied && line('Last tidied', [when(tidied.at, t), tidied.before && `${short(tidied.before)} to ${short(tidied.after)}`].filter(Boolean).join(', ')),
        tidied?.today > 1 && line('Tidied today', `${tidied.today} times`),
        last && line('Last answer', `${last.steps} ${last.steps === 1 ? 'step' : 'steps'}, ${lasted(last.ms)}, wrote ${short(last.wrote)}`),
        size > full && line('It could hold', short(size))));
  }
  function row(m) {
    const on = m.id === it.model, next = m.id === (going ?? it.next);
    const under = refused?.id === m.id ? refused.why : next ? (it.busy ? 'Takes over after this answer' : 'Moving…') : m.no;
    return h(`button.model${on ? '.on' : ''}`, { 'data-model': m.id, 'aria-pressed': String(on), 'aria-disabled': m.no && !on ? 'true' : undefined, onclick: () => pick(m) },
      h('b', null, m.name), h('span', null, on ? 'On now' : m.size ? short(m.size) : ''), under && !(on && !next) && h('small', null, under));
  }
  function servicePlates() {
    const groups = Map.groupBy(it.models, m => m.provider), here = it.models.find(m => m.id === it.model)?.provider;
    return [...groups].sort(([a], [b]) => (b === here) - (a === here)).map(([provider, all]) => {
      const main = all.filter(m => m.usual || m.id === it.model || m.id === it.next), first = main.length ? main : all.slice(0, 1), rest = all.filter(m => !first.includes(m)), open = opened.has(provider);
      const mark = h('span'); mark.innerHTML = marks[provider] ?? marks[/google|gemini/.test(provider) ? 'google' : ''] ?? '';
      return h('div.plate.service', null, h('h3', null, mark, all[0].service), [...first, ...open ? rest : []].map(row),
        rest.length > 0 && h('button.more', { 'aria-expanded': String(open), onclick() { open ? opened.delete(provider) : opened.add(provider); draw(); } }, open ? 'Fewer' : `${rest.length} more`));
    });
  }
  function draw() {
    const y = el.scrollTop, at = el.contains(document.activeElement) && document.activeElement.dataset.model;
    el.replaceChildren(leave(), ...(!it ? [h('p.plain', null, failed ? 'This could not be read.' : 'Looking…', failed && h('button.retry', { onclick: () => read() }, 'Retry'))]
      : [windowPlate(), ...(it.stayed ? [h('p.plain', { role: 'status' }, `It stayed on this model: ${it.stayed}`)] : []), ...servicePlates()]));
    el.scrollTop = y;
    if (at) el.querySelector(`[data-model="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }
  async function ask(path, opts) {
    const mine = ++asked;
    try {
      const r = await load(path, { cache: 'no-store', ...opts }), said = await r.json();
      if (mine !== asked) return null;
      if (r.ok) it = said; else failed = true;
      return { ok: r.ok, said };
    } catch { if (mine === asked) failed = true; return null; }
  }
  async function read() { failed = false; if (!it) draw(); await ask('/window'); draw(); }
  async function pick(m) {
    if (going || m.no && m.id !== it.model || m.id === it.model && !it.next) return;
    going = m.id; refused = null;
    draw();
    const r = await ask('/model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m.id }) });
    going = null;
    if (!r?.ok) refused = { id: m.id, why: r?.said?.error ?? 'It did not go through. Tap to try again.' };
    draw();
  }
  return {
    show(view, anew) {
      const c = view.context, says = `${c?.name}|${c?.used}|${view.work.some(w => w.id === 'one')}`;
      if (anew) { it = null; opened = new Set(); refused = null; } else if (says === key || going) return;
      key = says;
      read();
    },
    close() { asked++; it = null; going = null; },
  };
}
