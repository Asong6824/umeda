/**
 * AntigravityAgent built-in commands — explicit whitelist for ChatInput `/` palette.
 *
 * Mirrors claude-code/commands.ts: only expose intentionally curated slash commands
 * natively handled by `agy acp` rather than mirroring every internal server command.
 */

import type { AgentBuiltinCommand } from '../../types/palette.js';

export const ANTIGRAVITY_AGENT_COMMANDS: AgentBuiltinCommand[] = [
  {
    kind: 'agent-builtin',
    name: 'compact',
    description:
      'Compact the conversation now (summarize history to free up the context window).',
  },
];
