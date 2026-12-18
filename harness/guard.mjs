// Guarded permission checks (mode: 'guarded'): auto-allows everyday reads, edits,
// builds, and tests while prompting the person before destructive or sensitive actions.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const DANGEROUS_CMD = [
  [/\brm\s+[^\n]*-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+[^\n]*-[a-zA-Z]*f[a-zA-Z]*r/, /\s(?:\/|~|\$HOME|\.\.?|\/home\/[^/\s]+\/?(?:\s|$)|[^\s]*\/\.blank\b)/, 'destructive recursive delete'],
  [/\bgit\s+push\b[^\n]*(?:--force(?!-with-lease)|\s-f\b)/, null, 'force push to git remote'],
  [/\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*d)/, null, 'destructive git reset/clean'],
  [/\b(?:mkfs(?:\.\w+)?|fdisk|parted)\b|\bdd\b[^\n]*\bof=\/dev\//, null, 'low-level disk operation'],
  [/\bchmod\s+-R\s+777\b/, null, 'recursive world-writable chmod'],
  [/\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, null, 'piping remote script to shell'],
  [/^\s*sudo\b/, null, 'elevated sudo command'],
];

const SENSITIVE_SHELL = /(?:\.blank\/(?:secret|threads|record)\b|\.ssh\/|\.gnupg\/)/;

function isSensitivePath(raw, home) {
  if (!raw || typeof raw !== 'string') return false;
  const full = raw.startsWith('~/') ? join(home, raw.slice(2)) : resolve(raw);
  const blankRoot = process.env.BLANK_HOME || join(home, '.blank');
  if (full === join(blankRoot, 'secret')) return 'blank pairing secret';
  if (full.startsWith(join(blankRoot, 'threads') + '/') || full.startsWith(join(blankRoot, 'record') + '/')) return 'blank ground-truth history';
  if (full.startsWith(join(home, '.ssh') + '/') || full.startsWith(join(home, '.gnupg') + '/')) return 'SSH/GPG credentials';
  if (/(?:^|\/)\.env(?:\.local|\.production)?$/.test(full)) return 'environment secrets file (.env)';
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
      return { dangerous: true, reason: 'modifying sensitive blank or credential files' };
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
      if (hit) return { dangerous: true, reason: `modifying ${hit}` };
    }
  }

  return { dangerous: false, reason: null };
}
