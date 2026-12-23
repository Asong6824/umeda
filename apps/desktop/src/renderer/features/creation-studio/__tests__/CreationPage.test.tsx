// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：CreationRoute（/creation 页面）渲染作品矩阵与模板徽标、打开并关闭作品详情（× 按钮）、
 *   统一使用 Umeda Radix Select（零原生 <select>）、切换到文档优先的「创作模板」Tab 挂载 KOS LiveMarkdownEditor
 *   并派生新版本/切换关联数据标签、切换到精简「复盘对比」Tab 渲染单主图（按单集/按版本对比条/留存漏斗切换）并点击版本条联动筛选明细表。
 * - 规则依据：Umeda「创作」页面通用化文案、标准 Select 组件规范、可关闭详情分栏与文档优先/精简复盘体验。
 * - 现有覆盖缺口：验证作品详情关闭、零原生 <select>、模板页文档优先双 Tab、复盘页版本对比条联动筛选不回归。
 * - 最小失败输入：宽屏详情缺少关闭按钮；任一位置残留原生 <select>；模板派生未递增版本号；版本条点击未过滤明细表。
 * - tier：unit（jsdom + 内存 CreationStudioApi mock）。
 * - 实测耗时：~1 s（2 cases，macOS 本机）。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreationMetricComparisonRow,
  CreationRequest,
  CreationResponse,
  CreationTemplate,
  CreationWorkDetail,
  CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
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
  let templates: CreationTemplate[];
  let comparisons: CreationMetricComparisonRow[];
  let detailById: Record<string, CreationWorkDetail>;
  let listeners: Set<() => void>;

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    listeners = new Set();
    templates = [
      {
        id: 'series-a/v1',
        kind: 'video',
        series_id: 'series-a',
        series_title: '设计方法论',
        version: 'V1',
        title: '标准拆解初版',
        summary: '常规案例开场 + 三段式讲解',
        content_md: '## V1 结构\n- 常规案例开场',
        parent_template_id: null,
        status: 'archived',
        tags: ['design'],
        knowledge_links: [],
        meta: {},
        created_at: 1000,
        updated_at: 1000,
      },
      {
        id: 'series-a/v2',
        kind: 'video',
        series_id: 'series-a',
        series_title: '设计方法论',
        version: 'V2',
        title: '紧凑开场 + 双栏对比结构',
        summary: '前段直入问题，增加正反例对照',
        content_md: '## V2 结构\n- 开场提问与正反例对照',
        parent_template_id: 'series-a/v1',
        status: 'active',
        tags: ['design', 'structure'],
        knowledge_links: [],
        meta: {},
        created_at: 2000,
        updated_at: 2000,
      },
    ];
    const workOne: CreationWorkWithPublications = {
      id: 'series-a/01',
      kind: 'video',
      series_id: 'series-a',
      series_title: '设计方法论',
      slug: '01',
      title: '界面层次感从哪里来',
      summary: '',
      stage: 'rendered',
      template_id: 'series-a/v1',
      previous_template_id: null,
      artifacts: [
        { id: 'art-1', role: 'video', label: '01.mp4', path: '/tmp/studio/series-a/01.mp4', size_bytes: 2048, exists: true },
      ],
      production_meta: { duration_sec: 320 },
      work_project_id: null,
      work_task_id: null,
      knowledge_links: [],
      tags: ['design'],
      created_at: 1000,
      updated_at: 1000,
      archived_at: null,
      publications: [],
    };
    const workTwo: CreationWorkWithPublications = {
      ...workOne,
      id: 'series-a/02',
      slug: '02',
      title: '复杂表格如何做到一眼可读',
      stage: 'published',
      template_id: 'series-a/v2',
      previous_template_id: 'series-a/v1',
    };
    works = [workOne, workTwo];
    comparisons = [
      {
        work_id: 'series-a/01',
        work_title: '界面层次感从哪里来',
        work_kind: 'video',
        series_id: 'series-a',
        series_title: '设计方法论',
        slug: '01',
        template_id: 'series-a/v1',
        template_version: 'V1',
        template_title: '标准拆解初版',
        previous_template_id: null,
        previous_template_version: null,
        duration_sec: 320,
        publication_id: 'pub-01',
        platform: 'douyin',
        platform_title: '界面层次感从哪里来',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 20, 10, 46),
        snapshot: {
          id: 'snap-1',
          publication_id: 'pub-01',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 56.8,
          views: 620,
          likes: 28,
          comments: 3,
          favorites: 4,
          shares: 1,
          new_followers: 4,
          completion_rate: 1.1,
          avg_watch_sec: 15,
          ctr: null,
          platform_extra: { two_sec_bounce_rate: 56.39, five_sec_completion_rate: 17.59 },
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 5.81,
      },
      {
        work_id: 'series-a/02',
        work_title: '复杂表格如何做到一眼可读',
        work_kind: 'video',
        series_id: 'series-a',
        series_title: '设计方法论',
        slug: '02',
        template_id: 'series-a/v2',
        template_version: 'V2',
        template_title: '紧凑开场 + 双栏对比结构',
        previous_template_id: 'series-a/v1',
        previous_template_version: 'V1',
        duration_sec: 295,
        publication_id: 'pub-02',
        platform: 'douyin',
        platform_title: '复杂表格如何做到一眼可读',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 21, 22, 13),
        snapshot: {
          id: 'snap-2',
          publication_id: 'pub-02',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 21.4,
          views: 780,
          likes: 29,
          comments: 4,
          favorites: 12,
          shares: 2,
          new_followers: 5,
          completion_rate: 2.1,
          avg_watch_sec: 22,
          ctr: null,
          platform_extra: { two_sec_bounce_rate: 41.6, five_sec_completion_rate: 25.4, feed_ratio: 88.2 },
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 6.03,
      },
    ];
    detailById = {
      'series-a/01': {
        work: workOne,
        publications: [],
        snapshots_by_publication: {},
      },
      'series-a/02': {
        work: workTwo,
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
            total_views: 1400,
            total_likes: 57,
            total_favorites: 16,
            total_new_followers: 9,
            avg_completion_rate: 1.6,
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
          platform_title: req.publication.platform_title ?? '界面层次感从哪里来',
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
        works = [
          { ...works[0], publications: [pub] },
          ...works.slice(1),
        ];
        detailById['series-a/01'] = {
          ...detailById['series-a/01'],
          publications: [pub],
          snapshots_by_publication: { 'pub-1': [] },
        };
        return { ok: true, publication: pub };
      }
      if (req.operation === 'list_templates') {
        return { ok: true, templates };
      }
      if (req.operation === 'upsert_template') {
        const next: CreationTemplate = {
          id: req.template.id ?? `tpl_${templates.length + 1}`,
          kind: req.template.kind ?? 'video',
          series_id: req.template.series_id ?? null,
          series_title: req.template.series_title ?? null,
          version: req.template.version ?? 'V1',
          title: req.template.title ?? 'Untitled',
          summary: req.template.summary ?? '',
          content_md: req.template.content_md ?? '',
          parent_template_id: req.template.parent_template_id ?? null,
          status: req.template.status ?? 'active',
          tags: req.template.tags ?? [],
          knowledge_links: req.template.knowledge_links ?? [],
          meta: req.template.meta ?? {},
          created_at: 3000,
          updated_at: 3000,
        };
        const idx = templates.findIndex((item) => item.id === next.id);
        if (idx >= 0) templates = templates.map((item, i) => (i === idx ? next : item));
        else templates = [...templates, next];
        return { ok: true, template: next };
      }
      if (req.operation === 'query_metrics') {
        return { ok: true, comparisons };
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

  it('opens and closes work detail pane cleanly without rendering native <select> elements', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    const workButton = await screen.findByText('界面层次感从哪里来');
    expect(container.querySelectorAll('select').length).toBe(0);

    fireEvent.click(workButton);
    await screen.findByText('01.mp4');
    expect(container.querySelectorAll('select').length).toBe(0);

    // Record a publication inside detail pane
    fireEvent.click(screen.getByText('umedaCreation.publication.add'));
    fireEvent.click(screen.getByText('umedaCreation.save'));
    await waitFor(() => {
      expect(screen.getByText('umedaCreation.metrics.record')).toBeTruthy();
    });

    // Close button dismisses the detail pane on desktop
    const closeBtn = screen.getByRole('button', { name: 'umedaCreation.close' });
    fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(screen.queryByText('01.mp4')).toBeNull();
    });
  });

  it('renders document-first templates editor and streamlined analytics with version-bar filtering', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    // Works list displays linked template version pair (V1→V2)
    await screen.findByText('V1→V2');

    // Switch to Templates tab and verify document-first KOS LiveMarkdownEditor mounts
    fireEvent.click(screen.getByText('umedaCreation.tabs.templates'));
    await screen.findByText('紧凑开场 + 双栏对比结构');
    expect(document.querySelector('.live-md-editor')).toBeTruthy();
    expect(container.querySelectorAll('select').length).toBe(0);

    // Fork current V2 template into V3
    fireEvent.click(screen.getByText('umedaCreation.templates.forkVersion'));
    await waitFor(() => {
      expect(templates.some((tpl) => tpl.version === 'V3' && tpl.parent_template_id === 'series-a/v2')).toBe(true);
    });

    // Switch to Analytics tab and verify uncluttered chart + review table
    fireEvent.click(screen.getByText('umedaCreation.tabs.analytics'));
    await screen.findByText('umedaCreation.analytics.reviewTableTitle');
    expect(container.querySelectorAll('select').length).toBe(0);
    expect(screen.getByText('88.2%')).toBeTruthy();
    expect(screen.getByText('12 / 29')).toBeTruthy();

    // Switch chart to version comparison bars and click V2 bar to filter table
    fireEvent.click(screen.getByText('umedaCreation.analytics.byVersion'));
    const v2BarBtn = screen.getAllByRole('button', { pressed: false }).find((btn) =>
      btn.textContent?.includes('紧凑开场 + 双栏对比结构'),
    );
    expect(v2BarBtn).toBeTruthy();
    fireEvent.click(v2BarBtn!);
    await waitFor(() => {
      const table = screen.getByRole('table');
      expect(within(table).queryByText('56.39%')).toBeNull();
      expect(within(table).getByText('41.60%')).toBeTruthy();
    });

    // Switch to optional Retention Funnel tab inside the same focused chart card
    fireEvent.click(screen.getByText('umedaCreation.analytics.chartTabFunnel'));
    await screen.findByText('umedaCreation.analytics.funnel2sRetention');

    // Switch review table to template-summary view
    fireEvent.click(screen.getByText('umedaCreation.analytics.versionSummaryTable'));
    await screen.findByText('umedaCreation.analytics.episodesCol');
  });
});
