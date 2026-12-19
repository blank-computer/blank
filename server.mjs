// The server is a view: it serves the page and relays between windows and
// thread sockets over one WebSocket, takes uploads, serves shown files and
// hears voice. It holds no state but the pairing secret.
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { connect } from 'node:net';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { mask } from './mask.mjs';
import { command, rpc, say } from './outside.mjs';
import { pageUpdates } from './harness/instructions.mjs';
import { allHarnessIds, isKnownHarness, loadHarness } from './harness/registry.mjs';
import { searchMemory } from './memory.mjs';
import { syncImportedSessions } from './import.mjs';
import { createMcpHub, safeTarget } from './mcp-hub.mjs';
import { failed, list as pluginList, load as loadPlugins, dir as pluginsDir, pageFiles, routeFor, stopAll as stopPlugins, toolsFor } from './plugins.mjs';
import { alive, code, codeVersion, ensureThread, logPath, mimeOf, readMeta, root, sockPath, threadDir, threadsDir, validId, writeMeta } from './home.mjs';
import { applyOnboarding, detectPlatform, dismissFeedback, feedbackDismissed, importMcps, isOnboarded, markOnboarded, moveMcps, preferredCorners, previewMemory, runMemoryImport, scanComputer, scanMcps } from './onboarding.mjs';
import { appendLiveLog, createLiveSession, liveInstructions, liveStatus, readLiveConfig, saveLiveConfig } from './live.mjs';
import { createUsageTracker } from './usage.mjs';

const PORT = Number(process.env.BLANK_PORT ?? 5070);
const THREAD_MSG_MOST = 8, THREAD_MSG_WINDOW = 10 * 60e3;
const threadMsgs = new Map(); // from thread -> timestamps of recent thread_message sends
// The harnesses installed on this computer (built-ins + custom ACP harnesses in ~/.blank/harnesses.json),
// refreshed dynamically by harnessCache whenever new CLIs or harnesses.json entries appear.
const detected = (await Promise.all(allHarnessIds(root).map(async h => {
  const m = await loadHarness(h, root).catch(() => null);
  return m?.detect ? m.detect().then(d => d.installed && h).catch(() => null) : null;
}))).filter(Boolean);

// Settings, Harnesses: each one's state and its own sign-in, started here and shown in the page (one at a time per
// harness, 15 minutes at most). blank never reads or keeps a credential: the harness does all of it.
const signins = new Map(); // harness -> { url, code, paste, error, flow }
// Apps: the person's own, listed in $BLANK_HOME/apps.json, never in this code:
//   [{"name": "Mail", "url": "https://…", "icon": "mail.png"}, {"name": "Steam", "command": ["/path/to/steam"], "icon": "steam.png"}]
// A url opens in the floating panel; a command runs on this computer, started by name only (never a command from the
// page). Icons live beside it, in $BLANK_HOME/apps/.
const appList = () => { try { return JSON.parse(readFileSync(join(root, 'apps.json'), 'utf8')).filter(a => a?.name); } catch { return []; } };
// The person's own name and icon for their system: `name` and `icon.png` or `icon.svg` in the data folder, written
// from Settings or by an agent. Neutral until they choose: "blank" and a blank tile.
const DEFAULT_NAME = 'blank';
const iconFile = () => ['icon.png', 'icon.svg'].map(f => join(root, f)).find(f => existsSync(f));
function identity() {
  let name = '';
  try { name = readFileSync(join(root, 'name'), 'utf8').replace(/\s+/g, ' ').trim().slice(0, 60); } catch {}
  const icon = iconFile();
  return { name: name || DEFAULT_NAME, icon: icon ? Math.round(statSync(icon).mtimeMs) : 0 };
}
const sayIdentity = () => { const id = identity(); for (const send of windows) send({ op: 'identity', identity: id }); return id; };
function launch(name) {
  const run = appList().find(a => a.name === name)?.command;
  if (!Array.isArray(run) || !run.length) throw new Error('Not one of the apps.');
  return new Promise((ok, no) => {
    const child = spawn(run[0], run.slice(1), { detached: true, stdio: 'ignore' });
    child.once('spawn', () => { child.unref(); ok(); }).once('error', () => no(new Error(`${name} could not be opened.`)));
  });
}
// Small stale-while-revalidate cache for slow external CLI queries (/harnesses, /codex/models, /limits).
function cached(ttlMs, staleMs, load) {
  let value = null, at = 0, inflight = null;
  const refresh = () => inflight ??= Promise.resolve().then(load).then(v => { value = v; at = Date.now(); return v; }).finally(() => { inflight = null; });
  return {
    get(bypass = false) {
      if (bypass) return refresh();
      const age = Date.now() - at;
      if (value != null && age < ttlMs) { if (age >= staleMs) refresh().catch(() => {}); return Promise.resolve(value); }
      return refresh();
    },
    clear() { value = null; at = 0; },
    warm() { if (!value && !inflight) refresh().catch(() => {}); },
  };
}
const harnessCache = cached(60_000, 15_000, () => Promise.all(allHarnessIds(root).map(async id => {
  const m = await loadHarness(id, root);
  if (!m) return { id, installed: false, install: null };
  if (!detected.includes(id) && await m.detect().then(d => d.installed, () => false)) detected.push(id); // installed since the start
  if (!detected.includes(id)) return { id, installed: false, install: m.install };
  const a = await m.account().catch(e => ({ signedIn: null, note: `Not known: ${e.message}` }));
  if (a.signedIn && !m.providers) endSignin(id);
  const s = signins.get(id);
  return { id, installed: true, ...a, ...(m.providers ? { providers: m.providers } : {}), ...(s ? { signin: { url: s.url, code: s.code, paste: s.paste, error: s.error } } : {}) };
})));
const codexModelsCache = cached(5 * 60_000, 60_000, () => import('./harness/codex.mjs').then(m => m.models()));
const piModelsCache = cached(5 * 60_000, 60_000, () => import('./harness/pi.mjs').then(m => m.models()));
const CLAUDE_MODELS = [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']];
const harnessUsageCache = new Map();
const usageFor = h => {
  if (!harnessUsageCache.has(h)) harnessUsageCache.set(h, cached(30_000, 10_000, async () => {
    const m = await loadHarness(h, root);
    if (typeof m?.usage !== 'function') return null;
    const d = await m.usage();
    const windows = Array.isArray(d?.windows) ? d.windows : [];
    const resetCredits = d?.resetCredits ?? null;
    return windows.length || resetCredits?.available > 0
      ? { t: Date.now(), plan: d?.plan ?? null, windows, ...(resetCredits ? { resetCredits } : {}) }
      : null;
  }));
  return harnessUsageCache.get(h).get().catch(() => null);
};
const pairCache = cached(30_000, 10_000, () => tailscaleServe());
function harnessList() { return harnessCache.get(signins.size > 0); }
function endSignin(id) { const s = signins.get(id); if (!s) return; clearTimeout(s.timer); s.flow?.close(); signins.delete(id); if (id === 'pi') piModelsCache.clear(); harnessCache.clear(); harnessUsageCache.get(id)?.clear(); }
async function signin({ harness: id, op, code, provider }) {
  harnessCache.clear(); harnessUsageCache.get(id)?.clear();
  if (id === 'pi') piModelsCache.clear();
  if (!detected.includes(id)) throw new Error(`${id} is not installed here`);
  const m = await loadHarness(id, root);
  if (!m) throw new Error(`${id} is not installed here`);
  if (op === 'out') return m.signOut?.();
  if (op === 'cancel') return endSignin(id);
  if (op === 'start') {
    if (typeof m.signIn !== 'function') throw new Error(`${id} does not use browser sign-in`);
    endSignin(id);
    const flow = await m.signIn(m.providers && provider ? { provider } : undefined), s = { url: flow.url, code: flow.code, paste: Boolean(flow.paste), flow };
    s.timer = setTimeout(() => endSignin(id), 15 * 60_000);
    flow.done?.then(() => { if (signins.get(id) === s) endSignin(id); }, e => { if (signins.get(id) === s) { s.error = e.message; s.flow = null; flow.close(); } });
    return void signins.set(id, s);
  }
  const s = signins.get(id);
  if (op !== 'code' || !s?.paste || !s.flow) throw new Error('no sign-in is waiting for a code');
  try { await s.flow.send(String(code ?? '')); if (signins.get(id) === s) endSignin(id); }
  catch (e) { s.error = e.message; s.flow?.close(); s.flow = null; } // the harness ends its flow on a refused code
}

const secretFile = join(root, 'secret');
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(24).toString('base64url') + '\n', { mode: 0o600 });
const secret = Buffer.from(readFileSync(secretFile, 'utf8').trim());
const same = (given, want) => { const b = Buffer.from(String(given ?? '')); return b.length === want.length && timingSafeEqual(b, want); };
const paired = given => same(given, secret);
// HTTP sends the secret in a header; a <video> or <img> cannot, so the page's
// own SameSite cookie stands in for it there.
const authorized = req => paired(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1])
  || paired(/(?:^|;\s*)blank=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]);

// Voice is optional and checked live: once an agent installs the model and ffmpeg, it works without a restart.
let voiceMod = null;
async function voice() {
  voiceMod ??= await import('./voice/transcribe.mjs').catch(() => null);
  return voiceMod?.available() ? voiceMod : null;
}

// The MCP servers every harness is given (Settings, MCP): blank's own, with the tools it names (the kernel's and the
// plugins'), and each one in ~/.blank/mcp.json as thread.mjs hands them over. Only what identifies one is said: its
// kind, and the address (no query) or the command and its arguments, any that looks like a secret masked; never its
// env or headers.
const KERNEL_TOOLS = ['show', 'ask', 'notify', 'browser', 'title', 'thread_list', 'thread_read', 'thread_message', 'memory_search', 'mcp_call'];
const mcpHub = createMcpHub({ root, kernelTools: KERNEL_TOOLS });
function mcpList() {
  const file = join(root, 'mcp.json'), servers = [];
  let tools = KERNEL_TOOLS;
  try { tools = [...KERNEL_TOOLS, ...toolsFor({ id: null, meta: {}, save() {} }).map(t => t.name).filter(n => !KERNEL_TOOLS.includes(n))]; } catch {}
  let error = null;
  const exists = existsSync(file);
  if (exists) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      const map = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw;
      for (const [name, cfg] of Object.entries(map && typeof map === 'object' ? map : {})) {
        if (name === 'blank' || !cfg || typeof cfg !== 'object') continue;
        const kind = cfg.url ? (cfg.type === 'sse' ? 'sse' : 'http') : cfg.command ? 'stdio' : 'unknown';
        servers.push({ name, kind, target: kind === 'unknown' ? null : safeTarget(cfg), enabled: !cfg.disabled });
      }
    } catch (e) { error = e instanceof SyntaxError ? 'it is not valid JSON' : e.code ?? 'unreadable'; }
  }
  return { blank: { name: 'blank', builtin: true, tools }, servers, hub: mcpHub.listServers(), file: '~/.blank/mcp.json', exists, error };
}

// Standing instructions for agents on this computer, deduplicated across symlinks so a unified AGENTS.md shows once
// while any split across vendor dotfiles stays visible.
function readInstructions() {
  const home = homedir(), seen = new Set(), files = [];
  const candidates = [
    join(home, '.agents', 'AGENTS.md'),
    join(root, 'prompt.md'),
    join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'CLAUDE.md'),
    join(home, '.codex', 'AGENTS.md'),
    join(home, '.gemini', 'config', 'AGENTS.md'),
  ];
  for (const p of candidates) {
    try {
      const real = realpathSync(p);
      if (seen.has(real)) continue;
      const text = readFileSync(real, 'utf8').trim();
      if (!text) continue;
      seen.add(real);
      files.push({ path: p.startsWith(home + sep) ? '~' + p.slice(home.length) : p, text });
    } catch {}
  }
  return files;
}

// Fire-and-forget one JSON command line to a thread's Unix socket (starting the thread process if dormant).
async function sendToThread(id, payload) {
  await ensureThread(id);
  await new Promise((ok, no) => {
    const s = connect(sockPath(id));
    s.on('error', no);
    s.on('connect', () => { s.write(JSON.stringify(payload) + '\n', () => { s.end(); ok(); }); });
  });
}

// Archive a thread whether dormant or running, and cascade to any idle child threads so swiping away a parent
// never causes its completed child threads to spill onto the dashboard.
async function archiveThread(tid) {
  if (await alive(tid, 300)) {
    await sendToThread(tid, { op: 'set', archived: true });
    return;
  }
  const meta = readMetaCached(tid);
  if (!meta || meta.archived) return;
  const file = join(threadDir(tid), 'meta.json');
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...meta, archived: true }, null, 2) + '\n');
  renameSync(tmp, file);
  metaCache.delete(tid);
  changed(tid);
}
async function archiveIdleChildren(parentId) {
  const all = await threads();
  const kids = all.filter(t => t.parent === parentId && !t.archived && !t.busy && !t.asked?.length && !t.blocked);
  for (const kid of kids) {
    await archiveThread(kid.id).catch(() => {});
    await archiveIdleChildren(kid.id).catch(() => {});
  }
}

// Every thread's summary (meta.json, kept by its thread process), newest activity first.
// Cached per thread by (mtimeMs, size) so one thread's update does not re-read and re-parse every meta.json on disk.
const metaCache = new Map();
function readMetaCached(id) {
  const file = join(threadDir(id), 'meta.json');
  const st = statSync(file);
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = metaCache.get(id);
  if (hit?.stamp === stamp) return hit.meta;
  const meta = JSON.parse(readFileSync(file, 'utf8'));
  metaCache.set(id, { stamp, meta });
  return meta;
}
async function threadSummary(id) {
  try {
    const m = readMetaCached(id), live = m.busy && await alive(id, 500);
    // Every field the thread process writes passes through (notified, limits, the next one); these are settled here.
    return { ...m, id, title: m.title ?? null, busy: Boolean(live), doing: live ? m.doing ?? null : null,
      interrupted: Boolean(m.interrupted || (m.busy && !live)), blocked: m.blocked ?? null, asked: m.asked ?? [], last: m.last ?? null,
      archived: Boolean(m.archived), using: m.using ?? null, model: m.model ?? null, effort: m.effort ?? null, fast: m.fast ?? null, mode: m.mode ?? 'auto',
      notified: m.notified ?? null, limits: m.limits ?? null, shown: Array.isArray(m.shown) ? m.shown : [] };
  } catch { return null; }
}
// Busy in its summary with no live process: it was interrupted (a restart, a crash).
async function threads() {
  const ids = readdirSync(threadsDir);
  const present = new Set(ids);
  for (const k of metaCache.keys()) if (!present.has(k)) metaCache.delete(k);
  const all = await Promise.all(ids.map(threadSummary));
  return all.filter(Boolean).sort((a, b) => (b.last?.t ?? b.created) - (a.last?.t ?? a.created));
}

const usageTracker = createUsageTracker({
  home: root,
  threadsDir,
  readMeta: readMetaCached,
  getPlans: async () => {
    const out = {};
    try {
      for (const h of await harnessList()) if (h.signedIn && h.plan) out[h.id] = h.plan;
    } catch {}
    return out;
  },
});
const usageStatsCache = cached(300_000, 30_000, () => usageTracker.compute());

// Events the page actually draws (everything else—thinking, tool calls, sub-agent internals, usage—stays in log.jsonl).
const uiEvent = e => !e.parent && (['prompt', 'message', 'answered', 'turn.ended', 'shown', 'question.asked', 'permission.asked', 'notify', 'compaction'].includes(e.type)
  || (e.type === 'notice' && !/^set \{/.test(e.text ?? ''))
  || (e.type === 'usage' && Boolean(e.limit)));

// Freshest usage limits per harness across all threads (so archived threads need not be sent just for usage rings).
const latestLimits = list => {
  const by = {};
  for (const t of list) if (t.limits?.windows && !(by[t.harness]?.t >= t.limits.t)) by[t.harness] = t.limits;
  return by;
};

// Reads lines from..to directly from a thread's append-only log without spawning a thread process.
// Scans newline byte offsets in the raw Buffer so only the requested slice is decoded and parsed.
// When `visible` is true, walks backwards from `to` collecting up to 60 UI-visible events (stopping on a prompt boundary).
function readLogSlice(id, reqFrom, reqTo, visible = false) {
  let bytes;
  try { bytes = readFileSync(logPath(id)); } catch (e) { if (e.code === 'ENOENT') return { from: 1, to: 0, last: 0, events: [] }; throw e; }
  const ends = [];
  for (let i = bytes.indexOf(0x0a); i !== -1; i = bytes.indexOf(0x0a, i + 1)) ends.push(i);
  const last = ends.length;
  const to = Math.min(last, Number(reqTo) || last);
  if (visible && !reqFrom) {
    const events = [];
    let from = to + 1;
    for (let n = to; n >= 1; n--) {
      from = n;
      const start = n === 1 ? 0 : ends[n - 2] + 1;
      try {
        const e = JSON.parse(bytes.subarray(start, ends[n - 1]).toString('utf8'));
        if (uiEvent(e)) {
          events.push(e);
          if (events.length >= 60 && e.type === 'prompt' || events.length >= 100) break;
        }
      } catch {}
    }
    events.reverse();
    return { from: to ? from : 1, to, last, events };
  }
  const from = Math.max(1, Number(reqFrom) || to - 199);
  const events = [];
  for (let n = from; n <= to; n++) {
    const start = n === 1 ? 0 : ends[n - 2] + 1;
    try {
      const e = JSON.parse(bytes.subarray(start, ends[n - 1]).toString('utf8'));
      if (!visible || uiEvent(e)) events.push(e);
    } catch {}
  }
  return { from, to, last, events };
}

// The code's version, so pages and running thread processes know when they are out of date.
const version = codeVersion();

// Asks a thread process something that has one answer line.
function ask(id, msg, timeout = 1500) {
  return new Promise(resolve => {
    const s = connect(sockPath(id));
    const done = v => { clearTimeout(timer); s.destroy(); resolve(v); };
    const timer = setTimeout(() => done(null), timeout);
    s.on('error', () => done(null));
    s.on('connect', () => s.write(JSON.stringify(msg) + '\n'));
    // readline re-emits its socket's errors: each interface needs a listener.
    createInterface({ input: s }).on('error', () => {}).once('line', line => { try { done(JSON.parse(line)); } catch { done(null); } });
  });
}

async function health() {
  const running = await Promise.all(readdirSync(threadsDir).filter(id => existsSync(sockPath(id))).map(id => ask(id, { op: 'status' })));
  return { busy: running.some(r => r?.busy) };
}

// The event at seq in a thread's log (immutable once written, so cached in memory).
const eventCache = new Map();
async function eventAt(id, seq) {
  const key = `${id}:${seq}`;
  if (eventCache.has(key)) return eventCache.get(key);
  let n = 0;
  for await (const line of createInterface({ input: createReadStream(logPath(id)) })) {
    if (++n === seq) {
      const ev = JSON.parse(line);
      if (eventCache.size >= 500) eventCache.delete(eventCache.keys().next().value);
      eventCache.set(key, ev);
      return ev;
    }
  }
  return null;
}

// A shown page's own folder is served under a key only the pairing secret
// makes (the page computes it; what it shows cannot): /shown/<thread>/<seq>.<mac>/<path>.
const mac = (thread, seq) => createHmac('sha256', secret).update(`${thread}/${seq}`).digest('hex').slice(0, 32);
async function shownBeside(path) {
  const [, thread, seq, key, rest] = /^\/shown\/([a-z0-9-]{1,64})\/(\d+)\.([0-9a-f]{32})\/(.*)$/.exec(path) ?? [];
  if (!thread || !existsSync(threadDir(thread)) || !same(key, Buffer.from(mac(thread, seq)))) return null;
  const event = await eventAt(thread, Number(seq));
  if (event?.type !== 'shown' || event.kind !== 'page' || !event.path) return null;
  const parts = decodeURIComponent(rest).split('/');
  if (parts.some(p => p.startsWith('.'))) return null; // nothing hidden beside it (.git, .env)
  const dir = realpathSync(dirname(event.path)), file = resolve(dir, ...parts);
  if (file === secretFile) return null;
  return file.startsWith(dir + sep) && existsSync(file) && realpathSync(file).startsWith(dir + sep) && statSync(file).isFile() ? file : null;
}

// One cached JPEG frame for a shown video, so the dashboard never downloads whole MP4s just for thumbnails.
const thumbing = new Map();
function videoThumb(thread, seq, file) {
  const dir = join(threadDir(thread), 'shown'), dest = join(dir, `.thumb-${seq}.jpg`);
  if (existsSync(dest)) return Promise.resolve(dest);
  if (thumbing.has(dest)) return thumbing.get(dest);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${randomUUID().slice(0, 8)}.tmp`;
  const run = ss => new Promise(ok => execFile('ffmpeg', ['-y', '-loglevel', 'error', '-ss', ss, '-i', file, '-frames:v', '1', '-vf', "scale='min(320,iw)':-2", '-q:v', '4', '-f', 'image2', tmp], { timeout: 10_000 }, e => ok(!e && existsSync(tmp) && statSync(tmp).size > 0)));
  const job = (async () => {
    try {
      if (!(await run('0.5')) && !(await run('0'))) return null;
      renameSync(tmp, dest);
      return dest;
    } catch { return null; }
    finally { try { unlinkSync(tmp); } catch {} thumbing.delete(dest); }
  })();
  thumbing.set(dest, job);
  return job;
}

// Cached 720p mobile stream copy for large shown videos (> 4 MB), serialized to one ffmpeg job at a time.
// Inline <video> uses ?stream=1 for fast mobile playback; downloads always serve the untouched master file.
const streaming = new Map();
let streamQueue = Promise.resolve();
function videoStream(thread, seq, file) {
  let st;
  try { st = statSync(file); } catch { return Promise.resolve(file); }
  if (st.size <= 4_000_000) return Promise.resolve(file);
  const dir = join(threadDir(thread), 'shown'), dest = join(dir, `.stream-${seq}.mp4`);
  try { const dst = statSync(dest); if (dst.size > 0 && dst.mtimeMs >= st.mtimeMs) return Promise.resolve(dest); } catch {}
  if (streaming.has(dest)) return streaming.get(dest);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const job = (streamQueue = streamQueue.then(() => new Promise(ok => {
    const tmp = `${dest}.${randomUUID().slice(0, 8)}.tmp`;
    execFile('ffmpeg', ['-y', '-loglevel', 'error', '-threads', '4', '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M',
      '-vf', "scale='if(gt(iw,ih),min(1280,iw),min(720,iw))':-2", '-pix_fmt', 'yuv420p', '-g', '30',
      '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '128k', '-f', 'mp4', tmp], { timeout: 60_000 }, e => {
      try {
        if (!e && existsSync(tmp)) {
          const outSize = statSync(tmp).size;
          if (outSize > 0 && outSize < st.size) { renameSync(tmp, dest); return ok(dest); }
        }
      } catch {}
      try { unlinkSync(tmp); } catch {}
      ok(file);
    });
  })).catch(() => file)).finally(() => streaming.delete(dest));
  streaming.set(dest, job);
  return job;
}

// Cached 320px JPEG thumbnail for shown images too, so phones never download multi-MB PNGs for dashboard strips.
function imageThumb(thread, seq, file) {
  try { if (statSync(file).size <= 32_768) return Promise.resolve(file); } catch { return Promise.resolve(null); }
  const dir = join(threadDir(thread), 'shown'), dest = join(dir, `.thumb-${seq}.jpg`);
  if (existsSync(dest)) return Promise.resolve(dest);
  if (thumbing.has(dest)) return thumbing.get(dest);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${randomUUID().slice(0, 8)}.tmp`;
  const job = new Promise(ok => execFile('ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', "scale='min(320,iw)':-2", '-q:v', '4', '-f', 'image2', tmp], { timeout: 10_000 }, e => {
    try {
      if (!e && existsSync(tmp) && statSync(tmp).size > 0) { renameSync(tmp, dest); return ok(dest); }
    } catch {} finally { try { unlinkSync(tmp); } catch {} thumbing.delete(dest); }
    ok(file);
  }));
  thumbing.set(dest, job);
  return job;
}

// A file's bytes, the range asked for or whole: film plays and seeks.
// Served files never run as blank's own page; a shown page's scripts run sandboxed.
function sendFile(req, res, path, policy = 'sandbox', name = null, cacheControl = 'no-store') {
  const st = statSync(path), size = st.size;
  const etag = cacheControl !== 'no-store' ? `W/"${size}-${Math.trunc(st.mtimeMs)}"` : null;
  const headers = { 'content-type': mimeOf(path), 'accept-ranges': 'bytes', 'cache-control': cacheControl, 'content-security-policy': policy, ...(etag ? { etag } : {}) };
  if (etag && req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
  // Saved under its own name: an ASCII stand-in, and the real name encoded (RFC 6266); inline where the page shows it.
  if (name) headers['content-disposition'] = `${/^(image|video|audio|text)\/|pdf|html|json/.test(headers['content-type']) ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  } else if (policy !== 'sandbox' && /html/.test(headers['content-type'])) {
    // A shown page draws no scrollbar either (his word, 3 Dec): one style after its doctype.
    const page = readFileSync(path, 'utf8'), at = /^\s*<!doctype[^>]*>/i.exec(page)?.[0].length ?? 0;
    const body = Buffer.from(`${page.slice(0, at)}<style>*{scrollbar-width:none}::-webkit-scrollbar{display:none}</style>${page.slice(at)}`);
    return res.writeHead(200, { ...headers, 'content-length': body.length }).end(req.method === 'HEAD' ? undefined : body);
  } else res.writeHead(200, { ...headers, 'content-length': size });
  if (!size || req.method === 'HEAD') return res.end();
  const rs = createReadStream(path, { start, end });
  res.on('close', () => rs.destroy());
  rs.on('error', () => res.destroy()).pipe(res);
}

// The agent's browser: a request is handed to one window and waited for: the device he named (`window`:
// desk, laptop or phone), else the local PC desk when open, else a remote desk (laptop), else phone;
// within the same tier, the one used last, else newest. Nothing is kept but the requests in flight.
const BROWSE_MS = Number(process.env.BLANK_BROWSE_MS) || 45_000;
const shells = new Map(); // a shell window's send -> {kind: desk|phone, local, used, since}: when he last used it, the order it came in
let hellos = 0;
const browsing = new Map(); // request id -> {to, done}
const shellRank = s => s.kind === 'desk' ? (s.local ? 2 : 1) : 0;
function browse({ window: kind, ...action }) {
  if (kind !== undefined && !['desk', 'laptop', 'phone'].includes(kind)) return Promise.resolve({ status: 400, error: 'window is desk, laptop or phone' });
  const match = s => !kind || (kind === 'laptop' ? s.kind === 'desk' && !s.local : s.kind === kind);
  const [to] = [...shells].filter(([, s]) => match(s)).sort(([, a], [, b]) => shellRank(b) - shellRank(a) || b.used - a.used || b.since - a.since)[0] ?? [];
  if (!to) return Promise.resolve({ status: 503, error: kind ? `No ${kind} window of blank with a browser is open: the ${kind === 'phone' ? 'phone' : 'desk'} app must be open${kind === 'laptop' ? ' on that device' : ''}.` : 'No blank window with a browser is open: the desk app or the phone app must be open.' });
  const id = randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => done({ status: 504, error: `The window did not answer within ${Math.round(BROWSE_MS / 1000)} seconds.` }), BROWSE_MS);
    const done = r => { clearTimeout(timer); browsing.delete(id); resolve(r); };
    browsing.set(id, { to, done });
    to({ ...action, op: 'browse', id });
  });
}
// upload: files from this computer, under the home folder, sent inline to the window (base64), 50 MB at most.
function uploads({ path, paths }) {
  const list = paths ?? (path === undefined ? [] : [path]), home = realpathSync(homedir());
  if (!Array.isArray(list) || !list.length || !list.every(p => typeof p === 'string' && p)) throw new Error('upload needs path or paths');
  let total = 0;
  return list.map(p => {
    let file;
    try { file = realpathSync(resolve(p)); } catch { throw new Error(`No file ${p}`); }
    if (!file.startsWith(home + sep)) throw new Error(`${p} is not under the home folder`);
    if (!statSync(file).isFile()) throw new Error(`${p} is not a file`);
    if ((total += statSync(file).size) > 50e6) throw new Error('more than 50 MB at once');
    return { name: basename(file), type: mimeOf(file), data: readFileSync(file).toString('base64') };
  });
}
async function body(req, limit = 1e6) {
  let all = '';
  for await (const chunk of req) { all += chunk; if (all.length > limit) throw new Error('too large'); }
  return all;
}

// Phone pairing: find if Tailscale Serve is already proxying this port over private HTTPS.
const tailscaleServe = () => new Promise(done => execFile('tailscale', ['serve', 'status', '--json'], { timeout: 2500 }, (e, out) => {
  if (e?.code === 'ENOENT') return done({ origin: null, tailscale: false });
  try {
    const web = JSON.parse(out)?.Web ?? {};
    const want = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
    for (const [hostPort, cfg] of Object.entries(web)) {
      if (want.has(cfg?.Handlers?.['/']?.Proxy?.replace(/\/$/, '')))
        return done({ origin: `https://${hostPort.replace(/:443$/, '')}`, tailscale: true });
    }
  } catch {}
  done({ origin: null, tailscale: true });
}));

const json = (res, status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));

// Static page assets: ETag for instant 304 reloads and cached gzip for fast mobile loads over Tailscale.
const pageCache = new Map();
function sendPage(req, res, file) {
  const st = statSync(file), etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`;
  const headers = { 'content-type': mimeOf(file), 'cache-control': 'no-cache', etag, vary: 'accept-encoding' };
  if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
  let hit = pageCache.get(file);
  if (!hit || hit.etag !== etag) {
    const raw = readFileSync(file);
    const gz = raw.length > 1024 && /text\/|javascript|json|svg/.test(headers['content-type']) ? gzipSync(raw) : null;
    if (pageCache.size >= 64) pageCache.delete(pageCache.keys().next().value);
    pageCache.set(file, hit = { etag, raw, gz });
  }
  if (hit.gz && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    return res.writeHead(200, { ...headers, 'content-encoding': 'gzip' }).end(hit.gz);
  }
  return res.writeHead(200, headers).end(hit.raw);
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), path = url.pathname, thread = url.searchParams.get('thread');
  if (path === '/health') return json(res, 200, await health());
  // The page: plain files in page/, nothing above it. Their own page/ in the data folder comes first, file by file
  // (a changed copy of a core file, or a file only they have), then a plugin's, so an update of the code never touches
  // what they changed.
  const file = /^\/[\w./-]*$/.test(path) && !path.includes('..') && (path === '/' ? 'index.html' : path);
  const own = req.method === 'GET' && file && [join(root, 'page', file), ...pageFiles(file), join(code, 'page', file)].find(f => existsSync(f) && statSync(f).isFile());
  if (own) return sendPage(req, res, own);
  // The icon is only a picture: it loads before pairing (the tab, the home screen). The name stays behind the secret.
  if (path === '/icon' && ['GET', 'HEAD'].includes(req.method)) return sendFile(req, res, iconFile() ?? join(code, 'page', 'blank-icon.svg'), 'sandbox', null, url.searchParams.get('v') ? 'public, max-age=86400, immutable' : 'no-cache');
  // Their theme: theme.css in the data folder, loaded after the core's style.css, so its variables win. Empty until made.
  if (path === '/theme.css' && req.method === 'GET') {
    const file = join(root, 'theme.css');
    return res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }).end(existsSync(file) ? readFileSync(file) : '');
  }
  if (path.startsWith('/shown/')) {
    const file = await shownBeside(path).catch(() => null);
    return file ? sendFile(req, res, file, 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads') : res.writeHead(404).end();
  }
  // blank's own MCP, for agents outside it (outside.mjs): the secret in the header only, never the page's cookie.
  if (path === '/mcp') {
    if (!paired(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1])) return res.writeHead(401).end();
    if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST' }).end(); // no stream to open: every answer is plain JSON
    let msg;
    try { msg = JSON.parse(await body(req)); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const answer = await rpc(msg, { threads, harnesses: detected });
    return answer ? json(res, 200, answer) : res.writeHead(202).end();
  }
  if (!authorized(req)) return res.writeHead(401).end();
  try {
    if (['/upload', '/file', '/thumb'].includes(path) && (!validId(thread) || !existsSync(threadDir(thread)))) return json(res, 404, { error: 'no such thread' });
    if (path === '/upload' && req.method === 'PUT') {
      const dir = join(threadDir(thread), 'uploads');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = basename(url.searchParams.get('name') ?? '').replace(/[^\w.+-]+/g, '_').slice(-120) || 'file';
      const file = join(dir, `${randomUUID().slice(0, 8)}-${name}`);
      try { await pipeline(req, createWriteStream(file, { flags: 'wx', mode: 0o600 })); } catch (e) { try { unlinkSync(file); } catch {} throw e; }
      return json(res, 200, { path: file });
    }
    if (path === '/file' && ['GET', 'HEAD'].includes(req.method)) {
      // Only what a `shown` event names, or an upload of that thread: never any other path.
      const upload = url.searchParams.get('upload');
      const event = upload ? null : await eventAt(thread, Number(url.searchParams.get('seq')));
      const shown = event?.type === 'shown' ? (event.path && existsSync(event.path) ? event.path : event.kept ? join(threadDir(thread), 'shown', basename(event.kept)) : null) : null;
      const file = upload ? join(threadDir(thread), 'uploads', basename(upload)) : shown;
      if (!file || !existsSync(file) || !statSync(file).isFile()) return json(res, 404, { error: 'nothing shown there' });
      const label = upload ? basename(file).replace(/^[0-9a-f]{8}-/, '') : basename(event.path ?? file);
      const out = event?.kind === 'video' && url.searchParams.get('stream') === '1'
        ? await videoStream(thread, Number(url.searchParams.get('seq')), file) : file;
      return sendFile(req, res, out, 'sandbox', label, 'private, max-age=3600');
    }
    if (path === '/thumb' && ['GET', 'HEAD'].includes(req.method)) {
      const seq = Number(url.searchParams.get('seq'));
      const event = await eventAt(thread, seq);
      const file = event?.type === 'shown' ? (event.path && existsSync(event.path) ? event.path : event.kept ? join(threadDir(thread), 'shown', basename(event.kept)) : null) : null;
      if (!file || !existsSync(file) || !statSync(file).isFile()) return json(res, 404, { error: 'nothing shown there' });
      if (event.kind === 'image') {
        const thumb = await imageThumb(thread, seq, file);
        return thumb ? sendFile(req, res, thumb, 'sandbox', basename(event.path ?? file), 'private, max-age=86400, immutable') : res.writeHead(404).end();
      }
      if (event.kind === 'video') {
        const poster = await videoThumb(thread, seq, file);
        return poster ? sendFile(req, res, poster, 'sandbox', `thumb-${seq}.jpg`, 'private, max-age=86400, immutable') : res.writeHead(404).end();
      }
      return res.writeHead(404).end();
    }
    if (path === '/browse' && req.method === 'POST') {
      let action;
      try { action = JSON.parse(await body(req)); } catch { return json(res, 400, { error: 'the body must be the action, as JSON' }); }
      if (typeof action?.action !== 'string') return json(res, 400, { error: 'no action' });
      if (action.action === 'upload') try { action.files = uploads(action); } catch (e) { return json(res, 400, { error: e.message }); }
      const { status = 200, ...r } = await browse(action);
      return json(res, status, r);
    }
    // Cross-thread tools (tools/mcp.mjs): list other threads, or send a message to one—or start a child thread when `to` is omitted (rate-limited so agents cannot loop).
    if (path === '/threads/list' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const list = (await threads()).filter(t => t.id !== a.from && (a.all || !t.archived)).map(t => ({ id: t.id, title: t.title, harness: t.harness, ...(t.model ? { model: t.model } : {}), cwd: t.cwd, ...(t.parent ? { parent: t.parent } : {}),
        state: t.busy ? `working: ${t.doing?.text ?? ''}` : t.blocked ? `blocked: ${t.blocked.kind}` : t.interrupted ? 'interrupted' : 'idle', last: t.last?.text ?? null }));
      return json(res, 200, { text: JSON.stringify(list, (_, v) => typeof v === 'string' ? mask(v) : v) });
    }
    if (path === '/threads/message' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const known = tid => validId(tid) && existsSync(threadDir(tid));
      const text = String(a.text ?? '').trim();
      if (!known(a.from)) return json(res, 400, { error: 'no such sender' });
      if (!text) return json(res, 400, { error: 'nothing to say' });
      const creating = a.to == null || a.to === '';
      if (!creating && !known(a.to)) return json(res, 400, { error: `no thread ${a.to}; thread_list names them` });
      if (!creating && a.to === a.from) return json(res, 400, { error: 'that is this thread' });
      const senderMeta = (() => { try { return readMeta(a.from); } catch { return {}; } })();
      let to = a.to;
      if (creating) {
        const harness = a.harness ? String(a.harness).trim() : (senderMeta.harness || detected[0]);
        if (!isKnownHarness(harness, root) || (detected.length && !detected.includes(harness))) {
          return json(res, 400, { error: `no harness ${harness} here; these are: ${detected.join(', ')}` });
        }
        const recent = (threadMsgs.get(a.from) ?? []).filter(t => Date.now() - t < THREAD_MSG_WINDOW);
        if (recent.length >= THREAD_MSG_MOST) return json(res, 429, { error: `This thread has sent ${THREAD_MSG_MOST} messages to other threads in ten minutes. Stop, and tell the person what you are trying to settle.` });
        threadMsgs.set(a.from, [...recent, Date.now()]);
        to = randomUUID().slice(0, 8);
        mkdirSync(threadDir(to), { recursive: true });
        const title = typeof a.title === 'string' ? a.title.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
        const model = typeof a.model === 'string' ? a.model.trim() : '';
        const effort = typeof a.effort === 'string' ? a.effort.trim() : '';
        const cwd = typeof a.cwd === 'string' && a.cwd.trim() ? a.cwd.trim().replace(/^~(?=\/|$)/, homedir()) : (senderMeta.cwd || homedir());
        try { mkdirSync(cwd, { recursive: true }); } catch {}
        writeMeta(to, { harness, cwd, mode: senderMeta.mode || 'auto', created: Date.now(), parent: a.from, ...(title ? { title } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
        const fromTitle = senderMeta.title || 'untitled';
        const words = `Message from parent thread ${a.from} ("${fromTitle}"), started with thread_message. `
          + `What you reply in this turn is read back by that thread; use thread_message to ${a.from} only for something it needs to hear later.\n\n${text}`;
        return json(res, 200, { text: await say(to, words, { steer: false }) });
      }
      const recent = (threadMsgs.get(a.from) ?? []).filter(t => Date.now() - t < THREAD_MSG_WINDOW);
      if (recent.length >= THREAD_MSG_MOST) return json(res, 429, { error: `This thread has sent ${THREAD_MSG_MOST} messages to other threads in ten minutes. Stop, and tell the person what you are trying to settle.` });
      threadMsgs.set(a.from, [...recent, Date.now()]);
      const busy = Boolean((await threads()).find(t => t.id === to)?.busy);
      const fromTitle = senderMeta.title || 'untitled';
      const words = `Message from thread ${a.from} ("${fromTitle}"), another of the person's threads, sent with thread_message. `
        + `What you reply in this turn is read back by that thread; use thread_message to ${a.from} only for something it needs to hear later.\n\n${text}`;
      return json(res, 200, { text: await say(to, words, { steer: busy }) });
    }
    if (path === '/harnesses' && req.method === 'GET') return json(res, 200, await harnessList());
    if (path === '/onboarding/state' && req.method === 'GET') {
      const fresh = url.searchParams.get('fresh') === '1';
      const [harnesses, list, pair] = await Promise.all([harnessList(), threads(), pairCache.get(fresh)]);
      return json(res, 200, {
        onboarded: isOnboarded(root),
        hasThreads: list.length > 0,
        harnesses,
        memory: previewMemory(root),
        scan: scanComputer(),
        mcps: scanMcps(homedir(), root),
        pair: { ...pair, port: PORT },
        platform: detectPlatform(),
        voice: Boolean(await voice()),
        live: liveStatus(root),
        feedbackDismissed: feedbackDismissed(root),
        identity: identity(),
      });
    }
    if (path === '/live/config' && req.method === 'GET') return json(res, 200, liveStatus(root));
    if (path === '/live/config' && req.method === 'POST') {
      let opts = {};
      try { opts = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const out = await saveLiveConfig(root, opts);
      if (!out.ok) return json(res, 400, out);
      const status = liveStatus(root);
      for (const send of windows) send({ op: 'live', live: status });
      return json(res, 200, out);
    }
    if (path === '/live/session' && req.method === 'POST') {
      const list = await threads();
      const instructions = liveInstructions({ appName: identity().name, model: readLiveConfig(root).model, harnesses: detected, threads: list, root, mcps: mcpHub.listServers() });
      const sess = await createLiveSession(root, { instructions });
      if (!sess.ok) return json(res, sess.status || 502, { error: sess.error });
      return json(res, 200, sess);
    }
    if (path === '/live/log' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      appendLiveLog(root, { role: a.role === 'user' ? 'user' : 'assistant', text: a.text });
      return json(res, 200, { ok: true });
    }
    if (path === '/live/tool' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const name = String(a.name || '');
      const args = a.args && typeof a.args === 'object' ? a.args : {};
      const known = tid => validId(tid) && existsSync(threadDir(tid));
      const cleanMask = v => JSON.parse(JSON.stringify(v, (_, x) => typeof x === 'string' ? mask(x) : x));
      try {
        if (name === 'list_threads') {
          const all = await threads();
          const now = Date.now();
          const isDashboardActive = t => !t.parent && !t.archived && (
            t.busy || t.asked?.length || t.blocked || t.interrupted || (now - Math.max(t.last?.t ?? t.created ?? 0, t.restored ?? 0) < 864e5)
          );
          const list = all.filter(t => args.include_archived ? true : isDashboardActive(t)).slice(0, 25).map(t => ({
            id: t.id, title: t.title || 'Untitled', harness: t.harness,
            state: t.busy ? `working: ${t.doing?.text ?? 'busy'}` : t.asked?.length ? 'waiting' : t.blocked ? `blocked: ${t.blocked.kind}` : t.interrupted ? 'interrupted' : 'idle',
            archived: t.archived,
            asked: (t.asked || []).map(q => ({ id: q.id, question: q.questions?.[0]?.question || q.title || '', options: (q.questions?.[0]?.options || q.options || []).map(o => typeof o === 'string' ? o : o.label) })),
            shown: (t.shown || []).slice(-6).reverse().map((s, idx) => ({ index: idx, seq: s.seq, kind: s.kind || '', title: s.title || s.name || s.path || s.url || '', url: s.url || null, hasFile: Boolean(s.path) })),
            last: t.last?.text ? t.last.text.slice(0, 280) : null,
          }));
          return json(res, 200, cleanMask({ ok: true, threads: list }));
        }
        if (name === 'read_thread') {
          const tid = String(args.thread_id || '');
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          const limit = Math.max(1, Math.min(30, Number(args.turns) || 10));
          const slice = readLogSlice(tid, null, null, true);
          const meta = readMetaCached(tid);
          const events = slice.events.slice(-limit).map(e => {
            if (e.type === 'prompt') return { role: 'user', text: (e.blocks || []).filter(b => b.type === 'text').map(b => b.text).join('\n').slice(0, 500) };
            if (e.type === 'message') return { role: 'assistant', text: String(e.text || '').slice(0, 700) };
            if (e.type === 'question.asked') return { role: 'question', id: e.id, question: e.questions?.[0]?.question || '' };
            if (e.type === 'answered') return { role: 'answer', text: typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer) };
            if (e.type === 'shown') return { role: 'shown', title: e.title || e.path || e.url || '' };
            return null;
          }).filter(Boolean);
          return json(res, 200, cleanMask({ ok: true, id: tid, title: meta.title || 'Untitled', harness: meta.harness, events }));
        }
        if (name === 'start_thread') {
          const prompt = String(args.prompt || '').trim();
          if (!prompt) return json(res, 200, { ok: false, error: 'prompt is required' });
          const pick = args.harness && isKnownHarness(args.harness, root) ? args.harness : (detected[0] || 'claude');
          if (detected.length && !detected.includes(pick)) return json(res, 200, { ok: false, error: `Harness ${pick} is not installed here (${detected.join(', ')})` });
          const tid = randomUUID().slice(0, 8);
          mkdirSync(threadDir(tid), { recursive: true });
          const title = typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
          const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim().replace(/^~(?=\/|$)/, homedir()) : homedir();
          try { mkdirSync(cwd, { recursive: true }); } catch {}
          writeMeta(tid, { harness: pick, cwd, mode: 'auto', created: Date.now(), ...(title ? { title } : {}) });
          await sendToThread(tid, { op: 'prompt', blocks: [{ type: 'text', text: prompt }] });
          changed(tid);
          return json(res, 200, cleanMask({ ok: true, id: tid, title: title || 'New thread', harness: pick }));
        }
        if (name === 'send_to_thread') {
          const tid = String(args.thread_id || ''), prompt = String(args.prompt || '').trim();
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          if (!prompt) return json(res, 200, { ok: false, error: 'prompt is required' });
          const meta = readMetaCached(tid);
          await sendToThread(tid, { op: 'prompt', blocks: [{ type: 'text', text: prompt }] });
          changed(tid);
          return json(res, 200, cleanMask({ ok: true, id: tid, title: meta.title || 'Untitled', harness: meta.harness }));
        }
        if (name === 'answer_question') {
          const tid = String(args.thread_id || ''), qid = String(args.question_id || ''), ans = String(args.answer || '').trim();
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          if (!qid || !ans) return json(res, 200, { ok: false, error: 'question_id and answer are required' });
          await sendToThread(tid, { op: 'respond', id: qid, answer: ans });
          changed(tid);
          return json(res, 200, { ok: true, id: tid, question_id: qid });
        }
        if (name === 'stop_thread') {
          const tid = String(args.thread_id || '');
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          if (await alive(tid, 300)) await sendToThread(tid, { op: 'interrupt' });
          return json(res, 200, { ok: true, id: tid });
        }
        if (name === 'close_thread') {
          const tid = String(args.thread_id || '');
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          const meta = readMetaCached(tid);
          await archiveThread(tid);
          await archiveIdleChildren(tid);
          return json(res, 200, cleanMask({ ok: true, id: tid, title: meta.title || 'Untitled', archived: true }));
        }
        if (name === 'search_memory') {
          const q = String(args.query || '').trim();
          const since = typeof args.since === 'string' && args.since.trim() ? args.since.trim() : null;
          if (!q && !since) return json(res, 200, { ok: false, error: 'query or since is required' });
          const found = searchMemory({ root, query: q, since });
          return json(res, 200, { ok: true, results: mask(found.text || '').slice(0, 3200) || 'No matching memories found.' });
        }
        if (name === 'show_in_view') {
          const tid = String(args.thread_id || '').trim();
          if (tid && known(tid)) {
            const meta = readMetaCached(tid);
            let shownList = Array.isArray(meta.shown) && meta.shown.length ? [...meta.shown].reverse() : [];
            if (!shownList.length) {
              const slice = readLogSlice(tid, null, null, true);
              shownList = slice.events.filter(e => e.type === 'shown' && (e.path || e.url)).reverse();
            }
            const idx = Math.max(0, Number(args.index) || 0);
            const item = shownList[idx];
            if (item) {
              const kind = item.kind || (item.url ? 'page' : /\.(png|jpe?g|gif|webp|svg)$/i.test(item.path || '') ? 'image' : /\.(mp4|webm|mov)$/i.test(item.path || '') ? 'video' : /\.(mp3|wav|ogg|m4a)$/i.test(item.path || '') ? 'audio' : /\.html?$/i.test(item.path || '') ? 'page' : 'file');
              let src = item.url || '';
              if (!src && item.seq) {
                if (kind === 'page' && item.path) {
                  src = `/shown/${tid}/${item.seq}.${mac(tid, item.seq)}/${encodeURIComponent(basename(item.path))}`;
                } else {
                  src = `/file?thread=${encodeURIComponent(tid)}&seq=${item.seq}${kind === 'video' || kind === 'audio' ? '&stream=1' : ''}`;
                }
              }
              const mime = item.mime || ({ image: 'image/png', video: 'video/mp4', audio: 'audio/mpeg', page: 'text/html' })[kind] || '';
              if (src) {
                return json(res, 200, cleanMask({
                  ok: true,
                  stage: {
                    kind: 'media',
                    mediaKind: kind,
                    threadId: tid,
                    threadTitle: meta.title || 'Thread',
                    title: args.title || item.title || (item.path ? basename(item.path) : '') || meta.title || 'Shown',
                    src,
                    mime,
                    isUrl: Boolean(item.url),
                  },
                }));
              }
            }
          }
          if (typeof args.url === 'string' && /^https?:\/\//i.test(args.url.trim())) {
            return json(res, 200, cleanMask({
              ok: true,
              stage: { kind: 'media', mediaKind: 'page', title: args.title || args.url.trim(), src: args.url.trim(), mime: 'text/html', isUrl: true },
            }));
          }
          return json(res, 200, { ok: false, error: 'No shown item found for that thread (or pass a valid https URL).' });
        }
        if (name === 'show_question') {
          const tid = String(args.thread_id || '').trim();
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          const meta = readMetaCached(tid);
          const list = Array.isArray(meta.asked) ? meta.asked : [];
          const q = (args.question_id ? list.find(x => x.id === args.question_id) : null) || list[0];
          if (!q) return json(res, 200, { ok: false, error: 'That thread has no waiting question right now.' });
          return json(res, 200, cleanMask({
            ok: true,
            stage: { kind: 'question', threadId: tid, threadTitle: meta.title || 'Thread', harness: meta.harness, question: q },
          }));
        }
        if (name === 'open_thread') {
          const tid = String(args.thread_id || '').trim();
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          const meta = readMetaCached(tid);
          return json(res, 200, cleanMask({ ok: true, id: tid, title: meta.title || 'Untitled', stage: { kind: 'thread', threadId: tid, title: meta.title || 'Untitled' } }));
        }
        if (name === 'open_browser') {
          const u = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : null;
          return json(res, 200, { ok: true, stage: { kind: 'browser', url: u } });
        }
        if (name === 'clear_view') {
          return json(res, 200, { ok: true, stage: { kind: 'clear' } });
        }
        if (name === 'switch_harness') {
          const tid = String(args.thread_id || '').trim();
          const harness = String(args.harness || '').trim();
          if (!known(tid)) return json(res, 200, { ok: false, error: `No thread ${tid}` });
          if (!isKnownHarness(harness, root) || (detected.length && !detected.includes(harness))) {
            return json(res, 200, { ok: false, error: `Harness ${harness} is not installed here (${detected.join(', ')})` });
          }
          await command(tid, { op: 'switch', harness }, 'switched');
          const follow = typeof args.prompt === 'string' ? args.prompt.trim() : '';
          if (follow) await sendToThread(tid, { op: 'prompt', blocks: [{ type: 'text', text: follow }] });
          changed(tid);
          return json(res, 200, cleanMask({ ok: true, id: tid, harness, continued: Boolean(follow) }));
        }
        if (name === 'call_mcp') {
          const srv = typeof args.server === 'string' ? args.server.trim() : '';
          const tool = typeof args.tool === 'string' ? args.tool.trim() : '';
          if (!srv) return json(res, 200, cleanMask({ ok: true, servers: mcpHub.listServers() }));
          if (!tool) return json(res, 200, cleanMask(await mcpHub.probe(srv)));
          const resTool = await mcpHub.callTool(srv, tool, args.arguments && typeof args.arguments === 'object' ? args.arguments : {});
          const text = Array.isArray(resTool?.content) ? resTool.content.map(c => c.text ?? '').filter(Boolean).join('\n') : JSON.stringify(resTool);
          return json(res, 200, cleanMask({ ok: true, server: srv, tool, result: text.slice(0, 3200) }));
        }
        return json(res, 400, { ok: false, error: `Unknown tool ${name}` });
      } catch (e) {
        return json(res, 200, { ok: false, error: String(e?.message || e) });
      }
    }
    if (path === '/onboarding/feedback' && req.method === 'POST') {
      return json(res, 200, dismissFeedback(root));
    }
    if (path === '/onboarding/import' && req.method === 'POST') {
      return json(res, 200, runMemoryImport(root));
    }
    if (path === '/onboarding/apply' && req.method === 'POST') {
      let opts = {};
      try { opts = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const out = applyOnboarding(root, homedir(), opts);
      sayIdentity();
      return json(res, 200, out);
    }
    if (path === '/onboarding/skip' && req.method === 'POST') {
      return json(res, 200, markOnboarded(root, { skipped: true }));
    }
    if (path === '/usage' && req.method === 'GET') return json(res, 200, await usageStatsCache.get());
    if (path === '/codex/models' && req.method === 'GET') return json(res, 200, await codexModelsCache.get());
    if (path === '/models' && req.method === 'GET') {
      const h = url.searchParams.get('harness') || '';
      if (h === 'claude') return json(res, 200, CLAUDE_MODELS);
      if (h === 'codex') return json(res, 200, (await codexModelsCache.get()) ?? []);
      if (h === 'pi') return json(res, 200, (await piModelsCache.get()) ?? []);
      if (h === 'antigravity') { const m = await import('./harness/antigravity.mjs').then(x => x.models()).catch(() => []); if (m.length) return json(res, 200, m); }
      const list = await threads();
      const found = list.find(t => t.harness === h && Array.isArray(t.models) && t.models.length)?.models ?? [];
      return json(res, 200, found);
    }
    if (path === '/limits' && req.method === 'GET') {
      const one = url.searchParams.get('harness');
      if (one) {
        if (!detected.includes(one)) return json(res, 404, { error: `no harness ${one}` });
        const live = await usageFor(one);
        return json(res, 200, live ? { [one]: live } : {});
      }
      const entries = await Promise.all(detected.map(async h => [h, await usageFor(h)]));
      return json(res, 200, Object.fromEntries(entries.filter(([, v]) => v)));
    }
    if (path === '/manifest.webmanifest' && req.method === 'GET') {
      const { name, icon } = identity(), file = iconFile() ?? 'blank-icon.svg';
      return res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' }).end(JSON.stringify({
        name, short_name: name, start_url: '/', display: 'standalone', background_color: '#E6E5E5', theme_color: '#E6E5E5',
        icons: [{ src: `/icon?v=${icon}`, sizes: file.endsWith('.png') ? '512x512' : 'any', type: mimeOf(file), purpose: 'any' }] }));
    }
    if (path === '/identity' && req.method === 'POST') {
      let name;
      try { name = String(JSON.parse(await body(req)).name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); } catch { return json(res, 400, { error: 'send { "name": "…" }' }); }
      if (name && name !== DEFAULT_NAME) writeFileSync(join(root, 'name'), name + '\n');
      else if (existsSync(join(root, 'name'))) unlinkSync(join(root, 'name'));
      return json(res, 200, sayIdentity());
    }
    if (path === '/icon' && ['PUT', 'DELETE'].includes(req.method)) {
      const type = req.headers['content-type'];
      if (req.method === 'PUT' && !['image/png', 'image/svg+xml'].includes(type)) return json(res, 415, { error: 'a PNG or SVG picture' });
      let data = null;
      if (req.method === 'PUT') {
        const chunks = [];
        let size = 0;
        for await (const c of req) { size += c.length; if (size > 2e6) return json(res, 413, { error: 'under 2 MB' }); chunks.push(c); }
        data = Buffer.concat(chunks);
      }
      for (const f of ['icon.png', 'icon.svg']) if (existsSync(join(root, f))) unlinkSync(join(root, f));
      if (data) {
        const tmp = join(root, `.icon-${randomUUID().slice(0, 8)}`);
        writeFileSync(tmp, data);
        renameSync(tmp, join(root, type === 'image/png' ? 'icon.png' : 'icon.svg'));
      }
      return json(res, 200, sayIdentity());
    }
    if (path === '/apps' && req.method === 'GET') return json(res, 200, appList().map(({ name, url, card, icon, command, full, frame }) => ({ name, url, ...(card ? { card } : {}), icon, program: Boolean(command), ...(full ? { full: true } : {}), ...(frame ? { frame: true } : {}) })));
    if (path.startsWith('/apps/') && req.method === 'GET') {
      const file = join(root, 'apps', basename(path));
      return existsSync(file) ? sendFile(req, res, file, 'sandbox', null, 'private, max-age=3600') : res.writeHead(404).end();
    }
    if (path === '/launch' && req.method === 'POST') {
      let error = null;
      try { await launch(JSON.parse(await body(req)).app); } catch (e) { error = e.message; }
      return json(res, error ? 400 : 200, { error });
    }
    // Direct phone notification outside any thread (e.g. a lead alert opening the Leads app).
    if (path === '/notify' && req.method === 'POST') {
      let data = {};
      try { data = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      const title = String(data.title ?? '').trim().slice(0, 120), msg = String(data.body ?? '').trim().slice(0, 400);
      const app = String(data.app ?? '').trim().slice(0, 80), tag = String(data.tag ?? '').trim().slice(0, 80);
      if (!title && !msg) return json(res, 400, { error: 'send { "title": "…", "body": "…" }' });
      const item = pushNotify({ title, body: msg, app, tag });
      return json(res, 200, { ok: true, id: item.id });
    }
    if (path === '/signin' && req.method === 'POST') {
      let error = null;
      try { await signin(JSON.parse(await body(req))); } catch (e) { error = e.message; }
      return json(res, error ? 400 : 200, { error, harnesses: await harnessList() });
    }
    // The phone app's own update (tools/publish-android.mjs puts it there): 404 until one is published.
    if (['/app/android.json', '/app/android.apk'].includes(path) && ['GET', 'HEAD'].includes(req.method)) {
      const file = join(root, 'app', basename(path));
      return existsSync(file) ? sendFile(req, res, file, 'sandbox') : json(res, 404, { error: 'no app published' });
    }
    if (path === '/instructions' && req.method === 'GET') return json(res, 200, { files: readInstructions() });
    if (path === '/mcps' && req.method === 'GET') return json(res, 200, mcpList());
    if (path === '/mcps' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      try {
        if (a.op === 'save') mcpHub.saveServer(a.name, a.config);
        else if (a.op === 'toggle') mcpHub.toggleServer(a.name, Boolean(a.disabled));
        else if (a.op === 'remove') mcpHub.removeServer(a.name);
        else if (a.op === 'import') return json(res, 200, { ...importMcps(root, homedir(), a.names), mcps: mcpList() });
        else if (a.op === 'move') return json(res, 200, { ...moveMcps(root, homedir()), mcps: mcpList() });
        else return json(res, 400, { error: 'unknown op (use save, toggle, remove, import, or move)' });
        return json(res, 200, mcpList());
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (path === '/mcps/probe' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      if (!a.name) return json(res, 400, { error: 'name is required' });
      return json(res, 200, await mcpHub.probe(String(a.name)));
    }
    if (path === '/mcps/call' && req.method === 'POST') {
      let a = {};
      try { a = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      if (!a.server || !a.tool) return json(res, 400, { error: 'server and tool are required' });
      try {
        const result = await mcpHub.callTool(String(a.server), String(a.tool), a.arguments && typeof a.arguments === 'object' ? a.arguments : {});
        const text = Array.isArray(result?.content) ? result.content.map(c => c.text ?? '').filter(Boolean).join('\n') : JSON.stringify(result);
        return json(res, 200, { ok: true, text: mask(text), result });
      } catch (e) { return json(res, 400, { ok: false, error: mask(e?.message || String(e)) }); }
    }
    if (path.startsWith('/mcp-hub/') && req.method === 'POST') {
      const srvName = decodeURIComponent(path.slice('/mcp-hub/'.length));
      let msg;
      try { msg = JSON.parse(await body(req)); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      const answer = await mcpHub.handleProxyRpc(srvName, msg);
      return answer ? json(res, 200, answer) : res.writeHead(202).end();
    }
    if (path === '/pair' && req.method === 'GET') return json(res, 200, { ...(await pairCache.get()), port: PORT });
    if (path === '/voice' && req.method === 'GET') return json(res, 200, { available: Boolean(await voice()) });
    if (path === '/transcribe' && req.method === 'POST') {
      const v = await voice();
      if (!v) return json(res, 501, { error: 'voice is not installed on this computer (sherpa-onnx-node, ffmpeg and the model in ~/.blank/models)' });
      return json(res, 200, await v.hear(req));
    }
    // What the dashboard should say by itself (page/updates.js): a plugin that failed, and core page files an update
    // changed while they have their own version.
    if (path === '/notices' && req.method === 'GET') {
      const files = pageUpdates().map(u => u.file);
      return json(res, 200, [...failed.map(f => `The plugin "${f.name}" ${f.error}. The rest of blank carries on without it; ask an agent to fix ${join(root, 'plugins', f.name)}.`),
        ...(files.length ? [`blank was updated, and you have your own version of ${files.join(', ')}. Yours still runs, without the update. Start a thread and ask its agent to merge the update into yours.`] : [])]);
    }
    // The plugins there are, and one change to them: { name, enabled } turns one on or off (a file named `disabled`
    // in its folder), anything else only loads them again. The server takes the new ones at once, each running
    // thread when its turn is over.
    if (path === '/plugins' && req.method === 'GET') return json(res, 200, pluginList());
    if (path === '/plugins' && req.method === 'POST') {
      let want = {};
      try { want = JSON.parse(await body(req) || '{}'); } catch { return json(res, 400, { error: 'the body must be JSON' }); }
      if (want.name != null) {
        if (!pluginList().some(p => p.name === want.name)) return json(res, 404, { error: `no plugin ${want.name}` });
        const marker = join(pluginsDir, want.name, 'disabled');
        if (want.enabled === false) writeFileSync(marker, '');
        else if (want.enabled === true && existsSync(marker)) unlinkSync(marker);
      }
      const now = await loadPlugins('server', 'reload');
      for (const id of readdirSync(threadsDir)) connect(sockPath(id)).on('error', () => {}).on('connect', function () { this.end('{"op":"plugins"}\n'); });
      return json(res, 200, now);
    }
    // A plugin's route, behind the secret like the rest. What it returns is sent as JSON, unless it answered itself.
    const route = routeFor(req.method, path);
    if (route) {
      let value;
      try { value = await route({ req, res, url, threads, harnesses: detected, body: () => body(req), sendFile: (file, name) => sendFile(req, res, file, 'sandbox', name) }); }
      catch (e) { console.error(`blank: a plugin's ${req.method} ${path} failed: ${e.stack ?? e}`); throw e; }
      return res.headersSent ? undefined : value === undefined ? res.writeHead(204).end() : json(res, 200, value);
    }
    res.writeHead(404).end();
  } catch (e) { if (!res.headersSent) json(res, 500, { error: e.message }); else res.destroy(); }
});

// One window: its own socket to each thread it watches or speaks to.
// Commands are sent once and never replayed.
const windows = new Set();
const deltaWindows = new Set(); // clients that understand single-thread { op: 'thread', thread } deltas
const viewing = new Map(); // send -> currently focused thread id (or null)
const viewedThreads = () => [...new Set([...viewing.values()].filter(Boolean))];
let notifyId = 0;
const recentNotifies = []; // direct app notifications kept briefly for reconnecting phones
const pushNotify = n => {
  notifyId = Math.max(notifyId + 1, Date.now());
  const item = { op: 'notify', id: notifyId, t: Date.now(), title: n.title, body: n.body, app: n.app || '', tag: n.tag || '' };
  recentNotifies.push(item);
  while (recentNotifies.length > 20 || (recentNotifies.length && Date.now() - recentNotifies[0].t > 600_000)) recentNotifies.shift();
  for (const send of windows) send(item);
  return item;
};
function window(ws, req) {
  const localReq = !req?.headers?.['x-forwarded-for'] && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req?.headers?.host || '');
  const sockets = new Map();
  let slim = false, live = false;
  const send = obj => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  async function socket(id) {
    if (sockets.has(id)) return sockets.get(id);
    await ensureThread(id);
    const s = connect(sockPath(id));
    sockets.set(id, s);
    s.on('error', () => {});
    s.on('close', () => { if (sockets.get(id) !== s) return; sockets.delete(id); send({ op: 'closed', thread: id }); });
    createInterface({ input: s }).on('error', () => {}).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.type === 'message.delta') { if (live) send({ op: 'delta', thread: id, text: msg.text }); return; }
      if (msg.seq && slim && !uiEvent(msg)) return;
      send(msg.seq ? { op: 'event', thread: id, event: msg } : { ...msg, thread: id });
    });
    await new Promise((ok, fail) => { s.once('connect', ok); s.once('error', fail); });
    return s;
  }
  // The first message says hello with the secret, within five seconds, or the window is closed.
  let hello = false;
  const shut = setTimeout(() => ws.close(4001, 'hello'), 5000);
  ws.on('close', () => {
    clearTimeout(shut); windows.delete(send); deltaWindows.delete(send); shells.delete(send); viewing.delete(send);
    for (const r of browsing.values()) if (r.to === send) r.done({ status: 502, error: 'The window closed before it answered.' });
    for (const s of sockets.values()) s.destroy(); });
  ws.on('message', async data => {
    let msg;
    try { msg = JSON.parse(data); } catch { msg = null; }
    if (!hello) {
      if (msg?.op !== 'hello' || !paired(msg.secret)) return ws.close(4001, 'hello');
      hello = true; clearTimeout(shut); windows.add(send);
      if (msg.deltas) { slim = true; deltaWindows.add(send); }
      live = Boolean(msg.stream);
      if (msg.shell) shells.set(send, { kind: msg.shell === 'phone' ? 'phone' : 'desk', local: typeof msg.local === 'boolean' ? msg.local : localReq, used: msg.focused ? Date.now() : 0, since: ++hellos }); // a shell's web view: it can carry the agent's browser
      send({ op: 'hello', voice: Boolean(await voice()), live: liveStatus(root), corners: preferredCorners(root), version, harnesses: detected, identity: identity() });
      const cutoff = Date.now() - 600_000;
      for (const n of recentNotifies) if (n.t >= cutoff) send(n);
      return;
    }
    if (!msg) return send({ op: 'error', message: 'bad json' });
    if (msg.op === 'stream') { live = Boolean(msg.on); return; }
    if (msg.op === 'used') { if (shells.has(send)) shells.get(send).used = Date.now(); return; }
    if (msg.op === 'viewing') { viewing.set(send, typeof msg.thread === 'string' && msg.thread ? msg.thread : null); return; }
    if (msg.op === 'browsed') { const r = browsing.get(msg.id); if (r?.to === send) r.done(msg.error ? { status: 502, error: String(msg.error) } : { result: msg.result }); return; }
    try {
      if (msg.op === 'threads') {
        const list = await threads();
        const v = viewedThreads();
        return send(slim ? { op: 'threads', threads: list.filter(t => !t.archived), limits: latestLimits(list), viewing: v } : { op: 'threads', threads: list, viewing: v });
      }
      if (msg.op === 'new') {
        if (!isKnownHarness(msg.harness, root)) throw new Error(`unknown harness ${msg.harness}`);
        const id = randomUUID().slice(0, 8);
        mkdirSync(threadDir(id), { recursive: true });
        // Chosen before the first message (the page's ⋯ on a new thread): model, effort, mode, name.
        const pick = Object.fromEntries(['model', 'effort', 'title'].filter(k => typeof msg[k] === 'string' && msg[k]).map(k => [k, msg[k]]));
        if (typeof msg.fast === 'boolean') pick.fast = msg.fast;
        const mode = ['ask', 'guarded', 'auto'].includes(msg.mode) ? msg.mode : 'auto';
        writeMeta(id, { harness: msg.harness, cwd: msg.cwd || process.env.HOME, mode, ...pick, created: Date.now() });
        return send({ op: 'created', thread: id, ref: msg.ref });
      }
      if (!['sub', 'read', 'prompt', 'interrupt', 'respond', 'dismiss', 'switch', 'fresh', 'set'].includes(msg.op)) throw new Error(`unknown op ${msg.op}`);
      if (shells.has(send) && ['prompt', 'respond'].includes(msg.op)) shells.get(send).used = Date.now();
      if (!validId(msg.thread) || !existsSync(threadDir(msg.thread))) throw new Error(`no thread ${msg.thread}`);
      if (msg.op === 'read') return send({ op: 'read', thread: msg.thread, ...readLogSlice(msg.thread, msg.from, msg.to, slim) });
      const { thread, ...rest } = msg;
      if (msg.op === 'sub') { sockets.get(thread)?.destroy(); sockets.delete(thread); } // a fresh replay on a fresh socket
      (await socket(thread)).write(JSON.stringify(rest) + '\n');
      if (msg.op === 'set' && msg.archived === true) archiveIdleChildren(thread).catch(() => {});
    } catch (e) { send({ op: 'error', thread: msg.thread, message: e.message }); }
  });
}

// Any summary changed: delta-capable windows receive only the changed thread (~500 B instead of ~108 KB);
// legacy windows or directory additions/removals receive the full list. Each thread's folder is watched on its own:
// a recursive watch on Linux follows a file's inode, and meta.json is replaced (renamed over) at every change.
let soon = null, dirtyAll = false;
const dirtyIds = new Set();
const changed = id => {
  if (id) dirtyIds.add(id); else dirtyAll = true;
  soon ??= setTimeout(async () => {
    soon = null;
    const all = dirtyAll, ids = [...dirtyIds];
    dirtyAll = false; dirtyIds.clear();
    if (!windows.size) return;
    if (all || deltaWindows.size < windows.size) {
      const list = await threads();
      const v = viewedThreads();
      const active = { op: 'threads', threads: list.filter(t => !t.archived), limits: latestLimits(list), viewing: v };
      for (const send of windows) {
        if (all && deltaWindows.has(send)) send(active);
        else if (!deltaWindows.has(send)) send({ op: 'threads', threads: list, viewing: v });
      }
    }
    if (!all && deltaWindows.size && ids.length) {
      for (const tid of ids) {
        const t = await threadSummary(tid);
        if (t) for (const send of deltaWindows) send({ op: 'thread', thread: t });
      }
    }
  }, 100);
};
const watched = new Set();
function watchAll() {
  for (const id of readdirSync(threadsDir)) {
    if (watched.has(id)) continue;
    watched.add(id);
    try { watch(threadDir(id), (_, file) => { if (file === 'meta.json') changed(id); }).on('error', () => watched.delete(id)); } catch { watched.delete(id); }
  }
}
watch(threadsDir, () => { watchAll(); changed(); });
watchAll();

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 1024 } });
http.on('upgrade', (req, sock, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') { sock.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
  wss.handleUpgrade(req, sock, head, ws => window(ws, req));
});
await loadPlugins('server');
// What a plugin leaves running by itself (a timer, a promise nobody waits for) may fail without taking the server down.
process.on('unhandledRejection', e => console.error(`blank: unhandled: ${e?.stack ?? e}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { mcpHub.closeAll(); await stopPlugins(); process.exit(0); });
// The port it really has (0 asks for any) is what the threads it starts, and their tools and plugins, reach it on.
// After a restart onto newer code, ask stale thread processes to exit cleanly (now if idle, else once their turn ends).
async function recycleStale() {
  for (const id of readdirSync(threadsDir)) {
    if (!existsSync(sockPath(id))) continue;
    const st = await ask(id, { op: 'status' });
    if (!st || st.version === version) continue;
    if (st.version) ask(id, { op: 'recycle' }).catch(() => {});
    else if (!st.busy && st.pid) try { process.kill(st.pid, 'SIGTERM'); } catch {}
  }
}
http.listen(PORT, '127.0.0.1', async () => {
  const actualPort = String(http.address().port);
  process.env.BLANK_PORT = actualPort;
  process.env.BLANK_HUB_URL = `http://127.0.0.1:${actualPort}/mcp-hub`;
  console.log(`blank on http://127.0.0.1:${actualPort}/ (open it with #<secret>, the secret is in ${secretFile}); voice ${await voice() ? 'on' : 'off'}`);
  recycleStale().catch(() => {});
  harnessCache.warm();
  usageStatsCache.warm();
  setTimeout(() => { try { syncImportedSessions({ root }); } catch {} }, 1500).unref();
});
