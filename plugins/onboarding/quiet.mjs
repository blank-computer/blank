// Signing in without a Terminal window. Each provider's own sign-in runs quietly and opens the browser itself. Claude Code
// and the standalone Antigravity CLI (`agy`) are fetched first if not there yet. Pi and `agy` insist on a terminal, so
// `script` gives them one nobody sees; where that fails at once, the Terminal window opens after all. The page hears only
// which one and how far: never the link, a code or anything that was printed.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const LONGEST = 15 * 60_000, AT_ONCE = 4000
// Node hands a child a socket, and the Mac's script refuses that and a named pipe alike (both are sockets to it). An ordinary
// pipe that says nothing and stays open is taken there; the sleep that holds it ends by itself. On Linux a named pipe held open
// at both ends needs no second process: script there waits for every child it has, and would not end with one beside it.
const PIPE = 'd=$(mktemp -d) && mkfifo "$d/in" && exec 0<>"$d/in" && rm -rf "$d" && '
export const hiddenOn = (platform, ...args) => ['/bin/bash','-c',platform === 'darwin' ? `exec /usr/bin/script -q /dev/null "$@" < <(exec sleep ${LONGEST / 1000})` : PIPE + 'exec script -qec "$*" /dev/null','script',...args]
export const hidden = (...args) => hiddenOn(process.platform,...args)
const AGY_PATH = 'export PATH="$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Antigravity.app/Contents/Resources/app/bin:$PATH"'
const ways = env => ({
  'claude-code':{first:['/bin/bash',join(env.BLANK_APP ?? '','claude/fetch.sh')],login:[env.PI_CLAUDE_CODE_COMMAND,'auth','login'],env:{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR}},
  'openai-codex':{login:hidden('pi','auth','login','openai-codex'),window:true},
  google:{
    first:['/bin/bash','-c',`${AGY_PATH}; command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash`],
    login:['/bin/bash','-c',`${AGY_PATH}; exec agy login`],
    window:true,
  },
})
export function quietSignIn({ env = process.env, terminal = async () => { throw Error('No window') }, on = ways(env), onDone = () => {}, longest = LONGEST, atOnce = AT_ONCE } = {}) {
  let id = null, at = 'none', child = null, turn = 0
  process.once('exit',() => child?.kill())
  // The old one has to be gone before the next begins: they listen at the same address.
  const stop = async () => {
    const it = child
    if (!it || it.exitCode !== null || it.signalCode !== null) return
    await new Promise(done => { const hard = setTimeout(() => it.kill('SIGKILL'),2000); it.once('exit',() => { clearTimeout(hard); done() }); it.kill() })
  }
  const run = ([command,...args], more) => new Promise(done => {
    // Its input stays open and empty: closed, the sign-in would take that for an answer.
    const it = child = spawn(command,args,{cwd:env.BLANK_HOME,env:{TERM:'xterm-256color',...env,...more},stdio:['pipe','ignore','ignore']})
    const timer = setTimeout(() => it.kill(),longest)
    // An open sign-in never keeps blank from stopping; as blank ends, it ends too.
    timer.unref(); it.unref(); it.stdin.on('error',() => {}); it.stdin.unref?.()
    const end = code => { clearTimeout(timer); if (child === it) child = null; done(code === 0) }
    it.once('error',() => end(1)); it.once('exit',end)
  })
  return {
    has: which => Object.hasOwn(on,which),
    state: () => ({id,at}),
    // Asked again it begins anew, which opens the browser again. A download already on its way goes on.
    start(which) {
      if (id === which && at === 'fetching') return
      const mine = ++turn, way = on[which], say = now => { if (mine === turn) at = now }
      id = which; at = way.first ? 'fetching' : 'browser'
      void (async () => {
        try {
          await stop()
          if (mine !== turn) return
          if (way.env?.CLAUDE_CONFIG_DIR) mkdirSync(way.env.CLAUDE_CONFIG_DIR,{recursive:true,mode:0o700})
          if (way.first && !await run(way.first,{})) return say('offline')
          if (mine !== turn) return
          say('browser')
          const began = Date.now(), done = await run(way.login,way.env)
          if (mine !== turn) return
          if (!done && way.window && Date.now() - began < atOnce) { await terminal(which); return say('window') }
          say(done ? 'done' : 'ended')
          if (done) onDone(which)
        } catch { say('ended') }
      })()
    },
  }
}
