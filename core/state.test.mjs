import test from 'node:test'
import assert from 'node:assert/strict'
import { empty, step, current, list, unread, lately, front, observed, sync, swipe, ahead, behind, act as hand } from './state.mjs'

const phone = 'phone', desk = 'desk'
const find = (s, key) => s.cards.find(c => c.key === key)
const win = (s, device) => s.devices.find(d => d.device === device)
const send = (s, device, type, fields) => ({ type, device, ticket: win(s, device)?.ticket, ...fields })
const act = (s, device, type, fields) => step(s, send(s, device, type, fields))
const report = (s, device) => act(s, device, 'report', { top: front(s, device) })
const launch = (s, device, key, by = 'user') =>
  act(s, device, 'open', { key, v: current(find(s, key)).v, by, stage: true })
const make = (key, project = 'p', target = 'game/' + key) =>
  ({ type: 'put', key, project, target, made: !!target, base: null, v: key + '1' })
const game = (s, device, key) => send(s, device, 'launch', { key, project: 'p', target: 'game/' + key, v: key + '1' })
const gesture = (s, device, direction) => swipe(sync(s), device, front(s, device), direction).queue[0]
const edit = (s, { key, project, target, made }, links) =>
  ({ type: 'put', key, project, target, made, base: current(find(s, key)).v, v: 'edit' + s.n, links })

const start = act(act(empty, phone, 'join'), desk, 'join')
const pair = [make('b'), make('a')].reduce(step, start) // the older comes up first
const seed = launch(report(act(pair, phone, 'next'), phone), desk, 'a')

test('two games, two windows, a delayed launch, and a stale swipe', () => {
  const delayed = gesture(seed, phone, 'left')
  let s = step(seed, edit(seed, find(seed, 'a')))
  s = report(s, desk)
  assert.deepEqual(find(s, 'a').versions.map(v => v.read), [true, false])
  assert.equal(observed(s, desk).v, 'a1')
  s = step(s, edit(s, find(s, 'b')))
  s = step(s, delayed)
  assert.deepEqual(find(s, 'b').versions.map(v => v.read), [true, false])
  assert.equal(front(s, phone).key, 'a')
  assert.equal(observed(s, phone), null)
  s = report(s, phone)
  const saved = win(s, phone)
  s = report(launch(s, desk, 'b', 'mind'), desk)
  const late = send(s, desk, 'report', { top: front(s, desk) })
  s = act(s, desk, 'back')
  assert.equal(front(s, desk).key, 'b')
  assert.equal(observed(s, desk), null)
  s = act(s, desk, 'back')
  assert.equal(front(s, desk).key, 'a')
  assert.equal(front(s, desk).v, current(find(s, 'a')).v)
  assert.deepEqual(unread(s).map(c => c.key), ['b', 'a'])
  assert.deepEqual(win(s, phone), saved)
  s = launch(s, desk, 'b')
  assert.throws(() => step(s, late), /stale/) // same surface, different visit
  s = act(s, desk, 'fail', { code: 'load' })
  s = report(s, desk)
  assert.equal(current(find(s, 'b')).read, false)
})

test('a key and a target each have one owner, even after retirement', () => {
  const update = edit(pair, find(pair, 'a'))
  assert.throws(() => step(pair, make('a')), /conflict/)
  assert.throws(() => step(pair, { ...update, target: 'new' }), /identity/)
  assert.throws(() => step(pair, { ...update, links: ['unknown'] }), /link/)
  const s = step(pair, { type: 'retire', key: 'a', base: 'a1' })
  assert.throws(() => step(s, make('c', 'q', 'game/a')), /belongs to a/)
  const t = step(s, update)
  assert.throws(() => step(t, update), /conflict/)
  assert.equal(front(launch(t, phone, 'a'), phone).target, 'game/a')
})

test('a covered card, a failed launch and a reconnect never count as opens', () => {
  let s = act(pair, phone, 'list', { project: 'p' })
  s = act(s, phone, 'open', { key: 'b', v: 'b1', stage: false, by: 'user' })
  const card = front(s, phone)
  assert.equal(card.project, 'p')
  s = launch(s, phone, 'b')
  const late = send(s, phone, 'report', { top: front(s, phone) })
  s = act(s, phone, 'report', { top: card })
  assert.equal(observed(s, phone), null)
  assert.throws(() => step(s, late), /stale/)
  assert.throws(() => act(s, phone, 'play'), /confirmed/)
  s = report(act(s, phone, 'join'), phone)
  assert.equal(unread(s).length, 2)
  s = act(s, phone, 'back')
  assert.deepEqual(front(s, phone), card)
  assert.throws(() => act(s, phone, 'swipe', { direction: 'right' }), /swipe/)
})

test('shelf limit, history, unknown old reads, and a still linked from another project', () => {
  let s = step(start, { ...make('site'), legacy: true })
  for (let i = 1; i <= 11; i++) s = step(s, make(String(i), 'q'))
  s = step(s, make('still', 'q', 'picture'))
  assert.deepEqual(unread(s, 'p'), [])
  s = step(s, edit(s, find(s, 'site'), ['still']))
  assert.deepEqual(lately(s).map(c => c.key), ['still','11','10','9','8','7','6','5','4','3'])
  assert.equal(list(s, 'q').length, 12)
  assert.equal(list(s).length, 13)
  s = report(act(s, phone, 'next', { project: 'p' }), phone)
  s = act(s, phone, 'history', { v: 'site1' })
  s = step(s, edit(s, find(s, 'site')))
  assert.equal(front(s, phone).v, 'site1')
  s = report(act(s, phone, 'back'), phone)
  assert.deepEqual(current(find(s, 'site')).links, ['still'])
  assert.equal(front(launch(s, phone, 'site'), phone).target, 'game/site')
  s = step(s, gesture(s, phone, 'left'))
  assert.equal(front(s, phone).view, 'home')
  assert.equal(unread(s).length, 12)
})

// Finite vocabulary. Generate at each prefix, so later events can name
// things, earlier versions and window tickets that didn't exist at the root.
function* actions(s, devices) {
  yield make('new' + s.n)
  for (const c of s.cards) {
    yield edit(s, c)
    for (const other of s.cards) if (other !== c) yield edit(s, c, [other.key])
    if (!c.retired) yield { type: 'retire', key: c.key, base: current(c).v }
  }
  for (const device of devices) {
    const d = win(s, device), top = front(s, device)
    const event = (type, fields) => send(s, device, type, fields)
    yield game(s, device, 'fresh' + s.n)
    yield event('join')
    yield event('back')
    yield event('fail', { code: 'load' })
    yield event('report', { top })
    yield event('report', { top: null })
    if (top.view !== 'stage') {
      if (top.view !== 'list' || top.project) yield event('list')
      if (top.view !== 'list' || !top.project) yield event('list', { project: 'p' })
    } else if (d.confirmed) yield event('play')
    if (top.view === 'home' || top.view === 'list') yield event('next')
    if (top.view === 'home') yield event('next', { project: 'p' })
    if (top.view === 'card') {
      for (const { v } of find(s, top.key).versions.slice(0, -1)) yield event('history', { v })
      yield gesture(s, device, 'left')
      if (behind(s, d)) yield gesture(s, device, 'right')
    }
    for (const c of s.cards) for (const by of ['mind', 'user']) for (const stage of [true, false]) {
      if (by === 'user' && top.view === 'list' && top.project && top.project !== c.project) continue
      if (!stage || c.target) yield event('open', { key: c.key, v: current(c).v, stage, by })
    }
  }
}

const offered = c => !c.retired && current(c).read === false && !(c.failed && c.failedOn === current(c).v)

function check(before, e, s) {
  const w = win(before, e.device)
  const ack = e.type === 'report' && e.top && w.pending
  const back = e.type === 'swipe' && e.direction === 'right'
  const read = ack || e.type === 'swipe' && !back ? front(before, e.device) : null
  const created = e.type === 'launch'
  const put = e.type === 'put' || created
  const keys = before.cards.map(c => c.key)
  assert.deepEqual(list(s).map(c => c.key), put && !keys.includes(e.key) ? [e.key, ...keys] : keys)
  const games = s.cards.filter(c => c.made && !c.retired && !c.failed).sort((a,b)=>b.born-a.born).map(c => c.key)
  assert.deepEqual(lately(s).map(c => c.key), games.slice(0, 10))
  for (const project of ['p', 'q']) {
    const expected = s.cards.filter(c => c.project === project)
    assert.deepEqual(list(s, project), expected)
    assert.deepEqual(unread(s, project), expected.filter(offered).reverse())
  }
  for (const c of s.cards) {
    const old = find(before, c.key)
    const origin = old ?? e
    assert.equal(c.target, origin.target)
    assert.equal(c.project, origin.project)
    assert.equal(c.retired, c.key === e.key && (put || e.type === 'retire') ? !put : old.retired)
    const versions = old?.versions.map(v =>
      read?.key === c.key && read.v === v.v ? { ...v, read: true } : v) ?? []
    if (put && c.key === e.key) {
      const links = e.links ?? versions.at(-1)?.links ?? []
      versions.push({ v: e.v, read: false, links, ...(created && { shell: true }) })
    }
    assert.deepEqual(c.versions, versions)
  }
  for (const d of before.devices) {
    const next = win(s, d.device), stack = next.stack
    const was = front(before, d.device), top = front(s, d.device)
    assert.equal(stack[0].view, 'home')
    for (const [i, place] of stack.entries()) {
      if (place.key) assert.ok(find(s, place.key))
      if (place.view === 'stage') {
        assert.equal(i, stack.length - 1)
        assert.equal(stack[i-1].view, 'card')
        assert.equal(stack[i-1].key, place.key)
        assert.equal(find(s, place.key).target, place.target)
      }
    }
    if (d !== w) {
      assert.deepEqual(stack, d.stack)
      if (put && was.view === 'card' && was.key === e.key) {
        assert.equal(top.v, e.v)
        assert.equal(observed(s, d.device), null)
        assert.notEqual(d.ticket, next.ticket)
      } else assert.deepEqual(next, d)
      continue
    }
    if (e.type === 'back') assert.deepEqual(stack, d.stack.slice(0, Math.max(1, d.stack.length - 1)))
    if (e.type === 'history' || e.type === 'list') {
      const prev = d.stack.findIndex(x => x.view === 'list' && x.project === (e.project ?? null))
      assert.deepEqual(stack.slice(0, -1), e.type === 'list' && prev >= 0 ? d.stack.slice(0,prev) : d.stack)
      assert.deepEqual(top, e.type === 'history' ? { view: 'history', key: was.key, v: e.v }
        : { view: 'list', project: e.project ?? null })
    }
    if (e.type === 'open' || created) {
      assert.equal(top.key, e.key)
      assert.equal(top.view, created || e.stage ? 'stage' : 'card')
      if (created) {
        assert.equal(s.n, before.n + 1)
        assert.equal(top.v, e.v)
        const closed = act(s, d.device, 'back')
        assert.deepEqual(front(closed, d.device), { view: 'card', project: e.project, key: e.key, v: e.v })
      }
      const saved = was.view === 'stage' ? d.stack.slice(0, -1) : d.stack
      const prev = saved.findIndex(x => x.view === 'card' && x.key === e.key)
      if (prev < 0) assert.deepEqual(stack.slice(0,saved.length), saved)
      else {
        const scope = e.by === 'user' && was.view === 'list' ? was.project : saved[prev].project
        assert.deepEqual(stack.slice(0, e.stage ? -1 : undefined), [...(saved.at(-1).view === 'list' ? saved.filter(p=>p.key!==e.key) : saved.slice(0,prev)),{ ...saved[prev],project:scope }])
      }
    }
    const at = d.run.indexOf(was.key), there = key => key && !find(before, key).retired
    // The next one down the list he is in, passing over what was put away.
    const below = (s, project, key) => {
      const cards = s.cards.filter(c => !project || c.project === project), i = cards.findIndex(c => c.key === key)
      return i < 0 ? undefined : cards.slice(i + 1).find(c => !c.retired)?.key
    }
    if (e.type === 'swipe' || e.type === 'next') {
      const project = was.view === 'home' ? e.project : was.project
      const waits = before.cards.findLast(c => offered(c) && (!project || c.project === project) && c.key !== read?.key)
      const key = back ? below(before, was.project, was.key) : e.type === 'swipe' && d.run.slice(at + 1).find(there) || waits?.key
      const saved = e.type === 'swipe' ? d.stack.slice(0, -1) : d.stack
      const prev = saved.findIndex(p => p.view === 'card' && p.key === key)
      const kept = prev < 0 ? saved : saved.at(-1).view === 'list' ? saved.filter(p=>p.key!==key) : saved.slice(0,prev)
      const opener = back && saved.at(-1).view === 'card' && saved.at(-1).key === key
      const scope = !key || e.type === 'next' || find(before, key).project === project ? project ?? null : null
      assert.deepEqual(stack, !key || opener ? saved : [...kept, { view: 'card', project: scope, key }])
    }
    // Whatever he does, one swipe back is the card written before this one, and the way on leads up again.
    assert.equal(new Set(next.run).size, next.run.length)
    if (top.key) assert.ok(next.run.includes(top.key))
    if (top.key) assert.equal(behind(s, next) ?? undefined, below(s, top.project, top.key))
    if (back) {
      assert.equal(s.cards, before.cards)
      if (there(was.key)) assert.ok(ahead(s, next).includes(was.key))
    }
    if (['join','fail','report','play'].includes(e.type)) assert.deepEqual(stack, d.stack)
    const seen = e.type === 'report' ? e.top : e.type === 'play' ? was : null
    assert.deepEqual(observed(s, d.device), seen)
  }
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(freeze)
  }
}

test('every prefix over the finite action set, without sampling or merging paths', t => {
  let count = 0
  const types = new Set()
  function walk(s, devices, depth) {
    if (!depth) return
    freeze(s)
    for (const e of actions(s, devices)) {
      const after = step(s, e)
      check(s, e, after)
      types.add(e.type)
      count++
      walk(after, devices, depth - 1)
    }
  }
  walk(start, [phone], 5)
  t.diagnostic(count + ' sequences from empty, one active window, up to five events')
  const first = count
  walk(step(seed, make('note', 'q', null)), [phone, desk], 3)
  assert.equal(types.size, 13)
  t.diagnostic((count - first) + ' sequences with two windows, up to three more events')
  t.diagnostic(count + ' nonempty sequences across ' + types.size + ' event types')
})

test('close before the reply, then swipe the shell before its words arrive', () => {
  const launch = game(seed, phone, 'c')
  assert.throws(() => step(seed, { ...launch, target: 'game/b' }), /belongs/)
  assert.throws(() => step(seed, { ...launch, visit: 0 }), /stale/)
  const playing = step(seed, launch)
  const closed = act(playing, phone, 'back')
  const shell = front(closed, phone)
  assert.equal(shell.key, 'c')
  assert.equal(current(find(closed, 'c')).shell, true)
  const filled = step(closed, edit(closed, find(closed, 'c')))
  assert.deepEqual(front(filled, phone), { ...shell, v: current(find(filled, 'c')).v })
  assert.equal(current(find(filled, 'c')).shell, undefined)
  assert.deepEqual(lately(filled).map(c => c.key), ['c','a','b'])
  const page = swipe(sync(filled), phone, shell, 'left') // finger was on the old paint
  assert.deepEqual(find(page.state, 'c').versions.map(v => v.read), [true, false])
  assert.equal(front(page.state, phone).key, 'c')
})

test('three offline gestures, new arrival, lost receipt, reconnect and stale snapshot', () => {
  let server = act(['d','c','b','a'].map(k => make(k)).reduce(step, start), phone, 'next')
  const cached = server
  let page = sync(server)
  page = swipe(page, phone, front(page.state, phone), 'left')
  server = step(server, make('news'))
  page = swipe(page, phone, front(page.state, phone), 'left')
  server = step(server, edit(server, find(server, 'b')))
  page = swipe(page, phone, front(page.state, phone), 'left')
  assert.deepEqual(page.queue.map(e => e.v), ['d1','c1','b1'])
  const [one, two, three] = page.queue
  assert.equal(current(find(step(server,two),'c')).read, true)
  assert.throws(() => step(server, { ...one, v: 'c1' }), /unknown card version/)
  server = step(server, one)
  server = act(server, phone, 'join')
  assert.equal(step(server, one), server)
  page = sync(server, structuredClone(page))
  assert.equal(sync(cached, page), page)
  assert.deepEqual(page.queue, [two, three])
  assert.equal(front(page.state, phone).key, 'a')
  for (const event of [two, three]) {
    server = step(server, event)
    page = sync(server, page)
    assert.equal(front(page.state, phone).key, 'a')
  }
  assert.equal(page.queue.length, 0)
  assert.equal(page.state, server)
  assert.equal(observed(server, phone), null)
  assert.deepEqual(unread(server).map(c => c.key), ['b', 'a', 'news'])
  assert.deepEqual(find(server, 'b').versions.map(v => v.read), [true, false])
  assert.equal(step(server, one), server)
  assert.throws(() => step(server, { ...one, key: 'a', v: 'a1' }), /conflict/)
})

test('a late swipe records the read without interrupting a subsequent launch', () => {
  const e = gesture(seed, phone, 'left')
  const playing = report(step(seed, game(seed, phone, 'new')), phone)
  const s = step(playing, e)
  assert.equal(current(find(s, 'b')).read, true)
  assert.deepEqual(observed(s, phone), observed(playing, phone))
  assert.equal(front(act(s, phone, 'back'), phone).key, 'new')
  // One back that comes as late changes nothing at all.
  const late = step(playing, { ...e, id: 'late', direction: 'right', next: 'a' })
  assert.equal(late.cards, playing.cards)
  assert.deepEqual(win(late, phone).stack, win(playing, phone).stack)
})

// Vary when each side learns about the other. Always try draining the queue
// at each prefix, including after the server committed but lost the receipt.
test('every offline prefix converges without changing the destination', t => {
  const root = act(['c','b','a'].map(k => make(k)).reduce(step, start), phone, 'next')
  let count = 0
  // `seen` is what he swiped on from, `fore` the cards he came back from. Back is always the next one down the list.
  function walk(server, page, { seen = [], fore = [], made = 0 }, depth, rejoined) {
    const him = { seen, fore, made }
    const drained = page.queue.reduce(step, server)
    const expected = win(page.state, phone).stack
    assert.deepEqual(win(drained, phone).stack, expected)
    assert.deepEqual(win(drained, phone).run, win(page.state, phone).run)
    assert.equal(Object.keys(win(drained, phone).receipts).length, made)
    for (const { key, versions } of drained.cards) for (const version of versions) {
      assert.equal(version.read, seen.some(item => item.key === key && item.v === version.v))
    }
    for (const e of page.queue) assert.equal(step(drained, e), drained)
    count++
    if (!depth) return

    const top = front(page.state, phone)
    if (top.view === 'card') {
      const next = fore.at(-1) ?? page.state.cards.findLast(c => c.key !== top.key && current(c).read === false)?.key
      const on = swipe(page, phone, top, 'left'), back = swipe(page, phone, top, 'right')
      assert.equal(front(on.state, phone).key, next)
      assert.equal(on.queue.at(-1).v,top.v)
      walk(server, on, { seen: [...seen, top], fore: fore.slice(0, -1), made: made + 1 }, depth - 1, rejoined)
      const { cards } = page.state, below = cards[cards.findIndex(c => c.key === top.key) + 1]?.key
      if (!below) assert.equal(back, page)
      else {
        assert.equal(front(back.state, phone).key, below)
        walk(server, back, { seen, fore: [...fore.filter(k => k !== below), top.key], made: made + 1 }, depth - 1, rejoined)
      }
    }
    const send = page.queue.find(e => !win(server,phone).receipts[e.id])
    if (send) walk(step(server, send), page, him, depth - 1, rejoined)
    if (server.n > page.through) {
      const updated = sync(server, page)
      assert.deepEqual(win(updated.state, phone).stack, expected)
      assert.equal(updated.queue.length, made - Object.keys(win(server, phone).receipts).length)
      walk(server, updated, him, depth - 1, rejoined)
    }
    if (!rejoined) walk(act(server, phone, 'join'), page, him, depth - 1, true)
    if (!find(server, 'news')) walk(step(server, make('news')), page, him, depth - 1, rejoined)
    const c = find(server, 'b')
    if (c.versions.length === 1) walk(step(server, edit(server, c)), page, him, depth - 1, rejoined)
  }
  walk(root, sync(root), {}, 7, false)
  t.diagnostic((count - 1) + ' nonempty offline sequences through seven steps')
})

// The last named is the oldest, and comes up first.
const deal = keys => act(keys.toReversed().map(k => make(k)).reduce(step, start), phone, 'next')
const go = (page, direction) => swipe(page, phone, front(page.state, phone), direction)
const reads = s => Object.fromEntries(s.cards.map(c => [c.key, current(c).read]))

test('one way goes on and reads, the other brings the card before and reads nothing', () => {
  let page = sync(deal(['a','b','c','d']))
  // On the oldest there is nothing before: he stays, and nothing is sent.
  assert.equal(go(page, 'right'), page)
  page = go(go(page, 'left'), 'left')
  assert.equal(front(page.state, phone).key, 'b')
  page = go(page, 'right')
  assert.equal(front(page.state, phone).key, 'c')
  page = go(page, 'right')
  assert.equal(front(page.state, phone).key, 'd')
  assert.deepEqual(reads(page.state), { d: true, c: true, b: false, a: false })
  assert.equal(go(page, 'right'), page)
  // On again: the cards he came back from, and then the next unread one.
  for (const key of ['c','b','a']) { page = go(page, 'left'); assert.equal(front(page.state, phone).key, key) }
  assert.deepEqual(reads(page.state), { d: true, c: true, b: true, a: false })
  assert.deepEqual(page.queue.reduce(step, deal(['a','b','c','d'])).cards, page.state.cards)
})

test('swiping back goes down the list, after Home, the list and a game, and the way on is kept for fifty', () => {
  let s = deal(['a','b','c'])
  s = step(step(s, gesture(s, phone, 'left')), { type: 'join', device: phone })
  s = act(s, phone, 'back')
  // One answer at a time, each from Home.
  s = act(step(s, { ...make('d'), answer: true }), phone, 'next')
  assert.equal(behind(s, win(s, phone)), 'a')
  s = act(act(s, phone, 'list'), phone, 'open', { key: 'a', v: 'a1', by: 'user' })
  assert.equal(behind(s, win(s, phone)), 'b')
  s = step(s, gesture(s, phone, 'right'))
  assert.deepEqual(win(s, phone).stack.map(p => p.key ?? p.view), ['home', 'd', 'list', 'b'])
  // The game of the card he is on changes nothing, and swiping on leads back up to the card he left.
  s = act(launch(s, phone, 'b'), phone, 'back')
  assert.equal(behind(s, win(s, phone)), 'c')
  // The answer he has not read yet still comes before it.
  assert.deepEqual(ahead(s, win(s, phone)).slice(0, 2), ['d', 'a'])
  // A new thing is the newest, so the one below it is what was newest before.
  s = act(step(s, game(s, phone, 'new')), phone, 'back')
  s = step(s, gesture(s, phone, 'right'))
  assert.deepEqual(win(s, phone).stack.map(p => p.key ?? p.view), ['home', 'd'])
  for (let i = 0; i < 60; i++) { s = step(s, make('m' + i)); s = act(s, phone, 'open', { key: 'm' + i, v: 'm' + i + '1', by: 'user' }); s = act(s, phone, 'back') }
  assert.equal(win(s, phone).run.length, 50)
  assert.deepEqual(win(s, desk).run, [])
})

test('swiping back in a project keeps to that project, and stops at its oldest card', () => {
  let s = step(['b','a'].map(k => make(k)).reduce(step, start), make('x', 'q'))
  s = act(act(s, phone, 'next'), phone, 'back')
  s = act(s, phone, 'next', { project: 'q' })
  assert.deepEqual(front(s, phone), { view: 'card', project: 'q', key: 'x', v: 'x1' })
  assert.equal(gesture(s, phone, 'right'), undefined)
})

test('a back swipe lands on the card it names: twice, late, renewed, retired or forgotten', () => {
  const root = deal(['a','b','c'])
  let page = go(go(go(sync(root), 'left'), 'left'), 'right')
  const [one, two, back] = page.queue
  let s = [one, two, back].reduce(step, root)
  assert.equal(front(s, phone).key, 'b')
  assert.equal(step(s, back), s)
  assert.throws(() => step(s, { ...back, next: 'c' }), /conflict/)
  // Without the swipe before it, or sent once more under another name, it is still that card.
  for (const from of [step(root, one), s]) assert.equal(front(step(from, { ...back, id: 'again' }), phone).key, 'b')
  // It has newer words by then: it shows them, and they are still unread.
  s = [one, two].reduce(step, root)
  s = step(step(s, edit(s, find(s, 'b'))), back)
  assert.equal(front(s, phone).v, current(find(s, 'b')).v)
  assert.deepEqual(find(s, 'b').versions.map(v => v.read), [true, false])
  // What was put away is passed over.
  s = step([one, two].reduce(step, root), { type: 'retire', key: 'b', base: 'b1' })
  assert.equal(gesture(s, phone, 'right').next, 'c')
  // A card that is not in the run, as in a record from before there was a way back: he goes there, and nothing is read.
  for (const next of ['b', null]) {
    s = step(root, { type: 'swipe', device: phone, id: 'old', visit: win(root, phone).visit, key: 'c', v: 'c1', direction: 'right', next })
    assert.equal(s.cards, root.cards)
    assert.equal(front(s, phone).key ?? null, next)
  }
  // A window from before it kept a run.
  const bare = { ...root, devices: root.devices.map(({ run, ...w }) => w) }
  assert.equal(gesture(bare, phone, 'right'), undefined)
  assert.equal(behind(step(bare, one), win(step(bare, one), phone)), 'c')
})

test('a card blank opened that he has not seen does not stand before the one he goes back to', () => {
  const root = deal(['a','b','c']), page = go(sync(root), 'left')
  const s = step(root, page.queue[0]), { queue: [, back] } = go(page, 'right')
  const opened = step(s, { ...game(s, phone, 'game'), visit: win(s, phone).visit })
  assert.deepEqual(win(step(opened, back), phone).stack, win(step(s, back), phone).stack)
  assert.deepEqual(win(step(opened, back), phone).run, ['c', 'b'])
  // Seen, it is the one he is on, and the way back starts there.
  const seen = report(opened, phone)
  assert.equal(behind(seen, win(seen, phone)), 'a')
  assert.equal(front(step(seen, back), phone).view, 'stage')
})

test('B1 explicit moves preserve the entire card and both window stacks', () => {
  let s = step(seed,edit(seed,find(seed,'b'),['a']))
  const original = find(s,'b')
  const windows = s.devices
  for (const project of [null,'q','p']) {
    s = step(s,{type:'move',key:'b',project})
    assert.deepEqual(find(s,'b'),{...original,project})
    assert.equal(s.devices,windows)
  }
  assert.throws(() => step(s,{...edit(s,original),project:'q'}),/identity/)
})

test('B2 independent receipts quarantine one bad swipe and verify every retry field', () => {
  let p = sync(seed)
  for (let i = 0; i < 2; i++) p = swipe(p,phone,front(p.state,phone),'left')
  const [one,two] = p.queue
  const bad = {...one,v:'gone'}
  const fixed = sync(seed,{...p,queue:[bad,two]})
  assert.deepEqual(fixed.queue,[two])
  assert.equal(fixed.rejected[0].event,bad)
  assert.equal(front(fixed.state,phone).view,'home')
  assert.equal(current(find(fixed.state,'a')).read,true)
  const s = step(seed,one)
  assert.equal(step(s,one),s)
  for (const fields of [{visit:'another'},{next:null},{direction:'right'},{v:'other'}])
    assert.throws(() => step(s,{...one,...fields}),/conflict/)
})

test('B3 mind asks from the recorded visit, including after a swipe', () => {
  const request = {...game(seed,phone,'game'),visit:win(seed,phone).visit}
  delete request.ticket
  const again = act(seed,phone,'join')
  assert.equal(front(step(again,request),phone).view,'stage')
  const moved = step(again,gesture(again,phone,'left'))
  const waiting = step(moved,request)
  assert.deepEqual(front(waiting,phone),front(moved,phone))
  assert.equal(unread(waiting).at(-1).key,'game')
})

test('B4 failed launch is readable and absent from both active queues', () => {
  const s = act(step(seed,game(seed,phone,'broken')),phone,'fail',{code:'load'})
  assert.equal(find(s,'broken').failed,'load')
  for (const active of [lately(s),unread(s)]) assert.ok(!active.includes(find(s,'broken')))
})

test('B5 a moved destination does not block further offline reads', () => {
  const s = act(pair,phone,'next',{project:'p'})
  let page = swipe(sync(s),phone,front(s,phone),'left')
  const moved = step(s,{type:'move',key:'a',project:'q'})
  assert.equal(front(sync(moved,page).state,phone).view,'home')
  page = swipe(page,phone,front(page.state,phone),'left')
  assert.equal(unread(sync(moved,page).state).length,0)
})

test('N6 only a bounded retry cache survives a long session', () => {
  let s = start
  for (let i=0; i<100; i++) {
    s = act(step(s,make('task-'+i)),phone,'next')
    s = step(s,gesture(s,phone,'left'))
  }
  assert.ok(Object.keys(win(s,phone).receipts).length <= 32)
  assert.deepEqual(win(s,desk).receipts,{})
})

test('Back to the list that supplied a new scope, then home', () => {
  let s = act(seed,phone,'list',{project:'p'})
  s = act(s,phone,'open',{key:'b',v:'b1',by:'user'})
  assert.equal(front(s,phone).project,'p')
  s = act(s,phone,'back')
  assert.deepEqual(front(s,phone),{view:'list',project:'p'})
  assert.equal(front(act(s,phone,'back'),phone).view,'home')
})

test('an explicit other window is judged at prompt time', () => {
  let s = act(seed,phone,'prompt')
  s = act(s,desk,'back')
  const after = step(s,{type:'open',device:desk,by:'mind',key:'b',stage:true})
  assert.deepEqual(front(after,desk),front(s,desk))
})

test('new words about a thing that failed reach him, and the failure stays with the thing', () => {
  let s = act(step(seed,game(seed,phone,'broken')),phone,'fail',{code:'load'})
  assert.ok(!unread(s).some(c => c.key === 'broken'))
  s = step(s,edit(s,find(s,'broken'))) // I fixed it, try again.
  assert.equal(unread(s).at(-1).key,'broken')
  assert.equal(find(s,'broken').failed,'load')
  assert.ok(!lately(s).some(c => c.key === 'broken'))
  // It fails on those words too, so they wait for newer ones.
  s = act(launch(act(s,phone,'back'),phone,'broken'),phone,'fail',{code:'load'})
  assert.ok(!unread(s).some(c => c.key === 'broken'))
  s = step(s,edit(s,find(s,'broken')))
  assert.equal(unread(s).at(-1).key,'broken')
  // Seen running, it is whole again.
  s = report(launch(act(s,phone,'back'),phone,'broken'),phone)
  assert.equal(find(s,'broken').failed,undefined)
  assert.ok(lately(s).some(c => c.key === 'broken'))
})

test('the parts of one reply keep the order they were written, in the list ahead of everything older and in the pile after it', () => {
  const part = (key,line,n) => ({...make(key),v:line + ':' + n})
  let s = [part('one',40,0),part('two',40,1),part('three',40,2)].reduce(step,start)
  assert.deepEqual(list(s).map(c => c.key),['one','two','three'])
  // The next reply says something new about one of them, between two new things.
  s = [part('four',41,0),{...edit(s,find(s,'two')),v:'41:1'},part('five',41,2)].reduce(step,s)
  assert.deepEqual(list(s).map(c => c.key),['four','five','one','two','three'])
  s = act(s,phone,'next')
  const read = []
  while (front(s,phone).view === 'card') { read.push(front(s,phone).key); s = step(s,gesture(s,phone,'left')) }
  assert.deepEqual(read,['one','two','three','four','five'])
})

const keys = cards => cards.map(c => c.key)
const swipes = s => { const seen = []; while (front(s,phone).view === 'card') { seen.push(front(s,phone).key); s = step(s,gesture(s,phone,'left')) } return seen }
const speak = (s,id) => step(s,{type:'prompt',device:phone,id,visit:win(s,phone).visit})

test('a rewrite is unread again and keeps its place: in the pile, in the list and in its project', () => {
  let s = act([make('a'),make('b','q'),make('c'),make('d','q')].reduce(step,start),phone,'next')
  assert.deepEqual(swipes(s),['a','b','c','d'])
  while (front(s,phone).view === 'card') s = step(s,gesture(s,phone,'left'))
  assert.deepEqual(unread(s),[])
  s = step(step(s,edit(s,find(s,'b'))),edit(s,find(s,'a')))
  assert.deepEqual(keys(list(s)),['d','c','b','a'])
  assert.deepEqual([keys(list(s,'p')),keys(list(s,'q'))],[['c','a'],['d','b']])
  assert.deepEqual(keys(unread(s)),['a','b'])
  // Put away and brought back, or filed elsewhere, it is still the same idea.
  s = step(s,{type:'retire',key:'c',base:'c1'})
  s = step(step(s,edit(s,find(s,'c'))),{type:'move',key:'b',project:'p'})
  assert.deepEqual(keys(list(s,'p')),['c','b','a'])
  // A new idea goes to the front of everything.
  s = step(s,make('e'))
  assert.deepEqual(keys(list(s)),['e','d','c','b','a'])
  assert.deepEqual(swipes(act(s,phone,'next')),['a','b','c','e'])
})

test('the answer to what he just said comes first, also as new words on an old card, which stays where it is in the list', () => {
  let s = speak(['a','b','c'].map(k => make(k)).reduce(step,start),'one')
  s = step(s,make('news')) // from a helper, not his answer
  s = step(s,{...edit(s,find(s,'a')),answer:true})
  assert.deepEqual(keys(list(s)),['news','c','b','a'])
  assert.deepEqual(swipes(act(s,phone,'next')),['a','b','c','news'])
  // More words on it before he has seen it leave it first. When he speaks again it is one of the rest.
  assert.equal(keys(unread(step(s,edit(s,find(s,'a')))))[0],'a')
  assert.deepEqual(keys(unread(speak(s,'two'))),['a','b','c','news'])
  // Once he has read it, a helper's new words on it wait like any others.
  const done = step(act(s,phone,'next'),gesture(act(s,phone,'next'),phone,'left'))
  assert.deepEqual(keys(unread(step(done,edit(done,find(done,'a'))))),['a','b','c','news'])
  // He had gone back to an older card when he spoke: the answer comes before those he came back from.
  s = act(s,phone,'next')
  for (const way of ['left','left','right','right']) s = step(s,gesture(s,phone,way))
  assert.deepEqual([front(s,phone).key,ahead(s,win(s,phone))[0]],['a','b'])
  s = speak(s,'three')
  s = step(s,{...edit(s,find(s,'news')),answer:true})
  assert.equal(gesture(s,phone,'left').next,'news')
  assert.equal(front(step(s,gesture(s,phone,'left')),phone).key,'news')
})

test('three voices and then the answer come up as they were made, and not again',() => {
  // 27 Dec, 09:27: he got voice 1, the answer, voice 3 and voice 2.
  const voices = ['voice 1','voice 2','voice 3'], part = (key,n) => ({...make(key),v:n + ':0',answer:true})
  const asked = speak(step(start,make('older')),'voices')
  let s = voices.reduce((s,key,i) => step(s,part(key,29084 + i)),asked)
  const own = step(s,{...part('the answer',29092),target:null,made:false})
  assert.deepEqual(swipes(act(own,phone,'next')),['older',...voices,'the answer'])
  assert.deepEqual(keys(list(own)),['the answer',...voices.toReversed(),'older'])
  // As it was in the record: his answer became the words of the third.
  const on = step(s,{...edit(s,find(s,'voice 3')),answer:true})
  let read = act(on,phone,'next')
  assert.deepEqual(swipes(read),['older',...voices])
  while (front(read,phone).view === 'card') read = step(read,gesture(read,phone,'left'))
  assert.deepEqual(unread(read),[])
  // The same after a restart: it is all in the events.
  assert.deepEqual(keys(unread(voices.reduce((s,key,i) => step(s,part(key,29084 + i)),asked))),['older',...voices])
  // One card alone, and new words on it by the same turn, is the answer: before what is older.
  s = step(asked,part('voice 1',29084))
  s = step(s,{...edit(s,find(s,'voice 1')),answer:true})
  assert.deepEqual(keys(unread(s)),['voice 1','older'])
})

test('a card rewritten at 10:38 comes up before one written at 10:44',() => {
  // The turns of 27 Dec by their lines. Its last answer was to words of 10:22, with newer words of his still waiting.
  const row = (key,line,more) => ({...make(key,null,null),v:line + ':0',...more})
  const again = (s,key,line) => ({...edit(s,find(s,key)),v:line + ':0'})
  let s = [row('pc-upgrade',29700),row('answer-29990',29990)].reduce(step,start)
  s = report(act(s,phone,'next'),phone)
  for (const _ of [1,2]) s = step(s,gesture(s,phone,'left'))
  assert.deepEqual(unread(s),[])
  s = step(s,again(s,'answer-29990',30374)) // 10:38
  s = step(s,row('usage-expanded',30406)) // 10:39
  s = step(s,again(s,'pc-upgrade',30440)) // 10:41
  s = step(speak(s,'10:42'),row('answer-30496',30496))
  s = step(speak(s,'10:43'),row('answer-30566',30566)) // 10:44
  assert.deepEqual(swipes(act(s,phone,'next')),['pc-upgrade','answer-29990','usage-expanded','answer-30496','answer-30566'])
})

test('words that come to a film he has already watched do not bring it back, whichever the server hears first',() => {
  // 27 Dec: shown 11:02:12, played and swiped by 11:02:52, its words 11:09:20, and it came up again.
  const film = {...make('bars-silk',null),made:false,v:'31240:0'}, shown = [make('older'),film].reduce(step,start)
  const words = s => ({...edit(s,find(s,'bars-silk')),v:'31311:0',late:true,answer:true})
  const watch = s => {
    s = report(act(s,phone,'open',{key:'bars-silk',v:'31240:0',by:'user',stage:true}),phone)
    return report(act(s,phone,'back'),phone)
  }
  const watched = watch(shown), away = gesture(watched,phone,'left')
  let s = step(watched,away)
  s = step(s,words(s))
  assert.deepEqual(keys(unread(s)),['older'])
  assert.deepEqual([current(find(s,'bars-silk')).v,keys(list(s))[0]],['31311:0','bars-silk'])
  // Swiped away without playing it, and the words were on the server before the swipe was.
  const dealt = act(step(shown,{type:'retire',key:'older',base:'older1'}),phone,'next')
  s = step(step(dealt,words(dealt)),gesture(dealt,phone,'left'))
  assert.deepEqual(keys(unread(s)),[])
  // They came to the page while the card was in his hand: it goes, and does not stay for them.
  const page = sync(step(dealt,words(dealt))), let_go = swipe(page,phone,front(dealt,phone),'left')
  assert.deepEqual([front(let_go.state,phone).view,keys(unread(let_go.state))],['home',[]])
  // Not seen yet, it still waits, with its words.
  s = step(shown,words(shown))
  assert.equal(current(find(s,'bars-silk')).read,false)
  // New words in the place of those he has read are news.
  s = step(watched,words(watched))
  s = step(s,edit(s,find(s,'bars-silk')))
  assert.equal(current(find(s,'bars-silk')).read,false)
})

test('two quick Backs, and what he does next, before the server has answered any of it', () => {
  let page = hand(sync(seed),phone,{type:'open',key:'a',v:'a1',stage:true,by:'user'})
  page = hand(page,phone,{type:'report',top:front(page.state,phone)})
  page = hand(page,phone,{type:'back'})
  page = hand(page,phone,{type:'back'})
  assert.equal(front(page.state,phone).key,'b')
  page = hand(page,phone,{type:'list',project:'p'})
  page = hand(page,phone,{type:'open',key:'b',v:'b1',stage:false,by:'user'})
  // Meanwhile the line dropped, the card he is on was rewritten, and something new arrived.
  let server = [{type:'join',device:phone},edit(seed,find(seed,'b')),make('news')].reduce(step,seed)
  for (const [i,e] of page.queue.entries()) {
    server = step(server,e)
    assert.equal(step(server,structuredClone(e)),server)
    const seen = {...server,devices:server.devices.map(({receipts,...d}) => ({...d,last:Object.keys(receipts).at(-1)}))}
    assert.deepEqual(sync(seen,page).queue,page.queue.slice(i + 1))
  }
  assert.deepEqual(win(server,phone).stack,win(page.state,phone).stack)
  assert.equal(win(server,phone).visit,win(page.state,phone).visit)
  assert.equal(current(find(server,'a')).read,true)
})

test('what the mind opened while his own move was on its way waits as new', () => {
  const visit = win(seed,phone).visit
  const opened = step(seed,{...game(seed,phone,'game'),visit})
  const moves = [
    [{type:'back'},'home'],
    [{type:'list',project:null},'list'],
    [{type:'open',key:'a',v:'a1',stage:true,by:'user'},'stage'],
    [{type:'swipe',key:'b',v:'b1',direction:'left',next:'a'},'card']
  ]
  for (const [event,view] of moves) {
    const page = hand(sync(seed),phone,event), {queue:[e]} = page
    for (const server of [opened,step(opened,{type:'join',device:phone}),act(opened,phone,'report',{top:null})]) {
      const s = step(server,e)
      assert.equal(front(s,phone).view,view)
      assert.deepEqual(win(s,phone).stack,win(page.state,phone).stack)
      assert.equal(unread(s).at(-1).key,'game')
      assert.equal(sync(server,page).rejected.length,0)
    }
    // Once he has been seen looking at it, a move from before changes nothing in front of him.
    const watching = report(opened,phone)
    if (event.type === 'swipe') assert.deepEqual(observed(step(watching,e),phone),front(watching,phone))
    else assert.throws(() => step(watching,e),/stale/)
  }
  // He had it in front of him and closed it: that lands on its own card.
  const page = hand(sync(opened),phone,{type:'back'})
  assert.equal(front(step(opened,page.queue[0]),phone).key,'game')
})

// Everything he can do, mixed with everything that can reach the server meanwhile. Whatever the order, where the page
// has him is where the server ends once it has heard him out.
test('every mix of his moves and a late server ends where he is', t => {
  const root = act(['c','b','a'].map(k => make(k)).reduce(step,start),phone,'next')
  const visit = win(root,phone).visit
  let count = 0
  const kinds = new Set()
  function* moves(s) {
    const top = front(s,phone), pile = unread(s,top.project)
    yield {type:'back'}
    yield {type:'report',top}
    if (top.view === 'card') {
      const w = win(s,phone), before = behind(s,w), swiped = {type:'swipe',key:top.key,v:top.v}
      yield {...swiped,direction:'left',next:ahead(s,w).find(key => key !== top.key) ?? null}
      if (before) yield {...swiped,direction:'right',next:before}
    }
    if (top.view === 'card' && find(s,top.key).versions.length > 1) yield {type:'history',v:find(s,top.key).versions[0].v}
    if (top.view === 'home' || top.view === 'list') yield {type:'next',key:pile[0]?.key ?? null}
    if (top.view !== 'stage' && top.view !== 'list') yield {type:'list',project:'p'}
    if (top.view !== 'stage') for (const stage of [true,false]) yield {type:'open',key:'b',v:current(find(s,'b')).v,stage,by:'user'}
  }
  // Only a measurement may come too late to mean anything. A move of his never does.
  const hear = (s,e) => { try { return step(s,e) } catch (error) { if (e.type !== 'report') throw error; return s } }
  function walk(server,page,depth,sent) {
    count++
    const drained = page.queue.slice(sent).reduce(hear,server), moved = page.queue.some(e => e.type !== 'report')
    assert.deepEqual(win(drained,phone).stack,win(moved ? page.state : server,phone).stack)
    if (moved) assert.equal(win(drained,phone).visit,win(page.state,phone).visit)
    if (!depth) return
    for (const e of moves(page.state)) { kinds.add(e.type); walk(server,hand(page,phone,e),depth - 1,sent) }
    if (sent < page.queue.length) walk(hear(server,page.queue[sent]),page,depth - 1,sent + 1)
    if (server.n > page.through) {
      const seen = {...server,devices:server.devices.map(({receipts,...d}) => ({...d,last:Object.keys(receipts).at(-1)}))}
      const updated = sync(seen,page)
      assert.ok(updated.rejected.every(x => x.event.type === 'report'))
      walk({...server},updated,depth - 1,0)
    }
    if (!find(server,'news')) walk(step(server,make('news')),page,depth - 1,sent)
    if (find(server,'b').versions.length === 1) walk(step(server,{...edit(server,find(server,'b')),answer:true}),page,depth - 1,sent)
    if (!find(server,'game')) walk(step(server,{...game(server,phone,'game'),visit}),page,depth - 1,sent)
  }
  walk(root,sync(root),5,0)
  assert.deepEqual([...kinds].sort(),['back','history','list','next','open','report','swipe'])
  t.diagnostic(count + ' mixes of up to five steps')
})

test('a window kept with a list in it still loads, and leads on and back', () => {
  const lists = [{view:'list',project:'p'},{view:'list',project:null}]
  const kept = JSON.parse(JSON.stringify({...seed,devices:seed.devices.map(d => d.device === phone
    ? {...d,stack:[{view:'home'},{view:'card',key:'b',project:null},...lists],run:['b']} : d)}))
  let s = act(kept,phone,'join')
  assert.deepEqual(front(s,phone),lists[1])
  const page = hand(sync(s),phone,{type:'open',key:'a',v:'a1',by:'user'})
  assert.equal(front(page.state,phone).key,'a')
  for (const want of [lists[0],{view:'card',key:'b',project:null,v:'b1'},{view:'home'}]) assert.deepEqual(front(s = act(s,phone,'back'),phone),want)
})

test('a window kept at the projects opens on the list, which has them now', () => {
  const kept = {...seed,devices:seed.devices.map(d => d.device === phone ? {...d,stack:[{view:'home'},{view:'projects'},{view:'card',key:'b',project:'p'}],run:['b']} : d)}
  let s = act(kept,phone,'join')
  assert.deepEqual(front(s,phone),{view:'card',key:'b',project:'p',v:'b1'}) // and what he had opened from them is still in front
  assert.deepEqual(front(s = act(s,phone,'back'),phone),{view:'list',project:null})
  assert.deepEqual(front(act(s,phone,'back'),phone),{view:'home'})
})

test('what is made for Feed waits in Feed, not in the cards', () => {
  const s = [make('film', 'blank-feed'), make('c')].reduce(step, start)
  assert.ok(find(s, 'film').target)
  assert.deepEqual([list(s), unread(s)].map(l => l.map(c => c.key)), [['c'], ['c']])
  assert.deepEqual(unread(s, 'blank-feed').map(c => c.key), ['film'])
  assert.equal(front(act(s, phone, 'next', { key: unread(s)[0].key }), phone).key, 'c')
})

test('a swipe made when Feed was still among the cards lands where it landed then', () => {
  const s = report(act([make('c'), make('film', 'blank-feed')].reduce(step, start), phone, 'open', { key: 'c', v: 'c1', by: 'user' }), phone)
  const old = { type: 'swipe', device: phone, id: 'old-swipe', visit: win(s, phone).visit, key: 'c', v: 'c1', direction: 'left', next: 'film' }
  assert.equal(front(step(s, old), phone).key, 'film')
})
