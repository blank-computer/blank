// Dynamic harness registry: built-ins (claude, codex, antigravity, pi) plus any
// declarative ACP-speaking CLI defined in $BLANK_HOME/harnesses.json.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root as defaultRoot } from '../home.mjs';
import { acpServer, mcpServers, openAcp } from './acp.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const BUILTIN_HARNESSES = ['claude', 'codex', 'antigravity', 'pi'];

export function customHarnesses(base = defaultRoot) {
  try {
    const raw = JSON.parse(readFileSync(join(base, 'harnesses.json'), 'utf8'));
    const map = raw?.harnesses && typeof raw.harnesses === 'object' ? raw.harnesses : raw;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
    const out = {};
    for (const [id, cfg] of Object.entries(map)) {
      const clean = String(id || '').toLowerCase().trim();
      if (!clean || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(clean) || BUILTIN_HARNESSES.includes(clean)) continue;
      if (!cfg || typeof cfg !== 'object' || cfg.disabled || !cfg.command) continue;
      out[clean] = {
        id: clean,
        name: String(cfg.name || clean),
        command: String(cfg.command),
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : ['acp'],
        versionArgs: Array.isArray(cfg.versionArgs) ? cfg.versionArgs.map(String) : ['--version'],
        install: typeof cfg.install === 'string' ? cfg.install : null,
        autoAllow: cfg.autoAllow !== false,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function allHarnessIds(base = defaultRoot) {
  return [...BUILTIN_HARNESSES, ...Object.keys(customHarnesses(base))];
}

export function isKnownHarness(id, base = defaultRoot) {
  return BUILTIN_HARNESSES.includes(id) || Boolean(customHarnesses(base)[id]);
}

function makeCustomAcpAdapter(spec) {
  return {
    id: spec.id,
    install: spec.install,
    async detect() {
      let version = null;
      try {
        const out = execFileSync(spec.command, spec.versionArgs, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
        version = /\d+\.\d+\.\d+/.exec(out)?.[0] ?? (out.trim().slice(0, 24) || 'installed');
      } catch {}
      return { installed: Boolean(version), version, can: { steer: true, images: true, subagents: true, limits: false } };
    },
    async account() {
      return { signedIn: true, plan: null };
    },
    open(options) {
      const harness = {
        id: spec.id,
        name: spec.name,
        server: acpServer(spec.name, spec.command, spec.args),
        autoAllow: spec.autoAllow,
        session: ({ cwd, mcp, mcps, hubUrl, secret }) => ({
          cwd,
          mcpServers: mcpServers(mcp, mcps, { hubUrl, secret }),
          _meta: {
            systemPrompt: {
              append: [openingPrompt(), personInstructions([
                ...globalInstructions(),
                ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md']),
              ])].filter(Boolean).join('\n\n'),
            },
          },
        }),
        async settle(current, sessionId, want, set, emit) {
          if (want.model && set.model !== want.model) {
            set.model = want.model;
            await current.request('session/set_model', { sessionId, modelId: want.model }).catch(e => {
              emit({ type: 'notice', level: 'warn', text: `${spec.name} did not take model ${want.model}: ${e.message}` });
            });
          }
        },
      };
      return openAcp(harness, options);
    },
  };
}

// The person's own layer may replace a harness's engine: $BLANK_HOME/harness/<id>.mjs is loaded in place of the
// built-in (or custom) adapter of that id. Remove the file to switch back; nothing in core changes.
export async function loadHarness(id, base = defaultRoot) {
  if (isKnownHarness(id, base)) {
    const own = join(base, 'harness', `${id}.mjs`);
    if (existsSync(own)) return import(pathToFileURL(own).href);
  }
  if (BUILTIN_HARNESSES.includes(id)) return import(`./${id}.mjs`);
  const custom = customHarnesses(base)[id];
  if (custom) return makeCustomAcpAdapter(custom);
  return null;
}
