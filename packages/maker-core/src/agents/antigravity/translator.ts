/**
 * ACP `session/update` & prompt result → Umeda `AgentEvent` translator.
 *
 * Aligns event payload shapes with Codex / Pi translators so the renderer and
 * persistence pipeline consume Antigravity turns without engine-specific forks.
 */

import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  InteractionDecision,
  UsageSnapshot,
} from '../../types/events.js';
import type { Effort } from '../../types/common.js';
import type { ModelDescriptor } from '../../types/capabilities.js';
import type {
  AcpConfigOptionGroup,
  AcpConfigOptionValue,
  AcpContentBlock,
  AcpModelInfo,
  AcpPermissionOption,
  AcpRequestPermissionResult,
  AcpSessionConfigOption,
  AcpSessionPromptResult,
  AcpSessionUpdate,
  AcpToolCallContentItem,
  AcpToolCallUpdatePayload,
  AcpUsage,
} from './acp-types.js';

interface ActiveToolCall {
  id: string;
  name: string;
  title?: string;
  input: Record<string, unknown>;
  emittedStart: boolean;
  emittedResult: boolean;
}

export interface AcpTranslatorState {
  contextWindow: number;
  tokenUsage: number;
  contextTokens: number;
  costUsd: number;
  turnOutputTokens: number;
  currentText: string;
  activeThinkingBlockId: string | null;
  thinkingStartedAt: number;
  thinkingSeq: number;
  thinkingIdPrefix: string;
  toolCalls: Map<string, ActiveToolCall>;
  currentModeId: string | null;
}

export function createAcpTranslatorState(contextWindow = 1_000_000): AcpTranslatorState {
  return {
    contextWindow,
    tokenUsage: 0,
    contextTokens: 0,
    costUsd: 0,
    turnOutputTokens: 0,
    currentText: '',
    activeThinkingBlockId: null,
    thinkingStartedAt: 0,
    thinkingSeq: 0,
    thinkingIdPrefix: `agy-think-${randomUUID().slice(0, 8)}`,
    toolCalls: new Map(),
    currentModeId: null,
  };
}

export function resetTranslatorTurn(state: AcpTranslatorState): void {
  state.currentText = '';
  state.turnOutputTokens = 0;
  state.activeThinkingBlockId = null;
  state.thinkingStartedAt = 0;
  state.toolCalls.clear();
}

export function snapshotTranslatorUsage(state: AcpTranslatorState): UsageSnapshot {
  return {
    tokenUsage: state.tokenUsage,
    contextTokens: state.contextTokens,
    contextWindow: state.contextWindow,
    costUsd: state.costUsd,
    ...(state.turnOutputTokens > 0 ? { outputTokens: state.turnOutputTokens } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw: value };
    }
    return { raw: value };
  }
  return {};
}

function extractTextFromContentBlock(block: AcpContentBlock | undefined): string {
  if (!block || typeof block !== 'object') return '';
  if (block.type === 'text' && typeof block.text === 'string') return block.text;
  if (block.type === 'resource' && block.resource && typeof block.resource.text === 'string') {
    return block.resource.text;
  }
  if (block.type === 'resource_link' && typeof block.uri === 'string') {
    return `[${block.name || block.uri}](${block.uri})`;
  }
  return '';
}

function extractToolOutputText(
  content?: AcpToolCallContentItem[] | null,
  rawOutput?: unknown,
): string {
  const parts: string[] = [];
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'content' && item.content) {
        const text = extractTextFromContentBlock(item.content);
        if (text) parts.push(text);
      } else if (item.type === 'diff') {
        const header = item.path ? `Diff (${item.path}):` : 'Diff:';
        const body = typeof item.newText === 'string' ? item.newText : '';
        parts.push(body ? `${header}\n${body}` : header);
      } else if (item.type === 'terminal' && item.terminalId) {
        parts.push(`[terminal:${item.terminalId}]`);
      }
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (typeof rawOutput === 'string') return rawOutput;
  if (rawOutput !== undefined && rawOutput !== null) {
    try {
      return JSON.stringify(rawOutput, null, 2);
    } catch {
      return String(rawOutput);
    }
  }
  return '';
}

function summarizeToolResult(text: string, isError: boolean): string {
  const trimmed = text.trim();
  if (!trimmed) return isError ? 'Tool failed' : 'Done';
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
}

export function normalizeToolName(update: Pick<AcpToolCallUpdatePayload, 'title' | 'kind'>): string {
  if (typeof update.title === 'string' && update.title.trim().length > 0) {
    return update.title.trim();
  }
  if (typeof update.kind === 'string' && update.kind.trim().length > 0) {
    return update.kind.trim();
  }
  return 'tool';
}

function closeActiveThinking(state: AcpTranslatorState, out: AgentEvent[]): void {
  if (!state.activeThinkingBlockId) return;
  const blockId = state.activeThinkingBlockId;
  const durationMs = state.thinkingStartedAt > 0 ? Math.max(0, Date.now() - state.thinkingStartedAt) : 0;
  state.activeThinkingBlockId = null;
  state.thinkingStartedAt = 0;
  out.push({
    type: 'thinking',
    source: 'antigravity',
    data: {
      stage: 'end',
      blockId,
      text: '',
      durationMs,
    },
  });
}

function applyUsage(state: AcpTranslatorState, usage: AcpUsage | null | undefined): boolean {
  if (!usage || typeof usage !== 'object') return false;
  const input = Number(usage.inputTokens ?? usage.input_tokens ?? 0) || 0;
  const output = Number(usage.outputTokens ?? usage.output_tokens ?? 0) || 0;
  const cachedRead = Number(usage.cachedReadTokens ?? usage.cached_read_tokens ?? 0) || 0;
  const cachedWrite = Number(usage.cachedWriteTokens ?? usage.cached_write_tokens ?? 0) || 0;
  const total = Number(usage.totalTokens ?? usage.total_tokens ?? 0) || (input + output);
  if (input <= 0 && output <= 0 && total <= 0 && cachedRead <= 0) return false;
  state.turnOutputTokens += output;
  state.tokenUsage += total;
  if (input + cachedRead + cachedWrite > 0) {
    state.contextTokens = input + cachedRead + cachedWrite;
  }
  return true;
}

export function translateAcpSessionUpdate(
  state: AcpTranslatorState,
  update: AcpSessionUpdate,
): AgentEvent[] {
  const out: AgentEvent[] = [];
  const kind = update.sessionUpdate;

  if (kind === 'agent_thought_chunk') {
    const text = extractTextFromContentBlock(update.content as AcpContentBlock | undefined);
    if (!text) return out;
    if (!state.activeThinkingBlockId) {
      const blockId = `${state.thinkingIdPrefix}-${++state.thinkingSeq}`;
      const startedAt = Date.now();
      state.activeThinkingBlockId = blockId;
      state.thinkingStartedAt = startedAt;
      out.push({
        type: 'thinking',
        source: 'antigravity',
        data: { stage: 'start', blockId, text: '', startedAt },
      });
    }
    out.push({
      type: 'thinking',
      source: 'antigravity',
      data: {
        stage: 'delta',
        blockId: state.activeThinkingBlockId,
        text,
      },
    });
    return out;
  }

  if (kind === 'agent_message_chunk') {
    closeActiveThinking(state, out);
    const text = extractTextFromContentBlock(update.content as AcpContentBlock | undefined);
    if (!text) return out;
    state.currentText += text;
    out.push({
      type: 'text',
      source: 'antigravity',
      data: { text, isFinal: false },
    });
    return out;
  }

  if (kind === 'tool_call' || kind === 'tool_call_update') {
    closeActiveThinking(state, out);
    const toolCallId = typeof update.toolCallId === 'string' && update.toolCallId.length > 0
      ? update.toolCallId
      : `agy-tool-${randomUUID().slice(0, 8)}`;

    let entry = state.toolCalls.get(toolCallId);
    const nextInput = update.rawInput !== undefined ? asRecord(update.rawInput) : undefined;
    const locations = Array.isArray(update.locations) && update.locations.length > 0
      ? update.locations
      : undefined;

    if (!entry) {
      const input: Record<string, unknown> = {
        ...(nextInput ?? {}),
        ...(locations && !nextInput?.path ? { path: locations[0]!.path } : {}),
      };
      entry = {
        id: toolCallId,
        name: normalizeToolName(update as AcpToolCallUpdatePayload),
        title: typeof update.title === 'string' ? update.title : undefined,
        input,
        emittedStart: false,
        emittedResult: false,
      };
      state.toolCalls.set(toolCallId, entry);
    } else {
      if (typeof update.title === 'string' && update.title.trim().length > 0) {
        entry.name = update.title.trim();
        entry.title = update.title.trim();
      }
      if (nextInput && Object.keys(nextInput).length > 0) {
        entry.input = { ...entry.input, ...nextInput };
      }
      if (locations && !entry.input.path) {
        entry.input = { ...entry.input, path: locations[0]!.path };
      }
    }

    if (!entry.emittedStart) {
      entry.emittedStart = true;
      out.push({
        type: 'tool_use',
        source: 'antigravity',
        data: {
          toolUseId: entry.id,
          toolName: entry.name,
          input: entry.input,
        },
      });
    }

    const status = update.status;
    if ((status === 'completed' || status === 'failed') && !entry.emittedResult) {
      entry.emittedResult = true;
      const isError = status === 'failed';
      const fullText = extractToolOutputText(
        Array.isArray(update.content) ? (update.content as AcpToolCallContentItem[]) : null,
        update.rawOutput,
      );
      out.push({
        type: 'tool_result_full',
        source: 'antigravity',
        data: {
          toolUseId: entry.id,
          fullText,
          isError,
        },
      });
      out.push({
        type: 'tool_result',
        source: 'antigravity',
        data: {
          summary: summarizeToolResult(fullText, isError),
          toolUseIds: [entry.id],
        },
      });
    }
    return out;
  }

  if (kind === 'current_mode_update' && typeof update.currentModeId === 'string') {
    const prevPlan = state.currentModeId === 'plan';
    const nextPlan = update.currentModeId === 'plan';
    state.currentModeId = update.currentModeId;
    if (prevPlan !== nextPlan) {
      out.push({
        type: 'plan_mode_changed',
        source: 'antigravity',
        data: { enabled: nextPlan },
      });
    }
    return out;
  }

  if (kind === 'usage_update') {
    if (typeof update.used === 'number' && Number.isFinite(update.used) && update.used >= 0) {
      state.contextTokens = update.used;
    }
    if (typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0) {
      state.contextWindow = update.size;
    }
    if (update.cost && typeof update.cost.amount === 'number' && Number.isFinite(update.cost.amount)) {
      state.costUsd = update.cost.amount;
    }
    applyUsage(state, update.usage);
    out.push({
      type: 'status',
      source: 'antigravity',
      data: {
        status: 'Working…',
        isRunning: true,
        ...snapshotTranslatorUsage(state),
      },
    });
    return out;
  }

  return out;
}

export function translateAcpTurnCompleted(
  state: AcpTranslatorState,
  result: AcpSessionPromptResult,
): AgentEvent[] {
  const out: AgentEvent[] = [];
  closeActiveThinking(state, out);
  applyUsage(state, result.usage);

  if (state.currentText.length > 0) {
    out.push({
      type: 'text',
      source: 'antigravity',
      data: { text: state.currentText, isFinal: true },
    });
  }

  const usage = snapshotTranslatorUsage(state);
  out.push({
    type: 'status',
    source: 'antigravity',
    data: {
      status: 'Idle',
      isRunning: false,
      ...usage,
    },
  });

  const cancelled = result.stopReason === 'cancelled';
  out.push({
    type: 'done',
    source: 'antigravity',
    data: {
      type: 'antigravity/turn_completed',
      status: cancelled ? 'cancelled' : 'completed',
      stopReason: result.stopReason,
      result: state.currentText,
      usage,
    },
  });

  return out;
}

export function selectAcpPermissionOutcome(
  options: readonly AcpPermissionOption[],
  decision: Extract<InteractionDecision, { kind: 'permission' }>,
  requestsSessionApproval: boolean,
): AcpRequestPermissionResult {
  if (decision.behavior === 'allow') {
    const preferredKinds = requestsSessionApproval
      ? ['allow_always', 'allow_once']
      : ['allow_once', 'allow_always'];
    for (const kind of preferredKinds) {
      const match = options.find((opt) => opt.kind === kind);
      if (match) return { outcome: { outcome: 'selected', optionId: match.optionId } };
    }
    const fallback = options.find((opt) => opt.kind.startsWith('allow'));
    if (fallback) return { outcome: { outcome: 'selected', optionId: fallback.optionId } };
    return { outcome: { outcome: 'cancelled' } };
  }

  for (const kind of ['reject_once', 'reject_always']) {
    const match = options.find((opt) => opt.kind === kind);
    if (match) return { outcome: { outcome: 'selected', optionId: match.optionId } };
  }
  const fallbackReject = options.find((opt) => opt.kind.startsWith('reject'));
  if (fallbackReject) return { outcome: { outcome: 'selected', optionId: fallbackReject.optionId } };
  return { outcome: { outcome: 'cancelled' } };
}

export function flattenConfigOptionValues(
  option: AcpSessionConfigOption | undefined,
): AcpConfigOptionValue[] {
  if (!option || !Array.isArray(option.options)) return [];
  const values: AcpConfigOptionValue[] = [];
  for (const entry of option.options) {
    if (!entry || typeof entry !== 'object') continue;
    if ('options' in entry && Array.isArray((entry as AcpConfigOptionGroup).options)) {
      values.push(...(entry as AcpConfigOptionGroup).options);
    } else if ('value' in entry && typeof (entry as AcpConfigOptionValue).value === 'string') {
      values.push(entry as AcpConfigOptionValue);
    }
  }
  return values;
}

const KNOWN_EFFORTS = new Set<Effort>(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

export function normalizeAcpEffortId(raw: string): Effort | null {
  const lower = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (lower === 'minimal' || lower === 'min') return 'minimal';
  if (lower === 'low') return 'low';
  if (lower === 'medium' || lower === 'med') return 'medium';
  if (lower === 'high') return 'high';
  if (lower === 'xhigh' || lower === 'extra' || lower === 'extrahigh') return 'xhigh';
  if (lower === 'max' || lower === 'maximum') return 'max';
  if (lower === 'ultra') return 'ultra';
  if (KNOWN_EFFORTS.has(lower as Effort)) return lower as Effort;
  return null;
}

export function extractAcpModelsFromSession(input: {
  models?: { currentModelId?: string; availableModels?: AcpModelInfo[] } | null;
  configOptions?: AcpSessionConfigOption[] | null;
}): {
  models: ModelDescriptor[];
  currentModelId: string | null;
  effortOptionId: string | null;
  effortValueByEffort: Map<Effort, string>;
  modelOptionId: string | null;
} {
  const configOptions = input.configOptions ?? [];
  const effortOpt = configOptions.find((opt) => {
    const cat = (opt.category ?? '').toLowerCase();
    const id = opt.id.toLowerCase();
    return cat === 'thought_level' || cat === 'reasoning_effort' || id.includes('thought') || id.includes('thinking') || id.includes('effort');
  });
  const effortValueByEffort = new Map<Effort, string>();
  const efforts: Effort[] = [];
  const effortDisplayNames: Partial<Record<Effort, string>> = {};
  let defaultEffort: Effort | null = null;

  if (effortOpt) {
    for (const val of flattenConfigOptionValues(effortOpt)) {
      const normalized = normalizeAcpEffortId(val.value) ?? normalizeAcpEffortId(val.name);
      if (!normalized || effortValueByEffort.has(normalized)) continue;
      effortValueByEffort.set(normalized, val.value);
      efforts.push(normalized);
      if (val.name) effortDisplayNames[normalized] = val.name;
    }
    const curNorm = normalizeAcpEffortId(effortOpt.currentValue);
    defaultEffort = curNorm && effortValueByEffort.has(curNorm) ? curNorm : (efforts[0] ?? null);
  }

  const modelOpt = configOptions.find(
    (opt) => (opt.category ?? '').toLowerCase() === 'model' || opt.id.toLowerCase() === 'model',
  );

  const descriptors: ModelDescriptor[] = [];
  const seen = new Set<string>();
  const rawAvailableModels = Array.isArray(input.models?.availableModels) ? input.models.availableModels : [];
  const currentModelId = modelOpt?.currentValue ?? input.models?.currentModelId ?? null;

  const inferGroup = (id: string): string => {
    const lower = id.toLowerCase();
    if (lower.startsWith('claude-') || lower.includes('/claude-')) return 'anthropic';
    if (lower.startsWith('gpt-') || lower.includes('/gpt-')) return 'gpt';
    return 'google';
  };

  /**
   * When `agy acp` exposes both decoupled `configOptions[category='model']` (e.g. `gemini-4-neon`)
   * and Cartesian-expanded `models.availableModels` (e.g. `gemini-4-neon-low`, `gemini-4-neon-xhigh`),
   * derive each model's exact supported effort tiers from the expanded IDs.
   */
  const inferPerModelEfforts = (baseId: string): Effort[] => {
    if (rawAvailableModels.length === 0) return [...efforts];
    const prefix = `${baseId}-`;
    const matched: Effort[] = [];
    for (const item of rawAvailableModels) {
      if (item.modelId === baseId) {
        // Exact match without effort suffix (e.g. Orchestrator models)
        continue;
      }
      if (!item.modelId.startsWith(prefix)) continue;
      const suffix = item.modelId.slice(prefix.length);
      const norm = normalizeAcpEffortId(suffix);
      if (norm && !matched.includes(norm)) matched.push(norm);
    }
    if (matched.length > 0) {
      const order: Effort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
      return order.filter((e) => matched.includes(e));
    }
    // If the exact baseId appears in availableModels with no effort-suffixed siblings, it has no effort knob.
    if (rawAvailableModels.some((item) => item.modelId === baseId)) {
      return [];
    }
    return [...efforts];
  };

  const pushModel = (
    id: string,
    name: string,
    description: string | null | undefined,
    modelEfforts: Effort[],
    index: number,
  ) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const resolvedDefaultEffort =
      modelEfforts.length === 0
        ? null
        : defaultEffort && modelEfforts.includes(defaultEffort)
          ? defaultEffort
          : modelEfforts.includes('high')
            ? 'high'
            : modelEfforts[0]!;
    descriptors.push({
      id,
      displayName: name || id,
      ...(description ? { description } : {}),
      contextWindow: 1_048_576,
      efforts: modelEfforts,
      ...(Object.keys(effortDisplayNames).length > 0 ? { effortDisplayNames } : {}),
      defaultEffort: resolvedDefaultEffort,
      effortsUnknown: modelEfforts.length === 0 && rawAvailableModels.length === 0 && efforts.length === 0,
      group: inferGroup(id),
      sortOrder: index + 1,
      defaultEnabled: true,
      ...(currentModelId && id === currentModelId ? { newSessionDefault: ['antigravity'] } : {}),
      supportsImageInput: true,
    });
  };

  // Prefer decoupled `configOptions[category='model']` so effort stays orthogonal to model selection.
  if (modelOpt) {
    flattenConfigOptionValues(modelOpt).forEach((v, i) => {
      pushModel(v.value, v.name, v.description, inferPerModelEfforts(v.value), i);
    });
  } else if (rawAvailableModels.length > 0) {
    rawAvailableModels.forEach((m, i) => {
      pushModel(m.modelId, m.name, m.description, [...efforts], i);
    });
  }

  return {
    models: descriptors,
    currentModelId,
    effortOptionId: effortOpt?.id ?? null,
    effortValueByEffort,
    modelOptionId: modelOpt?.id ?? null,
  };
}
