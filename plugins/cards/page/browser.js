// The Browser on Home: his own, on the device in his hand. An address line, his tabs, and the page itself in a real web view.
// Nothing of it goes through the server or is told to it. What stands behind the page is one of three:
//   the desk app     a <webview> for each tab, with a session of its own (persist:blank) that the desk app holds apart
//   the phone app    its native view, laid over the place kept free for it here (blankShell.view and viewDo), from the app
//                    that says viewGuarded: in one before it, a site could pair the app anew and hear the microphone unasked
//   anything else    cannot hold other sites safely, so an address opens in his normal browser, and this says so
import { h, icon } from './bits.js';
import { add, address, called, front, keep, own, restore, shut, told, turn, web } from './tabs.mjs';
import { called as itsName, round } from './look.js';

const KEPT = 'blank:browser', RADIUS = 24;
const signs = { back: 'M14.5 5.5 8 12l6.5 6.5', forward: 'M9.5 5.5 16 12l-6.5 6.5', reload: 'M19 12a7 7 0 1 1-2.2-5.1M19.2 3.8v4h-4' };
const sign = name => { const it = h('span.icon'); it.innerHTML = `<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path d="${signs[name]}"/></svg>`; return it; };

export function browse({ leave }) {
  const shell = window.blankShell, home = location.origin;
  let s = restore(localStorage.getItem(KEPT), home), on = false;
  // What each tab is doing now. It is not kept.
  const doing = new Map(), of = id => doing.get(id) ?? doing.set(id, { back: false, forward: false, loading: false, wrong: null }).get(id);

  const step = (name, label) => h('button.step', { 'aria-label': label, disabled: true, onclick: () => s.on && far[name](s.on) }, sign(name));
  const back = step('back', 'Page back'), forward = step('forward', 'Page forward'), reload = step('reload', 'Reload');
  const plus = h('button.step', { 'aria-label': 'New tab', onclick: () => { change(add(s)); line.focus(); } }, icon('plus', 21));
  const line = h('input', { type: 'text', inputmode: 'url', enterkeyhint: 'go', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: 'Search or address', 'aria-label': 'Search or address' });
  const no = h('p.no', { role: 'status', hidden: true });
  const tabs = h('div.tabs', { role: 'group', 'aria-label': 'Open tabs' });
  const say = h('p'), again = h('button.again', { onclick: () => far.reload(s.on) }, 'Try again'), note = h('div.web-note', null, say, again);
  const stage = h('div.stage', null, note);
  const el = h('div.view.web', { 'aria-label': 'Browser', role: 'region', tabindex: -1, inert: true }, leave, h('div.bar', null, back, forward, reload, h('label.line', null, line), plus), no, tabs, stage);

  const far = shell?.kind === 'electron' ? desk() : shell?.kind === 'android' && shell.viewGuarded ? phone() : outside();
  el.classList.toggle('outside', !far.holds);

  // He types: an address, or words to search for.
  let refused = 0;
  const refuse = text => { no.textContent = text; no.hidden = !text; clearTimeout(refused); if (text) refused = setTimeout(refuse, 5000, ''); };
  function open() {
    const it = address(line.value, home);
    if (!it) return;
    refuse(it.refused ?? '');
    if (it.refused) return line.select();
    line.blur();
    if (!far.holds) return far.open(it.url);
    if (!s.on) s = add(s);
    const id = s.on;
    s = told(s, id, { url: it.url });
    of(id).wrong = null;
    far.open(id, it.url);
    change(s);
  }
  // A key pressed here is for the line and moves nothing on Home. Esc gives up what he was writing, and the next one leaves.
  line.onkeydown = e => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); open(); }
    if (e.key === 'Escape') { e.preventDefault(); refuse(''); line.blur(); el.focus({ preventScroll: true }); }
  };
  line.onfocus = () => { line.value = front(s)?.url ?? ''; line.select(); };
  line.onblur = () => { line.value = called(front(s)?.url); };

  function change(next) {
    s = next;
    try { localStorage.setItem(KEPT, keep(s)); } catch {}
    draw();
    far.lay();
  }
  // What a page says of itself.
  function heard(id, { url, title, ...now }) {
    if (!s.tabs.some(t => t.id === id)) return;
    const was = of(id).wrong;
    Object.assign(of(id), now);
    const next = told(s, id, { url, title });
    if (keep(next) !== keep(s)) { s = next; try { localStorage.setItem(KEPT, keep(s)); } catch {} }
    draw();
    if (was !== of(id).wrong) far.lay();
  }

  // A tab keeps its own button while it is open, so nothing is swapped under his finger.
  const drawn = new Map();
  let shownTab = null;
  function draw() {
    const t = front(s), now = t ? of(t.id) : null;
    back.disabled = !now?.back; forward.disabled = !now?.forward; reload.disabled = !t?.url;
    if (document.activeElement !== line) line.value = called(t?.url);
    el.classList.toggle('loading', Boolean(now?.loading));
    tabs.hidden = !s.tabs.length;
    for (const [id, it] of drawn) if (!s.tabs.some(t => t.id === id)) { it.remove(); drawn.delete(id); }
    for (const { id, url, title } of s.tabs) {
      let it = drawn.get(id);
      if (!it) {
        const name = h('button.name-of', { onclick: () => { change(turn(s, id)); } });
        it = h('div.tab', null, name, h('button.shut', { 'aria-label': 'Close tab', onclick: () => { far.shut(id); doing.delete(id); change(shut(s, id)); } }, icon('close', 14)));
        drawn.set(id, it);
        tabs.append(it);
      }
      const text = title || called(url) || 'New tab';
      if (it.firstChild.textContent !== text) it.firstChild.textContent = text;
      it.lastChild.setAttribute('aria-label', `Close ${text}`);
      it.classList.toggle('on', id === s.on);
      if (id === s.on && shownTab !== id) { shownTab = id; tabs.scrollLeft = it.offsetLeft - (tabs.clientWidth - it.offsetWidth) / 2; }
      id === s.on ? it.firstChild.setAttribute('aria-current', 'page') : it.firstChild.removeAttribute('aria-current');
    }
    const text = far.holds ? now?.wrong ?? '' : `Other sites can’t be shown inside ${itsName()} here. What you type opens in your normal browser.`;
    say.textContent = text;
    note.hidden = !text;
    again.hidden = !far.holds;
  }

  function desk() {
    const views = new Map();
    function make({ id, url }) {
      const v = document.createElement('webview');
      v.setAttribute('partition', 'persist:blank');
      v.setAttribute('allowpopups', '');
      const said = () => v.ready && views.get(id) === v && heard(id, { url: v.getURL(), title: v.getTitle(), back: v.canGoBack(), forward: v.canGoForward() });
      const tell = (type, then) => v.addEventListener(type, e => views.get(id) === v && then(e));
      tell('dom-ready', () => { v.ready = true; said(); });
      for (const type of ['did-navigate', 'did-navigate-in-page', 'page-title-updated']) tell(type, said);
      tell('did-start-loading', () => heard(id, { loading: true, wrong: null }));
      tell('did-stop-loading', () => { heard(id, { loading: false }); said(); });
      tell('did-fail-load', e => { if (e.isMainFrame && e.errorCode !== -3) heard(id, { loading: false, wrong: 'That page didn’t open.' }); });
      tell('render-process-gone', () => { views.delete(id); v.remove(); heard(id, { back: false, forward: false, loading: false, wrong: 'That page stopped.' }); });
      v.setAttribute('src', url);
      views.set(id, v);
      stage.prepend(v);
      return v;
    }
    return {
      holds: true,
      open(id, url) { const v = views.get(id); if (v) v.ready ? v.loadURL(url).catch(() => {}) : v.setAttribute('src', url); },
      back: id => views.get(id)?.goBack(), forward: id => views.get(id)?.goForward(),
      reload(id) { const v = views.get(id); of(id).wrong = null; v?.ready ? v.reload() : v && (v.remove(), views.delete(id)); far.lay(); draw(); },
      shut(id) { const v = views.get(id); views.delete(id); v?.remove(); },
      // Out of sight a view takes no room, and with it goes a sign-in window that stands over it. A tab is first loaded when he comes to it.
      lay() {
        const t = front(s);
        if (on && t?.url && !views.has(t.id) && !of(t.id).wrong) make(t);
        for (const [id, v] of views) v.classList.toggle('front', on && id === s.on && !of(id).wrong);
      },
    };
  }

  function phone() {
    // `owed`: tabs whose address the app has not been given since this page began. Without one it only moves the view.
    const owed = new Map(s.tabs.map(t => [t.id, t.url]));
    let laid = '', looking = 0;
    shell.viewDo('close'); // what a page before this one may have left standing
    const view = o => { const text = JSON.stringify(o); if (text !== laid) { laid = text; shell.view(text); } };
    const away = () => { cancelAnimationFrame(looking); looking = 0; view({ rect: null }); };
    // The native view lies over everything, so it comes only when the tray stands still, and goes before anything moves.
    function lay() {
      cancelAnimationFrame(looking);
      const t = front(s);
      if (!on || !t?.url || of(t.id).wrong) return away();
      let was = '';
      (function look() {
        const { x, y, width: w, height } = stage.getBoundingClientRect(), now = [x, y, w, height].join();
        if (now !== was || !w || !height || el.closest('.growing')) { was = now; looking = requestAnimationFrame(look); return; }
        looking = 0;
        const url = owed.get(t.id);
        owed.delete(t.id);
        view({ tab: t.id, ...(url && { url }), rect: { x, y, w, h: height }, radius: RADIUS * round() });
        shell.viewDo('say'); // it answers with where this tab is: of a tab behind it says nothing
      })();
    }
    new ResizeObserver(() => on && lay()).observe(stage);
    window.blankView = ({ tab, url, title, canBack, canForward, loading, gone }) => {
      const t = s.tabs.find(t => t.id === tab);
      if (!t || own(url, home)) return;
      if (gone) owed.set(tab, t.url);
      heard(tab, { url, title: title || undefined, back: Boolean(canBack), forward: Boolean(canForward), loading: Boolean(loading), wrong: gone ? 'That page stopped.' : null });
    };
    return {
      holds: true, lay,
      // The app does not load an address it already shows.
      open(id, url) { owed.set(id, url); if (front(s)?.id === id) laid = ''; },
      back: () => shell.viewDo('back'), forward: () => shell.viewDo('forward'),
      reload(id) { if (of(id).wrong) { of(id).wrong = null; owed.set(id, front(s).url); draw(); lay(); } else shell.viewDo('reload'); },
      shut(id) { owed.delete(id); shell.viewDo(`closeTab:${id}`); },
    };
  }

  function outside() {
    s = { tabs: [], on: null };
    return { holds: false, lay() {}, open(url) { window.open(web(url), '_blank', 'noopener,noreferrer'); refuse('Opened in your normal browser.'); } };
  }

  draw();
  return {
    el,
    // Whether he has it in front of him.
    show(now) { if (now !== on) { on = now; far.lay(); } },
    // With nothing open there is only one thing to do. A phone would throw up its keyboard, so there it waits for his tap.
    ready() { if (!front(s)?.url && !matchMedia('(pointer: coarse)').matches) line.focus({ preventScroll: true }); },
  };
}
