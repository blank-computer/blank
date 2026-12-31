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

test('start progress persists on disk across restarts and disappears when all three are done or skipped', t => {
  const { home, dir } = makeHome(t)
  beginStart(dir)

  let it = talk(home, { platform: 'darwin' })
  assert.equal(it.active(), true)
  assert.deepEqual(it.remaining(), ['name', 'connect', 'phone'])
  assert.deepEqual(START_STEPS, ['name', 'connect', 'phone'])

  const firstGuide = it.guide({ speaks: true, hears: true })
  assert.match(firstGuide, /Open step now \(`name`\)/)
  assert.match(firstGuide, /1\. Name/)
  assert.match(firstGuide, /personal AI, not their own name/)
  assert.match(firstGuide, /Do not ask for a name for yourself again/)
  assert.doesNotMatch(firstGuide, /2\. Look|lemon|blush|mint|plum|graphite|First task/)
  assert.match(firstGuide, /2\. Connect/)
  assert.match(firstGuide, /This is how your memory works\. Everything you say, and every answer, goes into one long file on this computer\./)
  assert.match(firstGuide, /Can I look through this computer for your past AI chats and the folders you work in, so I know you from the start\?/)
  assert.match(firstGuide, /Still ahead in order after `name`: connect, phone\./)
  assert.doesNotMatch(firstGuide, /3\. Phone/, 'does not dump later phone instructions before connect is done')
  assert.match(firstGuide, /one short closing sentence/)
  assert.match(firstGuide, /no extra card and no question about what to do first/)
  assert.match(firstGuide, /include `say` on every card/)
  assert.match(firstGuide, /speaking or typing/)

  // Setting only the name records `name`.
  it.sawLook({ name: 'Olive' })
  assert.deepEqual(it.remaining(), ['connect', 'phone'])

  // Fresh instance simulates a server restart.
  it = talk(home, { platform: 'darwin' })
  assert.equal(it.active(), true)
  assert.deepEqual(it.remaining(), ['connect', 'phone'])
  const secondGuide = it.guide({ speaks: true, hears: false }, { name: 'Olive' })
  assert.doesNotMatch(secondGuide, /1\. Name/)
  assert.match(secondGuide, /Already done or skipped: name\./)
  assert.match(secondGuide, /Open step now \(`connect`\)/)
  assert.match(secondGuide, /2\. Connect \(`connect`, call yourself Olive\)/)
  assert.match(secondGuide, /They answer by typing\./)

  // Look calls without a name change nothing in the start steps.
  it.sawLook({})
  it.sawLook({ colours: { ground: '#FFF8E0' } })
  assert.deepEqual(it.remaining(), ['connect', 'phone'])

  // Skipping `connect` via mark records it on disk and reveals phone.
  const res = it.mark(['connect'], 'skipped')
  assert.deepEqual(res, { done: ['name', 'connect'], remaining: ['phone'], finished: false })
  const phoneGuide = it.guide({ speaks: true, hears: true }, { name: 'Olive' })
  assert.match(phoneGuide, /Open step now \(`phone`\)/)
  assert.match(phoneGuide, /3\. Phone/)
  assert.match(phoneGuide, /Do you want Olive on your phone too\?/)
  assert.match(phoneGuide, /tailscale\.com\/download/)
  assert.match(phoneGuide, /https:\/\/blank\.computer\/android\.apk/)
  assert.match(phoneGuide, /no iPhone app yet/)
  assert.match(phoneGuide, /Add to Home Screen/)

  // Skipping `phone` ends the start immediately (no `first` step).
  const resPhone = it.mark(['phone'], 'skipped')
  assert.deepEqual(resPhone, { done: START_STEPS, remaining: [], finished: true })
  assert.equal(JSON.parse(readFileSync(join(dir, 'onboarding.json'), 'utf8')).done.phone, 'skipped')
  assert.equal(it.active(), false)
  assert.equal(it.guide({ speaks: true, hears: true }), null)

  // After restart, still finished and no text.
  assert.equal(talk(home).active(), false)
  assert.equal(talk(home).guide({ speaks: true, hears: true }), null)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'onboarding.json'), 'utf8')).done).sort(), [...START_STEPS].sort())
})

test('an onboarding.json from before that still holds look or first reads well and never asks for them', t => {
  // 1. Finished earlier four-step start (before phone) -> finished, never asks for phone, look, or first.
  const a = makeHome(t)
  writeFileSync(join(a.dir, 'onboarding.json'), JSON.stringify({
    done: { name: 'done', look: 'done', connect: 'skipped', first: 'done' },
  }))
  let it = talk(a.home, { platform: 'darwin' })
  assert.equal(it.active(), false)
  assert.deepEqual(it.remaining(), [])
  assert.equal(it.guide({ speaks: true, hears: true }), null)

  // 2. Partial old onboarding.json with look done -> resumes at connect, never asks for look or first.
  const b = makeHome(t)
  writeFileSync(join(b.dir, 'onboarding.json'), JSON.stringify({
    done: { name: 'done', look: 'done' },
  }))
  it = talk(b.home, { platform: 'darwin' })
  assert.equal(it.active(), true)
  assert.deepEqual(it.remaining(), ['connect', 'phone'])
  const guide = it.guide({ speaks: false, hears: false })
  assert.doesNotMatch(guide, /\(`look`\)|\(`first`\)|2\. Look|First task/)
  assert.doesNotMatch(guide, /Already done or skipped:.*\blook\b/)

  // 3. Old onboarding.json where only `first` was left -> start is simply over!
  const c = makeHome(t)
  writeFileSync(join(c.dir, 'onboarding.json'), JSON.stringify({
    done: { name: 'done', look: 'done', connect: 'done', phone: 'done' },
  }))
  it = talk(c.home, { platform: 'darwin' })
  assert.equal(it.active(), false)
  assert.deepEqual(it.remaining(), [])
  assert.equal(it.guide({ speaks: true, hears: true }), null)
})

test('on Linux, phone guide says plainly that connecting a phone comes later', () => {
  const text = guideText({ remaining: ['phone'], speaks: false, hears: false, platform: 'linux' })
  assert.match(text, /Do you want blank on your phone too\?/)
  assert.match(text, /Linux.*comes later/)
  assert.doesNotMatch(text, /tailscale\.com\/download/)
})

test('skipping all steps at once ends the start immediately, and invalid or removed step names are rejected', t => {
  const { home, dir } = makeHome(t)
  beginStart(dir)
  const it = talk(home)
  assert.throws(() => it.mark(['bogus']), /done takes/)
  assert.throws(() => it.mark(['look']), /done takes/)
  assert.throws(() => it.mark(['first']), /done takes/)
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
  assert.match(silent.text, /^\*\*What would you like to call your exocortex\?\*\*\n\nThe part of your mind that lives outside your head\.\n\nKept on this computer/)
  assert.doesNotMatch(silent.text, /ElevenLabs|red button|on the back/)

  const spoken = hello({ voice: true, hears: true, kind: 'local' })
  assert.equal(spoken.drawing, undefined)
  assert.equal(spoken.say, "Hello. What would you like to call your exocortex? It's the part of your mind that lives outside your head.")
  assert.doesNotMatch(spoken.text, /ElevenLabs/)

  const speakOnly = hello({ voice: true, hears: false, kind: 'local' })
  assert.equal(speakOnly.drawing, undefined)
  assert.equal(speakOnly.say, "Hello. What would you like to call your exocortex? It's the part of your mind that lives outside your head.")
  assert.doesNotMatch(speakOnly.say, /red button/)
  assert.doesNotMatch(speakOnly.text, /ElevenLabs/)

  const delayed = hello({ voice: false, pending: true, hears: false, kind: 'local' })
  assert.equal(delayed.say, "Hello. What would you like to call your exocortex? It's the part of your mind that lives outside your head.")
  assert.doesNotMatch(delayed.text, /ElevenLabs/)

  const custom = hello({ voice: true, hears: false, kind: 'local', name: 'Olive' })
  assert.equal(custom.drawing, undefined)
  assert.match(custom.text, /^\*\*Hello\. I’m Olive\.\*\*/)
  assert.doesNotMatch(custom.text, /What would you like to call/)
  assert.match(custom.say, /^Hello\. I’m Olive\./)
})
