// The Model widget on Home: models, one-tap switching, and no context window fields sent to the page.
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

const until = async check => { for (let i = 0; i < 500; i++) { const hit = await check(); if (hit) return hit; await wait(20) } throw Error('timeout ' + check) }

async function open(t) {
  const home = mkdtempSync(join(tmpdir(), 'check-model-')), dir = join(home, 'threads/one')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'log.jsonl'), '')
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}')
  const app = serve(home, () => ({ state: empty, words: new Map(), targets: new Map(), projects: [] }))
  app.http.listen(0, '127.0.0.1')
  await once(app.http, 'listening')
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }) })
  const url = 'http://127.0.0.1:' + app.http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }
  return {
    home, app, url, auth,
    look: async () => (await fetch(url + '/window', { headers: auth })).json(),
    pick: (model, headers = auth) => fetch(url + '/model', { method: 'POST', headers, body: JSON.stringify({ model }) }),
    say: text => app.brain.submit(app.store.commit({ type: 'prompt', from: 'page', device: 'test', blocks: [{ type: 'text', text }] })),
    rows: type => app.store.events.filter(r => r?.type === type),
  }
}

const WINDOW_KEYS = ['context', 'size', 'full', 'used', 'parts', 'tidied', 'cleared', 'last']

test('no context window is sent to the page, and a model moves with one tap or after the answer under way', async t => {
  const { home, app, url, look, pick, say, rows } = await open(t)
  assert.equal((await fetch(url + '/window')).status, 401)
  assert.equal((await pick('faux/faux-2', {})).status, 401)
  await until(async () => (await look()).model)

  say('hello there')
  await until(() => rows('turn.ended').length === 1)
  const it = await look()
  assert.equal(it.model, 'faux/faux-1')
  assert.deepEqual(it.models.map(m => m.id), ['faux/faux-1', 'faux/faux-2'])
  assert.deepEqual(Object.keys(it).sort(), ['busy', 'model', 'models', 'next', 'stayed'])
  for (const m of it.models) assert.deepEqual(Object.keys(m).sort(), ['id', 'name', 'no', 'provider', 'service', 'usual'])
  assert.equal('context' in app.view(), false)
  assert.equal(app.view().model, 'faux/faux-1')

  const no = await pick('faux/none')
  assert.equal(no.status, 409)
  assert.match((await no.json()).error, /not signed in/)

  const moved = await (await pick('faux/faux-2')).json()
  assert.equal(moved.model, 'faux/faux-2')
  assert.deepEqual(Object.keys(moved).sort(), ['busy', 'model', 'models', 'next', 'stayed'])
  assert.equal(rows('model.selected').at(-1).model, 'faux/faux-2')
  assert.equal(app.view().model, 'faux/faux-2')

  // While a turn is running, picking a model queues it until the turn ends.
  const clip = join(home, 'clip.mp4')
  writeFileSync(clip, 'x')
  say('/show-slowly ' + clip)
  await until(() => rows('tool.started').some(r => r.name === 'bash'))
  const waits = await (await pick('faux/faux-1')).json()
  assert.deepEqual([waits.busy, waits.next, waits.model], [true, 'faux/faux-1', 'faux/faux-2'])

  await until(async () => (await look()).model === 'faux/faux-1')
  assert.equal((await look()).next, null)
  assert.equal(app.view().model, 'faux/faux-1')
  say('last')
  await until(() => rows('turn.ended').length === 3)
  assert.equal(rows('turn.ended').at(-1).reason, 'done')
})

test('no context window fields reach the page over WebSocket, /state, /window or /model', async t => {
  const { app, url, auth, look, pick, say, rows } = await open(t)
  const ws = new WebSocket(`ws://127.0.0.1:${app.http.address().port}/ws`, { headers: auth })
  t.after(() => ws.close())
  const heard = []
  ws.on('message', raw => heard.push(JSON.parse(raw)))
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'hello', device: 'page-check' }))
  await until(() => heard.some(m => m.model === 'faux/faux-1'))

  say('hello')
  await until(() => rows('turn.ended').length === 1)
  const switched = await (await pick('faux/faux-2')).json()
  await until(() => heard.some(m => m.model === 'faux/faux-2'))

  const state = await (await fetch(url + '/state', { headers: auth })).json()
  const win = await look()

  for (const payload of [...heard, state, win, switched]) {
    for (const key of WINDOW_KEYS) assert.equal(key in payload, false, `unexpected key ${key} in page payload`)
    if (Array.isArray(payload.models)) {
      for (const m of payload.models) {
        for (const key of WINDOW_KEYS) assert.equal(key in m, false, `unexpected key ${key} in model row`)
      }
    }
  }
  assert.equal(state.model, 'faux/faux-2')
  assert.deepEqual(Object.keys(win).sort(), ['busy', 'model', 'models', 'next', 'stayed'])
  assert.deepEqual(Object.keys(switched).sort(), ['busy', 'model', 'models', 'next', 'stayed'])
})

test('Gemini in /window and /model: absent, signed-out, found, share off by default, yes, and taken back', async t => {
  const { fileURLToPath } = await import('node:url')
  const { clearAntigravityCache } = await import('./pi/antigravity.mjs')
  const FAKE_AGY = fileURLToPath(new URL('./pi/test/fixtures/fake-agy.mjs', import.meta.url))

  async function openWithAgy(antigravity) {
    const home = mkdtempSync(join(tmpdir(), 'check-model-agy-')), dir = join(home, 'threads/one')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'log.jsonl'), '')
    writeFileSync(join(dir, 'meta.json'), '{"deck":[]}')
    const app = serve(home, () => ({ state: empty, words: new Map(), targets: new Map(), projects: [] }), undefined, undefined, undefined, { antigravity })
    app.http.listen(0, '127.0.0.1')
    await once(app.http, 'listening')
    t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }) })
    const url = 'http://127.0.0.1:' + app.http.address().port
    const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }
    return {
      home, app, url, auth,
      look: async () => (await fetch(url + '/window', { headers: auth })).json(),
      pick: body => fetch(url + '/model', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      share: yes => fetch(url + '/model/share', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ share: yes }) }),
      say: text => app.brain.submit(app.store.commit({ type: 'prompt', from: 'page', device: 'test', blocks: [{ type: 'text', text }] })),
      rows: type => app.store.events.filter(r => r?.type === type),
    }
  }

  // 1. Absent
  clearAntigravityCache()
  const a1 = await openWithAgy({ command: '/nonexistent-agy-for-model-test' })
  await until(async () => (await a1.look()).model)
  assert.deepEqual((await a1.look()).antigravity, { status: 'absent', share: false, hasHistory: false })

  // 2. Signed out
  clearAntigravityCache()
  const fakeOut = mkdtempSync(join(tmpdir(), 'fake-agy-model-out-'))
  t.after(() => rmSync(fakeOut, { recursive: true, force: true }))
  writeFileSync(join(fakeOut, 'config.json'), JSON.stringify({ crashOnStart: 'not signed in', crashCode: 1 }))
  const a2 = await openWithAgy({ command: process.execPath, args: [FAKE_AGY, fakeOut] })
  await until(async () => (await a2.look()).model)
  assert.deepEqual((await a2.look()).antigravity, { status: 'signed-out', share: false, hasHistory: false })

  // 3. Found: existing conversation -> share off by default -> yes -> taken back
  clearAntigravityCache()
  const fakeOk = mkdtempSync(join(tmpdir(), 'fake-agy-model-ok-'))
  t.after(() => rmSync(fakeOk, { recursive: true, force: true }))
  const a3 = await openWithAgy({ command: process.execPath, args: [FAKE_AGY, fakeOk] })
  await until(async () => (await a3.look()).model)
  a3.say('PRIVATE-BEFORE-SWITCH')
  await until(() => a3.rows('turn.ended').length === 1)

  const before = await a3.look()
  assert.deepEqual(before.antigravity, { status: 'ready', share: false, hasHistory: true })
  assert.ok(before.models.some(m => m.id === 'antigravity/gemini-3-pro-high'))

  // Switch without saying yes -> share stays false, earlier conversation NOT sent
  const sw1 = await (await a3.pick({ model: 'antigravity/gemini-3-pro-high' })).json()
  assert.equal(sw1.model, 'antigravity/gemini-3-pro-high')
  assert.equal(sw1.antigravity.share, false)
  a3.say('first question on gemini')
  await until(() => a3.rows('turn.ended').length === 2)
  const prompts1 = readFileSync(join(fakeOk, 'fake-agy.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.kind === 'prompt')
  assert.equal(prompts1.length, 1)
  assert.ok(!prompts1[0].text.includes('PRIVATE-BEFORE-SWITCH'), 'earlier conversation NOT sent while share is off')

  // Unpaired /model/share refused; invalid payload returns 400
  assert.equal((await fetch(a3.url + '/model/share', { method: 'POST', body: JSON.stringify({ share: true }) })).status, 401)
  assert.equal((await fetch(a3.url + '/model/share', { method: 'POST', headers: a3.auth, body: JSON.stringify({ share: 'yes' }) })).status, 400)

  // Say yes via /model/share -> persisted on disk and sent on next turn
  const shared = await (await a3.share(true)).json()
  assert.equal(shared.antigravity.share, true)
  assert.equal(JSON.parse(readFileSync(join(a3.home, 'antigravity.json'), 'utf8')).share, true)
  a3.say('now check history')
  await until(() => a3.rows('turn.ended').length === 3)
  const prompts2 = readFileSync(join(fakeOk, 'fake-agy.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.kind === 'prompt')
  assert.ok(prompts2.at(-1).text.includes('PRIVATE-BEFORE-SWITCH'), 'earlier conversation IS sent after saying yes')

  // Take it back via /model/share -> immediately false on disk and in /window
  const revoked = await (await a3.share(false)).json()
  assert.equal(revoked.antigravity.share, false)
  assert.equal(JSON.parse(readFileSync(join(a3.home, 'antigravity.json'), 'utf8')).share, false)
})
