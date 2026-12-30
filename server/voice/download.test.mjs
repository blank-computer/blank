// Verified local voice downloads: HTTPS-only (including redirects), SHA-256 check before
// unpacking, /usr/bin/tar unpack into a fresh empty folder, atomic rename, OpenRAIL-M text
// kept beside the model, byte progress, cancel + clean retry, and Mac sherpa-onnx packages
// checked against package-lock.json integrity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HEARING_LICENCE, HEARING_RELEASE, hearingDownloader, installLocalHearing, installLocalVoice, LICENCE, localDownloader, RELEASE, fetchVerified } from './download.mjs'
import { modelDir, modelReady, SUPERTONIC_FILES } from './local.mjs'
import { resolveSherpa } from './runtime.mjs'
import { hearingDir, hearingReady, PARAKEET_FILES } from './transcribe.mjs'

function makeTar(dir, flag, outFile, rootName) {
  execFileSync('/usr/bin/tar', [flag, outFile, '-C', dir, rootName])
  return readFileSync(outFile)
}

function sha256Hex(buf) { return createHash('sha256').update(buf).digest('hex') }
function sha512Sri(buf) { return 'sha512-' + createHash('sha512').update(buf).digest('base64') }

async function pretendServer(t, routes) {
  const server = createServer((req, res) => {
    const handler = routes[req.url]
    if (!handler) return res.writeHead(404).end()
    handler(req, res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  // Maps https://pretend.test/... to the local test server while keeping https: validation live.
  const fetchImpl = (url, init) => fetch(String(url).replace('https://pretend.test', origin), init)
  return { origin, fetchImpl }
}

function buildModelTarball(work, name = 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11') {
  const src = join(work, 'model-src'), inner = join(src, name)
  mkdirSync(inner, { recursive: true })
  for (const file of SUPERTONIC_FILES) writeFileSync(join(inner, file), 'weights-' + file)
  writeFileSync(join(inner, 'LICENSE'), 'MIT upstream code notice\n')
  const tarPath = join(work, name + '.tar.bz2')
  const bytes = makeTar(src, '-cjf', tarPath, name)
  return { bytes, sha256: sha256Hex(bytes) }
}

function buildHearingTarball(work, files = PARAKEET_FILES, name = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8') {
  const src = join(work, 'hearing-src-' + files.length), inner = join(src, name)
  mkdirSync(inner, { recursive: true })
  for (const file of files) writeFileSync(join(inner, file), 'parakeet-' + file)
  const tarPath = join(work, name + '-' + files.length + '.tar.bz2')
  const bytes = makeTar(src, '-cjf', tarPath, name)
  return { bytes, sha256: sha256Hex(bytes) }
}

function buildNpmTgz(work, pkgName, files) {
  const src = join(work, 'npm-' + pkgName), pkg = join(src, 'package')
  mkdirSync(pkg, { recursive: true })
  for (const [k, v] of Object.entries(files)) writeFileSync(join(pkg, k), v)
  const tgzPath = join(work, pkgName + '.tgz')
  const bytes = makeTar(src, '-czf', tgzPath, 'package')
  return { bytes, integrity: sha512Sri(bytes) }
}

test('release metadata matches ../release.txt and enforces https-only (including redirects)', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-https-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')

  assert.ok(RELEASE.url.startsWith('https://'))
  assert.match(RELEASE.sha256, /^[a-f0-9]{64}$/)
  assert.ok(LICENCE.line.includes('OpenRAIL-M') && LICENCE.url.startsWith('https://'))

  // Direct http:// rejected before any fetch
  let fetched = 0
  await assert.rejects(
    installLocalVoice({
      models,
      needRuntime: false,
      release: { ...RELEASE, url: 'http://example.com/model.tar.bz2' },
      fetchImpl: () => { fetched++; throw Error('should not fetch') },
    }),
    err => err.code === 'https',
  )
  assert.equal(fetched, 0)

  // https:// -> http:// redirect rejected
  const { fetchImpl } = await pretendServer(t, {
    '/start': (_req, res) => res.writeHead(302, { Location: 'http://insecure.example/model.tar.bz2' }).end(),
  })
  await assert.rejects(
    installLocalVoice({
      models,
      needRuntime: false,
      release: { ...RELEASE, url: 'https://pretend.test/start' },
      fetchImpl,
    }),
    err => err.code === 'https',
  )
  assert.equal(modelReady(models), false)
})

test('bad SHA-256 fails before unpacking and leaves no model or staging files behind', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-sha-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')
  const { bytes } = buildModelTarball(work)
  const { fetchImpl } = await pretendServer(t, {
    '/model.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(bytes.length) }).end(bytes),
  })

  await assert.rejects(
    installLocalVoice({
      models,
      needRuntime: false,
      release: { url: 'https://pretend.test/model.tar.bz2', sha256: '0'.repeat(64), size: bytes.length },
      fetchImpl,
    }),
    err => err.code === 'checksum',
  )
  assert.equal(modelReady(models), false)
  assert.deepEqual(readdirSync(models), [])
})

test('downloads over https redirect, verifies SHA-256, unpacks with /usr/bin/tar, keeps OpenRAIL-M beside model, and reports byte progress', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-ok-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')
  const { bytes, sha256 } = buildModelTarball(work)
  const { fetchImpl } = await pretendServer(t, {
    '/release': (_req, res) => res.writeHead(302, { Location: 'https://pretend.test/cdn/model.tar.bz2' }).end(),
    '/cdn/model.tar.bz2': (_req, res) => {
      res.writeHead(200, { 'Content-Length': String(bytes.length) })
      const mid = Math.floor(bytes.length / 2)
      res.write(bytes.subarray(0, mid))
      setTimeout(() => res.end(bytes.subarray(mid)), 10)
    },
  })

  // Pre-seed a stale cut-off staging directory to verify cleanup.
  mkdirSync(join(models, 'supertonic-3.part-stale'), { recursive: true })
  writeFileSync(join(models, 'supertonic-3.part-stale', 'half'), 'partial')

  const seen = []
  await installLocalVoice({
    models,
    needRuntime: false,
    release: { url: 'https://pretend.test/release', sha256, size: 100 },
    fetchImpl,
    onProgress: p => seen.push({ ...p }),
  })

  assert.equal(modelReady(models), true)
  assert.equal(existsSync(join(models, 'supertonic-3.part-stale')), false)
  assert.deepEqual(readdirSync(models), ['supertonic-3'])
  const lic = readFileSync(join(modelDir(models), 'OPENRAIL-M.txt'), 'utf8')
  assert.match(lic, /BigScience Open RAIL-M License/)
  assert.match(lic, /Attachment A/)
  assert.ok(seen.some(p => p.state === 'downloading' && p.received > 0 && p.total === bytes.length))
  assert.ok(seen.some(p => p.state === 'unpacking'))
  assert.equal(seen.at(-1).state, 'ready')
  assert.equal(seen.at(-1).received, bytes.length)
})

test('cancelled download cleans up and restarts cleanly on the next call', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-cancel-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')
  const { bytes, sha256 } = buildModelTarball(work)
  let attempt = 0
  let releaseSecondChunk
  const { fetchImpl } = await pretendServer(t, {
    '/model.tar.bz2': (_req, res) => {
      attempt++
      res.writeHead(200, { 'Content-Length': String(bytes.length) })
      if (attempt === 1) {
        res.write(bytes.subarray(0, 64))
        releaseSecondChunk = () => res.end(bytes.subarray(64))
      } else {
        res.end(bytes)
      }
    },
  })

  const dl = localDownloader({
    models,
    needRuntime: false,
    release: { url: 'https://pretend.test/model.tar.bz2', sha256, size: bytes.length },
    fetchImpl,
  })
  assert.equal(dl.status().state, 'idle', 'never starts by itself')

  const first = dl.start()
  while (dl.status().received < 64) await new Promise(r => setTimeout(r, 10))
  assert.equal(dl.cancel(), true)
  await assert.rejects(first, err => err.code === 'cancelled')
  releaseSecondChunk?.()
  assert.equal(dl.status().state, 'cancelled')
  assert.equal(modelReady(models), false)
  assert.deepEqual(readdirSync(models), [], 'no leftover staging folders after cancel')

  // Starting again succeeds cleanly
  await dl.start()
  assert.equal(modelReady(models), true)
  assert.equal(dl.status().modelReady, true)
})

test('fetches Mac sherpa-onnx-node and sherpa-onnx-darwin-arm64 checked against package-lock.json integrity', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-mac-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')
  const model = buildModelTarball(work)
  const wrapper = buildNpmTgz(work, 'sherpa-onnx-node', {
    'package.json': '{"name":"sherpa-onnx-node","version":"1.13.8"}',
    'sherpa-onnx.js': 'module.exports = {}\n',
  })
  const addon = buildNpmTgz(work, 'sherpa-onnx-darwin-arm64', {
    'package.json': '{"name":"sherpa-onnx-darwin-arm64","version":"1.13.8"}',
    'sherpa-onnx.node': 'pretend-macho-binary',
    'libonnxruntime.dylib': 'pretend-dylib',
  })

  const lockPath = join(work, 'package-lock.json')
  const writeLock = addonIntegrity => writeFileSync(lockPath, JSON.stringify({
    packages: {
      'node_modules/sherpa-onnx-node': {
        version: '1.13.8',
        resolved: 'https://pretend.test/sherpa-onnx-node.tgz',
        integrity: wrapper.integrity,
      },
      'node_modules/sherpa-onnx-darwin-arm64': {
        version: '1.13.8',
        resolved: 'https://pretend.test/sherpa-onnx-darwin-arm64.tgz',
        integrity: addonIntegrity,
      },
    },
  }))

  const { fetchImpl } = await pretendServer(t, {
    '/model.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(model.bytes.length) }).end(model.bytes),
    '/sherpa-onnx-node.tgz': (_req, res) => res.writeHead(200, { 'Content-Length': String(wrapper.bytes.length) }).end(wrapper.bytes),
    '/sherpa-onnx-darwin-arm64.tgz': (_req, res) => res.writeHead(200, { 'Content-Length': String(addon.bytes.length) }).end(addon.bytes),
  })

  // Tampered lockfile integrity fails before unpacking runtime or model
  writeLock(sha512Sri(Buffer.from('wrong')))
  await assert.rejects(
    installLocalVoice({
      models,
      lockPath,
      platform: 'darwin',
      arch: 'arm64',
      bundled: false,
      release: { url: 'https://pretend.test/model.tar.bz2', sha256: model.sha256, size: model.bytes.length },
      fetchImpl,
    }),
    err => err.code === 'checksum',
  )
  assert.equal(resolveSherpa({ models, platform: 'darwin', arch: 'arm64', bundled: false }), null)
  assert.equal(modelReady(models), false)

  // Valid lockfile integrity installs both runtime packages and model
  writeLock(addon.integrity)
  const result = await installLocalVoice({
    models,
    lockPath,
    platform: 'darwin',
    arch: 'arm64',
    bundled: false,
    release: { url: 'https://pretend.test/model.tar.bz2', sha256: model.sha256, size: model.bytes.length },
    fetchImpl,
  })
  assert.equal(result.runtimeInstalled, true)
  assert.equal(result.modelInstalled, true)
  assert.equal(modelReady(models), true)
  const resolved = resolveSherpa({ models, platform: 'darwin', arch: 'arm64', bundled: false })
  assert.equal(resolved?.source, 'downloaded')
  assert.ok(existsSync(join(resolved.addonDir, 'libonnxruntime.dylib')))
})

test('hearing metadata matches ../release-hearing.txt, shows 482 MB and NVIDIA CC-BY-4.0 before download, and enforces https + checksum + required files', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-hear-meta-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')

  assert.equal(HEARING_RELEASE.size, 482423982)
  assert.equal(HEARING_RELEASE.sha256, '32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775')
  assert.equal(HEARING_RELEASE.url, 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2')
  assert.equal(HEARING_LICENCE.name, 'CC-BY-4.0')
  assert.match(HEARING_LICENCE.attribution, /NVIDIA/)
  assert.match(HEARING_LICENCE.line, /NVIDIA/)
  assert.match(HEARING_LICENCE.line, /CC-BY-4\.0/)
  assert.ok(HEARING_LICENCE.url.startsWith('https://'))

  // Before starting, status shows the 482 MB size and never starts a download
  const idle = hearingDownloader({ models, needRuntime: false })
  const st = idle.status()
  assert.equal(st.state, 'idle')
  assert.equal(st.size, 482423982)
  assert.equal(st.total, 482423982)
  assert.equal(st.received, 0)
  assert.equal(st.ready, false)
  assert.equal(st.modelReady, false)
  assert.equal(st.licence.name, 'CC-BY-4.0')
  assert.match(st.licence.attribution, /NVIDIA/)

  // Rejects http:// before fetching
  let hits = 0
  await assert.rejects(
    installLocalHearing({
      models,
      needRuntime: false,
      release: { ...HEARING_RELEASE, url: 'http://example.com/parakeet.tar.bz2' },
      fetchImpl: () => { hits++; throw Error('should not fetch') },
    }),
    err => err.code === 'https',
  )
  assert.equal(hits, 0)

  // Rejects bad SHA-256 before unpacking and leaves no model or staging files
  const good = buildHearingTarball(work)
  const partial = buildHearingTarball(work, ['tokens.txt', 'encoder.int8.onnx'])
  const { fetchImpl } = await pretendServer(t, {
    '/bad-redirect': (_req, res) => res.writeHead(302, { Location: 'http://insecure.example/parakeet.tar.bz2' }).end(),
    '/good.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(good.bytes.length) }).end(good.bytes),
    '/partial.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(partial.bytes.length) }).end(partial.bytes),
  })

  await assert.rejects(
    installLocalHearing({ models, needRuntime: false, release: { ...HEARING_RELEASE, url: 'https://pretend.test/bad-redirect' }, fetchImpl }),
    err => err.code === 'https',
  )
  await assert.rejects(
    installLocalHearing({ models, needRuntime: false, release: { url: 'https://pretend.test/good.tar.bz2', sha256: '0'.repeat(64), size: good.bytes.length }, fetchImpl }),
    err => err.code === 'checksum',
  )
  assert.equal(hearingReady(models), false)
  assert.deepEqual(readdirSync(models), [])

  // Archive missing decoder/joiner fails validation before rename
  await assert.rejects(
    installLocalHearing({ models, needRuntime: false, release: { url: 'https://pretend.test/partial.tar.bz2', sha256: partial.sha256, size: partial.bytes.length }, fetchImpl }),
    err => err.code === 'archive',
  )
  assert.equal(hearingReady(models), false)
  assert.deepEqual(readdirSync(models), [])
})

test('hearing downloads, cancels, retries cleanly, and fetches Mac runtime on demand without speaking model', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-hear-ok-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const models = join(work, 'models')
  const archive = buildHearingTarball(work)
  const wrapper = buildNpmTgz(work, 'sherpa-onnx-node', {
    'package.json': '{"name":"sherpa-onnx-node","version":"1.13.8"}',
    'sherpa-onnx.js': 'module.exports = {}\n',
  })
  const addon = buildNpmTgz(work, 'sherpa-onnx-darwin-arm64', {
    'package.json': '{"name":"sherpa-onnx-darwin-arm64","version":"1.13.8"}',
    'sherpa-onnx.node': 'pretend-macho-binary',
  })
  const lockPath = join(work, 'package-lock.json')
  writeFileSync(lockPath, JSON.stringify({
    packages: {
      'node_modules/sherpa-onnx-node': { version: '1.13.8', resolved: 'https://pretend.test/sherpa-onnx-node.tgz', integrity: wrapper.integrity },
      'node_modules/sherpa-onnx-darwin-arm64': { version: '1.13.8', resolved: 'https://pretend.test/sherpa-onnx-darwin-arm64.tgz', integrity: addon.integrity },
    },
  }))

  let attempt = 0, releaseRest
  const { fetchImpl } = await pretendServer(t, {
    '/release': (_req, res) => res.writeHead(302, { Location: 'https://pretend.test/cdn/parakeet.tar.bz2' }).end(),
    '/cdn/parakeet.tar.bz2': (_req, res) => {
      attempt++
      res.writeHead(200, { 'Content-Length': String(archive.bytes.length) })
      if (attempt === 1) {
        res.write(archive.bytes.subarray(0, 48))
        releaseRest = () => res.end(archive.bytes.subarray(48))
      } else {
        res.end(archive.bytes)
      }
    },
    '/sherpa-onnx-node.tgz': (_req, res) => res.writeHead(200, { 'Content-Length': String(wrapper.bytes.length) }).end(wrapper.bytes),
    '/sherpa-onnx-darwin-arm64.tgz': (_req, res) => res.writeHead(200, { 'Content-Length': String(addon.bytes.length) }).end(addon.bytes),
  })

  // Stale cut-off staging directory is cleaned up
  mkdirSync(join(models, 'parakeet-tdt-0.6b-v2-int8.part-old'), { recursive: true })
  writeFileSync(join(models, 'parakeet-tdt-0.6b-v2-int8.part-old', 'junk'), 'partial')

  const dl = hearingDownloader({
    models,
    lockPath,
    platform: 'darwin',
    arch: 'arm64',
    bundled: false,
    release: { url: 'https://pretend.test/release', sha256: archive.sha256, size: 482423982 },
    fetchImpl,
  })
  assert.equal(dl.status().total, 482423982)

  // First attempt: cancel mid-stream of Parakeet archive (after runtime completes)
  const first = dl.start()
  while (dl.status().received < wrapper.bytes.length + addon.bytes.length + 48) {
    await new Promise(r => setTimeout(r, 10))
  }
  assert.equal(dl.cancel(), true)
  await assert.rejects(first, err => err.code === 'cancelled')
  releaseRest?.()
  assert.equal(dl.status().state, 'cancelled')
  assert.equal(hearingReady(models), false)
  assert.equal(existsSync(join(models, 'parakeet-tdt-0.6b-v2-int8.part-old')), false)

  // Retry succeeds cleanly and installs hearing + runtime without Supertonic 3
  await dl.start()
  assert.equal(hearingReady(models), true)
  assert.equal(modelReady(models), false, 'speaking model stays uninstalled when only hearing is taken')
  assert.equal(dl.status().ready, true)
  assert.equal(dl.status().modelReady, true)
  assert.equal(dl.status().runtimeReady, true)
  assert.equal(resolveSherpa({ models, platform: 'darwin', arch: 'arm64', bundled: false })?.source, 'downloaded')
  assert.match(readFileSync(join(hearingDir(models), 'ATTRIBUTION.txt'), 'utf8'), /NVIDIA/)
})

test('cancelled while bytes are still going to the disk, it ends as cancelled and leaves no error behind', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-loose-')), loose = [], hear = error => loose.push(error.code)
  process.on('unhandledRejection', hear)
  t.after(() => { process.off('unhandledRejection', hear); rmSync(work, { recursive: true, force: true }) })
  for (let i = 0; i < 20; i++) {
    const stop = new AbortController()
    const body = (async function* () { yield Buffer.alloc(64); await new Promise(r => setTimeout(r, 4)); yield Buffer.alloc(15000); stop.abort(); yield Buffer.alloc(64) })()
    const fetchImpl = async () => ({ ok: true, status: 200, headers: new Headers(), body })
    await assert.rejects(fetchVerified('https://pretend.test/x', join(work, 'f' + i), 'sha256-' + Buffer.alloc(32).toString('base64'), { fetchImpl, signal: stop.signal }), { code: 'cancelled' })
  }
  await new Promise(r => setTimeout(r, 100))
  assert.deepEqual(loose, [])
})

test('concurrent speaking and hearing downloads share one single-flight runtime install and survive partial cancel', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dl-concurrent-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const speakArchive = buildModelTarball(work)
  const hearArchive = buildHearingTarball(work)
  const wrapper = buildNpmTgz(work, 'sherpa-onnx-node', {
    'package.json': '{"name":"sherpa-onnx-node","version":"1.13.8"}',
    'sherpa-onnx.js': 'module.exports = {}\n',
  })
  const addon = buildNpmTgz(work, 'sherpa-onnx-darwin-arm64', {
    'package.json': '{"name":"sherpa-onnx-darwin-arm64","version":"1.13.8"}',
    'sherpa-onnx.node': 'pretend-macho-binary',
  })
  const lockPath = join(work, 'package-lock.json')
  writeFileSync(lockPath, JSON.stringify({
    packages: {
      'node_modules/sherpa-onnx-node': { version: '1.13.8', resolved: 'https://pretend.test/sherpa-onnx-node.tgz', integrity: wrapper.integrity },
      'node_modules/sherpa-onnx-darwin-arm64': { version: '1.13.8', resolved: 'https://pretend.test/sherpa-onnx-darwin-arm64.tgz', integrity: addon.integrity },
    },
  }))

  // Part 1: both run concurrently -> each runtime package fetched exactly once, both models install cleanly.
  const models1 = join(work, 'models1')
  const hits = { wrapper: 0, addon: 0 }
  let releaseWrapper
  const s1 = await pretendServer(t, {
    '/sherpa-onnx-node.tgz': (_req, res) => {
      hits.wrapper++
      res.writeHead(200, { 'Content-Length': String(wrapper.bytes.length) })
      res.write(wrapper.bytes.subarray(0, 16))
      releaseWrapper = () => res.end(wrapper.bytes.subarray(16))
    },
    '/sherpa-onnx-darwin-arm64.tgz': (_req, res) => {
      hits.addon++
      res.writeHead(200, { 'Content-Length': String(addon.bytes.length) }).end(addon.bytes)
    },
    '/speak.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(speakArchive.bytes.length) }).end(speakArchive.bytes),
    '/hear.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(hearArchive.bytes.length) }).end(hearArchive.bytes),
  })
  const common = { models: models1, lockPath, platform: 'darwin', arch: 'arm64', bundled: false, fetchImpl: s1.fetchImpl }
  const pSpeak = installLocalVoice({ ...common, release: { url: 'https://pretend.test/speak.tar.bz2', sha256: speakArchive.sha256, size: speakArchive.bytes.length } })
  for (let i = 0; i < 100 && !releaseWrapper; i++) await new Promise(r => setTimeout(r, 10))
  const pHear = installLocalHearing({ ...common, release: { url: 'https://pretend.test/hear.tar.bz2', sha256: hearArchive.sha256, size: hearArchive.bytes.length } })
  await new Promise(r => setTimeout(r, 20))
  releaseWrapper()
  const [rSpeak, rHear] = await Promise.all([pSpeak, pHear])
  assert.equal(hits.wrapper, 1, 'sherpa-onnx-node fetched once across concurrent downloads')
  assert.equal(hits.addon, 1, 'platform addon fetched once across concurrent downloads')
  assert.equal(Number(rSpeak.runtimeInstalled) + Number(rHear.runtimeInstalled), 1)
  assert.equal(modelReady(models1), true)
  assert.equal(hearingReady(models1), true)
  assert.equal(resolveSherpa({ models: models1, platform: 'darwin', arch: 'arm64', bundled: false })?.source, 'downloaded')

  // Part 2: cancelling the first starter while the second is still waiting does NOT abort the shared runtime download.
  const models2 = join(work, 'models2')
  let release2
  const s2 = await pretendServer(t, {
    '/sherpa-onnx-node.tgz': (_req, res) => {
      res.writeHead(200, { 'Content-Length': String(wrapper.bytes.length) })
      res.write(wrapper.bytes.subarray(0, 16))
      release2 = () => res.end(wrapper.bytes.subarray(16))
    },
    '/sherpa-onnx-darwin-arm64.tgz': (_req, res) => res.writeHead(200, { 'Content-Length': String(addon.bytes.length) }).end(addon.bytes),
    '/speak.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(speakArchive.bytes.length) }).end(speakArchive.bytes),
    '/hear.tar.bz2': (_req, res) => res.writeHead(200, { 'Content-Length': String(hearArchive.bytes.length) }).end(hearArchive.bytes),
  })
  const c1 = new AbortController()
  const common2 = { models: models2, lockPath, platform: 'darwin', arch: 'arm64', bundled: false, fetchImpl: s2.fetchImpl }
  const first = installLocalVoice({ ...common2, signal: c1.signal, release: { url: 'https://pretend.test/speak.tar.bz2', sha256: speakArchive.sha256, size: speakArchive.bytes.length } })
  for (let i = 0; i < 100 && !release2; i++) await new Promise(r => setTimeout(r, 10))
  const second = installLocalHearing({ ...common2, release: { url: 'https://pretend.test/hear.tar.bz2', sha256: hearArchive.sha256, size: hearArchive.bytes.length } })
  await new Promise(r => setTimeout(r, 20))
  c1.abort()
  await assert.rejects(first, err => err.code === 'cancelled')
  release2()
  await second
  assert.equal(modelReady(models2), false)
  assert.equal(hearingReady(models2), true)
  assert.equal(resolveSherpa({ models: models2, platform: 'darwin', arch: 'arm64', bundled: false })?.source, 'downloaded')
})
