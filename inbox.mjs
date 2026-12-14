import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAIL = join(homedir(), '.local', 'bin', 'mail');
const TTL = 60_000;
let cached = null; // { at, promise }

function run() {
  return new Promise((resolve) => {
    execFile(MAIL, ['summary'], { timeout: 5000, maxBuffer: 256 * 1024, shell: false }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(validate(JSON.parse(stdout))); } catch { resolve(null); }
    });
  });
}

function validate(data) {
  if (!data || typeof data !== 'object') return null;
  const { unread, latest } = data;
  if (!Number.isInteger(unread) || unread < 0 || !Array.isArray(latest)) return null;
  return {
    unread,
    latest: latest
      .filter((m) => m && typeof m.from === 'string' && typeof m.subject === 'string' && Number.isFinite(m.date))
      .slice(0, 3)
      .map(({ from, subject, date }) => ({ from, subject, date })),
  };
}

export async function inbox() {
  const now = Date.now();
  if (!cached || now - cached.at >= TTL) cached = { at: now, promise: run() };
  return cached.promise;
}
