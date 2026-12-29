// Past chats with other AIs that are already on this computer: Claude Code, Codex, Antigravity and Pi. They are found by their
// files, copied word for word into <home>/record/<app>-<id>/log.jsonl, one file a chat, where the tool `record` finds them, and
// the originals are only read. (From the first blank's import.mjs.)
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const APPS = {claude:'Claude Code',codex:'Codex',antigravity:'Antigravity',pi:'Pi'}
const ms = v => { const n = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v ?? ''); return Number.isFinite(n) ? n : 0 }
const texts = (c, kinds = ['text']) => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => kinds.includes(b?.type) && typeof b.text === 'string').map(b => b.text).join('\n') : ''
const NOISE = /^(?:<(?:local-command|command-(?:name|message)|INSTRUCTIONS|environment_context|permissions instructions|turn_aborted|collaboration_mode|user_instructions)|# AGENTS\.md instructions\b|Caveat: The messages below)/

// One line of a file as something said, or about the chat, or nothing. A chat that is not the person's own is `skip`.
const LINES = {
  claude(o) {
    if (o.isSidechain) return {skip:true}
    if (o.isMeta || !['user','assistant'].includes(o.type) || !o.message) return
    return {cwd:o.cwd,role:o.type,t:ms(o.timestamp),text:texts(o.message.content).replace(/<system-reminder>[^]*?<\/system-reminder>/g,'')}
  },
  codex(o) {
    const p = o.payload ?? {}
    if (o.type === 'session_meta') return p.source?.subagent || p.source === 'exec' ? {skip:true} : {cwd:p.cwd}
    if (o.type === 'response_item' && p.type === 'message' && ['user','assistant'].includes(p.role))
      return {role:p.role,t:ms(o.timestamp),text:(Array.isArray(p.content) ? p.content : []).map(b => texts([b],['input_text','output_text','text']).replace(/^<image\b[^>]*>\s*/,'').trim()).filter(s => s && !NOISE.test(s)).join('\n')}
  },
  antigravity(o) {
    const t = ms(o.created_at ?? o.timestamp), text = typeof o.content === 'string' ? o.content : ''
    if (o.type === 'PLANNER_RESPONSE') return {role:'assistant',t,text}
    if (o.type === 'USER_INPUT') return {role:'user',t,text:/<USER_REQUEST>\s*([^]*?)\s*<\/USER_REQUEST>/.exec(text)?.[1] ?? (/^\s*<(?:SYSTEM_MESSAGE|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)\b/.test(text) ? '' : text)}
  },
  pi(o) {
    if (o.type === 'session') return {cwd:o.cwd}
    if (o.type === 'message' && ['user','assistant'].includes(o.message?.role)) return {role:o.message.role,t:ms(o.message.timestamp ?? o.timestamp),text:texts(o.message.content)}
  },
}
export function parse(app, raw) {
  const turns = []
  let cwd
  for (const line of raw.split('\n')) {
    let it
    try { it = line.trim() && LINES[app](JSON.parse(line)) } catch { continue } // the last line of a piece may be cut
    if (!it) continue
    if (it.skip) return null
    cwd ??= typeof it.cwd === 'string' ? it.cwd : undefined
    const text = it.role && it.text?.trim()
    if (text && !(it.role === 'user' && NOISE.test(text))) turns.push({role:it.role,t:it.t,text})
  }
  return turns.some(t => t.role === 'user') ? {cwd,turns} : null
}

// Links are not followed, so no folder is walked twice.
async function walk(dir, fits, out = []) {
  for (const e of await readdir(dir,{withFileTypes:true}).catch(() => [])) {
    const p = join(dir,e.name)
    if (e.isDirectory()) { if (e.name !== 'subagents') await walk(p,fits,out) } else if (e.isFile() && fits(p,e.name)) out.push(p)
  }
  return out
}
async function files(home, env) {
  const lines = (_, n) => n.endsWith('.jsonl'), last = file => basename(file,'.jsonl')
  const places = [
    ['claude',join(env.CLAUDE_CONFIG_DIR || join(home,'.claude'),'projects'),lines,last],
    ['codex',join(env.CODEX_HOME || join(home,'.codex'),'sessions'),lines,file => /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.exec(last(file))?.[0] ?? last(file)],
    ...['antigravity-cli','antigravity'].map(d => ['antigravity',join(home,'.gemini',d,'brain'),(p, n) => n === 'transcript.jsonl' && p.includes('/.system_generated/logs/'),file => basename(dirname(dirname(dirname(file))))]),
    ['pi',env.PI_CODING_AGENT_SESSION_DIR || join(env.PI_CODING_AGENT_DIR || join(home,'.pi/agent'),'sessions'),lines,file => /_([^_]+)$/.exec(last(file))?.[1] ?? last(file)],
  ]
  return (await Promise.all(places.map(async ([app,dir,fits,id]) => (await walk(dir,fits)).map(file => ({app,file,id:`${app}-${id(file).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-|-$/g,'').slice(0,56)}`}))))).flat()
}
const HEAD = 256 * 1024

export function chats(home, {from = homedir(), env = process.env} = {}) {
  const record = join(home,'record'), known = new Map()
  let looking = null
  // What there is, newest first. Only the beginning of each file is looked at, and one that did not change is not looked at again.
  async function find() {
    const all = await files(from,env), out = new Map(), buffer = Buffer.alloc(HEAD)
    for (const it of all) {
      const s = await stat(it.file).catch(() => null)
      if (!s?.size) continue
      const stamp = `${s.mtimeMs}:${s.size}`
      let seen = known.get(it.file)
      if (seen?.stamp !== stamp) {
        const f = await open(it.file).catch(() => null)
        if (!f) continue
        let head
        try { const {bytesRead} = await f.read(buffer,0,HEAD,0); head = parse(it.app,buffer.toString('utf8',0,bytesRead)) } catch { head = null } finally { await f.close() }
        const said = head?.turns.find(t => t.role === 'user')?.text.replace(/\s+/g,' ')
        known.set(it.file,seen = {stamp,chat:said && {...it,at:s.mtimeMs,title:said.length > 90 ? said.slice(0,89) + '…' : said,folder:head.cwd ? basename(head.cwd) : null}})
      }
      if (seen.chat && !(out.get(it.id)?.at > seen.chat.at)) out.set(it.id,seen.chat)
    }
    return [...out.values()].sort((a,b) => b.at - a.at)
  }
  const place = id => join(record,id,'log.jsonl')
  return {
    find:() => looking ??= find().finally(() => { looking = null }),
    // The whole of one chat, copied. A copy that is as new as its original stands.
    async copy({app,file,id}) {
      const to = place(id), s = statSync(file)
      if (Math.abs((statSync(to,{throwIfNoEntry:false})?.mtimeMs ?? 0) - s.mtimeMs) > 2) {
        const got = parse(app,await readFile(file,'utf8'))
        if (!got) return null
        let seq = 1, t = got.turns.find(x => x.t)?.t || s.mtimeMs
        const rows = [{type:'thread.started',harness:app,session:id.slice(app.length + 1),imported:true,cwd:got.cwd},
          ...got.turns.map(x => x.role === 'user' ? {t:x.t,type:'prompt',from:'import',blocks:[{type:'text',text:x.text}]} : {t:x.t,type:'message',role:'assistant',text:x.text})]
          .map(({t:when,...row}) => JSON.stringify({seq:seq++,t:t = when || t,...row}))
        mkdirSync(dirname(to),{recursive:true,mode:0o700})
        writeFileSync(to + '.new',rows.join('\n') + '\n',{mode:0o600}); utimesSync(to + '.new',s.atime,s.mtime); renameSync(to + '.new',to)
      }
      return readFileSync(to,'utf8').trim().split('\n').slice(1).map(line => { const e = JSON.parse(line); return {mine:e.type === 'prompt',t:e.t,text:e.text ?? e.blocks[0].text} })
    },
    // Only copies made here.
    forget(id) { if (/^[a-z]+-[a-z0-9-]+$/.test(id) && existsSync(place(id)) && /"imported":true/.test(readFileSync(place(id),'utf8').split('\n',1)[0])) rmSync(join(record,id),{recursive:true,force:true}) },
  }
}
