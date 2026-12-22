/**
 * antigravitySubscriptionUsageRefresh — Antigravity CLI (`agy usage --json`) 配额的
 * cached-first reader（纯逻辑，依赖注入）。
 *
 * 每次查询需要执行一次 `agy usage --json` 子进程，因此：
 *   - 普通 IPC 读立即返回缓存快照，后台按节流（120s）刷新并广播；
 *   - 手动刷新（`fresh: true`）走短节流（15s）并绕过失败退避，让用户点刷新立即拿到新值；
 *   - 失败（未登录 / CLI 超时 / 暂不可用）指数退避（2m 起 ×2 封顶 30m）并保留缓存。
 */

import type { AntigravitySubscriptionUsageSnapshot } from '../../shared/antigravityUsage.js';

export interface AntigravitySubscriptionUsageRefreshDeps {
  /** 当前 Antigravity 是否已安装并处于连接态；false 时不拉取、同步时清缓存。 */
  isConnected(): boolean;
  /** 执行 `agy usage --json` 并返回归一化快照；`'empty'` 表示 CLI 明确无配额数据。 */
  fetchSnapshot(): Promise<AntigravitySubscriptionUsageSnapshot | 'empty'>;
  recordSnapshot(snapshot: AntigravitySubscriptionUsageSnapshot): Promise<void>;
  clearSnapshot(): Promise<void>;
  readCachedSnapshot(): Promise<AntigravitySubscriptionUsageSnapshot | null>;
  now(): number;
  onRefreshError(err: unknown): void;
}

export interface AntigravitySubscriptionUsageRefreshOptions {
  throttleMs?: number;
  manualThrottleMs?: number;
  failureBackoffInitialMs?: number;
  failureBackoffMaxMs?: number;
}

const DEFAULT_THROTTLE_MS = 120_000;
const DEFAULT_MANUAL_THROTTLE_MS = 15_000;
const DEFAULT_BACKOFF_INITIAL_MS = 2 * 60_000;
const DEFAULT_BACKOFF_MAX_MS = 30 * 60_000;

export interface AntigravitySubscriptionUsageReader {
  /** cached-first 读：`fresh: true` 等待一次（按短节流去重的）即时刷新再返回最新值。 */
  read(options?: { fresh?: boolean }): Promise<AntigravitySubscriptionUsageSnapshot | null>;
  /** turn-done / 菜单栏等触发的后台刷新，受节流与退避约束。 */
  triggerRefresh(): void;
  /** 登录/登出后同步：未连接则无条件清缓存，已连接则重置退避并立即刷新。 */
  syncForCredentialChange(): Promise<void>;
}

export function createAntigravitySubscriptionUsageReader(
  deps: AntigravitySubscriptionUsageRefreshDeps,
  options: AntigravitySubscriptionUsageRefreshOptions = {},
): AntigravitySubscriptionUsageReader {
  const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS;
  const manualThrottleMs = options.manualThrottleMs ?? DEFAULT_MANUAL_THROTTLE_MS;
  const backoffInitialMs = options.failureBackoffInitialMs ?? DEFAULT_BACKOFF_INITIAL_MS;
  const backoffMaxMs = options.failureBackoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;

  let inFlight: Promise<void> | null = null;
  let lastRefreshAt = 0;
  let backoffMs = 0;
  let backoffUntil = 0;

  function isConnectedSafe(): boolean {
    try {
      return deps.isConnected();
    } catch (err) {
      deps.onRefreshError(err);
      return false;
    }
  }

  async function clearSnapshotSafe(): Promise<void> {
    try {
      await deps.clearSnapshot();
    } catch (err) {
      deps.onRefreshError(err);
    }
  }

  function refresh(opts?: { bypassThrottle?: boolean; manual?: boolean }): Promise<void> {
    if (inFlight) return inFlight;
    if (!isConnectedSafe()) return Promise.resolve();

    const now = deps.now();
    if (!opts?.bypassThrottle && !opts?.manual && now < backoffUntil) {
      return Promise.resolve();
    }
    const minInterval = opts?.bypassThrottle
      ? 0
      : opts?.manual
        ? manualThrottleMs
        : throttleMs;
    if (minInterval > 0 && lastRefreshAt > 0 && now - lastRefreshAt < minInterval) {
      return Promise.resolve();
    }

    lastRefreshAt = now;
    inFlight = (async () => {
      try {
        const result = await deps.fetchSnapshot();
        backoffMs = 0;
        backoffUntil = 0;
        if (!isConnectedSafe()) return;
        if (result === 'empty') {
          await deps.clearSnapshot();
          return;
        }
        await deps.recordSnapshot(result);
      } catch (err) {
        backoffMs = backoffMs > 0 ? Math.min(backoffMs * 2, backoffMaxMs) : backoffInitialMs;
        backoffUntil = deps.now() + backoffMs;
        deps.onRefreshError(err);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    async read(opts): Promise<AntigravitySubscriptionUsageSnapshot | null> {
      if (!isConnectedSafe()) return null;
      const cached = await deps.readCachedSnapshot();
      if (!isConnectedSafe()) return null;
      if (opts?.fresh) {
        await refresh({ manual: true });
        if (!isConnectedSafe()) return null;
        return deps.readCachedSnapshot();
      }
      void refresh();
      return cached;
    },

    triggerRefresh(): void {
      if (inFlight) return;
      const now = deps.now();
      if (now < backoffUntil) return;
      if (lastRefreshAt > 0 && now - lastRefreshAt < throttleMs) return;
      if (isConnectedSafe()) void refresh();
    },

    async syncForCredentialChange(): Promise<void> {
      lastRefreshAt = 0;
      backoffMs = 0;
      backoffUntil = 0;
      if (!isConnectedSafe()) {
        await clearSnapshotSafe();
        return;
      }
      await refresh({ bypassThrottle: true });
    },
  };
}
