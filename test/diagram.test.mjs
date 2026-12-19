// Diagrams (page/diagram.js): a ```diagram block's text read as a model, laid out and drawn as SVG, with nothing
// but the text to go on. The element that brings a drawing to life is the browser's; everything else is checked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const code = join(import.meta.dirname, '..');
const { parseDiagram, renderDiagram, WAITING } = await import('../page/diagram.js');
const { renderMarkdown } = await import('../page/markdown.js');

const ids = list => list.map(n => n.id);
const edge = e => `${e.from.id}>${e.to.id}`;
const attr = (html, name) => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];
const BENCH = /```diagram\n(title Working context[\s\S]*?)```/.exec(readFileSync(join(code, 'DIAGRAMS.md'), 'utf8'))[1];

test('nodes: shape, id, label, note, flags and settings in any order', () => {
  const m = parseDiagram('card api "API server" "handles requests" accent big meter=60% badge="3"\ndot model breathe\nplane "Ground truth" items=40 hot=6\nring r "R" meter=0.25\npill p meter=80');
  assert.deepEqual(ids(m.nodes), ['api', 'model', 'ground-truth', 'r', 'p']);
  const [api, model, truth, r, p] = m.nodes;
  assert.deepEqual([api.shape, api.label, api.note], ['card', 'API server', 'handles requests']);
  assert.deepEqual(api.a, { accent: true, big: true, meter: 0.6, badge: '3' });
  assert.deepEqual([model.shape, model.label, model.a.breathe], ['dot', 'model', true]); // no label: its id
  assert.deepEqual([truth.label, truth.a.items, truth.a.hot], ['Ground truth', 40, 6]); // no id: made from the label
  assert.equal(r.a.meter, 0.25);
  assert.equal(p.a.meter, 0.8); // 80 is 80%
  assert.deepEqual(m.skipped, []);
});

test('edges: arrows, chains, fans, labels, and names never declared', () => {
  const m = parseDiagram('User -> API -> Database\nAPI -> Cache, Queue: read through\nA <-> B\nA ~> C: go\nC <~ D\nE ..> F\nG -- H\n"Big thing" --> I\nJ<~>K');
  assert.deepEqual(ids(m.nodes).slice(0, 5), ['User', 'API', 'Database', 'Cache', 'Queue']);
  assert.ok(m.nodes.every(n => n.shape === 'pill'));
  assert.deepEqual(m.edges.slice(0, 4).map(edge), ['User>API', 'API>Database', 'API>Cache', 'API>Queue']);
  assert.deepEqual(m.edges.slice(2, 4).map(e => e.label), ['read through', 'read through']);
  const by = Object.fromEntries(m.edges.map(e => [edge(e), e]));
  assert.equal(by['A>B'].head, 2);
  assert.deepEqual([by['A>C'].flow, by['A>C'].label], [1, 'go']);
  assert.deepEqual([by['D>C'].flow, by['D>C'].head], [1, 1]); // <~ runs the other way
  assert.deepEqual([by['E>F'].dashed, by['E>F'].head], [true, 1]);
  assert.equal(by['G>H'].head, 0);
  assert.equal(by['big-thing>I'].from.label, 'Big thing');
  assert.equal(by['J>K'].flow, 2);
  assert.deepEqual(m.skipped, []);
});

test('words that are also keywords: an arrow after the first word makes it an edge; a quoted arrow is only text', () => {
  const m = parseDiagram('title A -> B\ncard x "goes -> there"\nnote -> x: hm\nscene -> x');
  assert.equal(m.title, 'A -> B');
  assert.equal(m.nodes[0].label, 'goes -> there');
  assert.deepEqual(m.edges.map(edge), ['note>x', 'scene>x']);
  assert.equal(m.scenes.length, 0);
});

test('layout is what is written: rows, columns and groups by indentation', () => {
  const m = parseDiagram('direction down\ncard top\nrow\n  card a\n  group g "Region" col\n    card b\n    card c\n  card d\ncard bottom\na -> g');
  const shape = box => (box.shape ? box.id : { [box.group ? `group:${box.label}:${box.box}` : box.box]: box.kids.map(shape) });
  assert.deepEqual(shape(m.root), { col: ['top', { row: ['a', { 'group:Region:col': ['b', 'c'] }, 'd'] }, 'bottom'] });
  assert.equal(m.edges[0].to, m.groups[0]); // an edge may end at a group
});

test('scenes: flows, changes, arrivals, and an edge for one scene only', () => {
  const m = parseDiagram(BENCH);
  assert.equal(m.title, 'Working context');
  assert.deepEqual(ids(m.nodes), ['truth', 'bench', 'model', 'human']);
  assert.equal(m.scenes.length, 5);
  assert.deepEqual(m.skipped, []);
  const write = m.edges.find(e => edge(e) === 'model>truth');
  assert.deepEqual([...write.only], [0]); // drawn in the first scene alone
  assert.equal(m.edges.find(e => edge(e) === 'model>human').only, undefined);
  const set = m.scenes[2].ops.find(o => o.t === 'set');
  assert.deepEqual([set.node.id, set.a], ['bench', { meter: 0.35, items: 5, hot: 5, badge: 'pruned' }]);
  // human ~> model speaks of the edge declared model <-> human, against its direction
  assert.deepEqual(m.scenes[0].ops.filter(o => o.t === 'edge').map(o => [edge(o.e), o.dir, o.flow]), [['model>human', -1, 1], ['model>truth', 1, 1]]);
  // lines after a scene belong to it, indented or not; a node first drawn there arrives with it
  const late = parseDiagram('dot a\nscene "one"\nscene "two"\ncard b "B"\nshow a\na ~> b');
  assert.deepEqual(late.scenes[1].ops.map(o => o.t), ['show', 'show', 'edge']);
  assert.deepEqual(ids(late.nodes), ['a', 'b']);
});

test('what cannot be read is skipped and said, never thrown; nothing to draw is no drawing', () => {
  const m = parseDiagram('card a\nthis is nonsense\n-> b\na -> a');
  assert.deepEqual(m.skipped, ['this is nonsense', '-> b']);
  const html = renderDiagram('card a\nthis is nonsense');
  assert.match(html, /<details class="dg-skip"><summary>1 line not drawn<\/summary><code>this is nonsense<\/code>/);
  for (const nothing of ['', '???', '# only a comment', 'title Alone', 'scene "x"\n  focus y']) assert.equal(renderDiagram(nothing), null, nothing);
  // any text at all: a drawing or null
  let seed = 7;
  const rand = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const bits = ['card', 'dot', 'plane', 'row', 'col', 'group', 'scene', 'show', 'focus', '->', '~>', '<->', '..', ':', '"', 'a', 'b', 'c', 'meter=', '50%', 'items=9', '\n', '\n  ', ' ', ',', 'badge="x"', 'title', 'direction down', '=', '<', '>', '&'];
  for (let i = 0; i < 400; i++) {
    const text = Array.from({ length: 2 + rand(30) }, () => bits[rand(bits.length)]).join(rand(3) ? ' ' : '');
    const out = renderDiagram(text);
    assert.ok(out === null || out.startsWith('<blank-diagram'), text);
  }
});

test('the drawing: one SVG, its text kept beside it, everything escaped', () => {
  const src = 'title <b>T</b>\ncard a "<script>alert(1)</script>" "it\'s \\"quoted\\" & more" badge="<i>"\na -> b: <img src=x onerror=1>\ngroup "<u>G</u>"\n  dot c';
  const html = renderDiagram(src);
  assert.match(html, /^<blank-diagram class="diagram" data-fit="0" data-src="[^"]*"><p class="dg-title">&lt;b&gt;T&lt;\/b&gt;<\/p><svg class="dg-svg" viewBox="/);
  assert.ok(!/<(script|img|b|i|u)[\s>]/.test(html), 'no tag from the text survives');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(attr(html, 'data-src').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), src); // the text, whole
  const [, , W, H] = attr(html, 'viewBox').split(' ').map(Number);
  assert.ok(W > 100 && W < 2000 && H > 40 && H < 2000, `${W}x${H}`);
  assert.equal(html.match(/data-n="/g).length, 3);
  assert.equal(html.match(/data-e="/g).length, 1);
  assert.equal(html.match(/data-g="/g).length, 1);
  assert.ok(!/NaN|undefined|Infinity/.test(html.replace(/data-src="[^"]*"/, '')));
  assert.equal(renderDiagram(src), html); // the same text draws the same drawing
});

test('a row stands on one line; neighbours never overlap; an edge over a node arcs clear of it', () => {
  const html = renderDiagram('card a "First"\ndot b "Second thing"\nplane c "Third"\npill d "Fourth"\na -> b -> c -> d\na -> d: skip');
  const lines = [...html.matchAll(/<path class="dg-line" d="M([\d.-]+),([\d.-]+) C[\d.,-]+ [\d.,-]+ ([\d.-]+),([\d.-]+)"/g)].map(m => m.slice(1).map(Number));
  assert.equal(lines.length, 4);
  for (const [x0, y0, x1, y1] of lines.slice(0, 3)) { assert.equal(y0, y1); assert.ok(x1 > x0 + 20); } // straight, left to right
  assert.equal(new Set(lines.slice(0, 3).map(l => l[1])).size, 1); // all on the same line
  const [, top] = /C[\d.-]+,([\d.-]+) /.exec(html.match(/<path class="dg-line" d="[^"]*"/g)[3]).map(Number);
  assert.ok(top < lines[0][1] - 60, 'the skip arcs well above the row');
  // label under a shape in a row, beside it in a column
  assert.ok(!renderDiagram('dot a "A"\ndot b "B"\na -> b').includes('dg-start'));
  assert.match(renderDiagram('direction down\ndot a "A"\ndot b "B"\na -> b'), /class="dg-label dg-start"/);
});

test('a flow carries packets; a plane carries its marks and meter; a scene sets what the first frame shows', () => {
  const flow = renderDiagram('a ~> b\nb -> c\nc <~> d');
  assert.equal(flow.match(/class="dg-pk dg-pk-f"/g).length, 2);
  assert.equal(flow.match(/class="dg-pk dg-pk-b"/g).length, 1); // only the two-way flow runs back
  assert.match(flow, /<g class="dg-edge dg-f" data-e="0">/);
  assert.match(flow, /<g class="dg-edge" data-e="1">/);
  assert.match(flow, /<g class="dg-edge dg-f dg-b" data-e="2">/);
  const html = renderDiagram(BENCH);
  assert.equal(html.match(/class="dg-item/g).length, 72 + 14); // the most any scene shows: hidden ones wait
  assert.equal(html.match(/class="dg-item dg-hot"/g).length, 9 + 6);
  assert.equal(html.match(/class="dg-item dg-gone"/g).length, 14 - 6);
  assert.match(html, /<g class="dg-node dg-plane dg-m dg-dim" data-n="1" style="--m:0.4">/); // scene one is about the others
  assert.match(html, /<g class="dg-node dg-dot dg-accent dg-breathe" data-n="2"/);
  assert.match(html, /<g class="dg-edge dg-b" data-e="2">/); // human ~> model, along model <-> human
  assert.match(html, /<g class="dg-edge dg-f" data-e="3">/); // model ~> truth: write
  assert.equal(html.match(/<p class="dg-cap/g).length, 5);
  assert.match(html, /<p class="dg-cap dg-on">You speak\./);
  // an arrival: hidden until its scene
  assert.match(renderDiagram('dot a\ndot b\nscene "one"\n  focus a\nscene "two"\n  show b'), /<g class="dg-node dg-dot dg-off" data-n="1"/);
});

test('a narrow window turns a wide row into a column; a wide one leaves it as written', () => {
  const src = 'card a "Alpha step"\ncard b "Beta step"\ncard c "Gamma step"\ncard d "Delta step"\ncard e "Epsilon"\na -> b -> c -> d -> e';
  const wide = renderDiagram(src, { width: 730 }), narrow = renderDiagram(src, { width: 330 });
  assert.equal(attr(wide, 'data-fit'), '0');
  assert.equal(attr(narrow, 'data-fit'), '1');
  const size = html => attr(html, 'viewBox').split(' ').slice(2).map(Number);
  assert.ok(size(wide)[0] > size(wide)[1] && size(narrow)[1] > size(narrow)[0]);
  assert.ok(size(narrow)[0] <= 330);
  assert.equal(attr(renderDiagram('a -> b', { width: 330 }), 'data-fit'), '0'); // small enough as it is
  assert.equal(attr(renderDiagram(src), 'data-fit'), '0'); // no window: as written
});

test('markdown: a diagram block is drawn, in lists too; other code is left alone; a live block waits until closed', () => {
  const md = 'Before.\n\n```diagram\na -> b\n```\n\nAfter.\n\n```js\na -> b\n```\n';
  const html = renderMarkdown(md);
  assert.match(html, /^<p>Before\.<\/p><blank-diagram class="diagram"[\s\S]*<\/blank-diagram><p>After\.<\/p><pre><code class="language-js">a -&gt; b<\/code><\/pre>$/);
  assert.match(renderMarkdown('- item\n\n  ```diagram\n  row\n    card a\n    card b\n  ```'), /<li>[\s\S]*<blank-diagram[\s\S]*data-n="1"/);
  assert.equal(renderMarkdown('```diagram\n???\n```'), '<pre><code class="language-diagram">???</code></pre>'); // nothing to draw: the code
  // a live reply, as it is written
  const live = text => renderMarkdown(text, { live: true });
  assert.equal(live('Look:\n\n```dia'), `<p>Look:</p>${WAITING}`);
  assert.equal(live('Look:\n\n```diagram\na -> b\nb -'), `<p>Look:</p>${WAITING}`);
  assert.match(live('Look:\n\n```diagram\na -> b\n```\n\nAnd'), /<blank-diagram[\s\S]*<\/blank-diagram><p>And<\/p>$/);
  assert.equal(live('```js\nlet a'), '<pre><code class="language-js">let a</code></pre>');
  assert.equal(live('```d\nlet a'), '<pre><code class="language-d">let a</code></pre>');
  assert.match(renderMarkdown('```diagram\na -> b'), /^<blank-diagram/); // settled and never closed: drawn all the same
});

test('controls: a slider and a toggle are read with their range, start, step and unit, and are not nodes', () => {
  const m = parseDiagram('slider budget "Bench budget" 10..100 = 40 unit=% step=5\nslider Load 0..12\ntoggle cache "Cache" = on\ntoggle dark\nslider back "Backwards" 5..1 = 9\ndot a');
  assert.deepEqual(m.skipped, []);
  assert.deepEqual(ids(m.nodes), ['a']);
  assert.deepEqual(m.controls.map(c => [c.kind, c.id, c.label, c.min, c.max, c.value]), [
    ['slider', 'budget', 'Bench budget', 10, 100, 40], ['slider', 'load', 'Load', 0, 12, 0], ['toggle', 'cache', 'Cache', 0, 1, 1], ['toggle', 'dark', 'dark', 0, 1, 0],
    ['slider', 'back', 'Backwards', 1, 5, 5], // a range written backwards is turned round, a start outside it brought in
  ]);
  assert.deepEqual([m.controls[0].step, m.controls[0].unit], [5, '%']);
  assert.equal(m.vars.get('budget'), m.controls[0]);
});

test('bindings: $name drives meters, counts, flags, flows and words, scaled by /n or *n; a scene sets a control for itself', () => {
  const src = 'slider budget "Bench budget" 10..100 = 40\ntoggle cache "Cache" = on\nplane bench "Bench" "$budget% full" meter=$budget items=$budget/6 hot=$budget/12\nstack hits "Cache" ghost=$cache\npill app\napp ~> bench: $budget q/s\napp -> hits flow=$cache';
  const m = parseDiagram(src);
  assert.deepEqual(m.skipped, []);
  assert.deepEqual(m.nodes[0].a, { meter: { $: 'budget', by: 1 }, items: { $: 'budget', by: 1 / 6 }, hot: { $: 'budget', by: 1 / 12 } });
  assert.deepEqual(m.nodes[1].a, { ghost: { $: 'cache', by: 1 } });
  assert.deepEqual(m.edges[1].gate, { $: 'cache', by: 1 });
  // drawn at where the controls start: 40 of 100 is a meter at 0.4, six marks, three of them hot, and the words say so
  const html = renderDiagram(src);
  assert.match(html, /<g class="dg-node dg-plane dg-m" data-n="0" style="--m:0.4">/);
  assert.equal(html.match(/class="dg-item/g).length, 16); // room for the most the slider can ask for: the rest wait
  assert.equal(html.match(/class="dg-item dg-gone"/g).length, 16 - 6);
  assert.equal(html.match(/class="dg-item dg-hot"/g).length, 3);
  assert.match(html, />40% full<\/text>/);
  assert.match(html, />40 q\/s<\/text>/);
  assert.match(html, /<g class="dg-node dg-stack dg-ghost" data-n="1"/); // the toggle is on
  assert.match(html, /<g class="dg-edge dg-f" data-e="1">/); // and so its flow runs
  const off = renderDiagram(src.replace('= on', '= off'));
  assert.match(off, /<g class="dg-node dg-stack" data-n="1"/);
  assert.match(off, /<g class="dg-edge" data-e="1">/);
  // a scene's own value, kept inside the control's range; a name that is no control is no binding
  const scenes = parseDiagram(`${src}\nscene "full"\n  budget = 85\nscene "over"\n  $budget = 500\n  cache = off`);
  assert.deepEqual(scenes.skipped, []);
  assert.deepEqual(scenes.scenes.map(s => s.ops), [[{ t: 'var', id: 'budget', value: 85 }], [{ t: 'var', id: 'budget', value: 100 }, { t: 'var', id: 'cache', value: 0 }]]);
  assert.match(renderDiagram(`${src}\nscene "full"\n  budget = 85`), /data-n="0" style="--m:0.85">/);
  assert.match(renderDiagram('card a "costs $5" meter=$nothing'), />costs \$5<\/text>/);
  // the drawing is sized for wherever a control may stand, so moving one never needs a new layout
  const wide = n => Number(attr(renderDiagram(`slider n "N" 1..${n}\ncard a "$n"`), 'viewBox').split(' ')[2]);
  assert.ok(wide(100000000) > wide(9));
});

test('view 3d: read from the text, and without a plugin to draw it the drawing is the SVG it always was', () => {
  assert.equal(parseDiagram('view 3d\ndot a').view, '3d');
  assert.equal(parseDiagram('dot a').view, '');
  assert.deepEqual([parseDiagram('view 3d\ndot a').skipped, ids(parseDiagram('view 3d\ndot a').nodes)], [[], ['a']]);
  const src = 'card api "API" meter=60%\ndot model breathe\napi ~> model: asks', strip = html => html.replace(/ data-src="[^"]*"/, '').replace(/dg\d+-/g, 'dg-'); // (each drawing numbers its own gradients)
  const flat = renderDiagram(src), space = renderDiagram(`view 3d\n${src}`);
  assert.equal(strip(space), strip(flat)); // the same drawing: the third dimension is only ever added on the page
  assert.match(attr(space, 'data-src'), /^view 3d/); // and the text, kept whole, is what says so
  assert.doesNotMatch(space, /canvas|dg-3d|three|<script/);
  // `into=other` in a scene (a pane settling into another) is kept for whoever draws in space; flat, nothing moves
  const settled = 'direction down\ngroup bench "Bench"\n  stack a\n  stack b\nplane truth huge\na <-> truth\nscene "quiet"\n  b ghost into=Truth badge="archived"';
  assert.deepEqual(parseDiagram(settled).skipped, []);
  assert.deepEqual(parseDiagram(settled).scenes[0].ops[0].a, { ghost: true, into: 'truth', badge: 'archived' });
  assert.match(renderDiagram(settled), /<g class="dg-node dg-stack dg-ghost" data-n="1"/);
  assert.equal(strip(renderDiagram(settled.replace(' into=Truth', ''))), strip(renderDiagram(settled)));
  // the core asks for the plugin by name and for nothing else: no renderer of its own, nothing from the network
  const core = readFileSync(join(code, 'page', 'diagram.js'), 'utf8');
  assert.match(core, /import\('\/diagram3d\.js'\)\.catch\(\(\) => null\)/);
  assert.equal(core.match(/\bimport\s*\(/g).length, 1);
  assert.doesNotMatch(core, /^import |three|https?:\/\//im);
  assert.ok(!existsSync(join(code, 'page', 'diagram3d.js')) && !existsSync(join(code, 'page', 'three.module.js')));
});

test('agents are told: the opening prompt names the block and the reference, whose every example draws whole', async () => {
  const { openingPrompt } = await import('../harness/instructions.mjs');
  const prompt = openingPrompt();
  assert.match(prompt, /```diagram/);
  assert.ok(prompt.includes(join(code, 'DIAGRAMS.md')) && !prompt.includes('{diagrams}'));
  const doc = readFileSync(join(code, 'DIAGRAMS.md'), 'utf8');
  const examples = [...doc.matchAll(/```diagram\n([\s\S]*?)```/g)].map(m => m[1]);
  assert.equal(examples.length, 4);
  for (const src of examples) { assert.deepEqual(parseDiagram(src).skipped, []); assert.match(renderDiagram(src), /^<blank-diagram/); }
  // the example in the prompt's own words is a diagram too
  assert.deepEqual(parseDiagram('card api "API" "note" accent breathe big meter=60% badge="3"\ngroup "Label"\n  dot a\na -> b: label\na ~> b\nscene "Caption"\n  a ~> b').skipped, []);
});
