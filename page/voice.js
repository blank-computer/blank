// The mic, as v1's (public/js/voice.js): tap to record, tap Send to send it,
// Cancel or Esc lets it go. Where the words go is bound before the microphone
// prompt can suspend the page. While the microphone is readied only the button
// pressed shows it (a small turning mark; pressed again it lets go), so the
// bar never changes; recording, a timer and a level that moves, so a dead
// microphone shows before two minutes of talking.
const $ = id => document.getElementById(id);
export const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
let current = null, closing = Promise.resolve();

const show = state => {
  $('recorder').hidden = !state;
  $('recorder').dataset.state = state ?? '';
  $('rec-time').textContent = '0:00';
};

// The button pressed, while the microphone is readied.
const opening = (button, on) => { button?.classList.toggle('opening', on); button?.toggleAttribute('aria-busy', on); };

// deliver(file) is called with the recording when he sends it; button is the mic he pressed.
export async function startRecording(deliver, button) {
  if (current) return;
  const rec = current = { deliver, button, cancelled: false, levels: [], peak: 0, n: 0, retried: false };
  opening(button, true);
  // Create/unlock AudioContext synchronously inside the tap gesture so Android WebView never leaves it suspended after await.
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (AudioCtx) { try { rec.audio = new AudioCtx(); rec.audio.resume().catch(() => {}); } catch {} }
  await closing;
  if (rec.cancelled) { rec.audio?.close().catch(() => {}); return; }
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
    if (current === rec) { opening(button, false); current = null; }
    if (rec.cancelled) return;
    throw new Error(e?.name === 'NotAllowedError' ? 'The microphone is not allowed for this page.' : `No microphone: ${e.message}`);
  }
  if (rec.cancelled) { for (const t of stream.getTracks()) t.stop(); rec.audio?.close().catch(() => {}); return; }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(k => MediaRecorder.isTypeSupported?.(k));
  let chunks = [];
  const bindRecorder = s => {
    chunks = [];
    const mr = new MediaRecorder(s, type ? { mimeType: type } : undefined);
    mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
      if (rec.restarting) return;
      for (const t of s.getTracks()) t.stop();
      clearTimeout(rec.watchdog);
      closing = rec.audio?.close().catch(() => {}) ?? Promise.resolve();
      cancelAnimationFrame(rec.frame);
      clearInterval(rec.tick);
      current = null;
      show(null);
      if (rec.cancelled || !chunks.length) return;
      const kind = chunks[0].type || type || 'audio/webm', ext = kind.includes('ogg') ? 'ogg' : kind.includes('mp4') ? 'm4a' : 'webm';
      const at = new Date(), pad = n => String(n).padStart(2, '0');
      rec.deliver(new File(chunks, `recording-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.${ext}`, { type: kind }));
    };
    return mr;
  };
  try { rec.recorder = bindRecorder(stream); }
  catch (e) {
    for (const t of stream.getTracks()) t.stop();
    rec.audio?.close().catch(() => {});
    opening(button, false); current = null;
    throw new Error(`The microphone cannot be recorded here: ${e.message}`);
  }
  opening(button, false);
  rec.recorder.start(1000);
  rec.started = Date.now();
  show('recording');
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
      if (current !== rec || rec.cancelled) return;
      stream = await acquire();
      if (current !== rec || rec.cancelled) { for (const t of stream.getTracks()) t.stop(); return; }
      rec.restarting = false;
      rec.recorder = bindRecorder(stream);
      rec.recorder.start(1000);
      level(rec, stream);
    } catch { rec.restarting = false; }
  }, 1200);
  rec.tick = setInterval(() => {
    const s = Math.floor((Date.now() - rec.started) / 1000);
    $('rec-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
}

// Send (cancel false) or let it go (cancel true). False when nothing is recording.
export function stopRecording(cancel) {
  if (!current) return false;
  current.cancelled = cancel;
  if (current.recorder) current.recorder.stop();
  else { opening(current.button, false); current = null; }
  return true;
}
export const recording = () => Boolean(current);
// Pressed while the microphone is still being readied.
export const readying = () => Boolean(current && !current.recorder);

// The level: the loudness of the last moments as bars moving right to left.
function level(rec, stream) {
  try {
    rec.source?.disconnect();
    rec.audio ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    rec.audio.resume().catch(() => {});
    const analyser = rec.audio.createAnalyser();
    analyser.fftSize = 1024;
    rec.source = rec.audio.createMediaStreamSource(stream);
    rec.source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize), canvas = $('rec-level'), g = canvas.getContext('2d');
    const draw = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      const rms = Math.sqrt(sum / samples.length);
      rec.peak = Math.max(rec.peak, rms);
      const dpr = devicePixelRatio || 1, w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const bar = 3 * dpr, gap = 2 * dpr, n = Math.floor(w / (bar + gap));
      // About twenty bars a second: the loudest moment of each.
      const v = Math.min(1, rms * 6);
      if (rec.n++ % 3 === 0) rec.levels.push(v); else rec.levels[rec.levels.length - 1] = Math.max(rec.levels.at(-1), v);
      if (rec.levels.length > n) rec.levels.splice(0, rec.levels.length - n);
      g.clearRect(0, 0, w, h);
      g.fillStyle = getComputedStyle(canvas).color;
      rec.levels.forEach((v, i) => {
        const bh = Math.max(2 * dpr, v * h);
        g.fillRect(w - (rec.levels.length - i) * (bar + gap), (h - bh) / 2, bar, bh);
      });
      rec.frame = requestAnimationFrame(draw);
    };
    draw();
  } catch { /* no level, the recording still runs */ }
}
