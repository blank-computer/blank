// Voice into words, on this computer (from v1's system/transcribe.mjs):
// 16 kHz mono 16-bit WAV is read directly in JavaScript; anything else goes through
// ffmpeg where it exists, or /usr/bin/afconvert on a Mac without it. Parakeet
// (sherpa-onnx, the model in ~/.blank/models) turns those samples into words in a
// child process. Loaded it holds about a gigabyte, so it starts with the first
// request and exits a while after the last.
import { fork, spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { names } from './names.mjs';
import { childEnv, decodeWav16k, executable, modelsDir, resolveSherpa } from './runtime.mjs';

const RATE = 16000;
const named = names(join(process.env.BLANK_HOME || join(homedir(), '.blank'), 'names.txt'));
const no = (code, detail) => Object.assign(new Error(detail ?? code), { code });

export const PARAKEET_FILES = [
  'encoder.int8.onnx',
  'decoder.int8.onnx',
  'joiner.int8.onnx',
  'tokens.txt',
];

export const hearingDir = (models = modelsDir()) => join(models, 'parakeet-tdt-0.6b-v2-int8');

export function hearingReady(models = modelsDir()) {
  const dir = hearingDir(models);
  return PARAKEET_FILES.every(name => {
    try { return statSync(join(dir, name)).isFile(); } catch { return false; }
  });
}

function findFfmpeg(pathEnv = process.env.PATH, envBin = process.env.BLANK_FFMPEG) {
  for (const file of [envBin, ...(pathEnv ?? '').split(delimiter).map(dir => dir && join(dir, 'ffmpeg'))].filter(Boolean)) {
    if (executable(file)) return file;
  }
  return null;
}

function findAfconvert(platform = process.platform, envBin = process.env.BLANK_AFCONVERT) {
  if (envBin) return executable(envBin);
  return platform === 'darwin' ? executable('/usr/bin/afconvert') : null;
}

export function available({ models = modelsDir(), platform = process.platform, arch = process.arch, ffmpegPath, afconvertPath, sherpa } = {}) {
  const rt = sherpa === undefined ? resolveSherpa({ models, platform, arch }) : sherpa;
  if (!rt || !hearingReady(models)) return false;
  const ff = ffmpegPath === undefined ? findFfmpeg() : executable(ffmpegPath);
  const af = afconvertPath === undefined ? findAfconvert(platform) : executable(afconvertPath);
  return Boolean(ff || af);
}

// The middle of the quietest fiftieth of a second in [from, to).
function quietest(samples, from, to, rate = RATE) {
  const step = rate / 50;
  let cut = to, least = Infinity;
  for (let at = from; at < to; at += step) {
    let energy = 0;
    for (let i = at; i < at + step; i++) energy += samples[i] * samples[i];
    if (energy < least) { least = energy; cut = at + step / 2; }
  }
  return cut;
}
// Long audio is heard in pieces of about half a minute, each ending at the
// quietest moment of its last three seconds, so no word is cut in two.
const LENGTH = 30, SEARCH = 3;
export function pieces(samples, { rate = RATE, length = LENGTH, search = SEARCH } = {}) {
  const out = [];
  const size = length * rate, window = search * rate;
  let start = 0;
  while (samples.length - start > size) {
    const cut = quietest(samples, start + size - window, start + size, rate);
    out.push(samples.subarray(start, cut));
    start = cut;
  }
  if (samples.length - start > rate / 10) out.push(samples.subarray(start));
  return out;
}

// Privacy-safe container sniff from magic bytes (never reads or logs speech content).
export function sniffAudio(file) {
  try {
    const head = Buffer.alloc(12);
    const fd = openSync(file, 'r');
    let n = 0;
    try { n = readSync(fd, head, 0, 12, 0); } finally { closeSync(fd); }
    if (n >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') return 'wav';
    if (n >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
    if (n >= 4 && head.toString('latin1', 0, 4) === 'OggS') return 'ogg';
    if (n >= 8 && head.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
    if (n >= 4 && head.toString('latin1', 0, 4) === 'fLaC') return 'flac';
    if (n >= 4 && head.toString('latin1', 0, 4) === 'caff') return 'caf';
    if (n >= 12 && head.toString('latin1', 0, 4) === 'FORM' && head.toString('latin1', 8, 12) === 'AIFF') return 'aiff';
    if (n >= 3 && (head.toString('latin1', 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0))) return 'mp3';
  } catch {}
  return 'unknown';
}

function tryWav16k(file) {
  const head = Buffer.alloc(12);
  const fd = openSync(file, 'r');
  let n = 0;
  try { n = readSync(fd, head, 0, 12, 0); } finally { closeSync(fd); }
  if (n < 12 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') return null;
  return decodeWav16k(readFileSync(file));
}

// Any audio or film as samples. From a file: a phone's film keeps its index at the end.
const SAMPLES = ['-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'];
function decodeFfmpeg(bin, file) {
  return new Promise((resolve, reject) => {
    const ff = spawn(bin, ['-v','error','-protocol_whitelist','file','-format_whitelist','matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,mp3,wav,flac,aac','-i',file, ...SAMPLES], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let error = '';
    ff.stdout.on('data', chunk => chunks.push(chunk));
    ff.stderr.on('data', chunk => { error += chunk; });
    ff.on('error', err => reject(no('decode_ffmpeg', err.message)));
    ff.on('close', status => {
      if (status !== 0) return reject(no('decode_ffmpeg', `could not read that audio: ${error.trim().split('\n').at(-1) || `ffmpeg ${status}`}`));
      const bytes = Buffer.concat(chunks);
      resolve(new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4)));
    });
  });
}

// On a Mac without ffmpeg, afconvert turns CoreAudio-compatible recordings into 16 kHz mono 16-bit WAV.
// CoreAudio has no WebM/Matroska or Ogg demuxer; reject those explicitly with a clear diagnostic code.
function decodeAfconvert(bin, file) {
  const kind = sniffAudio(file);
  if (kind === 'webm' || kind === 'ogg') {
    return Promise.reject(no('decode_unsupported', `could not read that audio: afconvert does not support ${kind}`));
  }
  const aside = mkdtempSync(join(tmpdir(), 'afconvert-'));
  const out = join(aside, 'out.wav');
  return new Promise((resolve, reject) => {
    const af = spawn(bin, ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', file, out], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    af.stderr.on('data', chunk => { error += chunk; });
    af.on('error', err => { rmSync(aside, { recursive: true, force: true }); reject(no('decode_afconvert', err.message)); });
    af.on('close', status => {
      try {
        if (status !== 0) return reject(no('decode_afconvert', `could not read that audio: ${error.trim().split('\n').at(-1) || `afconvert ${status}`}`));
        const samples = decodeWav16k(readFileSync(out));
        if (!samples) return reject(no('decode_afconvert', 'could not read that audio: unexpected afconvert output'));
        resolve(samples);
      } catch (err) { reject(err?.code ? err : no('decode_afconvert', err.message)); }
      finally { rmSync(aside, { recursive: true, force: true }); }
    });
  });
}

export async function decode(file, { ffmpegPath, afconvertPath, platform = process.platform } = {}) {
  const direct = tryWav16k(file);
  if (direct) return direct;
  const ff = ffmpegPath === undefined ? findFfmpeg() : executable(ffmpegPath);
  if (ff) return decodeFfmpeg(ff, file);
  const af = afconvertPath === undefined ? findAfconvert(platform) : executable(afconvertPath);
  if (af) return decodeAfconvert(af, file);
  throw no('no_decoder', 'could not read that audio: no decoder available');
}

const IDLE_MS = Number(process.env.BLANK_VOICE_IDLE_MS) || 15 * 60_000;
let worker = null, workerKey = null, idle = null, hearing = null, next = 0;
const finals = [];
function transcriber({ models = modelsDir(), sherpa } = {}) {
  clearTimeout(idle);
  const rt = sherpa ?? resolveSherpa({ models });
  if (!rt?.entry) throw no('missing_runtime', 'sherpa-onnx-node is not installed');
  const dir = hearingDir(models), key = `${dir}\0${rt.entry}`;
  if (worker && workerKey === key) return worker;
  if (worker) worker.kill();
  workerKey = key;
  const own = worker = fork(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [dir, rt.entry], {
    serialization: 'advanced',
    env: childEnv(rt.addonDir),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  own.on('message', ({ id, text, error }) => {
    if (hearing?.id !== id) return;
    const job = hearing;
    hearing = null;
    if (error) {
      console.error('[voice:hear] worker error');
      job.reject(no('transcribe_failed', error));
    } else job.resolve(text);
    pump();
  });
  const gone = (code, signal) => {
    if (worker !== own) return;
    worker = null;
    workerKey = null;
    const jobs = [hearing, ...finals.splice(0)].filter(Boolean);
    hearing = null;
    if (jobs.length || (typeof code === 'number' && code !== 0)) {
      const why = code instanceof Error ? code.code || 'error' : `code=${code ?? 'none'} signal=${signal ?? 'none'}`;
      console.error(`[voice:hear] worker exited (${why})`);
    }
    for (const job of jobs) job.reject(no('worker_stopped', 'the transcriber stopped'));
  };
  own.on('exit', gone);
  own.on('error', gone);
  return own;
}
function pump() {
  if (hearing) return;
  hearing = finals.shift() ?? null;
  clearTimeout(idle);
  if (!hearing) { idle = setTimeout(() => worker?.kill(), IDLE_MS); return; }
  try {
    transcriber(hearing.opts).send({ id: hearing.id, pieces: [hearing.samples] }, e => { if (e) worker?.kill(); });
  } catch (error) {
    const job = hearing;
    hearing = null;
    job.reject(error);
    pump();
  }
}
const words = (samples, opts) => new Promise((resolve, reject) => {
  finals.push({ id: ++next, samples: samples.slice(), opts, resolve, reject });
  pump();
});

export function stopVoice() {
  clearTimeout(idle);
  worker?.kill();
  worker = null;
  workerKey = null;
}

export async function hearFile(file, opts = {}) {
  const samples = await decode(file, opts);
  const said = await Promise.all(pieces(samples).map(part => words(part, opts)));
  return { text: named(said.filter(Boolean).join(' ')), seconds: Math.round(samples.length / RATE) };
}
