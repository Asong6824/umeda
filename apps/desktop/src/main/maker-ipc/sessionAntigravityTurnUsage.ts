import { captureTurnUsageContext, turnBillingSource, type TurnUsageContext } from './turnUsageContext.js';
import type { AgentEvent, Session } from '@umeda/maker-core';

import { buildTurnUsageDetails } from '../../shared/turnUsageDetails.js';
import type { RegionalMoney } from '../../shared/regionalMoney.js';
import { recordSessionTurnTokens } from '../sessionSpendBroadcaster.js';
import {
  piUsageToTokens,
  recordSchedulerTurnCost,
  recordTurnUsageOnMessage,
} from '../turnCostBroadcaster.js';
import { getReferenceModelPricing } from '../usage/referenceModelPricing.js';
import {
  antigravitySubscriptionUsageModelKey,
  getSubscriptionValuePriceFor,
} from '../usage/usageHistory.js';
import {
  computePriceQuoteTurnMoney,
  normalizeModelIdForPricing,
} from '../usage/turnCostCalculator.js';
import { currentLedgerCurrency } from '../usage/ledgerCurrency.js';
import {
  rebroadcastTodaySpend,
  recordModelTurnUsage,
} from '../usageBroadcaster.js';
import { triggerAntigravitySubscriptionUsageRefresh } from './usage.js';
import { broadcastSchedulerChanged } from './schedule.js';

export interface RecordSessionAntigravityTurnUsageDeps {
  readonly turnUsageContextBySession: Map<string, TurnUsageContext>;
  readonly turnModelPromiseBySession: Map<string, Promise<string>>;
  readonly readSessionModelForUsage: (sessionId: string) => Promise<string>;
  readonly unpricedSubscriptionValueMarker: () => RegionalMoney;
}

/**
 * Antigravity (`agy acp`) done 事件的每轮用量落库与广播。
 *
 * Antigravity CLI 走订阅额度（无真实 API 账单），因此：
 *   - 永远记录 token / cache 命中明细与单轮耗时到 `sessions.total_token_usage`、
 *     `daily_model_usage`（`agentKind: 'antigravity'` + `#billing=subscription`）、
 *     `daily_session_usage` 与 `messages.agent_meta.turnUsageDetails`；
 *   - 参考价表命中的模型（例如 Antigravity 里的 Claude / GPT 模型）按参考价估算订阅价值，
 *     未入表的新模型使用 `unpricedSubscriptionValueMarker()`，绝不臆造美元金额；
 *   - 不写入 `daily_spend` 或 `sessions.total_cost_usd`（订阅不是实付网关费）；
 *   - 触发节流的 `agy usage --json` 后台刷新，及时更新 5h / 周剩余配额。
 */
export function recordSessionAntigravityTurnUsage(
  deps: RecordSessionAntigravityTurnUsageDeps,
  session: Session,
  event: AgentEvent,
  turnAssistantPersistId: string | undefined,
): void {
  if (event.type !== 'done' || event.source !== 'antigravity') return;

  const turnContext =
    deps.turnUsageContextBySession.get(session.id) ?? captureTurnUsageContext(session.id);
  deps.turnUsageContextBySession.delete(session.id);
  const modelPromise =
    deps.turnModelPromiseBySession.get(session.id) ?? deps.readSessionModelForUsage(session.id);
  deps.turnModelPromiseBySession.delete(session.id);

  const rawUsage = (event.data as { usage?: unknown } | undefined)?.usage;
  if (!rawUsage || typeof rawUsage !== 'object') {
    if (!session.remoteHostId) triggerAntigravitySubscriptionUsageRefresh();
    return;
  }

  const usageObj = rawUsage as {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
    durationMs?: number;
    turnDurationMs?: number;
  };
  const tokens = piUsageToTokens(usageObj);
  const totalTokens =
    tokens.inputTokens +
    tokens.outputTokens +
    tokens.cacheReadTokens +
    tokens.cacheCreateTokens;

  if (totalTokens > 0) {
    void recordSessionTurnTokens(session.id, totalTokens);
  }

  const effectiveContext: TurnUsageContext = {
    ...turnContext,
    providerId: turnContext.providerId ?? 'antigravity',
    providerName: turnContext.providerName ?? 'Antigravity',
    accessKind: turnContext.accessKind ?? 'subscription',
  };

  void (async () => {
    let turnModel = 'unknown';
    try {
      turnModel = await modelPromise;
    } catch {
      // 模型读取失败仍持久化 token/cache 事实。
    }
    const pricingModel = normalizeModelIdForPricing(turnModel);
    const modelUsageKey = antigravitySubscriptionUsageModelKey(pricingModel);
    const durationMs = typeof usageObj.durationMs === 'number' ? usageObj.durationMs : undefined;
    const turnDurationMs =
      typeof usageObj.turnDurationMs === 'number' ? usageObj.turnDurationMs : undefined;
    const baseDetails = buildTurnUsageDetails({
      ...turnBillingSource(effectiveContext, 'subscription'),
      ...tokens,
      model: turnModel,
      durationMs,
      turnDurationMs,
    });

    let recordedModelRow = false;
    try {
      const pricing = getReferenceModelPricing();
      const quote = getSubscriptionValuePriceFor('antigravity', pricingModel, pricing);
      const money = computePriceQuoteTurnMoney(tokens, quote ?? undefined, currentLedgerCurrency());
      recordedModelRow = true;
      await recordModelTurnUsage({
        sessionId: session.id,
        agentKind: 'antigravity',
        model: modelUsageKey,
        money: money ?? deps.unpricedSubscriptionValueMarker(),
        inputTokensDelta: tokens.inputTokens,
        outputTokensDelta: tokens.outputTokens,
        cacheReadTokensDelta: tokens.cacheReadTokens,
        cacheCreateTokensDelta: tokens.cacheCreateTokens,
      }).finally(() => rebroadcastTodaySpend());

      const turnUsageDetails = buildTurnUsageDetails({
        ...turnBillingSource(effectiveContext, 'subscription'),
        ...tokens,
        model: turnModel,
        ...(money && money.amount > 0 ? { perModelCost: [{ model: turnModel, money }] } : {}),
        durationMs,
        turnDurationMs,
      });

      if (money && money.amount > 0) {
        const changedScheduleId = await recordSchedulerTurnCost({
          sessionId: session.id,
          clientId: turnAssistantPersistId,
          money,
          turnUsageDetails,
          turnOrigin: event.turnOrigin,
        });
        if (changedScheduleId) broadcastSchedulerChanged(changedScheduleId);
      } else if (turnAssistantPersistId && turnUsageDetails) {
        await recordTurnUsageOnMessage({
          sessionId: session.id,
          clientId: turnAssistantPersistId,
          turnUsageDetails,
        });
      }
    } catch {
      if (!recordedModelRow) {
        await recordModelTurnUsage({
          sessionId: session.id,
          agentKind: 'antigravity',
          model: modelUsageKey,
          money: deps.unpricedSubscriptionValueMarker(),
          inputTokensDelta: tokens.inputTokens,
          outputTokensDelta: tokens.outputTokens,
          cacheReadTokensDelta: tokens.cacheReadTokens,
          cacheCreateTokensDelta: tokens.cacheCreateTokens,
        }).finally(() => rebroadcastTodaySpend());
      }
      if (turnAssistantPersistId && baseDetails) {
        await recordTurnUsageOnMessage({
          sessionId: session.id,
          clientId: turnAssistantPersistId,
          turnUsageDetails: baseDetails,
        });
      }
    }

    if (!session.remoteHostId) {
      triggerAntigravitySubscriptionUsageRefresh();
    }
  })();
}
