import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { RegionalMoney } from '../../shared/regionalMoney.js';
import { createLogger } from '../logger.js';
import { resolveBetterSqliteNativeBinding } from '../localDb/betterSqliteFactory.js';
import { getCurrentDbClientUserId, getDbClient } from '../localDb/client/current.js';
import { incrementDailyModelUsage } from '../localDb/dailyModelUsage.js';
import { incrementDailySessionUsage } from '../localDb/dailySessionUsage.js';
import { localDayKey } from '../localDb/dailySpend.js';
import { currentLedgerCurrency } from './ledgerCurrency.js';
import { normalizeModelIdForPricing } from './turnCostCalculator.js';

const log = createLogger('antigravitySessionUsageBackfill');

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;
const MIN_UNIX_SECONDS = 1_500_000_000;
const MAX_UNIX_SECONDS = 4_000_000_000;

export interface AgyGenMetadataUsage {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  lastStepIndex: number | null;
}

export interface AntigravityConversationDayModelUsage {
  day: string;
  tsMs: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}

export interface AntigravityConversationUsageSummary {
  byDayModel: AntigravityConversationDayModelUsage[];
  byDayTokens: Map<string, { tsMs: number; tokens: number }>;
  totalTokens: number;
  lastContextTokens: number;
}

interface ProtobufField {
  fieldNumber: number;
  wireType: number;
  varint?: number;
  bytes?: Uint8Array;
}

function readVarint(buf: Uint8Array, start: number): { value: number; next: number } | null {
  let result = 0;
  let multiplier = 1;
  let i = start;
  while (i < buf.length && i - start < 10) {
    const byte = buf[i]!;
    i += 1;
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return { value: result, next: i };
    }
    multiplier *= 128;
  }
  return null;
}

function decodeProtobufFields(buf: Uint8Array): ProtobufField[] | null {
  const fields: ProtobufField[] = [];
  let i = 0;
  while (i < buf.length) {
    const tag = readVarint(buf, i);
    if (!tag) return null;
    i = tag.next;
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;
    if (fieldNumber <= 0) return null;
    if (wireType === 0) {
      const val = readVarint(buf, i);
      if (!val) return null;
      i = val.next;
      fields.push({ fieldNumber, wireType, varint: val.value });
    } else if (wireType === 1) {
      if (i + 8 > buf.length) return null;
      i += 8;
      fields.push({ fieldNumber, wireType });
    } else if (wireType === 2) {
      const len = readVarint(buf, i);
      if (!len || len.value < 0 || len.next + len.value > buf.length) return null;
      const start = len.next;
      const end = start + len.value;
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(start, end) });
      i = end;
    } else if (wireType === 5) {
      if (i + 4 > buf.length) return null;
      i += 4;
      fields.push({ fieldNumber, wireType });
    } else {
      return null;
    }
  }
  return fields;
}

function decodeUtf8(bytes: Uint8Array | undefined): string {
  if (!bytes || bytes.length === 0) return '';
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}

function sanitizeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/**
 * 解析 `~/.gemini/antigravity-cli/conversations/<id>.db` 中 `gen_metadata.data` 的 protobuf 二进制：
 * - top field 1: GenerationMetadata
 *   - field 4: Usage (field 2 = inputTokens, field 3 = outputTokens, field 4 = cacheCreateTokens, field 5 = cacheReadTokens)
 *   - field 19: model string (e.g. `gemini-4-neon`)
 *   - field 20: repeated map<string,string> (`last_step_index` 对应 `steps.idx`)
 */
export function parseAgyGenMetadataBlob(buf: Uint8Array): AgyGenMetadataUsage | null {
  const top = decodeProtobufFields(buf);
  if (!top) return null;
  const genField = top.find((f) => f.fieldNumber === 1 && f.wireType === 2 && f.bytes);
  if (!genField?.bytes) return null;
  const gen = decodeProtobufFields(genField.bytes);
  if (!gen) return null;

  let model: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheCreateTokens = 0;
  let cacheReadTokens = 0;
  let lastStepIndex: number | null = null;

  for (const field of gen) {
    if (field.fieldNumber === 19 && field.wireType === 2 && field.bytes) {
      const candidate = decodeUtf8(field.bytes).trim();
      if (candidate) model = candidate;
    } else if (field.fieldNumber === 4 && field.wireType === 2 && field.bytes) {
      const usageFields = decodeProtobufFields(field.bytes);
      if (!usageFields) continue;
      for (const uf of usageFields) {
        if (uf.wireType !== 0) continue;
        if (uf.fieldNumber === 2) inputTokens = sanitizeCount(uf.varint);
        else if (uf.fieldNumber === 3) outputTokens = sanitizeCount(uf.varint);
        else if (uf.fieldNumber === 4) cacheCreateTokens = sanitizeCount(uf.varint);
        else if (uf.fieldNumber === 5) cacheReadTokens = sanitizeCount(uf.varint);
      }
    } else if (field.fieldNumber === 20 && field.wireType === 2 && field.bytes) {
      const kvFields = decodeProtobufFields(field.bytes);
      if (!kvFields) continue;
      let key = '';
      let val = '';
      for (const kv of kvFields) {
        if (kv.wireType !== 2 || !kv.bytes) continue;
        if (kv.fieldNumber === 1) key = decodeUtf8(kv.bytes);
        else if (kv.fieldNumber === 2) val = decodeUtf8(kv.bytes);
      }
      if (key === 'last_step_index') {
        const parsed = Number.parseInt(val, 10);
        if (Number.isInteger(parsed) && parsed >= 0) lastStepIndex = parsed;
      }
    }
  }

  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheCreateTokens === 0) {
    return null;
  }
  return {
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    lastStepIndex,
  };
}

/** 从 `steps.metadata` protobuf 提取创建时间戳（Unix 秒，field 1 -> Timestamp.seconds field 1）。 */
export function parseAgyStepCreatedAtSeconds(buf: Uint8Array): number | null {
  const top = decodeProtobufFields(buf);
  if (!top) return null;
  const tsField = top.find((f) => f.fieldNumber === 1 && f.wireType === 2 && f.bytes);
  if (!tsField?.bytes) return null;
  const ts = decodeProtobufFields(tsField.bytes);
  if (!ts) return null;
  const secondsField = ts.find((f) => f.fieldNumber === 1 && f.wireType === 0);
  const seconds = secondsField?.varint;
  if (typeof seconds === 'number' && seconds >= MIN_UNIX_SECONDS && seconds <= MAX_UNIX_SECONDS) {
    return seconds;
  }
  return null;
}

/** 只读打开单个 `agy` 对话 SQLite，按本地日历日与模型汇总全部 generation token。 */
export function readAntigravityConversationUsage(
  dbPath: string,
  fallbackModel: string,
  fallbackUpdatedAtMs: number,
): AntigravityConversationUsageSummary | null {
  if (!fs.existsSync(dbPath)) return null;
  const nativeBinding = resolveBetterSqliteNativeBinding();
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, {
      readonly: true,
      fileMustExist: true,
      ...(nativeBinding ? { nativeBinding } : {}),
    });
    const stepTimestamps = new Map<number, number>();
    const stepRows = db
      .prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL')
      .all() as Array<{ idx: number; metadata: Buffer | Uint8Array | null }>;
    for (const row of stepRows) {
      if (!row.metadata) continue;
      const seconds = parseAgyStepCreatedAtSeconds(row.metadata);
      if (seconds !== null) stepTimestamps.set(row.idx, seconds);
    }

    const genRows = db
      .prepare('SELECT idx, data FROM gen_metadata ORDER BY idx')
      .all() as Array<{ idx: number; data: Buffer | Uint8Array | null }>;
    if (genRows.length === 0) return null;

    const byDayModelMap = new Map<string, AntigravityConversationDayModelUsage>();
    const byDayTokens = new Map<string, { tsMs: number; tokens: number }>();
    let totalTokens = 0;
    let lastContextTokens = 0;

    for (const row of genRows) {
      if (!row.data) continue;
      const parsed = parseAgyGenMetadataBlob(row.data);
      if (!parsed) continue;
      const stepSec =
        parsed.lastStepIndex !== null ? stepTimestamps.get(parsed.lastStepIndex) : undefined;
      const tsMs = stepSec !== undefined ? stepSec * 1000 : fallbackUpdatedAtMs;
      const day = localDayKey(tsMs);
      const model = normalizeModelIdForPricing(parsed.model || fallbackModel || 'unknown');
      const key = `${day}\u0000${model}`;
      const existing = byDayModelMap.get(key);
      if (existing) {
        existing.inputTokens += parsed.inputTokens;
        existing.outputTokens += parsed.outputTokens;
        existing.cacheReadTokens += parsed.cacheReadTokens;
        existing.cacheCreateTokens += parsed.cacheCreateTokens;
        if (tsMs > existing.tsMs) existing.tsMs = tsMs;
      } else {
        byDayModelMap.set(key, {
          day,
          tsMs,
          model,
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
          cacheReadTokens: parsed.cacheReadTokens,
          cacheCreateTokens: parsed.cacheCreateTokens,
        });
      }
      const genTokens =
        parsed.inputTokens +
        parsed.outputTokens +
        parsed.cacheReadTokens +
        parsed.cacheCreateTokens;
      totalTokens += genTokens;
      const ctx = parsed.inputTokens + parsed.cacheReadTokens + parsed.cacheCreateTokens;
      if (ctx > 0) lastContextTokens = ctx;
      const dayEntry = byDayTokens.get(day);
      if (dayEntry) {
        dayEntry.tokens += genTokens;
        if (tsMs > dayEntry.tsMs) dayEntry.tsMs = tsMs;
      } else {
        byDayTokens.set(day, { tsMs, tokens: genTokens });
      }
    }

    if (totalTokens <= 0) return null;
    return {
      byDayModel: [...byDayModelMap.values()],
      byDayTokens,
      totalTokens,
      lastContextTokens,
    };
  } catch (err) {
    log.debug(
      'readAntigravityConversationUsage skipped:',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

export interface AntigravitySessionBackfillOptions {
  conversationsDir?: string;
  modelUsageKey?: (model: string) => string;
  resolveMoney?: (bucket: AntigravityConversationDayModelUsage) => RegionalMoney;
}

const completedOwners = new Set<string>();
const inFlightByOwner = new Map<string, Promise<number>>();

function defaultConversationsDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations');
}

function defaultUnpricedMarker(): RegionalMoney {
  return {
    amount: 0,
    currency: currentLedgerCurrency(),
    approximate: true,
    kind: 'value-estimate',
    estimateReasons: ['subscription-value', 'reference-price'],
  };
}

/**
 * 为接入 Antigravity 用量统计之前跑过的 Umeda Antigravity 历史任务补录精确 token 明细。
 *
 * 幂等保证：
 * - 仅扫描 `total_token_usage = 0` 且已有 `sdk_session_id` 的非删除 Antigravity 任务；
 * - 写 `daily_model_usage` / `daily_session_usage` 之前先用 `WHERE id = ? AND total_token_usage = 0`
 *   原子认领 `sessions.total_token_usage`，只有 `changes > 0` 才累计，并发与重启绝不双计；
 * - 按 `userId` 记忆完成状态，避免重复扫描；DB 尚未就绪时不标记完成，等待下次调用补跑。
 */
export async function ensureAntigravitySessionUsageBackfilled(
  options: AntigravitySessionBackfillOptions = {},
): Promise<number> {
  const userId = getCurrentDbClientUserId();
  if (!userId) return 0;
  if (completedOwners.has(userId)) return 0;
  const existing = inFlightByOwner.get(userId);
  if (existing) return existing;

  const task = (async (): Promise<number> => {
    const db = getDbClient();
    const candidates = await db.query<{
      id: string;
      sdkSessionId: string;
      model: string;
      updatedAt: number;
    }>(
      `SELECT id, sdk_session_id AS sdkSessionId, model, updated_at AS updatedAt
       FROM sessions
       WHERE status != 'deleted'
         AND total_token_usage = 0
         AND sdk_session_id IS NOT NULL
         AND sdk_session_id != ''
         AND (agent_kind = 'antigravity' OR provider_id = 'antigravity')`,
    );

    const conversationsDir = options.conversationsDir ?? defaultConversationsDir();
    const modelKeyOf =
      options.modelUsageKey ?? ((model: string) => `${model || 'unknown'}#billing=subscription`);
    const resolveMoney = options.resolveMoney ?? defaultUnpricedMarker;

    let backfilledCount = 0;
    for (const session of candidates) {
      if (!SAFE_SESSION_ID_RE.test(session.sdkSessionId)) continue;
      const dbPath = path.join(conversationsDir, `${session.sdkSessionId}.db`);
      const summary = readAntigravityConversationUsage(
        dbPath,
        session.model || 'unknown',
        session.updatedAt || Date.now(),
      );
      if (!summary || summary.totalTokens <= 0) continue;

      const claim = await db.exec(
        `UPDATE sessions
         SET total_token_usage = ?,
             context_tokens = CASE WHEN context_tokens = 0 THEN ? ELSE context_tokens END
         WHERE id = ? AND total_token_usage = 0`,
        [summary.totalTokens, summary.lastContextTokens, session.id],
      );
      if (claim.changes <= 0) continue;

      for (const bucket of summary.byDayModel) {
        await incrementDailyModelUsage(
          {
            agentKind: 'antigravity',
            model: modelKeyOf(bucket.model),
            money: resolveMoney(bucket),
            inputTokensDelta: bucket.inputTokens,
            outputTokensDelta: bucket.outputTokens,
            cacheReadTokensDelta: bucket.cacheReadTokens,
            cacheCreateTokensDelta: bucket.cacheCreateTokens,
          },
          bucket.tsMs,
        );
      }
      for (const { tsMs, tokens } of summary.byDayTokens.values()) {
        await incrementDailySessionUsage(session.id, tokens, tsMs);
      }
      backfilledCount += 1;
    }

    completedOwners.add(userId);
    if (backfilledCount > 0) {
      log.info('backfilled historical antigravity session usage', { count: backfilledCount });
    }
    return backfilledCount;
  })()
    .catch((err) => {
      log.debug(
        'ensureAntigravitySessionUsageBackfilled deferred:',
        err instanceof Error ? err.message : String(err),
      );
      return 0;
    })
    .finally(() => {
      inFlightByOwner.delete(userId);
    });

  inFlightByOwner.set(userId, task);
  return task;
}

export function __resetAntigravityBackfillStateForTesting(): void {
  completedOwners.clear();
  inFlightByOwner.clear();
}
