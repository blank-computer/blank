// One small voice interface for blank: ElevenLabs, the free on-device voice (Supertonic 3),
// or none. The choice lives in <home>/voice.json and can be changed at any time.
// If the free voice is chosen and fails, it fails loudly and never falls back to ElevenLabs.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hearingDownloader, LICENCE, licenceText, localDownloader } from './download.mjs'
import { MOST, speaker as elevenSpeaker } from './elevenlabs.mjs'
import { localSpeaker, modelDir } from './local.mjs'
import { modelsDir } from './runtime.mjs'
import { available as canHear } from './transcribe.mjs'

export { MOST }

const KINDS = ['elevenlabs', 'local', 'none']
const no = code => Object.assign(Error(code), { code })

export function speaker(home, { local: localOpts, download: downloadOpts, hearing: hearingOpts, onChange = () => {} } = {}) {
  const file = join(home, 'voice.json')
  const sharedModels = localOpts?.models ?? downloadOpts?.models ?? hearingOpts?.models
  const sharedSherpa = localOpts?.sherpa
  const eleven = elevenSpeaker(home)
  const local = localSpeaker(home, { ...(sharedModels && { models: sharedModels }), ...localOpts })
  const download = localDownloader({
    ...(sharedModels && { models: sharedModels }),
    ...(sharedSherpa !== undefined && { sherpa: sharedSherpa }),
    ...downloadOpts,
  })
  const hearing = hearingDownloader({
    ...(sharedModels && { models: sharedModels }),
    ...(sharedSherpa !== undefined && { sherpa: sharedSherpa }),
    ...hearingOpts,
  })

  function readChoice() {
    try {
      const k = JSON.parse(readFileSync(file, 'utf8'))?.kind
      if (KINDS.includes(k)) return k
    } catch {}
    return eleven.connected() ? 'elevenlabs' : 'none'
  }

  let chosen = null, pendingLocal = false
  function kind() {
    // Re-read when no explicit choice has been stored yet so an existing ElevenLabs key is noticed.
    return chosen ?? readChoice()
  }

  function writeChoice(next) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    writeFileSync(file + '.new', JSON.stringify({ kind: next }) + '\n', { mode: 0o600 })
    renameSync(file + '.new', file)
    chosen = next
    onChange()
  }

  const connected = () => {
    const k = kind()
    if (k === 'elevenlabs') return eleven.connected()
    if (k === 'local') return local.connected()
    return false
  }

  const localHears = () => canHear({
    models: sharedModels ?? modelsDir(),
    sherpa: localOpts?.sherpa,
    ffmpegPath: localOpts?.ffmpegPath,
    afconvertPath: localOpts?.afconvertPath,
    platform: localOpts?.platform,
    arch: localOpts?.arch,
  })

  // Local hearing (Parakeet), once downloaded, is used regardless of chosen speaking kind.
  const hears = () => localHears() || (kind() === 'elevenlabs' && eleven.connected())

  const practice = () => kind() === 'elevenlabs' && eleven.practice()
  const pending = () => Boolean(pendingLocal && download.running())

  function state() {
    const dl = download.status()
    const hl = hearing.status()
    return {
      kind: kind(),
      connected: connected(),
      hears: hears(),
      practice: practice(),
      elevenlabs: eleven.connected(),
      local: { ...dl, ready: local.connected(), modelReady: local.modelReady(), runtimeReady: local.runtimeReady(), pending: pendingLocal },
      hearing: hl,
      licence: LICENCE,
    }
  }

  async function use(next) {
    if (!KINDS.includes(next)) throw no('shape')
    if (next === 'local' && !local.connected()) throw no('missing')
    if (next === 'elevenlabs' && !eleven.connected()) throw no('none')
    pendingLocal = false
    writeChoice(next)
    if (next !== 'local') local.close()
  }

  // Paired-only routes for the page (called by files.mjs after paired(req) check).
  async function handle(req, res, route, { body, json }) {
    if (route === '/voice/state') {
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, { error: 'unsupported method' }, 405), true
      return json(res, state()), true
    }
    if (route === '/voice/choice') {
      if (req.method !== 'POST') return json(res, { error: 'unsupported method' }, 405), true
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, { error: 'json required' }, 415), true
      let given
      try { given = JSON.parse(await body(req)) } catch { return json(res, { error: 'invalid json' }, 400), true }
      if (!KINDS.includes(given?.kind)) return json(res, { error: 'shape' }, 400), true
      try { await use(given.kind) } catch (error) { return json(res, { error: error.code ?? 'down' }, 422), true }
      return json(res, { kind: kind(), connected: connected(), hears: hears() }), true
    }
    if (route === '/voice/local/download' || route === '/voice/local/hearing') {
      const dl = route === '/voice/local/hearing' ? hearing : download
      const speaking = route === '/voice/local/download'
      if (req.method === 'GET' || req.method === 'HEAD') return json(res, dl.status()), true
      if (req.method === 'POST') {
        const before = dl.status()
        if (before.ready) return json(res, before, 200), true
        if (speaking) pendingLocal = true
        const already = dl.running()
        const run = dl.start()
        if (!already) {
          run.then(() => {
            if (speaking && pendingLocal && local.connected()) {
              pendingLocal = false
              writeChoice('local')
            } else {
              onChange()
            }
          }, () => {
            if (speaking) pendingLocal = false
            onChange()
          })
        }
        return json(res, dl.status(), 202), true
      }
      if (req.method === 'DELETE') {
        if (speaking) pendingLocal = false
        const cancelled = dl.cancel()
        return json(res, { cancelled, ...dl.status() }), true
      }
      return json(res, { error: 'unsupported method' }, 405), true
    }
    if (route === '/voice/local/license') {
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, { error: 'unsupported method' }, 405), true
      const kept = join(modelDir(downloadOpts?.models ?? localOpts?.models ?? modelsDir()), 'OPENRAIL-M.txt')
      const text = existsSync(kept) ? readFileSync(kept, 'utf8') : licenceText()
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : text)
      return true
    }
    return false
  }

  return {
    kind,
    connected,
    hears,
    practice,
    pending,
    state,
    licence: LICENCE,
    download,
    hearing,
    handle,
    use,
    async connect(key, text) {
      await eleven.connect(key, text)
      pendingLocal = false
      writeChoice('elevenlabs')
      local.close()
    },
    async say(text, opts) {
      const k = kind()
      if (k === 'elevenlabs') return eleven.say(text)
      if (k === 'local') return local.say(text, opts)
      throw no('none')
    },
    async hear(path) {
      if (localHears()) return local.hear(path)
      const k = kind()
      if (k === 'elevenlabs') return eleven.hear(path)
      if (k === 'local') throw no('unavailable')
      throw no('none')
    },
    close() {
      pendingLocal = false
      download.cancel()
      hearing.cancel()
      local.close()
    },
  }
}
