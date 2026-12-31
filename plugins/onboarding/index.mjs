// The way in: a model, then a voice. Everything after that is blank itself, beginning with its hello card while the agent talks the person through the rest.
// Sign-ins belong to Pi, and the ElevenLabs key to server/voice/elevenlabs.mjs: the page sees names and codes, never either.
import { execFile } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openModels, available } from '../../server/pi/engine/models.mjs'
import { probeAntigravity } from '../../server/pi/antigravity.mjs'
import { available as hears } from '../../server/voice/transcribe.mjs'
import { hello } from './hello.mjs'
import { beginStart } from './talk.mjs'
import { quietSignIn } from './quiet.mjs'

// The largest of each family that is signed in, newest first. It is picked for the person, who can take another.
const LEAD = [/claude-opus-(\d+)(?:-(\d+))?$/, /gpt-(\d+)(?:\.(\d+))?-astra$/]
export function rankModels(models) {
  const age = ([key]) => { for (const [i,family] of LEAD.entries()) { const m = family.exec(key); if (m) return m[1] * 100 + +(m[2] ?? 0) + (LEAD.length - i) / 10 } return 0 }
  // A family's newest leads, in the order above; the rest stay as they came.
  const best = LEAD.map(family => models.filter(([key]) => family.test(key)).toSorted((a,b) => age(b) - age(a))[0]).filter(Boolean)
  return [...best,...models.filter(m => !best.includes(m)).toSorted((a,b) => age(b) - age(a))]
}
const STEPS = ['voice'], AGAIN = ['/voice','/connect','/connect/chats','/connect/work']
const hasPi = () => new Promise(done => execFile('pi',['--version'],{timeout:10000},error => done(error?.code !== 'ENOENT')))

// Installed as an app, blank opens the sign-in itself, without a Terminal window (quiet.mjs). For any other provider, or where
// that does not work, a Terminal window opens: each is one file in the program's own folder.
const SIGN_IN = ['claude-code','openai-codex','other']
const opener = id => new Promise((done,fail) => {
  const [cmd, args] = process.platform === 'darwin'
    ? ['/usr/bin/open',['-a','Terminal',join(process.env.BLANK_APP,'sign-in',id + '.command')]]
    : ['/bin/bash',[join(process.env.BLANK_APP,'sign-in/open.sh'),id]]
  execFile(cmd,args,{timeout:15000},error => error ? fail(error) : done())
})

export function onboarding(dir, ui = 'cards', discover, piThere = hasPi, signIn = process.env.BLANK_APP ? opener : null, quiet = process.env.BLANK_APP ? quietSignIn({terminal:opener}) : null, agy) {
  const file = join(dir,'meta.json'), meta = JSON.parse(readFileSync(file,'utf8'))
  const piDiscover = discover ?? (async () => available(await openModels()))
  const agyProbe = agy ?? (discover === undefined ? () => probeAntigravity() : null)
  let options = new Set(), looking = null, failed = null
  // Looked for as blank starts, so that they are there when the page asks. Two windows that ask share one look.
  const look = () => looking ??= Promise.resolve().then(async () => {
    const [piRes, agyRes] = await Promise.all([
      Promise.resolve().then(piDiscover).then(list => ({ ok: true, list }), err => ({ ok: false, err })),
      agyProbe ? Promise.resolve().then(agyProbe).catch(() => ({ status: 'absent', models: [] })) : Promise.resolve(null),
    ])
    const agyModels = (agyRes?.models ?? []).map(m => [m.id, `${m.name} (Gemini)`])
    if (!piRes.ok && !agyModels.length) throw piRes.err
    const base = piRes.ok ? piRes.list : []
    const seen = new Set(base.map(([key]) => key))
    const merged = [...base, ...agyModels.filter(([key]) => !seen.has(key))]
    const antigravity = agyRes?.status ?? (merged.some(([key]) => key.startsWith('antigravity/')) ? 'ready' : 'absent')
    return { models: merged, antigravity }
  }).finally(() => { looking = null })
  let early = meta.model ? null : look()
  early?.catch(() => {})
  // What came of signing in at Google, for the browser it was done in, which may not be the one blank is open in.
  const after = (name, title, why) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="theme-color" content="#F5F4F4"><title>${name}</title><link rel="icon" href="data:,"></head>
<body style="margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;box-sizing:border-box;font:18px/1.45 system-ui,sans-serif;background:var(--ground,#F5F4F4);color:var(--ink,#121212)"><main style="max-width:420px"><h1 style="font-size:32px;line-height:1.1;margin:0 0 12px">${title}</h1><p style="margin:0;color:var(--soft,#5E5A59)">${why}</p></main></body></html>`
  const WHY = {denied:['Nothing was connected.','You said no at Google, and that is fine.'],scope:['Not connected yet.','Google did not allow reading your mail. Try again, and tick the box for reading Gmail.'],
    api:['Not connected yet.','The Gmail API is still off in your Google project. Turn it on, and try again.'],stale:['That link was too old.','Start again from blank.']}
  return {
    ready: !!meta.model,
    async back(req, res, route, html) {
      if (req.method !== 'GET' || route !== '/connect/google') return false
      const name = this.look.name().replaceAll('&','&amp;')
      try { await this.knows.mail.finish(new URL(req.url,'http://x').searchParams); await this.knows.connected() }
      catch (error) { failed = error.code ?? 'down'; const [title,why] = WHY[failed] ?? ['Not connected yet.','Google did not answer as it should. Try again.']; html(after(name,title,why + ` You can close this and go back to ${name}.`)); return true }
      failed = null
      html(after(name,'Your mail is connected.',`You can close this and go back to ${name}.`))
      return true
    },
    async handle(req, res, route, { body, html, json }) {
      const status = (code, data = {}) => { json(res,data,code); return true }
      const { voice } = this, get = req.method === 'GET'
      const words = () => {
        const pending = Boolean(voice.pending?.() ?? voice.state?.()?.local?.pending)
        const kind = voice.kind?.() ?? (voice.connected() ? 'elevenlabs' : 'none')
        const localHears = kind === 'elevenlabs' ? hears() : Boolean(voice.hears ? voice.hears() : hears())
        return { voice: voice.connected(), pending, hears: localHears, kind: pending ? 'local' : kind }
      }
      if (get && (AGAIN.includes(route) || !this.ready && (route === '/' || route === '/index.html'))) {
        html(res,readFileSync(new URL('./index.html',import.meta.url),'utf8'))
        return true
      }
      if (!route.startsWith('/onboarding/')) return !this.ready && !get && status(403)
      if (get && ['setup.js','connect.js','voice.js','setup.css'].includes(route.slice(12))) {
        res.writeHead(200,{'Content-Type':route.endsWith('.js') ? 'text/javascript' : 'text/css'}).end(readFileSync(new URL('.' + route.slice(11),import.meta.url)))
        return true
      }
      // An older start saved at yours or connect goes straight to voice without getting stuck.
      const savedWay = () => meta.way ? {...meta.way,step:STEPS.includes(meta.way.step) ? meta.way.step : 'voice'} : null
      if (get && route === '/onboarding/state') return status(200,{ready:this.ready,ui,...words(),practice:Boolean(process.env.BLANK_ELEVENLABS),opens:Boolean(signIn),quiet:Boolean(quiet),way:this.ready ? null : savedWay()})
      if (get && route === '/onboarding/models') {
        if (this.ready) return status(409)
        let models, antigravity
        try {
          const first = early; early = null
          const found = await (first ?? look())
          models = rankModels(found.models)
          antigravity = found.antigravity
        } catch { return status(503) }
        if (this.ready) return status(409)
        options = new Set(models.map(([key]) => key))
        return status(200,{models,pi:models.length > 0 || await piThere(),antigravity})
      }
      if (get && route === '/onboarding/sign-in') return quiet ? status(200,quiet.state()) : status(404)
      const {knows} = this, on = /^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '') && 'http://' + req.headers.host
      // `here`: whether this browser may be on the computer blank runs on, where Google sends it back to.
      if (get && route === '/onboarding/connect') return status(200,{...await knows.state(),here:Boolean(on),failed,reader:knows.reader()})
      if (get && route === '/onboarding/connect/chats') return status(200,{chats:await knows.list()})
      if (get) return status(404)
      if (req.method !== 'POST') return status(403)
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return status(415)
      const given = JSON.parse(await body(req,1 << 20))
      if (route === '/onboarding/voice') {
        try { await voice.connect(given.key,hello({voice:true,name:this.look?.name()}).say) } catch (error) { return status(422,{error:error.code ?? 'down'}) }
        return status(200)
      }
      if (route === '/onboarding/sign-in' && signIn) {
        if (!SIGN_IN.includes(given.id)) return status(400)
        if (quiet?.has(given.id)) { quiet.start(given.id); return status(200) }
        try { await signIn(given.id) } catch { return status(503) }
        return status(200)
      }
      if (route === '/onboarding/connect/gmail') {
        if (given.do === 'forget') { await knows.forgetMail(); return status(200) }
        try {
          if (given.do === 'client') { knows.mail.client(given.client); return status(200) }
          if (given.do !== 'begin') return status(400)
          if (!on) return status(409,{error:'here'})
          failed = null
          return status(200,{url:knows.mail.begin(on + '/connect/google')})
        } catch (error) { return status(422,{error:error.code ?? 'down'}) }
      }
      if (route === '/onboarding/connect/chats') {
        if (!given.yes) { await knows.no(); return status(200) }
        const model = this.ready ? knows.reader()?.key : options.has(given.model) && given.model
        if (!model || !Array.isArray(given.out)) return status(400)
        await knows.yes(given.out,model)
        return status(200)
      }
      if (route === '/onboarding/connect/work') {
        const name = knows.folder(given.path,given.on !== false)
        return name ? status(200,{name}) : status(422,{error:'folder'})
      }
      // Where they are, so that a reload goes on from there.
      if (route === '/onboarding/way') {
        if (this.ready || !STEPS.includes(given.step) || !options.has(given.model)) return status(400)
        meta.way = {step:given.step,model:given.model}
        writeFileSync(file + '.new',JSON.stringify(meta),{mode:0o600})
        renameSync(file + '.new',file)
        return status(200)
      }
      if (route !== '/onboarding/finish') return status(403)
      if (this.ready) return status(409)
      if (!options.has(given.model)) return status(400)
      writeFileSync(file + '.new',JSON.stringify({...meta,way:undefined,model:given.model}),{mode:0o600})
      renameSync(file + '.new',file)
      beginStart(dir,{named:Boolean(this.look?.name() && this.look.name() !== 'blank')})
      this.ready = true
      this.onReady(given.model,hello({...words(),name:this.look?.name(),reads:this.knows?.any()}))
      return status(200)
    }
  }
}
