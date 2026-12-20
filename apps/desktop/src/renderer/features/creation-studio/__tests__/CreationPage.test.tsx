// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：CreationRoute（/creation 页面）渲染作品矩阵、打开作品详情展示绑定实体文件、
 *   手动添加平台分发记录并刷新界面，不依赖任何本地目录扫描器。
 * - 规则依据：Umeda「创作」页面实体文件绑定、多平台分发与可扩展内容类型要求。
 * - 现有覆盖缺口：重构去掉目录扫描器后，确保新录入与详情交互主路径不回归。
 * - 最小失败输入：点击作品行未打开详情或保存分发后未显示补录数据入口。
 * - tier：unit（jsdom + 内存 CreationStudioApi mock）。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreationRequest, CreationResponse, CreationWorkDetail, CreationWorkWithPublications } from '@umeda/maker-shared/creation-studio';
import { CreationRoute } from '../CreationPage';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'zh-CN' },
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ dataOwnerId: 'owner-1', dataOwnerGeneration: 1 }),
}));

vi.mock('@/features/work-management/WorkKnowledgeLinksSection', () => ({
  WorkKnowledgeLinksSection: () => <div data-testid="kos-links-section" />,
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('CreationRoute', () => {
  let works: CreationWorkWithPublications[];
  let detailById: Record<string, CreationWorkDetail>;
  let listeners: Set<() => void>;

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    listeners = new Set();
    const baseWork: CreationWorkWithPublications = {
      id: 'naval/ep01',
      kind: 'video',
      series_id: 'naval',
      series_title: '纳瓦尔宝典',
      slug: 'ep01',
      title: '财富不等于金钱',
      summary: '',
      stage: 'rendered',
      artifacts: [
        { id: 'art-1', role: 'video', label: 'ep01.mp4', path: '/tmp/video/out/naval/ep01.mp4', size_bytes: 2048, exists: true },
      ],
      production_meta: { duration_sec: 419, voice: 'Sulafat' },
      work_project_id: null,
      work_task_id: null,
      knowledge_links: [],
      tags: ['naval'],
      created_at: 1000,
      updated_at: 1000,
      archived_at: null,
      publications: [],
    };
    works = [baseWork];
    detailById = {
      'naval/ep01': {
        work: baseWork,
        publications: [],
        snapshots_by_publication: {},
      },
    };

    const execute = vi.fn(async (req: CreationRequest): Promise<CreationResponse> => {
      if (req.operation === 'get_settings') {
        return {
          ok: true,
          settings: {
            default_platforms_by_kind: { video: ['douyin', 'bilibili', 'xiaohongshu'], article: ['wechat_mp', 'zhihu', 'x'] },
          },
        };
      }
      if (req.operation === 'list_works') {
        return {
          ok: true,
          works,
          stats: {
            total_works: works.length,
            video_works: works.length,
            article_works: 0,
            published_publications: works.reduce((acc, w) => acc + w.publications.filter((p) => p.status === 'published').length, 0),
            total_views: 0,
            total_likes: 0,
            total_favorites: 0,
            total_new_followers: 0,
            avg_completion_rate: null,
          },
        };
      }
      if (req.operation === 'get_work') {
        return { ok: true, detail: detailById[req.id] };
      }
      if (req.operation === 'upsert_publication') {
        const pub = {
          id: 'pub-1',
          work_id: req.publication.work_id,
          platform: req.publication.platform,
          status: req.publication.status ?? 'published',
          platform_title: req.publication.platform_title ?? '财富不等于金钱',
          caption: req.publication.caption ?? '',
          tags: req.publication.tags ?? [],
          cover_variant: req.publication.cover_variant ?? null,
          collection_name: req.publication.collection_name ?? null,
          platform_item_id: req.publication.platform_item_id ?? null,
          platform_url: req.publication.platform_url ?? null,
          account_name: null,
          published_at: req.publication.published_at ?? 2000,
          notes: req.publication.notes ?? '',
          extra: {},
          created_at: 2000,
          updated_at: 2000,
          latest_metrics: null,
          snapshot_count: 0,
        };
        works = [{ ...works[0], publications: [pub] }];
        detailById['naval/ep01'] = {
          ...detailById['naval/ep01'],
          publications: [pub],
          snapshots_by_publication: { 'pub-1': [] },
        };
        return { ok: true, publication: pub };
      }
      if (req.operation === 'query_metrics') {
        return { ok: true, comparisons: [] };
      }
      return { ok: true };
    });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        creationStudio: {
          available: vi.fn(async () => true),
          execute,
          onChanged: (cb: () => void) => {
            listeners.add(cb);
            return () => { listeners.delete(cb); };
          },
        },
        workManagement: {
          available: vi.fn(async () => true),
          execute: vi.fn(async () => ({ ok: true, items: [] })),
          onChanged: () => () => {},
        },
      },
    });
  });

  it('renders works matrix, shows bound local files in detail pane, and records a platform publication', async () => {
    render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    const workButton = await screen.findByText('财富不等于金钱');
    fireEvent.click(workButton);

    await screen.findByText('ep01.mp4');
    fireEvent.click(screen.getByText('umedaCreation.publication.add'));
    fireEvent.click(screen.getByText('umedaCreation.save'));

    await waitFor(() => {
      expect(screen.getByText('umedaCreation.metrics.record')).toBeTruthy();
    });
  });
});
