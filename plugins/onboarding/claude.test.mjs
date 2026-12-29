import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { claudeSignIn } from './claude.mjs'

const until = async (it, want) => { for (let i = 0; i < 200 && it.state() !== want; i++) await new Promise(r => setTimeout(r,20)); assert.equal(it.state(),want) }
function place(t) {
  const dir = mkdtempSync(join(tmpdir(),'claude-in-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return {dir,env:{PATH:process.env.PATH,BLANK_HOME:dir,PI_CLAUDE_CODE_CONFIG_DIR:join(dir,'sign-ins/claude')}}
}
const sh = text => ['/bin/bash','-c',text]
test('it fetches, signs in with its own folder, and says only how far it is',async t => {
  const {dir,env} = place(t)
  const it = claudeSignIn({env,fetcher:sh('sleep .1'),login:sh(`echo "$CLAUDE_CONFIG_DIR" > '${dir}/used'; while [ ! -e '${dir}/yes' ]; do sleep .02; done`)})
  assert.equal(it.state(),'none')
  it.start(); assert.equal(it.state(),'fetching')
  await until(it,'browser')
  writeFileSync(join(dir,'yes'),''); await until(it,'done')
  assert.equal(readFileSync(join(dir,'used'),'utf8').trim(),env.PI_CLAUDE_CODE_CONFIG_DIR)
})
test('no download is offline, and nothing is opened',async t => {
  const {dir,env} = place(t), it = claudeSignIn({env,fetcher:sh('exit 1'),login:sh(`touch '${dir}/opened'`)})
  it.start(); await until(it,'offline'); assert(!existsSync(join(dir,'opened')))
})
test('a sign-in that ends or takes too long says so, and can begin again',async t => {
  const {dir,env} = place(t), it = claudeSignIn({env,fetcher:sh('exit 0'),login:sh(`[ -e '${dir}/twice' ] && exit 0; touch '${dir}/twice'; exec sleep 30`),longest:300})
  it.start(); await until(it,'ended'); it.start(); await until(it,'done')
})
test('asked again while the browser is open, the old sign-in is stopped and cannot speak for the new one',async t => {
  const {dir,env} = place(t), it = claudeSignIn({env,fetcher:sh('exit 0'),login:sh(`echo $$ >> '${dir}/pids'; exec sleep 30`)})
  it.start(); await until(it,'browser'); await new Promise(r => setTimeout(r,150))
  it.start(); await until(it,'browser'); await new Promise(r => setTimeout(r,250))
  assert.equal(it.state(),'browser')
  const [one,two] = readFileSync(join(dir,'pids'),'utf8').trim().split('\n').map(Number)
  assert.throws(() => process.kill(one,0)); process.kill(two)
  await until(it,'ended')
})
