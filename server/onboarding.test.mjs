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
test('as an app it opens the sign-in itself, one of the three (Claude, ChatGPT, Gemini) and nothing else',async t => {
  const home = mkdtempSync(join(tmpdir(),'way-in-')), dir = join(home,'threads/one'), opened = []
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'meta.json'),'{"format":3}')
  const it = onboarding(dir,'cards',async () => [],async () => true,async id => { opened.push(id) },{has:id => ['claude-code','openai-codex','google'].includes(id),state:() => ({id:'claude-code',at:'browser'}),start:id => opened.push('quietly ' + id)})
  it.voice = {connected:() => false}
  const ask = async (route, given) => {
    let said
    await it.handle({method:given ? 'POST' : 'GET',headers:{'content-type':'application/json'}},{},route,{json:(_,data,code) => { said = [code,data] },body:async () => JSON.stringify(given)})
    return said
  }
  assert.equal((await ask('/onboarding/state'))[1].opens,true)
  assert.equal((await ask('/onboarding/sign-in',{id:'openai-codex'}))[0],200)
  assert.equal((await ask('/onboarding/sign-in',{id:'google'}))[0],200)
  assert.equal((await ask('/onboarding/sign-in',{id:'other'}))[0],400,'Something else is removed')
  assert.equal((await ask('/onboarding/sign-in',{id:'../../evil'}))[0],400)
  assert.equal((await ask('/onboarding/sign-in',{id:'claude-code'}))[0],200)
  assert.deepEqual(await ask('/onboarding/sign-in'),[200,{id:'claude-code',at:'browser'}])
  assert.deepEqual(opened,['quietly openai-codex','quietly google','quietly claude-code'])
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
test('hello card has a valid SVG front, matches local voice without falsely naming ElevenLabs, and keeps custom names',async () => {
  const { readDrawing } = await import('../core/drawing.mjs')
  const speakOnly = hello({voice:true,hears:false,kind:'local',name:'Olive'})
  assert.ok(speakOnly.drawing && readDrawing(speakOnly.drawing), 'static welcome card has valid SVG front')
  assert.doesNotMatch(speakOnly.text,/ElevenLabs/)
  assert.match(speakOnly.text,/Welcome to Olive/)
  assert.match(speakOnly.text,/Tap \*\*Aa\*\* at the bottom to type/)
  assert.doesNotMatch(speakOnly.say,/red button/)
  const both = hello({voice:true,hears:true,kind:'local',name:'Olive'})
  assert.doesNotMatch(both.text,/ElevenLabs/)
  assert.match(both.text,/Tap the button at the bottom to speak, or tap \*\*Aa\*\* to type/)
  const cloud = hello({voice:true,hears:false,kind:'elevenlabs',name:'Olive'})
  assert.match(cloud.text,/ElevenLabs/)
})
test('the way in walks voice -> name -> phone -> reveal in one card, and older saved steps advance cleanly',async t => {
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
    for (const s of ['voice','name','phone','reveal']) {
      assert.equal((await ask('/onboarding/way',{step:s,model:MODELS[1][0]})).status,200,`step ${s} is saved`)
    }
    assert.equal((await ask('/onboarding/yours.js')).status,404,'yours.js is not served in the way in')
    assert.equal((await ask('/onboarding/finish',{model:MODELS[1][0]})).status,200)
    assert.equal((await ask('/connect')).status,200,'/connect stays reachable after start')
  }
})
test('single-card tap-through onboarding: POST /onboarding/name saves look.json, finish marks onboarding done immediately with one static welcome card and no AI onboarding loop',async t => {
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
  const home = mkdtempSync(join(tmpdir(),'way-in-single-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  t.after(async () => { await app.close() })
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})

  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/voice',{key:KEY})).status,200)
  // Step 3: Name saved via POST /onboarding/name (invalid name returns 422).
  assert.equal((await ask('/onboarding/name',{name:'<b>bad</b>'})).status,422)
  const named = await ask('/onboarding/name',{name:'Olive'})
  assert.equal(named.status,200)
  assert.equal((await named.json()).name,'Olive')
  assert.deepEqual(JSON.parse(readFileSync(join(home,'plugins/look/look.json'),'utf8')),{contract:1,name:'Olive'})

  // Step 5: Finish marks onboarding completely done with one static unread welcome card.
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const saved = JSON.parse(readFileSync(join(home,'threads/one/onboarding.json'),'utf8'))
  assert.deepEqual(saved.done,{name:'done',connect:'done',phone:'done'},'onboarding is immediately marked finished')
  assert.equal(app.app.view().onboarding,undefined,'view does not report active agent onboarding')

  const helloRow = app.app.store.events.find(e => e?.type === 'message')
  assert.equal(helloRow.cards[0].key,'hello')
  assert.ok(helloRow.cards[0].drawing,'welcome card has clean SVG front')
  assert.match(helloRow.text,/^\*\*Welcome to Olive\.\*\*/)
  assert.match(helloRow.cards[0].say,/^Welcome to Olive\./)
  assert.equal(app.app.store.state.cards.length,1,'one welcome card waiting')
  assert.equal(app.app.store.state.cards[0].versions[0].read,false,'welcome card is unread (badge 1 on Home)')

  // First real user message has NO onboarding questionnaire injected into model context.
  const { brain, store } = app.app
  const n = store.events.filter(e => e?.type === 'turn.ended').length
  brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text:'Hello!'}]}))
  await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  const seen = contexts(home)
  assert.equal(seen.length,1)
  assert.equal(seen[0].onboarding,undefined,'no multi-turn agent onboarding loop runs after finish')
})
test('POST /onboarding/phone checks Tailscale, creates inline single-use QR, and GET /onboarding/phone reports when scanned',async t => {
  const { createServer, request: httpReq } = await import('node:http')
  const { once } = await import('node:events')
  const { symlinkSync } = await import('node:fs')

  const tsDir = mkdtempSync(join(tmpdir(),'ts-way-phone-')), NAME = 'mac.example.ts.net'
  let tsState = { BackendState: 'NeedsLogin' }, tsConfig = null, tsVersion = 0
  const tsServer = createServer(async (req, res) => {
    if (req.url.startsWith('/localapi/v0/status')) return res.end(JSON.stringify(tsState))
    if (req.method === 'GET') return res.setHeader('etag', 'v' + tsVersion).end(JSON.stringify(tsConfig))
    let body = ''; for await (const part of req) body += part
    if (req.headers['if-match'] !== 'v' + tsVersion) return res.writeHead(412).end()
    tsConfig = JSON.parse(body); tsVersion++; res.end()
  }).listen(0, '127.0.0.1')
  await once(tsServer, 'listening')
  symlinkSync(String(tsServer.address().port), join(tsDir, 'ipnport'))
  writeFileSync(join(tsDir, 'sameuserproof-' + tsServer.address().port), 'secret-proof\n')

  const prevTs = process.env.BLANK_TAILSCALE
  process.env.BLANK_TAILSCALE = tsDir
  const home = mkdtempSync(join(tmpdir(),'way-phone-ep-')), phoneFile = join(home,'phone.json')
  const pairCode = 'c2'.repeat(24)
  const app = await start({
    home, port: 0, discover: async () => [['faux/faux-1','Preview one']],
    phone: { supported: true, file: phoneFile, verify: async () => true, retryMs: 10, code: () => pairCode },
  })
  t.after(async () => {
    if (prevTs === undefined) delete process.env.BLANK_TAILSCALE; else process.env.BLANK_TAILSCALE = prevTs
    await app.close()
    tsServer.close(); tsServer.closeAllConnections()
    rmSync(home,{recursive:true,force:true}); rmSync(tsDir,{recursive:true,force:true})
  })
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})

  assert.equal((await (await ask('/onboarding/state')).json()).phone, true)
  const check1 = await (await ask('/onboarding/phone',{check:true,phone:'iphone'})).json()
  assert.equal(check1.ok, false)
  assert.equal(check1.missing, 'NeedsLogin')

  tsState = { BackendState: 'Running', CertDomains: [NAME] }
  const check2 = await (await ask('/onboarding/phone',{check:true,phone:'iphone'})).json()
  assert.equal(check2.ok, true)
  assert.equal(check2.ready, true)

  const qrRes = await (await ask('/onboarding/phone',{phone:'android'})).json()
  assert.equal(qrRes.ok, true)
  assert.equal(qrRes.phone, 'android')
  assert.match(qrRes.qrSvg, /<svg[^>]+aria-label="QR code"/)
  assert.equal((await (await ask('/onboarding/phone')).json()).used, false)

  // Pair using the single-use code over the new Tailscale origin -> GET /onboarding/phone reports used: true
  const newHost = new URL(qrRes.origin).host
  const pairStatus = await new Promise((resolve, reject) => {
    const u = new URL(app.url + '/pair')
    const req = httpReq({ hostname: u.hostname, port: u.port, path: '/pair', method: 'POST', headers: { host: newHost, origin: qrRes.origin, 'content-type': 'application/json' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject); req.write(JSON.stringify({ secret: pairCode })); req.end()
  })
  assert.equal(pairStatus, 200)
  assert.equal((await (await ask('/onboarding/phone')).json()).used, true)
})
test('a custom name already saved is kept on the static welcome card',async t => {
  const b = await open(t,async () => [['faux/faux-1','Preview one']])
  assert.equal((await b.ask('/onboarding/name',{name:'Olive'})).status,200)
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const helloRow = b.app.app.store.events.find(e => e?.type === 'message')
  assert.equal(helloRow.cards[0].key,'hello')
  assert.ok(helloRow.cards[0].drawing)
  assert.match(helloRow.text,/^\*\*Welcome to Olive\.\*\*/)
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
  assert.ok(gotHello.drawing)
  assert.match(gotHello.say,/^Welcome to blank\./)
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

test('setup({step:"phone"}) checks Tailscale, updates origin live without restart, puts single-use QR on a card with zero secret in log or model',async t => {
  const { createServer, request: httpReq } = await import('node:http')
  const { once } = await import('node:events')
  const rawReq = (method, path, headers, body) => new Promise((resolve, reject) => {
    const u = new URL(app.url + path)
    const req = httpReq({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, res => {
      let text = ''; res.on('data', d => { text += d }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
  const { symlinkSync, readdirSync } = await import('node:fs')
  const { DatabaseSync } = await import('node:sqlite')
  const { setTimeout: wait } = await import('node:timers/promises')
  const { default: WebSocket } = await import('ws')
  const until = async check => { for (let i = 0; i < 600; i++) { const hit = check(); if (hit) return hit; await wait(15) } throw Error('timeout') }

  // Fake Tailscale localapi server
  const tsDir = mkdtempSync(join(tmpdir(),'ts-onboard-')), NAME = 'mac.example.ts.net'
  let tsState = { BackendState: 'NeedsLogin' }, tsConfig = null, tsVersion = 0
  const tsServer = createServer(async (req, res) => {
    if (req.url.startsWith('/localapi/v0/status')) return res.end(JSON.stringify(tsState))
    if (req.method === 'GET') return res.setHeader('etag', 'v' + tsVersion).end(JSON.stringify(tsConfig))
    let body = ''; for await (const part of req) body += part
    if (req.headers['if-match'] !== 'v' + tsVersion) return res.writeHead(412).end()
    tsConfig = JSON.parse(body); tsVersion++; res.end()
  }).listen(0, '127.0.0.1')
  await once(tsServer, 'listening')
  symlinkSync(String(tsServer.address().port), join(tsDir, 'ipnport'))
  writeFileSync(join(tsDir, 'sameuserproof-' + tsServer.address().port), 'secret-proof\n')

  const prevTs = process.env.BLANK_TAILSCALE
  process.env.BLANK_TAILSCALE = tsDir
  const home = mkdtempSync(join(tmpdir(),'way-in-phone-')), phoneFile = join(home,'phone.json')
  let lastCode = ''
  let app = await start({
    home, port: 0, discover: async () => [['faux/faux-1','Preview one']],
    phone: { supported: true, file: phoneFile, verify: async () => true, retryMs: 10, code: () => (lastCode = 'a1'.repeat(23) + String(tsVersion).padStart(2,'0')) },
  })
  t.after(async () => {
    if (prevTs === undefined) delete process.env.BLANK_TAILSCALE; else process.env.BLANK_TAILSCALE = prevTs
    await app?.close()
    tsServer.close(); tsServer.closeAllConnections()
    rmSync(home,{recursive:true,force:true}); rmSync(tsDir,{recursive:true,force:true})
  })

  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)

  const ws = new WebSocket(app.url.replace('http','ws') + '/ws',{headers:{origin:app.url,cookie}})
  const heard = []
  let closed = false
  ws.on('message',raw => heard.push(JSON.parse(raw)))
  ws.on('close',() => { closed = true })
  await once(ws,'open')
  ws.send(JSON.stringify({type:'hello',device:'laptop'}))
  await until(() => heard.length)

  const say = async text => {
    const { store } = app.app
    const n = store.events.filter(e => e?.type === 'turn.ended').length
    const visit = store.state.devices.find(d => d.device === 'laptop').visit
    ws.send(JSON.stringify({type:'say',ref:'r' + store.seq,visit,text,top:null}))
    await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  }
  const toolResults = () => {
    const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true})
    try {
      return db.prepare('SELECT record FROM entries ORDER BY id').all()
        .map(r => JSON.parse(r.record).model)
        .flat().filter(m => m?.role === 'toolResult')
        .map(m => JSON.parse(m.content?.[0]?.text ?? '{}'))
    } finally { db.close() }
  }

  // 1. Tailscale signed out -> check reports exact missing state without making card.
  await say('/setup {"step":"phone","check":true}')
  const r1 = toolResults().at(-1)
  assert.equal(r1.ok, false)
  assert.equal(r1.missing, 'NeedsLogin')
  assert.match(r1.message, /signed out/)
  assert.doesNotMatch(r1.message, /Connect a phone/)
  assert.equal(app.app.store.state.cards.some(c => c.key === 'phone-pair'), false)

  // 2. Tailscale signed in and running -> check succeeds without creating card yet.
  tsState = { BackendState: 'Running', CertDomains: [NAME] }
  await say('/setup {"step":"phone","check":true}')
  const r2 = toolResults().at(-1)
  assert.deepEqual(r2, { ok: true, supported: true, ready: true, host: NAME })
  assert.equal(app.app.store.state.cards.some(c => c.key === 'phone-pair'), false)

  // 3. Make Android phone QR card: updates live origin without closing WebSocket, private serve (no Funnel).
  await say('/setup {"step":"phone","phone":"android"}')
  assert.equal(closed, false, 'WebSocket stays connected — no restart needed')
  const r3 = toolResults().at(-1)
  assert.equal(r3.ok, true)
  assert.equal(r3.card, 'phone-pair')
  assert.equal(r3.phone, 'android')
  assert.match(r3.origin, new RegExp(`^https://${NAME.replaceAll('.','\\.')}:\\d+$`))
  assert.equal(tsConfig.AllowFunnel, undefined, 'never opens Funnel')
  assert.equal(app.app.origin, r3.origin, 'live origin updated immediately')
  // Server immediately accepts requests using the new Tailscale host without restart.
  const newHost = new URL(r3.origin).host
  const overTs = await rawReq('GET', '/health', { host: newHost })
  assert.equal(overTs.status, 200, 'live server accepts new Tailscale Host header immediately')

  // Browser received the QR drawing on card phone-pair, and it is marked first:true for auto-deal!
  const pairCard = await until(() => heard.map(m => m.snapshot?.cards?.find(c => typeof c === 'object' && c.key === 'phone-pair')).filter(Boolean).at(-1))
  assert.ok(pairCard, 'browser received phone-pair card')
  assert.equal(pairCard.first, true, 'phone-pair card auto-deals')
  const qrDrawing = pairCard.versions.at(-1).drawing
  assert.match(qrDrawing, /aria-label="QR code to connect your phone"/)
  assert.match(qrDrawing, /fill="#000000"/)
  assert.match(qrDrawing, /fill="#FEFEFE"/)

  // Security: neither log.jsonl nor pi-durable/one.sqlite contains the QR code or pairing hash!
  const pairFiles = readdirSync(join(home,'pairing'))
  assert.equal(pairFiles.length, 1, 'exactly one active single-use pairing file')
  const logText = readFileSync(join(home,'threads/one/log.jsonl'),'utf8')
  const dbText = JSON.stringify(toolResults())
  assert.doesNotMatch(logText, /QR code to connect your phone/, 'QR SVG is never in log.jsonl')
  assert.doesNotMatch(logText, /#FEFEFE|#000000/, 'QR modules never in log.jsonl')
  assert.doesNotMatch(logText, new RegExp(pairFiles[0]), 'pairing hash never in log.jsonl')
  assert.doesNotMatch(dbText, /QR code|pair#|#000000/, 'QR or code never returned to model')
  assert.doesNotMatch(dbText, new RegExp(pairFiles[0]), 'pairing hash never returned to model')

  // Onboarding step `phone` is marked done on disk.
  assert.equal(JSON.parse(readFileSync(join(home,'threads/one/onboarding.json'),'utf8')).done.phone, 'done')

  // 4. iPhone QR card says plainly there is no iPhone app yet and opens in Safari -> Add to Home Screen.
  const beforeIphone = heard.length
  await say('/setup {"step":"phone","phone":"iphone"}')
  const iphoneCard = await until(() => heard.slice(beforeIphone).map(m => m.snapshot?.cards?.find(c => typeof c === 'object' && c.key === 'phone-pair')).filter(Boolean).at(-1))
  const iphoneWords = iphoneCard.versions.at(-1).words
  assert.match(iphoneWords.body, /no iPhone app yet/)
  assert.match(iphoneWords.body, /Safari/)
  assert.match(iphoneWords.body, /Add to Home Screen/)
  assert.equal(readdirSync(join(home,'pairing')).length, 1, 'old unused pairing file was cleaned up on replacement')

  // 5. Phone scans the single-use code -> POST /pair succeeds once over the new origin, card immediately switches to "Phone connected", second use fails 401!
  const beforePair = heard.length
  const firstPair = await rawReq('POST', '/pair', { host: newHost, origin: r3.origin, 'content-type': 'application/json' }, JSON.stringify({ secret: lastCode }))
  assert.equal(firstPair.status, 200, 'single-use phone code pairs over the new Tailscale origin')
  assert.match(String(firstPair.headers['set-cookie'] ?? ''), /Secure/, 'cookie is Secure over https origin')
  const secondPair = await rawReq('POST', '/pair', { host: newHost, origin: r3.origin, 'content-type': 'application/json' }, JSON.stringify({ secret: lastCode }))
  assert.equal(secondPair.status, 401, 'code works once and is rejected on reuse')
  const connectedCard = await until(() => heard.slice(beforePair).map(m => m.snapshot?.cards?.find(c => typeof c === 'object' && c.key === 'phone-pair')).find(c => c && /Phone connected/.test(c.versions.at(-1).drawing ?? '')))
  assert.ok(connectedCard, 'open browser card switches immediately to Phone connected')
  assert.doesNotMatch(connectedCard.versions.at(-1).drawing, /QR code/, 'QR is cleared from view once used')
  assert.doesNotMatch(readFileSync(join(home,'threads/one/log.jsonl'),'utf8'), new RegExp(lastCode), 'raw pairing code never in log.jsonl')
  assert.doesNotMatch(JSON.stringify(toolResults()), new RegExp(lastCode), 'raw pairing code never in model context')

  ws.close()
  await app.close(); app = null

  // 6. Restart reloads savedOrigin from phoneFile, and old QR is NOT shown on phone-pair (shows Code closed fallback).
  app = await start({
    home, port: 0, discover: async () => [['faux/faux-1','Preview one']],
    phone: { supported: true, file: phoneFile, verify: async () => true, retryMs: 10 },
  })
  assert.equal(app.app.origin, r3.origin, 'restarted server reloads saved phone origin')
  const afterRestart = app.app.view().snapshot.cards.find(c => c.key === 'phone-pair')
  assert.doesNotMatch(afterRestart.versions.at(-1).drawing, /QR code/, 'restarted server never shows old QR')
  assert.match(afterRestart.versions.at(-1).drawing, /Code closed/)
})

test('on Linux without Tailscale support, setup({step:"phone"}) says plainly that the phone comes later',async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const { setTimeout: wait } = await import('node:timers/promises')
  const until = async check => { for (let i = 0; i < 600; i++) { const hit = check(); if (hit) return hit; await wait(15) } throw Error('timeout') }
  const home = mkdtempSync(join(tmpdir(),'way-in-linux-phone-'))
  const app = await start({ home, port: 0, discover: async () => [['faux/faux-1','Preview one']], phone: { supported: false } })
  t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})})
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const { brain, store } = app.app
  const n = store.events.filter(e => e?.type === 'turn.ended').length
  brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text:'/setup {"step":"phone"}'}]}))
  await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true})
  const res = db.prepare('SELECT record FROM entries ORDER BY id').all()
    .map(r => JSON.parse(r.record).model).flat().filter(m => m?.role === 'toolResult')
    .map(m => JSON.parse(m.content?.[0]?.text ?? '{}')).at(-1)
  db.close()
  assert.equal(res.ok, false)
  assert.equal(res.supported, false)
  assert.equal(res.missing, 'platform')
  assert.match(res.message, /Linux.*comes later/)
})

test('onboarding reports Gemini found, absent, or signed out via Antigravity and never installs or reads sign-in', async t => {
  const { fileURLToPath } = await import('node:url')
  const { clearAntigravityCache } = await import('./pi/antigravity.mjs')
  const FAKE_AGY = fileURLToPath(new URL('./pi/test/fixtures/fake-agy.mjs', import.meta.url))

  // 1. Found: Gemini models appear in /onboarding/models and can finish onboarding
  clearAntigravityCache()
  const fakeOk = mkdtempSync(join(tmpdir(), 'way-in-agy-ok-'))
  t.after(() => rmSync(fakeOk, { recursive: true, force: true }))
  const home1 = mkdtempSync(join(tmpdir(), 'way-in-gem-ok-'))
  const app1 = await start({ home: home1, port: 0, discover: async () => [], antigravity: { command: process.execPath, args: [FAKE_AGY, fakeOk] } })
  t.after(async () => { await app1.close(); rmSync(home1, { recursive: true, force: true }) })
  const pair1 = await fetch(app1.url + '/pair', { method: 'POST', headers: { origin: app1.url }, body: JSON.stringify({ secret: app1.link.split('#')[1] }), redirect: 'manual' })
  const c1 = pair1.headers.get('set-cookie')?.split(';')[0]
  const ask1 = (p, body) => fetch(app1.url + p, { headers: { cookie: c1, origin: app1.url, ...(body && { 'content-type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }) })
  const found = await (await ask1('/onboarding/models')).json()
  assert.equal(found.antigravity, 'ready')
  assert.deepEqual(found.models.map(([k]) => k), ['antigravity/gemini-3-pro-high', 'antigravity/gemini-3-flash'])
  assert.equal((await ask1('/onboarding/finish', { model: 'antigravity/gemini-3-pro-high' })).status, 200)
  assert.equal(JSON.parse(readFileSync(join(home1, 'threads/one/meta.json'), 'utf8')).model, 'antigravity/gemini-3-pro-high')

  // 2. Absent: antigravity is 'absent' and no models returned
  clearAntigravityCache()
  const home2 = mkdtempSync(join(tmpdir(), 'way-in-gem-abs-'))
  const app2 = await start({ home: home2, port: 0, discover: async () => [], antigravity: { command: '/nonexistent-agy-test' } })
  t.after(async () => { await app2.close(); rmSync(home2, { recursive: true, force: true }) })
  const pair2 = await fetch(app2.url + '/pair', { method: 'POST', headers: { origin: app2.url }, body: JSON.stringify({ secret: app2.link.split('#')[1] }), redirect: 'manual' })
  const c2 = pair2.headers.get('set-cookie')?.split(';')[0]
  const abs = await (await fetch(app2.url + '/onboarding/models', { headers: { cookie: c2, origin: app2.url } })).json()
  assert.equal(abs.antigravity, 'absent')
  assert.deepEqual(abs.models, [])

  // 3. Signed out: antigravity is 'signed-out'
  clearAntigravityCache()
  const fakeOut = mkdtempSync(join(tmpdir(), 'way-in-agy-out-'))
  t.after(() => rmSync(fakeOut, { recursive: true, force: true }))
  writeFileSync(join(fakeOut, 'config.json'), JSON.stringify({ crashOnStart: 'not signed in', crashCode: 1 }))
  const home3 = mkdtempSync(join(tmpdir(), 'way-in-gem-out-'))
  const app3 = await start({ home: home3, port: 0, discover: async () => [], antigravity: { command: process.execPath, args: [FAKE_AGY, fakeOut] } })
  t.after(async () => { await app3.close(); rmSync(home3, { recursive: true, force: true }) })
  const pair3 = await fetch(app3.url + '/pair', { method: 'POST', headers: { origin: app3.url }, body: JSON.stringify({ secret: app3.link.split('#')[1] }), redirect: 'manual' })
  const c3 = pair3.headers.get('set-cookie')?.split(';')[0]
  const out = await (await fetch(app3.url + '/onboarding/models', { headers: { cookie: c3, origin: app3.url } })).json()
  assert.equal(out.antigravity, 'signed-out')
  assert.deepEqual(out.models, [])

  // 4. setup.js lists Gemini beside Claude & ChatGPT, uses standalone agy CLI installer (never desktop download), removes "Something else", guards active sign-in, and includes Name/Phone/Reveal steps.
  const setupSrc = readFileSync(new URL('../plugins/onboarding/setup.js', import.meta.url), 'utf8')
  const setupCss = readFileSync(new URL('../plugins/onboarding/setup.css', import.meta.url), 'utf8')
  assert.match(setupSrc, /What should think first in \$\{called\(\)\}\?/)
  assert.doesNotMatch(setupSrc, /Something else/)
  assert.match(setupSrc, /id:\s*'google',\s*name:\s*'Gemini'/)
  assert.match(setupSrc, /curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash/)
  assert.doesNotMatch(setupSrc, /antigravity\.google\/download/)
  assert.match(setupSrc, /What you say to Gemini goes to Google\./)
  assert.match(setupSrc, /never reads, copies or stores your Google sign-in/)
  assert.match(setupSrc, /signingIn && \['fetching', 'browser'\]\.includes\(signingIn\.at\)/)
  assert.match(setupSrc, /What would you like to call your exocortex\?/)
  assert.match(setupSrc, /Swipe to reveal your first card\./)
  assert.match(setupCss, /#page:has\(\.setup\.card\):has\(#dock:empty\)\s*\{\s*--floor:\s*var\(--top\);/)
})
