// Projects derivation, refile via move, workbench inference, projects.json startup backfill, and stage.part in atInput.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import WebSocket from 'ws'
import { current, empty, front, step } from '../core/state.mjs'
import { record } from './log.mjs'
import { mind } from './mind.mjs'
import { consentedFolders, discoverProjects, discoverWorkFolders } from './projects.mjs'
import { serve, surface } from './server.mjs'
import { start } from './start.mjs'
import { humanize, nothingSent, views } from './view.mjs'

const benchRoot = tmpdir()
async function until(check) {
  for (let i = 0; i < 500; i++) { const hit = check(); if (hit) return hit; await wait(10) }
  throw Error('timeout ' + check)
}

test('view derives projects from active cards, prefers newest available picture, caches artwork, and handles incremental frames and prototype keys',() => {
  const words = new Map(), targets = new Map()
  let state = empty
  const put = (key, project, v, at, target = null) => {
    words.set(v,{at,text:'Card ' + key})
    state = step(state,{type:'put',key,base:null,project,v,made:false,target})
  }
  targets.set('img-old',{id:'img-old',kind:'image',name:'Old',file:10,cover:10,addresses:[]})
  targets.set('vid-new',{id:'vid-new',kind:'video',name:'Clip',file:20,addresses:[]})
  targets.set('img-missing',{id:'img-missing',kind:'image',name:'Missing',file:30,cover:30,missing:true,addresses:[]})
  targets.set('vid-later',{id:'vid-later',kind:'video',name:'Later',file:40,addresses:[]})

  put('c1','legacy-one','1:0',1000,'img-old')
  put('c2','legacy-one','2:0',2000,'vid-new')
  put('c3','legacy-one','3:0',3000,'img-missing')
  put('c4','new-video-proj','4:0',4000,'vid-later')
  put('c5','retired-only','5:0',5000)
  state = step(state,{type:'retire',key:'c5',base:'5:0'})
  put('c6','constructor','6:0',6000)
  for (let i = 0; i < 6; i++) put('extra-' + i,'legacy-one',`${10 + i}:0`,100 + i)

  const catalog = {
    state,words,targets,
    projects:[
      {id:'legacy-one',name:'Legacy One',now:'Active',cover:10},
      {id:'legacy-one',name:'',now:'',cover:null},
      {id:'catalog-only',name:'Catalog Only',now:'Quiet',cover:10}
    ]
  }
  const store = {catalog,events:[],get state() { return state }}
  const files = {launch:t => '/launch/' + t.id}
  const available = new Map([
    [10,{src:'/picture/10.111111.webp',w:100,h:100,x:50,y:50,tone:'#111111'}],
    [20,{src:'/picture/20.222222.webp',w:200,h:100,x:50,y:50,tone:'#222222'}],
    [40,null]
  ])
  const calls = []
  const picture = seq => { calls.push(seq); return available.get(seq) ?? null }
  const view = views(store,files,picture,{projectNames:new Map([['new-video-proj','Friendly Video']])})

  const full = view()
  assert.deepEqual(full.projects.map(p => [p.id,p.name,p.picture?.src ?? null]),[
    ['legacy-one','Legacy One','/picture/20.222222.webp'],
    ['catalog-only','Catalog Only','/picture/10.111111.webp'],
    ['constructor','Constructor',null],
    ['new-video-proj','Friendly Video',null]
  ])
  assert.equal(full.projects.filter(p => p.id === 'legacy-one').length,1,'duplicates collapsed')
  assert.ok(!full.projects.some(p => p.id === 'retired-only'),'retired card creates no project')
  assert.equal(calls.filter(s => s === 10).length,1,'shared seq cached within frame')
  assert.equal(calls.filter(s => s === 30).length,0,'missing target artwork not invoked')
  assert.equal(humanize('sample-slug_two'),'Sample slug two')

  // Incremental frames match full server view and omit projects only when unchanged.
  const sent = nothingSent()
  const first = view('d',sent)
  assert.deepEqual(first.projects,full.projects)
  const second = view('d',sent)
  assert.equal(second.projects,undefined,'unchanged projects omitted')

  // Picture becomes available on the new video project in a later incremental frame.
  available.set(40,{src:'/picture/40.444444.webp',w:300,h:200,x:50,y:50,tone:'#444444'})
  const third = view('d',sent)
  assert.equal(third.projects.find(p => p.id === 'new-video-proj').picture.src,'/picture/40.444444.webp')
  assert.deepEqual(third.projects,view().projects,'server and page projects identical')

  // Removing the only card of an auto-derived project updates incremental projects cleanly.
  state = step(state,{type:'move',key:'c6',project:null})
  const fourth = view('d',sent)
  assert.ok(!fourth.projects.some(p => p.id === 'constructor'))
  assert.deepEqual(fourth.projects,view().projects)
})

test('card without text refiles via move without changing version, read state, or creating duplicates, and show infers ~/workbench project',async t => {
  const home = mkdtempSync(join(tmpdir(),'proj-mind-')), dir = join(home,'threads/one')
  const fakeHome = mkdtempSync(join(tmpdir(),'wb-home-')), prevHome = process.env.HOME
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  mkdirSync(join(fakeHome,'workbench/fresh-proj/sub'),{recursive:true})
  writeFileSync(join(fakeHome,'workbench/fresh-proj/sub/shot.png'),'pngdata')
  writeFileSync(join(fakeHome,'workbench/fresh-proj/solo.png'),'pngdata')
  writeFileSync(join(fakeHome,'workbench/loose.png'),'pngdata')
  process.env.HOME = fakeHome

  let on
  const start = () => {
    const store = record(dir,() => ({state:empty,words:new Map(),targets:new Map(),projects:[]}))
    return on = {store,brain:mind(home,store,() => false,() => {}),
      rows:type => store.events.filter(e => e?.type === type),
      say(text) { const row = store.commit({type:'prompt',from:'page',device:'d',blocks:[{type:'text',text}]}); on.brain.submit(row); return row }}
  }
  const stop = async () => { const was = on; on = null; await was?.brain.close(); was?.store.close() }
  t.after(async () => {
    await stop()
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    rmSync(home,{recursive:true,force:true})
    rmSync(fakeHome,{recursive:true,force:true})
  })

  let it = start()
  const ended = n => until(() => it.rows('turn.ended').length >= n)
  it.store.commit({type:'ui',device:'d'},[{type:'join',device:'d'}])
  it.say('/card')
  await ended(1)
  const targetCard = () => it.store.state.cards.find(c => c.key.startsWith('card-'))
  const { key } = targetCard(), v = current(targetCard()).v

  // Mark card read so we can confirm refile leaves read state untouched.
  const visit = () => it.store.state.devices[0].visit
  it.store.commit({type:'ui',device:'d'},[{type:'open',device:'d',key,v,by:'user',stage:false,visit:visit(),id:'o1'}])
  it.store.commit({type:'ui',device:'d'},[{type:'report',device:'d',visit:visit(),id:'r1',top:front(it.store.state,'d')}])
  assert.equal(current(targetCard()).read,true)

  // Create a second unread card to verify unread state is also preserved.
  const unreadV = it.store.seq + ':0'
  it.store.commit({type:'message',role:'assistant',text:'Unread note',cards:[{key:'note-1',at:[0,11]}]},
    [{type:'put',key:'note-1',base:null,project:null,v:unreadV,made:false,target:null}])

  // Refile read card into a new project slug.
  it.say(`/refile ${key} ${v} alpha-work`)
  await ended(2)
  assert.equal(targetCard().project,'alpha-work')
  assert.equal(targetCard().versions.length,1)
  assert.equal(current(targetCard()).v,v)
  assert.equal(current(targetCard()).read,true)
  assert.equal(it.store.state.cards.filter(c => c.key === key).length,1)
  assert.ok(it.store.events.some(r => r?.core?.some(e => e.type === 'move' && e.key === key && e.project === 'alpha-work')))

  // Stale base fails and makes no change.
  it.say(`/refile ${key} 999:0 wrong-proj`)
  await ended(3)
  assert.equal(it.rows('tool.ended').at(-1).status,'error')
  assert.equal(targetCard().project,'alpha-work')

  // Unfile with explicit empty project.
  it.say(`/refile ${key} ${v}`)
  await ended(4)
  assert.equal(targetCard().project,null)
  assert.equal(targetCard().versions.length,1)
  assert.equal(current(targetCard()).read,true)

  // Refile unread card and verify it stays unread.
  it.say(`/refile note-1 ${unreadV} alpha-work`)
  await ended(5)
  const note = () => it.store.state.cards.find(c => c.key === 'note-1')
  assert.equal(note().project,'alpha-work')
  assert.equal(current(note()).read,false)
  assert.equal(note().versions.length,1)

  // show infers project from ~/workbench/<slug>/..., keeps standalone on explicit '', and ignores loose files.
  it.say('/show ~/workbench/fresh-proj/sub/shot.png')
  await ended(6)
  it.say('/show-alone ~/workbench/fresh-proj/solo.png')
  await ended(7)
  it.say('/show ~/workbench/loose.png')
  await ended(8)
  const shownCards = it.rows('shown').map(r => it.store.state.cards.find(c => c.key === r.core[0].key))
  assert.deepEqual(shownCards.map(c => c.project),['fresh-proj',null,null])
  assert.ok(!shownCards[0].project.includes('/'))

  // Restart preserves all moves and inferred projects.
  await stop()
  it = start()
  assert.equal(targetCard().project,null)
  assert.equal(note().project,'alpha-work')
  assert.equal(it.store.state.cards.find(c => c.key === shownCards[0].key).project,'fresh-proj')
})

test('projects.json supplies private friendly names and one-time startup backfill that does not repeat across restarts or after unfiling',async t => {
  mkdirSync(benchRoot,{recursive:true})
  const home = mkdtempSync(join(benchRoot,'check-proj-')), dir = join(home,'threads/one')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  writeFileSync(join(home,'projects.json'),JSON.stringify({
    'sample-slug':{name:'Friendly name',keys:['u1','u2','filed-1','retired-1','missing-1']}
  }))

  const load = () => {
    const words = new Map()
    let s = empty
    const add = (key, project, v) => {
      words.set(v,{at:1000,text:'Card ' + key})
      s = step(s,{type:'put',key,base:null,project,v,made:false,target:null})
    }
    add('u1',null,'1:0')
    add('u2',null,'2:0')
    add('filed-1','existing','3:0')
    add('retired-1',null,'4:0')
    s = step(s,{type:'retire',key:'retired-1',base:'4:0'})
    return {state:s,words,targets:new Map(),projects:[{id:'existing',name:'Existing Label',now:'',cover:null}]}
  }

  let app
  const listen = async () => {
    app = serve(home,load)
    app.http.listen(0,'127.0.0.1')
    await once(app.http,'listening')
    return app
  }
  const shut = async () => { const was = app; app = null; await was?.close() }
  t.after(async () => { await shut(); rmSync(home,{recursive:true,force:true}) })

  // First startup: backfills existing unfiled non-retired cards once via store.commit.
  await listen()
  const card = k => app.store.state.cards.find(c => c.key === k)
  assert.equal(card('u1').project,'sample-slug')
  assert.equal(card('u2').project,'sample-slug')
  assert.equal(card('filed-1').project,'existing')
  assert.equal(card('retired-1').project,null)
  assert.deepEqual(app.view().projects.map(p => [p.id,p.name]),[
    ['existing','Existing Label'],
    ['sample-slug','Friendly name']
  ])
  const countAfterFirst = app.store.events.length
  assert.equal(app.store.events.filter(r => r?.type === 'projects.backfill').length,1)
  await shut()

  // Second startup: no additional changes.
  await listen()
  assert.equal(app.store.events.length,countAfterFirst)
  assert.equal(card('u1').project,'sample-slug')
  // Unfile u1 and move u2 to another project.
  app.store.commit({type:'move'},[{type:'move',key:'u1',project:null}])
  app.store.commit({type:'move'},[{type:'move',key:'u2',project:'other-slug'}])
  const countAfterMoves = app.store.events.length
  await shut()

  // Third startup: neither unfiled u1 nor moved u2 is touched again.
  await listen()
  assert.equal(app.store.events.length,countAfterMoves)
  assert.equal(card('u1').project,null)
  assert.equal(card('u2').project,'other-slug')
  assert.equal(app.store.events.filter(r => r?.type === 'projects.backfill').length,1)
})

test('stage.part is preserved (trimmed, max 120) only for prompt.atInput and never in report or state',async t => {
  const long = '  ' + 'a'.repeat(140) + '  '
  const stageTop = {view:'stage',key:'c1',v:'1:0',target:'t1',part:long}
  assert.deepEqual(surface(stageTop,true),{view:'stage',key:'c1',v:'1:0',target:'t1',part:'a'.repeat(120)})
  assert.deepEqual(surface(stageTop),{view:'stage',key:'c1',v:'1:0',target:'t1'})
  assert.deepEqual(surface({...stageTop,part:'   '},true),{view:'stage',key:'c1',v:'1:0',target:'t1'})
  assert.deepEqual(surface({...stageTop,part:42},true),{view:'stage',key:'c1',v:'1:0',target:'t1'})
  assert.deepEqual(surface({view:'card',key:'c1',v:'1:0',project:null,part:'ignored'},true),{view:'card',key:'c1',v:'1:0',project:null})

  mkdirSync(benchRoot,{recursive:true})
  const home = mkdtempSync(join(benchRoot,'check-part-')), dir = join(home,'threads/one')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'log.jsonl'),'')
  writeFileSync(join(dir,'meta.json'),'{"deck":[]}')

  const load = () => {
    const words = new Map([['1:0',{at:1000,text:'A feed clip'}]])
    const targets = new Map([['t1',{id:'t1',kind:'video',name:'Feed clip',addresses:[]}]])
    const s = step(empty,{type:'put',key:'c1',base:null,project:'blank-feed',v:'1:0',made:true,target:'t1'})
    return {state:s,words,targets,projects:[]}
  }
  let app = serve(home,load)
  app.http.listen(0,'127.0.0.1')
  await once(app.http,'listening')
  t.after(async () => { await app?.close(); rmSync(home,{recursive:true,force:true}) })

  const secret = readFileSync(join(home,'secret'),'utf8').trim()
  const { port } = app.http.address()
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`,{headers:{authorization:'Bearer ' + secret}})
  const heard = []
  ws.on('message',raw => heard.push(JSON.parse(raw)))
  await once(ws,'open')
  const send = msg => ws.send(JSON.stringify(msg))
  const win = () => app.store.state.devices.find(d => d.device === 'd1')
  send({type:'hello',device:'d1',build:'test'})
  await until(() => heard.some(m => m.snapshot))
  send({type:'open',ref:'o1',visit:win().visit,key:'c1',v:'1:0',stage:true})
  await until(() => heard.some(m => m.ack === 'o1'))

  // report ignores stage.part so core state confirms cleanly without storing part.
  send({type:'report',ref:'r1',visit:win().visit,top:{view:'stage',key:'c1',v:'1:0',target:'t1',part:'  Segment 1  '}})
  await until(() => heard.some(m => m.ack === 'r1'))
  assert.equal(win().confirmed,true)
  assert.equal('part' in front(app.store.state,'d1'),false)

  // say preserves stage.part on prompt.at.top and prompt.at.seen[].top and delivers it in atInput.
  send({type:'say',ref:'s1',visit:win().visit,text:'tell me about this',
    top:stageTop,
    seen:[
      {at:0,top:{view:'stage',key:'c1',v:'1:0',target:'t1',part:'  Intro segment  '}},
      {at:1500,top:stageTop}
    ]})
  await until(() => app.store.events.some(e => e?.type === 'turn.ended'))
  const prompt = app.store.events.find(e => e?.type === 'prompt')
  assert.equal(prompt.at.top.part,'a'.repeat(120))
  assert.equal(prompt.at.seen[0].top.part,'Intro segment')
  assert.equal(prompt.at.seen[1].top.part,'a'.repeat(120))
  ws.close()
  await app.close()
  app = null

  const db = new DatabaseSync(join(home,'pi-durable/one.sqlite'),{readOnly:true})
  try {
    const contextText = db.prepare('SELECT record FROM entries ORDER BY id').all()
      .map(r => JSON.parse(r.record).model?.[0]?.content)
      .map(c => typeof c === 'string' ? c : c?.[0]?.text)
      .find(text => text?.startsWith('{"atInput"'))
    const ctx = JSON.parse(contextText.split('\n\n')[0])
    assert.equal(ctx.atInput.top.part,'a'.repeat(120))
    assert.equal(ctx.atInput.earlier[0].part,'Intro segment')
  } finally { db.close() }
})

function touchAt(file, ms) {
  const d = new Date(ms)
  utimesSync(file, d, d)
}

test('consent boundary: ONLY reads connected.json folders, never scans unconsented directories or reads file contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'proj-consent-'))
  const home = join(root, 'blank-home')
  const consented = join(root, 'Work')
  const unconsented = join(root, 'Private')
  mkdirSync(home, { recursive: true })
  mkdirSync(consented, { recursive: true })
  mkdirSync(unconsented, { recursive: true })

  const now = Date.UTC(2026, 5, 10, 12, 0)
  try {
    // 1. Without connected.json: connected is false and nothing is scanned.
    mkdirSync(join(unconsented, 'secret-repo/.git'), { recursive: true })
    assert.deepEqual(consentedFolders(home), [])
    assert.deepEqual(discoverWorkFolders(home, { now }), { connected: false, folders: [] })

    // 2. Connect ONLY `consented` — `unconsented` must never appear.
    writeFileSync(join(home, 'connected.json'), JSON.stringify({ folders: [consented], read: { folders: [consented] } }))

    // Create project subdirs with different markers, skipped dirs, and an unreadable file (proving zero file content reads!).
    const appA = join(consented, 'alpha-app')
    mkdirSync(join(appA, '.git'), { recursive: true })
    const unreadable = join(appA, 'README.md')
    writeFileSync(unreadable, 'TOP_SECRET_SHOULD_NEVER_BE_READ')
    chmodSync(unreadable, 0o000)
    touchAt(unreadable, now - 1000)
    touchAt(appA, now - 1000)

    const appB = join(consented, 'beta-tool')
    mkdirSync(appB, { recursive: true })
    writeFileSync(join(appB, 'package.json'), '{"name":"beta"}')
    touchAt(join(appB, 'package.json'), now - 3 * 86_400_000)
    touchAt(appB, now - 3 * 86_400_000)

    const appC = join(consented, 'gamma-rs')
    mkdirSync(appC, { recursive: true })
    writeFileSync(join(appC, 'Cargo.toml'), '[package]')
    touchAt(join(appC, 'Cargo.toml'), now - 1 * 86_400_000)
    touchAt(appC, now - 1 * 86_400_000)

    // Skipped directories that must NEVER appear even if they contain markers.
    for (const skip of ['node_modules', '.hidden-repo', 'dist', 'build', '.venv', 'Library']) {
      mkdirSync(join(consented, skip, '.git'), { recursive: true })
    }
    // Duplicate symlink to alpha-app must be deduplicated by real path.
    symlinkSync(appA, join(consented, 'alpha-link'))

    const res = discoverWorkFolders(home, { now })
    assert.equal(res.connected, true)
    assert.deepEqual(res.folders.map(f => f.name), ['alpha-app', 'gamma-rs', 'beta-tool'])
    assert.deepEqual(res.folders.map(f => f.marker), ['git', 'rust', 'node'])
    assert.deepEqual(res.folders.map(f => f.parent), ['Work', 'Work', 'Work'])
    const serialized = JSON.stringify(res)
    assert.doesNotMatch(serialized, /secret-repo|Private|TOP_SECRET|node_modules|\.hidden-repo|Library/)
    assert.equal(serialized.includes(root), false, 'never leaks raw filesystem paths')
  } finally {
    try { chmodSync(join(consented, 'alpha-app/README.md'), 0o600) } catch {}
    rmSync(root, { recursive: true, force: true })
  }
})

test('supports read.folders, falls back to recently modified non-hidden dirs when no markers exist, and caps at limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'proj-recent-'))
  const home = join(root, 'blank-home')
  const notes = join(root, 'Notes')
  mkdirSync(home, { recursive: true })
  mkdirSync(notes, { recursive: true })
  const now = Date.UTC(2026, 5, 10, 12, 0)

  try {
    writeFileSync(join(home, 'connected.json'), JSON.stringify({ read: { folders: [notes] } }))
    for (let i = 1; i <= 10; i++) {
      const d = join(notes, `topic-${String(i).padStart(2, '0')}`)
      mkdirSync(d, { recursive: true })
      touchAt(d, now - i * 3600_000)
    }
    const stale = join(notes, 'ancient-topic')
    mkdirSync(stale, { recursive: true })
    touchAt(stale, now - 90 * 86_400_000)

    const res = discoverWorkFolders(home, { now, limit: 8 })
    assert.equal(res.connected, true)
    assert.equal(res.folders.length, 8, 'capped cleanly at 8')
    assert.equal(res.folders[0].name, 'topic-01', 'most recently modified first')
    assert.equal(res.folders.some(f => f.name === 'ancient-topic'), false, 'stale unmarked dir excluded')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('card project grouping excludes retired cards and blank-feed and exposes authenticated GET /projects', async t => {
  const root = mkdtempSync(join(tmpdir(), 'proj-api-'))
  const home = join(root, 'blank')
  const work = join(root, 'Repos')
  mkdirSync(join(work, 'solar-kit'), { recursive: true })
  writeFileSync(join(work, 'solar-kit/pyproject.toml'), '[project]\n')

  const app = await start({ home, port: 0, discover: async () => [['faux/faux-1', 'Preview one']] })
  t.after(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })

  // Unpaired request must be refused with 401.
  assert.equal((await fetch(app.url + '/projects')).status, 401)

  const paired = await fetch(app.url + '/pair', { method: 'POST', headers: { origin: app.url }, body: JSON.stringify({ secret: app.link.split('#')[1] }), redirect: 'manual' })
  const cookie = paired.headers.get('set-cookie').split(';')[0]
  const ask = (path, opts = {}) => fetch(app.url + path, { ...opts, headers: { cookie, origin: app.url, ...opts.headers } })

  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'faux/faux-1' }) })).status, 200)

  // POST /projects refused with 405.
  assert.equal((await ask('/projects', { method: 'POST' })).status, 405)

  const { store } = app.app
  store.commit(
    { type: 'message', role: 'assistant', text: '**First boat sketch.** Hull dimensions.', cards: [{ key: 'boat-1', at: [0, 38], topic: 'boat-build' }] },
    [{ type: 'put', key: 'boat-1', base: null, project: 'boat-build', v: store.seq + ':0', made: false, target: null }],
  )
  store.commit(
    { type: 'message', role: 'assistant', text: '**Updated keel plan.** Ready for timber.', cards: [{ key: 'boat-2', at: [0, 40], topic: 'boat-build' }] },
    [{ type: 'put', key: 'boat-2', base: null, project: 'boat-build', v: store.seq + ':0', made: false, target: null }],
  )
  store.commit(
    { type: 'message', role: 'assistant', text: '**Feed clip.** Ignored.', cards: [{ key: 'feed-1', at: [0, 23], topic: 'blank-feed' }] },
    [{ type: 'put', key: 'feed-1', base: null, project: 'blank-feed', v: store.seq + ':0', made: false, target: null }],
  )
  const oldV = store.seq + ':0'
  store.commit(
    { type: 'message', role: 'assistant', text: '**Old note.**', cards: [{ key: 'old-1', at: [0, 13], topic: 'archived-proj' }] },
    [{ type: 'put', key: 'old-1', base: null, project: 'archived-proj', v: oldV, made: false, target: null }],
  )
  store.commit({ type: 'retire' }, [{ type: 'retire', key: 'old-1', base: oldV }])

  const before = await (await ask('/projects')).json()
  assert.equal(before.connected, false)
  assert.deepEqual(before.folders, [])
  assert.equal(before.groups.length, 1)
  assert.equal(before.groups[0].slug, 'boat-build')
  assert.equal(before.groups[0].name, 'Boat build')
  assert.equal(before.groups[0].count, 2)
  assert.equal(before.groups[0].latestKey, 'boat-2')
  assert.equal(before.groups[0].latestTitle, 'Updated keel plan.')

  writeFileSync(join(home, 'connected.json'), JSON.stringify({ folders: [work], read: {} }))
  const after = await (await ask('/projects')).json()
  assert.equal(after.connected, true)
  assert.equal(after.folders.length, 1)
  assert.equal(after.folders[0].name, 'solar-kit')
  assert.equal(after.folders[0].parent, 'Repos')
  assert.equal(after.folders[0].marker, 'python')
  assert.equal(after.groups.length, 1)

  const direct = discoverProjects({ home, store })
  assert.equal(direct.connected, true)
  assert.equal(direct.folders[0].name, 'solar-kit')
  assert.equal(direct.groups[0].slug, 'boat-build')
})
