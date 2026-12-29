// A card with a drawing: kept with its version, read back after a restart, and refused with a reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { empty } from '../core/state.mjs'
import { record } from './log.mjs'
import { mind } from './mind.mjs'
import { nothingSent, views } from './view.mjs'

const good = '<svg viewBox="0 0 360 500"><rect width="9" height="9" fill="#FB0248"/><text x="1" y="20">RAM</text></svg>'
function bench(t, lines = '') {
  const home = mkdtempSync(join(tmpdir(),'drawing-')), dir = join(home,'threads/one'), log = join(dir,'log.jsonl')
  mkdirSync(dir,{recursive:true})
  writeFileSync(log,lines)
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  let on
  const start = () => {
    const store = record(dir,() => ({state:empty,words:new Map(),targets:new Map(),projects:[]}))
    const brain = mind(home,store,() => false,() => {}), view = views(store,{launch:() => null},() => null)
    let turns = store.events.filter(e => e.type === 'turn.ended').length
    return on = {store,brain,view,card:key => view().snapshot.cards.find(c => c.key === key),
      async say(text) {
        brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]}))
        turns++
        for (let i = 0; store.events.filter(e => e.type === 'turn.ended').length < turns; i++) { if (i > 500) throw Error('no end'); await wait(10) }
      }}
  }
  const stop = async () => { const was = on; on = null; await was?.brain.close(); was?.store.close() }
  t.after(async () => { await stop(); rmSync(home,{recursive:true,force:true}) })
  return {start,stop,log}
}

test('a drawing is kept with its version, over a restart, and a new version without one has none',async t => {
  const b = bench(t)
  let it = b.start()
  await it.say('/draw ' + good)
  const { key, versions:[v] } = it.view().snapshot.cards[0]
  assert.equal(v.drawing,good)
  assert.equal(v.words.title,'A card with two sides.')
  await b.stop()
  it = b.start()
  assert.equal(it.card(key).versions[0].drawing,good)
  await it.say(`/draw ${key} ${v.v}`)
  assert.deepEqual(it.card(key).versions.map(v => v.drawing),[good,null])
})
test('a bad drawing makes no card, and the mind is told why',async t => {
  const b = bench(t), it = b.start()
  await it.say('/draw <svg viewBox="0 0 360 500"><script>alert(1)</script></svg>')
  assert.ok(!it.store.events.some(e => e.cards?.some(c => c.drawing)))
  assert.ok(!readFileSync(b.log,'utf8').split('\n').some(l => /"type":"message"/.test(l) && /alert/.test(l)))
  assert.match(it.store.events.find(e => e.failure === 'card').code,/the drawing was refused: <script> is not allowed, only svg, g, path/)
})
test('a card from before drawings reads as it did, and one the list no longer allows is its words',async t => {
  const put = (seq,more) => JSON.stringify({type:'message',role:'assistant',text:'Old words.',cards:[{key:'k' + seq,at:[0,10],topic:null,...more}],
    core:[{type:'put',key:'k' + seq,base:null,project:null,v:seq + ':0',made:false,target:null}],seq,t:1}) + '\n'
  const b = bench(t,JSON.stringify({type:'blank3.cutover',waiting:[],seq:1,t:1}) + '\n' + put(2) + put(3,{drawing:'<svg onload="alert(1)"/>'}))
  const it = b.start()
  for (const key of ['k2','k3']) {
    const [v] = it.card(key).versions
    assert.deepEqual([v.words,v.drawing,v.choices,v.picked],[{title:'Old words.',body:''},null,null,null])
  }
})
test('no drawing on a question or on what opens something, nor without words',async t => {
  const b = bench(t), it = b.start(), code = () => it.store.events.findLast(e => e.failure === 'card')?.code
  it.store.commit({type:'ui',device:'d'},[{type:'join',device:'d'}])
  await it.say('/game')
  const c = it.store.state.cards.find(c => c.target)
  await it.say(`/draw ${c.key} ${c.versions.at(-1).v} ${good}`)
  assert.match(code(),/opens something has no drawing/)
  await it.say('/draw-asks ' + good)
  assert.match(code(),/question with choices has no drawing/)
  await it.say('/draw-alone ' + good)
  assert.match(code(),/needs the text/)
})
test('an older card is sent without its drawing first and with it right after, and a secret in it is masked',async t => {
  const line = (seq,more) => JSON.stringify({type:'message',role:'assistant',text:'Words ' + seq + '.',cards:[{key:'k' + seq,at:[0,20],topic:null,...more}],
    core:[{type:'put',key:'k' + seq,base:null,project:null,v:seq + ':0',made:false,target:null,legacy:true}],seq,t:1}) + '\n'
  const secret = 'sk-' + 'a1B2'.repeat(8)
  const b = bench(t,JSON.stringify({type:'blank3.cutover',waiting:[],seq:1,t:1}) + '\n' + line(2,{drawing:good.replace('RAM',secret)}) + Array.from({length:60},(_,i) => line(i + 3)).join(''))
  const it = b.start(), sent = nothingSent()
  it.store.commit({type:'ui',device:'d'},[{type:'join',device:'d'}])
  const of = view => view.snapshot.cards.find(c => c.key === 'k2').versions[0]
  assert.equal(of(it.view('d',sent)).drawing,null)
  const whole = of(it.view('d',sent)).drawing
  assert.match(whole,/\[redacted\]/)
  assert.ok(!whole.includes(secret))
})
