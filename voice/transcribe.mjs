// Voice into words, on this computer (from v1's system/transcribe.mjs):
// ffmpeg turns whatever arrives into 16 kHz mono samples, and Parakeet
// (sherpa-onnx, the model in ~/.imperfect/models) turns those into words in a
// child process. Loaded it holds about a gigabyte, so it starts with the first
// request and exits a minute after the last. Optional: available() says
// whether its package, ffmpeg and the model are all here.
import { fork, spawn } from 'node:child_process';
import { accessSync, constants, createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const MODEL = join(process.env.IMPERFECT_MODELS || join(homedir(), '.imperfect', 'models'), 'parakeet-tdt-0.6b-v2-int8');
const RATE = 16000;

function ffmpeg() {
  for (const file of [process.env.IMPERFECT_FFMPEG, ...(process.env.PATH ?? '').split(delimiter).map(dir => join(dir, 'ffmpeg'))].filter(Boolean)) {
    try { accessSync(file, constants.X_OK); return file; } catch {}
  }
  return null;
}

export function available() {
  try { createRequire(import.meta.url).resolve('sherpa-onnx-node'); } catch { return false; }
  return existsSync(join(MODEL, 'tokens.txt')) && Boolean(ffmpeg());
}

// Long audio is heard in pieces of about half a minute, each ending at the
// quietest moment of its last three seconds, so no word is cut in two.
export function pieces(samples, { rate = RATE, length = 30, search = 3 } = {}) {
  const out = [];
  const size = length * rate, window = search * rate, step = rate / 50;
  let start = 0;
  while (samples.length - start > size) {
    let cut = start + size, quietest = Infinity;
    for (let at = start + size - window; at < start + size; at += step) {
      let energy = 0;
      for (let i = at; i < at + step; i++) energy += samples[i] * samples[i];
      if (energy < quietest) { quietest = energy; cut = at + step / 2; }
    }
    out.push(samples.subarray(start, cut));
    start = cut;
  }
  if (samples.length - start > rate / 10) out.push(samples.subarray(start));
  return out;
}

// Any audio or film as samples. From a file: a phone's film keeps its index at the end.
function decode(file) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpeg(), ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let error = '';
    ff.stdout.on('data', chunk => chunks.push(chunk));
    ff.stderr.on('data', chunk => { error += chunk; });
    ff.on('error', reject);
    ff.on('close', status => {
      if (status !== 0) return reject(new Error(`could not read that audio: ${error.trim().split('\n').at(-1) || `ffmpeg ${status}`}`));
      const bytes = Buffer.concat(chunks);
      resolve(new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4)));
    });
  });
}

const IDLE_MS = Number(process.env.IMPERFECT_VOICE_IDLE_MS) || 15 * 60_000;
let worker = null, idle = null, next = 0;
const waiting = new Map();
function transcriber() {
  clearTimeout(idle);
  if (worker) return worker;
  worker = fork(new URL('./worker.mjs', import.meta.url).pathname, [MODEL], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  worker.on('message', ({ id, text, error }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error)); else job?.resolve(text);
    if (!waiting.size) idle = setTimeout(() => worker?.kill(), IDLE_MS);
  });
  worker.on('exit', () => {
    worker = null;
    for (const job of waiting.values()) job.reject(new Error('the transcriber stopped'));
    waiting.clear();
  });
  return worker;
}

// The words in some audio (a stream): {text, seconds}.
export async function hear(audio) {
  // Start warming the Parakeet worker immediately so cold model load overlaps with stream upload and ffmpeg decode.
  const w = transcriber();
  const dir = await mkdtemp(join(tmpdir(), 'imperfect-voice-'));
  let samples;
  try { await pipeline(audio, createWriteStream(join(dir, 'audio'))); samples = await decode(join(dir, 'audio')); }
  finally { await rm(dir, { recursive: true, force: true }); }
  const text = samples.length ? await new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    (worker || w).send({ id, pieces: pieces(samples).map(piece => piece.slice()) });
  }) : '';
  return { text, seconds: Math.round(samples.length / RATE) };
}
