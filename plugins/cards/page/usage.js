// Usage: what is left on each plan, on Home in one glance. Opened inside the same tray: each service with its
// allowances and the models you can move to with one tap. What is not known is not shown.
import { day, h, time } from './bits.js';
import { marks } from './marks.js';

const AGY_INSTALL = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
const SERVICES = { 'claude-code': 'Claude', 'openai-codex': 'ChatGPT', google: 'Gemini' };

export const weekday = at => new Date(at).toLocaleDateString('en-GB', { weekday: 'short' });
export const markOf = id => marks[id] ?? marks[/google|gemini|antigravity/.test(id) ? 'google' : /openai|codex/.test(id) ? 'openai-codex' : /claude|anthropic/.test(id) ? 'claude-code' : ''] ?? '';
const mark = id => { const it = h('span'); it.innerHTML = markOf(id); return it; };

// The next full hour, so it is never promised too early, short enough for a narrow column.
const fullHour = t => { const n = Math.ceil(new Date(t).getHours() + new Date(t).getMinutes() / 60) % 24; return `${n % 12 || 12} ${n < 12 ? 'am' : 'pm'}`; };

// Each plan and what is left of it. A span whose reset has passed is whole again.
export function plansOf(said, t) {
  return (said ?? Object.entries(SERVICES).map(([id, name]) => ({ id, name, windows: [] }))).map(({ id, name, windows }) => ({
    id, name,
    spans: (windows ?? [])
      .filter(w => Number.isFinite(w.used))
      .map(w => {
        const reset = w.resets && w.resets <= t;
        return { name: w.name, left: reset ? 100 : Math.round(Math.min(1, Math.max(0, 1 - w.used)) * 100), resets: reset ? null : (w.resets || null) };
      }),
  }));
}

export function usage({ el, about, leave, open, fetch: load }) {
  el.classList.add('usage-view');
  // The piece on Home.
  const levels = h('span.levels');
  const piece = h('button.piece.usage', { onclick: open, 'aria-label': 'Usage' }, levels);
  let now = {}, drawn = '';

  function glance() {
    const t = about.now();
    const all = plansOf(now.usage, t).map(p => column(p, t));
    const html = all.map(e => e.outerHTML).join();
    // Drawn anew only when it says something else, so nothing under a finger is swapped for its twin.
    if (html !== drawn) { drawn = html; levels.replaceChildren(...all); }
  }

  // A column for each plan, as full as its week is. One nearly gone is red and says when it is back.
  function column({ id, name, spans }, t) {
    const it = spans.find(w => w.name === 'Week') ?? spans[0], low = it?.left <= 10;
    const today = low && it.resets && day(it.resets, t) === 'Today';
    const back = low && it.resets && (today ? time(it.resets) : weekday(it.resets));
    const badge = mark(id); badge.className = 'mark';
    return h(`span.level${!it ? '.none' : low ? '.low' : ''}${!it || it.left < 50 ? '.short' : ''}`, {
      style: `--v:${it?.left ?? 0}`,
      role: 'img',
      'aria-label': it ? `${name}: ${it.left}% left of the week${back ? `, back ${back}` : ''}` : `${name}: could not be read`,
    },
      h('i'),
      h('b', null, it ? `${it.left}` : '–', it && h('small', null, '%')),
      badge,
      back && h(`small.back${today ? '.hour' : ''}`, null, today ? [h('span.exact', null, back), h('span.about', null, fullHour(it.resets))] : back));
  }

  // Opened.
  let it = null, failed = false, asked = 0, key = '', opened = new Set(), going = null, refused = null, on = false, shown = '', askingShare = null, sharingBusy = false;

  function row(m) {
    const active = m.id === it.model, next = m.id === (going ?? it.next);
    const under = refused?.id === m.id ? refused.why : next ? (it.busy ? 'Takes over after this answer' : 'Moving…') : m.no;
    return h(`button.model${active ? '.on' : ''}`, { 'data-model': m.id, 'aria-pressed': String(active), 'aria-disabled': m.no && !active ? 'true' : undefined, onclick: () => pick(m) },
      h('b', null, m.name), active && h('span', null, 'On now'), under && !(active && !next) && h('small', null, under));
  }

  // Ink is the allowance left. The short upright stroke is the share of time left in the same window.
  function allowance({ name, left, resets }, t) {
    const span = name === '5 hours' ? 5 * 36e5 : name === 'Week' ? 7 * 864e5 : 0;
    const pace = span && (resets - t) / span;
    const onDay = resets && day(resets, t) !== 'Today' ? `${weekday(resets)} ` : '';
    return h(`div.allowance${left < 20 ? '.low' : ''}`, null,
      h('div', null, name, resets && h('small', null, `${left ? 'Resets' : 'Continues'} ${onDay}${time(resets)}`)),
      h('span', { 'aria-hidden': true }, h('i', { style: `width:${left}%` }),
        pace > .02 && pace < .98 && h('i.pace', { style: `left:${(pace * 100).toFixed(1)}%`, title: `${Math.round(pace * 100)}% of time left` })),
      h('b', { 'aria-label': `${left}% left` }, `${left}%`));
  }

  // One plate for each service: what is left on it, and its models. The one that is on comes first.
  function servicePlates() {
    const t = about.now();
    const groups = Map.groupBy(it?.models ?? [], m => m.provider);
    const here = it?.models?.find(m => m.id === it.model)?.provider ?? (now.model?.includes('/') ? now.model.slice(0, now.model.indexOf('/')) : null);
    const left = plansOf(now.usage, t);
    const all = [
      ...left.map(p => ({ ...p, models: groups.get(p.id) ?? [] })),
      ...[...groups].filter(([id]) => !left.some(p => p.id === id)).map(([id, models]) => ({ id, name: models[0].service, spans: null, models })),
    ];
    return all.sort((a, b) => (b.id === here) - (a.id === here)).map(({ id, name, spans, models }) => {
      const main = models.filter(m => m.usual || m.id === it?.model || m.id === it?.next);
      const first = main.length ? main : models.slice(0, 1);
      const rest = models.filter(m => !first.includes(m));
      const more = opened.has(id);
      const agy = id === 'google' ? it?.antigravity : null;
      const setupNote = agy && !models.length
        ? agy.status === 'signed-out'
          ? h('p.setup-note', null, 'The Antigravity CLI is on this computer, but not signed in yet. Run ', h('code', null, 'agy'), ' and sign in with Google in your browser. blank never reads, copies or stores your Google sign-in.')
          : h('p.setup-note', null, 'Gemini uses the standalone Antigravity CLI. Install it with ', h('code', null, AGY_INSTALL), ' and run ', h('code', null, 'agy'), ' to sign in with Google. What you say to Gemini goes to Google. blank never reads, copies or stores your Google sign-in.')
        : null;
      const consentNote = id === 'google' && models.length ? h('small.consent-note', null, 'What you say to Gemini goes to Google.') : null;
      const shareAsk = id === 'google' && askingShare
        ? h('div.share-ask', { role: 'group', 'aria-label': 'Share earlier conversation with Google' },
          h('p', null, 'What you say to Gemini goes to Google. Earlier conversation is not sent unless you say yes.'),
          h('div.share-actions', null,
            h('button.share-btn.primary', { onclick: () => doPick(askingShare, false) }, 'Switch without earlier conversation'),
            h('button.share-btn', { onclick: () => doPick(askingShare, true) }, 'Yes, share earlier conversation with Google'),
            h('button.share-cancel', { onclick: () => { askingShare = null; draw(); } }, 'Cancel')))
        : null;
      const shareRow = agy && models.length && !askingShare && typeof agy.share === 'boolean'
        ? h('div.share-row', null,
          h('small', null, agy.share ? 'Earlier conversation is shared with Google.' : 'Earlier conversation is not shared with Google.'),
          h('button.share-toggle', { disabled: sharingBusy, onclick: () => setShare(!agy.share) },
            agy.share ? 'Stop sharing earlier conversation' : 'Share earlier conversation with Google'))
        : null;
      return h('div.plate.service', { 'data-service': id },
        h('h3', null, mark(id), models[0]?.service ?? name),
        spans && (spans.length ? spans.map(w => allowance(w, t)) : h('small.unread', null, 'No numbers yet')),
        setupNote,
        consentNote,
        shareAsk,
        ...[...first, ...(more ? rest : [])].map(row),
        rest.length > 0 && h('button.more', { 'aria-expanded': String(more), onclick() { more ? opened.delete(id) : opened.add(id); draw(); } }, more ? 'Fewer' : `${rest.length} more`),
        shareRow);
    });
  }

  // Two columns on a wide screen, and on a phone one (style.css).
  function draw() {
    if (!on) return;
    const kids = [
      leave(),
      !it && failed && h('div.plain', { role: 'status' }, h('p', null, 'The models could not be read.'), h('button.retry', { onclick: () => read() }, 'Retry')),
      it?.stayed && h('p.plain', { role: 'status' }, `It stayed on this model: ${it.stayed}`),
      ...servicePlates(),
    ].filter(Boolean), html = kids.map(e => e.outerHTML).join();
    if (html === shown) return;
    shown = html;
    const y = el.scrollTop, at = el.contains(document.activeElement) && document.activeElement.dataset.model;
    el.replaceChildren(...kids);
    el.scrollTop = y;
    if (at) el.querySelector(`[data-model="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  async function ask(path, opts) {
    const mine = ++asked;
    try {
      const r = await load(path, { cache: 'no-store', ...opts }), said = await r.json();
      if (mine !== asked) return null;
      if (r.ok) { it = said; failed = false; } else if (!it) failed = true;
      return { ok: r.ok, said };
    } catch { if (mine === asked && !it) failed = true; return null; }
  }

  async function read() { failed = false; draw(); await ask('/window'); draw(); }

  async function setShare(yes) {
    if (sharingBusy || going) return;
    sharingBusy = true;
    draw();
    await ask('/model/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ share: yes }) });
    sharingBusy = false;
    draw();
  }

  async function doPick(m, shareChoice) {
    askingShare = null;
    going = m.id; refused = null;
    draw();
    const payload = typeof shareChoice === 'boolean' ? { model: m.id, share: shareChoice } : { model: m.id };
    const r = await ask('/model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    going = null;
    if (!r?.ok) refused = { id: m.id, why: r?.said?.error ?? 'It did not go through. Tap to try again.' };
    draw();
  }

  async function pick(m) {
    if (going || m.no && m.id !== it.model || m.id === it.model && !it.next) return;
    const toGemini = m.id.startsWith('antigravity/') && !it.model?.startsWith('antigravity/');
    if (toGemini && it.antigravity?.hasHistory && !it.antigravity?.share) {
      askingShare = m; refused = null;
      draw();
      return;
    }
    await doPick(m);
  }

  return {
    piece,
    // What the server says now, and each minute the same again, since what you read grows old.
    show(view) {
      now = view ?? {};
      glance();
      if (!on) return;
      const says = `${now.model ?? ''}|${now.work?.some(w => w.id === 'one')}`;
      if (says === key || going) return draw();
      key = says;
      read();
    },
    open(view, was) {
      on = true;
      it = was?.it ?? null;
      failed = false;
      key = shown = '';
      opened = new Set(was?.opened);
      refused = null;
      askingShare = null;
      sharingBusy = false;
      this.show(view);
    },
    keep: () => ({ it, opened: [...opened] }),
    close() { on = false; asked++; it = null; going = null; askingShare = null; sharingBusy = false; shown = ''; },
    part() { return it?.models?.find(m => m.id === it.model)?.name ?? (failed ? 'unavailable' : 'loading'); },
  };
}
