import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rpcServer } from '../tools/pi-rpc.mjs';
import { materialize, replay, selection, decode, evaluate } from '../tools/state-eval.mjs';

const turns=['Try a different voice.', 'Are notes reliable? '+ 'more '.repeat(40)+'END_A', 'Preview the logo.',
  'When is the cache worth rebuilding? '+ 'more '.repeat(40)+'END_B', 'Review those assumptions.', 'FUTURE ANSWER']
  .map((text,i)=>({text,id:String(i+1001),time:10000+i}));
const spec={moment:'1005',targets:['1002','1004'],pool:['1001','1002','1003','1004']};

test('State regression: original cues survive a batch drop, even across an ambiguous shared note',async()=>{
  const test=await replay(materialize(turns,spec));
  assert.equal(test.cards.length,4);
  assert.equal(test.answers.length,2);
  const first=selection(test,'excerpt');
  assert.match(first,/Are notes reliable/);
  assert.match(first,/cache worth rebuilding/);
  assert.doesNotMatch(first,/END_A|END_B|FUTURE|1002|1004|answers/);
  assert.doesNotMatch(selection(test,'blind'),/notes reliable|cache worth/);
  assert.equal(decode(test,JSON.stringify(test.answers)).hits,2);
  for(const bad of ['[]','["R01","R01"]','["1002","1004"]','I think R01','null']) assert.throws(()=>decode(test,bad));
  assert.throws(()=>materialize(turns,{...spec,pool:[...spec.pool,'1006']}),/Pool/);
  const changed=structuredClone(turns);changed[0].text='Edited log';
  assert.throws(()=>materialize(changed,{...spec,digest:test.digest}),/source changed/);
  assert.equal(materialize(turns.slice(0,-1),spec).digest,test.digest);
});

test('Pi split: two local sessions, no tools, no answers or future turns, only selected evidence opened',{
  timeout:20000,skip:spawnSync('pi',['--version'],{timeout:5000}).error?.code==='ENOENT'&&'requires Pi',
},async t=>{
  const test=await replay(materialize(turns,spec));
  const dir=mkdtempSync(join(tmpdir(),'blank-eval-'));
  const requests=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const data=JSON.parse(raw);requests.push(data);
    const text=JSON.stringify(data.messages);
    const answer=text.includes('opened records')?'Evidence read':JSON.stringify(text.includes('Are notes reliable')?test.answers:test.cards.filter(c=>!test.answers.includes(c.id)).map(c=>c.id));
    res.writeHead(200,{'content-type':'text/event-stream'});
    for (const delta of [{role:'assistant',content:answer},{}]) res.write('data: '+JSON.stringify({
      id:'chatcmpl-1',object:'chat.completion.chunk',created:1,model:data.model,
      choices:[{index:0,delta,finish_reason:delta.role?null:'stop'}],
    })+'\n\n');
    res.write('data: '+JSON.stringify({choices:[],usage:{prompt_tokens:400,completion_tokens:12,total_tokens:412}})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  t.after(()=>{server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  writeFileSync(join(dir,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'echo'}]}}}));
  const local=opts=>rpcServer({...opts,cwd:dir,agentDir:dir,env:{HOME:dir}});
  const arms=await Promise.all(['blind','excerpt'].map(mode=>evaluate(test,mode,'fixture/echo',local)));
  assert.deepEqual(arms.map(a=>a.hits),[0,2]);
  assert.equal(requests.length,4);
  for (const arm of arms) {assert.equal(arm.input,800);assert.equal(arm.output,24);assert.equal(arm.reply,'Evidence read');}
  for(const q of requests){
    assert.ok(!q.tools?.length);
    const data=JSON.stringify(q.messages);
    assert.doesNotMatch(data,/FUTURE ANSWER|1002|1004|BLANK_THREAD|AGENTS.md/);
    assert.equal(data.includes('END_A'),data.includes('opened records')&&data.includes('Are notes reliable'));
  }
});
