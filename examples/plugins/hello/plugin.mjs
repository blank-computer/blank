// hello: the smallest whole imperfect plugin, one of each thing a plugin can do. PLUGINS.md explains them.
// To try it: copy this folder to $IMPERFECT_HOME/plugins/hello (usually ~/.imperfect/v2/plugins/hello) and restart
// imperfect. Then open /hello.html, or start a thread by saying "say hello".
export default imperfect => ({
  // Words put before every message of the threads you choose (here: those with "hello" in their title). Never in the log.
  prompt: thread => /hello/i.test(thread.meta.title ?? '') ? 'The hello plugin is on in this thread: you have a `turns` tool.' : null,

  // A tool for the agents of the threads you choose (here: all of them). What it returns is what the agent reads.
  tools: thread => [{
    name: 'turns', description: 'How many turns this thread has finished (from the hello example plugin).',
    inputSchema: { type: 'object', properties: {} },
    call: (args, thread) => `${thread.meta.turns ?? 0} finished`,
  }],

  // Every event of every thread, as its log has it. thread.meta is the thread's summary: change it, then save.
  event: (e, thread) => { if (e.type === 'turn.ended') { thread.meta.turns = (thread.meta.turns ?? 0) + 1; thread.save(); } },

  // A route of the server, behind the pairing secret. What it returns is sent as JSON.
  routes: {
    'GET /hello': async ({ url, threads }) => ({ hello: url.searchParams.get('name') ?? 'world', threads: (await threads()).length, home: imperfect.home }),
  },
});
