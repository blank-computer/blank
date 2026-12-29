// The models the person's own sign-ins reach, through plain pi-ai: ChatGPT/Codex, Google AI Ultra and the rest of Pi's
// sign-ins, Claude Max through the installed pi-claude-code provider (Claude Code owns that login).
// Pi stays the only owner of those sign-ins: tokens come from the Pi CLI (credentials.mjs), never from auth.json.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { piCredentials } from './credentials.mjs';
import { builtinModels, googleAiUltraProvider } from '@earendil-works/pi-ai/providers/all';

export const defaultAgent = process.env.BLANK_PI_AGENT_DIR || join(homedir(), '.pi', 'agent');

// pi-claude-code is TypeScript in Pi's git checkout with no node_modules of its own, and uses one construct Node's
// type stripping refuses. jiti loads it, pointed at blank's own pi-ai so there is one instance of the library.
export async function claudeCodeProvider(agentDir = defaultAgent) {
  // It ships with blank (server/pi/claude-code, MIT, unchanged). A copy Pi fetched itself goes first, since that one is newer.
  const entry = [join(agentDir, 'git', 'github.com', 'earendil-works', 'pi-claude-code'), join(import.meta.dirname, '..', 'claude-code')].filter(Boolean)
    .map(dir => join(dir, 'src', 'provider.ts')).find(file => existsSync(file));
  if (!entry) return null;
  const alias = {};
  for (const sub of ['', '/providers/all']) alias[`@earendil-works/pi-ai${sub}`] = fileURLToPath(import.meta.resolve(`@earendil-works/pi-ai${sub}`));
  const { createClaudeCodeProvider } = await createJiti(import.meta.url, { alias }).import(entry);
  return measuredWindows(createClaudeCodeProvider());
}

// The provider calls any model it does not know yet a 200k one, and Durable would then summarize a conversation
// at about 163k (window.mjs). These are the limits Claude Code itself reports (`claude -p --output-format json`, modelUsage).
const MEASURED = { 'claude-opus-5-6': [1_000_000, 128_000], 'claude-sonnet-5-6': [1_000_000, 128_000] };
export function measuredWindows(provider) {
  const fix = m => MEASURED[m.id] ? { ...m, contextWindow: MEASURED[m.id][0], maxTokens: MEASURED[m.id][1] } : m;
  const wrapped = { ...provider, getModels: () => provider.getModels().map(fix) };
  if (provider.getAllModels) wrapped.getAllModels = () => provider.getAllModels().map(fix);
  return wrapped;
}

export async function openModels({ agentDir = defaultAgent, claude = true, credentials, onWarn = () => {} } = {}) {
  const models = builtinModels({ credentials: credentials ?? piCredentials(agentDir) });
  if (!models.getProvider('google-ai-ultra')) models.setProvider(googleAiUltraProvider(PI_ONLY_GOOGLE_CLIENT));
  if (claude) {
    try { const p = await claudeCodeProvider(agentDir); if (p) models.setProvider(p); }
    catch (e) { onWarn(`Claude Code provider did not load: ${e.message}`); }
  }
  return models;
}

// pi-ai must never refresh a Google token itself: that needs the Google client "approved by Google for pi only".
// credentials.mjs never lets it try (Pi does every refresh); if that ever broke, this says so instead of a crash.
const piOnly = () => { throw new Error('only Pi may renew this Google AI Ultra sign-in; blank asked pi-ai to, which is a bug in engine/credentials.mjs'); };
const PI_ONLY_GOOGLE_CLIENT = { get clientId() { return piOnly(); }, get clientSecret() { return piOnly(); } };

export const modelKey = m => `${m.provider}/${m.id}`;

// What can answer right now, as blank lists models: [key, label]. Each provider is asked by itself: a sign-in that broke
// takes its own models away and never the others'.
export async function available(models, { network = true, onWarn = () => {} } = {}) {
  await models.refresh({ allowNetwork: network }).catch(() => {});
  const lists = await Promise.all(models.getProviders().map(p => models.getAvailable(p.id)
    .catch(e => { onWarn(`${p.id} is left out: ${e.message}`); return []; })));
  return lists.flat().map(m => [modelKey(m), m.name && m.name !== m.id ? `${m.name} (${m.provider})` : modelKey(m)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const models = await openModels({ onWarn: console.error });
  const list = await available(models, { onWarn: console.error });
  const by = {};
  for (const [key] of list) (by[key.split('/')[0]] ??= []).push(key.slice(key.indexOf('/') + 1));
  for (const [provider, ids] of Object.entries(by)) console.log(`${provider} (${ids.length}): ${ids.join(', ')}`);
  if (!list.length) console.log('No models available.');
  process.exit(0);
}
