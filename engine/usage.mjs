export const LIMIT = /rate.?limit|usage.?limit|quota|429|allowance|overloaded/i;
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

