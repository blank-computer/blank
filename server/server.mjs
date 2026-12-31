import { stopVoice } from './voice/transcribe.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { WebSocketServer } from 'ws'
import { files, token } from './files.mjs'
import { inbox } from './inbox.mjs'
import { looks } from './look.mjs'
import { record } from './log.mjs'
import { mind } from './mind.mjs'
import { mcpManager } from './mcp/index.mjs'
import { speaker } from './voice/index.mjs'
import { understanding } from './understand.mjs'
import { nothingSent, views } from './view.mjs'
import { discoverProjects } from './projects.mjs'
import { forApp, name as tsName, phoneFileOf, phoneStatusSvg, point as tsPoint, qrCard, qrCodeSvg } from '../mac/phone.mjs'

const fields = {
  report:['top'], back:[], play:[], fail:['code'], list:['project'], next:['project','key'],
  open:['key','v','stage','project'],history:['v'],swipe:['key','v','direction','next']
}
export function surface(top, withPart = false) {
  if (top === null || !top?.view) return null
  if (top.view === 'home') return {view:'home'}
  const {view,key,v,target,project=null} = top
  if (project !== null && typeof project !== 'string') return null
  if (view === 'list') return {view,project}
  if (typeof key !== 'string' || typeof v !== 'string') return null
  if (view === 'stage' && typeof target === 'string') {
    const part = withPart && typeof top.part === 'string' ? top.part.trim().slice(0,120) : ''
    return part ? {view,key,v,target,part} : {view,key,v,target}
  }
  if (view === 'card') return {view,key,v,project}
  if (view === 'history') return {view,key,v}
  return null
}

// Optional private friendly names and one-time backfill from <home>/projects.json.
export function readProjects(home) {
  let raw
  try { raw = JSON.parse(readFileSync(join(home,'projects.json'),'utf8')) } catch { return new Map() }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return new Map()
  const out = new Map()
  for (const [id,entry] of Object.entries(raw)) {
    if (!/^[\w-]{1,80}$/.test(id) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null
    const keys = Array.isArray(entry.keys) ? entry.keys.filter(k => typeof k === 'string' && k) : []
    out.set(id,{name,keys})
  }
  return out
}

export function backfillProjects(store, config) {
  if (!config?.size) return 0
  const moved = new Set()
  for (const row of store.events) for (const e of row?.core ?? []) if (e?.type === 'move') moved.add(e.key)
  const cards = new Map(store.state.cards.map(c => [c.key,c]))
  const moves = []
  for (const [project,{ keys }] of config) {
    for (const key of keys) {
      if (moved.has(key)) continue
      const c = cards.get(key)
      if (!c || c.retired || c.project !== null) continue
      moved.add(key)
      moves.push({type:'move',key,project})
    }
  }
  if (moves.length) store.commit({type:'projects.backfill'},moves)
  return moves.length
}

// What was in front of him while he recorded, when that changed. What cannot be read is unknown, and never costs him his words.
const path = seen => !Array.isArray(seen) || seen.length < 2 ? {}
  : {seen:seen.map(it => ({at:Number.isFinite(it?.at) ? it.at : null,top:surface(it?.top ?? null,true)}))}

export function serve(home, load, origin, setup = {ready:true,handle:() => false}, page, opts = {}) {
  const parseOrigin = value => {
    if (!value) return null
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.origin !== value) throw Error('an https origin and nothing after it')
    return url
  }
  let currentOrigin = origin || undefined, named = parseOrigin(currentOrigin)
  function setOrigin(next) {
    named = parseOrigin(next)
    currentOrigin = named ? next : undefined
  }
  const dir = join(home,'threads/one')
  const store = record(dir,load)
  const configured = readProjects(home)
  backfillProjects(store,configured)
  const projectNames = new Map([...configured].filter(([,v]) => v.name).map(([k,v]) => [k,v.name]))
  let soon, brain, view, receiving = 0, activity = 0, phonePair = null
  const clients = new Map(), choosing = new Map(), presence = new Map() // choices still being taken; last known per-device speech/playback
  const voice = speaker(home,{onChange:() => publish()}), look = looks(home,() => publish())
  const knows = setup.knows ??= understanding(home,{onChange:() => publish(),...opts.understand})
  const mcp = mcpManager(home,{
    ...opts.mcp,
    appName:() => look.name(),
    onToolsChanged:() => brain?.syncMcp?.(),
    onPendingUpdated:(id,card) => brain?.updateWaiting?.(id,card),
    onExternalData:() => brain?.markExternalData?.(),
  })
  const mailBox = inbox(knows.mail,{onChange:() => publish()})
  const clearPairFile = pair => { if (pair && !pair.used) rmSync(join(home,'pairing',pair.hash),{force:true}) }
  const liveDrawing = v => {
    if (!phonePair || phonePair.v !== v) return null
    if (phonePair.used) return phoneStatusSvg('Phone connected','This code has been used.',true)
    if (Date.now() > phonePair.expires || !existsSync(join(home,'pairing',phonePair.hash))) { phonePair.drawing = null; return null }
    return phonePair.drawing
  }
  const onPair = hash => {
    if (phonePair && phonePair.hash === hash) { phonePair.used = true; phonePair.drawing = null; publish() }
  }
  const showPair = pair => {
    if (phonePair && phonePair.hash !== pair?.hash) clearPairFile(phonePair)
    phonePair = pair
  }
  const plainPhone = msg => String(msg).replace(/\s*Then start "Connect a phone" again\.?$/,'').trim()
  async function connectPhone({ check = false, phone: kind } = {}) {
    const supported = opts.phone?.supported ?? (process.platform === 'darwin' || Boolean(process.env.BLANK_TAILSCALE))
    if (!supported) return { ok:false, supported:false, missing:'platform', message:'Connecting a phone is not ready on Linux yet — it comes later.' }
    const checkTs = opts.phone?.name ?? tsName, pointTs = opts.phone?.point ?? tsPoint
    let host
    try { host = await checkTs(check ? 2 : 10) }
    catch (err) { return { ok:false, supported:true, ready:false, missing:err.code ?? 'closed', message:plainPhone(err.message) } }
    if (check) return { ok:true, supported:true, ready:true, host }
    const port = http.address()?.port
    if (!port) return { ok:false, supported:true, missing:'server', message:'blank is not listening on a local port yet.' }
    const target = 'http://127.0.0.1:' + port, pFile = opts.phone?.file ?? phoneFileOf(home)
    let kept = null
    try { kept = existsSync(pFile) ? JSON.parse(readFileSync(pFile,'utf8')) : null } catch {}
    const firstPort = 17000 + userInfo().uid % 1000
    let now
    try { now = await pointTs(kept,host,target,firstPort) }
    catch (err) { return { ok:false, supported:true, missing:err.code ?? 'serve', message:plainPhone(err.message) } }
    mkdirSync(dirname(pFile),{recursive:true,mode:0o700})
    writeFileSync(pFile + '.new',JSON.stringify(now) + '\n',{mode:0o600})
    renameSync(pFile + '.new',pFile)
    setOrigin(now.origin)
    const verify = opts.phone?.verify ?? (async url => {
      const asked = randomBytes(16).toString('hex')
      const res = await fetch(`${url}/health?proof=${asked}`,{signal:AbortSignal.timeout(20_000),redirect:'error'})
      const said = await res.json()
      const secret = readFileSync(join(home,'secret'),'utf8').trim()
      return said.proof === createHmac('sha256',secret).update('health/' + asked).digest('hex').slice(0,32)
    })
    let reachable = false
    for (let i = 0; i < 6; i++) {
      if (await verify(now.origin).catch(() => false)) { reachable = true; break }
      if (i < 5) await wait(opts.phone?.retryMs ?? 2000)
    }
    if (!reachable) return { ok:false, supported:true, missing:'unreachable', message:`Tailscale took ${now.origin}, but nothing came back through it yet. Open Tailscale in Applications and check that it is connected.` }
    const pairingDir = join(home,'pairing')
    mkdirSync(pairingDir,{recursive:true,mode:0o700})
    for (const old of readdirSync(pairingDir)) if (Date.now() - (statSync(join(pairingDir,old),{throwIfNoEntry:false})?.mtimeMs ?? 0) > 3600_000) rmSync(join(pairingDir,old),{force:true})
    const code = opts.phone?.code?.() ?? randomBytes(24).toString('hex'), hash = createHash('sha256').update(code).digest('hex')
    clearPairFile(phonePair)
    writeFileSync(join(pairingDir,hash),'',{mode:0o600,flag:'wx'})
    const link = now.origin + '/pair#' + code, android = kind === 'android', appName = look.name()
    const qrSvg = qrCard(android ? forApp(link) : link,{
      title:android ? `Scan in the ${appName} app` : 'Scan with your iPhone',
      caption:android ? 'Tailscale on · works once' : 'Opens in Safari · works once',
    })
    const qrInline = qrCodeSvg(android ? forApp(link) : link)
    const fallbackSvg = phoneStatusSvg('Code closed','Ask for a new code to connect your phone.',false)
    const text = android
      ? `**Scan this code in the ${appName} app.**\n\nMake sure Tailscale is signed in and switched on on your phone. Open the ${appName} app and scan the code on the front of this card.\n\nThis code works once.`
      : `**Scan this code with your iPhone camera.**\n\nThere is no iPhone app yet — it opens in Safari. Make sure Tailscale is signed in and switched on on your iPhone, point the camera at the front of this card, then tap Share and Add to Home Screen.\n\nThis code works once.`
    const say = android
      ? `Open the ${appName} app on your phone and scan this code. Make sure Tailscale is switched on.`
      : `Point your iPhone camera at this code. It opens in Safari, then tap Share and Add to Home Screen.`
    return { ok:true, supported:true, phone:android ? 'android' : 'iphone', origin:now.origin, hash, qrSvg, qrInline, fallbackSvg, text, say }
  }
  const localBase = () => { const port = http.address()?.port; return port ? 'http://127.0.0.1:' + port : '' }
  const media = files(home,dir,store,() => { soon ??= setTimeout(() => { soon = null; publish() },400) },() => currentOrigin,setup,page,voice,look,{inbox:mailBox,mcp,brain:() => brain,onPair,projects:() => discoverProjects({home,store,projectNames})})
  const HOLD = 600_000 // a permanently closed device clears a busy hold after 10 minutes without reconnecting
  const touch = () => { activity++ }
  function begin(model) {
    if (model) store.meta.model = model
    brain = mind(home,store,device => clients.has(device),publish,[look.tool],undefined,knows.folders,() => knows.so(),{connect:connectPhone,showPair,knows,mcp,localBase},opts.antigravity ? {antigravity:opts.antigravity} : {})
    mcp.start()
    const extraWork = () => {
      const cp = knows.progress?.()
      return cp?.active ? [{id:'copy-chats',what:`Copying past chats (${cp.copied} of ${cp.total})`,since:cp.since,project:null}] : []
    }
    view = views(store,media,media.picture.of,{...brain,extraWork,inbox:() => ({connected:mailBox.connected()}),projectNames,ephemeral:liveDrawing,onboarding:() => Boolean(brain?.onboarding?.())},false)
  }
  if (setup.ready) { begin(); knows.begin(brain) }
  // Its first card is blank's own: a hello, in the record like every other.
  else setup.onReady = (model,{text,...front}) => {
    begin(model)
    store.commit({type:'message',role:'assistant',text,cards:[{key:'hello',at:[0,text.length],topic:null,...front}]},
      [{type:'put',key:'hello',base:null,project:null,v:store.seq + ':0',made:false,target:null}])
    knows.begin(brain)
  }
  setup.voice = voice
  setup.look = look
  setup.phone = connectPhone
  setup.phoneSupported = opts.phone?.supported ?? (process.platform === 'darwin' || Boolean(process.env.BLANK_TAILSCALE))
  setup.showPair = showPair
  setup.pairUsed = () => Boolean(phonePair?.used)
  const send = (ws,msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)) }
  function publish(notification, sender, ack) {
    if (!clients.size) return
    for (const [device,ws] of clients) {
      send(ws,{...view(device,ws.sent),ack:ws === sender ? ack : undefined})
      if (notification?.type === 'notify' || notification?.type === 'go' && notification.device === device) send(ws,notification)
    }
  }
  const allowed = ({headers}) => {
    const own = headers.host === '127.0.0.1:' + http.address()?.port ? 'http://' + headers.host : named && headers.host === named.host && currentOrigin
    return own && (!headers.origin || headers.origin === own)
  }
  const http = createServer((req,res) => {
    if (!allowed(req)) return res.writeHead(403).end()
    receiving++; touch()
    media.handle(req,res,() => ({...view(),speaking:[...presence.entries()].some(([id,s]) => clients.has(id) && s.speaking)})).finally(() => { receiving--; touch() })
  })
  const sockets = new WebSocketServer({noServer:true,maxPayload:512*1024,perMessageDeflate:true})
  http.on('upgrade',(req,socket,head) => {
    if (!allowed(req) || req.url !== '/ws' || !brain || !media.paired(req)) return socket.destroy()
    sockets.handleUpgrade(req,socket,head,ws => sockets.emit('connection',ws))
  })
  const joinWindow = device => store.commit({type:'ui',device},[{type:'join',device}])
  sockets.on('connection',(ws) => {
    let device, build
    const slow = setTimeout(() => ws.close(4001),5000)
    ws.alive = true
    ws.on('pong',() => { ws.alive = true })
    ws.on('error',() => ws.terminate())
    ws.on('close',() => {
      clearTimeout(slow)
      if (clients.get(device) === ws) {
        clients.delete(device)
        const state = presence.get(device)
        if (state && (state.speaking || state.playing)) { state.lostAt = Date.now(); touch() }
        else presence.delete(device)
        joinWindow(device)
        publish()
      }
    })
    ws.on('message',data => {
      let ref
      const refuse = err => {
        if (device) store.commit({type:'ui',device,failure:'request',code:err instanceof RangeError ? err.message : 'invalid'})
        send(ws,{type:'error',ref,error:err instanceof RangeError ? err.message : 'request failed'})
        if (device) send(ws,view(device,ws.sent))
      }
      try {
        const msg = JSON.parse(data)
        if (!device) {
          clearTimeout(slow)
          if (msg.type !== 'hello' || !token(msg.device)) return ws.close(1008)
          device = msg.device
          build = String(msg.build || 'unknown').slice(0,80)
          // After a lost line the same window comes back before the old socket is known to be dead.
          clients.get(device)?.terminate()
          clients.set(device,ws)
          if (presence.has(device)) presence.get(device).lostAt = null
          joinWindow(device)
          ws.sent = nothingSent()
          publish()
          return send(ws,view(device,ws.sent)) // the older words
        }
        if (clients.get(device) !== ws) return
        if (msg.type === 'playing' || msg.type === 'speaking') {
          const state = presence.get(device) ?? {speaking:false,playing:false,lostAt:null}
          state[msg.type] = msg.on === true
          state.lostAt = null
          presence.set(device,state)
          touch()
          return
        }
        const {type,visit} = msg
        const window = store.state.devices.find(w => w.device === device)
        if (typeof msg.ref !== 'string' || !/^[\w:-]{1,180}$/.test(msg.ref)) throw Error('invalid request ref')
        ref = msg.ref
        const identity = device + '/' + ref
        const digest = createHash('sha256').update(JSON.stringify({...msg,device})).digest('hex')
        const prior = store.request(identity) ?? choosing.get(identity)
        if (prior) {
          if (prior.digest !== digest) throw Error('request conflict')
          if (prior.answer) return prior.answer.then(() => publish(null,ws,ref),refuse)
          return send(ws,{...view(device,ws.sent),ack:ref})
        }
        const envelope = {device,build,ref:identity,digest}
        if (type === 'say') {
          const text = msg.text ?? ''
          if (typeof text !== 'string' || (!text.trim() && !msg.voice && !msg.files?.length)) throw Error('missing words')
          const uploads = (msg.files ?? []).map(id => media.upload(id))
          const blocks = [{type:'text',text}]
          if (uploads.some(file => !statSync(file).size)) blocks.push({type:'text',text:'Empty upload. No image data.'})
          const from = visit ?? window.visit
          const at = {device,build,visit:from,top:surface(msg.top,true),...path(msg.seen),...(token(msg.spoke) && msg.spoke !== device && {spoke:msg.spoke})}
          const visits = Object.fromEntries(store.state.devices.map(w => [w.device,w.visit]))
          visits[device] = from
          const voice = msg.voice ? media.upload(msg.voice) : undefined
          const undo = setup.managed && !uploads.length && /^go back to how it was[.!?]?$/i.test(text.trim())
          const row = store.commit({type:'prompt',...envelope,from:'page',at,blocks,voice,files:uploads,visit:from,visits,...(undo && {undo:true})},[{type:'prompt',device,id:ref,visit:from}])
          send(ws,{type:'ack',ack:ref})
          brain.submit(row)
          return
        }
        if (type === 'choose') {
          touch()
          const answer = brain.choose(msg.id,msg.choice,envelope)
            .then(() => { if (!store.request(identity)) store.commit({type:'ui',...envelope,late:String(msg.id)}) }) // another window was first
            .finally(() => { choosing.delete(identity); touch() })
          choosing.set(identity,{digest,answer})
          answer.then(() => publish(null,ws,ref),refuse)
          return
        }
        if (!Object.hasOwn(fields,type)) throw Error('unknown gesture')
        if (visit === undefined) throw new RangeError('name the visit')
        const event = {type,device,id:ref,visit}
        for (const k of fields[type]) if (k in msg) event[k] = msg[k]
        if (type === 'report') event.top = surface(msg.top)
        if (type === 'open') event.by = 'user'
        if (type === 'fail') event.code = token(msg.code) ? msg.code : 'unknown'
        const before = store.state
        const old = window
        const row = store.commit({type:'ui',...envelope},[event])
        // Measured again and nothing new: the ack is enough.
        const now = store.state.devices.find(w => w.device === device)
        if (type === 'report' && before.cards === store.state.cards && ['ticket','confirmed','pending','before'].every(k => old[k] === now[k]))
          return send(ws,{type:'ack',ack:ref})
        if (!row) return send(ws,{...view(device,ws.sent),ack:ref})
        publish(null,ws,ref)
      } catch (err) { refuse(err) }
    })
  })
  const timer = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!ws.alive) ws.terminate()
      else { ws.alive=false; ws.ping() }
    }
  },15000)
  function deviceBusy() {
    const now = Date.now()
    for (const [id,state] of presence) {
      if (!state.speaking && !state.playing) { if (!clients.has(id)) presence.delete(id); continue }
      if (state.lostAt !== null && now - state.lostAt >= HOLD) { presence.delete(id); continue }
      return true
    }
    return false
  }
  const quiet = () => brain?.quiet() && !receiving && !choosing.size && !deviceBusy()
  return {http,store,voice,mcp,setOrigin,get origin(){return currentOrigin},get view(){return view},get brain(){return brain},get activity(){return activity + (brain?.activity ?? 0)},quiet,async close() {
    clearInterval(timer)
    clearTimeout(soon)
    clearPairFile(phonePair)
    phonePair = null
    look.close()
    const read = knows.close()
    const mcpClosed = mcp.close()
    media.picture.close()
    clients.clear()
    presence.clear()
    for (const ws of sockets.clients) ws.terminate()
    const stopped = brain?.close()
    await new Promise(done => http.close(done))
    voice.close()
    stopVoice()
    await stopped
    await mcpClosed
    await read
    store.close()
  }}
}
