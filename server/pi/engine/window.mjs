// When Durable replaces the old part of a conversation with a summary. The model keeps its own window in order (State);
// this is the net under that, at one size on every large window.

// A smaller window is full earlier: a last reply keeps 32k, and 4k is what pi-ai holds back for counting errors. One too
// small for that is full at half.
const FULL = 200_000, ROOM = 36_864;
export const fullAt = size => Math.min(FULL, Math.max(Math.floor(size / 2), size - ROOM));

// Durable knows only a reserve below the window, so it is worked out for each model as Durable asks for it, before every
// request. The summary may use 0.8 of that reserve or what the model can write, whichever is less, thinking included:
// 128k on Opus, 57k on a 272k window, 29k on a 200k one. It fits beside what it reads on all of them. A fifth of the
// limit is the target for recent words. Durable estimates by character count, so the actual tokens kept can be higher.
export const compaction = models => ({ backgroundTokens: 0, reserveTokens: ROOM, modelOverrides: new Proxy({}, { get(_, key) {
  const at = String(key).indexOf('/'), size = models.getModel(String(key).slice(0, at), String(key).slice(at + 1))?.contextWindow;
  return size ? { reserveTokens: size - fullAt(size), keepRecentTokens: Math.floor(fullAt(size) / 5) } : undefined;
} }) });
