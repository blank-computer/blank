// The drawing on the front of a card. It is written by a model, so it is untrusted: this reads it by a short list of what
// may be in it, and everything else is refused and said. The server asks before it is kept, and the page asks again and
// makes the elements itself, so the markup is never handed to the browser as HTML.
export const ROOM = { w: 360, h: 500 };
const MOST = { size: 16_000, parts: 400, deep: 12, moving: 8 };

const n = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;
const NUMBER = new RegExp(`^${n}$`), LENGTH = new RegExp(`^${n}(?:px|em)?$`), PART = /^(?:0|1|0?\.\d+|1\.0+)$/;
const NUMBERS = /^[\d\s,.+-]+$/, PATH = /^\s*[Mm]\s*[\d.+-][MmLlHhVvCcSsQqTtAaZz\d\s,.+e-]*$/;
const COLOUR = /^(?:#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|none|transparent|currentColor|white|black)$/i;
const TURN = new RegExp(String.raw`^(?:(?:translate|scale|rotate)\([\d\s,.+-]+\)\s*)+$`);
// The one style there is: the way a circle of the class "go" travels, again and again.
const WAY = /^offset-path:\s*path\((['"])(\s*[Mm]\s*[\d.+-][MmLlHhVvCcSsQqTtAaZz\d\s,.+e-]*)\1\);?$/;
const one = (...all) => ({ test: v => all.includes(v) });

const look = { fill: COLOUR, stroke: COLOUR, 'stroke-width': LENGTH, 'stroke-linecap': one('butt', 'round', 'square'), 'stroke-linejoin': one('miter', 'round', 'bevel'),
  'stroke-dasharray': NUMBERS, 'stroke-dashoffset': LENGTH, 'fill-rule': one('nonzero', 'evenodd'), opacity: PART, 'fill-opacity': PART, 'stroke-opacity': PART, transform: TURN };
const letters = { 'font-size': LENGTH, 'font-weight': /^(?:[1-9]\d\d|normal|bold)$/, 'letter-spacing': LENGTH, 'text-anchor': one('start', 'middle', 'end'),
  'dominant-baseline': one('auto', 'middle', 'central', 'hanging', 'alphabetic') };
const shape = names => ({ ...look, ...Object.fromEntries(names.split(' ').filter(Boolean).map(k => [k, NUMBER])) });
const words = { ...look, ...letters, ...Object.fromEntries(['x', 'y', 'dx', 'dy'].map(k => [k, LENGTH])) };
const PARTS = new Map(Object.entries({
  svg: { viewBox: { test: v => v.trim().split(/[\s,]+/).join(' ') === `0 0 ${ROOM.w} ${ROOM.h}` }, xmlns: one('http://www.w3.org/2000/svg'), role: one('img'), 'aria-label': { test: v => v.length <= 300 } },
  g: { ...look, ...letters },
  path: { ...shape(''), d: PATH }, rect: shape('x y width height rx ry'), circle: { ...shape('cx cy r'), class: one('go'), style: WAY }, ellipse: shape('cx cy rx ry'), line: shape('x1 y1 x2 y2'),
  polyline: { ...shape(''), points: NUMBERS }, polygon: { ...shape(''), points: NUMBERS },
  text: words, tspan: words,
}).map(([name, may]) => [name, new Map(Object.entries(may))]));

const no = why => { throw new Error(`the drawing was refused: ${why}`); };
const short = s => JSON.stringify(s.length > 60 ? `${s.slice(0, 59)}…` : s);
const SIGNS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = s => s.replace(/&([^;&\s]{0,10};)?/g, (_, name = '') => {
  const key = name.slice(0, -1), code = /^#x[\da-f]{1,6}$/i.test(key) ? parseInt(key.slice(2), 16) : /^#\d{1,7}$/.test(key) ? +key.slice(1) : 0;
  if (Object.hasOwn(SIGNS, key)) return SIGNS[key];
  if (code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
  return no(`a bare & is written &amp;, and ${short(`&${name}`)} is not known here`);
});

// The tree of a drawing: { name, at: {attribute: value}, kids: [tree or text] }, always one svg. Throws and says why.
export function readDrawing(source) {
  if (typeof source !== 'string' || !source.trim()) no('it has to be SVG markup');
  if (source.length > MOST.size) no(`it is ${source.length} characters, and ${MOST.size} is the most`);
  if (/[^\t\n\r\x20-\ud7ff\ue000-\ufffd]/.test(source.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) no('it holds a control character');
  const text = source.trim(), whole = /^<svg[\s>]/.test(text), top = { name: '', at: {}, kids: [] }, open = [top];
  const tag = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  let at = 0, parts = 0, moving = 0;
  while (at < text.length) {
    const here = open.at(-1), next = text.indexOf('<', at), end = next < 0 ? text.length : next;
    if (end > at) {
      const said = plain(text.slice(at, end));
      if (['text', 'tspan'].includes(here.name)) here.kids.push(said);
      else if (said.trim()) no(`${short(said.trim())} stands outside a <text>`);
      at = end;
      continue;
    }
    tag.lastIndex = at;
    const m = tag.exec(text);
    if (!m) no(`${short(text.slice(at, at + 80))} is not a plain tag with its values in quotes (no comments, no scripts)`);
    const [all, closes, name, given, empty] = m;
    at += all.length;
    if (closes) {
      if (given || empty || open.length < 2 || here.name !== name) no(`</${name}> closes nothing that is open`);
      open.pop();
      continue;
    }
    const may = PARTS.get(name);
    if (!may) no(`<${name}> is not allowed, only ${[...PARTS.keys()].join(', ')}`);
    // Written with or without its <svg>: then that is the first thing, and holds all the rest.
    if ((name === 'svg') !== (whole && here === top) || name === 'svg' && parts) no('there is one <svg> at most, and it holds everything');
    const inText = ['text', 'tspan'].includes(here.name);
    if (inText !== (name === 'tspan') || !inText && !['', 'svg', 'g'].includes(here.name)) no(`<${name}> cannot stand in <${here.name || 'svg'}>`);
    if (++parts > MOST.parts) no(`it has more than ${MOST.parts} parts`);
    if (open.length > MOST.deep) no(`it is more than ${MOST.deep} deep`);
    const it = { name, at: {}, kids: [] };
    for (const [, key, quoted] of given.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g)) {
      const value = plain(quoted.slice(1, -1)), test = may.get(key);
      if (!test) no(`${key} is not allowed on <${name}>, only ${[...may.keys()].join(', ')}`);
      if (Object.hasOwn(it.at, key)) no(`<${name}> has ${key} twice`);
      if (!test.test(value)) no(`${key}=${short(value)} is not allowed on <${name}>${key === 'style' ? ", only offset-path:path('…')" : key === 'viewBox' ? `, only 0 0 ${ROOM.w} ${ROOM.h}` : ''}`);
      it.at[key] = value;
    }
    if (Boolean(it.at.class) !== Boolean(it.at.style)) no('what moves needs both class="go" and style="offset-path:path(\'…\')"');
    if (it.at.class && it.at.transform) no('what moves cannot have a transform of its own');
    if (it.at.class && ++moving > MOST.moving) no(`more than ${MOST.moving} things move`);
    here.kids.push(it);
    if (!empty) open.push(it);
  }
  if (open.length > 1) no(`<${open.at(-1).name}> is never closed`);
  const svg = whole ? top.kids[0] : { name: 'svg', at: {}, kids: top.kids };
  if (!svg.kids.some(kid => kid.name)) no('there is nothing in it');
  svg.at = { viewBox: `0 0 ${ROOM.w} ${ROOM.h}`, ...(svg.at['aria-label']?.trim() && { 'aria-label': svg.at['aria-label'].trim() }) };
  return svg;
}

// The same drawing as markup, one way of writing it. `say` may change what can be read in it, and nothing else.
const safe = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export function writeDrawing(tree, say = s => s) {
  if (typeof tree === 'string') return safe(say(tree));
  const at = Object.entries(tree.at).map(([k, v]) => ` ${k}="${safe(k === 'aria-label' ? say(v) : v)}"`).join(''), kids = tree.kids.map(kid => writeDrawing(kid, say)).join('');
  return kids ? `<${tree.name}${at}>${kids}</${tree.name}>` : `<${tree.name}${at}/>`;
}

// The way of something that moves, as the d of a path.
export const wayOf = tree => WAY.exec(tree.at.style ?? '')?.[2];
