// The kernel tools as one stdio MCP server, started by the harness the way it
// starts any: `node tools/mcp.mjs <thread id>`. Each call is handed to the
// thread over its socket; the thread appends the event and answers.
// Hand-written: initialize, ping, tools/list, tools/call.
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { readMeta, sockPath } from '../home.mjs';
import { createKernel } from '../kernel.mjs';
import { load as loadPlugins } from '../plugins.mjs';

const id = process.argv[2];
await loadPlugins('tools');
let meta;
try { meta = readMeta(id); } catch { meta = {}; }
const kernel = createKernel({ id, meta, save() {} }, toThread);
const TOOLS = kernel.tools();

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
  if (method === 'initialize') return out({ id: rpc, result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'blank', version: '2' } } });
  if (method === 'ping') return out({ id: rpc, result: {} });
  if (method === 'tools/list') return out({ id: rpc, result: { tools: TOOLS } });
  if (method !== 'tools/call') return out({ id: rpc, error: { code: -32601, message: `No method ${method}` } });
  if (!TOOLS.some(t => t.name === params.name)) return out({ id: rpc, error: { code: -32602, message: `No tool ${params.name}` } });
  const args = params.arguments ?? {};
  const result = await kernel.call(id, params.name, args);
  const content = [{ type: 'text', text: result.text }, ...(result.image ? [{ type: 'image', data: result.image, mimeType: 'image/png' }] : [])];
  out({ id: rpc, result: { content, ...(result.error ? { isError: true } : {}) } });
});
process.stdin.on('end', () => process.exit(0));
