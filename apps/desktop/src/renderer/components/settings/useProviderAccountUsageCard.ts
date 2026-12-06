import { useTranslation } from 'react-i18next';
import type { ProviderView } from '@cindy/model-providers';
import { isKimiCodingProviderView } from '../../../shared/kimiCodingUsage';
import { isOpenCodeGoProviderView } from '../../../shared/opencodeGoUsage';
import {
  getProviderAccountUsageDashboardUrlView,
  hasDeepSeekOfficialRouteView,
  isZhipuCodingPlanProviderView,
} from '../../lib/providerAccountUsageView';
import { useProviderAccountUsage } from '../../hooks/useProviderAccountUsage';
import { buildDeepSeekUsageCard, buildZhipuUsageCard, buildKimiUsageCard, buildOpenCodeGoUsageCard } from '../status/usageCardModel';

/** Shared presentation adapter; overview and detail keep the same account/error semantics. */
export function useProviderAccountUsageCard(provider?: ProviderView) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const deepSeek = hasDeepSeekOfficialRouteView(provider);
  const zhipu = isZhipuCodingPlanProviderView(provider);
  const kimi = isKimiCodingProviderView(provider);
  const opencodeGo = isOpenCodeGoProviderView(provider);
  const usage = useProviderAccountUsage(deepSeek || zhipu || kimi || opencodeGo ? provider : undefined);
  const dashboardUrl = usage.result?.dashboardUrl ?? getProviderAccountUsageDashboardUrlView(provider);
  if (!deepSeek && !zhipu && !kimi && !opencodeGo) return { account: null, usage, dashboardUrl, deepSeek, kimi, opencodeGo };
  const snapshot = usage.result?.status === 'ready' ? usage.result.snapshot : null;
  const errorText = usage.result?.status === 'unavailable'
    ? t(`providerAccountUsage.${kimi ? 'kimi.' : ''}error.${usage.result.error}`)
    : null;
  const account = kimi
    ? buildKimiUsageCard(snapshot?.kind === 'kimi-coding-quota' ? snapshot : null, t)
    : opencodeGo
      ? buildOpenCodeGoUsageCard(snapshot?.kind === 'opencode-go-quota' ? snapshot : null, t)
      : deepSeek
        ? buildDeepSeekUsageCard(snapshot?.kind === 'deepseek-balance' ? snapshot : null, t, locale)
        : buildZhipuUsageCard(snapshot?.kind === 'zhipu-coding-plan-quota' ? snapshot : null, t);
  if (errorText && !snapshot) account.emptyText = errorText;
  // An account can use a different key per engine. Keep the queried identity visible.
  if (!kimi && usage.result?.status === 'ready' && usage.result.agent) {
    account.identity ??= usage.result.agent === 'claude-code' ? 'Claude Code'
      : usage.result.agent === 'codex' ? 'Codex' : 'Pi';
  }
  if ((kimi || opencodeGo) && usage.result?.status === 'ready' && usage.result.stale) {
    account.notices = [{ text: t('providerAccountUsage.kimi.stale'), tone: 'warn' }];
  }
  return { account, usage, dashboardUrl, deepSeek, kimi, opencodeGo };
}
