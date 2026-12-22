// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：CreationRoute（/creation 页面）渲染作品矩阵与模板徽标、打开作品详情展示绑定实体文件与
 *   平台分发、切换到「创作模板」Tab 挂载 KOS LiveMarkdownEditor 并派生新版本、切换到「复盘对比」Tab 渲染模板版本
 *   实测对比卡/演进图/留存漏斗/散点图与按单集/按模板复盘表并支持跨图表点击联动筛选。
 * - 规则依据：Umeda「创作」页面模板管理复用 KOS Markdown 组件、播放数据与模板版本关联可视化复盘要求。
 * - 现有覆盖缺口：新增模板管理与多维可视化复盘后，确保主链路、模板派生与复盘图表联动不回归。
 * - 最小失败输入：模板 Tab 未渲染编辑器或派生未生成下一版本号；复盘页未显示 V1→V2/2s跳出/5s完播或版本卡片点击未过滤。
 * - tier：unit（jsdom + 内存 CreationStudioApi mock）。
 * - 实测耗时：908 ms（2 cases，macOS 本机）。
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
        id: 'naval/v2',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        version: 'V2',
        title: '9:16 双画布重制版',
        summary: '原生 9:16 双画布、4 组编辑插画',
        content_md: '## V2 结构\n- 9:16 双画布',
        parent_template_id: null,
        status: 'archived',
        tags: ['naval'],
        knowledge_links: [],
        meta: {},
        created_at: 1000,
        updated_at: 1000,
      },
      {
        id: 'naval/v3',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        version: 'V3',
        title: '黄金 5 秒反差开场',
        summary: '黄金 5 秒零术语反差开场、整集一次配音',
        content_md: '## V3 黄金 5 秒\n- 零术语反差开场',
        parent_template_id: 'naval/v2',
        status: 'active',
        tags: ['naval', 'hook'],
        knowledge_links: [],
        meta: { code_refs: 'series.ts' },
        created_at: 2000,
        updated_at: 2000,
      },
    ];
    const baseWork: CreationWorkWithPublications = {
      id: 'naval/ep01',
      kind: 'video',
      series_id: 'naval',
      series_title: '纳瓦尔宝典',
      slug: 'ep01',
      title: '财富不等于金钱',
      summary: '',
      stage: 'rendered',
      template_id: 'naval/v2',
      previous_template_id: null,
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
    const ep04Work: CreationWorkWithPublications = {
      ...baseWork,
      id: 'naval/ep04',
      slug: 'ep04',
      title: '杠杆的真相',
      stage: 'published',
      template_id: 'naval/v3',
      previous_template_id: 'naval/v2',
    };
    works = [baseWork, ep04Work];
    comparisons = [
      {
        work_id: 'naval/ep01',
        work_title: '财富不等于金钱',
        work_kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        slug: 'ep01',
        template_id: 'naval/v2',
        template_version: 'V2',
        template_title: '9:16 双画布重制版',
        previous_template_id: null,
        previous_template_version: null,
        duration_sec: 420,
        publication_id: 'pub-ep01',
        platform: 'douyin',
        platform_title: '财富不等于金钱',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 20, 10, 46),
        snapshot: {
          id: 'snap-1',
          publication_id: 'pub-ep01',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 56.8,
          views: 698,
          likes: 28,
          comments: 3,
          favorites: 2,
          shares: 1,
          new_followers: 4,
          completion_rate: 1.07,
          avg_watch_sec: 15,
          ctr: null,
          platform_extra: { two_sec_bounce_rate: 56.39, five_sec_completion_rate: 17.59 },
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 4.87,
      },
      {
        work_id: 'naval/ep04',
        work_title: '杠杆的真相',
        work_kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        slug: 'ep04',
        template_id: 'naval/v3',
        template_version: 'V3',
        template_title: '黄金 5 秒反差开场',
        previous_template_id: 'naval/v2',
        previous_template_version: 'V2',
        duration_sec: 380,
        publication_id: 'pub-ep04',
        platform: 'douyin',
        platform_title: '杠杆的真相',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 21, 22, 13),
        snapshot: {
          id: 'snap-4',
          publication_id: 'pub-ep04',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 21.4,
          views: 728,
          likes: 19,
          comments: 4,
          favorites: 9,
          shares: 2,
          new_followers: 2,
          completion_rate: 0.8,
          avg_watch_sec: 21,
          ctr: null,
          platform_extra: { two_sec_bounce_rate: 40.41, five_sec_completion_rate: 23.5, feed_ratio: 93.5 },
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 4.67,
      },
    ];
    detailById = {
      'naval/ep01': {
        work: baseWork,
        publications: [],
        snapshots_by_publication: {},
      },
      'naval/ep04': {
        work: ep04Work,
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
        works = [
          { ...works[0], publications: [pub] },
          ...works.slice(1),
        ];
        detailById['naval/ep01'] = {
          ...detailById['naval/ep01'],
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

  it('opens templates tab with KOS LiveMarkdownEditor, forks a version, and renders template-linked analytics visualizations', async () => {
    render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    // Works list displays linked template version pair (V2→V3)
    await screen.findByText('V2→V3');

    // Switch to Templates tab and verify KOS LiveMarkdownEditor mounts with template body
    fireEvent.click(screen.getByText('umedaCreation.tabs.templates'));
    await screen.findByText('黄金 5 秒反差开场');
    expect(document.querySelector('.live-md-editor')).toBeTruthy();

    // Fork current V3 template into V4
    fireEvent.click(screen.getByText('umedaCreation.templates.forkVersion'));
    await waitFor(() => {
      expect(templates.some((tpl) => tpl.version === 'V4' && tpl.parent_template_id === 'naval/v3')).toBe(true);
    });

    // Switch to Analytics tab and verify visualizations & Image-2 review metrics render
    fireEvent.click(screen.getByText('umedaCreation.tabs.analytics'));
    await screen.findByText('umedaCreation.analytics.versionScorecardTitle');
    expect(screen.getByText('umedaCreation.analytics.evolutionChartTitle')).toBeTruthy();
    expect(screen.getByText('umedaCreation.analytics.funnelTitle')).toBeTruthy();
    expect(screen.getByText('umedaCreation.analytics.velocityTitle')).toBeTruthy();
    // 40.41% renders both in the V3 version scorecard and in the episode review table
    expect(screen.getAllByText('40.41%').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('93.5%')).toBeTruthy();
    expect(screen.getByText('9 / 19')).toBeTruthy();

    // Clicking V3 scorecard filters the review table to V3 episodes (removing V2-only ep01 from the table)
    const v3CardBtn = screen.getAllByRole('button', { pressed: false }).find((btn) =>
      btn.textContent?.includes('黄金 5 秒反差开场'),
    );
    expect(v3CardBtn).toBeTruthy();
    fireEvent.click(v3CardBtn!);
    await waitFor(() => {
      const table = screen.getByRole('table');
      expect(within(table).queryByText('56.39%')).toBeNull();
      expect(within(table).getByText('40.41%')).toBeTruthy();
    });

    // Switch scatter plot to Hook Quality Quadrant mode
    fireEvent.click(screen.getByText('umedaCreation.analytics.modeQuadrant'));
    await screen.findByText('umedaCreation.analytics.quadrantTitle');

    // Switch review table to template-summary view
    fireEvent.click(screen.getByText('umedaCreation.analytics.versionSummaryTable'));
    await screen.findByText('umedaCreation.analytics.episodesCol');
  });
});
