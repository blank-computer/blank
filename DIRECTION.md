# Direction

blank moves forward by subtraction. When a layer gets fragile, the fix is to take parts away rather than pile more on.

## Today (`main`)

Standard mode offers **Claude Code** and **Codex** (plus **Antigravity** when installed). Experimental **State** mode uses **Pi** for one conversation, with Claude Code available as a worker. Both use the same local history (`~/.blank/threads/`) and shared MCP hub (`~/.blank/mcp.json`).

## Where this is going

### 1. One-thread magic (one unified agent)

Most AI tools force you to juggle separate chat tabs across separate lab apps — starting over, losing continuity, and re-explaining your life every time a context window fills up or you switch models.

The long-term bet of blank is **one continuous mind** built for one person on their own computer, collaborating with others at the edges:

- **One fluid runtime (Pi):** instead of maintaining separate adapters for three or four lab-specific CLIs, subtract core down to **one minimal, open runtime ([Pi](https://pi.dev))** speaking a single clean RPC protocol across providers — so models flow through one continuous thread with no harness restart and no jarring "started fresh" breaks. Pi support is already in core (`harness/pi.mjs`) and activates automatically when `pi` is installed.
- **Verbatim Ground Truth + State:** the permanent record stays on your machine. State is Pi’s own working context, not a curated biography. Models can inspect it, put completed tool outputs or whole turns away, and retrieve originals without rewriting history. A release note is a hint, not evidence. Search can go straight to the input even when the note is wrong.
- **Visual & malleable instead of walls of text:** voice goes straight into the real model, replies draw live diagrams and interactive surfaces instead of paragraphs, and the interface moves past endless scrolling chat threads into a calm spatial workspace where your projects, threads, and live work sit in view together.

The [workbench](harness/state.mjs) ships in core. No memory schedule, no compulsory notes. Pi’s standard compaction remains available.

### Trying a handoff

In State mode, tell the current model who should take over and why: “Switch to Astra and review the design.” The main thread's `switch_model` tool can preview connected models, their input types and budgets. The outgoing model decides what to release, then calls the switch alone. Pi sends the active context to the selected provider; the new model can inspect released turns with `context_inspect(view="released", excerpts=true)` instead of trusting the outgoing model's notes. Excerpts are not injected automatically.

The budget is an estimate based on the source's usage, leaving the larger of 20% or 16,384 tokens free. Tokenizers, quotas and provider limits differ. Guarded and Ask modes prompt for approval; Auto relies on the model to follow the explicit-request instruction. If the destination fails before answering, blank selects the previous model for the next message, without replaying the request. The manual picker remains available.

See [Memory](MEMORY.md) for what the logs record and how to replay local recall checks without sending history to a model.
