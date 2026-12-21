# Plugins

A plugin adds to blank without touching its code. It is a folder in your data folder,
`$BLANK_HOME/plugins/<name>/` (usually `~/.blank/plugins/<name>/`), so updates leave it alone and you can
hand the folder to someone else. `examples/plugins/hello` is a whole one in thirty lines.

```
plugins/hello/
  plugin.mjs     what it does (below)
  page/          optional: files served like blank's own page files
```

State is built into Pi Durable. Put tools in the normal plugin `tools()` hook: the same tools are available to Pi directly and to the other harnesses through MCP. CLI-only `pi-ext.mjs` files aren't loaded.
A `disabled` file excludes it.

`plugin.mjs` exports one function. It is given `blank` and returns any of these:

```js
export default blank => ({
  prompt: thread => 'words put before every message of this thread' /* or nothing */,
  tools:  thread => [{ name, description, inputSchema, call: (args, thread) => 'what the agent reads' }],
  event:  (event, thread) => { /* every event of every thread, as its log has it */ },
  routes: { 'GET /hello': ({ req, res, url, body, threads, harnesses, sendFile }) => ({ any: 'json' }) },
  start:  ({ where, reason }) => { /* begin what runs by itself: a timer, a watcher */ },
  stop:   ({ where, reason }) => { /* end it */ },
});
```

- **`prompt(thread)`**: text given to the agent before each message of the threads you choose; return nothing for the
  others. It is never written to the log. Read it from a file here and it can be reshaped by editing that file.
- **`tools(thread)`**: extra tools for the agents of the threads you choose, beside `show`, `ask`, `notify`, `browser`,
  `title`, `thread_list`, `thread_read` and `thread_message` (whose names stay the core's). `call` may be async; what it returns is the tool's answer, what it throws
  is its error.
- **`event(event, thread)`**: called for each event a thread logs (`prompt`, `message`, `turn.ended`, `notify`,
  `shown`…: look at any `threads/<id>/log.jsonl`).
- **`routes`**: `'METHOD /path'` → handler, on blank's server, always behind the pairing secret and after every
  route of blank's own. Return a value and it is sent as JSON; or answer on `res` yourself. `threads()` gives every
  thread's summary, `harnesses` the installed ones, `body()` the request's text, `sendFile(path, name)` a file with
  byte ranges.
- **`page/`**: a file here is served at its name, before the core's file of that name and after the person's own
  `$BLANK_HOME/page/`. Like all page files it is served before pairing: nothing private in it. When an update
  changes a core file a plugin has its own version of, the dashboard says so and an agent is asked to merge it.

- **`start` and `stop`**: the plugin's life. `start` is called once the plugin is loaded, `stop` before it is let go;
  both in the server (`where: 'server'`) and in each running thread (`where: 'thread'`). `reason` is `'startup'` or
  `'reload'` for a start, and `'reload'`, `'disabled'`, `'removed'` or `'quit'` for a stop. Begin anything that runs by
  itself in `start`, never at the top of the file, and end it in `stop`, which may be called more than once. What must
  outlive a reload or a restart belongs on disk, not in a variable.

`thread` is `{ id, meta, save() }`: `meta` is the thread's summary (`threads/<id>/meta.json`: title, harness, cwd…);
change it and call `save()` to keep something of your own there. `blank` is `{ home, code, server }`: the data
folder, the code folder, and `server(path, init)`, a `fetch` to blank's own server with the secret (how a tool
reaches a route).

That is the whole stable surface. A plugin may also import blank's modules from `blank.code` (for instance
`home.mjs`); those are internals and can change with any update.

## Native apps, widgets & icons

Prefer blank's native surfaces over floating HTML webpages or iframes so new tools feel built-in:

- **Native app cards:** Expose a route like `GET /<name>/card` returning JSON and add `{ "name": "Inbox", "card": "/inbox/card", "icon": "inbox.svg" }` to `~/.blank/apps.json`. Supported card fields: `dot` (`"ok" | "accent" | "err"`), `status`, `rings` (`[{ label, value, max, tone }]`), `stats` (`[{ label, value }]`), `actions` (`[{ label, primary, active, get, post }]`), `list` (`{ title, empty, items: [{ title, right, meta, pills, get }] }`), `body` (readable pre-wrapped prose with auto-linked URLs), `form` (`{ post, submit, fields }`), `note`, and `footer`.
- **Cards on the home drum:** Home is a wheel of cards (Threads, each app's card, Usage, Browser, Settings); a tap on the card in the middle opens its page. A card app marked `"widget": true` in `apps.json` is on the drum from the start; any other is one switch away in Settings → Cards (each device keeps its own choice). The drum shows a card in a few lines: its optional `summary` (`"3 unread"`, else the first part of `status`) with its `dot`, up to three of its `stats` (or `rings`) large, then the top of its `list`.
- **Native Settings widgets:** For background routines, locks, or configuration panels that don't belong on the Apps strip, return `settings: { title, path, summary }` from `plugin.mjs` so the plugin gets its own native row inside **Settings**.
- **Monochrome line SVG icons:** Put app icons in `~/.blank/apps/<name>.svg` as minimal 24×24 transparent line SVGs (no background box/rect: `fill="none" stroke="black" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"`). Blank masks `.svg` app icons in the dock's own ink automatically so they match the regular dock icons — avoid colourful or glossy bitmap tiles.

## Living with plugins

`node tools/plugins.mjs` (in the code folder) is for you and your agents:

```
list                      every plugin: running, disabled, or failed and why
reload                    load them again after changing one, without restarting blank
disable <name>            stop one and leave it out (a file named `disabled` in its folder)
enable <name>
install <address> [name]  fetch someone's plugin: a git address or a folder
```

- **Reload is safe.** The new version of every plugin is loaded whole first. Only then are the old ones stopped and
  the new started; one that no longer loads keeps its earlier version running, and the dashboard says so. The server
  takes the new ones at once; a thread in the middle of a turn takes them when the turn is over. No conversation ends.
  The one thing a reload cannot give a running agent is a tool it was not told of when its session began: that one
  arrives with its next session.
- **Sharing is the folder.** A plugin is one folder with no build step: put it in a git repository and give people the
  address. `install` fetches it and leaves it **disabled**: a plugin is code that runs as you, with everything you can
  reach, so read it (or have an agent read it to you) before `enable`. To update one, `git pull` in its folder, then
  `reload`.

Good to know:

- Plugins are loaded when the server starts and when a thread's process starts; `reload` after adding or changing
  one (a file the plugin reads each time, like a prompt, needs not even that).
- `plugin.mjs` is loaded in several processes (the server, each thread, each thread's tool server): do nothing at the
  top of the file but define things.
- A plugin that fails to load, or throws later, is left out and said on the dashboard and in the server's log; the
  rest carries on.
- A plugin cannot stand between an agent and its harness's own tools (it cannot veto a shell command): blank
  works the same over every harness, and none of them offers that.
