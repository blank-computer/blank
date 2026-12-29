// Names put right after the recogniser: names.txt lists "heard, heard => meant";
// nothing after the arrow leaves those words alone.
import { readFileSync, statSync } from 'node:fs';

export function parse(source) {
  const meant = new Map();
  for (const line of source.split('\n')) {
    const [heard, name] = line.replace(/^\s*#.*/, '').split('=>').map(part => part.trim());
    if (heard && name !== undefined) for (const form of heard.split(',')) {
      const key = form.trim().toLowerCase().replace(/\s+/g, ' ');
      if (key) meant.set(key, name);
    }
  }
  if (!meant.size) return text => text;
  const forms = [...meant.keys()].sort((a, b) => b.length - a.length)
    .map(form => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
  const known = new RegExp(`(?<![\\p{L}\\p{N}_./@-])(?:${forms.join('|')})(?![\\p{L}\\p{N}_/@-]|\\.\\p{L})`, 'giu');
  return text => text.replace(known, said => meant.get(said.toLowerCase().replace(/\s+/g, ' ')) || said);
}

// The file is read again whenever it changes; without one, the words stay as heard.
export function names(file) {
  let stamp = null, fix = text => text;
  return text => {
    try {
      const { mtimeMs } = statSync(file);
      if (mtimeMs !== stamp) { fix = parse(readFileSync(file, 'utf8')); stamp = mtimeMs; }
    } catch { stamp = null; fix = words => words; }
    return fix(text);
  };
}
