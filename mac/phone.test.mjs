// The address for a phone: one entry of its own in Tailscale's serve, and plain words when Tailscale does not give it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(),'phone-')), NAME = 'mac.example.ts.net'
process.env.BLANK_TAILSCALE = dir
const { forApp, name, page, phoneStatusSvg, point, qrCard, savedOrigin, show, unpoint } = await import('./phone.mjs')
const { readDrawing } = await import('../core/drawing.mjs')
let config = null, version = 0, state = {}, before = () => {}, refuse, writes = 0
const service = createServer(async (req,res) => {
  assert.equal(req.headers.authorization,'Basic ' + Buffer.from(':word').toString('base64'))
  assert.ok(!req.headers.origin && !req.headers.referer)
  if (req.url.startsWith('/localapi/v0/status')) return res.end(JSON.stringify(state))
  if (req.method === 'GET') return res.setHeader('etag','v' + version).end(JSON.stringify(config))
  let text = ''; for await (const part of req) text += part
  before(); before = () => {}
  if (refuse) return res.writeHead(403).end(refuse)
  if (req.headers['if-match'] !== 'v' + version) return res.writeHead(412).end()
  config = JSON.parse(text); version++; writes++; res.end()
}).listen(0,'127.0.0.1')
await once(service,'listening')
symlinkSync(String(service.address().port),join(dir,'ipnport'))
const proof = join(dir,'sameuserproof-' + service.address().port)
writeFileSync(proof,'word\n')
test.after(() => { service.close(); service.closeAllConnections(); rmSync(dir,{recursive:true,force:true}) })

const theirs = () => ({TCP:{443:{HTTPS:true},17502:{HTTPS:true}},Web:{[NAME + ':443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:3000'}}},[NAME + ':17502']:{Handlers:{'/':{Proxy:'http://127.0.0.1:4000'}}}},AllowFunnel:{[NAME + ':443']:true},Later:{x:1}})
const A = 'http://127.0.0.1:17502', B = 'http://127.0.0.1:17503'

test('one entry is made, kept, moved with the port, and only that one is taken away',async () => {
  config = theirs()
  const one = await point(null,NAME,A,17502)
  assert.deepEqual(one,{origin:`https://${NAME}:17503`,target:A},'a port that is taken is left alone')
  const count = writes
  assert.deepEqual(await point(one,NAME,A,17502),one); assert.deepEqual(await point(null,NAME,A,17502),one)
  assert.equal(writes,count,'nothing is written when nothing changes')
  const two = await point(one,NAME,B,17502)
  assert.deepEqual(two,{origin:one.origin,target:B},'the phone keeps its address')
  const renamed = await point(two,'new.example.ts.net',B,17502)
  assert.equal(renamed.origin,'https://new.example.ts.net:17503')
  await unpoint(renamed)
  assert.deepEqual(config,theirs())
  await unpoint(renamed); assert.deepEqual(config,theirs())
  config = null; await unpoint(await point(null,NAME,A,17502)); assert.deepEqual(config,{})
})
test('an entry that became somebody else’s stays',async () => {
  config = null
  const one = await point(null,NAME,A,17502)
  config.Web[NAME + ':17502'].Handlers['/'].Proxy = 'http://127.0.0.1:9'
  const now = structuredClone(config)
  await unpoint(one); assert.deepEqual(config,now)
  assert.equal((await point(one,NAME,A,17502)).origin,`https://${NAME}:17503`)
  assert.equal(config.Web[NAME + ':17502'].Handlers['/'].Proxy,'http://127.0.0.1:9')
})
test('it is never open to the internet, and a change of somebody else in between is kept',async () => {
  config = null
  const one = await point(null,NAME,A,17502)
  config.AllowFunnel = {[NAME + ':17502']:true}; version++
  await point(one,NAME,A,17502); assert.equal(config.AllowFunnel,undefined)
  config = null; version++
  before = () => { config = {TCP:{5000:{HTTPS:true}}}; version++ }
  await point(null,NAME,A,17502)
  assert.deepEqual(Object.keys(config.TCP),['5000','17502'])
})
test('what is missing is said in plain words',async () => {
  state = {BackendState:'Running',CertDomains:[NAME]}; assert.equal(await name(),NAME)
  for (const [given,words] of [[{BackendState:'Running',CertDomains:null},/no https address/],[{BackendState:'NeedsLogin'},/signed out/],[{BackendState:'Stopped'},/switched off/],[{BackendState:'NeedsMachineAuth'},/approved/]]) { state = given; await assert.rejects(name(),words) }
  state = {BackendState:'Starting'}; await assert.rejects(name(0),/not running/)
  refuse = 'serve config denied'; config = null; await assert.rejects(point(null,NAME,A,17502),/Tailscale refused: serve config denied/); refuse = undefined
  if (process.getuid()) { chmodSync(proof,0); await assert.rejects(name(),/administrator/); chmodSync(proof,0o600) }
  rmSync(proof); await assert.rejects(name(),/not running/); writeFileSync(proof,'word\n')
})
test('the code page is at an address of its own and names no link',async t => {
  service.close(); service.closeAllConnections(); await once(service,'close')
  const link = `https://${NAME}:17502/pair#` + 'ab'.repeat(24)
  assert.equal(new URL(forApp(link)).searchParams.get('link'),link)
  const html = page(forApp(link),link); assert.ok(!html.includes('abab'))
  let used = false
  const shown = await show(html,() => used); t.after(shown.close)
  assert.equal((await fetch(shown.url)).status,200); assert.equal((await fetch(new URL(shown.url).origin)).status,404)
  assert.deepEqual(await (await fetch(shown.url + '/used')).json(),{used:false}); used = true
  assert.deepEqual(await (await fetch(shown.url + '/used')).json(),{used:true})
})
test('qrCard and phoneStatusSvg fit drawing.mjs limits, keep dark-mode-safe QR contrast, and expose no raw secret',() => {
  const secret = 'cd'.repeat(24), link = `https://${NAME}:17502/pair#${secret}`
  for (const payload of [link, forApp(link)]) {
    const svg = qrCard(payload, { title: 'Scan with your phone', caption: 'Works once' })
    assert.ok(svg.length < 16_000, `qrCard length ${svg.length} under 16000`)
    assert.doesNotMatch(svg, new RegExp(secret), 'raw secret never appears in SVG text')
    assert.match(svg, /fill="#FEFEFE"/, 'white quiet zone resists dark-mode dyeing')
    assert.match(svg, /fill="#000000"/, 'black modules resist dark-mode dyeing')
    const tree = readDrawing(svg)
    assert.equal(tree.at.viewBox, '0 0 360 500')
    assert.match(tree.at['aria-label'], /^QR code/)
  }
  for (const ok of [false, true]) {
    const status = phoneStatusSvg(ok ? 'Phone connected' : 'Code closed', 'Done', ok)
    assert.equal(readDrawing(status).at.viewBox, '0 0 360 500')
  }
})
test('name() attaches structured error codes for absent, App Store, and closed Tailscale',async t => {
  const missingDir = mkdtempSync(join(tmpdir(),'phone-missing-'))
  const fakeApp = mkdtempSync(join(tmpdir(),'phone-app-'))
  const prevDir = process.env.BLANK_TAILSCALE, prevApp = process.env.BLANK_TAILSCALE_APP
  t.after(() => {
    process.env.BLANK_TAILSCALE = prevDir
    if (prevApp === undefined) delete process.env.BLANK_TAILSCALE_APP; else process.env.BLANK_TAILSCALE_APP = prevApp
    rmSync(missingDir,{recursive:true,force:true}); rmSync(fakeApp,{recursive:true,force:true})
  })
  process.env.BLANK_TAILSCALE = missingDir
  process.env.BLANK_TAILSCALE_APP = join(fakeApp,'Nope.app')
  await assert.rejects(name(0), err => err.code === 'absent' && /tailscale\.com\/download/.test(err.message))
  process.env.BLANK_TAILSCALE_APP = fakeApp
  await assert.rejects(name(0), err => err.code === 'closed' && /not running/.test(err.message))
  const contents = join(fakeApp,'Contents')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(contents); writeFileSync(join(contents,'_MASReceipt'),'')
  await assert.rejects(name(0), err => err.code === 'store' && /App Store/.test(err.message))
})
test('savedOrigin reads a valid https phone file and ignores missing or invalid files',t => {
  const h = mkdtempSync(join(tmpdir(),'phone-origin-')), pf = join(h,'phone.json')
  const prev = process.env.BLANK_PHONE_FILE
  process.env.BLANK_PHONE_FILE = pf
  t.after(() => {
    if (prev === undefined) delete process.env.BLANK_PHONE_FILE; else process.env.BLANK_PHONE_FILE = prev
    rmSync(h,{recursive:true,force:true})
  })
  assert.equal(savedOrigin(h), undefined)
  writeFileSync(pf, JSON.stringify({ origin: 'http://insecure.local:17502', target: 'http://127.0.0.1:5070' }))
  assert.equal(savedOrigin(h), undefined)
  writeFileSync(pf, JSON.stringify({ origin: `https://${NAME}:17502`, target: 'http://127.0.0.1:5070' }))
  assert.equal(savedOrigin(h), `https://${NAME}:17502`)
})
