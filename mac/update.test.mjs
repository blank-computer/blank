import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { empty } from '../core/state.mjs'
import { serve } from '../server/server.mjs'
import { pairs } from './boot.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build, offer } from './release.mjs'
import { prepare, snapshot, updates } from './update.mjs'
import { scripted, session, fauxAssistantMessage } from '../server/pi/test/durable-helper.mjs'

const root = resolve(import.meta.dirname,'..')
const notes = {what:'Cards open faster.',why:'Less waiting.',downside:'The first visit takes longer.'}
const change = 'The wake-up hook is now called poll. An existing look method can still be used. Data is unchanged.'
const read = file => readFileSync(file,'utf8')
const spec = (dir,name) => JSON.parse(read(join(dir,'plugins',name,'plugin.json')))

// Install both lockfiles for real, offline. The fixture uses the test checkout's
// Pi and ws via normal ancestor resolution, keeping the two package trees tiny.
function bench(t,contract = 1) {
  const base = mkdtempSync(join(root,'.update-')), home = join(base,'personal'), src = join(base,'source')
  const out = join(base,'releases'), next = join(base,'program.next')
  t.after(() => rmSync(base,{recursive:true,force:true}))
  const {privateKey,publicKey} = generateKeyPairSync('ed25519')
  for (const name of ['LICENSE','core','server','plugins','mac']) cpSync(join(root,name),join(src,name),{
    recursive:true,verbatimSymlinks:true,filter:path => !path.endsWith('/node_modules')})
  const pkg = {version:'3.0.1',type:'module',name:'blank',blank:{record:3,contract,hook:contract === 1 ? 'look' : 'poll',
    changes:{2:change},publicKey:publicKey.export({format:'der',type:'spki'}).toString('base64')}}
  for (const dir of [src,join(src,'mac/pi')]) {
    writeFileSync(join(dir,'package.json'),JSON.stringify(pkg))
    writeFileSync(join(dir,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{name:pkg.name,version:pkg.version}}}))
  }
  for (const name of ['look','morning']) {
    const dir = join(home,'plugins',name)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'plugin.json'),JSON.stringify({contract:1,keep:'yes'}))
  }
  writeFileSync(join(home,'plugins/look/icon.png'),Buffer.from([0,2,255]))
  writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return null}})')
  writeFileSync(join(home,'secret'),'stay-here')
  const make = () => build(src,out,'steady',notes,privateKey)
  return {base,home,src,out,next,make,pkg,run:help => prepare(base,home,out,make(),help)}
}

test('a fitting release starts on loopback with a clean home and copied plugins, no model',async t => {
  const {next,home,run,src} = bench(t)
  const start = join(src,'server/start.mjs')
  writeFileSync(start,read(start).replace("console.log('ready')",String.raw`
    if (process.env.BLANK_PI_AGENT_DIR || process.env.BLANK_ORIGIN || process.env.BLANK_APP ||
      process.env.BLANK_PORT !== '0' || !it.url.startsWith('http://127.0.0.1:') ||
      !existsSync('plugins/look/icon.png') || readFileSync('secret','utf8') === 'stay-here' ||
      existsSync('credentials') || existsSync('pi-durable') || it.app.store.events.length !== 1)
        throw Error('not isolated')
    console.log('ready')`))
  const help = t.mock.fn()
  const result = await run(help)
  assert.equal(help.mock.callCount(),0)
  assert.equal(result.change.text,Object.values(notes).join(' '))
  assert.equal(result.stamp,snapshot(home))
  assert.deepEqual(spec(next,'morning'),spec(home,'morning'))
  assert.deepEqual(readFileSync(join(next,'plugins/look/icon.png')),Buffer.from([0,2,255]))
  assert.equal(read(join(home,'secret')),'stay-here')
  assert.ok(!existsSync(join(next,'home')))
  writeFileSync(join(home,'plugins/look/name'),'edited during rehearsal')
  assert.notEqual(result.stamp,snapshot(home))
})

test('the person’s Pi helper receives the failing copy and note without tools, binds a renamed hook and preserves the look',async t => {
  const {base,home,next,run} = bench(t,2)
  const {faux,models,model} = scripted()
  const agent = session({root:base},{models,model})
  const seen = []
  faux.setResponses([context => {
    seen.push(context)
    return fauxAssistantMessage('[{"name":"morning","method":"look"},{"name":"look"}]')
  }])
  try {
    const result = await run(async (id,brief) => (await (await agent.s.help(id,brief)).result).text)
    assert.equal(seen.length,1)
    assert.deepEqual(seen[0].messages[0].toolsAdded ?? [],[])
    assert.match(JSON.stringify(seen),/wake-up hook is now called poll/)
    assert.match(JSON.stringify(seen),/Need 2/)
    assert.match(JSON.stringify(seen),/export default/)
    assert.doesNotMatch(JSON.stringify(seen),/stay-here/)
    assert.match(result.change.text,/look, morning/)
    assert.deepEqual(spec(next,'morning'),{contract:2,method:'look',keep:'yes'})
    assert.deepEqual(spec(next,'look'),{contract:2,keep:'yes'})
    assert.deepEqual(spec(home,'morning'),{contract:1,keep:'yes'})
    assert.equal(spec(home,'look').contract,1)
  } finally { await agent.close() }
})

test('a helper cannot edit the core, disable a plugin or fake a method. Three attempts, then stop',async t => {
  const {home,next,src,run} = bench(t,2)
  const help = t.mock.fn(async () => [
    '[{"name":"../../blank/server/door.mjs","method":"look"},{"name":"look"}]',
    '[{"name":"morning","method":"look","disabled":true},{"name":"look"}]',
    '[{"name":"morning","method":"missing"},{"name":"look"}]'
  ][help.mock.callCount()-1])
  assert.equal(await run(help),null)
  assert.equal(help.mock.callCount(),3)
  assert.equal(spec(home,'morning').contract,1)
  assert.ok(!existsSync(join(home,'plugins/morning/disabled')))
  assert.equal(read(join(next,'blank/server/door.mjs')),read(join(src,'server/door.mjs')))
})

test('an unstartable rehearsal or a link in personal files never touches the running home',async t => {
  const {home,src,run} = bench(t)
  const before = snapshot(home)
  writeFileSync(join(src,'server/start.mjs'),'process.exit(1)')
  await assert.rejects(run())
  assert.equal(snapshot(home),before)
  symlinkSync('../../secret',join(home,'plugins/look/key'))
  assert.throws(() => snapshot(home),/ordinary/)
})

async function until(test) {
  for (let i = 0; i < 600; i++) {
    const result = test()
    if (result) return result
    await wait(20)
  }
  throw Error('Timed out waiting for ' + test)
}

async function live(t,contract = 1) {
  const b = bench(t,contract)
  const {home,out,pkg} = b, dir = join(home,'threads/one')
  const old = {...pkg,version:'3.0.0',blank:{...pkg.blank,hook:'look',contract:1}}
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'meta.json'),JSON.stringify({format:3}))
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(home,'secret'),'x'.repeat(48))
  writeFileSync(join(home,'updates.json'),JSON.stringify({source:out}))
  const open = () => serve(home,() => ({state:empty,words:new Map(),targets:new Map()}),undefined,{managed:true,ready:true,handle:()=>false})
  const app = open()
  await until(app.quiet)
  let time = 0
  const clock = {now:() => time,pkg:old}
  const advance = async (it,ms = 3600000) => { time += ms; await it.tick() }
  const events = () => read(join(dir,'log.jsonl')).trim().split('\n').map(s => JSON.parse(s))
  return {...b,app,open,clock,advance,events}
}

test('one small check at startup and hourly, offline and current are silent',async t => {
  const {base,home,out,make,app,clock,advance,pkg} = await live(t)
  make()
  writeFileSync(join(home,'updates.json'),JSON.stringify({source:'https://updates.invalid'}))
  const get = t.mock.method(globalThis,'fetch',async () => { throw Error('asleep') })
  const land = t.mock.fn()
  const it = updates(base,home,app,{},land,{...clock,pkg})
  try {
    await it.initial
    assert.equal(get.mock.callCount(),1)
    await advance(it,3599999)
    assert.equal(get.mock.callCount(),1)
    get.mock.mockImplementation(async () => new Response(read(join(out,'steady.json'))))
    await advance(it,1)
    assert.equal(get.mock.callCount(),2)
    assert.equal(land.mock.callCount(),0)
    assert.equal(app.store.state.cards.length,0)
  } finally { it.stop(); await app.close() }
})

test('a failed adaptation leaves the pair alone and explains once across checks and restarts',async t => {
  const {base,home,make,app,open,clock,advance,events} = await live(t,2)
  make()
  const land = t.mock.fn(), fail = t.mock.fn(async () => '[]')
  for (const instance of [() => app,open]) {
    const running = instance()
    await until(running.quiet)
    running.brain.adapt = fail
    const it = updates(base,home,running,{},land,clock)
    try { await it.initial; await advance(it) }
    finally { it.stop(); await running.close() }
  }
  assert.equal(land.mock.callCount(),0)
  assert.equal(fail.mock.callCount(),3)
  assert.equal(spec(home,'look').contract,1)
  const cards = events().filter(e => e.cards)
  assert.equal(cards.length,1)
  assert.match(cards[0].text,/kept blank/)
})

async function window(port,home) {
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws',{headers:{authorization:'Bearer ' + read(join(home,'secret'))}})
  await once(socket,'open')
  const send = it => socket.send(JSON.stringify(it))
  send({type:'hello',device:'test'})
  await once(socket,'message')
  return send
}

test('wait all day for speech, playback, answers and helpers, keep all words through upgrade and spoken undo',async t => {
  const {base,home,app,src,out,make,clock,advance,events} = await live(t,2)
  // In the installed test app, open the existing preview brain instead of onboarding.
  // Only the scratch server listens during preparation. The old mind stays open.
  const onboarding = join(src,'plugins/onboarding/index.mjs')
  writeFileSync(onboarding,read(onboarding).replace('  const file = join(dir,',`
  if (process.env.BLANK_BASE) return {ready:true,handle:()=>false}
  const file = join(dir,`))
  const old = join(base,'program/blank')
  cpSync(src,old,{recursive:true})
  writeFileSync(join(old,'package.json'),JSON.stringify(clock.pkg))
  make()
  let change, closed = false
  app.brain.adapt = async () => {
    app.brain.submit(app.store.commit({type:'prompt',from:'page',device:'test',blocks:[{type:'text',text:'While I waited.'}]}))
    return '[{"name":"look"},{"name":"morning","method":"look"}]'
  }
  const it = updates(base,home,app,{},async request => {
    change = request
    await app.close()
    closed = true
  },clock)
  try {
    await it.initial
    await until(app.quiet)
    assert.ok(events().some(r => r.type === 'turn.ended'))
    app.http.listen(0,'127.0.0.1')
    await once(app.http,'listening')
    const send = await window(app.http.address().port,home)
    for (const type of ['speaking','playing']) {
      send({type,on:true})
      await until(() => !app.quiet())
      for (let h = 0; h < 12; h++) await advance(it)
      assert.equal(change,undefined)
      send({type,on:false})
      await until(app.quiet)
    }
    send({type:'say',ref:'answer',text:'/aloud Say this.'})
    await until(() => app.brain.work.has('one'))
    await advance(it)
    assert.ok(!change && !app.quiet())
    await until(app.quiet)
    send({type:'say',ref:'worker',text:'/long'})
    const worker = await until(() => [...app.brain.work.keys()].find(id => id.startsWith('w-')))
    await until(() => !app.brain.work.has('one'))
    await advance(it)
    assert.ok(!change && !app.quiet())
    send({type:'say',ref:'stop',text:'/stop ' + worker})
    await until(() => app.store.request('test/stop') && app.quiet())
    await advance(it,10)
    assert.equal(change,undefined)
    await advance(it,2001)
    assert.equal(change.version,'3.0.1')
  } finally { it.stop(); if (!closed) await app.close() }

  const pair = pairs(base,home)
  pair.begin(change)
  pair.finish(true)
  assert.equal(spec(home,'look').contract,2)
  const boot = join(base,'boot.mjs')
  cpSync(join(root,'mac/boot.mjs'),boot)
  const child = fork(boot,[],{silent:true,env:{...process.env,HOME:base,BLANK_HOME:home,BLANK_PORT:'0'}})
  const ports = []
  child.stdout.on('data',chunk => { for (const m of String(chunk).matchAll(/http:\/\/127\.0\.0\.1:(\d+)\/pair/g)) ports.push(Number(m[1])) })
  const exit = once(child,'exit')
  try {
    const send = await window(await until(() => ports[0]),home)
    await until(() => events().some(e => e.ref === change.ref))
    send({type:'say',ref:'after',text:'After the upgrade.'})
    await until(() => events().some(e => e.ref === 'test/after'))
    send({type:'say',ref:'undo',text:'Go back to how it was.'})
    await until(() => ports[1])
    await until(() => events().some(e => e.ref?.startsWith('undo:')))
    assert.equal(spec(home,'look').contract,1)
    assert.equal(spec(home,'morning').method,undefined)
    assert.equal(JSON.parse(read(join(old,'package.json'))).version,'3.0.0')
    const rows = events()
    for (const text of ['While I waited.','After the upgrade.','Go back to how it was.'])
      assert.equal(rows.filter(r => r.blocks?.[0]?.text === text).length,1)
    assert.equal(rows.filter(e => e.ref === change.ref && e.cards).length,1)
    assert.equal(rows.filter(e => e.ref?.startsWith('undo:') && e.cards).length,1)
    const {floor} = JSON.parse(read(join(base,'versions/state.json')))
    assert.equal(floor,change.version)
    assert.equal(await offer({source:out},clock.pkg,floor),undefined)
  } finally { child.kill(); await exit }
})

test('SIGKILL at every step of prepare leaves the running pair intact and a fresh run succeeds',async t => {
  const {base,home,out,make} = bench(t,1)
  const release = make()
  mkdirSync(join(base,'program/blank'),{recursive:true})
  writeFileSync(join(base,'program/blank/which'),'old')
  const before = snapshot(home)
  for (const cut of ['unpacked','installed','copied','started','checked','staged']) {
    const script = 'import {prepare} from ' + JSON.stringify(new URL('./update.mjs',import.meta.url).href) + '\n' +
      'await prepare(process.argv[1],process.argv[2],process.argv[3],JSON.parse(process.argv[4]),null,step => {' +
      'if (step === ' + JSON.stringify(cut) + ') { process.stdout.write(step); process.kill(process.pid,"SIGKILL") }})'
    const result = spawnSync(process.execPath,['--input-type=module','-e',script,base,home,out,JSON.stringify(release)],{encoding:'utf8'})
    assert.equal(result.signal,'SIGKILL',result.stderr)
    assert.equal(result.stdout,cut)
    assert.equal(read(join(base,'program/blank/which')),'old')
    assert.equal(snapshot(home),before)
    assert.equal(pairs(base,home).state.trial,undefined)
  }
  const done = await prepare(base,home,out,release)
  assert.equal(done.stamp,before)
  assert.equal(done.change.version,release.version)
})

test('a plugin returning invalid data fails checks, an edit while waiting re-rehearses, and duplicate undo does not replay',async t => {
  const {base,home,out,make,app,open,clock,advance} = await live(t,1)
  writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return {wrong:true}}})')
  const release = make()
  assert.equal(await prepare(base,home,out,release,async () => '[]'),null)
  writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return null}})')
  const landed = []
  const it = updates(base,home,app,{},async (change,stamp) => landed.push({change,stamp}),clock)
  try {
    await it.initial
    await advance(it,1000)
    assert.equal(landed.length,0)
    writeFileSync(join(home,'plugins/look/name'),'fresh edit')
    await advance(it,2001)
    assert.equal(landed.length,0)
    await advance(it,10)
    await advance(it,2001)
    assert.equal(landed.length,1)
    assert.equal(landed[0].stamp,snapshot(home))
    assert.equal(read(join(base,'program.next/plugins/look/name')),'fresh edit')
    const first = app.store.commit({type:'prompt',from:'page',device:'test',undo:true,blocks:[{type:'text',text:'Go back to how it was.'}]})
    const second = app.store.commit({type:'prompt',from:'page',device:'test',undo:true,blocks:[{type:'text',text:'Go back to how it was.'}]})
    app.brain.submit(first)
    app.brain.submit(second)
    app.brain.tell({ref:app.brain.undo,text:'Restored.'})
  } finally { it.stop(); await app.close() }
  const reopened = open()
  try {
    await until(reopened.quiet)
    assert.equal(reopened.brain.undo,null)
  } finally { await reopened.close() }
})

test('local edits to staged core or plugins after rehearsal are refused by updater and launcher',async t => {
  for (const [part,file] of [['core','blank/LICENSE'],['plugins','plugins/look/name']]) {
    const {base,home,next,make,app,clock,advance} = await live(t,1)
    mkdirSync(join(base,'program/blank'),{recursive:true})
    writeFileSync(join(base,'program/blank/LICENSE'),'old')
    writeFileSync(join(home,'plugins/look/name'),'old')
    make()
    const landed = []
    const it = updates(base,home,app,{},async change => landed.push(change),clock)
    try {
      await it.initial
      writeFileSync(join(next,file),'tampered')
      await advance(it,2500)
      assert.equal(landed.length,0)
      assert.ok(!existsSync(join(next,file)))
      // Rehearses cleanly on the next tick and launcher rejects a post-handover tamper without bumping floor.
      await advance(it,10)
      await advance(it,2500)
      assert.equal(landed.length,1)
      writeFileSync(join(next,file),'tampered-at-launch')
      const p = pairs(base,home)
      assert.equal(p.begin(landed[0]),false)
      assert.equal(p.state.trial,undefined)
      assert.equal(p.state.floor,undefined)
      assert.equal(read(part === 'core' ? join(base,'program/blank/LICENSE') : join(home,'plugins/look/name')),'old')
    } finally { it.stop(); await app.close() }
  }
})

test('data-only contract updates stay local and helper requests never leak private settings or raw exception text',async t => {
  const {home,next,run} = bench(t,2)
  rmSync(join(home,'plugins/morning'),{recursive:true,force:true})
  writeFileSync(join(home,'plugins/look/plugin.json'),JSON.stringify({contract:1,privateLabel:'secret-look-label'}))
  const requests = []
  const staged = await run(async (id,brief) => { requests.push(brief); return '[]' })
  assert.ok(staged)
  assert.equal(requests.length,0)
  assert.deepEqual(spec(next,'look'),{contract:2,privateLabel:'secret-look-label'})

  const second = bench(t,1)
  writeFileSync(join(second.home,'plugins/look/name'),'private-theme-name')
  writeFileSync(join(second.home,'plugins/morning/source.mjs'),`
    import {readFileSync} from 'node:fs'
    export default ({home}) => ({look(){ throw Error('bad theme ' + readFileSync(home + '/plugins/look/name','utf8')) }})`)
  const seen = []
  assert.equal(await second.run(async (id,brief) => { seen.push(brief); return '[]' }),null)
  assert.ok(!seen.some(s => s.includes('private-theme-name')))
})

test('bindings reject unrelated methods and contract updates preserve large numeric IDs losslessly',async t => {
  const {home,next,run} = bench(t,2)
  writeFileSync(join(home,'plugins/look/plugin.json'),'{"contract":1,"assetId":9007199254740993}')
  writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return {ref:"d",text:"hi"}}, close(){}})')
  assert.equal(await run(async () => '[{"name":"morning","method":"close"}]'),null)
  const ok = await run(async () => '[{"name":"morning","method":"look"}]')
  assert.ok(ok)
  assert.equal(spec(next,'morning').method,'look')
  assert.match(read(join(next,'plugins/look/plugin.json')),/"assetId":\s*9007199254740993\b/)
})

test('disconnecting while speaking or playing keeps the hold until reconnect clears it, and brief bursts reset quiet',async t => {
  const {base,home,app,clock,advance} = await live(t,1)
  app.http.listen(0,'127.0.0.1')
  await once(app.http,'listening')
  const port = app.http.address().port
  const connect = async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws',{headers:{authorization:'Bearer ' + read(join(home,'secret'))}})
    await once(ws,'open')
    const send = it => ws.send(JSON.stringify(it))
    send({type:'hello',device:'phone'})
    await once(ws,'message')
    return {ws,send}
  }
  const landed = []
  const it = updates(base,home,app,{previous:'prior'},c => landed.push(c),clock)
  try {
    const first = await connect()
    first.send({type:'say',ref:'go',text:'Go back to how it was.'})
    await until(() => app.brain.undo)
    await it.initial
    // Disconnect while speaking: hold remains across quiet ticks until the device reconnects and reports idle.
    first.send({type:'speaking',on:true})
    await until(() => !app.quiet())
    first.ws.terminate()
    await once(first.ws,'close')
    await advance(it,3000)
    assert.equal(landed.length,0)
    const second = await connect()
    second.send({type:'speaking',on:false})
    second.send({type:'playing',on:false})
    await until(app.quiet)
    await advance(it,1000)
    // A brief burst of speech between ticks resets the 2-second quiet window.
    second.send({type:'speaking',on:true})
    await until(() => !app.quiet())
    second.send({type:'speaking',on:false})
    await until(app.quiet)
    await advance(it,1000)
    assert.equal(landed.length,0)
    await advance(it,2001)
    assert.equal(landed.length,1)
    second.ws.close()
  } finally { it.stop(); await app.close() }
})

test('rehearsal rejects non-executable mac/blank and releases that drop a bundled Claude provider',async t => {
  const {base,home,src,out,make} = bench(t,1)
  chmodSync(join(src,'mac/blank'),0o600)
  await assert.rejects(prepare(base,home,out,make()),/Invalid blank release/)
  chmodSync(join(src,'mac/blank'),0o700)
  rmSync(join(src,'server/pi/claude-code'),{recursive:true})
  mkdirSync(join(base,'program/blank/server/pi/claude-code/src'),{recursive:true})
  writeFileSync(join(base,'program/blank/server/pi/claude-code/src/provider.ts'),'// installed provider\n')
  await assert.rejects(prepare(base,home,out,make()),/bundled Claude provider/)
  mkdirSync(join(src,'server/pi/claude-code/src'),{recursive:true})
  writeFileSync(join(src,'server/pi/claude-code/src/provider.ts'),'// updated provider\n')
  rmSync(join(src,'mac/app/main.mjs'))
  mkdirSync(join(base,'program/blank/mac/app'),{recursive:true})
  writeFileSync(join(base,'program/blank/mac/app/main.mjs'),'// installed app\n')
  await assert.rejects(prepare(base,home,out,make()),/Mac app/)
  writeFileSync(join(src,'mac/app/main.mjs'),'// updated app\n')
  assert.ok(await prepare(base,home,out,make()))
})

test('a failure notice does not block retrying the same release after local plugin repair',async t => {
  const {base,home,make,app,clock,advance,events} = await live(t,1)
  writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return true}})')
  make()
  const landed = []
  const it = updates(base,home,app,{},c => landed.push(c),clock)
  try {
    await it.initial
    assert.equal(events().filter(e => e.cards).length,1)
    assert.equal(landed.length,0)
    // Fixing the plugin lets the next hourly check succeed without posting another failure card.
    writeFileSync(join(home,'plugins/morning/source.mjs'),'export default () => ({look(){return null}})')
    await advance(it)
    await advance(it,2500)
    assert.equal(events().filter(e => e.cards).length,1)
    assert.equal(landed.length,1)
    assert.equal(landed[0].ref,'update:3.0.1')
  } finally { it.stop(); await app.close() }
})

test('a pending user choice blocks quiet handover until answered',async t => {
  const {base,home,app,clock,advance} = await live(t,1)
  app.http.listen(0,'127.0.0.1')
  await once(app.http,'listening')
  const send = await window(app.http.address().port,home)
  const landed = []
  const it = updates(base,home,app,{previous:'prior'},c => landed.push(c),clock)
  try {
    send({type:'say',ref:'limit',text:'/limit'})
    await until(() => [...app.brain.waiting.values()].some(w => w.kind === 'model') && !app.brain.work.size)
    send({type:'say',ref:'go',text:'Go back to how it was.'})
    await until(() => app.brain.undo)
    await it.initial
    await advance(it,3000)
    assert.equal(landed.length,0)
  } finally { it.stop(); await app.close() }
})
