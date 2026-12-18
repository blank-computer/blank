// Core real-time speech-to-speech front door ("Live") over WebRTC.
// Lives directly in the dashboard's open center stage: breathes as a calm audio-reactive orb,
// pulls thread artifacts, animations, questions, and browser views into the center space on demand,
// relays prompts to threads, and logs verbatim spoken turns into ~/.blank/record/.

const RTC_URL = 'https://api.openai.com/v1/realtime/calls';
const VOICES = ['marin', 'cedar', 'ash', 'ballad', 'coral', 'sage', 'verse'];

export function createLive({ headers, getStatus, onStatus, onOpenThread, onOpenBrowser, onAnswerQuestion, renderQuestionCard, flash }) {
  let pc = null, dc = null, micStream = null, audioEl = null, ac = null;
  let localAnalyser = null, remoteAnalyser = null, raf = 0;
  let active = false, connecting = false, muted = false, speaking = false;
  let transcriptOpen = false, setupOpen = false;
  let stageItem = null; // { kind: 'media'|'question', ... }
  let chips = []; // [{ label, threadId }]
  let words = []; // [{ role, text }]
  let pendingCallBuffers = new Map();
  let lastNotified = new Map();

  let stageHost = null, pill = null, canvas = null, statusEl = null, chipsEl = null, wordsEl = null, muteBtn = null, wordsBtn = null, cardSlot = null;
  let currentStatus = 'Listening';

  const auth = () => ({ ...headers(), 'content-type': 'application/json' });

  function syncButtons() {
    for (const id of ['home-live', 'live-btn']) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.toggle('live-on', active || connecting);
      el.setAttribute('aria-pressed', String(active || connecting));
      el.setAttribute('aria-label', active || connecting ? 'End Live voice' : 'Talk to Live');
    }
    const app = document.getElementById('app');
    const onHome = app?.classList.contains('home');
    if (pill) pill.hidden = !(active || connecting) || onHome;
  }

  function ensureChrome() {
    stageHost = document.getElementById('home-stage');
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'live-pill';
      pill.type = 'button';
      pill.hidden = true;
      pill.innerHTML = '<span class="live-dot"></span><strong>Live</strong><span class="live-pill-status">Listening</span>';
      pill.onclick = () => {
        document.getElementById('back')?.click();
        syncButtons();
      };
      document.body.append(pill);
    }
  }

  function setStatusText(text) {
    currentStatus = text;
    if (statusEl) statusEl.textContent = text;
    const ps = pill?.querySelector('.live-pill-status');
    if (ps) ps.textContent = text;
  }

  function addWord(role, text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    words.push({ role, text: clean });
    if (words.length > 60) words.shift();
    if (wordsEl) {
      const p = document.createElement('p');
      p.className = role === 'user' ? 'live-w mine' : 'live-w agent';
      p.textContent = clean;
      wordsEl.append(p);
      wordsEl.scrollTop = wordsEl.scrollHeight;
    }
    fetch('/live/log', { method: 'POST', headers: auth(), body: JSON.stringify({ role, text: clean }) }).catch(() => {});
  }

  function addChip(label, threadId) {
    chips.unshift({ label, threadId });
    if (chips.length > 4) chips.pop();
    renderChips();
  }

  function renderChips() {
    if (!chipsEl) return;
    chipsEl.replaceChildren(...chips.map(c => {
      const b = document.createElement(c.threadId ? 'button' : 'span');
      b.className = 'live-chip';
      if (c.threadId) {
        b.type = 'button';
        b.onclick = () => onOpenThread?.(c.threadId);
      }
      b.textContent = c.label;
      return b;
    }));
  }

  function renderStageCard() {
    if (!cardSlot) return;
    if (!stageItem) {
      cardSlot.hidden = true;
      cardSlot.replaceChildren();
      stageHost?.classList.remove('has-stage-card');
      return;
    }
    stageHost?.classList.add('has-stage-card');
    cardSlot.hidden = false;
    cardSlot.replaceChildren();

    const wrap = document.createElement('div');
    wrap.className = 'stage-card';

    const head = document.createElement('div');
    head.className = 'stage-card-head';
    const title = document.createElement('span');
    title.className = 'stage-card-title';
    title.textContent = stageItem.title || stageItem.threadTitle || 'In view';
    const acts = document.createElement('div');
    acts.className = 'stage-card-acts';
    if (stageItem.threadId) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button'; openBtn.className = 'ghost';
      openBtn.textContent = 'Open thread';
      openBtn.onclick = () => onOpenThread?.(stageItem.threadId);
      acts.append(openBtn);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.className = 'icon close';
    closeBtn.setAttribute('aria-label', 'Clear view');
    closeBtn.onclick = () => { stageItem = null; renderStageCard(); };
    acts.append(closeBtn);
    head.append(title, acts);
    wrap.append(head);

    const body = document.createElement('div');
    body.className = 'stage-card-body';

    if (stageItem.kind === 'media') {
      const mime = String(stageItem.mime || '').toLowerCase();
      if (mime.startsWith('image/')) {
        const img = document.createElement('img');
        img.src = stageItem.src; img.alt = stageItem.title || '';
        body.append(img);
      } else if (mime.startsWith('video/')) {
        const v = document.createElement('video');
        v.src = stageItem.src; v.controls = true; v.autoplay = true; v.playsInline = true;
        body.append(v);
      } else if (mime.startsWith('audio/')) {
        const a = document.createElement('audio');
        a.src = stageItem.src; a.controls = true; a.autoplay = true;
        body.append(a);
      } else {
        const f = document.createElement('iframe');
        f.src = stageItem.src;
        f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
        body.append(f);
      }
    } else if (stageItem.kind === 'question' && renderQuestionCard) {
      const qCard = renderQuestionCard(stageItem, (tid, qid, ans) => {
        onAnswerQuestion?.(tid, qid, ans);
        stageItem = null;
        renderStageCard();
      });
      if (qCard) body.append(qCard);
    }

    wrap.append(body);
    cardSlot.append(wrap);
  }

  function renderSetup(errText = '') {
    ensureChrome();
    if (!stageHost) return;
    setupOpen = true;
    stageHost.classList.add('live-mode');
    stageHost.innerHTML = `
      <div class="live-setup-card">
        <div class="live-head">
          <span class="live-badge"><span class="live-dot idle"></span>Live voice</span>
          <button type="button" class="icon close" id="live-setup-close" aria-label="Close"></button>
        </div>
        <p class="live-lead">Talk directly to blank in real time. Live answers out loud, relays work into threads, and pulls visuals right here into view.</p>
        <form id="live-setup-form" class="live-setup">
          <label class="live-label" for="live-key-in">OpenAI API key</label>
          <input id="live-key-in" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…">
          <label class="live-label" for="live-voice-in">Voice</label>
          <select id="live-voice-in">${VOICES.map(v => `<option value="${v}"${v === (getStatus?.()?.voice || 'marin') ? ' selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select>
          <p class="live-err" id="live-setup-err"${errText ? '' : ' hidden'}>${errText}</p>
          <div class="live-controls">
            <button type="submit" class="fill" id="live-save-btn">Connect & talk</button>
          </div>
        </form>
        <p class="live-note">Stored locally in ~/.blank/live.json (0600). Only short-lived tokens reach the browser.</p>
      </div>`;
    stageHost.querySelector('#live-setup-close').onclick = () => {
      setupOpen = false;
      renderIdle();
    };
    stageHost.querySelector('#live-setup-form').onsubmit = async e => {
      e.preventDefault();
      const key = stageHost.querySelector('#live-key-in').value.trim();
      const voice = stageHost.querySelector('#live-voice-in').value;
      const btn = stageHost.querySelector('#live-save-btn');
      const err = stageHost.querySelector('#live-setup-err');
      btn.disabled = true; btn.textContent = 'Checking…'; err.hidden = true;
      const r = await fetch('/live/config', { method: 'POST', headers: auth(), body: JSON.stringify({ apiKey: key, voice }) }).then(x => x.json()).catch(() => ({ ok: false, error: 'Could not reach blank.' }));
      if (!r?.ok) {
        btn.disabled = false; btn.textContent = 'Connect & talk';
        err.textContent = r?.error || 'Could not save key.'; err.hidden = false;
        return;
      }
      setupOpen = false;
      onStatus?.(r);
      start();
    };
  }

  function renderIdle() {
    ensureChrome();
    if (!stageHost) return;
    stageHost.classList.remove('live-mode', 'has-stage-card');
    if (stageItem) {
      stageHost.innerHTML = '<div id="live-card-slot"></div>';
      cardSlot = stageHost.querySelector('#live-card-slot');
      renderStageCard();
    } else {
      stageHost.replaceChildren();
      cardSlot = null;
    }
    canvas = statusEl = chipsEl = wordsEl = muteBtn = wordsBtn = null;
  }

  function renderSession() {
    ensureChrome();
    if (!stageHost) return;
    setupOpen = false;
    stageHost.classList.add('live-mode');
    stageHost.innerHTML = `
      <div class="live-surface">
        <div class="live-orb-wrap">
          <canvas id="live-orb" width="220" height="220"></canvas>
          <p class="live-status" id="live-status">${currentStatus}</p>
          <div class="live-controls">
            <button type="button" class="ghost${muted ? ' active' : ''}" id="live-mute">${muted ? 'Unmute' : 'Mute'}</button>
            <button type="button" class="ghost${transcriptOpen ? ' active' : ''}" id="live-words-btn">${transcriptOpen ? 'Hide words' : 'Words'}</button>
            <button type="button" class="ghost danger" id="live-end">End</button>
          </div>
        </div>
        <div id="live-card-slot" hidden></div>
        <div class="live-chips" id="live-chips"></div>
        <div class="live-words" id="live-words"${transcriptOpen ? '' : ' hidden'}></div>
      </div>`;
    canvas = stageHost.querySelector('#live-orb');
    statusEl = stageHost.querySelector('#live-status');
    cardSlot = stageHost.querySelector('#live-card-slot');
    chipsEl = stageHost.querySelector('#live-chips');
    wordsEl = stageHost.querySelector('#live-words');
    muteBtn = stageHost.querySelector('#live-mute');
    wordsBtn = stageHost.querySelector('#live-words-btn');

    for (const w of words) {
      const p = document.createElement('p');
      p.className = w.role === 'user' ? 'live-w mine' : 'live-w agent';
      p.textContent = w.text;
      wordsEl.append(p);
    }
    renderChips();
    renderStageCard();

    stageHost.querySelector('#live-end').onclick = () => stop();
    muteBtn.onclick = () => {
      muted = !muted;
      micStream?.getAudioTracks().forEach(t => { t.enabled = !muted; });
      muteBtn.textContent = muted ? 'Unmute' : 'Mute';
      muteBtn.classList.toggle('active', muted);
      if (active) setStatusText(muted ? 'Muted' : speaking ? 'Speaking' : 'Listening');
    };
    wordsBtn.onclick = () => {
      transcriptOpen = !transcriptOpen;
      wordsEl.hidden = !transcriptOpen;
      wordsBtn.textContent = transcriptOpen ? 'Hide words' : 'Words';
      wordsBtn.classList.toggle('active', transcriptOpen);
    };
    startVisualizer();
  }

  function levelOf(analyser) {
    if (!analyser) return 0;
    const arr = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(arr);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) { const v = (arr[i] - 128) / 128; sum += v * v; }
    return Math.min(1, Math.sqrt(sum / arr.length) * 4.2);
  }

  function startVisualizer() {
    cancelAnimationFrame(raf);
    let smooth = 0;
    const draw = now => {
      if (!canvas || (!active && !connecting)) return;
      const ctx = canvas.getContext('2d');
      const dpr = Math.min(2, devicePixelRatio || 1);
      const compact = Boolean(stageItem);
      const size = compact ? 92 : 172;
      if (canvas.width !== size * dpr) { canvas.width = size * dpr; canvas.height = size * dpr; canvas.style.width = `${size}px`; canvas.style.height = `${size}px`; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      const t = now / 1000;
      const inLvl = muted ? 0 : levelOf(localAnalyser);
      const outLvl = levelOf(remoteAnalyser);
      const energy = Math.max(inLvl, outLvl * 1.15);
      smooth += (energy - smooth) * 0.18;
      const cx = size / 2, cy = size / 2;
      const baseR = (compact ? 24 : 44) + Math.sin(t * 2.1) * (compact ? 1.5 : 2.5) + smooth * (compact ? 9 : 18);
      const isSquare = document.documentElement.dataset.corners === 'square';
      const drawShape = (r, rad) => {
        ctx.beginPath();
        if (isSquare) ctx.rect(cx - r, cy - r, r * 2, r * 2);
        else ctx.roundRect(cx - r, cy - r, r * 2, r * 2, rad ?? r);
      };
      for (let i = 2; i >= 1; i--) {
        const rr = baseR + i * ((compact ? 6 : 11) + smooth * (compact ? 7 : 13));
        drawShape(rr, rr);
        ctx.strokeStyle = `rgba(100, 128, 250, ${(0.26 / i) + smooth * 0.24})`;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
      const grad = ctx.createRadialGradient(cx - baseR * 0.3, cy - baseR * 0.35, 4, cx, cy, baseR * 1.15);
      if (outLvl > inLvl + 0.03 || speaking) {
        grad.addColorStop(0, 'rgba(138, 160, 255, 0.96)');
        grad.addColorStop(1, 'rgba(74, 102, 236, 0.9)');
      } else {
        grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
        grad.addColorStop(1, 'rgba(100, 128, 250, 0.72)');
      }
      drawShape(baseR, baseR);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
  }

  async function runTool(callId, name, rawArgs) {
    let args = {};
    try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch {}
    const labelMap = {
      list_threads: 'Checking threads…',
      read_thread: 'Reading thread…',
      start_thread: 'Starting thread…',
      send_to_thread: 'Relaying to thread…',
      answer_question: 'Sending answer…',
      stop_thread: 'Stopping thread…',
      close_thread: 'Closing thread…',
      search_memory: 'Searching memory…',
      show_in_view: 'Pulling into view…',
      show_question: 'Pulling question into view…',
      open_browser: 'Opening browser…',
      clear_view: 'Clearing view…',
    };
    setStatusText(labelMap[name] || 'Working…');
    const res = await fetch('/live/tool', {
      method: 'POST', headers: auth(), body: JSON.stringify({ name, args }),
    }).then(r => r.json()).catch(e => ({ ok: false, error: String(e) }));

    if (res?.ok) {
      if (name === 'start_thread') addChip(`Started "${res.title}" · ${res.harness}`, res.id);
      else if (name === 'send_to_thread') addChip(`Relayed to "${res.title}"`, res.id);
      else if (name === 'close_thread') addChip(`Closed "${res.title}"`, null);
      else if (name === 'stop_thread') addChip('Stopped thread', res.id);
      else if (name === 'answer_question') {
        addChip('Answered question', res.id);
        if (stageItem?.kind === 'question' && stageItem.question?.id === args.question_id) {
          stageItem = null; renderStageCard();
        }
      } else if (res.stage) {
        if (res.stage.kind === 'clear') {
          stageItem = null; renderStageCard();
        } else if (res.stage.kind === 'browser') {
          onOpenBrowser?.(res.stage.url);
        } else if (res.stage.kind === 'media' || res.stage.kind === 'question') {
          stageItem = res.stage;
          renderStageCard();
        }
      }
    }

    if (dc?.readyState === 'open') {
      dc.send(JSON.stringify({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(res) },
      }));
      dc.send(JSON.stringify({ type: 'response.create' }));
    }
    setStatusText(muted ? 'Muted' : 'Listening');
  }

  function handleEvent(ev) {
    if (!ev?.type) return;
    if (ev.type === 'session.created' || ev.type === 'session.updated') {
      setStatusText(muted ? 'Muted' : 'Listening');
      return;
    }
    if (ev.type === 'input_audio_buffer.speech_started') {
      speaking = false;
      setStatusText('Hearing you…');
      return;
    }
    if (ev.type === 'conversation.item.input_audio_transcription.completed' && ev.transcript) {
      addWord('user', ev.transcript);
      return;
    }
    if (ev.type === 'output_audio_buffer.started' || ev.type === 'response.audio.delta' || ev.type === 'response.output_audio.delta') {
      speaking = true;
      setStatusText('Speaking');
      return;
    }
    if (ev.type === 'output_audio_buffer.stopped' || ev.type === 'response.done') {
      speaking = false;
      setStatusText(muted ? 'Muted' : 'Listening');
      return;
    }
    if ((ev.type === 'response.audio_transcript.done' || ev.type === 'response.output_audio_transcript.done') && ev.transcript) {
      addWord('assistant', ev.transcript);
      return;
    }
    if (ev.type === 'response.function_call_arguments.delta' && ev.call_id) {
      pendingCallBuffers.set(ev.call_id, (pendingCallBuffers.get(ev.call_id) || '') + (ev.delta || ''));
      return;
    }
    if (ev.type === 'response.function_call_arguments.done' && ev.call_id && ev.name) {
      const args = ev.arguments ?? pendingCallBuffers.get(ev.call_id) ?? '{}';
      pendingCallBuffers.delete(ev.call_id);
      runTool(ev.call_id, ev.name, args);
      return;
    }
    if (ev.type === 'error') {
      const msg = ev.error?.message || 'Live voice hit an error.';
      setStatusText(msg);
      flash?.(msg);
    }
  }

  async function start() {
    if (active || connecting) return;
    const st = getStatus?.();
    if (!st?.configured) return renderSetup();
    connecting = true;
    muted = false;
    currentStatus = 'Connecting…';
    pendingCallBuffers.clear();
    renderSession();
    syncButtons();

    try {
      const sess = await fetch('/live/session', { method: 'POST', headers: auth() }).then(async r => ({ ok: r.ok, status: r.status, ...(await r.json().catch(() => ({}))) }));
      if (!sess.ok || !sess.token) {
        stop();
        return renderSetup(sess.error || 'Could not start Live session.');
      }

      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      pc = new RTCPeerConnection();
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.playsInline = true;

      ac = new (window.AudioContext || window.webkitAudioContext)();
      const localSrc = ac.createMediaStreamSource(micStream);
      localAnalyser = ac.createAnalyser();
      localAnalyser.fftSize = 256;
      localSrc.connect(localAnalyser);

      pc.ontrack = e => {
        const stream = e.streams[0];
        audioEl.srcObject = stream;
        try {
          const remoteSrc = ac.createMediaStreamSource(stream);
          remoteAnalyser = ac.createAnalyser();
          remoteAnalyser.fftSize = 256;
          remoteSrc.connect(remoteAnalyser);
        } catch {}
      };
      micStream.getTracks().forEach(t => pc.addTrack(t, micStream));

      dc = pc.createDataChannel('oai-events');
      dc.onopen = () => {
        connecting = false; active = true;
        setStatusText('Listening');
        syncButtons();
      };
      dc.onmessage = e => { try { handleEvent(JSON.parse(e.data)); } catch {} };
      dc.onclose = () => { if (active) stop(); };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sdpRes = await fetch(`${RTC_URL}?model=${encodeURIComponent(sess.model || 'gpt-realtime')}`, {
        method: 'POST',
        body: offer.sdp,
        headers: { Authorization: `Bearer ${sess.token}`, 'Content-Type': 'application/sdp' },
      });
      if (!sdpRes.ok) {
        const errTxt = await sdpRes.text().catch(() => '');
        throw new Error(errTxt.slice(0, 180) || `WebRTC failed (${sdpRes.status})`);
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: await sdpRes.text() });
      connecting = false; active = true;
      setStatusText('Listening');
      syncButtons();
    } catch (e) {
      const msg = e?.name === 'NotAllowedError' ? 'Microphone access was blocked.' : (e?.message || 'Could not connect Live.');
      flash?.(msg);
      stop();
    }
  }

  function stop() {
    connecting = false; active = false; speaking = false;
    cancelAnimationFrame(raf);
    try { dc?.close(); } catch {}
    try { pc?.close(); } catch {}
    try { micStream?.getTracks().forEach(t => t.stop()); } catch {}
    try { if (audioEl) { audioEl.srcObject = null; audioEl.remove(); } } catch {}
    try { ac?.close(); } catch {}
    dc = pc = micStream = audioEl = ac = localAnalyser = remoteAnalyser = null;
    renderIdle();
    syncButtons();
  }

  function notifyThreadEvent(summary) {
    if (!active || dc?.readyState !== 'open' || !summary) return;
    const key = `${summary.id}:${summary.kind}:${summary.text || ''}`;
    if (lastNotified.get(summary.id) === key) return;
    lastNotified.set(summary.id, key);
    const note = summary.kind === 'asked'
      ? `[Thread update] Thread "${summary.title}" (${summary.id}) is waiting on the person with a question: ${summary.text}`
      : `[Thread update] Thread "${summary.title}" (${summary.id}) just finished: ${summary.text}`;
    dc.send(JSON.stringify({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: note }] },
    }));
    if (!speaking) dc.send(JSON.stringify({ type: 'response.create' }));
  }

  return {
    toggle: () => (active || connecting ? stop() : setupOpen ? (setupOpen = false, renderIdle()) : start()),
    start,
    openSetup: () => renderSetup(),
    stop,
    syncView: () => syncButtons(),
    isActive: () => active || connecting,
    notifyThreadEvent,
  };
}
