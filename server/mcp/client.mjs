// Small, plain MCP client (JSON-RPC 2.0) for both stdio commands and streamable HTTP servers.
// Every call is bounded by a timeout so a hanging or dead server never holds up a turn or startup.
import { spawn } from 'node:child_process'
import { mask } from '../pi/mask.mjs'

export const PROTOCOL_VERSION = '2025-03-26'
const DEFAULT_CONNECT_MS = 10_000
const DEFAULT_CALL_MS = 20_000
const MAX_LINE_BYTES = 8 * 1024 * 1024

export class AuthRequiredError extends Error {
  constructor(message, { wwwAuthenticate = '', resourceMetadataUrl = null, status = 401 } = {}) {
    super(message)
    this.name = 'AuthRequiredError'
    this.code = 'auth_required'
    this.status = status
    this.wwwAuthenticate = wwwAuthenticate
    this.resourceMetadataUrl = resourceMetadataUrl
  }
}

export function parseWwwAuthenticate(header = '') {
  const out = {}
  const str = String(header || '')
  for (const m of str.matchAll(/(\w+)="([^"]*)"/g)) out[m[1]] = m[2]
  for (const m of str.matchAll(/(\w+)=([^\s,"]+)/g)) if (!(m[1] in out)) out[m[1]] = m[2]
  return out
}

function safeError(err) {
  return mask(err?.message || String(err || 'unknown error')).slice(0, 400)
}

function withTimeout(promise, ms, label, onTimeout) {
  let timer
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      try { onTimeout?.() } catch {}
      reject(Object.assign(Error(`${label} timed out after ${ms}ms`), { code: 'timeout' }))
    }, ms)
    timer.unref?.()
    promise.then(
      v => { clearTimeout(timer); resolve(v) },
      e => { clearTimeout(timer); reject(e) },
    )
  })
}

async function listAllTools(send, timeoutMs) {
  const tools = []
  let cursor
  for (let page = 0; page < 20; page++) {
    const res = await send('tools/list', cursor ? { cursor } : {}, timeoutMs)
    if (Array.isArray(res?.tools)) tools.push(...res.tools)
    cursor = res?.nextCursor
    if (!cursor) break
  }
  return tools
}

// Stdio MCP client: newline-delimited JSON-RPC 2.0 over stdin/stdout of a child process.
export async function connectStdio({ command, args = [], env = {}, cwd, signal = null, connectTimeoutMs = DEFAULT_CONNECT_MS, callTimeoutMs = DEFAULT_CALL_MS } = {}) {
  if (typeof command !== 'string' || !command.trim()) throw Error('missing command')
  if (signal?.aborted) throw Object.assign(Error('Aborted'), { code: 'closed' })
  const child = spawn(command, Array.isArray(args) ? args.map(String) : [], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const onAbort = () => { void close() }
  signal?.addEventListener('abort', onAbort, { once: true })

  let nextId = 1, closed = false, buf = ''
  const pending = new Map()

  const failAll = err => {
    for (const [id, p] of pending) {
      pending.delete(id)
      p.reject(err)
    }
  }

  child.on('error', err => {
    closed = true
    failAll(Object.assign(Error(`Server process error: ${safeError(err)}`), { code: err.code ?? 'spawn_error' }))
  })
  child.on('exit', (code, signal) => {
    closed = true
    failAll(Object.assign(Error(`Server exited (${signal ?? code ?? 'closed'})`), { code: 'exited' }))
  })
  // Drain stderr without ever printing or storing secrets.
  child.stderr.on('data', () => {})
  child.stdin.on('error', () => {})

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buf += chunk
    if (buf.length > MAX_LINE_BYTES) {
      buf = ''
      failAll(Object.assign(Error('Server output exceeded message limit'), { code: 'oversize' }))
      try { child.kill('SIGKILL') } catch {}
      return
    }
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '').trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(Object.assign(Error(safeError(msg.error.message ?? JSON.stringify(msg.error))), { code: msg.error.code ?? 'rpc_error' }))
        else p.resolve(msg.result)
      }
    }
  })

  function send(method, params, timeoutMs = callTimeoutMs) {
    if (closed || child.exitCode !== null || child.killed) {
      return Promise.reject(Object.assign(Error('Server is not running'), { code: 'closed' }))
    }
    const id = nextId++
    const p = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) }) + '\n')
      } catch (err) {
        pending.delete(id)
        reject(Object.assign(Error(`Failed to write to server: ${safeError(err)}`), { code: 'write_error' }))
      }
    })
    return withTimeout(p, timeoutMs, `MCP ${method}`, () => { pending.delete(id) })
  }

  function notify(method, params) {
    if (closed || child.exitCode !== null || child.killed) return
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined && { params }) }) + '\n')
    } catch {}
  }

  async function close() {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', onAbort)
    failAll(Object.assign(Error('Server closed'), { code: 'closed' }))
    try { child.stdin.end() } catch {}
    if (child.exitCode === null && !child.killed) {
      try { child.kill('SIGTERM') } catch {}
      await new Promise(done => {
        const kill = setTimeout(() => { try { child.kill('SIGKILL') } catch {} done() }, 400)
        kill.unref?.()
        child.once('exit', () => { clearTimeout(kill); done() })
      })
    }
  }

  try {
    const init = await send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'blank', version: '0.1.0' },
    }, connectTimeoutMs)
    notify('notifications/initialized', {})
    const tools = await listAllTools(send, connectTimeoutMs)
    return {
      kind: 'stdio',
      serverInfo: init?.serverInfo ?? null,
      protocolVersion: init?.protocolVersion ?? PROTOCOL_VERSION,
      tools,
      alive: () => !closed && child.exitCode === null && !child.killed,
      listTools: () => listAllTools(send, callTimeoutMs),
      callTool: (name, args = {}, timeoutMs = callTimeoutMs) => send('tools/call', { name, arguments: args ?? {} }, timeoutMs),
      close,
    }
  } catch (err) {
    await close()
    throw err
  }
}

// Parse SSE stream (text/event-stream) for a JSON-RPC response matching `id`.
async function readSseResponse(res, id, signal) {
  const reader = res.body?.getReader?.()
  if (!reader) throw Error('Empty event stream')
  const decoder = new TextDecoder()
  let buf = '', dataLines = []
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason ?? Error('Request aborted')
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      if (buf.length > MAX_LINE_BYTES) throw Error('Event stream exceeded message limit')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '')
        buf = buf.slice(idx + 1)
        if (line === '') {
          if (dataLines.length) {
            const raw = dataLines.join('\n').trim()
            dataLines = []
            if (!raw || raw === '[DONE]') continue
            let msg
            try { msg = JSON.parse(raw) } catch { continue }
            if (msg && msg.id === id) return msg
          }
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
    }
    if (dataLines.length) {
      const raw = dataLines.join('\n').trim()
      try {
        const msg = JSON.parse(raw)
        if (msg && msg.id === id) return msg
      } catch {}
    }
    throw Error('Event stream ended before a response arrived')
  } finally {
    try { await reader.cancel() } catch {}
  }
}

// Streamable HTTP MCP client: POST JSON-RPC 2.0, handles JSON or SSE responses, Mcp-Session-Id, and 401 OAuth challenges.
export async function connectHttp({
  url,
  headers = {},
  getToken = null,
  refreshToken = null,
  signal = null,
  connectTimeoutMs = DEFAULT_CONNECT_MS,
  callTimeoutMs = DEFAULT_CALL_MS,
} = {}) {
  let parsed
  try { parsed = new URL(url) } catch { throw Error('invalid server address') }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw Error('server address must be http or https')
  if (signal?.aborted) throw Object.assign(Error('Aborted'), { code: 'closed' })

  let nextId = 1, sessionId = null, protocolVersion = null, closed = false
  const inFlight = new Set()
  const onAbort = () => { void close() }
  signal?.addEventListener('abort', onAbort, { once: true })

  async function post(payload, timeoutMs, { expectResponse = true, retried = false } = {}) {
    if (closed) throw Object.assign(Error('Server is closed'), { code: 'closed' })
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(Object.assign(Error(`MCP request timed out after ${timeoutMs}ms`), { code: 'timeout' })), timeoutMs)
    timer.unref?.()
    inFlight.add(ac)
    try {
      const reqHeaders = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      }
      if (protocolVersion) reqHeaders['mcp-protocol-version'] = protocolVersion
      if (sessionId) reqHeaders['mcp-session-id'] = sessionId
      const token = getToken ? await getToken() : null
      if (token && !Object.keys(reqHeaders).some(k => k.toLowerCase() === 'authorization')) {
        reqHeaders.authorization = `Bearer ${token}`
      }
      let res
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify(payload),
          signal: ac.signal,
          redirect: 'follow',
        })
      } catch (err) {
        if (ac.signal.aborted) throw ac.signal.reason ?? Object.assign(Error('MCP request timed out'), { code: 'timeout' })
        throw Object.assign(Error(`Could not reach server: ${safeError(err)}`), { code: 'unreachable' })
      }
      const sid = res.headers.get('mcp-session-id')
      if (sid) sessionId = sid

      if (res.status === 401) {
        const www = res.headers.get('www-authenticate') ?? ''
        try { await res.body?.cancel() } catch {}
        if (!retried && refreshToken) {
          const refreshed = await refreshToken().catch(() => false)
          if (refreshed) return post(payload, timeoutMs, { expectResponse, retried: true })
        }
        const parsedAuth = parseWwwAuthenticate(www)
        throw new AuthRequiredError('Sign-in is required for this server.', {
          wwwAuthenticate: www,
          resourceMetadataUrl: parsedAuth.resource_metadata ?? null,
          status: 401,
        })
      }

      if (!expectResponse && (res.status === 202 || res.status === 204)) {
        try { await res.body?.cancel() } catch {}
        return null
      }

      if (!res.ok) {
        const snippet = mask((await res.text().catch(() => '')).slice(0, 200))
        throw Object.assign(Error(`Server answered HTTP ${res.status}${snippet ? ': ' + snippet : ''}`), { code: 'http_' + res.status })
      }

      if (!expectResponse) {
        try { await res.body?.cancel() } catch {}
        return null
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase()
      let msg
      if (ct.includes('text/event-stream')) {
        msg = await readSseResponse(res, payload.id, ac.signal)
      } else {
        const text = await res.text()
        if (text.length > MAX_LINE_BYTES) throw Error('Server response exceeded message limit')
        msg = JSON.parse(text)
      }
      if (msg?.error) throw Object.assign(Error(safeError(msg.error.message ?? JSON.stringify(msg.error))), { code: msg.error.code ?? 'rpc_error' })
      return msg?.result
    } finally {
      clearTimeout(timer)
      inFlight.delete(ac)
    }
  }

  function send(method, params, timeoutMs = callTimeoutMs) {
    const id = nextId++
    return post({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) }, timeoutMs, { expectResponse: true })
  }

  async function notify(method, params, timeoutMs = connectTimeoutMs) {
    await post({ jsonrpc: '2.0', method, ...(params !== undefined && { params }) }, timeoutMs, { expectResponse: false }).catch(() => {})
  }

  async function close() {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', onAbort)
    for (const ac of inFlight) {
      try { ac.abort(Object.assign(Error('Server closed'), { code: 'closed' })) } catch {}
    }
    inFlight.clear()
    if (sessionId) {
      const sid = sessionId
      sessionId = null
      const reqHeaders = { ...headers, 'mcp-session-id': sid }
      const token = getToken ? await getToken().catch(() => null) : null
      if (token && !Object.keys(reqHeaders).some(k => k.toLowerCase() === 'authorization')) {
        reqHeaders.authorization = `Bearer ${token}`
      }
      await fetch(url, { method: 'DELETE', headers: reqHeaders, signal: AbortSignal.timeout(1500) }).catch(() => {})
    }
  }

  try {
    const init = await send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'blank', version: '0.1.0' },
    }, connectTimeoutMs)
    protocolVersion = init?.protocolVersion ?? PROTOCOL_VERSION
    await notify('notifications/initialized', {}, connectTimeoutMs)
    const tools = await listAllTools(send, connectTimeoutMs)
    return {
      kind: 'http',
      serverInfo: init?.serverInfo ?? null,
      protocolVersion,
      tools,
      alive: () => !closed,
      listTools: () => listAllTools(send, callTimeoutMs),
      callTool: (name, args = {}, timeoutMs = callTimeoutMs) => send('tools/call', { name, arguments: args ?? {} }, timeoutMs),
      close,
    }
  } catch (err) {
    await close()
    throw err
  }
}
