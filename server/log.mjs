import { closeSync, fdatasyncSync, ftruncateSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { step } from '../core/state.mjs'
import { cardText } from './pi/cards.mjs'

function parse(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

// The launcher holds the writer lock until exit.
export function journal(dir) {
  const path = join(dir, 'log.jsonl')
  const bytes = readFileSync(path)
  const end = bytes.lastIndexOf(10) + 1
  const events = end ? bytes.subarray(0, end - 1).toString().split('\n').map(parse) : []
  const fd = openSync(path, 'a')
  let failed = false
  if (end < bytes.length) {
    const last = parse(bytes.subarray(end).toString())
    if (last) { writeFileSync(fd, '\n'); events.push(last) }
    else ftruncateSync(fd, end)
    fdatasyncSync(fd)
  }
  return {
    events,
    append(data) {
      if (failed) throw Error('writer stopped')
      const row = { ...data, seq: events.length + 1, t: Date.now() }
      try {
        writeFileSync(fd, JSON.stringify(row) + '\n')
        fdatasyncSync(fd)
      } catch (error) {
        failed = true // never add to a possible partial line
        throw error
      }
      events.push(row)
      return row
    },
    close: () => closeSync(fd)
  }
}

export function record(dir, load) {
  const log = journal(dir)
  const { events } = log
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json')))
  if (!events.length) log.append({type:'blank.started',format:3})
  const catalog = load()
  let state = catalog.state
  // What is kept on the Projects shelves, by card, the last put there last.
  const kept = catalog.kept = new Map()
  function index(row) {
    if (row.type === 'keep') {
      kept.delete(row.key)
      if (row.shelf) kept.set(row.key,{key:row.key,shelf:row.shelf,name:row.name,at:row.t})
    }
    if (row.targetInfo) catalog.targets.set(row.targetInfo.id, row.targetInfo)
    for (const e of row.core ?? []) {
      if (e.type !== 'put' && e.type !== 'launch') continue
      const part = row.cards?.[e.v.split(':')[1]]
      catalog.words.set(e.v, { at: row.t, text: row.text === undefined ? null : cardText(part ?? {}, row), choices: part?.choices, drawing: part?.drawing, say: part?.say })
    }
    // Saying one of the answers while its question is in front of him answers it.
    const question = row.type === 'prompt' && catalog.words.get(row.at?.top?.v)
    if (question?.choices?.some(c => c.name === row.blocks[0].text)) question.picked = row.blocks[0].text
  }
  for (const row of events) {
    if (!row) continue
    state = (row.core ?? []).reduce(step, state)
    index(row)
  }
  const store = {
    catalog, events, meta, request:ref => events.findLast(row => row?.ref === ref), get state() { return state },
    get seq() { return events.length + 1 },
    commit(data, core = []) {
      const next = core.reduce(step, state)
      if (core.length && next === state) return null
      const row = log.append(core.length ? { ...data, core } : data)
      state = next
      index(row)
      return row
    },
    close: log.close
  }
  for (const { device } of state.devices) store.commit({ type: 'ui', device }, [{ type: 'join', device }])
  return store
}
