// Behind the Model piece on Home, inside its tray: each service with its plans and every signed-in model.
// One tap moves the conversation. What is not known is not shown.
import { day, h, time } from './bits.js';
import { marks } from './marks.js';

const ANTIGRAVITY_URL = 'https://antigravity.google/download';
const svg = (it, inside) => { it.innerHTML = inside; return it; };
export const weekday = at => new Date(at).toLocaleDateString('en-GB', { weekday: 'short' });
export const markOf = id => marks[id] ?? marks[/google|gemini|antigravity/.test(id) ? 'google' : /openai|codex/.test(id) ? 'openai-codex' : /claude|anthropic/.test(id) ? 'claude-code' : ''] ?? '';

export function modelLabel(id) {
  if (!id) return 'Model';
  const raw = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
  return raw.replace(/^claude-/i, '').replace(/(\d)-(\d)/g, '$1.$2').replace(/[-_]+/g, ' ').replace(/\bgpt\b/gi, 'GPT').replace(/\b[a-z]/g, c => c.toUpperCase());
}

export function plansOf(said, t) {
  return (said ?? []).map(({ id, name, windows }) => ({
    id, name,
    spans: (windows ?? [])
      .filter(w => Number.isFinite(w.used) && !(w.resets && w.resets <= t))
      .map(w => ({ name: w.name, left: Math.round(Math.min(1, Math.max(0, 1 - w.used)) * 100), resets: w.resets || null })),
  })).filter(p => p.spans.length);
}

// Ink is the allowance left. The short upright stroke is the share of time left in the same window.
export function allowance({ name, left, resets }, t) {
  const span = name === '5 hours' ? 5 * 36e5 : name === 'Week' ? 7 * 864e5 : 0;
  const pace = span && (resets - t) / span;
  const on = resets && day(resets, t) !== 'Today' ? `${weekday(resets)} ` : '';
  return h(`div.allowance${left < 20 ? '.low' : ''}`, null,
    h('div', null, name, resets && h('small', null, `${left ? 'Resets' : 'Continues'} ${on}${time(resets)}`)),
    h('span', { 'aria-hidden': true }, h('i', { style: `width:${left}%` }),
      pace > .02 && pace < .98 && h('i.pace', { style: `left:${(pace * 100).toFixed(1)}%`, title: `${Math.round(pace * 100)}% of time left` })),
    h('b', { 'aria-label': `${left}% left` }, `${left}%`));
}

export function mind({ el, about, leave, fetch: load, onModels }) {
  el.classList.add('mind-view');
  let now = {}, it = null, failed = false, asked = 0, key = '', opened = new Set(), going = null, refused = null, shown = '', askingShare = null, sharingBusy = false;

  function row(m) {
    const on = m.id === it.model, next = m.id === (going ?? it.next);
    const under = refused?.id === m.id ? refused.why : next ? (it.busy ? 'Takes over after this answer' : 'Moving…') : m.no;
    return h(`button.model${on ? '.on' : ''}`, { 'data-model': m.id, 'aria-pressed': String(on), 'aria-disabled': m.no && !on ? 'true' : undefined, onclick: () => pick(m) },
      h('b', null, m.name), on && h('span', null, 'On now'), under && !(on && !next) && h('small', null, under));
  }
  function servicePlates() {
    const t = about.now(), plans = plansOf(now.usage, t), planMap = new Map(plans.map(p => [p.id, p]));
    const usageMap = new Map((now.usage ?? []).map(u => [u.id, u]));
    const byProvider = it?.models ? Map.groupBy(it.models, m => m.provider) : new Map();
    const here = it?.models?.find(m => m.id === it.model)?.provider ?? (now.model?.includes('/') ? now.model.slice(0, now.model.indexOf('/')) : null);
    const providers = [...byProvider.keys()].sort((a, b) => (b === here) - (a === here));
    for (const p of plans) if (!byProvider.has(p.id)) providers.push(p.id);
    if (it?.antigravity && !providers.includes('google')) providers.push('google');
    return providers.map(provider => {
      const all = byProvider.get(provider) ?? [], plan = planMap.get(provider), rawUsage = usageMap.get(provider);
      const main = all.filter(m => m.usual || m.id === it?.model || m.id === it?.next), first = main.length ? main : all.slice(0, 1), rest = all.filter(m => !first.includes(m)), open = opened.has(provider);
      const icon = markOf(provider), title = all[0]?.service ?? plan?.name ?? rawUsage?.name ?? (provider === 'google' ? 'Gemini' : provider);
      const agy = provider === 'google' ? it?.antigravity : null;
      const setupNote = agy && !all.length
        ? agy.status === 'signed-out'
          ? h('p.setup-note', null, 'Antigravity is on this computer, but not signed in yet. Open Antigravity (or run ', h('code', null, 'agy'), ') and sign in with Google in its own window. blank never reads, copies or stores your Google sign-in.')
          : h('p.setup-note', null, 'Gemini uses your own Antigravity app, signed in by you in Google’s own window. Install it from ', h('a', { href: ANTIGRAVITY_URL, target: '_blank', rel: 'noopener' }, 'antigravity.google/download'), '. blank never installs it for you, and never reads, copies or stores your Google sign-in.')
        : null;
      const consentNote = provider === 'google' && all.length ? h('small.consent-note', null, 'What you say to Gemini goes to Google.') : null;
      const shareAsk = provider === 'google' && askingShare
        ? h('div.share-ask', { role: 'group', 'aria-label': 'Share earlier conversation with Google' },
          h('p', null, 'What you say to Gemini goes to Google. Earlier conversation is not sent unless you say yes.'),
          h('div.share-actions', null,
            h('button.share-btn.primary', { onclick: () => doPick(askingShare, false) }, 'Switch without earlier conversation'),
            h('button.share-btn', { onclick: () => doPick(askingShare, true) }, 'Yes, share earlier conversation with Google'),
            h('button.share-cancel', { onclick: () => { askingShare = null; draw(); } }, 'Cancel')))
        : null;
      const shareRow = agy && all.length && !askingShare && typeof agy.share === 'boolean'
        ? h('div.share-row', null,
          h('small', null, agy.share ? 'Earlier conversation is shared with Google.' : 'Earlier conversation is not shared with Google.'),
          h('button.share-toggle', { disabled: sharingBusy, onclick: () => setShare(!agy.share) },
            agy.share ? 'Stop sharing earlier conversation' : 'Share earlier conversation with Google'))
        : null;
      return h('div.plate.service', { 'data-service': provider },
        h('h3', null, icon && svg(h('span'), icon), title),
        ...(plan ? plan.spans.map(w => allowance(w, t)) : rawUsage ? [h('small', null, 'No numbers yet')] : []),
        setupNote,
        consentNote,
        shareAsk,
        ...[...first, ...(open ? rest : [])].map(row),
        rest.length > 0 && h('button.more', { 'aria-expanded': String(open), onclick() { open ? opened.delete(provider) : opened.add(provider); draw(); } }, open ? 'Fewer' : `${rest.length} more`),
        shareRow);
    });
  }
  function draw() {
    const plates = servicePlates();
    const kids = [
      leave(),
      !it && failed && h('div.plain', { role: 'status' }, h('p', null, 'The models could not be read.'), h('button.retry', { onclick: () => read() }, 'Retry')),
      !it && !failed && !plates.length && h('p.plain', null, 'Looking…'),
      it?.stayed && h('p.plain', { role: 'status' }, `It stayed on this model: ${it.stayed}`),
      ...plates,
    ].filter(Boolean);
    const html = kids.map(e => e.outerHTML).join();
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
      if (r.ok) { it = said; failed = false; onModels?.(said.models ?? []); } else if (!it) failed = true;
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
    show(view, anew) {
      now = view ?? {};
      const says = `${now.model ?? ''}|${now.work?.some(w => w.id === 'one')}`;
      if (anew) { it = null; failed = false; shown = ''; opened = new Set(); refused = null; askingShare = null; sharingBusy = false; key = says; read(); return; }
      if (says === key || going) { draw(); return; }
      key = says;
      read();
    },
    close() { asked++; it = null; going = null; askingShare = null; sharingBusy = false; shown = ''; },
  };
}
