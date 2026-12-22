/**
 * antigravityUsage — Antigravity CLI (`agy usage --json`) 账号配额的共享类型与纯函数。
 *
 * `agy usage --json` 返回按模型组共享的配额桶（例如 Gemini Models / Claude and GPT models），
 * 每个组内有 5 小时窗口 (`window: '5h'`) 与周窗口 (`window: 'weekly'`)，字段为
 * `remaining_fraction` (0..1) 与可选的 `reset_time` (ISO8601 UTC)。
 *
 * 解析完全 fail-safe：缺失/畸形字段跳过，完全解析不出有效配额桶时返回 null。
 */

export interface AntigravityUsageBucket {
  id: string;
  name: string;
  /** 上游窗口类型，例如 `'5h'` / `'weekly'`。 */
  window: string;
  /** 0..100 已用百分比，由 `(1 - remaining_fraction) * 100` 推导。 */
  usedPercent: number;
  /** 窗口重置时间戳（epoch 秒）；未消耗的满额桶可能省略。 */
  resetsAt: number | null;
}

export interface AntigravityUsageGroup {
  name: string;
  description?: string | null;
  /** 从 `Models within this group: ...` 提取的模型展示名，用于模型→配额组匹配。 */
  models: string[];
  buckets: AntigravityUsageBucket[];
}

export interface AntigravitySubscriptionUsageSnapshot {
  tierName?: string | null;
  groups: AntigravityUsageGroup[];
  source: 'agy-cli';
  updatedAt: number;
}

const WINDOW_ALERT_UTILIZATION_PERCENT = 90;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toFiniteNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function clampPercent(v: number): number {
  return Math.min(100, Math.max(0, v));
}

function toOptionalString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function toEpochSeconds(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return Math.floor(v > 1e12 ? v / 1000 : v);
  }
  if (typeof v === 'string' && v.trim().length > 0) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return null;
}

function parseGroupModelsFromDescription(description: string | null): string[] {
  if (!description) return [];
  const match = description.match(/models?\s+within\s+this\s+group\s*:\s*(.+)$/i);
  const rawList = match ? match[1] : null;
  if (!rawList) return [];
  return rawList
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseBucket(raw: unknown): AntigravityUsageBucket | null {
  if (!isPlainObject(raw)) return null;
  const id = toOptionalString(raw.id);
  const name = toOptionalString(raw.name) ?? id;
  const window = toOptionalString(raw.window) ?? '';
  if (!id || !name) return null;

  let usedPercent: number | null = null;
  const remainingFraction = toFiniteNumber(raw.remaining_fraction ?? raw.remainingFraction);
  if (remainingFraction !== null) {
    const normalizedRemaining = remainingFraction > 1 && remainingFraction <= 100
      ? remainingFraction / 100
      : remainingFraction;
    usedPercent = clampPercent((1 - normalizedRemaining) * 100);
  } else {
    const rawUsed = toFiniteNumber(raw.used_percent ?? raw.usedPercent ?? raw.utilization);
    if (rawUsed !== null) {
      usedPercent = clampPercent(rawUsed <= 1 ? rawUsed * 100 : rawUsed);
    }
  }
  if (usedPercent === null) return null;

  return {
    id,
    name,
    window: window || (id.toLowerCase().includes('5h') ? '5h' : id.toLowerCase().includes('week') ? 'weekly' : 'other'),
    usedPercent,
    resetsAt: toEpochSeconds(raw.reset_time ?? raw.resetTime ?? raw.resetsAt),
  };
}

/**
 * 解析 `agy usage --json` 的 stdout 文本或已解析对象。
 * 支持顶层 `{ status: 'SUCCESS', command: { name: 'usage', data: { groups } } }`
 * 以及直接传入 `{ groups }`。解析不出有效配额桶时返回 null。
 */
export function parseAgyUsageJson(
  raw: unknown,
  nowMs: number,
  meta?: { tierName?: string | null },
): AntigravitySubscriptionUsageSnapshot | null {
  let root: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      root = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(root)) return null;

  if (typeof root.status === 'string' && root.status.toUpperCase() !== 'SUCCESS') {
    return null;
  }

  let dataNode: Record<string, unknown> = root;
  if (isPlainObject(root.command) && isPlainObject(root.command.data)) {
    dataNode = root.command.data;
  } else if (isPlainObject(root.data)) {
    dataNode = root.data;
  }

  const rawGroups = Array.isArray(dataNode.groups) ? dataNode.groups : [];
  const groups: AntigravityUsageGroup[] = [];
  for (const rawGroup of rawGroups) {
    if (!isPlainObject(rawGroup)) continue;
    const name = toOptionalString(rawGroup.name);
    if (!name) continue;
    const rawBuckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    const buckets: AntigravityUsageBucket[] = [];
    for (const rawBucket of rawBuckets) {
      const bucket = parseBucket(rawBucket);
      if (bucket) buckets.push(bucket);
    }
    if (buckets.length === 0) continue;
    const description = toOptionalString(rawGroup.description);
    groups.push({
      name,
      ...(description ? { description } : {}),
      models: parseGroupModelsFromDescription(description),
      buckets,
    });
  }

  if (groups.length === 0) return null;
  const tierName = toOptionalString(meta?.tierName ?? dataNode.tierName ?? dataNode.plan);
  return {
    ...(tierName ? { tierName } : {}),
    groups,
    source: 'agy-cli',
    updatedAt: nowMs,
  };
}

export function isAntigravitySubscriptionUsageSnapshot(
  value: unknown,
): value is AntigravitySubscriptionUsageSnapshot {
  if (!isPlainObject(value)) return false;
  if (!Array.isArray(value.groups) || value.groups.length === 0) return false;
  return value.groups.every(
    (g) => isPlainObject(g) && typeof g.name === 'string' && Array.isArray(g.buckets),
  );
}

export function selectAntigravityGroupWindows(group: AntigravityUsageGroup | null | undefined): {
  fiveHour: AntigravityUsageBucket | null;
  weekly: AntigravityUsageBucket | null;
  others: AntigravityUsageBucket[];
} {
  if (!group || !Array.isArray(group.buckets)) {
    return { fiveHour: null, weekly: null, others: [] };
  }
  let fiveHour: AntigravityUsageBucket | null = null;
  let weekly: AntigravityUsageBucket | null = null;
  const others: AntigravityUsageBucket[] = [];
  for (const bucket of group.buckets) {
    const win = bucket.window.toLowerCase();
    const id = bucket.id.toLowerCase();
    if (!fiveHour && (win === '5h' || win === 'five_hour' || id.endsWith('-5h'))) {
      fiveHour = bucket;
    } else if (!weekly && (win === 'weekly' || win === '7d' || id.endsWith('-weekly'))) {
      weekly = bucket;
    } else {
      others.push(bucket);
    }
  }
  return { fiveHour, weekly, others };
}

function normalizeModelLookup(modelId: string): string {
  return modelId
    .trim()
    .toLowerCase()
    .replace(/^antigravity\//, '')
    .replace(/-(minimal|low|medium|high|xhigh|max|ultra)$/, '');
}

function tokenizeModelName(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * 为当前模型匹配所属的 Antigravity 共享配额组。
 * 例如 `claude-opus-5-5` / `gpt-*` 命中 "Claude and GPT models"，
 * `gemini-4-neon` / `gemini-pro-orchestrator-*` 命中 "Gemini Models"。
 */
export function matchAntigravityGroupForModel(
  snapshot: AntigravitySubscriptionUsageSnapshot | null | undefined,
  modelId: string | null | undefined,
): AntigravityUsageGroup | null {
  if (!snapshot || !Array.isArray(snapshot.groups) || snapshot.groups.length === 0) return null;
  if (!modelId || !modelId.trim()) return snapshot.groups[0] ?? null;

  const normalized = normalizeModelLookup(modelId);
  const idTokens = new Set(tokenizeModelName(normalized));

  // 1. 优先按 group.models 里的模型展示名做 token 覆盖匹配（例如 "Claude Opus 5.5" vs "claude-opus-5-5"）
  let bestGroup: AntigravityUsageGroup | null = null;
  let bestScore = 0;
  for (const group of snapshot.groups) {
    for (const modelName of group.models ?? []) {
      const nameTokens = tokenizeModelName(modelName);
      if (nameTokens.length === 0) continue;
      let hits = 0;
      for (const token of nameTokens) {
        if (idTokens.has(token)) hits += 1;
      }
      // 要求至少匹配 2 个有区分度的词，或全词命中
      const score = hits === nameTokens.length ? hits * 2 : hits >= 2 ? hits : 0;
      if (score > bestScore) {
        bestScore = score;
        bestGroup = group;
      }
    }
  }
  if (bestGroup) return bestGroup;

  // 2. 按模型家族归属匹配组名 / bucket id 前缀
  const isThirdParty =
    normalized.includes('claude') ||
    normalized.includes('gpt') ||
    /(?:^|\/)o[1-9](?:-|$)/.test(normalized);
  if (isThirdParty) {
    const matched = snapshot.groups.find((group) => {
      const nameLower = group.name.toLowerCase();
      return (
        nameLower.includes('claude') ||
        nameLower.includes('gpt') ||
        group.buckets.some((b) => b.id.toLowerCase().startsWith('3p-'))
      );
    });
    if (matched) return matched;
  }

  const isGemini = normalized.includes('gemini') || normalized.includes('orchestrator');
  if (isGemini) {
    const matched = snapshot.groups.find((group) => {
      const nameLower = group.name.toLowerCase();
      return (
        nameLower.includes('gemini') ||
        group.buckets.some((b) => b.id.toLowerCase().startsWith('gemini-'))
      );
    });
    if (matched) return matched;
  }

  return snapshot.groups[0] ?? null;
}

/**
 * 为供应商级周配额徽标挑选代表性的周窗口：
 *   - 传了 modelId → 该模型所属组的周窗口；
 *   - 未传 modelId → 所有组中已用比例最高（剩余最少）的周窗口（相同则优先第一个组）。
 */
export function primaryAntigravityWeeklyBucket(
  snapshot: AntigravitySubscriptionUsageSnapshot | null | undefined,
  modelId?: string | null,
): { group: AntigravityUsageGroup; bucket: AntigravityUsageBucket } | null {
  if (!snapshot || !Array.isArray(snapshot.groups) || snapshot.groups.length === 0) return null;
  if (modelId) {
    const group = matchAntigravityGroupForModel(snapshot, modelId);
    const { weekly } = selectAntigravityGroupWindows(group);
    return group && weekly ? { group, bucket: weekly } : null;
  }
  let selected: { group: AntigravityUsageGroup; bucket: AntigravityUsageBucket } | null = null;
  for (const group of snapshot.groups) {
    const { weekly } = selectAntigravityGroupWindows(group);
    if (!weekly || !Number.isFinite(weekly.usedPercent)) continue;
    if (!selected || weekly.usedPercent > selected.bucket.usedPercent) {
      selected = { group, bucket: weekly };
    }
  }
  return selected;
}

export function isAntigravityBucketAlerting(
  bucket: AntigravityUsageBucket | null | undefined,
): boolean {
  if (!bucket) return false;
  return Number.isFinite(bucket.usedPercent) && clampPercent(bucket.usedPercent) >= WINDOW_ALERT_UTILIZATION_PERCENT;
}

export function isAntigravitySubscriptionAlerting(
  snapshot: AntigravitySubscriptionUsageSnapshot | null | undefined,
  modelId: string | null | undefined,
): boolean {
  const group = matchAntigravityGroupForModel(snapshot, modelId);
  if (!group) return false;
  return group.buckets.some((bucket) => isAntigravityBucketAlerting(bucket));
}
