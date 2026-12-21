<p align="left">
  <img src="brand/mark.svg" width="44" height="44" alt="blank">
</p>

# blank

[![check](https://github.com/blank-computer/blank/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/blank-computer/blank/actions/workflows/check.yml) [![MIT license](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)

**Every harness. One malleable interface.**

**blank is an open-source meta harness: one malleable interface for [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex) and [Antigravity](https://antigravity.google/docs/getting-started/) (plus any custom ACP harness), running on your own computer, used from your desk and your phone, with one memory across all of them.**

Most apps are set in concrete. You adapt to them. blank is made of clay. It adapts to you: every AI harness plugs in underneath, your own words sit in plain files on your disk, and you can reshape the interface or build new tools just by talking to it.

```sh
curl -fsSL https://blank.computer/install | sh
```

Or hand this repository to the agent you already use: [paste one prompt](#or-let-your-agent-set-it-up) into Claude Code, Codex or Antigravity and let it assemble blank like flat-pack furniture. Everything you need is listed up front under [What you need](#what-you-need) so there are no surprises later.

Free, MIT licensed, no account, no cloud of ours, no frontend build step. Website: [blank.computer](https://blank.computer) · [What is a meta harness?](https://blank.computer/meta-harness)

## Why blank

- **One memory that belongs to no harness.** Every thread's conversation is kept verbatim as local JSONL in `~/.blank`: what you send, each agent's replies, its `ask`s, and copies of the files it `show`s you. Tool calls and their output are not kept. A disposable SQLite FTS5 index accelerates keyword and chronological search (`node ~/blank/search.mjs` and the `memory_search` tool) and can be deleted and rebuilt from the JSONL files at any time. No summaries, no embeddings, no vendor's session store: switch labs, or stop using blank, and the memory stays readable.
- **One shared MCP hub (`~/.blank/mcp.json`).** Configure an MCP server once and share it across Claude Code, Codex, and Antigravity through `mcp-hub.mjs` instead of duplicating configs and processes per harness.
- **Make it yours without forking.** Say what you want changed and the agent you are talking to writes it into your own files, outside the code, where updates never touch them:
  - the system's name and icon (`name`, `icon.png` or `icon.svg`)
  - a theme (`theme.css`, loaded after the built-in styles, so it can restyle any part of the interface)
  - your own Apps: web pages and programs in the Apps drawer (`apps.json`)
  - your standing instructions to every agent (`prompt.md`)
  - the interface itself (`page/`: your own version of any page file, or files only you have)
  - plugins (`plugins/`: your own server routes, tools for agents, and words for the threads you choose)

  You keep taking updates and keep your changes. The code itself is small plain ES modules with no build step, so an agent can read the whole thing.
- **Phone, desk, and voice as equals.** The same threads and the same interface on both: a web page, an Electron desk app and an Android app, all talking to the server on your computer privately over Tailscale. Optional offline dictation runs on your computer.
- **Each lab's own runtime, signed in with your own account.** blank drives the official harnesses: Claude Code through Anthropic's official Agent SDK, Codex through `codex app-server`, and Antigravity over the Agent Client Protocol — plus any declarative ACP CLI in `~/.blank/harnesses.json`. You sign in through each harness's own flow; blank never reads or stores a credential.
- **Usage limits in one place.** Each signed-in harness's own usage windows (5-hour, weekly and the like, as the harness reports them) and plan, side by side.
- **Switch labs mid-thread.** Continue a thread with another harness; the new agent receives up to the latest 48,000 characters of the conversation and is told how to search the rest (see [what carries over](#switch-agents-in-a-thread)).
- **A few tools, not a wall of logs.** Every agent gets `show` (put a file, picture, video or page in front of you), `ask` (leave a question and keep working), `notify` (reach your phone), `browser` (work a real browser window you can watch), `title`, and `thread_list` / `thread_read` / `thread_message` (coordinate across your threads).

## How it compares

There are many good tools for running coding agents; [awesome-agent-orchestrators](https://github.com/andyrewlee/awesome-agent-orchestrators) lists dozens. Briefly and fairly:

- **[T3 Code](https://github.com/pingdotgg/t3code)** is a polished control surface for coding agents on web, desktop and mobile, and supports more harnesses than blank (Cursor and OpenCode too). Choose it if you want a dedicated coding GUI across the most harnesses. blank is narrower in harnesses and broader in purpose: a personal system for any work, not only code, built around one verbatim memory you own and an interface you reshape by asking.
- **[Happier](https://github.com/happier-dev/happier), [Happy](https://github.com/slopus/happy), [Gerdr](https://github.com/gerdr-dev/gerdr)** and similar apps reach agents on your machines from phone, desktop and web, some with end-to-end encryption or chat integrations. blank keeps everything on your computer and your tailnet, with no relay of ours, and adds the shared ground-truth memory.
- **Terminal multiplexers and worktree runners** (claude-squad, herdr and the like) are the better fit for many parallel agents on git branches with diff review. blank has no worktree manager or diff view; it is one conversation per thread.
- **Editor integrations** (Zed via ACP, GitHub Agent HQ) put agents inside an editor or a forge. blank sits outside any editor, on your whole computer.

What blank does not do yet: no native iPhone app (Safari works, with a home-screen icon), no Cursor or OpenCode harness, no team or multi-user mode (it is built for one person), no hosted version.

## What you need

The whole flat-pack checklist before you start. Only the first two lines are required; the rest depend on what you want to use.

- **A computer:** macOS, Linux, or Windows inside WSL 2 (x64 or arm64; autostart on WSL needs systemd turned on). Your computer runs blank and has to stay awake while you use it from your phone.
- **Your own AI subscription or provider:** at least one of Claude Code, Codex or Antigravity, signed in by you.
- **Phone access (Android and iPhone):** a free [Tailscale](https://tailscale.com) account on both your computer and your phone, with HTTPS turned on (`tailscale serve`). See [Use it from your phone](#use-it-from-your-phone).
- **Android:** use the prebuilt APK from [GitHub Releases](https://github.com/blank-computer/blank/releases/latest), or have your agent build `shell/android` with your own name and icon.
- **iPhone:** works today in Safari over Tailscale (use Share, then **Add to Home Screen**; no background push notifications yet). Building a native iOS app from [shell/ios/README.md](shell/ios/README.md) requires a Mac with Xcode and a paid Apple Developer account (US$99/yr) for background notifications (APNs) and builds that do not expire every 7 days.
- **Optional extras:** local offline speech-to-text (`ffmpeg` plus a ~480 MB model download) and the Electron desk app (`shell/desk`).

## Install

Two ways, same installer.

### Run it yourself

```sh
curl -fsSL https://blank.computer/install | sh
```

Prefer to read it first? `curl -fsSL https://blank.computer/install.sh -o install.sh`, read `install.sh`, then `sh install.sh`.

Installs into `~/blank`, installs Node.js 22 under `~/.blank/node` if needed, starts the server at login (`launchd` or `systemd`), and prints your private local link (`http://127.0.0.1:5070/#<secret>`). Run the same command to update. Updates follow the `main` branch. What you changed lives in your data folder, so an update never refuses to run because of it and never overwrites it.

### Or let your agent set it up

If you already use Claude Code, Codex, Antigravity, Cursor, or OpenCode, paste this into it:

```text
Read https://raw.githubusercontent.com/blank-computer/blank/main/INSTALL.md — don't change anything on my computer yet. Just tell me what blank is, what it will install, and ask if I'm ready.
```

Your existing agent runs the installer, offers to unify your past sessions into `record/` (including converting history from other tools you use), sets up your name, icon, colours, voice, and phone if you want them, and hands you the ready link. Sign-in for each agent harness stays with you.

## Security & privacy

- **New threads start in automatic mode:** agents run commands and edit files on your computer without asking first. To have a thread ask, open **⋯** in the thread and set **Mode** to **Asks before acting**.
- **Local-only by default — never exposed to the internet.** blank listens on `127.0.0.1` inside your own computer, so nobody on the internet or your Wi-Fi can reach it. The desktop app reads your private pairing key directly from `~/.blank/secret`. If you later pair a phone over Tailscale, only devices logged into your own private tailnet *with* that pairing key can connect.
- **Masking is best-effort.** When a thread switches harness, recognisable keys and passwords are masked in the history passed on, but not every secret is recognisable.
- **Providers receive what you send them.** Each lab gets the conversation you have with its agent (and, after a switch, the history passed on) under its own terms.
- **Your memory is plain files on one disk.** Back up `~/.blank`; nothing of yours is kept anywhere else.

## Make it yours

It starts as **blank** with an outline tile for an icon. Name it and give it an icon by asking your agent: the name lives in `~/.blank/name`, and the icon is a square `~/.blank/icon.png` (or `icon.svg`). They appear outside the app (the browser tab, the installed web app and its home-screen icon); inside, there is no logo or name. A theme is `~/.blank/theme.css`, loaded after the built-in styles, so it can override colours like `:root { --ground: #E8E4DC; --accent: #2B6CB0; }`. Ask your agent for one. These files are yours, outside the code, so updates never touch them. The prebuilt Android APK keeps a plain tile and "blank", unless you have your agent build `shell/android` with your own name and icon.

**The interface itself.** Anything deeper than a theme goes in `~/.blank/page/`. A file there is served instead of blank's own page file of the same name (copy the core file, edit the copy), and a file only you have is served too, so a small module of your own often does it. Nobody edits the code folder, so there is no fork. When an update changes a core file you have your own version of, yours keeps running, the dashboard says so, and your next agent is handed the upstream diff to merge into yours. Edits found in the code folder's `page/` are moved into yours by `install.sh` rather than stopping the update. Page files are served before pairing, like blank's own: put nothing private in them.

## Plugins

What the page alone cannot do goes in a plugin: a folder in `~/.blank/plugins/<name>/` with one file, `plugin.mjs`. A plugin can:

- add routes to the server, always behind the pairing secret
- give agents new tools, in the threads it chooses
- put words before every message of the threads it chooses (a standing role, a house style)
- hear every event of every thread, and keep something of its own in a thread's summary
- ship its own page files, through the same `page/` layer
- start and stop something that runs by itself

Updates never touch a plugin. If a plugin fails to load, blank skips it, shows the error on your dashboard, and keeps everything else running. `node ~/blank/tools/plugins.mjs` lists them, reloads them without a restart (no conversation ends), and turns one off or on.

Sharing is the folder: put it in a git repository and anyone can `node ~/blank/tools/plugins.mjs install <address>`. It arrives **disabled**, because a plugin is code that runs as you, with everything you can reach: read it, or have an agent read it to you, then enable it.

[PLUGINS.md](PLUGINS.md) is the whole API, [`examples/plugins/hello`](examples/plugins/hello) is a whole plugin in thirty lines. Or just ask the agent you are talking to: every agent is told where plugins live and how they are written.

## Direction

**Settings → State** switches between native threads (off) and one **Pi Durable** conversation (on). No extra model runs when you flip the switch. On the first message back, Pi receives a short index of changed top-level threads, not their transcripts. It can look up relevant history with the memory tools. Starting fresh discards the pending catch-up.

Pi uses the installed Pi CLI for sign-in, not as a second conversation engine. Its SQLite stores live in `~/.blank/pi-durable/`. On first use, an existing Pi thread imports its active branch, context edits and index without modifying the old session file. CLI-only extensions are not loaded by Durable.

Every Pi session includes the **State workbench**. A small meter tells the model how full its context is. It can set aside completed turns or tool results and recover the originals from the current branch. In State mode you can also ask the main thread to switch to a connected model and continue with the same working context. See [model handoffs](DIRECTION.md#trying-a-handoff) and [checking recall](MEMORY.md).

## Getting started

1. **Open blank** via the local link printed by `install.sh` (or run the Electron desk app with `cd ~/blank/shell/desk && npm install && npm start`).
2. **Sign in to at least one agent** on the opening screen (Claude Code, Codex or Antigravity), using your own account or API key.
3. **Press Continue.** Your first agent opens a **Welcome** thread, asks what to call your system, offers to help with its icon, and helps set up optional extras: offline speech-to-text (~480 MB downloaded into `~/.blank/models/`), the desk app, phone pairing, or additional harnesses.

### Switch agents in a thread

Between turns, open **⋯ → Switch agent** in a thread and pick another harness you are signed in to. What carries over, and what doesn't:

- Your next message gives the new agent up to the latest 48,000 characters of the conversation as plain text: your words, its replies, open questions, and the paths of files that were shared or shown. Recognisable keys and passwords are masked. Older history stays on disk and the new agent is told how to search it.
- The new agent starts a fresh session with its own provider. The previous agent's private reasoning, tool calls in progress, session memory and credentials stay behind, so the new agent may need to re-read files or re-check work.
- That conversation text goes to the new provider and falls under its terms. Don't switch a thread with material you don't want sent there.
- Switching is refused while a turn is running or the harness is waiting on a permission prompt. Finish, answer or stop it first. Questions an agent left with `ask` carry over. Model, effort and fast settings reset to the new harness's defaults.
- To change models within the same harness, use **Model** in the same sheet instead.

### Use it from your phone

Android and iPhone both connect over your private [Tailscale](https://tailscale.com) network (a free account works). Install Tailscale on your computer and phone, then expose your local server over HTTPS:

```sh
tailscale serve --bg http://127.0.0.1:5070
```

Open **Settings → Pair your phone** to copy your private pairing link:

- **Android:** install [`blank-android.apk`](https://github.com/blank-computer/blank/releases/latest/download/blank-android.apk) and paste your pairing link, or ask your agent to build `shell/android` with your own name and icon.
- **iPhone:** open your pairing link in Safari, tap Share, and choose **Add to Home Screen**. For a native iOS app with background notifications, see [shell/ios/README.md](shell/ios/README.md) (requires a Mac with Xcode and a paid US$99/yr Apple Developer account).

## Ground-truth memory

Hand-crafted memory systems (custom extraction pipelines, lossy summaries, proprietary schemas) bake in today's limits and quietly drift from what you actually said as models improve.

blank keeps **ground truth**, verbatim, in `~/.blank`:

- `threads/`: every thread's log, uploads, and kept `shown/` artifacts (copied in so they stay durable even if a working folder moves). Ephemeral tool-call exhaust is left out.
- `record/`: optional imported conversation history (`node ~/blank/import.mjs --dry-run` previews local Claude Code, Codex, Antigravity, and Pi sessions; `node ~/blank/import.mjs` brings them in; `node ~/blank/import.mjs --help` shows the 3-line JSONL shape for importing any other harness such as OpenCode or Cursor).
- `apps.json` and `prompt.md`: your Apps drawer entries and standing instructions appended to every agent.

Every agent queries the record directly with `search.mjs`:

```sh
node ~/blank/search.mjs <words…>        # your words first, then shown artifacts and agents', newest first
node ~/blank/search.mjs --thread <id>   # one thread's clean ground truth
node ~/blank/search.mjs --since 7d      # chronological ground truth (24h, 7d, 2w, or YYYY-MM-DD; optional --until)
```

## How it is laid out

Small, plain ES modules, zero frontend build step:

```text
server.mjs       serves the page and relays between windows and threads (127.0.0.1:5070)
thread.mjs       one thread: runs a harness, writes its log, answers on a socket
harness/         one adapter per harness (claude, codex, antigravity/ACP, pi/RPC, custom ACP registry)
memory.mjs       disposable SQLite FTS5 cache over verbatim JSONL ground truth
mcp-hub.mjs      shared MCP hub translating ~/.blank/mcp.json across every harness
tools/mcp.mjs    the kernel tools every agent gets: show, ask, notify, browser, title, memory_search, thread_*
plugins.mjs      loads your plugins (PLUGINS.md; tools/plugins.mjs lists, reloads, installs them)
outside.mjs      blank as an MCP server (/mcp), for agents elsewhere
search.mjs       ground-truth memory CLI: keyword search, --thread <id>, --since/--until
prompt.md        what every agent is told
page/            the web UI, plain ES modules, no build step (browse.js handles the agent's browser;
                 diagram.js draws a reply's ```diagram blocks, see DIAGRAMS.md)
voice/           optional local speech to text (Parakeet via sherpa-onnx)
shell/desk       the desk app (Electron)
shell/android    the Android app; its APK is on each release
shell/ios        the iPhone app (planned)
examples/        opt-in plugins to copy (examples/plugins/hello)
DIRECTION.md     where blank is heading (Pi single-harness + experimental State)
test/            npm test (fast offline tests, no live harness needed)
```

## Built by

Built by **Noah** ([@noahtheknown](https://github.com/noahtheknown) · [X](https://x.com/noahtheknown) · [Instagram](https://instagram.com/noahtheknown)) in Melbourne, Australia — [blank.computer/noah](https://blank.computer/noah) · `noah@blank.computer`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
