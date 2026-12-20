// Sealed historical recall cases: built from the person's own past prompts.
// Pure and deterministic. Node builtins only; reads logs, writes nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const HUMAN = new Set(['page', 'cli', 'live', 'v1', 'import']); // not agent, answer, carry, limit
const RELAYED = /^\s*(Message from (parent )?thread |Answer to ")/;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function logPath(root, thread) {
  const m = typeof thread === 'string' && /^(record\/)?([^/]+)$/.exec(thread);
  if (!m || !SAFE.test(m[2])) throw new Error('bad thread');
  return join(root, m[1] ? 'record' : 'threads', m[2], 'log.jsonl');
}

// The person's own prompts, oldest first (file order), as {id, time, text}.
export function listTurns(root, thread) {
  const turns = [], seen = new Set();
  for (const line of readFileSync(logPath(root, thread), 'utf8').split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.type !== 'prompt' || !HUMAN.has(e.from) || !Array.isArray(e.blocks)) continue;
    if (!Number.isInteger(e.seq) || seen.has(e.seq)) continue;
    const text = e.blocks
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text).join('\n').trim();
    if (!text || RELAYED.test(text)) continue;
    seen.add(e.seq);
    turns.push({ id: String(e.seq), time: Number.isFinite(e.t) ? e.t : 0, text });
  }
  return turns;
}

function excerpt(text) {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length <= 144 ? s : s.slice(0, 143).trimEnd() + '…';
}

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One case: the targets plus the most recent earlier prompts as distractors,
// shuffled under opaque ids. Only prompts before the moment (by log order) can appear.
export function buildCase({ turns, moment, targets, question, size = 11, seed = 1 }) {
  moment = String(moment);
  const at = turns.findIndex((t) => t.id === moment);
  if (at < 0) throw new Error('moment not found');
  const earlier = turns.slice(0, at);
  const want = [...new Set((Array.isArray(targets) ? targets : []).map(String))];
  if (want.length < 1 || want.length > 2 || want.length !== targets.length) throw new Error('targets must be 1-2 distinct ids');
  if (!Number.isInteger(size) || size <= want.length || size > 99) throw new Error('bad size');
  if (!Number.isInteger(seed)) throw new Error('bad seed');
  const chosen = want.map((id) => {
    const t = earlier.find((x) => x.id === id);
    if (!t) throw new Error(`target ${id} is not an earlier prompt`);
    return t;
  });
  const q = (typeof question === 'string' && question.trim()) || turns[at].text;
  const taken = new Set(chosen.map((t) => t.text)).add(q); // no twin of a target or the question
  for (let i = earlier.length - 1; i >= 0 && chosen.length < size; i--) {
    const t = earlier[i];
    if (taken.has(t.text)) continue;
    taken.add(t.text);
    chosen.push(t);
  }
  const rand = rng(seed);
  for (let i = chosen.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
  }
  const cards = chosen.map((t, i) => ({
    id: 'R' + String(i + 1).padStart(2, '0'), source: t.id, text: t.text, excerpt: excerpt(t.text), time: t.time,
  }));
  const answers = cards.filter((c) => want.includes(c.source)).map((c) => c.id);
  return { question: q, cards, answers, moment, seed };
}

// Strict: picks must be distinct card ids within the budget (answers.length), else nothing counts.
export function score(test, picks) {
  const total = test.answers.length;
  const ids = new Set(test.cards.map((c) => c.id));
  const valid = Array.isArray(picks) && picks.length <= total &&
    new Set(picks).size === picks.length && picks.every((p) => typeof p === 'string' && ids.has(p));
  return { hits: valid ? picks.filter((p) => test.answers.includes(p)).length : 0, total, valid };
}
