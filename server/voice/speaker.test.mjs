// Unified speaker(home) interface and paired-only HTTP routes:
// choosing ElevenLabs, the free local voice, or none; keeping the choice across restarts;
// never falling back from free to paid on failure; download triggered only by a paired call.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEY = 'sk_' + 'e5'.repeat(24)
const asked = []
const elevenServer = createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  asked.push({ url: req.url, body: Buffer.concat(parts).toString('latin1') })
  if (req.url.startsWith('/v2/voices')) return res.writeHead(200).end(JSON.stringify({ voices: [{ voice_id: 'voiceaaaa1', category: 'premade' }] }))
  if (req.url.startsWith('/v1/speech-to-text')) return res.writeHead(200).end(JSON.stringify({ text: 'cloud heard', audio_duration_secs: 2 }))
  res.writeHead(200).end('mp3-from-eleven')
}).listen(0, '127.0.0.1')
await once(elevenServer, 'listening')
process.env.BLANK_ELEVENLABS = 'http://127.0.0.1:' + elevenServer.address().port

const { speaker } = await import('./index.mjs')
const { modelDir, SUPERTONIC_FILES } = await import('./local.mjs')
const { encodeWav } = await import('./runtime.mjs')
const { hearingDir, PARAKEET_FILES, stopVoice } = await import('./transcribe.mjs')
const { files } = await import('../files.mjs')
const { looks } = await import('../look.mjs')
const { views } = await import('../view.mjs')
const { empty } = await import('../../core/state.mjs')

after(() => { stopVoice(); elevenServer.close() })

function pretendSherpa(root) {
  const file = join(root, 'fake-sherpa.cjs')
  writeFileSync(file, `
    class GenerationConfig { constructor(o) { Object.assign(this, o); } }
    class OfflineTts {
      constructor() { this.sampleRate = 16000; }
      generate({ text }) {
        if (text.includes('BROKEN')) throw new Error('synth error');
        const s = new Float32Array(1600);
        for (let i = 400; i < 1200; i++) s[i] = 0.4;
        return { samples: s, sampleRate: 16000 };
      }
    }
    class OfflineRecognizer {
      constructor() {}
      createStream() { return { samples: null, acceptWaveform({ samples }) { this.samples = samples; } }; }
      decode() {}
      getResult(s) { return { text: 'local parakeet heard ' + s.samples.length }; }
    }
    module.exports = { OfflineTts, GenerationConfig, OfflineRecognizer };
  `)
  return { entry: file, addonDir: null }
}

function makeHearingTarball(work) {
  const src = join(work, 'hear-src'), inner = join(src, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8')
  mkdirSync(inner, { recursive: true })
  for (const f of PARAKEET_FILES) writeFileSync(join(inner, f), 'parakeet-' + f)
  const tarPath = join(work, 'parakeet.tar.bz2')
  execFileSync('/usr/bin/tar', ['-cjf', tarPath, '-C', src, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8'])
  const bytes = readFileSync(tarPath)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function seedModel(models) {
  const dir = modelDir(models)
  mkdirSync(dir, { recursive: true })
  for (const f of SUPERTONIC_FILES) writeFileSync(join(dir, f), 'ok')
}

function makeModelTarball(work) {
  const src = join(work, 'tar-src'), inner = join(src, 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11')
  mkdirSync(inner, { recursive: true })
  for (const f of SUPERTONIC_FILES) writeFileSync(join(inner, f), 'weights-' + f)
  const tarPath = join(work, 'model.tar.bz2')
  execFileSync('/usr/bin/tar', ['-cjf', tarPath, '-C', src, 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11'])
  const bytes = readFileSync(tarPath)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

test('choice persists in one small file, switches cleanly, and keeps existing ElevenLabs installs working', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), models = join(root, 'models')
  mkdirSync(home, { recursive: true })
  seedModel(models)
  const sherpa = pretendSherpa(root)
  asked.length = 0

  // Start with none
  const v1 = speaker(home, { local: { models, sherpa }, download: { models } })
  t.after(() => v1.close())
  assert.equal(v1.kind(), 'none')
  assert.equal(v1.connected(), false)
  await assert.rejects(v1.say('Hello.'), err => err.code === 'none')

  // Connect ElevenLabs -> choice becomes elevenlabs and speaks mp3
  await v1.connect(KEY, 'Hello.')
  assert.equal(v1.kind(), 'elevenlabs')
  assert.equal(v1.connected(), true)
  const mp3 = await v1.say('Cloud words.')
  assert.ok(mp3.endsWith('.mp3'))
  assert.equal(readFileSync(mp3, 'utf8'), 'mp3-from-eleven')

  // Switch to free local voice -> persists in voice.json and speaks wav
  await v1.use('local')
  assert.equal(JSON.parse(readFileSync(join(home, 'voice.json'), 'utf8')).kind, 'local')
  assert.equal(v1.kind(), 'local')
  assert.equal(v1.connected(), true)
  asked.length = 0
  const wav = await v1.say('Local words.')
  assert.ok(wav.endsWith('.wav'))
  assert.equal(readFileSync(wav).toString('latin1', 0, 4), 'RIFF')
  assert.equal(asked.length, 0, 'ElevenLabs was not called')

  // Choice survives restart
  const v2 = speaker(home, { local: { models, sherpa }, download: { models } })
  t.after(() => v2.close())
  assert.equal(v2.kind(), 'local')
  assert.equal(v2.connected(), true)

  // Turn voice off without losing ElevenLabs credentials, then switch back later
  await v2.use('none')
  assert.equal(v2.connected(), false)
  await assert.rejects(v2.say('Quiet.'), err => err.code === 'none')
  await v2.use('elevenlabs')
  assert.equal(v2.kind(), 'elevenlabs')
  assert.equal(v2.connected(), true)

  // Existing ElevenLabs home without voice.json defaults to elevenlabs
  rmSync(join(home, 'voice.json'))
  const legacy = speaker(home, { local: { models, sherpa }, download: { models } })
  t.after(() => legacy.close())
  assert.equal(legacy.kind(), 'elevenlabs')
  assert.equal(legacy.connected(), true)
})

test('when the free voice is chosen and fails, it fails loudly and never falls back to ElevenLabs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-nofallback-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), models = join(root, 'models')
  mkdirSync(home, { recursive: true })
  seedModel(models)
  const sherpa = pretendSherpa(root)

  const voice = speaker(home, { local: { models, sherpa }, download: { models } })
  t.after(() => voice.close())
  // Save a real ElevenLabs key first, then choose the free local voice
  await voice.connect(KEY, 'Hello.')
  await voice.use('local')
  asked.length = 0

  // 1. Synthesis error in local worker -> rejects with 'down', NEVER calls ElevenLabs
  await assert.rejects(voice.say('BROKEN utterance.'), err => err.code === 'down')
  assert.equal(asked.length, 0)

  // 2. Model disappears while local is chosen -> rejects with 'missing', NEVER calls ElevenLabs
  rmSync(modelDir(models), { recursive: true, force: true })
  await assert.rejects(voice.say('After model deleted.'), err => err.code === 'missing')
  assert.equal(asked.length, 0)

  // 3. Hearing when Parakeet is unavailable -> rejects with 'unavailable', NEVER calls ElevenLabs
  const rec = join(root, 'rec')
  writeFileSync(rec, 'bytes')
  await assert.rejects(voice.hear(rec), err => err.code === 'unavailable')
  assert.equal(asked.length, 0)
})

test('paired-only voice routes trigger download only on POST, report progress and licence, switch voice, and serve WAV from /spoken/', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-routes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), models = join(root, 'models'), dir = join(home, 'threads/one')
  mkdirSync(join(dir, 'uploads'), { recursive: true })
  mkdirSync(join(dir, 'shown'), { recursive: true })
  mkdirSync(join(home, 'pairing'), { recursive: true })
  const sherpa = pretendSherpa(root)
  const tarball = makeModelTarball(root)
  let downloadHits = 0
  const dlServer = createServer((_req, res) => {
    downloadHits++
    res.writeHead(200, { 'Content-Length': String(tarball.bytes.length) }).end(tarball.bytes)
  }).listen(0, '127.0.0.1')
  await once(dlServer, 'listening')
  t.after(() => dlServer.close())
  const dlOrigin = 'http://127.0.0.1:' + dlServer.address().port
  const fetchImpl = (url, init) => fetch(String(url).replace('https://pretend.test', dlOrigin), init)

  const voice = speaker(home, {
    local: { models, sherpa },
    download: {
      models,
      needRuntime: false,
      release: { url: 'https://pretend.test/model.tar.bz2', sha256: tarball.sha256, size: tarball.bytes.length },
      fetchImpl,
    },
  })
  t.after(() => voice.close())
  const store = { events: [], catalog: { words: new Map([['1:0', { say: 'Hello from local voice.' }]]), targets: new Map() }, state: empty }
  const look = looks(home, () => {})
  t.after(() => look.close())
  const media = files(home, dir, store, () => {}, undefined, { ready: false, handle: () => false }, null, voice, look)
  const http = createServer((req, res) => media.handle(req, res, () => ({}))).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => new Promise(done => http.close(done)))
  const base = 'http://127.0.0.1:' + http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }

  // Unpaired requests are refused with 401
  for (const [method, path] of [
    ['GET', '/voice/state'],
    ['GET', '/voice/local/download'],
    ['POST', '/voice/local/download'],
    ['DELETE', '/voice/local/download'],
    ['GET', '/voice/local/license'],
    ['POST', '/voice/choice'],
  ]) {
    assert.equal((await fetch(base + path, { method })).status, 401, `${method} ${path}`)
  }
  assert.equal(downloadHits, 0, 'nothing downloaded before paired POST')

  // Paired GET /voice/state and /voice/local/download do NOT start download, and expose OpenRAIL-M line + link
  const st0 = await (await fetch(base + '/voice/state', { headers: auth })).json()
  assert.equal(st0.kind, 'none')
  assert.equal(st0.local.modelReady, false)
  assert.match(st0.licence.line, /OpenRAIL-M/)
  assert.ok(st0.licence.url.startsWith('https://'))
  assert.equal(st0.licence.textUrl, '/voice/local/license')
  assert.equal(downloadHits, 0)

  // Paired GET /voice/local/license returns full OpenRAIL-M text
  const licRes = await fetch(base + '/voice/local/license', { headers: auth })
  assert.equal(licRes.status, 200)
  assert.match(await licRes.text(), /Attachment A/)

  // Choosing local before download fails with 422
  const early = await fetch(base + '/voice/choice', {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'local' }),
  })
  assert.equal(early.status, 422)

  // Paired POST /voice/local/download starts the download (even while setup.ready is false!)
  const started = await fetch(base + '/voice/local/download', { method: 'POST', headers: auth })
  assert.equal(started.status, 202)
  for (let i = 0; i < 100; i++) {
    const cur = await (await fetch(base + '/voice/local/download', { headers: auth })).json()
    if (cur.modelReady) break
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(downloadHits, 1)
  assert.ok(existsSync(join(modelDir(models), 'OPENRAIL-M.txt')))

  // Now choose local voice and fetch /spoken/1:0 -> serves audio/wav!
  const picked = await fetch(base + '/voice/choice', {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'local' }),
  })
  assert.equal(picked.status, 200)
  assert.equal((await picked.json()).kind, 'local')

  const sound = await fetch(base + '/spoken/1:0', { headers: auth })
  assert.equal(sound.status, 200)
  assert.equal(sound.headers.get('content-type'), 'audio/wav')
  const wav = Buffer.from(await sound.arrayBuffer())
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF')
  assert.equal(wav.toString('latin1', 8, 12), 'WAVE')

  // /voice/voice.js is still served normally
  const vjs = await fetch(base + '/voice/voice.js', { headers: auth })
  assert.equal(vjs.status, 200)
  assert.equal(vjs.headers.get('content-type'), 'text/javascript')

  // Even if an ElevenLabs key is saved and user switches back to local, POST /transcribe with no Parakeet returns 503 and never calls ElevenLabs
  const prevModels = process.env.BLANK_MODELS
  process.env.BLANK_MODELS = join(root, 'no-parakeet')
  try {
    await voice.connect(KEY, 'Hello.')
    await voice.use('local')
    asked.length = 0
    const tr = await fetch(base + '/transcribe', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'audio/webm' },
      body: Buffer.from('recording-bytes'),
    })
    assert.equal(tr.status, 503)
    assert.equal(asked.length, 0, '/transcribe never falls back to ElevenLabs when free voice is chosen')
  } finally {
    if (prevModels === undefined) delete process.env.BLANK_MODELS
    else process.env.BLANK_MODELS = prevModels
  }
})

test('DELETE /voice/local/download cancels an in-flight download cleanly over HTTP', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-cancel-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), models = join(root, 'models'), dir = join(home, 'threads/one')
  mkdirSync(join(dir, 'uploads'), { recursive: true })
  mkdirSync(join(dir, 'shown'), { recursive: true })
  mkdirSync(join(home, 'pairing'), { recursive: true })
  const tarball = makeModelTarball(root)
  let release
  const dlServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': String(tarball.bytes.length) })
    res.write(tarball.bytes.subarray(0, 32))
    release = () => res.end(tarball.bytes.subarray(32))
  }).listen(0, '127.0.0.1')
  await once(dlServer, 'listening')
  t.after(() => { release?.(); dlServer.close() })
  const dlOrigin = 'http://127.0.0.1:' + dlServer.address().port
  const fetchImpl = (url, init) => fetch(String(url).replace('https://pretend.test', dlOrigin), init)

  const voice = speaker(home, {
    local: { models, sherpa: pretendSherpa(root) },
    download: {
      models,
      needRuntime: false,
      release: { url: 'https://pretend.test/model.tar.bz2', sha256: tarball.sha256, size: tarball.bytes.length },
      fetchImpl,
    },
  })
  t.after(() => voice.close())
  const store = { events: [], catalog: { words: new Map(), targets: new Map() }, state: empty }
  const look = looks(home, () => {})
  t.after(() => look.close())
  const media = files(home, dir, store, () => {}, undefined, { ready: true, handle: () => false }, null, voice, look)
  const http = createServer((req, res) => media.handle(req, res, () => ({}))).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => new Promise(done => http.close(done)))
  const base = 'http://127.0.0.1:' + http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }

  assert.equal((await fetch(base + '/voice/local/download', { method: 'POST', headers: auth })).status, 202)
  for (let i = 0; i < 100 && voice.download.status().received < 32; i++) await new Promise(r => setTimeout(r, 10))
  const del = await fetch(base + '/voice/local/download', { method: 'DELETE', headers: auth })
  assert.equal(del.status, 200)
  const body = await del.json()
  assert.equal(body.cancelled, true)
  for (let i = 0; i < 100 && voice.download.running(); i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(voice.download.status().state, 'cancelled')
})

test('hearing routes download Parakeet apart from speaking, report 482 MB before start, cancel cleanly, and use local hearing under none, elevenlabs, and local', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-hearing-'))
  t.after(() => { stopVoice(); rmSync(root, { recursive: true, force: true }) })
  const home = join(root, 'home'), models = join(root, 'models'), dir = join(home, 'threads/one')
  mkdirSync(join(dir, 'uploads'), { recursive: true })
  mkdirSync(join(dir, 'shown'), { recursive: true })
  mkdirSync(join(home, 'pairing'), { recursive: true })
  const sherpa = pretendSherpa(root)
  const tarball = makeHearingTarball(root)
  let hits = 0, releaseFirst
  const dlServer = createServer((_req, res) => {
    hits++
    res.writeHead(200, { 'Content-Length': String(tarball.bytes.length) })
    if (hits === 1) {
      res.write(tarball.bytes.subarray(0, 32))
      releaseFirst = () => res.end(tarball.bytes.subarray(32))
    } else {
      res.end(tarball.bytes)
    }
  }).listen(0, '127.0.0.1')
  await once(dlServer, 'listening')
  t.after(() => { releaseFirst?.(); dlServer.close() })
  const dlOrigin = 'http://127.0.0.1:' + dlServer.address().port
  const fetchImpl = (url, init) => fetch(String(url).replace('https://pretend.test', dlOrigin), init)

  const voice = speaker(home, {
    local: { models, sherpa },
    download: { models, needRuntime: false },
    hearing: {
      models,
      needRuntime: false,
      release: { url: 'https://pretend.test/parakeet.tar.bz2', sha256: tarball.sha256, size: 482423982 },
      fetchImpl,
    },
  })
  t.after(() => voice.close())
  const store = { events: [], catalog: { words: new Map(), targets: new Map() }, state: empty }
  const look = looks(home, () => {})
  t.after(() => look.close())
  const media = files(home, dir, store, () => {}, undefined, { ready: true, handle: () => false }, null, voice, look)
  const view = views(store, media, () => null, {}, false)
  const http = createServer((req, res) => media.handle(req, res, () => view())).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => new Promise(done => http.close(done)))
  const base = 'http://127.0.0.1:' + http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }

  // Unpaired requests refused with 401
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal((await fetch(base + '/voice/local/hearing', { method })).status, 401, `${method} /voice/local/hearing`)
  }
  assert.equal(hits, 0)

  // Before download starts: 482 MB and NVIDIA CC-BY-4.0 licence appear in both /voice/state and /voice/local/hearing
  const st0 = await (await fetch(base + '/voice/state', { headers: auth })).json()
  assert.equal(st0.kind, 'none')
  assert.equal(st0.hears, false)
  assert.equal(st0.hearing.state, 'idle')
  assert.equal(st0.hearing.size, 482423982)
  assert.equal(st0.hearing.total, 482423982)
  assert.equal(st0.hearing.ready, false)
  assert.equal(st0.hearing.modelReady, false)
  assert.equal(st0.hearing.licence.name, 'CC-BY-4.0')
  assert.match(st0.hearing.licence.attribution, /NVIDIA/)
  assert.equal(view().voice, false)

  const h0 = await (await fetch(base + '/voice/local/hearing', { headers: auth })).json()
  assert.equal(h0.size, 482423982)
  assert.equal(h0.total, 482423982)
  assert.equal(hits, 0, 'GET never starts download')

  // POST starts, DELETE cancels cleanly
  assert.equal((await fetch(base + '/voice/local/hearing', { method: 'POST', headers: auth })).status, 202)
  for (let i = 0; i < 100 && voice.hearing.status().received < 32; i++) await new Promise(r => setTimeout(r, 10))
  const del = await (await fetch(base + '/voice/local/hearing', { method: 'DELETE', headers: auth })).json()
  assert.equal(del.cancelled, true)
  for (let i = 0; i < 100 && voice.hearing.running(); i++) await new Promise(r => setTimeout(r, 10))
  releaseFirst?.()
  assert.equal(voice.hearing.status().state, 'cancelled')

  // Retry succeeds; speaking stays uninstalled (chosen apart)
  assert.equal((await fetch(base + '/voice/local/hearing', { method: 'POST', headers: auth })).status, 202)
  for (let i = 0; i < 100; i++) {
    const cur = await (await fetch(base + '/voice/local/hearing', { headers: auth })).json()
    if (cur.ready) break
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(hits, 2)
  assert.ok(existsSync(join(hearingDir(models), 'tokens.txt')))
  // Second POST when already ready returns 200 without re-downloading
  assert.equal((await fetch(base + '/voice/local/hearing', { method: 'POST', headers: auth })).status, 200)
  assert.equal(hits, 2)

  const st1 = await (await fetch(base + '/voice/state', { headers: auth })).json()
  assert.equal(st1.kind, 'none')
  assert.equal(st1.connected, false, 'speaking is still off')
  assert.equal(st1.local.modelReady, false, 'speaking model was not downloaded')
  assert.equal(st1.hearing.ready, true)
  assert.equal(st1.hearing.modelReady, true)
  assert.equal(st1.hears, true)
  assert.equal(view().voice, true, 'microphone lights up even when kind is none')
  assert.equal(view().speaks, false)

  const wav = encodeWav(new Float32Array(16000).fill(0.1), 16000)

  // 1. kind === 'none': /transcribe uses downloaded local hearing
  asked.length = 0
  const trNone = await fetch(base + '/transcribe', { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: wav })
  assert.equal(trNone.status, 200)
  assert.deepEqual(await trNone.json(), { text: 'local parakeet heard 16000', seconds: 1 })
  assert.equal(asked.length, 0)
  await assert.rejects(voice.say('Still quiet.'), err => err.code === 'none')

  // 2. kind === 'elevenlabs': speaking uses ElevenLabs, hearing STILL uses local Parakeet (never calls ElevenLabs STT)
  await voice.connect(KEY, 'Hello.')
  assert.equal(voice.kind(), 'elevenlabs')
  asked.length = 0
  const trEleven = await fetch(base + '/transcribe', { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: wav })
  assert.equal(trEleven.status, 200)
  assert.deepEqual(await trEleven.json(), { text: 'local parakeet heard 16000', seconds: 1 })
  assert.equal(asked.length, 0, 'ElevenLabs STT was not called once local hearing is downloaded')
  const mp3 = await voice.say('Paid voice still works.')
  assert.ok(mp3.endsWith('.mp3'))

  // 3. Switch back to kind === 'none' (with ElevenLabs key still saved): local hearing still works
  await voice.use('none')
  asked.length = 0
  const trNoneAgain = await fetch(base + '/transcribe', { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: wav })
  assert.equal(trNoneAgain.status, 200)
  assert.deepEqual(await trNoneAgain.json(), { text: 'local parakeet heard 16000', seconds: 1 })
  assert.equal(asked.length, 0)

  // 4. Upload + /transcribe with 16 kHz WAV succeeds even with no ffmpeg/afconvert, while unsupported WebM on Mac without ffmpeg returns 502 decode_unsupported (not 400 missing file)
  const macVoice = speaker(home, {
    local: { models, sherpa, ffmpegPath: '', afconvertPath: '/bin/sh', platform: 'darwin' },
    download: { models, needRuntime: false },
    hearing: { models, needRuntime: false },
  })
  t.after(() => macVoice.close())
  const macMedia = files(home, dir, store, () => {}, undefined, { ready: true, handle: () => false }, null, macVoice, look)
  const macHttp = createServer((req, res) => macMedia.handle(req, res, () => ({}))).listen(0, '127.0.0.1')
  await once(macHttp, 'listening')
  t.after(() => new Promise(done => macHttp.close(done)))
  const macBase = 'http://127.0.0.1:' + macHttp.address().port

  const upWav = await (await fetch(macBase + '/upload', { method: 'POST', headers: { ...auth, 'x-filename': 'rec.wav' }, body: wav })).json()
  const okTr = await fetch(macBase + '/transcribe', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ id: upWav.id }) })
  assert.equal(okTr.status, 200)
  assert.deepEqual(await okTr.json(), { text: 'local parakeet heard 16000', seconds: 1 })

  const upWebm = await (await fetch(macBase + '/upload', { method: 'POST', headers: { ...auth, 'x-filename': 'rec.webm' }, body: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]) })).json()
  const badTr = await fetch(macBase + '/transcribe', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ id: upWebm.id }) })
  assert.equal(badTr.status, 502)
  assert.deepEqual(await badTr.json(), { error: 'decode_unsupported' })
})

test('free speaking download becomes the voice when ready even if the page left, unless another choice was made', async t => {
  const root = mkdtempSync(join(tmpdir(), 'speaker-pending-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), models = join(root, 'models'), dir = join(home, 'threads/one')
  mkdirSync(join(dir, 'uploads'), { recursive: true })
  mkdirSync(join(dir, 'shown'), { recursive: true })
  mkdirSync(join(home, 'pairing'), { recursive: true })
  const sherpa = pretendSherpa(root)
  const tarball = makeModelTarball(root)
  let release
  const dlServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': String(tarball.bytes.length) })
    res.write(tarball.bytes.subarray(0, 32))
    release = () => res.end(tarball.bytes.subarray(32))
  }).listen(0, '127.0.0.1')
  await once(dlServer, 'listening')
  t.after(() => { release?.(); dlServer.close() })
  const dlOrigin = 'http://127.0.0.1:' + dlServer.address().port
  const fetchImpl = (url, init) => fetch(String(url).replace('https://pretend.test', dlOrigin), init)

  let changes = 0
  const voice = speaker(home, {
    onChange: () => { changes++ },
    local: { models, sherpa },
    download: {
      models,
      needRuntime: false,
      release: { url: 'https://pretend.test/model.tar.bz2', sha256: tarball.sha256, size: tarball.bytes.length },
      fetchImpl,
    },
  })
  t.after(() => voice.close())
  const store = { events: [], catalog: { words: new Map(), targets: new Map() }, state: empty }
  const look = looks(home, () => {})
  t.after(() => look.close())
  const media = files(home, dir, store, () => {}, undefined, { ready: false, handle: () => false }, null, voice, look)
  const http = createServer((req, res) => media.handle(req, res, () => ({}))).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => new Promise(done => http.close(done)))
  const base = 'http://127.0.0.1:' + http.address().port
  const auth = { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() }

  // 1. Start speaking download and do NOT call /voice/choice (page closed / moved on)
  assert.equal((await fetch(base + '/voice/local/download', { method: 'POST', headers: auth })).status, 202)
  for (let i = 0; i < 100 && voice.download.status().received < 32; i++) await new Promise(r => setTimeout(r, 10))
  const mid = await (await fetch(base + '/voice/state', { headers: auth })).json()
  assert.equal(mid.kind, 'none')
  assert.equal(mid.local.pending, true)
  assert.equal(voice.pending(), true)

  // Release download -> server activates local voice on its own and persists voice.json
  release()
  for (let i = 0; i < 100 && voice.kind() !== 'local'; i++) await new Promise(r => setTimeout(r, 20))
  assert.equal(voice.kind(), 'local')
  assert.equal(voice.connected(), true)
  assert.equal(voice.pending(), false)
  assert.equal(JSON.parse(readFileSync(join(home, 'voice.json'), 'utf8')).kind, 'local')
  assert.ok(changes > 0, 'onChange fired when local voice became active')
  const done = await (await fetch(base + '/voice/state', { headers: auth })).json()
  assert.equal(done.local.pending, false)

  // 2. If the person chooses ElevenLabs while a speaking download is running, completion must NOT overwrite it
  rmSync(modelDir(models), { recursive: true, force: true })
  release = null
  assert.equal((await fetch(base + '/voice/local/download', { method: 'POST', headers: auth })).status, 202)
  for (let i = 0; i < 100 && !release; i++) await new Promise(r => setTimeout(r, 10))
  await voice.connect(KEY, 'Hello.')
  assert.equal(voice.kind(), 'elevenlabs')
  assert.equal(voice.state().local.pending, false)
  release()
  for (let i = 0; i < 100 && !voice.download.status().ready; i++) await new Promise(r => setTimeout(r, 20))
  assert.equal(voice.kind(), 'elevenlabs', 'ElevenLabs choice was kept')
})
