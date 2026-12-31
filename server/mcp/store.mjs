// Persists connected MCP servers in <home>/mcp.json (mode 0o600) and keeps all keys, tokens,
// env vars, auth headers, and secret-bearing arguments strictly apart in <home>/credentials/mcp/<id>.json (mode 0o600).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mask } from '../pi/mask.mjs'

const SECRET_FLAG = /(?:^|[-_])(?:key|token|secret|password|passwd|auth|bearer|credential|cookie|session)(?:$|[-_=])/i

function writePrivate(file, data) {
  const tmp = file + '.new'
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}

export function slugOf(name, taken = new Set()) {
  let base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28)
  if (!base || base === 'blank') base = base === 'blank' ? 'ext_blank' : 'server'
  let id = base, n = 2
  while (taken.has(id) || id === 'blank') id = `${base.slice(0, 24)}_${n++}`
  return id
}

// Strip userinfo and query parameters from an HTTP URL for display and mcp.json storage.
export function cleanHttpUrl(rawUrl) {
  const u = new URL(rawUrl)
  if (!['http:', 'https:'].includes(u.protocol)) throw Error('server address must be http or https')
  return u.origin + u.pathname
}

export function urlHasSecretPart(rawUrl) {
  const u = new URL(rawUrl)
  return Boolean(u.username || u.password || u.search || u.hash)
}

// Check whether any stdio CLI argument might contain a secret, and sanitize arguments for display.
export function argLooksSecret(arg) {
  const s = String(arg ?? '')
  if (mask(s) !== s) return true
  const eq = s.indexOf('=')
  if (eq > 0 && SECRET_FLAG.test(s.slice(0, eq)) && s.slice(eq + 1).length > 0) return true
  return false
}

export function argsHaveSecret(args = []) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i] ?? '')
    if (argLooksSecret(a)) return true
    if (a.startsWith('-') && SECRET_FLAG.test(a) && i + 1 < args.length && !String(args[i + 1]).startsWith('-')) return true
  }
  return false
}

export function sanitizeArgsForDisplay(args = []) {
  const out = []
  let redactNext = false
  for (const raw of args) {
    const s = String(raw ?? '')
    if (redactNext) {
      out.push('[redacted]')
      redactNext = false
      continue
    }
    if (s.startsWith('-') && !s.includes('=') && SECRET_FLAG.test(s)) {
      out.push(s)
      redactNext = true
      continue
    }
    const eq = s.indexOf('=')
    if (eq > 0 && SECRET_FLAG.test(s.slice(0, eq))) {
      out.push(s.slice(0, eq + 1) + '[redacted]')
      continue
    }
    out.push(mask(s))
  }
  return out
}

export function describeWhere(spec) {
  if (spec.kind === 'http') return cleanHttpUrl(spec.url)
  const parts = [spec.command, ...sanitizeArgsForDisplay(spec.args ?? [])]
  return mask(parts.join(' ')).slice(0, 240)
}

// Split a server definition into non-secret list entry (for mcp.json) and secret credentials (for credentials/mcp/<id>.json).
export function splitSecrets(entry) {
  if (entry.kind === 'http') {
    const safeUrl = cleanHttpUrl(entry.url)
    const hasHeaders = entry.headers && Object.keys(entry.headers).length > 0
    const hasUrlSecret = urlHasSecretPart(entry.url)
    const publicPart = {
      id: entry.id,
      name: entry.name,
      kind: 'http',
      url: safeUrl,
      ...(entry.source && { source: entry.source }),
      ...(entry.tools && { tools: entry.tools }),
      addedAt: entry.addedAt ?? Date.now(),
    }
    const secretPart = {
      ...(hasUrlSecret && { url: entry.url }),
      ...(hasHeaders && { headers: entry.headers }),
      ...(entry.oauth && { oauth: entry.oauth }),
    }
    return { publicPart, secretPart: Object.keys(secretPart).length ? secretPart : null }
  }

  const rawArgs = Array.isArray(entry.args) ? entry.args.map(String) : []
  const hasSecretArg = argsHaveSecret(rawArgs)
  const hasEnv = entry.env && Object.keys(entry.env).length > 0
  const publicPart = {
    id: entry.id,
    name: entry.name,
    kind: 'stdio',
    command: entry.command,
    args: hasSecretArg ? sanitizeArgsForDisplay(rawArgs) : rawArgs,
    ...(hasSecretArg && { argsInCredentials: true }),
    ...(entry.source && { source: entry.source }),
    ...(entry.tools && { tools: entry.tools }),
    addedAt: entry.addedAt ?? Date.now(),
  }
  const secretPart = {
    ...(hasSecretArg && { args: rawArgs }),
    ...(hasEnv && { env: entry.env }),
  }
  return { publicPart, secretPart: Object.keys(secretPart).length ? secretPart : null }
}

export function mcpStore(home) {
  const listFile = join(home, 'mcp.json')
  const credDir = join(home, 'credentials', 'mcp')

  function ensureCredDir() {
    mkdirSync(credDir, { recursive: true, mode: 0o700 })
    chmodSync(credDir, 0o700)
  }

  function credFile(id) {
    if (!/^[a-z0-9_]{1,40}$/.test(id)) throw Error('invalid server id')
    return join(credDir, `${id}.json`)
  }

  function list() {
    if (!existsSync(listFile)) return []
    try {
      const data = JSON.parse(readFileSync(listFile, 'utf8'))
      const arr = Array.isArray(data?.servers) ? data.servers : []
      return arr.filter(s => s && typeof s === 'object' && typeof s.id === 'string' && typeof s.name === 'string' && ['stdio', 'http'].includes(s.kind))
    } catch { return [] }
  }

  function saveList(servers) {
    writePrivate(listFile, { version: 1, servers })
  }

  function readCreds(id) {
    const f = credFile(id)
    if (!existsSync(f)) return null
    try {
      const data = JSON.parse(readFileSync(f, 'utf8'))
      return data && typeof data === 'object' ? data : null
    } catch { return null }
  }

  function writeCreds(id, creds) {
    if (!creds || !Object.keys(creds).length) {
      rmSync(credFile(id), { force: true })
      return
    }
    ensureCredDir()
    writePrivate(credFile(id), creds)
  }

  function deleteCreds(id) {
    try { rmSync(credFile(id), { force: true }) } catch {}
  }

  function upsert(entry, extraCreds = null) {
    const { publicPart, secretPart } = splitSecrets(entry)
    const mergedCreds = { ...(readCreds(entry.id) ?? {}), ...(secretPart ?? {}), ...(extraCreds ?? {}) }
    const servers = list().filter(s => s.id !== entry.id)
    servers.push(publicPart)
    saveList(servers)
    if (Object.keys(mergedCreds).length) writeCreds(entry.id, mergedCreds)
    return publicPart
  }

  function updateTools(id, tools) {
    const servers = list()
    const idx = servers.findIndex(s => s.id === id)
    if (idx < 0) return
    servers[idx] = { ...servers[idx], tools }
    saveList(servers)
  }

  function remove(id) {
    const servers = list()
    const next = servers.filter(s => s.id !== id)
    if (next.length !== servers.length) saveList(next)
    deleteCreds(id)
    return next.length !== servers.length
  }

  // Resolve runtime launch config by combining public entry with private credentials (in memory only).
  function runtimeOf(entry) {
    const creds = readCreds(entry.id) ?? {}
    if (entry.kind === 'http') {
      return {
        kind: 'http',
        url: creds.url ?? entry.url,
        headers: creds.headers ?? {},
        oauth: creds.oauth ?? null,
      }
    }
    return {
      kind: 'stdio',
      command: entry.command,
      args: entry.argsInCredentials && Array.isArray(creds.args) ? creds.args : (entry.args ?? []),
      env: creds.env ?? {},
    }
  }

  return { listFile, credDir, list, readCreds, writeCreds, deleteCreds, upsert, updateTools, remove, runtimeOf }
}
