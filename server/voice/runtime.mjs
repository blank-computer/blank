// Shared pieces for on-device voice (speaking and hearing): where models and the optional
// sherpa-onnx-node runtime live, WAV reading/writing in plain JS, and lockfile integrity lookup.
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

export const modelsDir = () => process.env.BLANK_MODELS || join(homedir(), '.blank', 'models')

export function platformPackage(platform = process.platform, arch = process.arch) {
  const os = platform === 'win32' ? 'win' : platform
  return `sherpa-onnx-${os}-${arch}`
}

function addonDirFor(entry, pkg) {
  const root = dirname(entry)
  for (const dir of [join(root, '..', pkg), join(root, 'node_modules', pkg)]) {
    if (existsSync(join(dir, 'sherpa-onnx.node'))) return dir
  }
  return null
}

// Finds sherpa-onnx-node either in blank's own node_modules or where the downloader placed it
// (<models>/runtime/node_modules). Both the JS wrapper and this machine's native addon must exist.
export function resolveSherpa({ models = modelsDir(), platform = process.platform, arch = process.arch, bundled = true } = {}) {
  const pkg = platformPackage(platform, arch)
  if (bundled) {
    try {
      const entry = require.resolve('sherpa-onnx-node')
      const addonDir = addonDirFor(entry, pkg)
      if (addonDir) return { entry, addonDir, source: 'bundled' }
    } catch {}
  }
  const base = join(models, 'runtime', 'node_modules', 'sherpa-onnx-node')
  const entry = join(base, 'sherpa-onnx.js')
  if (existsSync(entry)) {
    const addonDir = addonDirFor(entry, pkg)
    if (addonDir) return { entry, addonDir, source: 'downloaded' }
  }
  return null
}

// macOS (and Linux) may look up sibling shared libraries via DYLD_LIBRARY_PATH / LD_LIBRARY_PATH
// when loading a downloaded native addon outside the usual rpath.
export function childEnv(addonDir, env = process.env, platform = process.platform) {
  if (!addonDir) return env
  const key = platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : platform === 'linux' ? 'LD_LIBRARY_PATH' : null
  if (!key) return env
  return { ...env, [key]: env[key] ? `${addonDir}:${env[key]}` : addonDir }
}

// What sherpa-onnx-node needs on a given platform, read from package-lock.json with its SRI integrity.
export function sherpaLockEntries({ lockPath = new URL('../../package-lock.json', import.meta.url), platform = process.platform, arch = process.arch } = {}) {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const packages = lock.packages ?? {}
  const names = ['sherpa-onnx-node', platformPackage(platform, arch)]
  return names.map(name => {
    const entry = packages['node_modules/' + name]
    if (!entry?.resolved || !entry?.integrity) throw Object.assign(Error(`missing lockfile entry for ${name}`), { code: 'runtime' })
    return { name, version: entry.version, resolved: entry.resolved, integrity: entry.integrity }
  })
}

export function executable(file) {
  if (!file) return null
  try { accessSync(file, constants.X_OK); return file } catch { return null }
}

// 16-bit mono PCM WAV in JavaScript: no external tool needed for writing spoken audio or reading 16 kHz WAV.
export function encodeWav(samples, sampleRate) {
  const n = samples.length, dataBytes = n * 2
  const buf = Buffer.allocUnsafe(44 + dataBytes)
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVEfmt ', 8, 'latin1')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'latin1')
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < n; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    buf.writeInt16LE(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), 44 + i * 2)
  }
  return buf
}

// Reads 16 kHz mono 16-bit PCM WAV, walking RIFF chunks (macOS afconvert puts a FLLR chunk before data).
// Returns Float32Array samples, or null if the bytes are not a 16 kHz mono 16-bit PCM WAV.
export function decodeWav16k(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buf.length < 44) return null
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return null
  let fmt = null, dataStart = -1, dataLen = 0
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString('latin1', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    const start = off + 8
    if (id === 'fmt ') {
      if (size < 16 || start + size > buf.length) return null
      let format = buf.readUInt16LE(start)
      if (format === 0xfffe && size >= 40) format = buf.readUInt16LE(start + 24)
      fmt = {
        format,
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bitsPerSample: buf.readUInt16LE(start + 14),
      }
    } else if (id === 'data') {
      dataStart = start
      dataLen = Math.min(size, buf.length - start)
    }
    const step = start + size + (size & 1)
    if (step <= off) break
    off = step
  }
  if (!fmt || dataStart < 0) return null
  if (fmt.format !== 1 || fmt.channels !== 1 || fmt.sampleRate !== 16000 || fmt.bitsPerSample !== 16) return null
  const count = Math.floor(dataLen / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) samples[i] = buf.readInt16LE(dataStart + i * 2) / 32768
  return samples
}
