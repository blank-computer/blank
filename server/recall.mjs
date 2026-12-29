// The record, for blank to look something up: his exact words, the answers, and the cards. It only reads.
// This conversation is in memory. The ones before it are lines on disk (its `threads` and `record`), found with ripgrep, or read one by one where there is none.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { mask } from './pi/mask.mjs'
import { ranking, stems } from './rank.mjs'

const plain = s => s.toLowerCase().replaceAll('’',"'")
const SMALL = new Set('a an the and or of to in on for is it i me my we you that this what did do was with about'.split(' '))
// "in quotes" is one thing to find, the rest word by word.
function terms(text) {
  const all = [...plain(text).matchAll(/"([^"]+)"|[^\s"]+/g)].map(m => m[1] ?? m[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,'')).filter(Boolean)
  const some = all.filter(w => !SMALL.has(w))
  return [...new Set(some.length ? some : all)]
}
// One line of the record as who said what, or null when nobody said it. What a program wrote in his place is not his.
const MADE = /^(This session is being continued from a previous|Continuing thread \S+ after a|Message from (parent )?thread )/
export function said(e) {
  if (e?.type === 'prompt') {
    const text = (e.blocks ?? []).map(b => b.text ?? '').join('\n').trim()
    if (!text || ['limit','again','welcome','carry'].includes(e.from)) return null
    const his = e.from !== 'agent' && !MADE.test(text)
    return {his,who:his ? 'he said' : e.door && !e.worker ? 'came by itself' : 'from a helper',text}
  }
  if (e?.type === 'message' && e.text?.trim()) return {who:e.parent ? 'a helper' : 'blank',text:e.text,keys:(e.cards ?? []).map(c => c.key).filter(Boolean)}
  if (e?.type === 'shown') return {who:'shown',text:[e.title,e.path ?? e.url,e.text].filter(Boolean).join(' · '),keys:e.core?.map(c => c.key).filter(Boolean)}
  if (e?.type === 'answered' && e.answer != null) return {his:true,who:'he answered',text:typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer)}
  return null
}
const when = t => t ? new Date(t).toLocaleString('sv').slice(0,16) : ''
const time = (s, end) => {
  if (!s) return end ? Infinity : -Infinity
  const at = Date.parse(/^\d{4}-\d\d-\d\d$/.test(s) ? s + (end ? 'T23:59:59' : 'T00:00:00') : s)
  if (Number.isNaN(at)) throw Error('a day is written 2026-12-24')
  return at
}
const FULL = 24_000, MOST = 20

export function recall(home, store) {
  const index = ranking()
  let read = 0
  // The lines of the older conversations that hold the longest word. Few enough to read whole.
  const older = word => new Promise(done => execFile('rg',['-i','--no-ignore','--no-heading','--with-filename','--null','--line-number','--max-columns','400000','-F','-g','log.jsonl','-g','!threads/one/**','-e',word,...['threads','record'].filter(d => existsSync(join(home,d)))],
    {cwd:home,maxBuffer:256 * 1024 * 1024,timeout:20_000},(error,out) => done(error?.code === 'ENOENT' ? slowly(word) : error && error.code !== 1 ? null : out.split('\n').flatMap(line => {
      const cut = line.indexOf('\0'), [,seq,json] = /^(\d+):(.*)$/s.exec(line.slice(cut + 1)) ?? []
      if (!json || !/"type":"(prompt|message|shown|answered)"/.test(json)) return []
      try { return [{...JSON.parse(json),seq:+seq,thread:line.slice(0,cut).split('/').at(-2)}] } catch { return [] }
    }))))
  function slowly(word) {
    try {
      return ['threads','record'].filter(d => existsSync(join(home,d))).flatMap(d => readdirSync(join(home,d),{recursive:true}).map(f => join(d,f)))
        .filter(f => f.endsWith('/log.jsonl') && f !== 'threads/one/log.jsonl').flatMap(f => readFileSync(join(home,f),'utf8').split('\n').flatMap((json,i) => {
          if (json.length > 400_000 || !json.toLowerCase().includes(word.toLowerCase()) || !/"type":"(prompt|message|shown|answered)"/.test(json)) return []
          try { return [{...JSON.parse(json),seq:i + 1,thread:f.split('/').at(-2)}] } catch { return [] }
        }))
    } catch { return null }
  }
  const head = (e, s) => `${e.thread ? e.thread + ' ' : ''}#${e.seq} ${when(e.t)} ${s.who}${s.keys?.length ? ' on card ' + s.keys.join(', ') : ''}:`
  const whole = (e, s) => head(e,s) + '\n' + s.text
  // As much as fits, and never a silent end.
  function fit(parts) {
    let out = ''
    for (const [n,p] of parts.entries()) {
      if (out && out.length + p.length > FULL) return out + `\n\n(${parts.length - n} more left out: ask for less at once.)`
      out += (out && '\n\n') + (p.length > FULL ? p.slice(0,FULL) + ' … (cut here)' : p)
    }
    return mask(out)
  }

  return async function record({ find, his, from, to, card, line, thread, around = 0 }) {
    if (card) {
      const c = store.state.cards.find(c => c.key === card)
      if (!c) throw Error('no card has that key')
      return fit([`Card ${card}, newest words first.`,...c.versions.toReversed().map(({v}) => {
        const { at, text } = store.catalog.words.get(v)
        return `#${v.split(':')[0]} ${when(at)}:\n${text ?? '(no words)'}`
      })])
    }
    if (line) {
      let rows = store.events
      if (thread && thread !== 'one') {
        if (!/^[\w-]{1,80}$/.test(thread)) throw Error('no such thread')
        const file = ['threads','record'].map(d => join(home,d,thread,'log.jsonl')).flatMap(f => { try { return [readFileSync(f,'utf8')] } catch { return [] } })[0]
        if (!file) throw Error('no such thread')
        rows = file.split('\n').map((l,i) => { try { return {...JSON.parse(l),seq:i + 1,thread} } catch { return null } })
      }
      const at = +line - 1, near = Math.min(10,Math.max(0,+around || 0)), here = said(rows[at])
      if (!here) throw Error('nobody said anything on that line')
      const side = (step, out = []) => { for (let i = at + step; rows[i] !== undefined && out.length < near; i += step) { const s = said(rows[i]); if (s) out.push(whole(rows[i],s)) } return out }
      return fit([...side(-1).reverse(),whole(rows[at],here),...side(1)])
    }
    const words = terms(find ?? ''), start = time(from), end = time(to,true), wanted = String(his) === 'true'
    if (!words.length && start === -Infinity) throw Error('say what to find, a day to read from, a card or a line')
    const fits = ({e,s}) => (!wanted || s.his) && e.t >= start && e.t <= end
    // A day is read in order.
    if (!words.length) {
      const day = store.events.map(e => ({e,s:said(e)})).filter(d => d.s && fits(d))
      return day.length ? fit(day.map(({e,s}) => whole(e,s))) : 'Nothing was said then.'
    }
    // A search gives the best first. What was said since the last one is added to the index now.
    for (; read < store.events.length; read++) { const e = store.events[read], s = said(e); if (s) index.add({e,s},s.text) }
    const sought = new Set(stems(find)), longest = all => all.reduce((a,b) => b.length > a.length ? b : a)
    // The stem finds every form of the word; a y may stand for ies.
    const before = await older(sought.size ? longest([...sought]).replace(/(?<=.{3})y$/,'') : longest(words))
    const others = (before ?? []).flatMap(e => { const s = said(e); return s ? [{doc:{e,s},text:s.text}] : [] })
    // Only small words, as in "will it": nothing to weigh, so the lines that hold them all, the newest first.
    const ranked = (sought.size ? index.find(find,others).map(h => h.doc)
      : [...store.events.map(e => ({e,s:said(e)})),...others.map(o => o.doc)].filter(d => d.s && words.every(w => plain(d.s.text).includes(w))).sort((a,b) => b.e.t - a.e.t)).filter(fits)
    const phrases = [...plain(find).matchAll(/"([^"]+)"/g)].map(m => m[1])
    const exact = ranked.filter(d => phrases.every(x => plain(d.s.text).includes(x))), best = exact.length ? exact : ranked
    if (!best.length) return 'Nothing in the record holds that.'
    // The stretch of a line that holds the most of what was looked for.
    const piece = text => {
      const at = [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)].map(m => [m.index,stems(m[0])[0]]).filter(m => sought.has(m[1]))
      let most = 0, from = 0
      for (const [n,[i]] of at.entries()) {
        const held = new Set()
        for (let k = n; k < at.length && at[k][0] < i + 400; k++) held.add(at[k][1])
        if (held.size > most) { most = held.size; from = i }
      }
      from = Math.max(0,from - 60)
      return (from ? '…' : '') + text.slice(from,from + 480).replace(/\s+/g,' ') + (text.length > from + 480 ? '…' : '')
    }
    return fit([[`${best.length} found, best first`,phrases.length && !exact.length && 'none with the exact phrase',best.length > MOST && `the first ${MOST} here`,!before && 'the older conversations could not be read'].filter(Boolean).join(', ') + '.',
      ...best.slice(0,MOST).map(({e,s}) => head(e,s) + ' ' + piece(s.text))])
  }
}
