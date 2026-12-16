# Plugins

A plugin adds to imperfect without touching its code. It is a folder in your data folder,
`$IMPERFECT_HOME/plugins/<name>/` (usually `~/.imperfect/v2/plugins/<name>/`), so updates leave it alone and you can
hand the folder to someone else. `examples/plugins/hello` is a whole one in thirty lines.

```
plugins/hello/
  plugin.mjs     what it does (below)
  page/          optional: files served like imperfect's own page files
```

`plugin.mjs` exports one function. It is given `imperfect` and returns any of four things:

```js
export default imperfect => ({
  prompt: thread => 'words put before every message of this thread' /* or nothing */,
  tools:  thread => [{ name, description, inputSchema, call: (args, thread) => 'what the agent reads' }],
  event:  (event, thread) => { /* every event of every thread, as its log has it */ },
  routes: { 'GET /hello': ({ req, res, url, body, threads, harnesses, sendFile }) => ({ any: 'json' }) },
});
```

- **`prompt(thread)`**: text given to the agent before each message of the threads you choose; return nothing for the
  others. It is never written to the log. Read it from a file here and it can be reshaped by editing that file.
- **`tools(thread)`**: extra tools for the agents of the threads you choose, beside `show`, `ask`, `notify`, `browser`
  and `title` (whose names stay the core's). `call` may be async; what it returns is the tool's answer, what it throws
  is its error.
- **`event(event, thread)`**: called for each event a thread logs (`prompt`, `message`, `turn.ended`, `notify`,
  `shown`…: look at any `threads/<id>/log.jsonl`).
- **`routes`**: `'METHOD /path'` → handler, on imperfect's server, always behind the pairing secret and after every
  route of imperfect's own. Return a value and it is sent as JSON; or answer on `res` yourself. `threads()` gives every
  thread's summary, `harnesses` the installed ones, `body()` the request's text, `sendFile(path, name)` a file with
  byte ranges.
- **`page/`**: a file here is served at its name, before the core's file of that name and after the person's own
  `$IMPERFECT_HOME/page/`. Like all page files it is served before pairing: nothing private in it. When an update
  changes a core file a plugin has its own version of, the dashboard says so and an agent is asked to merge it.

`thread` is `{ id, meta, save() }`: `meta` is the thread's summary (`threads/<id>/meta.json`: title, harness, cwd…);
change it and call `save()` to keep something of your own there. `imperfect` is `{ home, code, server }`: the data
folder, the code folder, and `server(path, init)`, a `fetch` to imperfect's own server with the secret (how a tool
reaches a route).

That is the whole stable surface. A plugin may also import imperfect's modules from `imperfect.code` (for instance
`home.mjs`); those are internals and can change with any update.

Good to know:

- Plugins are loaded when the server starts and when a thread's process starts: restart imperfect after adding or
  changing one (a file the plugin reads each time, like a prompt, needs no restart).
- `plugin.mjs` is loaded in several processes (the server, each thread, each thread's tool server): do nothing at the
  top of the file but define things.
- A plugin that fails to load, or throws later, is left out and said on the dashboard and in the server's log; the
  rest carries on.
- A plugin is code that runs as you, with everything you can reach. Read one before you install it.
