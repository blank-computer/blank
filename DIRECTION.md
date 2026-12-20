# Direction

blank moves forward by subtraction. When a layer gets fragile, the fix is to take parts away rather than pile more on.

## Today (`main`)

Right now `main` runs **Claude Code** and **Codex** (plus **Antigravity** and **Pi** automatically when installed) behind one interface, with one verbatim conversation memory (`~/.blank/threads/`) and one shared MCP hub (`~/.blank/mcp.json`). That meets people where they are today: you bring the subscriptions you already pay for, and every lab's own harness stays behind the same calm glass.

## Where this is going

### 1. One-thread magic (one unified agent)

Most AI tools force you to juggle separate chat tabs across separate lab apps — starting over, losing continuity, and re-explaining your life every time a context window fills up or you switch models.

The long-term bet of blank is **one continuous mind** built for one person on their own computer, collaborating with others at the edges:

- **One fluid runtime (Pi):** instead of maintaining separate adapters for three or four lab-specific CLIs, subtract core down to **one minimal, open runtime ([Pi](https://pi.dev))** speaking a single clean RPC protocol across providers — so models flow through one continuous thread with no harness restart and no jarring "started fresh" breaks. Pi support is already in core (`harness/pi.mjs`) and activates automatically when `pi` is installed.
- **Verbatim Ground Truth + State:** the permanent record stays on your machine. State is Pi’s own working context, not a curated biography. Models can inspect it, release completed tool outputs and retrieve their originals without rewriting history.
- **Visual & malleable instead of walls of text:** voice goes straight into the real model, replies draw live diagrams and interactive surfaces instead of paragraphs, and the interface moves past endless scrolling chat threads into a calm spatial workspace where your projects, threads, and live work sit in view together.

The [workbench](harness/state.mjs) ships in core. No memory schedule, no compulsory notes. Pi’s standard compaction remains available.
