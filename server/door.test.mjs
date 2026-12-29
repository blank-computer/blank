import { tmpdir } from 'node:os'
// Who gets in: this computer's own address, one https name given at the start, and only a paired browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import { empty } from '../core/state.mjs'
import { whyBroken } from './pi/fault.mjs'
import { serve } from './server.mjs'

const name = 'desk.example.ts.net:8510', origin = 'https://' + name
const bench = tmpdir()
const until = async check => { for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(r => setTimeout(r,10)) } throw Error('timeout ' + check) }
const load = () => ({state:empty,words:new Map(),targets:new Map(),projects:[]})
async function open(t, given, env = {}) {
  mkdirSync(bench,{recursive:true})
  const home = mkdtempSync(join(bench,'check-door-')), dir = join(home,'threads/one')
  mkdirSync(dir,{recursive:true})
  mkdirSync(join(home,'pairing'))
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  for (const [k,v] of Object.entries(env)) { writeFileSync(join(home,'games'),v); process.env[k] = join(home,'games') }
  const app = serve(home,load,given)
  for (const k of Object.keys(env)) delete process.env[k]
  app.http.listen(0,'127.0.0.1')
  await once(app.http,'listening')
  t.after(async () => { await app.close(); rmSync(home,{recursive:true,force:true}) })
  const { port } = app.http.address(), local = '127.0.0.1:' + port
  const ask = (path,headers,body) => new Promise((done,no) => request({port,host:'127.0.0.1',path,headers,method:body ? 'POST' : 'GET'},res => {
    let text = ''
    res.on('data',d => { text += d }).on('end',() => done({status:res.statusCode,headers:res.headers,text}))
  }).on('error',no).end(body))
  const line = headers => new Promise(done => {
    const ws = new WebSocket(`ws://${local}/ws`,{headers})
    ws.on('open',() => { ws.close(); done(true) }).on('error',() => done(false))
  })
  const code = (words,age = 0) => {
    const file = join(home,'pairing',createHash('sha256').update(words).digest('hex')), at = Date.now() / 1000 - age
    writeFileSync(file,'')
    utimesSync(file,at,at)
  }
  return {app,ask,line,local,code,secret:readFileSync(join(home,'secret'),'utf8')}
}

test('the one named address is let in beside this computer’s own, and nothing else',async t => {
  const { ask, line, local, code } = await open(t,origin)
  code('here'); code('there'); const pair = JSON.stringify({secret:'here'})
  const paired = await ask('/pair',{host:name,origin},pair), cookie = paired.headers['set-cookie'][0]
  assert.match(cookie,/; HttpOnly; SameSite=Strict; Secure; Max-Age=\d+$/)
  const here = {cookie:cookie.split(';')[0]}
  assert.equal((await ask('/state',{host:name,origin,...here})).status,200)
  assert.equal((await ask('/state',{host:name,...here})).status,200)
  assert.equal(await line({host:name,origin,...here}),true)
  const near = await ask('/pair',{host:local,origin:'http://' + local},JSON.stringify({secret:'there'}))
  assert.doesNotMatch(near.headers['set-cookie'][0],/Secure/)
  assert.equal((await ask('/state',{host:local,...here})).status,200)
  for (const headers of [
    {host:'desk.example.ts.net'},{host:'desk.example.ts.net:8511'},{host:'evil.example:8510'},{host:name + '.evil.example'},{host:'localhost:' + local.split(':')[1]},
    {host:name,origin:'http://' + name},{host:name,origin:'https://desk.example.ts.net:8472'},{host:name,origin:'null'},{host:name,origin:'http://' + local},
    {host:local,origin},{host:'evil.example',origin},
  ]) {
    assert.equal((await ask('/state',{...headers,...here})).status,403,JSON.stringify(headers))
    assert.equal((await ask('/pair',headers,pair)).status,403)
    assert.equal(await line({...headers,...here}),false,JSON.stringify(headers))
  }
})

test('without a name only this computer’s own address is let in, and a name must be an https origin',async t => {
  const { ask, line, secret } = await open(t)
  const authorization = 'Bearer ' + secret
  assert.equal((await ask('/state',{host:name,origin,authorization})).status,403)
  assert.equal(await line({host:name,origin,authorization}),false)
  for (const wrong of ['http://desk.example.ts.net:8510',origin + '/',origin + '/x','https://a@' + name]) await assert.rejects(open(t,wrong),/https origin/)
})

test('unpaired gets the pairing page and nothing more; a link pairs once and only for an hour',async t => {
  const { ask, line, code, secret } = await open(t,origin), at = {host:name,origin}
  for (const path of ['/state','/page.js','/picture/1.aaaaaa.webp','/answers/x']) assert.equal((await ask(path,at)).status,401,path)
  for (const path of ['/upload','/transcribe']) assert.equal((await ask(path,at,'{}')).status,401)
  assert.match((await ask('/',at)).text,/<title>Pair/)
  assert.equal(await line(at),false)
  assert.equal(await line({...at,cookie:'blank3=' + '0'.repeat(32)}),false)
  const use = words => ask('/pair',at,JSON.stringify({secret:words}))
  code('fresh'); code('old',3700)
  const first = await use('fresh')
  assert.equal(first.status,200)
  assert.ok(!first.headers['set-cookie'][0].includes(secret))
  assert.equal(await line({...at,cookie:first.headers['set-cookie'][0].split(';')[0]}),true)
  for (const words of ['fresh','old','never','']) assert.equal((await use(words)).status,401,words)
  assert.equal((await ask('/pair',at,'{}')).status,400)
})

