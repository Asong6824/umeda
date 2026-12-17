/**
 * 测试价值
 * - 生产入口与可观察结果：验证 resolveAntigravityBinaryPath、publishAntigravityModelsToCatalog 与
 *   active-catalog 的 antigravity 运行时 Provider 投影，确保本机无 agy 时优雅降级、存在时正确
 *   投影模型且不破坏原有 5 个内置供应商契约。
 * - Bug／规则依据：apps/desktop/src/main/maker-host/active-catalog.ts 目录不变量与独立引擎接入契约。
 * - 现有覆盖缺口：新增 antigravity-host 模块，此前无宿主装配测试。
 * - 最小失败输入：空 PATH / 指定自定义可执行路径 / 调用 publishAntigravityModelsToCatalog 后验证
 *   getActiveCatalog() 投影与清空行为。
 * - tier：unit（临时目录 + 进程内状态重置，无真实子进程）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_ANTIGRAVITY_MODELS } from '@cindy/maker-core';
import { getActiveCatalog, setAntigravityModels } from '../active-catalog.js';
import {
  createDesktopAntigravityAuthAdapter,
  isAntigravityConnected,
  publishAntigravityModelsToCatalog,
  resetAntigravityHostStateForTests,
  resolveAntigravityBinaryPath,
} from '../antigravity-host.js';

describe('antigravity-host', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    setAntigravityModels([], { tierName: null });
    resetAntigravityHostStateForTests();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves agy binary from explicit env override before PATH fallbacks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-agy-test-'));
    tempDirs.push(dir);
    const bin = path.join(dir, 'agy');
    fs.writeFileSync(bin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    expect(resolveAntigravityBinaryPath({ UMEDA_AGY_PATH: bin, PATH: '' }, dir)).toBe(bin);
    expect(resolveAntigravityBinaryPath({ PATH: '' }, dir)).toBeNull();
  });

  it('projects antigravity provider into active-catalog only when models are published', () => {
    expect(getActiveCatalog().providers.some((p) => p.id === 'antigravity')).toBe(false);

    publishAntigravityModelsToCatalog(DEFAULT_ANTIGRAVITY_MODELS);
    const catalog = getActiveCatalog();
    const provider = catalog.providers.find((p) => p.id === 'antigravity');
    expect(provider).toBeDefined();
    expect(provider?.agents).toEqual(['antigravity']);
    expect(provider?.models.antigravity?.map((m) => m.id)).toContain('gemini-4-neon');

    setAntigravityModels([]);
    expect(getActiveCatalog().providers.some((p) => p.id === 'antigravity')).toBe(false);
  });

  it('projects discovered tier into access.product and updates connection state on logout', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-agy-auth-'));
    tempDirs.push(dir);
    const bin = path.join(dir, 'agy');
    fs.writeFileSync(bin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    publishAntigravityModelsToCatalog(DEFAULT_ANTIGRAVITY_MODELS, { tierName: 'Google AI Ultra' });
    const provider = getActiveCatalog().providers.find((p) => p.id === 'antigravity');
    expect(provider?.access).toEqual({ kind: 'subscription', product: 'Google AI Ultra' });

    const logoutViaAcp = vi.fn(async () => true);
    const onAuthChanged = vi.fn();
    const adapter = createDesktopAntigravityAuthAdapter(bin, { logoutViaAcp, onAuthChanged });
    expect(isAntigravityConnected()).toBe(true);
    expect((await adapter.getState()).authenticated).toBe(true);

    await adapter.logout();
    expect(logoutViaAcp).toHaveBeenCalledOnce();
    expect(onAuthChanged).toHaveBeenCalledOnce();
    expect(isAntigravityConnected()).toBe(false);
    expect((await adapter.getState()).authenticated).toBe(false);
  });
});
