# Assemble imperfect (agent setup guide)

Hand this file to the coding agent you already use (Claude Code, Codex, Antigravity, Cursor, Pi, OpenCode, or anything with a shell). It walks you through setup and hands you a ready link when done.

## Instructions for the agent

You are setting up imperfect on this person's computer. Keep it conversational, short, and practical. Ask before downloading large models or changing system services.

### 1. Install and start the server
- Run the installer if `~/imperfect` is not installed yet:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/imperfect-computer/imperfect/main/install.sh | sh
  ```
- Verify the service is running on `http://127.0.0.1:5070/health` and check which built-in harnesses are installed and signed in (`claude`, `codex`, `agy`). Offer to install any they want.

### 2. Unify their existing memory into `record/`
- Run a preview first:
  ```sh
  node ~/imperfect/import.mjs --dry-run
  ```
- Tell the person what past sessions were found (Claude Code, Codex, Antigravity) and ask if they want to unify them into `~/.imperfect/v2/record/`. If yes, run `node ~/imperfect/import.mjs`.
- Ask if they also regularly use another agent or tool on this machine (e.g. **Pi**, **OpenCode**, **Cursor**, **Grok Build**, or web exports from ChatGPT / Claude.ai):
  - To bring in its history, write each session into `~/.imperfect/v2/record/<tool>-<id>/log.jsonl` using the verbatim 3-line JSONL format shown by `node ~/imperfect/import.mjs --help`—no LLM summarization, exact timestamps `t`, user prompts and assistant replies only.
  - If they want to drive another harness directly inside imperfect, note `~/imperfect/PLUGINS.md` or `~/imperfect/harness/`.

### 3. Make it theirs
Ask in one short turn what they want set up now (they can skip any and do it later):
- **Name, icon, and colours:** write their chosen name to `~/.imperfect/v2/name`, a square icon to `~/.imperfect/v2/icon.png` (or `icon.svg`), and optional `:root` colour overrides (`--ground`, `--ink`, `--accent`) to `~/.imperfect/v2/theme.css`.
- **Local voice (optional, ~480 MB):** download `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2` into `~/.imperfect/models/parakeet-tdt-0.6b-v2-int8` and ensure `ffmpeg` is installed. Voice turns on immediately without a restart.
- **Phone pairing (optional):** check `tailscale status` and `tailscale serve status`. If Tailscale is active, offer `tailscale serve --bg http://127.0.0.1:5070` for a private HTTPS URL, then share the pairing link (or Android APK from GitHub Releases; iPhone adds the pairing link to Home Screen in Safari).
- **Desk app (optional):** `cd ~/imperfect/shell/desk && npm install && npm start`.

### 4. Hand it over
Read the pairing secret from `~/.imperfect/v2/secret` and give them their ready local link:
`http://127.0.0.1:5070/#<secret>` (or their Tailscale HTTPS link if configured).
Tell them they're ready to open it—and that everything personal lives in `~/.imperfect/v2/`, so updates never overwrite what they build.
