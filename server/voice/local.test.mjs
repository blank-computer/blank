// Local Supertonic 3 speaker: configuration, trimming, 0.13 s gaps, caching, atomic .wav writes,
// worker reuse across warm calls, idle shutdown, and failure codes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sentences, trim } from './local-worker.mjs'
import { localSpeaker, modelDir, SUPERTONIC_FILES } from './local.mjs'

function bench(t, { withModel = true, failNext = false, sampleRate = 1000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'local-voice-'))
  const home = join(root, 'home'), models = join(root, 'models')
  mkdirSync(home, { recursive: true })
  mkdirSync(models, { recursive: true })
  if (withModel) {
    const dir = modelDir(models)
    mkdirSync(dir, { recursive: true })
    for (const f of SUPERTONIC_FILES) writeFileSync(join(dir, f), 'ok')
  }
  const logFile = join(root, 'calls.jsonl')
  const fake = join(root, 'fake-sherpa.cjs')
  writeFileSync(fake, `
    const fs = require('node:fs');
    const log = obj => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(obj) + '\\n');
    class GenerationConfig { constructor(opts) { Object.assign(this, opts); } }
    class OfflineTts {
      constructor(cfg) {
        this.sampleRate = ${sampleRate};
        log({ event: 'init', pid: process.pid, cfg });
      }
      generate({ text, generationConfig }) {
        log({ event: 'gen', pid: process.pid, text, generationConfig });
        if (${JSON.stringify(failNext)} || text.includes('FAIL_NOW')) throw new Error('boom');
        // 200 ms leading silence + 100 ms tone + 200 ms trailing silence at sampleRate
        const sr = this.sampleRate;
        const lead = Math.round(sr * 0.2), tone = Math.round(sr * 0.1), trail = Math.round(sr * 0.2);
        const samples = new Float32Array(lead + tone + trail);
        for (let i = 0; i < tone; i++) samples[lead + i] = 0.5;
        return { samples, sampleRate: sr };
      }
    }
    module.exports = { OfflineTts, GenerationConfig };
  `)
  const readLog = () => readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, home, models, sherpa: { entry: fake, addonDir: null }, readLog }
}

function wavMeta(buf) {
  assert.equal(buf.toString('latin1', 0, 4), 'RIFF')
  assert.equal(buf.toString('latin1', 8, 12), 'WAVE')
  return {
    channels: buf.readUInt16LE(22),
    sampleRate: buf.readUInt32LE(24),
    bits: buf.readUInt16LE(34),
    dataBytes: buf.readUInt32LE(40),
    sampleCount: buf.readUInt32LE(40) / 2,
  }
}

test('sentences and trim split cleanly and strip silent edges keeping small pads', () => {
  assert.deepEqual(sentences('Hello. How are you? Fine!'), ['Hello.', 'How are you?', 'Fine!'])
  assert.deepEqual(sentences('It took 3.5 hours at blank.computer.'), ['It took 3.5 hours at blank.computer.'])
  assert.deepEqual(sentences('It took 3.5 hours. Visit blank.computer next.'), ['It took 3.5 hours.', 'Visit blank.computer next.'])
  assert.deepEqual(sentences('7 p.m. today'), ['7 p.m.', 'today'])
  assert.deepEqual(sentences('...'), ['...'])
  assert.deepEqual(sentences('Hello. ...'), ['Hello. ...'])
  assert.deepEqual(sentences('... Hello.'), ['... Hello.'])
  assert.deepEqual(sentences('Wait... what?'), ['Wait...', 'what?'])
  assert.deepEqual(sentences('Wait… what?'), ['Wait…', 'what?'])
  assert.deepEqual(sentences('She said "Hi." Next line'), ['She said "Hi."', 'Next line'])
  assert.deepEqual(sentences('She said “Hi!” (Really?) [Yes.] Done.'), ['She said “Hi!”', '(Really?)', '[Yes.]', 'Done.'])
  assert.deepEqual(sentences("He asked 'Why?' Then left."), ["He asked 'Why?'", 'Then left.'])
  assert.deepEqual(sentences(''), [])
  assert.deepEqual(sentences('   \n\t '), [])
  assert.deepEqual(sentences(null), [])

  const sr = 1000
  const s = new Float32Array(500)
  for (let i = 200; i < 300; i++) s[i] = 0.5
  const trimmed = trim(s, sr)
  // 40 ms lead + 100 ms tone + 80 ms tail = 220 samples
  assert.equal(trimmed.length, 220)
  assert.equal(trim(new Float32Array(100), sr).length, 0)
})

test('speaks with Supertonic 3 settings, trims edges, adds ~0.13 s silence between sentences, writes .wav atomically', async t => {
  const { home, models, sherpa, readLog } = bench(t, { sampleRate: 1000 })
  const voice = localSpeaker(home, { models, sherpa, idleMs: 60_000 })
  t.after(() => voice.close())

  assert.equal(voice.connected(), true)
  let firstCalled = 0
  const file = await voice.say('First sentence. Second sentence!', { onFirst: () => firstCalled++ })
  assert.equal(firstCalled, 1)
  assert.ok(file.endsWith('.wav'))
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(join(home, 'threads/one/spoken')).filter(f => f.endsWith('.new')), [])

  const meta = wavMeta(readFileSync(file))
  assert.equal(meta.channels, 1)
  assert.equal(meta.sampleRate, 1000)
  assert.equal(meta.bits, 16)
  // Each sentence trimmed to 220 samples (40ms + 100ms + 80ms), plus 130 samples (0.13 s) between = 570 samples.
  assert.equal(meta.sampleCount, 220 + 130 + 220)

  const calls = readLog()
  const init = calls.find(c => c.event === 'init')
  assert.equal(init.cfg.model.numThreads, 2)
  assert.equal(init.cfg.model.provider, 'cpu')
  assert.equal(init.cfg.maxNumSentences, 1)
  assert.ok(init.cfg.model.supertonic.durationPredictor.endsWith('duration_predictor.int8.onnx'))
  assert.ok(init.cfg.model.supertonic.vocoder.endsWith('vocoder.int8.onnx'))

  const gens = calls.filter(c => c.event === 'gen')
  assert.deepEqual(gens.map(g => g.text), ['First sentence.', 'Second sentence!'])
  for (const g of gens) {
    assert.equal(g.generationConfig.sid, 0)
    assert.equal(g.generationConfig.numSteps, 5)
    assert.equal(g.generationConfig.extra.lang, 'en')
  }
})

test('same words are generated once, worker stays warm across utterances, and stops after idle timeout', async t => {
  const { home, models, sherpa, readLog } = bench(t)
  const voice = localSpeaker(home, { models, sherpa, idleMs: 120 })
  t.after(() => voice.close())

  const [a, b] = await Promise.all([voice.say('Same words.'), voice.say('Same words.')])
  assert.equal(a, b)
  await voice.say('Second utterance.')
  assert.equal(voice.running(), true)

  const beforeIdle = readLog()
  assert.equal(beforeIdle.filter(c => c.event === 'init').length, 1, 'model loaded once while warm')
  assert.equal(beforeIdle.filter(c => c.event === 'gen').length, 2, 'deduplicated identical words')

  // Wait for idle shutdown
  for (let i = 0; i < 40 && voice.running(); i++) await new Promise(r => setTimeout(r, 25))
  assert.equal(voice.running(), false, 'child process stops after idle period')

  // Speaking again restarts the worker cleanly
  await voice.say('After idle.')
  const afterIdle = readLog()
  assert.equal(afterIdle.filter(c => c.event === 'init').length, 2, 'restarted in a fresh child process')
  assert.notEqual(afterIdle.filter(c => c.event === 'init')[0].pid, afterIdle.filter(c => c.event === 'init')[1].pid)
})

test('missing model or worker error fails cleanly with a short error code', async t => {
  const { home, models, sherpa } = bench(t, { withModel: false })
  const missing = localSpeaker(home, { models, sherpa })
  assert.equal(missing.connected(), false)
  await assert.rejects(missing.say('Hello.'), err => err.code === 'missing')

  const broken = bench(t, { withModel: true })
  const voice = localSpeaker(broken.home, { models: broken.models, sherpa: broken.sherpa, idleMs: 60_000 })
  t.after(() => voice.close())
  await assert.rejects(voice.say('FAIL_NOW.'), err => err.code === 'down')
  // Worker still handles the next healthy utterance cleanly
  const ok = await voice.say('Works after error.')
  assert.ok(ok.endsWith('.wav'))
})

test('speaks when installed under a path with spaces like macOS Application Support', async t => {
  const { root, home, models, sherpa } = bench(t, { sampleRate: 1000 })
  const spaced = join(root, 'Library', 'Application Support', 'blank', 'program', 'blank', 'server', 'voice')
  mkdirSync(spaced, { recursive: true })
  for (const file of ['local.mjs', 'local-worker.mjs', 'runtime.mjs', 'transcribe.mjs', 'names.mjs', 'worker.mjs']) {
    cpSync(new URL('./' + file, import.meta.url), join(spaced, file))
  }
  const { localSpeaker: spacedSpeaker } = await import(pathToFileURL(join(spaced, 'local.mjs')).href)
  const voice = spacedSpeaker(home, { models, sherpa, idleMs: 60_000 })
  t.after(() => voice.close())

  const file = await voice.say('Hello from Application Support.')
  assert.ok(file.endsWith('.wav'))
  const meta = wavMeta(readFileSync(file))
  assert.equal(meta.channels, 1)
  assert.equal(meta.sampleRate, 1000)
})
