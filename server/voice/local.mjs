// blank's free voice: Supertonic 3 int8 through sherpa-onnx-node, on this computer.
// Runs in a child process (local-worker.mjs) with the model kept loaded across calls and
// stopped after a while without work. Spoken files are kept as .wav in threads/one/spoken.
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { childEnv, modelsDir, resolveSherpa } from './runtime.mjs'
import { available as canHear, hearFile } from './transcribe.mjs'

export const SUPERTONIC_FILES = [
  'duration_predictor.int8.onnx',
  'text_encoder.int8.onnx',
  'vector_estimator.int8.onnx',
  'vocoder.int8.onnx',
  'tts.json',
  'unicode_indexer.bin',
  'voice.bin',
]

const no = code => Object.assign(Error(code), { code })

export const modelDir = (models = modelsDir()) => join(models, 'supertonic-3')

export function modelReady(models = modelsDir()) {
  const dir = modelDir(models)
  return SUPERTONIC_FILES.every(name => {
    try { return statSync(join(dir, name)).isFile() } catch { return false }
  })
}

export function localAvailable({ models, sherpa } = {}) {
  const m = models ?? modelsDir()
  const rt = sherpa === undefined ? resolveSherpa({ models: m }) : sherpa
  return Boolean(rt?.entry && modelReady(m))
}

export function localSpeaker(home, { models, sherpa, idleMs, workerPath, ffmpegPath, afconvertPath, platform, arch } = {}) {
  const spoken = join(home, 'threads/one/spoken')
  const making = new Map()
  const queue = []
  let worker = null, idle = null, active = null, next = 0

  const getModels = () => models ?? modelsDir()
  const getIdleMs = () => idleMs ?? (Number(process.env.BLANK_VOICE_IDLE_MS) || 15 * 60_000)
  const place = text => join(spoken, createHash('sha256').update(text).digest('hex') + '.wav')

  function startWorker() {
    clearTimeout(idle)
    if (worker) return worker
    const m = getModels()
    if (!modelReady(m)) throw no('missing')
    const rt = sherpa === undefined ? resolveSherpa({ models: m }) : sherpa
    if (!rt?.entry) throw no('missing')
    const script = workerPath ?? fileURLToPath(new URL('./local-worker.mjs', import.meta.url))
    const own = worker = fork(script, [modelDir(m), rt.entry], {
      serialization: 'advanced',
      env: childEnv(rt.addonDir),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    own.on('message', msg => {
      if (active?.id !== msg.id) return
      if (msg.first) { active.onFirst?.(); return }
      const job = active
      active = null
      if (msg.error) {
        console.error('[voice:speak] synth failed')
        job.reject(no('down'))
      } else job.resolve(Buffer.isBuffer(msg.wav) ? msg.wav : Buffer.from(msg.wav))
      pump()
    })
    const gone = (code, signal) => {
      if (worker !== own) return
      worker = null
      clearTimeout(idle)
      const jobs = [active, ...queue.splice(0)].filter(Boolean)
      active = null
      if (jobs.length || (typeof code === 'number' && code !== 0)) {
        const why = code instanceof Error ? code.code || 'error' : `code=${code ?? 'none'} signal=${signal ?? 'none'}`
        console.error(`[voice:speak] worker exited (${why})`)
      }
      for (const job of jobs) job.reject(no('down'))
    }
    own.on('exit', gone)
    own.on('error', gone)
    return own
  }

  function pump() {
    if (active) return
    active = queue.shift() ?? null
    clearTimeout(idle)
    if (!active) {
      if (worker) {
        idle = setTimeout(() => { worker?.kill() }, getIdleMs())
        idle.unref?.()
      }
      return
    }
    try {
      startWorker().send({ id: active.id, text: active.text }, err => { if (err) worker?.kill() })
    } catch (error) {
      const job = active
      active = null
      job.reject(error.code ? error : no('down'))
      pump()
    }
  }

  function synthesize(text, onFirst) {
    return new Promise((resolve, reject) => {
      queue.push({ id: ++next, text, onFirst, resolve, reject })
      pump()
    })
  }

  async function make(text, at, onFirst) {
    const wav = await synthesize(text, onFirst)
    mkdirSync(spoken, { recursive: true, mode: 0o700 })
    writeFileSync(at + '.new', wav, { mode: 0o600 })
    renameSync(at + '.new', at)
  }

  return {
    connected: () => localAvailable({ models: getModels(), sherpa }),
    ready: () => localAvailable({ models: getModels(), sherpa }),
    modelReady: () => modelReady(getModels()),
    runtimeReady: () => Boolean((sherpa === undefined ? resolveSherpa({ models: getModels() }) : sherpa)?.entry),
    running: () => Boolean(worker),
    async say(text, { onFirst } = {}) {
      if (typeof text !== 'string' || !text.trim()) throw no('empty')
      const at = place(text)
      if (existsSync(at)) return at
      if (!modelReady(getModels())) throw no('missing')
      const rt = sherpa === undefined ? resolveSherpa({ models: getModels() }) : sherpa
      if (!rt?.entry) throw no('missing')
      if (!making.has(at)) making.set(at, make(text, at, onFirst).finally(() => making.delete(at)))
      await making.get(at)
      return at
    },
    async hear(path) {
      const opts = { models: getModels(), sherpa, ffmpegPath, afconvertPath, platform, arch }
      if (!canHear(opts)) throw no('unavailable')
      return hearFile(path, opts)
    },
    close() {
      clearTimeout(idle)
      const w = worker
      worker = null
      w?.kill()
    },
  }
}
