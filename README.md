# blank

A personal AI assistant on your own computer. One conversation, whichever model is answering.

## On a Mac or Linux

On a Mac with Apple silicon (M or A chip), or 64-bit Linux (x86_64 or arm64, glibc), paste this into a terminal:

```sh
curl -fsSL blank.computer/install | bash
```

A minute or so later blank opens — in its own window on a Mac, or in your browser on Linux (printing a private link if there is no screen). It needs no admin rights, no Homebrew, and no sudo. Choose Claude, ChatGPT or Gemini there (or something else, such as Grok) and sign in with the plan you have. The Claude provider ships with blank; Claude Code itself (about 340 MB) is fetched when you choose Claude.

Gemini works through Google’s Antigravity (`agy`), installed and signed in by you in Google’s own window with your own Google plan. Google’s terms apply, and blank is not made or endorsed by Google.

This is 0.1, an alpha.

## Start it by hand

You need Node 24 or newer, and the [Pi](https://pi.dev) CLI signed in to at least one model provider (run `pi`, then `/login`). For blank to speak you also need **your own [ElevenLabs](https://elevenlabs.io) account**, and a key from it with Text to Speech, Speech to Text and Voices.

```sh
git clone https://github.com/blank-computer/blank.git
cd blank
npm ci
npm start
```

Open the private link it prints, paste your ElevenLabs key, and say what is on your mind. The newest model you are signed in to is already picked; tap its name to take another. You can go on without a voice, and give or change the key later at `/voice`. The link works once, for an hour. Start blank again for a new one.

On a new install, the assistant and any helper it starts run commands on your computer as you without asking first (`"mode": "auto"` in `~/.blank/threads/one/meta.json`). Any paired browser or window can trigger them.

Upgrading or restarting keeps the `"mode"` already saved there. The supported modes are `"auto"`, `"guarded"`, and `"ask"`. To change modes, or to restore `"ask"` if a prior release already switched it, edit `"mode"` in `~/.blank/threads/one/meta.json` and restart blank.

Your messages go to the model provider you choose. What a card says aloud goes to ElevenLabs and is paid from your account; so are your recordings, when there is no speech model on this computer. The key is kept in `~/.blank/credentials/elevenlabs`, which only you can read.

## On a Mac or Linux, as an app

`mac/` holds an installer for a Mac with Apple silicon. It needs no admin rights, Homebrew or compilers: it brings its own Node, Pi and native app window (Electron), starts blank at login, picks a free port and puts `blank.app` in the Applications folder of your home. Everything is in `~/Library/Application Support/blank`, and the conversation in `~/.blank`.

`linux/` holds the matching installer for 64-bit Linux (x86_64 and arm64, glibc). It needs no sudo or compilers: it brings its own Node and Pi, puts everything in `~/.local/share/blank`, installs `~/.local/bin/blank`, and runs under `systemd --user` where available (or directly in the background without systemd). Run `blank uninstall` (or `linux/uninstall.sh`) to remove it.

Started by hand on a Mac without `ffmpeg`, blank makes its small pictures with what macOS has. Speech without an ElevenLabs key needs `ffmpeg` and a speech model.

## What is where

- `core/`: the rules for cards and windows, with no server or browser in them.
- `server/`: the conversation, on Pi Durable, and the local web server.
- `plugins/cards/`: the interface.
- `plugins/onboarding/`: the way in: a model, its name, what it may read, a voice. Afterwards `/connect` and `/voice` show their step again, and the tool `setup` brings it up when it is asked for.
- `server/connect/`: what it may read, each behind one small interface: `gmail.mjs`, `chats.mjs` (past chats with other AIs), `places.mjs` (folders). `stand-in.mjs` is an invented Google and an invented person, for tests. `server/understand.mjs` has it read by a helper without tools and makes the card `understood`.
- `plugins/looks/`: fonts and `LOOK.md`, what a look may change. blank ships plain light grey; the person’s own is `<BLANK_HOME>/plugins/look/look.json`: name, icon, wallpaper, colours, letters. They ask for it, and it changes.

Everything said is kept in `~/.blank/threads/one/log.jsonl`, one event a line. It is only ever added to. Long conversations are summarised for the model, and the assistant can search the original words.

## Change it

- `BLANK_UI=plain npm start` opens the same conversation without Cards. A folder `plugins/<name>/page/` with an `index.html` is an interface too: `BLANK_UI=<name>`.
- `~/.blank/prompt.md` adds your own instructions.
- `~/.blank/updates.json` turns on automatic updates for the Mac app: `{"source":"https://...","channel":"steady"}` (or `"early"`, or an absolute local folder). At startup and every hour blank checks the signed manifest, rehearses in a scratch home with a copy of `~/.blank/plugins`, swaps core and plugins together in a quiet moment, and posts one card explaining what changed. Say `Go back to how it was` to restore the previous pair. Make a release with `node mac/release.mjs early|steady FOLDER NOTES.json < PRIVATE.pem`.
- `BLANK_HOME` and `BLANK_PORT` move the data and the port.
- `BLANK_ORIGIN=https://name:port` is the address your phone uses, when something you run in front of the port gives it one. A phone needs https for its microphone.

Version 3 does not read a version 2 home. Give it an empty `BLANK_HOME`.

`npm test` runs the tests. MIT licensed.
