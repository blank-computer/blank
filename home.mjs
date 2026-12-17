// Where blank keeps everything, and how a thread process is started.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, openSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = process.env.BLANK_HOME || join(homedir(), '.blank');
export const threadsDir = join(root, 'threads');
// Conversations from before blank, in the threads' own log shape: searched with threads/, never listed.
export const recordDir = join(root, 'record');
export const runDir = join(root, 'run');
export const threadDir = id => join(threadsDir, id);
export const logPath = id => join(threadDir(id), 'log.jsonl');
export const sockPath = id => join(runDir, `${id}.sock`);
export const code = dirname(fileURLToPath(import.meta.url));
// The code's version, shared by server and threads so stale thread processes recycle after an update.
export function codeVersion() {
  try { return readFileSync(join(code, 'VERSION'), 'utf8').trim(); } catch {}
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: code, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return JSON.parse(readFileSync(join(code, 'package.json'), 'utf8')).version; }
}
for (const dir of [root, threadsDir, recordDir, runDir]) { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); }

export const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,64}$/.test(id);

export function readMeta(id) {
  return JSON.parse(readFileSync(join(threadDir(id), 'meta.json'), 'utf8'));
}
export function writeMeta(id, meta) {
  const file = join(threadDir(id), 'meta.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(meta, null, 2) + '\n');
  renameSync(`${file}.tmp`, file);
}

// What a file is, by its name: its type for HTTP, and its kind for `shown`.
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', pdf: 'application/pdf',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', json: 'application/json',
  apk: 'application/vnd.android.package-archive',
};
export const mimeOf = path => TYPES[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';
export const kindOf = path => /^(image|video|audio)\//.exec(mimeOf(path))?.[1] ?? (/^text\/html/.test(mimeOf(path)) ? 'page' : 'file');

// The prefix a thread process is started under. On Linux with systemd it gets
// a scope of its own, so it is in no cgroup of the server's and outlives it.
function defaultLauncher() {
  if (process.platform !== 'linux') return '';
  try { execFileSync('systemd-run', ['--version'], { stdio: 'ignore' }); } catch { return ''; }
  return 'systemd-run --user --scope --quiet --collect --slice=blankthreads.slice';
}
export const launcher = (process.env.BLANK_LAUNCHER ?? defaultLauncher()).split(' ').filter(Boolean);

// Whether a thread process answers on its socket.
export function alive(id, timeout = 1000) {
  return new Promise(resolve => {
    const s = connect(sockPath(id));
    const done = ok => { clearTimeout(timer); s.destroy(); resolve(ok); };
    const timer = setTimeout(() => done(false), timeout);
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

// Starts the thread process unless it is running, detached from the caller,
// and waits for its socket.
export async function ensureThread(id) {
  if (await alive(id)) return;
  const err = openSync(join(threadDir(id), 'thread.err'), 'a');
  const argv = [...launcher, process.execPath, join(code, 'thread.mjs'), id];
  spawn(argv[0], argv.slice(1), { detached: true, stdio: ['ignore', err, err], cwd: code }).unref();
  for (let i = 0; i < 100; i++) {
    await new Promise(r => setTimeout(r, 100));
    if (await alive(id, 300)) return;
  }
  throw new Error(`thread ${id} did not start; see ${join(threadDir(id), 'thread.err')}`);
}
