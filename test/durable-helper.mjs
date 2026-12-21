// A blank home in a temp folder, a scripted (faux) model, and the engine opened the way threads.mjs opens it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createEngine } from '../engine/durable.mjs';

export { fauxAssistantMessage, fauxText, fauxToolCall };
export const call = (name, args, text) => fauxAssistantMessage([...(text ? [fauxText(text)] : []), fauxToolCall(name, args)], { stopReason: 'toolUse' });
export const flat = context => JSON.stringify(context);
export const lastResult = context => {
  const m = context.messages.findLast(m => m.role === 'toolResult');
  return m ? m.content.filter(b => b.type === 'text').map(b => b.text).join('') : '';
};

// The id State lists on the line that matches `test`, in either wording of its listings (`id=13 …` or `#3 u1 13 …`).
export const idIn = (text, test) => {
  const line = text.split('\n').find(l => test.test(l)) ?? '';
  return /\bid=(\S+)/.exec(line)?.[1] ?? /^#u\d+ (\S+)/.exec(line)?.[1] ?? /^#\d+ u\d+ (\S+)/.exec(line)?.[1] ?? null;
};

export function home() {
  const root = mkdtempSync(join(tmpdir(), 'blank-durable-'));
  return { root, cwd: root, done: () => rmSync(root, { recursive: true, force: true }) };
}

export function scripted(options) {
  const faux = fauxProvider(options);
  const models = createModels();
  models.setProvider(faux.provider);
  const model = `${faux.models[0].provider}/${faux.models[0].id}`;
  return { faux, models, model };
}

export const engineFor = (base, { models, settings, kernel } = {}) =>
  createEngine({ root: base.root, agentDir: join(base.root, 'no-agent'), prompt: 'TEST-INSTRUCTIONS', models, settings, kernel });

// One thread's session on an engine (its own, unless one is given), and what it emits.
export function session(base, { models, settings, kernel, engine, ...extra } = {}) {
  const own = !engine;
  engine ??= engineFor(base, { models, settings, kernel });
  const events = [], waiters = [];
  const emit = e => { events.push(e); for (const w of [...waiters]) w(); };
  const s = engine.session({ thread: 't1', cwd: base.cwd, emit, ...extra });
  const until = (test, ms = 10_000) => new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error(`timed out; saw ${events.map(e => e.type).join(' ')}`)), ms);
    const check = () => { const hit = events.find(test); if (hit) { clearTimeout(timer); waiters.splice(waiters.indexOf(check), 1); ok(hit); } };
    waiters.push(check);
    check();
  });
  // One whole turn: say it, wait for its end, hand back only that turn's events.
  const turn = async text => {
    const from = events.length;
    s.prompt([{ type: 'text', text }]);
    await until(e => e.type === 'turn.ended' && events.indexOf(e) >= from);
    return events.slice(from);
  };
  // The name its conversation is stored under, to open it again.
  const stored = () => events.find(e => e.type === 'thread.started')?.session;
  return { s, engine, events, until, turn, stored, close: async () => { await s.close(); if (own) await engine.close(); } };
}
