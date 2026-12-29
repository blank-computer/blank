import { tmpdir } from 'node:os'
// What was in front of him while he spoke: kept with the recording, taken by the server, and told to the mind.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { empty } from '../core/state.mjs'
import { serve } from './server.mjs'
import { recording, recoverDrafts, startRecording, stopRecording } from './voice/voice.js'

const bench = tmpdir()
const until = async check => { for (let i = 0; i < 500; i++) { const hit = check(); if (hit) return hit; await wait(10) } throw Error('timeout ' + check) }
const A = {view:'card',key:'a',v:'2:0',project:null}, B = {view:'card',key:'b',v:'3:0',project:null}, FILM = {view:'stage',key:'b',v:'3:0',target:'film'}
const LONG = 'The boat needs a new sail before the spring, and there are three makers who could still do it in time.'

async function open(t) {
  mkdirSync(bench,{recursive:true})
  const home = mkdtempSync(join(bench,'check-screen-')), dir = join(home,'threads/one')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  const app = serve(home,() => ({state:empty,words:new Map(),targets:new Map([['film',{id:'film',kind:'video',name:'The harbour film',addresses:[]}]]),projects:[]}))
  app.http.listen(0,'127.0.0.1')
  await once(app.http,'listening')
  t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
  const { store } = app
  const put = (key,text,target = null) => store.commit({type:'message',role:'assistant',text,cards:[{key,at:[0,text.length]}]},[{type:'put',key,v:store.seq + ':0',base:null,project:null,made:!!target,target}])
  put('a','Three names for the boat. Heron, Tern or Plover.')
  put('b',LONG,'film')
  const window = async device => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.http.address().port}/ws`,{headers:{authorization:'Bearer ' + readFileSync(join(home,'secret'),'utf8')}}), heard = []
    ws.on('message',raw => heard.push(JSON.parse(raw)))
    await once(ws,'open')
    ws.send(JSON.stringify({type:'hello',device}))
    await until(() => heard.length)
    return {async say(more) {
      const ref = 'r' + store.seq, visit = store.state.devices.find(d => d.device === device).visit
      ws.send(JSON.stringify({type:'say',ref,visit,text:'hello',top:null,...more}))
      await until(() => heard.find(m => m.ack === ref))
      await until(() => store.events.some(e => e?.type === 'turn.ended' && e.previewPrompt === store.request(device + '/' + ref).seq))
      return told(home).at(-1)
    }}
  }
  return {app,home,window}
}
// Exactly what was put to the model, from the conversation itself.
function told(home) {
  const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true}), all = []
  const look = it => {
    if (typeof it === 'string') { if (it.startsWith('{"atInput"')) all.push(JSON.parse(it.split('\n\n')[0])) }
    else if (it && typeof it === 'object') Object.values(it).forEach(look)
  }
  for (const { record } of db.prepare('SELECT record FROM entries ORDER BY id').all()) look(JSON.parse(record).model)
  db.close()
  return all
}

test('the mind is told each surface in order with its time, and how each card begins, once',async t => {
  const { app, window } = await open(t), phone = await window('phone'), laptop = await window('laptop')
  const { atInput } = await phone.say({top:B,seen:[{at:0,top:A},{at:4210,top:B},{at:9000,top:FILM},{at:15000,top:null},{at:17500,top:B}]})
  assert.deepEqual(atInput,{device:'phone',earlier:[
    {s:0,...A,says:'Three names for the boat.'},
    {s:4.2,...B,says:LONG.slice(0,79) + '…'},
    {s:9,...FILM,open:'video: The harbour film'},
    {s:15,view:'unknown'}],top:{s:17.5,...B}})
  // The other device says something of its own at the same time.
  assert.deepEqual((await laptop.say({top:{view:'home'}})).atInput,{device:'laptop',top:{view:'home'}})
  const row = app.store.events.findLast(e => e?.device === 'phone' && e.type === 'prompt')
  assert.ok(row.visit && row.at.visit === row.visit,'answers and opens still go by the visit')
})

test('when nothing changed there is no path, a hint, and unknown is said as unknown',async t => {
  const { window } = await open(t), phone = await window('phone')
  assert.deepEqual((await phone.say({top:A})).atInput,{device:'phone',top:{...A,says:'Three names for the boat.'}})
  assert.deepEqual((await phone.say({top:null})).atInput,{device:'phone',top:{view:'unknown'}})
  assert.deepEqual((await phone.say({top:{view:'history',key:'a',v:'2:0'}})).atInput.top,{view:'history',key:'a',v:'2:0',says:'Three names for the boat.'})
  assert.deepEqual((await phone.say({top:{view:'list',project:'boats'}})).atInput.top,{view:'list',project:'boats'})
})

test('a path that cannot be read never costs him his words, and a cut-off recording names the window it was made in',async t => {
  const { window } = await open(t), laptop = await window('laptop')
  assert.deepEqual((await laptop.say({top:A,seen:'x'})).atInput.top.key,'a')
  assert.deepEqual((await laptop.say({top:A,seen:[null,{at:'x',top:{view:'card'}},{at:5,top:A}]})).atInput,
    {device:'laptop',earlier:[{s:'unknown',view:'unknown'},{s:'unknown',view:'unknown'}],top:{s:0,...A,says:'Three names for the boat.'}})
  assert.equal((await laptop.say({top:A,spoke:'phone'})).atInput.device,'phone')
  assert.equal((await laptop.say({top:A,spoke:{}})).atInput.device,'laptop')
})

test('words that wait behind others keep what he saw with them',async t => {
  const { app, home, window } = await open(t), phone = await window('phone')
  const at = {device:'phone',visit:1,top:A}
  app.store.commit({type:'prompt',from:'page',device:'phone',at,blocks:[{type:'text',text:'never asked'}]})
  await phone.say({top:B})
  assert.ok(told(home).some(c => !c.windows && c.atInput.top.key === 'a'))
})

// A microphone, a recorder and a store that are only as real as the recording needs.
function recorder(t,deaf) {
  const names = ['navigator','MediaRecorder','cancelAnimationFrame','requestAnimationFrame','AudioContext'], was = names.map(n => Object.getOwnPropertyDescriptor(globalThis,n)), map = new Map()
  const set = (name,value) => Object.defineProperty(globalThis,name,{configurable:true,writable:true,value})
  set('navigator',{mediaDevices:{getUserMedia:async () => ({getTracks:() => [{stop() {}}]})},locks:null})
  set('cancelAnimationFrame',clearTimeout)
  set('requestAnimationFrame',then => setTimeout(then,20))
  set('AudioContext',class {
    state = 'running'
    async resume() {}
    async close() {}
    createAnalyser() { return {getFloatTimeDomainData:samples => samples.fill(deaf ? 0 : .1)} }
    createMediaStreamSource() { return {connect() {},disconnect() {}} }
  })
  set('MediaRecorder',class {
    static isTypeSupported() { return true }
    state = 'inactive'; mimeType = 'audio/webm'
    start() { this.state = 'recording'; this.data = setTimeout(() => this.ondataavailable({data:new Blob(['sound'])}),20) }
    stop() { this.state = 'inactive'; this.ondataavailable({data:new Blob(['end'])}); this.onstop() }
  })
  t.after(() => { stopRecording(true); names.forEach((n,i) => was[i] ? Object.defineProperty(globalThis,n,was[i]) : delete globalThis[n]) })
  return {put:async (k,v) => { map.set(k,structuredClone(v)) },get:async k => map.get(k),keys:async () => [...map.keys()],del:async k => { map.delete(k) }}
}

test('the recording keeps what passed in front of him, leaves out the moves between, and a cut-off one has it too',async t => {
  const store = recorder(t)
  let top = A, sent
  await startRecording((file,info) => { sent = info },null,{store,meta:{visit:'v',top:A},see:() => top})
  await wait(350); top = null
  await wait(300); top = B
  await wait(400); top = FILM
  await wait(400)
  const [cut] = await recoverDrafts(store,{locks:null,now:Date.now() + 60000})
  assert.deepEqual(cut.meta.seen.map(s => s.top),[A,B,FILM],'as it would be found after a crash')
  assert.deepEqual([cut.meta.visit,cut.meta.top],['v',A])
  top = null
  await wait(1500); top = B
  await wait(400); top = A
  stopRecording(false)
  assert.deepEqual(sent.seen.map(s => s.top),[A,B,FILM,null,B,A],'the last is what is there as he sends it')
  const at = sent.seen.map(s => s.at)
  assert.equal(at[0],0)
  assert.ok(at.every((x,i) => !i || x >= at[i - 1]) && at[1] > 400 && at[1] < 1200,String(at))
  await until(async () => !(await store.keys()).length)
})

test('a recording where nothing changed carries nothing more than before',async t => {
  const store = recorder(t)
  let sent
  await startRecording((file,info) => { sent = info },null,{store,see:() => ({...A})})
  await wait(400)
  stopRecording(false)
  assert.ok(!('seen' in sent))
})

test('when a dead microphone is taken up again, the times count from the sound that is kept',async t => {
  const store = recorder(t,true)
  let top = A, sent
  await startRecording((file,info) => { sent = info },null,{store,see:() => top})
  await wait(500); top = B
  await wait(1200); top = FILM
  await wait(400)
  stopRecording(false)
  assert.deepEqual(sent.seen.map(s => s.top),[A,B,FILM])
  const [a,b,film] = sent.seen.map(s => s.at)
  assert.ok(a === 0 && b === 0 && film > 200 && film < 1000,String([a,b,film]))
})

test('a second recording asked for while the first still ends is kept, and each has its own end',async t => {
  const store = recorder(t), Real = MediaRecorder, got = [], ends = []
  globalThis.MediaRecorder = class extends Real { stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable({data:new Blob(['end'])}); this.onstop() },150) } }
  const start = n => startRecording((file,info) => got.push([n,info.recId,recording()]),null,{store,onEnd:() => ends.push([n,got.length])})
  await start(1); await wait(60)
  assert.equal(stopRecording(false),true)
  assert.equal(recording(),true,'an update still waits for it')
  await start(2)
  assert.deepEqual(got.map(g => g[0]),[1],'the first is handed over before the second begins')
  assert.deepEqual(ends,[[1,1]],'it is handed over before it ends')
  assert.equal(recording(),true,'the second goes on')
  await wait(60); stopRecording(false); await wait(200)
  assert.deepEqual(got.map(g => [g[0],g[2]]),[[1,true],[2,true]])
  assert.notEqual(got[0][1],got[1][1])
  assert.equal(recording(),false)
})
test('a recorder that never says it has ended does not hold up the next',async t => {
  const store = recorder(t), Real = MediaRecorder, got = []
  globalThis.MediaRecorder = class extends Real { stop() { this.state = 'inactive' } }
  await startRecording(() => got.push(1),null,{store}); await wait(60)
  stopRecording(false)
  globalThis.MediaRecorder = Real
  await startRecording(() => got.push(2),null,{store})
  assert.deepEqual(got,[1])
  stopRecording(true)
})
