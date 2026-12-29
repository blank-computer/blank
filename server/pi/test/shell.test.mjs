// Where a command runs: beside blank under one limit, with what plain bash would have given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const SLICE = 'app-blanktest.slice', shell = join(import.meta.dirname, '../tools/shell');
const run = (command, env) => spawnSync(shell, ['-c', command], { encoding: 'utf8', detached: true, env: { ...process.env, BLANK_COMMANDS: SLICE, ...env } });
const systemd = spawnSync('systemctl', ['--user', 'show', '-p', 'Version']).status === 0;

test('a command runs in the slice, with its own words, folder, session and exit code', { skip: !systemd }, t => {
  t.after(() => { spawnSync('systemctl', ['--user', 'stop', SLICE]); spawnSync('systemctl', ['--user', 'revert', SLICE]); });
  const r = run('cat /proc/self/cgroup; echo "$$ $(ps -o sid= -p $$)" \'$HOME %n\' "$PWD"; exit 7');
  assert.equal(r.status, 7, r.stderr);
  assert.match(r.stdout, /app-blanktest\.slice\/run-[^/]+\.scope\n(\d+) +\1 \$HOME %n \//);
  assert.ok(r.stdout.includes(process.cwd()));
  assert.equal(spawnSync('systemctl', ['--user', 'show', SLICE, '-p', 'MemoryMax', '--value'], { encoding: 'utf8' }).stdout.trim(), String(8 * 2 ** 30));
});

test('without systemd it runs all the same, and says there is no limit', () => {
  const r = run('echo ran; exit 3', { XDG_RUNTIME_DIR: '/nowhere', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere' });
  assert.deepEqual([r.status, r.stdout], [3, 'ran\n']);
  assert.match(r.stderr, /no memory limit/);
});
