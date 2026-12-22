/**
 * 测试价值
 * - 生产入口与可观察结果：验证 `parseAgyUsageJson`、`matchAntigravityGroupForModel`、
 *   `primaryAntigravityWeeklyBucket`、`isAntigravitySubscriptionAlerting`、`buildAntigravityUsageCard`
 *   及 `createAntigravitySubscriptionUsageReader` 在真实 `agy usage --json` 载荷下的解析、分组匹配、
 *   节流/手动刷新/退避/登出清缓存行为。
 * - Bug／规则依据：Antigravity CLI 此前未接入配额解析与展示链路，导致 Umeda 中看不到 agy 配额。
 * - 现有覆盖缺口：此前无任何 Antigravity 配额解析与 reader 测试。
 * - 最小失败输入：真实 `agy usage --json` 多模型组样本、缺 reset_time 桶、非 SUCCESS 错误输出及 reader 并发/退避分支。
 * - tier：unit（纯函数 + 内存依赖注入，无真实子进程或真实等待）。
 */

import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';

import {
  isAntigravitySubscriptionAlerting,
  matchAntigravityGroupForModel,
  parseAgyUsageJson,
  primaryAntigravityWeeklyBucket,
} from '../../../shared/antigravityUsage.js';
import { buildAntigravityUsageCard } from '../../../renderer/components/status/usageCardModel';
import { createAntigravitySubscriptionUsageReader } from '../antigravitySubscriptionUsageRefresh.js';
import {
  parseAgyGenMetadataBlob,
  parseAgyStepCreatedAtSeconds,
} from '../antigravitySessionUsageBackfill.js';

const NOW_MS = Date.parse('2026-12-22T04:00:00Z');

const REAL_AGY_USAGE_JSON = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      description: 'The fraction of your quota remaining. Models are grouped based on shared quota limits.',
      groups: [
        {
          name: 'Gemini Models',
          description:
            'Models within this group: Gemini Neon, Gemini Carbon, Gemini Helium, Gemini Hydrogen, Orchestrator (Neon), Orchestrator (Carbon)',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.945,
              reset_time: '2026-12-28T08:28:59Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.955,
              reset_time: '2026-12-22T07:51:33Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.08,
              reset_time: '2026-12-22T06:00:00Z',
            },
          ],
        },
      ],
    },
  },
});

describe('antigravityUsage parser & matcher', () => {
  it('parses agy usage --json groups, remaining fractions, optional reset_time, and model group matching', () => {
    const snapshot = parseAgyUsageJson(REAL_AGY_USAGE_JSON, NOW_MS, { tierName: 'Google AI Ultra' });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.tierName).toBe('Google AI Ultra');
    expect(snapshot?.groups).toHaveLength(2);
    expect(snapshot?.groups[0]?.models).toContain('Gemini Neon');
    expect(snapshot?.groups[1]?.models).toEqual(['Claude Opus 5.5', 'Claude Sonnet 5.5']);

    const geminiGroup = matchAntigravityGroupForModel(snapshot, 'gemini-4-neon-high');
    expect(geminiGroup?.name).toBe('Gemini Models');
    expect(geminiGroup?.buckets[0]?.usedPercent).toBeCloseTo(5.5, 4);
    expect(geminiGroup?.buckets[0]?.resetsAt).toBe(Math.floor(Date.parse('2026-12-28T08:28:59Z') / 1000));

    const claudeGroup = matchAntigravityGroupForModel(snapshot, 'claude-opus-5-5');
    expect(claudeGroup?.name).toBe('Claude and GPT models');
    expect(claudeGroup?.buckets[0]?.resetsAt).toBeNull();

    // Provider-level primary weekly picks the group with the highest usedPercent (Gemini 5.5% > 3p 0%).
    expect(primaryAntigravityWeeklyBucket(snapshot)?.group.name).toBe('Gemini Models');

    // Alerting is scoped to the active model's group (3p-5h is 92% used -> alerts for Claude, not Gemini).
    expect(isAntigravitySubscriptionAlerting(snapshot, 'gemini-4-neon')).toBe(false);
    expect(isAntigravitySubscriptionAlerting(snapshot, 'claude-sonnet-5-5')).toBe(true);

    // Non-SUCCESS or malformed input fails safely to null.
    expect(parseAgyUsageJson('{"status":"ERROR"}', NOW_MS)).toBeNull();
    expect(parseAgyUsageJson('not json', NOW_MS)).toBeNull();
  });

  it('orders the active model group first in buildAntigravityUsageCard', () => {
    const snapshot = parseAgyUsageJson(REAL_AGY_USAGE_JSON, NOW_MS, { tierName: 'Google AI Ultra' });
    const t = ((key: string) => key) as unknown as TFunction;
    const card = buildAntigravityUsageCard(snapshot, t, { modelId: 'claude-opus-5-5' });
    expect(card.title).toBe('Antigravity');
    expect(card.planLabel).toBe('Google AI Ultra');
    expect(card.windows.map((w) => w.title)).toEqual([
      'Claude and GPT · quotaCard.fiveHourLabel',
      'Claude and GPT · quotaCard.weeklyLabel',
      'Gemini · quotaCard.fiveHourLabel',
      'Gemini · quotaCard.weeklyLabel',
    ]);
    expect(card.windows[1]?.paceWindowMinutes).toBe(10_080);
  });
});

describe('createAntigravitySubscriptionUsageReader', () => {
  it('serves cached-first, throttles background refreshes, bypasses backoff on fresh read, and clears on disconnect', async () => {
    let connected = true;
    let clock = NOW_MS;
    let cached = parseAgyUsageJson(REAL_AGY_USAGE_JSON, NOW_MS - 60_000);
    let shouldFail = false;

    const fetchSnapshot = vi.fn(async () => {
      if (shouldFail) throw new Error('agy timeout');
      return parseAgyUsageJson(REAL_AGY_USAGE_JSON, clock)!;
    });
    const recordSnapshot = vi.fn(async (snap) => {
      cached = snap;
    });
    const clearSnapshot = vi.fn(async () => {
      cached = null;
    });
    const onRefreshError = vi.fn();

    const reader = createAntigravitySubscriptionUsageReader(
      {
        isConnected: () => connected,
        fetchSnapshot,
        recordSnapshot,
        clearSnapshot,
        readCachedSnapshot: async () => cached,
        now: () => clock,
        onRefreshError,
      },
      { throttleMs: 120_000, manualThrottleMs: 15_000, failureBackoffInitialMs: 60_000 },
    );

    // Cached-first returns existing snapshot immediately and triggers one background fetch.
    const first = await reader.read();
    expect(first?.updatedAt).toBe(NOW_MS - 60_000);
    await Promise.resolve();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    // Within throttle window, triggerRefresh is a no-op.
    clock += 30_000;
    reader.triggerRefresh();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    // After throttle expires, failure enters backoff.
    clock += 100_000;
    shouldFail = true;
    reader.triggerRefresh();
    await vi.waitFor(() => expect(onRefreshError).toHaveBeenCalledTimes(1));

    // Manual fresh read (after manualThrottleMs) bypasses backoff and refreshes immediately.
    clock += 20_000;
    shouldFail = false;
    const fresh = await reader.read({ fresh: true });
    expect(fetchSnapshot).toHaveBeenCalledTimes(3);
    expect(fresh?.updatedAt).toBe(clock);

    // Disconnect clears persisted cache.
    connected = false;
    await reader.syncForCredentialChange();
    expect(clearSnapshot).toHaveBeenCalledTimes(1);
    expect(await reader.read()).toBeNull();
  });
});

function encodeVarint(value: number): number[] {
  const bytes: number[] = [];
  let v = value;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v & 0x7f);
  return bytes;
}

function encodePbVarint(fieldNumber: number, value: number): Uint8Array {
  return Uint8Array.from([...encodeVarint(fieldNumber * 8), ...encodeVarint(value)]);
}

function encodePbBytes(fieldNumber: number, payload: Uint8Array | string): Uint8Array {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Uint8Array.from([...encodeVarint(fieldNumber * 8 + 2), ...encodeVarint(body.length), ...body]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe('antigravitySessionUsageBackfill protobuf parsers', () => {
  it('parses gen_metadata model, token usage breakdown, last_step_index, and step timestamp', () => {
    const usageMsg = concatBytes(
      encodePbVarint(1, 1532),
      encodePbVarint(2, 6380),
      encodePbVarint(3, 662),
      encodePbVarint(4, 120),
      encodePbVarint(5, 18585),
    );
    const kvMsg = concatBytes(encodePbBytes(1, 'last_step_index'), encodePbBytes(2, '4'));
    const genMsg = concatBytes(
      encodePbBytes(4, usageMsg),
      encodePbBytes(19, 'gemini-4-neon'),
      encodePbBytes(20, kvMsg),
    );
    const topMsg = encodePbBytes(1, genMsg);

    expect(parseAgyGenMetadataBlob(topMsg)).toEqual({
      model: 'gemini-4-neon',
      inputTokens: 6380,
      outputTokens: 662,
      cacheCreateTokens: 120,
      cacheReadTokens: 18585,
      lastStepIndex: 4,
    });

    const stepTs = Math.floor(Date.parse('2026-12-21T12:00:16Z') / 1000);
    const stepMeta = encodePbBytes(1, encodePbVarint(1, stepTs));
    expect(parseAgyStepCreatedAtSeconds(stepMeta)).toBe(stepTs);
    expect(parseAgyGenMetadataBlob(Uint8Array.from([0xff]))).toBeNull();
    expect(parseAgyStepCreatedAtSeconds(Uint8Array.from([0xff]))).toBeNull();
  });
});
