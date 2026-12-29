import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pairs } from './boot.mjs'

const change = {version:'3.1.0',ref:'update-3.1.0',text:'Updated.'}
const back = {back:true,ref:'undo-1',text:'Restored.'}
function house(t) {
  const base = mkdtempSync(join(tmpdir(),'pair-')), home = join(base,'home')
  t.after(() => rmSync(base,{recursive:true,force:true}))
  for (const [dir,version] of [['program/blank','old'],['home/plugins','old'],['program.next/blank','new'],['program.next/plugins','new']]) {
    mkdirSync(join(base,dir),{recursive:true})
    writeFileSync(join(base,dir,'which'),version)
  }
  const check = (version,other) => {
    const {state} = pairs(base,home)
    assert.equal(state.trial,undefined)
    const read = dir => readFileSync(join(base,dir,'which'),'utf8')
    assert.deepEqual([read('program/blank'),read('home/plugins')],[version,version])
    if (other) for (const name of ['blank','plugins']) assert.equal(read(join('versions',state.previous ?? state.rejected,name)),other)
    return state
  }
  return {base,home,check}
}

for (const undo of [false,true]) test('SIGKILL at every journal write and rename, including recovery' + (undo ? ' going back' : ''),t => {
  for (const phase of ['accept','recover']) {
    const steps = ['written','intent','save blank','install blank','save plugins','install plugins',
      ...(phase === 'accept' ? [] : ['remove blank','restore blank','remove plugins','restore plugins']),'written','settled']
    for (const [cut,expected] of steps.entries()) {
      const {base,home,check} = house(t)
      if (undo) { const it = pairs(base,home); it.begin(change); it.finish(true) }
      const script = 'import {pairs} from ' + JSON.stringify(new URL('./boot.mjs',import.meta.url).href) + '\n' +
        'let n=0; const it=pairs(process.argv[1],process.env.BLANK_HOME,step=>{ if(n++===' + cut +
        ') { process.stdout.write(step); process.kill(process.pid,"SIGKILL") } });' +
        'it.begin(' + JSON.stringify(undo ? back : change) + '); it.finish(' + (phase === 'accept') + ')'
      const result = spawnSync(process.execPath,['--input-type=module','-e',script,base],{
        encoding:'utf8',env:{...process.env,BLANK_HOME:home,BLANK_PORT:'0'}})
      assert.equal(result.signal,'SIGKILL',result.stderr)
      assert.equal(result.stdout,expected)
      const accepted = expected === 'settled' && phase === 'accept'
      const newer = undo !== accepted
      const state = check(newer ? 'new' : 'old',newer ? 'old' : undo ? 'new' : null)
      if (undo || accepted) assert.equal(state.floor,change.version)
    }
  }
})

test('the installed launcher restores both halves automatically if the new server dies',async t => {
  const {base,home,check} = house(t)
  const boot = join(base,'boot.mjs')
  writeFileSync(boot,readFileSync(new URL('./boot.mjs',import.meta.url)))
  for (const dir of ['program','program.next']) mkdirSync(join(base,dir,'blank/server'))
  writeFileSync(join(base,'program/blank/server/start.mjs'),
    'process.send({ready:true}); process.once("message",({running})=>{if (!running.notice) process.send({change:' + JSON.stringify(change) + '})})')
  writeFileSync(join(base,'program.next/blank/server/start.mjs'),'process.exit(1)')
  const child = fork(boot,[],{env:{...process.env,BLANK_HOME:home,BLANK_PORT:'0'}})
  t.after(() => { if (child.exitCode === null) child.kill() })
  assert.deepEqual(await once(child,'exit',{signal:AbortSignal.timeout(10000)}),[0,null])
  const state = check('old')
  assert.match(state.notice.text,/put blank/)
  assert.equal(state.floor,change.version)
})

test('personal plugin edits from a failed trial, a second undo, or default uninstall are preserved in home',t => {
  const {base,home} = house(t)
  const p = pairs(base,home)
  p.begin(change)
  writeFileSync(join(home,'plugins/during-trial'),'mine')
  p.finish(false)
  assert.equal(readFileSync(join(home,'plugins/which'),'utf8'),'old')
  assert.match(p.state.notice.text,/plugins-saved/)
  rmSync(join(base,'program.next'),{recursive:true,force:true})
  const saved = readdirSync(join(home,'plugins-saved'),{recursive:true})
  assert.ok(saved.some(f => f.endsWith('during-trial') && readFileSync(join(home,'plugins-saved',f),'utf8') === 'mine'))

  const next = house(t)
  const q = pairs(next.base,next.home)
  q.begin(change); q.finish(true)
  writeFileSync(join(next.home,'plugins/after-first'),'kept')
  q.begin(back); q.finish(true)
  for (const name of ['blank','plugins']) {
    mkdirSync(join(next.base,'program.next',name),{recursive:true})
    writeFileSync(join(next.base,'program.next',name,'which'),'newer')
  }
  const r = pairs(next.base,next.home)
  r.begin({...change,version:'3.2.0'}); r.finish(true)
  r.begin({...back,ref:'undo-2'}); r.finish(true)
  pairs(next.base,next.home)
  const kept = readdirSync(join(next.home,'plugins-saved'),{recursive:true})
  assert.ok(kept.some(f => f.endsWith('after-first') && readFileSync(join(next.home,'plugins-saved',f),'utf8') === 'kept'))
})

test('a plugin recreated after a cut does not block recovery and a second cut keeps both copies',t => {
  for (const undo of [false,true]) {
    const {base,home} = house(t)
    if (undo) { const init = pairs(base,home); init.begin(change); init.finish(true) }
    const cutScript = 'import {pairs} from ' + JSON.stringify(new URL('./boot.mjs',import.meta.url).href) + '\n' +
      'pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if (s==="save plugins") process.kill(process.pid,"SIGKILL") }).begin(' +
      JSON.stringify(undo ? back : change) + ')'
    const first = spawnSync(process.execPath,['--input-type=module','-e',cutScript,base],{encoding:'utf8',env:{...process.env,BLANK_HOME:home}})
    assert.equal(first.signal,'SIGKILL',first.stderr)
    mkdirSync(join(home,'plugins/look'),{recursive:true})
    writeFileSync(join(home,'plugins/look/name'),'edit-1')
    // Cut recovery right after removing the unexpected live plugins, recreate plugins again, then finish recovery.
    const secondCut = 'import {pairs} from ' + JSON.stringify(new URL('./boot.mjs',import.meta.url).href) + '\n' +
      'pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if (s==="remove plugins") process.kill(process.pid,"SIGKILL") })'
    const second = spawnSync(process.execPath,['--input-type=module','-e',secondCut,base],{encoding:'utf8',env:{...process.env,BLANK_HOME:home}})
    assert.equal(second.signal,'SIGKILL',second.stderr)
    mkdirSync(join(home,'plugins/look'),{recursive:true})
    writeFileSync(join(home,'plugins/look/name'),'edit-2')
    assert.doesNotThrow(() => pairs(base,home))
    assert.equal(readFileSync(join(home,'plugins/which'),'utf8'),undo ? 'new' : 'old')
    const saved = readdirSync(join(home,'plugins-saved'),{recursive:true})
      .filter(f => f.endsWith('look/name'))
      .map(f => readFileSync(join(home,'plugins-saved',f),'utf8'))
      .sort()
    assert.deepEqual(saved,['edit-1','edit-2'])
  }
})

test('a trial child whose HTTP listener closes during grace rolls back automatically',async t => {
  const {base,home,check} = house(t)
  const boot = join(base,'boot.mjs')
  writeFileSync(boot,readFileSync(new URL('./boot.mjs',import.meta.url)))
  for (const dir of ['program','program.next']) mkdirSync(join(base,dir,'blank/server'))
  writeFileSync(join(base,'program/blank/server/start.mjs'),
    'process.send({ready:true}); process.once("message",({running})=>{if (!running.notice) process.send({change:' + JSON.stringify(change) + '})})')
  writeFileSync(join(base,'program.next/blank/server/start.mjs'),`
    import {createServer} from 'node:http'
    import {once} from 'node:events'
    const http = createServer((req,res) => res.end('{"ok":true}'))
    http.listen(0,'127.0.0.1')
    await once(http,'listening')
    process.send({ready:true,port:http.address().port})
    await new Promise(resolve => http.close(resolve))
    process.on('message',() => {})`)
  const child = fork(boot,[],{env:{...process.env,BLANK_HOME:home,BLANK_PORT:'0'}})
  t.after(() => { if (child.exitCode === null) child.kill() })
  assert.deepEqual(await once(child,'exit',{signal:AbortSignal.timeout(10000)}),[0,null])
  const state = check('old')
  assert.equal(state.floor,change.version)
})

test('install.sh repairs or refuses an incomplete swap and uninstall.sh preserves plugins after a cut',t => {
  const mkShell = () => {
    const dir = mkdtempSync(join(tmpdir(),'shell-')), base = join(dir,'Library/Application Support/blank'), home = join(dir,'.blank'), bin = join(dir,'bin')
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    mkdirSync(bin,{recursive:true})
    const stub = (name,body) => { writeFileSync(join(bin,name),'#!/bin/sh\n' + body + '\n'); chmodSync(join(bin,name),0o700) }
    stub('uname','if [ "$1" = -s ]; then echo Darwin; else echo arm64; fi')
    stub('plutil','exit 1')
    stub('curl','exit 99')
    for (const [sub,v] of [['program/blank','old'],['program.next/blank','new'],['program.next/plugins','new']]) {
      mkdirSync(join(base,sub,'mac'),{recursive:true})
      writeFileSync(join(base,sub,'which'),v)
      writeFileSync(join(base,sub,'mac/blank'),'#!/bin/sh\nexit 0\n')
      chmodSync(join(base,sub,'mac/blank'),0o700)
    }
    mkdirSync(join(home,'plugins'),{recursive:true})
    writeFileSync(join(home,'plugins/which'),'old')
    mkdirSync(join(home,'threads/one'),{recursive:true})
    writeFileSync(join(home,'threads/one/meta.json'),'{"format":3}')
    writeFileSync(join(base,'boot.mjs'),readFileSync(new URL('./boot.mjs',import.meta.url)))
    const run = script => spawnSync('/bin/bash',[new URL('./' + script,import.meta.url).pathname],{
      encoding:'utf8',cwd:dir,input:'',timeout:4000,env:{HOME:dir,PATH:bin + ':/usr/bin:/bin',BLANK_HOME:home,BLANK_PORT:'0'}})
    return {dir,base,home,run}
  }
  const a = mkShell()
  const cutA = spawnSync(process.execPath,['--input-type=module','-e',
    'import {pairs} from ' + JSON.stringify(new URL('./boot.mjs',import.meta.url).href) + '; pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if(s==="save blank") process.kill(process.pid,"SIGKILL") }).begin(' + JSON.stringify(change) + ')',a.base],
    {encoding:'utf8',env:{...process.env,BLANK_HOME:a.home}})
  assert.equal(cutA.signal,'SIGKILL',cutA.stderr)
  const inst = a.run('install.sh')
  assert.ok(inst.status !== 0 || existsSync(join(a.base,'program/blank/mac/blank')))

  const b = mkShell()
  const cutB = spawnSync(process.execPath,['--input-type=module','-e',
    'import {pairs} from ' + JSON.stringify(new URL('./boot.mjs',import.meta.url).href) + '; pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if(s==="save plugins") process.kill(process.pid,"SIGKILL") }).begin(' + JSON.stringify(change) + ')',b.base],
    {encoding:'utf8',env:{...process.env,BLANK_HOME:b.home}})
  assert.equal(cutB.signal,'SIGKILL',cutB.stderr)
  const uninst = b.run('uninstall.sh')
  assert.equal(uninst.status,0,uninst.stderr)
  assert.equal(readFileSync(join(b.home,'plugins/which'),'utf8'),'old')
})
