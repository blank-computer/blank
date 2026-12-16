// The claude adapter over a stand-in for Claude Code, for the thread test
// (thread.mjs loads it through IMPERFECT_ADAPTER). It answers "heard: <the
// prompt>"; a prompt starting "limit" gets the recorded limit frames, their
// reset a second from now; "work" gets a step, a sub-agent and a background job.
// It loads only two of the three kernel tools, so the thread says so.
import { readFileSync } from 'node:fs';
import { open as claude } from '../harness/claude.mjs';

export const id = 'claude';
export const detect = async () => ({ installed: true });
const limit = readFileSync(new URL('../test/fixtures/claude.limit.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean);
const frame = f => ({ session_id: 'fake-session', ...f });

let opens = 0, staleAt = 0, broken = false;
function query({ prompt }) {
  const gen = ++opens;
  async function* play() {
    yield frame({ type: 'system', subtype: 'init', model: 'fake', cwd: '/tmp', claude_code_version: '2.1.335', tools: ['Bash', 'mcp__imperfect__show', 'mcp__imperfect__ask'] });
    for await (const m of prompt) {
      const text = m.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const images = m.message.content.filter(b => b.type === 'image' && b.source.data).length;
      const said = m.message.content.filter(b => b.type === 'text').at(-1)?.text ?? ''; // the request itself, after any context
      if (/^(break|mend) settings/.test(said)) broken = said.startsWith('break');
      if (said.startsWith('limit')) {
        for (const line of limit) yield JSON.parse(line.replace('"RESET"', String(Math.ceil(Date.now() / 1000) + 1)));
        continue;
      }
      if (said.startsWith('fail')) { yield frame({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['The tool crashed'], usage: {} }); continue; }
      if (said.startsWith('signout')) { yield frame({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Invalid API key · Please run /login'], usage: {} }); continue; }
      // Fails on the existing session; succeeds only after thread.mjs restarts the session fresh.
      if (said.startsWith('stale-signin') && (!staleAt || gen <= staleAt)) {
        staleAt = gen;
        yield frame({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Invalid API key · Please run /login'], usage: {} });
        continue;
      }
      // "slow N [Tool]": N steps a second apart (of Bash, or the tool named), for a turn that is still going when something else happens (a release).
      if (said.startsWith('slow')) {
        for (let i = 0; i < (Number(said.split(' ')[1]) || 30); i++) {
          yield frame({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `s${i}`, name: said.split(' ')[2] || 'Bash', input: { command: 'sleep 1', description: `Step ${i}` } }] } });
          await new Promise(r => setTimeout(r, 1000));
          yield frame({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `s${i}`, content: 'ok' }] } });
        }
      }
      if (said.startsWith('work')) {
        yield frame({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make', description: 'Build it' } }] } });
        yield frame({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Look around' });
        yield frame({ type: 'system', subtype: 'task_started', task_id: 'j1', task_type: 'local_bash', is_backgrounded: true, description: 'Serve' });
        await new Promise(r => setTimeout(r, 1500)); // long enough for the summary to be seen
        yield frame({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', summary: 'Looked' });
        yield frame({ type: 'system', subtype: 'task_notification', task_id: 'j1', status: 'completed', summary: 'Served' });
        yield frame({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'built' }] } });
      }
      yield frame({ type: 'assistant', message: { content: [{ type: 'text', text: `heard: ${text}${images ? ` +${images} image` : ''}` }] } });
      yield frame({ type: 'result', subtype: 'success', usage: {} });
    }
  }
  // "break settings" makes the session refuse every setting until "mend settings", as a Claude Code that fails to apply one.
  const setting = async () => { if (broken) throw new Error('the session refused it'); };
  return Object.assign(play(), { setModel: setting, applyFlagSettings: setting, setPermissionMode: setting, accountInfo: async () => ({ subscriptionType: 'Claude Max', apiProvider: 'firstParty' }), interrupt: async () => {}, close() {} });
}

export const open = options => claude({ ...options, query });
