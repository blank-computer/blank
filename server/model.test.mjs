// The Model widget on Home: window breakdown and one-tap switching.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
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
    home, app, url,
    look: async () => (await fetch(url + '/window', { headers: auth })).json(),
    pick: (model, headers = auth) => fetch(url + '/model', { method: 'POST', headers, body: JSON.stringify({ model }) }),
    say: text => app.brain.submit(app.store.commit({ type: 'prompt', from: 'page', device: 'test', blocks: [{ type: 'text', text }] })),
    rows: type => app.store.events.filter(r => r?.type === type),
  }
}

test('the window adds up, and a model moves with one tap or after the answer under way', async t => {
  const { home, app, url, look, pick, say, rows } = await open(t)
  assert.equal((await fetch(url + '/window')).status, 401)
  assert.equal((await pick('faux/faux-2', {})).status, 401)
  await until(async () => (await look()).model)

  say('hello there')
  await until(() => rows('turn.ended').length === 1)
  const it = await look()
  assert.equal(it.model, 'faux/faux-1')
  assert.deepEqual(it.models.map(m => m.id), ['faux/faux-1', 'faux/faux-2'])
  assert.ok(it.used > 0 && it.full <= it.size)
  assert.ok(Math.abs(Object.values(it.parts).reduce((a, b) => a + b, 0) - it.used) <= 5, JSON.stringify(it.parts))
  assert.ok(it.parts.instructions > 0 && it.parts.his > 0 && it.parts.answers > 0 && it.parts.summary === 0)
  assert.equal(it.tidied, null)
  assert.ok(it.last.steps > 0 && it.last.wrote > 0)

  const no = await pick('faux/none')
  assert.equal(no.status, 409)
  assert.match((await no.json()).error, /not signed in/)

  const moved = await (await pick('faux/faux-2')).json()
  assert.equal(moved.model, 'faux/faux-2')
  assert.equal(rows('model.selected').at(-1).model, 'faux/faux-2')
  assert.equal(app.view().context.name, 'Preview two')

  // While a turn is running, picking a model queues it until the turn ends.
  const clip = join(home, 'clip.mp4')
  writeFileSync(clip, 'x')
  say('/show-slowly ' + clip)
  await until(() => rows('tool.started').some(r => r.name === 'bash'))
  const waits = await (await pick('faux/faux-1')).json()
  assert.deepEqual([waits.busy, waits.next, waits.model], [true, 'faux/faux-1', 'faux/faux-2'])

  await until(async () => (await look()).model === 'faux/faux-1')
  assert.equal((await look()).next, null)
  say('last')
  await until(() => rows('turn.ended').length === 3)
  assert.equal(rows('turn.ended').at(-1).reason, 'done')
})
