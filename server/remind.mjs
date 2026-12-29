// His reminders. They live in the record, so they survive a restart and are in its backup. At the set time this makes
// the card and rings by itself: no model, no allowance and no free moment is needed. If the computer was off, it rings
// late. A reminder is done once its notification is in the record; a crash before that only makes it try again.
import { current } from '../core/state.mjs'
import { mask } from './pi/mask.mjs'
import { words } from './view.mjs'

const local = t => new Date(t).toLocaleString('sv').slice(0,16)

export function reminders(store, publish, { now = Date.now, beat = 60_000 } = {}) {
  const due = new Map()
  for (const r of store.events) {
    if (r?.type === 'reminder.set') due.set(r.id,r)
    else if (r?.type === 'reminder.cancelled') due.delete(r.id)
    else if (r?.type === 'notify' && r.reminder) due.delete(r.reminder)
  }
  function ring({ id, text }) {
    const find = () => store.state.cards.find(c => c.key === id)
    if (!find()) store.commit({type:'message',role:'assistant',text,cards:[{key:id,at:[0,text.length],topic:null}]},
      [{type:'put',key:id,base:null,project:null,v:store.seq + ':0',made:false,target:null}])
    const said = words(text)
    const row = store.commit({type:'notify',reminder:id,key:id,v:current(find()).v,title:mask(said.title ?? 'Reminder'),body:mask(said.body).replace(/\s+/g,' ').slice(0,300)})
    due.delete(id)
    publish(row)
  }
  function look() {
    for (const r of [...due.values()]) if (r.at <= now()) {
      try { ring(r) } catch (error) { console.error(`The reminder ${r.id}: ${error.message}`) }
    }
  }
  const timer = setInterval(look,beat), first = setImmediate(look)
  return {
    stop() { clearInterval(timer); clearImmediate(first) }, // nothing may write once the record is closed
    remind({ at, text, cancel }) {
      if (cancel) {
        if (!due.has(cancel)) throw Error('no such reminder')
        store.commit({type:'reminder.cancelled',id:cancel})
        due.delete(cancel)
      } else if (at || text) {
        const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at) ? new Date(at).getTime() : NaN
        if (!(t > now())) throw Error('at: a time still to come, as 2027-01-03T09:00')
        if (typeof text !== 'string' || !text.trim()) throw Error('missing text: the card he reads then')
        const row = store.commit({type:'reminder.set',id:'remind-' + store.seq,at:t,text})
        due.set(row.id,row)
      }
      return {now:local(now()),waiting:[...due.values()].sort((a,b) => a.at - b.at).map(r => ({id:r.id,at:local(r.at),text:r.text}))}
    }
  }
}
