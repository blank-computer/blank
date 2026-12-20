// Tests for the State plugin: node ~/.blank/plugins/state/test.mjs
// Everything runs in a temp folder against a small server that dispatches routes exactly as blank's server.mjs does.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { atomicWrite, createState, hash, nextFree, parse, parseId, setMeta, slugify, spiralSlot, StateError, WEEK } from './lib.mjs';
import plugin, { makeRoutes } from './plugin.mjs';
import piExt, { atlas, createMount, mountedIn, TYPE, watched } from './pi-ext.mjs';

const tmp = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'blank-state-')); tmp.push(d); return d; };
after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

const put = (root, rel, text) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };
const doc = ({ title, status = 'active', links = [], note = '', extra = '' }) => `---\ntitle: ${title}\nstatus: ${status}\nlinks: [${links.join(', ')}]\nsources: []\n${extra}---\n${note}\n`;
const NOW = 1_800_000_000_000;
const th = (id, o = {}) => ({ id, title: `T ${id}`, busy: false, asked: [], blocked: null, archived: false, created: NOW - 1000, last: { t: NOW - 1000 }, ...o });
const allFiles = root => readdirSync(root, { recursive: true }).map(String).sort();

function seed() {
  const root = dir();
  put(root, 'principles.md', '---\ntitle: Principles\n---\nMove forward via subtraction.\n');
  put(root, 'projects/blank.md', doc({ title: 'blank', links: ['person:jane', 'project:studio', 'project:ghost'], note: 'Malleable personal computer.\n\n## Goal\nStay small.' }));
  put(root, 'projects/studio.md', doc({ title: 'studio', links: ['project:blank'], note: 'The company.' }));
  put(root, 'projects/old.md', doc({ title: 'Old thing', status: 'done', note: 'Finished.' }));
  put(root, 'people/jane.md', doc({ title: 'Jane', links: ['project:blank'], note: 'Design partner.' }));
  put(root, 'threads/t1.md', '---\ntitle: Working context\nproject: blank\nsources: [t1]\n---\nBuilding State.\n');
  put(root, 'threads/t3.md', '---\nproject: project:blank\n---\nOld work.\n');
  put(root, 'threads/t6.md', '---\nproject: nowhere\n---\nNames a project that is not there.\n');
  return root;
}
const THREADS = () => [
  th('t1', { busy: true, doing: { text: 'reading pi.mjs' }, last: { t: NOW - 5000 } }),
  th('c1', { parent: 't1', busy: true }), th('c2', { parent: 't1', busy: true }), th('c3', { parent: 't1' }),
  th('g1', { parent: 'c1', busy: true }),
  th('t2', { asked: [{ id: 'q' }] }),
  th('t3', { last: { t: NOW - WEEK - 60_000 } }),
  th('t4', { last: { t: NOW - 3 * 24 * 3600_000 } }),
  th('t5', { archived: true }),
  th('t6'),
  th('t7', { last: { t: NOW - 2 * WEEK } }),
  th('c7', { parent: 't7', asked: [{ id: 'q' }], last: { t: NOW - 100 } }),
];

describe('frontmatter', () => {
  test('reads title, status, links, sources, project and the note', () => {
    const d = parse('---\ntitle: "blank"\nstatus: Paused\nlinks: [person:jane, project:studio]\nsources: [373ea363, abc:12]\nproject: project:blank\n---\n\n# Malleable computer\n\n## Goal\n');
    assert.equal(d.title, 'blank');
    assert.equal(d.status, 'paused');
    assert.deepEqual(d.links, ['person:jane', 'project:studio']);
    assert.deepEqual(d.sources, ['373ea363', 'abc:12']);
    assert.equal(d.project, 'blank');
    assert.equal(d.note, 'Malleable computer');
    assert.match(d.body, /^\n# Malleable/);
  });
  test('reads YAML dash lists and files with no header', () => {
    assert.deepEqual(parse('---\nlinks:\n  - person:jane\n  - "project:x"\nstatus: nonsense\n---\nHi').links, ['person:jane', 'project:x']);
    assert.equal(parse('---\nstatus: nonsense\n---\nHi').status, 'active');
    const bare = parse('Just words\nmore');
    assert.deepEqual([bare.title, bare.note, bare.links, bare.project], [null, 'Just words', [], null]);
    assert.equal(parse('---\ntitle: x\n---').body, '');
  });
  test('setMeta changes one key and leaves every other line alone', () => {
    const src = '---\ntitle: blank\nlinks:\n  - person:jane\ncustom: keep me\n---\nBody stays.\n';
    const out = setMeta(src, 'links', ['person:jane', 'project:x']);
    assert.equal(out, '---\ntitle: blank\nlinks: [person:jane, project:x]\ncustom: keep me\n---\nBody stays.\n');
    assert.equal(setMeta(out, 'links', null), '---\ntitle: blank\ncustom: keep me\n---\nBody stays.\n');
    assert.equal(setMeta('No header', 'project', 'blank'), '---\nproject: blank\n---\nNo header');
    assert.equal(setMeta('No header', 'project', null), 'No header');
  });
  test('ids and slugs', () => {
    assert.equal(parseId('project:blank').kind, 'project');
    assert.equal(parseId('thread:373ea363').name, '373ea363');
    assert.equal(parseId('principles').kind, 'principles');
    for (const bad of ['project:../x', 'project:', 'idea:x', 'person:Jane Doe', 'thread:a/b', '', null]) assert.equal(parseId(bad), null);
    assert.equal(slugify('Jané  Doe!'), 'jane-doe');
  });
});

describe('derived graph', () => {
  test('nodes, de-duplicated bidirectional edges, backlinks', async () => {
    const root = seed(), s = createState(root), g = await s.graph([], NOW);
    assert.deepEqual(g.edges, [['person:jane', 'project:blank'], ['project:blank', 'project:studio']]);
    const blank = g.nodes.find(n => n.id === 'project:blank');
    assert.deepEqual({ kind: blank.kind, title: blank.title, note: blank.note, status: blank.status }, { kind: 'project', title: 'blank', note: 'Malleable personal computer.', status: 'active' });
    assert.equal(blank.pos.length, 2);
    assert.equal(g.nodes.find(n => n.id === 'project:old').status, 'done');
    assert.deepEqual(g.nodes.find(n => n.id === 'principles'), { id: 'principles', kind: 'principles', title: 'Principles', pos: [0, 3] });
    for (const n of g.nodes) { assert.equal('z' in n, false); assert.equal('text' in n, false); assert.equal('body' in n, false); }
    // studio never names jane, and jane's link to blank is also written on blank: one edge each, both ways readable
    assert.deepEqual(s.node('person:jane').links, ['project:blank']);
    assert.deepEqual(s.node('project:studio').links, ['project:blank']);
    assert.deepEqual(s.node('project:blank').links.sort(), ['person:jane', 'project:studio']);
    assert.equal(existsSync(join(root, 'graph.json')), false);
    assert.deepEqual(allFiles(root).filter(f => /rev|log|graph/.test(f)), []);
  });

  test('live threads: states, sub-thread roll-up, past, Loose', async () => {
    const s = createState(seed()), g = await s.graph(THREADS(), NOW);
    const t = id => g.nodes.find(n => n.id === `thread:${id}`);
    assert.deepEqual(t('t1'), { id: 'thread:t1', kind: 'thread', title: 'T t1', of: 'project:blank', state: 'working', doing: 'reading pi.mjs', workers: 3, at: NOW - 1000 });
    for (const sub of ['c1', 'c2', 'c3', 'g1', 'c7']) assert.equal(t(sub), undefined, `${sub} is rolled up, not drawn`);
    assert.equal(t('t2').state, 'waiting');
    assert.equal(t('t2').of, null);
    assert.equal(t('t4').state, 'idle');
    assert.equal(t('t3'), undefined, 'idle for more than 7 days is past');
    assert.equal(t('t5'), undefined, 'put away is past');
    assert.equal(t('t6').of, null, 'a project that does not exist leaves the thread Loose');
    assert.equal(t('t7').state, 'waiting', 'a sub-thread waiting on the person shows on its parent');
    const blank = g.nodes.find(n => n.id === 'project:blank');
    assert.deepEqual([blank.working, blank.waiting, blank.past], [1, 0, 1]);
    assert.equal(blank.at, NOW - 1000);
    assert.equal(g.nodes.find(n => n.id === 'person:jane').at, blank.at, 'a person stands with their most recent project');
    const kinds = g.nodes.filter(n => n.kind === 'thread').map(n => n.state);
    assert.ok(kinds.every(k => ['working', 'waiting', 'idle'].includes(k)));
  });

  test('rev follows files, layout and live thread states', async () => {
    const root = seed(), s = createState(root);
    const a = (await s.graph(THREADS(), NOW)).rev;
    assert.equal((await s.graph(THREADS(), NOW)).rev, a);
    assert.match(a, /^[0-9a-f]{12}$/);
    const quiet = THREADS(); quiet[0].busy = false;
    const b = (await s.graph(quiet, NOW)).rev;
    assert.notEqual(b, a);
    await s.move({ 'project:blank': [4, 4] });
    const c = (await s.graph(quiet, NOW)).rev;
    assert.notEqual(c, b);
    put(root, 'projects/blank.md', doc({ title: 'blank', note: 'A new note.' }));
    assert.notEqual((await s.graph(quiet, NOW)).rev, c);
  });
});

describe('placement', () => {
  test('the spiral is deterministic and keeps its distance', () => {
    assert.deepEqual(spiralSlot(0), [0, 0]);
    assert.deepEqual(spiralSlot(5), spiralSlot(5));
    const taken = [];
    for (let i = 0; i < 12; i++) taken.push(nextFree(taken));
    for (let i = 0; i < taken.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.hypot(taken[i][0] - taken[j][0], taken[i][1] - taken[j][1]) >= 1.2);
  });
  test('a new node is placed once, saved, and never moved again', async () => {
    const root = seed(), s = createState(root);
    assert.equal(existsSync(join(root, 'layout.json')), false);
    const first = await s.graph([], NOW);
    const saved = JSON.parse(readFileSync(join(root, 'layout.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved), ['person:jane', 'project:blank', 'project:old', 'project:studio']);
    for (const n of first.nodes) if (n.kind === 'project' || n.kind === 'person') assert.deepEqual(n.pos, saved[n.id]);
    const text = readFileSync(join(root, 'layout.json'), 'utf8'), stamp = statSync(join(root, 'layout.json')).mtimeMs;
    await s.graph([], NOW); await s.graph(THREADS(), NOW);
    assert.equal(statSync(join(root, 'layout.json')).mtimeMs, stamp, 'reading again does not rewrite layout.json');
    put(root, 'people/sam.md', doc({ title: 'Sam' }));
    const again = JSON.parse(readFileSync((await s.graph([], NOW), join(root, 'layout.json')), 'utf8'));
    for (const id of Object.keys(saved)) assert.deepEqual(again[id], saved[id]);
    assert.ok(Array.isArray(again['person:sam']));
    assert.notEqual(text, JSON.stringify(again));
    // the same files in another folder land in the same places
    const twin = seed(), g2 = await createState(twin).graph([], NOW);
    assert.deepEqual(g2.nodes.map(n => n.pos), first.nodes.map(n => n.pos));
  });
});

describe('writes', () => {
  test('atomic: temp file in the same folder, renamed; a failed write leaves nothing behind', () => {
    const root = dir(), path = join(root, 'a', 'x.md');
    atomicWrite(path, 'one'); atomicWrite(path, 'two');
    assert.equal(readFileSync(path, 'utf8'), 'two');
    assert.deepEqual(readdirSync(join(root, 'a')), ['x.md']);
    mkdirSync(join(root, 'a', 'folder.md'));
    assert.throws(() => atomicWrite(join(root, 'a', 'folder.md'), 'nope'));
    assert.deepEqual(readdirSync(join(root, 'a')).sort(), ['folder.md', 'x.md']);
  });
  test('a stale base is refused with the newer text; nothing is written', async () => {
    const root = seed(), s = createState(root), n = s.node('project:blank');
    assert.equal(n.base, hash(n.text));
    put(root, 'projects/blank.md', `${n.text}An agent added this.\n`);
    await assert.rejects(s.write('project:blank', { text: 'mine', base: n.base }), e => e instanceof StateError && e.status === 409 && e.current.endsWith('An agent added this.\n') && e.base === hash(e.current));
    await assert.rejects(s.write('project:blank', { text: 'mine' }), e => e.status === 409, 'no base at all is stale too');
    assert.match(readFileSync(join(root, 'projects/blank.md'), 'utf8'), /An agent added this/);
    const ok = await s.write('project:blank', { text: 'mine', base: s.node('project:blank').base });
    assert.deepEqual(ok, { id: 'project:blank', base: hash('mine'), created: false });
  });
  test('writes to one file are serialised: of many with the same base exactly one wins', async () => {
    const root = seed(), s = createState(root), base = s.node('project:blank').base;
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => s.write('project:blank', { text: `version ${i}\n`, base })));
    const won = results.filter(r => r.status === 'fulfilled');
    assert.equal(won.length, 1);
    assert.ok(results.filter(r => r.status === 'rejected').every(r => r.reason.status === 409));
    assert.equal(hash(readFileSync(join(root, 'projects/blank.md'), 'utf8')), won[0].value.base);
    assert.deepEqual(readdirSync(join(root, 'projects')).filter(f => f.startsWith('.')), []);
  });
  test('create: from kind and title, or from text; placed once', async () => {
    const root = seed(), s = createState(root);
    await s.graph([], NOW);
    const made = await s.write('person:sam', { kind: 'person', title: 'Sam' });
    assert.equal(made.created, true);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'layout.json'), 'utf8'))['person:sam'], made.pos);
    assert.equal(parse(readFileSync(join(root, 'people/sam.md'), 'utf8')).title, 'Sam');
    await s.write('project:new-one', { text: '---\ntitle: New one\n---\nA note.\n' });
    assert.equal((await s.graph([], NOW)).nodes.find(n => n.id === 'project:new-one').note, 'A note.');
    await s.write('thread:t9', { text: '---\nproject: blank\n---\nNotes.\n' });
    assert.equal(s.readLayout()['thread:t9'], undefined, 'threads have no saved place');
    await assert.rejects(s.write('person:sam', { kind: 'person', title: 'Sam again' }), e => e.status === 400);
    await assert.rejects(s.write('project:x', { kind: 'person', title: 'X' }), e => e.status === 400);
    assert.throws(() => s.write('project:../../etc', { text: 'x' }), e => e.status === 400);
  });
});

describe('link and layout', () => {
  test('link, unlink (from whichever end wrote it), no duplicates', async () => {
    const root = seed(), s = createState(root);
    const edges = async () => (await s.graph([], NOW)).edges.map(e => e.join('~'));
    assert.deepEqual(await s.link('project:studio', 'person:jane', true), { ok: true, changed: true });
    assert.ok((await edges()).includes('person:jane~project:studio'));
    assert.deepEqual(parse(readFileSync(join(root, 'projects/studio.md'), 'utf8')).links, ['project:blank', 'person:jane']);
    assert.equal((await s.link('person:jane', 'project:studio', true)).changed, false, 'already linked from the other end');
    // blank and jane each wrote the link: unlinking clears both
    assert.equal((await s.link('person:jane', 'project:blank', false)).changed, true);
    assert.equal((await edges()).includes('person:jane~project:blank'), false);
    assert.deepEqual(parse(readFileSync(join(root, 'people/jane.md'), 'utf8')).links, []);
    assert.equal(parse(readFileSync(join(root, 'projects/blank.md'), 'utf8')).links.includes('person:jane'), false);
    assert.match(readFileSync(join(root, 'projects/blank.md'), 'utf8'), /## Goal\nStay small\./, 'the body is untouched');
    await assert.rejects(async () => s.link('project:blank', 'project:blank', true), e => e.status === 400);
    await assert.rejects(s.link('project:blank', 'person:nobody', true), e => e.status === 404);
    await assert.rejects(async () => s.link('project:blank', 'principles', true), e => e.status === 400);
  });
  test('a thread is assigned to a project, and taken off it', async () => {
    const root = seed(), s = createState(root), of = async id => (await s.graph(THREADS(), NOW)).nodes.find(n => n.id === `thread:${id}`).of;
    assert.equal(await of('t2'), null);
    await s.link('thread:t2', 'project:studio', true);
    assert.equal(await of('t2'), 'project:studio');
    assert.equal(readFileSync(join(root, 'threads/t2.md'), 'utf8'), '---\nproject: studio\n---\n');
    await s.link('thread:t1', 'project:studio', true);
    assert.equal(readFileSync(join(root, 'threads/t1.md'), 'utf8'), '---\ntitle: Working context\nproject: studio\nsources: [t1]\n---\nBuilding State.\n');
    await s.link('thread:t1', 'project:studio', false);
    assert.equal(await of('t1'), null);
    assert.equal((await s.link('thread:t1', 'project:studio', false)).changed, false);
    await assert.rejects(async () => s.link('thread:t1', 'person:jane', true), e => e.status === 400);
    await assert.rejects(async () => s.link('thread:t1', 'project:nope', true), e => e.status === 404);
  });
  test('layout moves merge; threads cannot be placed', async () => {
    const root = seed(), s = createState(root);
    await s.graph([], NOW);
    const before = s.readLayout();
    const out = await s.move({ 'project:blank': [0.4, 0.6], principles: [1, 2] });
    assert.deepEqual(out.layout['project:blank'], [0.4, 0.6]);
    assert.deepEqual(s.readLayout()['person:jane'], before['person:jane']);
    const g = await s.graph([], NOW);
    assert.deepEqual(g.nodes.find(n => n.id === 'project:blank').pos, [0.4, 0.6]);
    assert.deepEqual(g.nodes.find(n => n.id === 'principles').pos, [1, 2]);
    assert.throws(() => s.move({ 'thread:t1': [0, 0] }), e => e.status === 400);
    assert.throws(() => s.move({ 'project:blank': [0, 'x'] }), e => e.status === 400);
    assert.throws(() => s.move(null), e => e.status === 400);
    await Promise.all(Array.from({ length: 8 }, (_, i) => s.move({ [`project:p${i}`]: [i, i] })));
    assert.equal(Object.keys(s.readLayout()).filter(k => /^project:p\d$/.test(k)).length, 8, 'concurrent moves all land');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('HTTP routes', () => {
  let root, server, base, live;
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, headers: r.headers, json: text ? JSON.parse(text) : null };
  };
  before(async () => {
    root = seed(); live = THREADS().map(t => ({ ...t, last: { t: Date.now() - (NOW - t.last.t) } }));
    const routes = makeRoutes(createState(root));
    // The dispatch of blank's server.mjs, line for line: exact 'METHOD /path' lookup, a returned value sent as JSON.
    server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x'), route = [{ routes }].find(p => p.routes?.[`${req.method} ${url.pathname}`])?.routes[`${req.method} ${url.pathname}`];
      if (!route) return res.writeHead(404).end();
      try {
        const value = await route({ req, res, url, threads: async () => live, harnesses: [], body: async () => { let s = ''; for await (const c of req) s += c; return s; } });
        if (!res.headersSent) value === undefined ? res.writeHead(204).end() : res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      } catch (e) { if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message })); }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  test('graph: ETag is rev, If-None-Match answers 304', async () => {
    const a = await call('GET', '/mind/api/graph');
    assert.equal(a.status, 200);
    assert.equal(a.headers.get('etag'), `"${a.json.rev}"`);
    assert.deepEqual(Object.keys(a.json), ['rev', 'nodes', 'edges']);
    assert.ok(JSON.stringify(a.json).length < 8000, 'the graph stays small');
    const b = await call('GET', '/mind/api/graph', null, { 'if-none-match': a.headers.get('etag') });
    assert.equal(b.status, 304);
    assert.equal(b.json, null);
    assert.equal((await call('GET', '/mind/api/graph', null, { 'if-none-match': '"stale"' })).status, 200);
    live[0].busy = false;
    const c = await call('GET', '/mind/api/graph', null, { 'if-none-match': a.headers.get('etag') });
    assert.equal(c.status, 200, 'a thread going quiet changes rev');
    live[0].busy = true;
  });

  test('node: read, with past threads; unknown is 404; bad id is 400', async () => {
    const n = await call('GET', '/mind/api/node/project:blank');
    assert.equal(n.status, 200);
    assert.equal(n.json.id, 'project:blank');
    assert.equal(n.json.base, hash(n.json.text));
    assert.match(n.json.text, /^---\ntitle: blank/);
    assert.deepEqual(n.json.threads.map(t => [t.id, t.state, Boolean(t.past)]), [['t1', 'working', false], ['t3', 'idle', true]]);
    assert.equal((await call('GET', `/mind/api/node/${encodeURIComponent('project:blank')}`)).status, 200);
    const t = await call('GET', '/mind/api/node/thread:t1');
    assert.match(t.json.text, /Building State/);
    assert.deepEqual(t.json.threads.map(x => x.id).sort(), ['c1', 'c2', 'c3', 'g1']);
    const bare = await call('GET', '/mind/api/node/thread:t4');
    assert.deepEqual([bare.status, bare.json.text, bare.json.base], [200, '', null], 'a live thread with no file yet');
    assert.equal((await call('GET', '/mind/api/node/principles')).json.text.includes('subtraction'), true);
    assert.equal((await call('GET', '/mind/api/node/project:nope')).status, 404);
    assert.equal((await call('GET', '/mind/api/node/thread:nope')).status, 404);
    assert.equal((await call('GET', '/mind/api/node/idea:x')).status, 400);
    assert.equal((await call('GET', '/mind/api/node/')).status, 404);
    assert.equal((await call('DELETE', '/mind/api/node/project:blank')).status, 404);
  });

  test('PUT: save with base, 409 { error, current, base } when stale, concurrent saves', async () => {
    const n = (await call('GET', '/mind/api/node/project:studio')).json;
    const saved = await call('PUT', '/mind/api/node/project:studio', { text: `${n.text}More.\n`, base: n.base });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.base, hash(`${n.text}More.\n`));
    const stale = await call('PUT', '/mind/api/node/project:studio', { text: 'my draft', base: n.base });
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.json, { error: 'conflict', current: `${n.text}More.\n`, base: saved.json.base });
    const race = await Promise.all(Array.from({ length: 6 }, (_, i) => call('PUT', '/mind/api/node/project:studio', { text: `racer ${i}\n`, base: saved.json.base })));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409, 409, 409, 409, 409]);
    assert.equal((await call('PUT', '/mind/api/node/project:studio', null)).status, 400);
    const res = await fetch(`${base}/mind/api/node/project:studio`, { method: 'PUT', body: '{not json' });
    assert.equal(res.status, 400);
  });

  test('PUT creates a project or person and gives it a place', async () => {
    const made = await call('PUT', '/mind/api/node/project:garden', { kind: 'project', title: 'Garden' });
    assert.equal(made.status, 201);
    assert.equal(made.json.created, true);
    const g = (await call('GET', '/mind/api/graph')).json, node = g.nodes.find(x => x.id === 'project:garden');
    assert.deepEqual([node.title, node.status, node.pos], ['Garden', 'active', made.json.pos]);
    assert.equal((await call('PUT', '/mind/api/node/person:lee', { text: '---\ntitle: Lee\n---\nA friend.\n' })).status, 201);
    assert.equal((await call('PUT', '/mind/api/node/person:lee', { kind: 'person', title: 'Lee' })).status, 400);
  });

  test('link and layout over HTTP', async () => {
    assert.deepEqual((await call('POST', '/mind/api/link', { a: 'project:garden', b: 'person:lee', on: true })).json, { ok: true, changed: true });
    let g = (await call('GET', '/mind/api/graph')).json;
    assert.ok(g.edges.some(e => e.join() === 'person:lee,project:garden'));
    await call('POST', '/mind/api/link', { a: 'person:lee', b: 'project:garden', on: false });
    await call('POST', '/mind/api/link', { a: 'thread:t2', b: 'project:garden', on: true });
    g = (await call('GET', '/mind/api/graph')).json;
    assert.equal(g.edges.some(e => e.join() === 'person:lee,project:garden'), false);
    assert.equal(g.nodes.find(x => x.id === 'thread:t2').of, 'project:garden');
    assert.equal(g.nodes.find(x => x.id === 'project:garden').waiting, 1);
    assert.equal((await call('POST', '/mind/api/link', { a: 'nope', b: 'person:lee' })).status, 400);
    const moved = await call('POST', '/mind/api/layout', { moves: { 'project:garden': [2.5, -1] } });
    assert.equal(moved.status, 200);
    assert.deepEqual((await call('GET', '/mind/api/graph')).json.nodes.find(x => x.id === 'project:garden').pos, [2.5, -1]);
    assert.equal((await call('POST', '/mind/api/layout', { moves: { 'thread:t1': [0, 0] } })).status, 400);
  });

  test('card: status, accent dot when waiting, active projects by activity, Open Mind', async () => {
    const c = (await call('GET', '/mind/card')).json;
    assert.equal(c.status, '1 working · 2 waiting on you');
    assert.equal(c.dot, 'accent');
    assert.deepEqual(c.actions, [{ label: 'Open Mind', primary: true, href: '/mind.html' }]);
    const titles = c.list.items.map(i => i.title);
    assert.equal(titles.includes('Old thing'), false, 'done projects are not listed');
    assert.equal(titles.at(-1), 'Loose');
    const blank = c.list.items.find(i => i.title === 'blank'), garden = c.list.items.find(i => i.title === 'Garden');
    assert.deepEqual(blank.pills, [{ text: '1 working', tone: 'accent' }]);
    assert.deepEqual(garden.pills, [{ text: '1 waiting', tone: 'accent' }]);
    assert.equal(blank.get, '/mind/card/project/blank');
    assert.equal(blank.meta, 'Malleable personal computer.');
    const projects = c.list.items.slice(0, -1).map(i => i.get.split('/').pop());
    const at = Object.fromEntries((await call('GET', '/mind/api/graph')).json.nodes.map(n => [n.id, n.at]));
    assert.deepEqual(projects, [...projects].sort((a, b) => at[`project:${b}`] - at[`project:${a}`]), 'sorted by last activity');
    // nothing waiting: no dot, calm words
    const held = live.map(t => ({ ...t }));
    for (const t of live) { t.asked = []; t.busy = false; }
    const quiet = (await call('GET', '/mind/card')).json;
    assert.deepEqual([quiet.status, 'dot' in quiet], ['All quiet', false]);
    live.splice(0, live.length, ...held);
  });

  test('card: a project opens as its own card; Loose too', async () => {
    const p = (await call('GET', '/mind/card/project/blank')).json;
    assert.match(p.status, /^blank · 1 working$/);
    assert.equal(p.note, 'Malleable personal computer.');
    assert.match(p.body, /## Goal\nStay small\./);
    assert.equal(p.body.includes('---'), false, 'the header is not shown');
    assert.deepEqual(p.list.items.map(i => i.title), ['T t1']);
    assert.deepEqual(p.list.items[0].pills, [{ text: 'Working', tone: 'accent' }, { text: '3 workers' }]);
    assert.equal(p.list.items[0].meta, 'reading pi.mjs');
    assert.match(p.footer, /1 past/);
    assert.deepEqual(p.actions, [{ label: '← Back', get: '/mind/card' }, { label: 'Open Mind', primary: true, href: '/mind.html#project:blank' }]);
    const g = (await call('GET', '/mind/card/project/garden')).json;
    assert.equal(g.dot, 'accent');
    const missing = await call('GET', '/mind/card/project/nope');
    assert.deepEqual([missing.status, missing.json.dot, missing.json.status], [200, 'err', 'Project not found']);
    const loose = (await call('GET', '/mind/card/loose')).json;
    assert.ok(loose.list.items.some(i => i.title === 'T t7'));
    assert.equal(loose.dot, 'accent');
  });

  test('the plugin gives routes and no prompt hook', () => {
    const made = plugin({ home: root, code: '/nowhere', server: () => {} });
    assert.deepEqual(Object.keys(made), ['routes']);
    assert.equal(typeof made.routes['GET /mind/api/graph'], 'function');
    assert.equal(typeof made.routes['GET /mind/api/node/project:blank'], 'function');
    assert.equal(typeof made.routes['PUT /mind/api/node/person:x'], 'function');
    assert.equal(typeof made.routes['GET /mind/card/project/blank'], 'function');
    assert.equal(made.routes['GET /mind/api/node/'], undefined);
    assert.equal(made.routes['POST /mind/api/node/project:blank'], undefined);
    assert.equal(made.routes['GET /other'], undefined);
    assert.equal(made.routes[Symbol.iterator], undefined);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Pi extension', () => {
  // A session as Pi keeps it: what before_agent_start returns is stored as a custom_message entry on the branch.
  function session(root, thread, opts = {}) {
    const entries = [], appended = [];
    const mount = createMount({ root, thread, appendEntry: (customType, data) => { appended.push(data); entries.push({ type: 'custom', id: `e${entries.length}`, customType, data }); }, ...opts });
    const ctx = { sessionManager: { getBranch: () => entries } };
    const turn = () => {
      entries.push({ type: 'message', id: `e${entries.length}`, message: { role: 'user' } });
      const out = mount.before({ messageType: 'user', prompt: 'hi' }, ctx);
      if (out?.message) entries.push({ type: 'custom_message', id: `e${entries.length}`, ...out.message });
      return out?.message ?? null;
    };
    return { mount, entries, appended, turn, ctx };
  }
  const bump = (path, by = 5) => { const t = new Date(statSync(path).mtimeMs + by * 1000); utimesSync(path, t, t); };

  test('first run mounts State in full, labelled and bounded; then nothing while nothing changes', () => {
    const root = seed(), s = session(root, 't1'), snap = allFiles(root).map(f => [f, statSync(join(root, f)).mtimeMs]);
    const m = s.turn();
    assert.equal(m.customType, TYPE);
    assert.match(m.content, /^<blank-state thread="t1">/);
    assert.match(m.content, /<\/blank-state>$/);
    assert.match(m.content, /Move forward via subtraction\./);
    assert.match(m.content, /Building State\./);
    assert.match(m.content, /## Project: blank \(projects\/blank\.md, active\)\nMalleable personal computer\./);
    assert.ok(m.content.includes(`${root}/`), 'it says where the files are');
    assert.match(m.content, /Never write layout\.json/);
    assert.match(m.content, /not a standing instruction/);
    assert.equal(m.content.includes('## Project: studio'), false, 'only this thread\'s project is mounted in full');
    assert.deepEqual(Object.keys(m.details.files), ['principles.md', 'threads/t1.md', 'projects/blank.md']);
    assert.equal(m.details.kind, 'full');
    assert.equal(s.turn(), null);
    assert.equal(s.turn(), null);
    assert.deepEqual(allFiles(root).map(f => [f, statSync(join(root, f)).mtimeMs]), snap, 'the extension writes nothing');
    assert.equal(existsSync(join(root, 'layout.json')), false);
  });

  test('a changed file is appended as a short update; earlier messages are left as they were', () => {
    const root = seed(), s = session(root, 't1');
    const first = s.turn(), frozen = JSON.stringify(s.entries);
    put(root, 'threads/t1.md', '---\nproject: blank\n---\nNow building Mind.\n');
    bump(join(root, 'threads/t1.md'));
    const u = s.turn();
    assert.equal(u.details.kind, 'update');
    assert.match(u.content, /State updated since it was mounted here/);
    assert.match(u.content, /Now building Mind\./);
    assert.equal(u.content.includes('Move forward via subtraction'), false, 'only what changed is sent again');
    assert.deepEqual(Object.keys(u.details.files), ['threads/t1.md']);
    assert.ok(u.content.length < first.content.length);
    assert.equal(JSON.stringify(s.entries.slice(0, JSON.parse(frozen).length)), frozen, 'the cached prefix is untouched');
    assert.equal(s.turn(), null);
    // moved to another project: that project arrives as an update too
    put(root, 'threads/t1.md', '---\nproject: studio\n---\nNow on studio.\n');
    bump(join(root, 'threads/t1.md'), 10);
    const moved = s.turn();
    assert.match(moved.content, /## Project: studio/);
    assert.deepEqual(Object.keys(moved.details.files), ['threads/t1.md', 'projects/studio.md']);
    rmSync(join(root, 'projects/studio.md'));
    assert.match(s.turn().content, /projects\/studio\.md\n\(This file was removed\.\)/);
    assert.equal(s.turn(), null);
  });

  test('a resumed session does not mount twice; a compaction that drops the mount brings it back', () => {
    const root = seed(), a = session(root, 't1');
    a.turn();
    const b = session(root, 't1'); // a new process on the same session file
    b.entries.push(...a.entries);
    assert.equal(b.turn(), null);
    bump(join(root, 'principles.md'));
    assert.equal(b.turn().details.kind, 'update');
    // compaction keeps only what came after the mount and its update
    const keep = b.entries.at(-1).id;
    b.entries.push({ type: 'message', id: 'kept', message: { role: 'assistant' } });
    b.entries.push({ type: 'compaction', id: 'cmp', summary: '…', firstKeptEntryId: 'kept' });
    assert.equal(mountedIn(b.entries).files, null);
    assert.equal(b.turn().details.kind, 'full');
    assert.equal(b.turn(), null);
    // a compaction that keeps the mount needs nothing
    const c = session(root, 't1');
    c.turn();
    c.entries.push({ type: 'compaction', id: 'cmp', summary: '…', firstKeptEntryId: c.entries[0].id });
    assert.equal(c.turn(), null);
    assert.ok(keep);
  });

  test('a thread with no file still gets principles and is told where its file goes; no State at all says nothing', () => {
    const root = seed(), m = session(root, 'fresh-child').turn();
    assert.match(m.content, /threads\/fresh-child\.md\)\n\(No file yet/);
    assert.equal(m.content.includes('## Project'), false);
    assert.equal(session(dir(), 't1').turn(), null);
  });

  test('Fresh: a pointer only, once, and it stays that way for the session', () => {
    const root = seed(), s = session(root, 't1', { fresh: true });
    const m = s.turn();
    assert.match(m.content, /fresh="true"/);
    assert.equal(m.content.includes('Building State'), false);
    assert.equal(m.content.includes('Move forward via subtraction'), false);
    assert.deepEqual(s.appended, [{ fresh: true }]);
    bump(join(root, 'threads/t1.md'));
    assert.equal(s.turn(), null);
    const resumed = session(root, 't1'); // the same fresh session, picked up by a later process without the flag
    resumed.entries.push(...s.entries);
    assert.equal(resumed.turn(), null);
    // /new inside a running Pi is a clean start too
    const n = session(root, 't1');
    n.turn();
    n.entries.length = 0;
    n.mount.sessionStart({ reason: 'new' });
    assert.match(n.turn().content, /fresh="true"/);
    const r = session(root, 't1');
    r.mount.sessionStart({ reason: 'resume' });
    assert.equal(r.turn().details.kind, 'full');
  });

  test('the full mount carries a compact map of State and says how State itself is built', () => {
    const root = seed(), s = session(root, 't1'), m = s.turn();
    const map = m.content.slice(m.content.indexOf('## Map of State'), m.content.indexOf('## Working with State'));
    assert.match(map, /- projects\/blank\.md: blank \(this thread's project, above\)/);
    assert.match(map, /- projects\/studio\.md: studio\. The company\./);
    assert.equal(map.includes('old.md'), false, 'done projects are left off the map');
    assert.match(map, /- people\/<slug>\.md: jane\n/);
    assert.match(map, /~\/workbench\/<name>\//);
    assert.match(map, /memory_search/);
    assert.match(m.content, /## How State and Mind work, and how to improve them/);
    for (const part of ['~/.blank/plugins/state/', 'pi-ext.mjs mounts this block', 'lib.mjs', 'plugin.mjs serves /mind/card and /mind/api/*', 'page/ draws Mind']) assert.ok(m.content.includes(part), part);
    assert.match(m.content, /Prefer taking something away/);
    assert.match(m.content, /layout\.json is never overwritten/);
    // the map is capped: many projects, long notes, many people
    for (let i = 0; i < 40; i++) put(root, `projects/p${String(i).padStart(2, '0')}.md`, doc({ title: `P${i}`, status: i % 2 ? 'paused' : 'active', note: 'n'.repeat(500) }));
    for (let i = 0; i < 60; i++) put(root, `people/q${i}.md`, doc({ title: `Q${i}` }));
    const big = atlas(root, watched(root, 't1')), lines = big.split('\n');
    assert.equal(lines.filter(l => l.startsWith('- projects/')).length, 16);
    assert.ok(lines.filter(l => l.startsWith('- projects/')).every(l => !l.includes('(paused)')), 'active ones come first');
    assert.match(big, /…and 26 more in projects\//);
    assert.match(big, /and 37 more/);
    assert.ok(big.length < 3600, `map is ${big.length} chars`);
  });

  test('only this thread\'s own files are watched: editing another project sends nothing', () => {
    const root = seed(), s = session(root, 't1');
    s.turn();
    assert.deepEqual(watched(root, 't1').map(f => f.rel), ['principles.md', 'threads/t1.md', 'projects/blank.md']);
    put(root, 'projects/studio.md', doc({ title: 'studio', note: 'Rewritten by another thread.' }));
    bump(join(root, 'projects/studio.md'));
    put(root, 'people/jane.md', doc({ title: 'Jane', note: 'Changed too.' }));
    bump(join(root, 'people/jane.md'));
    put(root, 'projects/brand-new.md', doc({ title: 'Brand new' }));
    put(root, 'threads/t2.md', '---\nproject: blank\n---\nAnother thread.\n');
    writeFileSync(join(root, 'layout.json'), '{}');
    assert.equal(s.turn(), null);
    assert.equal(s.turn(), null);
    bump(join(root, 'projects/blank.md'));
    const u = s.turn();
    assert.deepEqual([u.details.kind, Object.keys(u.details.files)], ['update', ['projects/blank.md']]);
    assert.equal(u.content.includes('Map of State'), false, 'the map is not sent again mid-session');
    assert.equal(u.content.includes('Rewritten by another thread'), false);
  });

  test('the mount is bounded however large the files grow', () => {
    const root = seed();
    put(root, 'threads/t1.md', `---\nproject: blank\n---\n${'long line of working context\n'.repeat(4000)}`);
    put(root, 'principles.md', 'p '.repeat(20000));
    put(root, 'projects/blank.md', doc({ title: 'blank', note: 'x '.repeat(20000) }));
    const m = session(root, 't1').turn();
    assert.ok(m.content.length < 16000, `mount is ${m.content.length} chars`);
    assert.equal(m.content.match(/read the file for the rest/g).length, 3);
  });

  test('as a Pi extension: handlers only on a blank thread, and compaction is left alone', () => {
    const run = env => {
      const saved = { ...process.env }, on = {};
      Object.assign(process.env, env);
      for (const k of Object.keys(env)) if (env[k] === undefined) delete process.env[k];
      try { piExt({ on: (name, fn) => { on[name] = fn; }, appendEntry: () => {} }); } finally { for (const k of Object.keys(env)) saved[k] === undefined ? delete process.env[k] : process.env[k] = saved[k]; }
      return on;
    };
    assert.deepEqual(Object.keys(run({ BLANK_THREAD: undefined })), []);
    assert.deepEqual(Object.keys(run({ BLANK_THREAD: '../../etc' })), []);
    const root = seed(), on = run({ BLANK_THREAD: 't1', BLANK_STATE_DIR: root, BLANK_FRESH: undefined });
    assert.deepEqual(Object.keys(on).sort(), ['before_agent_start', 'session_start']);
    const entries = [], out = on.before_agent_start({ messageType: 'user' }, { sessionManager: { getBranch: () => entries } });
    assert.equal(out.message.customType, TYPE);
    assert.equal(out.message.display, false);
    assert.equal('systemPrompt' in out, false, 'the system prompt is never rewritten');
    // a session whose entries cannot be read falls back to what this process remembers
    const blind = on.before_agent_start({}, { sessionManager: { getBranch: () => { throw new Error('gone'); } } });
    assert.equal(blind, undefined);
    const fresh = run({ BLANK_THREAD: 't1', BLANK_STATE_DIR: root, BLANK_FRESH: '1' });
    assert.match(fresh.before_agent_start({}, { sessionManager: { getBranch: () => [] } }).message.content, /fresh="true"/);
  });
});
