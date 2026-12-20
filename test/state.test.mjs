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
    assert.deepEqual(Object.keys(tools),['context_inspect','context_release','context_retrieve','switch_model']);
    assert.ok(!fixture('worker').tools.switch_model);
    assert.deepEqual(Object.keys(hooks).sort(),['before_agent_start','context','session_start','turn_end']);
    assert.equal(hooks.context({messages:[]}),undefined);
  });
  test('meter is hidden, bounded and prompt-only; no words or bookkeeping in the original', () => {
    const {hooks,ctx,branch} = fixture();
    assert.equal(hooks.before_agent_start({messageType:'custom'}, ctx), undefined);
    ctx.getContextUsage = () => ({tokens:51000});
    ctx.model = {contextWindow:272000};
    const past = {type:'custom',customType:'state-index',data:{id:'old'}};
    branch.push(past,past);
    const {message} = hooks.before_agent_start({messageType:'user'},ctx);
    assert.equal(message.display,false);
    assert.equal(message.content, '[State before prompt: ~51000/272000 tokens · 1 active turns · 1 indexed]');
    assert.equal(branch[1].message.content,'Noah said this');
  });
  test('handoff refuses unknown, unscoped, oversized, mixed-batch and image-incompatible requests', async () => {
    const {ctx,branch,tools} = fixture();
    const target = {id:'beta',provider:'test',contextWindow:100000, input:['text']};
    ctx.model = {id:'alpha',provider:'test'};
    ctx.modelRegistry = {getAvailable: () => [target]};
    ctx.getContextUsage = () => ({tokens:97000});
    const args = {target:'test/beta'};
    const run = p => tools.switch_model.execute('move',p,undefined,undefined,ctx);
    assert.match((await run({query:'BETA'})).content[0].text,/aim below 80000/);
    await assert.rejects(run({target:'just-beta'}), /in-scope/);
    ctx.scopedModels = [{model:ctx.model}];
    await assert.rejects(run(args), /in-scope/);
    ctx.scopedModels = [];
    const calls = [{type:'toolCall',name:'switch_model',id:'move'}, {type:'toolCall',name:'context_release',id:'other'}];
    branch.push(msg('next','assistant',{content:calls}));
    await assert.rejects(run(args), /alone/);
    calls.pop();
    await assert.rejects(run(args), /target budget 80000/);
    ctx.getContextUsage = () => ({tokens:5500});
    await assert.rejects(run(args), /text-only/);
  });
  test('bounded index ranks visible text without reproducing private content', async () => {
    const {exec} = fixture();
    const list = (await exec('inspect',{view:'releasable',limit:1})).content[0].text;
    assert.match(list,/2 matches; next offset 1/);
    assert.match(list,/id=other .* bash/);
    const all = (await exec('inspect',{})).content[0].text;
    assert.doesNotMatch(all,/private|Noah|original|in flight|other output|supersecret/);
    assert.match(all,/id=out .* read .*1img can release · demo\.txt/);
    assert.match(all,/id=other .* bash .*can release · echo/);
    assert.match(all,/id=sibling .* bash .*protected/);
    const filtered = (await exec('inspect',{tool:'read',contains:'demo.txt'})).content[0].text;
    assert.match(filtered,/1 matches/);
    assert.doesNotMatch(filtered,/id=other/);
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
  test('whole-turn release: indexes on drop, keeps strict user/assistant alternation, drops to 0 tokens, and stays retrievable', async () => {
    const { tools, hooks } = fixture();
    const branch = [
      msg('sys', 'system', { sections: { prompt: 'sys' } }),
      msg('u1', 'user', { content: 'Build the rocket engine' }),
      msg('a1', 'assistant', { content: [
        { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'sig1' },
        { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: '/src/rocket.js' } },
      ], stopReason: 'toolUse' }),
      msg('r1', 'toolResult', { toolCallId: 'tc1', toolName: 'read', content: [text('ROCKET_CODE'), image] }),
      msg('a2', 'assistant', { content: [{ type: 'text', text: 'Rocket engine is ready.' }], stopReason: 'stop' }),
      msg('u2', 'user', { content: 'Now let us talk about dinner' }),
      msg('a3', 'assistant', { content: [{ type: 'toolCall', id: 'tc2', name: 'context_inspect', arguments: { view: 'turns' } }], stopReason: 'toolUse' }),
    ];
    const applyEdits = () => {
      const edits = new Map();
      for (const e of branch) if (e.type === 'context_edit') edits.set(e.targetId, e);
      return branch.filter(e => e.type === 'message').flatMap(e => {
        const ed = edits.get(e.id);
        if (ed) {
          if (ed.replacement === null) return [];
          const c = ed.replacement.content;
          return [{ sourceEntry: e, messages: [{ ...e.message, content: Array.isArray(c) ? c : [text(c)] }] }];
        }
        return [{ sourceEntry: e, messages: [e.message] }];
      });
    };
    const ctx = { getContextUsage: () => null, sessionManager: { getBranch: () => branch, buildSessionProjection: () => ({ entries: applyEdits() }) } };
    const exec = (name, args) => tools['context_' + name].execute('call', args, undefined, undefined, ctx);
    const applyTurnEnd = intent => {
      const out = hooks.turn_end({ outcome: 'completed', entries: [], toolResults: [{ toolName: 'context_release', ...intent }] }, ctx);
      for (const entry of out?.entries ?? []) {
        if (entry.type === 'context_edit' && entry.targetId !== 'u1' && entry.replacement && typeof entry.replacement.content === 'string') {
          branch.push({ ...entry, id: `ed_${branch.length}`, replacement: { content: [text(entry.replacement.content)] } });
        } else {
          branch.push({ ...entry, id: `ed_${branch.length}` });
        }
      }
      return out?.entries ?? [];
    };

    // view=turns lists u1 as releasable and u2 as current (protected), without leaking prompt text.
    const turnsList = (await exec('inspect', { view: 'turns' })).content[0].text;
    assert.match(turnsList, /id=u1 \(turn #1\) .*can release · read/);
    assert.match(turnsList, /id=u2 \(turn #2\) .*current/);
    assert.doesNotMatch(turnsList, /Build the rocket|dinner|ROCKET_CODE|private reasoning/);

    // Cannot release current turn or drop a lone toolResult.
    await assert.rejects(exec('release', { ids: ['u2'] }), /not a releasable completed turn/);
    await assert.rejects(exec('release', { ids: ['r1'], drop: true }), /orphans its call/);

    // Shelve u1 with an index note: writes state-index + strict user/assistant receipt pair + omits a1 & r1.
    const shelveIntent = await exec('release', { ids: ['u1'], note: 'Rocket engine built and verified' });
    const shelvedDrafts = applyTurnEnd(shelveIntent);
    assert.equal(shelvedDrafts[0].type, 'custom');
    assert.equal(shelvedDrafts[0].customType, 'state-index');
    assert.equal(shelvedDrafts[0].data.note, 'Rocket engine built and verified');
    const afterShelve = applyEdits().filter(r => r.sourceEntry.id !== 'sys');
    assert.deepEqual(afterShelve.map(r => [r.sourceEntry.id, r.messages[0].role]), [
      ['u1', 'user'], ['a2', 'assistant'], ['u2', 'user'], ['a3', 'assistant'],
    ]);
    assert.match(afterShelve[0].messages[0].content[0].text, /\[Released: context_retrieve u1 · turn .* · Rocket engine built and verified\]/);
    assert.equal(afterShelve[1].messages[0].content[0].text, '[Shelved — context_retrieve u1]');

    const shelved = (await exec('inspect',{view:'released'})).content[0].text;
    assert.match(shelved,/turn · shelved/);
    assert.doesNotMatch(shelved,/Build the rocket/);
    assert.match(shelved,/rocket\.js/);
    assert.match((await exec('inspect',{view:'turns'})).content[0].text,/shelved \(can drop\)/);
    // Drop u1 to LITERAL 0 tokens in projection — still indexed in view=released and retrievable verbatim!
    const dropIntent = await exec('release', { ids: ['u1'], drop: true });
    applyTurnEnd(dropIntent);
    const afterDrop = applyEdits().filter(r => r.sourceEntry.id !== 'sys');
    assert.deepEqual(afterDrop.map(r => r.sourceEntry.id), ['u2', 'a3']);
    const relList = (await exec('inspect', { view: 'released', contains: 'Rocket engine' })).content[0].text;
    assert.match(relList, /id=u1 .* turn#u1 .*turn · dropped · Rocket engine built and verified/);

    // A bad shared note must not obscure the original question.
    branch.findLast(e => e.customType === 'state-index').data.note = 'Dinner plans';
    const hit = (await exec('inspect', {view:'released', contains:'BUILD THE ROCKET', excerpts:true})).content[0].text;
    assert.match(hit, /Dinner plans .*past input: "Build the rocket engine"/);
    assert.doesNotMatch(hit, /ROCKET_CODE|private reasoning/);
    // Retrieve whole dropped turn + retrieve raw toolResult & image from inside the dropped turn!
    const backTurn = (await exec('retrieve', { id: 'u1' })).content[0].text;
    assert.match(backTurn, /USER:\nBuild the rocket engine/);
    assert.match(backTurn, /ASSISTANT:\nRocket engine is ready\./);
    assert.match(backTurn, /toolResult r1 · read/);
    const backTool = (await exec('retrieve', { id: 'r1' })).content[0].text;
    assert.match(backTool, /ROCKET_CODE/);
    assert.deepEqual((await exec('retrieve', { id: 'r1', image: 0 })).content[1], image);
  });
});
