// Token and API-equivalent USD usage across local harness logs (~/.claude/projects,
// ~/.codex/sessions) and imperfect's own threads/ (for harnesses without local token
// logs, like Antigravity). Caches per-file hourly rollups in <home>/usage-cache.json
// keyed by (mtimeMs, size) so warm refreshes only parse files that actually changed.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const HOUR = 3600_000;
const NL = 0x0a;
const CACHE_VERSION = 1;
const B_CLAUDE_USAGE = Buffer.from('"usage":');
const B_CODEX_TOK = Buffer.from('"token_count"');
const B_CODEX_CTX = Buffer.from('"turn_context"');
const B_IMP_USAGE = Buffer.from('"type":"usage"');

// Standard public API rates ($ per 1M tokens).
function claudeRate(model = '') {
  const m = String(model).toLowerCase();
  if (m.includes('haiku')) return { in: 1, cc5: 1.25, cc1: 2, cr: 0.1, out: 5 };
  if (m.includes('sonnet')) return { in: 3, cc5: 3.75, cc1: 6, cr: 0.3, out: 15 };
  if (/opus-?(3|4-0|4-1)\b/.test(m)) return { in: 15, cc5: 18.75, cc1: 30, cr: 1.5, out: 75 };
  return { in: 5, cc5: 6.25, cc1: 10, cr: 0.5, out: 25 };
}
function codexRate(model = '') {
  const m = String(model).toLowerCase();
  if (m.includes('mini') || m.includes('nano')) return { in: 0.4, cr: 0.04, out: 1.6 };
  return { in: 2.5, cr: 0.25, out: 15 };
}
function threadRate(harness, model = '') {
  if (harness === 'claude') return claudeRate(model);
  if (harness === 'codex') return codexRate(model);
  const m = String(model).toLowerCase();
  if (harness === 'antigravity') return m.includes('flash') ? { in: 0.3, cr: 0.03, out: 2.5 } : { in: 2, cr: 0.2, out: 12 };
  return { in: 2.5, cr: 0.25, out: 15 };
}

function addBucket(buckets, ts, tokens, usd) {
  if (!tokens && !usd) return;
  const hr = String(Math.floor(ts / HOUR));
  const b = buckets[hr];
  if (b) { b[0] += tokens; b[1] += usd; }
  else buckets[hr] = [tokens, usd];
}

function scanNeedles(buf, needles, onLine) {
  let pos = 0;
  while (pos < buf.length) {
    let hit = -1;
    for (const n of needles) {
      const i = buf.indexOf(n, pos);
      if (i !== -1 && (hit === -1 || i < hit)) hit = i;
    }
    if (hit === -1) break;
    const start = buf.lastIndexOf(NL, hit) + 1;
    let end = buf.indexOf(NL, hit);
    if (end === -1) end = buf.length;
    onLine(buf.subarray(start, end).toString('utf8'));
    pos = end + 1;
  }
}

function parseClaudeBuf(buf, fallbackTs) {
  const seen = new Map();
  let seq = 0;
  scanNeedles(buf, [B_CLAUDE_USAGE], line => {
    let e; try { e = JSON.parse(line); } catch { return; }
    const u = e.message?.usage;
    if (!u) return;
    const id = e.message?.id || `_${seq++}`;
    const out = u.output_tokens || 0;
    const prev = seen.get(id);
    if (!prev || out >= prev.out) {
      const cc1 = u.cache_creation?.ephemeral_1h_input_tokens || 0;
      const ccTotal = u.cache_creation_input_tokens || 0;
      const cc5 = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, ccTotal - cc1);
      const t = Date.parse(e.timestamp) || fallbackTs;
      seen.set(id, { t, model: e.message?.model || '', inp: u.input_tokens || 0, cc5, cc1, cr: u.cache_read_input_tokens || 0, out });
    }
  });
  const buckets = {};
  for (const m of seen.values()) {
    const r = claudeRate(m.model);
    const tok = m.inp + m.cc5 + m.cc1 + m.cr + m.out;
    const usd = (m.inp * r.in + m.cc5 * r.cc5 + m.cc1 * r.cc1 + m.cr * r.cr + m.out * r.out) / 1e6;
    addBucket(buckets, m.t, tok, usd);
  }
  return buckets;
}

function parseCodexBuf(buf, fallbackTs) {
  const buckets = {};
  let model = '', prevIn = 0, prevCr = 0, prevOut = 0;
  scanNeedles(buf, [B_CODEX_CTX, B_CODEX_TOK], line => {
    let e; try { e = JSON.parse(line); } catch { return; }
    const p = e.payload;
    if (!p) return;
    if (p.model && e.type === 'turn_context') { model = p.model; return; }
    if (p.type !== 'token_count') return;
    const info = p.info;
    const tot = info?.total_token_usage;
    const last = info?.last_token_usage;
    let dIn = 0, dCr = 0, dOut = 0;
    if (tot) {
      const tIn = tot.input_tokens || 0, tCr = tot.cached_input_tokens || 0, tOut = tot.output_tokens || 0;
      if (tIn >= prevIn && tOut >= prevOut) {
        dIn = tIn - prevIn; dCr = Math.max(0, tCr - prevCr); dOut = tOut - prevOut;
      } else if (last) {
        dIn = last.input_tokens || 0; dCr = last.cached_input_tokens || 0; dOut = last.output_tokens || 0;
      }
      prevIn = tIn; prevCr = tCr; prevOut = tOut;
    } else if (last) {
      dIn = last.input_tokens || 0; dCr = last.cached_input_tokens || 0; dOut = last.output_tokens || 0;
    }
    const uncached = Math.max(0, dIn - dCr);
    const tok = uncached + dCr + dOut;
    if (!tok) return;
    const r = codexRate(model);
    const usd = (uncached * r.in + dCr * r.cr + dOut * r.out) / 1e6;
    addBucket(buckets, Date.parse(e.timestamp) || fallbackTs, tok, usd);
  });
  return buckets;
}

function parseThreadBuf(buf, harness, model, fallbackTs) {
  const buckets = {};
  const r = threadRate(harness, model);
  let prevUsed = 0;
  scanNeedles(buf, [B_IMP_USAGE], line => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type !== 'usage' || (!e.tokens && !e.context?.used && e.cost == null)) return;
    let tin = 0, tcr = 0, tout = 0;
    if (e.tokens) { tin = e.tokens.in || 0; tcr = e.tokens.cache || 0; tout = e.tokens.out || 0; }
    else if (e.context?.used) {
      const u = e.context.used;
      tin = u > prevUsed ? u - prevUsed : Math.min(u, 4000);
      tcr = Math.max(0, u - tin);
      prevUsed = u;
    }
    const usd = typeof e.cost === 'number' && e.cost > 0 ? e.cost : (tin * r.in + tcr * r.cr + tout * r.out) / 1e6;
    addBucket(buckets, e.t || fallbackTs, tin + tcr + tout, usd);
  });
  return buckets;
}

function walkJsonl(dir, out = []) {
  if (!dir || !existsSync(dir)) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of entries) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walkJsonl(p, out);
    else if (d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

export function createUsageTracker({ home, threadsDir, readMeta, external = !home.startsWith(tmpdir()) }) {
  const cacheFile = join(home, 'usage-cache.json');
  const claudeDir = external ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects') : null;
  const codexDir = external ? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions') : null;
  let files = null;

  function loadCache() {
    if (files) return files;
    try {
      const raw = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (raw?.v === CACHE_VERSION && raw.files && typeof raw.files === 'object') return (files = raw.files);
    } catch {}
    return (files = {});
  }

  function saveCache() {
    try {
      const tmp = `${cacheFile}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: CACHE_VERSION, files }));
      renameSync(tmp, cacheFile);
    } catch {}
  }

  async function compute() {
    const cache = loadCache();
    const targets = []; // { file, harness, kind, model, m, s }
    const covered = new Set();

    if (claudeDir && existsSync(claudeDir)) {
      covered.add('claude');
      for (const f of walkJsonl(claudeDir)) targets.push({ file: f, harness: 'claude', kind: 'claude' });
    }
    if (codexDir && existsSync(codexDir)) {
      covered.add('codex');
      for (const f of walkJsonl(codexDir)) targets.push({ file: f, harness: 'codex', kind: 'codex' });
    }
    try {
      for (const id of readdirSync(threadsDir)) {
        const meta = readMeta(id);
        if (!meta?.harness || covered.has(meta.harness)) continue;
        targets.push({ file: join(threadsDir, id, 'log.jsonl'), harness: meta.harness, kind: 'thread', model: meta.model });
      }
    } catch {}

    const present = new Set();
    const dirty = [];
    for (const t of targets) {
      let st;
      try { st = statSync(t.file); } catch { continue; }
      present.add(t.file);
      const hit = cache[t.file];
      if (!hit || hit.m !== st.mtimeMs || hit.s !== st.size || hit.h !== t.harness) {
        dirty.push({ ...t, m: st.mtimeMs, s: st.size });
      }
    }

    let changed = false;
    for (const k of Object.keys(cache)) {
      if (!present.has(k)) { delete cache[k]; changed = true; }
    }

    if (dirty.length) {
      let next = 0;
      const worker = async () => {
        while (next < dirty.length) {
          const item = dirty[next++];
          let buf;
          try { buf = await readFile(item.file); } catch { continue; }
          const b = item.kind === 'claude' ? parseClaudeBuf(buf, item.m)
            : item.kind === 'codex' ? parseCodexBuf(buf, item.m)
            : parseThreadBuf(buf, item.harness, item.model, item.m);
          cache[item.file] = { m: item.m, s: item.s, h: item.harness, b };
          changed = true;
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, dirty.length) }, worker));
    }

    if (changed) saveCache();

    const nowHr = Math.floor(Date.now() / HOUR);
    const cutDay = nowHr - 24, cutWeek = nowHr - 7 * 24;
    const out = { day: {}, week: {}, all: {} };
    const add = (bucket, h, tok, usd) => {
      const o = bucket[h] ??= { tokens: 0, usd: 0, exact: false };
      o.tokens += tok; o.usd += usd;
    };
    for (const entry of Object.values(cache)) {
      const h = entry.h;
      for (const [hrStr, [tok, usd]] of Object.entries(entry.b || {})) {
        const hr = Number(hrStr);
        add(out.all, h, tok, usd);
        if (hr >= cutWeek) add(out.week, h, tok, usd);
        if (hr >= cutDay) add(out.day, h, tok, usd);
      }
    }
    for (const b of Object.values(out)) {
      for (const o of Object.values(b)) o.usd = Math.round(o.usd * 100) / 100;
    }
    return out;
  }

  return { compute };
}
