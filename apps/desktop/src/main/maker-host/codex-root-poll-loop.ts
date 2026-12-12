// Codex's app-server does not emit a tool card for collaboration.list_agents.
// The Responses history is the only place where the matching result is visible.
// Only stop completed, consecutive self-only polls. Never infer a loop from
// elapsed time, a long wait, a pending call, or an unchanged list with children.
const ROOT_POLL_LIMIT = 8;
const MAX_MICRO_SLEEP_MS = 100;
const MAX_TAIL_ITEMS = 64;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parseRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.length > 1024) return undefined;
  try { return record(JSON.parse(value)); } catch { return undefined; }
}

export function hasCodexRootPollLoop(input: unknown): boolean {
  if (!Array.isArray(input)) return false;
  let polls = 0;
  const ids = new Set<string>();
  let pendingResult: Record<string, unknown> | undefined;
  // Look only at the unbroken tail. User/assistant messages, other tools and
  // unknown item types are progress or a boundary, never part of this pattern.
  for (let i = input.length - 1; i >= Math.max(0, input.length - MAX_TAIL_ITEMS); i--) {
    const item = record(input[i]);
    if (item?.type === 'reasoning') continue;
    if (item?.type === 'function_call_output' && !pendingResult) {
      pendingResult = item;
      continue;
    }
    if (item?.type !== 'function_call' || !pendingResult || typeof item.call_id !== 'string'
      || !item.call_id || item.call_id !== pendingResult.call_id || ids.has(item.call_id)) return false;
    ids.add(item.call_id);
    const result = pendingResult.output;
    pendingResult = undefined;
    const args = parseRecord(item.arguments);
    if (!args) return false;
    if (item.namespace === 'clock' && item.name === 'sleep') {
      const duration = args.duration_ms;
      if (typeof duration !== 'number' || duration < 0 || duration > MAX_MICRO_SLEEP_MS
        || typeof result !== 'string' || result.length > 128 || !result.endsWith('\nSleep completed.')) return false;
      continue;
    }
    if (item.namespace !== 'collaboration' || item.name !== 'list_agents' || Object.keys(args).length) return false;
    const agents = parseRecord(result)?.agents;
    if (!Array.isArray(agents) || agents.length !== 1) return false;
    const root = record(agents[0]);
    if (root?.agent_name !== '/root' || root.agent_status !== 'running') return false;
    if (++polls >= ROOT_POLL_LIMIT) return true;
  }
  return false;
}
