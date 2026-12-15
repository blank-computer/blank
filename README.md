<p align="left">
  <img src="brand/mark.svg" width="44" height="44" alt="imperfect">
</p>

# imperfect

**One home for all your coding agents—on your own computer, from your desk and your phone.**

Run [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), [Grok Build](https://x.ai/cli), and [Antigravity](https://antigravity.google/docs/getting-started/) side by side using your own subscriptions. Talk to your computer away from your desk, see what agents build instead of reading walls of terminal logs, and keep one shared memory across every lab—in plain files on your own disk.

No account. No cloud of ours. No frontend build step. Website: [imperfect.computer](https://imperfect.computer).

![imperfect on desk and phone](brand/preview.png)

## Install

Runs on **macOS** and **Linux** (x64 or arm64). On **Windows** it runs inside WSL 2. imperfect starts itself at login only when WSL has systemd turned on. Your phone connects to that computer. It does not run imperfect itself.

### Let your agent set it up (flat-pack)

If you already use Claude Code, Codex, Grok Build or Antigravity, paste this into it:

```text
Set up imperfect for me from https://github.com/imperfect-computer/imperfect (the "distribution" branch).
Read README.md and install.sh first, tell me in a few lines what install.sh will change on this computer, then run it.
Do not handle my passwords or sign in for me. Then ask me what I want to call my system and help me make or choose
its icon (README: "Make it yours"). Finish with the local link it prints and which optional steps in
"Getting started" are worth doing here.
```

The agent runs the same installer you could run yourself. Sign-in for each agent harness stays with you.

### Or run the installer yourself

```sh
curl -fsSL https://imperfect.computer/install.sh | sh
```

Installs into `~/imperfect`, installs Node.js 22 under `~/.imperfect/node` if needed, starts the server at login (`launchd` or `systemd`), and prints your private local link (`http://127.0.0.1:5070/#<secret>`). Run the same command to update. Updates follow the `distribution` branch only and never move an install onto other branches.

## Why imperfect

- **Every lab, unmodified.** Drives each official runtime directly (including Antigravity over the Agent Client Protocol). Sign in through each harness's own flow—imperfect never reads or stores your credentials.
- **Built for leaving your desk.** Pair your phone privately over Tailscale, speak with optional offline speech-to-text (local Parakeet model, no cloud transcription), and get pinged only when an agent needs you.
- **A few tools, not a wall of logs.** Every agent gets `show` (put a file, image, video, or page in front of you), `ask` (leave a question and keep working), `notify` (reach your phone), `browser` (drive a real browser window you can watch), and `title` (name the thread).
- **Switch agents mid-thread.** Start a thread with one lab and continue it with another. The new agent picks up the conversation.
- **One memory across every lab.** No lossy summaries, no brittle extraction pipeline, no vendor lock-in. Every word you send, every final reply, every `ask`, and every `show`n artifact is stored verbatim in plain files on your machine (`~/.imperfect/v2`). Any agent queries that ground truth on the fly and discards its working notes when done. Your newest word always wins.

## Make it yours

It starts as **Your system** with a blank tile for an icon. Name it and give it an icon under **Settings → Look**, or let an agent do it: the name lives in `~/.imperfect/v2/name`, and the icon is a square `~/.imperfect/v2/icon.png` (or `icon.svg`). They appear outside the app (the browser tab, the installed web app and its home-screen icon); inside, there is no logo or name. A theme is `~/.imperfect/v2/theme.css`, loaded after the built-in styles, so it can override colours like `:root { --ground: #E8E4DC; --accent: #2B6CB0; }`. Ask your agent for one. These files are yours, outside the code, so updates never touch them. The Android app's launcher icon and name stay a plain tile and "Your system".

## Getting started

1. **Open imperfect** via the local link printed by `install.sh` (or run the Electron desk app with `cd ~/imperfect/shell/desk && npm install && npm start`).
2. **Sign in to at least one agent** on the opening screen—Claude Code, Codex, Grok Build, or Antigravity—using your own subscription.
3. **Press Continue.** Your first agent opens a **Welcome** thread, asks what to call your system, offers to help with its icon, and helps set up optional extras: offline speech-to-text (~480 MB downloaded into `~/.imperfect/models/`), the desk app, phone pairing, or additional harnesses.

### Switch agents in a thread

Between turns, open **⋯ → Switch agent** in a thread and pick another harness you are signed in to. What carries over, and what doesn't:

- Your next message gives the new agent up to the latest 48,000 characters of the conversation as plain text: your words, its replies, open questions, and the paths of files that were shared or shown. Recognisable keys and passwords are masked. Older history stays on disk and the new agent is told how to search it.
- The new agent starts a fresh session with its own provider. The previous agent's private reasoning, tool calls in progress, session memory and credentials stay behind, so the new agent may need to re-read files or re-check work.
- That conversation text goes to the new provider and falls under its terms. Don't switch a thread with material you don't want sent there.
- Switching is refused while a turn is running or the harness is waiting on a permission prompt. Finish, answer or stop it first. Questions an agent left with `ask` carry over. Model, effort and fast settings reset to the new harness's defaults.
- To change models within the same harness, use **Model** in the same sheet instead.

### Use it from your phone

Install [Tailscale](https://tailscale.com) on your computer and phone, then expose your local server privately over HTTPS:

```sh
tailscale serve --bg http://127.0.0.1:5070
```

Open **Settings → Pair your phone** to grab your private pairing link:

- **Android:** download [`imperfect-android.apk`](https://github.com/imperfect-computer/imperfect/releases/latest/download/imperfect-android.apk), install it, and paste your pairing link.
- **iPhone:** open your pairing link in Safari (a native iOS app is planned—see [shell/ios/README.md](shell/ios/README.md) if you want to help build it).

## Ground-truth memory

Hand-crafted memory systems—custom extraction pipelines, lossy summaries, proprietary schemas—bake in today's limits and quietly drift from what you actually said as models improve.

imperfect keeps **ground truth**, verbatim, in `~/.imperfect/v2`:

- `threads/` — every thread's log, uploads, and kept `shown/` artifacts (copied in so they stay durable even if a working folder moves). Ephemeral tool-call exhaust is left out.
- `record/` — optional imported conversation history.
- `apps.json` and `prompt.md` — your Apps drawer entries and standing instructions appended to every agent.

Every agent queries the record directly with `search.mjs`:

```sh
node ~/imperfect/search.mjs <words…>        # your words first, then shown artifacts and agents', newest first
node ~/imperfect/search.mjs --thread <id>   # one thread's clean ground truth
node ~/imperfect/search.mjs --since 7d      # chronological ground truth (24h, 7d, 2w, or YYYY-MM-DD; optional --until)
```

## How it is laid out

Small, plain ES modules, zero frontend build step:

```text
server.mjs       serves the page and relays between windows and threads (127.0.0.1:5070)
thread.mjs       one thread: runs a harness, writes its log, answers on a socket
harness/         one adapter per harness, one contract (Grok Build and Antigravity share acp.mjs)
tools/mcp.mjs    the kernel tools every agent gets: show, ask, notify, browser, title
outside.mjs      imperfect as an MCP server (/mcp), for agents elsewhere
search.mjs       ground-truth memory: keyword search, --thread <id>, --since/--until
prompt.md        what every agent is told
page/            the web UI, plain ES modules, no build step (browse.js handles the agent's browser)
voice/           optional local speech to text (Parakeet via sherpa-onnx)
shell/desk       the desk app (Electron)
shell/android    the Android app; its APK is on each release
shell/ios        the iPhone app (planned)
test/            npm test (65+ fast offline tests, no live harness needed)
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
