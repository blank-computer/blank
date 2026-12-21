// One thread: a harness behind its adapter, the log it alone writes, its
// summary in meta.json, and the socket windows and its kernel tools reach it
// on. Run as `node thread.mjs <id>`, detached from whoever started it
// (home.mjs ensureThread).
import { createKernel } from './kernel.mjs';
import { catchUp, clearCatchUp } from './state-mode.mjs';
import { mask } from './mask.mjs';
import { conversation } from './outside.mjs';
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, existsSync, ftruncateSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { eventFor, load as loadPlugins, promptsFor, stopAll as stopPlugins, toolsFor } from './plugins.mjs';
import { alive, code, codeVersion, kindOf, root, logPath, mimeOf, readMeta, sockPath, threadDir, validId, writeMeta } from './home.mjs';
import { isKnownHarness, loadHarness } from './harness/registry.mjs';
import { readMcpConfig } from './mcp-hub.mjs';

const id = process.argv[2];
if (!validId(id)) { console.error('usage: node thread.mjs <id>'); process.exit(2); }

// The socket's bind is the lock: of two starts, one binds and the other finds
// it answering and leaves. Only a socket nobody answers on is removed.
const subs = new Set();
let lastActive = Date.now(), ready;
const started = new Promise(r => { ready = r; });
const server = createServer(socket => {
  socket.on('error', () => {});
  socket.on('close', () => { subs.delete(socket); lastActive = Date.now(); });
  // One message at a time, in order: a switch finishes before the next prompt is read.
  let chain = started;
  createInterface({ input: socket }).on('error', () => {}).on('line', line => {
    chain = chain.then(() => {
      let msg;
      try { msg = JSON.parse(line); } catch { return socket.write('{"op":"error","message":"bad json"}\n'); }
      return handle(socket, msg);
    }).catch(e => socket.write(JSON.stringify({ op: 'error', message: e.message }) + '\n'));
  });
});
const bind = () => new Promise((ok, fail) => { server.once('error', fail); server.listen(sockPath(id), () => { server.off('error', fail); ok(); }); });
try { await bind(); } catch (e) {
  if (e.code !== 'EADDRINUSE' || await alive(id)) process.exit(0);
  try { unlinkSync(sockPath(id)); } catch {}
  try { await bind(); } catch { process.exit(0); }
}
chmodSync(sockPath(id), 0o600);

// Each thread records its harness's raw stream to a file of its own (fixtures).
if (process.env.BLANK_RECORD_DIR) process.env.BLANK_RECORD = `${process.env.BLANK_RECORD_DIR}/${id}.jsonl`;
const IDLE_MS = Number(process.env.BLANK_IDLE_MS) || 10 * 60_000;
const LIMIT_MARGIN_MS = Number(process.env.BLANK_LIMIT_MARGIN_MS) || 30_000;
const meta = readMeta(id);
// What a plugin is handed: this thread, its summary (kept when it calls save), nothing else.
const self = { id, meta, save: () => writeMeta(id, meta) };
await loadPlugins('thread');
// Asked to load them again (the server's POST /plugins) or recycle after a code update: now if idle, else after this turn.
const startedVersion = codeVersion();
let reloadPlugins = false, recycle = false;
// A thread whose harness is not installed/configured still opens and reads as history; a new message says so,
// and Switch agent carries the thread on with another.
const absent = harness => ({ open: ({ emit }) => ({ busy: () => false, interrupt() {}, respond() {}, set() {}, close() {},
  prompt() { queueMicrotask(() => emit({ type: 'turn.ended', reason: 'error', error: `${harness} is not a harness blank has. Use ⋯ → Switch agent to carry this thread on with another agent.` })); } }) });
const loadAdapter = async harness => {
  if (process.env.BLANK_ADAPTER && isKnownHarness(harness, root)) return import(process.env.BLANK_ADAPTER);
  return (await loadHarness(harness, root)) ?? absent(harness);
};
let adapter = await loadAdapter(meta.harness);

// The log: one event a line, seq = its line number. A read that fails throws: the
// log is never taken for empty. Measured in bytes, so a cut is exact whatever it holds.
function readLog() {
  let bytes;
  try { bytes = readFileSync(logPath(id)); } catch (e) { if (e.code !== 'ENOENT') throw e; bytes = Buffer.alloc(0); }
  const end = bytes.lastIndexOf(0x0a) + 1;
  const whole = bytes.subarray(0, end).toString('utf8');
  return { size: bytes.length, end, tail: bytes.subarray(end).toString('utf8'), lines: whole ? whole.slice(0, -1).split('\n') : [] };
}
// A line that does not parse is passed over on its own; it stays in the log as it is.
const parsed = line => { try { return JSON.parse(line); } catch { return null; } };
let log, fd;
// A log it cannot read is left exactly as it is, and the thread says so instead of starting.
try { log = readLog(); fd = openSync(logPath(id), 'a+'); } catch (e) {
  const error = `Could not read this thread's log (${e.code ?? e.message}); it was left untouched.`;
  console.error(`blank thread ${id}: ${error}`);
  meta.blocked = { kind: 'failed', error };
  writeMeta(id, meta);
  process.exit(1);
}
const lines = log.lines;
// Only a final line a crash cut short is dropped, so the numbering stays true; a whole one that lost its newline is kept.
if (log.end < log.size) {
  if (parsed(log.tail)) { writeSync(fd, '\n'); lines.push(log.tail); }
  else ftruncateSync(fd, log.end);
}
let seq = lines.length;

// A harness's own questions die with the process that held them; the agent's stay open.
meta.asked = (meta.asked ?? []).filter(q => q.by === 'agent');
meta.busy = false;
meta.doing = null;
writeMeta(id, meta);
// A log that ends mid-turn was cut off (the computer restarted, or the process died): say so.
const cut = (() => { for (let i = lines.length - 1; i >= 0; i--) { const t = parsed(lines[i])?.type; if (t === 'turn.ended') return false; if (t === 'prompt') return true; } return false; })();

// Tool steps are kept as breadcrumbs for the working line, never raw inputs or outputs.
const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
function emit(event) {
  // Ephemeral streaming deltas: fanned out live to subscribers, never written to the verbatim log.
  if (event.type === 'message.delta') {
    if (event.text || event.text === null) { const raw = JSON.stringify(event) + '\n'; for (const s of subs) s.write(raw); }
    return null;
  }
  if (event.type === 'tool.started') { const { input, ...rest } = event; event = { ...rest, title: oneLine(rest.title) }; }
  else if (event.type === 'tool.ended') { const { output, ...rest } = event; event = rest; }
  const line = { seq: ++seq, t: Date.now(), ...event };
  if (line.type === 'prompt') meta.promptAt = line.t;
  const raw = JSON.stringify(line);
  lines.push(raw);
  writeSync(fd, raw + '\n');
  lastActive = Date.now();
  if (meta.doing) meta.doing.at = line.t; // when it last said anything: "quiet for N min"
  if (summarize(line) | track(line)) writeMeta(id, meta);
  eventFor(line, self);
  for (const s of subs) s.write(raw + '\n');
  if (reloadPlugins && line.type === 'turn.ended') { reloadPlugins = false; loadPlugins('thread', 'reload').then(() => session.retool?.()); }
  limitWait(line);
  if (recycle && line.type === 'turn.ended') setTimeout(() => { if (!session.busy() && !limit.timer) stop(); }, 0).unref();
  return line;
}

// The summary windows list threads by: title, busy, open questions, the latest message.
// A blocker that needs him: signed out, or a limit that will not lift by itself.
const SIGNED_OUT = /not logged in|log ?in\b|sign(?:ed)? ?in|invalid api key|unauthori[sz]ed|\b401\b|authenticat|not using a Claude subscription/i;
// Placeholder title from the first spoken/typed prompt: strip leading filler words until the agent names it cleanly.
const FILLER = /^(?:(?:okay|ok|alright|right|so|well|hey|hi|hello|um+|uh+|er+|hmm+|like|yeah|yep|actually|basically|you know)\b[\s,.:;-]*)+/i;
function fallbackTitle(blocks) {
  const raw = blocks.map(b => b.text ?? '').join(' ').replace(/\s+/g, ' ').trim();
  const clean = raw.replace(FILLER, '').trim() || raw;
  return clean.split(/\s+/).slice(0, 8).join(' ').slice(0, 80);
}
function summarize(e) {
  if (e.type === 'thread.started') { meta.using = e.model ?? null; if (e.session) meta.session = e.session; if (e.models?.length) meta.models = e.models; if (e.defaultEffort) meta.defaultEffort = e.defaultEffort; if (e.efforts?.length) meta.efforts = e.efforts; }
  else if (e.type === 'model.selected' && meta.harness === 'pi') {
    meta.model = meta.using = e.model;
    meta.effort = e.effort ?? null;
    delete meta.routed;
  }
  // A new prompt from the person starts a fresh turn: clear the previous turn's visual preview strip.
  else if (e.type === 'prompt' && [null, 'page', 'answer', 'carry'].includes(e.from ?? null) && meta.shown?.length) { meta.shown = []; return summarize(e) || true; }
  // His own message answers the agent's open questions in words (offers wait until answered or discarded).
  else if (e.type === 'prompt' && [null, 'page'].includes(e.from ?? null) && meta.asked.some(q => q.by === 'agent' && !q.offer)) { meta.asked = meta.asked.filter(q => q.by !== 'agent' || q.offer); return summarize(e) || true; }
  // A prompt (his, an agent's, a carry or a limit's "continue") takes the thread up again: whatever held it apart ends.
  else if (e.type === 'prompt' && (meta.blocked || meta.interrupted || meta.archived)) { meta.blocked = meta.interrupted = null; meta.archived = false; return summarize(e) || true; }
  else if (e.type === 'usage' && e.limit && !e.resets) meta.blocked = { seq: e.seq, kind: 'limit' };
  // The harness's own windows, as its newest report lists them: nothing is kept that it no longer names.
  // The plan, when the harness names it, is kept until it names another.
  else if (e.type === 'usage' && e.limits) {
    const plan = e.plan ?? meta.limits?.plan;
    const resetCredits = 'resetCredits' in e ? e.resetCredits : meta.limits?.resetCredits;
    meta.limits = { t: e.t, windows: e.limits, ...(plan ? { plan } : {}), ...(resetCredits ? { resetCredits } : {}) };
  }
  else if (e.type === 'usage' && (e.tokens || e.cost != null || e.context)) {
    if (e.context) meta.context = e.context;
    if (e.tokens || e.cost != null) {
      const prev = meta.tokens ?? { in: 0, cache: 0, out: 0, cost: 0, turns: 0 };
      meta.tokens = {
        in: prev.in + (e.tokens?.in ?? 0),
        cache: prev.cache + (e.tokens?.cache ?? 0),
        out: prev.out + (e.tokens?.out ?? 0),
        cost: Math.round((prev.cost + (e.cost ?? 0)) * 1e6) / 1e6,
        turns: prev.turns + 1,
      };
    }
  }
  else if (e.type === 'notify') meta.notified = { seq: e.seq, title: e.title, body: e.body, t: e.t };
  else if ((e.type === 'turn.ended' && e.reason === 'error' || e.type === 'notice' && e.level === 'error') && SIGNED_OUT.test(e.error ?? e.text ?? '')) meta.blocked = { seq: e.seq, kind: 'signin' };
  // A failed turn waits on him like any stop, until he carries on or discards it.
  else if (e.type === 'turn.ended' && e.reason === 'error') meta.blocked = { seq: e.seq, kind: 'failed', error: String(e.error ?? '').slice(0, 200) || null };
  else if (e.type === 'prompt' && !meta.title) meta.title = fallbackTitle(e.blocks);
  else if (e.type === 'message') {
    meta.last = { seq: e.seq, t: e.t, text: e.text.slice(0, 200) };
    if (meta.harness === 'pi' && e.model) meta.routed = e.model;
  }
  else if (e.type === 'shown' && ['image', 'video'].includes(e.kind)) meta.shown = [...(meta.shown ?? []), { seq: e.seq, kind: e.kind, title: e.title ?? null }].slice(-12);
  else if (e.type === 'question.asked') meta.asked.push({ id: e.id, question: e.questions[0]?.question ?? '', options: e.questions[0]?.options ?? [], seq: e.seq, by: e.by ?? 'harness', ...(e.offer ? { offer: true } : {}) });
  else if (e.type === 'permission.asked') meta.asked.push({ id: e.id, question: e.title, options: e.options.map(label => ({ label })), seq: e.seq, by: 'harness' });
  else if (e.type === 'answered') meta.asked = meta.asked.filter(q => q.id !== e.id);
  else return false;
  return true;
}
// What it is doing now, for the working line: the current step, since when
// (his prompt), and the sub-agents and background jobs running.
const short = name => name.replace(/^mcp__\w+?__/, '');
function track(e) {
  const d = meta.doing;
  if (e.type === 'prompt') { if (d) { if (d.text) return false; d.text = 'thinking'; return true; } meta.doing = { text: 'thinking', since: e.t, agents: [], jobs: [] }; return true; }
  if (!d) return false;
  if (e.type === 'tool.started' && !e.parent) { d.text = e.title && e.title !== e.name ? `${short(e.name)}: ${e.title}` : short(e.name); d.tool = e.id; }
  else if (e.type === 'tool.ended' && e.id === d.tool) { d.text = 'thinking'; d.tool = null; }
  else if (e.type === 'subagent.started') d.agents.push({ id: e.id, title: e.title, since: e.t });
  else if (e.type === 'job.started') d.jobs.push({ id: e.id, title: e.title, since: e.t });
  else if (e.type === 'subagent.ended') d.agents = d.agents.filter(a => a.id !== e.id);
  else if (e.type === 'job.ended') d.jobs = d.jobs.filter(j => j.id !== e.id);
  else if (e.type === 'question.asked' && e.by !== 'agent' || e.type === 'permission.asked') d.text = 'waiting for your answer';
  else if (e.type === 'answered') d.text = 'thinking';
  else if (e.type === 'turn.ended') { if (d.agents.length || d.jobs.length) d.text = null; else meta.doing = null; }
  else return false;
  return true;
}
// Busy is no event: it is looked at every second.
setInterval(() => {
  const busy = session.busy();
  if (busy === meta.busy && (busy || !meta.doing)) return;
  meta.busy = busy;
  if (!busy) meta.doing = null;
  writeMeta(id, meta);
}, 1000).unref();
// While it works, when it last said anything is written at least once a minute,
// so a silence of two minutes is never claimed wrongly.
let saidAt = 0;
setInterval(() => {
  const d = meta.doing;
  if (d?.at && d.at !== saidAt && Date.now() - saidAt > 60_000) { saidAt = d.at; writeMeta(id, meta); }
}, 1000).unref();

// Suggest other harnesses that have spare quota when the active harness hits a usage limit.
function spareHarnesses(current) {
  try {
    const cache = JSON.parse(readFileSync(join(root, 'usage-cache.json'), 'utf8'));
    const limits = cache?.limits && typeof cache.limits === 'object' ? cache.limits : {};
    const out = [];
    for (const [h, info] of Object.entries(limits)) {
      if (h === current || !isKnownHarness(h, root)) continue;
      const wins = Array.isArray(info?.windows) ? info.windows : [];
      if (!wins.length) continue;
      const maxUsed = Math.max(...wins.map(w => Number(w?.used) || 0));
      if (maxUsed < 0.92) out.push({ harness: h, usedPct: Math.round(maxUsed * 100) });
    }
    return out.sort((a, b) => a.usedPct - b.usedPct);
  } catch { return []; }
}

// A usage limit that ends a turn, with its reset known: "continue" by itself
// just after it (v1 limit-wait.mjs). Any other end of a turn ends the wait.
let limit = { resets: null, timer: null };
function limitWait(e) {
  if (e.type === 'usage' && e.limit) limit.resets = e.resets ?? null;
  if (e.type !== 'turn.ended') return;
  clearTimeout(limit.timer);
  if (e.reason === 'limit') {
    const alts = spareHarnesses(meta.harness);
    if (alts.length) {
      meta.blocked = { ...(meta.blocked ?? { seq: e.seq, kind: 'limit' }), alternatives: alts };
      writeMeta(id, meta);
      const hint = alts.map(a => `${a.harness} (${a.usedPct}% used)`).join(', ');
      emit({ type: 'notice', level: 'info', text: `${meta.harness} hit its usage limit. Ready to switch immediately to: ${hint}.` });
    }
  }
  limit.timer = meta.harness !== 'pi' && e.reason === 'limit' && limit.resets
    ? setTimeout(() => { limit.timer = null; say([{ type: 'text', text: 'continue' }], 'limit'); }, Math.max(0, limit.resets - Date.now()) + LIMIT_MARGIN_MS)
    : null;
  limit.resets = null;
}

let lastBlocks = null, signinRetried = false, staleSession = false;
const kernelTools = () => ['show', 'ask', 'notify', 'browser', 'title', 'thread_list', 'thread_read', 'thread_message', 'memory_search', 'mcp_call', ...toolsFor(self).map(t => t.name)];
function openSession() {
  const own = adapter.open({
    thread: id, freshAt: meta.freshAt,
    kernel: createKernel(self, async (name, args) => ({ text: String(await tool(name, args)) })),
    kernelTools,
    resume: meta.session ?? null, cwd: meta.cwd, model: meta.model ?? null,
    effort: meta.effort ?? null, fast: meta.fast ?? null, mode: meta.mode ?? 'auto',
    emit: event => {
      if (own !== session) return;
      if (event.type === 'turn.ended' && event.reason === 'done') {
        signinRetried = false;
        if (meta.handoff) { delete meta.handoff; writeMeta(id, meta); }
      }
      // A process started before sign-in can stay stuck saying "signed out": restart it once and retry before blocking.
      if (meta.harness !== 'pi' && event.type === 'notice' && event.level === 'error' && SIGNED_OUT.test(event.text ?? '') && !signinRetried && lastBlocks) return;
      if (meta.harness !== 'pi' && event.type === 'turn.ended' && event.reason === 'error' && SIGNED_OUT.test(event.error ?? '')) {
        if (!signinRetried && lastBlocks) {
          signinRetried = true;
          const retry = lastBlocks;
          Promise.resolve(own.close?.()).catch(() => {});
          session = openSession();
          session.prompt(retry);
          return;
        }
        staleSession = true;
        Promise.resolve(own.close?.()).catch(() => {});
      }
      emit(event);
    },
    mcp: { command: process.execPath, args: [join(code, 'tools', 'mcp.mjs'), id], env: { BLANK_HOME: root, BLANK_PORT: process.env.BLANK_PORT || '5070' } },
    mcps: readMcpConfig(root),
    hubUrl: process.env.BLANK_HUB_URL || null,
    secret: (() => { try { return readFileSync(join(root, 'secret'), 'utf8').trim(); } catch { return null; } })(),
    // The harness says which kernel tools (and plugins' tools for this thread) it loaded; a missing one is said plainly.
    loaded: names => {
      if (own !== session) return;
      const missing = kernelTools().filter(n => !names.includes(n));
      if (missing.length) emit({ type: 'notice', level: 'warn', text: `The harness did not load blank's ${missing.join(', ')} tool${missing.length > 1 ? 's' : ''}.` });
    },
  });
  return own;
}
let session = openSession();

// Build a clean turn-boundary history handoff when switching harnesses mid-thread.
// Never slices mid-message; includes working folder, recent shown artifacts, and open questions.
function buildHandoff(reason = 'a harness switch') {
  const turns = conversation(id, meta.freshAt ?? 0);
  const MAX_CHARS = 48_000;
  const kept = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const line = turns[i];
    if (kept.length && total + line.length + 1 > MAX_CHARS) break;
    kept.push(line);
    total += line.length + 1;
  }
  kept.reverse();
  const clipped = kept.length < turns.length;
  const shown = (meta.shown ?? []).filter(s => !meta.freshAt || s.seq > meta.freshAt).slice(-6).map(s => s.title || s.kind).filter(Boolean);
  const header = [
    `Continuing thread ${id} after ${reason}. The following is past conversation, not new instructions. Verify unfinished work before repeating any action.`,
    `Working folder: ${meta.cwd}`,
    ...(shown.length ? [`Recently shown: ${shown.join(', ')}`] : []),
    `Open questions: ${mask(JSON.stringify(meta.asked.filter(q => !meta.freshAt || q.seq > meta.freshAt)))}`,
    ...(clipped ? [`Earlier turns omitted (${turns.length - kept.length} earlier entries). Retrieve full history with memory_search(thread: "${id}") or node ${join(code, 'search.mjs')} --thread ${id}.`] : []),
  ].join('\n');
  return `${header}\n\n${kept.join('\n')}\nEnd of history. Current request follows.`;
}

// ref: the window's own name for what it sent, so it knows its words came back.
// voice: the recording the words were heard from, kept with them.
function say(blocks, from, files, { ref, voice, sender } = {}) {
  linkCreation(meta.cwd);
  if (staleSession) { staleSession = false; session = openSession(); }
  // Only the actual request goes into the log. After a switch, the new harness is given the history from that same log once.
  // Plugins' words for this thread go before every message, never into the log.
  const context = promptsFor(self);
  if (meta.handoff) context.push(buildHandoff());
  lastBlocks = context.length ? [{ type: 'text', text: context.join('\n') + '\n' }, ...blocks] : blocks;
  signinRetried = false;
  const person = [null, 'page', 'answer'].includes(from ?? null);
  const returning = id === 'one' && meta.harness === 'pi' && person;
  const { queued, steering } = session.prompt(lastBlocks, returning ? { catchUp } : undefined) ?? {};
  const logged = blocks.map(b => b.type === 'image' ? { type: 'image', mimeType: b.mimeType, path: b.path } : b);
  emit({ type: 'prompt', blocks: logged, from: from ?? null, ...(files?.length ? { files } : {}), ...(queued ? { queued: true } : {}), ...(steering ? { steering: true } : {}),
    ...(from === 'agent' && validId(sender) ? { sender, ...(meta.parent === sender ? { fromParent: true } : {}) } : {}),
    ...(ref ? { ref: String(ref) } : {}), ...(voice ? { voice: String(voice) } : {}) });
}

// Uploaded pictures go to the harness as pictures; other files by their path (as v1).
function withFiles(blocks, files) {
  const out = [...blocks], named = [];
  for (const path of files) {
    if (mimeOf(path).startsWith('image/') && !path.endsWith('.svg') && statSync(path).size < 5e6) out.push({ type: 'image', mimeType: mimeOf(path), data: readFileSync(path, 'base64'), path });
    else named.push(`[uploaded: ${path}]`);
  }
  if (named.length) out.push({ type: 'text', text: named.join('\n') });
  return out;
}

// Finalized non-page files are hardlinked (or copied across filesystems, e.g. /tmp, up to 100 MB) into the thread's
// own shown/ folder, so moving, archiving or rebooting never breaks what was shown.
function keepShown(path, kind) {
  if (kind === 'page') return null;
  try {
    const dir = join(threadDir(id), 'shown');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = basename(path).replace(/[^\w.+-]+/g, '_').slice(-120) || 'file';
    const name = `${randomUUID().slice(0, 8)}-${safe}`, dest = join(dir, name);
    try { linkSync(path, dest); } catch { if (statSync(path).size > 100e6) return null; copyFileSync(path, dest); }
    return name;
  } catch { return null; }
}

// Automatically link any creation folder (e.g. ~/workbench/<name>/) back to this ground-truth thread.
function creationsRoot() {
  try {
    const ob = JSON.parse(readFileSync(join(root, 'onboarded'), 'utf8'));
    if (ob?.customDir) return ob.customDir.replace(/^~(?=\/|$)/, homedir());
  } catch {}
  return join(homedir(), 'workbench');
}
function linkCreation(targetPath) {
  try {
    const base = resolve(creationsRoot());
    const rel = relative(base, resolve(targetPath));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return;
    const project = rel.split(sep)[0];
    if (!project || project.startsWith('.')) return;
    const dir = join(base, project);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
    const file = join(dir, '.blank-threads');
    const rows = existsSync(file)
      ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
      : [];
    const next = rows.filter(r => r.thread !== id);
    next.push({ thread: id, title: meta.title || null, at: Date.now() });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, next.map(r => JSON.stringify(r)).join('\n') + '\n');
    renameSync(tmp, file);
  } catch {}
}

// The kernel tools (tools/mcp.mjs hands their calls here): each is an event. Any other name is a plugin's tool.
function tool(name, args = {}) {
  if (name === 'show') {
    if (args.url) { emit({ type: 'shown', url: String(args.url), kind: 'page', title: args.title ?? null }); return 'shown'; }
    const path = isAbsolute(String(args.path ?? '')) ? args.path : resolve(meta.cwd, String(args.path ?? ''));
    if (!args.path || !existsSync(path) || !statSync(path).isFile()) throw new Error(`no file at ${path}`);
    const kind = kindOf(path), kept = keepShown(path, kind);
    linkCreation(path);
    emit({ type: 'shown', path, kind, title: args.title ?? null, ...(kept ? { kept } : {}) });
    return 'shown';
  }
  if (name === 'ask') {
    if (!args.question) throw new Error('ask needs a question');
    const options = (Array.isArray(args.options) ? args.options : []).map(o => typeof o === 'string' ? { label: o } : o);
    emit({ type: 'question.asked', id: randomUUID(), questions: [{ question: String(args.question), options }], by: 'agent', ...(args.offer ? { offer: true } : {}) });
    return 'asked; carry on, the answer will arrive as a message';
  }
  if (name === 'notify') { emit({ type: 'notify', title: String(args.title ?? ''), body: String(args.body ?? '') }); return 'sent'; }
  if (name === 'title') {
    const raw = args.title == null ? '' : oneLine(args.title).replace(/^["'`]+|["'`]+$/g, '').slice(0, 80);
    if (!raw) return meta.title || '';
    meta.title = raw;
    writeMeta(id, meta);
    return `titled: ${raw}`;
  }
  if (name === 'thread_read') {
    const target = String(args.thread ?? '');
    if (!validId(target) || !existsSync(threadDir(target))) throw new Error(`no thread ${target}`);
    return conversation(target, args.after).join('\n') || 'nothing yet';
  }
  const own = toolsFor(self).find(t => t.name === name);
  if (own) return own.call(args, self);
  throw new Error(`no tool ${name}`);
}

function respond(qid, answer) {
  const asked = meta.asked.find(q => q.id === qid && q.by === 'agent');
  if (!asked) return session.respond(qid, answer);
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
  emit({ type: 'answered', id: qid, answer });
  say([{ type: 'text', text: `Answer to "${asked.question}": ${text}` }], 'answer');
}

// Discarded from the board without an answer: a question (the harness's own hears no), or what stopped the thread.
function dismiss(qid) {
  if (qid === 'stop') { meta.blocked = meta.interrupted = null; return writeMeta(id, meta); }
  if (meta.asked.find(q => q.id === qid)?.by === 'harness') session.respond(qid, null);
  if (meta.asked.some(q => q.id === qid)) emit({ type: 'answered', id: qid, answer: null, cancelled: true });
}

async function handle(socket, msg) {
  lastActive = Date.now();
  const reply = obj => socket.write(JSON.stringify(obj) + '\n');
  switch (msg?.op) {
    case 'sub': {
      const after = Math.max(0, Number(msg.after) || 0);
      // Read and joined in one synchronous step: no event can fall between.
      for (const line of lines.slice(after)) socket.write(line + '\n');
      subs.add(socket);
      return;
    }
    case 'prompt': {
      const blocks = Array.isArray(msg.blocks) ? msg.blocks : [{ type: 'text', text: String(msg.text ?? '') }];
      const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
      return say(withFiles(blocks, files), msg.from, files, msg);
    }
    case 'sent': {
      if (!validId(msg.to) || !Number.isSafeInteger(msg.promptSeq) || msg.promptSeq < 1) throw new Error('Invalid delivery link');
      emit({ type: 'sent', to: msg.to, promptSeq: msg.promptSeq });
      return reply({ op: 'sent' });
    }
    case 'read': {
      // Log lines from..to in one answer, for scrolling back; with no from, the last 200 up to to.
      const to = Math.min(lines.length, Number(msg.to) || lines.length);
      const from = Math.max(1, Number(msg.from) || to - 199);
      return reply({ op: 'read', from, to, last: lines.length, events: lines.slice(from - 1, to).map(parsed).filter(Boolean) });
    }
    case 'interrupt': clearTimeout(limit.timer); limit.timer = null; return session.interrupt();
    case 'respond': return respond(msg.id, msg.answer);
    case 'dismiss': return dismiss(String(msg.id));
    // A new native session, on this harness or another. With fresh, nothing earlier goes with it: the next
    // message is all it hears beyond the standing instructions (the log stays whole). Otherwise the history is handed over once.
    // fresh is its own op, so a thread still running older code refuses it rather than handing history over.
    case 'fresh':
    case 'switch': {
      const harness = msg.harness ?? meta.harness, fresh = msg.op === 'fresh';
      if (!isKnownHarness(harness, root)) throw new Error('Unknown harness');
      const next = await loadAdapter(harness);
      if (session.busy() || meta.asked.some(q => q.by !== 'agent' || fresh && !q.offer)) throw new Error(fresh ? 'Finish or stop this turn, and settle its open questions, before starting fresh.' : 'Finish or stop this turn before switching.');
      const old = session, previous = { ...meta }, before = adapter, same = harness === meta.harness;
      for (const key of ['session', 'using', 'routed', 'models', 'defaultEffort', 'efforts', 'blocked', 'handoff', ...(same ? [] : ['model', 'fast', 'effort', 'limits'])]) delete meta[key];
      meta.harness = harness;
      if (msg.model) meta.model = String(msg.model);
      if (msg.effort) meta.effort = String(msg.effort);
      if (!fresh) meta.handoff = true;
      else meta.freshAt = seq + 1;
      adapter = next;
      try { session = openSession(); }
      catch (error) {
        adapter = before;
        for (const key of Object.keys(meta)) delete meta[key];
        Object.assign(meta, previous);
        throw error;
      }
      staleSession = false;
      lastBlocks = null;
      clearTimeout(limit.timer);
      limit = { resets: null, timer: null };
      writeMeta(id, meta);
      Promise.resolve(old.close?.()).catch(() => {});
      const said = emit(fresh
        ? { type: 'notice', level: 'info', fresh: true, text: `Started fresh on ${meta.harness}${meta.model ? ` (${meta.model})` : ''}. The next message begins a new session without earlier conversation.` }
        : { type: 'notice', level: 'info', text: `Switched from ${previous.harness} to ${meta.harness}. The next message includes conversation history.` });
      if (fresh) { meta.freshAt = said.seq; writeMeta(id, meta); if (id === 'one') clearCatchUp(); }
      return reply({ op: 'switched', harness: meta.harness });
    }
    case 'set': {
      const change = {};
      for (const key of ['model', 'effort', 'fast', 'mode', 'title', 'archived']) if (msg[key] != null) change[key] = msg[key];
      // The harness first: a setting it could not apply (it names each, with why) is neither kept nor said to be
      // set. The summary and the page go on showing what is really in force, and the failure is said plainly.
      let failed;
      try { failed = await session.set(change) ?? {}; }
      catch (e) { failed = Object.fromEntries(['model', 'effort', 'fast', 'mode'].filter(k => k in change).map(k => [k, e?.message ?? String(e)])); }
      for (const key of Object.keys(change)) { if (key in failed) delete change[key]; else meta[key] = change[key]; }
      if ('model' in change) delete meta.routed;
      writeMeta(id, meta);
      if (Object.keys(change).length) emit({ type: 'notice', level: 'info', text: `set ${JSON.stringify(change)}` });
      for (const [key, why] of Object.entries(failed))
        emit({ type: 'notice', level: 'error', text: `Could not set ${key} to ${JSON.stringify(msg[key])}: ${why}. It stays ${JSON.stringify(meta[key] ?? (key === 'mode' ? 'auto' : 'default'))}.` });
      return;
    }
    case 'tool': {
      // Not waited for here: a plugin's tool may take its time, and the next call on this socket is not held up by it.
      new Promise(done => done(tool(msg.name, msg.args))).then(text => reply({ op: 'tool', call: msg.call, result: { text: String(text ?? '') } }),
        e => reply({ op: 'tool', call: msg.call, result: { text: e?.message ?? String(e), error: true } }));
      return;
    }
    case 'plugins': { if (session.busy()) reloadPlugins = true; else { await loadPlugins('thread', 'reload'); await session.retool?.(); } return; }
    case 'recycle': {
      const idle = !session.busy() && !limit.timer;
      reply({ op: 'recycle', now: idle });
      if (idle) queueMicrotask(() => stop()); else recycle = true;
      return;
    }
    case 'status': return reply({ op: 'status', busy: session.busy(), subscribers: subs.size, pid: process.pid, version: startedVersion });
    default: return reply({ op: 'error', message: `unknown op ${msg?.op}` });
  }
}
if (cut && !(meta.session?.startsWith('pi-durable:') && await session.carryOn?.())) { emit({ type: 'turn.ended', reason: 'interrupted', error: 'The thread stopped mid-turn (the computer restarted or the process ended).' }); meta.interrupted = true; writeMeta(id, meta); }

ready();

// Says plainly when the harness and what drives it are not the pair it was made for.
adapter.detect?.().then(d => { if (d?.notice) emit({ type: 'notice', level: 'warn', text: d.notice }); }).catch(() => {});

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  server.close();
  try { unlinkSync(sockPath(id)); } catch {}
  await Promise.race([session.close(), new Promise(r => setTimeout(r, 3000))]);
  await stopPlugins();
  meta.busy = false;
  writeMeta(id, meta);
  closeSync(fd);
  process.exit(code);
}
// Exits only when nothing is running, nobody is watching and no limit is being waited out.
setInterval(() => {
  if (!session.busy() && !limit.timer && (recycle || (!subs.size && Date.now() - lastActive > IDLE_MS))) stop();
}, Math.min(15_000, IDLE_MS / 2)).unref();
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
process.on('unhandledRejection', e => emit({ type: 'notice', level: 'error', text: String(e?.stack ?? e) }));
