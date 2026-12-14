// The kernel tools as one stdio MCP server, started by the harness the way it
// starts any: `node tools/mcp.mjs <thread id>`. Each call is handed to the
// thread over its socket; the thread appends the event and answers.
// Hand-written: initialize, ping, tools/list, tools/call.
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { root, sockPath } from '../home.mjs';

import { mainTools } from '../outside.mjs';

const id = process.argv[2];
const TOOLS = [
  { name: 'show', description: 'Put a file (a picture, film, sound, page or any file) or a web address in front of the person, in this thread.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'the file, absolute or relative to the thread\'s folder' }, url: { type: 'string' }, title: { type: 'string' } } } },
  { name: 'ask', description: 'Leave the person a question; it waits for their answer while you carry on. Their answer arrives later as a message starting \'Answer to "<question>":\'. Ask only what is truly theirs to decide. With offer: true it is an improvement you offer to the system (a fix, a small tool, a cleanup) rather than a question blocking your work: it waits in the dashboard\'s Offered section, apart from what waits on them.',
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, offer: { type: 'boolean' },
      options: { type: 'array', items: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, description: { type: 'string' } } } } } } },
  { name: 'notify', description: 'Reach the person\'s phone with a short notification. Rarely: only what they asked to hear about, or what needs them soon.',
    inputSchema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } } },
  { name: 'browser', description: 'Work the browser in the person\'s own imperfect window, signed in where they are, while they watch. '
      + '`open` an address (or plain words, for a Google search) and get what `look` gives: the page\'s address, title and text, with a numbered ref on everything that can be pressed or typed into. '
      + '`see` gives a picture of what the browser shows (its pictures, a preview, the layout), or of one element with `ref`. '
      + 'Refs hold only for that page: look again after it changes. `type` replaces what is in the field (`submit` presses Enter after). '
      + '`upload` puts files from this computer (`path`, or `paths` for several) into the page\'s file field, no picker: `ref` is the field or the button that would open the picker. '
      + 'If the person named a browser (desk/PC, laptop, or phone), pass it as `window`; otherwise leave it out (always prefers the local PC desk when open, then laptop, then phone). '
      + 'Ask the person before sending, buying, posting or deleting anything. If no imperfect window is open it says so: tell them.',
    inputSchema: { type: 'object', required: ['action'], properties: {
      action: { type: 'string', enum: ['open', 'look', 'see', 'click', 'type', 'key', 'scroll', 'back', 'forward', 'upload'] },
      window: { type: 'string', enum: ['desk', 'laptop', 'phone'], description: 'only when the person named which browser (desk=PC, laptop=remote desk, phone)' },
      url: { type: 'string', description: 'open: an address, or words to search for' }, ref: { type: 'number', description: 'click, type, upload, see: the number look gave it' },
      path: { type: 'string', description: 'upload: a file' }, paths: { type: 'array', items: { type: 'string' }, description: 'upload: several files' },
      text: { type: 'string', description: 'type: what to type' }, submit: { type: 'boolean', description: 'type: press Enter after' },
      key: { type: 'string', description: 'key: Enter, Escape, Tab, ArrowDown, PageDown…' }, dy: { type: 'number', description: 'scroll: pixels down, negative for up (default most of a screen)' } } } },
  { name: 'title', description: 'Check or update this thread\'s short title on the dashboard (3–6 clear, concise words naming what is being worked on). Leave `title` out to read the current title; pass `title` to set or update it.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', description: '3–6 clear, concise words naming what is being worked on here' } } } },
];

if (id === 'main') {
  TOOLS.push(...mainTools);
  TOOLS.find(t => t.name === 'title').inputSchema.properties.focus = {
    type: 'string', description: 'Update the dashboard in one short sentence about the work underway, naming what each working child is doing. Cleared when this turn ends.',
  };
}

async function coordinate(msg) {
  const secret = readFileSync(join(root, 'secret'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${process.env.IMPERFECT_V2_PORT ?? 5070}/main`, {
    method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(msg),
  });
  if (!r.ok) throw new Error(`Server returned ${r.status}`);
  return r.json();
}

// The browser goes to the server, which hands it to the person's window.
async function browser(args) {
  try {
    const secret = readFileSync(join(root, 'secret'), 'utf8').trim();
    if (typeof args.path === 'string') args.path = resolve(args.path); // a relative path is from the thread's folder
    if (Array.isArray(args.paths)) args.paths = args.paths.map(p => resolve(String(p)));
    const r = await fetch(`http://127.0.0.1:${process.env.IMPERFECT_V2_PORT ?? 5070}/browse`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(args) });
    const a = await r.json().catch(() => ({ error: `the server answered ${r.status}` }));
    if (a.result?.image) return { text: a.result.text, image: a.result.image }; // see: a picture, PNG
    return a.error ? { text: a.error, error: true } : { text: typeof a.result === 'string' ? a.result : JSON.stringify(a.result) };
  } catch (e) { return { text: `imperfect's server could not be reached (${e.message})`, error: true }; }
}

const out = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

// One socket to the thread, opened at the first call, answers matched by call id.
let thread = null, next = 0;
const calls = new Map();
function toThread(name, args) {
  if (!thread) {
    thread = connect(sockPath(id));
    thread.on('error', () => {});
    thread.on('close', () => { thread = null; for (const done of calls.values()) done({ text: 'the thread is not running', error: true }); calls.clear(); });
    createInterface({ input: thread }).on('error', () => {}).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.op === 'tool') { calls.get(msg.call)?.(msg.result); calls.delete(msg.call); }
    });
  }
  const call = ++next;
  return new Promise(resolve => { calls.set(call, resolve); thread.write(JSON.stringify({ op: 'tool', call, name, args }) + '\n'); });
}

createInterface({ input: process.stdin }).on('line', async line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return out({ id: null, error: { code: -32700, message: 'Parse error' } }); }
  const { id: rpc, method, params = {} } = msg;
  if (rpc === undefined) return; // notifications need no answer
  if (method === 'initialize') return out({ id: rpc, result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'imperfect', version: '2' } } });
  if (method === 'ping') return out({ id: rpc, result: {} });
  if (method === 'tools/list') return out({ id: rpc, result: { tools: TOOLS } });
  if (method !== 'tools/call') return out({ id: rpc, error: { code: -32601, message: `No method ${method}` } });
  if (!TOOLS.some(t => t.name === params.name)) return out({ id: rpc, error: { code: -32602, message: `No tool ${params.name}` } });
  if (id === 'main' && mainTools.some(t => t.name === params.name)) {
    try { return out(await coordinate(msg)); }
    catch (e) { return out({ id: rpc, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
  }
  const result = params.name === 'browser' ? await browser(params.arguments ?? {}) : await toThread(params.name, params.arguments ?? {});
  const content = [{ type: 'text', text: result.text }, ...(result.image ? [{ type: 'image', data: result.image, mimeType: 'image/png' }] : [])];
  out({ id: rpc, result: { content, ...(result.error ? { isError: true } : {}) } });
});
process.stdin.on('end', () => process.exit(0));
