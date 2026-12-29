// What it may read, over the wire, with an invented Google, invented chats and invented folders.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { CLIENT, MAILS, WHO, google, person } from './connect/stand-in.mjs'
import { gmail, wordsOf } from './connect/gmail.mjs'
import { chats } from './connect/chats.mjs'
import { places } from './connect/places.mjs'
import { answer, brief, clean, drawing, pictureOf, understanding } from './understand.mjs'
import { readDrawing, writeDrawing } from '../core/drawing.mjs'

for (const k of ['CLAUDE_CONFIG_DIR','CODEX_HOME','PI_CODING_AGENT_DIR','PI_CODING_AGENT_SESSION_DIR']) delete process.env[k] // they point at real chats, past any HOME
process.env.BLANK_MODELS = '/nonexistent'
process.env.BLANK_PI_AGENT_DIR = mkdtempSync(join(tmpdir(),'connect-pi-'))
const { start } = await import('./start.mjs')
after(() => rmSync(process.env.BLANK_PI_AGENT_DIR,{recursive:true,force:true}))
const until = async (check, what) => { for (let i = 0; i < 600; i++) { const hit = await check(); if (hit) return hit; await wait(20) } throw Error('timeout: ' + (what ?? check)) }
const temp = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(),'connect-'))); t.after(() => rmSync(dir,{recursive:true,force:true})); return dir }
const code = c => error => error.code === c

async function signedIn(t, g, home = temp(t)) {
  const mail = gmail(home,{stand:g.url})
  mail.client(CLIENT)
  const back = new URL((await fetch(mail.begin('http://127.0.0.1:1/connect/google'),{redirect:'manual'})).headers.get('location'))
  await mail.finish(back.searchParams)
  return {mail,home,back}
}
test('Gmail is connected only once the mailbox itself has answered, and is only read',async t => {
  const g = await google(); t.after(g.close)
  const home = temp(t), mail = gmail(home,{stand:g.url})
  assert.deepEqual([mail.state().ready,mail.state().connected],[false,false])
  assert.throws(() => mail.begin('x'),code('client'))
  assert.throws(() => mail.client({web:{client_id:'a.b.c.d',client_secret:'x'}}),code('client'))
  mail.client(CLIENT)
  const url = new URL(mail.begin('http://127.0.0.1:1/connect/google'))
  assert.equal(url.searchParams.get('scope'),'https://www.googleapis.com/auth/gmail.readonly')
  assert.equal(url.searchParams.get('code_challenge_method'),'S256')
  assert.equal(mail.state().connected,false,'asked is not connected')
  const back = new URL((await fetch(url,{redirect:'manual'})).headers.get('location'))
  await assert.rejects(mail.finish(new URLSearchParams({state:'made-up',code:back.searchParams.get('code')})),code('stale'))
  assert.equal(await mail.finish(back.searchParams),WHO)
  await assert.rejects(mail.finish(back.searchParams),code('stale'),'an answer counts once')
  for (const f of ['gmail','google-client.json']) assert.equal(statSync(join(home,'credentials',f)).mode & 0o777,0o600)
  const all = await mail.recent()
  assert.equal(all.length,MAILS.length,'every page of the list')
  assert.deepEqual([all[0].from.startsWith('Tove'),all[1].mine,all[5].bulk],[true,true,true])
  assert.ok(!all[0].text.includes('Did the dates'),'without what it answers')
  assert.ok(g.calls.every(c => /^GET |^POST \/(token|revoke)/.test(c)))
  assert.equal(gmail(home,{stand:g.url}).state().who,WHO,'after a restart')
  await mail.forget()
  assert.deepEqual([mail.state().connected,existsSync(join(home,'credentials/gmail')),g.calls.at(-1)],[false,false,'POST /revoke'])
})
test('what goes wrong at Google never looks connected',async t => {
  const g = await google(); t.after(g.close)
  const go = async () => signedIn(t,g)
  g.deny = true; await assert.rejects(go(),code('denied')); g.deny = false
  g.scope = 'openid'; await assert.rejects(go(),code('scope')); g.scope = 'https://www.googleapis.com/auth/gmail.readonly'
  g.api = false; await assert.rejects(go(),code('api')); g.api = true
  const {home} = await go()
  g.end()
  const later = gmail(home,{stand:g.url})
  await assert.rejects(later.recent(),code('ended'))
  assert.equal(later.state().connected,false)
})
test('a mail that is only a page is read as words',() => {
  const data = Buffer.from('<style>x{}</style><p>Hello &amp; welcome</p><p>Bye</p>').toString('base64url')
  assert.equal(wordsOf({mimeType:'text/html',body:{data}}),'Hello & welcome\nBye')
})
test('past chats: newest first, only the person’s own, copied whole, and the originals untouched',async t => {
  const from = temp(t), home = temp(t), files = person(from), before = files.map(f => [readFileSync(f,'utf8'),statSync(f).mtimeMs])
  const it = chats(home,{from,env:{}}), all = await it.find()
  assert.deepEqual(all.map(c => c.app),['claude','claude','codex','pi'])
  assert.deepEqual([all[0].folder,all[2].title],['glaze-notes','Work out postage for a bowl of 900 grams.'])
  const turns = await it.copy(all[0])
  assert.deepEqual(turns.map(x => x.mine),[true,false,true])
  const rows = readFileSync(join(home,'record',all[0].id,'log.jsonl'),'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual([rows[0].imported,rows.at(-1).blocks[0].text],[true,'I fire at 1240, always slow at the end.'])
  assert.deepEqual(files.map(f => [readFileSync(f,'utf8'),statSync(f).mtimeMs]),before)
  it.forget('../..'); it.forget(all[0].id)
  assert.deepEqual(readdirSync(join(home,'record')),[])
})
test('folders: found, looked at, never the whole computer, and no secrets',async t => {
  const from = temp(t), home = join(from,'.blank')
  mkdirSync(home); person(from)
  const it = places(home,{from})
  assert.deepEqual(it.found().map(it.name),['~/Projects','~/Documents','~/Notes'])
  for (const no of ['/','~','~/.claude','~/.blank','/nowhere',from + '/..',7]) assert.equal(it.check(no),null,String(no))
  const said = await it.glance('~/Projects')
  assert.match(said,/glaze-notes\/.*\n  # Glaze notes Every firing/)
  assert.doesNotMatch(said,/\.env|TOKEN/)
})
test('an answer that is no answer is none, and its front is a drawing the page takes',() => {
  assert.equal(answer('I would rather not.'),null)
  assert.equal(answer('{"known":"x"}'),null)
  const got = answer('Here:\n{"known":"She fires clay.","text":"**You make bowls.**","front":{"you":"You make bowls & <vases>","next":[{"when":"5 Jan","what":"Cups"},7,{"what":"A thing far too long to stand on a card front at all"}],"picture":"<path d=\\"M10 40H90L70 90H30Z\\" fill=\\"#121212\\"/>"},"say":"Hello."}')
  assert.ok(readDrawing(drawing(got.front).replace(/viewBox="[^"]*"/,'')))
  assert.equal(got.front.next.length,2)
  // The picture stays when the words are corrected, and one that is not only plain shapes in the three colours is left out.
  assert.equal(pictureOf(writeDrawing(readDrawing(drawing(got.front)))),got.front.picture)
  for (const bad of ['</g><g>','<image href="x"/>','<text>x</text>','<rect width="9" height="9" fill="#FF0000"/>','<circle class="go" r="3"/>']) assert.equal(clean({...got.front,picture:bad}).picture,'',bad)
  assert.match(drawing(clean({you:'You sing',next:[{when:'5 Jan',what:'Choir'}]})),/5 Jan<\/tspan><tspan x="66" dy="24">Choir/)
  for (const none of [null,[],['Bowls'],{you:'You make bowls'},{next:[{what:'x'}]}]) assert.equal(drawing(clean(none)),undefined)
  assert.match(brief('MAIL','','=== a ==='),/=== a ===\nMAIL\n=== a ===$/)
})
// The rounds, with a brain that only writes down what it is given.
function pretend(answers) {
  const it = {notes:'',cards:[],briefs:[],ids:[],key:'claude-code/x',known:() => it.notes,model:() => it.key,context:() => ({name:'X'}),
    understood(c) { if (c.known) it.notes = c.known; if (c.text) it.cards.push(c) },async read(id, text) { it.ids.push(id); it.briefs.push(text); return answers.length > 1 ? answers.shift() : answers[0] }}
  return it
}
const GOOD = JSON.stringify({known:'notes',front:{you:'You make bowls',next:[{when:'5 Jan',what:'Cups'}]},text:'**You make bowls.**',say:'Hi.'})
const NONE = {state:() => ({connected:false,who:null}),forget:async () => {}}
test('it reads what was said yes to and nothing else, and older chats bring no new card',async t => {
  const from = temp(t), home = temp(t); person(from,{many:60})
  const past = chats(home,{from,env:{}}), all = await past.find(), brain = pretend([GOOD])
  const it = understanding(home,{mail:NONE,past,work:places(home,{from}),pause:0,again:0}); t.after(() => it.close())
  await it.yes([all[1].id],'claude-code/x')
  it.begin(brain)
  await until(() => brain.cards.length && !it.reading())
  assert.match(brain.briefs[0],/celadon/); assert.doesNotMatch(brain.briefs[0],/shows my bowls/,'left out')
  await until(() => existsSync(join(home,'record')) && readdirSync(join(home,'record')).length === all.length - 1)
  assert.equal(brain.cards.length,1)
  assert.doesNotMatch(brain.briefs.join(''),/WHERE THEIR WORK/)
  assert.equal(it.folder('~/Projects'),'~/Projects')
  await until(() => brain.cards.length === 2)
  assert.match(brain.briefs.at(-1),/Glaze notes/); assert.doesNotMatch(brain.briefs.at(-1),/celadon/,'read once')
  assert.deepEqual(await it.so(),{mail:false,chats:{allowed:all.length - 1,read:all.length - 1},folders:['~/Projects']})
  await it.no()
  assert.deepEqual(readdirSync(join(home,'record')),[]); assert.equal((await it.state()).chats.yes,false)
})
test('a yes is for the maker that was named',async t => {
  const from = temp(t), home = temp(t); person(from)
  const it = understanding(home,{mail:NONE,past:chats(home,{from,env:{}}),work:places(home,{from}),pause:0}), brain = pretend([GOOD]); t.after(() => it.close())
  await it.yes([],'google/y')
  it.begin(brain)
  await wait(150)
  assert.equal(brain.briefs.length,0)
  assert.equal((await it.state()).chats.yes,false)
})
test('a word of the person’s own is not written over, and a reading cut off by a restart is the same one',async t => {
  const from = temp(t), home = temp(t); person(from)
  const make = () => understanding(home,{mail:NONE,past:chats(home,{from,env:{}}),work:places(home,{from}),pause:0,again:0})
  let it = make(), brain = pretend([GOOD]), let_
  it.folder('~/Projects')
  const read = brain.read
  brain.read = async (...a) => { await read(...a); if (brain.ids.length === 1) await new Promise(done => { let_ = done }); return GOOD }
  it.begin(brain)
  await until(() => let_)
  brain.notes = 'THEY SAID: no bowls, only vases'
  let_()
  await until(() => brain.cards.length)
  assert.match(brain.briefs[1],/THEY SAID: no bowls/)
  await it.close()
  it = make(); it.folder('~/Notes')
  const cutOff = pretend([GOOD]); cutOff.read = async id => { cutOff.ids.push(id); await it.close(); return null }
  it.begin(cutOff)
  await until(() => cutOff.ids.length); await wait(50)
  it = make(); const next = pretend([GOOD]); it.begin(next); t.after(() => it.close())
  await until(() => next.cards.length)
  assert.equal(next.ids[0],cutOff.ids[0])
})
test('a model that gives no answer is said once, and nothing is ticked off',async t => {
  const from = temp(t), home = temp(t); person(from)
  const it = understanding(home,{mail:NONE,past:chats(home,{from,env:{}}),work:places(home,{from}),pause:0,again:0}), brain = pretend(['sorry']); t.after(() => it.close())
  it.folder('~/Projects'); it.begin(brain)
  await until(() => brain.cards.length && !it.reading())
  assert.deepEqual([brain.cards.length,brain.cards[0].key,brain.briefs.length],[1,'reading',3])
  assert.equal(JSON.parse(readFileSync(join(home,'connected.json'))).read.folders,undefined)
})
test('the whole way over the wire: connected, read, one card, told to the mind, and taken back',async t => {
  const g = await google(), from = temp(t), home = join(temp(t),'blank'), was = {HOME:process.env.HOME,BLANK_GOOGLE:process.env.BLANK_GOOGLE}
  person(from); Object.assign(process.env,{HOME:from,BLANK_GOOGLE:g.url})
  const app = await start({home,port:0,discover:async () => [['faux/faux-1','Preview one']]})
  t.after(async () => { await app.close(); await g.close(); for (const [k,v] of Object.entries(was)) v === undefined ? delete process.env[k] : process.env[k] = v })
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]})}), cookie = paired.headers.get('set-cookie').split(';')[0]
  const ask = async (path, body) => { const r = await fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)})}); return {status:r.status,...await r.json().catch(() => ({}))} }
  const rows = () => readFileSync(join(home,'threads/one/log.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.equal((await fetch(app.url + '/onboarding/connect')).status,401)
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/way',{step:'connect',model:'faux/faux-1'})).status,200)
  assert.equal((await ask('/onboarding/state')).way.step,'connect')
  assert.equal((await ask('/onboarding/connect/gmail',{do:'begin'})).error,'client')
  assert.equal((await ask('/onboarding/connect/gmail',{do:'client',client:CLIENT})).status,200)
  const {url} = await ask('/onboarding/connect/gmail',{do:'begin'})
  const page = await (await fetch(url)).text() // back at blank, in a browser without the cookie
  assert.match(page,/Your mail is connected/)
  assert.match(await (await fetch(app.url + '/connect/google?state=x&code=y')).text(),/too old/)
  assert.equal((await ask('/onboarding/connect')).gmail.who,WHO)
  assert.equal((await ask('/onboarding/connect')).chats.count,4,'only the invented chats')
  assert.equal((await ask('/onboarding/connect/chats',{yes:true,out:[],model:'someone/else'})).status,400)
  assert.equal((await ask('/onboarding/connect/chats',{yes:true,out:[],model:'faux/faux-1'})).status,200)
  assert.equal((await ask('/onboarding/connect/work',{path:'/etc/nowhere'})).status,422)
  assert.equal((await ask('/onboarding/connect/work',{path:'~/Projects'})).name,'~/Projects')
  assert.equal(rows().filter(r => r.type === 'message').length,0,'nothing is read before the way in is over')
  assert.equal((await ask('/onboarding/finish',{model:'faux/faux-1'})).status,200)
  const made = await until(() => rows().find(r => r.cards?.[0].key === 'understood'),'the card')
  assert.match(made.text,/Mail with Tove Berg/); assert.ok(made.cards[0].drawing)
  assert.equal(rows().filter(r => r.type === 'message').length,2,'the hello and this one')
  assert.ok(rows().some(r => r.type === 'known'))
  const {brain,store} = app.app
  brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text:'Hello'}]}))
  await until(() => rows().some(r => r.type === 'turn.ended'))
  // Corrected by talking: the same card in a new version, the notes under it, and no key of that name twice.
  const say = async text => { const n = rows().filter(r => r.type === 'turn.ended').length; brain.submit(store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]})); await until(() => rows().filter(r => r.type === 'turn.ended').length > n) }
  await say('/known ' + JSON.stringify({text:'THEY SAID: only vases',words:'**You make vases.**',front:{you:'You make vases',next:[{when:'9 Jan',what:'Sizes to Tove'}]},say:'Vases it is.'}))
  assert.equal(brain.known(),'THEY SAID: only vases')
  const card = () => app.app.view().snapshot.cards.filter(c => c.key === 'understood')
  assert.deepEqual([card().length,card()[0].versions.length],[1,2])
  await say('/known {"text":""}')
  assert.deepEqual([brain.known(),card()[0].versions.length],['',2],'forgotten, and no new card')
  await say('/setup {"step":"connect"}')
  assert.match(JSON.stringify(rows()),/requested window unavailable/)
  for (const path of ['/connect','/connect/chats','/connect/work','/voice']) assert.equal((await fetch(app.url + path,{headers:{cookie}})).status,200,path)
  assert.equal((await ask('/onboarding/way',{step:'voice',model:'faux/faux-1'})).status,400)
  assert.equal((await ask('/onboarding/connect/gmail',{do:'forget'})).status,200)
  assert.equal((await ask('/onboarding/connect/chats',{yes:false})).status,200)
  const now = await ask('/onboarding/connect')
  assert.deepEqual([now.gmail.connected,now.chats.yes,existsSync(join(home,'record')) ? readdirSync(join(home,'record')).length : 0],[false,false,0])
  const text = JSON.stringify(rows())
  assert.ok(!text.includes('practice-secret') && !text.includes('refresh'),'no key in the record')
})
