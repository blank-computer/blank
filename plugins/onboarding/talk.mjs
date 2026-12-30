// The start, after a model and a voice are chosen: the agent talks the person through name, look, what it may read,
// and their first task. Progress stays on disk in threads/one/onboarding.json; once all four are done or skipped,
// nothing is given to the model again.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { localAvailable } from '../../server/voice/local.mjs'
import { available as canHear } from '../../server/voice/transcribe.mjs'

export const START_STEPS = ['name', 'look', 'connect', 'first']

export const GUIDE = {
  name: '1. Name (`name`): the opening already asked what they want to call you — their personal AI, not their own name. Do not ask for a name for yourself again. If they give a name for you, set it at once with `look({name})` (never save it as the person’s own name). If they want to keep blank or skip, mark `name` done and move on.',
  look: '2. Look (`look`): offer the five looks by their plain colours — light yellow (`lemon`), light pink (`blush`), light green (`mint`), dark plum (`plum`), dark grey (`graphite`) — or keeping it plain light grey. Draw the five colours side by side, each with a thin #5E5A59 outline, so that it still shows on a background of its own colour, and its name under it: lemon #E8E695, blush #FFCFDF, mint #C6E9C4, plum #492A30, graphite #353537. When they pick one, change it at once with `look({theme})`.',
  connect: '3. What it may read (`connect`): ask if they want to connect mail (Gmail), past AI chats, or the folders they work in. It only reads and never sends or changes anything. Only after a yes, open the page with `setup` (`step`: `connect`, `chats`, or `work`).',
  first: '4. First task (`first`): ask what they want help with first, and begin on that.',
}

export function voiceNow(home) {
  let kind, eleven = false
  try { kind = JSON.parse(readFileSync(join(home, 'voice.json'), 'utf8'))?.kind } catch {}
  try { eleven = Boolean(JSON.parse(readFileSync(join(home, 'credentials/elevenlabs'), 'utf8'))) } catch {}
  if (!['elevenlabs', 'local', 'none'].includes(kind)) kind = eleven ? 'elevenlabs' : 'none'
  const speaks = kind === 'elevenlabs' ? eleven : kind === 'local' ? localAvailable() : false
  const hears = canHear() || (kind === 'elevenlabs' && eleven)
  return { speaks, hears, kind }
}

export function guideText({ remaining, done = [], speaks = false, hears = false }) {
  if (!remaining.length) return null
  return [
    'This person just started blank. Walk them through the remaining start steps yourself, in order. Make each card yourself with the `card` tool: one thing per card, plain and warm, ending with a short question. Give every card a `drawing` that shows what it is about, with few words in it: the front is what they see first, and the words are on its back.',
    speaks
      ? `Voice is on: include \`say\` on every card you make during this start (short spoken sentences). ${hears ? 'They can answer by speaking or typing.' : 'They answer by typing.'}`
      : `There is no voice: everything here is in writing. Leave \`say\` out, and never claim to speak or ask them to listen. ${hears ? 'They can answer by speaking or typing.' : 'They answer by typing.'}`,
    'The person may skip any step or change the subject at any time: follow them without nagging, and record skipped steps.',
    ...remaining.map(s => GUIDE[s]),
    done.length ? `Already done or skipped: ${done.join(', ')}. Do not ask about these again unless they bring them up.` : '',
    'Record each finished or skipped step with `setup({done: [...]})` using `name`, `look`, `connect`, `first` (or `["all"]` if they skip the rest or start a real task). Setting a name or look with `look`, or opening `connect`/`chats`/`work` with `setup`, also records that step.',
  ].filter(Boolean).join('\n')
}

function write(file, state) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file + '.new', JSON.stringify(state) + '\n', { mode: 0o600 })
  renameSync(file + '.new', file)
}

export function beginStart(dir, { named = false } = {}) {
  const done = named ? { name: 'done' } : {}
  write(join(dir, 'onboarding.json'), { done })
}

export function talk(home) {
  const file = join(home, 'threads/one/onboarding.json')
  function read() {
    if (!existsSync(file)) return null
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (!data || typeof data !== 'object' || !data.done || typeof data.done !== 'object' || Array.isArray(data.done)) return null
      return data
    } catch { return null }
  }
  const doneList = data => START_STEPS.filter(s => Boolean(data.done[s]))
  const remainingList = data => START_STEPS.filter(s => !data.done[s])
  function active() {
    const data = read()
    return Boolean(data && remainingList(data).length)
  }
  function remaining() {
    const data = read()
    return data ? remainingList(data) : []
  }
  function mark(steps, how = 'done') {
    const list = Array.isArray(steps) ? steps : typeof steps === 'string' ? [steps] : null
    if (!list?.length) throw Error('done takes name, look, connect, first or all')
    const expanded = []
    for (const s of list) {
      if (s === 'all') expanded.push(...START_STEPS)
      else if (START_STEPS.includes(s)) expanded.push(s)
      else throw Error('done takes name, look, connect, first or all')
    }
    const data = read()
    if (!data) return { done: [], remaining: [], finished: true }
    let changed = false
    for (const s of expanded) {
      if (!data.done[s]) { data.done[s] = how; changed = true }
    }
    if (changed) write(file, data)
    const rem = remainingList(data)
    return { done: doneList(data), remaining: rem, finished: rem.length === 0 }
  }
  function sawLook(args) {
    if (!active()) return
    const hit = []
    if (typeof args.name === 'string' && args.name.trim()) hit.push('name')
    if (Object.keys(args).some(k => k !== 'name' && args[k] !== undefined)) hit.push('look')
    if (hit.length) mark(hit)
  }
  function guide(voice = voiceNow(home)) {
    const data = read()
    if (!data) return null
    const rem = remainingList(data)
    if (!rem.length) return null
    return guideText({ remaining: rem, done: doneList(data), speaks: voice.speaks, hears: voice.hears })
  }
  return { active, remaining, mark, sawLook, guide }
}
