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
test('as an app it opens the sign-in itself, one of the four and nothing else',async t => {
  const home = mkdtempSync(join(tmpdir(),'way-in-')), dir = join(home,'threads/one'), opened = []
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'meta.json'),'{"format":3}')
  const it = onboarding(dir,'cards',async () => [],async () => true,async id => { opened.push(id) })
  it.voice = {connected:() => false}
  const ask = async (route, given) => {
    let said
    await it.handle({method:given ? 'POST' : 'GET',headers:{'content-type':'application/json'}},{},route,{json:(_,data,code) => { said = [code,data] },body:async () => JSON.stringify(given)})
    return said
  }
  assert.equal((await ask('/onboarding/state'))[1].opens,true)
  assert.equal((await ask('/onboarding/sign-in',{id:'google'}))[0],200)
  assert.equal((await ask('/onboarding/sign-in',{id:'../../evil'}))[0],400)
  assert.deepEqual(opened,['google'])
  const plain = await open(t)
  assert.equal((await (await plain.ask('/onboarding/state')).json()).opens,false,'started by hand it shows the command')
  assert.equal((await plain.ask('/onboarding/sign-in',{id:'google'})).status,403)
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
test('hello card matches local voice without falsely naming ElevenLabs',() => {
  const speakOnly = hello({voice:true,hears:false,kind:'local',name:'Olive'})
  assert.doesNotMatch(speakOnly.text,/ElevenLabs/)
  assert.match(speakOnly.text,/Press the red Aa/)
  assert.doesNotMatch(speakOnly.say,/red button/)
  const both = hello({voice:true,hears:true,kind:'local',name:'Olive'})
  assert.doesNotMatch(both.text,/ElevenLabs/)
  assert.match(both.text,/Press the red button/)
  const cloud = hello({voice:true,hears:false,kind:'elevenlabs',name:'Olive'})
  assert.match(cloud.text,/ElevenLabs/)
})
