// Harness registry: Pi is blank's single built-in runtime; any enabled plugin
// folder in $BLANK_HOME/plugins/<name>/ containing harness.mjs registers as a
// harness (never part of core).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { code, root as defaultRoot } from '../home.mjs';

export const BUILTIN_HARNESSES = ['pi'];

export function pluginHarnesses(base = defaultRoot) {
  const dir = join(base, 'plugins');
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter(n => /^[a-z0-9][a-z0-9-]{0,31}$/.test(n)
        && !BUILTIN_HARNESSES.includes(n)
        && !existsSync(join(dir, n, 'disabled'))
        && existsSync(join(dir, n, 'harness.mjs')))
      .sort();
  } catch {
    return [];
  }
}

export function allHarnessIds(base = defaultRoot) {
  return [...BUILTIN_HARNESSES, ...pluginHarnesses(base)];
}

export function isKnownHarness(id, base = defaultRoot) {
  return allHarnessIds(base).includes(id);
}

export async function loadHarness(id, base = defaultRoot) {
  if (id === 'pi') return import('./pi.mjs');
  if (pluginHarnesses(base).includes(id)) {
    const file = join(base, 'plugins', id, 'harness.mjs');
    const mod = await import(pathToFileURL(file).href);
    return typeof mod.default === 'function' ? await mod.default({ home: base, code }) : mod;
  }
  return null;
}
