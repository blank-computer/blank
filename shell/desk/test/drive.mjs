// Drives the desk app from inside, for proofs without a screen: `electron test/drive.mjs <scenario>
// --user-data-dir=<empty folder>` (see test/headless.sh). It stands in a small server for the page (test/page.html),
// answers the permission dialog itself, records what would leave for the system's browser, then loads main.mjs
// and checks. Pictures go to ../../shots/desk (git-ignored). Scenarios: real, welcome, web, google, pair, unreachable, second.
import { app, BrowserWindow, WebContentsView, clipboard, dialog, nativeImage, session, shell, webContents } from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

setTimeout(() => { console.log('FAIL: timed out'); app.exit(2); }, 150000).unref();
const scenario = process.argv.find(a => ['real', 'welcome', 'browse', 'typing', 'agent', 'web', 'google', 'google-views', 'apps', 'pair', 'unreachable', 'second'].includes(a));
const SHOTS = join(import.meta.dirname, '../../../shots', ['browse', 'typing', 'agent'].includes(scenario) ? 'browse' : 'desk');
mkdirSync(SHOTS, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'desk-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const v = await fn(); if (v) return v; }
  throw new Error(`waited for ${what}`);
}
let failed = 0;
const check = (ok, said) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${said}`); if (!ok) failed++; };
const shot = async (w, name) => { writeFileSync(join(SHOTS, name), (await w.webContents.capturePage()).toPNG()); console.log(`shot ${name}`); };
const main = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http') || w.getContentSize()[0] > 600);
const guest = () => webContents.getAllWebContents().find(c => c.getType() === 'webview');
const settled = c => until('a page to load', () => !c.isLoading(), 30000);

// What leaves, and the person's answers to the permission dialog.
const external = [], asked = [];
shell.openExternal = async url => { external.push(url); };
dialog.showMessageBox = async (_, o) => { asked.push(o.message); return { response: o.message.includes('localhost') ? 1 : 0 }; };

// The stand-in for the page's server.
const SECRET = 'desk-test-secret-not-real';
function fixture(port = 0) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const send = (type, body, more = {}) => { res.writeHead(200, { 'content-type': type, ...more }); res.end(body); };
    if (path === '/health') return send('application/json', '{"busy":false}');
    if (path === '/') return send('text/html', readFileSync(join(import.meta.dirname, 'page.html')));
    if (path === '/echo') return send('application/json', JSON.stringify(req.headers));
    if (path === '/file.txt') return send('text/plain', 'a download\n', { 'content-disposition': 'attachment; filename="desk-test.txt"' });
    // A site's hidden file field behind a button (as Instagram's): what it was given, with a sum of its bytes.
    if (path === '/pick') return send('text/html', `<title>pick</title><button id=b onclick="f.click()">Select from computer</button><input id=f type=file multiple hidden accept="image/*"><p id=o>nothing yet</p>
      <script>f.onchange = async () => { o.textContent = 'got ' + (await Promise.all([...f.files].map(async x => x.name + ' ' + x.size + ' ' + x.type + ' ' + new Uint8Array(await x.arrayBuffer()).reduce((s, b) => (s + b) % 65536, 0)))).join(', '); };</script>`);
    // A sign-up form whose scripts believe only real input (isTrusted), as a framework form like GitHub's: a field in a
    // custom element that names the address as it is typed and enables Next, a code split over six one-character
    // fields that move on by themselves, six that do not, a field that shows the last key, and Enter submits.
    if (path === '/form') return send('text/html', `<title>form</title><form id=f><name-check><input id=n aria-label="Organization name"></name-check>
      <p id=u>Your URL will be: https://example.org/</p><button id=next disabled>Next</button>
      <p>${'<input class=c maxlength=1 aria-label=code>'.repeat(6)}</p><p>${'<input class=d maxlength=1 aria-label=still>'.repeat(6)}</p>
      <input id=k aria-label="Last key"><p id=o>not sent</p></form><script>
      customElements.define('name-check', class extends HTMLElement { connectedCallback() { this.querySelector('input').addEventListener('input', e => {
        if (!e.isTrusted) return; u.textContent = 'Your URL will be: https://example.org/' + e.target.value; next.disabled = !e.target.value; }); } });
      const cs = [...document.querySelectorAll('.c')];
      cs.forEach((c, i) => c.addEventListener('input', e => { if (e.isTrusted && c.value && cs[i + 1]) cs[i + 1].focus(); }));
      k.addEventListener('keydown', e => { if (e.isTrusted && e.key.length === 1) { e.preventDefault(); k.value = 'pressed ' + e.key; } });
      f.onsubmit = e => { e.preventDefault(); o.textContent = 'sent ' + (n.value || 'blank') + ' ' + cs.map(c => c.value).join('') + ' ' + [...document.querySelectorAll('.d')].map(c => c.value).join(''); };
      </script>`);
    if (path === '/opener') return send('text/html', '<a id=a href="/landed" target="_blank">open</a><button id=b onclick="window.open(\'/landed?sized\',\'x\',\'width=400,height=300\')">popup</button>');
    send('text/html', `<title>${path}</title><p>${path}`);
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}

let server;
if (!['real', 'welcome', 'browse', 'typing', 'agent', 'apps'].includes(scenario)) {
  process.env.BLANK_HOME = tmp;
  if (scenario !== 'unreachable') server = await fixture();
  const port = server?.address().port ?? 5999;
  process.env.BLANK_PORT = String(port);
  if (scenario !== 'pair') writeFileSync(join(tmp, 'secret'), SECRET);
}
// A size kept from before, to see it come back.
if (scenario === 'unreachable') writeFileSync(join(app.getPath('userData'), 'window.json'), JSON.stringify({ bounds: { x: 0, y: 0, width: 1100, height: 700 } }));
const seconds = [];
app.on('second-instance', (_, argv, __, data) => seconds.push(data));
// Electron emits ready only once this module has finished evaluating: nothing below may await it at the top.
await import('../main.mjs');
app.whenReady().then(run);
async function run() {
app.setPath('downloads', mkdtempSync(join(tmpdir(), 'desk-downloads-')));
const origin = server && `http://127.0.0.1:${server.address().port}`;

try {
  if (scenario === 'real') {
    const w = await until('the window', () => main()?.webContents.getURL().startsWith('http') && main());
    w.setContentSize(1280, 800);
    await settled(w.webContents); await wait(3000);
    check(await w.webContents.executeJavaScript('JSON.stringify(window.blankShell)') === '{"kind":"electron"}', 'the page sees blankShell {kind: electron}');
    await shot(w, 'page.png');
    // The page's own browser in the floating panel, if this page makes the <webview> yet.
    await w.webContents.executeJavaScript('document.getElementById("browser")?.click()'); await wait(2000);
    await w.webContents.executeJavaScript('const u = document.getElementById("web-url"); if (u) { u.value = "en.wikipedia.org/wiki/Desk"; document.getElementById("web-go").requestSubmit(); }');
    const g = await until('the page\'s web view', guest, 10000).catch(() => null);
    if (g) {
      await settled(g); await wait(2500);
      check(g.session === session.fromPartition('persist:blank'), `the page made a <webview> (${g.getURL()}), in persist:blank`);
      await shot(w, 'page-browser.png');
    } else console.log('the page made no <webview> yet');
  }

  // The agent's browser through the real server: POST /browse as the tool sends it, to this window (pressed last).
  if (['browse', 'typing', 'agent'].includes(scenario)) {
    const w = await until('the window', () => main()?.webContents.getURL().startsWith('http') && main());
    w.setContentSize(1280, 800);
    await settled(w.webContents); await wait(3000);
    const used = () => w.webContents.executeJavaScript('dispatchEvent(new PointerEvent("pointerdown")); true');
    await used();
    if (scenario === 'agent') { console.log('connected: waiting for an agent'); await wait(130000); throw new Error('done waiting'); }
    const secret = readFileSync(join(process.env.BLANK_HOME ?? join(process.env.HOME, '.blank'), 'secret'), 'utf8').trim();
    const browse = async (action, picture) => {
      const asked = fetch(`http://127.0.0.1:${process.env.BLANK_PORT ?? 5070}/browse`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(action) }).then(r => r.json());
      if (picture) { // while the request is still being carried out, once its page has loaded: the quiet line shows
        await until('the page under the quiet line', async () => !guest()?.isLoading() && guest()?.getURL().includes(picture.at) &&
          await w.webContents.executeJavaScript('!document.getElementById("panel-agent").hidden'), 15000).catch(e => console.log(e.message));
        await shot(w, picture.name);
      }
      const r = await asked;
      console.log(`--- ${JSON.stringify(action)}\n${(r.result?.text ?? r.result ?? `ERROR ${r.error}`).slice(0, 700)}`);
      return r;
    };
    const ref = (text, re) => Number(new RegExp(`\\[(\\d+)\\] ${re.source}`).exec(text)?.[1]);
    if (scenario === 'typing') {
      const page = await fixture();
      let r = await browse({ action: 'open', url: `http://127.0.0.1:${page.address().port}/form`, window: 'desk' });
      const field = async name => ref((await browse({ action: 'look' })).result, new RegExp(`text field "${name}"`)); // refs move as Next enables
      r = await browse({ action: 'type', ref: await field('Organization name'), text: 'old' });
      r = await browse({ action: 'type', ref: await field('Organization name'), text: 'acme-labs' });
      r = await browse({ action: 'look' });
      check(/Your URL will be: https:\/\/example\.org\/acme-labs\n/.test(r.result) && /\[\d+\] button "Next"/.test(r.result), `type: the page's own script saw it (the address and Next): ${/Your URL[^\n]*/.exec(r.result)?.[0]}`);
      check(/= "acme-labs"/.test(r.result), 'type replaced what the field held');
      r = await browse({ action: 'type', ref: await field('code'), text: '123456' });
      console.log(r.result);
      r = await browse({ action: 'type', ref: await field('still'), text: '987654' });
      console.log(r.result);
      r = await browse({ action: 'type', ref: await field('Last key'), text: '' });
      r = await browse({ action: 'key', key: 'q' });
      r = await browse({ action: 'look' });
      check(/= "pressed q"/.test(r.result), `key q reached the page as a real key: ${/Last key[^\n]*/.exec(r.result)?.[0]}`);
      r = await browse({ action: 'type', ref: await field('Organization name'), text: 'acme-labs', submit: true });
      r = await browse({ action: 'look' });
      check(/sent acme-labs 123456 987654/.test(r.result), `Enter submitted, with both codes whole: ${/sent [^\n]*|not sent/.exec(r.result)?.[0]}`);
      await shot(w, 'browse-typing.png');
      // see: a picture of what the browser shows, or of one element.
      const pic = (r, name) => { if (r.result?.image) writeFileSync(join(SHOTS, name), Buffer.from(r.result.image, 'base64')); return r.result?.image ? nativeImage.createFromBuffer(Buffer.from(r.result.image, 'base64')).getSize() : {}; };
      const wide = guest().executeJavaScript('innerWidth');
      r = await browse({ action: 'see' });
      const size = pic(r, 'browse-see.png');
      check(size.width > 0 && size.width <= 1200 && size.height <= 1200 && /What the browser shows/.test(r.result.text), `see: a picture of the page, ${size.width}x${size.height}`);
      r = await browse({ action: 'see', ref: await field('Organization name') });
      const one = pic(r, 'browse-see-field.png');
      check(one.width > 0 && one.width < size.width && one.height < size.height / 4, `see with a ref: just the field, ${one.width}x${one.height}`);
      // Minimized: a small window that keeps its page and still answers the agent; dragged, then a tap brings it back.
      const js = c => w.webContents.executeJavaScript(c);
      await js('document.getElementById("panel-mini").click()'); await wait(800);
      const box = JSON.parse(await js('JSON.stringify((({x, y, width, height}) => ({x, y, width, height}))(document.getElementById("panel").getBoundingClientRect()))'));
      check(await js('document.getElementById("app").classList.contains("mini")') && box.width < 400, `minimized to a small window (${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)})`);
      await shot(w, 'browse-mini.png');
      check(Math.abs(await guest().executeJavaScript('innerWidth') - await wide) < 2, `minimized, the page keeps its full width (${await wide})`);
      r = await browse({ action: 'see' });
      const small = pic(r, 'browse-see-mini.png');
      check(Math.abs(small.width - size.width) < 2 && Math.abs(small.height - size.height) < 2, `see while minimized: the full-size page, ${small.width}x${small.height}`);
      r = await browse({ action: 'type', ref: await field('Organization name'), text: 'small' });
      check(/It holds "small"/.test(r.result) && await js('document.getElementById("app").classList.contains("mini")'), `the agent types into it while it is small, and it stays small: ${r.result.slice(0, 60)}`);
      const at = { x: box.x + 40, y: box.y + 40 };
      w.webContents.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 5; i++) w.webContents.sendInputEvent({ type: 'mouseMove', x: at.x - i * 60, y: at.y - i * 40, button: 'left' });
      w.webContents.sendInputEvent({ type: 'mouseUp', x: at.x - 300, y: at.y - 200, button: 'left', clickCount: 1 }); await wait(300);
      const moved = JSON.parse(await js('JSON.stringify(document.getElementById("panel").getBoundingClientRect())'));
      check(Math.abs(moved.x - (box.x - 300)) < 3 && Math.abs(moved.y - (box.y - 200)) < 3, `dragged to ${Math.round(moved.x)},${Math.round(moved.y)}`);
      await shot(w, 'browse-mini-moved.png');
      w.webContents.sendInputEvent({ type: 'mouseDown', x: moved.x + 30, y: moved.y + 30, button: 'left', clickCount: 1 });
      w.webContents.sendInputEvent({ type: 'mouseUp', x: moved.x + 30, y: moved.y + 30, button: 'left', clickCount: 1 }); await wait(500);
      check(!await js('document.getElementById("app").classList.contains("mini")') && await js('document.getElementById("app").classList.contains("with-panel")') && guest()?.getURL().endsWith('/form'), 'a tap brought it back, on the same page');
    }
    if (scenario === 'browse') {
    let r = await browse({ action: 'open', url: 'example.com' });
    check(/Example Domain/.test(r.result) && /\[1\] link/.test(r.result), 'open example.com: its address, title, text and a numbered link');
    r = await browse({ action: 'look' });
    const link = ref(r.result, /link/);
    r = await browse({ action: 'click', ref: link }, { at: 'iana.org', name: 'browse-click.png' });
    check(/iana\.org/.test(r.result), `click [${link}]: followed the link (${r.result})`);
    r = await browse({ action: 'back' });
    check(/example\.com/.test(r.result), `back: ${r.result}`);
    r = await browse({ action: 'open', url: 'https://html.duckduckgo.com/html/' });
    const field = ref(r.result, /(text|search) field/);
    r = await browse({ action: 'type', ref: field, text: 'blank computer', submit: true }, { at: 'duckduckgo', name: 'browse-search.png' });
    check(/blank computer at DuckDuckGo/.test(r.result), `type [${field}] with submit: searched (${r.result})`);
    r = await browse({ action: 'look' });
    check(/blank/i.test(r.result) && r.result.length > 500, 'look: the results page, read');
    r = await browse({ action: 'back' });
    check(/duckduckgo/.test(r.result) && !/blank computer/.test(r.result), `back: ${r.result}`);
    // upload: two pictures' worth of bytes into a field hidden behind its button, no picker; named for the desk.
    const pick = await fixture(), files = mkdtempSync(join(process.env.HOME, '.cache', 'blank-upload-'));
    const made = ['one.png', 'two.png'].map((name, i) => { const b = Buffer.alloc(1_500_000 + i, 0); for (let n = 0; n < b.length; n++) b[n] = (n * 7 + i) & 255; writeFileSync(join(files, name), b); return `${name} ${b.length} image/png ${b.reduce((s, x) => (s + x) % 65536, 0)}`; });
    r = await browse({ action: 'open', url: `http://127.0.0.1:${pick.address().port}/pick`, window: 'desk' });
    const button = ref(r.result, /button "Select from computer"/);
    r = await browse({ action: 'upload', ref: button, paths: [join(files, 'one.png'), join(files, 'two.png')], window: 'desk' });
    check(/Put one\.png, two\.png into the file field/.test(r.result), `upload [${button}], the button: ${r.result}`);
    r = await browse({ action: 'look' });
    check(r.result.includes(`got ${made.join(', ')}`), `the page has both files, byte for byte (${made.join(', ')})`);
    rmSync(files, { recursive: true });
    check(await w.webContents.executeJavaScript('document.getElementById("panel-agent").hidden'), 'the quiet line is gone once nothing is in flight');
    }
  }

  if (scenario === 'web' || scenario === 'google') {
    const w = await until('the window', () => main()?.webContents.getURL().startsWith(origin) && main());
    w.setContentSize(1280, 800);
    const g = await until('the web view', guest);
    await settled(g); await wait(1500);
    check(g.session === session.fromPartition('persist:blank'), 'partition enforced: the tag asked for persist:other, the guest is in persist:blank');
    check(await g.executeJavaScript('typeof require + typeof process + typeof blankShell') === 'undefinedundefinedundefined', 'no node, no preload, no seam inside the web view');
    if (scenario === 'web') {
      await shot(w, 'webview.png');
      await g.loadURL(`${origin}/echo`);
      const h = JSON.parse(await g.executeJavaScript('document.body.innerText'));
      const js = await g.executeJavaScript('navigator.userAgentData.getHighEntropyValues(["fullVersionList","platform"]).then(v => JSON.stringify({ua: navigator.userAgent, ...v}))');
      console.log('user agent header:', h['user-agent']); console.log('sec-ch-ua:', h['sec-ch-ua']); console.log('in the page:', js);
      check(await g.executeJavaScript('typeof IdentityCredential') === 'undefined', 'FedCM is off in the web view (Google falls back to its popup)');
      check(h['user-agent'] === g.session.getUserAgent() && /Electron/.test(js), 'the web view keeps Electron\'s own user agent (Google refuses one posing as Chrome)');
      // A new tab stays inside; a sized popup (Google's sign-in) shows over the web view, keeps its opener, and goes
      // when it closes itself. Never a window of its own.
      const windows = BrowserWindow.getAllWindows().length;
      await g.loadURL(`${origin}/opener`);
      await g.executeJavaScript('document.getElementById("a").click()', true);
      await until('a target=_blank link to load in the web view', () => g.getURL() === `${origin}/landed`);
      check(BrowserWindow.getAllWindows().length === windows && !external.length, 'a link with target=_blank loaded in the same web view, no window, nothing outside');
      await g.loadURL(`${origin}/opener`);
      await g.executeJavaScript('document.getElementById("b").click()', true);
      const popup = await until('a sized popup over the web view', () => webContents.getAllWebContents().find(c => c.getURL() === `${origin}/landed?sized`));
      await settled(popup); await wait(800);
      const shown = w.contentView.children.find(v => v.webContents === popup), at = shown?.getBounds();
      check(BrowserWindow.getAllWindows().length === windows && g.getURL() === `${origin}/opener` && popup.session === g.session && !external.length,
        'the sized popup opened in the same window, in the web view\'s session, no window of its own, nothing outside');
      check(at?.width > 100 && at?.height > 100, `the popup covers the web view (${JSON.stringify(at)})`);
      check(await popup.executeJavaScript('!!window.opener && typeof require === "undefined"'), 'the popup can answer its opener, with no node in it');
      await popup.executeJavaScript('window.close()', true);
      await until('the popup to go when it closes itself', () => popup.isDestroyed() && !w.contentView.children.length, 5000)
        .then(() => check(true, 'the popup went when it closed itself'), () => check(false, `the popup went when it closed itself (destroyed ${popup.isDestroyed()}, views ${w.contentView.children.length})`));
      await g.executeJavaScript('location.href = "file:///etc/hostname"'); await wait(800);
      check(g.getURL().startsWith('http'), 'the web view refuses a file: address');
      // The page's own new windows and outside links leave for the system's browser.
      await w.webContents.executeJavaScript('window.open("https://example.com/new-tab"); document.getElementById("out").click()', true);
      await until('two outside openings', () => external.length === 2, 5000).catch(() => {});
      check(external.join() === 'https://example.com/new-tab,https://example.org/' && w.webContents.getURL().startsWith(origin), `the page's new tab and its outside link went to the system browser: ${external.join(' ')}`);
      // The mic: asked once per site and kept; another site blocked by the person; anything else refused unasked.
      const mic = c => c.executeJavaScript('navigator.mediaDevices.getUserMedia({audio: true}).then(() => "granted", e => e.name)', true);
      const first = await mic(g), again = await mic(g);
      console.log('mic in the web view, first and second:', first, again, '| asked:', asked);
      check(asked.length === 1 && first !== 'NotAllowedError' && again !== 'NotAllowedError', 'the mic: the person was asked once, allowed, and the answer kept');
      await g.loadURL(`${origin.replace('127.0.0.1', 'localhost')}/elsewhere`);
      check(await mic(g) === 'NotAllowedError' && asked.length === 2, 'another site the person blocked gets NotAllowedError');
      const geo = await g.executeJavaScript('new Promise(r => navigator.geolocation.getCurrentPosition(() => r("given"), e => r("refused " + e.code)))', true);
      check(geo.startsWith('refused') && asked.length === 2, `geolocation refused without asking (${geo})`);
      const kept = JSON.parse(readFileSync(join(app.getPath('userData'), 'permissions.json'), 'utf8'));
      console.log('permissions.json:', JSON.stringify(kept));
      const pageMic = await mic(w.webContents);
      check(pageMic !== 'NotAllowedError' && asked.length === 2, `the page itself may use the mic without a dialog (${pageMic})`);
      // Downloads, from the web view.
      for (let n = 0; n < 2; n++) { g.downloadURL(`${origin}/file.txt`); await wait(1200); }
      const got = readdirSync(app.getPath('downloads')).sort();
      check(got.join() === 'desk-test (1).txt,desk-test.txt', `downloads went to Downloads without a dialog, the second beside the first: ${got.join(', ')}`);
      // Keys: zoom on the page, copy in the web view.
      w.webContents.focus();
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: '=', modifiers: ['control'] }); await wait(300);
      check(w.webContents.getZoomLevel() === 0.5, 'Ctrl+= zooms');
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['control'] }); await wait(300);
      await w.webContents.executeJavaScript('const t = document.createElement("textarea"); t.value = "copied by keys"; document.body.append(t); t.focus(); t.select()');
      await clipboard.writeText('before');
      for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode: 'C', modifiers: ['control'] });
      await wait(500);
      const copied = await clipboard.readText();
      check(copied === 'copied by keys', `Ctrl+C copies with no menu (${copied})`);
    } else {
      if (process.env.DESK_TRY_UA) g.session.setUserAgent(process.env.DESK_TRY_UA); // an experiment only, not the app's
      await g.loadURL('https://accounts.google.com/signin');
      await settled(g); await wait(2500);
      await shot(w, 'google.png');
      console.log('google says:', (await g.executeJavaScript('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 400));
      // A made-up address, only to reach the step where Google judges the browser.
      await g.executeJavaScript('(() => { const i = document.querySelector("#identifierId, input[type=email]"); i.focus(); return true; })()', true);
      g.insertText('blank.desk.check.000@gmail.com');
      await g.executeJavaScript('(() => { const n = [...document.querySelectorAll("button")].find(b => /next/i.test(b.innerText)); n?.click(); return !!n; })()', true);
      await wait(6000);
      await shot(w, 'google-next.png');
      console.log('google says after Next:', (await g.executeJavaScript('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 400));
    }
  }

  if (scenario === 'google-views') {
    // Google's answer to a made-up address in: (a) a WebContentsView with this app's web session (plain Chrome user
    // agent); (b) one like v1's (Electron's own user agent, its default session); (c) a <webview> like v1's.
    const w = await until('the window', () => main()?.webContents.getURL().startsWith(origin) && main());
    w.setContentSize(1280, 800);
    const fresh = session.fromPartition('v1-like');
    console.log('v1-like user agent:', fresh.getUserAgent());
    const signIn = async (c, name) => {
      await c.loadURL('https://accounts.google.com/signin'); await settled(c); await wait(2500);
      await c.executeJavaScript('document.querySelector("#identifierId, input[type=email]").focus(); true', true);
      c.insertText('blank.desk.check.000@gmail.com');
      await c.executeJavaScript('[...document.querySelectorAll("button")].find(b => /next/i.test(b.innerText))?.click(); true', true);
      await wait(6000);
      await shot(w, name);
      console.log(`${name}:`, (await c.executeJavaScript('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 220));
    };
    for (const [name, prefs] of [['google-view-desk.png', { partition: 'persist:blank' }], ['google-view-v1.png', { session: fresh }]]) {
      const v = new WebContentsView({ webPreferences: { ...prefs, sandbox: true, contextIsolation: true } });
      w.contentView.addChildView(v); v.setBounds({ x: 504, y: 16, width: 760, height: 768 });
      await signIn(v.webContents, name);
      w.contentView.removeChildView(v); v.webContents.close();
    }
    const g = await until('the web view', guest);
    g.setUserAgent(fresh.getUserAgent());
    await signIn(g, 'google-webview-v1ua.png');
    // (d) the <webview> with Electron's user agent but no app name in it.
    g.setUserAgent(fresh.getUserAgent().replace(/ blank\/\S+/, ''));
    console.log('without the app name:', g.getUserAgent());
    await signIn(g, 'google-webview-electron.png');
  }

  if (scenario === 'welcome') {
    // A server (a trial one, by BLANK_PORT and BLANK_HOME) whose harnesses are none signed in: the first screen.
    const w = await until('the window', () => main()?.webContents.getURL().startsWith('http') && main());
    w.setContentSize(1280, 800);
    await settled(w.webContents);
    const shown = () => w.webContents.executeJavaScript('!document.getElementById("welcome").hidden && document.querySelectorAll("#welcome .harness").length');
    check(await until('the sign-in screen', shown, 30000) === 4, 'it opens on signing in, the four harnesses listed');
    await wait(500); await shot(w, 'welcome.png');
    check(await w.webContents.executeJavaScript('document.querySelector("#welcome .fill").disabled'), 'Continue waits for one signed in');
    w.setContentSize(400, 820); await wait(800); await shot(w, 'welcome-phone.png');
  }

  if (scenario === 'apps') {
    // The real server's Apps (the person's apps.json): each web app's tile opens it in the panel's web view.
    const w = await until('the window', () => main()?.webContents.getURL().startsWith('http') && main());
    w.setContentSize(1280, 800);
    await settled(w.webContents); await wait(3000);
    await w.webContents.executeJavaScript('document.getElementById("apps").click(); 1'); await wait(1500);
    const names = JSON.parse(await w.webContents.executeJavaScript('JSON.stringify([...document.querySelectorAll(".app-grid button, #dash-apps-strip .dock-app")].map(b => b.textContent))'));
    console.log('apps:', names.join(', '));
    await shot(w, 'apps.png');
    const name = process.env.DESK_APP ?? names[0];
    await w.webContents.executeJavaScript(`[...document.querySelectorAll(".app-grid button, #dash-apps-strip .dock-app")].find(b => b.textContent === ${JSON.stringify(name)}).click()`);
    const g = await until('the app\'s web view', guest);
    await settled(g); await wait(4000);
    await shot(w, `app-${name.toLowerCase()}.png`);
    check(g.getURL().startsWith('http'), `${name} opened in the panel's web view: ${g.getURL()} (${g.getTitle()})`);
  }

  if (scenario === 'pair') {
    const p = await until('the pairing window', () => BrowserWindow.getAllWindows()[0]);
    await settled(p.webContents); await wait(500);
    await shot(p, 'pair.png');
    const type = async link => {
      await p.webContents.executeJavaScript('document.getElementById("link").focus(); document.getElementById("link").value = ""');
      p.webContents.insertText(link);
      await p.webContents.executeJavaScript('document.querySelector("form").requestSubmit()');
      await wait(800);
    };
    await type('not a link');
    check((await p.webContents.executeJavaScript('document.getElementById("say").textContent')).startsWith('That is not'), 'a wrong link is told so');
    await type(`${origin}/#${SECRET}`);
    const w = await until('the page after pairing', () => main()?.webContents.getURL() === `${origin}/#${SECRET}` && main());
    check(readFileSync(join(app.getPath('userData'), 'pairing'), 'utf8') === `${origin}/#${SECRET}` && p.isDestroyed(), 'paired: the link is kept, the pairing window gone, the page open');
    await settled(w.webContents);
  }

  if (scenario === 'unreachable') {
    const w = await until('the window', () => BrowserWindow.getAllWindows()[0]);
    const { width, height } = w.getBounds();
    check(width === 1100 && height === 700, `the window came back at the size it was left at (${width}x${height})`);
    w.setContentSize(1280, 800);
    await until('the quiet line', () => w.webContents.getURL().includes('quiet.html'));
    await settled(w.webContents); await wait(500);
    await shot(w, 'unreachable.png');
    server = await fixture(5999);
    await until('it to try again by itself', () => w.webContents.getURL().startsWith('http://127.0.0.1:5999/'), 8000);
    check(true, 'unreachable: one quiet line; the page loaded by itself once its server answered');
  }

  if (scenario === 'second') {
    const w = await until('the window', () => main()?.webContents.getURL().startsWith(origin) && main());
    const link = `${origin.replace('127.0.0.1', 'localhost')}/#${SECRET}`;
    const exe = process.execPath, at = Date.now();
    const code = await new Promise(r => spawn(exe, [join(import.meta.dirname, '../main.mjs'), '--pair', link, `--user-data-dir=${app.getPath('userData')}`], { stdio: 'ignore' }).on('exit', r));
    console.log(`second launch exited ${code} after ${Date.now() - at} ms`);
    await until('the link handed over', () => w.webContents.getURL() === link, 8000);
    check(seconds[0]?.pair === link && BrowserWindow.getAllWindows().length === 1, 'a second launch handed its --pair link to the first and quit; one window');
    w.setBounds({ width: 1000, height: 700 }); await wait(1000);
    const kept = JSON.parse(readFileSync(join(app.getPath('userData'), 'window.json'), 'utf8'));
    check(kept.bounds.width === 1000 && kept.bounds.height === 700, `the window's size is kept as it changes: ${JSON.stringify(kept)}`);
  }
} catch (e) { failed++; console.log('FAIL', e.message); }
console.log(failed ? `${failed} failed` : 'all passed');
app.exit(failed ? 1 : 0);
}
