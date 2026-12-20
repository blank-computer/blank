# Direction

blank moves forward by subtraction. When a layer gets fragile, the fix is to take parts away rather than pile more on.

## Today (`main`)

Right now `main` runs **Claude Code**, **Codex**, and **Antigravity** (plus **Pi** automatically when installed) behind one interface, with one verbatim conversation memory (`~/.blank/threads/`) and one shared MCP hub (`~/.blank/mcp.json`). That meets people where they are today: you bring the subscriptions you already pay for, and every lab's own harness stays behind the same calm glass.

## Where this is going

### 1. Converging on one minimal harness (Pi)

Maintaining separate adapters for three or four lab-specific CLIs — each with its own auth flow, session store, streaming quirk, and rate-limit format — is the heaviest part of blank's core. The longer-term direction is to subtract core down to **one minimal, open runtime ([Pi](https://pi.dev))** speaking a single clean RPC protocol across providers, with extra lab harnesses living outside core as optional plugins if you ever want them.

Pi support is already in core (`harness/pi.mjs`) and activates automatically when `pi` is installed on your machine.

### 2. Experimental State & spatial workspace (beyond the chat thread)

Verbatim ground truth (`~/.blank/threads/`) never changes — it is always the raw, lossless record of what you said and what was shown.

On top of ground truth, blank is exploring an optional **State** layer and spatial view:

- **State (`~/.blank/state/`):** plain Markdown files (`principles.md`, `projects/<slug>.md`, `people/<slug>.md`, `threads/<id>.md`) that hold your living working context. When running on Pi, a small extension mounts only what is relevant to the current thread and lets the agent sharpen State as you work — without ever overwriting your layout or adding unconfirmed preferences to `principles.md`.
- **Beyond the scrolling chat thread:** moving from an endless vertical feed toward a calm interactive space where your projects, threads, and live work sit in view together (2D and 3D canvas).

State is intentionally kept **out of core** while it is being proved through daily use. If you want to read it, run it, or fork the idea, the full working plugin is right in this repository at [`examples/plugins/state/`](examples/plugins/state/).
