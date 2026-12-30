// blank's voice: ElevenLabs, on the person's own account. The key stands in one file only its owner can read. It leaves in
// one header, and never reaches a page, the record or a log: what goes wrong is one of the few codes below, never what
// ElevenLabs wrote. Without a speech model on this computer the same key also writes down what the person says.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const API = process.env.BLANK_ELEVENLABS || 'https://api.elevenlabs.io'
// The first is the livelier one, and not every plan may use it.
const MODELS = ['eleven_v4_turbo','eleven_flash_v2_5']
export const MOST = 1200
const no = code => Object.assign(Error(code),{code})
const CODES = [
  ['credits',/credit|quota|payment/], ['model',/model_access/], ['voice',/voice|subscription_required|feature_not/], ['rights',/permission|forbidden|workspace/],
  ['key',/api_key|unauthorized|authorization|sign_in/], ['busy',/busy|limit/],
]
const byStatus = { 401:'key', 402:'credits', 403:'rights', 429:'busy' }
export const codeOf = (status, said = '') => CODES.find(([,words]) => words.test(said))?.[0] ?? byStatus[status] ?? 'down'

// Default voices end on 31 December 2026, so no voice is named here: one is taken from the account. A copy of somebody's
// own voice comes last, because it may be the person's own.
const KINDS = ['premade','generated','high_quality','professional','cloned']
export function rankVoices(voices) {
  const score = v => (KINDS.indexOf(v.category) + 1 || 9) * 10 - (/calm|warm|relaxed|soothing/i.test(JSON.stringify([v.labels,v.description])) ? 2 : 0) - (/^en/i.test(v.labels?.language ?? '') ? 1 : 0)
  return voices.filter(v => typeof v?.voice_id === 'string' && /^\w{8,40}$/.test(v.voice_id)).toSorted((a,b) => score(a) - score(b)).map(v => v.voice_id)
}

export function speaker(home) {
  const dir = join(home,'credentials'), file = join(dir,'elevenlabs'), spoken = join(home,'threads/one/spoken'), making = new Map()
  let own = null
  try { own = JSON.parse(readFileSync(file,'utf8')) } catch {}

  async function ask(key, path, init = {}) {
    let res
    try { res = await fetch(API + path,{...init,headers:{...init.headers,'xi-api-key':key},signal:AbortSignal.timeout(45000)}) } catch { throw no('unreachable') }
    if (res.ok) return res
    const detail = (await res.json().catch(() => null))?.detail
    throw no(codeOf(res.status,[detail?.code,detail?.status].filter(x => typeof x === 'string').join(' ')))
  }
  function keep(it) {
    mkdirSync(dir,{recursive:true,mode:0o700})
    chmodSync(dir,0o700)
    writeFileSync(file + '.new',JSON.stringify(it),{mode:0o600})
    chmodSync(file + '.new',0o600)
    renameSync(file + '.new',file)
    own = it
  }
  async function sound({key,voice}, text) {
    for (const [i,model_id] of MODELS.entries()) try {
      const res = await ask(key,`/v1/text-to-speech/${voice}?output_format=mp3_44100_64`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text,model_id})})
      const bytes = Buffer.from(await res.arrayBuffer().catch(() => { throw no('unreachable') }))
      if (!bytes.length) throw no('down')
      return bytes
    } catch (error) { if (error.code !== 'model' || i === MODELS.length - 1) throw error }
  }
  const place = text => join(spoken,createHash('sha256').update(text).digest('hex') + '.mp3')
  // With the voice it had, or else the first of the account's voices that may be used. Gives that voice.
  async function make({key,voice}, text) {
    let bytes
    if (voice) try { bytes = await sound({key,voice},text) } catch (error) { if (error.code !== 'voice') throw error }
    if (!bytes) {
      const { voices = [] } = await (await ask(key,'/v2/voices?page_size=100')).json().catch(() => { throw no('down') })
      for (const next of rankVoices(voices).filter(id => id !== voice).slice(0,4)) try { bytes = await sound({key,voice:next},text); voice = next; break } catch (error) { if (error.code !== 'voice') throw error }
      if (!bytes) throw no('voice')
    }
    mkdirSync(spoken,{recursive:true,mode:0o700})
    writeFileSync(place(text) + '.new',bytes,{mode:0o600})
    renameSync(place(text) + '.new',place(text))
    return voice
  }

  return {
    connected: () => Boolean(own),
    // Only where another address stands in for ElevenLabs: the key `practice` is that stand-in's, and the page says so.
    practice: () => Boolean(process.env.BLANK_ELEVENLABS) && own?.key === 'practice',
    // A key is tried by using it: these words are said with it, and only then is it kept.
    async connect(key, text) {
      if (typeof key !== 'string' || !/^[\w-]{8,200}$/.test(key = key.trim())) throw no('shape')
      keep({key,voice:await make({key},text)})
    },
    // The file with these words as sound. The same words are paid for once.
    async say(text) {
      const at = place(text)
      if (existsSync(at)) return at
      if (!own) throw no('none')
      if (!making.has(at)) making.set(at,make(own,text).then(voice => { if (voice !== own.voice) keep({...own,voice}) }).finally(() => making.delete(at)))
      await making.get(at)
      return at
    },
    async hear(path) {
      const form = new FormData(), bytes = readFileSync(path)
      const [mime, name] = bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE'
        ? ['audio/wav', 'recording.wav']
        : bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
          ? ['audio/webm', 'recording.webm']
          : bytes.length >= 4 && bytes.toString('latin1', 0, 4) === 'OggS'
            ? ['audio/ogg', 'recording.ogg']
            : bytes.length >= 8 && bytes.toString('latin1', 4, 8) === 'ftyp'
              ? ['audio/mp4', 'recording.m4a']
              : ['', 'recording']
      form.set('model_id','scribe_v3')
      form.set('tag_audio_events','false')
      form.set('file',mime ? new Blob([bytes],{type:mime}) : new Blob([bytes]),name)
      const said = await (await ask(own.key,'/v1/speech-to-text',{method:'POST',body:form})).json().catch(() => { throw no('down') })
      return {text:String(said.text ?? '').trim(),seconds:Math.round(said.audio_duration_secs ?? 0)}
    },
  }
}
