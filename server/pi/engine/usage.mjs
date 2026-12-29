// A subscription that has run out, in any provider's words. LIMIT also takes a passing refusal (busy, too fast).
export const SPENT = /usage.?limit|quota|allowance|(?:hit|reached) your [^.\n]{0,40}limit|Claude Code billing/i;
export const LIMIT = new RegExp(`rate.?limit|429|overloaded|${SPENT.source}`, 'i');
// Claude Code says how full its windows are with every answer (pi-claude-code's `claude-code.rate-limit`).
// They are kept under the provider (usage.mjs), so a window is named for its span alone.
const WINDOW = { five_hour: '5 hours', seven_day: 'Week' };
export function claudeWindows(details) {
  const out = [];
  for (const [key, w] of Object.entries(details?.unifiedWindows ?? {})) {
    if (typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization)) continue;
    const name = WINDOW[key] ?? (key.startsWith('seven_day_') ? `Week (${key.slice(10).replace(/_/g, ' ')})` : key.replace(/_/g, ' '));
    out.push({ name, used: Math.round(Math.min(1, Math.max(0, w.utilization)) * 1e4) / 1e4, resets: w.resetsAt ? w.resetsAt * 1000 : null });
  }
  return out;
}

export function messageUsage(m) {
  const u = m.usage, said = {};
  if (u) {
    const tokens = { in: Math.max(0, Number(u.input) || 0), cache: Math.max(0, (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0)), out: Math.max(0, Number(u.output) || 0) };
    if (tokens.in || tokens.cache || tokens.out) said.tokens = tokens;
  }
  const limit = m.diagnostics?.find(d => d?.type === 'claude-code.rate-limit')?.details;
  const windows = claudeWindows(limit);
  if (windows.length) said.limits = windows;
  if (m.stopReason === 'error' && LIMIT.test(m.errorMessage ?? '')) {
    said.quota = String(m.errorMessage);
    if (limit?.resetsAt) said.resets = limit.resetsAt * 1000;
  }
  return Object.keys(said).length ? { type: 'usage', provider: m.provider, model: m.model, ...said } : null;
}

// The subscriptions a Pi conversation may move between, and the one model that drives on each. Antigravity's terms
// forbid driving with it, and Google AI Ultra does not say what is left, so neither is ever moved to.
// Claude has no `read`: through Pi it only says what is left with an answer.
export const SUBSCRIPTIONS = {
  'claude-code': { service: 'Claude', driver: 'claude-opus-5-6' },
  'openai-codex': { service: 'ChatGPT', driver: 'gpt-6.3-astra', read: chatgpt },
};

// ChatGPT's own account of what is left, asked with the sign-in Pi holds. It costs nothing and starts no model.
const span = s => s === 18_000 ? '5 hours' : s === 604_800 ? 'Week' : s % 86_400 === 0 ? `${s / 86_400} days` : `${Math.round(s / 3600)} hours`;
export async function chatgpt(auth, fetch = globalThis.fetch) {
  const token = (await auth('openai-codex'))?.auth.apiKey;
  const account = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))['https://api.openai.com/auth'].chatgpt_account_id;
  const r = await fetch('https://chatgpt.com/backend-api/wham/usage', { headers: { authorization: `Bearer ${token}`, 'chatgpt-account-id': account }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`ChatGPT usage: ${r.status}`);
  const said = await r.json(), windows = [];
  for (const { limit_name, rate_limit } of [said, ...(said.additional_rate_limits ?? [])]) {
    for (const w of [rate_limit?.primary_window, rate_limit?.secondary_window]) {
      if (typeof w?.used_percent !== 'number' || !w.limit_window_seconds) continue;
      windows.push({ name: span(w.limit_window_seconds) + (limit_name ? ` (${limit_name})` : ''), used: Math.min(1, Math.max(0, w.used_percent / 100)), resets: w.reset_at ? w.reset_at * 1000 : null });
    }
  }
  return { windows, plan: said.plan_type ? said.plan_type[0].toUpperCase() + said.plan_type.slice(1) : null };
}
// Gemini's, as Antigravity's own command tells it. It is only shown to him: no conversation is ever moved there.
export function gemini(said) {
  const group = JSON.parse(said)?.command?.data?.groups?.find(g => /gemini/i.test(g.name));
  return (group?.buckets ?? []).filter(b => Number.isFinite(b.remaining_fraction)).map(b => ({ name: { '5h': '5 hours', weekly: 'Week' }[b.window] ?? String(b.window),
    used: Math.min(1, Math.max(0, 1 - b.remaining_fraction)), resets: Date.parse(b.reset_time) || null }));
}
const MINUTE = 60_000;
// Nearly empty: 5% left of a window counted in hours, 2% of a longer one.
const nearly = w => w.used >= (/hour|minute/.test(w.name) ? 0.95 : 0.98);
// "Week (Fable)" is a window of that model alone.
const applies = (w, modelId) => {
  const scope = /\((.+)\)$/.exec(w.name)?.[1];
  return !scope || scope.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean).every(word => modelId.includes(word));
};
export const clock = (t, now = Date.now()) => new Date(t).toLocaleString('en-GB',
  { ...(new Date(t).toDateString() === new Date(now).toDateString() ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit', hour12: true }).replace(',', '');

// What is left on each subscription, as last read. A model is { provider, id }.
export function openRooms(plans, { auth, now = Date.now, wait = 5000 } = {}) {
  const readings = new Map(), asking = new Map(), refused = new Map(); // refused: model -> until its provider takes it again
  const keyOf = m => `${m.provider}/${m.id}`;
  const ask = provider => {
    if (!asking.has(provider)) asking.set(provider, Promise.resolve().then(() => plans[provider].read(auth))
      .then(r => { if (r?.windows?.length) readings.set(provider, { at: now(), windows: r.windows, plan: r.plan ?? null }); }, () => {})
      .finally(() => asking.delete(provider)));
    let timer;
    return Promise.race([asking.get(provider), new Promise(ok => { timer = setTimeout(ok, wait); })]).finally(() => clearTimeout(timer));
  };
  // room: go on. low: nearly empty. empty: nothing left, or refused. unknown: could not be read.
  function room(m) {
    const reading = readings.get(m.provider), until = refused.get(keyOf(m));
    const windows = (reading?.windows ?? []).filter(w => applies(w, m.id)).map(w => w.resets && w.resets <= now() ? { ...w, used: 0, resets: null } : w);
    const short = windows.filter(nearly), tight = windows.toSorted((a, b) => b.used - a.used)[0] ?? null;
    const lifts = short.length && short.every(w => w.resets) ? Math.max(...short.map(w => w.resets)) : null;
    const out = until?.ends > now();
    return { windows, plan: reading?.plan ?? null, tight: short.toSorted((a, b) => (b.resets ?? 0) - (a.resets ?? 0))[0] ?? tight, left: tight ? 1 - tight.used : null, back: lifts ?? (out ? until.back : null), again: lifts ?? (out ? until.ends : null), busy: out && !!until.busy,
      state: out || windows.some(w => w.used >= 1) ? 'empty' : short.length ? 'low' : windows.length ? 'room' : 'unknown' };
  }
  return {
    room,
    known: provider => provider in plans,
    service: provider => [plans[provider]?.service, readings.get(provider)?.plan].filter(Boolean).join(' '),
    drivers: () => Object.entries(plans).map(([provider, p]) => ({ provider, id: p.driver })),
    // Read anew when old: after a minute if it is running down, after ten if there is plenty (and then behind his back).
    async read(m, { fresh = false } = {}) {
      if (!plans[m.provider]?.read) return;
      const age = now() - (readings.get(m.provider)?.at ?? 0), { left } = room(m);
      if (!fresh && age < MINUTE) return;
      const asked = ask(m.provider);
      if (fresh || age > 10 * MINUTE || !(left > 0.2)) await asked;
    },
    // Claude says its windows with every answer; the ones it does not name there stay as they were read.
    heard(provider, windows, at = now()) {
      const had = readings.get(provider);
      if (plans[provider]) readings.set(provider, { at, plan: had?.plan ?? null, windows: [...windows, ...(had?.windows ?? []).filter(w => !windows.some(x => x.name === w.name))] });
    },
    refuse(m, resets) {
      const { back, windows } = room(m), next = windows.map(w => w.resets).filter(Boolean).sort((a, b) => a - b)[0];
      const known = back ?? (resets > now() ? resets : next ?? null);
      refused.set(keyOf(m), { back: known, ends: known ?? now() + 60 * MINUTE });
    },
    // Too busy just now, though not run out. Each time in a row it is left alone twice as long, up to an hour.
    pause(m) {
      const row = (refused.get(keyOf(m))?.busy ?? 0) + 1;
      refused.set(keyOf(m), { busy: row, back: null, ends: now() + Math.min(60, 5 * 2 ** (row - 1)) * MINUTE });
    },
    answered: m => refused.delete(keyOf(m)),
    // Where no provider said when it is back, the wait is only a guess: his new words are worth asking again.
    retry() { for (const [key, r] of refused) if (!r.back) refused.delete(key); },
    // He picked it himself: what was known of it is read again before it is judged.
    allow(m) { refused.delete(keyOf(m)); const had = readings.get(m.provider); if (had) had.at = 0; },
  };
}
