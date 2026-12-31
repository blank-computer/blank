import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { available, hearFile, sniffAudio } from './voice/transcribe.mjs'
import { pictures } from './pictures.mjs'
import { opens } from './opens.mjs'

const code = resolve(import.meta.dirname, '..')
export const token = s => typeof s === 'string' && /^[\w-]{1,80}$/.test(s)
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const mime = { html:'text/html; charset=utf-8', js:'text/javascript', mjs:'text/javascript', css:'text/css', woff2:'font/woff2',
  png:'image/png', webp:'image/webp', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', svg:'image/svg+xml', avif:'image/avif',
  apk:'application/vnd.android.package-archive', mp4:'video/mp4', webm:'video/webm', mov:'video/quicktime', mp3:'audio/mpeg', wav:'audio/wav', ogg:'audio/ogg', m4a:'audio/mp4' }
const typeOf = file => { const ext = extname(file).slice(1).toLowerCase(); return Object.hasOwn(mime,ext) ? mime[ext] : 'application/octet-stream' }
export const kindOf = file => /^(image|video|audio)\//.exec(typeOf(file))?.[1] ?? (typeOf(file) === mime.html ? 'page' : 'file')
const SHUT = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads'
// Installed as an app there is no `npm start`: the app makes the link.
const door = () => {
  const page = readFileSync(join(import.meta.dirname,'pair.html'),'utf8')
  const appHint = process.platform === 'darwin'
    ? 'For a new one, open the {name} app in the Applications folder of your home.'
    : 'For a new one, run <code>blank open</code> on this computer.'
  return process.env.BLANK_APP ? page.replace(/Start {name} again on its computer, with <code>npm start<\/code>, and open the new one here\./,appHint) : page
}
const html = (res, text) => res.writeHead(200, { 'Content-Type': mime.html }).end(text)
const json = (res, value, status = 200) => res.writeHead(status, { 'Content-Type':'application/json' }).end(JSON.stringify(value))
function safe(root, relative) {
  if (relative.split('/').some(s => !s || s.startsWith('.'))) throw Error()
  const file = realpathSync(join(root, relative))
  if (!file.startsWith(realpathSync(root) + sep) || !statSync(file).isFile()) throw Error()
  return file
}

function serve(req, res, file) {
  const size = statSync(file).size
  res.setHeader('Content-Type', typeOf(file))
  res.setHeader('Accept-Ranges', 'bytes')
  let start = 0, end = size - 1
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
    if (m) {
      start = m[1] ? +m[1] : Math.max(0, size - Number(m[2]))
      if (m[1] && m[2]) end = Math.min(end, +m[2])
    }
    if (!m || start > end) return res.writeHead(416, { 'Content-Range':'bytes */' + size }).end()
    res.statusCode = 206
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  res.setHeader('Content-Length', end - start + 1)
  if (req.method === 'HEAD' || !size) return res.end()
  const stream = createReadStream(file, { start, end })
  res.on('close', () => stream.destroy())
  stream.on('error', () => res.destroy()).pipe(res)
}

// A page made for a card scrolls, and no bar is drawn (the user, 27 Dec). The rule goes after the last of it as it is sent: the
// kept file stays as it was written, and so does what stands at its top.
const BARE = Buffer.from('\n<style>*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}</style>')
function made(req, res, file) {
  if (typeOf(file) !== mime.html) return serve(req,res,file)
  const page = Buffer.concat([readFileSync(file),BARE])
  res.writeHead(200,{'Content-Type':mime.html,'Content-Length':page.length}).end(req.method === 'HEAD' ? undefined : page)
}

async function body(req, limit = 8192) {
  const chunks = []
  let size = 0
  for await (const part of req) {
    if ((size += part.length) > limit) throw Error()
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}

export function files(home, dir, store, changed, origin, setup, page, voice, looks, widgets = {}) {
  const path = join(home, 'secret')
  if (!existsSync(path)) writeFileSync(path, randomBytes(24).toString('hex'), { flag:'wx', mode:0o600 })
  const secret = readFileSync(path, 'utf8').trim()
  if (secret.length < 32) throw Error('invalid secret')
  const mac = s => createHmac('sha256', secret).update(s).digest('hex').slice(0, 32)
  // A browser keeps cookies by computer and not by port, so each home has a name of its own and two of them on one computer
  // never sign each other out.
  const getOrigin = typeof origin === 'function' ? origin : () => origin
  const cookie = 'blank-' + mac('cookie').slice(0,8) + '=' + mac('paired-browser')
  const paired = req => equal(req.headers.authorization, 'Bearer ' + secret) ||
    (req.headers.cookie ?? '').split(/; */).some(x => equal(x, cookie))
  function once(code) {
    const hash = createHash('sha256').update(code).digest('hex')
    const file = join(home,'pairing',hash)
    if (Date.now() - (statSync(file,{throwIfNoEntry:false})?.mtimeMs ?? 0) > 3600_000) return false
    unlinkSync(file)
    widgets.onPair?.(hash)
    return true
  }
  function upload(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('unknown upload')
    return safe(join(dir, 'uploads'), id)
  }
  const url = seq => '/shown/one/' + seq + '.' + mac('one/' + seq) + '/'
  function media(seq) {
    const entry = store.events[seq - 1]
    const file = entry?.type === 'shown' && (entry.kept ?? (entry.kind === 'page' && `page-${seq}.html`))
    if (!file || ![...store.catalog.targets.values()].some(t => t.file === seq)) throw Error()
    return safe(join(dir, 'shown'), file)
  }
  const copies = process.env.BLANK_PICTURES ?? join(home,'pictures')
  const picture = pictures(copies,seq => ({file:media(seq),film:store.events[seq - 1].kind === 'video'}),changed)
  const games = new Map()
  const frames = "'self' https:"
  const asked = new Set()
  async function look(a) {
    asked.add(a)
    const [,frame] = await opens(a,getOrigin()) || []
    if (frame === undefined ? games.delete(a) : games.get(a) !== frame && games.set(a,frame)) changed()
    return frame !== undefined
  }
  function own(t) {
    const a = t.addresses?.find(a => /^https?:/.test(a))
    if (a && !asked.has(a)) look(a)
    return games.get(a) ? a : '/external-link' + (a ? '?at=' + encodeURIComponent(a) : '')
  }
  const his = a => [...store.catalog.targets.values()].some(t => t.addresses?.includes(a))
  const launch = t => t.file ? url(t.file) : own(t)
  // Asked when a thing opens: a browser calls an error page loaded, so only this can say whether it is really there.
  async function answers(t) {
    if (!t || t.missing) return false
    return t.file ? true : look(t.addresses?.find(a => /^https?:/.test(a)) ?? 'none:')
  }
  async function handle(req, res, view) {
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-src " + frames + "; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'")
    try {
      const route = decodeURIComponent(req.url.split('?')[0])
      // The desk app asks this, signed in or not, before it shows anything. It says that something is here, and nothing else.
      if (route === '/health' && ['GET','HEAD'].includes(req.method)) {
        // With a word of the asker's own it also proves which blank this is: another account on this computer can hold the port.
        const asked = new URL(req.url,'http://x').searchParams.get('proof')
        return json(res,{ok:true,...(token(asked) && {proof:mac('health/' + asked)})})
      }
      if (req.method === 'POST' && route === '/pair') {
        const given = JSON.parse(await body(req)).secret
        if (!once(given)) return json(res,{error:'pairing failed'},401)
        res.setHeader('Set-Cookie', cookie + '; Path=/; HttpOnly; SameSite=Strict' + (req.headers.host.startsWith('127.0.0.1:') ? '' : '; Secure; Max-Age=604800'))
        return json(res, { paired:true })
      }
      if (await looks.handle(req,res,route,{body,json,serve},paired)) return
      if (route === '/pair') return html(res,looks.dress(door()))
      // Google sends the browser back without the cookie. The word it brings was made here, works once, and is proof enough.
      if (await setup.back?.(req,res,route,text => html(res,looks.dress(text)))) return
      if (await widgets.mcp?.handleCallback?.(req,res,route,text => html(res,looks.dress(text)))) return
      if (!paired(req)) {
        if (route === '/' || route === '/plain') return html(res,looks.dress(door()))
        return json(res,{error:'pair first'},401)
      }
      if (await widgets.mcp?.handleBegin?.(req,res,route)) return
      if (await voice?.handle?.(req,res,route,{body,json})) return
      if (await setup.handle(req,res,route,{body,json,html:(res,text) => html(res,looks.dress(text))})) return
      if (req.method === 'POST' && route === '/upload') {
        const data = await body(req, 64 * 1024 * 1024)
        const id = createHash('sha256').update(data).digest('hex')
        const file = join(dir,'uploads',id)
        if (!existsSync(file)) {
          const temp = file + '.' + randomBytes(8).toString('hex')
          writeFileSync(temp, data, { flag:'wx', mode:0o600, flush:true })
          renameSync(temp, file)
        }
        return json(res,{id})
      }
      if (req.method === 'POST' && route === '/transcribe') {
        // An audio request can also send raw bytes rather than an upload ID.
        const raw = /^(audio|video)\//.test(req.headers['content-type'])
        const given = raw ? await body(req,64 * 1024 * 1024) : upload(JSON.parse(await body(req)).id)
        // On this computer where it can be. Otherwise by the person's own ElevenLabs account, which they were told.
        const hear = voice?.hears ? (voice.hears() ? voice.hear : null) : available() ? hearFile : voice?.connected() ? voice.hear : null
        if (!hear) {
          console.error('[voice:transcribe] unavailable')
          return json(res,{error:'local transcription unavailable'},503)
        }
        const runHear = async file => {
          try { return json(res,await hear(file)) }
          catch (error) {
            const code = error?.code ?? 'down'
            const fmt = sniffAudio(file)
            const bytes = statSync(file,{throwIfNoEntry:false})?.size ?? 0
            console.error(`[voice:transcribe] failed code=${code} format=${fmt} bytes=${bytes} kind=${voice?.kind?.() ?? 'unknown'}`)
            return json(res,{error:code},code === 'unavailable' ? 503 : 502)
          }
        }
        if (!raw) return await runHear(given)
        const brief = mkdtempSync(join(tmpdir(),'heard-'))
        try {
          writeFileSync(join(brief,'it'),given,{mode:0o600})
          return await runHear(join(brief,'it'))
        } finally { rmSync(brief,{recursive:true,force:true}) }
      }
      if (req.method === 'POST' && route === '/model') {
        const brain = widgets.brain?.()
        if (!brain) return json(res,{error:'not ready'},503)
        const { model, share } = JSON.parse(await body(req,4096))
        try {
          if (typeof share === 'boolean') await brain.share(share)
          await brain.pick(String(model))
        } catch (error) {
          if (error instanceof RangeError) return json(res,{error:error.message},409)
          throw error
        }
        return json(res,await brain.look())
      }
      if (req.method === 'POST' && route === '/model/share') {
        const brain = widgets.brain?.()
        if (!brain) return json(res,{error:'not ready'},503)
        const { share } = JSON.parse(await body(req,4096))
        if (typeof share !== 'boolean') return json(res,{error:'share must be true or false'},400)
        await brain.share(share)
        return json(res,await brain.look())
      }
      if (req.method === 'POST' && route === '/weather/place') {
        if (!widgets.weather) return json(res,{error:'weather unavailable'},503)
        const given = JSON.parse(await body(req,4096))
        try { return json(res,await widgets.weather.choose(given)) } catch (error) {
          if (error instanceof RangeError) return json(res,{error:error.message},400)
          throw error
        }
      }
      if (!['GET','HEAD'].includes(req.method)) return json(res,{error:'unsupported method'},405)
      if (route === '/window') {
        const brain = widgets.brain?.()
        if (!brain) return json(res,{error:'not ready'},503)
        return json(res,await brain.look())
      }
      if (route === '/weather/search') {
        if (!widgets.weather) return json(res,{error:'weather unavailable'},503)
        const q = new URL(req.url,'http://x').searchParams.get('q') ?? ''
        try { return json(res,{results:await widgets.weather.search(q)}) } catch { return json(res,{error:'weather search unavailable'},502) }
      }
      if (route === '/inbox') {
        if (req.method !== 'GET') return json(res,{error:'unsupported method'},405)
        if (!widgets.inbox) return json(res,{error:'inbox unavailable'},503)
        const params = new URL(req.url,'http://x').searchParams
        if ([...params.keys()].some(k => k !== 'text') || params.getAll('text').length > 1)
          return json(res,{error:'invalid query'},400)
        const got = params.has('text') ? await widgets.inbox.text(params.get('text')) : await widgets.inbox.list()
        return json(res,got.body,got.status)
      }
      if (route === '/state') return json(res,view())
      if (route.startsWith('/spoken/')) {
        const { say } = store.catalog.words.get(route.slice(8)) ?? {}
        if (!say) return json(res,{error:'nothing to say'},404)
        let file
        try { file = await voice.say(say) }
        catch (error) {
          const code = error?.code ?? 'down'
          console.error(`[voice:spoken] failed code=${code} kind=${voice?.kind?.() ?? 'unknown'}`)
          return json(res,{error:code},502)
        }
        return serve(req,res,file)
      }
      if (route.startsWith('/answers/')) return json(res,{ok:await answers(store.catalog.targets.get(route.slice(9)))})
      if (route.startsWith('/picture/')) {
        res.setHeader('Cache-Control','private, max-age=31536000, immutable')
        return serve(req,res,safe(copies,route.slice(9)))
      }
      if (route === '/plain') return serve(req,res,join(import.meta.dirname,'plain.html'))
      if (route === '/external-link') {
        const at = new URL(req.url,'http://x').searchParams.get('at')
        return html(res,'<!doctype html><meta name=viewport content="width=device-width"><title>' + looks.name().replaceAll('&','&amp;') + '</title><link rel="stylesheet" href="/look/look.css"><body style="font:18px system-ui;display:grid;place-content:center;text-align:center;height:90vh;background:var(--ground,#f5f4f4);color:var(--ink,#000)">' +
          (his(at) ? `<p>It opens in its own tab.<p><a target=_blank rel=noopener href="${at.replaceAll('&','&amp;').replaceAll('"','&quot;')}">Open it</a>` : '<p>This one does not open here.'))
      }
      const shown = /^\/shown\/one\/(\d+)\.([a-f0-9]{32})\/$/.exec(route)
      if (shown && equal(shown[2], mac('one/' + shown[1]))) {
        res.setHeader('Content-Security-Policy', SHUT)
        const file = media(+shown[1])
        if (new URL(req.url,'http://x').searchParams.has('save')) {
          const name = [...store.catalog.targets.values()].find(t => t.file === +shown[1])?.name || looks.name()
          res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''" + encodeURIComponent(name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').trim().slice(0,100) + extname(file)).replace(/['()*]/g,c => '%' + c.charCodeAt(0).toString(16)))
          return serve(req,res,file)
        }
        return made(req,res,file)
      }
      if (route === '/core/state.mjs' || route === '/core/drawing.mjs' || route === '/voice/voice.js')
        return serve(req,res,join(route.startsWith('/voice') ? import.meta.dirname : code, route))
      if (route === '/') return page ? html(res,looks.dress(readFileSync(safe(page,'index.html'),'utf8'))) : res.writeHead(302,{Location:'/plain'}).end()
      // The way in is made of the cards' own parts, whatever interface comes after it.
      return serve(req,res,safe(setup.ready && page || join(code,'plugins/cards/page'),route.slice(1)))
    } catch {
      if (!res.headersSent) json(res,{error:'missing file or invalid input'},req.method === 'POST' ? 400 : 404)
    }
  }
  return { handle, paired, upload, launch, picture, voice, look:looks.now }
}
