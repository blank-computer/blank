// Projects shelves (Games, Animations, Videos) and the `keep` tool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { empty } from '../core/state.mjs'
import { serve } from './server.mjs'
import { nothingSent } from './view.mjs'

const until = async check => { for (let i = 0; i < 500; i++) { const hit = check(); if (hit) return hit; await wait(10) } throw Error('timeout ' + check) }

test('keep puts finished targets on Games, Animations and Videos shelves, updates views, takes items off, and survives restart', async t => {
  const home = mkdtempSync(join(tmpdir(), 'check-keep-')), dir = join(home, 'threads/one')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'log.jsonl'), '')
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}')
  writeFileSync(join(home, 'orbit.html'), '<h1>Orbit</h1>')
  writeFileSync(join(home, 'demo.mp4'), 'video-bytes')

  let app
  const boot = async () => {
    app = serve(home, () => ({ state: empty, words: new Map(), targets: new Map(), projects: [] }))
    app.http.listen(0, '127.0.0.1')
    await once(app.http, 'listening')
    return app
  }
  const shut = async () => { const was = app; app = null; await was?.close() }
  t.after(async () => { await shut(); rmSync(home, { recursive: true, force: true }) })

  await boot()
  const rows = type => app.store.events.filter(r => r?.type === type)
  const say = async text => {
    const n = rows('turn.ended').length
    app.brain.submit(app.store.commit({ type: 'prompt', from: 'page', device: 'd1', blocks: [{ type: 'text', text }] }))
    await until(() => rows('turn.ended').length > n)
  }

  const ws = new WebSocket(`ws://127.0.0.1:${app.http.address().port}/ws`, { headers: { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() } })
  const heard = []
  ws.on('message', raw => heard.push(JSON.parse(raw)))
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'hello', device: 'd1' }))
  await until(() => heard.some(m => m.snapshot))
  assert.deepEqual(app.view().kept, [])

  // Create a plain text card, an HTML game/animation card, and a video card.
  await say('/card')
  const plainKey = app.store.state.cards.find(c => !c.target).key
  await say('/show ' + join(home, 'orbit.html'))
  const htmlKey = app.store.state.cards.find(c => c.target && app.store.catalog.targets.get(c.target)?.kind === 'page').key
  await say('/show ' + join(home, 'demo.mp4'))
  const videoKey = app.store.state.cards.find(c => c.target && app.store.catalog.targets.get(c.target)?.kind === 'video').key

  // Plain card without target and invalid shelf are refused.
  await say('/keep ' + JSON.stringify({ key: plainKey, shelf: 'games', name: 'Not openable' }))
  assert.equal(rows('tool.ended').at(-1).status, 'error')
  await say('/keep ' + JSON.stringify({ key: htmlKey, shelf: 'books', name: 'Wrong shelf' }))
  assert.equal(rows('tool.ended').at(-1).status, 'error')
  assert.deepEqual(app.view().kept, [])

  // Keep items on Games and Videos shelves.
  await say('/keep ' + JSON.stringify({ key: htmlKey, shelf: 'games', name: 'Orbit' }))
  await say('/keep ' + JSON.stringify({ key: videoKey, shelf: 'videos', name: 'Harbour reel' }))
  assert.deepEqual(app.view().kept.map(({ key, shelf, name }) => ({ key, shelf, name })), [
    { key: videoKey, shelf: 'videos', name: 'Harbour reel' },
    { key: htmlKey, shelf: 'games', name: 'Orbit' },
  ])
  await until(() => heard.some(m => m.kept?.length === 2))

  // Incremental view omits unchanged kept.
  const sent = nothingSent()
  assert.equal(app.view('d1', sent).kept.length, 2)
  assert.equal(app.view('d1', sent).kept, undefined)

  // Move to Animations shelf and rename.
  await say('/keep ' + JSON.stringify({ key: htmlKey, shelf: 'animations', name: 'Orbit loop' }))
  assert.deepEqual(app.view().kept[0], { ...app.view().kept[0], key: htmlKey, shelf: 'animations', name: 'Orbit loop' })

  // Take video off shelf; card itself stays.
  await say('/keep ' + JSON.stringify({ key: videoKey, shelf: '' }))
  assert.deepEqual(app.view().kept.map(k => k.key), [htmlKey])
  assert.ok(app.store.state.cards.some(c => c.key === videoKey))

  ws.close()
  await shut()

  // Restart preserves kept shelves.
  await boot()
  assert.deepEqual(app.view().kept.map(({ key, shelf, name }) => ({ key, shelf, name })), [
    { key: htmlKey, shelf: 'animations', name: 'Orbit loop' },
  ])
})
