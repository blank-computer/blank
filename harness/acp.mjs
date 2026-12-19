// Antigravity's transport: the Agent Client Protocol (JSON-RPC, one message a line, over stdio) and one
// session driven through it. Each harness file says what is its own (how it signs in, where its rules go, its extra
// messages); everything else is here.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mask } from '../mask.mjs';
import { toHarnessMcps } from '../mcp-hub.mjs';
import { needsApproval } from './guard.mjs';

// The harness's ACP server, started for one thread. Every line in and out is recorded when BLANK_RECORD names a
// file (the replay tests' fixtures).
export function acpServer(name, command, args) {
  return ({ onMessage, onExit }) => {
    const record = process.env.BLANK_RECORD ? f => appendFileSync(process.env.BLANK_RECORD, JSON.stringify(f) + '\n') : () => {};
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const waiting = new Map();
    const stderrTail = [];
    let seq = 0, buffer = '', errBuf = '', ended = null;
    const end = error => {
      if (ended) return;
      ended = error;
      for (const { reject } of waiting.values()) reject(error);
      waiting.clear();
      onExit(error);
    };
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => {
      errBuf += chunk;
      for (let at; (at = errBuf.indexOf('\n')) >= 0;) {
        const line = errBuf.slice(0, at).trim();
        errBuf = errBuf.slice(at + 1);
        if (line) { stderrTail.push(mask(line).slice(0, 300)); if (stderrTail.length > 20) stderrTail.shift(); }
      }
    });
    child.on('error', e => end(new Error(`${name} could not start${e?.message ? `: ${e.message}` : ''}`)));
    child.on('exit', code => {
      if (errBuf.trim()) { stderrTail.push(mask(errBuf.trim()).slice(0, 300)); errBuf = ''; }
      const detail = stderrTail.slice(-2).join(' | ');
      end(new Error(`${name} stopped${code && code !== 0 ? ` (${code})` : ''}${detail ? `: ${detail}` : ''}`));
    });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        record({ in: msg });
        if (msg.method) onMessage(msg);
        else if (waiting.has(msg.id)) {
          const { resolve, reject } = waiting.get(msg.id);
          waiting.delete(msg.id);
          // The reason may be in `data` ("Authentication required" / "no auth method id provided").
          msg.error ? reject(new Error([msg.error.message || `${name} refused`, typeof msg.error.data === 'string' && msg.error.data].filter(Boolean).join(': '))) : resolve(msg.result);
        }
      }
    });
    const write = msg => { if (!ended) { record({ out: msg }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); } };
    return {
      request: (method, params = {}) => ended ? Promise.reject(ended) : new Promise((resolve, reject) => {
        const rpc = ++seq;
        waiting.set(rpc, { resolve, reject });
        write({ id: rpc, method, params });
      }),
      notify: (method, params) => write({ method, params }),
      respond: (rpc, result) => write({ id: rpc, result }),
      refuse: (rpc, message) => write({ id: rpc, error: { code: -32601, message } }),
      close() { if (ended) return; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 2000).unref(); end(new Error(`${name} closed`)); },
    };
  };
}

// Words come in chunks; they are one message once anything else happens.
export function said(ctx) {
  const whole = ctx.saying;
  ctx.saying = null;
  return whole?.text.trim() ? [whole] : [];
}
// A tool call is named first, then described by its updates. `started` turns the first and the update into one event.
const startedPlain = (first, u) => {
  const name = first.title && !/\n/.test(first.title) && first.title.length <= 40 ? first.title : first.kind ?? 'tool';
  return { type: 'tool.started', id: first.toolCallId, name, title: String(u.title ?? first.title ?? '').replace(/\s+/g, ' ').trim() };
};

const isSubagentCall = first => first?.kind === 'subagent' || /\binvoke_subagent\b/i.test(String(first?.title ?? ''));

// One session/update as log events.
export function acpEvents(u, ctx, { started = startedPlain, more = () => [] } = {}) {
  switch (u.sessionUpdate) {
    case 'agent_message_chunk': case 'agent_thought_chunk': {
      const type = u.sessionUpdate === 'agent_message_chunk' ? 'message' : 'thinking';
      const out = ctx.saying && ctx.saying.type !== type ? said(ctx) : [];
      ctx.saying ??= type === 'message' ? { type, role: 'assistant', text: '' } : { type, text: '' };
      const chunk = u.content?.text ?? '';
      ctx.saying.text += chunk;
      if (type === 'message' && chunk) out.push({ type: 'message.delta', text: chunk });
      return out;
    }
    case 'tool_call': {
      (ctx.calls ??= new Map()).set(u.toolCallId, u);
      const out = said(ctx);
      // A call that arrives already settled has no update to wait for.
      if (['completed', 'failed'].includes(u.status)) out.push(...acpEvents({ ...u, sessionUpdate: 'tool_call_update' }, ctx, { started, more }));
      return out;
    }
    case 'tool_call_update': {
      const out = said(ctx), first = ctx.calls?.get(u.toolCallId);
      if (first) {
        ctx.calls.delete(u.toolCallId);
        if (isSubagentCall(first)) {
          (ctx.subagents ??= new Set()).add(u.toolCallId);
          out.push({ type: 'subagent.started', id: u.toolCallId, title: String(u.title ?? first.title ?? 'subagent').replace(/\s+/g, ' ').trim() });
        } else {
          out.push(started(first, u));
        }
      }
      if (['completed', 'failed'].includes(u.status)) {
        if (ctx.subagents?.delete(u.toolCallId)) {
          out.push({ type: 'subagent.ended', id: u.toolCallId, title: String(u.title ?? '').replace(/\s+/g, ' ').trim(), status: u.status === 'failed' ? 'failed' : 'completed' });
        } else {
          out.push({ type: 'tool.ended', id: u.toolCallId, status: u.status === 'failed' ? 'error' : 'ok' });
        }
      }
      return out;
    }
    // The context in use, where the harness says it (ACP's usage_update).
    case 'usage_update': {
      if (u.used == null) return [];
      const prev = ctx.used ?? 0;
      ctx.used = u.used;
      const delta = u.used > prev ? u.used - prev : Math.min(u.used, 4000);
      const cache = Math.max(0, u.used - delta);
      return [...said(ctx), { type: 'usage', context: { used: u.used, size: u.size ?? null }, tokens: { in: delta, cache, out: 0 } }];
    }
    default: return more(u, ctx);
  }
}

const toAcp = b => b.type === 'image' ? { type: 'image', mimeType: b.mimeType, data: b.data } : { type: 'text', text: String(b.text ?? '') };
export const mcpServers = (mcp, mcps = null, opts = {}) => toHarnessMcps('acp', mcp, mcps, opts);

const ACP_RATE_LIMIT = /(?:rate[_ ]?limit|quota[_ ]?exceeded|resource_exhausted|\b429\b|usage limit|too many requests)/i;
function parseResetMs(text) {
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\b/.exec(String(text || ''))?.[1];
  if (iso) { const t = Date.parse(iso); if (Number.isFinite(t) && t > Date.now()) return t; }
  const mins = /in\s+(\d+)\s*(?:min|minute)/i.exec(String(text || ''))?.[1];
  if (mins) return Date.now() + Number(mins) * 60_000;
  return null;
}

// One thread's session in the harness, behind blank's adapter contract. `h` is what the harness has of its own:
//   id, name, server            its id, the name it is called in notices, its ACP server (acpServer(...))
//   authenticate(current, hello) the sign-in it already holds, or nothing
//   session({cwd, mode, mcp})   the params of session/new and session/resume
//   started, more               how its tool calls are named; its own session updates
//   methods                     the notification methods that carry its updates (beyond session/update)
//   asks                        its own requests to the client: method -> (params, reply) -> event | undefined
//   settle(current, sessionId, want, set, emit) model, effort and mode, where they changed
//   autoAllow                   permission requests are answered "allow" by blank itself in mode auto
export function openAcp(h, { resume, cwd, model, effort, mode = 'auto', mcp, mcps, hubUrl, secret, emit, loaded = () => {}, server: makeServer = h.server }) {
  const ctx = {}, shape = { started: h.started, more: h.more };
  const USAGE_POLL_MS = Number(process.env.BLANK_USAGE_POLL_MS) || 10 * 60_000;
  let server = null, sessionId = resume ?? null, opened = null, chain = Promise.resolve(), sending = 0, models = [], set = {};
  const usageTimer = h.afterTurn ? setInterval(() => { if (sending > 0) h.afterTurn(ctx, emit); }, USAGE_POLL_MS) : null;
  usageTimer?.unref?.();
  const waiting = new Map(); // question or permission id -> answer(answer); null cancels

  function cancel() {
    for (const [qid, answerIt] of waiting) { waiting.delete(qid); emit({ type: 'answered', id: qid, answer: null, cancelled: true }); answerIt(null); }
  }
  function connect() {
    if (server) return server;
    const current = server = makeServer({
      onMessage: msg => { if (server === current) absorb(msg); },
      // A turn in flight ends with its own request, which the harness's exit refuses.
      onExit: () => { if (server === current) { server = null; opened = null; cancel(); } },
    });
    return current;
  }

  // The session, live in this harness: started, or resumed by its id (resuming replays nothing).
  function thread() {
    return opened ??= (async () => {
      const current = connect();
      const hello = await current.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'blank', title: 'blank', version: '2' } });
      await h.authenticate?.(current, hello);
      const params = h.session({ cwd, mode, mcp, mcps, hubUrl, secret });
      const r = sessionId ? await current.request('session/resume', { sessionId, ...params }) : await current.request('session/new', params);
      sessionId = r.sessionId ?? sessionId;
      // Report loaded kernel tools when the ACP server declares its MCP tool list.
      const declaredTools = Array.isArray(r?.tools) ? r.tools : Array.isArray(r?._meta?.tools) ? r._meta.tools : null;
      if (declaredTools) {
        const names = declaredTools.map(t => typeof t === 'string' ? t : t?.name).filter(Boolean);
        const blankTools = names.filter(n => n.startsWith('mcp__blank__')).map(n => n.slice(12));
        if (blankTools.length || r?._meta?.mcpServers?.blank?.status === 'failed') loaded(blankTools);
      } else if (r?._meta?.mcpServers?.blank?.status === 'failed') {
        loaded([]);
      }
      models = r.models?.availableModels ?? [];
      const options = r.configOptions ?? [];
      const modelOpt = options.find(o => o.id === 'model' || o.category === 'model');
      const effortOpt = options.find(o => o.category === 'thought_level' || /thought|thinking|effort|reason/i.test(`${o.id} ${o.name}`));
      const choices = modelOpt?.options?.length ? modelOpt.options.map(v => [v.value, v.name ?? v.value]) : null;
      const efforts = effortOpt?.options?.length ? effortOpt.options.map(v => v.value) : null;
      const defaultEffort = effortOpt?.currentValue && (!resume || !effort) ? effortOpt.currentValue : null;
      set = { mode, model: modelOpt?.currentValue ?? r.models?.currentModelId, defaultEffort, options };
      emit({ type: 'thread.started', harness: h.id, model: set.model ?? model, cwd, session: sessionId, ...(choices ? { models: choices } : {}), ...(defaultEffort ? { defaultEffort } : {}), ...(efforts ? { efforts } : {}), ...(resume ? { resumed: true } : {}) });
      h.opened?.(r, ctx, emit);
      return current;
    })().catch(e => { opened = null; throw e; });
  }

  function absorb(msg) {
    const p = msg.params ?? {};
    if (msg.id != null) return ask(msg);
    // A sub-agent's or other thread's session may report through the same server: only this one's updates count.
    if (p.sessionId !== sessionId || !['session/update', ...(h.methods ?? [])].includes(msg.method)) return;
    if (p.update?.sessionUpdate === 'config_option_update' && Array.isArray(p.update.configOptions)) { set.options = p.update.configOptions; return; }
    for (const e of acpEvents(p.update ?? {}, ctx, shape)) emit(e);
  }

  // What the harness asks: an approval, or a request of its own.
  function ask({ id: rpc, method, params = {} }) {
    const qid = randomUUID();
    if (method === 'session/request_permission') {
      const pick = kinds => kinds.map(k => params.options?.find(o => o.kind === k)?.optionId).find(Boolean);
      const reply = answer => server?.respond(rpc, { outcome: answer == null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: pick(answer === 'allow' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']) } });
      if (h.autoAllow && mode === 'auto') return reply('allow');
      if (h.autoAllow && mode === 'guarded') {
        const check = needsApproval(params.toolCall?.title ?? params.toolCall?.kind, params.toolCall?.rawInput ?? {});
        if (!check.dangerous) return reply('allow');
        waiting.set(qid, reply);
        return emit({ type: 'permission.asked', id: qid, title: `${params.toolCall?.title ?? `Let ${h.name} do this`}? (${check.reason})`, options: ['allow', 'deny'] });
      }
      waiting.set(qid, reply);
      return emit({ type: 'permission.asked', id: qid, title: `${params.toolCall?.title ?? `Let ${h.name} do this`}?`, options: ['allow', 'deny'] });
    }
    const own = h.asks?.[method];
    if (own) { const event = own(params, answerIt => waiting.set(qid, answerIt), result => server?.respond(rpc, result)); if (event) return emit({ ...event, id: qid }); }
    server?.refuse(rpc, `blank does not answer ${method}`);
  }

  function finish(r, error) {
    sending--;
    for (const e of said(ctx)) emit(e);
    const used = r?._meta?.totalTokens;
    const m = r?._meta;
    const tokens = m && (m.inputTokens || m.outputTokens || m.totalTokens)
      ? { in: Math.max(0, (m.inputTokens ?? m.totalTokens ?? 0) - (m.cachedTokens ?? 0)), cache: m.cachedTokens ?? 0, out: m.outputTokens ?? 0 } : null;
    if (used || tokens) emit({ type: 'usage', ...(used ? { context: { used, size: models.find(x => x.modelId === r._meta.modelId)?._meta?.totalContextTokens ?? null } } : {}), ...(tokens ? { tokens } : {}) });
    // A newer prompt took over: the harness ends the earlier RPC with end_turn while keeping the
    // turn (and any background tasks) alive, so wait until the last in-flight prompt settles.
    if (sending > 0) {
      if (error && server) emit({ type: 'notice', level: 'error', text: error });
      return;
    }
    if (error && ACP_RATE_LIMIT.test(error)) {
      const resets = parseResetMs(error);
      emit({ type: 'usage', limit: true, resets });
      emit({ type: 'turn.ended', reason: 'limit' });
      h.afterTurn?.(ctx, emit);
      return;
    }
    if (error) emit({ type: 'notice', level: 'error', text: error });
    else if (!['end_turn', 'cancelled'].includes(r?.stopReason)) emit({ type: 'notice', level: 'warn', text: `${h.name} stopped: ${r?.stopReason}` });
    emit(error ? { type: 'turn.ended', reason: 'error', error } : { type: 'turn.ended', reason: r?.stopReason === 'cancelled' ? 'interrupted' : 'done' });
    h.afterTurn?.(ctx, emit);
  }

  // Setup and settings stay ordered, but each prompt dispatches immediately without waiting for an
  // earlier prompt's response (which stays open while background tasks or timers are running).
  function send(blocks) {
    chain = chain.then(async () => {
      let req;
      try {
        const current = await thread();
        await h.settle(current, sessionId, { model, effort, mode, cwd, mcp }, set, emit);
        req = current.request('session/prompt', { sessionId, prompt: blocks.map(toAcp) });
      } catch (e) { finish(null, e.message); return; }
      req.then(r => finish(r, null), e => finish(null, e.message));
    });
  }

  return {
    prompt(blocks) {
      if (sending > 0) for (const e of said(ctx)) emit(e);
      sending++;
      send(blocks);
      return { queued: false };
    },
    interrupt() {
      if (!server || !sessionId || !sending) return;
      server.notify('session/cancel', { sessionId });
      cancel();
    },
    respond(qid, answer) {
      const answerIt = waiting.get(qid);
      if (!answerIt) return;
      waiting.delete(qid);
      emit({ type: 'answered', id: qid, answer });
      answerIt(answer);
    },
    // Model and effort are settled with the next prompt (settle says what it could not set); the mode is blank's
    // own here (whether it answers permission requests itself), in force at once.
    set(change) {
      if (change.model) model = change.model;
      if ('effort' in change) effort = change.effort || null;
      if (change.mode) mode = change.mode;
    },
    busy: () => sending > 0 || waiting.size > 0,
    async close() { clearInterval(usageTimer); const s = server; server = null; s?.close(); },
  };
}
