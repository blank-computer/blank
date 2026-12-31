// The start, after a model and a voice are chosen: blank holds the path (name, connect, phone) and the agent makes the cards.
// Fixed privacy/reading disclosures and phone steps/addresses/codes are kept in code so the agent can introduce them without
// rewording or replacing them. Progress stays on disk in threads/one/onboarding.json; once all steps are done or skipped,
// nothing is given to the model again.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { nameOf } from '../../server/look.mjs'
import { localAvailable } from '../../server/voice/local.mjs'
import { available as canHear } from '../../server/voice/transcribe.mjs'

export const START_STEPS = ['name', 'connect', 'phone']

// External sources blank can connect during `connect`.
export const CONNECTORS = [
  { id: 'gmail', name: 'Gmail', available: true, step: 'connect', summary: 'Reads your mail (never sends or changes anything).' },
  { id: 'mcp', name: 'MCP servers', available: true, step: 'connect', summary: 'Connects tools from an MCP server (local command or web address, one yes per server).' },
]

const COUNT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']

export const MEMORY_EXPLAINER = 'This is how your memory works. Everything you say, and every answer, goes into one long file on this computer.'
export const MEMORY_QUESTION = 'Can I look through this computer for your past AI chats and the folders you work in, so I know you from the start?'
export const CONNECT_ELSE_QUESTION = 'What else do you want connected?'

export function scopeNote(name = 'blank') {
  const who = name || 'blank'
  return `Only the places ${who} already knows are checked: Claude Code, Codex, Antigravity, Pi, and your work folders. No walk through the whole disk, no browser data, passwords, keys, messages or photos.`
}

// Fixed wording (never made or reworded by the agent) for Card 1 of `connect`.
export function connectMemoryFixed({ name = 'blank' } = {}) {
  return {
    text: `**${MEMORY_EXPLAINER}**\n\n${MEMORY_QUESTION}\n\n${scopeNote(name)}`,
    say: `${MEMORY_EXPLAINER} ${MEMORY_QUESTION}`,
  }
}

// Lists what is on this computer by name and number, e.g. "Claude Code, 212 chats. Codex, 40. Six folders."
export function formatFound({ apps = [], folders = [] } = {}) {
  const parts = []
  apps.filter(a => a.count > 0).forEach((a, i) => {
    parts.push(i === 0 ? `${a.name}, ${a.count} ${a.count === 1 ? 'chat' : 'chats'}.` : `${a.name}, ${a.count}.`)
  })
  if (folders.length > 0) {
    const n = folders.length <= 10 ? COUNT_WORDS[folders.length] : String(folders.length)
    parts.push(`${n} ${folders.length === 1 ? 'folder' : 'folders'}.`)
  }
  return parts.join(' ')
}

// Fixed wording for Card 2 of `connect` after a yes: lists what is there, nothing read yet, names the model, asks one yes.
export function connectScanFixed({ name = 'blank', apps = [], folders = [], readerName = 'your chosen model', mcpFound = [] } = {}) {
  const who = name || 'blank'
  const reader = readerName || 'your chosen model'
  const summary = formatFound({ apps, folders })
  if (!summary) {
    const foundLine = mcpFound.length ? ` Already set up on this computer: ${mcpFound.join(', ')} (each is its own yes).` : ''
    return {
      empty: true,
      text: `**Nothing found in the usual places.**\n\n${scopeNote(who)}\n\n${CONNECT_ELSE_QUESTION} Gmail and MCP servers work today.${foundLine} Tell me anything else and I’ll note it.`,
      say: `I didn’t find any past AI chats or work folders in the usual places. ${CONNECT_ELSE_QUESTION}`,
    }
  }
  const folderNames = folders.length ? `Folders: ${folders.map(f => f.name ?? f).join(', ')}.` : ''
  const disclosure = `Nothing has been read by a model yet. ${reader} would read them. It is only read — your originals stay untouched, and nothing is sent or changed.`
  const ask = 'Say yes to all of it, or say which ones to leave out.'
  return {
    empty: false,
    text: [`**${summary}**`, disclosure, ask, folderNames, scopeNote(who)].filter(Boolean).join('\n\n'),
    say: `${summary} Nothing has been read by a model yet. ${reader} would read them, and it is only read. ${ask}`,
  }
}

// Fixed wording for Card 3 of `connect` after yes: copies word for word beside memory file, originals untouched, progress shown, asks what else.
export function connectGatherFixed({ name = 'blank', chatsCount = 0, folders = [], readerName = 'your chosen model', copied = 0, total = chatsCount, mcpFound = [] } = {}) {
  const who = name || 'blank'
  const reader = readerName || 'your chosen model'
  const bits = []
  if (chatsCount > 0) {
    bits.push(`Copying ${chatsCount} ${chatsCount === 1 ? 'chat' : 'chats'} word for word beside your memory file (${copied} of ${total} so far). Your originals stay untouched, and ${reader} only reads them.`)
  }
  if (folders.length > 0) {
    bits.push(`Reading ${folders.join(', ')} (only read, nothing moved or changed).`)
  }
  if (!bits.length) bits.push('Nothing was copied or read.')
  const title = chatsCount > 0
    ? `Copying ${chatsCount} ${chatsCount === 1 ? 'chat' : 'chats'} in the background.`
    : folders.length > 0 ? 'Work folders connected.' : 'Nothing copied.'
  const available = CONNECTORS.filter(c => c.available).map(c => c.name).join(' and ')
  const foundLine = mcpFound.length ? `Already set up on this computer: ${mcpFound.join(', ')} (say which ones you want — each is its own yes). ` : ''
  const extra = `${CONNECT_ELSE_QUESTION} ${available ? `${available} work today. ` : ''}${foundLine}Anything ${who} cannot connect yet, say so and I’ll note it plainly.`
  return {
    text: `**${title}**\n\n${bits.join(' ')} We can go on meanwhile.\n\n${extra}`,
    say: `${chatsCount > 0 ? `Copying ${chatsCount} ${chatsCount === 1 ? 'chat' : 'chats'} beside your memory file, originals untouched, and we can go on meanwhile.` : folders.length > 0 ? 'Your work folders are connected, read only.' : 'Okay, nothing copied.'} ${CONNECT_ELSE_QUESTION}`,
  }
}

// Fixed wording for phone steps and exact addresses (never reworded by the agent).
export function phoneStepsFixed({ name = 'blank', phone, missing, message } = {}) {
  const who = name || 'blank'
  if (missing) {
    const download = ['missing', 'appstore'].includes(missing)
      ? 'Get Tailscale from https://tailscale.com/download (not the Mac App Store) and sign in yourself — never share your password here.'
      : ''
    const detail = [message, download].filter(Boolean).join(' ')
    return {
      text: `**Tailscale on this Mac.**\n\n${detail}\n\nSay done once it is ready.`,
      say: `${detail} Say done once it is ready.`,
    }
  }
  if (phone === 'android') {
    return {
      text: `**Set up your Android phone.**\n\n1. Install Tailscale from the Play Store, sign in with the same account, and switch it on.\n2. Download the ${who} app at https://blank.computer/android.apk, allow the install when Android asks, and open it.\n\nSay done when you are ready for the single-use code.`,
      say: `Install Tailscale from the Play Store, sign in with the same account, and switch it on. Then download the app at https://blank.computer/android.apk, allow the install, open it, and say done.`,
    }
  }
  return {
    text: `**Set up your iPhone.**\n\n1. Install Tailscale from the App Store, sign in with the same account, and switch it on.\n2. There is no iPhone app yet — scan the next code with your camera, it opens in Safari, then tap Share and Add to Home Screen.\n\nSay done when Tailscale is switched on.`,
    say: `Install Tailscale from the App Store, sign in with the same account, and switch it on. There is no iPhone app yet — next you will scan the code with your camera, open it in Safari, then tap Share and Add to Home Screen. Say done when Tailscale is on.`,
  }
}

// Attaches an optional short agent reaction/introduction before fixed words on the same card without altering the fixed words.
export function withIntro(intro, fixed) {
  const clean = typeof intro === 'string' ? intro.trim().replace(/\s+/g, ' ').slice(0, 240) : ''
  if (!clean) return fixed
  return {
    ...fixed,
    text: `${clean}\n\n${fixed.text}`,
    say: fixed.say ? `${clean} ${fixed.say}` : undefined,
  }
}

function connectGuide(who, stage) {
  const stageHint = stage === 'explain'
    ? 'Stage now: waiting for their answer to the memory card. After a yes, call `setup({step: "connect", action: "scan", intro, drawing})`. After a no, ask "What else do you want connected?" (or record `setup({skipped: ["connect"]})` if they want to skip).'
    : stage === 'scan'
      ? 'Stage now: what is on this computer has already been listed and nothing has been read yet. After a yes (all of it, or leaving some out), call `setup({step: "connect", action: "gather", excludeApps, excludeFolders, intro, drawing})`. After a no, ask "What else do you want connected?" (or skip `connect`).'
      : stage === 'else'
        ? 'Stage now: waiting for their answer to "What else do you want connected?". If they want Gmail, call `setup({step: "connect"})`. If they want an MCP server (a found one by name via `mcp({action: "connect", found: "..."})`, a local command, or an HTTP address), use the `mcp` tool — each server puts up its own yes card, and you can list found ones by name with `mcp({action: "found"})`. If they name something blank cannot connect yet, say so plainly, call `setup({step: "connect", note: "..."})`, never pretend it is connected, then mark `connect` done. If nothing else, mark `connect` done and move to `phone`.'
        : `Stage now: start with Card 1 by calling \`setup({step: "connect", action: "explain", intro, drawing})\` (pass a short reaction to their last answer as \`intro\`).`
  return [
    `2. Connect (\`connect\`, call yourself ${who}):`,
    `- Ask: first explain memory and ask to look for past AI chats and work folders; after a yes, list what is there by name and number with nothing read yet and ask for one yes (or what to leave out); after that yes, copy chats word for word beside the memory file while going on, then ask "${CONNECT_ELSE_QUESTION}".`,
    `- Card must show (fixed words via \`setup\` — never reword or replace them; you may pass \`intro\` and \`drawing\` on the same card):`,
    `  1) \`setup({step: "connect", action: "explain", intro, drawing})\`: fixed words "${MEMORY_EXPLAINER}" + "${MEMORY_QUESTION}" + scope note behind the card (only known places: Claude Code, Codex, Antigravity, Pi, work folders; no whole-disk walk, no browser data, passwords, keys, messages or photos).`,
    `  2) After yes -> \`setup({step: "connect", action: "scan", intro, drawing})\`: lists by name and number only, states nothing has been read by a model yet, names which model would read them, states it is only read, and asks for one yes to all or what to leave out.`,
    `  3) After yes -> \`setup({step: "connect", action: "gather", excludeApps, excludeFolders, intro, drawing})\`: copies word for word beside the memory file (originals untouched), shows progress, goes on meanwhile, and asks "${CONNECT_ELSE_QUESTION}" (Gmail via \`setup({step: "connect"})\` and MCP servers via \`mcp\` work today; offer found MCP servers by name only, one yes each; anything not supported yet: say so plainly and call \`setup({step: "connect", note: "..."})\`, never pretend).`,
    `- Counts as an answer: they answered "${CONNECT_ELSE_QUESTION}" (connecting Gmail, noting something unsupported, or saying nothing else) -> \`setup({done: ["connect"]})\`, or skipped -> \`setup({skipped: ["connect"]})\`.`,
    `- ${stageHint}`,
  ].join(' ')
}

function phoneGuide(who, platform) {
  if (platform !== 'darwin') {
    return [
      `3. Phone (\`phone\`, call yourself ${who}):`,
      `- Ask: "Do you want ${who} on your phone too?"`,
      `- Counts as an answer: if no/skip, record \`setup({skipped: ["phone"]})\`; if yes, say plainly that connecting a phone on Linux is not ready yet and comes later, and record \`setup({skipped: ["phone"]})\`.`,
      `- Card must show: your short reaction to their last answer first, then the one question (or the plain Linux answer if they said yes).`,
    ].join(' ')
  }
  return [
    `3. Phone (\`phone\`, call yourself ${who}):`,
    `- Ask: "Do you want ${who} on your phone too?"`,
    `- Counts as an answer: no/skip -> \`setup({skipped: ["phone"]})\`; or after yes, completing the steps and showing the single-use code via \`setup({step: "phone", phone: "android" | "iphone", intro})\`.`,
    `- Card must show (one step per card, waiting for "done" each time; fixed steps, addresses and code come from \`setup\` — introduce them with \`intro\`, never reword or replace them):`,
    `  1) Ask whether they use an iPhone or an Android phone.`,
    `  2) Check Tailscale on this Mac with \`setup({step: "phone", check: true})\`. If not ready, call \`setup({step: "phone", action: "steps", missing: result.missing, message: result.message, intro, drawing})\` (tailscale.com/download, not Mac App Store; never ask for a password) and wait for "done".`,
    `  3) Call \`setup({step: "phone", action: "steps", phone: "android" | "iphone", intro, drawing})\` for the fixed phone install steps and addresses (Tailscale on phone; Android https://blank.computer/android.apk; no iPhone app yet, opens in Safari -> Share -> Add to Home Screen) and wait for "done".`,
    `  4) Call \`setup({step: "phone", phone: "android" | "iphone", intro})\` to put the single-use code on its card. When it succeeds, do not make another card for that turn.`,
  ].join(' ')
}

export const GUIDE = {
  name: [
    '1. Name (`name`):',
    '- Ask: the opening card already asked what they want to call you — their personal AI, not their own name. Do not ask for a name for yourself again.',
    '- Counts as an answer: a name for you (save at once with `look({name})`, never as the person’s own name), or wanting to keep blank / skip (`setup({done: ["name"]})` or `setup({skipped: ["name"]})`).',
    '- Card must show: react briefly to their answer, then start the next step (`connect`) in the same card.',
  ].join(' '),
  connect: connectGuide('blank', null),
  phone: phoneGuide('blank', 'darwin'),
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

export function guideText({ remaining, done = [], name = 'blank', speaks = false, hears = false, platform = process.platform, connectStage = null, detourCount = 0 } = {}) {
  if (!remaining?.length) return null
  const who = name || 'blank'
  const stepText = s => s === 'connect' ? connectGuide(who, connectStage) : s === 'phone' ? phoneGuide(who, platform) : GUIDE[s]
  const current = remaining[0], later = remaining.slice(1)
  const detourLine = detourCount === 1
    ? `They talked about something else on the last turn while \`${current}\` was still open. Help with what they said, then come back to \`${current}\` once.`
    : detourCount >= 2
      ? `\`${current}\` is still open and you already came back to it once. Help with what they asked without nagging; only resume \`${current}\` if they answer it or ask to continue.`
      : `If they talk about something else, help with that first, then come back to the open step once.`
  return [
    `blank holds the start order (${START_STEPS.join(' -> ')}); you make the cards (warm, plain, with a \`drawing\` of few words on the front).`,
    'Rules for every card: a short reaction to their last answer comes first, in the same card. One question per card. Never invent facts about this person. Leave everything beyond the fixed words to your own words and drawing.',
    'Fixed words (never reword or replace): what is read, by which model, that it is only read, the yes to it, and the phone’s steps, addresses and code. Use `setup` so blank puts those fixed words on the same card with your `intro` and `drawing`; when `setup` makes a card, do not make a second card for that turn.',
    speaks
      ? `Voice is on: include \`say\` on every card you make during this start (short spoken sentences). ${hears ? 'They can answer by speaking or typing.' : 'They answer by typing.'}`
      : `There is no voice: everything here is in writing. Leave \`say\` out, and never claim to speak or ask them to listen. ${hears ? 'They can answer by speaking or typing.' : 'They answer by typing.'}`,
    detourLine,
    `Open step now (\`${current}\`):`,
    stepText(current),
    // When `name` is open, they just answered it on the hello card, so the model also needs `connect` to show on the same card right after saving the name.
    current === 'name' && later[0] === 'connect' ? `Next step (move straight into it on the same card once \`name\` is handled):\n${stepText('connect')}` : '',
    later.length && !(current === 'name' && later.length === 1) ? `Still ahead in order after \`${current}\`: ${later.join(', ')}. Do not skip ahead to later steps before \`${current}\` is done or skipped.` : '',
    done.length ? `Already done or skipped: ${done.join(', ')}. Do not ask about these again unless they bring them up.` : '',
    'Record finished steps with `setup({done: [...]})` or skipped steps with `setup({skipped: [...]})` using `name`, `connect`, `phone` (or `["all"]` if they explicitly skip the rest). After the last step (`phone`) is done or skipped, the start is simply over: add one short closing sentence in the reply to their last answer, with no extra card and no question about what to do first.',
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

export function finishStart(dir) {
  write(join(dir, 'onboarding.json'), { done: Object.fromEntries(START_STEPS.map(s => [s, 'done'])) })
}

export function talk(home, { platform = process.platform } = {}) {
  const file = join(home, 'threads/one/onboarding.json')
  function read() {
    if (!existsSync(file)) return null
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (!data || typeof data !== 'object' || !data.done || typeof data.done !== 'object' || Array.isArray(data.done)) return null
      return data
    } catch { return null }
  }
  // People who already finished the earlier start (before `phone`, when `first` was the last step) never get asked again.
  const finishedLegacy = data => !Object.hasOwn(data.done, 'phone') && Boolean(data.done.name && data.done.connect && data.done.first)
  const doneList = data => START_STEPS.filter(s => Boolean(data.done[s]))
  const remainingList = data => finishedLegacy(data) ? [] : START_STEPS.filter(s => !data.done[s])
  function active() {
    const data = read()
    return Boolean(data && remainingList(data).length)
  }
  function remaining() {
    const data = read()
    return data ? remainingList(data) : []
  }
  function currentStep() {
    return remaining()[0] ?? null
  }
  function state() {
    const data = read()
    if (!data) return null
    const rem = remainingList(data)
    return {
      active: rem.length > 0,
      done: doneList(data),
      remaining: rem,
      current: rem[0] ?? null,
      connect: data.connect ?? {},
      phone: data.phone ?? {},
      detour: data.detour ?? null,
    }
  }
  function mark(steps, how = 'done', { strict = true } = {}) {
    const list = Array.isArray(steps) ? steps : typeof steps === 'string' ? [steps] : null
    if (!list?.length) throw Error('done takes name, connect, phone or all')
    const expanded = []
    for (const s of list) {
      if (s === 'all') expanded.push(...START_STEPS)
      else if (START_STEPS.includes(s)) expanded.push(s)
      else throw Error('done takes name, connect, phone or all')
    }
    const data = read()
    if (!data) return { done: [], remaining: [], finished: true }
    if (strict && !list.includes('all')) {
      const simulated = { ...data.done }
      for (const s of expanded) {
        const idx = START_STEPS.indexOf(s)
        const blocker = START_STEPS.slice(0, idx).find(prev => !simulated[prev])
        if (blocker) throw Error(`Stay in order: finish or skip ${blocker} before ${s}.`)
        simulated[s] = how
      }
    }
    let changed = false
    for (const s of expanded) {
      if (!data.done[s]) { data.done[s] = how; changed = true }
    }
    if (changed) {
      delete data.detour
      write(file, data)
    }
    const rem = remainingList(data)
    return { done: doneList(data), remaining: rem, finished: rem.length === 0 }
  }
  function setConnect(patch) {
    const data = read()
    if (!data) return null
    data.connect = { ...(data.connect ?? {}), ...patch }
    delete data.detour
    write(file, data)
    return data.connect
  }
  function noteWanted(item) {
    const clean = typeof item === 'string' ? item.trim().slice(0, 120) : ''
    if (!clean) throw Error('note takes the name of what they want connected')
    const data = read()
    if (!data) return { noted: clean, wanted: [clean] }
    const wanted = Array.isArray(data.connect?.wanted) ? [...data.connect.wanted] : []
    if (!wanted.includes(clean)) wanted.push(clean)
    data.connect = { ...(data.connect ?? {}), wanted }
    delete data.detour
    write(file, data)
    return { noted: clean, wanted }
  }
  function setPhone(patch) {
    const data = read()
    if (!data) return null
    data.phone = { ...(data.phone ?? {}), ...patch }
    delete data.detour
    write(file, data)
    return data.phone
  }
  function recordTurn({ step, progressed = false, error = false } = {}) {
    if (error || !step) return
    const data = read()
    if (!data) return
    const open = remainingList(data)[0] ?? null
    if (!open || open !== step) {
      if (data.detour) { delete data.detour; write(file, data) }
      return
    }
    if (progressed) {
      if (data.detour) { delete data.detour; write(file, data) }
      return
    }
    const count = data.detour?.step === open ? (data.detour.count ?? 0) + 1 : 1
    data.detour = { step: open, count }
    write(file, data)
  }
  function sawLook(args) {
    if (!active()) return false
    if (typeof args.name === 'string' && args.name.trim()) {
      mark('name', 'done', { strict: false })
      return true
    }
    return false
  }
  function guide(voice = voiceNow(home), { name = nameOf(home) } = {}) {
    const data = read()
    if (!data) return null
    const rem = remainingList(data)
    if (!rem.length) return null
    const open = rem[0]
    const detourCount = data.detour?.step === open ? (data.detour.count ?? 0) : 0
    return guideText({
      remaining: rem,
      done: doneList(data),
      name,
      speaks: voice.speaks,
      hears: voice.hears,
      platform,
      connectStage: data.connect?.stage ?? null,
      detourCount,
    })
  }
  return { active, remaining, currentStep, state, mark, setConnect, noteWanted, setPhone, recordTurn, sawLook, guide }
}
