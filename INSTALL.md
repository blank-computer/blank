# Assemble blank (agent setup guide)

Hand this file to any coding agent you already use (Claude Code, Codex, Antigravity, Cursor, Pi, or OpenCode).
It installs and starts blank, then hands you the link — all personal onboarding (connecting agents, unifying memory,
mapping/organizing your outputs, and choosing your look) happens visually inside blank itself.

## Instructions for the agent

Keep it short and practical. Do only the mechanical install, then hand over the link.

1. **Install and start the server** (if `~/blank` is not installed yet):
   ```sh
   curl -fsSL https://raw.githubusercontent.com/blank-computer/blank/main/install.sh | sh
   ```
2. **Verify it is running:**
   ```sh
   curl -fsS http://127.0.0.1:5070/health
   ```
   Check whether at least one built-in harness CLI (`claude`, `codex`, or `agy`) is installed; if none is installed, offer to install whichever one the person uses.
3. **Hand over the link:**
   Read the pairing secret from `~/.blank/secret` and give them their private local link:
   `http://127.0.0.1:5070/#<secret>`
   Tell them to open it in their browser — blank's built-in visual onboarding will walk them through connecting their existing logins, unifying past memory into `~/.blank/record/`, and organizing their outputs into `~/workbench/`.
