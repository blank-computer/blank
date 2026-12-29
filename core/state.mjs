// Pure fold over normalized events. n orders accepted changes, v points into
// the conversation. The writer keeps the events, including plays and failures.
export const empty = { n: 0, cards: [], devices: [] }
export const current = card => card.versions.at(-1)
// What was made for Feed and can be opened is met there, and in its own project: never in the cards, nor among what waits.
export const FEED = 'blank-feed'
// The fold itself passes `all`: swipes made before this rule must land where they landed then, or the record cannot be read again.
const fed = c => c.project === FEED && Boolean(c.target)
export const list = (s, project = null, all = false) => s.cards.filter(c => project === null ? all || !fed(c) : c.project === project)
// The parts of one reply share its line, with the things a link in it made known (v is then `line-link-…`).
const line = c => c.versions[0].v.split(/:|-link-/)[0]
// What waits comes up the way it happened: the oldest idea first, and the parts of one reply as they were written. Only a
// lone answer to what he just said comes before the rest. What failed on him is not offered again until there are new words.
export const unread = (s, project, all) => {
  const waits = list(s, project, all).filter(c => !c.retired && current(c).read === false && !(c.failed && c.failedOn === current(c).v))
  return [...waits.filter(c => c.first), ...[...Map.groupBy(waits.filter(c => !c.first), line).values()].reverse().flat()]
}
export const lately = s => s.cards.filter(c => c.made && !c.retired && !c.failed).sort((a, b) => b.born - a.born).slice(0, 10)
const card = (s, key) => s.cards.find(c => c.key === key)
const windowOf = (s, device) => s.devices.find(d => d.device === device)
const id = value => typeof value === 'string' && value.length > 0

// One way goes on: it reads the card and brings the next. The other goes back
// to the card written before it and reads nothing. Which is which stands only here.
export const [FORWARD, BACK] = ['left','right']

// Each window keeps its `run`: the last cards he was on, in order. A card he
// swipes back to goes in before the one he left, so swiping on takes him up
// again before anything new comes. Whatever else he opens follows the card he was on.
const passed = ({ run, stack }) => run ?? stack.slice(-1).flatMap(p => p.key ?? [])
const around = w => {
  const run = passed(w), at = run.indexOf(w.stack.at(-1).key)
  return at < 0 ? [[],[]] : [run.slice(0,at),run.slice(at + 1)]
}
const stays = s => key => s.cards.some(c => c.key === key && !c.retired)
// Back is the next one down his list: the card written before this one, whatever he looked at in between.
// A question stands in no order of writing, so from one, back is the card he was on, and a question he just left comes again.
const question = key => key?.[0] === '?'
export const behind = (s, w) => {
  const was = around(w)[0].findLast(stays(s))
  if (question(w.stack.at(-1).key) || question(was)) return was ?? null
  const top = w.stack.at(-1), cards = list(s, top.project ?? null), at = cards.findIndex(c => c.key === top.key)
  return at < 0 ? null : cards.slice(at + 1).find(c => !c.retired)?.key ?? null
}
export const ahead = (s, w, all) => {
  const pile = unread(s, w.stack.at(-1).project, all), keys = cards => cards.map(c => c.key)
  return [...new Set([...keys(pile.filter(c => c.first)), ...around(w)[1].filter(stays(s)), ...keys(pile)])]
}
function follow(w, stack) {
  const run = passed(w), was = w.stack.at(-1).key, is = stack.at(-1).key
  if (is === was) return run
  const kept = was ? run.slice(0, run.indexOf(was) + 1) : run
  return is ? [...kept.filter(key => key !== is), is].slice(-50) : kept
}

function requireThat(ok, message) {
  if (!ok) throw new RangeError(message)
}

export function front(s, device) {
  const place = windowOf(s, device).stack.at(-1)
  return place.view === 'card' ? { ...place, v: current(card(s, place.key)).v } : place
}

export function observed(s, device) {
  return windowOf(s, device)?.confirmed ? front(s, device) : null
}

// A ticket is for one paint. A visit lasts through reconnects, edits and
// visibility changes, until another navigation or swipe takes its place.
// `before` is where he was when the mind opened something he has not yet seen.
function move(s, device, stack, { pending = false, visit = s.n, before, run } = {}) {
  const old = windowOf(s, device)
  run ??= old ? follow(old, stack) : []
  const d = { device, stack, run, ticket: s.n, confirmed: false, pending, visit, receipts:old?.receipts ?? {} }
  before ??= visit === old?.visit ? old.before : undefined
  if (before) d.before = before
  return { ...s, devices: [...s.devices.filter(w => w.device !== device), d] }
}

function publish(s, e) {
  const { key, project, target, made, base, v, links = [] } = e
  requireThat(id(key) && id(v) && (project === null || id(project)) &&
    (target === null || id(target)) && typeof made === 'boolean', 'invalid identity')
  const old = card(s, key)
  requireThat(old ? current(old).v === base : base === null, 'key or base conflict')
  if (old) {
    requireThat(old.project === project && old.target === target && old.made === made, 'identity conflict')
    requireThat(!old.versions.some(item => item.v === v), 'version already exists')
  } else {
    requireThat(!made || target, 'creation needs a target')
    const owner = target && s.cards.find(c => c.target === target)
    requireThat(!owner, `target belongs to ${owner?.key}`)
  }
  requireThat(links.every(k => k !== key && card(s, k)), 'missing or circular self link')
  const all = new Set(e.links ?? (old ? current(old).links : []))
  // The first words of a thing he was shown without any are no news of it, so they are read when the thing is.
  const late = Boolean(e.late && old)
  const version = { v, links: [...all], read: e.legacy ? 'unknown' : late && current(old).read === true, ...(late && { late }) }
  if (e.type === 'launch') version.shell = true
  const next = { key, project, target, made, born: old?.born ?? s.n, retired: false,
    versions: [...(old?.versions ?? []), version] }
  if (old?.failed) Object.assign(next, { failed: old.failed, failedOn: old.failedOn })
  // `first` is on every card that answers what he said last, and true only while there is just one. Read, it had its turn.
  if (old?.first !== undefined) next.first = old.first && (e.answer || current(old).read === false)
  if (e.answer) {
    const others = s.cards.some(c => c !== old && c.first !== undefined)
    next.first = !others
    if (others) s = { ...s, cards: s.cards.map(c => c.first && c !== old ? { ...c, first: false } : c) }
  }
  // A card keeps the place where its idea first came up. A new one goes before all others.
  const after = s.cards.findIndex(c => line(c) !== line(next))
  s = { ...s, cards: old ? s.cards.with(s.cards.indexOf(old), next) : s.cards.toSpliced(after < 0 ? s.cards.length : after, 0, next) }
  // Only a live card changes beneath the reader. History and a running
  // stage pin their versions, even when their Back destination changes.
  for (const { device, stack, visit } of s.devices) {
    const top = stack.at(-1)
    if (top.view === 'card' && top.key === key) s = move(s, device, stack, { visit })
  }
  return s
}

function read(s, { key, v }) {
  const c = card(s, key)
  requireThat(c?.versions.some(item => item.v === v), 'unknown card version')
  // Also when the words were here before the server heard that he had seen the thing.
  const versions = c.versions.map((item, i) => item.v === v || item.late && c.versions[i-1].v === v ? { ...item, read: true } : item)
  return { ...s, cards: s.cards.map(item => item === c ? { ...c, versions } : item) }
}

// Everything he does is sent in order, so the latest one the server has settles
// all before it. Each of the rest is independent. Keep a refused one for
// inspection, and continue replaying later ones over the committed snapshot.
export function sync(snapshot, page, ack) {
  if (page && page.through > snapshot.n) return page
  let state = snapshot
  const queue = [], rejected = [...(page?.rejected ?? [])], sent = page?.queue ?? []
  const settled = sent.findLastIndex(e => e?.id && (e.id === ack || e.id === windowOf(snapshot,e.device)?.last))
  for (const event of sent.slice(settled + 1)) {
    try {
      const after = step(state, event)
      if (after !== state) queue.push(event)
      state = after
    } catch (error) {
      rejected.push({event, error:error.message})
    }
  }
  return { through:snapshot.n, state, queue, rejected }
}

// What he does lands at once and stays queued until the server has it. It
// names the visit he made it in, so a late one still means what he meant.
export function act(page, device, event) {
  const e = { ...event, device, id:crypto.randomUUID(), visit:windowOf(page.state,device).visit }
  return { ...page, state:step(page.state,e), queue:[...page.queue,e] }
}

export function swipe(page, device, shown, direction) {
  const { state } = page, top = front(state, device), w = windowOf(state, device)
  requireThat(shown?.view === 'card' && top.view === 'card' && shown.key === top.key, 'no card in hand')
  if (direction === BACK) {
    const next = behind(state, w)
    // With none before it there is nothing to tell.
    return next === null ? page : act(page, device, { type:'swipe', key:shown.key, v:shown.v, direction, next })
  }
  const [was, is] = card(state, top.key).versions.slice(-2), added = is?.late && was.v === shown.v
  const on = ahead(state, w), newer = top.v !== shown.v && !added && on.includes(top.key)
  const next = newer ? top.key : on.find(key => key !== top.key) ?? null
  return act(page, device, { type:'swipe', key:shown.key, v:shown.v, direction, next })
}

// Unwind a loop, except that tapping a list row always keeps that list below it.
function enter(stack, place) {
  const i = stack.findIndex(p => p.view === place.view &&
    (place.view === 'card' ? p.key === place.key : p.project === place.project))
  if (i < 0) return [...stack,place]
  const fromList = place.view === 'card' && stack.at(-1).view === 'list'
  return [...(fromList ? stack.filter(p => p.key !== place.key) : stack.slice(0,i)),place]
}

// Swipes from one deck can settle independently. A new navigation changes
// the prefix. A swipe changes only the suffix so a late mind open waits.
const deck = visit => String(visit).split('/')[0]

// The window as he had it when he made this move. If the mind has since put
// something there that he had not seen, his own move wins and the new thing
// waits. Null when he has moved on from there.
function asHeSaw(w, visit) {
  if (deck(visit) === deck(w.visit)) return w
  return w.before && deck(visit) === deck(w.before.visit) ? { ...w, ...w.before, before:undefined } : null
}

function applySwipe(s, w, e) {
  requireThat(w && id(e.id) &&
    (id(e.visit) || Number.isSafeInteger(e.visit)) && [FORWARD,BACK].includes(e.direction), 'invalid swipe')
  requireThat(e.next === null || card(s,e.next), 'unknown destination')
  const back = e.direction === BACK, here = asHeSaw(w, e.visit), top = here?.stack.at(-1)
  if (!back) s = read(s, e)
  if (top?.view !== 'card') return s
  // Back is the card he names, wherever he is by now. Going on, one that no
  // longer waits gives way to the first that does.
  const under = here.stack.slice(0,-1), run = passed(here), on = ahead(s,here,true)
  const next = back || e.next === null || on.includes(e.next) ? e.next : on[0]
  const opener = back && under.at(-1).view === 'card' && under.at(-1).key === next
  const stack = !next || opener ? under
    : enter(under,{...top,key:next,project:card(s,next).project === top.project ? top.project : null})
  const rest = run.filter(key => key !== next), at = Math.max(0,rest.indexOf(top.key))
  const kept = back && next ? rest.toSpliced(at,0,next).slice(-50)
    : run.indexOf(next) > run.indexOf(top.key) ? run : follow(here,stack)
  return move(s,w.device,stack,{run:kept,visit:deck(e.visit) + '/' + e.id})
}

const matches = (actual, expected) => actual === expected || Boolean(actual && expected) &&
  typeof actual === 'object' && Object.keys(actual).length === Object.keys(expected).length &&
  Object.keys(expected).every(k => matches(actual[k],expected[k]))

// A retry of the same event changes nothing. The latest 32 are kept to tell.
export function step(state, e) {
  const w = windowOf(state, e.device)
  if (!w || !e.id) return apply(state, e)
  const kept = w.receipts ?? {} // a page is not sent its own
  if (Object.hasOwn(kept, e.id)) {
    requireThat(matches(e, kept[e.id]), e.type + ' conflict')
    return state
  }
  const s = apply(state, e)
  const receipts = Object.fromEntries([...Object.entries(kept),[e.id,{...e}]].slice(-32))
  return { ...s, devices:s.devices.map(d => d.device === e.device ? { ...d, receipts } : d) }
}

function apply(state, e) {
  let s = { ...state, n: state.n + 1 }
  if (e.type === 'put') return publish(s, e)
  if (e.type === 'move') {
    const c = card(s,e.key)
    requireThat(c && (id(e.project) || e.project === null), 'invalid move')
    return {...s,cards:s.cards.map(item => item === c ? {...c,project:e.project} : item)}
  }
  // The same thing is somewhere else now: what failed at the old address says nothing about it.
  if (e.type === 'address') {
    const c = card(s,e.key)
    requireThat(c?.target, 'nothing to move')
    return {...s,cards:s.cards.map(item => item === c ? {...c,failed:undefined,failedOn:undefined} : item)}
  }
  if (e.type === 'retire') {
    const c = card(s, e.key)
    requireThat(c && current(c).v === e.base, 'stale retirement')
    return { ...s, cards: s.cards.map(item => item === c ? { ...c, retired: true } : item) }
  }

  const mind = e.type === 'launch' || e.type === 'open' && e.by === 'mind'
  const device = e.device ?? (mind ? s.origin?.device : null)
  const project = e.project ?? null
  let w = windowOf(s, device)
  requireThat(id(device) && (project === null || id(project)), 'invalid device or project')
  // His projects are a way to look at the list, so a window kept at them opens on that.
  if (e.type === 'join') return move(s, device, w?.stack.map(p => p.view === 'projects' ? { view: 'list', project: null } : p) ?? [{ view: 'home' }], { visit: w?.visit })
  if (e.type === 'swipe') return applySwipe(s, w, e)
  if (e.type === 'prompt' && w) {
    const visits = Object.fromEntries(s.devices.map(d => [d.device,d.visit]))
    visits[device] = e.visit ?? w.visit
    // What answered the words before these goes back to its place.
    s.cards = s.cards.map(c => c.first === undefined ? c : {...c,first:undefined})
    return {...s, origin:{device,visit:visits[device],visits}}
  }
  if (!mind) {
    // A move takes him from what he saw. A measurement only holds for the place it measured.
    const measured = ['report','fail','play'].includes(e.type)
    const here = w && (e.visit === undefined ? w.ticket === e.ticket && w : measured ? e.visit === w.visit && w : asHeSaw(w,e.visit))
    requireThat(here, 'stale window')
    if (here !== w) s.devices = s.devices.map(d => d === w ? here : d)
    w = here
  }
  const visit = e.visit ?? s.origin?.visits[device] ?? w?.visit
  if (mind) requireThat(w && (id(visit) || Number.isSafeInteger(visit) && visit > 0), 'stale window')
  if (e.type === 'launch') {
    // One commit: no observable stage without an owner, even before the reply.
    const { key, v, target, answer } = e
    s = publish(s, { type: 'launch', key, v, target, answer, project, made: true, base: null })
    e = { type: 'open', key, v, project, stage: true, by: 'mind' }
  }
  if (mind && visit !== w.visit) {
    requireThat(card(s,e.key), 'unknown owner')
    return s
  }
  const top = front(s, device)
  const stack = [...w.stack]
  const to = (stack, more) => move(s, device, stack, { visit: e.id, ...more })
  switch (e.type) {
    case 'report':
      if (!matches(e.top, top)) return move(s, device, stack, { visit: w.visit })
      if (top.view === 'stage' && card(s,top.key).failed) {
        s.cards = s.cards.map(c => c.key === top.key ? {...c,failed:undefined} : c)
      }
      if (w.pending) s = read(s, top)
      return { ...s, devices: s.devices.map(d => d === w ? { ...d, confirmed: true, pending: false, before: undefined } : d) }
    case 'fail':
      if (top.view === 'stage') s.cards = s.cards.map(c =>
        c.key === top.key ? {...c, failed:e.code || 'unknown', failedOn:top.v} : c)
      return move(s, device, stack, { visit: w.visit })
    case 'play':
      requireThat(w.confirmed && top.view === 'stage', 'no confirmed stage')
      return s
    case 'back':
      if (stack.length > 1) stack.pop()
      return to(stack)
    case 'open': {
      const c = card(s, e.key)
      requireThat(c && (mind || c.versions.some(x => x.v === e.v)) && (!e.stage || c.target), 'unavailable card')
      const prior = stack.find(p => p.view === 'card' && p.key === c.key)
      const scope = e.by === 'user' && top.view === 'list' ? top.project : e.project ?? prior?.project ?? null
      requireThat(e.by === 'user' || e.by === 'mind', 'missing actor')
      if (top.view === 'stage') stack.pop()
      const path = enter(stack,{ view:'card', key:c.key, project:scope })
      // What he tapped is what opens, also when newer words are on their way to him.
      if (e.stage) path.push({view:'stage',key:c.key,v:mind ? current(c).v : e.v,target:c.target})
      // Opened again before he saw the first: where he was stays where he was.
      return mind ? to(path, { before: w.before ?? { visit: w.visit, stack: w.stack, run: w.run } }) : to(path, { pending: true })
    }
    case 'history':
      requireThat(['card','history'].includes(top.view) && card(s,top.key).versions.some(x => x.v === e.v),
        'unknown version')
      if (top.view === 'history') stack.pop()
      if (current(card(s,top.key)).v === e.v) return to(stack)
      return to([...stack,{view:'history',key:top.key,v:e.v}])
    case 'list':
      requireThat(top.view !== 'stage', 'close stage first')
      if (top.view === 'list' && top.project === project) return s
      return to(enter(stack, { view: 'list', project }))
    case 'next': {
      requireThat(['home', 'list'].includes(top.view), 'start from home or list')
      const scope = top.view === 'home' ? project : top.project, pile = unread(s, scope, true)
      // The card he saw waiting, or null when he saw none.
      const next = e.key === null ? null : pile.find(c => c.key === e.key) ?? pile[0]
      return to(next ? enter(stack, { view: 'card', key: next.key, project: scope }) : stack)
    }
    default: throw new RangeError('unknown event')
  }
}
