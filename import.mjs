// Unifies past conversations from Claude Code, Codex, and Antigravity into
// plain verbatim ground truth under $BLANK_HOME/record/, so search.mjs
// searches them chronologically alongside threads/ without cluttering the dashboard.
//   node import.mjs [--dry-run] [--source claude|codex|antigravity]
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { recordDir, threadsDir } from './home.mjs';

const USAGE = `usage: node import.mjs [--dry-run] [--source claude|codex|antigravity]

Imports verbatim user prompts and assistant replies from local harness sessions
into $BLANK_HOME/record/<harness>-<session>/log.jsonl (idempotent; skips
sessions already in record/ or owned by threads/).

To import another harness (Pi, OpenCode, Cursor, Grok Build, web exports),
write each session to record/<source>-<id>/log.jsonl with one JSON object per line:
  {"seq":1,"t":<ms>,"type":"thread.started","harness":"<source>","session":"<id>","imported":true}
  {"seq":2,"t":<ms>,"type":"prompt","blocks":[{"type":"text","text":"..."}],"from":"import"}
  {"seq":3,"t":<ms>,"type":"message","role":"assistant","text":"..."}`;

const msOf = v => {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const cleanId = id => String(id ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 56);
const parseLines = (raw, keep) => {
  const out = [];
  for (const l of raw.split('\n')) {
    if (!l.trim() || (keep && !keep(l))) continue;
    try { out.push(JSON.parse(l)); } catch {}
  }
  return out;
};

// Recursively list files matching a predicate without following symlinks into loops.
function walk(dir, match, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, match, out);
    else if (e.isFile() && match(p, e.name)) out.push(p);
  }
  return out;
}

function toLog({ harness, session, cwd, model, turns }) {
  if (!turns.some(t => t.role === 'user')) return null;
  const firstT = turns.find(t => t.t)?.t || Date.now();
  const events = [{
    seq: 1, t: firstT, type: 'thread.started', harness, session, imported: true,
    ...(cwd ? { cwd } : {}), ...(model ? { model } : {}),
  }];
  let seq = 2, lastT = firstT;
  for (const turn of turns) {
    const t = turn.t || lastT;
    lastT = Math.max(lastT, t);
    if (turn.role === 'user') events.push({ seq: seq++, t, type: 'prompt', blocks: [{ type: 'text', text: turn.text }], from: 'import' });
    else events.push({ seq: seq++, t, type: 'message', role: 'assistant', text: turn.text });
  }
  events.push({ seq: seq++, t: lastT, type: 'turn.ended', reason: 'done' });
  return events;
}

// Claude Code: ~/.claude/projects/<project>/<session-id>.jsonl
const CLAUDE_WRAPPER = /^<(?:local-command-caveat|command-name|command-message|local-command-stdout)\b/;
const CLAUDE_LINE = /"type"\s*:\s*"(?:user|assistant)"/;
export function parseClaude(raw, fallbackId = '') {
  let session = fallbackId, cwd = null, model = null;
  const turns = [];
  for (const o of parseLines(raw, l => CLAUDE_LINE.test(l))) {
    if (o.isSidechain || o.isMeta) continue;
    if (!session && typeof o.sessionId === 'string') session = o.sessionId;
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    const t = msOf(o.timestamp);
    if (o.type === 'user' && o.message) {
      const c = o.message.content;
      const rawText = typeof c === 'string' ? c
        : Array.isArray(c) ? c.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : '';
      const text = rawText.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (text && !CLAUDE_WRAPPER.test(text)) turns.push({ role: 'user', t, text });
    } else if (o.type === 'assistant' && o.message) {
      if (!model && typeof o.message.model === 'string') model = o.message.model;
      const c = o.message.content;
      const text = (Array.isArray(c) ? c.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : '').trim();
      if (text) turns.push({ role: 'assistant', t, text });
    }
  }
  return session ? { harness: 'claude', session, events: toLog({ harness: 'claude', session, cwd, model, turns }) } : null;
}

// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-...-<session-id>.jsonl
const CODEX_BOILERPLATE = /^(?:# AGENTS\.md instructions\b|<INSTRUCTIONS>|<environment_context>|<permissions instructions>|<turn_aborted>|<collaboration_mode>)/;
const CODEX_LINE = /"type"\s*:\s*"(?:session_meta|turn_context)"|"role"\s*:\s*"(?:user|assistant)"/;
export function parseCodex(raw, fallbackId = '', { includeExec = false } = {}) {
  let session = fallbackId, cwd = null, model = null;
  const turns = [];
  for (const o of parseLines(raw, l => CODEX_LINE.test(l))) {
    const p = o.payload ?? {}, t = msOf(o.timestamp);
    if (o.type === 'session_meta') {
      // Skip subagent rollouts and (by default) non-interactive `codex exec` automation runs.
      if (p.source && typeof p.source === 'object' && p.source.subagent) return null;
      if (!includeExec && p.source === 'exec') return null;
      session = p.session_id ?? p.id ?? session;
      if (!cwd && typeof p.cwd === 'string') cwd = p.cwd;
    } else if (o.type === 'turn_context') {
      if (!cwd && typeof p.cwd === 'string') cwd = p.cwd;
      if (!model && typeof p.model === 'string') model = p.model;
    } else if (o.type === 'response_item' && p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const parts = (Array.isArray(p.content) ? p.content : [])
        .filter(b => (b?.type === 'input_text' || b?.type === 'output_text' || b?.type === 'text') && typeof b.text === 'string')
        .map(b => b.text.replace(/^<image\b[^>]*>\s*/g, '').trim())
        .filter(Boolean);
      const text = parts.join('\n').trim();
      if (!text) continue;
      if (p.role === 'user' && CODEX_BOILERPLATE.test(text)) continue;
      turns.push({ role: p.role, t, text });
    }
  }
  return session ? { harness: 'codex', session, events: toLog({ harness: 'codex', session, cwd, model, turns }) } : null;
}

// Antigravity: ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl
const AGY_LINE = /"type"\s*:\s*"(?:USER_INPUT|PLANNER_RESPONSE)"/;
export function parseAntigravity(raw, fallbackId = '') {
  const session = fallbackId;
  let model = null;
  const turns = [];
  for (const o of parseLines(raw, l => AGY_LINE.test(l))) {
    const t = msOf(o.created_at ?? o.timestamp);
    if (o.type === 'USER_INPUT' && typeof o.content === 'string') {
      const req = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(o.content)?.[1]?.trim();
      const plain = req ?? (/^\s*<(?:SYSTEM_MESSAGE|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)\b/.test(o.content) ? '' : o.content.trim());
      if (plain) turns.push({ role: 'user', t, text: plain });
    } else if (o.type === 'PLANNER_RESPONSE') {
      if (!model && typeof o.model === 'string') model = o.model;
      const text = typeof o.content === 'string' ? o.content.trim() : '';
      if (text) turns.push({ role: 'assistant', t, text });
    }
  }
  return session ? { harness: 'antigravity', session, events: toLog({ harness: 'antigravity', session, cwd: null, model, turns }) } : null;
}

// Pi (earendil-works/pi): ~/.pi/agent/sessions/--<path>--/<timestamp>_<session-id>.jsonl
const PI_LINE = /"type"\s*:\s*"(?:session|message)"/;
export function parsePi(raw, fallbackId = '') {
  let session = fallbackId, cwd = null, model = null;
  const turns = [];
  for (const o of parseLines(raw, l => PI_LINE.test(l))) {
    if (o.type === 'session') {
      if (o.id) session = String(o.id);
      if (o.cwd) cwd = String(o.cwd);
    } else if (o.type === 'message' && o.message) {
      const m = o.message;
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      if (!model && typeof m.model === 'string') model = m.provider ? `${m.provider}/${m.model}` : m.model;
      const t = msOf(m.timestamp ?? o.timestamp);
      const text = typeof m.content === 'string'
        ? m.content.trim()
        : Array.isArray(m.content)
          ? m.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n').trim()
          : '';
      if (text) turns.push({ role: m.role, t, text });
    }
  }
  return session ? { harness: 'pi', session, events: toLog({ harness: 'pi', session, cwd, model, turns }) } : null;
}

function discoverSources(home, env = process.env) {
  const claudeDir = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects');
  const codexDir = join(env.CODEX_HOME || join(home, '.codex'), 'sessions');
  const piDir = env.PI_CODING_AGENT_SESSION_DIR || join(env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'), 'sessions');
  const agyDirs = [
    join(home, '.gemini', 'antigravity-cli', 'brain'),
    join(home, '.gemini', 'antigravity', 'brain'),
  ];
  return {
    claude: () => walk(claudeDir, (p, n) => n.endsWith('.jsonl') && !p.includes('/subagents/'))
      .map(file => ({ file, fallbackId: basename(file, '.jsonl'), parse: parseClaude })),
    codex: () => walk(codexDir, (_, n) => n.endsWith('.jsonl'))
      .map(file => {
        const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(basename(file));
        return { file, fallbackId: m?.[1] ?? basename(file, '.jsonl'), parse: parseCodex };
      }),
    antigravity: () => agyDirs.flatMap(dir =>
      walk(dir, (p, n) => n === 'transcript.jsonl' && p.includes('/.system_generated/logs/'))
        .map(file => ({ file, fallbackId: basename(dirname(dirname(dirname(file)))), parse: parseAntigravity }))
    ),
    pi: () => walk(piDir, (_, n) => n.endsWith('.jsonl'))
      .map(file => {
        const base = basename(file, '.jsonl');
        const m = /_([^_]+)$/.exec(base);
        return { file, fallbackId: m?.[1] ?? base, parse: parsePi };
      }),
  };
}

function ownedSessions(threadsPath) {
  const ids = new Set();
  let dirs;
  try { dirs = readdirSync(threadsPath); } catch { return ids; }
  for (const id of dirs) {
    try {
      const m = JSON.parse(readFileSync(join(threadsPath, id, 'meta.json'), 'utf8'));
      if (m?.session) ids.add(String(m.session));
    } catch {}
  }
  return ids;
}

// Peek at the start of a Codex rollout before reading a huge file: skip subagents and non-interactive `codex exec`.
const headBuf = Buffer.alloc(65536);
function skipCodexFile(file, includeExec) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const n = readSync(fd, headBuf, 0, headBuf.length, 0);
    const head = headBuf.toString('utf8', 0, n);
    if (/"source"\s*:\s*\{\s*"subagent"/.test(head)) return true;
    if (!includeExec && /"source"\s*:\s*"exec"/.test(head)) return true;
  } catch { return true; } finally { if (fd != null) try { closeSync(fd); } catch {} }
  return false;
}

export function importSessions({
  home = homedir(),
  env = process.env,
  recordPath = recordDir,
  threadsPath = threadsDir,
  sources = ['claude', 'codex', 'antigravity', 'pi'],
  dryRun = false,
  includeExec = false,
} = {}) {
  const owned = ownedSessions(threadsPath);
  const existing = new Set();
  try { for (const name of readdirSync(recordPath)) existing.add(name); } catch {}
  const discover = discoverSources(home, env);
  const summary = {};

  for (const name of sources) {
    const finder = discover[name];
    if (!finder) continue;
    const stats = summary[name] = { found: 0, imported: 0, skipped: 0, empty: 0 };
    const seen = new Set();
    for (const item of finder()) {
      stats.found++;
      const preId = cleanId(item.fallbackId);
      const preFolder = preId ? `${name}-${preId}` : '';
      if (preFolder && (seen.has(preFolder) || existing.has(preFolder) || owned.has(item.fallbackId))) { stats.skipped++; continue; }
      if (name === 'codex' && skipCodexFile(item.file, includeExec)) { stats.empty++; continue; }
      let raw;
      try { if (statSync(item.file).size === 0) { stats.empty++; continue; } raw = readFileSync(item.file, 'utf8'); } catch { stats.empty++; continue; }
      const parsed = item.parse(raw, item.fallbackId, { includeExec });
      if (!parsed?.events) { stats.empty++; continue; }
      const id = cleanId(parsed.session);
      const folder = `${name}-${id}`;
      if (!id || seen.has(folder) || existing.has(folder) || owned.has(parsed.session)) { stats.skipped++; continue; }
      seen.add(folder);
      if (!dryRun) {
        const dir = join(recordPath, folder);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, 'log.jsonl');
        writeFileSync(`${file}.tmp`, parsed.events.map(e => JSON.stringify(e)).join('\n') + '\n');
        renameSync(`${file}.tmp`, file);
        existing.add(folder);
      }
      stats.imported++;
    }
  }
  return summary;
}

// Incremental sync: only re-parses external harness logs whose mtime/size changed since the last sync,
// so sessions run outside blank stay unified in $BLANK_HOME/record/ without re-reading unchanged files.
export function syncImportedSessions({
  root: base = dirname(recordDir),
  home = homedir(),
  env = process.env,
  sources = ['claude', 'codex', 'antigravity', 'pi'],
  force = false,
} = {}) {
  if (!force) {
    try {
      const ob = JSON.parse(readFileSync(join(base, 'onboarded'), 'utf8'));
      if (ob?.memoryImported === false) return { skipped: true, updated: 0 };
    } catch {}
  }
  const recPath = join(base, 'record');
  const thrPath = join(base, 'threads');
  const cacheDir = join(base, 'cache');
  const stateFile = join(cacheDir, 'import-state.json');
  let prev = {};
  try { prev = JSON.parse(readFileSync(stateFile, 'utf8')) || {}; } catch {}
  const owned = ownedSessions(thrPath);
  const discover = discoverSources(home, env);
  const next = { ...prev };
  let updated = 0, dirty = false;

  for (const name of sources) {
    const finder = discover[name];
    if (!finder) continue;
    for (const item of finder()) {
      let st;
      try { st = statSync(item.file); } catch { continue; }
      const stamp = `${Math.round(st.mtimeMs)}:${st.size}`;
      if (prev[item.file] === stamp) continue;
      dirty = true;
      if (st.size === 0 || owned.has(item.fallbackId) || (name === 'codex' && skipCodexFile(item.file, false))) {
        next[item.file] = stamp;
        continue;
      }
      let raw;
      try { raw = readFileSync(item.file, 'utf8'); } catch { continue; }
      const parsed = item.parse(raw, item.fallbackId, { includeExec: false });
      next[item.file] = stamp;
      if (!parsed?.events || owned.has(parsed.session)) continue;
      const id = cleanId(parsed.session);
      if (!id) continue;
      const dir = join(recPath, `${name}-${id}`);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, 'log.jsonl');
      writeFileSync(`${file}.tmp`, parsed.events.map(e => JSON.stringify(e)).join('\n') + '\n');
      renameSync(`${file}.tmp`, file);
      updated++;
    }
  }
  if (dirty) {
    try {
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      writeFileSync(`${stateFile}.tmp`, JSON.stringify(next));
      renameSync(`${stateFile}.tmp`, stateFile);
    } catch {}
  }
  return { skipped: false, updated };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  let dryRun = false, includeExec = false;
  const sources = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help' || args[i] === '-h') { console.log(USAGE); process.exit(0); }
    else if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--include-exec') includeExec = true;
    else if (args[i] === '--source' && args[i + 1]) sources.push(args[++i]);
    else { console.error(USAGE); process.exit(2); }
  }
  const chosen = sources.length ? sources : ['claude', 'codex', 'antigravity', 'pi'];
  const summary = importSessions({ sources: chosen, dryRun, includeExec });
  let total = 0;
  for (const [name, s] of Object.entries(summary)) {
    total += s.imported;
    const verb = dryRun ? 'would import' : 'imported';
    console.log(`${name}: ${verb} ${s.imported} (already present: ${s.skipped}, empty: ${s.empty}, scanned: ${s.found})`);
  }
  if (!total) console.log(dryRun ? 'nothing new to import' : 'up to date');
}
