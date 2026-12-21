// The same definitions and dispatch for native MCP and in-process Pi Durable.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { root } from './home.mjs';
import { searchMemory } from './memory.mjs';
import { toolsFor } from './plugins.mjs';

const TOOLS = [
  { name: 'show', description: 'Put a file (a picture, film, sound, page or any file) or a web address in front of the person, in this thread. Whenever you make something they can see or hear, show it; never describe a file they cannot see.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'the file, absolute or relative to the thread\'s folder' }, url: { type: 'string' }, title: { type: 'string' } } } },
  { name: 'ask', description: 'Leave the person a question; it waits for their answer while you carry on. Their answer arrives later as a message starting \'Answer to "<question>":\'. Ask only what is truly theirs to decide. With offer: true it is an improvement you offer to the system (a fix, a small tool, a cleanup) rather than a question blocking your work: it waits in the dashboard\'s Offered section, apart from what waits on them.',
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, offer: { type: 'boolean' },
      options: { type: 'array', items: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, description: { type: 'string' } } } } } } },
  { name: 'notify', description: 'Reach the person\'s phone with a short notification. Rarely: only what they asked to hear about, or what needs them soon.',
    inputSchema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } } },
  { name: 'browser', description: 'Work the browser in the person\'s own blank window, signed in where they are. '
      + 'Runs quietly in the background when the browser panel is closed; pass `show: true` (or use `action: "show"`) ONLY when the person needs to see or act on the page (such as signing in, a security check, or reviewing filled-out tabs). '
      + '`open` an address (or plain words, for a Google search) and get what `look` gives: the page\'s address, title and text, with a numbered ref on everything that can be pressed or typed into. '
      + 'Pass `newTab: true` on `open` to spawn a new tab while keeping existing tabs live; use `tabs` to list open tabs, `tab` (id) on any action to target a specific tab, and `close` to close a tab. '
      + '`see` gives a picture of what the browser shows (its pictures, a preview, the layout), or of one element with `ref`. '
      + 'Refs hold only for that page: look again after it changes. `type` replaces what is in the field (`submit` presses Enter after). '
      + '`upload` puts files from this computer (`path`, or `paths` for several) into the page\'s file field, no picker: `ref` is the field or the button that would open the picker. '
      + 'If the person named a browser (desk/PC, laptop, or phone), pass it as `window`; otherwise leave it out (always prefers the local PC desk when open, then laptop, then phone). '
      + 'Ask the person before sending, buying, posting or deleting anything. If no blank window is open it says so: tell them.',
    inputSchema: { type: 'object', required: ['action'], properties: {
      action: { type: 'string', enum: ['open', 'look', 'see', 'click', 'type', 'key', 'scroll', 'back', 'forward', 'upload', 'show', 'tabs', 'close'] },
      show: { type: 'boolean', description: 'bring the browser into view in front of the person (only when they need to see or act on it, e.g. sign-in or reviewing tabs); leave out to work quietly in the background' },
      newTab: { type: 'boolean', description: 'open: open the URL in a new tab instead of replacing the current tab' },
      tab: { type: 'number', description: 'tab id (from tabs or open) to switch to and target' },
      window: { type: 'string', enum: ['desk', 'laptop', 'phone'], description: 'only when the person named which browser (desk=PC, laptop=remote desk, phone)' },
      url: { type: 'string', description: 'open: an address, or words to search for' }, ref: { type: 'number', description: 'click, type, upload, see: the number look gave it' },
      path: { type: 'string', description: 'upload: a file' }, paths: { type: 'array', items: { type: 'string' }, description: 'upload: several files' },
      text: { type: 'string', description: 'type: what to type' }, submit: { type: 'boolean', description: 'type: press Enter after' },
      key: { type: 'string', description: 'key: Enter, Escape, Tab, ArrowDown, PageDown…' }, dy: { type: 'number', description: 'scroll: pixels down, negative for up (default most of a screen)' } } } },
  { name: 'title', description: 'Check or update this thread\'s short title on the dashboard (3–6 clear, concise words naming what is being worked on). Set it on your first reply and update it whenever the work shifts. Leave `title` out to read; pass `title` to set.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', description: '3–6 clear, concise words naming what is being worked on here' } } } },
  { name: 'thread_list', description: 'The person\'s other threads, newest activity first: id, title, harness, folder, whether it is working, and its latest words. Threads put away only with `all`. Use it to find the thread that owns a piece of work before you message it.',
    inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'include threads that were put away' } } } },
  { name: 'thread_read', description: 'Another thread\'s conversation: what the person and the agents said, questions, shown files and turn ends, each with its number. The latest 30, or everything after `after`.',
    inputSchema: { type: 'object', required: ['thread'], properties: { thread: { type: 'string', description: 'the thread\'s id' }, after: { type: 'number', description: 'only what came after this number' } } } },
  { name: 'thread_message', description: 'Say something to another of the person\'s threads—or omit `thread` to start a new child thread (optionally on another harness or model). '
      + 'Use this instead of shelling out to another agent CLI. Child threads stay hidden from the person\'s dashboard: you own them, so orchestrate them, read their results, and show or report what they made here. '
      + 'It arrives there as a message from this thread and is kept in blank\'s memory. '
      + 'A working thread takes it at its next step; an idle or new one starts a turn. '
      + 'If it answers within 40 seconds the answer (and the child\'s thread id) is returned here, otherwise thread_read it later. Write it so it stands alone: the other thread knows nothing of this conversation. '
      + 'Never send thanks or an acknowledgement, and never give another thread work the person did not ask for.',
    inputSchema: { type: 'object', required: ['text'], properties: {
      thread: { type: 'string', description: 'the id of the thread to tell; leave out to start a new child thread' },
      text: { type: 'string', description: 'what to say, complete in itself' },
      harness: { type: 'string', description: 'when starting a new child thread: which harness (claude, codex, antigravity, pi); defaults to this thread\'s harness' },
      model: { type: 'string', description: 'when starting a new child thread: model id (optional)' },
      effort: { type: 'string', description: 'when starting a new child thread: reasoning effort (optional)' },
      cwd: { type: 'string', description: 'when starting a new child thread: working folder (optional; defaults to this thread\'s folder)' },
      title: { type: 'string', description: 'when starting a new child thread: short title (optional)' } } } },
  { name: 'memory_search', description: 'Search the person\'s verbatim ground-truth memory in ~/.blank/ (threads/ and record/, ranked with stemming and soft matching), or read one thread or time window cleanly. Results distinguish the person, agents, workers and parent threads. Check it before guessing what they mean, decided, or worked on; their newest word wins.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'Keywords or quoted phrases to search for.' },
      since: { type: 'string', description: 'Optional start window: 24h, 7d, 2w, or YYYY-MM-DD.' },
      until: { type: 'string', description: 'Optional end window: 24h, 7d, 2w, or YYYY-MM-DD.' },
      thread: { type: 'string', description: 'Optional thread id to read cleanly without tool noise.' },
      limit: { type: 'number', description: 'Max matches to return (default 20).' } } } },
  { name: 'mcp_call', description: 'Inspect or invoke any shared MCP server configured in ~/.blank/mcp.json through blank\'s shared hub (especially useful for on-demand/lazy MCPs). Omit server/tool to list servers and their tools.',
    inputSchema: { type: 'object', properties: {
      server: { type: 'string', description: 'Configured MCP server name (leave out to list all configured servers).' },
      tool: { type: 'string', description: 'Tool name on that MCP server (leave out to probe/list that server\'s tools).' },
      arguments: { type: 'object', description: 'Arguments object for the tool call.' } } } },
];


// Server-backed kernel tools (browser, thread_list, thread_message) go straight to blank's server.
async function postServer(path, payload) {
  try {
    const secret = readFileSync(join(root, 'secret'), 'utf8').trim();
    const r = await fetch(`http://127.0.0.1:${process.env.BLANK_PORT ?? 5070}${path}`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(payload) });
    return await r.json().catch(() => ({ error: `the server answered ${r.status}` }));
  } catch (e) { return { error: `blank's server could not be reached (${e.message})` }; }
}

// The browser goes to the server, which hands it to the person's window.
async function browser(args, cwd) {
  if (typeof args.path === 'string') args.path = resolve(cwd, args.path); // a relative path is from the thread's folder
  if (Array.isArray(args.paths)) args.paths = args.paths.map(p => resolve(cwd, String(p)));
  const a = await postServer('/browse', args);
  if (a.result?.image) return { text: a.result.text, image: a.result.image }; // see: a picture, PNG
  return a.error ? { text: a.error, error: true } : { text: typeof a.result === 'string' ? a.result : JSON.stringify(a.result) };
}

async function getServer(path) {
  try {
    const secret = readFileSync(join(root, 'secret'), 'utf8').trim();
    const r = await fetch(`http://127.0.0.1:${process.env.BLANK_PORT ?? 5070}${path}`, { headers: { authorization: `Bearer ${secret}` } });
    return await r.json().catch(() => ({ error: `the server answered ${r.status}` }));
  } catch (e) { return { error: `blank's server could not be reached (${e.message})` }; }
}

async function mcpCall(args) {
  if (!args.server) {
    const a = await getServer('/mcps');
    return a.error ? { text: a.error, error: true } : { text: JSON.stringify(a, null, 2) };
  }
  if (!args.tool) {
    const a = await postServer('/mcps/probe', { name: String(args.server) });
    return a.error && !a.ok ? { text: a.error, error: true } : { text: JSON.stringify(a, null, 2) };
  }
  const a = await postServer('/mcps/call', { server: String(args.server), tool: String(args.tool), arguments: args.arguments ?? {} });
  if (a.error && !a.ok) return { text: a.error, error: true };
  return { text: typeof a.text === 'string' ? a.text : JSON.stringify(a.result ?? a) };
}

function memorySearch(args) {
  const res = searchMemory({
    root,
    query: args.query ?? '',
    since: args.since ?? null,
    until: args.until ?? null,
    thread: args.thread ?? null,
    limit: Math.max(1, Math.min(50, Number(args.limit) || 20)),
  });
  if (res.error) return { text: res.error, error: true };
  return { text: res.text || 'nothing found' };
}

async function threadServer(path, payload) {
  const a = await postServer(path, payload);
  return a.error ? { text: a.error, error: true } : { text: a.text ?? '' };
}


export function createKernel(self, local) {
  return {
    tools() {
      const extra = toolsFor(self).filter(t => !TOOLS.some(c => c.name === t.name));
      return [...TOOLS, ...extra.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: inputSchema ?? { type: 'object', properties: {} } }))];
    },
    async call(id, name, args) {
      if (id !== self.id) throw new Error('Wrong thread for kernel');
      if (name === 'browser') return browser(args, self.meta.cwd || process.cwd());
      if (name === 'memory_search') return memorySearch(args);
      if (name === 'mcp_call') return mcpCall(args);
      if (name === 'thread_list') return threadServer('/threads/list', { from: id, all: Boolean(args.all) });
      if (name === 'thread_message') return threadServer('/threads/message', { from: id, to: args.thread, text: args.text, harness: args.harness, model: args.model, effort: args.effort, cwd: args.cwd, title: args.title });
      return local(name, args);
    },
  };
}
