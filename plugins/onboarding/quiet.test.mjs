import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hidden, quietSignIn } from './quiet.mjs'

const until = async (it, want) => { for (let i = 0; i < 200 && it.state().at !== want; i++) await new Promise(r => setTimeout(r,20)); assert.equal(it.state().at,want) }
function place(t) {
  const dir = mkdtempSync(join(tmpdir(),'claude-in-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return {dir,env:{PATH:process.env.PATH,BLANK_HOME:dir,PI_CLAUDE_CODE_CONFIG_DIR:join(dir,'sign-ins/claude')}}
}
const sh = text => ['/bin/bash','-c',text]
test('it fetches, signs in with its own folder, and says only how far it is',async t => {
  const {dir,env} = place(t)
  const it = quietSignIn({env,on:{'claude-code':{first:sh('sleep .1'),login:sh(`echo "$CLAUDE_CONFIG_DIR" > '${dir}/used'; while [ ! -e '${dir}/yes' ]; do sleep .02; done`),env:{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR}}}})
  assert.equal(it.state().at,'none')
  it.start('claude-code'); assert.equal(it.state().at,'fetching')
  await until(it,'browser')
  writeFileSync(join(dir,'yes'),''); await until(it,'done')
  assert.equal(readFileSync(join(dir,'used'),'utf8').trim(),env.PI_CLAUDE_CODE_CONFIG_DIR)
})
test('no download is offline, and nothing is opened',async t => {
  const {dir,env} = place(t), it = quietSignIn({env,on:{'claude-code':{first:sh('exit 1'),login:sh(`touch '${dir}/opened'`),env:{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR}}}})
  it.start('claude-code'); await until(it,'offline'); assert(!existsSync(join(dir,'opened')))
})
test('a sign-in that ends or takes too long says so, and can begin again',async t => {
  const {dir,env} = place(t), it = quietSignIn({env,longest:300,on:{'claude-code':{first:sh('exit 0'),login:sh(`[ -e '${dir}/twice' ] && exit 0; touch '${dir}/twice'; exec sleep 30`),env:{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR}}}})
  it.start('claude-code'); await until(it,'ended'); it.start('claude-code'); await until(it,'done')
})
test('asked again while the browser is open, the old sign-in is stopped and cannot speak for the new one',async t => {
  const {dir,env} = place(t), it = quietSignIn({env,on:{'claude-code':{first:sh('exit 0'),login:sh(`echo $$ >> '${dir}/pids'; exec sleep 30`),env:{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR}}}})
  it.start('claude-code'); await until(it,'browser'); await new Promise(r => setTimeout(r,150))
  it.start('claude-code'); await until(it,'browser'); await new Promise(r => setTimeout(r,250))
  assert.equal(it.state().at,'browser')
  const [one,two] = readFileSync(join(dir,'pids'),'utf8').trim().split('\n').map(Number)
  assert.throws(() => process.kill(one,0)); process.kill(two)
  await until(it,'ended')
})

test('default quiet sign-ins are Claude, ChatGPT, and Gemini (no other)',() => {
  const it = quietSignIn({env:{}})
  assert.deepEqual([it.has('claude-code'),it.has('openai-codex'),it.has('google'),it.has('other')],[true,true,true,false])
})

test('google quiet sign-in installs standalone agy CLI if needed, signs in, and calls onDone',async t => {
  const {dir,env} = place(t), doneIds = []
  const it = quietSignIn({
    env,
    onDone: id => doneIds.push(id),
    on:{google:{first:sh(`sleep .05; touch '${dir}/installed'`),login:sh(`test -e '${dir}/installed' && touch '${dir}/signed'`),window:true}},
  })
  it.start('google'); assert.equal(it.state().at,'fetching')
  await until(it,'done')
  assert.ok(existsSync(join(dir,'installed')))
  assert.ok(existsSync(join(dir,'signed')))
  assert.deepEqual(doneIds,['google'])
})

test('a sign-in that wants a terminal has one, and nobody sees a window',async t => {
  const {dir,env} = place(t), windows = []
  const asks = join(dir,'asks'); writeFileSync(asks,`#!/bin/bash\n[ -t 0 ] && [ -t 1 ] && [ "$1" = login ] && sleep .3 && touch '${dir}/tty'\n`); chmodSync(asks,0o700)
  const it = quietSignIn({env,terminal:async id => windows.push(id),on:{'openai-codex':{login:hidden(asks,'login'),window:true}}})
  it.start('openai-codex'); await until(it,'done')
  assert(existsSync(join(dir,'tty'))); assert.deepEqual(windows,[]); assert.equal(it.state().id,'openai-codex')
})
test('where that fails at once the window opens after all, and one given up later opens nothing',async t => {
  const {env} = place(t), windows = [], on = {'openai-codex':{login:sh('exit 1'),window:true},'claude-code':{login:sh('sleep .3; exit 1'),window:true}}
  const it = quietSignIn({env,terminal:async id => windows.push(id),atOnce:200,on})
  it.start('openai-codex'); await until(it,'window'); assert.deepEqual(windows,['openai-codex'])
  it.start('claude-code'); await until(it,'ended'); assert.deepEqual(windows,['openai-codex'])
})
test('another provider picked meanwhile ends the first before it begins',async t => {
  const {dir,env} = place(t), one = `trap "rm -f '${dir}/busy'; exit 1" TERM; touch '${dir}/busy'; while :; do sleep .02; done`
  const it = quietSignIn({env,on:{'claude-code':{login:sh(one)},'openai-codex':{login:sh(`[ ! -e '${dir}/busy' ]`)}}})
  it.start('claude-code'); for (let i = 0; i < 100 && !existsSync(join(dir,'busy')); i++) await new Promise(r => setTimeout(r,20))
  it.start('openai-codex'); await until(it,'done'); assert.equal(it.state().id,'openai-codex')
})

test('a sign-in with a hidden terminal that fails is not taken for a finished one',async t => {
  const {dir,env} = place(t), no = join(dir,'no'); writeFileSync(no,'#!/bin/bash\nsleep .3; exit 5\n'); chmodSync(no,0o700)
  const it = quietSignIn({env,atOnce:0,on:{'openai-codex':{login:hidden(no),window:true}}})
  it.start('openai-codex'); await until(it,'ended')
})
