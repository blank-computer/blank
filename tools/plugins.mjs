#!/usr/bin/env node
// The person's plugins, from a terminal or an agent ($IMPERFECT_HOME/plugins; PLUGINS.md):
//   node tools/plugins.mjs list
//   node tools/plugins.mjs reload                    load them again, after one was changed
//   node tools/plugins.mjs disable <name> | enable <name>
//   node tools/plugins.mjs install <git address or folder> [name]
// install only fetches: what comes from someone else stays disabled until it has been read and enabled.
// A running imperfect takes each change at once; one that is not running takes it when it starts.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { root } from '../home.mjs';

const dir = join(root, 'plugins'), [command, arg, as] = process.argv.slice(2);
const die = text => { console.error(text); process.exit(1); };
// Asks the server; null when imperfect is not running (the folders alone are then the truth).
async function server(body) {
  try {
    const r = await fetch(`http://127.0.0.1:${process.env.IMPERFECT_V2_PORT || 5070}/plugins`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${readFileSync(join(root, 'secret'), 'utf8').trim()}` }, signal: AbortSignal.timeout(20_000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
const show = async now => {
  now ??= await server();
  if (!now) return console.log('imperfect is not running here: the change is taken when it starts.');
  if (!now.length) return console.log(`No plugins in ${dir}.`);
  for (const p of now) console.log(`${p.name}: ${!p.enabled ? 'disabled' : p.error ? `FAILED, ${p.error}` : p.loaded ? 'running' : 'not loaded'}`);
};
const named = () => { if (!/^[\w-]+$/.test(arg ?? '') || !existsSync(join(dir, arg, 'plugin.mjs'))) die(`no plugin ${arg ?? ''} in ${dir}`); return join(dir, arg, 'disabled'); };

if (command === 'list') await show();
else if (command === 'reload') await show(await server({}));
else if (command === 'disable') { writeFileSync(named(), ''); await show(await server({})); }
else if (command === 'enable') { const marker = named(); if (existsSync(marker)) unlinkSync(marker); await show(await server({})); }
else if (command === 'install' && arg) {
  const local = existsSync(arg), name = as ?? basename(arg.replace(/\/+$/, '')).replace(/\.git$/, '').replace(/^imperfect-(plugin-)?/, '');
  if (!/^[\w-]+$/.test(name)) die(`"${name}" cannot be a plugin's name (letters, digits, - and _): give one after the address`);
  const to = join(dir, name);
  if (existsSync(to)) die(`${to} is already there: remove it first, or give another name after the address`);
  mkdirSync(dir, { recursive: true });
  try {
    if (local) cpSync(resolve(arg), to, { recursive: true, filter: from => !/(^|\/)(node_modules|\.git)$/.test(from) });
    else execFileSync('git', ['clone', '--quiet', '--depth', '1', '--', arg, to], { stdio: ['ignore', 'inherit', 'inherit'] });
    if (!existsSync(join(to, 'plugin.mjs'))) throw new Error('there is no plugin.mjs in it');
  } catch (e) { rmSync(to, { recursive: true, force: true }); die(`could not install ${arg}: ${e.message}`); }
  writeFileSync(join(to, 'disabled'), '');
  console.log(`Installed in ${to}, disabled. A plugin runs as you, with everything you can reach: read ${join(to, 'plugin.mjs')} first, then\n  node ${process.argv[1]} enable ${name}`);
}
else die('usage: plugins.mjs list | reload | enable <name> | disable <name> | install <git address or folder> [name]');
