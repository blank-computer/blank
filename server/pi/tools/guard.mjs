// Guarded permission checks (mode: 'guarded'): auto-allows everyday reads, edits,
// builds, and tests while prompting the person before destructive or sensitive actions.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const DANGEROUS_CMD = [
  [/\brm\s+[^\n]*-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+[^\n]*-[a-zA-Z]*f[a-zA-Z]*r/, /\s(?:\/|~|\$HOME|\.\.?|\/(?:home|Users)\/[^/\s]+\/?(?:\s|$)|[^\s]*\/\.blank\b)/, 'It deletes a whole folder for good.'],
  [/\bgit\s+push\b[^\n]*(?:--force(?!-with-lease)|\s-f\b)/, null, 'It overwrites the history of a shared repository.'],
  [/\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*d)/, null, 'It throws away work that was not committed.'],
  [/\b(?:mkfs(?:\.\w+)?|fdisk|parted)\b|\bdd\b[^\n]*\bof=\/dev\//, null, 'It writes straight to a disk.'],
  [/\bchmod\s+-R\s+777\b/, null, 'It lets everyone on this computer change these files.'],
  [/\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, null, 'It downloads a program and runs it unseen.'],
  [/^\s*sudo\b/, null, 'It runs with full rights over this computer.'],
];

const SENSITIVE_SHELL = /(?:\.blank\/(?:secret|threads|record|credentials|mcp\.json)\b|\.ssh\/|\.gnupg\/)/;

function isSensitivePath(raw, home) {
  if (!raw || typeof raw !== 'string') return false;
  const full = raw.startsWith('~/') ? join(home, raw.slice(2)) : resolve(raw);
  const blankRoot = process.env.BLANK_HOME || join(home, '.blank');
  if (full === join(blankRoot, 'secret')) return 'the secret that pairs your windows';
  if (full === join(blankRoot, 'mcp.json')) return 'your MCP servers';
  if (full.startsWith(join(blankRoot, 'threads') + '/') || full.startsWith(join(blankRoot, 'record') + '/')) return 'the record of what was said';
  if (full.startsWith(join(blankRoot, 'credentials') + '/')) return 'your keys';
  if (process.env.BLANK_PI_AGENT_DIR && full.startsWith(process.env.BLANK_PI_AGENT_DIR + '/')) return 'your sign-ins';
  if (full.startsWith(join(home, '.ssh') + '/') || full.startsWith(join(home, '.gnupg') + '/')) return 'your keys';
  if (/(?:^|\/)\.env(?:\.local|\.production)?$/.test(full)) return 'a file of passwords (.env)';
  return false;
}

export function needsApproval(toolName, input = {}, home = homedir()) {
  const name = String(toolName || '').toLowerCase();
  const cmd = String(input?.command ?? input?.CommandLine ?? input?.cmd ?? '').trim();

  if (cmd || /bash|shell|command|exec|terminal/.test(name)) {
    for (const [primary, secondary, reason] of DANGEROUS_CMD) {
      if (primary.test(cmd) && (!secondary || secondary.test(cmd))) return { dangerous: true, reason };
    }
    if (/\b(?:rm|mv|truncate|shred|>)\b/.test(cmd) && SENSITIVE_SHELL.test(cmd)) {
      return { dangerous: true, reason: 'It changes the record or your keys.' };
    }
  }

  const paths = [];
  for (const k of ['file_path', 'path', 'Path', 'target', 'destination']) {
    if (typeof input?.[k] === 'string') paths.push(input[k]);
  }
  if (Array.isArray(input?.changes)) {
    for (const c of input.changes) if (typeof c?.path === 'string') paths.push(c.path);
  }
  if (/write|edit|patch|delete|remove|move|file/.test(name) || paths.length) {
    for (const p of paths) {
      const hit = isSensitivePath(p, home);
      if (hit) return { dangerous: true, reason: `It touches ${hit}.` };
    }
  }

  return { dangerous: false, reason: null };
}
