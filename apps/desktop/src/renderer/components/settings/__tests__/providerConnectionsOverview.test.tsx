// @vitest-environment jsdom
/**
 * 测试价值（unit）：真实总览的引擎过滤、模型级路由与未知/错误账户结果是新增可观察行为。
 * 既有详情测试没有这些投影；最小输入为一个双引擎连接、一个模型级路由和无数据/失败返回。
 * 路由不得泄漏 URL 用户信息、路径、参数或 headers；用真实渲染输出核验，而非源码断言。
 * 2026-12-05：图中引擎节点替代分段控件，补键盘方向键切换后的真实模型列表结果。
 * 同一最小输入也保护整节点点击：点击 Codex 图标必须与文字切换得到同一模型列表。
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProviderView } from '@cindy/model-providers';
import { ProviderConnectionsOverview } from '../ProviderConnectionsOverview';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('../useProviderSubscriptionCard', () => ({ useProviderSubscriptionCard: vi.fn(() => null) }));
vi.mock('@/hooks/useProviderAccountUsage', () => ({
  useProviderAccountUsage: (provider?: ProviderView) => ({
    supported: !!provider, busy: false, refresh: vi.fn(),
    result: provider ? { status: 'unavailable', error: 'network' } : null,
  }),
}));

afterEach(cleanup);
const provider = {
  id: 'gateway', name: 'Configured Gateway', source: 'user', connected: true,
  agents: ['claude-code', 'codex'], auth: { method: 'apiKey' },
  routing: { 'claude-code': { upstream: 'https://user:secret@gateway.test/private?token=hidden#fragment', headerOverride: { Authorization: 'hidden-header' } } },
  models: {
    'claude-code': [{ id: 'exact-model', name: 'Visible Model', route: { baseUrl: 'https://models.test/secret-path?key=private', wireProtocol: 'anthropic-messages' } }],
    codex: [{ id: 'codex-model', name: 'Codex Model' }],
  },
} as unknown as ProviderView;

describe('ProviderConnectionsOverview', () => {
  it('projects safe origins and model overrides, then forwards the exact selection identity', () => {
    const select = vi.fn();
    const { container } = render(<ProviderConnectionsOverview providers={[provider]} onSelectProvider={vi.fn()} onSelectModel={select} />);
    expect(screen.getByText('https://gateway.test')).toBeTruthy();
    expect(screen.getByText('https://models.test · anthropic-messages')).toBeTruthy();
    expect(container.textContent).not.toMatch(/secret|private|token=|hidden|fragment/);
    fireEvent.click(screen.getByRole('button', { name: 'Visible Model' }));
    expect(select).toHaveBeenCalledWith('gateway', 'exact-model', 'claude-code');
    fireEvent.click(container.querySelector('[data-connection-node="engine:codex"] svg')!);
    expect(screen.queryByText('Visible Model')).toBeNull();
    expect(screen.getByText('Codex Model')).toBeTruthy();
    expect(screen.getAllByText('settings.providers.overview.unknownRoute').length).toBeGreaterThan(0);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Codex' }), { key: 'ArrowRight' });
    expect(screen.getByText('settings.providers.overview.emptyEngine')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Pi' }));
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Pi' }), { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: 'Visible Model' })).toBeTruthy();
  });

  it('keeps unsupported, failed and suspended accounts explicit instead of rendering zero', () => {
    const deepseek = { ...provider, id: 'deepseek', name: 'DeepSeek', routing: { 'claude-code': { upstream: 'https://api.deepseek.com' } } } as ProviderView;
    render(<ProviderConnectionsOverview providers={[provider, deepseek, { ...provider, id: 'suspended', name: 'Paused', suspended: true }]} onSelectProvider={vi.fn()} onSelectModel={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'settings.providers.overview.usage' }));
    expect(screen.getByText('settings.providers.overview.noUsage')).toBeTruthy();
    expect(screen.getByText('providerAccountUsage.error.network')).toBeTruthy();
    expect(screen.getByText('settings.providers.overview.suspended')).toBeTruthy();
    expect(screen.getByText('settings.providers.overview.openToCheck')).toBeTruthy();
  });
});
