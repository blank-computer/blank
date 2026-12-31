import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { picture, readLook } from '../server/look.mjs'

const root = resolve(import.meta.dirname, '..')
const installScript = join(root, 'mac/install.sh')
const uninstallScript = join(root, 'mac/uninstall.sh')
const ELECTRON_URL = 'https://github.com/electron/electron/releases/download/v44.5.1/electron-v44.5.1-darwin-arm64.zip'

// Minimal stored (method 0) ZIP writer so tests build real archives with no zip binary required.
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function makeZip(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const { name, data, mode = 0o644 } of entries) {
    const n = Buffer.from(name), d = Buffer.isBuffer(data) ? data : Buffer.from(data), crc = crc32(d)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26)
    locals.push(lh, n, d)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0314, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28)
    ch.writeUInt32LE((mode << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, n)
    offset += lh.length + n.length + d.length
  }
  const cd = Buffer.concat(centrals), eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

const ELECTRON_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDisplayName</key><string>Electron</string>
<key>CFBundleExecutable</key><string>Electron</string>
<key>CFBundleIconFile</key><string>electron.icns</string>
<key>CFBundleIconName</key><string>electron</string>
<key>CFBundleIdentifier</key><string>com.github.Electron</string>
<key>CFBundleName</key><string>Electron</string>
<key>ElectronAsarIntegrity</key><dict><key>Resources/default_app.asar</key><dict><key>hash</key><string>abc</string></dict></dict>
</dict></plist>
`

function makeBundle(t, dir, { breakStart = false } = {}) {
  const stage = join(dir, 'stage')
  mkdirSync(stage, { recursive: true })
  const fakeNodeRoot = join(stage, 'node-v26.15.1-darwin-arm64')
  mkdirSync(join(fakeNodeRoot, 'bin'), { recursive: true })
  writeFileSync(join(fakeNodeRoot, 'bin/node'), `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  chmodSync(join(fakeNodeRoot, 'bin/node'), 0o700)
  const rootNm = join(root, 'node_modules')
  writeFileSync(join(fakeNodeRoot, 'bin/npm'), `#!/bin/bash
set -e
if [ -f package.json ] && grep -q '"blank-pi"' package.json; then
  mkdir -p node_modules/@earendil-works/pi-coding-agent/dist/bundle
  printf 'if (process.argv.includes("--version")) console.log("1.10.0-stub");\n' > node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
  exit 0
fi
ln -s ${JSON.stringify(rootNm)} node_modules
`)
  chmodSync(join(fakeNodeRoot, 'bin/npm'), 0o700)
  const nodeTar = join(stage, 'node.tar.gz')
  execFileSync('tar', ['czf', nodeTar, '-C', stage, 'node-v26.15.1-darwin-arm64'])
  const nodeSum = createHash('sha256').update(readFileSync(nodeTar)).digest('hex')

  const electronZip = join(stage, 'electron.zip')
  writeFileSync(electronZip, makeZip([
    { name: 'Electron.app/Contents/Info.plist', data: ELECTRON_PLIST },
    { name: 'Electron.app/Contents/MacOS/Electron', data: '#!/bin/sh\necho electron-stub\n', mode: 0o755 },
    { name: 'Electron.app/Contents/Resources/default_app.asar', data: 'default-asar' },
    { name: 'Electron.app/Contents/Resources/electron.icns', data: 'electron-icon' },
    { name: 'Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework', data: 'framework' },
  ]))
  const electronSum = createHash('sha256').update(readFileSync(electronZip)).digest('hex')

  const blankRoot = join(stage, 'blank-alpha')
  mkdirSync(blankRoot, { recursive: true })
  for (const name of ['package.json', 'package-lock.json', 'LICENSE', 'install.sh', 'core', 'server', 'plugins', 'mac']) {
    cpSync(join(root, name), join(blankRoot, name), {
      recursive: true,
      verbatimSymlinks: true,
      filter: p => !p.endsWith('/node_modules') && !p.endsWith('.test.mjs') && !p.endsWith('.check.mjs'),
    })
  }
  if (breakStart) writeFileSync(join(blankRoot, 'server/start.mjs'), 'console.error("broken start"); process.exit(1)\n')
  const blankTar = join(stage, 'blank.tar.gz')
  execFileSync('tar', ['czf', blankTar, '-C', stage, 'blank-alpha'])

  const patchedInstall = join(stage, 'install.sh')
  const raw = readFileSync(installScript, 'utf8')
    .replace(/^NODE_SUM=[a-f0-9]+/m, 'NODE_SUM=' + nodeSum)
    .replace(/^ELECTRON_SUM=[a-f0-9]+/m, 'ELECTRON_SUM=' + electronSum)
  writeFileSync(patchedInstall, raw)
  chmodSync(patchedInstall, 0o700)
  return { stage, nodeTar, nodeSum, electronZip, electronSum, blankTar, patchedInstall }
}

function makeMacEnv(t, bundle) {
  const dir = mkdtempSync(join(tmpdir(), 'blank-mac-'))
  const bin = join(dir, 'bin')
  const logs = join(dir, 'stub-logs')
  const base = join(dir, 'Library/Application Support/blank')
  const home = join(dir, '.blank')
  const app = join(dir, 'Applications/blank.app')
  const label = 'computer.blank.test.' + createHash('sha256').update(dir).digest('hex').slice(0, 8)
  mkdirSync(bin, { recursive: true })
  mkdirSync(logs, { recursive: true })

  const pidFile = join(logs, 'launchd.pid')
  const cleanup = () => {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (pid > 1) try { process.kill(pid, 'SIGTERM') } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
  t.after(cleanup)

  const stub = (name, body) => {
    const p = join(bin, name)
    writeFileSync(p, body)
    chmodSync(p, 0o700)
    return p
  }
  const nodeStub = (name, js) => stub(name, `#!${process.execPath}\n${js}\n`)

  stub('uname', '#!/bin/sh\nif [ "$1" = -s ]; then echo Darwin; else echo arm64; fi\n')
  stub('df', '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity"\necho "/dev/disk1 100000000 10000000 90000000 10%"\n')
  stub('touch', '#!/bin/sh\nexec /usr/bin/touch "$@"\n')
  stub('xattr', '#!/bin/sh\nexit 0\n')
  stub('open', `#!/bin/sh\necho "$*" >> ${JSON.stringify(join(logs, 'open.log'))}\n`)
  stub('lsregister', `#!/bin/sh\necho "$*" >> ${JSON.stringify(join(logs, 'lsregister.log'))}\n`)
  stub('security', `#!/bin/sh\necho "$*" >> ${JSON.stringify(join(logs, 'security.log'))}\nexit 0\n`)
  stub('osascript', `#!/bin/sh\ncat >> ${JSON.stringify(join(logs, 'osascript.log'))}\necho "" >> ${JSON.stringify(join(logs, 'osascript.log'))}\n`)

  nodeStub('shasum', `
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
const args = process.argv.slice(2)
const last = args.at(-1)
const fromStdin = !last || last === '-' || last === '256' && args.at(-2) === '-a'
const data = readFileSync(fromStdin ? 0 : last)
console.log(createHash('sha256').update(data).digest('hex') + '  ' + (fromStdin ? '-' : last))
`)

  nodeStub('ditto', `
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const buf = readFileSync(process.argv[3]), dest = process.argv[4]
for (let i = 0; i + 30 <= buf.length; ) {
  if (buf.readUInt32LE(i) !== 0x04034b50) break
  const size = buf.readUInt32LE(i + 18), nlen = buf.readUInt16LE(i + 26), xlen = buf.readUInt16LE(i + 28)
  const name = buf.subarray(i + 30, i + 30 + nlen).toString('utf8')
  const start = i + 30 + nlen + xlen, data = buf.subarray(start, start + size)
  const out = join(dest, name)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, data)
  if (name.includes('/Contents/MacOS/')) chmodSync(out, 0o755)
  i = start + size
}
`)

  nodeStub('plutil', `
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const mode = args[0]
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const unesc = s => s.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&')
const file = args.at(-1)
let xml = readFileSync(file, 'utf8')
const keyRe = k => new RegExp('<key>' + k.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&') + '</key>\\\\s*(<string>[\\\\s\\\\S]*?</string>|<true/>|<false/>|<dict>[\\\\s\\\\S]*?</dict>)')
if (mode === '-extract') {
  const m = keyRe(args[1]).exec(xml)
  if (!m) process.exit(1)
  const v = m[1]
  if (v === '<true/>') console.log('true')
  else if (v === '<false/>') console.log('false')
  else if (v.startsWith('<string>')) console.log(unesc(v.slice(8, -9)))
  else process.exit(1)
} else if (mode === '-replace') {
  const key = args[1], type = args[2], val = args[3]
  const node = type === '-bool' ? (/^(yes|true|1)$/i.test(val) ? '<true/>' : '<false/>') : '<string>' + esc(val) + '</string>'
  const pair = '<key>' + esc(key) + '</key>' + node
  if (keyRe(key).test(xml)) xml = xml.replace(keyRe(key), pair)
  else xml = xml.replace('</dict></plist>', pair + '\\n</dict></plist>').replace('</dict>\\n</plist>', pair + '\\n</dict>\\n</plist>')
  writeFileSync(file, xml)
} else if (mode === '-remove') {
  const key = args[1]
  if (!keyRe(key).test(xml)) process.exit(1)
  xml = xml.replace(keyRe(key), '')
  writeFileSync(file, xml)
}
`)

  nodeStub('sips', `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2), out = args[args.indexOf('--out') + 1], src = args[args.indexOf('--out') - 1], size = args[1]
appendFileSync(${JSON.stringify(join(logs, 'sips.log'))}, args.join(' ') + '\\n')
const input = readFileSync(src)
writeFileSync(out, Buffer.concat([Buffer.from('\\x89PNG\\r\\n\\x1a\\n' + size + ':'), input.subarray(0, 64)]))
`)

  nodeStub('osacompile', `
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const appDir = process.argv[process.argv.indexOf('-o') + 1]
const script = readFileSync(0, 'utf8')
mkdirSync(join(appDir, 'Contents/MacOS'), { recursive: true })
mkdirSync(join(appDir, 'Contents/Resources/Scripts'), { recursive: true })
writeFileSync(join(appDir, 'Contents/MacOS/applet'), '#!/bin/sh\\necho applet\\n')
chmodSync(join(appDir, 'Contents/MacOS/applet'), 0o755)
writeFileSync(join(appDir, 'Contents/Resources/Scripts/main.scpt'), script)
writeFileSync(join(appDir, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>applet</string></dict></plist>\\n')
`)

  nodeStub('codesign', `
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2), target = args.at(-1)
appendFileSync(${JSON.stringify(join(logs, 'codesign.log'))}, args.join(' ') + '\\n')
const digest = dir => {
  const h = createHash('sha256')
  const walk = rel => {
    for (const f of readdirSync(rel ? join(dir, rel) : dir).sort()) {
      const sub = rel ? rel + '/' + f : f
      if (sub === 'Contents/_CodeSignature') continue
      const p = join(dir, sub), st = statSync(p)
      if (st.isDirectory()) walk(sub)
      else h.update(sub + '\\0').update(readFileSync(p)).update('\\0')
    }
  }
  walk('')
  return h.digest('hex')
}
const sig = join(target, 'Contents/_CodeSignature/CodeResources')
if (args.includes('--verify')) {
  if (!existsSync(sig) || readFileSync(sig, 'utf8').trim() !== digest(target)) process.exit(1)
  process.exit(0)
}
if (args.includes('--sign')) {
  mkdirSync(join(target, 'Contents/_CodeSignature'), { recursive: true })
  writeFileSync(sig, digest(target) + '\\n')
  process.exit(0)
}
`)

  nodeStub('launchctl', `
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const args = process.argv.slice(2), cmd = args[0], pidFile = ${JSON.stringify(pidFile)}
const alive = () => {
  if (!existsSync(pidFile)) return 0
  const pid = Number(readFileSync(pidFile, 'utf8').trim())
  if (!pid) return 0
  try { process.kill(pid, 0); return pid } catch { return 0 }
}
const unesc = s => s.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&')
if (cmd === 'print') process.exit(alive() ? 0 : 113)
if (cmd === 'bootout') {
  const pid = alive()
  if (pid) { try { process.kill(pid, 'SIGTERM') } catch {} }
  rmSync(pidFile, { force: true })
  process.exit(0)
}
if (cmd === 'bootstrap') {
  const plist = readFileSync(args[2], 'utf8')
  const prog = [...plist.match(/<key>ProgramArguments<\\/key><array>([\\s\\S]*?)<\\/array>/)[1].matchAll(/<string>([^<]*)<\\/string>/g)].map(m => unesc(m[1]))
  const envXml = plist.match(/<key>EnvironmentVariables<\\/key><dict>([\\s\\S]*?)<\\/dict>/)[1]
  const env = { ...process.env }
  for (const m of envXml.matchAll(/<key>([^<]*)<\\/key><string>([^<]*)<\\/string>/g)) env[unesc(m[1])] = unesc(m[2])
  const log = unesc(plist.match(/<key>StandardOutPath<\\/key><string>([^<]*)<\\/string>/)[1])
  const fd = openSync(log, 'a', 0o600)
  const child = spawn(prog[0], prog.slice(1), { env, detached: true, stdio: ['ignore', fd, fd] })
  closeSync(fd)
  writeFileSync(pidFile, String(child.pid))
  child.unref()
  process.exit(0)
}
`)

  const curlState = { failElectron: false, badElectronSum: false, badNodeSum: false, failAll: false }
  const writeCurl = () => nodeStub('curl', `
import { appendFileSync, copyFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1)
appendFileSync(${JSON.stringify(join(logs, 'curl.log'))}, url + '\\n')
if (${JSON.stringify(curlState.failAll)}) process.exit(22)
if (url.includes('nodejs.org')) {
  if (${JSON.stringify(curlState.badNodeSum)}) writeFileSync(out, 'corrupted-node')
  else copyFileSync(${JSON.stringify(bundle.nodeTar)}, out)
  process.exit(0)
}
if (url.includes('electron')) {
  if (${JSON.stringify(curlState.failElectron)}) process.exit(22)
  if (${JSON.stringify(curlState.badElectronSum)}) writeFileSync(out, 'corrupted-electron')
  else copyFileSync(${JSON.stringify(bundle.electronZip)}, out)
  process.exit(0)
}
process.exit(22)
`)
  writeCurl()

  const env = {
    HOME: dir,
    BLANK_HOME: home,
    BLANK_LABEL: label,
    BLANK_MAC_BIN: bin,
    PATH: `${bin}:/usr/bin:/bin`,
  }
  const readLog = name => existsSync(join(logs, name)) ? readFileSync(join(logs, name), 'utf8') : ''
  const clearLog = name => rmSync(join(logs, name), { force: true })
  const runInstall = (script = bundle.patchedInstall, extra = {}) =>
    spawnSync('/bin/bash', [script], { encoding: 'utf8', cwd: dir, env: { ...env, ...extra }, timeout: 60000 })
  const runUninstall = (args = [], extra = {}) =>
    spawnSync('/bin/bash', [uninstallScript, ...args], { encoding: 'utf8', cwd: dir, input: '\n', env: { ...env, ...extra }, timeout: 30000 })
  const runCli = (args, extra = {}) =>
    spawnSync(join(base, 'program/blank/mac/blank'), args, { encoding: 'utf8', cwd: dir, env: { ...env, ...extra }, timeout: 30000 })

  return { dir, bin, logs, base, home, app, label, env, curlState, writeCurl, readLog, clearLog, runInstall, runUninstall, runCli }
}

test('fresh install downloads Electron, builds signed native blank.app, and opens it without Safari', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bundle = makeBundle(t, tmp)
  const box = makeMacEnv(t, bundle)

  const res = box.runInstall()
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /3 of 4  The blank app/)
  assert.match(res.stdout, /Opening blank now/)
  assert.doesNotMatch(res.stdout, /opens in your browser/)

  // Pinned Electron URL was fetched.
  const curls = box.readLog('curl.log').trim().split('\n')
  assert.ok(curls.includes(ELECTRON_URL), `expected Electron URL in ${curls}`)

  // Native blank.app layout, Info.plist, look, and signature.
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/blank')))
  assert.ok(!existsSync(join(box.app, 'Contents/MacOS/Electron')))
  assert.ok(!existsSync(join(box.app, 'Contents/Resources/default_app.asar')))
  assert.ok(!existsSync(join(box.app, 'Contents/Resources/electron.icns')))
  assert.equal(readFileSync(join(box.app, 'Contents/Resources/app/main.mjs'), 'utf8'), readFileSync(join(root, 'mac/app/main.mjs'), 'utf8'))
  assert.equal(readFileSync(join(box.app, 'Contents/Resources/electron-version'), 'utf8').trim(), 'v44.5.1')
  assert.ok(existsSync(join(box.app, 'Contents/Resources/blank.icns')))
  assert.match(readFileSync(join(box.app, 'Contents/Resources/en.lproj/InfoPlist.strings'), 'utf8'), /CFBundleDisplayName = "blank"/)
  const plist = readFileSync(join(box.app, 'Contents/Info.plist'), 'utf8')
  assert.match(plist, /<key>CFBundleIdentifier<\/key><string>computer\.blank\.app<\/string>/)
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>blank<\/string>/)
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key><string>So you can talk to blank\.<\/string>/)
  assert.doesNotMatch(plist, /ElectronAsarIntegrity/)
  assert.doesNotMatch(plist, /CFBundleIconName/)
  assert.ok(!existsSync(join(box.base, 'program/electron')), 'temporary Electron dir removed after bundling')

  // Opened native app via `open`, never Safari via `osascript`.
  assert.equal(box.readLog('open.log').trim(), box.app)
  assert.equal(box.readLog('osascript.log'), '')
  assert.match(box.readLog('codesign.log'), /--force --deep --sign -/)
  assert.match(box.readLog('codesign.log'), /--verify --deep --strict/)

  // Running server answers status and produces single-use links without logging secrets.
  const status = box.runCli(['status'])
  assert.equal(status.status, 0)
  assert.match(status.stdout, /^running on port \d+/)
  const link = box.runCli(['link'])
  assert.equal(link.status, 0)
  const href = link.stdout.trim()
  assert.match(href, /^http:\/\/127\.0\.0\.1:\d+\/pair#[a-f0-9]{48}$/)
  const secret = href.split('#')[1]
  assert.ok(!readFileSync(join(box.base, 'logs/install.log'), 'utf8').includes(secret))
  assert.ok(!readFileSync(join(box.base, 'logs/blank.log'), 'utf8').includes(secret))
})

test('rerun over today’s browser install upgrades to native app and keeps conversation, sign-ins, port, phone and look', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bundle = makeBundle(t, tmp)
  const box = makeMacEnv(t, bundle)

  // First simulate today's install (failed Electron -> osacompile browser app + versions/ dir created by boot.mjs).
  box.curlState.failElectron = true; box.writeCurl()
  const first = box.runInstall(bundle.patchedInstall, { BLANK_NO_OPEN: '1' })
  assert.equal(first.status, 0, first.stdout + first.stderr)
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/applet')))
  assert.ok(!existsSync(join(box.app, 'Contents/MacOS/blank')))
  assert.ok(existsSync(join(box.base, 'versions')))

  // Populate conversation, sign-ins, phone address, and custom look (name + drawn Mac icon).
  const oldPort = readFileSync(join(box.base, 'port'), 'utf8').trim()
  const logFile = join(box.home, 'threads/one/log.jsonl')
  const conversation = '{"type":"prompt","text":"Keep every word."}\n'
  writeFileSync(logFile, conversation)
  writeFileSync(join(box.base, 'sign-ins/auth.json'), '{"provider":"saved"}\n')
  const phoneData = JSON.stringify({ origin: 'https://mac.example.ts.net:17503', target: `http://127.0.0.1:${oldPort}` })
  writeFileSync(join(box.base, 'phone'), phoneData + '\n')
  mkdirSync(join(box.home, 'plugins/look'), { recursive: true })
  writeFileSync(join(box.home, 'plugins/look/look.json'), JSON.stringify({ contract: 1, name: 'Pebble' }))
  const { look } = readLook(box.home)
  writeFileSync(picture(box.home, look, 'mac'), Buffer.from('\x89PNG\r\n\x1a\nfake-pebble-icon'))

  // Re-run installer with Electron available: must upgrade (not exit "already installed").
  box.curlState.failElectron = false; box.writeCurl()
  box.clearLog('open.log'); box.clearLog('osascript.log'); box.clearLog('sips.log')
  const second = box.runInstall()
  assert.equal(second.status, 0, second.stdout + second.stderr)
  assert.match(second.stdout, /Updating blank/)
  assert.match(second.stdout, /blank is updated/)
  assert.match(second.stdout, /Opening blank now/)
  assert.doesNotMatch(second.stdout, /already installed/)

  // Upgraded to native app, opened without Safari, and preserved everything personal.
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/blank')))
  assert.ok(existsSync(join(box.app, 'Contents/Resources/app/main.mjs')))
  assert.equal(box.readLog('open.log').trim(), box.app)
  assert.equal(box.readLog('osascript.log'), '')
  assert.equal(readFileSync(logFile, 'utf8'), conversation)
  assert.equal(readFileSync(join(box.base, 'sign-ins/auth.json'), 'utf8'), '{"provider":"saved"}\n')
  assert.equal(readFileSync(join(box.base, 'port'), 'utf8').trim(), oldPort)
  assert.equal(readFileSync(join(box.base, 'phone'), 'utf8').trim(), phoneData)
  const launchPlist = readFileSync(join(box.dir, 'Library/LaunchAgents', box.label + '.plist'), 'utf8')
  assert.match(launchPlist, /<key>BLANK_ORIGIN<\/key><string>https:\/\/mac\.example\.ts\.net:17503<\/string>/)
  assert.match(readFileSync(join(box.app, 'Contents/Resources/en.lproj/InfoPlist.strings'), 'utf8'), /CFBundleDisplayName = "Pebble"/)
  const upgradedPlist = readFileSync(join(box.app, 'Contents/Info.plist'), 'utf8')
  assert.match(upgradedPlist, /<key>CFBundleDisplayName<\/key><string>blank<\/string>/)
  assert.match(upgradedPlist, /<key>CFBundleName<\/key><string>Pebble<\/string>/)
  assert.match(upgradedPlist, /<key>LSHasLocalizedDisplayName<\/key><true\/>/)
  assert.ok(box.readLog('sips.log').includes('-z 1024 1024'))
})

test('failed Electron download says so plainly and leaves a working browser blank', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bundle = makeBundle(t, tmp)
  const box = makeMacEnv(t, bundle)

  box.curlState.failElectron = true; box.writeCurl()
  const res = box.runInstall()
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /could not be downloaded from github\.com/i)
  assert.match(res.stdout, /Continuing with blank in your browser/)
  assert.match(res.stdout, /It opens in your browser now/)
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/applet')))
  assert.ok(!existsSync(join(box.app, 'Contents/MacOS/blank')))
  assert.match(box.readLog('osascript.log'), /open location "http:\/\/127\.0\.0\.1:\d+\/pair#[a-f0-9]{48}"/)
  assert.equal(box.readLog('open.log'), '')
  assert.match(box.runCli(['status']).stdout, /^running on port \d+/)
})

test('wrong checksum for Electron or Node aborts cleanly and installs nothing', t => {
  for (const which of ['electron', 'node']) {
    const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))
    const bundle = makeBundle(t, tmp)
    const box = makeMacEnv(t, bundle)
    if (which === 'electron') box.curlState.badElectronSum = true
    else box.curlState.badNodeSum = true
    box.writeCurl()

    const res = box.runInstall()
    assert.notEqual(res.status, 0)
    assert.match(res.stdout, /not the file it should be\. Nothing was installed/)
    assert.ok(!existsSync(join(box.base, 'program')))
    assert.ok(!existsSync(join(box.base, 'program.new')))
    assert.ok(!existsSync(box.app))
  }
})

test('failed start on upgrade rolls back to the previous working version', t => {
  const tmpGood = mkdtempSync(join(tmpdir(), 'bundle-good-'))
  const tmpBad = mkdtempSync(join(tmpdir(), 'bundle-bad-'))
  t.after(() => { rmSync(tmpGood, { recursive: true, force: true }); rmSync(tmpBad, { recursive: true, force: true }) })
  const good = makeBundle(t, tmpGood)
  const bad = makeBundle(t, tmpBad, { breakStart: true })
  const box = makeMacEnv(t, good)

  // Install today's browser version first.
  box.curlState.failElectron = true; box.writeCurl()
  assert.equal(box.runInstall(good.patchedInstall, { BLANK_NO_OPEN: '1' }).status, 0)
  const oldPort = readFileSync(join(box.base, 'port'), 'utf8').trim()
  writeFileSync(join(box.home, 'threads/one/log.jsonl'), '{"type":"prompt","text":"Still here."}\n')

  // Point curl to the bad bundle's node/electron (same tarballs) and run the broken installer.
  box.curlState.failElectron = false; box.writeCurl()
  const badInstall = readFileSync(bad.patchedInstall, 'utf8')
    .replace(/^NODE_SUM=[a-f0-9]+/m, 'NODE_SUM=' + good.nodeSum)
    .replace(/^ELECTRON_SUM=[a-f0-9]+/m, 'ELECTRON_SUM=' + good.electronSum)
  writeFileSync(bad.patchedInstall, badInstall)

  const res = box.runInstall(bad.patchedInstall, { BLANK_NO_OPEN: '1' })
  assert.notEqual(res.status, 0)
  assert.match(res.stdout, /The new version did not start, so the one before is back/)
  assert.ok(!existsSync(join(box.base, 'program.old')))
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/applet')), 'previous blank.app untouched')
  assert.ok(!existsSync(join(box.app, 'Contents/MacOS/blank')))
  assert.equal(readFileSync(join(box.base, 'port'), 'utf8').trim(), oldPort)
  assert.match(box.runCli(['status']).stdout, new RegExp(`^running on port ${oldPort}\\b`))
  assert.equal(readFileSync(join(box.home, 'threads/one/log.jsonl'), 'utf8'), '{"type":"prompt","text":"Still here."}\n')
})

test('look change never downloads Electron and avoids re-signing when name and icon are unchanged', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bundle = makeBundle(t, tmp)
  const box = makeMacEnv(t, bundle)

  assert.equal(box.runInstall(bundle.patchedInstall, { BLANK_NO_OPEN: '1' }).status, 0)

  // Block all network downloads from here on.
  box.curlState.failAll = true; box.writeCurl()
  box.clearLog('curl.log'); box.clearLog('codesign.log'); box.clearLog('sips.log')
  const signCount = () => box.readLog('codesign.log').split('\n').filter(l => l.includes('--sign')).length

  // Same look -> no re-sign, no download.
  assert.equal(box.runCli(['look']).status, 0)
  assert.equal(signCount(), 0)
  assert.equal(box.readLog('curl.log'), '')

  // Wallpaper-only change (name and icon unchanged) -> still no re-sign, no download.
  mkdirSync(join(box.home, 'plugins/look'), { recursive: true })
  writeFileSync(join(box.home, 'plugins/look/look.json'), JSON.stringify({ contract: 1, wallpaper: 'hills' }))
  assert.equal(box.runCli(['look']).status, 0)
  assert.equal(signCount(), 0)
  assert.equal(box.readLog('curl.log'), '')

  // Name + custom icon change -> updates app, re-signs once, still no download.
  writeFileSync(join(box.home, 'plugins/look/look.json'), JSON.stringify({ contract: 1, name: 'Loom', wallpaper: 'hills' }))
  const { look } = readLook(box.home)
  writeFileSync(picture(box.home, look, 'mac'), Buffer.from('\x89PNG\r\n\x1a\nloom-icon-bytes'))
  assert.equal(box.runCli(['look']).status, 0)
  assert.equal(signCount(), 1)
  assert.equal(box.readLog('curl.log'), '')
  assert.match(readFileSync(join(box.app, 'Contents/Resources/en.lproj/InfoPlist.strings'), 'utf8'), /CFBundleDisplayName = "Loom"/)
  const loomPlist = readFileSync(join(box.app, 'Contents/Info.plist'), 'utf8')
  assert.match(loomPlist, /<key>CFBundleDisplayName<\/key><string>blank<\/string>/)
  assert.match(loomPlist, /<key>CFBundleName<\/key><string>Loom<\/string>/)
  assert.match(loomPlist, /<key>LSHasLocalizedDisplayName<\/key><true\/>/)
  assert.ok(box.readLog('sips.log').includes('-z 1024 1024'))
  assert.ok(existsSync(join(box.app, 'Contents/MacOS/blank')))

  // Second `blank look` with the same name & icon -> no extra re-sign.
  assert.equal(box.runCli(['look']).status, 0)
  assert.equal(signCount(), 1)

  // `blank app` does nothing when mac/app is unchanged, and updates + re-signs when mac/app changes.
  assert.equal(box.runCli(['app']).status, 0)
  assert.equal(signCount(), 1)
  const mainPath = join(box.base, 'program/blank/mac/app/main.mjs')
  writeFileSync(mainPath, readFileSync(mainPath, 'utf8') + '\n// updated\n')
  assert.equal(box.runCli(['app']).status, 0)
  assert.equal(signCount(), 2)
  assert.match(readFileSync(join(box.app, 'Contents/Resources/app/main.mjs'), 'utf8'), /\/\/ updated/)

  // Re-running install.sh over an already-intact v44.5.1 native app skips downloading Electron again.
  box.curlState.failAll = false; box.curlState.failElectron = true; box.writeCurl()
  box.clearLog('curl.log')
  const rerun = box.runInstall(bundle.patchedInstall, { BLANK_NO_OPEN: '1' })
  assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr)
  assert.match(rerun.stdout, /Keeping the blank app already installed/)
  assert.ok(!box.readLog('curl.log').includes('electron'))
})

test('uninstall removes native blank.app and window data while keeping conversation, and spares other apps', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'bundle-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bundle = makeBundle(t, tmp)
  const box = makeMacEnv(t, bundle)

  assert.equal(box.runInstall(bundle.patchedInstall, { BLANK_NO_OPEN: '1' }).status, 0)
  mkdirSync(join(box.base, 'window'), { recursive: true })
  writeFileSync(join(box.base, 'window/window.json'), '{"bounds":{"width":1200,"height":800}}')
  writeFileSync(join(box.home, 'threads/one/log.jsonl'), '{"type":"prompt","text":"Keep me."}\n')

  const un = box.runUninstall()
  assert.equal(un.status, 0, un.stdout + un.stderr)
  assert.ok(!existsSync(box.app))
  assert.ok(!existsSync(join(box.base, 'window')))
  assert.ok(!existsSync(join(box.base, 'program')))
  assert.ok(!existsSync(join(box.dir, 'Library/LaunchAgents', box.label + '.plist')))
  assert.equal(readFileSync(join(box.home, 'threads/one/log.jsonl'), 'utf8'), '{"type":"prompt","text":"Keep me."}\n')
  const expectedClaudeHash = createHash('sha256').update(join(box.base, 'sign-ins/claude')).digest('hex').slice(0, 8)
  const secLog = box.readLog('security.log')
  assert.ok(secLog.includes(`delete-generic-password -s Claude Code-credentials-${expectedClaudeHash}`), `expected keychain cleanup for Claude Code-credentials-${expectedClaudeHash}, got: ${secLog}`)
  assert.ok(secLog.includes('delete-generic-password -s Claude Code-write-check'), 'expected keychain cleanup for Claude Code-write-check')

  // Another blank.app (not ours) is refused by install.sh and spared by uninstall.sh.
  mkdirSync(join(box.app, 'Contents'), { recursive: true })
  writeFileSync(join(box.app, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.other.blank</string></dict></plist>\n')
  const blocked = box.runInstall(bundle.patchedInstall, { BLANK_NO_OPEN: '1' })
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stdout, /another blank app/)
  assert.equal(box.runUninstall(['--conversation-too']).status, 0)
  assert.ok(existsSync(box.app), 'unrelated blank.app was not deleted')
  assert.ok(!existsSync(box.home), '--conversation-too removed ~/.blank')
})

test('mac/app shell files are valid, self-contained, and contain no personal setup or remote pairing', () => {
  for (const file of ['mac/app/main.mjs', 'mac/app/preload.cjs', 'mac/blank.mjs', 'mac/boot.mjs']) {
    const check = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr)
  }
  const pkg = JSON.parse(readFileSync(join(root, 'mac/app/package.json'), 'utf8'))
  assert.equal(pkg.main, 'main.mjs')
  assert.equal(pkg.type, 'module')
  const main = readFileSync(join(root, 'mac/app/main.mjs'), 'utf8')
  assert.match(main, /titleBarStyle:\s*'hidden'/)
  assert.match(main, /enter-full-screen/)
  assert.match(main, /askForMediaAccess/)
  assert.match(main, /close-popup/)
  assert.match(main, /shell\.openExternal/)
  assert.match(main, /execFile\(CLI,\s*\['link'\]/)
  assert.doesNotMatch(main, /--pair|askPairing|hyprctl|amdWithRadv|ts\.net/i)
  const quiet = readFileSync(join(root, 'mac/app/quiet.html'), 'utf8')
  assert.match(quiet, /id="starting"/)
  assert.match(quiet, /id="unreachable"/)
  assert.match(quiet, /id="failed"/)
})
