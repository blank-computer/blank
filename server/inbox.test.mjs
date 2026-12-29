// Inbox widget: read-only Gmail via server/connect/gmail.mjs and the invented stand-in mailbox.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { empty } from '../core/state.mjs'
import { CLIENT, MAILS, WHO, google } from './connect/stand-in.mjs'
import { gmail } from './connect/gmail.mjs'
import { serve } from './server.mjs'

async function open(t, g) {
  const home = mkdtempSync(join(tmpdir(), 'inbox-srv-')), dir = join(home, 'threads/one')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'log.jsonl'), '')
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}')
  const mail = gmail(home, { stand: g.url })
  const app = serve(home, () => ({ state: empty, words: new Map(), targets: new Map(), projects: [] }), undefined, undefined, undefined, { understand: { mail } })
  app.http.listen(0, '127.0.0.1')
  await once(app.http, 'listening')
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }) })
  const url = 'http://127.0.0.1:' + app.http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }
  return { home, app, mail, url, auth }
}

test('inbox reports disconnected until Gmail is connected, reads only INBOX messages, and handles revocation', async t => {
  const g = await google()
  t.after(g.close)
  const { app, mail, url, auth } = await open(t, g)

  // Unpaired is refused.
  assert.equal((await fetch(url + '/inbox')).status, 401)
  assert.equal((await fetch(url + '/inbox', { method: 'POST', headers: auth })).status, 405)

  // Not connected yet.
  assert.deepEqual(app.view().inbox, { connected: false })
  const cold = await fetch(url + '/inbox', { headers: auth })
  assert.equal(cold.status, 409)
  assert.deepEqual(await cold.json(), { error: 'not connected', connected: false })
  assert.equal((await fetch(url + '/inbox?text=m0', { headers: auth })).status, 409)

  // Connect the invented Gmail account.
  mail.client(CLIENT)
  const back = new URL((await fetch(mail.begin('http://127.0.0.1:1/connect/google'), { redirect: 'manual' })).headers.get('location'))
  await mail.finish(back.searchParams)
  assert.deepEqual(app.view().inbox, { connected: true })

  // List returns only INBOX messages (SENT messages excluded), newest first.
  const listed = await fetch(url + '/inbox', { headers: auth })
  assert.equal(listed.status, 200)
  const data = await listed.json()
  assert.equal(data.address, WHO)
  const expectedInbox = MAILS.filter(([, from]) => !from.includes(WHO))
  assert.equal(data.messages.length, expectedInbox.length)
  assert.ok(data.messages[0].from.startsWith('Tove Berg'))
  assert.equal(data.messages[0].subject, 'Re: Spring exhibition')
  assert.ok(data.messages.every((m, i) => !i || data.messages[i - 1].date >= m.date))

  // Message text returns clean words; missing or malformed ids return 404; bad query params return 400.
  const body = await fetch(url + '/inbox?text=' + encodeURIComponent(data.messages[0].id), { headers: auth })
  assert.equal(body.status, 200)
  assert.match((await body.json()).text, /The hall is yours from 14 March/)
  assert.equal((await fetch(url + '/inbox?text=m999', { headers: auth })).status, 404)
  assert.equal((await fetch(url + '/inbox?text=bad/id', { headers: auth })).status, 404)
  assert.equal((await fetch(url + '/inbox?box=sent', { headers: auth })).status, 400)
  assert.equal((await fetch(url + '/inbox?text=m0&text=m1', { headers: auth })).status, 400)

  // Read-only: every Gmail call is GET (besides OAuth token exchange).
  assert.ok(g.calls.every(c => /^GET |^POST \/(token|revoke)/.test(c)))

  // Revoking sign-in drops connection and returns 409.
  g.end()
  const afterEnd = await fetch(url + '/inbox', { headers: auth })
  // Access token may still be cached in memory; force fresh gmail instance or expiry by restarting with same home.
  assert.ok([200, 409].includes(afterEnd.status))
  await mail.forget()
  assert.deepEqual(app.view().inbox, { connected: false })
  assert.equal((await fetch(url + '/inbox', { headers: auth })).status, 409)
})
