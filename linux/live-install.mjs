// Live end-to-end check on Linux: runs the unmodified linux/install.sh against real nodejs.org
// and registry.npmjs.org in an isolated temp HOME (never touching ~/.blank, port 5070, or systemd).
// Run on demand: node --test linux/live-install.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

test('live Linux install: real Node checksum, real npm ci, real Claude Code fetch, real sign-in start, repair, and uninstall', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'blank-linux-live-'))
  const spyBin = join(dir, 'spybin')
  const stage = join(dir, 'stage')
  const home = join(dir, '.blank')
  const dataHome = join(dir, '.local/share')
  const configHome = join(dir, '.config')
  const base = join(dataHome, 'blank')
  const unit = 'blank-live-' + createHash('sha256').update(dir).digest('hex').slice(0, 8)
  const openedLog = join(dir, 'opened.log')
  mkdirSync(spyBin, { recursive: true })
  mkdirSync(stage, { recursive: true })

  const env = {
    HOME: dir,
    XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: configHome,
    BLANK_HOME: home,
    BLANK_UNIT: unit,
    BLANK_NO_OPEN: '1',
    BLANK_NO_SYSTEMD: '1',
    DISPLAY: ':99',
    BROWSER: join(spyBin, 'xdg-open'),
    PATH: spyBin + ':/usr/local/bin:/usr/bin:/bin',
  }

  t.after(() => {
    const cli = join(base, 'program/blank/linux/blank')
    if (existsSync(cli)) spawnSync(cli, ['stop'], { env, timeout: 15000 })
    rmSync(dir, { recursive: true, force: true })
  })

  // Spy browser opener so real OAuth login commands capture their URLs without launching a GUI browser.
  writeFileSync(join(spyBin, 'xdg-open'), `#!/bin/bash\necho "$*" >> ${JSON.stringify(openedLog)}\n`)
  chmodSync(join(spyBin, 'xdg-open'), 0o700)

  // Pack the current working tree exactly like GitHub's codeload tarball and put unmodified linux/install.sh beside it.
  const tree = join(stage, 'blank-linux')
  mkdirSync(tree, { recursive: true })
  for (const name of ['package.json', 'package-lock.json', 'LICENSE', 'install.sh', 'core', 'server', 'plugins', 'mac', 'linux']) {
    cpSync(join(root, name), join(tree, name), {
      recursive: true,
      verbatimSymlinks: true,
      filter: p => !p.endsWith('/node_modules') && !p.endsWith('.test.mjs') && !p.endsWith('live-install.mjs'),
    })
  }
  execFileSync('tar', ['czf', join(stage, 'blank.tar.gz'), '-C', stage, 'blank-linux'])
  cpSync(join(root, 'linux/install.sh'), join(stage, 'install.sh'))

  // 1. Run unmodified linux/install.sh (downloads real Node v24.24.0, checks real SHA-256, runs real npm ci for blank & pi).
  try {
  console.log('STEP 1: running linux/install.sh')
  const inst = spawnSync('/bin/bash', [join(stage, 'install.sh')], { encoding: 'utf8', env, input: '', timeout: 300000 })
  assert.equal(inst.status, 0, inst.stdout + '\n' + inst.stderr)
  assert.match(inst.stdout, /blank is installed/i)
  assert.match(inst.stdout, /systemd --user is not available/i)

  const nodeBin = join(base, 'program/node/bin/node')
  assert.equal(execFileSync(nodeBin, ['-v'], { encoding: 'utf8' }).trim(), 'v24.24.0')

  const cli = join(dir, '.local/bin/blank')
  const st = spawnSync(cli, ['status'], { encoding: 'utf8', env })
  assert.equal(st.status, 0, st.stderr)
  assert.match(st.stdout, /^running on port (\d+) \(background\)/)
  const port = Number(readFileSync(join(base, 'port'), 'utf8').trim())
  assert.notEqual(port, 5070)

  // 2. Prove ownership and pair.
  console.log('STEP 2: health + pair on port', port)
  const secret = readFileSync(join(home, 'secret'), 'utf8').trim()
  const health = await (await fetch(`http://127.0.0.1:${port}/health?proof=liveproof`, { headers: { connection: 'close' } })).json()
  assert.equal(health.proof, createHmac('sha256', secret).update('health/liveproof').digest('hex').slice(0, 32))

  const openHeadless = spawnSync(cli, ['open'], { encoding: 'utf8', env: { ...env, DISPLAY: '', WAYLAND_DISPLAY: '' } })
  const pairLink = openHeadless.stdout.match(/http:\/\/127\.0\.0\.1:\d+\/pair#[a-f0-9]+/)?.[0]
  assert.ok(pairLink, 'headless open prints pairing link')
  const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: 'POST',
    headers: { origin: `http://127.0.0.1:${port}`, connection: 'close' },
    body: JSON.stringify({ secret: pairLink.split('#')[1] }),
  })
  assert.equal(paired.status, 200)
  const cookie = paired.headers.get('set-cookie').split(';')[0]

  // 3. Verify bundled Claude provider loads under installed Node, and real pi CLI works.
  console.log('STEP 3: claude provider + pi')
  const claudeModels = execFileSync(nodeBin, ['--input-type=module', '-e',
    "import { claudeCodeProvider } from './server/pi/engine/models.mjs'; const p = await claudeCodeProvider(); if (!p?.getModels().length) throw Error('no Claude'); console.log(p.getModels().map(m => m.id).join(' '))"],
    { cwd: join(base, 'program/blank'), env: { ...env, BLANK_PI_AGENT_DIR: join(base, 'sign-ins') }, encoding: 'utf8' })
  assert.match(claudeModels, /claude-/)
  const piVer = execFileSync(join(base, 'program/blank/mac/bin/pi'), ['--version'], { env, encoding: 'utf8' }).trim()
  assert.ok(piVer.length > 0, 'installed pi --version works')

  // 4. Verify real Claude Code binary downloads with lockfile integrity check, and all 3 sign-ins begin and hand off OAuth URLs!
  console.log('STEP 4: fetch claude + sign-ins')
  const fetchRes = spawnSync('/bin/bash', [join(base, 'program/blank/linux/claude/fetch.sh')], {
    encoding: 'utf8',
    env: { ...env, PATH: join(base, 'program/node/bin') + ':' + env.PATH, BLANK_APP: join(base, 'program/blank/linux'), PI_CLAUDE_CODE_COMMAND: join(base, 'claude/claude') },
    timeout: 300000,
  })
  assert.equal(fetchRes.status, 0, fetchRes.stdout + '\n' + fetchRes.stderr)
  const claudeVer = execFileSync(join(base, 'claude/claude'), ['--version'], { env, encoding: 'utf8' }).trim()
  assert.ok(claudeVer.length > 0, 'downloaded claude binary runs')

  const waitForUrl = async (pattern, label) => {
    for (let i = 0; i < 150; i++) {
      if (existsSync(openedLog)) {
        const text = readFileSync(openedLog, 'utf8')
        const line = text.split('\n').find(l => pattern.test(l))
        if (line) return line
      }
      await new Promise(r => setTimeout(r, 200))
    }
    const got = existsSync(openedLog) ? readFileSync(openedLog, 'utf8') : '(empty)'
    throw Error(`Timed out waiting for ${label} OAuth URL. Opened log:\n${got}`)
  }

  for (const [id, pattern] of [
    ['claude-code', /^https:\/\/(claude\.(?:ai|com)|platform\.claude\.com)\//],
    ['openai-codex', /^https:\/\/auth\.openai\.com\//],
  ]) {
    writeFileSync(openedLog, '')
    console.log('STEP 4b: starting sign-in', id)
    const res = await fetch(`http://127.0.0.1:${port}/onboarding/sign-in`, {
      method: 'POST',
      headers: { cookie, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ id }),
    })
    assert.equal(res.status, 200)
    const url = await waitForUrl(pattern, id)
    console.log(`SIGN-IN STARTED [${id}]: ${new URL(url).origin}${new URL(url).pathname}`)
  }

  // 5. Run installer a second time: repairs missing CLI without starting a second blank or losing data.
  console.log('STEP 5: repair on second run')
  const pid1 = Number(readFileSync(join(base, 'pid'), 'utf8').trim())
  writeFileSync(join(home, 'threads/one/log.jsonl'), '{"live":"keep"}\n')
  rmSync(cli)
  const repair = spawnSync('/bin/bash', [join(stage, 'install.sh')], { encoding: 'utf8', env, input: '', timeout: 60000 })
  assert.equal(repair.status, 0, repair.stdout + '\n' + repair.stderr)
  assert.ok(existsSync(cli))
  assert.equal(Number(readFileSync(join(base, 'pid'), 'utf8').trim()), pid1)
  assert.equal(readFileSync(join(home, 'threads/one/log.jsonl'), 'utf8'), '{"live":"keep"}\n')

  // 6. Uninstall cleanly.
  console.log('STEP 6: uninstall')
  const uninst = spawnSync(cli, ['uninstall', '--conversation-too'], { encoding: 'utf8', env, input: '', timeout: 30000 })
  assert.equal(uninst.status, 0, uninst.stdout + '\n' + uninst.stderr)
  assert.throws(() => process.kill(pid1, 0))
  assert.ok(!existsSync(base))
  assert.ok(!existsSync(home))
  console.log(`LIVE SUMMARY: node=v24.24.0 pi=${piVer} claude=${claudeVer} port=${port}`)
  } catch (err) {
    const blog = join(base, 'logs/blank.log')
    if (existsSync(blog)) console.error('--- blank.log ---\n' + readFileSync(blog, 'utf8').slice(-2000))
    throw err
  }
})
