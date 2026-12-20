# State (experimental plugin)

An experimental living-memory and spatial-canvas plugin for blank, kept outside core while it evolves. See [`DIRECTION.md`](../../../DIRECTION.md) for the context behind it.

## What is in here

- `lib.mjs` — reads plain Markdown files in `~/.blank/state/` (`principles.md`, `projects/*.md`, `people/*.md`, `threads/*.md`) and their `links:` into a live graph.
- `pi-ext.mjs` — Pi extension that mounts the active thread's relevant State context into Pi sessions and pushes incremental updates as files change.
- `plugin.mjs` — server routes (`/mind/api/*` and native dock card `/mind/card`).
- `page/` — interactive 2D and 3D spatial Mind canvas (`mind.html`, `mind.js`, `mind3d.js`, `mind.css`).
- `test.mjs` — standalone offline test suite (`node test.mjs`).

## Attach it to your blank install

blank only loads plugins inside `~/.blank/plugins/`. Copy this folder there and reload plugins:

```sh
cp -r ~/blank/examples/plugins/state ~/.blank/plugins/state
node ~/blank/tools/plugins.mjs reload
```

To show it in your Apps dock, add an entry to `~/.blank/apps.json`:

```json
{ "name": "Mind", "card": "/mind/card", "url": "/mind.html", "full": true, "frame": true }
```

To remove it cleanly at any time, delete `~/.blank/plugins/state` and run `node ~/blank/tools/plugins.mjs reload` (your Markdown files in `~/.blank/state/` stay untouched).
