// Core real-time speech-to-speech front door ("Live") over WebRTC.
// Its orb is the dashboard dock's centre (orb.js, Kinso's molten orb in the cobalt): it breathes there at rest and
// moves with the voices while Live is on, a slim bar of controls floating just over the dock. There is no second orb:
// the dashboard's open centre stays calm and empty unless Live pulls thread artifacts, animations, questions, the
// browser or its words into view. It relays prompts to threads, and logs verbatim spoken turns into ~/.blank/record/.
import { createOrb } from './orb.js';

const RTC_URL = 'https://api.openai.com/v1/realtime/calls';
const VOICES = ['marin', 'cedar', 'ash', 'ballad', 'coral', 'sage', 'verse'];

export function createLive({ headers, getStatus, onStatus, onOpenThread, onOpenBrowser, onAnswerQuestion, renderQuestionCard, onStage, flash }) {
  let pc = null, dc = null, micStream = null, audioEl = null, ac = null;
  let localAnalyser = null, remoteAnalyser = null;
  let active = false, connecting = false, muted = false, speaking = false;
  let responseInFlight = false, pendingTools = 0, needResponse = false;
  let transcriptOpen = false, setupOpen = false;
  let stageItem = null; // { kind: 'media'|'question', ... }
  let chips = []; // [{ label, threadId }]
  let words = []; // [{ role, text }]
  let pendingCallBuffers = new Map();
  let lastNotified = new Map();

  let stageHost = null, pill = null, dock = null, orb = null, statusEl = null, chipsEl = null, wordsEl = null, muteBtn = null, wordsBtn = null, endBtn = null, stateEl = null, cardSlot = null;
  let currentStatus = 'Listening', liveMorph = null, wasDockLive = false;

  const auth = () => ({ ...headers(), 'content-type': 'application/json' });

  function morphDockWidth(on) {
    if (!dock || wasDockLive === on) return;
    wasDockLive = on;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const before = dock.getBoundingClientRect();
    const toggle = () => {
      dock.classList.toggle('dock-live', on);
      for (const el of [muteBtn, wordsBtn, stateEl, endBtn]) if (el) el.hidden = !on;
    };
    if (reduced || !before.width || dock.classList.contains('dock-card') || dock.classList.contains('dock-apps')) {
      toggle();
      return;
    }
    clearTimeout(liveMorph);
    dock.classList.add('measuring');
    dock.style.width = '';
    toggle();
    const after = dock.getBoundingClientRect();
    dock.style.width = `${Math.ceil(before.width)}px`;
    void dock.offsetHeight;
    dock.classList.remove('measuring');
    dock.style.width = `${Math.ceil(after.width)}px`;
    liveMorph = setTimeout(() => { liveMorph = null; dock.style.width = ''; }, 480);
  }

  function syncButtons() {
    ensureChrome();
    const on = active || connecting;
    for (const id of ['home-live', 'live-btn']) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.toggle('live-on', on);
      el.setAttribute('aria-pressed', String(on));
      el.setAttribute('aria-label', on ? 'End Live voice' : 'Talk to Live');
    }
    const onHome = document.getElementById('app')?.classList.contains('home');
    const dash = document.getElementById('dash');
    dash?.classList.toggle('live-on', on);
    dash?.classList.toggle('live-active', on || setupOpen);
    document.getElementById('app')?.classList.toggle('live-on', on);
    morphDockWidth(on);
    if (pill) pill.hidden = !on || onHome;
    orb?.mode(active ? 'live' : connecting ? 'connecting' : 'idle');
  }

  function ensureChrome() {
    stageHost ||= document.getElementById('home-stage');
    dock ||= document.getElementById('dash-bar');
    const hero = document.getElementById('home-live');
    if (!orb && hero) orb = createOrb(hero);
    if (!muteBtn) {
      muteBtn = document.getElementById('live-mute');
      wordsBtn = document.getElementById('live-words-btn');
      endBtn = document.getElementById('live-end');
      stateEl = document.getElementById('live-state');
      statusEl = stateEl?.querySelector('.live-status') ?? null;
      if (statusEl) statusEl.textContent = currentStatus;
      if (muteBtn) muteBtn.onclick = () => setMuted(!muted);
      if (wordsBtn) wordsBtn.onclick = () => showWords(!transcriptOpen);
      if (endBtn) endBtn.onclick = () => stop();
    }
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

  function setMuted(next) {
    muted = Boolean(next);
    micStream?.getAudioTracks().forEach(t => { t.enabled = !muted; });
    orb?.mute(muted);
    if (muteBtn) {
      muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
      muteBtn.setAttribute('aria-pressed', String(muted));
    }
    if (active) setStatusText(muted ? 'Muted' : speaking ? 'Speaking' : 'Listening');
  }

  function showWords(open) {
    transcriptOpen = Boolean(open);
    wordsBtn?.setAttribute('aria-pressed', String(transcriptOpen));
    if (wordsEl) {
      wordsEl.hidden = !transcriptOpen;
      wordsEl.scrollTop = wordsEl.scrollHeight;
    }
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
      const mk = stageItem.mediaKind || '';
      if (mk === 'image' || mime.startsWith('image/')) {
        const img = document.createElement('img');
        img.src = stageItem.src; img.alt = stageItem.title || '';
        body.append(img);
      } else if (mk === 'video' || mime.startsWith('video/')) {
        const v = document.createElement('video');
        v.src = stageItem.src; v.controls = true; v.autoplay = true; v.playsInline = true;
        body.append(v);
      } else if (mk === 'audio' || mime.startsWith('audio/')) {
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
    syncButtons();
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
    stageHost.querySelector('#live-setup-close').onclick = closeSetup;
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

  function closeSetup() {
    setupOpen = false;
    renderIdle();
    syncButtons();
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
    chipsEl = wordsEl = null;
  }

  // The centre while Live is on: whatever it pulls into view, its words if asked for, and what it has just done; no orb
  // (the dock's is Live) and no controls (they are in the bar over the dock).
  function renderSession() {
    ensureChrome();
    if (!stageHost) return;
    setupOpen = false;
    stageHost.classList.add('live-mode');
    stageHost.innerHTML = `
      <div class="live-surface">
        <div id="live-card-slot" hidden></div>
        <div class="live-words" id="live-words"${transcriptOpen ? '' : ' hidden'}></div>
        <div class="live-chips" id="live-chips"></div>
      </div>`;
    cardSlot = stageHost.querySelector('#live-card-slot');
    chipsEl = stageHost.querySelector('#live-chips');
    wordsEl = stageHost.querySelector('#live-words');
    for (const w of words) {
      const p = document.createElement('p');
      p.className = w.role === 'user' ? 'live-w mine' : 'live-w agent';
      p.textContent = w.text;
      wordsEl.append(p);
    }
    showWords(transcriptOpen);
    renderChips();
    renderStageCard();
  }

  function requestResponse() {
    if (dc?.readyState !== 'open') return;
    if (responseInFlight || pendingTools > 0) {
      needResponse = true;
      return;
    }
    needResponse = false;
    responseInFlight = true;
    dc.send(JSON.stringify({ type: 'response.create' }));
  }

  async function runTool(callId, name, rawArgs) {
    let args = {};
    try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch {}
    pendingTools++;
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
    try {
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
            onStage?.();
            renderStageCard();
          }
        }
      }

      if (dc?.readyState === 'open') {
        dc.send(JSON.stringify({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(res) },
        }));
      }
    } finally {
      pendingTools = Math.max(0, pendingTools - 1);
      requestResponse();
      setStatusText(muted ? 'Muted' : 'Listening');
    }
  }

  function handleEvent(ev) {
    if (!ev?.type) return;
    if (ev.type === 'session.created' || ev.type === 'session.updated') {
      setStatusText(muted ? 'Muted' : 'Listening');
      return;
    }
    if (ev.type === 'response.created') {
      responseInFlight = true;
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
      if (ev.type === 'response.done') responseInFlight = false;
      setStatusText(muted ? 'Muted' : 'Listening');
      if (ev.type === 'response.done' && needResponse && pendingTools === 0) requestResponse();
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
      const code = ev.error?.code || '';
      const msg = ev.error?.message || 'Live voice hit an error.';
      if (code === 'conversation_already_has_active_response' || /already has an active response/i.test(msg)) {
        responseInFlight = true;
        needResponse = true;
        return;
      }
      setStatusText(msg);
      flash?.(msg);
    }
  }

  // What the orb hears through (it sets the analyser as it reads it).
  function analyser(source) {
    const a = ac.createAnalyser();
    source.connect(a);
    return a;
  }

  async function start() {
    if (active || connecting) return;
    const st = getStatus?.();
    if (!st?.configured) return renderSetup();
    connecting = true;
    setMuted(false);
    setStatusText('Connecting…');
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
      ac.resume?.().catch(() => {});
      localAnalyser = analyser(ac.createMediaStreamSource(micStream));
      orb?.listen({ mic: localAnalyser, voice: null, muted });

      pc.ontrack = e => {
        const stream = e.streams[0];
        audioEl.srcObject = stream;
        try {
          remoteAnalyser = analyser(ac.createMediaStreamSource(stream));
          orb?.listen({ mic: localAnalyser, voice: remoteAnalyser, muted });
        } catch {}
      };
      micStream.getTracks().forEach(t => pc.addTrack(t, micStream));

      dc = pc.createDataChannel('oai-events');
      dc.onopen = () => {
        connecting = false; active = true;
        setStatusText(muted ? 'Muted' : speaking ? 'Speaking' : 'Listening');
        syncButtons();
      };
      dc.onmessage = e => { try { handleEvent(JSON.parse(e.data)); } catch {} };
      dc.onclose = () => { if (active) stop(); };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sdpRes = await fetch(`${RTC_URL}?model=${encodeURIComponent(sess.model || 'gpt-realtime-2.1')}`, {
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
      setStatusText(muted ? 'Muted' : speaking ? 'Speaking' : 'Listening');
      syncButtons();
    } catch (e) {
      const msg = e?.name === 'NotAllowedError' ? 'Microphone access was blocked.' : (e?.message || 'Could not connect Live.');
      flash?.(msg);
      stop();
    }
  }

  function stop() {
    connecting = false; active = false; speaking = false;
    responseInFlight = false; pendingTools = 0; needResponse = false;
    try { dc?.close(); } catch {}
    try { pc?.close(); } catch {}
    try { micStream?.getTracks().forEach(t => t.stop()); } catch {}
    try { if (audioEl) { audioEl.srcObject = null; audioEl.remove(); } } catch {}
    try { ac?.close(); } catch {}
    dc = pc = micStream = audioEl = ac = localAnalyser = remoteAnalyser = null;
    orb?.listen(null);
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
    if (!speaking) requestResponse();
  }

  // The orb comes in with the dashboard, breathing, before Live is ever started.
  syncButtons();

  return {
    toggle: () => (active || connecting ? stop() : setupOpen ? closeSetup() : start()),
    start,
    openSetup: () => renderSetup(),
    stop,
    syncView: () => syncButtons(),
    isActive: () => active || connecting,
    notifyThreadEvent,
    orb: () => orb?.state() ?? null,
  };
}
