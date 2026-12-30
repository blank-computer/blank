// Reliable first voice delivery through openLine: WebM -> 16 kHz WAV conversion before upload,
// single-flight upload/transcribe across reconnects, backoff-respecting retries without re-uploading,
// non-JSON 5xx handling, and Try again recovery without data loss or duplicate sends.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/core/state.mjs') return { shortCircuit: true, url: pathToFileURL(resolve(root, 'core/state.mjs')).href };
    if (specifier === '/voice/voice.js') return { shortCircuit: true, url: pathToFileURL(resolve(root, 'server/voice/voice.js')).href };
    return nextResolve(specifier, context);
  },
});

const memStorage = () => {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    clear: () => m.clear(),
  };
};
const idbBlobs = new Map();
globalThis.localStorage = memStorage();
globalThis.sessionStorage = memStorage();
globalThis.matchMedia = () => ({ matches: false });
globalThis.Audio = class { pause() {} play() { return Promise.resolve(); } };
globalThis.addEventListener = () => {};
globalThis.dispatchEvent = () => true;
globalThis.document = { hidden: false, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { reload() {}, href: 'http://127.0.0.1:17000/' };
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: {
      request(_name, optsOrFn, maybeFn) {
        const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
        return Promise.resolve(fn({ name: _name }));
      },
    },
  },
});
globalThis.indexedDB = {
  open() {
    const req = {};
    queueMicrotask(() => {
      req.result = {
        transaction() {
          const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
          tx.objectStore = () => ({
            put(v, k) { idbBlobs.set(k, v); queueMicrotask(() => tx.oncomplete?.()); return {}; },
            get(k) { const r = { result: idbBlobs.get(k) }; queueMicrotask(() => tx.oncomplete?.()); return r; },
            getAllKeys() { const r = { result: [...idbBlobs.keys()] }; queueMicrotask(() => tx.oncomplete?.()); return r; },
            delete(k) { idbBlobs.delete(k); queueMicrotask(() => tx.oncomplete?.()); return {}; },
          });
          return tx;
        },
      };
      req.onsuccess?.();
    });
    return req;
  },
};

const { openLine } = await import('./line.js');
const { isWav16k } = await import('../../../server/voice/voice.js');

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await wait(5);
  }
  throw new Error('timed out waiting for condition');
};

function setupHarness(t, fetchImpl) {
  localStorage.clear();
  sessionStorage.clear();
  idbBlobs.clear();
  const sockets = [];
  const draws = [];
  const sendFlags = [];
  const far = {
    now: () => 1_700_000_000_000,
    fetch: fetchImpl,
    dial() {
      const ws = {
        sent: [],
        closed: false,
        send(data) { this.sent.push(JSON.parse(data)); },
        close() { this.closed = true; },
        connect(device) {
          this.onopen?.();
          this.onmessage?.({
            data: JSON.stringify({
              type: 'view',
              snapshot: {
                n: 2,
                cards: [{ key: 'hello', project: null, target: null, made: false, born: 1, retired: false, versions: [{ v: '2:0', at: 1, links: [], read: false, words: { title: 'Hello', body: '' }, say: true }] }],
                devices: [{ device, stack: [{ view: 'card', key: 'hello', project: null }], run: ['hello'], ticket: 2, confirmed: true, pending: false, visit: 2, last: null }],
              },
              targets: {},
              projects: [],
              work: [],
              waiting: [],
              voice: true,
              speaks: true,
            }),
          });
        },
        receive(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); },
        drop(code = 1006) { this.closed = true; this.onclose?.({ code }); },
      };
      sockets.push(ws);
      return ws;
    },
  };
  const open = async () => {
    const line = await openLine({
      kind: 'laptop',
      far,
      draw: v => draws.push(v),
      sending: on => sendFlags.push(on),
      late: () => {},
      notify: () => {},
      go: () => {},
    });
    sockets.at(-1).connect(line.device);
    return line;
  };
  t.after(() => { for (const ws of sockets) ws.close(); });
  return { sockets, draws, sendFlags, open };
}

test('first voice send converts Electron WebM to 16 kHz WAV, delivers reliably once, and clears on ack', async t => {
  const prevOffline = globalThis.OfflineAudioContext;
  const tone = new Float32Array(1600).fill(0.2);
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { return { length: 4800, duration: 0.1, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => new Float32Array(4800) }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {} }; }
    async startRendering() { return { getChannelData: () => tone }; }
  };
  t.after(() => { globalThis.OfflineAudioContext = prevOffline; });

  const uploads = [], transcribes = [];
  const h = setupHarness(t, async (url, opts) => {
    if (url === '/upload') {
      const bytes = new Uint8Array(await opts.body.arrayBuffer());
      uploads.push({ name: decodeURIComponent(opts.headers['x-filename']), isWav: isWav16k(bytes) });
      return { ok: true, status: 200, json: async () => ({ id: 'a'.repeat(64) }) };
    }
    if (url === '/transcribe') {
      transcribes.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ text: 'Call yourself Nova', seconds: 1 }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });

  const line = await h.open();
  const ws = h.sockets[0];
  let cleared = 0;
  const webm = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])], 'recording.webm', { type: 'audio/webm;codecs=opus' });
  line.say({ type: 'say', text: '', visit: 2, top: { view: 'card', key: 'hello', v: '2:0', project: null } }, { voice: webm, clear: () => { cleared++; } });

  const sentSay = await until(() => ws.sent.find(m => m.type === 'say'));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].name, 'recording.wav');
  assert.equal(uploads[0].isWav, true, 'WebM recording converted to 16 kHz WAV before upload');
  assert.equal(transcribes.length, 1);
  assert.equal(sentSay.text, 'Call yourself Nova');
  assert.equal(sentSay.voice, 'a'.repeat(64));

  ws.receive({ type: 'ack', ack: sentSay.ref });
  await wait(20);
  assert.equal(ws.sent.filter(m => m.type === 'say').length, 1, 'delivered exactly once');
  assert.equal(line.sending(), false);
  assert.ok(cleared >= 1);
  assert.equal(h.draws.at(-1).snapshot.cards.some(c => c.key.startsWith('?')), false, 'no error card raised');
});

test('reconnect while /transcribe is in flight never duplicates upload/transcribe and sends once on new socket', async t => {
  const prevOffline = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = undefined;
  t.after(() => { globalThis.OfflineAudioContext = prevOffline; });

  let uploadCount = 0, transcribeCount = 0, finishTranscribe;
  const h = setupHarness(t, async url => {
    if (url === '/upload') {
      uploadCount++;
      return { ok: true, status: 200, json: async () => ({ id: 'b'.repeat(64) }) };
    }
    if (url === '/transcribe') {
      transcribeCount++;
      return await new Promise(resolve => {
        finishTranscribe = () => resolve({ ok: true, status: 200, json: async () => ({ text: 'First hello', seconds: 1 }) });
      });
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });

  const line = await h.open();
  const ws1 = h.sockets[0];
  const wav = new File([new Uint8Array(64)], 'rec.wav', { type: 'audio/wav' });
  line.say({ type: 'say', text: '', visit: 2, top: null }, { voice: wav });

  await until(() => finishTranscribe);
  // Drop and reconnect WebSocket while /transcribe is still in flight.
  ws1.drop();
  const ws2 = await until(() => h.sockets[1]);
  ws2.connect(line.device);
  await wait(30);
  assert.equal(uploadCount, 1, 'must not start a second upload on reconnect');
  assert.equal(transcribeCount, 1, 'must not start a second transcribe on reconnect');

  finishTranscribe();
  const sentOnNew = await until(() => ws2.sent.find(m => m.type === 'say'));
  assert.equal(ws1.sent.filter(m => m.type === 'say').length, 0);
  assert.equal(ws2.sent.filter(m => m.type === 'say').length, 1);
  assert.equal(sentOnNew.text, 'First hello');
  ws2.receive({ type: 'ack', ack: sentOnNew.ref });
  assert.equal(line.sending(), false);
});

test('WS messages during retry backoff do not storm /transcribe; non-JSON 502 counts toward refusal; Try again recovers without data loss', async t => {
  const prevOffline = globalThis.OfflineAudioContext;
  const prevSetTimeout = globalThis.setTimeout;
  globalThis.OfflineAudioContext = undefined;
  // Speed up only the 3000ms retry backoff timer so the test finishes quickly.
  globalThis.setTimeout = (fn, ms, ...args) => prevSetTimeout(fn, ms === 3000 ? 60 : ms, ...args);
  t.after(() => {
    globalThis.OfflineAudioContext = prevOffline;
    globalThis.setTimeout = prevSetTimeout;
  });

  let uploadCount = 0, transcribeCount = 0, fail = true;
  const h = setupHarness(t, async url => {
    if (url === '/upload') {
      uploadCount++;
      return { ok: true, status: 200, json: async () => ({ id: 'c'.repeat(64) }) };
    }
    if (url === '/transcribe') {
      transcribeCount++;
      if (fail) {
        // Non-JSON 502 on try 2 to verify non-JSON errors still count instead of looping forever.
        if (transcribeCount === 2) return { ok: false, status: 502, json: async () => { throw new SyntaxError('not json'); } };
        return { ok: false, status: 502, json: async () => ({ error: 'decode_unsupported' }) };
      }
      return { ok: true, status: 200, json: async () => ({ text: 'Recovered voice', seconds: 1 }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });

  const line = await h.open();
  const ws = h.sockets[0];
  const wav = new File([new Uint8Array(64)], 'rec.wav', { type: 'audio/wav' });
  line.say({ type: 'say', text: '', visit: 2, top: null }, { voice: wav });

  await until(() => transcribeCount === 1);
  // Hammer incoming WS messages during backoff — must NOT trigger immediate try 2.
  for (let i = 0; i < 5; i++) ws.receive({ type: 'ack', ack: 'unrelated-' + i });
  await wait(15);
  assert.equal(transcribeCount, 1, 'WS traffic during backoff must not bypass retry delay');

  // Let tries 2 and 3 run via backoff -> refused with generic error card, upload stayed cached at 1.
  const errCard = await until(() => h.draws.at(-1)?.snapshot.cards.find(c => c.key.startsWith('?')));
  assert.equal(transcribeCount, 3);
  assert.equal(uploadCount, 1, 'retries reused cached upload ID without re-uploading');
  assert.equal(errCard.versions[0].words.title, 'That didn’t go through.');

  // Now transcription works; tapping Try again recovers the kept recording and sends once.
  fail = false;
  const tryAgain = errCard.versions[0].choices.find(c => c.name === 'Try again');
  assert.ok(tryAgain);
  tryAgain.go();
  const sent = await until(() => ws.sent.find(m => m.type === 'say'));
  assert.equal(sent.text, 'Recovered voice');
  ws.receive({ type: 'ack', ack: sent.ref });
  assert.equal(ws.sent.filter(m => m.type === 'say').length, 1);
  assert.equal(line.sending(), false);
});
