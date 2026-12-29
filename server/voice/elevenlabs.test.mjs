// The voice, on somebody's own account: where the key goes and where it never does, and what each failure is called.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let answer
const asked = [], server = createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  const it = {url:req.url,key:req.headers['xi-api-key'],body:Buffer.concat(parts).toString('latin1')}
  asked.push(it)
  const [code,body] = answer(it)
  res.writeHead(code).end(typeof body === 'string' ? body : JSON.stringify(body))
}).listen(0,'127.0.0.1')
await once(server,'listening')
process.env.BLANK_ELEVENLABS = 'http://127.0.0.1:' + server.address().port
const { codeOf, rankVoices, speaker } = await import('./elevenlabs.mjs')
after(() => server.close())

const KEY = 'sk_' + 'a1'.repeat(24), VOICE = 'voiceaaaa1', OTHER = 'voicebbbb2', no = code => ({detail:{code,status:code,message:'never shown'}})
const fine = ({url}) => url.startsWith('/v2/voices') ? [200,{voices:[{voice_id:VOICE,category:'premade'},{voice_id:OTHER,category:'generated'}]}] : url.startsWith('/v1/speech-to-text') ? [200,{text:' Hello there. ',audio_duration_secs:2.4}] : [200,'mp3']
function bench(t) {
  const home = mkdtempSync(join(tmpdir(),'voice-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  asked.length = 0; answer = fine
  return home
}
const fails = (promise, code) => assert.rejects(promise,error => { assert.equal(error.code,code); assert.equal(error.message,code); return true })

test('what ElevenLabs says becomes one of a few codes',() => {
  for (const [status,said,code] of [[401,'invalid_api_key','key'],[401,'quota_exceeded','credits'],[402,'','credits'],[403,'insufficient_permissions','rights'],[403,'model_access_denied','model'],
    [404,'voice_not_found','voice'],[429,'system_busy','busy'],[500,'internal_error','down'],[401,'','key']]) assert.equal(codeOf(status,said),code,`${status} ${said}`)
})
test('a voice is taken from the account, and a copy of somebody’s own comes last',() => {
  assert.deepEqual(rankVoices([{voice_id:'cloned0001',category:'cloned'},{voice_id:'library001',category:'professional'},{voice_id:'../../etc',category:'premade'},{voice_id:'premade001',category:'premade',labels:{language:'en'}}]),['premade001','library001','cloned0001'])
})
test('a key is tried by saying something, and only then kept, for its owner alone',async t => {
  const home = bench(t), voice = speaker(home), file = join(home,'credentials/elevenlabs')
  await fails(voice.connect('two words here','Hello.'),'shape')
  assert.equal(asked.length,0,'nothing is sent that cannot be a key')
  for (const [code,said] of [['key','invalid_api_key'],['credits','quota_exceeded'],['rights','insufficient_permissions']]) { answer = () => [401,no(said)]; await fails(voice.connect(KEY,'Hello.'),code) }
  assert.equal(voice.connected(),false)
  assert.throws(() => statSync(file))
  answer = fine
  mkdirSync(join(home,'credentials')); chmodSync(join(home,'credentials'),0o755)
  await voice.connect(` ${KEY}\n`,'Hello.')
  assert.equal(statSync(file).mode & 0o777,0o600)
  assert.equal(statSync(join(home,'credentials')).mode & 0o777,0o700)
  assert.deepEqual(readdirSync(join(home,'credentials')),['elevenlabs'])
  assert.ok(asked.every(it => !it.url.includes(KEY) && !it.body.includes(KEY)),'it travels in the header only')
  assert.equal(speaker(home).connected(),true,'and is there after a restart')
  assert.equal(voice.practice(),false)
})
test('the same words are paid for once, and a voice that is gone is replaced',async t => {
  const home = bench(t), voice = speaker(home)
  await fails(voice.say('Hello.'),'none')
  await voice.connect(KEY,'Hello.')
  asked.length = 0
  const [one,two] = await Promise.all([voice.say('The moon.'),voice.say('The moon.')])
  await voice.say('The moon.')
  assert.equal(one,two)
  assert.equal(readFileSync(one,'utf8'),'mp3')
  assert.equal(asked.length,1)
  answer = it => it.url.includes(VOICE) ? [404,no('voice_not_found')] : fine(it)
  await voice.say('The tide.')
  assert.equal(JSON.parse(readFileSync(join(home,'credentials/elevenlabs'),'utf8')).voice,OTHER)
})
test('the livelier model where the plan has it, else the other',async t => {
  const voice = speaker(bench(t))
  answer = it => it.body.includes('eleven_v4_turbo') ? [403,no('model_access_denied')] : fine(it)
  await voice.connect(KEY,'Hello.')
  assert.equal(asked.filter(it => it.url.startsWith('/v1/text')).length,2)
})
test('the same key writes down what was said',async t => {
  const home = bench(t), voice = speaker(home), sound = join(home,'recording')
  writeFileSync(sound,'sound')
  await voice.connect(KEY,'Hello.')
  assert.deepEqual(await voice.hear(sound),{text:'Hello there.',seconds:2})
  assert.match(asked.at(-1).body,/scribe_v3/)
})
