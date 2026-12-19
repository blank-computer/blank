# Diagrams

A fenced `diagram` block in a reply is drawn in place, as a calm line drawing that can move. The text stays the
ground truth: it is what is kept in the thread, searched and exported; `page/diagram.js` only reads it, and
`page/diagram.css` holds the look and all the motion. No dependencies, nothing measured on the page.

Tap a drawing to open it large (its text can be copied there). A wide row turns into a column on a phone. A block
that draws nothing is shown as the code it is; a line that cannot be read is skipped and listed under the drawing.

## The language

One statement a line. `#` starts a comment.

```
title How context flows              a heading over the drawing
direction down                       the top level runs down (default: right)

card api "API" "a smaller note"      a node: shape, id, "Label", "note", then flags and settings in any order
row / col                            the indented lines beneath run across / down
group id "Label"                     the indented lines beneath sit inside a labelled region (add col to run it down)

a -> b: label                        an edge; a -> b -> c chains, a -> b, c fans out
scene "Caption"                      a beat: the lines after it say what it shows
```

**Shapes:** `dot` `ring` `pill` `card` `stack` `plane` `note`. The id is optional (`card "API"` gets the id `api`), and
so is the label (`dot model` is labelled "model"). A name an edge uses that was never declared becomes a pill, so
`User -> API -> Database` is already a diagram.

**Flags:** `accent` (the blue) · `solid` · `ghost` · `dashed` · `breathe` (alive) · `small` `big` `huge`.
**Settings:** `meter=60%` (how full: a bar, or an arc round a dot or ring) · `badge="3"`.
**Planes** are sheets seen at an angle, for layered mental models: standing in a row, lying in a column (`flat` /
`standing` to choose). `items=40` scatters marks on one and `hot=6` turns that many blue.

**Edges:** `->` arrow · `<->` both ways · `--` line · `..>` dotted · `~>` a flow, with packets travelling along it
(`<~>` both ways). After the names: `accent`, `dashed`, `fast`, `slow`. The label follows a colon.

**Layout** is what you write: nodes stand in the order they are declared, in rows and columns. Edges run straight
between neighbours, curve between nodes that are not in line, and arc over whatever stands between.

## Scenes

A drawing with scenes plays through them while it is in view, with a caption under it and quiet controls. Put scenes
last; every line after a `scene` belongs to it:

```
scene "Caption"
  a ~> b: label                 this flow runs now (an edge not drawn before appears for this scene only)
  bench meter=30% badge="cut"   a node changes for this scene: settings, flags, "Label" "note"
  show a b                      a node first shown in a later scene is hidden until then
  hide a / focus a b / dim a    focus all keeps everything lit
```

What a scene names is lit and the rest dims, so each beat points at what it is about. A scene stands alone: it is
the drawing as declared plus its own lines, not the scene before it.

## Examples

A flow:

```diagram
title From a spoken word to a reply
pill mic "Voice" accent
card stt "Transcribe" "on the PC"
group harness "Harness"
  card agent "Agent" "Claude, Codex, Antigravity"
  stack tools "Tools" "MCP hub"
card log "log.jsonl" "ground truth" meter=62%
pill page "Page"
mic ~> stt
stt ~> agent: prompt
agent <-> tools
agent ~> log: events
log ~> page
```

Layers:

```diagram
direction down
plane ui "Page" "plain ES modules, SVG, CSS" accent
plane server "Server" "a view over the log"
plane disk "Ground truth" "verbatim, on disk" big items=48 hot=5
ui <~> server: websocket
server ~> disk: append
```

A mental model in beats:

```diagram
title Working context
plane truth "Ground truth" "everything, verbatim, on disk" huge items=72 hot=9
plane bench "Working bench" "small, curated, in budget" items=6 hot=6 meter=40%
dot model "Model" accent breathe
dot human "Human" breathe
truth -> bench
bench -> model
model <-> human

scene "You speak. Every word lands in ground truth, verbatim."
  human ~> model
  model ~> truth: write
scene "The model pulls only what matters onto its bench."
  truth ~> bench: pull
  bench meter=85% items=14 hot=9
scene "It prunes as it goes, to stay inside its budget."
  bench meter=35% items=5 hot=5 badge="pruned"
  bench ~> model
scene "Compaction wipes the model's own context. The bench survives."
  model ghost dashed badge="compacted"
  bench ~> model: reload
  bench meter=35% items=5 hot=5
scene "And it answers from what is on the bench."
  bench ~> model
  model ~> human
  bench meter=35% items=5 hot=5
```
