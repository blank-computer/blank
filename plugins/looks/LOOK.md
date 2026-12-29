# The look: contract 1

The name, the icon and the whole look are the person's own. They live in `<home>/plugins/look/look.json`. blank never writes over that folder, and an update carries it along. Without the file, everything is as blank came.

```json
{ "contract": 1, "name": "Olive", "theme": "night", "wallpaper": "tide", "colours": { "accent": "#7FD1AE" } }
```

## What a look may change
Every part but `contract` can be left out. A part that is wrong is as blank has it, the others still count, and the reason stands in the log.

| Part | What it takes |
|---|---|
| `name` | 1 to 24 letters, numbers, spaces or . ’ & ! + - |
| `icon` | a drawing for 100 by 100. Without it: the first letter of the name |
| `theme` | a finished look to begin from: `lemon`, `blush`, `mint`, `plum`, `graphite`, `night`, `library`, `playroom` |
| `wallpaper` | `plain`, `hills`, `tide`, `sun`, `dots`, `garden`, or a drawing for 1000 by 1000 |
| `colours` | `ground` `sheet` `ink` `soft` `accent`, each `#RRGGBB`. All other tones are made from these. If wanted also `tray` (Home’s sheet) and `room` (words that stand on the ground, where `ink` cannot be read there) |
| `type` | `titles` and `words`: `inter`, `fraunces`, `fredoka`, `newsreader`, `dmsans`, `instrument`, `geistmono`, or a `.woff2` file in this folder, at most 600 kB. `weight` of the titles, 300 to 800, and their `size`, 1 to 1.4 |
| `corners` | 0 square, 1 as it came, 1.2 the roundest |
| `depth` | `soft`, `flat`, `thick`, `none` (no edge at all) or `ink` (lines of ink) |
| `parts` | how the pieces of Home stand apart: `lines` on one tray, `tiles`, or `open` on the ground |
| `signs` | `drawn`, `plain` (the makers’ marks in one colour) or `words` (nothing drawn) |
| `air` | room round the words on cards, 0.8 to 1.3 |
| `width` | how wide tray and cards are for their height on a computer, 1.3 to 1.9. As it came 1.55 |
| `motion` | 0.7 quick, 1 as it came, 1.4 slow |

It holds no css, no script and no address. A drawing is read by the same short list as a card's (`core/drawing.mjs`). Words need a contrast of 4.5 to 1 and the accent 3 to 1, also on what is made from the colours. Where the accent would be lost on the ground, the button has the colour of the cards. Titles can only grow, and buttons stay large enough for a finger.

A change shows on every open window within two seconds, without a restart.

## What is core
The cards and how they move, the conversation and its record, where things stand and how large they are, the marks of the providers, what is asked before something is done. A look cannot reach these. A card's drawing is written in five colours, `#ECEAE9 #D8D5D3 #5E5A59 #121212 #FB0248`, and the page puts the look's own in their place. The record keeps the drawing as it was written.

Inside, it stays `blank`: folders, ids, the update source, the names of the Mac and iPhone apps' files.

## For the agent
Use the tool `look`. It checks, writes `look.json` and nothing else, and gives back what was there before, so it can be put back. A font has to be put in `plugins/look` first.

**When a later blank has another contract:** the look falls back to the plain one, and the name stays. In the copy of `plugins/look` that the update prepares, read the new LOOK.md, move each part to its new place, keep what the person chose, take out what is gone, and set `contract` to the new number. Check it with `readLook(home).wrong` from `server/look.mjs`, which must be empty. Tell the person only what looks different.

**For the core:** a new part that can be left out needs no new number. A number goes up only when a look made before would be read wrongly.
