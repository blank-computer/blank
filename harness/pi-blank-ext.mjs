// Pi connects MCP servers asynchronously. Report actual active tools over the
// extension UI channel before blank sends any user input.
import state from './state.mjs';
import { needsApproval } from './guard.mjs';

export default function blankPiExtension(pi) {
  state(pi);
  const { blank } = JSON.parse(process.env.BLANK_PI_MCPS || '{}');
  if (blank) pi.registerMcpServer('blank', blank);
  const mode = process.env.BLANK_PI_MODE || 'auto';
  if (mode === 'ask' || mode === 'guarded') {
    pi.on('tool_call', async ({ toolName, input }, ctx) => {
      const check = needsApproval(toolName, input);
      // These dispatch arbitrary nested actions. Inspecting the outer path or command is insufficient.
      const indirect = /^(?:mcp__blank__)?(?:browser|mcp_call|codemode)$/.test(toolName);
      const handoff = toolName === 'switch_model' && input?.target;
      if (!check.dangerous && !indirect && !handoff && (mode === 'guarded' || /^(read|ls|find|grep)$/.test(toolName))) return;
      const summary = input?.command || input?.path || JSON.stringify(input ?? {}).slice(0, 1000);
      const title = handoff ? `Send this working context to ${input.target}?` : `Allow ${toolName}?`;
      if (!ctx?.hasUI || !await ctx.ui.confirm(title, summary)) {
        return { block: true, reason: 'Denied by user' };
      }
    });
  }

  if (blank) pi.on('session_start', (_, ctx) => {
    const until = Date.now() + 10_000;
    function check() {
      const active = new Set(pi.getActiveTools());
      const tools = pi.getAllTools().filter(t => t.name.startsWith('mcp__blank__'));
      if (!tools.length && Date.now() < until) return setTimeout(check, 50);
      const names = tools.filter(t => active.has(t.name) && t.exposure === 'direct' &&
        t.sourceInfo?.path === 'builtin:mcp').map(t => t.name.slice('mcp__blank__'.length));
      ctx.ui.setStatus('blank.kernel', JSON.stringify(names));
    }
    check();
  });
}
