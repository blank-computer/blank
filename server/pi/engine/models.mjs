// The models the person's own sign-ins reach, through plain pi-ai: ChatGPT/Codex, Google AI Ultra and the rest of Pi's
// sign-ins, Claude Max through the installed pi-claude-code provider (Claude Code owns that login).
// Pi stays the only owner of those sign-ins: tokens come from the Pi CLI (credentials.mjs), never from auth.json.
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { piCredentials } from './credentials.mjs';
import { builtinModels, googleAiUltraProvider } from '@earendil-works/pi-ai/providers/all';

export const defaultAgent = process.env.BLANK_PI_AGENT_DIR || join(homedir(), '.pi', 'agent');

// When blank runs with an isolated sign-ins folder (e.g. macOS/Linux app), fall back to the user's standard
// ~/.pi/agent if blank's own sign-ins folder does not have a login for that provider yet. Never reads auth.json
// directly — only asks the Pi CLI — and uninstall never touches ~/.pi/agent.
export function defaultFallbackAgent(agentDir = defaultAgent, home = process.env.HOME || homedir()) {
  if (process.env.BLANK_NO_SYSTEM_SIGNINS) return null;
  const sys = join(home, '.pi', 'agent');
  return resolve(agentDir) === resolve(sys) ? null : sys;
}

function isExecutableFile(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

// Standard system Claude Code CLI locations (excluding blank's own isolated copy).
export function findSystemClaude({ env = process.env, home = env.HOME || homedir(), exclude, dirs } = {}) {
  const search = dirs ?? [
    ...(env.PATH ? env.PATH.split(delimiter) : []),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const skip = exclude ? resolve(exclude) : null;
  const seen = new Set();
  const out = [];
  for (const dir of search) {
    if (!dir) continue;
    const candidate = resolve(join(dir, 'claude'));
    if (seen.has(candidate) || (skip && candidate === skip)) continue;
    seen.add(candidate);
    if (isExecutableFile(candidate)) out.push(candidate);
  }
  return out;
}

// Check blank's isolated Claude Code login first; if not logged in there, probe existing system Claude Code
// installations via `claude auth status` (never reading or copying ~/.claude credentials directly).
export async function resolveClaudeLogin({ env = process.env, home = env.HOME || homedir(), getStatus, find = findSystemClaude, signal } = {}) {
  const primary = await getStatus(env, signal);
  if (primary?.available && primary?.loggedIn) {
    return { mode: 'isolated', command: primary.command ?? null, env: null };
  }
  const isolatedCmd = env.PI_CLAUDE_CODE_COMMAND ? resolve(env.PI_CLAUDE_CODE_COMMAND) : null;
  const candidates = find({ env, home, exclude: isolatedCmd });
  for (const candidate of candidates) {
    const sysEnv = { ...env, PI_CLAUDE_CODE_COMMAND: candidate, PI_CLAUDE_CODE_CONFIG_DIR: '' };
    delete sysEnv.CLAUDE_CONFIG_DIR;
    const status = await getStatus(sysEnv, signal);
    if (status?.available && status?.loggedIn) {
      const overrideEnv = {
        PI_CLAUDE_CODE_COMMAND: candidate,
        PI_CLAUDE_CODE_CONFIG_DIR: '',
        ...(env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: join(home, '.claude') } : {}),
      };
      return { mode: 'system', command: candidate, env: overrideEnv };
    }
  }
  return { mode: 'none', command: null, env: null };
}

const CLAUDE_RESOLVE_TTL_MS = 15_000;

// Wrap pi-claude-code so blank seamlessly uses an existing system Claude Code login when blank's isolated
// sign-ins/claude is not logged in yet, while keeping isolated sign-ins/claude as the primary location.
export function withExistingClaude(provider, { getStatus, find = findSystemClaude, env: getEnv = () => process.env, home, now = Date.now } = {}) {
  let cached = null;
  async function resolveChoice(signal, { fresh = false } = {}) {
    if (!fresh && cached && cached.mode !== 'none' && now() < cached.expires) return cached;
    const baseEnv = getEnv();
    const choice = await resolveClaudeLogin({ env: baseEnv, home: home ?? (baseEnv.HOME || homedir()), getStatus, find, signal });
    cached = { ...choice, expires: now() + CLAUDE_RESOLVE_TTL_MS };
    return cached;
  }
  const wrapCtx = (ctx, choice) => {
    if (choice.mode !== 'system' || !choice.env) return ctx;
    return {
      ...ctx,
      env: async name => Object.hasOwn(choice.env, name) ? choice.env[name] : ctx.env(name),
    };
  };
  const wrapStream = fn => (model, context, options) => {
    if (cached?.mode === 'system' && cached.env) {
      return fn(model, context, { ...options, env: { ...options?.env, ...cached.env } });
    }
    return fn(model, context, options);
  };
  const apiKey = provider.auth?.apiKey;
  return {
    ...provider,
    auth: {
      ...provider.auth,
      ...(apiKey && {
        apiKey: {
          ...apiKey,
          async check({ ctx, signal }) {
            const choice = await resolveChoice(signal, { fresh: true });
            return apiKey.check({ ctx: wrapCtx(ctx, choice), signal });
          },
          async resolve({ ctx, signal }) {
            const choice = await resolveChoice(signal);
            const res = await apiKey.resolve({ ctx: wrapCtx(ctx, choice), signal });
            if (choice.mode === 'system' && choice.env) {
              return { ...res, env: { ...res.env, ...choice.env } };
            }
            return res;
          },
        },
      }),
    },
    ...(provider.fetchModels && {
      async fetchModels({ signal } = {}) {
        const choice = await resolveChoice(signal);
        if (choice.mode === 'system' && choice.env && apiKey?.resolve) {
          const baseEnv = getEnv();
          await apiKey.resolve({ ctx: wrapCtx({ env: async name => baseEnv[name] }, choice), signal });
        }
        return provider.fetchModels({ signal });
      },
    }),
    ...(provider.api && {
      api: {
        ...provider.api,
        ...(provider.api.stream && { stream: wrapStream(provider.api.stream) }),
        ...(provider.api.streamSimple && { streamSimple: wrapStream(provider.api.streamSimple) }),
      },
    }),
  };
}

// pi-claude-code is TypeScript in Pi's git checkout with no node_modules of its own, and uses one construct Node's
// type stripping refuses. jiti loads it, pointed at blank's own pi-ai so there is one instance of the library.
export async function claudeCodeProvider(agentDir = defaultAgent) {
  // It ships with blank (server/pi/claude-code, MIT, unchanged). A copy Pi fetched itself goes first, since that one is newer.
  const entry = [join(agentDir, 'git', 'github.com', 'earendil-works', 'pi-claude-code'), join(import.meta.dirname, '..', 'claude-code')].filter(Boolean)
    .map(dir => join(dir, 'src', 'provider.ts')).find(file => existsSync(file));
  if (!entry) return null;
  const alias = {};
  for (const sub of ['', '/providers/all']) alias[`@earendil-works/pi-ai${sub}`] = fileURLToPath(import.meta.resolve(`@earendil-works/pi-ai${sub}`));
  const jiti = createJiti(import.meta.url, { alias });
  const { createClaudeCodeProvider } = await jiti.import(entry);
  const { getClaudeStatus } = await jiti.import(join(dirname(entry), 'claude-cli.ts'));
  return measuredWindows(withExistingClaude(createClaudeCodeProvider(), { getStatus: getClaudeStatus }));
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

export async function openModels({ agentDir = defaultAgent, claude = true, credentials, fallbackDir = defaultFallbackAgent(agentDir), onWarn = () => {} } = {}) {
  const models = builtinModels({ credentials: credentials ?? piCredentials(agentDir, { fallbackDir }) });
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
