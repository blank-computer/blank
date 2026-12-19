// Plugins: the person's own additions to blank, one folder each in $BLANK_HOME/plugins/, never in this code,
// so updates leave them alone. PLUGINS.md says what a plugin is; this is all of the loading.
//
// Each process that uses them loads them for itself: the server (routes, page files), every thread (prompt, tools,
// events) and a thread's tool server (which tools to name). One that fails, loading or later, is said and left out:
// the rest of blank carries on. A folder holding a file named `disabled` is not loaded.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import module from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { code, root } from './home.mjs';

export const dir = join(root, 'plugins');
// What a plugin is given: where things are, and the server, asked with the secret (its own routes are there).
const blank = { home: root, code,
  server: (path, init = {}) => fetch(`http://127.0.0.1:${process.env.BLANK_PORT || 5070}${path}`,
    { ...init, headers: { ...init.headers, authorization: `Bearer ${readFileSync(join(root, 'secret'), 'utf8').trim()}` } }) };

// A reload imports plugin.mjs anew under the next generation (?v=N); this hook hands the same generation to the
// plugin's own modules (what it imports by a relative path), so the whole plugin is the new one, not only its first
// file. By the path it asked for, not where the file turned out to be: a plugins folder is often behind a symlink.
const folderUrl = path => { try { path = realpathSync(path); } catch {} return pathToFileURL(path).href + '/'; };
// A separate data root can itself live under the checkout (including isolated test homes).
const core = folderUrl(code), pluginRoot = folderUrl(dir);
const again = /[?&](v=\d+)/;
const fresh = (specifier, r, parent) => { const v = again.exec(parent ?? '')?.[1]; return v && /^\.\.?\//.test(specifier) && r.url.startsWith('file:') && (!r.url.startsWith(core) || r.url.startsWith(pluginRoot)) && !again.test(r.url) ? { ...r, url: `${r.url}?${v}` } : r; };
try {
  if (module.registerHooks) module.registerHooks({ resolve: (specifier, context, next) => fresh(specifier, next(specifier, context), context.parentURL) });
  else module.register(`data:text/javascript,${encodeURIComponent(`let core, pluginRoot; const again = /[?&](v=\\d+)/; export const initialize = d => { ({ core, pluginRoot } = d); };
    export async function resolve(specifier, context, next) { const r = await next(specifier, context), v = again.exec(context.parentURL ?? '')?.[1];
      return v && /^\\.\\.?\\//.test(specifier) && r.url.startsWith('file:') && (!r.url.startsWith(core) || r.url.startsWith(pluginRoot)) && !again.test(r.url) ? { ...r, url: r.url + '?' + v } : r; }`)}`, { data: { core, pluginRoot } });
} catch {}

export const plugins = [], failed = [];
const fail = (name, what, e) => {
  const error = `${what}: ${e?.message ?? e}`;
  console.error(`blank: the plugin "${name}" ${error}`);
  if (!failed.some(f => f.name === name && f.error === error)) failed.push({ name, error });
};
const folders = () => { try { return readdirSync(dir).filter(n => /^[\w-]+$/.test(n) && existsSync(join(dir, n, 'plugin.mjs'))).sort(); } catch { return []; } };
const off = name => existsSync(join(dir, name, 'disabled'));
// Every plugin folder, for the person and their agents: on or off, running or why not, plus any optional Settings panel.
export const list = () => folders().map(name => {
  const p = plugins.find(x => x.name === name);
  const raw = p?.settings;
  const settings = raw && typeof raw.path === 'string' && raw.path.startsWith('/')
    ? { title: String(raw.title || name), path: raw.path, ...(raw.summary ? { summary: String(raw.summary) } : {}) }
    : null;
  return { name, enabled: !off(name), loaded: Boolean(p), error: failed.find(f => f.name === name)?.error ?? null, ...(settings ? { settings } : {}) };
});

// start and stop are a plugin's own (PLUGINS.md); neither may stop the rest.
const hook = async (p, name, arg) => { try { await p[name]?.(arg); } catch (e) { fail(p.name, `failed in ${name}`, e); } };
let generation = 0, place = null;
// Loads the plugins, or loads them again (reason 'reload'). The new ones are made whole first; only then are the old
// ones stopped and the new started, so one that no longer loads keeps its earlier version running, and says so.
export async function load(where, reason = 'startup') {
  place = where;
  const v = ++generation, next = [], problems = [];
  for (const name of folders().filter(n => !off(n))) {
    try {
      const made = (await import(`${pathToFileURL(join(dir, name, 'plugin.mjs')).href}?v=${v}`)).default;
      const plugin = typeof made === 'function' ? await made(blank) : made;
      if (!plugin || typeof plugin !== 'object') throw new Error('plugin.mjs has no default export');
      next.push({ ...plugin, name });
    } catch (e) {
      const before = plugins.find(p => p.name === name);
      if (before) next.push(before);
      problems.push([name, before ? 'did not reload (its earlier version keeps running)' : 'did not load', e]);
    }
  }
  const old = plugins.filter(p => !next.includes(p)), fresh = next.filter(p => !plugins.includes(p));
  failed.length = 0;
  for (const [name, what, e] of problems) fail(name, what, e);
  // The tool server only names tools: nothing of a plugin's is started there.
  if (where !== 'tools') for (const p of old) await hook(p, 'stop', { where, reason: !folders().includes(p.name) ? 'removed' : off(p.name) ? 'disabled' : reason });
  plugins.splice(0, plugins.length, ...next);
  if (where !== 'tools') for (const p of fresh) await hook(p, 'start', { where, reason });
  return list();
}
// The process is ending: each plugin may tidy up, briefly.
export const stopAll = (reason = 'quit') => Promise.race([Promise.all(plugins.map(p => hook(p, 'stop', { where: place, reason }))), new Promise(r => setTimeout(r, 2000))]);

// thread: { id, meta, save() }. Each of these asks every plugin and passes over one that throws.
export function toolsFor(thread) {
  return plugins.flatMap(p => {
    try { return (p.tools?.(thread) ?? []).map(t => ({ ...t, plugin: p.name })); } catch (e) { fail(p.name, 'could not list its tools', e); return []; }
  });
}
// Pi owns its retries and compaction. The legacy Bench reset hooks must not drive a second run.
const runsHere = (p, thread) => p.name !== 'bench' || thread.meta.harness !== 'pi';
export function promptsFor(thread) {
  return plugins.flatMap(p => {
    if (!runsHere(p, thread)) return [];
    try { const text = p.prompt?.(thread); return text ? [String(text)] : []; } catch (e) { fail(p.name, 'could not give its prompt', e); return []; }
  });
}
export function eventFor(event, thread) {
  for (const p of plugins) if (runsHere(p, thread)) try { p.event?.(event, thread); } catch (e) { fail(p.name, `failed on a ${event.type} event`, e); }
}
// A route is behind the secret, after every route of the core's own: 'GET /path' → handler.
export const routeFor = (method, path) => plugins.find(p => p.routes?.[`${method} ${path}`])?.routes[`${method} ${path}`];
// A plugin's page/ sits between the person's own page/ and the core's.
export const pageFiles = file => plugins.map(p => join(dir, p.name, 'page', file));
