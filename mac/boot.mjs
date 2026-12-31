// Installed beside program/, with no imports from the replaceable part. launchd always
// starts this same file and Node. Only this process moves anything, between children.
import { execFile, fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function digestTree(dir) {
  const hash = createHash('sha256')
  function visit(rel) {
    const file = rel ? join(dir,rel) : dir, stat = lstatSync(file)
    const type = stat.isDirectory() ? 'd' : stat.isFile() ? 'f' : stat.isSymbolicLink() ? 'l' : 'x'
    if (type === 'x') throw Error('Unexpected file type in prepared tree')
    hash.update(JSON.stringify([rel,type,stat.mode & 0o777]))
    if (type === 'd') {
      for (const child of readdirSync(file).sort()) visit(rel ? rel + '/' + child : child)
    } else if (type === 'l') {
      hash.update(JSON.stringify(readlinkSync(file)))
    } else {
      hash.update(createHash('sha256').update(readFileSync(file)).digest())
    }
  }
  visit('')
  return hash.digest('hex')
}

function sync(dir) {
  const fd = openSync(dir,'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function move(from,to) {
  renameSync(from,to)
  sync(dirname(to))
  sync(dirname(from))
}

// A saved half exists precisely while it still needs putting back. A cut during
// recovery is therefore no different from a cut during the original four moves.
export function pairs(base, home, step = () => {}) {
  const shelf = join(base,'versions'), file = join(shelf,'state.json')
  mkdirSync(shelf,{recursive:true,mode:0o700})
  sync(base)
  let state = existsSync(file) ? JSON.parse(readFileSync(file)) : {}
  function write(next) {
    writeFileSync(file + '.new',JSON.stringify(next),{flush:true,mode:0o600})
    step('written')
    move(file + '.new',file)
    state = next
    step(next.trial ? 'intent' : 'settled')
  }
  function halves() {
    const {save,back} = state.trial
    const source = back ? join(shelf,state.previous) : join(base,'program.next')
    return [['blank',join(base,'program/blank')],['plugins',join(home,'plugins')]].map(([name,live]) =>
      ({name,live,saved:join(shelf,save,name),next:join(source,name)}))
  }
  function begin(change) {
    if (state.trial || change.back && !state.previous) throw Error('No pair to switch')
    const save = randomUUID()
    mkdirSync(join(shelf,save))
    mkdirSync(join(home,'plugins'),{recursive:true,mode:0o700})
    write({...state,trial:{...change,save}})
    for (const {name,live,saved,next} of halves()) {
      move(live,saved); step('save ' + name)
      move(next,live); step('install ' + name)
    }
    if (change.digests) {
      let ok = false
      try {
        ok = digestTree(join(base,'program/blank')) === change.digests.blank &&
          digestTree(join(home,'plugins')) === change.digests.plugins
      } catch {}
      if (!ok) { finish(false,{retry:true}); return false }
    }
    return true
  }
  function savePlugins(live, id) {
    const box = join(home,'plugins-saved')
    mkdirSync(box,{recursive:true,mode:0o700})
    let dest = join(box,id)
    while (existsSync(dest)) dest = join(box,id + '-' + randomUUID().slice(0,8))
    move(live,dest)
    return dest
  }
  function finish(ok, {retry = false} = {}) {
    const {trial,...before} = state
    const {save,version,back,text,ref} = trial
    let kept
    if (!ok) {
      for (const {name,live,saved,next} of halves()) if (existsSync(saved)) {
        if (existsSync(live)) {
          if (name === 'plugins' && (!back || existsSync(next))) kept = savePlugins(live,save)
          else if (existsSync(next)) move(live,join(shelf,save,name + '-cut-' + randomUUID().slice(0,8)))
          else move(live,next)
          step('remove ' + name)
        }
        move(saved,live); step('restore ' + name)
      }
    }
    // Keep a rejected pair available for manual salvage. Never offer it again.
    const previous = !ok ? before.previous : back ? null : save
    if (!ok && retry) { write({...before,previous}); return }
    const extra = kept ? ` Your plugin edits from the trial were saved in ${kept}.` : ''
    const notice = {ref,text:ok ? text : 'The change didn’t start properly. I put blank and your plugins back together as they were.' + extra}
    write({...before,previous,...(ok && back && {rejected:save}),...(!back && {floor:version}),notice})
  }
  if (state.trial) finish(false)
  for (const id of readdirSync(shelf)) if (/^[a-f0-9-]{36}$/.test(id) && id !== state.previous && id !== state.rejected) {
    const oldPlugins = join(shelf,id,'plugins')
    if (existsSync(oldPlugins)) savePlugins(oldPlugins,id)
    rmSync(join(shelf,id),{recursive:true,force:true})
  }
  return {begin,finish,get state(){ return state }}
}

async function healthy(child, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !child.connected) return false
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`,{redirect:'error',signal:AbortSignal.timeout(3000)})
    if (!(await res.json()).ok) return false
  } catch { return false }
  const nonce = randomUUID()
  return await new Promise(resolve => {
    const done = ok => { clearTimeout(limit); child.off('message',onMsg); child.off('exit',onEnd); child.off('disconnect',onEnd); resolve(ok) }
    const onMsg = msg => { if (msg?.check === nonce) done(msg.healthy === true) }
    const onEnd = () => done(false)
    const limit = setTimeout(() => done(false),3000)
    child.on('message',onMsg); child.once('exit',onEnd); child.once('disconnect',onEnd)
    if (!child.connected) return done(false)
    try { child.send({check:nonce}) } catch { done(false) }
  })
}

function syncApp(base) {
  if (process.platform !== 'darwin' && !process.env.BLANK_MAC_BIN) return
  const cli = join(base,'program/blank/mac/blank')
  if (existsSync(cli)) execFile(cli,['app'],{timeout:60000},() => {})
}

export async function supervise(base,home) {
  process.umask(0o077)
  let child, stopping = false
  for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => { stopping = true; child?.kill() })
  const pair = pairs(base,home)
  while (!stopping) {
    const trying = !!pair.state.trial
    child = fork(join(base,'program/blank/server/start.mjs'),[],{execArgv:[],env:{...process.env,BLANK_BASE:base,BLANK_HOME:home}})
    let change, grace
    const timeout = trying && setTimeout(() => child.kill('SIGKILL'),60000)
    const code = await new Promise(resolve => {
      child.once('exit',resolve)
      child.on('message',msg => {
        if (msg.ready && !grace) grace = setTimeout(async () => {
          if (stopping || !child.connected) return
          if (trying) {
            const ok = await healthy(child,msg.port)
            if (stopping) return
            if (!ok || !child.connected) { child.kill('SIGKILL'); return }
            clearTimeout(timeout)
            pair.finish(true)
            syncApp(base)
          } else {
            clearTimeout(timeout)
          }
          if (child.connected) child.send({running:pair.state})
        },trying ? 1500 : 0)
        if (msg.change) change = msg.change
      })
    })
    clearTimeout(timeout); clearTimeout(grace)
    if (pair.state.trial) { pair.finish(false); continue }
    if (code !== 0 || !change || stopping) return
    pair.begin(change)
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv[2] === '--recover') pairs(import.meta.dirname,process.env.BLANK_HOME)
  else await supervise(import.meta.dirname,process.env.BLANK_HOME)
}
