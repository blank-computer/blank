// install.sh updating a real clone, with npm and the service manager stubbed out: what the person changed is never lost and
// never stops an update. Their own page files stay, a core file they have their own version of is noted for their
// agent to merge, and edits left in the code's page/ move to their data folder.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const installer = new URL('../install.sh', import.meta.url).pathname;
const put = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); };
const read = file => readFileSync(file, 'utf8');

function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'blank-install-'));
  const origin = join(tmp, 'origin'), dir = join(tmp, 'blank'), data = join(tmp, 'data'), bin = join(tmp, 'bin');
  const git = (at, ...args) => execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  mkdirSync(origin); mkdirSync(data); mkdirSync(bin);
  // No npm and no service manager: the installer stops after the code, saying how to start it by hand. node sits
  // beside the stubs because the installer puts node's own folder first on the PATH: the real systemctl must never be reached.
  symlinkSync(process.execPath, join(bin, 'node'));
  for (const [name, body] of [['npm', 'exit 0'], ['systemctl', 'exit 1'], ['launchctl', 'exit 1']]) { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); }
  git(origin, 'init', '-q', '-b', 'main');
  const publish = (files, message) => { for (const [f, text] of Object.entries(files)) put(join(origin, f), text); git(origin, 'add', '-A'); git(origin, 'commit', '-qm', message); return git(origin, 'rev-parse', 'HEAD'); };
  const first = publish({ 'page/app.js': 'core app 1\n', 'page/style.css': 'core style 1\n', 'page/voice.js': 'core voice 1\n', 'server.mjs': 'core server 1\n' }, 'one');
  execFileSync('git', ['clone', '-q', '--single-branch', '--branch', 'main', origin, dir]);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: tmp, BLANK_DIR: dir, BLANK_HOME: data, BLANK_REPO: origin };
  delete env.BLANK_BRANCH;
  const install = Object.assign(() => spawnSync('sh', [installer], { encoding: 'utf8', env }), { env });
  return { tmp, origin, dir, data, git, publish, install, first };
}

test('an update leaves their own page alone, notes the core files it changed under them, and moves edits out of the code folder', () => {
  const { dir, data, git, publish, install, first } = setup();
  put(join(data, 'page', 'app.js'), 'their app\n');        // their own version of a core file the update changes
  put(join(data, 'plugins', 'mine', 'page', 'app.js'), 'a plugin\'s app\n'); // a plugin of theirs has its own too
  put(join(data, 'page', 'voice.js'), 'their voice\n');    // ... and of one it does not
  put(join(dir, 'page', 'style.css'), 'edited in the code folder\n'); // a stray edit, of a file the update changes
  put(join(dir, 'page', 'mine.js'), 'a file of their own, left in the code folder\n');
  const second = publish({ 'page/app.js': 'core app 2\n', 'page/style.css': 'core style 2\n', 'server.mjs': 'core server 2\n' }, 'two');

  const run = install();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /no user services/); // the stubs were the ones run
  assert.equal(git(dir, 'rev-parse', 'HEAD'), second);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(read(join(dir, 'page', 'style.css')), 'core style 2\n');
  // Theirs, untouched or carried over.
  assert.equal(read(join(data, 'page', 'app.js')), 'their app\n');
  assert.equal(read(join(data, 'page', 'style.css')), 'edited in the code folder\n');
  assert.equal(read(join(data, 'page', 'mine.js')), 'a file of their own, left in the code folder\n');
  assert.ok(!existsSync(join(dir, 'page', 'mine.js')));
  // Noted: the two core files that changed under a version of theirs, with the commits either side. Not voice.js.
  assert.deepEqual(read(join(data, 'page-updates')).trim().split('\n').sort(), [`${first} ${second} page/app.js`, `${first} ${second} page/style.css`, `${first} ${second} plugins/mine/page/app.js`]);
  assert.match(run.stdout, /page\/app\.js, and you have your own version/);
  assert.match(git(dir, 'diff', first, second, '--', 'page/app.js'), /\+core app 2/); // the diff their agent is pointed at

  // Again with nothing new: nothing more is noted.
  assert.equal(install().status, 0);
  assert.equal(read(join(data, 'page-updates')).trim().split('\n').length, 3);
});

test('an edit in the code folder never replaces a version they already have: both are kept', () => {
  const { dir, data, publish, install } = setup();
  put(join(data, 'page', 'app.js'), 'their app\n');
  put(join(dir, 'page', 'app.js'), 'edited in the code folder\n');
  publish({ 'page/app.js': 'core app 2\n' }, 'two');
  assert.equal(install().status, 0);
  assert.equal(read(join(data, 'page', 'app.js')), 'their app\n');
  const kept = readdirSync(join(data, 'page')).filter(f => f.startsWith('app.js.from-code-'));
  assert.equal(kept.length, 1);
  assert.equal(read(join(data, 'page', kept[0])), 'edited in the code folder\n');
  assert.equal(read(join(dir, 'page', 'app.js')), 'core app 2\n');
});

test('an edit outside page/ that the update would overwrite stops it, touching nothing, and says where changes belong', () => {
  const { dir, data, git, publish, install, first } = setup();
  put(join(dir, 'server.mjs'), 'their server\n');
  publish({ 'server.mjs': 'core server 2\n' }, 'two');
  const run = install();
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /outside page\//);
  assert.ok(run.stderr.includes(join(data, 'page')));
  assert.equal(read(join(dir, 'server.mjs')), 'their server\n');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), first);
});

test('a first install clones main into the code folder, and stops at a folder that is not blank', () => {
  const { tmp, origin, git, install, first } = setup();
  const dir = join(tmp, 'fresh');
  const run = spawnSync('sh', [installer], { encoding: 'utf8', env: { ...install.env, BLANK_DIR: dir } });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /Getting blank \(main\)/);
  assert.deepEqual([git(dir, 'symbolic-ref', '--short', 'HEAD'), git(dir, 'rev-parse', 'HEAD')], ['main', first]);
  assert.equal(git(dir, 'remote', 'get-url', 'origin'), origin);
  const other = join(tmp, 'other');
  put(join(other, 'notes.txt'), 'something else\n');
  const stopped = spawnSync('sh', [installer], { encoding: 'utf8', env: { ...install.env, BLANK_DIR: other } });
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /is there and is not blank/);
  assert.equal(read(join(other, 'notes.txt')), 'something else\n');
});

test('an install on a branch of their own is left exactly as it is, and BLANK_BRANCH updates that branch instead', () => {
  const { origin, dir, git, publish, install, first } = setup();
  git(dir, 'switch', '-q', '-c', 'mine');
  put(join(dir, 'page', 'style.css'), 'edited in the code folder\n');
  publish({ 'server.mjs': 'core server 2\n' }, 'two');
  const run = install();
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /is on mine, not main; left as it is \(BLANK_BRANCH=mine/);
  assert.deepEqual([git(dir, 'symbolic-ref', '--short', 'HEAD'), git(dir, 'rev-parse', 'HEAD')], ['mine', first]);
  assert.equal(read(join(dir, 'page', 'style.css')), 'edited in the code folder\n'); // not even the page edit was moved
  // The branch they follow, published: the same script carries it on.
  git(origin, 'branch', 'mine', first);
  git(origin, 'switch', '-q', 'mine');
  const theirs = publish({ 'server.mjs': 'their server 2\n' }, 'theirs');
  const followed = spawnSync('sh', [installer], { encoding: 'utf8', env: { ...install.env, BLANK_BRANCH: 'mine' } });
  assert.equal(followed.status, 0, followed.stderr + followed.stdout);
  assert.deepEqual([git(dir, 'symbolic-ref', '--short', 'HEAD'), git(dir, 'rev-parse', 'HEAD')], ['mine', theirs]);
});
