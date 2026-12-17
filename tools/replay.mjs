// What both replay tests share: reading fixtures, and the shape of a log
// event that must not change when the adapter or the harness does.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.BLANK_HOME = mkdtempSync(join(tmpdir(), 'blank-test-'));
delete process.env.BLANK_RECORD;

export const fixture = name => readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

// The thread writes prompt lines; the adapter announces itself once per
// process (the live run had several); sub-agent and job mapping changed after recording.
const SKIP = ['prompt', 'thread.started', 'notice', 'message.delta', 'subagent.started', 'subagent.ended', 'job.started', 'job.ended'];
export const essence = events => events.filter(e => !SKIP.includes(e.type)).map(e =>
  [e.type, e.text ?? e.reason ?? e.name ?? e.answer ?? null, e.status ?? null].filter(v => v != null).join(' '));

// What the thread itself appends (the kernel tools and their answers), which no adapter makes.
export function adapterMade(log) {
  const agents = new Set(log.filter(e => e.type === 'question.asked' && e.by === 'agent').map(e => e.id));
  return log.filter(e => !['shown', 'notify'].includes(e.type) && !agents.has(e.id));
}
