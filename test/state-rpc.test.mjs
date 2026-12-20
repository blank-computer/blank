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
const readId = data => /id=([\da-f-]+) \([^)]*\) read ~\d+ can release/.exec(lastTool(data))?.[1];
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
  const requests = [], errors = [], replies = [], switches = [];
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
    res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 5200, completion_tokens: 12, total_tokens: 5212 } }) + '\n\n');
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
      cwd:root, env:{PATH:process.env.PATH, HOME:root, BLANK_THREAD:'one'}, stdio:['pipe','pipe','pipe'],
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
      if (rec.type === 'tool_execution_end' && rec.toolName === 'switch_model') switches.push(rec.result);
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
  assert.match(lastTool(requests[2]), new RegExp(`id=${target} \\([^)]*\\) read ~\\d+ can release · fixture\\.txt`));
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
  assert.match(JSON.stringify(requests[0].messages), /State before prompt/);
  replies.push(call('switch_model', { query: 'beta' }), call('context_release', { ids: ['bbbbbbbb'], drop: true, note: 'Not relevant' }),
    call('switch_model', { target: 'local2/beta' }), 'beta continues');
  await send('prompt',{message:'Switch to beta and review the work.'});
  assert.match(lastTool(requests.at(-3)), /local2\/beta .*window/);
  assert.equal(requests.at(-2).model, 'alpha');
  assert.match(lastTool(requests.at(-1)), /Switched to local2\/beta.*bbbbbbbb/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /Keep this user input/);
  assert.match(JSON.stringify(requests.at(-1)), /Switch to beta and review the work/);
  assert.equal(switches.at(-1).details.target, 'local2/beta');
  assert.equal((await send('get_state')).model.id, 'beta');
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
  assert.match(lastTool(requests.at(-2)), new RegExp(`id=${target} \\(#\\d+\\) read .*compacted`));
  assert.ok(lastTool(requests.at(-1)).endsWith(payload.slice(0,96)));
  assert.equal(JSON.stringify(requests.at(-1)).split('original-only-marker').length,2);
  await stop();
  const raw = readFileSync(session,'utf8');
  assert.ok(raw.startsWith(originals));
  const entries = raw.trim().split('\n').map(JSON.parse);
  assert.equal(entries.find(e=>e.id===target).message.content[0].text, payload);
  assert.deepEqual(entries.filter(e=>e.type==='context_edit').map(e=>e.targetId),['aaaaaaaa',target,'bbbbbbbb','cccccccc']);
  assert.equal(entries.filter(e=>e.type==='custom_message' && e.customType === 'state-meter').length,4);
  assert.equal(entries.find(e => e.type === 'message' && e.message.role === 'user' && JSON.stringify(e.message.content).includes('first')).message.content[0].text, 'first');
  assert.deepEqual(errors,[]);
});

test('Pi RPC: whole-turn release (shelve → drop to 0 tokens) keeps wire grammar valid and stays retrievable', {timeout: 20000, skip: spawnSync('pi', ['--version'], { timeout: 5000 }).error?.code === 'ENOENT' && 'requires Pi on PATH'}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'state-turn-rpc-'));
  const agent = join(root, 'agent');
  mkdirSync(agent);
  const session = join(root, 'fixture.jsonl');
  const now = Date.now();
  const seed = [
    { type: 'session', version: 3, id: 'turnfix', cwd: root, timestamp: new Date(now).toISOString() },
    { type: 'message', id: 'turn1u', parentId: null, timestamp: new Date(now + 1).toISOString(), message: { role: 'user', content: 'UNIQUE_TURN_ONE_PROMPT', timestamp: now + 1 } },
    { type: 'message', id: 'turn1a', parentId: 'turn1u', timestamp: new Date(now + 2).toISOString(), message: { role: 'assistant', provider: 'local1', model: 'alpha', api: 'openai-completions', content: [{ type: 'toolCall', id: 'tc_old', name: 'read', arguments: { path: 'old.txt' } }], stopReason: 'toolUse', timestamp: now + 2, usage: { input: 20, output: 10, totalTokens: 30, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } },
    { type: 'message', id: 'turn1r', parentId: 'turn1a', timestamp: new Date(now + 3).toISOString(), message: { role: 'toolResult', toolCallId: 'tc_old', toolName: 'read', content: [{ type: 'text', text: 'OLD_TOOL_PAYLOAD '.repeat(300) }], isError: false, timestamp: now + 3 } },
    { type: 'message', id: 'turn1end', parentId: 'turn1r', timestamp: new Date(now + 4).toISOString(), message: { role: 'assistant', provider: 'local1', model: 'alpha', api: 'openai-completions', content: [{ type: 'text', text: 'UNIQUE_TURN_ONE_REPLY' }], stopReason: 'stop', timestamp: now + 4, usage: { input: 20, output: 10, totalTokens: 30, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } },
  ].map(e => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(session, seed);
  const requests = [], errors = [], replies = [];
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
  writeFileSync(join(agent, 'models.json'), JSON.stringify({providers:{local1:{baseUrl:`http://127.0.0.1:${http.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'alpha'}]}}}));
  child = spawn('pi', ['--mode','rpc','--offline','--agent-dir',agent,'--session-dir',root,'--session',session,'--model','local1/alpha','--no-context-files','--no-skills','--extension',extension], {
    cwd:root, env:{PATH:process.env.PATH, HOME:root, BLANK_THREAD:'turnfix'}, stdio:['pipe','pipe','pipe'],
  });
  child.stderr.on('data', d => errors.push(String(d)));
  lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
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
  // Turn 2: inspect turns, shelve turn1u with a note, verify turn1's tool call & payload vanished cleanly.
  replies.push(
    call('context_inspect', { view: 'turns' }),
    call('context_release', { ids: ['turn1u'], note: 'Finished turn 1 work' }),
    'shelved it'
  );
  await send('prompt', { message: 'clean up turn 1' });
  const afterShelveStr = JSON.stringify(requests.at(-1).messages);
  assert.ok(!afterShelveStr.includes('OLD_TOOL_PAYLOAD'));
  assert.ok(!afterShelveStr.includes('UNIQUE_TURN_ONE_PROMPT'));
  assert.ok(afterShelveStr.includes('[Released: context_retrieve turn1u · turn'));
  assert.ok(afterShelveStr.includes('Finished turn 1 work'));
  assert.ok(afterShelveStr.includes('[Shelved — context_retrieve turn1u]'));

  replies.push(call('context_inspect', { view: 'released' }), 'checked');
  await send('prompt', { message: 'Check the shelf' });
  assert.match(lastTool(requests.at(-1)), /turn1u .*turn · shelved/);

  // Drop turn1u to 0 tokens, then retrieve it verbatim!
  replies.push(
    call('context_release', { ids: ['turn1u'], drop: true }),
    call('context_retrieve', { id: 'turn1u' }),
    'retrieved it'
  );
  await send('prompt', { message: 'drop and recall' });
  const wireAfterDrop = JSON.stringify(requests.at(-2).messages);
  assert.ok(!wireAfterDrop.includes('[Released: context_retrieve turn1u'), 'shelved turn receipt dropped to 0 tokens on wire');
  assert.ok(!wireAfterDrop.includes('[Shelved — context_retrieve turn1u]'), 'shelved assistant placeholder dropped to 0 tokens on wire');
  assert.ok(!wireAfterDrop.includes('UNIQUE_TURN_ONE_PROMPT'));
  assert.ok(!wireAfterDrop.includes('OLD_TOOL_PAYLOAD'));
  assert.match(lastTool(requests.at(-1)), /UNIQUE_TURN_ONE_PROMPT[\s\S]*UNIQUE_TURN_ONE_REPLY/);
  child.stdin.end();
  await once(child, 'close');
  assert.deepEqual(errors, []);
});
