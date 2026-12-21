// Standalone CLI transport for offline State replays only. Not a live harness.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
const defaultAgent = process.env.BLANK_PI_AGENT_DIR || join(homedir(), '.pi', 'agent');
const agentArgs = dir => ['--agent-dir', resolve(dir)];
function piEnv(agentDir, extra = {}) {
  const env = { ...process.env, PI_CODING_AGENT_DIR: resolve(agentDir) };
  for (const k of ['PI_CODING_AGENT_SESSION_DIR', 'BLANK_HUB_URL', 'BLANK_HUB_SECRET', 'BLANK_SECRET',
    'BLANK_THREAD', 'BLANK_FRESH', 'BLANK_PI_MCPS', 'BLANK_PI_MODE']) delete env[k];
  return { ...env, ...extra };
}

// Strict LF-only JSONL RPC transport to `pi --mode rpc`.
export function rpcServer({ cwd, args = [], env = {}, agentDir = defaultAgent, onMessage, onExit }) {
  if (!args.includes('--agent-dir')) args = [...agentArgs(agentDir), ...args];
  const child = spawn('pi', ['--mode', 'rpc', ...args], {
    cwd,
    env: piEnv(agentDir, env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let nextId = 1, closed = false, buf = '';
  const pending = new Map();

  const failAll = err => {
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      let line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === 'response' && rec.id && pending.has(rec.id)) {
        const p = pending.get(rec.id);
        pending.delete(rec.id);
        if (rec.success) p.resolve(rec.data);
        else p.reject(new Error(rec.error || `Pi ${rec.command || 'command'} failed`));
        continue;
      }
      onMessage?.(rec);
    }
  });

  child.stderr.resume();
  const stopped = err => {
    if (closed) return;
    closed = true;
    failAll(err);
    child.kill();
    onExit?.(err);
  };
  child.on('error', stopped);
  child.stdin.on('error', stopped);
  child.on('close', () => stopped(new Error('Pi stopped')));

  // One write in flight. Its callback releases the next frame after the pipe accepts it.
  let writes = Promise.resolve();
  const send = obj => {
    if (closed || !child.stdin.writable) return false;
    const line = JSON.stringify(obj) + '\n';
    writes = writes.then(() => closed || new Promise((ok, no) =>
      child.stdin.write(line, e => e ? no(e) : ok()))).catch(stopped);
    return true;
  };

  const request = (type, payload = {}) => new Promise((resolve, reject) => {
    if (closed) return reject(new Error('Pi is closed'));
    const id = `req-${nextId++}`;
    pending.set(id, { resolve, reject });
    if (!send({ id, type, ...payload })) {
      pending.delete(id);
      reject(new Error('Pi stdin is not writable'));
    }
  });

  const close = () => {
    if (closed) return;
    closed = true;
    failAll(new Error('Pi closed'));
    try { child.stdin.end(); } catch {}
    const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, 2000);
    t.unref?.();
  };

  return { request, send, close };
}
