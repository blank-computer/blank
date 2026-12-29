// The local speaker's child process (local.mjs): Supertonic 3 int8 loaded once,
// then each utterance split into sentences, trimmed, joined with ~0.13 s gaps, and returned as WAV.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { encodeWav } from './runtime.mjs'

export function sentences(text) {
  const clean = String(text ?? '').trim()
  if (!clean) return []
  const out = [[]]
  for (const word of clean.split(/\s+/)) {
    out.at(-1).push(word)
    if (/[.!?…]["'”’)\]]*$/.test(word) && /[\p{L}\p{N}]/u.test(out.at(-1).join(''))) out.push([])
  }
  const last = out.pop()
  if (/[\p{L}\p{N}]/u.test(last.join('')) || !out.length) out.push(last)
  else out.at(-1).push(...last)
  return out.filter(s => s.length).map(s => s.join(' '))
}

export function trim(samples, rate) {
  if (!samples.length) return samples
  let a = 0, b = samples.length - 1
  while (a < b && Math.abs(samples[a]) < 0.01) a++
  while (b > a && Math.abs(samples[b]) < 0.01) b--
  if (a === b && Math.abs(samples[a]) < 0.01) return new Float32Array(0)
  return samples.subarray(Math.max(0, a - Math.round(rate * 0.04)), Math.min(samples.length, b + 1 + Math.round(rate * 0.08)))
}

if (process.send && process.argv[2]) {
  const dir = process.argv[2]
  const sherpa = createRequire(import.meta.url)(process.argv[3] || 'sherpa-onnx-node')
  const f = name => join(dir, name)
  const tts = new sherpa.OfflineTts({
    model: {
      supertonic: {
        durationPredictor: f('duration_predictor.int8.onnx'),
        textEncoder: f('text_encoder.int8.onnx'),
        vectorEstimator: f('vector_estimator.int8.onnx'),
        vocoder: f('vocoder.int8.onnx'),
        ttsJson: f('tts.json'),
        unicodeIndexer: f('unicode_indexer.bin'),
        voiceStyle: f('voice.bin'),
      },
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  })

  process.on('message', ({ id, text }) => {
    try {
      const parts = sentences(text)
      if (!parts.length) throw Error('nothing to say')
      const rate = tts.sampleRate
      const gap = new Float32Array(Math.round(rate * 0.13))
      const waves = []
      let total = 0
      for (let i = 0; i < parts.length; i++) {
        const g = tts.generate({
          text: parts[i],
          generationConfig: new sherpa.GenerationConfig({ sid: 0, speed: 1, numSteps: 5, extra: { lang: 'en' } }),
        })
        const kept = trim(g.samples, rate)
        if (i === 0) process.send({ id, first: true })
        if (waves.length && kept.length) { waves.push(gap); total += gap.length }
        if (kept.length) { waves.push(kept); total += kept.length }
      }
      const all = new Float32Array(total)
      let at = 0
      for (const w of waves) { all.set(w, at); at += w.length }
      process.send({ id, wav: encodeWav(all, rate) })
    } catch (error) {
      process.send({ id, error: error.message })
    }
  })
}
