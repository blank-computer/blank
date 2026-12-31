// MCP OAuth 2.1 + PKCE (S256) discovery, dynamic registration, browser sign-in, and token refresh.
// Tokens and client secrets are returned to the caller for storage in credentials/mcp/<id>.json, never logged.
import { createHash, randomBytes } from 'node:crypto'

const FETCH_TIMEOUT_MS = 10_000
const STATE_TTL_MS = 600_000

const no = (code, message = code) => Object.assign(Error(message), { code })

async function fetchJson(url, init = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  let res
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    throw no('unreachable', 'Could not reach the sign-in server.')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || typeof data !== 'object') {
    throw no(data?.error || 'down', `Sign-in server returned HTTP ${res.status}.`)
  }
  return data
}

function validHttpUrl(value) {
  try {
    const u = new URL(value)
    return ['http:', 'https:'].includes(u.protocol) ? u.href : null
  } catch { return null }
}

// Discover Protected Resource Metadata (RFC 9728) and Authorization Server Metadata (RFC 8414).
export async function discoverOAuth(serverUrl, { resourceMetadataUrl = null, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const target = new URL(serverUrl)
  const resource = target.origin + target.pathname

  // 1. Protected resource metadata -> find authorization server.
  const prmCandidates = []
  if (resourceMetadataUrl && validHttpUrl(resourceMetadataUrl)) prmCandidates.push(resourceMetadataUrl)
  const pathSuffix = target.pathname && target.pathname !== '/' ? target.pathname.replace(/\/$/, '') : ''
  if (pathSuffix) prmCandidates.push(`${target.origin}/.well-known/oauth-protected-resource${pathSuffix}`)
  prmCandidates.push(`${target.origin}/.well-known/oauth-protected-resource`)

  let resourceMeta = null
  for (const candidate of prmCandidates) {
    resourceMeta = await fetchJson(candidate, {}, timeoutMs).catch(() => null)
    if (resourceMeta?.authorization_servers?.length) break
  }

  const authServer = validHttpUrl(resourceMeta?.authorization_servers?.[0]) ?? target.origin
  const authUrl = new URL(authServer)
  const authPath = authUrl.pathname && authUrl.pathname !== '/' ? authUrl.pathname.replace(/\/$/, '') : ''

  // 2. Authorization server metadata (RFC 8414 / OIDC discovery).
  const asmCandidates = [
    ...(authPath ? [`${authUrl.origin}/.well-known/oauth-authorization-server${authPath}`] : []),
    `${authUrl.origin}/.well-known/oauth-authorization-server`,
    ...(authPath ? [`${authUrl.origin}/.well-known/openid-configuration${authPath}`] : []),
    `${authUrl.origin}/.well-known/openid-configuration`,
  ]

  let authMeta = null
  for (const candidate of asmCandidates) {
    authMeta = await fetchJson(candidate, {}, timeoutMs).catch(() => null)
    if (authMeta?.authorization_endpoint && authMeta?.token_endpoint) break
  }

  if (!authMeta?.authorization_endpoint || !authMeta?.token_endpoint) {
    throw no('oauth_discovery', 'This server asked for sign-in, but did not publish OAuth endpoints.')
  }

  const authorizationEndpoint = validHttpUrl(authMeta.authorization_endpoint)
  const tokenEndpoint = validHttpUrl(authMeta.token_endpoint)
  const registrationEndpoint = authMeta.registration_endpoint ? validHttpUrl(authMeta.registration_endpoint) : null
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw no('oauth_discovery', 'The server published invalid OAuth addresses.')
  }

  const scopes = Array.isArray(resourceMeta?.scopes_supported) && resourceMeta.scopes_supported.length
    ? resourceMeta.scopes_supported
    : Array.isArray(authMeta.scopes_supported) ? authMeta.scopes_supported : []

  return {
    resource,
    authServer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    scopes,
  }
}

// Dynamic Client Registration (RFC 7591) when no client_id is configured yet.
export async function registerClient(meta, redirectUri, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (!meta.registrationEndpoint) throw no('no_client', 'This server needs a pre-registered OAuth client.')
  const reg = await fetchJson(meta.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'blank',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  }, timeoutMs)
  if (typeof reg.client_id !== 'string' || !reg.client_id) {
    throw no('registration', 'OAuth client registration did not return a client_id.')
  }
  return {
    clientId: reg.client_id,
    ...(typeof reg.client_secret === 'string' && reg.client_secret ? { clientSecret: reg.client_secret } : {}),
  }
}

// Manage pending browser PKCE flows and token exchange/refresh.
export function oauthBroker({ now = Date.now, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const waiting = new Map()

  function prune() {
    const t = now()
    for (const [state, entry] of waiting) {
      if (t - entry.at > STATE_TTL_MS) waiting.delete(state)
    }
  }

  async function begin({ pendingId, serverId, meta, redirectUri, clientId, clientSecret, scope }) {
    prune()
    let cid = clientId, csec = clientSecret
    if (!cid) {
      const reg = await registerClient(meta, redirectUri, { timeoutMs })
      cid = reg.clientId
      csec = reg.clientSecret
    }
    const state = randomBytes(24).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    waiting.set(state, {
      pendingId,
      serverId,
      verifier,
      redirectUri,
      clientId: cid,
      clientSecret: csec,
      tokenEndpoint: meta.tokenEndpoint,
      resource: meta.resource,
      at: now(),
    })
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: cid,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: meta.resource,
    })
    const chosenScope = scope ?? (meta.scopes?.length ? meta.scopes.join(' ') : '')
    if (chosenScope) params.set('scope', chosenScope)
    return {
      url: `${meta.authorizationEndpoint}${meta.authorizationEndpoint.includes('?') ? '&' : '?'}${params}`,
      state,
    }
  }

  async function finish(query) {
    prune()
    const state = query.get('state') ?? ''
    const mine = waiting.get(state)
    waiting.delete(state)
    if (!mine || now() - mine.at > STATE_TTL_MS) throw no('stale', 'That sign-in link was too old.')
    if (query.get('error')) {
      const err = query.get('error')
      throw no(err === 'access_denied' ? 'denied' : 'down', err === 'access_denied' ? 'You said no at sign-in.' : 'Sign-in did not complete.')
    }
    const code = query.get('code') ?? ''
    if (!code) throw no('down', 'Sign-in returned no code.')
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: mine.redirectUri,
      client_id: mine.clientId,
      code_verifier: mine.verifier,
      resource: mine.resource,
    })
    if (mine.clientSecret) form.set('client_secret', mine.clientSecret)
    const got = await fetchJson(mine.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
    }, timeoutMs)
    if (typeof got.access_token !== 'string' || !got.access_token) {
      throw no('down', 'Sign-in did not return an access token.')
    }
    const expiresAt = Number.isFinite(Number(got.expires_in)) ? now() + Number(got.expires_in) * 1000 : null
    return {
      pendingId: mine.pendingId,
      serverId: mine.serverId,
      oauth: {
        accessToken: got.access_token,
        ...(typeof got.refresh_token === 'string' && got.refresh_token ? { refreshToken: got.refresh_token } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        tokenEndpoint: mine.tokenEndpoint,
        clientId: mine.clientId,
        ...(mine.clientSecret ? { clientSecret: mine.clientSecret } : {}),
        resource: mine.resource,
      },
    }
  }

  async function refresh(oauth) {
    if (!oauth?.refreshToken || !oauth?.tokenEndpoint || !oauth?.clientId) return null
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: oauth.refreshToken,
      client_id: oauth.clientId,
      ...(oauth.resource && { resource: oauth.resource }),
    })
    if (oauth.clientSecret) form.set('client_secret', oauth.clientSecret)
    const got = await fetchJson(oauth.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
    }, timeoutMs)
    if (typeof got.access_token !== 'string' || !got.access_token) return null
    const expiresAt = Number.isFinite(Number(got.expires_in)) ? now() + Number(got.expires_in) * 1000 : null
    return {
      ...oauth,
      accessToken: got.access_token,
      ...(typeof got.refresh_token === 'string' && got.refresh_token ? { refreshToken: got.refresh_token } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    }
  }

  return { begin, finish, refresh }
}
