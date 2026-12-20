// State on a Pi thread (a Pi 1.10 extension, loaded by blank with --extension for every enabled plugin).
//
// Before a run starts it puts the thread's State in front of the model as one labelled custom message:
//   - once, in full, when this session has no mount in its context (a new session, or the mount was compacted away);
//   - after that only a short "State updated" message, and only when a watched file's mtime changed.
// It always appends and never rewrites what was sent before, so the provider's cached prefix stays valid.
//
// It reads files and nothing else: it never writes State, never touches layout.json, and takes no part in
// compaction (Pi's own defaults run as they are). A session started Fresh gets a pointer to the files, not their text.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from './lib.mjs';

export const TYPE = 'blank-state';
const LIMITS = { principles: 2400, thread: 6000, project: 2400 };
const THREAD = /^[A-Za-z0-9][\w-]{0,63}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

const read = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const mtime = path => { try { return Math.round(statSync(path).mtimeMs); } catch { return 0; } };
const clip = (text, max) => text.length <= max ? text : `${text.slice(0, max).trimEnd()}\n… (cut here; read the file for the rest)`;
const bodyOf = text => parse(text).body.trim();

// The files this thread watches: the principles, its own working context, and the project that context names.
export function watched(root, thread) {
  const files = [{ key: 'principles', rel: 'principles.md', label: 'Principles' }, { key: 'thread', rel: `threads/${thread}.md`, label: 'This thread\'s working context' }];
  const mine = read(join(root, files[1].rel)), slug = mine == null ? null : parse(mine).project;
  if (slug && SLUG.test(slug)) files.push({ key: 'project', rel: `projects/${slug}.md`, label: 'Project' });
  return files.map(f => {
    const path = join(root, f.rel), text = f.key === 'thread' ? mine : read(path);
    return { ...f, path, text, mtime: text == null ? 0 : mtime(path) };
  });
}

function section(f) {
  if (f.key === 'thread') return `## ${f.label} (${f.rel})\n${clip(f.text.trim(), LIMITS.thread)}`;
  if (f.key === 'project') {
    const d = parse(f.text);
    return `## Project: ${d.title ?? f.rel.slice(9, -3)} (${f.rel}, ${d.status})\n${clip(d.body.trim(), LIMITS.project)}`;
  }
  return `## ${f.label} (${f.rel})\n${clip(bodyOf(f.text), LIMITS[f.key])}`;
}

// A compact map of everything else in State, so the model knows what exists and where to read it. It is built
// once, for the full mount; these files are not watched, so an edit to another project never reaches this session.
const MAP = { projects: 16, people: 24, note: 110 };
const listed = (root, folder) => { try { return readdirSync(join(root, folder)).filter(f => f.endsWith('.md') && !f.startsWith('.') && SLUG.test(f.slice(0, -3))).sort(); } catch { return []; } };
export function atlas(root, files = []) {
  const mine = files.find(f => f.key === 'project')?.rel;
  const projects = listed(root, 'projects').map(f => ({ rel: `projects/${f}`, slug: f.slice(0, -3), ...parse(read(join(root, 'projects', f)) ?? '') }))
    .filter(p => p.status !== 'done').sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active') || (a.slug < b.slug ? -1 : 1));
  const people = listed(root, 'people').map(f => { const t = parse(read(join(root, 'people', f)) ?? '').title, slug = f.slice(0, -3); return t && t.toLowerCase() !== slug ? `${slug} (${t})` : slug; });
  const short = s => s.length <= MAP.note ? s : `${s.slice(0, MAP.note).trimEnd()}…`;
  const lines = projects.slice(0, MAP.projects).map(p => `- ${p.rel}: ${p.title ?? p.slug}${p.status === 'active' ? '' : ` (${p.status})`}${p.rel === mine ? ' (this thread\'s project, above)' : p.note ? `. ${short(p.note)}` : ''}`);
  if (projects.length > MAP.projects) lines.push(`- …and ${projects.length - MAP.projects} more in projects/`);
  if (people.length) lines.push(`- people/<slug>.md: ${people.slice(0, MAP.people).join(', ')}${people.length > MAP.people ? `, and ${people.length - MAP.people} more` : ''}`);
  lines.push('- Beyond State: creations are in ~/workbench/<name>/; everything said and shown is verbatim in ~/.blank/threads/ and record/ (Ground Truth), searched with memory_search.');
  return `## Map of State\n${lines.join('\n')}`;
}

const rules = (root, thread) => [
  '## Working with State',
  `- State is plain Markdown in ${root}/: principles.md, projects/<slug>.md, people/<slug>.md, threads/<id>.md. The files are the truth and this is a snapshot: read and edit them with your own file tools.`,
  `- threads/${thread}.md is yours. Keep it short and current when a decision lands (not every turn). Its header: title, project: <slug>, sources: [thread ids].`,
  '- A project or person file is shared: change it deliberately, and from a sub-thread write to your own thread file instead.',
  '- Never write layout.json; it holds where the person placed things on the canvas.',
  '- principles.md holds what the person has said outright. Something you inferred about their preferences is not a standing instruction: do not add it there unless they confirm it.',
  '',
  '## How State and Mind work, and how to improve them',
  '- It is all one small plugin, ~/.blank/plugins/state/: pi-ext.mjs mounts this block, lib.mjs reads the Markdown and its links into the graph, plugin.mjs serves /mind/card and /mind/api/*, and page/ draws Mind in 2D and 3D.',
  '- State is meant to get sharper by being used: as you work, fix a stale note, add a missing link or source, split or merge a file that no longer fits.',
  '- When the structure, this mount or the Mind view gets in the way of using context well, read that plugin and improve it. Prefer taking something away to adding a layer, and run its test.mjs.',
  '- Two things stay the person\'s whatever you change: their layout.json is never overwritten, and nothing inferred goes into principles.md unconfirmed.',
].join('\n');

export function fullText(root, thread, files) {
  const parts = files.filter(f => f.text != null && f.text.trim()).map(section);
  if (!files.find(f => f.key === 'thread')?.text?.trim()) parts.push(`## This thread's working context (threads/${thread}.md)\n(No file yet. Write one when there is something worth keeping.)`);
  return `<blank-state thread="${thread}">\nState mounted by blank: living working context for this thread, as of now.\n\n${parts.join('\n\n')}\n\n${atlas(root, files)}\n\n${rules(root, thread)}\n</blank-state>`;
}
export function updateText(thread, changed) {
  const parts = changed.map(f => f.text == null ? `## ${f.rel}\n(This file was removed.)` : section(f));
  return `<blank-state thread="${thread}" update="true">\nState updated since it was mounted here. These newer versions replace the earlier ones above.\n\n${parts.join('\n\n')}\n</blank-state>`;
}
export const freshText = (root, thread) =>
  `<blank-state thread="${thread}" fresh="true">\nThis session was started fresh, so earlier State is not mounted. It is still on disk in ${root}/ (principles.md, projects/, people/, threads/${thread}.md) if you need it.\n</blank-state>`;

// What this session's context already holds, read from its own entries: the last full mount still in context (not
// summarised away by a compaction) and every update after it.
export function mountedIn(entries) {
  if (entries.some(e => e?.type === 'custom' && e.customType === TYPE && e.data?.fresh)) return { fresh: true };
  let kept = 0;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]?.type === 'compaction') {
    const at = entries.findIndex(e => e?.id === entries[i].firstKeptEntryId);
    kept = at >= 0 && at < i ? at : i;
    break;
  }
  let files = null;
  for (let i = kept; i < entries.length; i++) {
    const e = entries[i], d = e?.type === 'custom_message' && e.customType === TYPE ? e.details : null;
    if (!d?.files) continue;
    if (d.kind === 'full') files = { ...d.files };
    else if (files) Object.assign(files, d.files);
  }
  return { fresh: false, files };
}

export function createMount({ root, thread, fresh = false, appendEntry = null }) {
  let memory = null; // used only if the session's entries cannot be read
  const message = (kind, content, files) => ({ message: { customType: TYPE, content, display: false, details: { v: 1, kind, files } } });
  return {
    sessionStart(event) {
      memory = null;
      if (event?.reason === 'new') fresh = true;
    },
    before(_event, ctx) {
      let seen;
      try { seen = mountedIn(ctx.sessionManager.getBranch()); } catch { seen = memory ?? { fresh: false, files: null }; }
      if (seen.fresh) return;
      if (fresh) {
        fresh = false;
        memory = { fresh: true };
        try { appendEntry?.(TYPE, { fresh: true }); } catch {}
        return message('fresh', freshText(root, thread), {});
      }
      const files = watched(root, thread), now = Object.fromEntries(files.map(f => [f.rel, f.mtime]));
      if (!seen.files) {
        if (!files.some(f => f.text != null)) return; // no State on this computer yet: say nothing
        memory = { fresh: false, files: now };
        return message('full', fullText(root, thread, files), now);
      }
      const changed = files.filter(f => (seen.files[f.rel] ?? 0) !== f.mtime);
      if (!changed.length) return;
      memory = { fresh: false, files: { ...seen.files, ...now } };
      return message('update', updateText(thread, changed), Object.fromEntries(changed.map(f => [f.rel, f.mtime])));
    },
  };
}

export const isFreshEnv = val => /^([1-9]\d*|true|yes)$/i.test(String(val ?? '').trim());

export default function (pi) {
  const thread = process.env.BLANK_THREAD;
  if (!thread || !THREAD.test(thread)) return; // not a blank thread: nothing to mount
  const root = process.env.BLANK_STATE_DIR || join(process.env.BLANK_HOME || join(homedir(), '.blank'), 'state');
  const mount = createMount({
    root, thread,
    fresh: isFreshEnv(process.env.BLANK_FRESH),
    appendEntry: (type, data) => pi.appendEntry?.(type, data),
  });
  pi.on('session_start', event => { mount.sessionStart(event); });
  pi.on('before_agent_start', (event, ctx) => mount.before(event, ctx));
}
