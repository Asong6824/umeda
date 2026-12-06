/**
 * ProviderAccountUsageModule —— API Key 计费供应商的余额/额度卡（设置 → 模型供应商详情）。
 *
 * 样式完全对齐订阅卡（Codex/Claude/xAI）：同一个 QuotaHoverCard、同一个壳。差异只在
 * 数据源——这里经 useProviderAccountUsage 读供应商自己的账户接口（DeepSeek 余额、
 * 智谱 Coding Plan 额度窗口），投影成 UsageCardAccount 后交同一张卡渲染。不支持的
 * 供应商返回 null，不占位。
 */

import { useTranslation } from 'react-i18next';

import type { ProviderView } from '@cindy/model-providers';

import { useProviderAccountUsageCard } from './useProviderAccountUsageCard';
import { Button } from '../ui/button';
import { QuotaHoverCard } from '../status/QuotaHoverCard';

export function ProviderAccountUsageModule({ provider }: { provider?: ProviderView }) {
  const { t } = useTranslation();
  const { account, usage, dashboardUrl, deepSeek, kimi, opencodeGo } = useProviderAccountUsageCard(provider);
  if (!account) return null;

  return (
    <div
      data-testid="provider-usage-module"
      className="border-t px-1 py-2"
      style={{ borderColor: 'var(--settings-theme-card-border)' }}
    >
      <QuotaHoverCard
        variant="embedded"
        account={account}
        dashboardLabel={opencodeGo ? undefined : kimi ? t('providerAccountUsage.kimi.usage') : deepSeek ? t('providerAccountUsage.openDashboard') : t('providerAccountUsage.zhipuCodingPlan.usage')}
        onOpenDashboard={!opencodeGo && dashboardUrl ? () => void window.electronAPI.openExternal(dashboardUrl) : undefined}
      >
        {(kimi || opencodeGo) && <div className="px-4 pb-2"><Button variant="secondary" tone="quiet" size="sm" disabled={usage.busy} onClick={usage.refresh}>{t('providerAccountUsage.kimi.refresh')}</Button></div>}
      </QuotaHoverCard>
    </div>
  );
}
