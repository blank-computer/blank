// blank as a user app on Linux: it runs under systemd --user where available (or directly in the background without systemd),
// on a port of its own, and is opened with a link that works once. Everything it keeps is in the person's home folder:
//   ~/.local/share/blank                           program/, claude/, sign-ins/, logs/, port, pid, boot.mjs
//   ~/.config/systemd/user/<BLANK_UNIT>.service    starts it at sign-in and after a crash (when systemd --user is running)
//   ~/.local/bin/blank                             the command
//   ~/.local/share/applications/blank.desktop      the desktop launcher
//   ~/.blank                                       the conversation
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { invite } from '../server/start.mjs'
import { picture, readLook } from '../server/look.mjs'

process.umask(0o077)
const MARKER = 'computer.blank.app'
const UNIT = process.env.BLANK_UNIT || 'blank'
const own = homedir()
const dataHome = process.env.XDG_DATA_HOME || join(own, '.local/share')
const configHome = process.env.XDG_CONFIG_HOME || join(own, '.config')
const base = join(dataHome, 'blank'), program = join(base, 'program'), linux = join(program, 'blank/linux')
const macBin = join(program, 'blank/mac/bin')
const home = process.env.BLANK_HOME || join(own, '.blank')
const unitDir = join(configHome, 'systemd/user'), unitFile = join(unitDir, UNIT + '.service')
const binDir = join(own, '.local/bin'), cliLink = join(binDir, 'blank')
const desktopDir = join(dataHome, 'applications'), desktopFile = join(desktopDir, 'blank.desktop')
const uid = userInfo().uid
const node = join(program, 'node/bin/node'), boot = join(base, 'boot.mjs')
const portFile = join(base, 'port'), pidFile = join(base, 'pid')

const pathParts = [macBin, join(program, 'node/bin'), binDir, ...(process.env.PATH ? process.env.PATH.split(':') : ['/usr/local/bin', '/usr/bin', '/bin'])]
export const env = {
  HOME: own,
  BLANK_HOME: home,
  BLANK_APP: linux,
  BLANK_PI_AGENT_DIR: join(base, 'sign-ins'),
  PI_CODING_AGENT_DIR: join(base, 'sign-ins'),
  PI_CLAUDE_CODE_COMMAND: join(base, 'claude/claude'),
  PI_CLAUDE_CODE_CONFIG_DIR: join(base, 'sign-ins/claude'),
  DISABLE_AUTOUPDATER: '1',
  PATH: [...new Set(pathParts.filter(Boolean))].join(':'),
}

const put = (file, value, mode = 0o600) => { writeFileSync(file + '.new', value + '\n', { mode }); renameSync(file + '.new', file) }
const existsOrLink = file => Boolean(lstatSync(file, { throwIfNoEntry: false }))
const isMineFile = file => existsSync(file) && readFileSync(file, 'utf8').includes(MARKER)
const guardFile = (file, label) => {
  if (existsOrLink(file) && !isMineFile(file)) throw Error(`There is another ${label} at ${file}, which this did not make. Nothing was changed.`)
}

const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 15000 })
let cachedSystemd = null
function hasSystemd() {
  if (cachedSystemd !== null) return cachedSystemd
  if (process.env.BLANK_NO_SYSTEMD) return cachedSystemd = false
  const res = systemctl('show-environment')
  return cachedSystemd = !res.error && res.status === 0
}
function systemdVersion() {
  const res = spawnSync('systemctl', ['--version'], { encoding: 'utf8', timeout: 5000 })
  const m = /^systemd\s+(\d+)/m.exec(res.stdout || '')
  return m ? Number(m[1]) : 240
}
const systemdActive = () => hasSystemd() && systemctl('is-active', '--quiet', UNIT + '.service').status === 0

function livePid() {
  if (!existsSync(pidFile)) return null
  const pid = Number(readFileSync(pidFile, 'utf8').trim())
  if (!Number.isInteger(pid) || pid <= 1) return null
  try { process.kill(pid, 0) } catch { return null }
  try {
    // An ended process nobody has collected yet (in a container) still has a number, but no command line any more.
    if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(boot)) return null
  } catch {}
  return pid
}
const running = () => systemdActive() || livePid() !== null
const mode = () => systemdActive() ? 'systemd' : livePid() !== null ? 'background' : null

// Two people on one computer share the ports of 127.0.0.1. Each begins to look at another place.
const free = p => new Promise(done => { const s = createServer(); s.once('error', () => done(false)); s.listen({ host: '127.0.0.1', port: p }, () => s.close(() => done(true))) })
const first = 17000 + uid % 1000
async function choose(not) {
  const wanted = Number(process.env.BLANK_PORT)
  if (Number.isInteger(wanted) && wanted > 0 && wanted <= 65535 && wanted !== not && await free(wanted)) return wanted
  for (let p = first, n = 0; n < 500; n++, p++) if (p !== not && await free(p)) return p
  throw Error('No free port.')
}
const port = () => existsSync(portFile) ? Number(readFileSync(portFile, 'utf8')) : null
const keep = value => put(portFile, value)

// 'mine', 'other' or 'none': whoever answers has to prove that it reads this home's secret, before any link goes there.
async function proves(url) {
  const asked = randomBytes(16).toString('hex')
  const said = await (await fetch(`${url}/health?proof=${asked}`, { signal: AbortSignal.timeout(2000), redirect: 'error' })).json()
  const secret = readFileSync(join(home, 'secret'), 'utf8').trim()
  return said.proof === createHmac('sha256', secret).update('health/' + asked).digest('hex').slice(0, 32)
}
async function who(at) {
  if (!at) return 'none'
  try { return await proves('http://127.0.0.1:' + at) ? 'mine' : 'other' }
  catch { return await free(at) ? 'none' : 'other' }
}

const sdQuote = s => '"' + String(s).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"'
const shQuote = s => "'" + String(s).replaceAll("'", "'\\''") + "'"

function writeUnit() {
  guardFile(unitFile, 'blank service')
  mkdirSync(unitDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(base, 'logs'), { recursive: true, mode: 0o700 })
  mkdirSync(env.BLANK_PI_AGENT_DIR, { recursive: true, mode: 0o700 })
  const log = join(base, 'logs/blank.log')
  const logMode = systemdVersion() >= 240 ? 'append' : 'file'
  const vars = { ...env, BLANK_PORT: String(port()) }
  const envLines = Object.entries(vars).map(([k, v]) => `Environment=${sdQuote(k + '=' + v)}`).join('\n')
  writeFileSync(unitFile, `# ${MARKER}
[Unit]
Description=blank
After=network-online.target

[Service]
Type=simple
ExecStart=${sdQuote(node)} ${sdQuote(boot)}
WorkingDirectory=${own}
UMask=0077
Restart=always
RestartSec=5
${envLines}
StandardOutput=${logMode}:${log}
StandardError=${logMode}:${log}

[Install]
WantedBy=default.target
`, { mode: 0o600 })
}

function writeCli() {
  guardFile(cliLink, 'blank')
  mkdirSync(binDir, { recursive: true })
  const script = `#!/bin/bash\n# ${MARKER}\nexport BLANK_UNIT="\${BLANK_UNIT:-${UNIT}}"\nif [ "\${1:-}" = uninstall ]; then shift; exec ${shQuote(join(linux, 'uninstall.sh'))} "$@"; fi\nexec ${shQuote(join(linux, 'blank'))} "$@"\n`
  writeFileSync(cliLink + '.new', script, { mode: 0o700 })
  chmodSync(cliLink + '.new', 0o700)
  renameSync(cliLink + '.new', cliLink)
}

function writeDesktop() {
  guardFile(desktopFile, 'blank launcher')
  const { look } = readLook(home), called = look.name, drawn = picture(home, look, 'mac')
  mkdirSync(desktopDir, { recursive: true })
  const safeName = called.replace(/[\r\n]+/g, ' ').trim() || 'blank'
  const iconLine = existsSync(drawn) ? `Icon=${drawn}\n` : ''
  const entry = `# ${MARKER}
[Desktop Entry]
Type=Application
Name=${safeName}
Comment=One conversation on your computer
Exec=${sdQuote(join(linux, 'blank'))} open
${iconLine}Terminal=false
Categories=Utility;
`
  writeFileSync(desktopFile + '.new', entry, { mode: 0o600 })
  renameSync(desktopFile + '.new', desktopFile)
}

async function stopBackground() {
  const pid = livePid()
  if (pid !== null) {
    try { process.kill(pid, 'SIGTERM') } catch {}
    for (let i = 0; i < 100 && livePid() !== null; i++) await wait(100)
    if (livePid() !== null) {
      try { process.kill(pid, 'SIGKILL') } catch {}
      for (let i = 0; i < 20 && livePid() !== null; i++) await wait(100)
    }
    if (livePid() !== null) throw Error('blank does not stop.')
  }
  rmSync(pidFile, { force: true })
}

async function stop() {
  if (hasSystemd() && existsSync(unitFile) && isMineFile(unitFile)) {
    systemctl('stop', UNIT + '.service')
    for (let i = 0; i < 100 && systemdActive(); i++) await wait(100)
    if (systemdActive()) throw Error('blank does not stop.')
  }
  await stopBackground()
}

async function run() {
  if (running() && await who(port()) === 'mine') return mode()
  await stop()
  mkdirSync(join(base, 'logs'), { recursive: true, mode: 0o700 })
  mkdirSync(env.BLANK_PI_AGENT_DIR, { recursive: true, mode: 0o700 })
  if (!port() || !await free(port())) keep(await choose(port()))
  let startedAs
  if (hasSystemd()) {
    writeUnit()
    const reload = systemctl('daemon-reload')
    if (reload.status !== 0) throw Error(`systemd did not reload: ${(reload.stderr || '').trim()}`)
    const enable = systemctl('enable', '--now', UNIT + '.service')
    if (enable.status !== 0) throw Error(`systemd did not start blank: ${(enable.stderr || '').trim()}`)
    startedAs = 'systemd'
  } else {
    const log = join(base, 'logs/blank.log')
    const fd = openSync(log, 'a', 0o600)
    const child = spawn(node, [boot], {
      cwd: own,
      env: { ...process.env, ...env, BLANK_PORT: String(port()) },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
    closeSync(fd)
    put(pidFile, String(child.pid))
    child.unref()
    startedAs = 'background'
  }
  for (let i = 0; i < 150; i++) {
    if (await who(port()) === 'mine') return startedAs
    await wait(200)
  }
  throw Error(`blank does not answer. Its log: ${join(base, 'logs/blank.log')}`)
}

const link = async () => { await run(); return `http://127.0.0.1:${port()}${invite(home)}` }

function tryBrowser(url) {
  const candidates = []
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
    candidates.push(['wslview', [url]], ['xdg-open', [url]])
  } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    candidates.push(['xdg-open', [url]], ['gio', ['open', url]])
  } else {
    return Promise.resolve(false)
  }
  return new Promise(resolve => {
    let i = 0
    const next = () => {
      if (i >= candidates.length) return resolve(false)
      const [cmd, args] = candidates[i++]
      let settled = false
      const done = ok => { if (settled) return; settled = true; clearTimeout(timer); ok ? resolve(true) : next() }
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
      child.once('error', () => done(false))
      child.once('exit', code => done(code === 0))
      const timer = setTimeout(() => { child.unref(); done(true) }, 500)
    }
    next()
  })
}

const commands = {
  async setup() {
    put(boot, readFileSync(join(program, 'blank/mac/boot.mjs'), 'utf8'))
    writeCli()
    writeDesktop()
    const how = await run()
    if (how === 'systemd' && !existsSync(unitFile)) {
      writeUnit()
      systemctl('daemon-reload')
      systemctl('enable', UNIT + '.service')
    }
    console.log(`ready on port ${port()} (${how})`)
  },
  async look() { writeDesktop() },
  async start() {
    const how = await run()
    console.log(`blank is running (${how}).`)
  },
  async stop() {
    await stop()
    console.log(hasSystemd() ? 'blank is stopped. It starts again when you open it or sign in.' : 'blank is stopped.')
  },
  async status() {
    const how = mode()
    console.log(!how ? 'stopped' : await who(port()) === 'mine' ? `running on port ${port()} (${how})` : 'started, but it does not answer')
  },
  async link() { console.log(await link()) },
  async open() {
    const url = await link()
    if (await tryBrowser(url)) console.log('It opens in your browser now.')
    else console.log('Open this private, single-use link in your browser:\n' + url)
  },
  async remove() {
    await stop()
    const claude = env.PI_CLAUDE_CODE_COMMAND
    if (existsSync(claude)) spawnSync(claude, ['auth', 'logout'], { env: { ...env, CLAUDE_CONFIG_DIR: env.PI_CLAUDE_CODE_CONFIG_DIR }, stdio: 'ignore', timeout: 20000 })
    if (isMineFile(unitFile)) {
      if (hasSystemd()) systemctl('disable', UNIT + '.service')
      rmSync(unitFile, { force: true })
      if (hasSystemd()) systemctl('daemon-reload')
    }
    if (isMineFile(cliLink)) rmSync(cliLink, { force: true })
    if (isMineFile(desktopFile)) rmSync(desktopFile, { force: true })
    rmSync(pidFile, { force: true })
  },
  env() { for (const [k, v] of Object.entries(env)) console.log(`export ${k}=${shQuote(v)}`) },
}

const command = commands[process.argv[2] ?? 'open']
if (!command) { console.error('blank open | link | start | stop | status | uninstall'); process.exit(2) }
try { await command() } catch (error) { console.error(error.message); process.exit(1) }
