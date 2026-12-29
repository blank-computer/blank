// Gmail, only to read. The person signs in at Google in their own browser, and Google sends the browser back here, to this
// computer. What a page sees is an address and whether it is connected. The keys stand in files only their owner can read.
//
// A mailbox is: state() → {ready, connected, who, practice}, begin(back) → the address to sign in at, finish(query), recent({days, most})
// → [{id, at, from, to, subject, text, mine}] newest first, forget(). Another kind of mail needs these and nothing more.
//
// Google wants a project of somebody's own before anyone may sign in. Its client file is <home>/credentials/google-client.json.
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const no = code => Object.assign(Error(code),{code})
const read = file => { try { return JSON.parse(readFileSync(file,'utf8')) } catch { return null } }
// Whether a file is the one Google gives for a desktop app.
export function clientOf(it) {
  const c = it?.installed
  return typeof c?.client_id === 'string' && /^[\w.-]{5,200}$/.test(c.client_id) && typeof c.client_secret === 'string' && c.client_secret.length < 200 ? {id:c.client_id,secret:c.client_secret} : null
}

// The words of a mail: the plain part where there is one, without what it answers.
const decode = data => Buffer.from(data ?? '','base64url').toString('utf8')
function part(it, type) {
  if (it?.mimeType === type && it.body?.data) return decode(it.body.data)
  for (const p of it?.parts ?? []) { const got = part(p,type); if (got) return got }
  return ''
}
const plain = html => html.replace(/<(style|script|head)\b[^]*?<\/\1>/gi,' ').replace(/<(br|\/p|\/div|\/tr|\/li)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,' ')
  .replace(/&(nbsp|amp|lt|gt|quot|#39);/g,(_,k) => ({nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"})[k])
const plainText = payload => (part(payload,'text/plain') || plain(part(payload,'text/html')))
  .replace(/[^\S\n]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
export const wordsOf = payload => (part(payload,'text/plain') || plain(part(payload,'text/html')))
  .split(/\r?\n(?=On .{5,200}wrote:\s*(?:\r?\n|$)|-{2,} ?(?:Original|Forwarded) message|From: .+\r?\nSent: )/i)[0]
  .split(/\r?\n/).filter(l => !/^\s*>/.test(l)).join('\n').replace(/https?:\/\/\S{60,}/g,'(link)').replace(/[^\S\n]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{3,}/g,'\n\n').trim()

export function gmail(home, {stand = process.env.BLANK_GOOGLE, now = Date.now} = {}) {
  const at = stand ? {auth:stand + '/auth',token:stand + '/token',revoke:stand + '/revoke',api:stand + '/gmail/v1/users/me'}
    : {auth:'https://accounts.google.com/o/oauth2/v2/auth',token:'https://oauth2.googleapis.com/token',revoke:'https://oauth2.googleapis.com/revoke',api:'https://gmail.googleapis.com/gmail/v1/users/me'}
  const dir = join(home,'credentials'), file = join(dir,'gmail'), client = join(dir,'google-client.json')
  let own = read(file), access = null
  const waiting = new Map()
  function keep(to, it) {
    mkdirSync(dir,{recursive:true,mode:0o700}); chmodSync(dir,0o700)
    writeFileSync(to + '.new',JSON.stringify(it),{mode:0o600}); renameSync(to + '.new',to)
  }
  const app = () => clientOf(read(client))
  async function post(to, form) {
    let res
    try { res = await fetch(to,{method:'POST',body:new URLSearchParams(form),signal:AbortSignal.timeout(20000)}) } catch { throw no('unreachable') }
    const said = await res.json().catch(() => ({}))
    // What Google writes may hold an address or a key: only its code goes on.
    if (!res.ok) throw no(said.error === 'invalid_grant' ? 'ended' : said.error === 'invalid_client' ? 'client' : 'down')
    return said
  }
  async function token() {
    if (access && access.until > now() + 60_000) return access.key
    const c = app()
    if (!own) throw no('ended')
    if (!c) throw no('client')
    let got
    try { got = await post(at.token,{client_id:c.id,client_secret:c.secret,refresh_token:own.refresh,grant_type:'refresh_token'}) }
    // A sign-in Google has ended is not a connection any more, and must not be shown as one.
    catch (error) { if (error.code === 'ended') drop(); throw error }
    access = {key:got.access_token,until:now() + (got.expires_in ?? 3600) * 1000}
    return access.key
  }
  async function get(path, key) {
    for (let i = 0; ; i++) {
      let res
      try { res = await fetch(at.api + path,{headers:{authorization:'Bearer ' + (key ?? await token())},signal:AbortSignal.timeout(20000)}) } catch (error) { throw error.code && isNaN(error.code) && /^[a-z]+$/.test(error.code) ? error : no('unreachable') }
      if (res.ok) return res.json()
      if (res.status === 401 && !key && !i) { access = null; continue }
      if ((res.status === 429 || res.status >= 500) && i < 3) { await new Promise(done => setTimeout(done,500 * 2 ** i)); continue }
      const why = JSON.stringify(await res.json().catch(() => ''))
      throw no(/SERVICE_DISABLED|accessNotConfigured/.test(why) ? 'api' : res.status === 404 ? 'missing' : res.status === 403 ? 'scope' : res.status === 401 ? 'ended' : 'down')
    }
  }
  function drop() { own = access = null; rmSync(file,{force:true}) }

  return {
    state:() => ({ready:Boolean(app()),connected:Boolean(own),who:own?.who ?? null,practice:Boolean(stand)}),
    // The file as Google gave it.
    client(it) { if (!clientOf(it)) throw no('client'); keep(client,it) },
    begin(back) {
      const c = app()
      if (!c) throw no('client')
      const state = randomBytes(24).toString('base64url'), proof = randomBytes(48).toString('base64url')
      for (const [k,w] of waiting) if (now() - w.at > 600_000) waiting.delete(k)
      waiting.set(state,{proof,back,at:now()})
      return at.auth + '?' + new URLSearchParams({client_id:c.id,redirect_uri:back,response_type:'code',scope:SCOPE,state,access_type:'offline',prompt:'consent',
        code_challenge:createHash('sha256').update(proof).digest('base64url'),code_challenge_method:'S256'})
    },
    // Only an answer to a sign-in begun here, once. It is connected when the mailbox itself has answered.
    async finish(query) {
      const mine = waiting.get(query.get('state')), c = app()
      waiting.delete(query.get('state'))
      if (!mine || now() - mine.at > 600_000 || !c) throw no('stale')
      if (query.get('error')) throw no(query.get('error') === 'access_denied' ? 'denied' : 'down')
      const got = await post(at.token,{client_id:c.id,client_secret:c.secret,code:query.get('code') ?? '',code_verifier:mine.proof,redirect_uri:mine.back,grant_type:'authorization_code'})
      if (!String(got.scope ?? '').split(' ').includes(SCOPE)) throw no('scope')
      if (!got.refresh_token) throw no('down')
      const {emailAddress:who} = await get('/profile',got.access_token)
      if (typeof who !== 'string') throw no('down')
      own = {refresh:got.refresh_token,who}
      keep(file,own)
      access = {key:got.access_token,until:now() + (got.expires_in ?? 3600) * 1000}
      return who
    },
    async recent({days = 120, most = 150} = {}) {
      const ids = []
      for (let page = ''; ids.length < most;) {
        const got = await get('/messages?' + new URLSearchParams({q:`newer_than:${days}d -category:promotions -category:social`,maxResults:String(Math.min(100,most - ids.length)),...(page && {pageToken:page})}))
        ids.push(...(got.messages ?? []).map(m => m.id))
        if (!(page = got.nextPageToken)) break
      }
      const out = []
      for (let i = 0; i < ids.length; i += 8) out.push(...await Promise.all(ids.slice(i,i + 8).map(async id => {
        const m = await get(`/messages/${encodeURIComponent(id)}?format=full`), head = name => m.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? ''
        return {id,at:Number(m.internalDate) || 0,from:head('from'),to:head('to'),subject:head('subject'),text:wordsOf(m.payload),mine:(m.labelIds ?? []).includes('SENT'),
          bulk:Boolean(head('list-unsubscribe'))}
      })))
      return out.sort((a,b) => b.at - a.at)
    },
    async inbox({most = 30} = {}) {
      const ids = []
      for (let page = ''; ids.length < most;) {
        const got = await get('/messages?' + new URLSearchParams({labelIds:'INBOX',maxResults:String(Math.min(100,most - ids.length)),...(page && {pageToken:page})}))
        ids.push(...(got.messages ?? []).map(m => m.id))
        if (!(page = got.nextPageToken)) break
      }
      const out = []
      for (let i = 0; i < ids.length; i += 8) out.push(...await Promise.all(ids.slice(i,i + 8).map(async id => {
        const m = await get(`/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)
        const labels = m.labelIds ?? [], head = name => m.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? ''
        if (labels.length && !labels.includes('INBOX')) return null
        return {id,from:head('from'),subject:head('subject'),date:Number(m.internalDate) || 0,unread:labels.includes('UNREAD')}
      })))
      return out.filter(Boolean).sort((a,b) => b.date - a.date)
    },
    async message(id) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw no('missing')
      const m = await get(`/messages/${encodeURIComponent(id)}?format=full`), head = name => m.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? ''
      return {id,from:head('from'),to:head('to'),subject:head('subject'),date:Number(m.internalDate) || 0,unread:(m.labelIds ?? []).includes('UNREAD'),
        text:wordsOf(m.payload) || plainText(m.payload)}
    },
    // Told to Google too, so that nothing is left open there. Here it is gone whether Google answers or not.
    async forget() {
      const key = own?.refresh
      drop()
      if (key) await post(at.revoke,{token:key}).catch(() => {})
    },
  }
}
