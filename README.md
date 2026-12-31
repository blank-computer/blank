# blank

A personal AI assistant on your own computer. One conversation, whichever model is answering.

## On a Mac or Linux

On a Mac with Apple silicon (M or A chip), or 64-bit Linux (x86_64 or arm64, glibc), paste this into a terminal:

```sh
curl -fsSL blank.computer/install | bash
```

A minute or so later blank opens — in its own window on a Mac, or in your browser on Linux (printing a private link if there is no screen). It needs no admin rights, no Homebrew, and no sudo.

From there, onboarding walks you through:

1. **Choose what thinks first in blank:** Claude, ChatGPT, or Gemini. Existing logins on your computer are detected automatically (`• Signed in`); you can also switch models or connect MCP tools anytime after you’re in.
   - The Claude provider ships with blank; Claude Code itself (about 340 MB) is fetched when you choose Claude.
   - Gemini uses Google’s standalone Antigravity CLI (`agy`), which blank installs automatically and signs in via `agy login` with your own Google plan. Google’s terms apply, and blank is not made or endorsed by Google.
2. **Voice:** blank works out of the box with free on-device voice (no external account needed), or you can paste an optional [ElevenLabs](https://elevenlabs.io) key anytime at `/voice`.
3. **Name & phone:** name your assistant (which renames the app from `blank`) and optionally pair your phone over Tailscale so the phone app becomes a portal into your computer.

To update later, run the same install command again — your conversation in `~/.blank`, sign-ins, and settings stay intact, and the installer rolls back automatically if anything fails.

This is **0.1 alpha** (`v0.1.0`).

## Start it by hand

You need Node 24 or newer, and at least one signed-in model (`claude`, `agy`, or the [Pi](https://pi.dev) CLI via `pi` then `/login`).

```sh
git clone https://github.com/blank-computer/blank.git
cd blank
npm ci
npm start
```

Open the private link it prints and say what is on your mind. The newest model you are signed in to is already picked; tap it in Usage to switch to another. You can go on without a voice, use free local speech, or add an ElevenLabs key later at `/voice`. The link works once, for an hour. Start blank again for a new one.

On a new install, the assistant and any helper it starts run commands on your computer as you without asking first (`"mode": "auto"` in `~/.blank/threads/one/meta.json`). Any paired browser or window can trigger them.

Upgrading or restarting keeps the `"mode"` already saved there. The supported modes are `"auto"`, `"guarded"`, and `"ask"`. To change modes, or to restore `"ask"` if a prior release already switched it, edit `"mode"` in `~/.blank/threads/one/meta.json` and restart blank.

Your messages go to the model provider you choose. If you opt in to ElevenLabs, what a card says aloud (and recordings when no local speech model is installed) goes to ElevenLabs under your own account; the key is kept in `~/.blank/credentials/elevenlabs`, which only you can read.

## On a Mac or Linux, as an app

`mac/` holds an installer for a Mac with Apple silicon. It needs no admin rights, Homebrew or compilers: it brings its own Node, Pi and native app window (Electron), starts blank at login, picks a free port and puts `blank.app` in the Applications folder of your home. Everything is in `~/Library/Application Support/blank`, and the conversation in `~/.blank`. Run `mac/uninstall.sh` to remove it.

`linux/` holds the matching installer for 64-bit Linux (x86_64 and arm64, glibc). It needs no sudo or compilers: it brings its own Node and Pi, puts everything in `~/.local/share/blank`, installs `~/.local/bin/blank`, and runs under `systemd --user` where available (or directly in the background without systemd). Run `blank uninstall` (or `linux/uninstall.sh`) to remove it.

Started by hand on a Mac without `ffmpeg`, blank makes its small pictures with what macOS has. Speech without an ElevenLabs key needs `ffmpeg` and a local speech model.

## What is where

- `core/`: the rules for cards and windows, with no server or browser in them.
- `server/`: the conversation, on Pi Durable (plus Antigravity ACP for Gemini), MCP support, and the local web server.
- `plugins/cards/`: the interface — Home (Usage & model switcher, Messages, Projects, Cards) and the card deck.
- `plugins/onboarding/`: the single-card start: first model, voice, name, and optional phone pairing. Afterwards `/connect` and `/voice` open their steps again, and the tool `setup` brings them up when asked.
- `server/connect/`: what it may read, each behind one small interface: `gmail.mjs`, `chats.mjs` (past chats with other AIs), `places.mjs` (folders). `stand-in.mjs` is an invented Google and an invented person, for tests. `server/understand.mjs` has it read by a helper without tools and makes the card `understood`.
- `plugins/looks/`: fonts and `LOOK.md`, what a look may change. blank ships plain light grey; the person’s own is `<BLANK_HOME>/plugins/look/look.json`: name, icon, wallpaper, colours, letters. They ask for it, and it changes.

Everything said is kept in `~/.blank/threads/one/log.jsonl`, one event a line. It is only ever added to. Long conversations are summarised for the model, and the assistant can search the original words.

## Change it

- `BLANK_UI=plain npm start` opens the same conversation without Cards. A folder `plugins/<name>/page/` with an `index.html` is an interface too: `BLANK_UI=<name>`.
- `~/.blank/prompt.md` adds your own instructions.
- `~/.blank/updates.json` turns on signed automatic updates for the Mac app when pointed at a hosted channel: `{"source":"https://...","channel":"steady"}` (or `"early"`, or an absolute local folder). At startup and every hour blank checks the signed manifest, rehearses in a scratch home with a copy of `~/.blank/plugins`, swaps core and plugins together in a quiet moment, and posts one card explaining what changed. Say `Go back to how it was` to restore the previous pair. Make a release with `node mac/release.mjs early|steady FOLDER NOTES.json < PRIVATE.pem`.
- `BLANK_HOME` and `BLANK_PORT` move the data and the port.
- `BLANK_ORIGIN=https://name:port` is the address your phone uses, when something you run in front of the port gives it one. A phone needs https for its microphone.

Version 3 does not read a version 2 home. Give it an empty `BLANK_HOME`.

`npm test` runs the tests. MIT licensed.
