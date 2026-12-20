import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import piExt from '../harness/state.mjs';

describe('State workbench', () => {
  const text = text => ({ type: 'text', text });
  const msg = (id, role, extras = {}) => ({ type: 'message', id, message: { role, content: [], ...extras } });
  const result = (id, toolName, content, extras) => msg(id, 'toolResult', { toolCallId: 'call_' + id, toolName, content, ...extras });
  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' };
  function fixture(thread = 'one') {
    const tools = {}, hooks = {};
    const saved = process.env.BLANK_THREAD;
    try {
      process.env.BLANK_THREAD = thread;
      piExt({ registerTool: t => tools[t.name] = t, on: (name, fn) => hooks[name] = fn });
    } finally {
      if (saved == null) delete process.env.BLANK_THREAD; else process.env.BLANK_THREAD = saved;
    }
    const branch = [
      msg('sys', 'system', { sections: { prompt: 'no private system text' } }),
      msg('ask', 'user', {content:'Noah said this'}),
      msg('act', 'assistant', {content:[
        {type:'thinking',thinking:'private thinking'},
        {type:'toolCall',id:'call_out',name:'read',arguments:{path:'/work/demo.txt',key:'private args'}},
        {type:'toolCall',id:'call_other',name:'bash',arguments:{command:'echo --token supersecret'}},
      ]}),
      result('out', 'read', [text('payload🙂'), image, text(' original')], {details:{key:'private details'}}),
      result('other', 'bash', [text('other output '.repeat(100))]),
      msg('now', 'assistant'),
      result('sibling','bash',[text('still in flight')]),
    ];
    const ctx = { getContextUsage: () => null, sessionManager: {
      getBranch: () => branch,
      buildSessionProjection: () => ({entries:branch.filter(e=>e.type==='message').map(e=>({sourceEntry:e,messages:[e.message]}))}),
    }};
    const exec = (name, args) => tools['context_'+name].execute('call',args,undefined,undefined,ctx);
    const end = (results, entries = [], outcome = 'completed') => hooks.turn_end({
      outcome, entries, toolResults: results.map(r=>({toolName:'context_release', ...r})),
    },ctx)?.entries;
    return { branch, ctx, tools, hooks, exec, end };
  }
  test('Blank only, no prescribed notes, extra requests or compaction hook', () => {
    assert.deepEqual(fixture('').tools,{});
    assert.deepEqual(fixture('../x').hooks,{});
    const { tools, hooks } = fixture();
    assert.deepEqual(Object.keys(tools),['context_inspect','context_release','context_retrieve']);
    assert.deepEqual(Object.keys(hooks).sort(),['context','session_start','turn_end']);
    assert.equal(hooks.context({messages:[]}),undefined);
  });
  test('bounded index ranks visible text without reproducing private content', async () => {
    const {exec} = fixture();
    const list = (await exec('inspect',{view:'releasable',limit:1})).content[0].text;
    assert.match(list,/2 matches; next offset 1/);
    assert.match(list,/other bash/);
    const all = (await exec('inspect',{})).content[0].text;
    assert.doesNotMatch(all,/private|Noah|original|in flight|other output|supersecret/);
    assert.match(all,/out read .*1img can release · demo\.txt/);
    assert.match(all,/other bash .*can release · echo/);
    assert.match(all,/sibling bash .*protected/);
    const filtered = (await exec('inspect',{tool:'read',contains:'demo.txt'})).content[0].text;
    assert.match(filtered,/1 matches/);
    assert.doesNotMatch(filtered,/other bash/);
    assert.match((await exec('inspect',{contains:'payload'})).content[0].text,/1 matches/);
    assert.match((await exec('inspect',{contains:'private'})).content[0].text,/0 matches/);
  });
  test('protected ids reject the whole batch; duplicates, conflicts and aborted requests are safe', async () => {
    const {exec, end, branch} = fixture();
    for (const bad of ['ask','now','act','sys','sibling','unknown']) {
      await assert.rejects(exec('release',{ids:['out',bad]}),/not a releasable/);
    }
    const intent = await exec('release',{ids:['out','other','out'],note:'all tests passed'});
    assert.equal(end([intent],[],'aborted'),undefined);
    assert.equal(end([{...intent,isError:true}]),undefined);
    assert.equal(end([]),undefined);
    const earlier = {type:'context_edit',targetId:'other',replacement:null};
    const edits = end([intent,intent],[earlier]);
    assert.equal(edits.length,2);
    assert.equal(edits[0],earlier);
    assert.equal(edits[1].targetId,'out');
    assert.equal(edits[1].replacement.content,'[Released: context_retrieve out · read ~5 tok +1img · all tests passed]');
    branch.push(earlier);
    await assert.rejects(exec('release',{ids:['other']}),/not a releasable/);
    await assert.rejects(exec('retrieve',{id:'other'}),/No such released/);
  });
  test('retrieve is paged, preserves images, supports legacy receipts, never follows unverified text or crosses branches', async () => {
    const {end,exec,branch} = fixture();
    await assert.rejects(exec('retrieve',{id:'out'}),/No such released/);
    const [draft] = end([await exec('release',{ids:['out']})]);
    assert.equal(draft.replacement.content,'[Released: context_retrieve out · read ~5 tok +1img · demo.txt]');
    branch.push({...draft,id:'edit',replacement:{content:[text(draft.replacement.content)]}});
    // Legacy minimal receipt on another entry stays recognized and retrievable.
    branch.push({type:'context_edit',id:'legacyEdit',targetId:'other',replacement:{content:[text('[Released: context_retrieve other]')]}});
    assert.match((await exec('retrieve',{id:'other',limit:12})).content[0].text,/other output/);
    const repeat = await exec('release',{ids:['out']});
    assert.deepEqual(repeat.details.targets,[]);
    const retrieved = await exec('retrieve',{id:'out',limit:8});
    assert.ok(retrieved.content[0].text.endsWith('payload🙂'));
    assert.ok((await exec('retrieve',{id:'out',offset:9})).content[0].text.endsWith(' original'));
    assert.deepEqual((await exec('retrieve',{id:'out',image:0})).content[1],image);
    await assert.rejects(exec('retrieve',{id:'out',image:1}),/No image/);
    branch.push(result('copy','context_retrieve',retrieved.content,{details:retrieved.details}),msg('later','assistant'));
    const [copy] = end([await exec('release',{ids:['copy']})]);
    assert.equal(copy.replacement.content,draft.replacement.content);
    branch.splice(3,1);
    await assert.rejects(exec('retrieve',{id:'out'}),/No such released/);
  });
});
