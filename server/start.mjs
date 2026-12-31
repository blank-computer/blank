import { mkdirSync, existsSync, readFileSync, realpathSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { empty } from '../core/state.mjs'
import { serve } from './server.mjs'
import { digestTree } from '../mac/boot.mjs'
import { savedOrigin } from '../mac/phone.mjs'
import { snapshot, updates } from '../mac/update.mjs'
import { onboarding } from '../plugins/onboarding/index.mjs'
import { probeAntigravity } from './pi/antigravity.mjs'

const root = resolve(import.meta.dirname,'..')
// A transaction is released by the OS even after a crash. No conversation data here.
function writer(home) {
  const db = new DatabaseSync(join(home,'writer.lock'))
  try { db.exec('BEGIN EXCLUSIVE'); return db }
  catch { db.close(); throw Error('Another blank already has this home open.') }
}
// A link is a file with the hash of its code. Whoever may write in the home may make one, also while blank runs.
export function invite(home) {
  const dir = join(home,'pairing'), code = randomBytes(24).toString('hex')
  for (const old of readdirSync(dir)) if (Date.now() - (statSync(join(dir,old),{throwIfNoEntry:false})?.mtimeMs ?? 0) > 3600_000) rmSync(join(dir,old),{force:true})
  writeFileSync(join(dir,createHash('sha256').update(code).digest('hex')),'',{mode:0o600,flag:'wx'})
  return '/pair#' + code
}
export async function start({home = process.env.BLANK_HOME || join(homedir(),'.blank'), port = Number(process.env.BLANK_PORT || 5070),
  ui = process.env.BLANK_UI || 'cards', origin = process.env.BLANK_ORIGIN || undefined, discover, probe = false, managed = false, phone, antigravity, mcp} = {}) {
  if (ui !== 'plain' && !/^[a-z][a-z0-9-]*$/.test(ui)) throw Error('Unknown interface')
  const page = ui === 'plain' ? null : join(root,'plugins',ui,'page')
  if (page && !existsSync(join(page,'index.html'))) throw Error(`Missing interface: ${ui}`)
  home = resolve(home)
  const resolvedOrigin = origin ?? savedOrigin(home)
  const dir = join(home,'threads/one'), meta = join(dir,'meta.json'), log = join(dir,'log.jsonl')
  mkdirSync(home,{recursive:true,mode:0o700})
  if (!existsSync(meta) && readdirSync(home).some(x => x !== 'writer.lock' && !(probe && x === 'plugins'))) throw Error('Use an empty BLANK_HOME. Existing installations need a separate migration.')
  if (existsSync(meta) && JSON.parse(readFileSync(meta)).format !== 3) throw Error('Choose an empty BLANK_HOME for v3.')
  const lock = writer(home)
  try {
    if (!existsSync(meta)) {
      mkdirSync(dir,{recursive:true,mode:0o700})
      writeFileSync(log,'',{mode:0o600,flag:'wx'})
      writeFileSync(meta,JSON.stringify({format:3,cwd:join(home,'work'),mode:'auto'}),{mode:0o600,flag:'wx'})
    }
    for (const folder of [join(home,'work'),join(home,'pairing'),join(dir,'uploads'),join(dir,'shown')]) mkdirSync(folder,{recursive:true,mode:0o700})
    const agyProbe = typeof antigravity === 'function' ? antigravity : antigravity ? () => probeAntigravity({cwd:join(home,'work'),...antigravity}) : undefined
    const setup = onboarding(dir,ui,discover,undefined,undefined,undefined,agyProbe)
    setup.managed = managed
    const app = serve(home,() => ({state:empty,words:new Map(),targets:new Map()}),resolvedOrigin,setup,page,{phone,mcp,...(antigravity && typeof antigravity === 'object' ? {antigravity} : {})})
    try { app.http.listen({host:'127.0.0.1',port}); await once(app.http,'listening') }
    catch (e) { await app.close(); throw e }
    const url = 'http://127.0.0.1:' + app.http.address().port
    return {app,url,link:(resolvedOrigin ?? url) + invite(home),async close(){try{await app.close()}finally{lock.close()}}}
  } catch (e) { lock.close(); throw e }
}
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.umask(0o077)
  if (process.argv[2] === '--probe') {
    if (!process.env.BLANK_HOME || existsSync(join(process.env.BLANK_HOME,'threads'))) throw Error('A probe needs a scratch home')
    const it = await start({port:0,probe:true,discover:async () => []})
    try {
      const health = await fetch(it.url + '/health',{redirect:'error'})
      if (!(await health.json()).ok || it.app.brain) throw Error('Preview could not start in an empty home')
      console.log('ready')
    } finally { await it.close() }
    process.exit(0)
  }
  const managed = Boolean(process.send && process.env.BLANK_BASE)
  if (managed) process.once('disconnect',() => process.exit(1))
  const {app,url,link,close} = await start({managed}).catch(error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${error.port} is taken, perhaps by another blank. Give this one its own: BLANK_PORT=${error.port + 1} npm start` : error.message)
    process.exit(1)
  })
  // The app asks for a link when it is opened, so none is left lying in its log.
  if (process.env.BLANK_APP) rmSync(join(resolve(process.env.BLANK_HOME),'pairing',createHash('sha256').update(link.split('#')[1]).digest('hex')))
  else console.log('Open this private, single-use link on this computer within one hour:\n'+link)
  let ending = false, updater
  async function end(change,stamp) {
    if (ending) return
    ending = true
    updater?.stop()
    try {
      await close()
      // An edit while draining the listener is newer than the rehearsal.
      if (stamp && snapshot(process.env.BLANK_HOME) !== stamp) process.exit(1)
      if (change?.digests && (
        digestTree(join(process.env.BLANK_BASE,'program.next/blank')) !== change.digests.blank ||
        digestTree(join(process.env.BLANK_BASE,'program.next/plugins')) !== change.digests.plugins
      )) process.exit(1)
    } catch (error) { console.error(error.message); process.exit(1) }
    if (change) process.send({change},() => process.exit(0))
    else if (managed) process.exit(0)
  }
  for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => end())
  if (managed) {
    // A listening socket alone is not a successful upgrade. Wait until this
    // home and the durable conversation are open before accepting it.
    while (app.brain && !app.brain.ready()) await wait(100)
    const probe = async () => {
      if (!app.http.listening) return false
      const res = await fetch(url + '/health',{redirect:'error',signal:AbortSignal.timeout(3000)})
      return Boolean((await res.json()).ok)
    }
    if (!await probe()) throw Error('blank did not answer')
    process.on('message',async msg => {
      if (msg?.check) {
        const ok = await probe().catch(() => false)
        if (process.connected) process.send({healthy:ok,check:msg.check})
      } else if (msg?.running && !updater) {
        updater = updates(process.env.BLANK_BASE,process.env.BLANK_HOME,app,msg.running,end)
      }
    })
    process.send({ready:true,port:app.http.address().port})
  }
}
