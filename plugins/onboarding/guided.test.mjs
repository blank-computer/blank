// End-to-end and contract tests for the guided start (points 1, 2, 2c, 2c-2, 2d, and 3):
// setup card unification, connect memory/scan/gather/note flow, fixed-wording cards with agent intro,
// code-enforced step order, off-topic detours (come back once), and failure/restart recovery.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { start } from '../../server/start.mjs'
import {
  CONNECTORS,
  MEMORY_EXPLAINER,
  MEMORY_QUESTION,
  CONNECT_ELSE_QUESTION,
  beginStart,
  connectGatherFixed,
  connectMemoryFixed,
  connectScanFixed,
  formatFound,
  phoneStepsFixed,
  talk,
  withIntro,
} from './talk.mjs'

const ROOT = join(import.meta.dirname, '../..')

function seedFakePerson(from) {
  // Two Claude Code chats, one Codex chat, and two known work folders.
  const claudeDir = join(from, '.claude/projects/demo')
  mkdirSync(claudeDir, { recursive: true })
  const claude1 = join(claudeDir, 'c1.jsonl')
  const claude2 = join(claudeDir, 'c2.jsonl')
  writeFileSync(claude1, [
    JSON.stringify({ type: 'user', cwd: join(from, 'Projects'), timestamp: 1735000000000, message: { content: 'Help me sketch a wooden table.' } }),
    JSON.stringify({ type: 'assistant', timestamp: 1735000010000, message: { content: 'Sure, let us start with dimensions.' } }),
  ].join('\n') + '\n')
  writeFileSync(claude2, [
    JSON.stringify({ type: 'user', cwd: join(from, 'Projects'), timestamp: 1735000100000, message: { content: 'Check the oak joinery plan.' } }),
    JSON.stringify({ type: 'assistant', timestamp: 1735000110000, message: { content: 'Mortise and tenon fits best.' } }),
  ].join('\n') + '\n')

  const codexDir = join(from, '.codex/sessions/2026/12')
  mkdirSync(codexDir, { recursive: true })
  const codex1 = join(codexDir, 'rollout-11111111-1111-1111-1111-111111111111.jsonl')
  writeFileSync(codex1, [
    JSON.stringify({ type: 'session_meta', payload: { cwd: join(from, 'Notes') } }),
    JSON.stringify({ type: 'response_item', timestamp: 1735000200000, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Draft packing list for trip.' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: 1735000210000, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Here is a short list.' }] } }),
  ].join('\n') + '\n')

  mkdirSync(join(from, 'Projects'), { recursive: true })
  writeFileSync(join(from, 'Projects/README.md'), '# Wooden furniture plans\n')
  mkdirSync(join(from, 'Notes'), { recursive: true })
  writeFileSync(join(from, 'Notes/todo.md'), '- Buy oil finish\n')
  // Private/unrelated folders that must never be touched by scan.
  mkdirSync(join(from, 'Pictures'), { recursive: true })
  writeFileSync(join(from, 'Pictures/family.jpg'), 'not-scanned')
  mkdirSync(join(from, '.ssh'), { recursive: true })
  writeFileSync(join(from, '.ssh/id_rsa'), 'secret-key')
  return { claude1, claude2, codex1 }
}

const until = async check => {
  for (let i = 0; i < 600; i++) {
    const hit = check()
    if (hit) return hit
    await wait(15)
  }
  throw Error('timeout')
}

function contexts(home) {
  const db = new DatabaseSync(join(home, 'pi-durable/one.sqlite'), { readOnly: true })
  try {
    return db.prepare('SELECT record FROM entries ORDER BY id').all()
      .map(r => JSON.parse(r.record).model?.[0]?.content)
      .map(c => typeof c === 'string' ? c : c?.[0]?.text)
      .filter(text => text?.startsWith('{"atInput"'))
      .map(text => JSON.parse(text.split('\n\n')[0]))
  } finally { db.close() }
}

function toolResults(home) {
  const db = new DatabaseSync(join(home, 'pi-durable/one.sqlite'), { readOnly: true })
  try {
    return db.prepare('SELECT record FROM entries ORDER BY id').all()
      .map(r => JSON.parse(r.record).model).flat()
      .filter(m => m?.role === 'toolResult')
      .map(m => ({ text: m.content?.[0]?.text ?? '', isError: Boolean(m.isError) }))
  } finally { db.close() }
}

test('setup cards drop the laptop grey/white split and share the card outline and title type', () => {
  const css = readFileSync(join(ROOT, 'plugins/onboarding/setup.css'), 'utf8')
  const js = readFileSync(join(ROOT, 'plugins/onboarding/setup.js'), 'utf8')
  assert.doesNotMatch(css, /1\.08fr\s+1fr/, 'laptop two-column grey/white split is removed')
  assert.match(css, /\.setup \.obverse,\s*\.setup \.reverse \{[^}]*border:\s*7px solid var\(--ink\);/)
  assert.match(css, /\.setup h1 \{[^}]*var\(--f-weight,\s*600\)[^}]*var\(--f-titles/)
  assert.match(css, /\.wide \.setup h1 \{[^}]*calc\(46px \* var\(--f-size/)
  assert.match(js, /front\.querySelector\('\.actions'\)/)
  assert.match(js, /target\.before\(h\('div\.ask'/)
  assert.match(js, /target\.after\(h\('div\.actions'/)
})

test('fixed-wording builders format found items cleanly and preserve exact disclosures with agent intro', () => {
  assert.equal(
    formatFound({
      apps: [{ id: 'claude', name: 'Claude Code', count: 212 }, { id: 'codex', name: 'Codex', count: 40 }],
      folders: ['a', 'b', 'c', 'd', 'e', 'f'],
    }),
    'Claude Code, 212 chats. Codex, 40. Six folders.',
  )

  const mem = connectMemoryFixed({ name: 'Olive' })
  assert.ok(mem.text.includes(MEMORY_EXPLAINER))
  assert.ok(mem.text.includes(MEMORY_QUESTION))
  assert.ok(mem.text.includes('Only the places Olive already knows'))
  assert.match(mem.text, /No walk through the whole disk, no browser data, passwords, keys, messages or photos/)
  assert.equal(mem.say, `${MEMORY_EXPLAINER} ${MEMORY_QUESTION}`)

  const withAgent = withIntro('Olive it is!', mem)
  assert.ok(withAgent.text.startsWith('Olive it is!\n\n'))
  assert.ok(withAgent.text.includes(mem.text), 'fixed memory text is preserved verbatim')
  assert.ok(withAgent.say.startsWith('Olive it is! '))
  assert.ok(withAgent.say.includes(mem.say), 'fixed spoken words are preserved verbatim')

  const scan = connectScanFixed({
    name: 'Olive',
    apps: [{ id: 'claude', name: 'Claude Code', count: 212 }, { id: 'codex', name: 'Codex', count: 40 }],
    folders: [{ name: '~/Projects' }, { name: '~/Notes' }],
    readerName: 'Opus 4.6',
  })
  assert.equal(scan.empty, false)
  assert.match(scan.text, /Claude Code, 212 chats\. Codex, 40\. Two folders\./)
  assert.match(scan.text, /Nothing has been read by a model yet\./)
  assert.match(scan.text, /Opus 4\.6 would read them\./)
  assert.match(scan.text, /only read/)
  assert.match(scan.text, /Say yes to all of it, or say which ones to leave out\./)

  const emptyScan = connectScanFixed({ name: 'Olive', apps: [], folders: [], readerName: 'Opus 4.6' })
  assert.equal(emptyScan.empty, true)
  assert.ok(emptyScan.text.includes(CONNECT_ELSE_QUESTION))

  const gather = connectGatherFixed({ name: 'Olive', chatsCount: 12, folders: ['~/Projects'], readerName: 'Opus 4.6', copied: 4, total: 12 })
  assert.match(gather.text, /Copying 12 chats word for word beside your memory file \(4 of 12 so far\)/)
  assert.match(gather.text, /originals stay untouched/)
  assert.ok(gather.text.includes(CONNECT_ELSE_QUESTION))
  assert.ok(CONNECTORS.some(c => c.id === 'gmail' && c.available))

  const macMissing = phoneStepsFixed({ name: 'Olive', missing: 'missing', message: 'Tailscale is not installed.' })
  assert.match(macMissing.text, /https:\/\/tailscale\.com\/download/)
  assert.match(macMissing.text, /not the Mac App Store/)
  const android = phoneStepsFixed({ name: 'Olive', phone: 'android' })
  assert.match(android.text, /https:\/\/blank\.computer\/android\.apk/)
  const iphone = phoneStepsFixed({ name: 'Olive', phone: 'iphone' })
  assert.match(iphone.text, /no iPhone app yet/)
  assert.match(iphone.text, /Safari/)
  assert.match(iphone.text, /Add to Home Screen/)
})

test('connect flow end-to-end: explain -> scan (lists only, nothing read) -> gather (copies with exclusions, originals untouched) -> note unavailable -> phone fixed steps', async t => {
  const from = mkdtempSync(join(tmpdir(), 'guided-person-'))
  const home = join(mkdtempSync(join(tmpdir(), 'guided-home-')), 'blank')
  const prev = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, PI_CODING_AGENT_SESSION_DIR: process.env.PI_CODING_AGENT_SESSION_DIR }
  const originals = seedFakePerson(from)
  const origBefore = Object.fromEntries(Object.entries(originals).map(([k, p]) => [k, { text: readFileSync(p, 'utf8'), mtimeMs: statSync(p).mtimeMs }]))
  Object.assign(process.env, { HOME: from })
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.CODEX_HOME
  delete process.env.PI_CODING_AGENT_SESSION_DIR

  const app = await start({ home, port: 0, discover: async () => [['faux/faux-1', 'Preview one']] })
  t.after(async () => {
    await app.close()
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : process.env[k] = v
    rmSync(from, { recursive: true, force: true })
    rmSync(join(home, '..'), { recursive: true, force: true })
  })

  const paired = await fetch(app.url + '/pair', { method: 'POST', headers: { origin: app.url }, body: JSON.stringify({ secret: app.link.split('#')[1] }), redirect: 'manual' })
  const cookie = paired.headers.get('set-cookie').split(';')[0]
  const ask = (path, body) => fetch(app.url + path, { headers: { cookie, origin: app.url, ...(body && { 'content-type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }) })
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish', { model: 'faux/faux-1' })).status, 200)
  beginStart(join(home, 'threads/one'))

  const say = async text => {
    const { brain, store } = app.app
    const n = store.events.filter(e => e?.type === 'turn.ended').length
    brain.submit(store.commit({ type: 'prompt', from: 'page', device: 'd', blocks: [{ type: 'text', text }] }))
    await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  }

  // 0. Fixed order checked in code: cannot jump to connect explain before name is handled.
  await say('/setup {"step":"connect","action":"explain"}')
  assert.match(toolResults(home).at(-1).text, /Stay in order: finish or skip name before connect/)

  // 1. Set AI name to Olive.
  await say('/look {"name":"Olive"}')
  assert.deepEqual(talk(home).remaining(), ['connect', 'phone'])

  // 2. Fixed order checked in code: cannot skip connect to mark phone done or show phone steps!
  await say('/setup {"done":["phone"]}')
  assert.match(toolResults(home).at(-1).text, /Stay in order: finish or skip connect before phone/)
  await say('/setup {"step":"phone","action":"steps","phone":"android"}')
  assert.match(toolResults(home).at(-1).text, /Stay in order: finish or skip connect before phone/)
  assert.deepEqual(talk(home).remaining(), ['connect', 'phone'])

  // 3. Connect Card 1: fixed memory explainer + agent intro on the same card, calling itself Olive.
  await say('/setup {"step":"connect","action":"explain","intro":"Olive it is!"}')
  const memCard = app.app.store.events.filter(e => e?.type === 'message' && e.cards?.[0]?.key === 'connect-memory').at(-1)
  assert.ok(memCard, 'connect-memory card created')
  assert.ok(memCard.text.startsWith('Olive it is!\n\n'))
  assert.ok(memCard.text.includes(MEMORY_EXPLAINER))
  assert.ok(memCard.text.includes(MEMORY_QUESTION))
  assert.ok(memCard.text.includes('Only the places Olive already knows'))

  // 4. Cannot gather before scan (order checked in code!).
  await say('/setup {"step":"connect","action":"gather"}')
  assert.match(toolResults(home).at(-1).text, /action:\s*"scan".*before gathering/)
  assert.equal(existsSync(join(home, 'record')), false, 'nothing copied before scan and yes')

  // 5. Connect Card 2: scan ONLY lists by name and number; nothing copied or read by a model yet!
  await say('/setup {"step":"connect","action":"scan","intro":"Here is what I found."}')
  const scanCard = app.app.store.events.filter(e => e?.type === 'message' && e.cards?.[0]?.key === 'connect-scan').at(-1)
  assert.ok(scanCard, 'connect-scan card created')
  assert.ok(scanCard.text.startsWith('Here is what I found.\n\n'))
  assert.match(scanCard.text, /Claude Code, 2 chats\. Codex, 1\. Two folders\./)
  assert.match(scanCard.text, /Nothing has been read by a model yet\./)
  assert.match(scanCard.text, /faux-1 would read them\./)
  assert.match(scanCard.text, /only read/)
  assert.doesNotMatch(scanCard.text, /Pictures|\.ssh/, 'never scans pictures or keys')
  assert.equal(existsSync(join(home, 'record')), false, 'scan never copies any chat')

  // 6. Connect Card 3: gather with exclusions ("leave out Codex and Notes") -> copies word for word, originals untouched.
  await say('/setup {"step":"connect","action":"gather","excludeApps":["codex"],"excludeFolders":["Notes"],"intro":"Got it — leaving out Codex and Notes."}')
  const gatherCard = app.app.store.events.filter(e => e?.type === 'message' && e.cards?.[0]?.key === 'connect-gather').at(-1)
  assert.ok(gatherCard, 'connect-gather card created')
  assert.ok(gatherCard.text.startsWith('Got it — leaving out Codex and Notes.\n\n'))
  assert.match(gatherCard.text, /Copying 2 chats word for word beside your memory file/)
  assert.match(gatherCard.text, /originals stay untouched/)
  assert.ok(gatherCard.text.includes(CONNECT_ELSE_QUESTION))

  // Wait for background copy to write the 2 Claude Code chats word for word, and verify Codex was left out.
  await until(() => existsSync(join(home, 'record')) && readdirSync(join(home, 'record')).length === 2)
  const copiedDirs = readdirSync(join(home, 'record')).sort()
  assert.deepEqual(copiedDirs, ['claude-c1', 'claude-c2'], 'only accepted Claude Code chats copied, Codex left out')
  const copiedText = readFileSync(join(home, 'record/claude-c1/log.jsonl'), 'utf8')
  assert.match(copiedText, /Help me sketch a wooden table\./)
  assert.match(copiedText, /Sure, let us start with dimensions\./)

  // Verify originals were never modified.
  for (const [k, p] of Object.entries(originals)) {
    assert.equal(readFileSync(p, 'utf8'), origBefore[k].text, `${k} content untouched`)
    assert.equal(statSync(p).mtimeMs, origBefore[k].mtimeMs, `${k} mtime untouched`)
  }
  // Verify only Projects folder was enabled (Notes left out).
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'connected.json'), 'utf8')).folders.map(p => p.split('/').at(-1)), ['Projects'])

  // 7. "What else do you want connected?" -> unsupported source is noted plainly, never pretended.
  await say('/setup {"step":"connect","note":"Notion"}')
  const noteRes = JSON.parse(toolResults(home).at(-1).text)
  assert.equal(noteRes.noted, 'Notion')
  assert.match(noteRes.message, /Olive cannot connect Notion yet/)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'threads/one/onboarding.json'), 'utf8')).connect.wanted, ['Notion'])

  // 8. Finish connect, move to phone, show fixed phone steps with agent intro on the same card.
  await say('/setup {"done":["connect"]}')
  assert.deepEqual(talk(home).remaining(), ['phone'])
  await say('/setup {"step":"phone","action":"steps","phone":"android","intro":"Two quick steps on your phone."}')
  const stepsCard = app.app.store.events.filter(e => e?.type === 'message' && e.cards?.[0]?.key === 'phone-steps').at(-1)
  assert.ok(stepsCard, 'phone-steps card created')
  assert.ok(stepsCard.text.startsWith('Two quick steps on your phone.\n\n'))
  assert.match(stepsCard.text, /https:\/\/blank\.computer\/android\.apk/)
})

test('stays on the path: off-topic detour comes back once then stops nagging, and model failure + restart never loses the open question', async t => {
  const from = mkdtempSync(join(tmpdir(), 'detour-person-'))
  const home = join(mkdtempSync(join(tmpdir(), 'detour-home-')), 'blank')
  const prevHome = process.env.HOME
  seedFakePerson(from)
  process.env.HOME = from

  let app = await start({ home, port: 0, discover: async () => [['faux/faux-1', 'Preview one']] })
  t.after(async () => {
    await app?.close()
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    rmSync(from, { recursive: true, force: true })
    rmSync(join(home, '..'), { recursive: true, force: true })
  })

  const paired = await fetch(app.url + '/pair', { method: 'POST', headers: { origin: app.url }, body: JSON.stringify({ secret: app.link.split('#')[1] }), redirect: 'manual' })
  const cookie = paired.headers.get('set-cookie').split(';')[0]
  const ask = (path, body) => fetch(app.url + path, { headers: { cookie, origin: app.url, ...(body && { 'content-type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }) })
  await ask('/onboarding/models')
  assert.equal((await ask('/onboarding/finish', { model: 'faux/faux-1' })).status, 200)
  beginStart(join(home, 'threads/one'))

  const say = async (a, text) => {
    const { brain, store } = a.app
    const n = store.events.filter(e => e?.type === 'turn.ended').length
    brain.submit(store.commit({ type: 'prompt', from: 'page', device: 'd', blocks: [{ type: 'text', text }] }))
    await until(() => store.events.filter(e => e?.type === 'turn.ended').length > n)
  }

  // Set name -> open step is now `connect`.
  await say(app, '/look {"name":"Olive"}')
  await say(app, '/setup {"step":"connect","action":"scan"}')
  assert.equal(talk(home).state().connect.stage, 'scan')

  // Off-topic turn 1: model answers without advancing `connect` -> step is NOT skipped, detour count becomes 1.
  await say(app, 'How many grams in an ounce?')
  assert.deepEqual(talk(home).remaining(), ['connect', 'phone'])
  assert.deepEqual(talk(home).state().detour, { step: 'connect', count: 1 })

  // Off-topic turn 2: guide tells model to come back to `connect` once; if still off-topic, detour becomes 2.
  await say(app, 'And in a pound?')
  assert.deepEqual(talk(home).state().detour, { step: 'connect', count: 2 })

  // Turn 3: guide tells model NOT to nag anymore while keeping `connect` open.
  await say(app, 'Thanks!')
  const seenBeforeError = contexts(home)
  assert.match(seenBeforeError[3].onboarding, /talked about something else on the last turn while `connect` was still open.*come back to `connect` once/)
  assert.match(seenBeforeError[4].onboarding, /`connect` is still open and you already came back to it once.*without nagging/)

  // Now simulate a model error during onboarding, followed by a server restart!
  const beforeErr = talk(home).state()
  await say(app, '/error')
  assert.equal(app.app.store.events.filter(e => e?.type === 'turn.ended').at(-1).reason, 'error')
  assert.deepEqual(talk(home).state(), beforeErr, 'model error never skips the step or increments detour')
  assert.equal([...app.app.brain.waiting.values()].some(w => w.kind === 'error'), true, 'error choice waits for retry')
  await app.close(); app = null

  // Restart server: open step (`connect`), stage (`scan`), chosen name (`Olive`), and pending error choice all survive!
  app = await start({ home, port: 0, discover: async () => [['faux/faux-1', 'Preview one']] })
  assert.equal(talk(home).active(), true)
  assert.equal(talk(home).currentStep(), 'connect')
  assert.equal(talk(home).state().connect.stage, 'scan')
  assert.equal([...app.app.brain.waiting.values()].some(w => w.kind === 'error'), true, 'retry choice survives restart')
  assert.equal(app.app.view().onboarding, true, 'view marks onboarding active after restart')

  // User resumes after restart -> guide has the exact open question (`connect`, stage `scan`, name `Olive`)!
  await say(app, '/setup {"step":"connect","action":"gather"}')
  const lastCtx = contexts(home).at(-1)
  assert.match(lastCtx.onboarding, /Open step now \(`connect`\)/)
  assert.match(lastCtx.onboarding, /call yourself Olive/)
  assert.match(lastCtx.onboarding, /already been listed and nothing has been read yet/)
  assert.equal(talk(home).state().detour, null, 'advancing the open step clears the detour counter')
  assert.equal(talk(home).state().connect.stage, 'else')
})
