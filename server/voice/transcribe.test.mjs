// Hearing without ffmpeg: direct 16 kHz mono 16-bit WAV in JS, macOS afconvert fallback,
// ffmpeg preference where present, and downloaded sherpa-onnx-node resolution.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv, decodeWav16k, encodeWav, resolveSherpa, sherpaLockEntries } from './runtime.mjs'
import { available, decode, hearFile, hearingDir, PARAKEET_FILES, sniffAudio, stopVoice } from './transcribe.mjs'

function seedParakeet(models) {
  const dir = hearingDir(models)
  mkdirSync(dir, { recursive: true })
  for (const name of PARAKEET_FILES) writeFileSync(join(dir, name), 'ok\n')
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'transcribe-'))
  t.after(() => { stopVoice(); rmSync(dir, { recursive: true, force: true }) })
  return dir
}

// Builds a 16 kHz mono 16-bit WAV with an extra FLLR chunk before data, matching macOS afconvert output.
function wavWithFiller(samples, sampleRate = 16000) {
  const base = encodeWav(samples, sampleRate)
  const fmt = base.subarray(12, 36)
  const data = base.subarray(36)
  const fillerBody = Buffer.alloc(64, 0)
  const filler = Buffer.concat([Buffer.from('FLLR', 'latin1'), Buffer.alloc(4), fillerBody])
  filler.writeUInt32LE(fillerBody.length, 4)
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), fmt, filler, data])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

function pretendSherpa(dir) {
  const file = join(dir, 'fake-sherpa.cjs')
  writeFileSync(file, `
    module.exports = {
      OfflineRecognizer: class {
        constructor(cfg) { this.cfg = cfg }
        createStream() { return { samples: null, rate: 0, acceptWaveform({ sampleRate, samples }) { this.rate = sampleRate; this.samples = samples } } }
        decode(s) { s.decoded = true }
        getResult(s) { return { text: 'heard ' + s.samples.length + ' at ' + s.rate } }
      }
    }
  `)
  return { entry: file, addonDir: null }
}

test('WAV encode and decode round-trip 16 kHz mono 16-bit PCM, including FLLR chunks, and reject other shapes', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 0.25, -1])
  const wav = encodeWav(samples, 16000)
  const back = decodeWav16k(wav)
  assert.equal(back.length, samples.length)
  for (let i = 0; i < samples.length; i++) assert.ok(Math.abs(back[i] - samples[i]) < 0.001)

  const filled = decodeWav16k(wavWithFiller(samples))
  assert.equal(filled.length, samples.length)
  for (let i = 0; i < samples.length; i++) assert.ok(Math.abs(filled[i] - samples[i]) < 0.001)

  // 44.1 kHz WAV is rejected so callers resample it with ffmpeg or afconvert.
  assert.equal(decodeWav16k(encodeWav(samples, 44100)), null)
  // Stereo WAV is rejected.
  const stereo = Buffer.from(wav)
  stereo.writeUInt16LE(2, 22)
  assert.equal(decodeWav16k(stereo), null)
  // Non-WAV bytes are rejected.
  assert.equal(decodeWav16k(Buffer.from('not a wave file at all, just plain bytes for testing')), null)
})

test('16 kHz mono 16-bit WAV is heard directly in JS without ffmpeg or afconvert', async t => {
  const dir = scratch(t)
  const models = join(dir, 'models')
  seedParakeet(models)
  const wavFile = join(dir, 'clip.wav')
  const tone = new Float32Array(16000)
  for (let i = 0; i < tone.length; i++) tone[i] = Math.sin(i / 20) * 0.4
  writeFileSync(wavFile, wavWithFiller(tone))

  const heard = await hearFile(wavFile, { models, sherpa: pretendSherpa(dir), ffmpegPath: '', afconvertPath: '' })
  assert.deepEqual(heard, { text: 'heard 16000 at 16000', seconds: 1 })
})

test('on a Mac without ffmpeg, afconvert decodes recordings and available() is true', async t => {
  const dir = scratch(t)
  const models = join(dir, 'models')
  // Incomplete Parakeet folder (missing onnx files) is not available
  mkdirSync(hearingDir(models), { recursive: true })
  writeFileSync(join(hearingDir(models), 'tokens.txt'), 'ok\n')
  const sherpa = pretendSherpa(dir)

  // Pretend afconvert script: logs its args and writes a 16 kHz mono WAV with a FLLR chunk to the last arg.
  const seen = join(dir, 'afconvert.args')
  const sampleWav = join(dir, 'sample.wav')
  writeFileSync(sampleWav, wavWithFiller(new Float32Array(16000).fill(0.25)))
  const fakeAf = join(dir, 'afconvert')
  writeFileSync(fakeAf, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(args));
fs.copyFileSync(${JSON.stringify(sampleWav)}, args[args.length - 1]);
`)
  chmodSync(fakeAf, 0o700)

  assert.equal(available({ models, sherpa, ffmpegPath: '', afconvertPath: fakeAf, platform: 'darwin' }), false)
  seedParakeet(models)
  assert.equal(available({ models, sherpa, ffmpegPath: '', afconvertPath: fakeAf, platform: 'darwin' }), true)
  assert.equal(available({ models, sherpa, ffmpegPath: '', afconvertPath: '', platform: 'linux' }), false)

  const recording = join(dir, 'browser-recording')
  writeFileSync(recording, Buffer.from('pretend-m4a-bytes'))
  const heard = await hearFile(recording, { models, sherpa, ffmpegPath: '', afconvertPath: fakeAf, platform: 'darwin' })
  assert.deepEqual(heard, { text: 'heard 16000 at 16000', seconds: 1 })
  const args = JSON.parse(readFileSync(seen, 'utf8'))
  assert.deepEqual(args.slice(0, 7), ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', recording])
})

test('where ffmpeg exists, ffmpeg stays the decoder over afconvert', async t => {
  const dir = scratch(t)
  const used = join(dir, 'which')
  const fakeFf = join(dir, 'ffmpeg')
  writeFileSync(fakeFf, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(used)}, 'ffmpeg');
const pcm = new Float32Array(8000).fill(0.1);
process.stdout.write(Buffer.from(pcm.buffer));
`)
  chmodSync(fakeFf, 0o700)
  const fakeAf = join(dir, 'afconvert')
  writeFileSync(fakeAf, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(used)}, 'afconvert');
`)
  chmodSync(fakeAf, 0o700)

  const recording = join(dir, 'clip.webm')
  writeFileSync(recording, Buffer.from('pretend-webm'))
  const samples = await decode(recording, { ffmpegPath: fakeFf, afconvertPath: fakeAf, platform: 'darwin' })
  assert.equal(samples.length, 8000)
  assert.equal(readFileSync(used, 'utf8'), 'ffmpeg')
})

test('resolveSherpa finds downloaded runtime in models/runtime and lockfile lists Mac packages', t => {
  const dir = scratch(t)
  const models = join(dir, 'models')
  assert.equal(resolveSherpa({ models, platform: 'darwin', arch: 'arm64', bundled: false }), null)
  const base = join(models, 'runtime/node_modules')
  mkdirSync(join(base, 'sherpa-onnx-node'), { recursive: true })
  mkdirSync(join(base, 'sherpa-onnx-darwin-arm64'), { recursive: true })
  writeFileSync(join(base, 'sherpa-onnx-node/sherpa-onnx.js'), '')
  writeFileSync(join(base, 'sherpa-onnx-darwin-arm64/sherpa-onnx.node'), '')

  const found = resolveSherpa({ models, platform: 'darwin', arch: 'arm64', bundled: false })
  assert.equal(found?.source, 'downloaded')
  assert.equal(found?.addonDir, join(base, 'sherpa-onnx-darwin-arm64'))
  assert.match(childEnv(found.addonDir, {}, 'darwin').DYLD_LIBRARY_PATH, /sherpa-onnx-darwin-arm64/)

  const entries = sherpaLockEntries({ platform: 'darwin', arch: 'arm64' })
  assert.deepEqual(entries.map(e => e.name), ['sherpa-onnx-node', 'sherpa-onnx-darwin-arm64'])
  for (const e of entries) {
    assert.ok(e.resolved.startsWith('https://'))
    assert.match(e.integrity, /^sha512-/)
  }
})

test('hears when installed under a path with spaces like macOS Application Support', async t => {
  const dir = scratch(t)
  const models = join(dir, 'models')
  seedParakeet(models)
  const spaced = join(dir, 'Library', 'Application Support', 'blank', 'program', 'blank', 'server', 'voice')
  mkdirSync(spaced, { recursive: true })
  for (const file of ['transcribe.mjs', 'worker.mjs', 'runtime.mjs', 'names.mjs']) {
    cpSync(new URL('./' + file, import.meta.url), join(spaced, file))
  }
  const mod = await import(pathToFileURL(join(spaced, 'transcribe.mjs')).href)
  t.after(() => mod.stopVoice())

  const wavFile = join(dir, 'hello.wav')
  writeFileSync(wavFile, encodeWav(new Float32Array(16000).fill(0.2), 16000))
  const heard = await mod.hearFile(wavFile, { models, sherpa: pretendSherpa(dir), ffmpegPath: '', afconvertPath: '' })
  assert.deepEqual(heard, { text: 'heard 16000 at 16000', seconds: 1 })
})

test('on a Mac without ffmpeg, afconvert rejects WebM and Ogg with decode_unsupported before spawning', async t => {
  const dir = scratch(t)
  const marker = join(dir, 'spawned')
  const fakeAf = join(dir, 'afconvert')
  writeFileSync(fakeAf, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes')\n`)
  chmodSync(fakeAf, 0o700)

  const webm = join(dir, 'electron-rec')
  writeFileSync(webm, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]))
  assert.equal(sniffAudio(webm), 'webm')
  await assert.rejects(
    decode(webm, { ffmpegPath: '', afconvertPath: fakeAf, platform: 'darwin' }),
    err => err.code === 'decode_unsupported',
  )

  const ogg = join(dir, 'ogg-rec')
  writeFileSync(ogg, Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00'))
  assert.equal(sniffAudio(ogg), 'ogg')
  await assert.rejects(
    decode(ogg, { ffmpegPath: '', afconvertPath: fakeAf, platform: 'darwin' }),
    err => err.code === 'decode_unsupported',
  )

  assert.throws(() => readFileSync(marker), { code: 'ENOENT' }, 'afconvert should not be spawned for unsupported WebM/Ogg')
})
