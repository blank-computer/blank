// Verified on-demand downloads for free local speaking (Supertonic 3 int8), free local
// hearing (Parakeet TDT 0.6B v2 int8), and — where optional npm packages were omitted
// (such as the Mac installer) — sherpa-onnx-node plus this platform's native addon checked
// against package-lock.json integrity. Nothing runs by itself: only on an explicit call.
import { execFile } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { modelDir, modelReady, SUPERTONIC_FILES } from './local.mjs'
import { modelsDir, platformPackage, resolveSherpa, sherpaLockEntries } from './runtime.mjs'
import { hearingDir, hearingReady, PARAKEET_FILES } from './transcribe.mjs'

const run = promisify(execFile)
const no = (code, detail) => Object.assign(Error(detail ?? code), { code })

export const RELEASE = {
  file: 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2',
  size: 122 * 1024 * 1024,
  sha256: '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2',
}

export const LICENCE = {
  name: 'OpenRAIL-M',
  line: 'Supertonic 3 is under the OpenRAIL-M licence, which includes use restrictions (no unlawful, harmful, or deceptive use).',
  url: 'https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE',
  textUrl: '/voice/local/license',
}

export const HEARING_RELEASE = {
  file: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
  size: 482423982,
  sha256: '32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
}

export const HEARING_LICENCE = {
  name: 'CC-BY-4.0',
  attribution: 'NVIDIA (Parakeet TDT 0.6B v2)',
  line: 'Parakeet TDT 0.6B v2 by NVIDIA, under the CC-BY-4.0 licence (attribution required).',
  url: 'https://creativecommons.org/licenses/by/4.0/',
}

export const licenceText = () => readFileSync(new URL('./OPENRAIL-M.txt', import.meta.url), 'utf8')
const attributionText = () => `${HEARING_LICENCE.attribution}\nLicence: ${HEARING_LICENCE.name} (${HEARING_LICENCE.url})\n`

const SPEAKING_TARGET = {
  release: RELEASE,
  licence: LICENCE,
  dir: modelDir,
  ready: modelReady,
  files: SUPERTONIC_FILES,
  partPrefix: 'supertonic-3.part-',
  writeLicence(dir) { writeFileSync(join(dir, 'OPENRAIL-M.txt'), licenceText(), { mode: 0o600 }) },
  ensureLicence(dir) {
    const lic = join(dir, 'OPENRAIL-M.txt')
    if (!existsSync(lic)) writeFileSync(lic, licenceText(), { mode: 0o600 })
  },
}

const HEARING_TARGET = {
  release: HEARING_RELEASE,
  licence: HEARING_LICENCE,
  dir: hearingDir,
  ready: hearingReady,
  files: PARAKEET_FILES,
  partPrefix: 'parakeet-tdt-0.6b-v2-int8.part-',
  writeLicence(dir) { writeFileSync(join(dir, 'ATTRIBUTION.txt'), attributionText(), { mode: 0o600 }) },
  ensureLicence(dir) {
    const lic = join(dir, 'ATTRIBUTION.txt')
    if (!existsSync(lic)) writeFileSync(lic, attributionText(), { mode: 0o600 })
  },
}

// Single-flight runtime installation per models directory so concurrent speaking and hearing
// downloads never double-fetch sherpa-onnx-node or race replacing models/runtime while in use.
const runtimeJobs = new Map()
let swapSeq = 0

function assertHttps(address) {
  let url
  try { url = new URL(address) } catch { throw no('https', 'invalid URL') }
  if (url.protocol !== 'https:') throw no('https', 'only https URLs are allowed')
  return url
}

export function parseIntegrity(spec) {
  if (typeof spec !== 'string') throw no('checksum', 'missing integrity')
  const sri = /^(sha256|sha512)-([A-Za-z0-9+/=]+)$/.exec(spec.trim())
  if (sri) return { algo: sri[1], expected: Buffer.from(sri[2], 'base64') }
  const hex = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(spec.trim())
  if (hex) return { algo: 'sha256', expected: Buffer.from(hex[1], 'hex') }
  throw no('checksum', 'unsupported integrity format')
}

async function httpsFetch(address, { fetchImpl = globalThis.fetch, signal, maxRedirects = 5 } = {}) {
  let current = assertHttps(address)
  for (let hop = 0; hop <= maxRedirects; hop++) {
    let res
    try { res = await fetchImpl(current.href, { redirect: 'manual', signal }) }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw no('cancelled')
      throw no('unreachable', error?.message || 'network error')
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel?.().catch(() => {})
      if (hop === maxRedirects) throw no('download', 'too many redirects')
      current = assertHttps(new URL(res.headers.get('location'), current).href)
      continue
    }
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {})
      throw no('download', `HTTP ${res.status}`)
    }
    return res
  }
  throw no('download')
}

export async function fetchVerified(url, destFile, integrity, { fetchImpl, signal, onStart, onBytes } = {}) {
  const { algo, expected } = parseIntegrity(integrity)
  const res = await httpsFetch(url, { fetchImpl, signal })
  const contentLength = Number(res.headers.get('content-length')) || 0
  onStart?.(contentLength)
  if (!res.body) throw no('download', 'empty response body')

  const hash = createHash(algo)
  const out = createWriteStream(destFile, { mode: 0o600 })
  const finished = new Promise((resolve, reject) => { out.once('finish', resolve); out.on('error', reject) })
  finished.catch(() => {}) // cancelled with bytes still on their way to the disk, nobody waits for this any more
  try {
    for await (const chunk of res.body) {
      if (signal?.aborted) throw no('cancelled')
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      hash.update(buf)
      if (!out.write(buf)) await new Promise((resolve, reject) => {
        const go = () => { out.off('error', stop); resolve() }, stop = e => { out.off('drain', go); reject(e) }
        out.once('drain', go)
        out.once('error', stop)
      })
      onBytes?.(buf.length)
    }
    out.end()
    await finished
  } catch (error) {
    out.destroy()
    if (signal?.aborted || error?.code === 'cancelled' || error?.name === 'AbortError') throw no('cancelled')
    throw error.code ? error : no('download', error?.message || 'stream failed')
  }
  const actual = hash.digest()
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw no('checksum', 'file checksum did not match')
  }
}

async function unpackTar(archive, flag, destDir, { tarBin = '/usr/bin/tar', signal } = {}) {
  try {
    await run(tarBin, [flag, archive, '-C', destDir], { signal, maxBuffer: 2 * 1024 * 1024 })
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError' || error?.killed) throw no('cancelled')
    throw no('unpack', error?.stderr?.trim() || error?.message || 'tar failed')
  }
}

function cleanStale(dir, prefix) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.startsWith(prefix)) rmSync(join(dir, name), { recursive: true, force: true })
  }
}

function replaceDir(source, target) {
  if (!existsSync(target)) { renameSync(source, target); return }
  const old = `${target}.old-${process.pid}-${Date.now()}-${++swapSeq}`
  renameSync(target, old)
  try { renameSync(source, target) }
  catch (error) { try { renameSync(old, target) } catch {}; throw error }
  rmSync(old, { recursive: true, force: true })
}

function awaitShared(job, signal) {
  if (signal?.aborted) return Promise.reject(no('cancelled'))
  const token = Symbol('waiter')
  job.waiters.add(token)
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      job.waiters.delete(token)
      if (!job.waiters.size) job.controller.abort()
      reject(no('cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    job.promise.then(
      val => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        job.waiters.delete(token)
        resolve(val)
      },
      err => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        job.waiters.delete(token)
        reject(err)
      },
    )
  })
}

async function ensureRuntime({ models, lockPath, platform, arch, bundled, fetchImpl, tarBin, signal, onStart, onBytes, onState }) {
  const existing = runtimeJobs.get(models)
  if (existing) {
    onState?.('downloading')
    await awaitShared(existing, signal)
    return false
  }
  if (signal?.aborted) throw no('cancelled')
  cleanStale(models, 'runtime.part-')
  const rtEntries = sherpaLockEntries({ lockPath, platform, arch })
  const controller = new AbortController()
  const promise = (async () => {
    let rtStage = null
    try {
      rtStage = mkdtempSync(join(models, 'runtime.part-'))
      const nm = join(rtStage, 'node_modules')
      mkdirSync(nm, { mode: 0o700 })
      const archives = []
      onState?.('downloading')
      for (const pkg of rtEntries) {
        const tgz = join(rtStage, pkg.name + '.tgz')
        await fetchVerified(pkg.resolved, tgz, pkg.integrity, {
          fetchImpl,
          signal: controller.signal,
          onStart,
          onBytes,
        })
        archives.push({ pkg, tgz })
      }
      onState?.('unpacking')
      for (const { pkg, tgz } of archives) {
        const out = join(rtStage, 'extract-' + pkg.name)
        mkdirSync(out, { mode: 0o700 })
        await unpackTar(tgz, '-xzf', out, { tarBin, signal: controller.signal })
        const unpacked = join(out, 'package')
        if (!existsSync(unpacked) || !lstatSync(unpacked).isDirectory()) throw no('archive', `unexpected layout in ${pkg.name}`)
        renameSync(unpacked, join(nm, pkg.name))
      }
      const pkg = platformPackage(platform, arch)
      if (!existsSync(join(nm, 'sherpa-onnx-node', 'sherpa-onnx.js')) || !existsSync(join(nm, pkg, 'sherpa-onnx.node'))) {
        throw no('archive', 'runtime package missing required files')
      }
      const readyRt = join(rtStage, 'ready')
      mkdirSync(readyRt, { mode: 0o700 })
      renameSync(nm, join(readyRt, 'node_modules'))
      replaceDir(readyRt, join(models, 'runtime'))
    } finally {
      if (rtStage) rmSync(rtStage, { recursive: true, force: true })
      if (runtimeJobs.get(models)?.promise === promise) runtimeJobs.delete(models)
    }
  })()
  promise.catch(() => {}) // handled by each waiter via awaitShared
  const job = { promise, controller, waiters: new Set() }
  runtimeJobs.set(models, job)
  await awaitShared(job, signal)
  return true
}

async function installModel(target, {
  models = modelsDir(),
  release = target.release,
  fetchImpl = globalThis.fetch,
  signal,
  onProgress = () => {},
  lockPath,
  platform = process.platform,
  arch = process.arch,
  bundled = true,
  tarBin = '/usr/bin/tar',
  needRuntime,
} = {}) {
  mkdirSync(models, { recursive: true, mode: 0o700 })
  cleanStale(models, target.partPrefix)
  if (!runtimeJobs.has(models)) cleanStale(models, 'runtime.part-')

  const fetchRuntime = needRuntime ?? (!resolveSherpa({ models, platform, arch, bundled }) || runtimeJobs.has(models))
  const fetchModel = !target.ready(models)

  if (!fetchRuntime && !fetchModel) {
    target.ensureLicence(target.dir(models))
    onProgress({ state: 'ready', received: 0, total: 0 })
    return { modelDir: target.dir(models), runtimeInstalled: false, modelInstalled: false }
  }

  let received = 0, total = fetchModel ? (release.size || 0) : 0
  const report = state => onProgress({ state, received, total })

  let runtimeInstalled = false, modelStage = null
  try {
    // 1. Optional runtime (sherpa-onnx-node + platform addon) where omitted (e.g. Mac installer).
    if (fetchRuntime) {
      runtimeInstalled = await ensureRuntime({
        models, lockPath, platform, arch, bundled, fetchImpl, tarBin, signal,
        onStart(len) { if (len > 0) { total += len; report('downloading') } },
        onBytes(n) { received += n; report('downloading') },
        onState: report,
      })
    }

    // 2. Model archive (Supertonic 3 for speaking, or Parakeet for hearing).
    if (fetchModel) {
      modelStage = mkdtempSync(join(models, target.partPrefix))
      const archive = join(modelStage, 'model.tar.bz2')
      let modelKnown = false
      report('downloading')
      await fetchVerified(release.url, archive, release.sha256, {
        fetchImpl,
        signal,
        onStart(len) {
          if (len > 0 && !modelKnown) {
            modelKnown = true
            total = total - (release.size || 0) + len
            report('downloading')
          }
        },
        onBytes(n) { received += n; report('downloading') },
      })
      report('unpacking')
      const extract = join(modelStage, 'out')
      mkdirSync(extract, { mode: 0o700 })
      await unpackTar(archive, '-xjf', extract, { tarBin, signal })
      const entries = readdirSync(extract).filter(name => !name.startsWith('.'))
      const source = entries.length === 1 && lstatSync(join(extract, entries[0])).isDirectory()
        ? join(extract, entries[0])
        : extract
      for (const file of target.files) {
        const p = join(source, file)
        if (!existsSync(p) || !lstatSync(p).isFile()) throw no('archive', `missing ${file}`)
      }
      target.writeLicence(source)
      replaceDir(source, target.dir(models))
    }

    report('ready')
    return { modelDir: target.dir(models), runtimeInstalled, modelInstalled: fetchModel }
  } finally {
    if (modelStage) rmSync(modelStage, { recursive: true, force: true })
  }
}

export const installLocalVoice = (opts = {}) => installModel(SPEAKING_TARGET, opts)
export const installLocalHearing = (opts = {}) => installModel(HEARING_TARGET, opts)

// Stateful controller held by speaker(home): never starts on its own, exposes expected size
// before starting, tracks byte progress, supports cancellation, and recovers cleanly on retry.
function modelDownloader(target, opts = {}) {
  let state = 'idle', received = 0, total = 0, error = null, controller = null, inflight = null

  const getModels = () => opts.models ?? modelsDir()
  const getRelease = () => opts.release ?? target.release
  const isModelReady = () => target.ready(getModels())
  const isRuntimeReady = () => opts.sherpa !== undefined
    ? Boolean(opts.sherpa?.entry)
    : Boolean(resolveSherpa({
      models: getModels(),
      platform: opts.platform ?? process.platform,
      arch: opts.arch ?? process.arch,
      bundled: opts.bundled ?? true,
    }))

  function status() {
    const mReady = isModelReady(), rReady = isRuntimeReady(), ready = mReady && rReady
    const active = Boolean(inflight)
    const size = getRelease().size || 0
    return {
      state: active ? state : ready ? 'ready' : state,
      received,
      total: active ? total : (total || (mReady ? 0 : size)),
      size,
      error,
      ready,
      modelReady: mReady,
      runtimeReady: rReady,
      licence: target.licence,
    }
  }

  function start() {
    if (inflight) return inflight
    error = null
    received = 0
    total = isModelReady() ? 0 : (getRelease().size || 0)
    state = 'downloading'
    controller = new AbortController()
    const runOpts = {
      ...opts,
      models: getModels(),
      signal: controller.signal,
      onProgress(p) { state = p.state; received = p.received; total = p.total },
    }
    inflight = installModel(target, runOpts)
      .then(result => { state = 'ready'; return result })
      .catch(err => {
        if (err?.code === 'cancelled') { state = 'cancelled'; error = null }
        else { state = 'error'; error = err?.code ?? 'download' }
        throw err
      })
      .finally(() => { controller = null; inflight = null })
    return inflight
  }

  function cancel() {
    if (!controller) return false
    controller.abort()
    return true
  }

  return { status, start, cancel, running: () => Boolean(inflight), licence: target.licence }
}

export const localDownloader = (opts = {}) => modelDownloader(SPEAKING_TARGET, opts)
export const hearingDownloader = (opts = {}) => modelDownloader(HEARING_TARGET, opts)
