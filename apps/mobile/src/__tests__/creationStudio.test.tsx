// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：CreationScreen 四个视图（作品矩阵、创作模板、复盘对比、内容资产）与详情交互：
 *   验证正常已同步态静默不显示同步行、作品页以轻量摘要替代 2×2 大 KPI 卡、写作作品仅展示文章阶段、
 *   创作模板派生新版本、复盘页隔离视频/写作口径并按版本条联动筛选明细，以及内容资产列表展示与系统 Vault 隔离检查。
 * - 规则依据：docs/dev-rules/umeda-client-architecture.md（移动端原生页面直接消费本地 SQLite + Vault 同步运行时）。
 * - 现有覆盖缺口：验证异常显性化同步静默、文章阶段过滤防误选、视频/写作复盘口径隔离不回归。
 * - 最小失败输入：已同步态仍渲染绿点；复盘对比混算文章与视频；切换 Tab 或筛选时崩溃。
 * - tier：unit（替换 runtime 端口，无网络/文件系统/真实等待）。
 */
import { act, createElement as el } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CREATION_VAULT_ID, isSystemVaultId } from '@umeda/device-link';
import type {
  CreationAsset,
  CreationMetricComparisonRow,
  CreationRequest,
  CreationResponse,
  CreationTemplate,
  CreationWorkDetail,
  CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';

const h = vi.hoisted(() => ({
  execute: vi.fn<(req: CreationRequest) => Promise<CreationResponse>>(),
  wake: vi.fn(),
  listeners: new Set<() => void>(),
  openURL: vi.fn(async () => true),
}));

vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const View = ({ children, testID, accessibilityLabel }: any) =>
    createElement('div', { 'data-testid': testID, 'aria-label': accessibilityLabel }, children);
  return {
    View,
    ScrollView: View,
    KeyboardAvoidingView: View,
    Modal: ({ visible, children }: any) => (visible ? createElement('div', { role: 'dialog' }, children) : null),
    Pressable: ({ children, onPress, disabled, testID, accessibilityLabel, accessibilityState }: any) =>
      createElement(
        'button',
        {
          onClick: onPress,
          disabled,
          'data-testid': testID,
          'aria-label': accessibilityLabel,
          'aria-selected': accessibilityState?.selected,
        },
        children,
      ),
    ActivityIndicator: () => createElement('span', { role: 'status' }, 'Loading'),
    Platform: { OS: 'ios' },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Alert: { alert: vi.fn() },
    Linking: { openURL: h.openURL },
  };
});

vi.mock('react-native-svg', async () => {
  const { createElement } = await import('react');
  const Box = ({ children }: any) => createElement('div', {}, children);
  return { default: Box, Svg: Box, Rect: Box, Path: Box, Circle: Box, Line: Box, Text: Box };
});

vi.mock('@/components/AppText', () => ({
  Text: ({ children, testID }: any) => el('span', { 'data-testid': testID }, children),
  TextInput: ({ value, onChangeText, accessibilityLabel, placeholder, testID }: any) =>
    el('input', {
      value: value ?? '',
      'data-testid': testID,
      'aria-label': accessibilityLabel ?? placeholder,
      onChange: (e: any) => onChangeText?.(e.target.value),
    }),
}));

vi.mock('@/components/MobilePrimitives', () => ({
  MainWindowOptionButton: ({ label, onPress, testID, selected }: any) =>
    el('button', { onClick: onPress, 'data-testid': testID, 'aria-selected': selected }, label),
  MainWindowActionButton: ({ action }: any) =>
    el('button', { onClick: action.onPress, 'data-testid': action.testID }, action.label),
  MainWindowEmptyState: ({ title, copy, children }: any) => el('div', {}, title, copy, children),
  MainWindowMetric: ({ label, value }: any) => el('div', {}, `${label}:${value}`),
  SummaryStrip: ({ children }: any) => el('div', {}, children),
}));

vi.mock('@/components/QuietSyncIndicator', () => ({ QuietSyncIndicator: () => null }));
vi.mock('@/components/SwipeBackContainer', () => ({
  SwipeBackContainer: ({ children, testID }: any) => el('div', { 'data-testid': testID }, children),
}));
vi.mock('@/platform/chrome/showActionMenu', () => ({ showActionMenu: vi.fn(async () => ({ kind: 'cancel' })) }));
vi.mock('expo-router', () => ({ Stack: { Screen: () => null } }));
vi.mock('@/session/HomeHeaderGlassButton', () => ({
  HomeHeaderGlassButton: ({ children, onPress, testID }: any) => el('button', { onClick: onPress, 'data-testid': testID }, children),
}));
vi.mock('@/session/MarkdownFileReader', () => ({
  MarkdownFileReader: ({ markdown }: any) => el('article', { 'data-testid': 'markdown.reader' }, markdown),
}));
const ownerSnapshot = { accountKey: 'local', generation: 1, switching: false };
vi.mock('@/auth/authOwnerGeneration', () => ({
  subscribeMobileAuthOwner: () => () => {},
  getMobileAuthOwner: () => ownerSnapshot,
}));
vi.mock('@/device-link/selfHostedRelay', () => ({ useSelfHostedRelayRouteGeneration: () => 1 }));
vi.mock('@/platform/AdaptiveWindowContext', () => ({
  useAdaptiveWindow: () => ({
    width: 390,
    height: 844,
    insets: { top: 44, left: 0, right: 0, bottom: 20 },
    regularWidth: false,
    regularHeight: false,
    barEdge: 'none',
    regions: [],
    reservedRegionsSupported: false,
  }),
}));
vi.mock('@/navigation/PrimaryNavigationContext', () => ({
  usePrimaryNavigation: () => ({ openMenu: vi.fn(), persistent: false, registerLeaveGuard: () => () => {} }),
}));
vi.mock('lucide-react-native', () =>
  Object.fromEntries(
    [
      'BarChart3', 'Check', 'ChevronDown', 'ChevronLeft', 'ChevronRight', 'Cloud', 'Copy', 'ExternalLink',
      'FileText', 'Film', 'GitBranch', 'HardDrive', 'Link2', 'Menu', 'MoreHorizontal', 'Pencil', 'Plus', 'RefreshCw',
      'Search', 'SlidersHorizontal', 'Trash2', 'X',
    ].map((name) => [name, () => null]),
  ),
);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }),
}));
vi.mock('@/theme', async () => {
  const tokens = await import('@/theme/tokens');
  return {
    ...tokens,
    monoFont: 'Menlo',
    useTheme: () => ({ colors: tokens.lightColors, mode: 'light' }),
    useThemedStyles: (factory: any) => factory(tokens.lightColors),
  };
});
vi.mock('@/creation-studio/runtime', () => ({
  mobileCreation: () => ({
    key: 'test',
    execute: h.execute,
    isSyncing: () => false,
    wake: h.wake,
    pause: vi.fn(),
    stop: vi.fn(),
  }),
  subscribeCreationChanges: (listener: () => void) => {
    h.listeners.add(listener);
    return () => h.listeners.delete(listener);
  },
}));

import CreationScreen from '@/creation-studio/CreationScreen';

const sampleTemplates: CreationTemplate[] = [
  {
    id: 'naval/v2',
    kind: 'video',
    series_id: 'naval',
    series_title: '纳瓦尔宝典',
    version: 'V2',
    title: '双画布标准版',
    summary: '9:16 双画布',
    content_md: '## V2 Blueprint\n- Standard opening',
    parent_template_id: null,
    status: 'archived',
    tags: ['naval'],
    knowledge_links: [],
    meta: {},
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
  },
  {
    id: 'naval/v3',
    kind: 'video',
    series_id: 'naval',
    series_title: '纳瓦尔宝典',
    version: 'V3',
    title: '黄金5秒反差开场',
    summary: '零术语反差钩子',
    content_md: '## V3 Hook\n- Contrast hook in first 5s',
    parent_template_id: 'naval/v2',
    status: 'active',
    tags: ['hook'],
    knowledge_links: [],
    meta: {},
    created_at: 1_700_050_000_000,
    updated_at: 1_700_050_000_000,
  },
];

const sampleWork: CreationWorkWithPublications = {
  id: 'naval/ep04',
  kind: 'video',
  series_id: 'naval',
  series_title: '纳瓦尔宝典',
  slug: 'ep04',
  title: '杠杆的真相',
  summary: '讲解代码与媒体杠杆',
  stage: 'published',
  template_id: 'naval/v3',
  previous_template_id: 'naval/v2',
  artifacts: [
    {
      id: 'art-1',
      role: 'video',
      label: '成片 MP4',
      path: '/Users/asong/Videos/ep04.mp4',
      device_hint: 'MacBook Pro',
    },
  ],
  production_meta: { duration_sec: 380 },
  work_project_id: null,
  work_task_id: null,
  knowledge_links: [],
  tags: ['leverage'],
  created_at: 1_700_100_000_000,
  updated_at: 1_700_100_000_000,
  archived_at: null,
  publications: [
    {
      id: 'pub-dy-4',
      work_id: 'naval/ep04',
      platform: 'douyin',
      status: 'published',
      platform_title: '纳瓦尔：普通人如何用杠杆？',
      caption: '',
      tags: [],
      cover_variant: '3x4',
      collection_name: null,
      platform_item_id: 'dy-4',
      platform_url: 'https://douyin.example/4',
      account_name: null,
      published_at: 1_700_100_000_000,
      notes: '',
      extra: {},
      created_at: 1_700_100_000_000,
      updated_at: 1_700_100_000_000,
      latest_metrics: {
        id: 'snap-1',
        publication_id: 'pub-dy-4',
        captured_at: 1_700_172_000_000,
        hours_since_publish: 20,
        views: 18500,
        likes: 640,
        comments: 42,
        favorites: 310,
        shares: 88,
        new_followers: 55,
        completion_rate: 36.5,
        avg_watch_sec: 24.5,
        ctr: null,
        platform_extra: { two_sec_bounce_rate: 39.2, five_sec_completion_rate: 25.4, feed_ratio: 91.2 },
        source: 'agent_capture',
        note: '',
      },
      snapshot_count: 1,
    },
  ],
};

const sampleDetail: CreationWorkDetail = {
  work: sampleWork,
  publications: sampleWork.publications,
  snapshots_by_publication: {
    'pub-dy-4': [sampleWork.publications[0].latest_metrics!],
  },
};

const sampleComparisons: CreationMetricComparisonRow[] = [
  {
    work_id: sampleWork.id,
    work_title: sampleWork.title,
    work_kind: 'video',
    series_id: 'naval',
    series_title: '纳瓦尔宝典',
    slug: 'ep04',
    template_id: 'naval/v3',
    template_version: 'V3',
    template_title: '黄金5秒反差开场',
    previous_template_id: 'naval/v2',
    previous_template_version: 'V2',
    duration_sec: 380,
    publication_id: 'pub-dy-4',
    platform: 'douyin',
    platform_title: '纳瓦尔：普通人如何用杠杆？',
    platform_url: 'https://douyin.example/4',
    published_at: 1_700_100_000_000,
    snapshot: sampleWork.publications[0].latest_metrics!,
    engagement_rate: 5.84,
    delta_views: 320,
    latest_captured_at: 1_700_172_000_000,
  },
  {
    work_id: sampleWork.id,
    work_title: sampleWork.title,
    work_kind: 'video',
    series_id: 'naval',
    series_title: '纳瓦尔宝典',
    slug: 'ep04',
    template_id: 'naval/v3',
    template_version: 'V3',
    template_title: '黄金5秒反差开场',
    previous_template_id: 'naval/v2',
    previous_template_version: 'V2',
    duration_sec: 380,
    publication_id: 'pub-bili-4',
    platform: 'bilibili',
    platform_title: '【纳瓦尔宝典 04】杠杆的真相',
    platform_url: null,
    published_at: 1_700_090_000_000,
    snapshot: {
      id: 'snap-bili-1',
      publication_id: 'pub-bili-4',
      captured_at: 1_700_172_000_000,
      hours_since_publish: 23,
      views: 500,
      likes: 18,
      comments: 2,
      favorites: 10,
      shares: 1,
      new_followers: 2,
      completion_rate: null,
      avg_watch_sec: null,
      ctr: null,
      platform_extra: {},
      source: 'agent_capture',
      note: '',
    },
    engagement_rate: 6.2,
    latest_captured_at: 1_700_172_000_000,
  },
  {
    work_id: 'notes/a01',
    work_title: '深度长文测试',
    work_kind: 'article',
    series_id: 'notes',
    series_title: '工具笔记',
    slug: 'a01',
    template_id: null,
    template_version: null,
    template_title: null,
    previous_template_id: null,
    previous_template_version: null,
    duration_sec: null,
    publication_id: 'pub-art-1',
    platform: 'wechat_mp',
    platform_title: '深度长文测试',
    platform_url: null,
    published_at: 1_700_100_000_000,
    snapshot: {
      id: 'snap-art-1',
      publication_id: 'pub-art-1',
      captured_at: 1_700_172_000_000,
      hours_since_publish: 18,
      views: 920,
      likes: 40,
      comments: 6,
      favorites: 22,
      shares: 10,
      new_followers: 8,
      completion_rate: 31.2,
      avg_watch_sec: 64,
      ctr: null,
      platform_extra: {},
      source: 'agent_capture',
      note: '',
    },
    engagement_rate: 8.48,
  },
];

const sampleAssets: CreationAsset[] = [
  {
    id: 'asset-voice-1',
    kind: 'voice',
    title: 'Sulafat 旁白音色',
    description: '整集配音预设',
    tags: ['tts'],
    url: 'https://example.com/voice',
    local_path: '/Users/asong/voice/sulafat.wav',
    device_hint: 'MacBook Pro',
    cloud_ref: null,
    knowledge_links: [],
    meta: {},
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
  },
];

describe('Mobile CreationScreen', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    h.execute.mockImplementation(async (req) => {
      switch (req.operation) {
        case 'list_works':
          return {
            ok: true,
            works: [sampleWork],
            stats: {
              total_works: 1,
              video_works: 1,
              article_works: 0,
              published_publications: 1,
              total_views: 18500,
              total_likes: 640,
              total_favorites: 310,
              total_new_followers: 55,
              avg_completion_rate: 36.5,
            },
          };
        case 'get_work':
          return { ok: true, detail: sampleDetail };
        case 'list_templates':
          return { ok: true, templates: sampleTemplates };
        case 'query_metrics':
          return { ok: true, comparisons: sampleComparisons };
        case 'list_assets':
          return { ok: true, assets: sampleAssets };
        case 'get_settings':
          return { ok: true, settings: { default_platforms_by_kind: { video: ['douyin', 'bilibili'] } } };
        case 'get_sync_status':
          return {
            ok: true,
            sync_status: { scope: 's', cursor: 5, pending_count: 0, last_synced_at: 1_700_200_000_000, last_error: null },
          };
        case 'upsert_template':
          return { ok: true, template: { ...sampleTemplates[1], id: 'naval/v4', version: 'V4' } };
        case 'list_article_bundles':
          return {
            ok: true,
            article_bundles: [
              {
                work_id: 'blog/tech/ai-engineering/agent-loop',
                blog_slug: 'tech/ai-engineering/agent-loop',
                publish_enabled: true,
                frontmatter: {
                  title: 'Agent Loop 架构拆解',
                  date: '2026-12-20',
                  author: '阿松',
                  tags: ['Agent'],
                  channel: 'tech',
                  column: 'ai-engineering',
                  excerpt: '移动端测试文章摘要',
                  coverImage: '',
                  pinned: false,
                  hidden: false,
                },
                content_md: '## 正文\n\n测试内容',
                embeds: [],
                media_refs: [],
                published_rev: 'rev-1',
                published_hash: 'abc',
                published_at: 1_700_100_000_000,
                updated_at: 1_700_100_000_000,
              },
            ],
          };
        case 'get_blog_site_schema':
          return {
            ok: true,
            blog_schema: {
              version: 1,
              channels: {
                tech: { name: '技术', description: '', columns: { 'ai-engineering': { name: 'AI 工程', description: '' } } },
              },
              deprecated_tags: {},
              max_recommended_tags: 5,
              mdx_components: ['ArticleWidget', 'KosWhiteboard'],
              fetched_at: 1_700_100_000_000,
            },
          };
        case 'get_blog_graph':
          return { ok: true, blog_graph: { trails: [], relations: [], updated_at: 0 } };
        case 'upsert_article_bundle':
          return { ok: true };
        case 'preview_blog_article':
          return { ok: true, preview_url: 'https://asong.one/api/preview?id=p1&token=t1' };
        case 'publish_blog':
          return { ok: true, published_rev: 'rev-2', published_count: 1, revalidated: true };
        case 'list_stamps_state':
          return {
            ok: true,
            stamps_state: {
              stations: [
                {
                  id: 'ibaraki',
                  name: '茨木駅',
                  line: 'JR京都線',
                  city: '茨木',
                  prefecture: '大阪府',
                  region: '近畿',
                  operator: 'JR西日本',
                  updated_at: 1_700_100_000_000,
                },
              ],
              stamps: [
                {
                  id: '090',
                  station_id: 'ibaraki',
                  date: '2025/05/25',
                  images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrw-ibaraki.jpg' },
                  story: '茨木站故事测试',
                  size: 'square',
                  relation_roles: ['生活主场'],
                  linked_post_slugs: [],
                  knowledge_links: [],
                  memories: [],
                  publish_enabled: true,
                  published_rev: null,
                  published_at: null,
                  updated_at: 1_700_100_000_000,
                },
              ],
              routes: [],
              journeys: [],
            },
          };
        case 'upsert_stamp':
          return { ok: true };
        case 'publish_stamps':
          return { ok: true, published_rev: 'stamps-1', published_count: 1 };
        default:
          return { ok: true };
      }
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const click = async (selector: string) => {
    const elNode = host.querySelector<HTMLButtonElement>(selector);
    expect(elNode, `missing button ${selector}`).not.toBeNull();
    await act(async () => {
      elNode!.click();
    });
  };

  it('silences normal sync state, isolates analytics by kind, and navigates all four Creation tabs', async () => {
    expect(isSystemVaultId(CREATION_VAULT_ID)).toBe(true);
    expect(isSystemVaultId('umeda-default')).toBe(false);

    await act(async () => {
      root.render(<CreationScreen />);
    });

    // 1. Quiet normal sync state (no green dot / synced text when synced cleanly)
    expect(host.querySelector('[data-testid="creation.syncNow"]')).toBeNull();

    // 2. Works tab shows quiet summary + filter bar (no 2×2 KPI card) and opens detail
    expect(host.querySelector('[data-testid="creation.works.kpi"]')).toBeNull();
    expect(host.querySelector('[data-testid="creation.works.summary"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="creation.works.filterBar"]')).not.toBeNull();
    expect(host.textContent).toContain('杠杆的真相');
    // Template version pair is detail-level (P2): absent from the list row, shown once the work opens.
    expect(host.querySelector('[data-testid="creation.work.row.naval/ep04"]')?.textContent).not.toContain('V2→V3');
    await click('[data-testid="creation.work.row.naval/ep04"]');
    expect(host.textContent).toContain('纳瓦尔：普通人如何用杠杆？');
    expect(host.textContent).toContain('V2→V3');
    expect(host.textContent).toContain('成片 MP4');
    await click('[data-testid="creation.back"]');

    // 3. Templates tab renders versions, opens Markdown reader, and forks next version
    await click('[data-testid="creation.tab.templates"]');
    expect(host.textContent).toContain('黄金5秒反差开场');
    await click('[data-testid="creation.template.row.naval/v3"]');
    expect(host.querySelector('[data-testid="markdown.reader"]')?.textContent).toContain('Contrast hook in first 5s');
    await click('[data-testid="creation.template.fork"]');
    expect(h.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'upsert_template',
        template: expect.objectContaining({ version: 'V4', parent_template_id: 'naval/v3' }),
      }),
    );
    await click('[data-testid="creation.back"]');

    // 4. Analytics tab rolls up Douyin (18.5k) + Bilibili (500) -> 1.9w per work and isolates video vs article
    await click('[data-testid="creation.tab.analytics"]');
    expect(host.querySelector('[data-testid="creation.analytics.version.naval/v3"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="creation.analytics.row.work:naval/ep04"]')).not.toBeNull();
    expect(host.textContent).toContain('1.9w');
    expect(host.querySelector('[data-testid="creation.analytics.row.pub-art-1"]')).toBeNull();
    await click('[data-testid="creation.analytics.expand.naval/ep04"]');
    expect(host.textContent).toContain('500');

    await click('[data-testid="creation.analytics.kind.article"]');
    expect(host.querySelector('[data-testid="creation.analytics.row.pub-art-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="creation.analytics.row.work:naval/ep04"]')).toBeNull();

    // 5. Assets tab renders reusable content assets
    await click('[data-testid="creation.tab.assets"]');
    expect(host.textContent).toContain('Sulafat 旁白音色');
    // Linked assets open on the phone; description and Mac-local path stay in the edit sheet (P2).
    const assetRow = host.querySelector('[data-testid="creation.asset.row.asset-voice-1"]');
    expect(assetRow?.textContent).not.toContain('/Users/asong/voice/sulafat.wav');
    expect(assetRow?.textContent).not.toContain('整集配音预设');

    // 6. Blog tab lists synced blog posts, opens editor, triggers live preview & publish
    await click('[data-testid="creation.space.site"]');
    expect(host.textContent).toContain('Agent Loop 架构拆解');
    await click('[data-testid="creation.blog.row.blog/tech/ai-engineering/agent-loop"]');
    await click('[data-testid="creation.blog.preview"]');
    expect(h.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'preview_blog_article',
        work_id: 'blog/tech/ai-engineering/agent-loop',
      }),
    );
    expect(h.openURL).toHaveBeenCalledWith('https://asong.one/api/preview?id=p1&token=t1');
    await click('[data-testid="creation.blog.publishDetail"]');
    expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'publish_blog' }));
    await click('[data-testid="creation.back"]');

    // 7. Site -> Stamps sub-tab lists synced stations, opens detail, saves & publishes snapshot
    await click('[data-testid="creation.tab.stamps"]');
    expect(host.textContent).toContain('茨木駅');
    await click('[data-testid="creation.stamps.row.090"]');
    await click('[data-testid="creation.stamps.save"]');
    expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'upsert_stamp' }));
    await click('[data-testid="creation.stamps.publishDetail"]');
    expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'publish_stamps' }));
  });
});
