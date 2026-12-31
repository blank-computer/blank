// The door for what comes by itself: so far a set time, the 4 am wake. A source is a folder in his plugins with a
// source.mjs and no file named `disabled`. It is looked at every minute, so one is put in or taken out without a restart.
//
//   export default ({home,dir}) => ({look({now,quietFor,events,used,helpers})})    nothing, or {ref,text}: said once to
//   the one conversation. With `once` it is not taken up again after he speaks. `events` is the record, only to read.
//
// `ref` is written in the record with the words. What has its ref there is never said again, whatever restarted.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pkg from '../package.json' with { type:'json' }

const allowedMethods = () => [pkg.blank.hook,...(Array.isArray(pkg.blank.aliases) ? pkg.blank.aliases : pkg.blank.contract > 1 ? ['look'] : [])]

// The live door and the candidate use exactly the same contract. Early, unmarked sources are v1.
// A binding may select only the contract hook or a compatible alias named by the signed contract.
async function load(home,dir,file) {
  const spec = join(dir,'plugin.json')
  const {contract,method = pkg.blank.hook} = existsSync(spec) ? JSON.parse(readFileSync(spec)) : {contract:1}
  if (contract !== pkg.blank.contract) throw Error(`Made for contract ${contract}. Need ${pkg.blank.contract} (${pkg.blank.hook}).`)
  if (!existsSync(file)) return // A plugin can be entirely data.
  const allowed = allowedMethods()
  if (typeof method !== 'string' || !allowed.includes(method))
    throw Error(`Method ${method} is not allowed for ${pkg.blank.hook}.`)
  const source = (await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`)).default({home,dir})
  if (!Object.hasOwn(source,method) || typeof source[method] !== 'function')
    throw Error(`Missing method ${method} for ${pkg.blank.hook}.`)
  return source[method].bind(source)
}

// Run separately with read access to the copy, no writes, commands or sign-ins.
// Returns only fixed diagnostic codes — never raw plugin exception text or private settings.
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const home = process.env.BLANK_HOME, plugins = join(home,'plugins'), failures = []
  const allowed = allowedMethods()
  for (const name of readdirSync(plugins).sort()) {
    const dir = join(plugins,name), file = join(dir,'source.mjs'), specFile = join(dir,'plugin.json')
    if (!statSync(dir).isDirectory() || existsSync(join(dir,'disabled'))) continue
    const dataOnly = !existsSync(file)
    let spec
    try { spec = existsSync(specFile) ? JSON.parse(readFileSync(specFile)) : {contract:1} }
    catch { failures.push({name,code:'bad_spec',dataOnly}); continue }
    const {contract,method = pkg.blank.hook} = spec
    if (contract !== pkg.blank.contract) {
      failures.push({name,code:'contract_mismatch',found:contract,need:pkg.blank.contract,hook:pkg.blank.hook,allowed,dataOnly})
      continue
    }
    if (dataOnly) continue
    if (typeof method !== 'string' || !allowed.includes(method)) {
      failures.push({name,code:'method_not_allowed',hook:pkg.blank.hook,allowed,dataOnly})
      continue
    }
    let source
    try { source = (await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`)).default({home,dir}) }
    catch { failures.push({name,code:'load_failed',dataOnly}); continue }
    if (typeof method !== 'string' || !Object.hasOwn(source,method) || typeof source[method] !== 'function') {
      failures.push({name,code:'missing_method',hook:pkg.blank.hook,allowed,dataOnly})
      continue
    }
    try {
      const it = source[method].call(source,{now:Date.now(),quietFor:0,used:0,helpers:0,events:[]})
      if (it && (typeof it.ref !== 'string' || !it.ref || typeof it.text !== 'string' || !it.text))
        failures.push({name,code:'invalid_return',dataOnly})
    } catch {
      failures.push({name,code:'runtime_failed',dataOnly})
    }
  }
  console.log(JSON.stringify(failures))
}

// `free()`: nothing is being answered and nothing of his waits. `bring(row)`: the row goes to the mind.
export function door(home, store, { free, bring, facts = () => ({}), now = Date.now, beat = 60_000 }) {
  const plugins = join(home,'plugins'), told = new Set()
  let timer, stopped = false
  // Since he last said something, or an answer ended.
  const quietFor = () => now() - (store.events.findLast(r => r?.type === 'turn.ended' || r?.type === 'prompt' && r.from === 'page')?.t ?? 0)

  async function look() {
    for (const name of existsSync(plugins) ? readdirSync(plugins).sort() : []) {
      const dir = join(plugins,name), file = join(dir,'source.mjs')
      if (!existsSync(file) || existsSync(join(dir,'disabled'))) continue
      try {
        const check = await load(home,dir,file)
        if (stopped) return
        const it = free() && check({...facts(),events:store.events,now:now(),quietFor:quietFor()})
        if (it && !store.request(it.ref)) bring(store.commit({type:'prompt',from:'agent',sender:name,ref:it.ref,door:true,...(it.once && {once:true}),blocks:[{type:'text',text:it.text}]}))
      } catch (error) {
        const why = `The source ${name}: ${error.message}`
        if (!told.has(why)) console.error(why)
        told.add(why)
      }
    }
  }
  const next = () => look().catch(error => console.error('The door: ' + error.message)).finally(() => { if (!stopped) timer = setTimeout(next,beat) })
  return {start:() => { if (!timer) next() }, stop() { stopped = true; clearTimeout(timer) }}
}
