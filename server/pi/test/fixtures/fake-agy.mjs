// Fake `agy` binary for deterministic ACP + usage testing (no real model, no credentials).
// Invoked as: node fake-agy.mjs <stateDir> --settings '{"useG1Credits":false}' acp
//         or: node fake-agy.mjs <stateDir> usage --json
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const stateDir = process.argv[2];
const rest = process.argv.slice(3);
const logFile = join(stateDir, 'fake-agy.jsonl');
const cfgFile = join(stateDir, 'config.json');
const sessDir = join(stateDir, 'sessions');
mkdirSync(sessDir, { recursive: true });

const readCfg = () => { try { return JSON.parse(readFileSync(cfgFile, 'utf8')); } catch { return {}; } };
const log = entry => appendFileSync(logFile, JSON.stringify({ t: Date.now(), ...entry }) + '\n');

log({ kind: 'spawn', args: rest });

if (rest[0] === 'usage' && rest[1] === '--json') {
  const cfg = readCfg();
  if (cfg.usageFail) { process.stderr.write('usage error\n'); process.exit(1); }
  const usage = cfg.usage ?? {
    command: {
      data: {
        groups: [{
          name: 'Gemini',
          buckets: [
            { window: '5h', remaining_fraction: 0.9, reset_time: new Date(Date.now() + 3600_000).toISOString() },
            { window: 'weekly', remaining_fraction: 0.8, reset_time: new Date(Date.now() + 86400_000).toISOString() },
          ],
        }],
      },
    },
  };
  process.stdout.write(JSON.stringify(usage) + '\n');
  process.exit(0);
}

// Verify exact ACP flag ordering: --settings '{"useG1Credits":false}' acp
if (rest[0] !== '--settings' || rest[2] !== 'acp') {
  process.stderr.write(`Error: invalid acp args: ${JSON.stringify(rest)}\n`);
  process.exit(1);
}
let settings;
try { settings = JSON.parse(rest[1]); } catch { process.stderr.write('invalid settings json\n'); process.exit(1); }
if (settings?.useG1Credits !== false) {
  process.stderr.write('Error: useG1Credits must be false\n');
  process.exit(1);
}

const initCfg = readCfg();
if (initCfg.crashOnStart) {
  process.stderr.write(initCfg.crashOnStart + '\n');
  process.exit(initCfg.crashCode ?? 1);
}

let nextId = 0;
const wait = new Map();
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const askClient = (method, params) => new Promise((resolve, reject) => {
  const id = ++nextId;
  wait.set(id, { resolve, reject });
  send({ id, method, params });
});
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });

// Launch the stdio MCP server from mcpServers[0] so tests exercise the real Unix socket bridge.
async function connectMcp(mcpServers) {
  const spec = (mcpServers ?? []).find(s => s.name === 'blank');
  if (!spec) return null;
  const env = { ...process.env };
  for (const e of spec.env ?? []) env[e.name] = e.value;
  const child = spawn(spec.command, spec.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let mcpId = 0;
  const pending = new Map();
  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++mcpId;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fake-agy', version: '0' } });
  const listed = await call('tools/list', {});
  log({ kind: 'mcp.tools', tools: listed.tools.map(t => t.name) });
  return {
    tools: listed.tools,
    callTool: (name, args) => call('tools/call', { name, arguments: args }),
    close: () => { try { rl.close(); child.kill(); } catch {} },
  };
}

let mcpClient = null;
const sessions = new Map();
const cancelled = new Set();
let seq = 0;

function saveSession(s) {
  writeFileSync(join(sessDir, `${s.id}.json`), JSON.stringify({ id: s.id, modelId: s.modelId, systemPrompt: s.systemPrompt, history: s.history }));
}
function loadSession(id) {
  const f = join(sessDir, `${id}.json`);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

const defaultModels = [
  { modelId: 'gemini-3-pro-high', name: 'Gemini 3 Pro (High)' },
  { modelId: 'gemini-3-flash', name: 'Gemini 3 Flash' },
  { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
  { modelId: 'gpt-5', name: 'GPT-5' },
];

async function handlePrompt(params) {
  const cfg = readCfg();
  const sid = params.sessionId;
  const s = sessions.get(sid);
  if (!s) throw Object.assign(new Error('unknown session'), { code: -32000 });
  cancelled.delete(sid);
  const text = (params.prompt ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  s.history.push({ role: 'user', text });
  saveSession(s);
  log({ kind: 'prompt', sessionId: sid, modelId: s.modelId, text, systemPrompt: s.systemPrompt });

  if (cfg.promptError) {
    throw Object.assign(new Error(cfg.promptError.message ?? cfg.promptError), { code: cfg.promptError.code ?? -32000, data: cfg.promptError.data });
  }

  // Scenario: slow / interruptible turn
  if (text.includes('SLOW-TURN')) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working...' } });
    for (let i = 0; i < 200; i++) {
      if (cancelled.has(sid)) return { stopReason: 'cancelled' };
      await new Promise(r => setTimeout(r, 20));
    }
    return { stopReason: 'end_turn' };
  }

  // Scenario: native tool permission test
  const permMatch = /NATIVE-TOOL:([^:\s]+):([^:\s]+)(?::(.+))?/.exec(text);
  if (permMatch) {
    const [, toolName, kind, argJson] = permMatch;
    const rawInput = argJson ? JSON.parse(argJson) : {};
    const perm = await askClient('session/request_permission', {
      sessionId: sid,
      toolCall: { toolCallId: 'native-1', name: toolName, kind: kind === 'none' ? undefined : kind, rawInput, title: toolName },
      options: [
        { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject_once', kind: 'reject_once', name: 'Reject' },
      ],
    });
    const allowed = perm?.outcome?.outcome === 'selected' && perm?.outcome?.optionId === 'allow_once';
    log({ kind: 'perm.result', toolName, kind, allowed });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: allowed ? `ALLOWED:${toolName}` : `DENIED:${toolName}` } });
    return { stopReason: 'end_turn' };
  }

  // Scenario: call blank MCP tool
  const callMatch = /CALL-TOOL:(\S+)\s+(\{.*\})/.exec(text);
  if (callMatch && mcpClient) {
    const [, toolName, rawArgs] = callMatch;
    const toolArgs = JSON.parse(rawArgs);
    const tcId = `tc-${++seq}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Calling ${toolName}.` } });
    update(sid, { sessionUpdate: 'tool_call', toolCallId: tcId, name: 'call_mcp_tool', title: `blank:${toolName}`, rawInput: { ServerName: 'blank', ToolName: toolName, Arguments: toolArgs } });
    const perm = await askClient('session/request_permission', {
      sessionId: sid,
      toolCall: { toolCallId: tcId, name: 'call_mcp_tool', kind: 'other', rawInput: { ServerName: 'blank', ToolName: toolName, Arguments: toolArgs } },
      options: [
        { optionId: 'allow_once', kind: 'allow_once', name: 'Allow' },
        { optionId: 'reject_once', kind: 'reject_once', name: 'Reject' },
      ],
    });
    if (perm?.outcome?.optionId !== 'allow_once') {
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tcId, status: 'failed' });
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Permission denied.' } });
      return { stopReason: 'end_turn' };
    }
    const res = await mcpClient.callTool(toolName, toolArgs);
    log({ kind: 'mcp.result', toolName, res });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tcId, status: res.isError ? 'failed' : 'completed' });
    if (text.includes('CRASH-AFTER-TOOL')) {
      process.exit(2);
    }
    const reply = `TOOL-RESULT:${JSON.stringify(res.content)}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
    update(sid, { sessionUpdate: 'usage_update', used: 1200, size: 1_000_000, _meta: { antigravity: { turnUsage: { inputTokens: 800, cachedReadTokens: 100, outputTokens: 300 } } } });
    s.history.push({ role: 'assistant', text: reply });
    saveSession(s);
    return { stopReason: 'end_turn' };
  }

  // Scenario: continuation after restart (should NOT re-run completed tools)
  if (text.includes('a restart cut off your previous turn')) {
    const reply = `RESUMED-OK:${text}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
    return { stopReason: 'end_turn' };
  }

  // Default echo turn with thought + streamed chunks + usage
  update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } });
  const reply = `ECHO[${s.modelId}]: ${text}`;
  const mid = Math.ceil(reply.length / 2);
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(0, mid) } });
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(mid) } });
  update(sid, { sessionUpdate: 'usage_update', used: 500, size: 1_000_000, _meta: { antigravity: { turnUsage: { inputTokens: 300, cachedReadTokens: 50, outputTokens: 150 } } } });
  s.history.push({ role: 'assistant', text: reply });
  saveSession(s);
  return { stopReason: 'end_turn' };
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg.method && wait.has(msg.id)) {
    const { resolve, reject } = wait.get(msg.id);
    wait.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    return;
  }
  if (msg.method === 'session/cancel') {
    cancelled.add(msg.params?.sessionId);
    return;
  }
  if (msg.id === undefined) return;
  const cfg = readCfg();
  try {
    if (msg.method === 'initialize') {
      if (cfg.failInit) throw new Error(cfg.failInit);
      const supportsAppend = cfg.supportsAppend !== false;
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: !cfg.noLoad,
            sessionCapabilities: { resume: !cfg.noResume },
            _meta: supportsAppend ? { antigravity: { systemPrompt: { append: true } } } : {},
          },
        },
      });
    } else if (msg.method === 'session/new') {
      if (cfg.failNew) throw new Error(cfg.failNew);
      const models = cfg.models ?? defaultModels;
      const id = `sess-${++seq}-${Date.now()}`;
      const s = { id, modelId: models[0]?.modelId ?? null, systemPrompt: msg.params?._meta?.antigravity?.systemPrompt?.append ?? null, history: [] };
      sessions.set(id, s);
      saveSession(s);
      if (msg.params?.mcpServers?.length) {
        mcpClient?.close();
        mcpClient = await connectMcp(msg.params.mcpServers);
      }
      send({ id: msg.id, result: { sessionId: id, models: { currentModelId: s.modelId, availableModels: models } } });
    } else if (msg.method === 'session/resume' || msg.method === 'session/load') {
      if (cfg.failResume) throw new Error('session not found');
      const stored = loadSession(msg.params?.sessionId);
      if (!stored) throw new Error('session not found');
      sessions.set(stored.id, stored);
      if (msg.params?.mcpServers?.length) {
        mcpClient?.close();
        mcpClient = await connectMcp(msg.params.mcpServers);
      }
      const models = cfg.models ?? defaultModels;
      send({ id: msg.id, result: { sessionId: stored.id, models: { currentModelId: stored.modelId, availableModels: models } } });
    } else if (msg.method === 'session/set_model') {
      const s = sessions.get(msg.params?.sessionId);
      if (!s) throw new Error('unknown session');
      s.modelId = msg.params.modelId;
      saveSession(s);
      send({ id: msg.id, result: {} });
    } else if (msg.method === 'session/close') {
      send({ id: msg.id, result: {} });
    } else if (msg.method === 'session/prompt') {
      const result = await handlePrompt(msg.params);
      send({ id: msg.id, result });
    } else {
      send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  } catch (e) {
    send({ id: msg.id, error: { code: e.code ?? -32000, message: e.message, ...(e.data ? { data: e.data } : {}) } });
  }
});

process.on('SIGTERM', () => { mcpClient?.close(); process.exit(0); });
