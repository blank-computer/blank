import { mask } from './mask.mjs';
// imperfect's own MCP, for agents outside it (Antigravity, Grok Build, Codex,
// Claude Code on any machine of the tailnet): POST /mcp, Streamable HTTP with
// plain JSON answers and no session, behind the pairing secret as a bearer
// header (the server checks it). Hand-written like tools/mcp.mjs, which is the
// other direction: the kernel tools a thread's own harness is given.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { code, ensureThread, logPath, readMeta, root, sockPath, threadDir, validId, writeMeta } from './home.mjs';

const WAIT_MS = Number(process.env.IMPERFECT_MCP_WAIT_MS) || 40_000; // under Codex's 60 s for a tool call

const INSTRUCTIONS = 'This is imperfect, a person\'s workspace on their desktop computer. Each thread is one conversation with an agent '
  + '(Claude Code, Codex…) that works on that computer with full access to it. You are working it from outside, for the same person. '
  + '`threads` shows what is there, what is working and what waits on the person; `read` gives a thread\'s conversation; '
  + '`prompt` says something to a thread, or starts a new one, and gives back its reply; `answer` answers a question a thread is waiting on, '
  + 'only with the person\'s own answer; `search` finds what was said before, in every thread. What you send is acted on as the person\'s '
  + 'own request: send only what they asked for.';

const str = description => ({ type: 'string', description });
const TOOLS = [
  { name: 'threads', description: 'Every thread, newest activity first: id, title, harness, what it is doing, the questions waiting on the person (with their ids), and its latest message. Put-away threads only with `all`. Also names the harnesses a new thread can use.',
    inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'include put-away threads' } } } },
  { name: 'read', description: 'A thread\'s conversation: what the person and the agents said, questions, shown files and turn ends, each with its number. The latest 30, or everything after `after`.',
    inputSchema: { type: 'object', required: ['thread'], properties: { thread: str('the thread\'s id'), after: { type: 'number', description: 'only what came after this number' } } } },
  { name: 'prompt', description: 'Say something to a thread, or with no `thread` start a new one on `harness`. Waits up to 40 seconds for the reply; a longer turn goes on working, `read` it later.',
    inputSchema: { type: 'object', required: ['text'], properties: { text: str('what to say'), thread: str('the thread\'s id; leave out to start a new thread'),
      harness: str('a new thread\'s harness, one `threads` names (default the first)'), cwd: str('a new thread\'s folder (default the home folder)') } } },
  { name: 'answer', description: 'Answer a question or permission a thread is waiting on (`threads` lists them with their ids). Only with the person\'s own answer.',
    inputSchema: { type: 'object', required: ['thread', 'question', 'answer'], properties: { thread: str('the thread\'s id'), question: str('the question\'s id'), answer: str('the answer, or an option\'s label') } } },
  { name: 'search', description: 'Search everything said in imperfect, before and now: the person\'s words first, then agents\', newest first, each with where it was said. Each word matches the start of a word; "quoted words" are a phrase.',
    inputSchema: { type: 'object', required: ['words'], properties: { words: str('the words to find') } } },
];

// A thread's log as plain lines, without tool steps and thinking.
export function conversation(id, after) {
  const said = [];
  if (!existsSync(logPath(id))) return said;
  const log = readFileSync(logPath(id), 'utf8');
  for (const line of log.slice(0, log.lastIndexOf('\n') + 1).split('\n')) {
    if (!line) continue;
    const e = JSON.parse(line), who = e.from === 'agent' ? 'an agent' : e.from === 'answer' ? 'answer' : 'person';
    const text = e.type === 'prompt' ? `${who}: ${e.blocks.map(b => b.text ?? `[${b.type} ${b.path ?? ''}]`).join('\n')}`
      : e.type === 'message' && e.role === 'assistant' ? `agent: ${e.text}`
      : e.type === 'question.asked' ? `asked (id ${e.id}): ${e.questions.map(q => q.question + (q.options?.length ? ` [${q.options.map(o => o.label).join(' / ')}]` : '')).join('; ')}`
      : e.type === 'permission.asked' ? `asks permission (id ${e.id}): ${e.title} [${e.options.join(' / ')}]`
      : e.type === 'answered' ? `answered ${e.id}: ${typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer)}`
      : e.type === 'shown' ? `shown: ${e.path ?? e.url}` : e.type === 'notify' ? `notified: ${e.title}: ${e.body}`
      : e.type === 'turn.ended' ? `(turn ended: ${e.reason}${e.error ? `, ${e.error}` : ''})` : null;
    if (text && e.seq > (after ?? 0)) said.push(`#${e.seq} ${mask(text)}`);
  }
  return after == null ? said.slice(-30) : said;
}

// Says the words to the thread (started for it) and waits for the end of that turn: subscribed to
// what comes next only (a new thread's log does not exist until its process is ready).
async function say(id, text) {
  await ensureThread(id);
  const ref = randomUUID(), s = connect(sockPath(id));
  const ended = new Promise(resolve => {
    let ours = false, skip = 0, reply = null;
    const timer = setTimeout(() => resolve(null), WAIT_MS);
    s.on('error', () => { clearTimeout(timer); resolve(null); });
    createInterface({ input: s }).on('error', () => {}).on('line', line => {
      const e = JSON.parse(line);
      if (!ours) { if (e.type === 'prompt' && e.from === 'agent' && e.ref === ref) { ours = true; skip = e.queued ? 1 : 0; } return; }
      if (e.type === 'message' && e.role === 'assistant' && !skip) reply = e.text;
      if (e.type === 'turn.ended' && !skip--) { clearTimeout(timer); resolve(reply ?? `(the turn ended: ${e.reason})`); }
    });
  });
  s.write(JSON.stringify({ op: 'sub', after: 1e12 }) + '\n' + JSON.stringify({ op: 'prompt', text, from: 'agent', ref }) + '\n');
  const reply = await ended;
  s.destroy();
  return `thread ${id}\n\n${reply ?? `still working after ${WAIT_MS / 1000} seconds; read it later`}`;
}

export const mainTools = TOOLS.filter(t => ['threads', 'read', 'prompt'].includes(t.name)).map(t => {
  if (t.name !== 'prompt') return t;
  const { cwd, ...properties } = t.inputSchema.properties;
  return { ...t, name: 'delegate', description: 'Give one task (implementation by default) to a new child thread, or continue your existing child on it by id. A new child uses the person\'s preferred worker if set, else your harness and model; pass harness or model only when the person asks for one. For long work, check read and threads until complete.',
    inputSchema: { ...t.inputSchema, properties: { ...properties, model: str('model for a new child (pass harness too if it belongs to another harness)') } } };
});

// The person's preferred worker for new children: { harness, model } in worker.json, or null.
function worker() {
  let text;
  try { text = readFileSync(join(root, 'worker.json'), 'utf8'); } catch { return null; }
  try { const w = JSON.parse(text); if (w && typeof w.harness === 'string') return w; } catch {}
  throw new Error('worker.json is not { "harness": "...", "model": "..." }; fix it or pass harness explicitly');
}

// Count starts too, while the child is coming up and has no busy flag yet.
const starting = new Set();
async function delegate(id, text, threads, create) {
  const children = await threads();
  const active = new Set([...starting, ...children.filter(t => t.parent === 'main' && t.busy).map(t => t.id)]);
  if (active.has(id)) throw new Error('This child is working. Read its progress first.');
  if (active.size >= 4) throw new Error('Four children are working. Wait for one to finish.');
  starting.add(id);
  try { create?.(); return await say(id, text); }
  finally { starting.delete(id); }
}

async function call(name, a, { threads, harnesses, main }) {
  if (main && name === 'delegate') {
    if (!a.text?.trim()) throw new Error('Give the child a task');
    if (a.thread && (!validId(a.thread) || readMeta(a.thread).parent !== 'main')) throw new Error('Only continue your own child threads');
    if (a.thread) return delegate(a.thread, a.text, threads);
    name = 'prompt';
  }
  if (name === 'threads') {
    const list = (await threads()).filter(t => a.all || !t.archived).map(t => ({ id: t.id, parent: t.parent, title: t.title, harness: t.harness, ...(t.model ? { model: t.model } : {}), cwd: t.cwd,
      state: t.busy ? `working: ${t.doing?.text ?? ''}` : t.blocked ? `blocked: ${t.blocked.kind}` : t.interrupted ? 'interrupted' : 'idle',
      waiting: t.asked.map(q => ({ id: q.id, question: q.question, options: q.options.map(o => o.label) })), last: t.last?.text ?? null, ...(t.archived ? { put_away: true } : {}) }));
    return JSON.stringify({ harnesses, threads: list }, (_, value) => typeof value === 'string' ? mask(value) : value);
  }
  if (name === 'search') {
    const words = (String(a.words ?? '').match(/"[^"]+"|\S+/g) ?? []).map(w => w.replace(/^"|"$/g, ''));
    if (!words.length) throw new Error('no words');
    return new Promise((ok, fail) => execFile(process.execPath, [join(code, 'search.mjs'), ...words], { maxBuffer: 4e6 }, (e, out) => e ? fail(e) : ok(out || 'nothing found')));
  }
  if (name === 'prompt' && !a.thread) {
    const parent = main && readMeta('main');
    const pref = parent && !a.harness ? worker() : null; // an explicit harness overrides the preference
    const harness = a.harness ?? pref?.harness ?? (parent && parent.harness || harnesses[0]);
    // Never fall back to another provider when the preferred worker is missing.
    if (!harnesses.includes(harness)) throw new Error(`${pref ? 'the preferred worker\'s harness' : 'no harness'} ${harness} is not available here; these are: ${harnesses.join(', ')}. Ask the person before using another.`);
    const id = randomUUID().slice(0, 8);
    if (parent) return delegate(id, a.text, threads, () => {
      mkdirSync(threadDir(id));
      writeMeta(id, { parent: 'main', harness, cwd: parent.cwd, mode: parent.mode,
        model: a.model || (pref ? pref.model : harness === parent.harness ? parent.model : null) || null, created: Date.now() });
    });
    mkdirSync(threadDir(id));
    writeMeta(id, { harness, cwd: a.cwd || process.env.HOME, mode: 'auto', created: Date.now() });
    return say(id, String(a.text));
  }
  if (!validId(a.thread) || !existsSync(threadDir(a.thread))) throw new Error(`no thread ${a.thread}`);
  if (name === 'read') return conversation(a.thread, a.after).join('\n') || 'nothing yet';
  if (name === 'prompt') return say(a.thread, String(a.text));
  if (name === 'answer') {
    await ensureThread(a.thread);
    const s = connect(sockPath(a.thread));
    await new Promise((ok, fail) => s.once('connect', ok).once('error', fail));
    await new Promise(ok => s.end(JSON.stringify({ op: 'respond', id: String(a.question), answer: String(a.answer) }) + '\n', ok));
    return 'answered';
  }
  throw new Error(`no tool ${name}`);
}

// One JSON-RPC message in, its answer out (null for a notification).
export async function rpc(msg, context) {
  const { id, method, params = {} } = msg ?? {};
  if (id === undefined) return null;
  const answer = body => ({ jsonrpc: '2.0', id, ...body });
  if (method === 'initialize') return answer({ result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} },
    serverInfo: { name: 'imperfect', version: '2' }, instructions: INSTRUCTIONS } });
  if (method === 'ping') return answer({ result: {} });
  if (method === 'tools/list') return answer({ result: { tools: context.main ? mainTools : TOOLS } });
  if (method !== 'tools/call') return answer({ error: { code: -32601, message: `No method ${method}` } });
  if (!(context.main ? mainTools : TOOLS).some(t => t.name === params.name)) return answer({ error: { code: -32602, message: `No tool ${params.name}` } });
  try { return answer({ result: { content: [{ type: 'text', text: await call(params.name, params.arguments ?? {}, context) }] } }); }
  catch (e) { return answer({ result: { content: [{ type: 'text', text: e.message }], isError: true } }); }
}
