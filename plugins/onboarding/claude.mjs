// Signing in to Claude without a Terminal: Claude Code is fetched if it is not there yet, then its own sign-in runs quietly
// and opens the browser itself. The page hears only how far it is: never the link, a code or anything Claude Code printed.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const LONGEST = 15 * 60_000
export function claudeSignIn({ env = process.env, fetcher = ['/bin/bash',join(env.BLANK_APP ?? '','claude/fetch.sh')], login = [env.PI_CLAUDE_CODE_COMMAND,'auth','login'], longest = LONGEST } = {}) {
  let at = 'none', child = null, turn = 0
  const stop = () => { child?.kill(); child = null }
  process.once('exit',stop)
  const run = ([command,...args], mine, more) => new Promise(done => {
    // Its input stays open and empty: closed, the sign-in would take that for an answer.
    const it = child = spawn(command,args,{cwd:env.BLANK_HOME,env:{...env,...more},stdio:['pipe','ignore','ignore']})
    const timer = setTimeout(() => it.kill(),longest)
    // An open sign-in never keeps blank from stopping; as blank ends, it ends too.
    timer.unref(); it.unref(); it.stdin.unref?.()
    const end = code => { clearTimeout(timer); if (mine === turn) child = null; done(code === 0) }
    it.once('error',() => end(1)); it.once('exit',end)
  })
  return {
    state: () => at,
    // Asked again it begins anew, which opens the browser again. A download already on its way goes on.
    start() {
      if (at === 'fetching') return
      const mine = ++turn
      stop()
      at = 'fetching'
      void (async () => {
        try {
          mkdirSync(env.PI_CLAUDE_CODE_CONFIG_DIR,{recursive:true,mode:0o700})
          const here = await run(fetcher,mine,{})
          if (mine !== turn) return
          if (!here) { at = 'offline'; return }
          at = 'browser'
          const done = await run(login,mine,{CLAUDE_CONFIG_DIR:env.PI_CLAUDE_CODE_CONFIG_DIR})
          if (mine === turn) at = done ? 'done' : 'ended'
        } catch { if (mine === turn) at = 'ended' }
      })()
    },
  }
}
