import { MemoryRouter } from 'react-router-dom';
import { mountPage, subscription } from '../../ui-page/harness';
import type {
  CreationMetricComparisonRow,
  CreationRequest,
  CreationResponse,
  CreationTemplate,
  CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import { CreationRoute } from '../../../src/renderer/features/creation-studio/CreationPage';
import { extremeArticles, extremeStamps, extremeStats, extremeWorks } from './extremeData';

const now = Date.UTC(2026, 11, 22, 19, 30);
const HOUR = 3_600_000;

const templates: CreationTemplate[] = [
  {
    id: 'design-notes/v1',
    kind: 'video',
    series_id: 'design-notes',
    series_title: '设计方法论',
    version: 'V1',
    title: '标准拆解初版',
    summary: '常规案例开场 + 三段式讲解',
    content_md: '## V1 初始结构\n- 案例背景介绍\n- 三段式拆解\n- 总结与结尾\n',
    parent_template_id: null,
    status: 'archived',
    tags: ['video'],
    knowledge_links: [],
    meta: {},
    created_at: now - 120 * HOUR,
    updated_at: now - 120 * HOUR,
  },
  {
    id: 'design-notes/v2',
    kind: 'video',
    series_id: 'design-notes',
    series_title: '设计方法论',
    version: 'V2',
    title: '紧凑开场 + 双栏对比结构',
    summary: '前段直入核心问题，增加改前改后对照卡片',
    content_md: `## 本版目标与改动
- **核心目标**：缩短开场铺垫，提高前段留存
- **相对 V1 改动**：取消冗长背景介绍，直接展示正反案例对比

## 内容结构
| 段落 | 目标时长 | 核心要点 | 备注 |
| --- | --- | --- | --- |
| 开场提问 | 0:00 - 0:06 | 抛出高频痛点与反例 | 对比图示 |
| 核心方法 | 0:06 - 2:20 | 3 个可迁移原则 | 案例逐条拆解 |
| 总结清单 | 2:20 - 3:00 | 可直接套用的检查项 | 结论卡片 |

## 发布检查清单
- [x] 核对封面文字在列表中的清晰度
- [x] 检查前 5 秒节奏与信息密度
- [ ] 发布后 24h 记录数据快照
`,
    parent_template_id: 'design-notes/v1',
    status: 'active',
    tags: ['structure', 'checklist'],
    knowledge_links: [],
    meta: {},
    created_at: now - 48 * HOUR,
    updated_at: now - 12 * HOUR,
  },
  {
    id: 'design-notes/v3',
    kind: 'video',
    series_id: 'design-notes',
    series_title: '设计方法论',
    version: 'V3',
    title: '短节奏实战版',
    summary: '全片压缩至 3 分钟内，强化实操演示',
    content_md: '## V3 草案\n- 全片控制在 2.5 - 3 分钟\n- 每节配一个具体操作示例\n',
    parent_template_id: 'design-notes/v2',
    status: 'draft',
    tags: ['compact'],
    knowledge_links: [],
    meta: {},
    created_at: now - 6 * HOUR,
    updated_at: now - 2 * HOUR,
  },
  {
    id: 'tool-notes/v1',
    kind: 'article',
    series_id: 'tool-notes',
    series_title: '效率工具笔记',
    version: 'V1',
    title: '深度评测文章模板',
    summary: '场景痛点 + 实测对比 + 适用建议',
    content_md: '## 文章结构\n- 使用场景\n- 实测结论\n- 适用人群与局限\n',
    parent_template_id: null,
    status: 'active',
    tags: ['article'],
    knowledge_links: [],
    meta: {},
    created_at: now - 72 * HOUR,
    updated_at: now - 36 * HOUR,
  },
];

const episodeSeeds = [
  { series: 'design-notes', seriesTitle: '设计方法论', slug: '01', title: '界面层次感从哪里来', tpl: 'design-notes/v1', prev: null, ageH: 72, views: 620, feed: null, b2: 61.2, c5: 14.8, watch: 9, dur: 320, comp: 1.1, fav: 4, likes: 18, fol: 2 },
  { series: 'design-notes', seriesTitle: '设计方法论', slug: '02', title: '留白为什么比装饰更有效', tpl: 'design-notes/v1', prev: null, ageH: 54, views: 540, feed: 68.5, b2: 55.4, c5: 18.2, watch: 13, dur: 360, comp: 1.35, fav: 5, likes: 21, fol: 3 },
  { series: 'design-notes', seriesTitle: '设计方法论', slug: '03', title: '复杂表格如何做到一眼可读', tpl: 'design-notes/v2', prev: 'design-notes/v1', ageH: 32, views: 780, feed: 88.2, b2: 41.6, c5: 25.4, watch: 22, dur: 295, comp: 2.1, fav: 12, likes: 29, fol: 5 },
  { series: 'design-notes', seriesTitle: '设计方法论', slug: '04', title: '筛选栏为什么不能无限平铺', tpl: 'design-notes/v2', prev: null, ageH: 18, views: 410, feed: 81.4, b2: 44.8, c5: 24.1, watch: 19, dur: 280, comp: 1.85, fav: 7, likes: 16, fol: 3 },
  { series: 'design-notes', seriesTitle: '设计方法论', slug: '05', title: '信息密度与渐进披露的平衡', tpl: 'design-notes/v3', prev: null, ageH: 6, views: 195, feed: 76.0, b2: 38.9, c5: 28.6, watch: 24, dur: 210, comp: 3.4, fav: 6, likes: 14, fol: 2 },
  { series: 'tool-notes', seriesTitle: '效率工具笔记', slug: 'a01', title: '本地知识库的双向链接工作流', tpl: 'tool-notes/v1', prev: null, ageH: 40, views: 480, feed: null, b2: null, c5: null, watch: 45, dur: null, comp: 28.5, fav: 15, likes: 24, fol: 4 },
];

const tplMap = new Map(templates.map((item) => [item.id, item]));

const works: CreationWorkWithPublications[] = episodeSeeds.map((ep) => {
  const pubAt = Math.round(now - ep.ageH * HOUR);
  const isArticle = ep.series === 'tool-notes';
  const pubId = `pub-${ep.slug}`;
  const snap = {
    id: `snap-${ep.slug}`,
    publication_id: pubId,
    captured_at: now,
    hours_since_publish: ep.ageH,
    views: ep.views,
    likes: ep.likes,
    comments: Math.max(0, Math.round(ep.likes / 6)),
    favorites: ep.fav,
    shares: Math.max(0, Math.round(ep.fav / 3)),
    new_followers: ep.fol,
    completion_rate: ep.comp,
    avg_watch_sec: ep.watch,
    ctr: null,
    platform_extra: {
      ...(ep.b2 !== null ? { two_sec_bounce_rate: ep.b2 } : {}),
      ...(ep.c5 !== null ? { five_sec_completion_rate: ep.c5 } : {}),
      ...(ep.feed !== null ? { feed_ratio: ep.feed } : {}),
    },
    source: 'agent_capture' as const,
    note: '',
  };
  return {
    id: `${ep.series}/${ep.slug}`,
    kind: isArticle ? 'article' : 'video',
    series_id: ep.series,
    series_title: ep.seriesTitle,
    slug: ep.slug,
    title: ep.title,
    summary: isArticle ? '围绕日常知识管理场景整理的实测笔记。' : '拆解具体页面设计问题并给出可复用的结构方案。',
    stage: 'published',
    template_id: ep.tpl,
    previous_template_id: ep.prev,
    artifacts: isArticle ? [] : [
      { id: `art-${ep.slug}`, role: 'video', label: `${ep.slug}.mp4`, path: `/tmp/studio/${ep.series}/${ep.slug}.mp4`, size_bytes: 18_400_000, exists: true },
    ],
    production_meta: (ep.dur ? { duration_sec: ep.dur } : {}) as CreationWorkWithPublications['production_meta'],
    work_project_id: null,
    work_task_id: null,
    knowledge_links: [],
    tags: [ep.seriesTitle],
    created_at: pubAt,
    updated_at: now,
    archived_at: null,
    publications: [
      {
        id: pubId,
        work_id: `${ep.series}/${ep.slug}`,
        platform: isArticle ? 'wechat_mp' : 'douyin',
        status: 'published',
        platform_title: ep.title,
        caption: '',
        tags: [],
        cover_variant: isArticle ? null : '3x4',
        collection_name: ep.seriesTitle,
        platform_item_id: `item_${ep.slug}`,
        platform_url: null,
        account_name: null,
        published_at: pubAt,
        notes: '',
        extra: {},
        created_at: pubAt,
        updated_at: now,
        latest_metrics: snap,
        snapshot_count: 1,
      },
    ],
  };
});

const comparisons: CreationMetricComparisonRow[] = works.flatMap((w) => {
  const pub = w.publications[0];
  const snap = pub.latest_metrics!;
  const tpl = w.template_id ? tplMap.get(w.template_id) : undefined;
  const prev = w.previous_template_id ? tplMap.get(w.previous_template_id) : undefined;
  const interactions = (snap.likes ?? 0) + (snap.favorites ?? 0) + (snap.comments ?? 0) + (snap.shares ?? 0);
  const ageH = snap.hours_since_publish ?? 24;
  const views = snap.views ?? 0;
  const baseRow: CreationMetricComparisonRow = {
    work_id: w.id,
    work_title: w.title,
    work_kind: w.kind,
    series_id: w.series_id,
    series_title: w.series_title,
    slug: w.slug,
    template_id: w.template_id ?? null,
    template_version: tpl?.version ?? null,
    template_title: tpl?.title ?? null,
    previous_template_id: w.previous_template_id ?? null,
    previous_template_version: prev?.version ?? null,
    duration_sec: typeof w.production_meta.duration_sec === 'number' ? w.production_meta.duration_sec : null,
    publication_id: pub.id,
    platform: pub.platform,
    platform_title: pub.platform_title,
    platform_url: pub.platform_url,
    published_at: pub.published_at,
    snapshot: snap,
    engagement_rate: views ? Math.round((interactions / views) * 10000) / 100 : null,
    window_match: 'latest',
    delta_views: w.slug === '03' ? 46 : w.slug === '05' ? 28 : null,
    latest_captured_at: now - (w.slug === '01' ? 30 * HOUR : 3 * HOUR),
    current_age_hours: ageH + 3,
    snapshot_count: 3,
    growth_points: [
      { hours: Math.max(2, Math.round(ageH * 0.2)), views: Math.round(views * 0.24), captured_at: now - Math.round(ageH * 0.8) * HOUR },
      { hours: Math.max(4, Math.round(ageH * 0.55)), views: Math.round(views * 0.68), captured_at: now - Math.round(ageH * 0.45) * HOUR },
      { hours: ageH, views, captured_at: now - 3 * HOUR },
    ],
  };

  // Multi-platform realism: episodes 03 and 04 also published on Bilibili (without Douyin 2s/5s funnel fields)
  if (w.slug === '03' || w.slug === '04') {
    const biliViews = w.slug === '03' ? 118 : 64;
    const biliPubId = `${pub.id}-bili`;
    const biliSnap = {
      ...snap,
      id: `${snap.id}-bili`,
      publication_id: biliPubId,
      hours_since_publish: ageH + 12,
      views: biliViews,
      likes: w.slug === '03' ? 6 : 3,
      favorites: w.slug === '03' ? 4 : 2,
      comments: 1,
      shares: 0,
      new_followers: 1,
      completion_rate: null,
      avg_watch_sec: null,
      platform_extra: {},
    };
    const biliRow: CreationMetricComparisonRow = {
      ...baseRow,
      publication_id: biliPubId,
      platform: 'bilibili',
      platform_title: `【设计方法论 ${w.slug}】${w.title}`,
      published_at: (pub.published_at ?? now) - 12 * HOUR,
      snapshot: biliSnap,
      engagement_rate: Math.round((((biliSnap.likes ?? 0) + (biliSnap.favorites ?? 0) + 1) / biliViews) * 10000) / 100,
      delta_views: w.slug === '03' ? 12 : null,
      latest_captured_at: now - 5 * HOUR,
      growth_points: [
        { hours: 10, views: Math.round(biliViews * 0.4), captured_at: now - 24 * HOUR },
        { hours: ageH + 12, views: biliViews, captured_at: now - 5 * HOUR },
      ],
    };
    return [baseRow, biliRow];
  }

  return [baseRow];
});

const assets = [
  {
    id: 'asset-voice-1',
    kind: 'voice',
    title: '标准旁白音色（Sulafat）',
    description: '用于设计方法论系列视频的主旁白音色预设，语速 1.05x，句间停顿 180ms。',
    tags: ['tts', 'video'],
    url: null,
    local_path: '/Users/asong/Studio/presets/sulafat-voice.json',
    device_hint: 'MacBook Pro',
    local_exists: true,
    cloud_ref: null,
    knowledge_links: [],
    meta: {},
    created_at: now - 96 * HOUR,
    updated_at: now - 24 * HOUR,
  },
  {
    id: 'asset-ref-1',
    kind: 'reference',
    title: '高留存前 5 秒对比案例合集（含超长中英混排标题与链接压测 Verification_2026_Final）',
    description: '整理 12 个前 5 秒完播率超过 30% 的产品设计拆解案例，包含开场反差句型与首帧构图规范，超过两行时自动截断避免撑高双栏卡片。',
    tags: ['hook', 'benchmark'],
    url: 'https://example.com/design-hooks-benchmark-collection-2026',
    local_path: null,
    device_hint: null,
    local_exists: false,
    cloud_ref: null,
    knowledge_links: [],
    meta: {},
    created_at: now - 48 * HOUR,
    updated_at: now - 12 * HOUR,
  },
];

const extremeAssets = [
  ...assets,
  {
    id: 'asset-remote-1',
    kind: 'bgm',
    title: 'Lo-fi 背景乐 Loop（在另一台电脑上，无描述，已同步 Drive）',
    description: '',
    tags: [],
    url: null,
    local_path: '/Volumes/Studio/bgm/lofi-loop-final.wav',
    device_hint: 'Mac Studio（客厅）',
    local_exists: false,
    cloud_ref: { provider: 'gdrive', remote_path: 'creation/assets/bgm/lofi-loop-final.wav', web_url: null },
    knowledge_links: [],
    meta: {},
    created_at: now - 10 * HOUR,
    updated_at: now - 2 * HOUR,
  },
];

const emptyStats = {
  total_works: 0,
  video_works: 0,
  article_works: 0,
  published_publications: 0,
  total_views: 0,
  total_likes: 0,
  total_favorites: 0,
  total_new_followers: 0,
  avg_completion_rate: null,
};

void mountPage({
  host: (ctx) => ({
    creationStudio: {
      available: async () => true,
      onChanged: subscription('creation-changed'),
      execute: async (request: CreationRequest): Promise<CreationResponse> => {
        if (request.operation === 'get_settings') {
          return { ok: true, settings: { default_platforms_by_kind: { video: ['douyin', 'bilibili', 'xiaohongshu'], article: ['wechat_mp', 'zhihu', 'x'] } } };
        }
        if (request.operation === 'get_sync_status' || request.operation === 'trigger_sync') {
          return {
            ok: true,
            sync_status: {
              scope: 'fixture',
              cursor: 106,
              pending_count: 0,
              last_synced_at: now,
              last_error: null,
            },
          };
        }
        if (request.operation === 'list_templates') {
          return { ok: true, templates: ctx.case === 'empty' ? [] : templates };
        }
        if (request.operation === 'list_article_bundles') {
          return { ok: true, article_bundles: ctx.case === 'site-articles' ? extremeArticles : [] };
        }
        if (request.operation === 'get_article_bundle') {
          return { ok: true, article_bundle: extremeArticles.find((b) => b.work_id === request.work_id) ?? extremeArticles[0] };
        }
        if (request.operation === 'list_stamps_state') {
          return {
            ok: true,
            stamps_state: ctx.case === 'site-stamps' ? extremeStamps : { stations: [], stamps: [], routes: [], journeys: [] },
          };
        }
        if (request.operation === 'list_assets') {
          const q = request.query?.trim().toLowerCase() ?? '';
          const source = ctx.case === 'empty' ? [] : ctx.case === 'extreme' ? extremeAssets : assets;
          const filtered = source.filter((a) => {
            if (request.kind && a.kind !== request.kind) return false;
            if (q && !a.title.toLowerCase().includes(q) && !a.description.toLowerCase().includes(q)) return false;
            return true;
          });
          return { ok: true, assets: filtered };
        }
        if (request.operation === 'list_works' && ctx.case === 'extreme') {
          return { ok: true, works: extremeWorks, stats: extremeStats };
        }
        if (request.operation === 'list_works' && ctx.case === 'empty') {
          return { ok: true, works: [], stats: emptyStats };
        }
        if (request.operation === 'list_works') {
          return {
            ok: true,
            works,
            stats: {
              total_works: works.length,
              video_works: works.filter((w) => w.kind === 'video').length,
              article_works: works.filter((w) => w.kind === 'article').length,
              published_publications: works.length,
              total_views: episodeSeeds.reduce((s, e) => s + e.views, 0),
              total_likes: episodeSeeds.reduce((s, e) => s + e.likes, 0),
              total_favorites: episodeSeeds.reduce((s, e) => s + e.fav, 0),
              total_new_followers: episodeSeeds.reduce((s, e) => s + e.fol, 0),
              avg_completion_rate: 6.38,
            },
          };
        }
        if (request.operation === 'query_metrics') {
          return { ok: true, comparisons };
        }
        if (request.operation === 'get_work') {
          const pool = ctx.case === 'extreme' ? extremeWorks : works;
          const found = pool.find((w) => w.id === request.id) ?? pool[0];
          return {
            ok: true,
            detail: {
              work: found,
              publications: found.publications,
              snapshots_by_publication: Object.fromEntries(
                found.publications.map((p) => [p.id, p.latest_metrics ? [p.latest_metrics] : []]),
              ),
            },
          };
        }
        return { ok: true };
      },
    },
    workManagement: {
      available: async () => true,
      execute: async () => ({ ok: true, items: [] }),
      onChanged: subscription('work-changed'),
    },
    kosLibrary: {
      available: async () => false,
      call: async () => ({ ok: false, error: 'UNAVAILABLE' }),
      onState: subscription('kos-state'),
    },
  }),
  render: () => (
    <MemoryRouter initialEntries={['/creation']}>
      <CreationRoute />
    </MemoryRouter>
  ),
});
