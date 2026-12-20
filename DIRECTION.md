# Direction

blank moves forward by subtraction. When a layer gets fragile, the fix is to take parts away rather than pile more on.

## Today (`main`)

Right now `main` runs **Claude Code** and **Codex** (plus **Antigravity** and **Pi** automatically when installed) behind one interface, with one verbatim conversation memory (`~/.blank/threads/`) and one shared MCP hub (`~/.blank/mcp.json`). That meets people where they are today: you bring the subscriptions you already pay for, and every lab's own harness stays behind the same calm glass.

## Where this is going

### 1. One-thread magic (one unified agent)

Most AI tools force you to juggle separate chat tabs across separate lab apps — starting over, losing continuity, and re-explaining your life every time a context window fills up or you switch models.

The long-term bet of blank is **one continuous mind** built for one person on their own computer, collaborating with others at the edges:

- **One fluid runtime (Pi):** instead of maintaining separate adapters for three or four lab-specific CLIs, subtract core down to **one minimal, open runtime ([Pi](https://pi.dev))** speaking a single clean RPC protocol across providers — so models flow through one continuous thread with no harness restart and no jarring "started fresh" breaks. Pi support is already in core (`harness/pi.mjs`) and activates automatically when `pi` is installed.
- **Verbatim Ground Truth + living State:** Ground Truth (`~/.blank/threads/`) stays immutable and lossless on disk forever. On top of it, an optional **State** layer (`~/.blank/state/`: plain Markdown files for `principles.md`, `projects/`, `people/`, `threads/`) holds your living working context, decoupled from chat compaction — mounted automatically so whichever model is active sees the whole system, its own construction, and your taste, and sharpens State through use.
- **Visual & malleable instead of walls of text:** voice goes straight into the real model, replies draw live diagrams and interactive surfaces instead of paragraphs, and the interface moves past endless scrolling chat threads into a calm spatial workspace where your projects, threads, and live work sit in view together.

State is intentionally kept **out of core** while it is proved through daily use. If you want to read it, run it, or fork the idea, the full working plugin is right in this repository at [`examples/plugins/state/`](examples/plugins/state/).
