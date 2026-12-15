// Turns a raw recording (IMPERFECT_RECORD_DIR) into a fixture fit to commit:
// no instructions, no account details, no sockets, no noise frames.
//   node tools/sanitize.mjs <raw.jsonl> <fixture.jsonl>
import { readFileSync, writeFileSync } from 'node:fs';

const [from, to] = process.argv.slice(2);
const DROP = /^(account\/|remoteControl\/|thread\/readState|turn\/moderationMetadata|configWarning|warning$|item\/agentMessage\/delta)/;
const KEEP_INIT = ['type', 'subtype', 'cwd', 'session_id', 'model', 'claude_code_version', 'permissionMode'];

const out = [];
for (const line of readFileSync(from, 'utf8').split('\n').filter(Boolean)) {
  const rec = JSON.parse(line);
  const msg = rec.in ?? rec.out ?? rec;
  if (rec.in && DROP.test(msg.method ?? '')) continue;
  if (msg.params?.developerInstructions) msg.params.developerInstructions = '(opening prompt)';
  // ACP: its list of the person's commands and skills, this computer's names, and where imperfect lives.
  if (['available_commands_update', 'session_info_update'].includes(msg.params?.update?.sessionUpdate)) continue;
  if (msg.params?._meta?.rules) msg.params._meta.rules = '(opening prompt)';
  if (msg.params?.mcpServers) msg.params.mcpServers = msg.params.mcpServers.map(s => ({ name: s.name }));
  if (msg.result?._meta?.agentId) msg.result._meta = { defaultAuthMethodId: msg.result._meta.defaultAuthMethodId };
  if (msg.type === 'system' && msg.subtype === 'init') for (const k of Object.keys(msg)) if (!KEEP_INIT.includes(k)) delete msg[k];
  if (msg.type === 'rate_limit_event' || (msg.type === 'system' && msg.subtype === 'thinking_tokens')) continue;
  out.push(JSON.stringify(rec));
}
writeFileSync(to, out.join('\n') + '\n');
console.log(`${out.length} lines -> ${to}`);
