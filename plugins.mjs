// Plugins: the person's own additions to imperfect, one folder each in $IMPERFECT_HOME/plugins/, never in this code,
// so updates leave them alone. PLUGINS.md says what a plugin is; this is all of the loading.
//
// Loaded once by each process that uses them: the server (routes, page files), every thread (prompt, tools, events)
// and a thread's tool server (which tools to name). One that fails, loading or later, is said and left out: the rest
// of imperfect carries on.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { code, root } from './home.mjs';

const dir = join(root, 'plugins');
// What a plugin is given: where things are, and the server, asked with the secret (its own routes are there).
const imperfect = { home: root, code,
  server: (path, init = {}) => fetch(`http://127.0.0.1:${process.env.IMPERFECT_V2_PORT || 5070}${path}`,
    { ...init, headers: { ...init.headers, authorization: `Bearer ${readFileSync(join(root, 'secret'), 'utf8').trim()}` } }) };

export const plugins = [], failed = [];
const fail = (name, what, e) => {
  const error = `${what}: ${e?.message ?? e}`;
  console.error(`imperfect: the plugin "${name}" ${error}`);
  if (!failed.some(f => f.name === name && f.error === error)) failed.push({ name, error });
};
let names = [];
try { names = readdirSync(dir).filter(n => /^[\w-]+$/.test(n) && existsSync(join(dir, n, 'plugin.mjs'))).sort(); } catch {}
for (const name of names) {
  try {
    const made = (await import(pathToFileURL(join(dir, name, 'plugin.mjs')).href)).default;
    const plugin = typeof made === 'function' ? await made(imperfect) : made;
    if (!plugin || typeof plugin !== 'object') throw new Error('plugin.mjs has no default export');
    plugins.push({ ...plugin, name });
  } catch (e) { fail(name, 'did not load', e); }
}

// thread: { id, meta, save() }. Each of these asks every plugin and passes over one that throws.
export function toolsFor(thread) {
  return plugins.flatMap(p => {
    try { return (p.tools?.(thread) ?? []).map(t => ({ ...t, plugin: p.name })); } catch (e) { fail(p.name, 'could not list its tools', e); return []; }
  });
}
export function promptsFor(thread) {
  return plugins.flatMap(p => {
    try { const text = p.prompt?.(thread); return text ? [String(text)] : []; } catch (e) { fail(p.name, 'could not give its prompt', e); return []; }
  });
}
export function eventFor(event, thread) {
  for (const p of plugins) try { p.event?.(event, thread); } catch (e) { fail(p.name, `failed on a ${event.type} event`, e); }
}
// A route is behind the secret, after every route of the core's own: 'GET /path' → handler.
export const routeFor = (method, path) => plugins.find(p => p.routes?.[`${method} ${path}`])?.routes[`${method} ${path}`];
// A plugin's page/ sits between the person's own page/ and the core's.
export const pageFiles = file => plugins.map(p => join(dir, p.name, 'page', file));
