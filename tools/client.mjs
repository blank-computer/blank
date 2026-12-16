// A command-line window, for the proofs:
//   node tools/client.mjs new <harness> [cwd]
//   node tools/client.mjs prompt <thread> <text>      (BLANK_FILES=path,path attaches uploads)
//   node tools/client.mjs upload <thread> <file>
//   node tools/client.mjs threads
//   node tools/client.mjs respond <thread> <question id> <answer>
//   node tools/client.mjs interrupt <thread>
//   node tools/client.mjs watch <thread> [after] [until-type] [count]
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import WebSocket from 'ws';
import { root } from '../home.mjs';

const [cmd, thread, ...rest] = process.argv.slice(2);
const secret = readFileSync(join(root, 'secret'), 'utf8').trim();
const base = `127.0.0.1:${process.env.BLANK_PORT ?? 5070}`;
if (cmd === 'upload') {
  const r = await fetch(`http://${base}/upload?thread=${thread}&name=${encodeURIComponent(basename(rest[0]))}`, { method: 'PUT', body: readFileSync(rest[0]), headers: { authorization: `Bearer ${secret}` } });
  console.log((await r.json()).path ?? r.status);
  process.exit(0);
}
const ws = new WebSocket(`ws://${base}/ws`);
const send = msg => ws.send(JSON.stringify(msg));
const short = e => { const { seq, t, type, ...r } = e; const s = JSON.stringify(r); return `${seq} ${new Date(t).toISOString().slice(11, 19)} ${type} ${s.length > 300 ? s.slice(0, 300) + '…' : s}`; };

ws.on('open', () => {
  send({ op: 'hello', secret });
  if (cmd === 'threads') send({ op: 'threads' });
  if (cmd === 'new') send({ op: 'new', harness: thread, cwd: rest[0] });
  if (cmd === 'prompt') send({ op: 'prompt', thread, blocks: [{ type: 'text', text: rest.join(' ') }], files: process.env.BLANK_FILES?.split(',') ?? [], from: 'cli' });
  if (cmd === 'respond') send({ op: 'respond', thread, id: rest[0], answer: rest.slice(1).join(' ') });
  if (cmd === 'interrupt') send({ op: 'interrupt', thread });
  if (cmd === 'watch') send({ op: 'sub', thread, after: Number(rest[0]) || 0 });
  if (!['watch', 'new', 'threads'].includes(cmd)) setTimeout(() => process.exit(0), 300);
});
let seen = 0;
ws.on('message', data => {
  const msg = JSON.parse(data);
  if (msg.op === 'threads' && cmd === 'threads') { console.log(JSON.stringify(msg.threads.slice(0, 5), null, 1)); process.exit(0); }
  if (msg.op === 'created') { console.log(msg.thread); process.exit(0); }
  if (msg.op === 'error') { console.error('error:', msg.message); process.exit(1); }
  if (msg.op === 'event') {
    console.log(short(msg.event));
    if (msg.event.type === rest[1] && ++seen >= (Number(rest[2]) || 1)) process.exit(0);
  }
});
ws.on('error', e => { console.error(e.message); process.exit(1); });
