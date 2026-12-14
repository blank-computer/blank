<p align="left">
  <img src="brand/mark.svg" width="44" height="44" alt="imperfect">
</p>

# imperfect

**One home for all your coding agents—on your own computer, from your desk and your phone.**

Run [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), [Grok Build](https://x.ai/cli), and [Antigravity](https://antigravity.google/docs/getting-started/) side by side using your own subscriptions. Talk to your computer away from your desk, see what agents build instead of reading walls of terminal logs, and keep one shared memory across every lab—in plain files on your own disk.

No account. No cloud of ours. No frontend build step. Website: [imperfect.computer](https://imperfect.computer).

![imperfect on desk and phone](brand/preview.png)

## Install

macOS, Linux, or Windows (WSL):

```sh
curl -fsSL https://imperfect.computer/install.sh | sh
```

Installs into `~/imperfect`, installs Node.js 22 if needed, starts the server at login (`launchd` or `systemd`), and prints your private local link (`http://127.0.0.1:5070/#<secret>`). Run the same command to update.

## Why imperfect

- **Every lab, unmodified.** Drives each official runtime directly (including Antigravity over the Agent Client Protocol). Sign in through each harness's own flow—imperfect never reads or stores your credentials.
- **Built for leaving your desk.** Pair your phone privately over Tailscale, speak with optional offline speech-to-text (local Parakeet model, no cloud transcription), and get pinged only when an agent needs you.
- **Shared tools.** Every agent gets `show` (put a file, image, video, or page in front of you), `ask` (leave a question and keep working), `notify` (reach your phone), `browser` (drive a real browser window you can watch), and `title` (name the conversation).
- **One memory across every lab.** No lossy summaries, no brittle extraction pipeline, no vendor lock-in. Every word you send, every final reply, every `ask`, and every `show`n artifact is stored verbatim in plain files on your machine (`~/.imperfect/v2`). Any agent queries that ground truth on the fly and discards its working notes when done. Your newest word always wins.

## Main

Type or speak directly on the dashboard. Main keeps one conversation across your devices, alongside live work, decisions, interruptions and changes since this device’s previous visit. **Threads** opens the other conversations. Main starts with the last harness selected on that device when available. The plus button still opens an independent thread.

Main can use `threads` to check activity, `read` to recover a conversation, and `delegate` to start or continue its own child threads. Children appear with ↳ and keep their own logs, files and questions. A new child inherits Main’s working directory and permission mode. A long delegation returns its thread id after 40 seconds so Main can check progress. The dashboard remains available while children work.

Choose **Main → Switch agent** on the dashboard or **⋯ → Switch agent** in another thread between turns. The next message sends the selected provider up to 48,000 recent characters of conversation, including referenced file paths, plus open questions and, for Main, recent child status. Earlier history remains on disk and can be retrieved. A switch starts a fresh provider session. Private reasoning, running tool calls and provider credentials stay with the original runtime. Use **Model** for another model within a harness.

To choose a default implementation worker independently of Main, put `{"harness":"claude","model":"claude-opus-5-5"}` in `worker.json` in the data folder. Explicit harness choices take priority.

**Creations** opens local files shown in conversations and links back to their source threads. An optional `creations.json` list adds collections of local media. Each entry has a title, account, date and an array of absolute paths in `files`, with optional group and poster. The menu beside it asks Main for an activity overview, examples of your creative preferences, or an opportunity to reuse work. These run on demand.

An optional `inbox.json` with an HTTPS `url` adds Inbox to the dashboard. The local command `~/.local/bin/mail summary` can supply JSON with an unread count in `unread` and an array of unread headers in `latest` (from, subject and date in milliseconds). Paired devices see the newest unread header. Opening the inbox uses the mail site’s own sign-in and reply controls.

## Getting started

1. **Open imperfect** via the local link printed by `install.sh` (or run the Electron desk app with `cd ~/imperfect/shell/desk && npm install && npm start`).
2. **Sign in to at least one agent** on the opening screen—Claude Code, Codex, Grok Build, or Antigravity—using your own subscription.
3. **Press Continue.** Your first agent opens a **Welcome to imperfect** thread to demonstrate `show` and `ask` and help set up optional extras: offline speech-to-text (~480 MB downloaded into `~/.imperfect/models/`), the desk app, phone pairing, or additional harnesses.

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
tools/mcp.mjs    the four kernel tools every agent gets: show, ask, notify, browser
outside.mjs      imperfect as an MCP server (/mcp), for agents elsewhere
search.mjs       ground-truth memory: keyword search, --thread <id>, --since/--until
prompt.md        what every agent is told
page/            the web UI, plain ES modules, no build step (browse.js handles the agent's browser)
voice/           optional local speech to text (Parakeet via sherpa-onnx)
shell/desk       the desk app (Electron)
shell/android    the Android app; its APK is on each release
shell/ios        the iPhone app (planned)
test/            npm test (55+ fast offline tests, no live harness needed)
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
