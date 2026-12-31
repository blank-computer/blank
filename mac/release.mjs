// A channel is one small signed description beside a file of regular files.
// Make one with node mac/release.mjs early FOLDER NOTES.json < PRIVATE.pem
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { constants, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'

const max = 32 << 20, expanded = 96 << 20
const bytes = it => Buffer.from(JSON.stringify(it))
const hash = data => createHash('sha256').update(data).digest('hex')
const check = ok => { if (!ok) throw Error('Invalid blank release') }
const channelName = name => { check(['early','steady'].includes(name)); return name + '.json' }

// The version spellings blank ships, including 3.0.0-pre.1. A final release follows all its previews.
function version(s) {
  check(typeof s === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}(-pre\.\d{1,8})?$/.test(s))
  const parts = s.split(/-pre\.|\./).map(Number)
  if (parts.length === 3) parts.push(Infinity)
  return parts
}
export function newer(a,b) {
  const left = version(a), right = version(b)
  for (const i in left) if (left[i] !== right[i]) return left[i] > right[i]
  return false
}

function valid(r, channel) {
  version(r.version)
  check(r.channel === channel && /^\d{4}-\d\d-\d\d$/.test(r.date) && r.record === 3)
  check(Number.isSafeInteger(r.contract) && r.contract > 0 && /^[a-f0-9]{64}$/.test(r.sha256))
  check(Number.isSafeInteger(r.size) && r.size > 0 && r.size <= max)
  check(typeof r.archive === 'string' && /^[\w-][\w.-]+$/.test(r.archive))
  for (const key of ['what','why','downside']) {
    const s = r.notes[key]
    check(typeof s === 'string' && s.trim() && s.length < 300 && !/[\r\n]/.test(s))
  }
  return r
}

async function get(source, name, limit) {
  let stream
  if (isAbsolute(source)) {
    const file = join(source,name)
    check(lstatSync(file).isFile())
    stream = createReadStream(file,{flags:constants.O_RDONLY | constants.O_NOFOLLOW})
  } else {
    const url = new URL(name,source.endsWith('/') ? source : source + '/')
    check(url.protocol === 'https:')
    const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)})
    check(response.ok)
    stream = response.body
  }
  let size = 0
  const chunks = []
  for await (const chunk of stream) { size += chunk.length; check(size <= limit); chunks.push(chunk) }
  return Buffer.concat(chunks)
}

export async function offer({source,channel = 'steady'}, current, floor = current.version) {
  const {release,signature} = JSON.parse(await get(source,channelName(channel),16384))
  const key = createPublicKey({key:Buffer.from(current.blank.publicKey,'base64'),format:'der',type:'spki'})
  check(key.asymmetricKeyType === 'ed25519' && verify(null,bytes(release),key,Buffer.from(signature,'base64')))
  const r = valid(release,channel)
  if (newer(r.version,current.version) && newer(r.version,floor) && r.contract >= current.blank.contract) return r
}

// A fresh directory. Neither a tar implementation nor a second interpretation of a pathname is involved.
export async function unpack(source, r, dir) {
  const data = await get(source,r.archive,r.size)
  check(data.length === r.size && hash(data) === r.sha256)
  const files = JSON.parse(gunzipSync(data,{maxOutputLength:expanded}))
  check(Array.isArray(files) && files.length <= 10000)
  for (const file of files) {
    check(Array.isArray(file) && file.length === 3)
    const [name,kind,content] = file
    check(kind === 'file' || kind === 'exec')
    check(typeof name === 'string' && !/[\\:\0]/.test(name) && name.split('/').every(x => x && x !== '.' && x !== '..'))
    check(typeof content === 'string')
  }
  check(files.some(([name,kind]) => name === 'mac/blank' && kind === 'exec'))
  mkdirSync(dir)
  const manifest = []
  for (const [name,kind,content] of files) {
    const dest = join(dir,name), raw = Buffer.from(content,'base64')
    mkdirSync(dirname(dest),{recursive:true})
    writeFileSync(dest,raw,{flag:'wx',mode:kind === 'exec' ? 0o700 : 0o600,flush:true})
    manifest.push([name,kind,hash(raw)])
  }
  const {version,blank} = JSON.parse(readFileSync(join(dir,'package.json')))
  check(version === r.version && blank.contract === r.contract && blank.record === r.record)
  return manifest
}

export function verifyUnpacked(dir, manifest) {
  const expected = new Map(manifest.map(([name,kind,sum]) => [name,[kind,sum]]))
  const seen = new Set()
  function walk(rel) {
    if (rel === 'node_modules' || rel === 'mac/pi/node_modules') return
    const file = rel ? join(dir,rel) : dir, stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).sort()) walk(rel ? rel + '/' + child : child)
      return
    }
    check(stat.isFile())
    const entry = expected.get(rel)
    check(entry !== undefined)
    const [kind,sum] = entry
    check(kind === 'exec' ? (stat.mode & 0o100) !== 0 : (stat.mode & 0o111) === 0)
    check(hash(readFileSync(file)) === sum)
    seen.add(rel)
  }
  walk('')
  check(seen.size === expected.size)
}

export function build(root, out, channel, notes, key, {requireProvider = false} = {}) {
  const manifest = channelName(channel)
  const {version,blank} = JSON.parse(readFileSync(join(root,'package.json')))
  check(key.asymmetricKeyType === 'ed25519' && createPublicKey(key).export({format:'der',type:'spki'}).toString('base64') === blank.publicKey)
  for (let i = 2; i <= blank.contract; i++) check(blank.changes[i]?.trim())
  if (requireProvider) {
    const cli = lstatSync(join(root,'mac/blank'),{throwIfNoEntry:false})
    check(cli?.isFile() && (cli.mode & 0o100) !== 0)
    const provider = lstatSync(join(root,'server/pi/claude-code/src/provider.ts'),{throwIfNoEntry:false})
    check(provider?.isFile())
  }
  const files = []
  function add(name) {
    const file = join(root,name), stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).sort()) if (!child.startsWith('.') && child !== 'node_modules') add(name + '/' + child)
    } else {
      // The installer has aliases for the one shim. Ship ordinary executable copies.
      const shim = stat.isSymbolicLink() && dirname(name) === 'mac/shims' && readlinkSync(file) === 'git'
      check(stat.isFile() || shim)
      files.push([name,shim || stat.mode & 0o111 ? 'exec' : 'file',readFileSync(file,'base64')])
    }
  }
  for (const name of ['package.json','package-lock.json','LICENSE','core','server','plugins','mac']) add(name)
  const content = bytes(files)
  check(content.length <= expanded && files.length <= 10000)
  const data = gzipSync(content), sha256 = hash(data), archive = 'blank-' + version + '-' + sha256 + '.gz'
  const release = valid({channel,version,date:new Date().toISOString().slice(0,10),archive,sha256,size:data.length,
    record:blank.record,contract:blank.contract,notes},channel)
  const signed = bytes({release,signature:sign(null,bytes(release),key).toString('base64')})
  check(signed.length <= 16384)
  mkdirSync(out,{recursive:true})
  for (const [name,body] of [[archive,data],[manifest,signed]]) {
    const file = join(out,name)
    writeFileSync(file + '.new',body,{flush:true})
    renameSync(file + '.new',file)
  }
  return release
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [channel,folder,notes,dist] = process.argv.slice(2)
  if (!notes) throw Error('node mac/release.mjs early|steady FOLDER NOTES.json [DIST_DIR] < PRIVATE.pem')
  build(resolve(dist ?? join(import.meta.dirname,'..')),resolve(folder),channel,JSON.parse(readFileSync(notes)),createPrivateKey(readFileSync(0)),{requireProvider:true})
}
