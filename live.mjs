// Core real-time speech-to-speech front door ("Live").
// Uses short-lived ephemeral WebRTC tokens so the user's API key never leaves this computer,
// executes thread orchestration tools locally via server.mjs, and appends verbatim transcripts
// to $BLANK_HOME/record/live-YYYY-MM-DD/log.jsonl so every spoken decision joins ground truth.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mask } from './mask.mjs';

export const LIVE_VOICES = ['marin', 'cedar', 'ash', 'ballad', 'coral', 'sage', 'verse'];
export const LIVE_MODELS = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini', 'gpt-realtime-2', 'gpt-realtime'];
export const DEFAULT_LIVE_MODEL = 'gpt-realtime-2.1';
export const DEFAULT_LIVE_VOICE = 'marin';

export const LIVE_TOOLS = [
  {
    type: 'function',
    name: 'list_threads',
    description: 'List active threads in blank with their id, title, harness, busy/waiting/idle state, open questions, and latest reply snippet.',
    parameters: {
      type: 'object',
      properties: {
        include_archived: { type: 'boolean', description: 'Include closed/archived threads too (default false).' },
      },
    },
  },
  {
    type: 'function',
    name: 'read_thread',
    description: 'Read the most recent messages and open questions of a specific thread.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id from list_threads.' },
        turns: { type: 'number', description: 'How many recent visible events to return (default 10, max 30).' },
      },
      required: ['thread_id'],
    },
  },
  {
    type: 'function',
    name: 'start_thread',
    description: 'Start a new agent thread and send it a prompt right away. Returns immediately while the agent runs in the background.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Clear, complete instruction for the agent.' },
        harness: { type: 'string', description: 'Optional harness id to use (e.g. claude, codex, antigravity, pi, or a custom ACP harness); omit to use the default installed harness.' },
        title: { type: 'string', description: 'Short 3-6 word thread title.' },
        cwd: { type: 'string', description: 'Optional working directory path; defaults to the home folder.' },
      },
      required: ['prompt'],
    },
  },
  {
    type: 'function',
    name: 'send_to_thread',
    description: 'Relay a follow-up prompt into an existing thread. Returns immediately while the agent works.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id to message.' },
        prompt: { type: 'string', description: 'The prompt to send into that thread.' },
      },
      required: ['thread_id', 'prompt'],
    },
  },
  {
    type: 'function',
    name: 'answer_question',
    description: 'Answer an open question or permission prompt waiting on the person in a thread.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id.' },
        question_id: { type: 'string', description: 'The open question id from list_threads or read_thread.' },
        answer: { type: 'string', description: 'The person\'s answer.' },
      },
      required: ['thread_id', 'question_id', 'answer'],
    },
  },
  {
    type: 'function',
    name: 'stop_thread',
    description: 'Interrupt/stop a thread that is currently running.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id to stop.' },
      },
      required: ['thread_id'],
    },
  },
  {
    type: 'function',
    name: 'close_thread',
    description: 'Close (archive) a finished or unneeded thread so it leaves the active dashboard. Reversible anytime.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id to close/archive.' },
      },
      required: ['thread_id'],
    },
  },
  {
    type: 'function',
    name: 'search_memory',
    description: 'Search the person\'s verbatim ground-truth memory across all past threads and live sessions.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords to search for.' },
        since: { type: 'string', description: 'Optional time window like 24h, 7d, or YYYY-MM-DD.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'show_in_view',
    description: 'Pull a shown artifact (image, video, HTML page, animation, or URL) from a thread or a URL directly into the center stage on the dashboard so the person can see it while talking.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'Thread id to pull a shown item from (uses its newest shown item unless index is given).' },
        index: { type: 'number', description: 'Optional 0-based index into the thread\'s shown list (0 = newest).' },
        url: { type: 'string', description: 'Optional web URL or local path to show directly in view.' },
        title: { type: 'string', description: 'Short caption/title for the item in view.' },
      },
    },
  },
  {
    type: 'function',
    name: 'show_question',
    description: 'Pull a waiting question from a thread right into the center stage on the dashboard so the person can see the choices and tap or speak their answer.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'Thread id holding the waiting question.' },
        question_id: { type: 'string', description: 'Optional specific question id; defaults to the thread\'s first open question.' },
      },
      required: ['thread_id'],
    },
  },
  {
    type: 'function',
    name: 'open_thread',
    description: 'Open a thread directly on the person\'s screen so they can view its full conversation and replies while Live keeps running.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id to open on screen.' },
      },
      required: ['thread_id'],
    },
  },
  {
    type: 'function',
    name: 'open_browser',
    description: 'Bring the shared browser panel into view (optionally navigating to a URL).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Optional URL to open in the browser.' },
      },
    },
  },
  {
    type: 'function',
    name: 'clear_view',
    description: 'Clear whatever is currently displayed in the center stage back to calm empty space.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function',
    name: 'switch_harness',
    description: 'Switch an existing thread to a different harness (for example when one hits a usage limit or you want a different model) while preserving its conversation history, and optionally send a follow-up prompt right away.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: { type: 'string', description: 'The thread id to switch.' },
        harness: { type: 'string', description: 'Target harness id (e.g. claude, codex, antigravity, pi).' },
        prompt: { type: 'string', description: 'Optional prompt to send immediately after switching (e.g. "continue").' },
      },
      required: ['thread_id', 'harness'],
    },
  },
  {
    type: 'function',
    name: 'call_mcp',
    description: 'List or call external MCP tools configured in ~/.blank/mcp.json through blank\'s shared MCP hub. Omit server/tool to see available servers and tools.',
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server name from ~/.blank/mcp.json (omit to list configured servers).' },
        tool: { type: 'string', description: 'Tool name on that server (omit to list that server\'s tools).' },
        arguments: { type: 'object', description: 'Tool arguments object.' },
      },
    },
  },
];

const configPath = root => join(root, 'live.json');

function keyHint(key) {
  const s = String(key || '').trim();
  if (s.length < 10) return s ? '••••' : '';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

export function readLiveConfig(root) {
  let saved = null;
  try { saved = JSON.parse(readFileSync(configPath(root), 'utf8')); } catch {}
  const envKey = String(process.env.OPENAI_API_KEY || '').trim();
  const apiKey = String(saved?.apiKey || '').trim() || envKey;
  const source = saved?.apiKey ? 'file' : envKey ? 'env' : null;
  const model = String(saved?.model || DEFAULT_LIVE_MODEL).trim() || DEFAULT_LIVE_MODEL;
  const voice = LIVE_VOICES.includes(saved?.voice) ? saved.voice : DEFAULT_LIVE_VOICE;
  return { provider: 'openai', apiKey, source, model, voice };
}

export function liveStatus(root) {
  const cfg = readLiveConfig(root);
  return {
    configured: Boolean(cfg.apiKey),
    provider: cfg.provider,
    model: cfg.model,
    voice: cfg.voice,
    source: cfg.source,
    keyHint: keyHint(cfg.apiKey),
    voices: LIVE_VOICES,
    models: LIVE_MODELS,
  };
}

export async function validateOpenAIKey(apiKey, { fetchImpl = fetch } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, error: 'Enter an OpenAI API key.' };
  try {
    const r = await fetchImpl('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 60 },
        session: { type: 'realtime', model: DEFAULT_LIVE_MODEL },
      }),
    });
    if (r.ok) return { ok: true };
    const raw = await r.text().catch(() => '');
    let msg = `OpenAI rejected the key (${r.status}).`;
    try { msg = JSON.parse(raw)?.error?.message || msg; } catch {}
    return { ok: false, error: msg };
  } catch (e) {
    return { ok: false, error: `Could not reach OpenAI: ${e?.message || e}` };
  }
}

export async function saveLiveConfig(root, opts = {}, { fetchImpl = fetch } = {}) {
  const file = configPath(root);
  if (opts.remove) {
    try { unlinkSync(file); } catch {}
    return { ok: true, ...liveStatus(root) };
  }
  const cur = readLiveConfig(root);
  const nextKey = typeof opts.apiKey === 'string' && opts.apiKey.trim() ? opts.apiKey.trim() : cur.apiKey;
  if (!nextKey) return { ok: false, error: 'An OpenAI API key is required.' };
  if (typeof opts.apiKey === 'string' && opts.apiKey.trim() && opts.validate !== false) {
    const check = await validateOpenAIKey(nextKey, { fetchImpl });
    if (!check.ok) return check;
  }
  const next = {
    provider: 'openai',
    apiKey: nextKey,
    model: typeof opts.model === 'string' && opts.model.trim() ? opts.model.trim() : cur.model,
    voice: LIVE_VOICES.includes(opts.voice) ? opts.voice : cur.voice,
    updatedAt: Date.now(),
  };
  mkdirSync(root, { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, file);
  return { ok: true, ...liveStatus(root) };
}

// Pull recent spoken turns from today's (and if early morning, yesterday's) Live log so
// hanging up and tapping Live again feels like one continuous conversation.
export function recentLiveTurns(root, limit = 12) {
  if (!root) return [];
  const days = [0, 1].map(offset => new Date(Date.now() - offset * 864e5).toLocaleDateString('sv'));
  const turns = [];
  for (const day of days.reverse()) {
    const file = join(root, 'record', `live-${day}`, 'log.jsonl');
    if (!existsSync(file)) continue;
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'prompt') {
        const text = (e.blocks ?? []).map(b => b.text).filter(Boolean).join(' ').trim();
        if (text) turns.push({ role: 'person', text: mask(text).slice(0, 260) });
      } else if (e.type === 'message' && e.role === 'assistant' && e.text?.trim()) {
        turns.push({ role: 'live', text: mask(e.text.trim()).slice(0, 260) });
      }
    }
  }
  return turns.slice(-limit);
}

export function liveInstructions({ appName = 'blank', model = DEFAULT_LIVE_MODEL, harnesses = [], threads = [], root = null, mcps = [] } = {}) {
  const name = appName && appName.toLowerCase() !== 'blank' ? `${appName} (built on blank)` : 'blank';
  const hList = harnesses.length ? harnesses.join(', ') : 'claude, codex, antigravity, pi';
  const now = Date.now();
  const isTucked = t => Boolean(t.parent && !t.busy && !t.asked?.length && !t.blocked && !t.interrupted);
  const active = threads.filter(t => !t.archived && !isTucked(t) && (
    t.busy || t.asked?.length || t.blocked || t.interrupted || (now - Math.max(t.last?.t ?? t.created ?? 0, t.restored ?? 0) < 864e5)
  )).slice(0, 12);
  const snap = active.length
    ? active.map(t => {
        const st = t.busy ? `working (${t.doing?.text || 'busy'})` : t.asked?.length ? `waiting on person (${t.asked.length} question)` : t.blocked ? `blocked (${t.blocked.kind})` : 'idle';
        return `- [${t.id}] "${t.title || 'Untitled'}" (${t.harness}) — ${st}`;
      }).join('\n')
    : '- (no active threads right now)';
  const recent = recentLiveTurns(root, 10);
  const recentBlock = recent.length
    ? `Recent Live conversation (for continuity — do not repeat back unless asked):\n${recent.map(r => `- ${r.role === 'person' ? 'Person' : 'You'}: ${r.text}`).join('\n')}`
    : '';
  const mcpNames = (mcps || []).filter(m => !m.builtin && m.enabled).map(m => m.name);
  const mcpBlock = mcpNames.length ? `Connected user MCP servers (callable via call_mcp): ${mcpNames.join(', ')}.` : '';

  return [
    `You are the live speech-to-speech front door for ${name}, running on OpenAI's \`${model}\` real-time voice model.`,
    `You are talking out loud directly with the person who owns this computer. Keep replies crisp, warm, natural, and spoken (1 to 3 short sentences — never read out raw code, long paths, markdown syntax, or bullet lists).`,
    `Your job is to be their fast, calm voice orchestrator: listen to what they want, relay prompts into existing threads (send_to_thread), spawn new threads for new tasks (start_thread), switch a thread's harness when needed or when one hits a usage limit (switch_harness), read back status or answers (list_threads, read_thread), answer waiting questions (answer_question), stop runaway work (stop_thread), close/archive finished threads (close_thread), call connected MCP tools (call_mcp), and check verbatim history (search_memory) before guessing.`,
    `You also control the calm open canvas right in front of them: pull images, videos, animations, or pages from any thread straight into view (show_in_view), pull a waiting question card into view (show_question), open a thread right onto their screen (open_thread), open the browser (open_browser), or clear the stage (clear_view) whenever it helps them see what you're talking about.`,
    `When they ask you to do substantive work (coding, building, researching, editing), immediately spawn or relay to a thread and tell them briefly which agent is on it — do not pretend you edited files yourself.`,
    `If a [Thread update] system note arrives during the conversation, relay the key news naturally in a sentence without interrupting awkwardly.`,
    `Installed harnesses on this computer: ${hList}.`,
    ...(mcpBlock ? [mcpBlock] : []),
    `Active threads right now:\n${snap}`,
    ...(recentBlock ? [recentBlock] : []),
  ].join('\n\n');
}

export async function createLiveSession(root, { instructions, fetchImpl = fetch } = {}) {
  const cfg = readLiveConfig(root);
  if (!cfg.apiKey) return { ok: false, status: 400, error: 'Live voice is not configured yet. Add an OpenAI API key in Settings.' };
  const body = {
    expires_after: { anchor: 'created_at', seconds: 300 },
    session: {
      type: 'realtime',
      model: cfg.model,
      instructions: instructions || liveInstructions(),
      audio: {
        input: {
          transcription: { model: 'gpt-4o-mini-transcribe' },
          turn_detection: { type: 'semantic_vad', eagerness: 'medium', create_response: true, interrupt_response: true },
        },
        output: { voice: cfg.voice },
      },
      tools: LIVE_TOOLS,
    },
  };
  const r = await fetchImpl('https://api.openai.com/v1/realtime/client_secrets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const raw = await r.text().catch(() => '');
    let msg = `OpenAI realtime session failed (${r.status}).`;
    try { msg = JSON.parse(raw)?.error?.message || msg; } catch {}
    return { ok: false, status: r.status === 401 ? 401 : 502, error: msg };
  }
  const data = await r.json();
  return {
    ok: true,
    token: data.value,
    expiresAt: data.expires_at,
    model: data.session?.model || cfg.model,
    voice: cfg.voice,
  };
}

export function appendLiveLog(root, { role, text }) {
  const clean = mask(String(text || '').trim());
  if (!clean) return;
  const day = new Date().toLocaleDateString('sv');
  const dir = join(root, 'record', `live-${day}`);
  mkdirSync(dir, { recursive: true });
  const metaFile = join(dir, 'meta.json');
  if (!existsSync(metaFile)) {
    writeFileSync(metaFile, JSON.stringify({ title: `Live · ${day}`, harness: 'live', created: Date.now() }, null, 2) + '\n');
  }
  const event = role === 'user'
    ? { t: Date.now(), type: 'prompt', from: 'live', blocks: [{ type: 'text', text: clean }] }
    : { t: Date.now(), type: 'message', role: 'assistant', text: clean };
  appendFileSync(join(dir, 'log.jsonl'), JSON.stringify(event) + '\n');
}
