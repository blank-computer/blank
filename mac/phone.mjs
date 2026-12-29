// A phone reaches this blank over Tailscale, at a private https address: one entry in this Mac's `serve`, for the devices of
// that tailnet only. Its port is never one that Funnel can open to the internet (443, 8443, 10000).
// Tailscale's own service on this Mac is asked directly, with the proof it leaves for administrators in /Library/Tailscale.
// So it does not matter in whose account the Tailscale app is open. Every change carries the ETag of what was read.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { qrcode } from './qrcode.mjs'

const dir = process.env.BLANK_TAILSCALE || '/Library/Tailscale', app = '/Applications/Tailscale.app'
const again = ' Then start "Connect a phone" again.'
const say = {
  absent:'Tailscale is not on this Mac. Get it from tailscale.com/download and sign in.' + again,
  store:'This Mac has the Tailscale from the App Store, which this cannot use. Replace it with the one from tailscale.com/download.' + again,
  closed:'Tailscale is not running. Open Tailscale in the Applications folder of this Mac, and allow what it asks. Wait until it says it is connected.' + again,
  admin:'Tailscale takes this only from an administrator of this Mac, and this account is not one.',
  Stopped:'Tailscale is switched off. Open Tailscale in the Applications folder of this Mac and switch it on.' + again,
  NeedsLogin:'Tailscale is signed out. Open Tailscale in the Applications folder and sign in.' + again,
  NeedsMachineAuth:'This Mac still has to be approved in Tailscale, by the person whose network it is.' + again,
  InUseOtherUser:'Tailscale is in use by another account on this Mac. Quit it there, then open it here.' + again,
  https:'Tailscale gives this Mac no https address yet. The person whose network it is switches on MagicDNS and HTTPS Certificates, at login.tailscale.com/admin/dns.' + again,
}
const refused = async res => Error(`Tailscale refused: ${(await res.text()).trim().slice(0,300) || res.status}`)

async function call(path, options = {}) {
  let port, token
  try { port = Number(readlinkSync(join(dir,'ipnport'))) }
  catch { throw Error(!existsSync(app) ? say.absent : existsSync(join(app,'Contents/_MASReceipt')) ? say.store : say.closed) }
  try { token = readFileSync(join(dir,'sameuserproof-' + port),'utf8').trim() }
  catch (error) { throw Error(error.code === 'EACCES' ? say.admin : say.closed) }
  try {
    return await fetch(`http://127.0.0.1:${port}/localapi/v0/${path}`,{...options,redirect:'error',signal:AbortSignal.timeout(10_000),
      headers:{...options.headers,authorization:'Basic ' + Buffer.from(':' + token).toString('base64')}})
  } catch { throw Error(say.closed) }
}

// The https name of this Mac, or in plain words what is missing.
export async function name(tries = 20) {
  for (;;) {
    const res = await call('status?peers=false')
    if (!res.ok) throw await refused(res)
    const {BackendState:state,CertDomains:names} = await res.json()
    if (state === 'Running') {
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(names?.[0] ?? '')) throw Error(say.https)
      return names[0]
    }
    if (Object.hasOwn(say,state)) throw Error(say[state])
    if (!tries--) throw Error(say.closed)
    await wait(500)
  }
}

async function change(edit) {
  for (let tries = 0; tries < 5; tries++) {
    const read = await call('serve-config')
    if (!read.ok) throw await refused(read)
    const config = await read.json() ?? {}
    if (edit(config) === false) return
    const sent = await call('serve-config',{method:'POST',body:JSON.stringify(config),headers:{'if-match':read.headers.get('etag') ?? ''}})
    if (sent.ok) return
    if (sent.status !== 412) throw await refused(sent) // 412: somebody else changed it meanwhile
  }
  throw Error('Tailscale is being changed by something else.' + again)
}
const at = origin => new URL(origin).host
const only = (config,host,target) => {
  const paths = config.Web?.[host]?.Handlers ?? {}
  return Object.keys(paths).length === 1 && paths['/']?.Proxy === target
}
const taken = (config,port) => [config,...Object.values(config.Foreground ?? {})]
  .some(c => c.TCP?.[port] || Object.keys(c.Web ?? {}).some(host => host.endsWith(':' + port)))
function drop(config,host) {
  for (const [part,key] of [['TCP',host.split(':')[1]],['Web',host],['AllowFunnel',host]]) {
    delete config[part]?.[key]
    if (config[part] && !Object.keys(config[part]).length) delete config[part]
  }
}

// `kept` is what this blank wrote down last time, {origin,target}. The address stays the same as long as it can: the phone knows it.
export async function point(kept, name, target, first) {
  let now
  await change(config => {
    const mine = Object.keys(config.Web ?? {}).filter(host => only(config,host,target) || kept && host === at(kept.origin) && only(config,host,kept.target))
    const old = kept && at(kept.origin), wanted = old && name + ':' + old.split(':')[1]
    const here = mine.find(host => host === wanted) ?? mine.find(host => host.startsWith(name + ':') && host !== old)
    if (here && mine.length === 1 && only(config,here,target) && !config.AllowFunnel?.[here]) { now = {origin:'https://' + here,target}; return false }
    for (const host of mine) drop(config,host)
    let port = Number((here ?? wanted)?.split(':')[1]) || first
    if (taken(config,port)) for (port = first; taken(config,port); port++);
    const host = name + ':' + port;
    (config.TCP ??= {})[port] = {HTTPS:true};
    (config.Web ??= {})[host] = {Handlers:{'/':{Proxy:target}}}
    now = {origin:'https://' + host,target}
  })
  return now
}
// Only the entry written down, and only while it still leads to this blank.
export const unpoint = kept => change(config => { if (!only(config,at(kept.origin),kept.target)) return false; drop(config,at(kept.origin)) })

function drawn(text) {
  const code = qrcode(0,'M'); code.addData(text); code.make()
  const n = code.getModuleCount(), dark = []
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y,x)) dark.push(`M${x + 4} ${y + 4}h1v1h-1z`)
  return `<svg viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h${n + 8}v${n + 8}H0z"/><path d="${dark.join('')}"/></svg>`
}
export const forApp = link => 'blank://pair?link=' + encodeURIComponent(link)
export const page = (app,safari,called = 'blank') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect a phone · ${called.replaceAll('&','&amp;')}</title><link rel="icon" href="data:,">
<style>
*{box-sizing:border-box;margin:0}[hidden]{display:none!important}
body{min-height:100svh;display:grid;place-content:center;padding:16px;background:#F5F4F4;color:#121212;font:17px/1.45 system-ui,sans-serif}
main{width:min(420px,100vw - 32px);padding:30px;border-radius:36px;background:#fff;box-shadow:0 0 0 .5px rgb(30 26 27/.1),0 14px 30px -10px rgb(30 26 27/.24)}
h1{font-size:30px;line-height:1.1;font-weight:600;letter-spacing:-.02em}svg{display:block;width:100%;height:auto;margin:14px 0}
nav{display:flex;gap:6px;margin-top:20px;padding:5px;border-radius:25px;background:#ECEAE9}
button{flex:1;height:40px;border:0;border-radius:20px;background:none;color:inherit;font:inherit;font-weight:500}button[aria-pressed=true]{background:#121212;color:#fff}
:focus-visible{outline:2px solid #121212;outline-offset:2px}
</style>
<main><h1>Scan with the iPhone</h1><div id="codes"><nav><button aria-pressed="true">${called.replaceAll('&','&amp;')} app</button><button aria-pressed="false">Safari</button></nav>
<div class="code">${drawn(app)}</div><div class="code" hidden>${drawn(safari)}</div><p>The phone needs Tailscale, signed in and switched on. This code works once.</p></div></main>
<script>
const buttons = [...document.querySelectorAll('button')], codes = document.querySelectorAll('.code')
buttons.forEach((b,i) => { b.onclick = () => buttons.forEach((x,j) => { x.setAttribute('aria-pressed',i === j); codes[j].hidden = i !== j }) })
function end(text) { document.querySelector('h1').textContent = text; document.querySelector('#codes').remove(); clearInterval(timer) }
const timer = setInterval(async () => {
  try { if ((await (await fetch(location.pathname + '/used')).json()).used) end('The phone is connected.') }
  catch { end('This code is closed. Start “Connect a phone” again for a new one.') }
},1500)
</script></html>`

// Shows the page at an address nobody else on this Mac can guess. `used()` says whether a phone has taken a link.
export async function show(html, used) {
  const path = '/' + randomBytes(24).toString('hex')
  const server = createServer((req,res) => {
    const own = req.headers.host === '127.0.0.1:' + server.address()?.port
    res.setHeader('Cache-Control','no-store'); res.setHeader('Referrer-Policy','no-referrer'); res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'")
    if (own && req.url === path) return res.setHeader('Content-Type','text/html; charset=utf-8').end(html)
    if (own && req.url === path + '/used') return res.setHeader('Content-Type','application/json').end(JSON.stringify({used:used()}))
    res.writeHead(404).end()
  })
  await new Promise((done,no) => server.once('error',no).listen(0,'127.0.0.1',done))
  return {url:`http://127.0.0.1:${server.address().port}${path}`,close() { server.close(); server.closeAllConnections() }}
}
