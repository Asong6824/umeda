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
    id: 'series-a/v1',
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    version: 'V1',
    title: '早期横屏手绘原版',
    summary: '16:9 单画布 · 纯 SVG 手绘 · 基础旁白',
    content_md: '## V1 早期原版\n- 16:9 单画布\n- 纯 SVG 手绘卡片\n',
    parent_template_id: null,
    status: 'archived',
    tags: ['16:9'],
    knowledge_links: [],
    meta: {},
    created_at: now - 120 * HOUR,
    updated_at: now - 120 * HOUR,
  },
  {
    id: 'series-a/v2',
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    version: 'V2',
    title: '原生 9:16 双画布重制版',
    summary: '原生 9:16 双画布、4 组编辑插画、去“上一集”强钩子、整章配音',
    content_md: '## V2 重制结构\n- 原生 9:16 双画布\n- 4 组编辑插画\n- 去掉“上一集”强钩子\n',
    parent_template_id: 'series-a/v1',
    status: 'archived',
    tags: ['9:16', '双画布'],
    knowledge_links: [],
    meta: { code_refs: 'series.ts' },
    created_at: now - 90 * HOUR,
    updated_at: now - 90 * HOUR,
  },
  {
    id: 'series-a/v3',
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    version: 'V3',
    title: '黄金 5 秒零术语反差开场',
    summary: '黄金 5 秒零术语反差开场、整集一次配音、分段 BGM + 微音效、打 1/打 2 互动卡',
    content_md: `## 核心定位与本版改动
- **黄金 5 秒**：零术语反差开场，首句直击打工人痛点
- **配音与视听**：整集一次配音 + 分段 BGM + 微音效
- **互动收尾**：打 1 / 打 2 二选一互动卡

## 章节节奏表
| 段落 | 目标时长 | 核心任务 | 画面提示 |
| --- | --- | --- | --- |
| 黄金开场 | 0:00 - 0:05 | 反差句抓停留 | 9:16 大字高对比 |
| 核心拆解 | 0:05 - 3:20 | 3 组本地化案例 | 卡片逐层展开 |
| 互动收尾 | 3:20 - 3:50 | 评论引导与合集导流 | 打 1 / 打 2 互动卡 |

## 发布检查清单
- [x] 前 5 秒无英文缩写与抽象术语
- [x] 核对 3:4 封面信息流字号
- [ ] 发布后 24h 记录 2s 跳出率与 5s 完播率
`,
    parent_template_id: 'series-a/v2',
    status: 'active',
    tags: ['黄金5秒', '互动卡'],
    knowledge_links: [],
    meta: { code_refs: 'series.ts, origin-hook.tsx' },
    created_at: now - 48 * HOUR,
    updated_at: now - 24 * HOUR,
  },
  {
    id: 'series-a/v3.1',
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    version: 'V3.1',
    title: '固定前情开场 + 追番三版封面',
    summary: '5 秒固定前情开场、动漫追番式大集数三版封面、合集双向导流',
    content_md: '## V3.1 迭代重点\n- 5 秒固定前情开场\n- 动漫追番式大集数三版封面\n- 合集双向导流\n',
    parent_template_id: 'series-a/v3',
    status: 'active',
    tags: ['三版封面', '合集导流'],
    knowledge_links: [],
    meta: { code_refs: 'covers.ts' },
    created_at: now - 16 * HOUR,
    updated_at: now - 8 * HOUR,
  },
  {
    id: 'series-a/v3.2',
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    version: 'V3.2',
    title: '4 章瘦身 + 收藏清单卡',
    summary: '先痛点后 26 字极简背书、砍目录、3.5-4.5 分钟 4 章瘦身、收藏清单卡、防互噬发布 SOP',
    content_md: `## 本版核心改动（对比 V3.1）
- **先痛点后 26 字极简背书**：去掉冗长前情，前 2 秒直接给冲突
- **砍目录 + 4 章瘦身**：全片压到 3.5–4.5 分钟，提升平均停留占比
- **收藏清单卡**：片尾 20 秒给可直接截图保存的行动清单

## 分段结构表
| 段落 | 时长 | 目标指标 | 关键动作 |
| --- | --- | --- | --- |
| 0-2s 痛点钩子 | 2s | 2s 跳出 < 42% | 强视觉反差 + 一句话问题 |
| 2-5s 极简背书 | 3s | 5s 完播 > 26% | ≤ 26 字说明为什么值得看 |
| 4 章核心拆解 | 3:15 | 平均停留 > 20s | 每章 1 个案例 + 1 句金句 |
| 收藏清单卡 | 0:25 | 收藏率 > 1.5% | 3 条可执行步骤清单 |

## 防互噬发布 SOP
- [ ] 相邻两集发布间隔 ≥ 18 小时，避免推荐流量互噬
- [ ] 发布后 2h / 24h / 72h 持续追踪推荐页占比与 2s 跳出率
`,
    parent_template_id: 'series-a/v3.1',
    status: 'draft',
    tags: ['4章瘦身', '收藏卡', 'SOP'],
    knowledge_links: [],
    meta: { code_refs: 'series.ts, covers.ts' },
    created_at: now - 4 * HOUR,
    updated_at: now - 1 * HOUR,
  },
];

const episodeSeeds = [
  { slug: 'ep00', title: '开篇：为什么只靠时间很难致富', tpl: 'series-a/v2', prev: 'series-a/v1', ageH: 70.7, views: 750, feed: null, b2: 66.83, c5: 12.23, watch: 7, dur: 306, comp: 1.21, fav: 3, likes: 23, fol: 3 },
  { slug: 'ep01', title: '财富、金钱与地位的本质区别', tpl: 'series-a/v2', prev: 'series-a/v1', ageH: 56.8, views: 698, feed: null, b2: 56.39, c5: 17.59, watch: 15, dur: 426, comp: 1.07, fav: 2, likes: 28, fol: 4 },
  { slug: 'ep02', title: '专长：无法被培训的个人护城河', tpl: 'series-a/v2', prev: null, ageH: 44.5, views: 534, feed: null, b2: 54.84, c5: 18.72, watch: 7, dur: 400, comp: 0.88, fav: 2, likes: 19, fol: 2 },
  { slug: 'ep03', title: '普通人能撬动的三类核心杠杆', tpl: 'series-a/v2', prev: null, ageH: 30.7, views: 298, feed: null, b2: 49.88, c5: 30.3, watch: 12, dur: 436, comp: 0.28, fav: 2, likes: 6, fol: 2 },
  { slug: 'ep04', title: '为什么代码和媒体是无许可杠杆', tpl: 'series-a/v3', prev: null, ageH: 21.4, views: 728, feed: 93.5, b2: 40.41, c5: 23.5, watch: 21, dur: 379, comp: 0.8, fav: 9, likes: 19, fol: 2 },
  { slug: 'ep05', title: '判断力比努力更值钱的底层逻辑', tpl: 'series-a/v3', prev: null, ageH: 7.9, views: 73, feed: 73.5, b2: 48.45, c5: 23.71, watch: 8, dur: 383, comp: 0.0, fav: 0, likes: 3, fol: 0 },
  { slug: 'ep06', title: '把人生当成长期复利游戏来玩', tpl: 'series-a/v3.1', prev: null, ageH: 2.4, views: 21, feed: 46.2, b2: 61.76, c5: 23.53, watch: 18, dur: 406, comp: 3.85, fav: 0, likes: 2, fol: 0 },
];

const tplMap = new Map(templates.map((item) => [item.id, item]));

const works: CreationWorkWithPublications[] = episodeSeeds.map((ep) => {
  const pubAt = Math.round(now - ep.ageH * HOUR);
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
      two_sec_bounce_rate: ep.b2,
      five_sec_completion_rate: ep.c5,
      ...(ep.feed !== null ? { feed_ratio: ep.feed } : {}),
    },
    source: 'agent_capture' as const,
    note: '',
  };
  return {
    id: `series-a/${ep.slug}`,
    kind: 'video',
    series_id: 'series-a',
    series_title: '财富与杠杆系列',
    slug: ep.slug,
    title: ep.title,
    summary: '',
    stage: 'published',
    template_id: ep.tpl,
    previous_template_id: ep.prev,
    artifacts: [],
    production_meta: { duration_sec: ep.dur },
    work_project_id: null,
    work_task_id: null,
    knowledge_links: [],
    tags: ['短视频'],
    created_at: pubAt,
    updated_at: now,
    archived_at: null,
    publications: [
      {
        id: pubId,
        work_id: `series-a/${ep.slug}`,
        platform: 'douyin',
        status: 'published',
        platform_title: ep.title,
        caption: '',
        tags: [],
        cover_variant: '3x4',
        collection_name: '财富与杠杆系列',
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
              video_works: works.length,
              article_works: 0,
              published_publications: works.length,
              total_views: episodeSeeds.reduce((s, e) => s + e.views, 0),
              total_likes: episodeSeeds.reduce((s, e) => s + e.likes, 0),
              total_favorites: episodeSeeds.reduce((s, e) => s + e.fav, 0),
              total_new_followers: episodeSeeds.reduce((s, e) => s + e.fol, 0),
              avg_completion_rate: 1.2,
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
