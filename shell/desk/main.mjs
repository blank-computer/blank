// blank's desk app: one window around the page and nothing more. The page is all you
// see; this owns only what a page cannot do: finding the page, a real signed-in web view for the floating panel,
// the mic, downloads, and links that leave for the system's browser.
import { app, BrowserWindow, Menu, WebContentsView, dialog, screen, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';

const HERE = import.meta.dirname;
const HOME = process.env.BLANK_HOME || join(homedir(), '.blank');
const PORT = Number(process.env.BLANK_PORT) || 5070;
const WEB = 'persist:blank'; // the web view's own session: its sign-ins last and stay apart from the page
const MAC = process.platform === 'darwin';
const web = url => /^https?:\/\//i.test(String(url));
const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const list = dir => { try { return readdirSync(dir); } catch { return []; } };

app.setName('blank');
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'blank', 'desk'));
const DATA = app.getPath('userData');
const keep = (name, value) => { mkdirSync(DATA, { recursive: true }); writeFileSync(join(DATA, name), value, { mode: 0o600 }); };

// Wayland where there is one, X11 otherwise: Chromium does this itself when XDG_SESSION_TYPE says wayland (as every
// Wayland session sets it); the platform is chosen before this script runs, so no switch from here could.

// Electron has no FedCM account picker: a site's "Sign in with Google" button would wait for one forever. Without
// FedCM, Google falls back to its ordinary popup (v1, sign-in.mjs).
app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'FedCm'].filter(Boolean).join(','));

// Graphics, the one switch v1 learned (gpu.mjs). On AMD, Chromium draws through ANGLE on radeonsi, the OpenGL
// driver, which faults on WebGL (a Radeon 860M on Mesa 26.1): the GPU resets and the page dies with it. RADV, the
// same GPU's Vulkan driver, draws cleanly, so on AMD ANGLE uses Vulkan, but only where the Vulkan loader finds RADV:
// asked for Vulkan without it, Chromium gives up the GPU entirely. NixOS keeps its drivers in /run/opengl-driver, out
// of the loader's sight: there RADV must be named before the app starts (README), since the GPU process takes its
// environment from the launch, not from this script.
function amdWithRadv(env = process.env) {
  const node = list('/sys/class/drm').filter(n => /^renderD\d+$/.test(n)).sort((a, b) => a.slice(7) - b.slice(7))[0];
  if (!node || read(`/sys/class/drm/${node}/device/vendor`).trim() !== '0x1002') return false;
  const RADV = /^radeon_icd\..*\.json$/;
  if ([env.VK_DRIVER_FILES, env.VK_ICD_FILENAMES, env.VK_ADD_DRIVER_FILES].join(':').split(':').some(f => RADV.test(basename(f)))) return true;
  if (env.VK_DRIVER_FILES || env.VK_ICD_FILENAMES) return false; // these replace the loader's own search
  const dirs = [...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':'), '/etc', env.XDG_DATA_HOME || join(homedir(), '.local/share'),
    ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'), '/usr/local/share', '/usr/share'];
  if (dirs.some(dir => list(join(dir, 'vulkan/icd.d')).some(n => RADV.test(n)))) return true;
  const nix = '/run/opengl-driver/share/vulkan/icd.d', radv = list(nix).find(n => RADV.test(n));
  if (radv) console.error(`blank: WebGL may crash on radeonsi; start with VK_ADD_DRIVER_FILES=${join(nix, radv)} to draw through Vulkan`);
  return false;
}
if (process.platform === 'linux' && !['use-angle', 'use-gl', 'disable-gpu'].some(s => app.commandLine.hasSwitch(s)) && amdWithRadv())
  app.commandLine.appendSwitch('use-angle', 'vulkan');

// A pairing link: the page's address with the secret in its fragment.
function pairing(link) {
  try { const u = new URL(String(link ?? '').trim()); if (web(u.href) && u.hash.length > 8) return u.href; } catch {}
  return null;
}
const pairArg = argv => { const at = argv.indexOf('--pair'); return at > 0 ? argv[at + 1] : argv.find(a => a.startsWith('--pair='))?.slice(7); };
async function answers(origin) {
  try { return (await fetch(`${origin}/health`, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
}

// One instance: a second launch comes to this one, and hands over its --pair link.
const primary = app.requestSingleInstanceLock({ pair: pairArg(process.argv) ?? null });
if (!primary) app.quit();
let win = null, pairWin = null, target = null, retry = null;
app.on('second-instance', (_, argv, __, data) => {
  const link = pairing(data?.pair ?? pairArg(argv));
  if (link) { keep('pairing', link); go(link); }
  const w = win ?? pairWin;
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show(); w.focus();
  // Wayland lets no window take focus for itself; Hyprland brings it when asked.
  if (process.env.HYPRLAND_INSTANCE_SIGNATURE) execFile('hyprctl', ['dispatch', 'focuswindow', `pid:${process.pid}`], () => {});
});

// Where the page is: a --pair link; this computer's own server; the link kept from pairing; else ask for one.
async function where() {
  const asked = pairing(pairArg(process.argv));
  if (asked) { keep('pairing', asked); return asked; }
  const local = `http://127.0.0.1:${PORT}`, secret = read(join(HOME, 'secret')).trim();
  if (secret && await answers(local)) return `${local}/#${secret}`;
  return pairing(read(join(DATA, 'pairing'))) ?? (secret ? `${local}/#${secret}` : null);
}

// The window remembers its size and place.
const remembered = JSON.parse(read(join(DATA, 'window.json')) || '{}');
const onScreen = b => b?.width > 200 && b?.height > 200 && screen.getAllDisplays().some(({ workArea: a }) =>
  b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
function remember() {
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  keep('window.json', JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
}

const quiet = (w, say) => w.loadFile(join(HERE, 'quiet.html'), { query: { say } });
const look = { backgroundColor: '#E6E5E5', autoHideMenuBar: true, title: 'blank' };
function window() {
  const b = remembered.bounds;
  win = new BrowserWindow({ width: 1280, height: 800, minWidth: 360, minHeight: 400, icon: join(HERE, 'icon.png'), ...look, ...(onScreen(b) ? b : {}),
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false } });
  if (remembered.maximized) win.maximize();
  let soon;
  for (const e of ['resize', 'move']) win.on(e, () => { clearTimeout(soon); soon = setTimeout(remember, 500); });
  win.on('close', remember);
  win.on('closed', () => { win = null; clearTimeout(retry); });
  const page = win.webContents;
  // The page's own new windows (its "New tab", outside links) open in the system's browser.
  page.setWindowOpenHandler(({ url }) => { if (web(url)) shell.openExternal(url); return { action: 'deny' }; });
  page.on('will-navigate', (e, url) => {
    if (target && web(url) && new URL(url).origin === new URL(target).origin) return;
    e.preventDefault();
    if (web(url)) shell.openExternal(url);
  });
  // Never a browser error page: one quiet line, and it tries again by itself.
  page.on('did-fail-load', (_, code, __, url, main) => { if (main && code !== -3 && web(url)) unreachable(); });
  // The quiet page's Retry sets its fragment.
  page.on('did-navigate-in-page', (_, url) => { if (url.startsWith('file:') && url.includes('#retry')) go(target); });
}
function unreachable() {
  quiet(win, 'unreachable');
  clearTimeout(retry);
  retry = setTimeout(() => go(target), 5000);
}
async function go(url) {
  target = url;
  clearTimeout(retry);
  if (!win) window();
  if (await answers(new URL(url).origin)) win.loadURL(url); else unreachable();
}

// Asked once, in one small quiet window.
function askPairing() {
  pairWin = new BrowserWindow({ width: 480, height: 220, resizable: false, maximizable: false, fullscreenable: false, ...look,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  quiet(pairWin, 'pair');
  pairWin.on('closed', () => { pairWin = null; });
  pairWin.webContents.on('did-navigate-in-page', (_, url) => {
    const hash = new URL(url).hash;
    if (!hash.startsWith('#pair=')) return;
    const link = pairing(decodeURIComponent(hash.slice(6)));
    if (!link) return pairWin.webContents.executeJavaScript('wrong()');
    keep('pairing', link);
    go(link).then(() => pairWin?.close());
  });
}

// Every web view the page makes is hardened here, whatever its tag says.
const pageAsks = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
const frameAsks = new Set(['pointerLock', 'fullscreen']);
const webAuto = new Set(['clipboard-sanitized-write', 'pointerLock', 'fullscreen']);
app.on('web-contents-created', (_, contents) => {
  keys(contents);
  contents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload; delete prefs.preloadURL;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      contextIsolation: true, sandbox: true, webviewTag: false, backgroundThrottling: false, partition: WEB });
    params.partition = WEB;
    if (params.src && params.src !== 'about:blank' && !web(params.src)) e.preventDefault();
  });
  if (contents.getType() === 'webview') {
    webOnly(contents);
    // Escape and Ctrl+F inside a web view reach the page too so full screen and closing work while focused in an app.
    contents.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown') return;
      if (i.key === 'Escape') {
        contents.executeJavaScript('Boolean(document.pointerLockElement)').then(locked => {
          if (!locked) contents.hostWebContents?.executeJavaScript("dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))").catch(() => {});
        }, () => {});
      } else if ((i.control || i.meta) && !i.alt && !i.shift && i.key.toLowerCase() === 'f') {
        e.preventDefault();
        contents.hostWebContents?.executeJavaScript("dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true }))").catch(() => {});
      }
    });
  }
});

// The web view goes only to http and https addresses, and is the only browser: nothing opens a window of its own. A
// link that opens a new tab loads in the same view. A real popup (window.open with a size, as Google's sign-in opens
// once FedCM is off) cannot: the page that opened it waits for it to answer through window.opener, and loaded in the
// same view the opener is gone and Google's sign-in stops on a white page. So it shows over the web view, in the same
// window and session, and goes when it closes itself (as Google's does once you have chosen), on Escape, or with the
// web view. Popups it opens in turn load in it.
function webOnly(contents) {
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (!web(url)) return { action: 'deny' };
    const host = contents.hostWebContents;
    if (disposition === 'new-window' && host) return { action: 'allow', createWindow: options => over(contents, host, options) };
    contents.loadURL(url);
    return { action: 'deny' };
  });
  const only = (e, url) => { if (!web(url) && url !== 'about:blank') e.preventDefault(); };
  contents.on('will-navigate', only);
  contents.on('will-redirect', only);
}

function over(guest, host, options) {
  const win = BrowserWindow.fromWebContents(host), view = new WebContentsView(options), popup = view.webContents;
  webOnly(popup);
  win.contentView.addChildView(view);
  // Where the web view is in the page, kept up while the popup is open: the panel moves and resizes with the page.
  const place = () => host.executeJavaScript(`(() => { const all = [...document.querySelectorAll('webview')];
    const v = all.find(v => v.getWebContentsId?.() === ${guest.id}) ?? all[0], r = v?.getBoundingClientRect();
    return r && [r.x, r.y, r.width, r.height]; })()`).then(r => {
    if (!r || popup.isDestroyed()) return;
    const z = host.getZoomFactor(), [x, y, width, height] = r.map(n => Math.round(n * z));
    view.setBounds({ x, y, width, height });
  }, () => {});
  place();
  const timer = setInterval(place, 300);
  let done = false;
  const gone = () => {
    if (done) return;
    done = true; clearInterval(timer);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!popup.isDestroyed()) popup.close();
  };
  popup.once('destroyed', gone);
  guest.once('destroyed', gone);
  popup.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') { e.preventDefault(); gone(); } });
  return popup;
}

// The usual keys, with no menu bar on Linux (a Mac keeps Electron's own menu, which has them).
const zoom = (c, by) => c.setZoomLevel(by ? c.getZoomLevel() + by : 0);
function keys(contents) {
  if (MAC) return;
  contents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    const mod = i.control || i.meta, k = i.key.toLowerCase(), w = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
    const act = k === 'f11' ? () => w?.setFullScreen(!w.isFullScreen())
      : mod && !i.alt && !i.shift && k === 'f' && contents.getType() === 'window'
        ? () => contents.executeJavaScript("dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true }))").catch(() => {})
      : k === 'f5' || (mod && k === 'r') ? () => (i.shift ? contents.reloadIgnoringCache() : contents.reload())
      : mod && k === 'q' ? () => app.quit()
      : mod && (k === '=' || k === '+') ? () => zoom(contents, 0.5)
      : mod && k === '-' ? () => zoom(contents, -0.5)
      : mod && k === '0' ? () => zoom(contents, 0) : null;
    if (act) { e.preventDefault(); act(); }
  });
}

// Inside the web view, a site asks the person the first time it wants the mic, camera or notifications; the answer
// is kept per site. Everything else is refused, but writing to the clipboard (sites' own copy buttons).
const choices = JSON.parse(read(join(DATA, 'permissions.json')) || '{}');
const kinds = (perm, types) => perm === 'notifications' ? ['notifications']
  : perm === 'media' ? (types.length ? types : ['audio']).map(t => (t === 'video' ? 'camera' : 'microphone')) : null;
let asking = Promise.resolve();
function ask(site, wanted) {
  return asking = asking.then(async () => {
    const open = wanted.filter(k => !(`${site} ${k}` in choices));
    if (open.length) {
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Allow', 'Block'], defaultId: 0, cancelId: 1,
        message: `${new URL(site).host} wants to use your ${open.join(' and ')}.`, detail: 'Your answer is kept for this site.' });
      for (const k of open) choices[`${site} ${k}`] = response === 0;
      keep('permissions.json', JSON.stringify(choices, null, 1));
    }
    return wanted.every(k => choices[`${site} ${k}`] === true);
  });
}
const origin = url => { try { return new URL(url).origin; } catch { return ''; } };

// Downloads go straight to the Downloads folder, as a browser's do, never over a file already there.
function download(_, item) {
  const dir = app.getPath('downloads'), name = basename(item.getFilename()) || 'download';
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let path = join(dir, name);
  for (let n = 1; existsSync(path); n++) path = join(dir, `${stem} (${n})${ext}`);
  item.setSavePath(path);
}

app.whenReady().then(async () => {
  if (!primary) return;
  if (!MAC) Menu.setApplicationMenu(null);
  const pageSession = session.defaultSession, webSession = session.fromPartition(WEB);
  // The page itself may record his voice, notify, copy and go full screen; only the page's own address may.
  const fromPage = url => target && origin(url) === origin(target);
  pageSession.setPermissionRequestHandler((_, perm, done, d) => done((pageAsks.has(perm) && fromPage(d.requestingUrl)) || (frameAsks.has(perm) && web(d.requestingUrl))));
  pageSession.setPermissionCheckHandler((_, perm, at) => (pageAsks.has(perm) && fromPage(at)) || (frameAsks.has(perm) && web(at)));
  // The web view keeps Electron's own user agent, as v1's does: Google lets it sign in (v1 holds his Gmail). Posing
  // as plain Chrome is what Google refuses, "This browser or app may not be secure" (test/drive.mjs google-views).
  webSession.setPermissionRequestHandler((_, perm, done, d) => {
    if (webAuto.has(perm)) return done(true);
    const wanted = kinds(perm, d.mediaTypes ?? []), site = origin(d.requestingUrl);
    if (!wanted || !web(site)) return done(false);
    ask(site, wanted).then(done, () => done(false));
  });
  webSession.setPermissionCheckHandler((_, perm, at, d) => webAuto.has(perm)
    || Boolean(kinds(perm, d.mediaType && d.mediaType !== 'unknown' ? [d.mediaType] : [])?.every(k => choices[`${origin(at)} ${k}`] === true)));
  for (const s of [pageSession, webSession]) s.on('will-download', download);
  const url = await where();
  if (url) go(url); else askPairing();
});
app.on('window-all-closed', () => app.quit());
