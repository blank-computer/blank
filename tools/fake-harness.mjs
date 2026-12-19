// Stand-in harness adapter for thread/server/plugin tests (loaded via BLANK_ADAPTER).
// Speaks blank's harness adapter interface directly with zero external SDK dependencies.
export const id = 'fake';
export const detect = async () => ({ installed: true });

let opens = 0, staleAt = 0, broken = false;

export function open({ emit, loaded = () => {}, cwd = '/tmp' }) {
  const gen = ++opens;
  let announced = false, busyNow = false, closed = false;
  let queue = Promise.resolve();

  const run = async blocks => {
    if (closed) return;
    if (!announced) {
      announced = true;
      loaded(['show', 'ask']);
      emit({ type: 'thread.started', harness: 'fake', model: 'fake', cwd, session: `fake-session-${gen}`, version: '1.0.0' });
    }
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const images = blocks.filter(b => b.type === 'image' && b.data).length;
    const said = blocks.filter(b => b.type === 'text').at(-1)?.text ?? '';
    if (/^(break|mend) settings/.test(said)) broken = said.startsWith('break');
    if (said.startsWith('limit')) {
      emit({ type: 'usage', limit: true, resets: Date.now() + 1000 });
      emit({ type: 'turn.ended', reason: 'limit' });
      return;
    }
    if (said.startsWith('fail')) {
      emit({ type: 'turn.ended', reason: 'error', error: 'The tool crashed' });
      return;
    }
    if (said.startsWith('signout')) {
      emit({ type: 'turn.ended', reason: 'error', error: 'Invalid API key · Please run /login' });
      return;
    }
    if (said.startsWith('stale-signin') && (!staleAt || gen <= staleAt)) {
      staleAt = gen;
      emit({ type: 'turn.ended', reason: 'error', error: 'Invalid API key · Please run /login' });
      return;
    }
    if (said.startsWith('slow')) {
      const n = Number(said.split(' ')[1]) || 30;
      const tool = said.split(' ')[2] || 'Bash';
      for (let i = 0; i < n && !closed; i++) {
        emit({ type: 'tool.started', id: `s${i}`, name: tool, title: `Step ${i}` });
        await new Promise(r => setTimeout(r, 1000));
        emit({ type: 'tool.ended', id: `s${i}`, status: 'ok' });
      }
    }
    if (said.startsWith('work')) {
      emit({ type: 'tool.started', id: 't1', name: 'Bash', title: 'Build it' });
      emit({ type: 'subagent.started', id: 'a1', title: 'Look around' });
      emit({ type: 'job.started', id: 'j1', title: 'Serve' });
      await new Promise(r => setTimeout(r, 1500));
      emit({ type: 'subagent.ended', id: 'a1', title: 'Looked', status: 'completed' });
      emit({ type: 'job.ended', id: 'j1', title: 'Served', status: 'completed' });
      emit({ type: 'tool.ended', id: 't1', status: 'ok' });
    }
    emit({ type: 'message', role: 'assistant', text: `heard: ${text}${images ? ` +${images} image` : ''}` });
    emit({ type: 'turn.ended', reason: 'done' });
  };

  return {
    prompt(blocks) {
      busyNow = true;
      queue = queue.then(() => run(blocks)).finally(() => { busyNow = false; });
      return { queued: false };
    },
    interrupt() {},
    respond() {},
    async set(change) {
      if (!broken) return {};
      return Object.fromEntries(Object.keys(change).filter(k => ['model', 'effort', 'fast', 'mode'].includes(k)).map(k => [k, 'the session refused it']));
    },
    busy: () => busyNow,
    close() { closed = true; busyNow = false; },
  };
}
