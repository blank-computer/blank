// Minimal Pi extension loaded by blank's Pi adapter (`--extension`).
// Registers blank's kernel MCP server + shared ~/.blank/mcp.json servers for the
// session without mutating ~/.pi/agent/mcp.json, and bridges ask/guarded mode
// approvals to Pi's extension UI confirmation protocol (forwarded over RPC).
import { needsApproval } from './guard.mjs';

export default function blankPiExtension(pi) {
  let mcps = {};
  try { mcps = JSON.parse(process.env.BLANK_PI_MCPS || '{}'); } catch {}
  for (const [name, cfg] of Object.entries(mcps)) {
    if (!cfg || typeof cfg !== 'object') continue;
    try { pi.registerMcpServer(name, cfg); } catch {}
  }

  const mode = process.env.BLANK_PI_MODE || 'auto';
  if (mode === 'ask' || mode === 'guarded') {
    pi.on('tool_call', async (event, ctx) => {
      const toolName = String(event?.toolName || '');
      if (toolName.startsWith('mcp__blank__')) return;
      if (mode === 'guarded' && !needsApproval(toolName, event?.input)) return;
      if (mode === 'ask' && /^(read|ls|find|grep)$/i.test(toolName)) return;
      if (!ctx?.hasUI) return;
      const summary = typeof event?.input?.command === 'string'
        ? event.input.command
        : typeof event?.input?.path === 'string'
          ? `${toolName}: ${event.input.path}`
          : toolName;
      const ok = await ctx.ui.confirm(`Allow ${toolName}?`, summary);
      if (!ok) return { block: true, reason: 'Denied by user' };
    });
  }
}
