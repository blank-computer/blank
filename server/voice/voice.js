// The mic: tap to record, tap Send to send it, Cancel or Esc lets it go. It draws nothing. The page is told through
// onLevel, onQuiet and onEnd. It asks the page through `see` what is in front of him, and keeps that with the recording.
// Every one-second chunk is written to IndexedDB as it arrives while holding a
// Web Lock per recording so another window never steals a live recording.
// If the mic hears almost nothing for several seconds, onQuiet says so
// without stopping the recording.
export const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
export const QUIET_RMS = 0.0025;        // ~-52 dBFS: above broken/pocket mics (-61 to -74 dB), below quiet speech
export const AUDIBLE_RMS = 0.005;       // ~-46 dBFS: confirms live voice and clears a quiet-mic notice
export const QUIET_INITIAL_MS = 8000;   // continuous near-silence before any speech is heard
export const QUIET_PAUSE_MS = 30000;    // continuous near-silence after speech (thinking pauses stay undisturbed)
export const NO_LOCK_GRACE_MS = 15_000; // when Web Locks are absent, skip pieces touched within 15s and never auto-delete
export const LOOK_MS = 250, MOVING_MS = 1000; // how often it looks, and how long nothing certain in front is only a move from one to the next
let current = null, stopping = null, closing = Promise.resolve();

// IndexedDB blob store wrapper: handles onerror AND onabort (quota at commit) so a failed write warns and never hangs.
export function openBlobStore(name = 'blank-kept', idb = globalThis.indexedDB) {
  let db;
  const open = () => db ??= new Promise((ok, no) => {
    const r = idb.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('blobs');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error ?? new Error('Storage open failed'));
  });
  const tx = async (mode, fn) => {
    const d = await open();
    return new Promise((ok, no) => {
      const t = d.transaction('blobs', mode), r = fn(t.objectStore('blobs'));
      let done = false;
      const fail = err => { if (!done) { done = true; no(err ?? new Error('Storage failed')); } };
      t.oncomplete = () => { if (!done) { done = true; ok(r?.result); } };
      t.onerror = () => fail(t.error ?? r?.error);
      t.onabort = () => fail(t.error ?? r?.error ?? new Error('Storage aborted'));
    });
  };
  return {
    put: (k, b) => tx('readwrite', s => s.put(b, k)),
    get: k => tx('readonly', s => s.get(k)),
    keys: () => tx('readonly', s => s.getAllKeys()),
    del: k => tx('readwrite', s => s.delete(k)),
  };
}

// The button pressed, while the microphone is readied.
const opening = (button, on) => { button?.classList.toggle('opening', on); button?.toggleAttribute('aria-busy', on); };

// Watches microphone RMS so a dead/muted/pocket mic is noticed quietly without
// tripping on soft speech or normal pauses to think.
export function makeQuietMonitor({ onQuiet = () => {}, initialMs = QUIET_INITIAL_MS, pauseMs = QUIET_PAUSE_MS } = {}) {
  let heardVoice = false, quietSince = null, lastAt = null, quiet = false;
  const set = next => { if (next !== quiet) { quiet = next; onQuiet(quiet); } };
  return {
    reset(now = Date.now()) { heardVoice = false; quietSince = now; lastAt = now; set(false); },
    sample(rms, now = Date.now()) {
      if (quietSince === null || (lastAt !== null && now - lastAt > 1000)) quietSince = now;
      lastAt = now;
      if (rms >= AUDIBLE_RMS) { heardVoice = true; quietSince = now; set(false); return quiet; }
      if (rms >= QUIET_RMS) { quietSince = now; return quiet; }
      if (now - quietSince >= (heardVoice ? pauseMs : initialMs)) set(true);
      return quiet;
    },
    isQuiet: () => quiet,
  };
}

function recordingName(started, ext) {
  const at = new Date(started), pad = n => String(n).padStart(2, '0');
  return `recording-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.${ext}`;
}

const WAV_RATE = 16000;
const MAX_WAV_BYTES = 60 * 1024 * 1024; // stay safely under the server's 64 MB upload cap

// 16 kHz mono 16-bit PCM WAV encoder so Electron/browser WebM recordings can be heard on a Mac
// without ffmpeg (macOS afconvert cannot decode WebM/Opus, while transcribe.mjs reads 16 kHz WAV directly).
export function encodeWav16k(samples) {
  const n = samples.length, dataBytes = n * 2;
  const buf = new ArrayBuffer(44 + dataBytes), view = new DataView(buf);
  const put = (at, text) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
  put(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true);
  put(8, 'WAVEfmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, WAV_RATE, true); view.setUint32(28, WAV_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  put(36, 'data'); view.setUint32(40, dataBytes, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  return new Uint8Array(buf);
}

export function isWav16k(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < 44) return false;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = at => String.fromCharCode(u8[at], u8[at + 1], u8[at + 2], u8[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return false;
  let okFmt = false, hasData = false;
  for (let off = 12; off + 8 <= u8.byteLength;) {
    const id = tag(off), size = view.getUint32(off + 4, true), start = off + 8;
    if (id === 'fmt ') {
      if (size < 16 || start + size > u8.byteLength) return false;
      let fmt = view.getUint16(start, true);
      if (fmt === 0xfffe && size >= 40) fmt = view.getUint16(start + 24, true);
      okFmt = fmt === 1 && view.getUint16(start + 2, true) === 1
        && view.getUint32(start + 4, true) === WAV_RATE && view.getUint16(start + 14, true) === 16;
    } else if (id === 'data') {
      hasData = true;
    }
    const step = start + size + (size & 1);
    if (step <= off) break;
    off = step;
  }
  return okFmt && hasData;
}

// Convert a recorded audio blob (e.g. WebM/Opus from Electron) into 16 kHz mono 16-bit WAV in-browser.
// Always falls back to the original blob if Web Audio is unavailable, fails, or would exceed MAX_WAV_BYTES.
export async function toWav16k(blob, {
  OfflineAudioContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext,
} = {}) {
  if (!blob?.arrayBuffer || !OfflineAudioContext) return blob;
  try {
    const raw = await blob.arrayBuffer();
    if (isWav16k(new Uint8Array(raw))) return blob;
    const decoder = new OfflineAudioContext(1, 1, WAV_RATE);
    const decoded = await decoder.decodeAudioData(raw.slice(0));
    if (!decoded?.length || !decoded.duration) return blob;
    const targetLen = Math.max(1, Math.ceil(decoded.duration * WAV_RATE));
    if (44 + targetLen * 2 > MAX_WAV_BYTES) return blob;
    let samples;
    if (decoded.sampleRate === WAV_RATE && decoded.numberOfChannels === 1) {
      samples = decoded.getChannelData(0);
    } else {
      const off = new OfflineAudioContext(1, targetLen, WAV_RATE);
      const src = off.createBufferSource();
      src.buffer = decoded;
      src.connect(off.destination);
      src.start(0);
      const rendered = await off.startRendering();
      samples = rendered.getChannelData(0);
    }
    const wav = encodeWav16k(samples);
    const name = typeof blob.name === 'string' && blob.name
      ? blob.name.replace(/\.[^.]+$/, '') + '.wav'
      : 'recording.wav';
    return typeof File === 'function'
      ? new File([wav], name, { type: 'audio/wav' })
      : new Blob([wav], { type: 'audio/wav' });
  } catch {
    return blob;
  }
}

// Recover unfinished recording chunks left after a crash/reload, skipping any recording whose Web Lock is still held.
// Where Web Locks are absent, skips drafts touched recently and never auto-deletes pieces.
export async function recoverDrafts(store, {
  locks = globalThis.navigator?.locks,
  now = Date.now(),
  noLockGraceMs = NO_LOCK_GRACE_MS,
  lockPrefix = 'blank-rec:',
} = {}) {
  if (!store) return [];
  const allKeys = (await store.keys()).map(String).filter(k => k.startsWith('rec|'));
  const groups = new Map();
  for (const key of allKeys) {
    const [, id, part] = key.split('|');
    if (!id || !part) continue;
    if (!groups.has(id)) groups.set(id, { metaKey: null, chunkKeys: [], all: [] });
    const g = groups.get(id);
    g.all.push(key);
    if (part === 'meta') g.metaKey = key;
    else g.chunkKeys.push(key);
  }
  const hasLocks = Boolean(locks?.request);
  const found = [];
  for (const [id, g] of groups) {
    if (hasLocks) {
      const free = await locks.request(`${lockPrefix}${id}`, { ifAvailable: true }, l => Boolean(l)).catch(() => false);
      if (!free) continue;
    }
    const clear = async () => { for (const k of g.all) await store.del(k).catch(() => {}); };
    g.chunkKeys.sort();
    const rawMeta = g.metaKey ? await store.get(g.metaKey).catch(() => null) : null;
    if (!hasLocks) {
      const touched = rawMeta?.updated ?? rawMeta?.started;
      if (!touched || now - touched < noLockGraceMs) continue;
    }
    const meta = rawMeta || { id, started: now, type: 'audio/webm', ext: 'webm' };
    const blobs = [];
    for (const k of g.chunkKeys) {
      const b = await store.get(k).catch(() => null);
      if (b && b.size > 0) blobs.push(b);
    }
    if (!blobs.length) {
      if (hasLocks) await clear();
      continue;
    }
    const type = meta.type || blobs[0].type || 'audio/webm';
    const ext = meta.ext || (type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm');
    const file = new File(blobs, recordingName(meta.started || now, ext), { type });
    found.push({ id, meta, file, seconds: Math.max(1, blobs.length), clear });
  }
  return found;
}

// deliver(file, info) is called with the recording when he sends it; button is the mic he pressed.
// info.seen, only when it changed: [{ at: ms into the recording, top }], from what was in front of him as he began to
// what was there as he sent it. A null top is unknown. What he passed before the first sound is at 0.
// opts: { store, meta, see, onStorageError, onQuiet, onLevel, onEnd, locks }
export async function startRecording(deliver, button, opts = {}) {
  if (current) return;
  const recId = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const locks = opts.locks ?? globalThis.navigator?.locks;
  let releaseLock = null;
  const freeLock = () => { const r = releaseLock; releaseLock = null; r?.(); };
  const rec = current = { onLevel: opts.onLevel, deliver, button, cancelled: false, peak: 0, retried: false, recId, store: opts.store ?? null, freeLock };
  const seen = [];
  let began = Infinity, lost = null, kept = () => {};
  rec.look = end => {
    if (!opts.see || rec.over) return;
    const top = opts.see() ?? null, now = performance.now(), was = seen.at(-1);
    lost = top ? null : lost ?? now;
    if (end) rec.over = true;
    if (was && JSON.stringify(was.top) === JSON.stringify(top) || !top && !end && now - lost < MOVING_MS) return;
    seen.push({ t: lost ?? now, top });
    kept();
  };
  const path = () => seen.length > 1 ? { seen: seen.map(({ t, top }) => ({ at: Math.round(Math.max(0, t - began)), top })) } : {};
  rec.look();
  const eye = setInterval(() => current !== rec || rec.over ? clearInterval(eye) : rec.look(), LOOK_MS);
  const lockReady = locks?.request
    ? new Promise(acquired => {
        locks.request(`blank-rec:${recId}`, () => new Promise(done => {
          if (rec.cancelled || current !== rec) { acquired(); return done(); }
          releaseLock = done;
          acquired();
        })).catch(() => acquired());
      })
    : Promise.resolve();
  opening(button, true);
  // Create/unlock AudioContext synchronously inside the tap gesture so Android WebView never leaves it suspended after await.
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (AudioCtx) { try { rec.audio = new AudioCtx(); rec.audio.resume().catch(() => {}); } catch {} }
  await closing;
  if (rec.cancelled || current !== rec) { rec.audio?.close().catch(() => {}); freeLock(); return; }
  const acquire = () => navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: { ideal: false },
      noiseSuppression: { ideal: false },
      autoGainControl: { ideal: false },
      channelCount: { ideal: 1 },
    },
  });
  let stream;
  // Prefer natural mono voice. Let the browser use its defaults where it can't honor a preference.
  try {
    stream = await acquire();
  } catch (e) {
    rec.audio?.close().catch(() => {});
    freeLock();
    if (current === rec) { opening(button, false); current = null; }
    if (rec.cancelled) return;
    throw new Error(e?.name === 'NotAllowedError' ? 'The microphone is not allowed for this page.' : `No microphone: ${e.message}`);
  }
  if (rec.cancelled || current !== rec) {
    for (const t of stream.getTracks()) t.stop();
    rec.audio?.close().catch(() => {});
    freeLock();
    return;
  }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(k => MediaRecorder.isTypeSupported?.(k));
  const extOf = kind => kind.includes('ogg') ? 'ogg' : kind.includes('mp4') ? 'm4a' : 'webm';
  let chunks = [], chunkSeq = 0, savedKeys = [], storageFailed = false, metaObj = null;
  let draftChain = lockReady;
  const reportStorage = err => { if (!storageFailed) { storageFailed = true; opts.onStorageError?.(err); } };
  const writeDraft = fn => { if (!rec.store) return; draftChain = draftChain.then(fn).catch(reportStorage); };
  const clearDraft = () => {
    const done = rec.store
      ? draftChain.then(async () => {
          const keys = [`rec|${recId}|meta`, ...savedKeys];
          savedKeys = [];
          for (const k of keys) await rec.store.del(k).catch(() => {});
        })
      : Promise.resolve();
    return done.finally(freeLock);
  };
  const resetDraftChunks = () => {
    chunkSeq = 0;
    writeDraft(async () => {
      const old = savedKeys; savedKeys = [];
      for (const k of old) await rec.store.del(k).catch(() => {});
    });
  };

  rec.quiet = makeQuietMonitor({ onQuiet: opts.onQuiet });
  const bindRecorder = s => {
    chunks = [];
    const mr = new MediaRecorder(s, type ? { mimeType: type } : undefined);
    mr.ondataavailable = e => {
      if (!e.data.size) return;
      chunks.push(e.data);
      const key = `rec|${recId}|${String(++chunkSeq).padStart(6, '0')}`;
      writeDraft(async () => {
        await rec.store.put(key, e.data);
        savedKeys.push(key);
        if (!locks?.request && metaObj) await rec.store.put(`rec|${recId}|meta`, { ...metaObj, ...path(), updated: Date.now() });
      });
    };
    // Once for each recording: when it was sent or thrown away, or when the phone took the microphone.
    const finish = rec.finish = () => {
      if (rec.finished) return;
      rec.finished = true;
      clearTimeout(rec.late);
      rec.look(true);
      for (const t of s.getTracks()) t.stop();
      clearTimeout(rec.watchdog);
      const shut = rec.audio?.close().catch(() => {}) ?? Promise.resolve();
      if (rec.closed) rec.closed(shut); else closing = shut;
      cancelAnimationFrame(rec.frame);
      if (current === rec) current = null;
      try { hand(); } finally { if (stopping === rec) stopping = null; opts.onEnd?.(); }
    };
    // Handed over before it counts as ended, so there is no moment in which he seems to have said nothing.
    const hand = () => {
      if (rec.cancelled || !chunks.length) { void clearDraft(); return; }
      const kind = chunks[0].type || type || 'audio/webm', ext = extOf(kind);
      const seconds = Math.max(1, Math.round((Date.now() - rec.started) / 1000));
      rec.deliver(new File(chunks, recordingName(rec.started, ext), { type: kind }), { recId, seconds, clearDraft, ...path() });
    };
    mr.onstop = () => { if (!rec.restarting) finish(); };
    return mr;
  };
  try { rec.recorder = bindRecorder(stream); }
  catch (e) {
    for (const t of stream.getTracks()) t.stop();
    rec.audio?.close().catch(() => {});
    freeLock();
    opening(button, false); current = null;
    throw new Error(`The microphone cannot be recorded here: ${e.message}`);
  }
  opening(button, false);
  rec.started = Date.now();
  const initialKind = rec.recorder.mimeType || type || 'audio/webm';
  metaObj = { ...(opts.meta ?? {}), id: recId, started: rec.started, updated: rec.started, type: initialKind, ext: extOf(initialKind) };
  kept = () => writeDraft(() => rec.store.put(`rec|${recId}|meta`, { ...metaObj, ...path(), updated: Date.now() }));
  rec.recorder.start(1000);
  began = performance.now();
  kept();
  rec.quiet.reset(rec.started);
  level(rec, stream);
  // If Android/Chromium hands back a dead zero-sample track (exact 0.0 peak for 1.2s), silently re-acquire once.
  rec.watchdog = setTimeout(async () => {
    if (current !== rec || rec.cancelled || rec.retried || rec.peak > 0) return;
    rec.retried = true;
    try {
      rec.restarting = true;
      try { if (rec.recorder.state !== 'inactive') rec.recorder.stop(); } catch {}
      for (const t of stream.getTracks()) t.stop();
      cancelAnimationFrame(rec.frame);
      await new Promise(r => setTimeout(r, 120));
      if (current !== rec || rec.cancelled) { freeLock(); return; }
      stream = await acquire();
      if (current !== rec || rec.cancelled) { for (const t of stream.getTracks()) t.stop(); freeLock(); return; }
      rec.restarting = false;
      resetDraftChunks();
      rec.quiet.reset(Date.now());
      rec.recorder = bindRecorder(stream);
      rec.recorder.start(1000);
      began = performance.now();
      kept();
      level(rec, stream);
    } catch { rec.restarting = false; }
  }, 1200);
}

// Send (cancel false) or let it go (cancel true). True when there is a recording to hand over or throw away.
// The phone takes a moment to end it. A new one can be asked for at once, and begins when this one has ended.
export function stopRecording(cancel) {
  if (!current) return false;
  current.look?.(true);
  if (current.recorder) {
    const rec = stopping = current;
    current = null;
    rec.cancelled = cancel;
    closing = new Promise(done => { rec.closed = done; });
    rec.late = setTimeout(rec.finish, 2000);
    if (rec.recorder.state === 'inactive') rec.finish(); else rec.recorder.stop();
    return true;
  } else {
    current.cancelled = true;
    opening(current.button, false);
    current.freeLock?.();
    current = null;
  }
  return false;
}
export const recording = () => Boolean(current || stopping);

// How loud he is now, from 0 to 1, once per frame.
function level(rec, stream) {
  try {
    rec.source?.disconnect();
    rec.audio ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    rec.audio.resume().catch(() => {});
    const analyser = rec.audio.createAnalyser();
    analyser.fftSize = 1024;
    rec.source = rec.audio.createMediaStreamSource(stream);
    rec.source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const listen = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      const rms = Math.sqrt(sum / samples.length);
      rec.peak = Math.max(rec.peak, rms);
      if (rec.audio?.state === 'running') rec.quiet?.sample(rms, Date.now());
      rec.onLevel?.(Math.min(1, rms * 6));
      rec.frame = requestAnimationFrame(listen);
    };
    listen();
  } catch { /* no level, the recording still runs */ }
}
