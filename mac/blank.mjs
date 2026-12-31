// blank as an app on a Mac: it runs under launchd as the person who installed it, on a port of its own, and opens
// in its own Electron window with a link that works once. Everything it keeps is in the home folder:
//   ~/Library/Application Support/blank    program/, claude/, sign-ins/, logs/, window/, port, phone
//   ~/Library/LaunchAgents/<LABEL>.plist   starts it at login
//   ~/Applications/blank.app               the native app (or browser launcher if Electron could not be fetched)
//   ~/.blank                               the conversation
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { invite } from '../server/start.mjs'
import { picture, readLook } from '../server/look.mjs'
import { forApp, name, page, point, show, unpoint } from './phone.mjs'

process.umask(0o077)
const LABEL = process.env.BLANK_LABEL || 'computer.blank.local'
const own = homedir(), base = join(own,'Library/Application Support/blank'), program = join(base,'program'), mac = join(program,'blank/mac')
const home = process.env.BLANK_HOME || join(own,'.blank'), agents = join(own,'Library/LaunchAgents'), plist = join(agents,LABEL + '.plist'), app = join(own,'Applications/blank.app')
const uid = userInfo().uid, domain = `gui/${uid}`, service = `${domain}/${LABEL}`
const node = join(program,'node/bin/node'), boot = join(base,'boot.mjs')
const sys = (dir, name) => process.env.BLANK_MAC_BIN ? join(process.env.BLANK_MAC_BIN, name) : join(dir, name)
const lsregister = () => process.env.BLANK_MAC_BIN
  ? join(process.env.BLANK_MAC_BIN, 'lsregister')
  : '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

export const env = {
  HOME:own, BLANK_HOME:home, BLANK_APP:mac, BLANK_PI_AGENT_DIR:join(base,'sign-ins'), PI_CODING_AGENT_DIR:join(base,'sign-ins'),
  PI_CLAUDE_CODE_COMMAND:join(base,'claude/claude'), PI_CLAUDE_CODE_CONFIG_DIR:join(base,'sign-ins/claude'),
  DISABLE_AUTOUPDATER:'1', LANG:'en_US.UTF-8',
  ...(process.env.BLANK_MAC_BIN && { BLANK_MAC_BIN: process.env.BLANK_MAC_BIN }),
  // The shims stand before /usr/bin, where git and python3 only ask to install Apple's developer tools until somebody has.
  PATH:[join(mac,'bin'),join(program,'node/bin'),join(own,'.local/bin'),'/opt/homebrew/bin','/usr/local/bin',join(mac,'shims'),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),
}
const launchctl = (...args) => spawnSync(sys('/bin','launchctl'),args,{encoding:'utf8'})
const running = () => launchctl('print',service).status === 0

// Two people signed in on one Mac share the ports of 127.0.0.1. Each begins to look at another place.
const free = port => new Promise(done => { const s = createServer(); s.once('error',() => done(false)); s.listen({host:'127.0.0.1',port},() => s.close(() => done(true))) })
const first = 17000 + uid % 1000
async function choose(not) {
  for (let port = first, n = 0; n < 500; n++, port++) if (port !== not && await free(port)) return port
  throw Error('No free port.')
}
const file = join(base,'port')
const port = () => existsSync(file) ? Number(readFileSync(file,'utf8')) : null
const put = (file,value) => { writeFileSync(file + '.new',value + '\n'); renameSync(file + '.new',file) }
const keep = value => put(file,value)
// The address for phones, {origin,target}: here from the first "Connect a phone" until it is taken away.
const phoneFile = join(base,'phone')
const phone = () => existsSync(phoneFile) ? JSON.parse(readFileSync(phoneFile,'utf8')) : null
const target = () => 'http://127.0.0.1:' + port()

// 'mine', 'other' or 'none': whoever answers has to prove that it reads this home's secret, before any link goes there.
async function proves(url) {
  const asked = randomBytes(16).toString('hex')
  const said = await (await fetch(`${url}/health?proof=${asked}`,{signal:AbortSignal.timeout(url.startsWith('https') ? 20_000 : 2000),redirect:'error'})).json()
  const secret = readFileSync(join(home,'secret'),'utf8').trim()
  return said.proof === createHmac('sha256',secret).update('health/' + asked).digest('hex').slice(0,32)
}
async function who(at) {
  try { return await proves('http://127.0.0.1:' + at) ? 'mine' : 'other' }
  catch { return await free(at) ? 'none' : 'other' }
}
const xml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function write() {
  mkdirSync(agents,{recursive:true}); mkdirSync(join(base,'logs'),{recursive:true}); mkdirSync(env.BLANK_PI_AGENT_DIR,{recursive:true})
  const log = join(base,'logs/blank.log')
  writeFileSync(plist,`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(boot)}</string></array>
<key>EnvironmentVariables</key><dict>${Object.entries({...env,BLANK_PORT:port(),...(phone() && {BLANK_ORIGIN:phone().origin})}).map(([k,v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
<key>WorkingDirectory</key><string>${xml(own)}</string>
<key>AssociatedBundleIdentifiers</key><string>computer.blank.app</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer>
<key>ProcessType</key><string>Interactive</string><key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`,{mode:0o600})
}
async function stop() {
  if (running()) launchctl('bootout',service)
  for (let i = 0; i < 100 && running(); i++) await wait(100)
  if (running()) throw Error('blank does not stop.')
}
async function run() {
  if (running() && await who(port()) === 'mine') return
  await stop()
  // The port may be somebody else's by now. Then this one moves.
  if (!port() || !await free(port())) keep(await choose(port()))
  write()
  for (let tries = 0; ; tries++) {
    const said = launchctl('bootstrap',domain,plist)
    if (!said.status) break
    if (tries > 4) throw Error(`launchd does not take it: ${said.stderr.trim()}`)
    await wait(500)
  }
  for (let i = 0; i < 150; i++) { if (await who(port()) === 'mine') return; await wait(200) }
  throw Error(`blank does not answer. Its log: ${join(base,'logs/blank.log')}`)
}
async function start() {
  await run()
  // When its port has moved, the phone's address has to lead to the new one.
  const kept = phone()
  if (kept && kept.target !== target()) try { put(phoneFile,JSON.stringify(await point(kept,new URL(kept.origin).hostname,target(),first))); await fresh() }
  catch (error) { console.error('The phone cannot reach blank now. ' + error.message) }
}
// The program reads its https name when it starts, so it starts again when that has changed.
async function fresh() {
  const named = readFileSync(plist,'utf8').match(/<key>BLANK_ORIGIN<\/key><string>([^<]*)/)?.[1]
  if (named !== phone()?.origin) { await stop(); await run() }
}
async function noPhone() {
  if (!phone()) return
  await unpoint(phone()); rmSync(phoneFile,{force:true})
}
const link = async () => { await start(); return `http://127.0.0.1:${port()}${invite(home)}` }

// What it is called and drawn as is the person's own. The file stays blank.app, and macOS shows its name for it.
const quoted = s => '"' + s.replaceAll('\\','\\\\').replaceAll('"','\\"') + '"'
function bundleId(dir) {
  const res = spawnSync(sys('/usr/bin','plutil'),['-extract','CFBundleIdentifier','raw',join(dir,'Contents/Info.plist')],{encoding:'utf8'})
  return res.status === 0 ? res.stdout.trim() : ''
}
const isNativeApp = dir => existsSync(join(dir,'Contents/MacOS/blank')) && existsSync(join(dir,'Contents/Resources/app/main.mjs')) && bundleId(dir) === 'computer.blank.app'
function register() {
  spawnSync(sys('/usr/bin','touch'),[app],{stdio:'pipe'})
  const lsr = lsregister()
  if (existsSync(lsr)) spawnSync(lsr,['-f',app],{stdio:'pipe'})
}
function icns(png, aside) {
  const chunk = (type,data) => { const head = Buffer.alloc(8); head.write(type,'latin1'); head.writeUInt32BE(data.length + 8,4); return Buffer.concat([head,data]) }
  const at = size => { const to = join(aside,size + '.png'); execFileSync(sys('/usr/bin','sips'),['-z',String(size),String(size),png,'--out',to],{stdio:'pipe'}); return readFileSync(to) }
  return chunk('icns',Buffer.concat([['ic07',128],['ic08',256],['ic09',512],['ic10',1024]].map(([type,size]) => chunk(type,at(size)))))
}
function lookStamp(called, drawn) {
  const custom = Boolean(drawn) && existsSync(drawn)
  const sum = createHash('sha256').update(readFileSync(custom ? drawn : join(mac,'blank.icns'))).digest('hex')
  return createHash('sha256').update(JSON.stringify([called,custom ? 'png' : 'icns',sum])).digest('hex')
}
function appHash(dir) {
  const hash = createHash('sha256')
  const walk = rel => {
    for (const entry of readdirSync(rel ? join(dir,rel) : dir).sort()) {
      const sub = rel ? rel + '/' + entry : entry, full = join(dir,sub)
      if (statSync(full).isDirectory()) walk(sub)
      else hash.update(sub + '\0').update(readFileSync(full)).update('\0')
    }
  }
  walk('')
  return hash.digest('hex')
}
function writeLook(targetApp, called, drawn, stamp) {
  const res = join(targetApp,'Contents/Resources')
  mkdirSync(join(res,'en.lproj'),{recursive:true})
  writeFileSync(join(res,'en.lproj/InfoPlist.strings'),`CFBundleDisplayName = ${quoted(called)};\nCFBundleName = ${quoted(called)};\n`)
  const info = join(targetApp,'Contents/Info.plist')
  if (existsSync(info)) {
    // Keep CFBundleDisplayName matching blank.app with LSHasLocalizedDisplayName = YES so Finder/Dock honor en.lproj/InfoPlist.strings.
    const plutil = sys('/usr/bin','plutil')
    execFileSync(plutil,['-replace','CFBundleName','-string',called,info],{stdio:'pipe'})
    execFileSync(plutil,['-replace','LSHasLocalizedDisplayName','-bool','YES',info],{stdio:'pipe'})
  }
  rmSync(join(res,'Assets.car'),{force:true})
  let icon = readFileSync(join(mac,'blank.icns')), applied = stamp
  if (drawn && existsSync(drawn)) {
    const aside = mkdtempSync(join(tmpdir(),'blank-icon-'))
    try { icon = icns(drawn,aside) }
    catch (error) { console.error('The icon stays as it came. ' + error.message); applied = lookStamp(called,'') }
    finally { rmSync(aside,{recursive:true,force:true}) }
  }
  writeFileSync(join(res,'blank.icns'),icon)
  writeFileSync(join(res,'look-stamp'),applied + '\n')
}
function buildNative(electronDir, called, drawn, stamp) {
  const apps = join(own,'Applications'), stage = join(apps,'.blank.app.new')
  mkdirSync(apps,{recursive:true})
  rmSync(stage,{recursive:true,force:true})
  try {
    const src = join(electronDir,'Electron.app')
    try { renameSync(src,stage) }
    catch (e) { if (e.code !== 'EXDEV') throw e; cpSync(src,stage,{recursive:true,verbatimSymlinks:true}); rmSync(src,{recursive:true,force:true}) }
    const contents = join(stage,'Contents'), res = join(contents,'Resources')
    if (existsSync(join(contents,'MacOS/Electron'))) renameSync(join(contents,'MacOS/Electron'),join(contents,'MacOS/blank'))
    rmSync(join(res,'default_app.asar'),{force:true})
    rmSync(join(res,'electron.icns'),{force:true})
    rmSync(join(res,'app'),{recursive:true,force:true})
    cpSync(join(mac,'app'),join(res,'app'),{recursive:true})
    const ver = existsSync(join(electronDir,'version')) ? readFileSync(join(electronDir,'version'),'utf8').trim() : ''
    if (ver) writeFileSync(join(res,'electron-version'),ver + '\n')
    const info = join(contents,'Info.plist'), plutil = sys('/usr/bin','plutil')
    const set = (k,v) => execFileSync(plutil,['-replace',k,'-string',v,info],{stdio:'pipe'})
    const pkgVersion = JSON.parse(readFileSync(join(mac,'../package.json'),'utf8')).version || '0.1.0'
    set('CFBundleIdentifier','computer.blank.app'); set('CFBundleName','blank'); set('CFBundleDisplayName','blank')
    set('CFBundleExecutable','blank'); set('CFBundleIconFile','blank.icns')
    set('CFBundleShortVersionString',pkgVersion); set('CFBundleVersion',pkgVersion)
    set('NSMicrophoneUsageDescription','So you can talk to blank.')
    set('NSCameraUsageDescription','For websites you open in blank that you allow to use the camera.')
    execFileSync(plutil,['-replace','LSHasLocalizedDisplayName','-bool','YES',info],{stdio:'pipe'})
    spawnSync(plutil,['-remove','ElectronAsarIntegrity',info],{stdio:'pipe'})
    spawnSync(plutil,['-remove','CFBundleIconName',info],{stdio:'pipe'})
    writeLook(stage,called,drawn,stamp)
    spawnSync(sys('/usr/bin','xattr'),['-cr',stage],{stdio:'pipe'})
    const codesign = sys('/usr/bin','codesign')
    execFileSync(codesign,['--force','--deep','--sign','-',stage],{stdio:'pipe'})
    execFileSync(codesign,['--verify','--deep','--strict',stage],{stdio:'pipe'})
    if (existsSync(app) && bundleId(app) !== 'computer.blank.app') throw Error(`There is another blank app in ${apps}, which this did not make.`)
    rmSync(app,{recursive:true,force:true})
    renameSync(stage,app)
    rmSync(electronDir,{recursive:true,force:true})
    register()
  } catch (error) {
    rmSync(stage,{recursive:true,force:true})
    throw error
  }
}
function updateNative(called, drawn, stamp, {syncApp = false} = {}) {
  const res = join(app,'Contents/Resources'), appDir = join(res,'app')
  const currentStamp = existsSync(join(res,'look-stamp')) ? readFileSync(join(res,'look-stamp'),'utf8').trim() : ''
  const lookChanged = currentStamp !== stamp
  const appChanged = syncApp && (!existsSync(appDir) || appHash(appDir) !== appHash(join(mac,'app')))
  const codesign = sys('/usr/bin','codesign')
  const signed = spawnSync(codesign,['--verify','--deep','--strict',app],{stdio:'pipe'}).status === 0
  // Avoid re-signing when nothing in the app changed so macOS keeps its microphone permission.
  if (!lookChanged && !appChanged && signed) return
  if (appChanged) { rmSync(appDir,{recursive:true,force:true}); cpSync(join(mac,'app'),appDir,{recursive:true}) }
  if (lookChanged) writeLook(app,called,drawn,stamp)
  spawnSync(sys('/usr/bin','xattr'),['-cr',app],{stdio:'pipe'})
  execFileSync(codesign,['--force','--sign','-',app],{stdio:'pipe'})
  if (spawnSync(codesign,['--verify','--deep','--strict',app],{stdio:'pipe'}).status !== 0) {
    execFileSync(codesign,['--force','--deep','--sign','-',app],{stdio:'pipe'})
    execFileSync(codesign,['--verify','--deep','--strict',app],{stdio:'pipe'})
  }
  register()
}
function buildFallback(called, drawn, stamp) {
  const res = join(app,'Contents/Resources'), codesign = sys('/usr/bin','codesign')
  const currentStamp = existsSync(join(res,'look-stamp')) ? readFileSync(join(res,'look-stamp'),'utf8').trim() : ''
  if (existsSync(app) && bundleId(app) === 'computer.blank.app' && !isNativeApp(app) && currentStamp === stamp &&
    spawnSync(codesign,['--verify',app],{stdio:'pipe'}).status === 0) return
  const apps = join(own,'Applications')
  mkdirSync(apps,{recursive:true})
  if (existsSync(app) && bundleId(app) !== 'computer.blank.app') throw Error(`There is another blank app in ${apps}, which this did not make.`)
  rmSync(app,{recursive:true,force:true})
  execFileSync(sys('/usr/bin','osacompile'),['-o',app],{input:`try
	set theLink to do shell script quoted form of ${quoted(join(mac,'blank'))} & " link"
	open location theLink
on error why
	display dialog ${quoted(called + ' did not open.')} & return & return & why buttons {"OK"} default button 1 with title ${quoted(called)}
end try
`})
  const info = join(app,'Contents/Info.plist'), plutil = sys('/usr/bin','plutil')
  const set = (k,v) => execFileSync(plutil,['-replace',k,'-string',v,info],{stdio:'pipe'})
  set('CFBundleIdentifier','computer.blank.app'); set('CFBundleName','blank'); set('CFBundleIconFile','blank')
  set('CFBundleDisplayName','blank')
  execFileSync(plutil,['-replace','LSHasLocalizedDisplayName','-bool','YES',info],{stdio:'pipe'})
  spawnSync(plutil,['-remove','CFBundleIconName',info],{stdio:'pipe'})
  writeLook(app,called,drawn,stamp)
  execFileSync(codesign,['--force','--sign','-',app],{stdio:'pipe'})
  register()
}
function clickable({syncApp = false} = {}) {
  const {look} = readLook(home), called = look.name, drawn = look.icon || called !== 'blank' ? picture(home,look,'mac') : '', stamp = lookStamp(called,drawn)
  const electronDir = join(program,'electron')
  if (existsSync(join(electronDir,'Electron.app'))) return buildNative(electronDir,called,drawn,stamp)
  if (isNativeApp(app)) return updateNative(called,drawn,stamp,{syncApp})
  return buildFallback(called,drawn,stamp)
}

const commands = {
  async setup() { put(boot,readFileSync(join(mac,'boot.mjs'),'utf8')); await start(); clickable({syncApp:true}); console.log('ready on port ' + port()) },
  async look() { clickable() },
  async app() { if (isNativeApp(app)) clickable({syncApp:true}) },
  async start() { await start(); console.log('blank is running.') },
  async stop() { await stop(); console.log('blank is stopped. It starts again when you open it or log in.') },
  async status() { console.log(!running() ? 'stopped' : await who(port()) === 'mine' ? `running on port ${port()}` : 'started, but it does not answer') },
  async link() { console.log(await link()) },
  // Open the native app (which fetches its own link); in browser fallback, hand the link over on stdin so it never stands on a command line.
  async open() {
    if (isNativeApp(app)) execFileSync(sys('/usr/bin','open'),[app])
    else execFileSync(sys('/usr/bin','osascript'),['-'],{input:`open location "${await link()}"`})
  },
  // One private https address, and a code for the phone's camera. `phone off` takes the address away again.
  async phone() {
    if (process.argv[3] === 'off') { await noPhone(); await fresh(); return console.log('The address for phones is gone. No phone reaches this blank any more.') }
    console.log('Making a private address for your phone. The first time takes up to a minute.')
    const host = await name()
    await start()
    put(phoneFile,JSON.stringify(await point(phone(),host,target(),first)))
    await fresh()
    const {origin} = phone()
    for (let i = 0; ; i++) {
      if (await proves(origin).catch(() => false)) break
      if (i > 5) throw Error(`Tailscale took the address ${origin}, but nothing comes back through it yet. Open Tailscale in the Applications folder of this Mac and see that it is connected. Then start "Connect a phone" again.`)
      await wait(2000)
    }
    const links = [origin + invite(home),origin + invite(home)]
    const files = links.map(link => join(home,'pairing',createHash('sha256').update(link.split('#')[1]).digest('hex')))
    const used = () => files.some(file => !existsSync(file))
    // A link is not left lying about: whatever ends this ends the links.
    const close = () => { for (const file of files) rmSync(file,{force:true}) }
    for (const signal of ['SIGHUP','SIGINT','SIGTERM']) process.on(signal,() => { close(); process.exit(0) })
    const shown = await show(page(forApp(links[0]),links[1],readLook(home).look.name),used)
    try {
      if (process.env.BLANK_NO_OPEN) console.log(shown.url)
      else execFileSync(sys('/usr/bin','osascript'),['-'],{input:`open location "${shown.url}"`})
      console.log('\nThe code is in your browser. Point the iPhone’s camera at it. Leave this window open until the phone is connected.\nTo take the address for phones away instead, type off and press Return.')
      let off = false
      const keys = createInterface({input:process.stdin}).on('line',line => { off ||= line.trim().toLowerCase() === 'off' })
      const until = Date.now() + 3500_000
      while (!off && !used() && Date.now() < until) await wait(500)
      keys.close(); process.stdin.destroy()
      if (off) { close(); await noPhone(); await fresh(); console.log('\nThe address for phones is gone. No phone reaches this blank any more.') }
      else if (used()) { close(); await wait(4000); console.log('\nThe phone is connected. You can close this window.') }
      else console.log('\nThe code has run out. Start "Connect a phone" again for a new one.')
    } finally { close(); shown.close() }
  },
  async remove() {
    await stop()
    const kept = phone()
    try { await noPhone() }
    catch (error) { console.log(`The address for phones could not be taken out of Tailscale. ${error.message}\nIt leads nowhere now. To take it out by hand: /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https=${new URL(kept.origin).port} off`) }
    const claude = env.PI_CLAUDE_CODE_COMMAND
    if (existsSync(claude)) spawnSync(claude,['auth','logout'],{env:{...env,CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR},stdio:'ignore',timeout:20000})
    rmSync(plist,{force:true})
  },
  // Every sign-in window begins with this.
  env() { for (const [k,v] of Object.entries(env)) console.log(`export ${k}='${v.replaceAll("'","'\\''")}'`) },
}
const command = commands[process.argv[2] ?? 'open']
if (!command) { console.error('blank open | link | start | stop | status | phone | phone off'); process.exit(2) }
try { await command() } catch (error) { console.error(error.message); process.exit(1) }
