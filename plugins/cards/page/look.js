// The person's look on the page. Its values come as /look/look.css; this brings a new one in while the page stands, and
// draws the icon as a picture where one is missing.
import { T } from './bits.js';

let name = document.title.replace(/ · .*/, '') || 'blank', at = null;
export const called = () => name;
const root = document.documentElement, base = { ...T };
const value = k => getComputedStyle(root).getPropertyValue(k).trim();
export const accent = () => value('--accent');
export const round = () => parseFloat(value('--round')) || 1;
function measure() {
  const tempo = parseFloat(value('--tempo')) || 1;
  for (const k of Object.keys(base)) T[k] = Math.round(base[k] * tempo);
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.content = value('--ground');
}
// The new sheet is there before the old one goes, so nothing stands bare between them.
export function wear({ v, name: is, draw }) {
  name = is;
  const old = document.querySelector('#look');
  if (at === null) at = new URL(old?.href ?? location.href).search.slice(1);
  if (v !== at) {
    at = v;
    const link = document.createElement('link');
    Object.assign(link, { rel: 'stylesheet', id: 'look', href: `/look/look.css?${v}` });
    link.onload = () => { old?.remove(); document.querySelector('#page').style.removeProperty('background'); measure(); dispatchEvent(new Event('resize')); };
    link.onerror = () => link.remove();
    (old ?? document.head.lastElementChild).after(link);
    const icon = document.querySelector('link[rel="icon"]');
    if (icon) icon.href = `/look/icon.svg?${v}`;
  } else measure();
  if (draw && drawing !== draw) paint(draw);
}
let drawing = null;
async function paint(v) {
  drawing = v;
  try {
    for (const [kind, from, size] of [['phone', 'icon', 512], ['mac', 'icon-mac', 1024]]) {
      const img = new Image(), canvas = document.createElement('canvas');
      img.src = `/look/${from}.svg?${v}`;
      await img.decode();
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(img, 0, 0, size, size);
      const png = await new Promise(done => canvas.toBlob(done, 'image/png'));
      await fetch(`/look/icon/${kind}?v=${v}`, { method: 'POST', body: png });
    }
  } catch (error) { console.warn('the icon stays undrawn', error); }
}

// A drawing is written in five colours (the card tool), and stands in those of the look. Any other colour is as it was written.
const FIVE = { '#ECEAE9': '--c-tray', '#D8D5D3': '--c-line', '#5E5A59': '--soft', '#121212': '--ink', '#343233': '--ink', '#FB0248': '--accent', '#F5F4F4': '--ground', '#FFFFFF': '--c-sheet', '#FFF': '--c-sheet', WHITE: '--c-sheet' };
export const dyed = c => { const it = FIVE[c.toUpperCase()]; return it ? `var(${it}, ${c})` : c; };
