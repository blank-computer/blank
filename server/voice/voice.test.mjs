// Retained recording and recovery tests from blank 2.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AUDIBLE_RMS, encodeWav16k, isWav16k, makeQuietMonitor, openBlobStore, QUIET_INITIAL_MS, QUIET_PAUSE_MS, QUIET_RMS,
  recoverDrafts, startRecording, stopRecording, toWav16k,
} from './voice.js';
import { decodeWav16k } from './runtime.mjs';

test('MF1: recoverDrafts skips recordings whose Web Lock is held; without Web Locks skips recent and never auto-deletes', async () => {
  const map = new Map();
  const store = {
    put: async (k, v) => { map.set(k, v); },
    get: async k => map.get(k),
    keys: async () => [...map.keys()],
    del: async k => { map.delete(k); },
  };
  const now = 1_700_000_100_000;
  // Live recording with lock held (both with chunks and meta-only at t=0.5s).
  await store.put('rec|live1|meta', { id: 'live1', started: now - 2000, updated: now - 500, type: 'audio/webm', ext: 'webm' });
  await store.put('rec|live1|000001', new Blob(['live-chunk']));
  await store.put('rec|live2|meta', { id: 'live2', started: now - 500, updated: now - 500, type: 'audio/webm', ext: 'webm' });
  // Crashed recording with lock free.
  await store.put('rec|dead1|meta', { id: 'dead1', started: now - 60000, updated: now - 55000, type: 'audio/webm', ext: 'webm', topic: 'ideas' });
  await store.put('rec|dead1|000002', new Blob(['-two']));
  await store.put('rec|dead1|000001', new Blob(['one']));
  // Dead empty draft with lock free -> cleaned when locks are available.
  await store.put('rec|empty|meta', { id: 'empty', started: now - 60000 });
  await store.put('abcd1234|other.webm', new Blob(['keep']));

  const held = new Set(['blank-rec:live1', 'blank-rec:live2']);
  const locks = { request: async (name, opts, fn) => fn(held.has(name) ? null : { name }) };

  const drafts = await recoverDrafts(store, { locks, now });
  assert.deepEqual(drafts.map(d => d.id), ['dead1']);
  assert.equal(await drafts[0].file.text(), 'one-two');
  assert.equal(map.has('rec|live1|000001'), true, 'live chunks untouched');
  assert.equal(map.has('rec|live2|meta'), true, 'live meta-only draft untouched');
  assert.equal(map.has('rec|empty|meta'), false, 'dead empty draft cleaned when lock free');
  assert.equal(map.has('abcd1234|other.webm'), true);

  // Without Web Locks: skips recent (<15s) and NEVER auto-deletes meta-only drafts.
  await store.put('rec|nolock-empty|meta', { id: 'nolock-empty', started: now - 60000, updated: now - 60000 });
  const noLockDrafts = await recoverDrafts(store, { locks: null, now });
  assert.deepEqual(noLockDrafts.map(d => d.id), ['dead1'], 'recent live1 skipped without locks');
  assert.equal(map.has('rec|nolock-empty|meta'), true, 'never auto-deletes pieces without Web Locks');

  await assert.rejects(() => recoverDrafts({ keys: async () => { throw new Error('quota exceeded'); } }), /quota exceeded/);
});

test('MF4: stopRecording(false) while getUserMedia is pending stops tracks and never starts MediaRecorder', async () => {
  const prevNav = globalThis.navigator, prevMR = globalThis.MediaRecorder, prevDoc = globalThis.document;
  let resolveGUM, tracksStopped = 0, mrConstructed = 0, lockHeld = false;
  const fakeStream = { getTracks: () => [{ stop() { tracksStopped++; } }] };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: { getUserMedia: () => new Promise(ok => { resolveGUM = () => ok(fakeStream); }) },
      locks: { request: (_n, fn) => { lockHeld = true; return Promise.resolve(fn({})).finally(() => { lockHeld = false; }); } },
    },
  });
  globalThis.MediaRecorder = class { constructor() { mrConstructed++; } };
  globalThis.document = { getElementById: () => ({ hidden: true, dataset: {}, textContent: '' }) };
  try {
    const p = startRecording(() => {}, null, {});
    await new Promise(r => setTimeout(r, 10));
    assert.equal(lockHeld, true);
    stopRecording(false);
    resolveGUM();
    await p;
    assert.equal(mrConstructed, 0, 'MediaRecorder must never be created');
    assert.equal(tracksStopped, 1, 'audio track must be stopped');
    assert.equal(lockHeld, false, 'Web Lock released');
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    globalThis.MediaRecorder = prevMR;
    globalThis.document = prevDoc;
  }
});

test('MF6: openBlobStore rejects on commit-time transaction onabort without onerror and allows later writes', async () => {
  let n = 0;
  const fakeIdb = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          transaction() {
            const call = ++n;
            const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
            tx.objectStore = () => ({
              put() {
                const r = {};
                queueMicrotask(() => {
                  if (call === 1) {
                    tx.error = new Error('QuotaExceededError');
                    tx.onabort?.();
                  } else {
                    tx.oncomplete?.();
                  }
                });
                return r;
              },
            });
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };
  const store = openBlobStore('test-db', fakeIdb);
  await assert.rejects(() => store.put('rec|x|000001', new Blob(['a'])), /QuotaExceededError/);
  await store.put('rec|x|000002', new Blob(['b']));
  assert.equal(n, 2, 'second write succeeded without hanging');
});

test('quiet-mic monitor waits 8s before speech and 30s after speech', () => {
  assert.equal(QUIET_INITIAL_MS, 8000);
  assert.equal(QUIET_PAUSE_MS, 30000);
  const seen = [];
  const mon = makeQuietMonitor({ onQuiet: q => seen.push(q) });
  mon.reset(0);

  for (let t = 500; t <= 7500; t += 500) mon.sample(0.0004, t);
  assert.equal(mon.isQuiet(), false, 'must not warn before 8s');

  mon.sample(0.0004, 8000);
  assert.equal(mon.isQuiet(), true);
  assert.deepEqual(seen, [true]);

  mon.sample(AUDIBLE_RMS * 3, 8300);
  assert.equal(mon.isQuiet(), false);

  // 25-second thinking pause after speech must not trigger.
  const start = 8600;
  for (let t = start; t <= start + 25000; t += 500) mon.sample(0.0002, t);
  assert.equal(mon.isQuiet(), false);

  // Soft whisper above QUIET_RMS resets the clock.
  mon.sample(QUIET_RMS + 0.0005, start + 25500);
  for (let t = start + 26000; t <= start + 55000; t += 500) mon.sample(0.0002, t);
  assert.equal(mon.isQuiet(), false);

  // 30s continuous near-silence after that triggers cleanly.
  mon.sample(0.0002, start + 55500);
  assert.equal(mon.isQuiet(), true);
});

test('toWav16k converts recorded WebM blobs to 16 kHz mono 16-bit WAV readable by decodeWav16k and falls back safely', async () => {
  const tone = new Float32Array(1600);
  for (let i = 0; i < tone.length; i++) tone[i] = Math.sin(i / 10) * 0.5;
  const wavBytes = encodeWav16k(tone);
  assert.equal(isWav16k(wavBytes), true);
  const decodedDirect = decodeWav16k(wavBytes);
  assert.equal(decodedDirect.length, tone.length);
  for (let i = 0; i < 20; i++) assert.ok(Math.abs(decodedDirect[i] - tone[i]) < 0.001);

  // Already-16k WAV blob is returned unchanged without invoking OfflineAudioContext.
  const wavFile = new File([wavBytes], 'already.wav', { type: 'audio/wav' });
  let ctxCreated = 0;
  class SpyOffline { constructor() { ctxCreated++; } }
  assert.equal(await toWav16k(wavFile, { OfflineAudioContext: SpyOffline }), wavFile);
  assert.equal(ctxCreated, 0);

  // WebM/Opus blob is decoded and resampled to 16 kHz mono WAV.
  const webmBlob = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])], 'recording-2026.webm', { type: 'audio/webm;codecs=opus' });
  class FakeOfflineAudioContext {
    constructor(channels, length, sampleRate) {
      this.channels = channels; this.length = length; this.sampleRate = sampleRate;
    }
    async decodeAudioData() {
      return { length: 4800, duration: 0.1, sampleRate: 48000, numberOfChannels: 2, getChannelData: () => new Float32Array(4800) };
    }
    createBufferSource() { return { buffer: null, connect() {}, start() {} }; }
    async startRendering() { return { getChannelData: () => tone }; }
  }
  const converted = await toWav16k(webmBlob, { OfflineAudioContext: FakeOfflineAudioContext });
  assert.equal(converted.type, 'audio/wav');
  assert.equal(converted.name, 'recording-2026.wav');
  const outBytes = new Uint8Array(await converted.arrayBuffer());
  assert.equal(isWav16k(outBytes), true);
  assert.equal(decodeWav16k(outBytes).length, tone.length);

  // Graceful fallback when OfflineAudioContext is absent or decodeAudioData fails.
  assert.equal(await toWav16k(webmBlob, { OfflineAudioContext: undefined }), webmBlob);
  class FailingOffline { async decodeAudioData() { throw new Error('bad codec'); } }
  assert.equal(await toWav16k(webmBlob, { OfflineAudioContext: FailingOffline }), webmBlob);
});
