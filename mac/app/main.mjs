// blank's Mac app: one window around the page and nothing more. The page is all you see; this owns
// only what a page cannot do: starting blank and getting its one-time link, a signed-in web view
// with real sign-in popups, the microphone, downloads, and outside links in the person's browser.
import { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, nativeTheme, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';

const HERE = import.meta.dirname;
const BASE = process.env.BLANK_BASE || join(homedir(), 'Library/Application Support/blank');
const HOME_DIR = process.env.BLANK_HOME || join(homedir(), '.blank');
const CLI = process.env.BLANK_CLI || join(BASE, 'program/blank/mac/blank');
const WEB = 'persist:blank'; // the web view's own session: its sign-ins last and stay apart from the page
const MAC = process.platform === 'darwin';
const web = url => /^https?:\/\//i.test(String(url));
const origin = url => { try { return new URL(url).origin; } catch { return ''; } };
const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const savedName = () => {
  try {
    const n = JSON.parse(read(join(HOME_DIR, 'plugins/look/look.json')) || '{}')?.name;
    return typeof n === 'string' && n.trim() ? n.trim() : 'blank';
  } catch { return 'blank'; }
};

const initialName = savedName();
app.setName(initialName);
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', process.env.BLANK_BASE ? join(BASE, 'window') : join(app.getPath('appData'), 'blank', 'window'));
}
const DATA = app.getPath('userData');
const keep = (name, value) => { mkdirSync(DATA, { recursive: true }); writeFileSync(join(DATA, name), value, { mode: 0o600 }); };

// Electron has no FedCM account picker: without FedCM, Google falls back to its ordinary sign-in popup.
app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'FedCm'].filter(Boolean).join(','));

// One window: a second launch or clicking the Dock icon brings it forward.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
let win = null, pageOrigin = null, retry = null, opening = false;

function bringForward() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (!opening && !web(win.webContents.getURL())) open();
}
app.on('second-instance', bringForward);
app.on('activate', () => { if (win) bringForward(); else if (!opening) open(); });

// Starts blank when it is stopped and returns its single-use link on stdout: never on a command line or in a log.
function askLink() {
  return new Promise((done, fail) => {
    execFile(CLI, ['link'], { timeout: 60000, maxBuffer: 65536 }, (err, stdout, stderr) => {
      if (err) {
        const clean = String(stderr ?? '').replace(/\/pair#\S+/g, '/pair').trim();
        const why = clean.split('\n').filter(Boolean).at(-1)
          || (err.code === 'ENOENT' ? 'blank is not installed in this account.' : 'blank could not be started.');
        return fail(new Error(why));
      }
      const line = String(stdout ?? '').trim().split('\n').at(-1)?.trim() ?? '';
      try {
        const u = new URL(line);
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname === '127.0.0.1' && u.pathname === '/pair' && u.hash.length > 8) {
          return done(u.href);
        }
      } catch {}
      fail(new Error('blank did not return a link.'));
    });
  });
}

// The agent's `screen`: this window as it stands, never while minimized, hidden or behind the lock.
ipcMain.handle('screen', async e => {
  if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return { error: 'not for this page.' };
  if (win.isDestroyed()) return { error: 'blank has no window.' };
  if (win.isMinimized() || !win.isVisible()) return { error: 'blank is minimized or hidden.' };
  if (powerMonitor.getSystemIdleState(3600) === 'locked') return { error: 'the computer is locked.' };
  const all = await Promise.race([win.webContents.capturePage().catch(() => null), new Promise(r => setTimeout(r, 8000, null))]);
  const { width, height } = all?.getSize(1) ?? {};
  if (!width || !height) return { error: 'the app could not take the picture in time.' };
  const k = Math.min(1, 2000 / Math.max(width, height));
  const part = k < 1 ? all.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }) : all;
  return { image: part.toJPEG(90).toString('base64'), width, height };
});

// The window remembers its size and place.
const remembered = (() => { try { return JSON.parse(read(join(DATA, 'window.json')) || '{}'); } catch { return {}; } })();
const onScreen = b => b?.width > 200 && b?.height > 200 && screen.getAllDisplays().some(({ workArea: a }) =>
  b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
function remember() {
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  keep('window.json', JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
}

const quiet = (w, say, why = '') => w.loadFile(join(HERE, 'quiet.html'), { query: { say, ...(why ? { why } : {}) } });
// On a Mac the page runs to the top edge; hiddenInset/hidden keeps traffic lights solid in both normal and full-screen windows.
const look = { backgroundColor: '#F5F4F4', autoHideMenuBar: true, title: initialName };
const bare = MAC ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 18 } } : {};
if (MAC) nativeTheme.themeSource = 'light';

function makeWindow() {
  const b = remembered.bounds;
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 360, minHeight: 400, ...look, ...bare, ...(onScreen(b) ? b : {}),
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false },
  });
  if (remembered.maximized) win.maximize();
  let soon;
  for (const ev of ['resize', 'move']) win.on(ev, () => { clearTimeout(soon); soon = setTimeout(remember, 500); });
  win.on('close', remember);
  win.on('closed', () => { win = null; clearTimeout(retry); });
  const page = win.webContents;
  // Links to other sites and new tabs open in the person's browser.
  page.setWindowOpenHandler(({ url }) => { if (web(url)) shell.openExternal(url); return { action: 'deny' }; });
  const leave = (e, url) => {
    if (pageOrigin && web(url) && origin(url) === pageOrigin) return;
    e.preventDefault();
    if (web(url)) shell.openExternal(url);
  };
  page.on('will-navigate', leave);
  page.on('will-redirect', leave);
  page.on('page-title-updated', (_, title) => {
    const clean = String(title || '').replace(/ · .*/, '').trim();
    if (!clean || clean === app.getName()) return;
    app.setName(clean);
    if (MAC) Menu.setApplicationMenu(macMenu());
  });
  // With no title bar, a strip along the top moves the window. In full screen, hide the drag strip so macOS traffic lights never flicker.
  if (MAC) {
    const syncDrag = full => page.executeJavaScript(`{ const s = document.getElementById('blank-drag'); if (s) s.style.display = ${full ? "'none'" : "''"}; } 0`).catch(() => {});
    win.on('enter-full-screen', () => syncDrag(true));
    win.on('leave-full-screen', () => syncDrag(false));
    page.on('dom-ready', () => {
      if (!web(page.getURL())) return;
      page.insertCSS('.clock { display: none !important }').catch(() => {});
      page.executeJavaScript(`{ if (!document.getElementById('blank-drag')) { const s = document.createElement('div'); s.id = 'blank-drag'; s.ariaHidden = 'true'; s.style.cssText = 'position:fixed;inset:0 0 auto;height:22px;z-index:2147483647;-webkit-app-region:drag'; document.documentElement.append(s); } } 0`).catch(() => {});
      if (win?.isFullScreen()) syncDrag(true);
    });
  }
  // Never a browser error page: one quiet line, and it tries again by itself.
  page.on('did-fail-load', (_, code, __, url, main) => {
    if (!main || code === -3 || !web(url)) return;
    quiet(win, 'unreachable');
    clearTimeout(retry);
    retry = setTimeout(open, 4000);
  });
  page.on('did-navigate-in-page', (_, url) => { if (url.startsWith('file:') && url.includes('#retry')) open(); });
}

async function open() {
  if (opening) return;
  opening = true;
  clearTimeout(retry);
  if (!win) makeWindow();
  const slow = setTimeout(() => {
    if (opening && win && !win.isDestroyed() && !web(win.webContents.getURL())) quiet(win, 'starting');
  }, 400);
  try {
    const url = await askLink();
    clearTimeout(slow);
    if (!win || win.isDestroyed()) return;
    pageOrigin = origin(url);
    win.loadURL(url).catch(() => {});
  } catch (err) {
    clearTimeout(slow);
    if (win && !win.isDestroyed()) quiet(win, 'failed', err.message);
  } finally {
    opening = false;
  }
}

// Every web view the page makes is hardened here, whatever its tag says.
const pageAsks = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
const frameAsks = new Set(['pointerLock', 'fullscreen']);
const webAuto = new Set(['clipboard-sanitized-write', 'pointerLock', 'fullscreen']);
app.on('web-contents-created', (_, contents) => {
  contents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload; delete prefs.preloadURL;
    Object.assign(prefs, {
      nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      contextIsolation: true, sandbox: true, webviewTag: false, backgroundThrottling: false, partition: WEB,
    });
    params.partition = WEB;
    if (params.src && params.src !== 'about:blank' && !web(params.src)) e.preventDefault();
  });
  if (contents.getType() === 'webview') {
    webOnly(contents);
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

// Inside a web view, links open in the same view, and real sign-in popups (window.open with a size)
// appear over the web view in the same window and session so window.opener works, closing on their own or on Escape.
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

const popups = new Map();
function tellPopup(id, host) {
  if (host.isDestroyed()) return;
  const top = popups.get(id)?.at(-1);
  host.executeJavaScript(`[...document.querySelectorAll('webview')].find(v => { try { return v.getWebContentsId() === ${id}; } catch {} })
    ?.dispatchEvent(new CustomEvent('popup', { detail: ${JSON.stringify(top ? top.popup.getURL() : null)} }))`).catch(() => {});
}
ipcMain.on('close-popup', (e, id) => {
  if (win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame) popups.get(id)?.at(-1)?.gone();
});

function over(guest, host, options) {
  const hostWin = BrowserWindow.fromWebContents(host), view = new WebContentsView(options), popup = view.webContents;
  webOnly(popup);
  hostWin.contentView.addChildView(view);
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
  const id = guest.id, tell = () => tellPopup(id, host);
  const gone = () => {
    if (done) return;
    done = true; clearInterval(timer);
    const left = (popups.get(id) ?? []).filter(p => p !== me);
    left.length ? popups.set(id, left) : popups.delete(id);
    tell();
    if (!hostWin.isDestroyed()) hostWin.contentView.removeChildView(view);
    if (!popup.isDestroyed()) popup.close();
  };
  const me = { popup, gone };
  popups.set(id, [...popups.get(id) ?? [], me]);
  tell();
  for (const type of ['did-navigate', 'did-navigate-in-page']) popup.on(type, tell);
  popup.once('destroyed', gone);
  guest.once('destroyed', gone);
  popup.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') { e.preventDefault(); gone(); } });
  return popup;
}

const macMenu = () => Menu.buildFromTemplate([
  { role: 'appMenu' },
  { role: 'editMenu' },
  { label: 'View', submenu: [
    { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
    { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
    { role: 'togglefullscreen' },
  ] },
  { role: 'windowMenu' },
]);

// macOS asks the person once for the app and remembers the answer in System Settings, Privacy & Security.
async function system(types) {
  if (!MAC) return true;
  for (const t of types.length ? types : ['audio']) {
    if (!await systemPreferences.askForMediaAccess(t === 'video' ? 'camera' : 'microphone')) return false;
  }
  return true;
}

// Inside the web view, a site asks the first time it wants the mic, camera or notifications; the answer is kept per site.
const choices = (() => { try { return JSON.parse(read(join(DATA, 'permissions.json')) || '{}'); } catch { return {}; } })();
const kinds = (perm, types) => perm === 'notifications' ? ['notifications']
  : perm === 'media' ? (types.length ? types : ['audio']).map(t => (t === 'video' ? 'camera' : 'microphone')) : null;
let asking = Promise.resolve();
function ask(site, wanted) {
  return asking = asking.then(async () => {
    const openKinds = wanted.filter(k => !(`${site} ${k}` in choices));
    if (openKinds.length) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Allow', 'Block'], defaultId: 0, cancelId: 1,
        message: `${new URL(site).host} wants to use your ${openKinds.join(' and ')}.`,
        detail: 'Your answer is kept for this site.',
      });
      for (const k of openKinds) choices[`${site} ${k}`] = response === 0;
      keep('permissions.json', JSON.stringify(choices, null, 1));
    }
    return wanted.every(k => choices[`${site} ${k}`] === true);
  });
}

// Downloads go straight to the Downloads folder, never over an existing file.
function download(_, item) {
  const dir = app.getPath('downloads'), name = basename(item.getFilename()) || 'download';
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let path = join(dir, name);
  for (let n = 1; existsSync(path); n++) path = join(dir, `${stem} (${n})${ext}`);
  item.setSavePath(path);
}

app.whenReady().then(() => {
  if (!primary) return;
  Menu.setApplicationMenu(MAC ? macMenu() : null);
  const pageSession = session.defaultSession, webSession = session.fromPartition(WEB);
  const fromPage = url => Boolean(pageOrigin && origin(url) === pageOrigin);
  pageSession.setPermissionRequestHandler((_, perm, done, d) => {
    const yes = (pageAsks.has(perm) && fromPage(d.requestingUrl)) || (frameAsks.has(perm) && web(d.requestingUrl));
    if (yes && perm === 'media') system(d.mediaTypes ?? []).then(done, () => done(false)); else done(yes);
  });
  pageSession.setPermissionCheckHandler((_, perm, at) => (pageAsks.has(perm) && fromPage(at)) || (frameAsks.has(perm) && web(at)));
  webSession.setPermissionRequestHandler((_, perm, done, d) => {
    if (webAuto.has(perm)) return done(true);
    const wanted = kinds(perm, d.mediaTypes ?? []), site = origin(d.requestingUrl);
    if (!wanted || !web(site)) return done(false);
    ask(site, wanted).then(yes => yes && (perm !== 'media' || system(d.mediaTypes ?? []))).then(done, () => done(false));
  });
  webSession.setPermissionCheckHandler((_, perm, at, d) => webAuto.has(perm)
    || Boolean(kinds(perm, d.mediaType && d.mediaType !== 'unknown' ? [d.mediaType] : [])?.every(k => choices[`${origin(at)} ${k}`] === true)));
  for (const s of [pageSession, webSession]) s.on('will-download', download);
  open();
});

// Closing the window quits the wrapper; blank itself keeps running under launchd.
app.on('window-all-closed', () => app.quit());
