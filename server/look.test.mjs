// The person's look: what is taken, what is refused, and that nothing in it stops blank.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'

process.env.BLANK_PI_AGENT_DIR = mkdtempSync(join(tmpdir(),'look-pi-'))
const { CONTRACT, THEMES, WALLS, check, contrast, css, icon, looks, readLook, tones, wall } = await import('./look.mjs')
const { letters } = await import('../plugins/cards/page/mark.mjs')
const { hello } = await import('../plugins/onboarding/hello.mjs')
const { readDrawing } = await import('../core/drawing.mjs')
const { start } = await import('./start.mjs')
const { serve } = await import('./server.mjs')
const { empty } = await import('../core/state.mjs')
const ROOT = join(import.meta.dirname,'..')

function place(t, look) {
  const home = mkdtempSync(join(tmpdir(),'look-')), dir = join(home,'plugins/look')
  mkdirSync(dir,{recursive:true})
  const write = it => writeFileSync(join(dir,'look.json'),typeof it === 'string' ? it : JSON.stringify(it))
  if (look !== undefined) write(look)
  t.after(() => rmSync(home,{recursive:true,force:true}))
  return {home,dir,write}
}
async function open(t, look) {
  const at = place(t)
  rmSync(at.home,{recursive:true}) // a first start wants an empty home
  const app = await start({home:at.home,port:0,discover:async () => [['faux/preview','Preview one']]})
  mkdirSync(at.dir,{recursive:true})
  if (look) at.write(look)
  t.after(() => app.close())
  const paired = await fetch(app.url + '/pair',{method:'POST',headers:{origin:app.url},body:JSON.stringify({secret:app.link.split('#')[1]}),redirect:'manual'})
  const cookie = paired.headers.get('set-cookie')?.split(';')[0]
  const ask = (path, body, more = {}) => fetch(app.url + path,{headers:{cookie,origin:app.url,...(body && {'content-type':'application/json'})},...(body && {method:'POST',body:JSON.stringify(body)}),...more})
  return {...at,app,ask,text:async path => (await ask(path)).text()}
}
const drawing = inside => `<svg viewBox="0 0 1000 1000">${inside}</svg>`

test('without a look nothing is added to the page',t => {
  const {home} = place(t), {look,wrong} = readLook(home)
  assert.deepEqual([wrong,look.name,css(look),wall(look)],[[],'blank','',null])
})
test('a broken look falls back, and a wrong part takes only itself along',t => {
  const {home,write} = place(t), plain = readLook(home).look
  for (const bad of ['','{','[]','null','7','"x"',{},{contract:CONTRACT + 1},{contract:'1'}]) {
    write(bad)
    const got = readLook(home)
    assert.deepEqual(got.look,plain,JSON.stringify(bad)); assert.equal(got.wrong.length,1)
  }
  write({contract:CONTRACT,name:'Olive',corners:'round',wallpaper:'sun',motion:99,extra:1,constructor:2})
  const {look,wrong} = readLook(home)
  assert.deepEqual([look.name,look.wallpaper,look.corners,look.motion,wrong.length],['Olive','sun',1,1,4])
  write({contract:CONTRACT + 1,name:'Olive',theme:'night'})
  assert.deepEqual([readLook(home).look.name,readLook(home).look.colours],['Olive',plain.colours],'a name outlives a contract')
})
test('nothing from the internet, no script and no css gets in',() => {
  const refused = part => assert.equal(check({contract:1,...part},'/nowhere').wrong.length,1,JSON.stringify(part))
  for (const s of ['<script>alert(1)</script>','<image href="https://a.b/c.png"/>','<rect width="9" height="9" fill="url(https://a.b/c)"/>','<rect width="9" height="9" onclick="x()"/>','<rect style="background:url(//a.b)" width="9" height="9"/>','<use href="#a"/>','<foreignObject/>'])
    for (const part of ['wallpaper','icon']) refused({[part]:drawing(s)})
  for (const name of ['','<b>x</b>','a"b','a\nb<','x'.repeat(25),'{name}',5]) refused({name})
  refused({colours:{ground:'red; } body { display:none'}})
  refused({colours:{paper:'#FFFFFF'}})
  for (const words of ['Arial','https://a.b/c.woff2','../../secret.woff2','gone.woff2']) refused({type:{words}})
  refused({css:'body{}'})
})
test('what cannot be read is refused, on what is made from the colours too',() => {
  assert.match(check({contract:1,colours:{soft:'#A0A0A0'}}).wrong[0],/cannot be read: soft/)
  assert.match(check({contract:1,colours:{accent:'#F0E0E0'}}).wrong[0],/hide the accent/)
  assert.match(check({contract:1,wallpaper:drawing('<rect width="1000" height="1000" fill="#333333"/>')}).wrong[0],/words cannot be read/)
  assert.deepEqual(check({contract:1,wallpaper:drawing('<rect width="1000" height="1000" fill="#EFE9E9"/>')}).wrong,[])
})
test('every theme with every wallpaper is whole and can be read',() => {
  assert.ok(THEMES.length >= 3)
  for (const theme of [undefined,...THEMES]) for (const wallpaper of WALLS) {
    const {look,wrong} = check({contract:1,theme,wallpaper}), t = tones(look.colours)
    assert.deepEqual(wrong,[],theme)
    assert.ok(contrast(t.room,t.ground) >= 4.5 && contrast(t['on-mic'],t.mic) >= 4.5 && contrast(t.mic,t.ground) >= 3,theme)
    const {theme:_,name,icon:__,...parts} = look
    assert.deepEqual(check({contract:1,...parts}).wrong,[],'a theme is held to what a person is held to')
    for (const c of (wall(look) ?? '').match(/#[0-9A-F]{6}/g) ?? []) assert.ok(contrast(c,t['room-soft']) >= 4.5,`${theme} ${wallpaper} ${c}`)
    assert.ok(contrast(t['on-accent'],t.accent) >= 4.5 && contrast(t.low,t.sheet) >= 4.5 && contrast(t['on-full'],t.full) >= 4.5,theme)
  }
})
test('the parts that came later: taken, refused, and nothing where they are left out',() => {
  const of = part => check({contract:1,...part}), one = part => assert.equal(of(part).wrong.length,1,JSON.stringify(part))
  for (const [part,name] of [[{parts:'tiles'},'--parts: tiles'],[{parts:'open'},'--parts: open'],[{signs:'words'},'--signs: words'],[{depth:'none'},'--edges: none'],[{depth:'ink'},'--c-hair: #121212'],[{air:1.2},'--air: 1.2'],[{width:1.8},'--wide: 1.8'],[{type:{weight:300}},'--f-thin: yes'],[{type:{size:1.4}},'--f-size: 1.4']]) {
    const {look,wrong} = of(part)
    assert.deepEqual(wrong,[]); assert.ok(css(look).includes(name + ';'),name)
  }
  for (const part of [{parts:'round'},{signs:'<b>'},{depth:'ink;}'},{air:2},{air:'1'},{width:1},{type:{weight:350.5}},{type:{weight:'bold'}},{type:{size:3}},{colours:{room:'red'}},{colours:{tray:'#121212'}}]) one(part)
  // Words that stand in the room have a colour of their own there, and theirs again on a card.
  const two = {ground:'#00664A',sheet:'#CDB9FF',tray:'#CDB9FF',ink:'#0B2A20',soft:'#3A3B5C',accent:'#C22F00'}
  assert.match(of({colours:two}).wrong[0],/ink on ground/)
  const {look,wrong} = of({colours:{...two,room:'#EFE8FF'}}), t = tones(look.colours)
  assert.deepEqual([wrong,t.mic,t.full],[[],'#CDB9FF','#00664A'],'the button has the colour of the cards where the accent would be lost')
  assert.match(css(look),/\.card, [^{]*\{ --ink: #0B2A20;[^}]*\}[^]*:root \{ [^}]*--ink: #EFE8FF;/)
  assert.deepEqual(of({theme:'mint',colours:{room:null,tray:null}}).look.theme,'mint')
  assert.equal(css(of({}).look),'')
})
test('a look changes no size and no place',() => {
  for (const theme of THEMES) assert.doesNotMatch(css(check({contract:1,theme}).look),/(?:^|[ ;{])(?:width|height|padding|margin|font-size|top|left|gap)\s*:|@import|https?:/)
})
test('the name in its own letters, and in plain ones where it has none',() => {
  for (const c of 'abcdefghijklmnopqrstuvwxyz0123456789') assert.ok(letters(c),c)
  assert.deepEqual([letters('blank').w,letters('blank').h],[1075,215])
  assert.equal(letters('Ζωή'),null)
  for (const name of ['blank','Olive','Ζωή','A & B','Zoë','Wwwwwwwwwwwwwwwwwwwwwwww']) {
    const it = hello({name}), svg = it.drawing.replace(/viewBox="[^"]*"/,'')
    assert.ok(readDrawing(svg),name); assert.ok(it.drawing.length < 16000,name)
    assert.ok(it.drawing.includes(`aria-label="${name.replace('&','&amp;')}.`),name)
    assert.match(icon({...check({contract:1}).look,name}),/^<svg /)
  }
  assert.match(hello({name:'Olive',voice:true}).say,/^Hello\. I’m Olive\./)
})
test('its name is on every page, and a change shows without a restart',async t => {
  const b = await open(t,{contract:1,name:'Olive & Co'})
  for (const path of ['/','/pair']) {
    const page = await b.text(path)
    assert.match(page,/<title>[^<]*Olive &amp; Co<\/title>/,path); assert.match(page,/id="look"/,path); assert.doesNotMatch(page,/\{name\}/,path)
  }
  const manifest = await (await fetch(b.app.url + '/manifest.webmanifest')).json()
  assert.deepEqual([manifest.name,manifest.short_name,manifest.icons[0].src],['Olive & Co','Olive & Co','/look/icon.png'])
  assert.equal((await fetch(b.app.url + '/look/icon.png')).headers.get('content-type'),'image/png')
  assert.equal(await b.text('/look/look.css'),'')
  b.write({contract:1,name:'Fern',theme:'night'})
  assert.match(await b.text('/look/look.css'),/--ground: #/); assert.match(await b.text('/'),/<title>Fern<\/title>/)
  b.write('{ broken')
  assert.equal(await b.text('/look/look.css'),''); assert.match(await b.text('/'),/<title>blank<\/title>/)
})
test('the page may name it and pick a wallpaper, and only a paired one',async t => {
  const b = await open(t)
  assert.equal((await fetch(b.app.url + '/look',{method:'POST',headers:{origin:b.app.url,'content-type':'application/json'},body:'{"name":"X"}'})).status,401)
  assert.equal((await b.ask('/look',{name:'<b>'})).status,422)
  assert.equal((await b.ask('/look',{wallpaper:drawing('')})).status,422)
  assert.ok(!existsSync(join(b.dir,'look.json')))
  assert.equal((await b.ask('/look',{name:'Olive',wallpaper:'tide'})).status,200)
  assert.deepEqual(JSON.parse(readFileSync(join(b.dir,'look.json'))),{contract:1,name:'Olive',wallpaper:'tide'})
  assert.equal((await b.ask('/look/wall.svg')).status,200)
  assert.equal((await b.ask('/look/icon/phone?v=old',{})).status,409)
  await b.ask('/onboarding/models')
  assert.equal((await b.ask('/onboarding/finish',{model:'faux/preview'})).status,200)
  assert.match(readFileSync(join(b.home,'threads/one/log.jsonl'),'utf8'),/Olive\. (Write|Say) what’s on your mind/)
})
test('the agent changes parts, themes keep the name, a wrong change changes nothing',async t => {
  const {home,dir} = place(t)
  let told = 0
  const it = looks(home,() => told++), read = () => JSON.parse(readFileSync(join(dir,'look.json')))
  t.after(it.close)
  await it.tool.call({name:'Olive',colours:{accent:'#0A6B4F'}})
  await it.tool.call({colours:{ink:'#0A0A0A'}})
  assert.deepEqual(read(),{contract:1,name:'Olive',colours:{accent:'#0A6B4F',ink:'#0A0A0A'}})
  const got = await it.tool.call({theme:'night',wallpaper:'dots'})
  assert.deepEqual(read(),{contract:1,name:'Olive',theme:'night',wallpaper:'dots'})
  assert.equal(got.before.colours.accent,'#0A6B4F')
  await assert.rejects(it.tool.call({colours:{ink:'#10141C'}}),/Nothing was changed/)
  assert.deepEqual([read().colours,told,(await it.tool.call({})).theme],[undefined,3,'night'])
  await it.tool.call({theme:'plain'})
  assert.deepEqual(read(),{contract:1,name:'Olive'})
  assert.deepEqual(readdirSync(dir),['look.json'],'it writes nothing else')
  writeFileSync(join(dir,'look.json'),'{ broken')
  it.read()
  await assert.rejects(it.tool.call({name:'Fern'}),/cannot be read/)
  assert.equal(readFileSync(join(dir,'look.json'),'utf8'),'{ broken','what someone wrote by hand is not thrown away')
})
test('asked for in the conversation, it is made through the engine and told to an open window',async t => {
  const home = mkdtempSync(join(tmpdir(),'look-asked-')), dir = join(home,'threads/one')
  mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'log.jsonl'),''); writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  const app = serve(home,() => ({state:empty,words:new Map(),targets:new Map(),projects:[]}))
  app.http.listen(0,'127.0.0.1'); await once(app.http,'listening')
  t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
  const ws = new WebSocket(`ws://127.0.0.1:${app.http.address().port}/ws`,{headers:{authorization:'Bearer ' + readFileSync(join(home,'secret'),'utf8')}}), heard = []
  ws.on('message',raw => heard.push(JSON.parse(raw)))
  await once(ws,'open'); ws.send(JSON.stringify({type:'hello',device:'phone'}))
  const until = async check => { for (let i = 0; i < 500; i++) { const hit = check(); if (hit) return hit; await wait(10) } throw Error('timeout ' + check) }
  await until(() => heard.some(m => m.look?.name === 'blank'))
  const visit = app.store.state.devices.find(d => d.device === 'phone').visit
  ws.send(JSON.stringify({type:'say',ref:'r1',visit,text:'/look {"name":"Olive","theme":"night"}',top:null}))
  await until(() => heard.some(m => m.look?.name === 'Olive'))
  assert.deepEqual(JSON.parse(readFileSync(join(home,'plugins/look/look.json'))),{contract:1,name:'Olive',theme:'night'})
  await until(() => app.store.events.some(e => e?.type === 'turn.ended'))
  assert.deepEqual(readdirSync(join(home,'plugins')),['look'])
})
test('a font of theirs is a font, in their folder',async t => {
  const {home,dir,write} = place(t), it = {contract:1,type:{words:'mine.woff2'}}
  write(it); writeFileSync(join(dir,'mine.woff2'),'<html>')
  assert.match(readLook(home).wrong[0],/no woff2 font/)
  writeFileSync(join(dir,'mine.woff2'),readFileSync(join(ROOT,'plugins/looks/fonts/fredoka.woff2')))
  assert.deepEqual(readLook(home).wrong,[])
})
test('no colour is written straight into the core again',() => {
  // The marks of the providers, films and what lies on a picture are the same in every look.
  const ON_PICTURES = /\.name \{|mask-image|mask:|\.turner|\.film|\.note|\.paused|\.save|\.scrub|--ground: #F5F4F4|\.falls/
  for (const f of ['plugins/cards/page/style.css','plugins/cards/page/browser.css','plugins/onboarding/setup.css'])
    for (const line of readFileSync(join(ROOT,f),'utf8').replace(/\/\*[^]*?\*\//g,'').split('\n'))
      if (!ON_PICTURES.test(line)) assert.doesNotMatch(line.replace(/var\(--[a-z-]+, [^)]*\)/g,''),/#[0-9a-f]{3,8}\b(?![^{]*\{)/i,`${f}: ${line.slice(0,160)}`)
})
