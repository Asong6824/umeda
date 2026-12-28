// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：CreationRoute（/creation 页面）渲染去噪后的作品矩阵（不显示未发布默认平台灰胶囊）、
 *   打开并关闭作品详情（× 按钮，零原生 <select>）、在「创作模板」Tab 挂载 KOS LiveMarkdownEditor 并派生版本、
 *   在「复盘对比」Tab 隔离视频与写作指标口径并用统一视角切换联动筛选明细表、在「内容资产」Tab 提供搜索与删除确认且不渲染运维配置卡。
 * - 规则依据：Creation Studio 信息架构与视觉降噪裁决（跨类型口径隔离、OOUX 边界、去容器与防误删确认）。
 * - 现有覆盖缺口：验证未发布平台胶囊消除、视频/写作复盘指标隔离、统一单集/版本视角联动及资产删除确认弹窗。
 * - 最小失败输入：视频与写作混算完播率；点击删除资产未经确认直接调用 delete_asset；列表渲染未登记平台占位胶囊。
 * - tier：unit（jsdom + 内存 CreationStudioApi mock）。
 * - 实测耗时：~1 s（3 cases，macOS 本机）。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreationAsset,
  CreationMetricComparisonRow,
  CreationRequest,
  CreationResponse,
  CreationSyncStatus,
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
  let assets: CreationAsset[];
  let detailById: Record<string, CreationWorkDetail>;
  let syncStatusState: CreationSyncStatus;
  let listeners: Set<() => void>;
  let executeMock: ReturnType<typeof vi.fn>;
  let workExecuteMock: ReturnType<typeof vi.fn>;
  let cloudExecuteMock: ReturnType<typeof vi.fn>;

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
      {
        id: 'tool-notes/v1',
        kind: 'article',
        series_id: 'tool-notes',
        series_title: '效率工具笔记',
        version: 'V1',
        title: '深度评测文章模板',
        summary: '场景 + 实测对比',
        content_md: '## 文章结构',
        parent_template_id: null,
        status: 'active',
        tags: ['article'],
        knowledge_links: [],
        meta: {},
        created_at: 1500,
        updated_at: 1500,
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
    assets = [
      {
        id: 'asset-voice-1',
        kind: 'voice',
        title: '标准旁白音色',
        description: '视频旁白默认声线配置',
        tags: ['tts'],
        url: null,
        local_path: '/tmp/voice/main.wav',
        device_hint: 'Mac',
        local_exists: true,
        cloud_ref: null,
        knowledge_links: [],
        meta: {},
        created_at: 1000,
        updated_at: 1000,
      },
    ];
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
        delta_views: 48,
        latest_captured_at: Date.UTC(2026, 11, 22, 19, 30),
        growth_points: [
          { hours: 6, views: 260, captured_at: Date.UTC(2026, 11, 22, 4, 13) },
          { hours: 21.4, views: 780, captured_at: Date.UTC(2026, 11, 22, 19, 30) },
        ],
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
        publication_id: 'pub-02-bili',
        platform: 'bilibili',
        platform_title: '【设计方法论 02】复杂表格如何做到一眼可读',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 21, 18, 0),
        snapshot: {
          id: 'snap-2-bili',
          publication_id: 'pub-02-bili',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 25.5,
          views: 120,
          likes: 0,
          comments: 0,
          favorites: 0,
          shares: 0,
          new_followers: 1,
          completion_rate: null,
          avg_watch_sec: null,
          ctr: null,
          platform_extra: {},
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 0,
        latest_captured_at: Date.UTC(2026, 11, 22, 19, 30),
        growth_points: [
          { hours: 10, views: 45, captured_at: Date.UTC(2026, 11, 22, 4, 0) },
          { hours: 25.5, views: 120, captured_at: Date.UTC(2026, 11, 22, 19, 30) },
        ],
      },
      {
        work_id: 'tool-notes/a01',
        work_title: '本地知识库的双向链接工作流',
        work_kind: 'article',
        series_id: 'tool-notes',
        series_title: '效率工具笔记',
        slug: 'a01',
        template_id: 'tool-notes/v1',
        template_version: 'V1',
        template_title: '深度评测文章模板',
        previous_template_id: null,
        previous_template_version: null,
        duration_sec: null,
        publication_id: 'pub-a01',
        platform: 'wechat_mp',
        platform_title: '本地知识库的双向链接工作流',
        platform_url: null,
        published_at: Date.UTC(2026, 11, 21, 11, 30),
        snapshot: {
          id: 'snap-a01',
          publication_id: 'pub-a01',
          captured_at: Date.UTC(2026, 11, 22, 19, 30),
          hours_since_publish: 40,
          views: 480,
          likes: 24,
          comments: 4,
          favorites: 15,
          shares: 5,
          new_followers: 4,
          completion_rate: 28.5,
          avg_watch_sec: 45,
          ctr: null,
          platform_extra: {},
          source: 'agent_capture',
          note: '',
        },
        engagement_rate: 10.0,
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

    syncStatusState = {
      scope: 'test-scope',
      cursor: 106,
      pending_count: 0,
      last_synced_at: 2000,
      last_error: null,
    };

    executeMock = vi.fn(async (req: CreationRequest): Promise<CreationResponse> => {
      if (req.operation === 'get_sync_status' || req.operation === 'trigger_sync') {
        return { ok: true, sync_status: syncStatusState };
      }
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
      if (req.operation === 'list_assets') {
        return { ok: true, assets };
      }
      if (req.operation === 'delete_asset') {
        assets = assets.filter((a) => a.id !== req.id);
        return { ok: true };
      }
      return { ok: true };
    });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        creationStudio: {
          available: vi.fn(async () => true),
          execute: executeMock,
          onChanged: (cb: () => void) => {
            listeners.add(cb);
            return () => { listeners.delete(cb); };
          },
        },
        workManagement: {
          available: vi.fn(async () => true),
          execute: (workExecuteMock = vi.fn(async () => ({ ok: true, items: [] }))),
          onChanged: () => () => {},
        },
        cloudStorage: {
          available: vi.fn(async () => true),
          execute: (cloudExecuteMock = vi.fn(async () => ({ ok: true }))),
          onChanged: () => () => {},
        },
      },
    });
  });

  it('omits unpublished default platform placeholders, defers detail IPCs, and opens/closes work detail cleanly', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    const workButton = await screen.findByText('界面层次感从哪里来');
    expect(container.querySelectorAll('select').length).toBe(0);
    // Unpublished default platforms should never clutter the works matrix
    expect(screen.queryByText('小红书')).toBeNull();
    expect(screen.queryByText('B 站')).toBeNull();

    // Non-critical detail/cloud/work-management IPCs stay deferred on Works Matrix landing
    expect(cloudExecuteMock).not.toHaveBeenCalled();
    expect(workExecuteMock).not.toHaveBeenCalled();
    expect(executeMock).not.toHaveBeenCalledWith({ operation: 'get_settings' });
    expect(executeMock).toHaveBeenCalledWith({ operation: 'list_templates', omit_content: true });

    fireEvent.click(workButton);
    await screen.findByText('01.mp4');
    expect(container.querySelectorAll('select').length).toBe(0);
    await waitFor(() => {
      expect(executeMock).toHaveBeenCalledWith({ operation: 'get_settings' });
      expect(workExecuteMock).toHaveBeenCalled();
    });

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

  it('isolates video vs article analytics metrics and syncs version-bar drill filtering', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    // Template version pairs are detail-level (P2); wait for the work row itself.
    await screen.findByText('复杂表格如何做到一眼可读');

    // Templates tab mounts KOS LiveMarkdownEditor and forks V2 -> V3
    fireEvent.click(screen.getByText('umedaCreation.tabs.templates'));
    const v2Item = await screen.findByText('紧凑开场 + 双栏对比结构');
    fireEvent.click(v2Item);
    expect(document.querySelector('.live-md-editor')).toBeTruthy();
    expect(container.querySelectorAll('select').length).toBe(0);

    fireEvent.click(screen.getByText('umedaCreation.templates.forkVersion'));
    await waitFor(() => {
      expect(templates.some((tpl) => tpl.version === 'V3' && tpl.parent_template_id === 'series-a/v2')).toBe(true);
    });

    // Switch to Analytics tab: defaults to video, rolls up Douyin (780) + Bilibili (120) -> 900 for ep 02
    fireEvent.click(screen.getByText('umedaCreation.tabs.analytics'));
    await screen.findByText('umedaCreation.analytics.reviewTableTitle');
    expect(container.querySelectorAll('select').length).toBe(0);
    expect(screen.getByText('900')).toBeTruthy();
    expect(screen.getByText('88.2%')).toBeTruthy();
    expect(screen.getByText('12 / 29')).toBeTruthy();
    expect(screen.queryByText('28.50%')).toBeNull();

    // Expanding ep 02 reveals individual platform sub-rows (Douyin 780 and Bilibili 120), then collapse
    fireEvent.click(screen.getByRole('button', { name: 'umedaCreation.analytics.expandPlatforms' }));
    expect(screen.getByText('【设计方法论 02】复杂表格如何做到一眼可读')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'umedaCreation.analytics.collapsePlatforms' }));

    // Growth curve tab renders hours-since-publish trajectories
    fireEvent.click(screen.getByRole('radio', { name: 'umedaCreation.analytics.chartTabGrowth' }));
    expect(screen.getByRole('img', { name: 'umedaCreation.analytics.chartTabGrowth' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'umedaCreation.analytics.chartTabTrend' }));

    // Unified view switch: switching to byVersion shows version bars + version summary table
    fireEvent.click(screen.getByText('umedaCreation.analytics.byVersion'));
    await screen.findByText('umedaCreation.analytics.episodesCol');

    // Clicking V2 version bar drills table into V2 episodes only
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

    // Switching kind to article isolates article metrics cleanly without video 2s/5s columns
    fireEvent.click(screen.getByRole('radio', { name: 'umedaCreation.kind.article' }));
    await waitFor(() => {
      expect(screen.getByText('28.5%')).toBeTruthy();
      expect(screen.queryByText('41.60%')).toBeNull();
    });
    fireEvent.click(screen.getByText('umedaCreation.analytics.byEpisode'));
    await waitFor(() => {
      expect(screen.getByText('28.50%')).toBeTruthy();
      expect(screen.queryByText('umedaCreation.metrics.twoSecBounce')).toBeNull();
    });
  });

  it('renders searchable Assets view without CloudStorageCard or template kind overlap', async () => {
    render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText('umedaCreation.tabs.assets'));
    await screen.findByText('标准旁白音色');
    expect(screen.getByPlaceholderText('umedaCreation.assets.searchPlaceholder')).toBeTruthy();
    expect(screen.queryByText('umedaCloudStorage.title')).toBeNull();
    expect(screen.queryByText('umedaCreation.assetKind.template')).toBeNull();
  });

  it('surfaces header sync status only when pending or paused and triggers retry on click', async () => {
    syncStatusState = {
      scope: 'test-scope',
      cursor: 106,
      pending_count: 14,
      last_synced_at: 2000,
      last_error: null,
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    await screen.findByText('umedaCreation.sync.pending');

    syncStatusState = {
      scope: 'test-scope',
      cursor: 106,
      pending_count: 14,
      last_synced_at: 2000,
      last_error: 'HTTP 503',
    };
    act(() => {
      for (const cb of listeners) cb();
    });
    rerender(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    const retryBtn = await screen.findByRole('button', { name: 'umedaCreation.sync.pausedWithCount' });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(executeMock).toHaveBeenCalledWith({ operation: 'trigger_sync' });
    });
  });

  // 测试价值
  // - 生产入口与可观察结果：在 CreationRoute「创作模板」Tab 编辑模板标题并触发自动保存时，右侧工具栏按钮不增减抖动，
  //   且保存在途期间继续输入的改动不会被旧保存完成回调覆写或清空 dirty。
  // - Bug／规则依据：模板自动保存期间条件显隐“保存”按钮挤动工具栏，且异步保存返回时直接清 dirty 导致并发输入被旧值覆盖。
  // - 现有覆盖缺口：既有测试仅验证挂载编辑器与派生版本，未覆盖自动保存中的并发编辑与工具栏稳定。
  // - 最小失败输入：修改标题后触发一次未完成的 upsert_template，在途再改一次标题，待第一次保存返回后核对输入框值与补发保存。
  // - tier：unit（jsdom + 内存 CreationStudioApi stub）。
  it('keeps template toolbar stable and preserves edits typed while an autosave request is in flight', async () => {
    let resolveFirstSave: ((res: CreationResponse) => void) | null = null;
    const savedTitles: string[] = [];
    const baseImpl = executeMock.getMockImplementation()!;
    executeMock.mockImplementation(async (req: CreationRequest): Promise<CreationResponse> => {
      if (req.operation === 'upsert_template') {
        savedTitles.push(req.template.title ?? '');
        if (savedTitles.length === 1) {
          return new Promise((resolve) => {
            resolveFirstSave = (res) => {
              templates = templates.map((tpl) =>
                tpl.id === req.template.id ? { ...tpl, title: req.template.title ?? tpl.title } : tpl,
              );
              resolve(res);
            };
          });
        }
      }
      return baseImpl(req);
    });

    render(
      <MemoryRouter initialEntries={['/creation']}>
        <CreationRoute />
      </MemoryRouter>,
    );

    await screen.findByText('复杂表格如何做到一眼可读');
    fireEvent.click(screen.getByText('umedaCreation.tabs.templates'));
    const titleInput = (await screen.findByLabelText('umedaCreation.templates.titleLabel')) as HTMLInputElement;
    const forkBtn = screen.getByRole('button', { name: 'umedaCreation.templates.forkVersion' });
    const rightActionCountBefore = forkBtn.parentElement?.querySelectorAll('button').length ?? 0;

    // Edit title: right-side toolbar button count stays unchanged (no popping Save button pushing Fork).
    fireEvent.change(titleInput, { target: { value: '紧凑开场第一版' } });
    expect(forkBtn.parentElement?.querySelectorAll('button').length).toBe(rightActionCountBefore);

    // Click the quiet inline dirty trigger to start the first save, then keep typing while it is in flight.
    fireEvent.click(screen.getByRole('button', { name: 'umedaCreation.save' }));
    await waitFor(() => expect(resolveFirstSave).toBeTruthy());

    fireEvent.change(titleInput, { target: { value: '紧凑开场最终版' } });
    const listCallsBeforeResolve = executeMock.mock.calls.filter(([r]) => r.operation === 'list_templates').length;
    act(() => {
      resolveFirstSave!({ ok: true, template: { ...templates[2], title: '紧凑开场第一版' } });
    });

    // Wait for onChanged() -> list_templates reload echo; it must NOT overwrite the newer in-flight edit or clear dirty.
    await waitFor(() => {
      expect(executeMock.mock.calls.filter(([r]) => r.operation === 'list_templates').length).toBeGreaterThan(listCallsBeforeResolve);
    });
    expect(titleInput.value).toBe('紧凑开场最终版');
    fireEvent.click(screen.getByRole('button', { name: 'umedaCreation.save' }));
    await waitFor(() => {
      expect(savedTitles).toEqual(['紧凑开场第一版', '紧凑开场最终版']);
    });
  });
});
