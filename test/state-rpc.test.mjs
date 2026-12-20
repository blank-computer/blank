// Offline end-to-end check with the installed Pi and disposable sessions. The local
// endpoint records what a provider actually receives, not just what our hook returns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const extension = fileURLToPath(new URL('../harness/pi-blank-ext.mjs', import.meta.url));
const lastTool = data => data.messages.findLast(m => m.role === 'tool')?.content;
const readId = data => /\b([\da-f-]+) read ~\d+ can release/.exec(lastTool(data))?.[1];
const payload = 'original-only-marker ' + 'unique fixture data '.repeat(1000);
const call = (name, args) => ({ name, arguments: JSON.stringify(args) });

test('Pi RPC: inspect → release → switch → resume → compact → retrieve, without a real provider', {timeout: 20000, skip: spawnSync('pi', ['--version'], { timeout: 5000 }).error?.code === 'ENOENT' && 'requires Pi on PATH'}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'state-rpc-'));
  const agent = join(root, 'agent');
  mkdirSync(agent);
  const session = join(root, 'fixture.jsonl');
  const originals = [
    { type: 'session', version: 3, id: 'fixture', cwd: root },
    { type: 'custom_message', customType: 'blank-state', display: false, content: 'OLD_MOUNT', id: 'aaaaaaaa', parentId: null },
    { type: 'message', message: { role: 'user', content: 'Keep this user input', timestamp: Date.now() }, id: 'bbbbbbbb', parentId: 'aaaaaaaa' },
    { type: 'message', id: 'cccccccc', parentId: 'bbbbbbbb', message: { role:'assistant', provider:'local1', model:'alpha', api:'openai-completions', content:[{type:'text',text:'received'}], stopReason:'stop', timestamp:Date.now(), usage:{input:30,output:3,totalTokens:33,cacheRead:0,cacheWrite:0,cost:{total:0}} } },
  ].map(e => JSON.stringify({ ...e, timestamp: new Date().toISOString() })).join('\n') + '\n';
  writeFileSync(session, originals);
  writeFileSync(join(root, 'fixture.txt'), payload);
  writeFileSync(join(agent, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 100 }, retry: { enabled: false } }));
  const requests = [], errors = [], replies = [];
  let target;
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    requests.push(data);
    const n = requests.length;
    let result = replies.shift() ?? 'ok';
    if (typeof result === 'function') result = result(data);
    const isCall = typeof result !== 'string';
    const delta = isCall ? {tool_calls:[{index:0,id:`call_${n}`,type:'function',function:result}]} : {content:result};
    res.writeHead(200, {'content-type':'text/event-stream'});
    for (const part of [{role:'assistant', ...delta}, {}]) res.write('data: ' + JSON.stringify({
      id:`chatcmpl-${n}`, object:'chat.completion.chunk', created:1, model:data.model,
      choices:[{index:0, delta:part, finish_reason:part.role ? null : isCall ? 'tool_calls' : 'stop'}],
    }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  let child, lines;
  t.after(() => { child?.kill(); http.closeAllConnections(); http.close(); rmSync(root, {recursive:true,force:true}); });
  const provider = {baseUrl:`http://127.0.0.1:${http.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'alpha'}]};
  writeFileSync(join(agent, 'models.json'), JSON.stringify({providers:{local1:provider, local2:{...provider,models:[{id:'beta'}]}}}));
  function start(model) {
    child = spawn('pi', ['--mode','rpc','--offline','--agent-dir',agent,'--session-dir',root,'--session',session,'--model',model,
      '--no-context-files','--no-skills','--tools','+codemode','--extension',extension], {
      cwd:root, env:{PATH:process.env.PATH, HOME:root, BLANK_THREAD:'fixture'}, stdio:['pipe','pipe','pipe'],
    });
    child.stderr.on('data', d => errors.push(String(d)));
    lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  }
  async function send(type, args = {}) {
    child.stdin.write(JSON.stringify({id:'req',type,...args})+'\n');
    for (;;) {
      const {done,value} = await lines.next();
      assert.ok(!done, 'Pi stopped: '+errors.join(' '));
      const rec = JSON.parse(value);
      if (rec.type === 'extension_error' || rec.success === false || rec.message?.errorMessage) assert.fail(JSON.stringify(rec).slice(-1000));
      if (type === 'prompt' ? rec.type === 'agent_settled' : rec.type === 'response' && rec.command === type) return rec.data;
    }
  }
  const stop = async () => { const done = once(child,'close'); child.stdin.end(); await done; child = null; };
  start('local1/alpha');
  assert.equal((await send('get_state')).sessionId,'fixture');
  replies.push(call('read',{path:'fixture.txt'}), call('context_inspect',{view:'releasable'}), data => {
    target = readId(data);
    return call('context_release',{ids:[target || 'missing']});
  }, 'done');
  await send('prompt', {message:'first'});
  assert.equal(requests.length, 4);
  assert.ok(target, String(lastTool(requests[2])).slice(0,300));
  assert.match(lastTool(requests[2]), new RegExp(`${target} read ~\\d+ can release · fixture\\.txt`));
  assert.ok(requests[0].tools.some(t => t.function.name === 'context_retrieve'));
  for (const req of requests) {
    assert.doesNotMatch(JSON.stringify(req.messages), /OLD_MOUNT/);
    assert.match(JSON.stringify(req.messages), /Keep this user input/);
  }
  const before = requests[2].messages, after = requests[3].messages;
  const pos = before.findIndex(m => m.role === 'tool');
  assert.ok(before[pos].content.includes(payload));
  assert.deepEqual(after.slice(0,pos),before.slice(0,pos));
  assert.equal(after[pos].tool_call_id, before[pos].tool_call_id);
  const expectedReceipt = `[Released: context_retrieve ${target} · read ~5.0k tok · fixture.txt]`;
  assert.equal(after[pos].content, expectedReceipt);
  assert.ok(!JSON.stringify(after).includes('original-only-marker'));
  t.diagnostic(`Original ${before[pos].content.length} characters → ${after[pos].content.length} character receipt; tool pairing and prefix intact.`);
  await send('set_model',{provider:'local2',modelId:'beta'});
  await send('prompt',{message:'switch'});
  assert.equal(requests.at(-1).model, 'beta');
  assert.ok(!JSON.stringify(requests.at(-1)).includes('original-only-marker'));
  await stop();
  start('local2/beta');
  await send('prompt',{message:'resume ' + 'test '.repeat(900)});
  assert.ok(!JSON.stringify(requests.at(-1)).includes('original-only-marker'));
  assert.ok(JSON.stringify(requests.at(-1)).includes(expectedReceipt));
  const summary = await send('compact');
  assert.ok(summary.summary);
  replies.push(call('context_inspect',{view:'released'}),call('context_retrieve',{id:target,offset:0,limit:96}),'done');
  await send('prompt',{message:'lookup'});
  assert.match(lastTool(requests.at(-2)), new RegExp(`${target} read .*compacted`));
  assert.ok(lastTool(requests.at(-1)).endsWith(payload.slice(0,96)));
  assert.equal(JSON.stringify(requests.at(-1)).split('original-only-marker').length,2);
  await stop();
  const raw = readFileSync(session,'utf8');
  assert.ok(raw.startsWith(originals));
  const entries = raw.trim().split('\n').map(JSON.parse);
  assert.equal(entries.find(e=>e.id===target).message.content[0].text, payload);
  assert.deepEqual(entries.filter(e=>e.type==='context_edit').map(e=>e.targetId),['aaaaaaaa',target]);
  assert.equal(entries.filter(e=>e.type==='custom_message').length,1);
  assert.deepEqual(errors,[]);
});
