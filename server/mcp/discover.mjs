// Discovers MCP servers already set up in Claude Code, Codex, or Antigravity on this computer.
// Public listing returns NAME (and source app) only. Keys, tokens, env vars, and headers are never returned in listings.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const MCP_SOURCES = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
}

function readJson(file) {
  if (!existsSync(file)) return null
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return data && typeof data === 'object' ? data : null
  } catch { return null }
}

// Small, safe parser for Codex config.toml [mcp_servers.*] sections (strings, arrays, inline tables, booleans).
function splitTop(str, sep = ',') {
  const parts = []
  let cur = '', quote = null, esc = false, depth = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (quote) {
      cur += ch
      if (esc) { esc = false; continue }
      if (quote === '"' && ch === '\\') { esc = true; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '[' || ch === '{') { depth++; cur += ch; continue }
    if (ch === ']' || ch === '}') { depth--; cur += ch; continue }
    if (depth === 0 && ch === sep) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur.trim() || parts.length) parts.push(cur)
  return parts
}

function stripComment(line) {
  let quote = null, esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (esc) { esc = false; continue }
      if (quote === '"' && ch === '\\') { esc = true; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '#') return line.slice(0, i)
  }
  return line
}

function parseTomlValue(raw) {
  const s = raw.trim()
  if (!s) return undefined
  if (s === 'true') return true
  if (s === 'false') return false
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch { return s.slice(1, -1) }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return []
    return splitTop(inner, ',').map(p => parseTomlValue(p)).filter(v => v !== undefined)
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim()
    const obj = {}
    if (!inner) return obj
    for (const pair of splitTop(inner, ',')) {
      const eq = pair.indexOf('=')
      if (eq < 0) continue
      const k = parseTomlKey(pair.slice(0, eq))
      const v = parseTomlValue(pair.slice(eq + 1))
      if (k && v !== undefined) obj[k] = v
    }
    return obj
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s)
  return s
}

function parseTomlKey(raw) {
  const s = raw.trim()
  if (!s) return ''
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch { return s.slice(1, -1) }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  return s
}

function splitSectionPath(header) {
  const parts = []
  let cur = '', quote = null, esc = false
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]
    if (quote) {
      cur += ch
      if (esc) { esc = false; continue }
      if (quote === '"' && ch === '\\') { esc = true; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '.') { parts.push(parseTomlKey(cur)); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) parts.push(parseTomlKey(cur))
  return parts.filter(Boolean)
}

export function parseCodexMcpToml(raw) {
  const servers = {}
  let current = null // { name, sub }
  for (const rawLine of String(raw || '').split('\n')) {
    const line = stripComment(rawLine).trim()
    if (!line) continue
    if (line.startsWith('[') && line.endsWith(']') && !line.startsWith('[[')) {
      const path = splitSectionPath(line.slice(1, -1).trim())
      if (path[0] === 'mcp_servers' && path[1]) {
        const name = path[1]
        servers[name] ??= {}
        current = { name, sub: path.slice(2) }
      } else {
        current = null
      }
      continue
    }
    if (!current) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = parseTomlKey(line.slice(0, eq))
    const val = parseTomlValue(line.slice(eq + 1))
    if (!key || val === undefined) continue
    let target = servers[current.name]
    for (const part of current.sub) {
      if (!target[part] || typeof target[part] !== 'object' || Array.isArray(target[part])) target[part] = {}
      target = target[part]
    }
    target[key] = val
  }
  return servers
}

function stringMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    if (typeof k === 'string' && k && (typeof v === 'string' || typeof v === 'number')) out[k] = String(v)
  }
  return out
}

function normalizeServer(name, raw, source, env) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.disabled === true || raw.enabled === false) return null
  const cleanName = String(name || '').trim()
  if (!cleanName || cleanName.length > 100) return null

  const url = typeof raw.url === 'string' && raw.url.trim()
    ? raw.url.trim()
    : typeof raw.serverUrl === 'string' && raw.serverUrl.trim()
      ? raw.serverUrl.trim()
      : typeof raw.httpUrl === 'string' && raw.httpUrl.trim()
        ? raw.httpUrl.trim()
        : null

  if (url) {
    let parsed
    try { parsed = new URL(url) } catch { return null }
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    const headers = { ...stringMap(raw.headers), ...stringMap(raw.http_headers) }
    if (typeof raw.bearer_token_env_var === 'string' && env?.[raw.bearer_token_env_var]) {
      headers.Authorization = `Bearer ${env[raw.bearer_token_env_var]}`
    }
    if (raw.env_http_headers && typeof raw.env_http_headers === 'object') {
      for (const [hdr, envName] of Object.entries(raw.env_http_headers)) {
        if (typeof envName === 'string' && env?.[envName]) headers[hdr] = String(env[envName])
      }
    }
    return {
      name: cleanName,
      source,
      sourceName: MCP_SOURCES[source] ?? source,
      kind: 'http',
      url,
      headers,
    }
  }

  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (!command) return null
  const args = Array.isArray(raw.args) ? raw.args.filter(a => typeof a === 'string' || typeof a === 'number').map(String) : []
  const serverEnv = stringMap(raw.env)
  return {
    name: cleanName,
    source,
    sourceName: MCP_SOURCES[source] ?? source,
    kind: 'stdio',
    command,
    args,
    env: serverEnv,
  }
}

function collectFromJson(file, source, env, out) {
  const data = readJson(file)
  if (!data) return
  const map = data.mcpServers ?? data.mcp_servers
  if (!map || typeof map !== 'object' || Array.isArray(map)) return
  for (const [name, raw] of Object.entries(map)) {
    const entry = normalizeServer(name, raw, source, env)
    if (entry) out.push(entry)
  }
}

function readAllRaw({ from = homedir(), env = process.env } = {}) {
  const found = []

  // 1. Claude Code: ~/.claude.json, $CLAUDE_CONFIG_DIR/settings.json, $CLAUDE_CONFIG_DIR/mcp.json
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(from, '.claude')
  for (const file of [join(from, '.claude.json'), join(claudeDir, 'settings.json'), join(claudeDir, 'mcp.json')]) {
    collectFromJson(file, 'claude', env, found)
  }

  // 2. Codex: $CODEX_HOME/config.toml, $CODEX_HOME/mcp.json
  const codexDir = env.CODEX_HOME || join(from, '.codex')
  const codexToml = join(codexDir, 'config.toml')
  if (existsSync(codexToml)) {
    try {
      const parsed = parseCodexMcpToml(readFileSync(codexToml, 'utf8'))
      for (const [name, raw] of Object.entries(parsed)) {
        const entry = normalizeServer(name, raw, 'codex', env)
        if (entry) found.push(entry)
      }
    } catch {}
  }
  collectFromJson(join(codexDir, 'mcp.json'), 'codex', env, found)

  // 3. Antigravity: ~/.gemini/antigravity/mcp_config.json, ~/.gemini/antigravity-cli/mcp_config.json, ~/.gemini/settings.json
  for (const file of [
    join(from, '.gemini/antigravity/mcp_config.json'),
    join(from, '.gemini/antigravity-cli/mcp_config.json'),
    join(from, '.gemini/antigravity/mcp.json'),
    join(from, '.gemini/antigravity-cli/mcp.json'),
    join(from, '.gemini/settings.json'),
  ]) {
    collectFromJson(file, 'antigravity', env, found)
  }

  // Deduplicate by (source, lowercase name), keeping first seen.
  const seen = new Set()
  const unique = []
  for (const entry of found) {
    const key = `${entry.source}:${entry.name.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(entry)
  }
  return unique
}

// Public listing: NAME (and source app) ONLY — never keys, tokens, commands, URLs, args, env, or headers.
export function discoverMcpNames(opts = {}) {
  return readAllRaw(opts).map(({ name, source, sourceName }) => ({ name, source, sourceName }))
}

// Internal resolution: reads full config directly from disk when the person asks to connect a found server.
export function resolveDiscoveredMcp(name, source = null, opts = {}) {
  const want = String(name || '').trim().toLowerCase()
  if (!want) return null
  const wantSource = source ? String(source).trim().toLowerCase() : null
  const all = readAllRaw(opts)
  const matches = all.filter(it =>
    it.name.toLowerCase() === want &&
    (!wantSource || it.source === wantSource || it.sourceName.toLowerCase() === wantSource)
  )
  return matches[0] ?? null
}
