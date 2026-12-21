// What every harness is told when a thread opens: blank's prompt.md and the person's own addition to it
// ($BLANK_HOME/prompt.md), then the person's instruction files the harness would not read by itself
// (including ~/.agents/AGENTS.md when the harness's own global file does not already point to it).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { code, root } from '../home.mjs';
import { readStateMode } from '../state-mode.mjs';

export function openingPrompt() {
  let own = '', stateNote = '', appName = 'blank';
  try { own = readFileSync(join(root, 'prompt.md'), 'utf8').trim(); } catch {}
  if (readStateMode()) { try { stateNote = readFileSync(join(code, 'state.md'), 'utf8').trim(); } catch {} }
  try { appName = readFileSync(join(root, 'name'), 'utf8').trim() || 'blank'; } catch {}
  const appLabel = appName.toLowerCase() === 'blank' ? 'blank' : `${appName} (built on blank)`;
  const text = [readFileSync(join(code, 'prompt.md'), 'utf8').trim(), stateNote, own].filter(Boolean).join('\n\n');
  return text
    .replaceAll('{app}', appLabel)
    .replaceAll('{memory}', root)
    .replaceAll('{search}', join(code, 'search.mjs'))
    .replaceAll('{plugins}', join(code, 'PLUGINS.md'))
    .replaceAll('{diagrams}', join(code, 'DIAGRAMS.md'))
    .replaceAll('{tidy}', join(code, 'tools', 'tidy.mjs')) + mergeNote() + setupNote();
}

export function setupNote(base = root) {
  let ob;
  try { ob = JSON.parse(readFileSync(join(base, 'onboarded'), 'utf8')); } catch { return ''; }
  const notes = [];
  if (ob?.memoryImported === false) {
    notes.push('- Past harness sessions were not imported during setup, so older history outside blank is still siloed inside individual harnesses. Do not nag; if a task ever hits missing older context (or after several threads together), briefly explain the tradeoff and use `ask` with `offer: true` to offer importing past sessions into `~/.blank/record/` (`node ~/blank/import.mjs`).');
  }
  if (ob?.mode === 'skip' || ob?.foldersOrganized === false) {
    notes.push('- The person skipped setting up a shared creations folder during setup. Do not force a prescribed folder layout — observe how they actually work across threads, and once you notice scattered outputs or friction, independently construct a folder organization tailored specifically to their workflow and propose it with `ask` (`offer: true`), always reversible via `node ~/blank/tools/organize.mjs`.');
  }
  return notes.length ? `\n\nDeferred setup context (for your awareness — never interrupt active work):\n${notes.join('\n')}` : '';
}

// Core page files an update changed while the person has their own version, in $BLANK_HOME/page or a plugin's
// page/: install.sh adds a line "<old commit> <new commit> <their file>" to $BLANK_HOME/page-updates; the agent
// that merges one removes it.
export function pageUpdates() {
  let lines = [];
  try { lines = readFileSync(join(root, 'page-updates'), 'utf8').split('\n'); } catch {}
  const by = new Map();
  for (const line of lines) {
    const [, from, to, file] = /^(\w+) (\w+) ((?:plugins\/[\w-]+\/)?page\/.+)$/.exec(line) ?? [];
    if (file && existsSync(join(root, file))) by.set(file, { file, from: by.get(file)?.from ?? from, to });
  }
  return [...by.values()];
}
function mergeNote() {
  const list = pageUpdates();
  if (!list.length) return '';
  return `\n\nAn update of blank changed page files they have their own version of. Their versions still run, without the update:\n${
    list.map(u => `- \`${join(root, u.file)}\`: what changed in the core is \`git -C ${code} diff ${u.from} ${u.to} -- ${u.file.replace(/^plugins\/[\w-]+\//, '')}\``).join('\n')}\n` +
    `Tell them, then merge each core change into their version, keeping what they changed (or delete their version if nothing of theirs is left in it), ` +
    `check the page still works, and remove that file's lines from \`${join(root, 'page-updates')}\`.`;
}

// dir and every folder above it, outermost first.
export function ancestors(dir) {
  const out = [];
  for (let at = resolve(dir); ; at = dirname(at)) { out.unshift(at); if (dirname(at) === at) return out; }
}

// The folders above the nearest one holding .git: Codex reads AGENTS.md only
// from its project root down, so these are the ones it leaves out.
export function aboveGitRoot(cwd) {
  const dirs = ancestors(cwd);
  const at = dirs.findLastIndex(dir => existsSync(join(dir, '.git')));
  return dirs.slice(0, at === -1 ? -1 : at);
}

const real = p => { try { return realpathSync(p); } catch { return null; } };

// The person's unified ~/.agents/AGENTS.md (plus any extra global files a harness does not read itself),
// skipping anything the harness already reads via its own global dotfile/symlink.
export function globalInstructions({ alreadyRead = [], also = [] } = {}) {
  const seen = new Set(alreadyRead.map(real).filter(Boolean));
  const files = [];
  for (const path of [join(homedir(), '.agents', 'AGENTS.md'), ...also]) {
    const r = real(path);
    if (!r || seen.has(r)) continue;
    let text;
    try { text = readFileSync(r, 'utf8').trim(); } catch { continue; }
    if (!text) continue;
    seen.add(r);
    files.push({ path, text });
  }
  return files;
}

// From each folder, the first of `names` it has.
export function instructionFiles(dirs, names) {
  const files = [];
  for (const dir of dirs) for (const name of names) {
    let text;
    try { text = readFileSync(join(dir, name), 'utf8').trim(); } catch { continue; }
    if (text) files.push({ path: join(dir, name), text });
    break;
  }
  return files;
}

export function personInstructions(files) {
  const seen = new Set(), unique = [];
  for (const f of files) {
    const r = real(f.path) ?? f.path;
    if (seen.has(r)) continue;
    seen.add(r);
    unique.push(f);
  }
  if (!unique.length) return '';
  return [
    '# The person\'s instructions',
    'The person keeps these instructions for the agents on their computer, in files of their own. Follow them. Where two disagree, the later file, nearer the folder this thread works in, wins.',
    ...unique.map(f => `Contents of ${f.path}:\n\n${f.text}`),
  ].join('\n\n');
}
