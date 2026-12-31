import { available } from './voice/transcribe.mjs'
import { mask } from './pi/mask.mjs'
import { current, lately, unread } from '../core/state.mjs'
import { readDrawing, writeDrawing } from '../core/drawing.mjs'

// The first sentence is the title when it is short enough to be one. A bold
// opening that ends like a sentence is one too. Otherwise the words stand alone.
const lead = [/^\*\*(?=.{1,112}?\*\*)[^*]+?(?:[.!?:]\*\*|\*\*[.!?:])(?=\s|$)/,/^.{12,110}?[.!?](?:\*\*|["”’)])*(?=\s|$)/,/^.{1,110}$/]
export function words(text) {
  if (text == null) return null
  const clean = mask(text).trim(), line = clean.split('\n',1)[0]
  const title = lead.map(rule => rule.exec(line)?.[0]).find(Boolean) ?? ''
  const cut = title.split('**').length % 2 === 0 ? '**' : '' // a bold run that goes on after the title
  return {title:title.replace(/^#+ +/,'').replaceAll(/\*\*|`/g,'').replaceAll(/\[([^\]]*)\]\([^)]*\)/g,'$1') || null,
    body:(cut + clean.slice(title.length).trim()).trim()}
}
// A drawing the list no longer allows is none, and its card is its words.
function sketch(drawing) {
  if (!drawing) return null
  try { return writeDrawing(readDrawing(drawing),mask) } catch { return null }
}
const label = said => said && {title:said.title ?? said.body.slice(0,76) + '…',body:''}
export function humanize(slug) {
  const text = String(slug).replace(/[-_]+/g,' ').trim()
  return text ? text[0].toUpperCase() + text.slice(1) : String(slug)
}

// What is left of each of his subscriptions. Claude also says it with every answer, so the record knows it sooner.
const SERVICE = {'claude-code':'Claude','openai-codex':'ChatGPT',google:'Gemini'}
function usage(events, left) {
  const said = events.findLast(e => e?.type === 'usage' && e.provider === 'claude-code' && e.limits?.length)?.limits
  const all = Object.entries(SERVICE).map(([id,name]) => ({id,name,windows:((id === 'claude-code' && said) || left.get(id) || []).map(({name,used,resets}) => ({name,used,resets}))}))
  return all.some(s => s.windows.length) ? all : null
}

// Paths, launch addresses, speech and the private event stream stay server-side.
export function views(store, files, picture, { work = new Map(), extraWork = () => [], waiting = new Map(), left = new Map(), model = () => null, weather = () => null, inbox = () => ({ connected: false }), projectNames = new Map(), ephemeral = () => null, onboarding = () => false } = {}, preview = true) {
  const { catalog } = store, full = new WeakMap(), brief = new WeakMap(), liveCards = new WeakSet()
  const names = projectNames instanceof Map ? projectNames : new Map()
  function card(c) {
    const it = full.get(c)
    if (it && !liveCards.has(c) && it.versions.every(v => v.picked === (catalog.words.get(v.v).picked ?? null) && !ephemeral(v.v))) return it
    let hasLive = false
    const made = {...c,versions:c.versions.map(v => {
      const { at, text, choices = null, picked = null, drawing = null, say } = catalog.words.get(v.v)
      const live = ephemeral(v.v)
      if (live) hasLive = true
      return {...v,at,words:words(text),choices,picked,drawing:sketch(live ?? drawing),say:Boolean(say)}
    })}
    if (hasLive) liveCards.add(c); else liveCards.delete(c)
    full.set(c,made)
    return made
  }
  // An older card on a slow line is its name first, and its words right after.
  function light(c) {
    const it = card(c)
    if (!brief.has(it)) brief.set(it,{...it,versions:it.versions.map(v => ({...v,words:v === it.versions.at(-1) ? label(v.words) : null,drawing:null}))})
    return brief.get(it)
  }
  const near = (s,own) => new Set([...s.cards.slice(0,40),...unread(s),...lately(s)].map(c => c.key)
    .concat(own.flatMap(d => [...d.run ?? [],...d.stack.map(p => p.key)])))

  // `sent` is what one window already has. Only what differs from it goes out:
  // an unchanged card is its key alone, and the other parts are left out.
  return (device, sent) => {
    const { state } = store, pics = new Map()
    const image = seq => {
      if (!seq) return null
      if (!pics.has(seq)) pics.set(seq,picture(seq))
      return pics.get(seq)
    }
    const target = t => ({name:mask(t.name || t.id),act:t.play || ['video','audio'].includes(t.kind) ? 'Play' : 'Open',kind:t.kind,
      picture:t.missing ? null : image(t.cover ?? (['image','video'].includes(t.kind) ? t.file : null)),missing:!!t.missing,url:t.missing ? null : files.launch(t)})
    const devices = state.devices.filter(d => device === undefined || d.device === device).map(({receipts,...own}) => ({...own,last:Object.keys(receipts).at(-1)}))
    const first = sent && !sent.cards.size && near(state,devices)
    const cards = state.cards.map(c => {
      const it = first && !first.has(c.key) ? light(c) : card(c)
      if (sent?.cards.get(c.key) === it) return c.key
      sent?.cards.set(c.key,it)
      return it
    })
    const targets = {}, targetPics = new Map()
    for (const [id,t] of catalog.targets) {
      const it = target(t), json = sent && JSON.stringify(it)
      if (it.picture) targetPics.set(id,it.picture)
      if (!sent || sent.targets.get(id) !== json) targets[id] = it
      sent?.targets.set(id,json)
    }
    const byId = new Map()
    for (const p of catalog.projects ?? []) {
      if (typeof p?.id !== 'string' || !p.id) continue
      const prev = byId.get(p.id)
      byId.set(p.id,{id:p.id,name:p.name || prev?.name || null,now:p.now || prev?.now || '',cover:p.cover ?? prev?.cover ?? null,
        pic:null,picAt:-Infinity,picSeq:-Infinity})
    }
    for (const c of state.cards) {
      if (c.retired || !c.project) continue
      let p = byId.get(c.project)
      if (!p) byId.set(c.project,p = {id:c.project,name:null,now:'',cover:null,pic:null,picAt:-Infinity,picSeq:-Infinity})
      const pic = c.target ? targetPics.get(c.target) : null
      if (pic) {
        const cur = current(c), at = catalog.words.get(cur.v)?.at ?? 0, seq = Number.parseInt(cur.v,10) || 0
        if (at > p.picAt || (at === p.picAt && seq > p.picSeq)) { p.pic = pic; p.picAt = at; p.picSeq = seq }
      }
    }
    const projects = [...byId.values()].map(p => ({id:p.id,name:mask(names.get(p.id) || p.name || humanize(p.id)),
      now:mask(p.now || ''),picture:p.pic ?? image(p.cover)}))
    const kept = [...catalog.kept?.values() ?? []].reverse().map(k => ({...k,name:mask(k.name)}))
    const view = {type:'view',preview,snapshot:{n:state.n,cards,devices},targets,
      projects,kept,work:[...work.values(),...extraWork()],usage:usage(store.events,left),model:model(),weather:weather(),inbox:inbox(),look:files.look?.(),
      voice:files.voice?.hears ? Boolean(files.voice.hears()) : (available() || Boolean(files.voice?.connected())),
      speaks:files.voice?.practice?.() ? 'practice' : Boolean(files.voice?.connected()),
      voicePending:Boolean(files.voice?.pending?.()),
      ...(onboarding() ? {onboarding:true} : {}),
      waiting:[...waiting.values()].map(({id,kind,text,detail,until,since,choices}) => ({id,kind,text:mask(text),detail:detail && mask(detail),until,since,choices}))}
    if (sent) for (const part of ['projects','kept','work','waiting','usage','model','weather','inbox','look','onboarding']) {
      const json = JSON.stringify(view[part])
      if (sent[part] === json) delete view[part]
      sent[part] = json
    }
    return view
  }
}
export const nothingSent = () => ({cards:new Map(),targets:new Map()})
