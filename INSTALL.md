# Assemble blank (agent setup guide)

Hand this file to any coding agent you already use (Claude Code, Codex, Antigravity, Cursor, Pi, or OpenCode).
It assembles blank as a private local desktop app on your computer and opens it straight into blank's built-in onboarding.

## Instructions for the agent

Keep your replies warm, plain, and human — avoid sysadmin jargon (ports, systemd flags, log commands) unless the person asks.

### Before running anything
Do **not** change anything on the person's computer yet. Read `README.md` and `install.sh`, then explain in 3–4 short plain lines:
- **What blank is:** a free, open-source personal operating system you run privately on your own computer — one calm, malleable window over the AI agents you already use (Claude Code, Codex, Antigravity, Pi), with one local memory you own. Nothing runs on our servers and nothing is exposed to the internet.
- **What this installs:** clones the code into `~/blank`, creates your private data folder `~/.blank/`, starts the local background server at login (`127.0.0.1` only), installs the **Blank** desktop app into your app launcher, and opens the window.
- End by asking: **Are you ready to install?**

### After they say go
1. **Run the installer:**
   ```sh
   curl -fsSL https://blank.computer/install | sh
   ```
   This installs both the local server and the **Blank** desktop app (`~/blank/shell/desk`), adds it to their app launcher, and opens the **Blank** window automatically (it reads `~/.blank/secret` itself, so they never need to paste a local URL or log into an insecure webpage).
2. **Verify & hand off cleanly:**
   - Confirm `http://127.0.0.1:5070/health` answers and that the **Blank** desktop app opened (if running on Linux/macOS without a display, e.g. WSL or SSH, fall back to giving them the local-only address `http://127.0.0.1:5070/#<secret>` and reassure them that `127.0.0.1` is unreachable from outside their own computer).
   - Tell them in two friendly lines that their **Blank** app is open (and saved in their app launcher) — inside it they can pick an agent to guide them through unifying their memory, organizing their folders, and naming/styling their app.
