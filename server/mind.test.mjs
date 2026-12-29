// The mind across a restart: nothing he said is asked twice, no answer is lost, and a helper's result still arrives.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { empty, front, unread } from '../core/state.mjs'
import { record } from './log.mjs'
import { mind } from './mind.mjs'
import { recall } from './recall.mjs'
import { whyBroken } from './pi/fault.mjs'
import { DatabaseSync } from 'node:sqlite'

async function until(check) {
  for (let i = 0; i < 500; i++) { const hit = check(); if (hit) return hit; await wait(10) }
  throw Error('timeout ' + check)
}
function bench(t) {
  const home = mkdtempSync(join(tmpdir(),'mind-')), dir = join(home,'threads/one'), log = join(dir,'log.jsonl')
  mkdirSync(dir,{recursive:true})
  writeFileSync(log,'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  let on
  const start = () => {
    const store = record(dir,() => ({state:empty,words:new Map(),targets:new Map()}))
    return on = {store,brain:mind(home,store,() => false,() => {}),
      rows:type => store.events.filter(e => e.type === type),
      say(text) { const row = store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]}); on.brain.submit(row); return row }}
  }
  const stop = async () => { const was = on; on = null; await was?.brain.close(); was?.store.close() }
  t.after(async () => { await stop(); rmSync(home,{recursive:true,force:true}) })
  return {start,stop,log,home}
}
const ended = (it,n) => until(() => it.rows('turn.ended').length >= n)
const texts = it => it.rows('message').map(e => e.text)

test('a helper cut off by a restart brings its result to the conversation, once',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/worker')
  await until(() => it.rows('worker.started').length)
  await b.stop()
  it = b.start()
  const result = await until(() => it.rows('prompt').find(e => e.from === 'agent'))
  assert.equal(result.worker.status,'done')
  assert.match(result.blocks[0].text,/Checked in the local preview\.$/)
  await until(() => it.rows('turn.ended').some(e => e.previewPrompt === result.seq))
  // Only the answer to his own words is shown before the rest.
  assert.deepEqual(it.rows('message').map(e => Boolean(e.core[0].answer)),[true,false])
  assert.equal(it.brain.work.size,0)
  await b.stop()
  it = b.start()
  await wait(300)
  assert.equal(it.rows('prompt').filter(e => e.from === 'agent').length,1)
})

test('an answer the record missed is written down, and the question is not asked again',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('hello')
  await ended(it,1)
  const before = texts(it)
  it.say('/card')
  await ended(it,2)
  const all = texts(it)
  await b.stop()
  // The computer died after the engine stored the second turn, before the record had anything of it but the prompt.
  const lines = readFileSync(b.log,'utf8').trimEnd().split('\n'), at = lines.findLastIndex(l => JSON.parse(l).type === 'prompt')
  for (const cut of [at + 1,lines.findLastIndex(l => JSON.parse(l).type === 'message') + 1]) {
    writeFileSync(b.log,lines.slice(0,cut).join('\n') + '\n')
    it = b.start()
    await ended(it,2)
    assert.equal(it.rows('turn.ended').at(-1).reason,'done')
    assert.equal(texts(it).filter(x => x === 'Card saved.').length,1)
    assert.equal(texts(it)[0],before[0])
    assert.ok(texts(it).length <= all.length)
    await b.stop()
  }
})

test('new words after a crash are heard too, in one turn',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('one')
  await ended(it,1)
  await b.stop()
  it = b.start()
  const two = it.say('two'), three = it.say('three')
  await ended(it,2)
  await wait(300)
  assert.deepEqual(it.rows('turn.ended').map(e => [e.reason,e.answers]).at(-1),['done',[two.seq,three.seq]])
  assert.equal(it.rows('turn.ended').length,2)
  await b.stop()
  const said = transcript(b.home).join('\n')
  for (const word of ['two','three']) assert.match(said,new RegExp(`("|n)${word}\\\\*"`))
})

test('every model was out when it stopped: the answer is asked for after the reset, by itself, once',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('one')
  await ended(it,1)
  it.store.commit({type:'turn.ended',reason:'limit',resets:Date.now() - 29500,previewPrompt:0})
  await b.stop()
  it = b.start()
  assert.equal(it.rows('prompt').length,1)
  await ended(it,3)
  assert.equal(it.rows('prompt').at(-1).from,'limit')
  await b.stop()
  it = b.start()
  await wait(600)
  assert.equal(it.rows('prompt').length,2)
})

const waits = (it,kind) => until(() => [...it.brain.waiting.values()].find(w => w.kind === kind))
const from = {device:'d',ref:'d/x'}

test('a question about a command outlasts a restart, the first answer counts, and a second is harmless',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/allow')
  const { since, ...asked } = await waits(it,'allow')
  assert.deepEqual({...asked,id:null},{id:null,kind:'allow',text:'blank wants to run a command. It deletes a whole folder for good.',
    detail:'rm -rf ./not-in-the-preview',until:null,choices:[{id:'Allow',name:'Allow'},{id:'Deny',name:'Deny'}],helper:undefined})
  await b.stop()
  it = b.start()
  assert.equal(it.brain.waiting.get(asked.id).since,since,'there before the engine is open')
  await assert.rejects(it.brain.choose(asked.id,'Maybe',from),RangeError)
  await Promise.all([it.brain.choose(asked.id,'Deny',from),it.brain.choose(asked.id,'Allow',{...from,ref:'d/y'})])
  await ended(it,1)
  assert.equal(it.rows('choice.asked').length,1)
  assert.deepEqual(it.rows('choice.made').map(r => [r.choice,r.ref]),[['Deny','d/x']])
  assert.equal(it.brain.waiting.size,0)
  assert.equal(it.rows('tool.ended').at(-1).status,'error')
  await it.brain.choose('allow-999','Allow',from)
})

test('at a limit the question outlasts a restart, and the model he picks answers at once and stays',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/limit')
  const w = await waits(it,'model')
  assert.match(w.text,/^Preview one cannot answer right now, back .* Your messages are kept and will be answered /)
  assert.ok(w.until > Date.now() + 3000000)
  assert.deepEqual(w.choices.map(c => c.id),['faux/faux-2'])
  await ended(it,1)
  await b.stop()
  it = b.start()
  assert.ok(it.brain.waiting.has(w.id))
  await it.brain.choose(w.id,'faux/faux-2',from)
  await ended(it,2)
  assert.equal(it.rows('turn.ended').at(-1).reason,'done')
  assert.equal(it.rows('prompt').at(-1).from,'limit')
  assert.equal(it.brain.waiting.size,0)
  await b.stop()
  it = b.start()
  await until(() => it.rows('engine.started').length === 3)
  assert.equal(it.rows('engine.started').at(-1).model,'faux/faux-2')
  await wait(100)
  assert.equal(it.rows('prompt').length,2)
})

test('new words at a limit take its question away',async t => {
  const it = bench(t).start()
  it.say('/limit')
  await waits(it,'model')
  it.say('hello')
  await ended(it,2)
  assert.equal(it.brain.waiting.size,0)
  assert.equal(it.rows('turn.ended').at(-1).reason,'done')
})

test('a store that is gone: he is told, his words are kept, nothing is made, and it goes on once it is back',async t => {
  const b = bench(t), dir = join(b.home,'pi-durable'), away = join(b.home,'away')
  let it = b.start()
  it.say('one')
  await ended(it,1)
  await b.stop()
  renameSync(dir,away)
  it = b.start()
  const w = await waits(it,'start')
  assert.match(w.text,/^blank cannot start\. The file with its conversation, .* is missing\. Nothing was changed\./)
  it.say('two')
  await assert.rejects(it.brain.choose('start','again',from),/is missing/)
  assert.throws(() => readFileSync(join(dir,'one.sqlite')),/ENOENT/)
  assert.equal(it.rows('turn.ended').length,1)
  assert.ok(it.brain.waiting.has('start'))
  renameSync(away,dir)
  await it.brain.choose('start','again',from)
  await ended(it,2)
  assert.equal(it.brain.waiting.size,0)
  assert.equal(it.rows('turn.ended').at(-1).reason,'done')
})

test('a record with a conversation and no store begins anew only when asked by name',async t => {
  const b = bench(t)
  writeFileSync(b.log,JSON.stringify({type:'message',role:'assistant',text:'old',seq:1,t:1}) + '\n')
  let it = b.start()
  await waits(it,'start')
  await b.stop()
  process.env.BLANK_FRESH = '1'
  t.after(() => { delete process.env.BLANK_FRESH })
  it = b.start()
  await until(() => it.rows('engine.started').length)
  assert.equal(it.brain.waiting.size,0)
})

test('the mind stops a helper: it hears what was finished, once, also after a restart',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/long')
  await ended(it,1)
  const { id } = it.rows('worker.started')[0]
  assert.ok(it.brain.work.has(id))
  it.say('/stop ' + id)
  await ended(it,2)
  assert.equal(it.rows('tool.ended').at(-1).status,'ok')
  assert.equal(it.rows('worker.ended')[0].worker.status,'stopped')
  assert.equal(it.brain.work.size,0)
  it.say('/stop ' + id)
  await ended(it,3)
  assert.equal(it.rows('tool.ended').at(-1).status,'error')
  await b.stop()
  it = b.start()
  await wait(200)
  assert.equal(it.rows('prompt').filter(e => e.from === 'agent').length,0)
  assert.equal(it.brain.work.size,0)
})

// Everything the conversation holds, as text.
const transcript = home => {
  const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true})
  try { return db.prepare('SELECT * FROM entries ORDER BY id').all().map(r => JSON.stringify(r)) } finally { db.close() }
}

test('a turn that broke off waits for him over a restart; Try again answers the same words once, from any number of windows',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/error')
  const w = await waits(it,'error')
  assert.equal(w.text,'What you said has no answer. Something went wrong while answering.')
  assert.equal(w.detail,'/error')
  assert.deepEqual(w.choices,[{id:'again',name:'Try again'}])
  await ended(it,1)
  await wait(200)
  assert.equal(it.rows('prompt').length,1,'nothing is tried again by itself')
  await b.stop()
  it = b.start()
  assert.ok(it.brain.waiting.has(w.id))
  await Promise.all(['a','b','c'].map(ref => it.brain.choose(w.id,'again',{device:ref,ref})))
  await ended(it,2)
  await it.brain.choose(w.id,'again',from)
  await wait(200)
  assert.deepEqual(it.rows('prompt').map(p => p.from),['page','again'])
  assert.deepEqual(it.rows('choice.made').map(r => r.ref),['a'])
  assert.equal(texts(it).filter(x => x === 'Answered after trying again.').length,1)
  assert.equal(it.rows('tool.started').length,1,'what was done is not done again')
  assert.equal(it.brain.waiting.size,0)
  await b.stop()
  const all = transcript(b.home)
  assert.equal(all.filter(e => e.includes('atInput') && e.includes('/error')).length,1,'his words are there once')
  const at = all.findIndex(e => e.includes('already happened; do not repeat'))
  assert.ok(all.findIndex(e => e.includes('pi.tool-result') && e.includes('done once')) < at,'the mind is told what was done')
  it = b.start()
  await wait(200)
  assert.equal(it.brain.waiting.size,0)
  assert.equal(it.rows('prompt').length,2)
})

test('something new takes a broken turn away, and the mind knows of the words before it',async t => {
  const b = bench(t), it = b.start()
  it.say('/error')
  await waits(it,'error')
  await ended(it,1)
  it.say('/error')
  await ended(it,2)
  assert.deepEqual([...it.brain.waiting.values()].map(w => w.detail),['/error\n\n/error'])
  it.say('hello')
  await ended(it,3)
  assert.equal(it.brain.waiting.size,0)
  await b.stop()
  assert.ok(transcript(b.home).some(e => e.includes('earlierWithoutAnswer')))
})

test('the answer to Try again waits, on Home and anywhere else',async t => {
  const b = bench(t), it = b.start(), device = 'd'
  const ui = e => it.store.commit({type:'ui',device},[{device,...e}]), win = () => it.store.state.devices.find(w => w.device === device)
  const paint = () => ui({type:'report',visit:win().visit,id:'r' + it.store.seq,top:front(it.store.state,device)})
  ui({type:'join'})
  paint()
  for (const [n,home] of [[1,true],[2,false]]) {
    it.say('/error')
    const w = await until(() => [...it.brain.waiting.values()].find(w => w.kind === 'error'))
    if (!home) { const c = it.store.state.cards[0]; ui({type:'open',key:c.key,v:c.versions.at(-1).v,by:'user',visit:win().visit,id:'o'}); paint() }
    const cards = it.store.state.cards.length, at = front(it.store.state,device)
    await it.brain.choose(w.id,'again',{device,ref:'c' + n})
    await until(() => it.store.state.cards.length > cards)
    await wait(30)
    const now = front(it.store.state,device)
    assert.deepEqual(now,at)
    assert.ok(unread(it.store.state).length)
  }
})

test('words that never reached the store are answered by Try again too',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('one')
  await ended(it,1)
  const { seq } = it.store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text:'LOST-WORDS'}]})
  it.store.commit({type:'choice.asked',id:'error-x',kind:'error',text:'x',detail:'LOST-WORDS',until:null,choices:[{id:'again',name:'Try again'}]})
  it.store.commit({type:'turn.ended',reason:'error',error:'x',previewPrompt:seq})
  await b.stop()
  it = b.start()
  await it.brain.choose('error-x','again',from)
  await ended(it,3)
  await b.stop()
  const all = transcript(b.home), at = all.map((e,i) => e.includes('LOST-WORDS') ? i : -1).filter(i => i >= 0)
  assert.equal(at.length,1)
  assert.ok(at[0] < all.findIndex(e => e.includes('do not repeat')))
})

test('he never reads the raw fault',() => {
  for (const [raw,said] of [['Error: connect ECONNREFUSED 10.0.0.1:443\n    at /home/x/a.mjs:3:1',/connection/],['401 {"key":"sk-abcdefghijklmnopqrstuv"}',/sign-in/],
    ['The file with its conversation, pi-durable/one.sqlite, is missing.',/store/],['503 upstream',/service/],['Unknown system error -122: Unknown system error -122, write',/no room for temporary files/],['prompt is too long: 1200000 tokens',/too large/],[undefined,/^Something went wrong/],['x at /etc/passwd',/^Something went wrong/]]) {
    assert.match(whyBroken(raw),said)
    assert.doesNotMatch(whyBroken(raw),/[\/\\{}]|sk-|\d/)
  }
})

test('a thing at a new address stays the same thing: its id and old addresses are kept, and its failure is gone',async t => {
  const b = bench(t)
  let it = b.start()
  it.store.commit({type:'ui',device:'d'},[{type:'join',device:'d'}])
  it.say('/game')
  await ended(it,1)
  const [{ key, target }] = it.store.state.cards, card = () => it.store.state.cards.find(c => c.key === key)
  it.store.commit({type:'ui',device:'d'},[{type:'fail',device:'d',visit:it.store.state.devices[0].visit,code:'load'}])
  assert.equal(card().failed,'load')
  it.say(`/moved ${key} http://127.0.0.1:9/new`)
  await ended(it,2)
  await b.stop()
  for (const again of [0,1]) {
    it = b.start()
    assert.equal(card().target,target)
    assert.equal(card().failed,undefined)
    assert.deepEqual(it.store.catalog.targets.get(target).addresses,['http://127.0.0.1:9/new','preview'])
    assert.equal(it.store.catalog.targets.size,1)
    if (!again) await b.stop()
  }
  it.say('/moved nothing-here http://127.0.0.1:9/new')
  await ended(it,3)
  assert.equal(it.rows('tool.ended').at(-1).status,'error')
})

test('what he is shown gets a card of its own, is kept, and is written once: closing words make no card',async t => {
  const b = bench(t), file = join(b.home,'a drawing.png')
  writeFileSync(file,'not really a picture')
  writeFileSync(join(b.home,'made.html'),'<p>hello')
  let it = b.start()
  it.say('/show made.html')
  await ended(it,1)
  const [row] = it.rows('shown'), [e] = row.core
  assert.equal(readFileSync(join(b.home,'threads/one/shown/page-' + row.seq + '.html'),'utf8'),'<p>hello')
  const card = () => it.store.state.cards.find(c => c.key === e.key)
  assert.deepEqual([card().target,card().made,card().versions.length],[row.targetInfo.id,false,1])
  assert.equal(it.store.catalog.words.get(card().versions[0].v).text,'This is what I made.')
  assert.equal(it.store.state.cards.length,1)
  // A picture's copy outlives the picture, also over a restart. One that is not there says so and leaves no card.
  renameSync(file,join(b.home,'a.png'))
  it.say('/show a.png')
  await ended(it,2)
  const picture = it.rows('shown')[1]
  rmSync(join(b.home,'a.png'))
  assert.equal(readFileSync(join(b.home,'threads/one/shown',picture.kept),'utf8'),'not really a picture')
  assert.equal(picture.targetInfo.cover,picture.seq)
  it.say('/show gone.png')
  await ended(it,3)
  assert.equal(it.rows('shown').length,2)
  await b.stop()
  it = b.start()
  assert.equal(it.store.catalog.targets.get(picture.targetInfo.id).kind,'image')
})

const deals = it => unread(it.store.state).map(c => c.key)
const said = (it,key) => it.store.catalog.words.get(it.store.state.cards.find(c => c.key === key).versions.at(-1).v).text

test('an answer that repeats a card of the same turn makes no second one, and the same words in another turn do',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/same')
  await ended(it,1)
  assert.deepEqual(it.store.state.cards.map(c => c.versions.length),[1])
  assert.deepEqual(it.rows('message').map(r => [r.text.trim(),Boolean(r.interim),Boolean(r.core)]),[['Said twice.',false,true],['Said twice.',true,false]])
  it.say('/same')
  await ended(it,2)
  it.say('hello')
  await ended(it,3)
  it.say('hello')
  await ended(it,4)
  const all = deals(it)
  assert.equal(all.length,4)
  await b.stop()
  it = b.start()
  assert.deepEqual(deals(it),all)
})

test('three things and then the answer wait as they were made, and none opens by itself on Home',async t => {
  const b = bench(t), device = 'd'
  for (const name of ['1.html','2.html','3.html']) writeFileSync(join(b.home,name),'<p>' + name)
  let it = b.start()
  const at = () => { const { visit } = it.store.state.devices[0]; return {visit,at:{device,visit,top:front(it.store.state,device)}} }
  const say = (text,more) => it.brain.submit(it.store.commit({type:'prompt',from:'page',device,blocks:[{type:'text',text}],...more},[{type:'prompt',device}]))
  it.store.commit({type:'ui',device},[{type:'join',device}])
  say('/show 1.html 2.html 3.html',at())
  await ended(it,1)
  const three = it.rows('shown').map(r => r.core[0].key)
  assert.deepEqual(deals(it),three)
  assert.equal(said(it,three[2]),'This is what I made.')
  assert.equal(front(it.store.state,device).view,'home')
  // The next turn's only card is the answer and comes before them. Words of his that still wait make an answer one of the rest.
  say('hello')
  await ended(it,2)
  const answer = it.store.state.cards[0].key
  assert.deepEqual(deals(it),[answer,...three])
  say('one')
  await ended(it,3)
  say('two')
  await ended(it,4)
  const [two,one] = it.store.state.cards.map(c => c.key)
  assert.deepEqual(deals(it),[two,...three,answer,one])
  await b.stop()
  it = b.start()
  assert.deepEqual(deals(it),[two,...three,answer,one])
})

test('words that come to what he has already watched do not bring it back; a rewrite does',async t => {
  const b = bench(t), device = 'd'
  writeFileSync(join(b.home,'silk.html'),'<p>silk')
  let it = b.start()
  const ui = e => it.store.commit({type:'ui',device},[{device,...e}]), visit = () => it.store.state.devices[0].visit
  ui({type:'join'})
  it.say('/show-slowly silk.html')
  const { key, v } = (await until(() => it.rows('shown')[0])).core[0]
  ui({type:'open',key,v,by:'user',stage:true,visit:visit(),id:'o'})
  ui({type:'report',visit:visit(),id:'r',top:front(it.store.state,device)})
  assert.equal(it.rows('turn.ended').length,0)
  await ended(it,1)
  assert.equal(said(it,key),'This is what I made.')
  assert.deepEqual(deals(it),[])
  await b.stop()
  it = b.start()
  assert.deepEqual(deals(it),[])
  const { project, target, made, versions } = it.store.state.cards[0], next = it.store.seq + ':0'
  it.store.commit({type:'message',role:'assistant',text:'Changed.',cards:[{key,at:[0,8]}]},[{type:'put',key,project,target,made,base:versions.at(-1).v,v:next}])
  assert.deepEqual(deals(it),[key])
})

for (const without of [false,true]) test('the record is found by his words, in this conversation and those before it, and read whole' + (without ? ', also without ripgrep' : ''),async t => {
  if (without) { const path = process.env.PATH; process.env.PATH = '/nonexistent'; t.after(() => { process.env.PATH = path }) }
  const b = bench(t), old = join(b.home,'threads/before-one')
  mkdirSync(old,{recursive:true})
  writeFileSync(join(old,'log.jsonl'),[{type:'prompt',from:'page',t:Date.UTC(2026,9,1),blocks:[{type:'text',text:'The lighthouse should be the blue one.'}]},
    {type:'message',role:'assistant',t:Date.UTC(2026,9,2),text:'A lighthouse it is.'}].map(e => JSON.stringify(e)).join('\n') + '\n')
  const it = b.start(), look = recall(b.home,it.store)
  it.say('I don’t want the lighthouse red')
  it.say('/card')
  await ended(it,2)
  const found = await look({find:"don't lighthouse"})
  assert.match(found,/^3 found, best first\.\n\n/)
  assert.match(await look({find:'\"want the lighthouse\"'}),/^1 found, best first\.\n\n#2 .* he said: I don’t want the lighthouse red$/)
  assert.match(await look({find:'\"green lighthouse\"'}),/none with the exact phrase/)
  const all = await look({find:'lighthouse'})
  assert.ok(['red','blue one','it is'].every(x => all.includes(x)),'this conversation and those before it')
  assert.match(await look({find:'lighthouses'}),/^3 found/,'another form of the word')
  assert.match(await look({find:'"it is"'}),/^1 found[^]*A lighthouse it is/,'small words alone')
  assert.equal((await look({find:'lighthouse',his:true})).split(' he said').length,3)
  assert.match(await look({thread:'before-one',line:1,around:1}),/blue one\.\n\nbefore-one #2 .* blank:\nA lighthouse it is\.$/)
  const key = it.store.state.cards.find(c => c.key.startsWith('card-')).key
  assert.match(await look({card:key}),/A card from Pi\./)
  assert.match(await look({from:'2026-10-01',to:'2026-10-03'}),/^Nothing was said/,'a day is read in this conversation')
  assert.equal(await look({find:'submarine'}),'Nothing in the record holds that.')
  it.store.commit({type:'message',role:'assistant',text:'The submarine is new.'})
  assert.match(await look({find:'submarine'}),/^1 found/,'what is said later is found too')
  await assert.rejects(look({thread:'../../etc',line:1}),/no such thread/)
  it.say('/record lighthouse')
  await ended(it,3)
  assert.match(texts(it).at(-1),/^The record says: \d+ found/)
})

// What each turn was told ahead of its words, in order.
const told = home => transcript(home).map(e => JSON.parse(JSON.parse(e).record).model?.[0]?.content).map(c => typeof c === 'string' ? c : c?.[0]?.text)
  .filter(text => text?.startsWith('{"atInput"')).map(text => JSON.parse(text.split('\n\n')[0]))

test('what he says during a turn is one turn after it: whole, in order, each with what he had in front of him, and the last leads',async t => {
  const b = bench(t), it = b.start(), long = 'word '.repeat(300).trim()
  const at = key => ({visit:0,at:{device:'d',visit:0,top:{view:'card',key}}})
  const say = (text,more) => { const row = it.store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}],...more}); it.brain.submit(row); return row }
  const first = say('/allow',at('a')), asked = await waits(it,'allow')
  const two = say(long,at('b'))
  const helper = it.store.commit({type:'prompt',from:'agent',sender:'w-0',device:'d',blocks:[{type:'text',text:'A helper is back.'}]})
  it.brain.submit(helper)
  const three = say('the last',at('c'))
  const late = it.store.commit({type:'prompt',from:'agent',sender:'w-1',device:'d',blocks:[{type:'text',text:'Another is back.'}]})
  it.brain.submit(late)
  await it.brain.choose(asked.id,'Deny',from)
  await ended(it,3)
  await wait(300)
  assert.deepEqual(it.rows('turn.ended').map(e => [e.previewPrompt,e.answers]),[[first.seq,[first.seq]],[three.seq,[two.seq,helper.seq,three.seq]],[late.seq,[late.seq]]])
  await b.stop()
  const all = transcript(b.home).join('\n'), order = [long,'A helper is back.','the last','Another is back.'].map(x => all.indexOf(x))
  assert.ok(order.every((n,i) => n > (order[i - 1] ?? -1)),'whole and in order: ' + order)
  assert.equal(told(b.home).length,4,'each carries its own context')
  assert.match(all,/the 2 messages before this came while you worked/)
  assert.doesNotMatch(all,/before this got no answer/,'an ordinary batch is not told of a crash')
  assert.deepEqual(told(b.home).map(c => c.atInput?.top?.key),['a','b','c',undefined])
})

test('a turn cut off by a crash is taken up with its own words only, and what came later is the next',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('hello')
  await ended(it,1)
  await b.stop()
  // Two were being answered when the computer died, and a third was said before it came back.
  const rows = readFileSync(b.log,'utf8').trimEnd().split('\n'), n = rows.length, row = (seq,text) => JSON.stringify({seq,t:Date.now(),type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]})
  writeFileSync(b.log,[...rows,row(n + 1,'two'),row(n + 2,'three'),JSON.stringify({seq:n + 3,t:Date.now(),type:'turn.began',prompt:n + 2,answers:[n + 1,n + 2]}),row(n + 4,'four')].join('\n') + '\n')
  it = b.start()
  await ended(it,3)
  await wait(300)
  assert.deepEqual(it.rows('turn.ended').map(e => e.answers).slice(1),[[n + 1,n + 2],[n + 4]])
  await b.stop()
  it = b.start()
  await wait(400)
  assert.equal(it.rows('turn.ended').length,3,'nothing is asked again')
})

test('held for an update: the answer that runs ends, the next does not begin, and after a restart all that waited is one turn, once',async t => {
  const b = bench(t), hold = join(b.home,'run/hold')
  mkdirSync(join(b.home,'run'))
  let it = b.start()
  const rows = [it.say('/allow')], asked = await waits(it,'allow')
  writeFileSync(hold,'')
  rows.push(it.say('two'),it.say('three'))
  await it.brain.choose(asked.id,'Deny',from)
  await ended(it,1)
  await wait(700)
  assert.equal(it.rows('turn.ended').length,1,'nothing new begins')
  assert.equal(it.brain.work.size,0)
  await b.stop()
  it = b.start()
  rows.push(it.say('four'))
  await wait(700)
  assert.equal(it.rows('turn.ended').length,1,'nor in the new one, while it is looked over')
  rmSync(hold)
  await ended(it,2)
  await b.stop()
  it = b.start()
  await wait(300)
  assert.deepEqual(it.rows('turn.ended').map(e => [e.reason,e.answers]),[['done',[rows[0].seq]],['done',rows.slice(1).map(r => r.seq)]])
  const heard = transcript(b.home).join('\n')
  for (const word of ['two','three','four']) assert.ok(new RegExp(`("|n)${word}\\\\*"`).test(heard),word + ' reached the model')
  assert.equal(told(b.home).length,2,'one context for each turn')
})

test('a hold left behind lapses, and holds nobody up',async t => {
  const b = bench(t), hold = join(b.home,'run/hold')
  mkdirSync(join(b.home,'run'))
  writeFileSync(hold,'')
  utimesSync(hold,new Date(),new Date(Date.now() - 14000))
  const it = b.start()
  it.say('hello')
  await until(() => it.rows('engine.started').length)
  await wait(100)
  assert.equal(it.rows('turn.ended').length,0)
  await ended(it,1)
})

test('a restart cuts off the command a helper is running, which is not run again: the helper is told, and goes on to its end',async t => {
  const b = bench(t)
  let it = b.start()
  it.say('/long')
  await ended(it,1)
  await until(() => transcript(b.home).some(e => e.includes('sleep 300')))
  await b.stop()
  it = b.start()
  it.say('hello')
  const back = await until(() => it.rows('prompt').find(e => e.from === 'agent'))
  assert.equal(back.worker.status,'done')
  await b.stop()
  assert.ok(transcript(b.home).some(e => e.includes('Tool bash was interrupted and may have partially run')))
})

test('no room for temporary files: he reads one sentence, once, and all is answered by itself when there is room',async t => {
  const b = bench(t), was = process.env.TMPDIR
  const full = () => { process.env.TMPDIR = join(b.home,'not-there') }, free = () => { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was }
  t.after(free)
  const it = b.start()
  full()
  it.brain.submit(it.store.commit({type:'prompt',from:'agent',sender:'w-0',device:'d',blocks:[{type:'text',text:'A helper is back.'}]}))
  it.say('What does this mean?')
  const w = await waits(it,'room')
  assert.equal(w.detail,null)
  assert.deepEqual(w.choices,[])
  assert.equal(it.rows('turn.ended').length,0,'nothing is tried that cannot work')
  free()
  await wait(5000) // it looks every 5 seconds
  await ended(it,2)
  assert.deepEqual(it.rows('turn.ended').map(e => e.reason),['done','done'])
  assert.equal(it.rows('choice.asked').length,1)
  assert.equal(it.brain.waiting.size,0)
  // It fills up during an answer.
  it.say('/allow')
  const asked = await waits(it,'allow')
  full()
  it.brain.submit(it.store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text:'later'}]}))
  await it.brain.choose(asked.id,'Deny',from)
  await waits(it,'room')
  free()
  await wait(5000) // it looks every 5 seconds
  await ended(it,4)
  assert.ok(!it.rows('choice.asked').some(r => r.kind === 'error'))
})

test('an answer that breaks off for want of room asks him nothing, and goes on when there is room',async t => {
  const b = bench(t), was = process.env.TMPDIR
  const free = () => { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was }
  t.after(free)
  const it = b.start()
  await until(() => it.rows('engine.started').length)
  it.say('/delayed-fault')
  await until(() => it.rows('tool.started').length)
  process.env.TMPDIR = join(b.home,'not-there')
  await waits(it,'room')
  assert.equal(it.rows('turn.ended')[0].reason,'error')
  assert.deepEqual(it.rows('choice.asked').map(r => r.kind),['room'])
  free()
  await wait(5000) // it looks every 5 seconds
  await ended(it,2)
  assert.equal(it.rows('turn.ended')[1].reason,'done')
  assert.equal(texts(it).length,1)
  assert.equal(it.rows('tool.started').length,1,'what was done is not done again')
})
