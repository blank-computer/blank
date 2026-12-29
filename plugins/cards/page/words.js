// The words on a card, set properly: paragraphs, lists, bold, code, links and small tables. It makes elements and never
// reads text as HTML, so nothing in a message can act on the page.
import { h } from './bits.js';

const MARK = /(`+)(.+?)\1|\*\*(.+?)\*\*|(?<![\w*])\*(?=\S)([^*]+)\*(?!\w)|(?<!\w)_(?=\S)([^_]+)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()|]*[^\s<>()|.,;:!?'"”’*`])/;
const ITEM = /^(\s*)(?:[-*•+]|(\d+)[.)])\s+(.*)$/;

function inline(text) {
  const out = [];
  for (let m; (m = MARK.exec(text)); text = text.slice(m.index + m[0].length)) {
    const [, , code, bold, em, em2, name, to, bare] = m, address = to ?? bare;
    out.push(text.slice(0, m.index), code ? h('code', null, code) : bold ? h('b', null, inline(bold)) : em ?? em2 ? h('em', null, inline(em ?? em2))
      : /^(https?|mailto):/.test(address) ? h('a', { href: address, target: '_blank', rel: 'noreferrer' }, name ? inline(name) : bare.replace(/^https?:\/\/|\/$/g, '')) : inline(name));
  }
  return [...out, text];
}

function bullets(lines) {
  const [, { length: edge }, first] = ITEM.exec(lines[0]), items = [];
  // What stands further in belongs to the item above it.
  for (const line of lines) {
    const [, { length: at } = '', , words] = ITEM.exec(line) ?? [];
    if (words !== undefined && at <= edge) items.push([words]); else items.at(-1).push(line);
  }
  return h(first ? 'ol' : 'ul', first && first !== '1' && { style: `counter-reset: n ${first - 1}` }, items.map(([words, ...more]) => {
    const inset = Math.min(...more.filter(l => l.trim()).map(l => l.search(/\S/)));
    return h('li', null, inline(words), typeset(more.map(l => l.slice(inset)).join('\n')));
  }));
}

function table(lines) {
  const [head, ...rows] = lines.filter(l => !/^[\s|:-]+$/.test(l)).map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(cell => inline(cell.trim())));
  return h('div.table', null, h('table', null, h('tr', null, head?.map(cell => h('th', null, cell))), rows.map(row => h('tr', null, row.map(cell => h('td', null, cell))))));
}

export function typeset(text) {
  const lines = text.split('\n'), out = [];
  let i = 0;
  const take = test => { const from = i; while (i < lines.length && test(lines[i])) i++; return lines.slice(from, i); };
  while (i < lines.length) {
    const line = lines[i], item = ITEM.exec(line);
    if (!line.trim()) i++;
    else if (/^\s*```/.test(line)) {
      i++;
      const code = take(l => !/^\s*```/.test(l)).join('\n');
      i++;
      // Blank drew these once. The code of a drawing says nothing to him.
      out.push(/```diagram/.test(line) ? h('p.exact', null, 'There was a diagram here. It isn’t drawn any more.') : h('pre', null, code));
    }
    else if (/^#{1,6} /.test(line)) { i++; out.push(h('h3', null, inline(line.replace(/^#+ +/, '')))); }
    else if (/^ *([-*_])( *\1){2,} *$/.test(line)) { i++; out.push(h('hr')); }
    else if (/^\s*>/.test(line)) out.push(h('blockquote', null, typeset(take(l => /^\s*>/.test(l)).map(l => l.replace(/^\s*> ?/, '')).join('\n'))));
    else if (/^\s*\|/.test(line)) out.push(table(take(l => /^\s*\|/.test(l))));
    else if (item) out.push(bullets(take(l => {
      const m = ITEM.exec(l.trim() ? l : lines[i + 1] ?? '');
      return m ? m[1].length > item[1].length || !m[2] === !item[2] : /^\s{2,}\S/.test(l.trim() ? l : lines[i + 1] ?? '');
    })));
    else out.push(h('p', null, inline([line, ...(i++, take(l => l.trim() && !ITEM.test(l) && !/^(\s*(```|>|\|)|#{1,6} )/.test(l)))].join('\n'))));
  }
  return out;
}
