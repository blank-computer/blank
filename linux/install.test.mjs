import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pairs } from '../mac/boot.mjs'

const root = resolve(import.meta.dirname, '..')
const installScript = join(root, 'linux/install.sh')
const uninstallScript = join(root, 'linux/uninstall.sh')
const rootInstallScript = join(root, 'install.sh')

function makeEnv(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'blank-linux-'))
  const bin = join(dir, 'bin')
  const home = join(dir, '.blank')
  const dataHome = join(dir, '.local/share')
  const configHome = join(dir, '.config')
  const unit = 'blank-test-' + createHash('sha256').update(dir).digest('hex').slice(0, 8)
  mkdirSync(bin, { recursive: true })
  const cleanup = () => {
    const cli = join(dataHome, 'blank/program/blank/linux/blank')
    if (existsSync(cli)) {
      spawnSync(cli, ['stop'], {
        env: { HOME: dir, XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome, BLANK_HOME: home, BLANK_UNIT: unit, BLANK_NO_SYSTEMD: '1', PATH: bin + ':/usr/bin:/bin' },
        timeout: 10000,
      })
    }
    const sdPid = join(dir, 'systemctl.pid')
    if (existsSync(sdPid)) {
      const pid = Number(readFileSync(sdPid, 'utf8').trim())
      if (pid > 1) try { process.kill(pid, 'SIGTERM') } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
  t.after(cleanup)
  const stub = (name, body) => {
    const p = join(bin, name)
    writeFileSync(p, '#!/bin/bash\n' + body + '\n')
    chmodSync(p, 0o700)
    return p
  }
  const env = {
    HOME: dir,
    XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: configHome,
    BLANK_HOME: home,
    BLANK_UNIT: unit,
    BLANK_NO_OPEN: '1',
    BLANK_NO_SYSTEMD: '1',
    PATH: bin + ':/usr/bin:/bin',
    ...extra,
  }
  return { dir, bin, home, dataHome, configHome, base: join(dataHome, 'blank'), unit, stub, env }
}

function makeOfflineBundle(t, dir) {
  const stage = join(dir, 'stage')
  const fakeNodeRoot = join(stage, 'node-v24.24.0-linux-x64')
  mkdirSync(join(fakeNodeRoot, 'bin'), { recursive: true })
  writeFileSync(join(fakeNodeRoot, 'bin/node'), `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  chmodSync(join(fakeNodeRoot, 'bin/node'), 0o700)
  // Offline npm stub: links the checkout's node_modules and installs a lightweight pi CLI stub.
  const rootNm = join(root, 'node_modules')
  writeFileSync(join(fakeNodeRoot, 'bin/npm'), `#!/bin/bash
set -e
if [ -f package.json ] && grep -q '"blank-pi"' package.json; then
  mkdir -p node_modules/@earendil-works/pi-coding-agent/dist/bundle
  cat > node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js <<'EOF'
if (process.argv.includes('--version')) { console.log('1.10.0-stub'); process.exit(0) }
if (process.argv.includes('--list-models')) { process.exit(0) }
if (process.argv[2] === 'auth' && process.argv[3] === 'login') {
  const url = process.argv[4] === 'google-ai-ultra' ? 'https://accounts.google.com/o/oauth2/stub' : 'https://auth.openai.com/oauth/stub'
  require('node:child_process').spawnSync('xdg-open', [url], { stdio: 'ignore' })
  setTimeout(() => process.exit(0), 200)
}
EOF
  exit 0
fi
ln -s ${JSON.stringify(rootNm)} node_modules
`)
  chmodSync(join(fakeNodeRoot, 'bin/npm'), 0o700)
  const nodeTar = join(stage, 'node.tar.gz')
  execFileSync('tar', ['czf', nodeTar, '-C', stage, 'node-v24.24.0-linux-x64'])
  const nodeSum = createHash('sha256').update(readFileSync(nodeTar)).digest('hex')

  const blankRoot = join(stage, 'blank-alpha')
  mkdirSync(blankRoot, { recursive: true })
  for (const name of ['package.json', 'package-lock.json', 'LICENSE', 'install.sh', 'core', 'server', 'plugins', 'mac', 'linux']) {
    cpSync(join(root, name), join(blankRoot, name), {
      recursive: true,
      verbatimSymlinks: true,
      filter: p => !p.endsWith('/node_modules') && !p.endsWith('.test.mjs') && !p.endsWith('.check.mjs'),
    })
  }
  const blankTar = join(stage, 'blank.tar.gz')
  execFileSync('tar', ['czf', blankTar, '-C', stage, 'blank-alpha'])
  const patchedInstall = join(stage, 'install.sh')
  const raw = readFileSync(installScript, 'utf8')
    .replace(/^NODE_SUM_X64=[a-f0-9]+/m, 'NODE_SUM_X64=' + nodeSum)
    .replace(/^NODE_SUM_ARM64=[a-f0-9]+/m, 'NODE_SUM_ARM64=' + nodeSum)
  writeFileSync(patchedInstall, raw)
  chmodSync(patchedInstall, 0o700)
  return { stage, nodeTar, nodeSum, blankTar, patchedInstall }
}

function installFakeSystemctl(box) {
  const stateFile = join(box.dir, 'systemctl.state')
  const logFile = join(box.dir, 'systemctl.log')
  const pidFile = join(box.dir, 'systemctl.pid')
  const runner = join(box.dir, 'run-unit.mjs')
  writeFileSync(runner, `
import { readFileSync, writeFileSync, openSync, closeSync } from 'node:fs'
import { spawn } from 'node:child_process'
const txt = readFileSync(process.argv[2], 'utf8')
const env = { ...process.env }
for (const m of txt.matchAll(/^Environment="([^"]+)"$/gm)) {
  const kv = m[1].replaceAll('\\\\"', '"').replaceAll('\\\\\\\\', '\\\\')
  const i = kv.indexOf('=')
  env[kv.slice(0, i)] = kv.slice(i + 1)
}
const ex = txt.match(/^ExecStart="([^"]+)" "([^"]+)"$/m)
const log = txt.match(/^StandardOutput=(?:append|file):(.+)$/m)[1]
const fd = openSync(log, 'a', 0o600)
const c = spawn(ex[1], [ex[2]], { env, detached: true, stdio: ['ignore', fd, fd] })
closeSync(fd)
writeFileSync(process.argv[3], String(c.pid))
c.unref()
`)
  // A realistic user systemd stub that parses ExecStart and Environment= from unit files and starts/stops the real process.
  box.stub('systemctl', `
echo "$*" >> ${JSON.stringify(logFile)}
if [ "$1" = "--version" ]; then echo "systemd 256 (256.1)"; exit 0; fi
if [ "$1" = "--user" ]; then shift; fi
case "$1" in
  show-environment) exit 0 ;;
  daemon-reload) exit 0 ;;
  is-active)
    [ -f ${JSON.stringify(pidFile)} ] || exit 3
    pid=$(cat ${JSON.stringify(pidFile)})
    kill -0 "$pid" 2>/dev/null || exit 3
    exit 0
    ;;
  enable)
    shift
    now=0
    if [ "$1" = "--now" ]; then now=1; shift; fi
    unit="$1"
    echo "enabled $unit" >> ${JSON.stringify(stateFile)}
    if [ "$now" = 1 ]; then
      uf="$XDG_CONFIG_HOME/systemd/user/$unit"
      [ -f "$uf" ] || { echo "Unit $unit not found" >&2; exit 1; }
      ${JSON.stringify(process.execPath)} ${JSON.stringify(runner)} "$uf" ${JSON.stringify(pidFile)}
    fi
    exit 0
    ;;
  stop)
    if [ -f ${JSON.stringify(pidFile)} ]; then
      pid=$(cat ${JSON.stringify(pidFile)})
      kill "$pid" 2>/dev/null || true
      for i in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.05; done
      rm -f ${JSON.stringify(pidFile)}
    fi
    exit 0
    ;;
  disable)
    echo "disabled $*" >> ${JSON.stringify(stateFile)}
    exit 0
    ;;
esac
exit 0
`)
  return { stateFile, logFile, pidFile }
}

test('preflight stops in plain words for root, unsupported OS/arch, missing curl/tar, musl, and old glibc', t => {
  const run = (box, script = installScript) => spawnSync('/bin/bash', [script], { encoding: 'utf8', env: box.env, input: '' })

  // Root
  const rootBox = makeEnv(t)
  rootBox.stub('id', 'if [ "$1" = -u ]; then echo 0; else echo root; fi')
  const rRoot = run(rootBox)
  assert.notEqual(rRoot.status, 0)
  assert.match(rRoot.stdout + rRoot.stderr, /without sudo/i)

  // Unsupported OS in root install.sh
  const bsdBox = makeEnv(t)
  bsdBox.stub('uname', 'echo FreeBSD')
  const rBsd = run(bsdBox, rootInstallScript)
  assert.notEqual(rBsd.status, 0)
  assert.match(rBsd.stdout + rBsd.stderr, /Mac or Linux/i)

  // Unsupported architecture
  const archBox = makeEnv(t)
  archBox.stub('uname', 'if [ "$1" = -s ]; then echo Linux; else echo armv7l; fi')
  const rArch = run(archBox)
  assert.notEqual(rArch.status, 0)
  assert.match(rArch.stdout + rArch.stderr, /x86_64 or arm64/i)

  // Missing curl
  const noCurl = makeEnv(t)
  const minimalBin = join(noCurl.dir, 'minbin')
  mkdirSync(minimalBin)
  for (const tool of ['uname', 'id', 'dirname', 'pwd', 'tar', 'gzip', 'sha256sum', 'ldd', 'getconf', 'awk', 'grep', 'printf']) {
    const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim()
    if (found) symlinkSync(found, join(minimalBin, tool))
  }
  noCurl.env.PATH = minimalBin
  const rNoCurl = run(noCurl)
  assert.notEqual(rNoCurl.status, 0)
  assert.match(rNoCurl.stdout + rNoCurl.stderr, /curl is not installed/i)

  // Missing tar
  const noTar = makeEnv(t)
  const minTarBin = join(noTar.dir, 'minbin')
  mkdirSync(minTarBin)
  for (const tool of ['uname', 'id', 'dirname', 'pwd', 'curl', 'gzip', 'sha256sum', 'ldd', 'getconf', 'awk', 'grep', 'printf']) {
    const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim()
    if (found) symlinkSync(found, join(minTarBin, tool))
  }
  noTar.env.PATH = minTarBin
  const rNoTar = run(noTar)
  assert.notEqual(rNoTar.status, 0)
  assert.match(rNoTar.stdout + rNoTar.stderr, /tar is not installed/i)

  // musl Linux (Alpine)
  const muslBox = makeEnv(t)
  muslBox.stub('ldd', 'echo "musl libc (x86_64)" >&2; exit 1')
  muslBox.stub('getconf', 'exit 1')
  const rMusl = run(muslBox)
  assert.notEqual(rMusl.status, 0)
  assert.match(rMusl.stdout + rMusl.stderr, /musl/i)

  // Old glibc (< 2.28)
  const oldBox = makeEnv(t)
  oldBox.stub('ldd', 'echo "ldd (GNU libc) 2.27"')
  oldBox.stub('getconf', 'echo "glibc 2.27"')
  const rOld = run(oldBox)
  assert.notEqual(rOld.status, 0)
  assert.match(rOld.stdout + rOld.stderr, /too old.*2\.27.*2\.28/i)
})

test('stops without changing anything on older ~/.blank, foreign CLI/service/launcher, or bad Node checksum', t => {
  const run = box => spawnSync('/bin/bash', [installScript], { encoding: 'utf8', env: box.env, input: '' })

  // Older ~/.blank
  const oldHome = makeEnv(t)
  mkdirSync(oldHome.home, { recursive: true })
  writeFileSync(join(oldHome.home, 'legacy.txt'), 'old')
  const r1 = run(oldHome)
  assert.notEqual(r1.status, 0)
  assert.match(r1.stdout, /older blank/i)
  assert.equal(readFileSync(join(oldHome.home, 'legacy.txt'), 'utf8'), 'old')

  // Foreign ~/.local/bin/blank
  const foreignCli = makeEnv(t)
  mkdirSync(join(foreignCli.dir, '.local/bin'), { recursive: true })
  writeFileSync(join(foreignCli.dir, '.local/bin/blank'), '#!/bin/sh\necho mine\n')
  const r2 = run(foreignCli)
  assert.notEqual(r2.status, 0)
  assert.match(r2.stdout, /another blank/i)
  assert.equal(readFileSync(join(foreignCli.dir, '.local/bin/blank'), 'utf8'), '#!/bin/sh\necho mine\n')

  // Foreign systemd service
  const foreignUnit = makeEnv(t)
  const uf = join(foreignUnit.configHome, 'systemd/user', foreignUnit.unit + '.service')
  mkdirSync(dirname(uf), { recursive: true })
  writeFileSync(uf, '[Unit]\nDescription=my own blank\n')
  const r3 = run(foreignUnit)
  assert.notEqual(r3.status, 0)
  assert.match(r3.stdout, /another blank service/i)
  assert.equal(readFileSync(uf, 'utf8'), '[Unit]\nDescription=my own blank\n')

  // Foreign desktop launcher
  const foreignDesk = makeEnv(t)
  const df = join(foreignDesk.dataHome, 'applications/blank.desktop')
  mkdirSync(dirname(df), { recursive: true })
  writeFileSync(df, '[Desktop Entry]\nName=Other\n')
  const r4 = run(foreignDesk)
  assert.notEqual(r4.status, 0)
  assert.match(r4.stdout, /another blank launcher/i)

  // Bad Node checksum
  const badSum = makeEnv(t)
  badSum.stub('curl', `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  shift
done
printf 'corrupted-node-archive' > "$out"
`)
  const r5 = run(badSum)
  assert.notEqual(r5.status, 0)
  assert.match(r5.stdout, /not the file it should be/i)
  assert.ok(!existsSync(join(badSum.base, 'program')))
})

test('systemd mode: installs, proves ownership, opens/prints link, repairs on second run without second blank or data loss, and uninstalls', async t => {
  const box = makeEnv(t, { BLANK_NO_SYSTEMD: '' })
  const sd = installFakeSystemctl(box)
  const bundle = makeOfflineBundle(t, box.dir)
  box.stub('curl', `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  shift
done
cp ${JSON.stringify(bundle.nodeTar)} "$out"
`)
  const xdgLog = join(box.dir, 'xdg-open.log')
  box.stub('xdg-open', `echo "$1" >> ${JSON.stringify(xdgLog)}`)

  const first = spawnSync('/bin/bash', [bundle.patchedInstall], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(first.status, 0, first.stdout + '\n' + first.stderr)
  assert.match(first.stdout, /starts by itself when you sign in/i)

  const unitFile = join(box.configHome, 'systemd/user', box.unit + '.service')
  assert.ok(existsSync(unitFile))
  const unitText = readFileSync(unitFile, 'utf8')
  assert.match(unitText, /computer\.blank\.app/)
  assert.match(unitText, /Restart=always/)
  assert.match(unitText, /WantedBy=default\.target/)
  assert.ok(existsSync(join(box.dir, '.local/bin/blank')))
  assert.ok(existsSync(join(box.dataHome, 'applications/blank.desktop')))

  const cli = join(box.dir, '.local/bin/blank')
  const st = spawnSync(cli, ['status'], { encoding: 'utf8', env: box.env })
  assert.equal(st.status, 0, st.stderr)
  assert.match(st.stdout, /^running on port (\d+) \(systemd\)/)
  const port = Number(readFileSync(join(box.base, 'port'), 'utf8').trim())
  assert.notEqual(port, 5070, 'must never touch port 5070')

  // Verify /health?proof=... matches this home's secret
  const secret = readFileSync(join(box.home, 'secret'), 'utf8').trim()
  const health = await (await fetch(`http://127.0.0.1:${port}/health?proof=linuxcheck`)).json()
  assert.equal(health.proof, createHmac('sha256', secret).update('health/linuxcheck').digest('hex').slice(0, 32))

  // Verify /pair HTML on Linux mentions `blank open` (not Mac Applications folder)
  const pairHtml = await (await fetch(`http://127.0.0.1:${port}/pair`)).text()
  assert.match(pairHtml, /blank open/)
  assert.doesNotMatch(pairHtml, /Applications folder/)

  // Headless `blank open` prints link; desktop `blank open` invokes xdg-open
  const headlessEnv = { ...box.env, DISPLAY: '', WAYLAND_DISPLAY: '' }
  const openHeadless = spawnSync(cli, ['open'], { encoding: 'utf8', env: headlessEnv })
  assert.equal(openHeadless.status, 0, openHeadless.stderr)
  const linkMatch = openHeadless.stdout.match(/http:\/\/127\.0\.0\.1:\d+\/pair#[a-f0-9]+/)
  assert.ok(linkMatch, 'headless open prints pairing link')

  // Pair using that link and verify onboarding state + sign-in endpoints work on Linux
  const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: 'POST',
    headers: { origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ secret: linkMatch[0].split('#')[1] }),
  })
  assert.equal(paired.status, 200)
  const cookie = paired.headers.get('set-cookie').split(';')[0]
  const onb = await (await fetch(`http://127.0.0.1:${port}/onboarding/state`, { headers: { cookie } })).json()
  assert.equal(onb.opens, true)
  assert.equal(onb.quiet, true)

  // Desktop open uses xdg-open
  const openDesk = spawnSync(cli, ['open'], { encoding: 'utf8', env: { ...box.env, DISPLAY: ':99' } })
  assert.equal(openDesk.status, 0, openDesk.stderr)
  assert.match(openDesk.stdout, /opens in your browser/i)
  assert.match(readFileSync(xdgLog, 'utf8'), /http:\/\/127\.0\.0\.1:\d+\/pair#[a-f0-9]+/)

  // Sign-in with ChatGPT via quietSignIn reaches stubbed pi -> xdg-open
  for (const [id, expectedUrl] of [['openai-codex', 'auth.openai.com']]) {
    const res = await fetch(`http://127.0.0.1:${port}/onboarding/sign-in`, {
      method: 'POST',
      headers: { cookie, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    assert.equal(res.status, 200)
    let saw = false
    for (let i = 0; i < 40 && !saw; i++) {
      await new Promise(r => setTimeout(r, 100))
      if (readFileSync(xdgLog, 'utf8').includes(expectedUrl)) saw = true
    }
    assert.ok(saw, `sign-in for ${id} should open ${expectedUrl}`)
  }

  // Write personal conversation marker, break CLI & desktop & unit, then run installer a second time -> repaired, no data loss, single instance!
  const logFile = join(box.home, 'threads/one/log.jsonl')
  writeFileSync(logFile, '{"type":"note","text":"keep-me"}\n')
  rmSync(cli)
  rmSync(join(box.dataHome, 'applications/blank.desktop'))
  rmSync(unitFile)
  const oldPid = Number(readFileSync(sd.pidFile, 'utf8').trim())

  const second = spawnSync('/bin/bash', [bundle.patchedInstall], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(second.status, 0, second.stdout + '\n' + second.stderr)
  assert.ok(existsSync(cli), 'CLI repaired')
  assert.ok(existsSync(join(box.dataHome, 'applications/blank.desktop')), 'desktop launcher repaired')
  assert.ok(existsSync(unitFile), 'systemd unit repaired')
  assert.equal(readFileSync(logFile, 'utf8'), '{"type":"note","text":"keep-me"}\n', 'conversation preserved')
  assert.equal(Number(readFileSync(sd.pidFile, 'utf8').trim()), oldPid, 'same single blank stays running (no second blank)')
  const st2 = spawnSync(cli, ['status'], { encoding: 'utf8', env: box.env })
  assert.match(st2.stdout, /^running on port \d+ \(systemd\)/)

  // Uninstall keeping conversation
  const uninst = spawnSync(cli, ['uninstall'], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(uninst.status, 0, uninst.stdout + '\n' + uninst.stderr)
  assert.ok(!existsSync(join(box.base, 'program')))
  assert.ok(!existsSync(cli))
  assert.ok(!existsSync(unitFile))
  assert.ok(existsSync(logFile), 'conversation kept on default uninstall')
  assert.equal(readFileSync(logFile, 'utf8'), '{"type":"note","text":"keep-me"}\n')
})

test('non-systemd mode (WSL/container): installs plainly, explains what will not happen automatically, repairs on second run, and uninstalls --conversation-too', async t => {
  const box = makeEnv(t, { BLANK_NO_SYSTEMD: '1' })
  const bundle = makeOfflineBundle(t, box.dir)
  box.stub('curl', `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  shift
done
cp ${JSON.stringify(bundle.nodeTar)} "$out"
`)

  const first = spawnSync('/bin/bash', [bundle.patchedInstall], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(first.status, 0, first.stdout + '\n' + first.stderr)
  assert.match(first.stdout, /systemd --user is not available/i)
  assert.match(first.stdout, /will not restart/i)

  const cli = join(box.dir, '.local/bin/blank')
  const st = spawnSync(cli, ['status'], { encoding: 'utf8', env: box.env })
  assert.equal(st.status, 0, st.stderr)
  assert.match(st.stdout, /^running on port (\d+) \(background\)/)
  const pid1 = Number(readFileSync(join(box.base, 'pid'), 'utf8').trim())
  assert.ok(pid1 > 1)
  process.kill(pid1, 0)

  // Second install while running: repairs deleted CLI, keeps the exact same single process and data
  writeFileSync(join(box.home, 'threads/one/log.jsonl'), '{"keep":1}\n')
  rmSync(cli)
  const second = spawnSync('/bin/bash', [bundle.patchedInstall], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(second.status, 0, second.stdout + '\n' + second.stderr)
  assert.ok(existsSync(cli), 'CLI repaired on second run')
  assert.equal(Number(readFileSync(join(box.base, 'pid'), 'utf8').trim()), pid1, 'same single background blank stays running')
  assert.equal(readFileSync(join(box.home, 'threads/one/log.jsonl'), 'utf8'), '{"keep":1}\n')

  // Simulate crash/stop, then run installer again -> restarts cleanly without losing data
  const stopped = spawnSync(cli, ['stop'], { encoding: 'utf8', env: box.env })
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.throws(() => process.kill(pid1, 0), 'background blank stopped')
  const third = spawnSync('/bin/bash', [bundle.patchedInstall], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(third.status, 0, third.stdout + '\n' + third.stderr)
  const pid2 = Number(readFileSync(join(box.base, 'pid'), 'utf8').trim())
  assert.notEqual(pid2, pid1)
  process.kill(pid2, 0)
  assert.equal(readFileSync(join(box.home, 'threads/one/log.jsonl'), 'utf8'), '{"keep":1}\n')

  // Uninstall with --conversation-too removes both program and ~/.blank
  const uninst = spawnSync('/bin/bash', [uninstallScript, '--conversation-too'], { encoding: 'utf8', env: box.env, input: '' })
  assert.equal(uninst.status, 0, uninst.stdout + '\n' + uninst.stderr)
  assert.throws(() => process.kill(pid2, 0), 'background blank stopped on uninstall')
  assert.ok(!existsSync(box.base))
  assert.ok(!existsSync(box.home))
})

test('install.sh recovers or refuses an interrupted update swap and uninstall.sh preserves plugins after a cut', t => {
  const change = { version: '3.1.0', ref: 'update-3.1.0', text: 'Updated.' }
  const mk = () => {
    const box = makeEnv(t)
    box.stub('curl', 'exit 99')
    for (const [sub, v] of [['program/blank', 'old'], ['program.next/blank', 'new'], ['program.next/plugins', 'new']]) {
      mkdirSync(join(box.base, sub, 'linux'), { recursive: true })
      writeFileSync(join(box.base, sub, 'which'), v)
      writeFileSync(join(box.base, sub, 'linux/blank'), '#!/bin/sh\nexit 0\n')
      chmodSync(join(box.base, sub, 'linux/blank'), 0o700)
    }
    mkdirSync(join(box.home, 'plugins'), { recursive: true })
    writeFileSync(join(box.home, 'plugins/which'), 'old')
    mkdirSync(join(box.home, 'threads/one'), { recursive: true })
    writeFileSync(join(box.home, 'threads/one/meta.json'), '{"format":3}')
    writeFileSync(join(box.base, 'boot.mjs'), readFileSync(join(root, 'mac/boot.mjs')))
    return box
  }

  const a = mk()
  const cutA = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import {pairs} from ' + JSON.stringify(new URL('../mac/boot.mjs', import.meta.url).href) + '; pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if(s==="save blank") process.kill(process.pid,"SIGKILL") }).begin(' + JSON.stringify(change) + ')', a.base],
    { encoding: 'utf8', env: a.env })
  assert.equal(cutA.signal, 'SIGKILL', cutA.stderr)
  const inst = spawnSync('/bin/bash', [installScript], { encoding: 'utf8', env: a.env, input: '' })
  assert.ok(inst.status !== 0 || existsSync(join(a.base, 'program/blank/linux/blank')))

  const b = mk()
  const cutB = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import {pairs} from ' + JSON.stringify(new URL('../mac/boot.mjs', import.meta.url).href) + '; pairs(process.argv[1],process.env.BLANK_HOME,s=>{ if(s==="save plugins") process.kill(process.pid,"SIGKILL") }).begin(' + JSON.stringify(change) + ')', b.base],
    { encoding: 'utf8', env: b.env })
  assert.equal(cutB.signal, 'SIGKILL', cutB.stderr)
  const uninst = spawnSync('/bin/bash', [uninstallScript], { encoding: 'utf8', env: b.env, input: '' })
  assert.equal(uninst.status, 0, uninst.stderr)
  assert.equal(readFileSync(join(b.home, 'plugins/which'), 'utf8'), 'old')
})

test('linux/sign-in/open.sh launches a terminal when a display exists and fails cleanly headless', t => {
  const box = makeEnv(t)
  const termLog = join(box.dir, 'term.log')
  box.stub('myterm', `echo "$*" > ${JSON.stringify(termLog)}`)
  const openSh = join(root, 'linux/sign-in/open.sh')

  const headless = spawnSync('/bin/bash', [openSh, 'other'], { encoding: 'utf8', env: { ...box.env, DISPLAY: '', WAYLAND_DISPLAY: '', TERMINAL: 'myterm' } })
  assert.notEqual(headless.status, 0)

  const gui = spawnSync('/bin/bash', [openSh, 'other'], { encoding: 'utf8', env: { ...box.env, DISPLAY: ':99', TERMINAL: 'myterm' } })
  assert.equal(gui.status, 0, gui.stderr)
  for (let i = 0; i < 20 && !existsSync(termLog); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  assert.match(readFileSync(termLog, 'utf8'), /other\.sh/)
})

test('top-level install.sh routes Darwin to mac/install.sh unchanged and Linux to linux/install.sh', t => {
  for (const [os, target] of [['Darwin', 'mac/install.sh'], ['Linux', 'linux/install.sh']]) {
    const box = makeEnv(t)
    const stage = join(box.dir, 'tarball')
    mkdirSync(join(stage, 'blank-alpha/mac'), { recursive: true })
    mkdirSync(join(stage, 'blank-alpha/linux'), { recursive: true })
    const hit = join(box.dir, 'hit.txt')
    writeFileSync(join(stage, 'blank-alpha/mac/install.sh'), `#!/bin/bash\necho "mac:$PWD:$(ls "$(dirname "$0")/blank.tar.gz")" > ${JSON.stringify(hit)}\n`)
    writeFileSync(join(stage, 'blank-alpha/linux/install.sh'), `#!/bin/bash\necho "linux:$PWD:$(ls "$(dirname "$0")/blank.tar.gz")" > ${JSON.stringify(hit)}\n`)
    const tgz = join(box.dir, 'fake.tar.gz')
    execFileSync('tar', ['czf', tgz, '-C', stage, 'blank-alpha'])
    box.stub('uname', `if [ "$1" = -s ]; then echo ${os}; else echo x86_64; fi`)
    box.stub('curl', `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  shift
done
cp ${JSON.stringify(tgz)} "$out"
`)
    const res = spawnSync('/bin/bash', [rootInstallScript], { encoding: 'utf8', env: box.env, input: '' })
    assert.equal(res.status, 0, res.stdout + '\n' + res.stderr)
    const out = readFileSync(hit, 'utf8')
    assert.ok(out.startsWith(os === 'Darwin' ? 'mac:' : 'linux:'), `expected ${target} to run, got: ${out}`)
    assert.match(out, /blank\.tar\.gz/)
  }

  // Root rejected before curl on Linux
  const rootBox = makeEnv(t)
  rootBox.stub('id', 'echo 0')
  rootBox.stub('curl', 'echo SHOULD_NOT_CURL; exit 99')
  const rRoot = spawnSync('/bin/bash', [rootInstallScript], { encoding: 'utf8', env: rootBox.env, input: '' })
  assert.notEqual(rRoot.status, 0)
  assert.match(rRoot.stdout, /without sudo/i)
  assert.doesNotMatch(rRoot.stdout, /SHOULD_NOT_CURL/)
})

test('linux/claude/fetch.sh lockfiles exist for x64 and arm64 and reject unsupported arch', t => {
  for (const arch of ['x64', 'arm64']) {
    const lock = JSON.parse(readFileSync(join(root, `linux/claude/${arch}/package-lock.json`), 'utf8'))
    const entry = lock.packages[`node_modules/@anthropic-ai/claude-code-linux-${arch}`]
    assert.equal(entry.version, '2.1.354')
    assert.match(entry.integrity, /^sha512-/)
  }
  const box = makeEnv(t)
  box.stub('uname', 'echo armv7l')
  const res = spawnSync('/bin/bash', [join(root, 'linux/claude/fetch.sh')], {
    encoding: 'utf8',
    env: { ...box.env, BLANK_APP: join(root, 'linux'), PI_CLAUDE_CODE_COMMAND: join(box.base, 'claude/claude') },
  })
  assert.notEqual(res.status, 0)
  assert.match(res.stdout, /not available for armv7l/i)
})
