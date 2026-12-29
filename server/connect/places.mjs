// Where somebody's work lives. It is only looked at: names, days, and the first lines of what explains itself. Nothing here writes.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'

const LIKELY = ['Projects','projects','Work','work','Code','code','Developer','dev','src','repos','Sites','workbench','Documents','Desktop','Notes','notes','Writing']
const NOT = /^(\.|node_modules$|__pycache__$|dist$|build$|target$|vendor$|venv$|Library$|Applications$|Pictures$|Music$|Movies$|Videos$|Public$|Templates$|snap$)/
const SPEAKS = /^(readme|about|notes?|todo|plan|index)(\.(md|txt|org))?$/i, SECRET = /(^\.env|secret|password|credential|\.pem$|\.key$|id_rsa|\.kdbx$)/i
const short = (path, from) => path === from ? '~' : path.startsWith(from + sep) ? '~' + path.slice(from.length) : path

export function places(home, {from = homedir()} = {}) {
  const own = resolve(home)
  // A folder that is there, by its real name. Never all of the computer, or what blank or other programs keep for themselves.
  function check(path) {
    if (typeof path !== 'string' || path.length > 1000) return null
    let real
    try { real = realpathSync(resolve(from,path.trim().replace(/^~(?=\/|$)/,from))); if (!statSync(real).isDirectory()) return null } catch { return null }
    const root = realpathSync(from)
    if (real === '/' || root.startsWith(real + sep) || real === root || real === own || real.startsWith(own + sep) || own.startsWith(real + sep) && existsSync(own)) return null
    return real.startsWith(root + sep) && real.slice(root.length + 1).split(sep).some(p => p.startsWith('.')) ? null : real
  }
  return {
    check, name:path => short(path,realpathSync(from)),
    // Seen by their names in the person's own folder. macOS asks before anything looks inside Documents or the Desktop, so
    // nothing does until they say that their work is there.
    found() {
      let names
      try { names = readdirSync(from,{withFileTypes:true}).filter(e => e.isDirectory()).map(e => e.name) } catch { return [] }
      return LIKELY.filter(n => names.includes(n)).map(n => check(join(from,n))).filter(Boolean)
    },
    // What stands in it, as words: each thing directly in it, newest first, and how it describes itself.
    async glance(path, most = 9000) {
      const dir = check(path), out = []
      if (!dir) return ''
      const list = async d => (await readdir(d,{withFileTypes:true}).catch(() => [])).filter(e => !NOT.test(e.name) && !SECRET.test(e.name) && (e.isDirectory() || e.isFile()))
      const things = await Promise.all((await list(dir)).slice(0,400).map(async e => ({e,at:(await stat(join(dir,e.name)).catch(() => null))?.mtimeMs ?? 0})))
      let size = 0
      for (const {e,at} of things.sort((a,b) => b.at - a.at)) {
        let line = `- ${e.name}${e.isDirectory() ? '/' : ''} (${new Date(at).toISOString().slice(0,10)})`
        if (e.isDirectory()) {
          const inside = await list(join(dir,e.name)), says = inside.find(f => f.isFile() && SPEAKS.test(f.name))
          if (inside.length) line += ': ' + inside.slice(0,12).map(f => f.name).join(', ')
          if (says) line += '\n  ' + (await head(join(dir,e.name,says.name))).replace(/\s+/g,' ')
        } else if (SPEAKS.test(e.name)) line += '\n  ' + (await head(join(dir,e.name))).replace(/\s+/g,' ')
        if ((size += line.length) > most) break
        out.push(line)
      }
      return `${basename(dir)}, at ${short(dir,realpathSync(from))}\n${out.join('\n')}`
    },
  }
}
async function head(file) {
  const f = await open(file).catch(() => null)
  if (!f) return ''
  try { const b = Buffer.alloc(500); const {bytesRead} = await f.read(b,0,500,0); return b.toString('utf8',0,bytesRead) } finally { await f.close() }
}
