import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { empty } from '../core/state.mjs'
import { record } from './log.mjs'
import { reminders } from './remind.mjs'

const text = '**Server renewal: today is the day.** Sign in and renew it.'
function bench(t) {
  const dir = mkdtempSync(join(tmpdir(),'remind-')), log = join(dir,'log.jsonl')
  writeFileSync(log,''); writeFileSync(join(dir,'meta.json'),'{"deck":[]}')
  const b = {log,now:new Date('2031-01-03T08:00').getTime(),
    start() {
      const store = record(dir,() => ({state:empty,words:new Map(),targets:new Map()})), rung = []
      b.on = {store,rung,...reminders(store,row => rung.push(row),{now:() => b.now,beat:10}),count:type => store.events.filter(e => e?.type === type).length}
      return b.on
    },
    stop() { b.on?.stop(); b.on?.store.close(); b.on = null }}
  t.after(() => { b.stop(); rmSync(dir,{recursive:true,force:true}) })
  return b
}

test('rings once at its time with its card',async t => {
  const b = bench(t), it = b.start()
  it.remind({at:'2031-01-03T09:00',text})
  await wait(40)
  assert.equal(it.rung.length,0)
  b.now += 3600_000
  await wait(60)
  assert.deepEqual([it.rung.length,it.count('notify'),it.store.state.cards.length],[1,1,1])
})

test('the computer was off, or stopped at any line: it rings late, and only once',async t => {
  const b = bench(t)
  b.start().remind({at:'2031-01-03T09:00',text}); b.stop()
  b.now += 5 * 3600_000
  b.start(); await wait(60); b.stop()
  const lines = readFileSync(b.log,'utf8').trimEnd().split('\n'), first = lines.findIndex(l => l.includes('reminder.set'))
  for (let cut = first + 1; cut <= lines.length; cut++) {
    writeFileSync(b.log,lines.slice(0,cut).join('\n') + '\n')
    const it = b.start(); await wait(60)
    assert.deepEqual([it.count('notify'),it.store.state.cards.length],[1,1],'cut at ' + cut)
    b.stop()
  }
})

test('one can be cancelled, also over a restart; a time that is past or unclear is refused',async t => {
  const b = bench(t), it = b.start()
  const { waiting } = it.remind({at:'2031-01-03T09:00',text})
  assert.equal(waiting[0].at,'2031-01-03 09:00')
  assert.deepEqual(it.remind({cancel:waiting[0].id}).waiting,[])
  for (const at of ['2031-01-03T07:00','tomorrow',undefined]) assert.throws(() => it.remind({at,text}))
  b.stop(); b.now += 7200_000
  const again = b.start(); await wait(40)
  assert.deepEqual([again.rung.length,again.remind({}).waiting.length],[0,0])
})
