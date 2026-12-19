// The agent's browser: an agent's request, carried out in this window's web view while the person watches.
const pause = ms => new Promise(r => setTimeout(r, ms));

// The one script put into the web view: it reads the page and presses and types. Synchronous: Android's
// evaluateJavascript cannot wait for a promise. What it numbered is remembered on the page's own window.
function hand(a) {
  const refs = window.__blankRefs ?? [], line = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const now = () => `Now at ${document.title ? `"${line(document.title)}" ` : ''}${location.href}.`;
  if (a.action === 'look') {
    const PRESS = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=searchbox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]';
    const out = [], list = [];
    const walk = n => {
      if (n.nodeType === 3) { const t = line(n.textContent); if (t) out.push(t); return; }
      if (n.nodeType !== 1 || /^(script|style|noscript|template|head|svg)$/i.test(n.tagName)) return;
      const css = getComputedStyle(n);
      if (css.display === 'none' || n.hidden) return;
      if (n.getAttribute('aria-hidden') === 'true') {
        for (const m of n.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')) {
          if (m.parentElement?.closest('[role="dialog"],[aria-modal="true"],dialog[open]')) continue;
          const mr = m.getBoundingClientRect();
          if (mr.width || mr.height) walk(m);
        }
        return;
      }
      const block = !/^inline/.test(css.display);
      if (block) out.push('\n');
      if (/^H[1-6]$/.test(n.tagName)) out.push('#'.repeat(n.tagName[1])); // headings marked, as in markdown
      const r = n.getBoundingClientRect();
      if (n.matches(PRESS) && !n.disabled && css.visibility !== 'hidden' && r.width && r.height) {
        list.push(n);
        const field = /^(input|select|textarea)$/i.test(n.tagName) || n.isContentEditable;
        const kind = n.getAttribute('role') || (n.tagName === 'INPUT' ? `${n.type} field` : n.tagName === 'A' ? 'link' : n.tagName.toLowerCase());
        const name = line(n.getAttribute('aria-label') || (field ? n.labels?.[0]?.innerText || n.placeholder || n.name : n.innerText) || n.title || n.querySelector('img')?.alt || n.querySelector('[aria-label]')?.getAttribute('aria-label') || n.querySelector('svg title')?.textContent || n.value || (n.tagName === 'A' ? n.getAttribute('href') : ''));
        const value = field && n.type !== 'password' ? line(n.tagName === 'SELECT' ? n.selectedOptions[0]?.text : n.value ?? n.innerText) : '';
        out.push(`[${list.length}] ${kind} "${name.slice(0, 120)}"${value ? ` = "${value.slice(0, 200)}"` : ''}${n.checked ? ' (checked)' : ''}`);
        if (field || n.tagName !== 'DIV' || !n.querySelector(PRESS)) return; // its text is its name
      }
      for (const c of n.shadowRoot ? n.shadowRoot.childNodes : []) walk(c);
      for (const c of n.childNodes) walk(c);
      if (block) out.push('\n');
    };
    walk(document.body ?? document.documentElement);
    window.__blankRefs = list;
    const text = out.join(' ').replace(/ *\n[\s]*/g, '\n').trim(), cut = text.length > 15000;
    return { ok: `Address: ${location.href}\nTitle: ${line(document.title)}\n\n${cut ? text.slice(0, 15000) + '\n[The page goes on: cut here at 15,000 characters. Scroll and look again for more.]' : text}` };
  }
  if (a.action === 'scroll') {
    const dy = Number(a.dy) || innerHeight * 0.8, y = scrollY;
    scrollBy(0, dy);
    let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (scrollY === y) while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
    if (scrollY === y && e) e.scrollBy(0, dy);
    return { ok: `Scrolled. ${now()} Look again to see what is in view.` };
  }
  const keyed = (el, key) => {
    const down = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true });
    el.dispatchEvent(down);
    if (key === 'Enter') el.dispatchEvent(new KeyboardEvent('keypress', { key, code: key, keyCode: 13, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, code: down.code, bubbles: true, cancelable: true }));
    // A form submits on Enter unless the site took the key itself.
    if (key === 'Enter' && !down.defaultPrevented && el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
  };
  // upload: the files arrive first in pieces (put), as one call into Android's web view takes a string; then they are
  // set on the file field the ref is, or holds, or is nearest to (a site often hides it behind a button), no picker.
  if (a.action === 'put') { const p = a.fresh ? window.__blankPut = [] : window.__blankPut ?? []; p[a.i] = (p[a.i] ?? '') + a.data; return { ok: '' }; }
  if (a.action === 'upload') {
    const parts = window.__blankPut ?? [], at = refs[Number(a.ref) - 1], file = e => e?.matches?.('input[type=file]') ? e : null;
    delete window.__blankPut;
    if (a.ref != null && !at?.isConnected) return { error: `There is no ref ${a.ref} on this page now: look again.` };
    if (a.files.some((f, i) => (parts[i] ?? '').length !== f.length)) return { error: 'The page changed while the files were being sent: try again.' };
    const dt = new DataTransfer();
    a.files.forEach((f, i) => dt.items.add(new File([Uint8Array.from(atob(parts[i] ?? ''), c => c.charCodeAt(0))], f.name, { type: f.type })));
    const fill = el => { el.files = dt.files; for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true })); };
    let input = file(at) ?? file(at?.control);
    if (!input && at) { // a button: press it, and the file field the page opens (now or within 8 s) gets the files, no picker
      const take = e => { if (!e.target?.matches?.('input[type=file]')) return; e.preventDefault(); e.stopImmediatePropagation(); input = e.target; stop(); fill(input); };
      const P = HTMLInputElement.prototype, click = P.click; // a field never put in the page fires no event: catch its click() too
      const stop = () => { removeEventListener('click', take, true); document.removeEventListener('click', take, true); P.click = click; };
      P.click = function () { if (this.type !== 'file' || this.isConnected) return click.call(this); input = this; stop(); fill(this); };
      addEventListener('click', take, true); document.addEventListener('click', take, true); setTimeout(stop, 8000);
      at.click();
      return { ok: `Pressed it; ${input ? 'the page opened its file field and it got' : 'the next file field the page opens (within 8 s) gets'} ${a.files.map(f => f.name).join(', ')}. ${now()}` };
    }
    for (let n = at?.parentElement ?? document.documentElement; !input && n; n = n.parentElement) input = n.querySelector('input[type=file]');
    if (!input) return { error: 'There is no file field on this page.' };
    fill(input);
    const names = a.files.map(f => f.name).join(', ');
    return { ok: `Put ${names} into the file field${a.files.length > 1 && !input.multiple ? ' (it takes one file: the page may use only the first)' : ''}. ${now()}` };
  }
  // Trusted typing (the shell types, as a person would): the field focused with what it holds selected, so the
  // text replaces it; between characters into one-character code fields, the next field when the page has not moved on
  // by itself; then what the field holds.
  const active = () => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e; };
  const pick = e => { e.focus(); if (e.isContentEditable) document.execCommand('selectAll'); else try { e.select?.(); } catch {} };
  if (a.action === 'advance') {
    const e = active();
    if (!e || !(e.maxLength > 0) || String(e.value ?? '').length < e.maxLength) return { ok: '' };
    const all = [...document.querySelectorAll('input:not([type=hidden]):not([disabled])')], next = all[all.indexOf(e) + 1];
    if (next) pick(next);
    return { ok: '' };
  }
  if (a.action === 'typed') {
    const e = refs[Number(a.ref) - 1], v = e?.isContentEditable ? e.innerText : e?.value;
    return { ok: String(v ?? ''), secret: e?.type === 'password' };
  }
  if (a.action === 'paint') {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0.001';
    document.documentElement.append(d);
    void d.offsetWidth;
    requestAnimationFrame(() => d.remove());
    return { ok: '' };
  }
  if (a.action === 'key') { keyed(document.activeElement ?? document.body, String(a.key || 'Enter')); return { ok: `Pressed ${a.key || 'Enter'}. ${now()}` }; }
  const el = refs[Number(a.ref) - 1];
  if (!el?.isConnected) return { error: `There is no ref ${a.ref} on this page now: look again.` };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (a.action === 'frame') { // where it is now, in fractions of what is in view, for see
    const r = el.getBoundingClientRect(), v = visualViewport;
    return { ok: '', at: { x: (r.left - v.offsetLeft) / v.width, y: (r.top - v.offsetTop) / v.height, w: r.width / v.width, h: r.height / v.height } };
  }
  if (a.action === 'click') {
    const r = el.getBoundingClientRect(), at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const t of ['pointerdown', 'mousedown']) el.dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, at));
    el.focus?.();
    for (const t of ['pointerup', 'mouseup']) el.dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, at));
    el.click();
    return { ok: `Clicked [${a.ref}]. ${now()}` };
  }
  if (a.action === 'focus') {
    if (el.tagName === 'SELECT') return { ok: 'select' };
    pick(el);
    return { ok: 'field', max: el.maxLength > 0 ? el.maxLength : 0 };
  }
  if (a.action === 'type') {
    const text = String(a.text ?? '');
    el.focus();
    if (el.tagName === 'SELECT') { const o = [...el.options].find(o => o.text.trim() === text || o.value === text); if (!o) return { error: `[${a.ref}] has no option "${text}".` }; el.value = o.value; }
    else if (el.isContentEditable) { document.execCommand('selectAll'); document.execCommand('insertText', false, text); }
    // Else the value's own setter, so frameworks that track it (React) notice the change.
    else { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, text); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })); }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (a.submit) keyed(el, 'Enter');
    return { ok: `Typed into [${a.ref}]${a.submit ? ' and pressed Enter' : ''}. ${now()}` };
  }
  return { error: `No action ${a.action}.` };
}

const EKEYS = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space' };

export function makeBrowser({ $, shell, web, store, send, address, openBrowser, openBackgroundBrowser, go, createTab, activateTab, closeTab, listTabs }) {
  // The server hands a request to the kind of window the agent named, else desk when open, else phone (used last within a kind).
  let usedAt = 0;
  for (const e of ['pointerdown', 'keydown', 'focus']) addEventListener(e, () => { if (shell && (e === 'focus' || Date.now() - usedAt > 3000) && send({ op: 'used' })) usedAt = Date.now(); }, true);

  // Into the web view: Electron's <webview> runs it itself; the Android shell answers through blankViewResult.
  const evals = new Map();
  globalThis.blankViewResult = (id, json) => { evals.get(id)?.(json); evals.delete(id); };
  // A page that stops answering (a hung script, a dialog) is reloaded rather than waited on, so the next look works.
  async function inView(a) {
    const js = `(${hand})(${JSON.stringify(a)})`, id = String(Math.random()).slice(2);
    const answer = shell.kind === 'electron'
      ? web.el.executeJavaScript(js, true) // as his own gesture: Chromium skips history entries left without one
      : new Promise(r => { evals.set(id, r); shell.viewEval(id, js); }).then(json => JSON.parse(json || 'null'));
    const r = await Promise.race([answer, pause(15000)]);
    if (r) return r;
    evals.delete(id); $('web-reload').click();
    return { error: 'The page stopped answering, so it was reloaded: look again.' };
  }

  // Typing the way a person does: the shell sends real input (Electron's insertText and key events; Android's key events
  // or its keyboard's input connection), which pages built on frameworks believe, where a script's own events are
  // ignored. A shell without it (an older phone app) gets the value set by script.
  const trusted = () => shell.kind === 'electron' || Boolean(shell.viewType);
  async function shellType(text) {
    if (shell.kind !== 'electron') return shell.viewType(text);
    const was = document.activeElement; web.el.focus(); await web.el.insertText(text); was?.focus?.();
  }
  async function shellKey(key) {
    if (shell.kind !== 'electron') return shell.viewKey(key);
    const was = document.activeElement, code = EKEYS[key] ?? key, char = key === 'Enter' ? '\r' : key.length === 1 ? key : null;
    web.el.focus();
    web.el.sendInputEvent({ type: 'keyDown', keyCode: code });
    if (char) web.el.sendInputEvent({ type: 'char', keyCode: char });
    web.el.sendInputEvent({ type: 'keyUp', keyCode: code });
    await pause(50); was?.focus?.();
  }
  const formatTabs = () => {
    const all = listTabs ? listTabs() : [];
    if (!all.length) return 'No tabs open.';
    return `Open tabs (${all.length}):\n` + all.map(t => `[${t.id}]${t.active ? ' (active)' : ''} ${t.title ? `"${t.title}" — ` : ''}${t.url || 'about:blank'}`).join('\n');
  };
  const at = () => {
    const tabNote = web.activeTab ? ` [tab ${web.activeTab.id}${web.tabs?.length > 1 ? ` of ${web.tabs.length}` : ''}]` : '';
    return `Now at ${web.title ? `"${web.title}" ` : ''}${web.url}.${tabNote}`;
  };
  async function typeTrusted(a) {
    const f = await inView({ action: 'focus', ref: a.ref });
    if (f.error || f.ok === 'select') return inView(a);
    const text = String(a.text ?? ''), each = f.max > 0 && f.max < text.length;
    if (!text) await shellKey('Backspace');
    for (const [i, part] of (each ? [...text] : [text]).entries()) {
      if (each && i) await inView({ action: 'advance' });
      await shellType(part); await pause(each ? 80 : 150);
    }
    const got = await inView({ action: 'typed', ref: a.ref });
    // Not taken (a field that refuses key events, an old shell): the value set by script, as before.
    if (!each && !got.secret && text && !String(got.ok ?? '')) return inView(a);
    if (a.submit) await shellKey('Enter');
    const holds = got.secret ? '' : ` It holds "${String(got.ok).slice(0, 200)}".`;
    return { ok: `Typed into [${a.ref}]${each ? ` one character at a time across its ${text.length} fields` : ''}${a.submit ? ' and pressed Enter' : ''}.${holds} ${at()}` };
  }

  // see: what the web view shows, as a picture (PNG, at most 1200 pixels on its longer side), or the part of it that ref
  // is, scrolled into view. A minimized panel is seen at its full size. Bound capture wait and nudge one repaint if
  // Chromium stalls (e.g. over a modal or occluded window) rather than hanging until the server times out.
  async function see(a) {
    const f = a.ref == null ? null : await inView({ action: 'frame', ref: a.ref });
    if (f?.error) return f;
    if (f) await pause(300);
    const what = `What the browser shows${f ? ` of [${a.ref}]` : ''}. ${at()}`;
    if (shell.kind === 'electron') {
      const grab = () => Promise.race([web.el.capturePage().catch(() => null), pause(8000).then(() => null)]);
      let all = await grab();
      if (!all || !all.getSize().width || !all.getSize().height) {
        await inView({ action: 'paint' }).catch(() => {});
        await pause(200);
        all = await grab();
      }
      if (!all) return { error: 'The desk browser did not return a screenshot in time (a modal or occluded window may be blocking capture).' };
      const { width, height } = all.getSize(), c = { x: 0, y: 0, w: 1, h: 1, ...f?.at };
      if (!width || !height) return { error: 'The desk browser returned an empty screenshot.' };
      const x = Math.max(0, Math.round(c.x * width)), y = Math.max(0, Math.round(c.y * height));
      const w = Math.max(1, Math.min(width - x, Math.round(c.w * width))), h = Math.max(1, Math.min(height - y, Math.round(c.h * height))), k = Math.min(1, 1200 / Math.max(w, h));
      const part = all.crop({ x, y, width: w, height: h }).resize({ width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
      return { ok: { text: what, image: part.toDataURL().split(',')[1] } };
    }
    if (!shell.viewShot) return { error: 'This phone app cannot see the page yet: it needs its update.' };
    const id = String(Math.random()).slice(2);
    const raw = await Promise.race([
      new Promise(done => { evals.set(id, done); shell.viewShot(id, JSON.stringify(f?.at ?? null)); }),
      pause(15000).then(() => { evals.delete(id); return null; }),
    ]);
    const r = JSON.parse(raw || 'null');
    return r?.image ? { ok: { text: what, image: r.image } } : { error: r?.error ?? 'The phone did not return a screenshot in time.' };
  }

  // Loading has settled (or ten seconds passed).
  async function settled() { await pause(500); for (const end = Date.now() + 10000; Date.now() < end && (web.loading || !web.url || web.url === 'about:blank' || shell.kind === 'electron' && !web.el?.ready); ) await pause(150); await pause(300); }
  let agents = 0, busyHold = null;
  const setAgentBusy = on => {
    clearTimeout(busyHold);
    if (on) {
      $('panel-agent').hidden = false;
      for (const id of ['browser', 'dash-browser', 'bar-browser']) $(id)?.classList.add('agent-live');
      return;
    }
    $('panel-agent').hidden = true;
    busyHold = setTimeout(() => {
      if (agents > 0) return;
      for (const id of ['browser', 'dash-browser', 'bar-browser']) $(id)?.classList.remove('agent-live');
    }, 2500);
  };
  return async function browse({ id, op, ...a }) {
    setAgentBusy(++agents > 0);
    try {
      if (a.action === 'tabs') { send({ op: 'browsed', id, result: formatTabs() }); return; }
      if (a.action === 'close') {
        const target = a.tab ?? web.activeTab?.id;
        if (target == null || !closeTab?.(target)) throw new Error(`No tab ${target ?? ''}. ${formatTabs()}`);
        send({ op: 'browsed', id, result: `Closed tab [${target}].\n${formatTabs()}` });
        return;
      }
      if (a.tab != null && !activateTab?.(a.tab)) throw new Error(`No tab ${a.tab}.\n${formatTabs()}`);
      if (a.action === 'open' && !String(a.url ?? '').trim()) throw new Error('open needs a url');
      const src = a.action === 'open' ? address(String(a.url)) : undefined, moves = ['open', 'back', 'forward'].includes(a.action);
      const newTab = a.action === 'open' && Boolean(a.newTab);
      if (src) { web.loading = true; web.url = null; store.set('browser', src); } // until the view says it loaded something: it may not have begun yet
      const wantVisible = a.action === 'show' || Boolean(a.show);
      if (wantVisible) {
        if ($('panel').hidden || web.bg || web.mini || !$('browser').classList.contains('in')) openBrowser(src, { newTab });
        else if (newTab) createTab?.(src, { activate: true });
        else if (src) go(src);
      } else if ($('panel').hidden) openBackgroundBrowser(src, { newTab });
      else if (!$('browser').classList.contains('in')) openBrowser(src, { newTab });
      else if (newTab) createTab?.(src, { activate: true });
      else if (src) go(src);
      if (a.action === 'show') { send({ op: 'browsed', id, result: `Brought the browser into view. ${at()}\n${formatTabs()}` }); return; }
      if (moves && a.action !== 'open') go(null, a.action === 'back' ? -1 : 1);
      await (moves ? settled() : (async () => { for (let n = 0; n < 40 && shell.kind === 'electron' && !web.el?.ready; n++) await pause(250); })());
      if (a.action === 'upload') { // the files go in a megabyte at a time; only their names and lengths with the upload itself
        for (const [i, f] of (a.files ?? []).entries()) for (let o = 0; o < f.data.length || !o; o += 1e6) await inView({ action: 'put', i, fresh: !i && !o, data: f.data.slice(o, o + 1e6) });
        a = { action: 'upload', ref: a.ref, files: (a.files ?? []).map(f => ({ name: f.name, type: f.type, length: f.data.length })) };
      }
      const r = moves && a.action !== 'open' ? { ok: `Went ${a.action}. ${at()}` } : a.action === 'see' ? await see(a) : a.action === 'type' && trusted() ? await typeTrusted(a)
        : a.action === 'key' && trusted() ? (await shellKey(String(a.key || 'Enter')), { ok: `Pressed ${a.key || 'Enter'}. ${at()}` }) : await inView(moves ? { action: 'look' } : a);
      if (r.error) throw new Error(r.error);
      if (['click', 'type', 'key', 'upload'].includes(a.action)) { await settled(); r.ok = r.ok.replace(/Now at .*$/, `${at()} Look again before using refs.`); }
      if (a.action === 'open' && typeof r.ok === 'string' && web.activeTab) r.ok = `Tab: [${web.activeTab.id}] (${web.tabs?.length ?? 1} open)\n` + r.ok;
      send({ op: 'browsed', id, result: r.ok });
    } catch (e) { send({ op: 'browsed', id, error: e.message || String(e) }); }
    finally { setAgentBusy(--agents > 0); }
  };
}
