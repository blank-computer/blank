// The guided start: on-disk state, agent text, hello card, and voice vs writing behaviour.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beginStart, guideText, START_STEPS, talk } from './talk.mjs'
import { hello } from './hello.mjs'

function makeHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'talk-')), dir = join(home, 'threads/one')
  mkdirSync(dir, { recursive: true })
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { home, dir }
}

test('an existing home without onboarding.json has no start text', t => {
  const { home } = makeHome(t)
  const it = talk(home)
  assert.equal(it.active(), false)
  assert.deepEqual(it.remaining(), [])
  assert.equal(it.guide({ speaks: true, hears: true }), null)
})

test('start progress persists on disk across restarts and disappears when all four are done or skipped', t => {
  const { home, dir } = makeHome(t)
  beginStart(dir)

  let it = talk(home)
  assert.equal(it.active(), true)
  assert.deepEqual(it.remaining(), START_STEPS)

  const firstGuide = it.guide({ speaks: true, hears: true })
  assert.match(firstGuide, /1\. Name/)
  assert.match(firstGuide, /personal AI, not their own name/)
  assert.match(firstGuide, /Do not ask for a name for yourself again/)
  assert.match(firstGuide, /2\. Look/)
  assert.match(firstGuide, /light yellow \(`lemon`\), light pink \(`blush`\), light green \(`mint`\), dark plum \(`plum`\), dark grey \(`graphite`\)/)
  assert.match(firstGuide, /3\. What it may read/)
  assert.match(firstGuide, /4\. First task/)
  assert.match(firstGuide, /include `say` on every card/)
  assert.match(firstGuide, /speaking or typing/)

  // Setting only the name records `name`, not `look`.
  it.sawLook({ name: 'Olive' })
  assert.deepEqual(it.remaining(), ['look', 'connect', 'first'])

  // Fresh instance simulates a server restart.
  it = talk(home)
  assert.equal(it.active(), true)
  assert.deepEqual(it.remaining(), ['look', 'connect', 'first'])
  const secondGuide = it.guide({ speaks: true, hears: false })
  assert.doesNotMatch(secondGuide, /1\. Name/)
  assert.match(secondGuide, /Already done or skipped: name\./)
  assert.match(secondGuide, /2\. Look/)
  assert.match(secondGuide, /They answer by typing\./)

  // Empty read-only look call changes nothing.
  it.sawLook({})
  assert.deepEqual(it.remaining(), ['look', 'connect', 'first'])

  // Choosing a theme records `look`.
  it.sawLook({ theme: 'mint' })
  assert.deepEqual(it.remaining(), ['connect', 'first'])

  // Skipping `connect` via mark records it on disk.
  const res = it.mark(['connect'], 'skipped')
  assert.deepEqual(res, { done: ['name', 'look', 'connect'], remaining: ['first'], finished: false })

  // Another restart picks up at `first`.
  it = talk(home)
  assert.deepEqual(it.remaining(), ['first'])
  const lastGuide = it.guide({ speaks: false, hears: false })
  assert.match(lastGuide, /4\. First task/)
  assert.match(lastGuide, /Already done or skipped: name, look, connect\./)

  // Finishing `first` ends the start and removes the text.
  assert.deepEqual(it.mark('first'), { done: START_STEPS, remaining: [], finished: true })
  assert.equal(it.active(), false)
  assert.equal(it.guide({ speaks: true, hears: true }), null)

  // After restart, still finished and no text.
  assert.equal(talk(home).active(), false)
  assert.equal(talk(home).guide({ speaks: true, hears: true }), null)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'onboarding.json'), 'utf8')).done).sort(), [...START_STEPS].sort())
})

test('skipping all steps at once ends the start immediately, and invalid step names are rejected', t => {
  const { home, dir } = makeHome(t)
  beginStart(dir)
  const it = talk(home)
  assert.throws(() => it.mark(['bogus']), /done takes/)
  assert.throws(() => it.mark([]), /done takes/)
  assert.deepEqual(it.mark(['all']), { done: START_STEPS, remaining: [], finished: true })
  assert.equal(it.active(), false)
  assert.equal(it.guide({ speaks: true, hears: true }), null)
})

test('corrupt onboarding.json does not crash blank', t => {
  const { home, dir } = makeHome(t)
  writeFileSync(join(dir, 'onboarding.json'), '{ broken')
  const it = talk(home)
  assert.equal(it.active(), false)
  assert.equal(it.guide({ speaks: true, hears: true }), null)
})

test('without a voice, guideText works in writing and never claims to speak', () => {
  const text = guideText({ remaining: START_STEPS, speaks: false, hears: false })
  assert.match(text, /There is no voice: everything here is in writing/)
  assert.match(text, /Leave `say` out/)
  assert.match(text, /never claim to speak/)
  assert.doesNotMatch(text, /Voice is on/)
})

test('hello opens as a plain conversational prompt (no card to flip), distinguishes the AI name, and handles voice, pending voice, text-only, and custom names', () => {
  const silent = hello({ voice: false, hears: false })
  assert.equal(silent.say, undefined)
  assert.equal(silent.drawing, undefined)
  assert.match(silent.text, /^\*\*What would you like to call your personal superintelligence\?\*\*/)
  assert.match(silent.text, /Kept on this computer/)
  assert.doesNotMatch(silent.text, /ElevenLabs|red button|on the back/)

  const spoken = hello({ voice: true, hears: true, kind: 'local' })
  assert.equal(spoken.drawing, undefined)
  assert.match(spoken.say, /^Hello\. What would you like to call your personal superintelligence\?$/)
  assert.doesNotMatch(spoken.text, /ElevenLabs/)

  const speakOnly = hello({ voice: true, hears: false, kind: 'local' })
  assert.equal(speakOnly.drawing, undefined)
  assert.match(speakOnly.say, /What would you like to call your personal superintelligence\?$/)
  assert.doesNotMatch(speakOnly.say, /red button/)
  assert.doesNotMatch(speakOnly.text, /ElevenLabs/)

  const delayed = hello({ voice: false, pending: true, hears: false, kind: 'local' })
  assert.match(delayed.say, /What would you like to call your personal superintelligence\?$/)
  assert.doesNotMatch(delayed.text, /ElevenLabs/)

  const custom = hello({ voice: true, hears: false, kind: 'local', name: 'Olive' })
  assert.equal(custom.drawing, undefined)
  assert.match(custom.text, /^\*\*Hello\. I’m Olive\.\*\*/)
  assert.doesNotMatch(custom.text, /What would you like to call/)
  assert.match(custom.say, /^Hello\. I’m Olive\./)
})
