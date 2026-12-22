/** Cached-first Antigravity CLI (`agy usage --json`) quota; Main owns CLI refresh and cache. */
import type { AntigravitySubscriptionUsageSnapshot } from '../../shared/antigravityUsage';
import { createSubscriptionUsageCache } from './subscriptionUsageCache';
export type { AntigravitySubscriptionUsageSnapshot };

const cache = createSubscriptionUsageCache<AntigravitySubscriptionUsageSnapshot>(() => ({
  read: window.electronAPI?.maker?.usage?.getAntigravitySubscription
    ? () => window.electronAPI.maker.usage.getAntigravitySubscription()
    : undefined,
  subscribe: window.electronAPI?.maker?.usage?.onAntigravitySubscriptionChanged
    ? (cb) => window.electronAPI.maker.usage.onAntigravitySubscriptionChanged(cb)
    : undefined,
}));

export async function requestAntigravitySubscriptionRefresh(
  forceRefresh = false,
): Promise<AntigravitySubscriptionUsageSnapshot | null> {
  if (forceRefresh && window.electronAPI?.maker?.usage?.getAntigravitySubscription) {
    try {
      const result = await window.electronAPI.maker.usage.getAntigravitySubscription({
        forceRefresh: true,
      });
      return result ?? null;
    } catch {
      return null;
    }
  }
  cache.refresh(true);
  return null;
}

export function useAntigravitySubscriptionUsage(
  enabled: boolean,
  options: { live?: boolean } = {},
): AntigravitySubscriptionUsageSnapshot | null {
  return cache.useSnapshot(enabled, options);
}
