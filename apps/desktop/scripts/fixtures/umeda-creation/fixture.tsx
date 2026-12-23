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

const comparisons: CreationMetricComparisonRow[] = works.map((w) => {
  const pub = w.publications[0];
  const snap = pub.latest_metrics!;
  const tpl = w.template_id ? tplMap.get(w.template_id) : undefined;
  const prev = w.previous_template_id ? tplMap.get(w.previous_template_id) : undefined;
  const interactions = (snap.likes ?? 0) + (snap.favorites ?? 0) + (snap.comments ?? 0) + (snap.shares ?? 0);
  return {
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
    engagement_rate: snap.views ? Math.round((interactions / snap.views) * 10000) / 100 : null,
  };
});

void mountPage({
  host: () => ({
    creationStudio: {
      available: async () => true,
      onChanged: subscription('creation-changed'),
      execute: async (request: CreationRequest): Promise<CreationResponse> => {
        if (request.operation === 'get_settings') {
          return { ok: true, settings: { default_platforms_by_kind: { video: ['douyin', 'bilibili', 'xiaohongshu'], article: ['wechat_mp', 'zhihu', 'x'] } } };
        }
        if (request.operation === 'list_templates') {
          return { ok: true, templates };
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
          const found = works.find((w) => w.id === request.id) ?? works[0];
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
