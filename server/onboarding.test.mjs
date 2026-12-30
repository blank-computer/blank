// The way in, over the wire: a model, a voice, and the hello card that begins the record.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const KEY = 'sk_' + 'b2'.repeat(24)
// Keep one listener, even when the way in asks for a voice.
process.env.BLANK_ELEVENLABS = 'https://voice.invalid'
const request = globalThis.fetch
globalThis.fetch = async (url,init) => {
  if (!String(url).startsWith(process.env.BLANK_ELEVENLABS)) return request(url,init)
  if (init.headers['xi-api-key'] !== KEY) return Response.json({detail:{code:'invalid_api_key'}},{status:401})
  return url.includes('/v2/voices') ? Response.json({voices:[{voice_id:'voiceaaaa1',category:'premade'}]}) : new Response('mp3')
}
process.env.BLANK_MODELS = '/nonexistent'
process.env.BLANK_PI_AGENT_DIR = mkdtempSync(join(tmpdir(),'way-in-pi-')) // nobody's own sign-ins
const { invite, start } = await import('./start.mjs')
const { onboarding, rankModels } = await import('../plugins/onboarding/index.mjs')
const { hello } = await import('../plugins/onboarding/hello.mjs')
const { mask } = await import('./pi/mask.mjs')
after(() => { globalThis.fetch = request; rmSync(process.env.BLANK_PI_AGENT_DIR,{recursive:true,force:true}) })

const MODELS = [['claude-code/claude-opus-5-5','Opus 5.5'],['openai-codex/gpt-6.3-astra','Astra'],['claude-code/claude-opus-5-6','Opus 5.6']]
async function open(t, discover = async () => MODELS) {
  const home = mkdtempSync(join(tmpdir(),'way-in-')), app = await start({home,port:0,discover})
  t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body, headers = {}) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'}),...headers},...(body && {method:'POST',body:JSON.stringify(body)})})
  return {home,app,cookie,ask,log:() => readFileSync(join(home,'threads/one/log.jsonl'),'utf8')}
}

test('the newest of the largest is offered first',() => {
  assert.deepEqual(rankModels(MODELS).map(([key]) => key),['claude-code/claude-opus-5-6','openai-codex/gpt-6.3-astra','claude-code/claude-opus-5-5'])
  assert.deepEqual(rankModels([['google-ai-ultra/gemini-3-hydrogen','Gemini'],...MODELS]).map(([key]) => key),['claude-code/claude-opus-5-6','openai-codex/gpt-6.3-astra','claude-code/claude-opus-5-5','google-ai-ultra/gemini-3-hydrogen'])
})
test('a model and a voice, and the record begins with a hello that can be heard',async t => {
  const b = await open(t)
  assert.equal((await fetch(b.app.url + '/onboarding/state')).status,401,'only a paired browser')
  assert.deepEqual((await (await b.ask('/onboarding/models')).json()).models[0],['claude-code/claude-opus-5-6','Opus 5.6'])
  const wrong = await b.ask('/onboarding/voice',{key:'sk_' + 'c3'.repeat(24)})
  assert.deepEqual([wrong.status,await wrong.json()],[422,{error:'key'}])
  assert.equal((await b.ask('/onboarding/voice',{key:KEY})).status,200)
  assert.equal((await b.ask('/onboarding/finish',{model:'someone/elses'})).status,400)
  assert.equal((await b.ask('/onboarding/finish',{model:MODELS[2][0]})).status,200)
  assert.equal((await b.ask('/onboarding/finish',{model:MODELS[2][0]})).status,409)
  const row = b.log().trim().split('\n').map(line => JSON.parse(line)).find(e => e.type === 'message')
  assert.equal(row.cards[0].key,'hello')
  const sound = await b.ask(`/spoken/${row.seq}:0`)
  assert.deepEqual([sound.status,await sound.text()],[200,'mp3'])
  assert.equal((await b.ask('/spoken/99:0')).status,404)
  assert.equal((await b.ask('/voice')).status,200,'the key can be changed later')
  assert.ok(!b.log().includes(KEY) && !readFileSync(join(b.home,'threads/one/meta.json'),'utf8').includes(KEY),'the key is not in the record')
})
test('without a voice it begins all the same, and says nothing aloud',async t => {
  const b = await open(t)
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/onboarding/finish',{model:MODELS[0][0]})).status,200)
  const row = b.log().trim().split('\n').map(line => JSON.parse(line)).find(e => e.type === 'message')
  assert.equal(row.cards[0].say,undefined)
  assert.equal((await b.ask(`/spoken/${row.seq}:0`)).status,404)
  assert.equal(existsSync(join(b.home,'credentials')),false)
})
test('models that do not load are a failure, not an empty list',async t => {
  const b = await open(t,async () => { throw Error('no') })
  assert.equal((await b.ask('/onboarding/models')).status,503)
})
test('two blanks on one computer do not sign each other out',async t => {
  const two = await open(t)
  await new Promise(done => two.app.app.http.close(done))
  const one = await open(t)
  assert.notEqual(one.cookie.split('=')[0],two.cookie.split('=')[0])
  assert.equal((await one.ask('/onboarding/state',null,{cookie:`${two.cookie}; ${one.cookie}`})).status,200)
})
test('a key said in the conversation is not shown',() => assert.ok(!mask('my key is ' + KEY).includes(KEY)))
test('as an app it opens the sign-in itself, one of the three and nothing else',async t => {
  const home = mkdtempSync(join(tmpdir(),'way-in-')), dir = join(home,'threads/one'), opened = []
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'meta.json'),'{"format":3}')
  const it = onboarding(dir,'cards',async () => [],async () => true,async id => { opened.push(id) },{has:id => id !== 'other',state:() => ({id:'claude-code',at:'browser'}),start:id => opened.push('quietly ' + id)})
  it.voice = {connected:() => false}
  const ask = async (route, given) => {
    let said
    await it.handle({method:given ? 'POST' : 'GET',headers:{'content-type':'application/json'}},{},route,{json:(_,data,code) => { said = [code,data] },body:async () => JSON.stringify(given)})
    return said
  }
  assert.equal((await ask('/onboarding/state'))[1].opens,true)
  assert.equal((await ask('/onboarding/sign-in',{id:'openai-codex'}))[0],200)
  assert.equal((await ask('/onboarding/sign-in',{id:'google'}))[0],400)
  assert.equal((await ask('/onboarding/sign-in',{id:'../../evil'}))[0],400)
  assert.equal((await ask('/onboarding/sign-in',{id:'claude-code'}))[0],200)
  assert.deepEqual(await ask('/onboarding/sign-in'),[200,{id:'claude-code',at:'browser'}])
  assert.equal((await ask('/onboarding/sign-in',{id:'other'}))[0],200)
  assert.deepEqual(opened,['quietly openai-codex','quietly claude-code','other'],'only another provider opens a Terminal window')
  const plain = await open(t)
  assert.equal((await (await plain.ask('/onboarding/state')).json()).opens,false,'started by hand it shows the command')
  assert.equal((await plain.ask('/onboarding/sign-in',{id:'openai-codex'})).status,403)
})
test('blank proves that it is this home’s, and a second link opens it',async t => {
  const b = await open(t), secret = readFileSync(join(b.home,'secret'),'utf8').trim()
  const said = await (await fetch(b.app.url + '/health?proof=abc')).json()
  assert.equal(said.proof,createHmac('sha256',secret).update('health/abc').digest('hex').slice(0,32))
  assert.deepEqual(await (await fetch(b.app.url + '/health')).json(),{ok:true})
  const secrets = invite(b.home).split('#')[1], pair = () => fetch(b.app.url + '/pair',{method:'POST',body:JSON.stringify({secret:secrets})})
  assert.deepEqual([(await pair()).status,(await pair()).status],[200,401])
})
test('voice routes are reachable during onboarding when paired, and refused when unpaired',async t => {
  const b = await open(t)
  // Unpaired: refused
  assert.equal((await fetch(b.app.url + '/voice/state')).status,401)
  assert.equal((await fetch(b.app.url + '/voice/local/download',{method:'POST'})).status,401)
  assert.equal((await fetch(b.app.url + '/voice/local/hearing',{method:'POST'})).status,401)
  assert.equal((await fetch(b.app.url + '/voice/local/license')).status,401)
  assert.equal((await fetch(b.app.url + '/voice/choice',{method:'POST'})).status,401)
  // Paired, before onboarding finishes: all reachable
  const st = await b.ask('/voice/state')
  assert.equal(st.status,200)
  const body = await st.json()
  assert.equal(body.kind,'none')
  assert.ok(body.local.size > 0)
  assert.ok(body.hearing.size > 0)
  assert.equal((await b.ask('/voice/local/download')).status,200)
  assert.equal((await b.ask('/voice/local/hearing')).status,200)
  const lic = await b.ask('/voice/local/license')
  assert.equal(lic.status,200)
  assert.match(await lic.text(),/Attachment A/)
  const none = await b.ask('/voice/choice',{kind:'none'})
  assert.equal(none.status,200)
})
test('hello card matches local voice without falsely naming ElevenLabs and keeps custom names',() => {
  const speakOnly = hello({voice:true,hears:false,kind:'local',name:'Olive'})
  assert.equal(speakOnly.drawing,undefined)
  assert.doesNotMatch(speakOnly.text,/ElevenLabs/)
  assert.match(speakOnly.text,/Write what’s on your mind/)
  assert.doesNotMatch(speakOnly.say,/red button/)
  const both = hello({voice:true,hears:true,kind:'local',name:'Olive'})
  assert.doesNotMatch(both.text,/ElevenLabs/)
  assert.match(both.text,/Say or write what’s on your mind/)
  const cloud = hello({voice:true,hears:false,kind:'elevenlabs',name:'Olive'})
  assert.match(cloud.text,/ElevenLabs/)
})
test('the way in has model then voice only, and older saved steps go on to voice without getting stuck',async t => {
  for (const oldStep of ['yours','connect']) {
    const home = mkdtempSync(join(tmpdir(),'way-in-old-')), dir = join(home,'threads/one')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'log.jsonl'),'')
    writeFileSync(join(dir,'meta.json'),JSON.stringify({format:3,cwd:join(home,'work'),mode:'ask',way:{step:oldStep,model:MODELS[1][0]}}))
    const app = await start({home,port:0,discover:async () => MODELS})
    t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
    const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
    const cookie = paired.headers.get('set-cookie')?.split(';')[0]
    const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})
    const st = await (await ask('/onboarding/state')).json()
    assert.deepEqual(st.way,{step:'voice',model:MODELS[1][0]},`old step ${oldStep} advances to voice keeping chosen model`)
    await ask('/onboarding/models')
    assert.equal((await ask('/onboarding/way',{step:oldStep,model:MODELS[1][0]})).status,400,`old step ${oldStep} is no longer a way step`)
    assert.equal((await ask('/onboarding/way',{step:'voice',model:MODELS[1][0]})).status,200)
    assert.equal((await ask('/onboarding/yours.js')).status,404,'yours.js is not served in the way in')
    assert.equal((await ask('/onboarding/finish',{model:MODELS[1][0]})).status,200)
    assert.equal((await ask('/connect')).status,200,'/connect stays reachable after start')
  }
})
test('after finish the agent leads the four steps across restarts, with say when voice is on, then the text is gone',async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const { setTimeout: wait } = await import('node:timers/promises')
  const until = async check => { for (let i = 0; i < 600; i++) { const hit = check(); if (hit) return hit; await wait(15) } throw Error('timeout') }
  const contexts = home => {
    const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true})
    try {
      return db.prepare('SELECT record FROM entries ORDER BY id').all()
        .map(r => JSON.parse(r.record).model?.[0]?.content)
        .map(c => typeof c === 'string' ? c : c?.[0]?.text)
        .filter(text => text?.startsWith('{"atInput"'))
        .map(text => JSON.parse(text.split('\n\n')[0]))
    } finally { db.close() }
  }
  const home = mkdtempSync(join(tmpdir(),'way-in-talks-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  let app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  t.after(async () => { await app?.close() })
  const pairAndAsk = async a => {
    const paired = await fetch(a.url + '/pair',{method:'POST',headers:{origin:a.url},body:JSON.stringify({secret:a.link.split('#')[1]}),redirect:'manual'})
    const cookie = paired.headers.get('set-cookie')?.split(';')[0]
    return (path, body) => fetch(a.url + path,{headers:{cookie,origin:a.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})
  }
  const ask = await pairAndAsk(app)
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/voice',{key:KEY})).status,200)
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)

  const say = async (a, text) => {
    const { brain, store } = a.app
    const n = store.events.filter(e => e?.type === 'turn.ended').length
    brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]}))
    await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  }

  // Hello opens as a plain conversational card (no drawing to flip), asks for the AI's name, and has `say`.
  const helloRow = app.app.store.events.find(e => e?.type === 'message')
  assert.equal(helloRow.cards[0].key,'hello')
  assert.equal(helloRow.cards[0].drawing,undefined)
  assert.match(helloRow.text,/^\*\*What would you like to call your personal superintelligence\?\*\*/)
  assert.match(helloRow.cards[0].say,/What would you like to call your personal superintelligence\?$/)

  // Turn 1: name set with look tool.
  await say(app,'/look {"name":"Olive"}')
  const msg1 = app.app.store.events.filter(e => e?.type === 'message' && e.cards?.[0]?.key !== 'hello').at(-1)
  assert.ok(msg1.cards[0].say,'every card during start has say when voice is on')
  await app.close(); app = null

  // Restart: Turn 2 resumes at look (name already done).
  app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  await say(app,'/look {"theme":"plum"}')
  assert.equal(JSON.parse(readFileSync(join(home,'plugins/look/look.json'),'utf8')).theme,'plum')
  await app.close(); app = null

  // Restart: Turn 3 skips connect via setup({done}).
  app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  await say(app,'/setup {"done":["connect"]}')
  // Turn 4: person names their first task; only `first` remained so start finishes.
  await say(app,'Help me plan a trip')
  // Turn 5: onboarding text is completely gone.
  await say(app,'What next?')
  await app.close(); app = null

  const seen = contexts(home)
  assert.equal(seen.length,5)
  assert.match(seen[0].onboarding,/1\. Name[\s\S]*2\. Look[\s\S]*3\. What it may read[\s\S]*4\. First task/)
  assert.match(seen[0].onboarding,/Voice is on/)
  assert.doesNotMatch(seen[1].onboarding,/1\. Name/)
  assert.match(seen[1].onboarding,/Already done or skipped: name\./)
  assert.match(seen[1].onboarding,/2\. Look/)
  assert.doesNotMatch(seen[2].onboarding,/2\. Look/)
  assert.match(seen[2].onboarding,/3\. What it may read/)
  assert.doesNotMatch(seen[3].onboarding,/3\. What it may read/)
  assert.match(seen[3].onboarding,/4\. First task/)
  assert.equal(seen[4].onboarding,undefined,'once all four are done or skipped, the text is gone')
})
test('without a voice, onboarding works in writing only and no card claims to speak',async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const { setTimeout: wait } = await import('node:timers/promises')
  const until = async check => { for (let i = 0; i < 600; i++) { const hit = check(); if (hit) return hit; await wait(15) } throw Error('timeout') }
  const b = await open(t,async () => [['faux/faux-1','Preview one']])
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/voice/choice',{kind:'none'})).status,200)
  assert.equal((await b.ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)

  const { brain, store } = b.app.app
  const say = async text => {
    const n = store.events.filter(e => e?.type === 'turn.ended').length
    brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]}))
    await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  }
  await say('/card')
  await say('/setup {"done":["all"]}')
  await say('Plain question after skip')

  const cards = store.events.filter(e => e?.type === 'message' && e.cards?.[0]).map(e => e.cards[0])
  for (const c of cards) assert.equal(c.say,undefined,`card ${c.key} must not have say without a voice`)

  const db = new DatabaseSync(join(b.home,'pi-durable/one.sqlite'),{readOnly:true})
  const seen = db.prepare('SELECT record FROM entries ORDER BY id').all()
    .map(r => JSON.parse(r.record).model?.[0]?.content)
    .map(c => typeof c === 'string' ? c : c?.[0]?.text)
    .filter(text => text?.startsWith('{"atInput"'))
    .map(text => JSON.parse(text.split('\n\n')[0]))
  db.close()
  assert.match(seen[0].onboarding,/There is no voice: everything here is in writing/)
  assert.equal(seen[2].onboarding,undefined,'skipping all removes the text immediately')
})
test('opening connect through setup during onboarding records connect on disk and navigates the open window',async t => {
  const { default: WebSocket } = await import('ws')
  const { once } = await import('node:events')
  const { setTimeout: wait } = await import('node:timers/promises')
  const until = async check => { for (let i = 0; i < 600; i++) { const hit = check(); if (hit) return hit; await wait(15) } throw Error('timeout') }
  const b = await open(t,async () => [['faux/faux-1','Preview one']])
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const ws = new WebSocket(b.app.url.replace('http','ws') + '/ws',{headers:{origin:b.app.url,cookie:b.cookie}})
  const heard = []
  ws.on('message',raw => heard.push(JSON.parse(raw)))
  await once(ws,'open')
  ws.send(JSON.stringify({type:'hello',device:'phone'}))
  await until(() => heard.length)
  const { store } = b.app.app
  const visit = store.state.devices.find(d => d.device === 'phone').visit
  ws.send(JSON.stringify({type:'say',ref:'r1',visit,text:'/setup {"step":"connect"}',top:null}))
  const nav = await until(() => heard.find(m => m.type === 'go'))
  assert.equal(nav.to,'/connect')
  await until(() => store.events.some(e => e?.type === 'turn.ended'))
  const saved = JSON.parse(readFileSync(join(b.home,'threads/one/onboarding.json'),'utf8'))
  assert.equal(saved.done.connect,'done')
  ws.close()
})
test('a custom name already saved is kept on hello and never asked again',async t => {
  const b = await open(t,async () => [['faux/faux-1','Preview one']])
  assert.equal((await b.ask('/look',{name:'Olive'})).status,200)
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const helloRow = b.app.app.store.events.find(e => e?.type === 'message')
  assert.equal(helloRow.cards[0].key,'hello')
  assert.equal(helloRow.cards[0].drawing,undefined)
  assert.match(helloRow.text,/^\*\*Hello\. I’m Olive\.\*\*/)
  assert.doesNotMatch(helloRow.text,/What would you like to call/)
  const saved = JSON.parse(readFileSync(join(b.home,'threads/one/onboarding.json'),'utf8'))
  assert.equal(saved.done.name,'done')
})
test('finishing while local speaking download is pending still records hello say for delayed audio without naming ElevenLabs',async t => {
  const home = mkdtempSync(join(tmpdir(),'way-in-pending-')), dir = join(home,'threads/one')
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'meta.json'),'{"format":3}')
  const it = onboarding(dir,'cards',async () => [['faux/faux-1','Preview one']],async () => true,null,null)
  let gotHello = null
  it.voice = { connected: () => false, kind: () => 'none', hears: () => false, pending: () => true }
  it.onReady = (_model, card) => { gotHello = card }
  const ask = async (route, given) => {
    let said
    await it.handle({method:given ? 'POST' : 'GET',headers:{'content-type':'application/json'}},{},route,{json:(_,data,code) => { said = [code,data] },body:async () => JSON.stringify(given)})
    return said
  }
  assert.equal((await ask('/onboarding/models'))[0],200)
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'}))[0],200)
  assert.equal(gotHello.drawing,undefined)
  assert.match(gotHello.say,/What would you like to call your personal superintelligence\?$/)
  assert.doesNotMatch(gotHello.text,/ElevenLabs/)
})

test('a new install defaults to auto and keeps it across restarts',async t => {
  const home = mkdtempSync(join(tmpdir(),'blank-fresh-')), meta = join(home,'threads/one/meta.json')
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const begin = () => start({home,port:0,discover:async () => MODELS})
  let app = await begin()
  assert.equal(app.app.store.meta.mode,'auto')
  await app.close()
  const fresh = JSON.parse(readFileSync(meta,'utf8'))
  assert.equal(fresh.mode,'auto')
  app = await begin()
  assert.equal(app.app.store.meta.mode,'auto')
  await app.close()
  assert.deepEqual(JSON.parse(readFileSync(meta,'utf8')),fresh)
})

test('upgrading an existing install preserves preexisting ask, auto, guarded, or other explicit mode',async t => {
  for (const mode of ['ask','auto','guarded','custom-choice']) {
    const home = mkdtempSync(join(tmpdir(),`blank-upgrade-${mode}-`)), dir = join(home,'threads/one'), meta = join(dir,'meta.json')
    t.after(() => rmSync(home,{recursive:true,force:true}))
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'log.jsonl'),'')
    const seeded = {format:3,cwd:join(home,'work'),mode,model:'faux/faux-1'}
    writeFileSync(meta,JSON.stringify(seeded))
    const app = await start({home,port:0,discover:async () => MODELS})
    assert.equal(app.app.store.meta.mode,mode)
    await app.close()
    assert.deepEqual(JSON.parse(readFileSync(meta,'utf8')),seeded)
  }
  // Preexisting install still in onboarding with ask keeps ask through finish and restart.
  const home = mkdtempSync(join(tmpdir(),'blank-upgrade-way-')), dir = join(home,'threads/one'), meta = join(dir,'meta.json')
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(meta,JSON.stringify({format:3,cwd:join(home,'work'),mode:'ask'}))
  let app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  await app.close()
  const afterFinish = JSON.parse(readFileSync(meta,'utf8'))
  assert.equal(afterFinish.mode,'ask')
  app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  assert.equal(app.app.store.meta.mode,'ask')
  await app.close()
  assert.deepEqual(JSON.parse(readFileSync(meta,'utf8')),afterFinish)
})

test('choosing ask on an install stays ask across repeated restarts',async t => {
  const home = mkdtempSync(join(tmpdir(),'blank-repeat-ask-')), meta = join(home,'threads/one/meta.json')
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const begin = () => start({home,port:0,discover:async () => MODELS})
  let app = await begin(); await app.close()
  const chosen = {...JSON.parse(readFileSync(meta,'utf8')),mode:'ask',model:'faux/faux-1'}
  writeFileSync(meta,JSON.stringify(chosen))
  for (let i = 0; i < 3; i++) {
    app = await begin()
    assert.equal(app.app.store.meta.mode,'ask',`restart ${i + 1} preserves ask in memory`)
    await app.close()
    assert.deepEqual(JSON.parse(readFileSync(meta,'utf8')),chosen,`restart ${i + 1} preserves ask on disk`)
  }
})
