import type {
  CreationPublicationWithLatest,
  CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import type { BlogArticleBundle } from '@umeda/maker-shared/blog-studio';
import type { StampRecord, StampStation, StampStudioState } from '@umeda/maker-shared/stamp-studio';

/**
 * Stress data for the Creation page: overlong mixed CJK/Latin titles, missing covers and slugs,
 * 0 and ~1.2B view counts, taken-down platforms, ungrouped works, duplicate station names and
 * empty collections. Layouts must hold without the tidy fixture copy.
 */

const now = Date.UTC(2026, 11, 22, 19, 30);
const HOUR = 3_600_000;

function pub(
  workId: string,
  index: number,
  platform: string,
  status: CreationPublicationWithLatest['status'],
  views: number | null,
): CreationPublicationWithLatest {
  const id = `${workId}-pub-${index}`;
  return {
    id,
    work_id: workId,
    platform,
    status,
    platform_title: '',
    caption: '',
    tags: [],
    cover_variant: null,
    collection_name: null,
    platform_item_id: null,
    platform_url: null,
    account_name: null,
    published_at: status === 'published' || status === 'taken_down' ? now - 30 * HOUR : null,
    notes: '',
    extra: {},
    created_at: now - 40 * HOUR,
    updated_at: now,
    snapshot_count: views === null ? 0 : 1,
    latest_metrics: views === null
      ? null
      : {
          id: `${id}-snap`,
          publication_id: id,
          captured_at: now,
          hours_since_publish: 30,
          views,
          likes: null,
          comments: null,
          favorites: null,
          shares: null,
          new_followers: null,
          completion_rate: null,
          avg_watch_sec: null,
          ctr: null,
          platform_extra: {},
          source: 'manual',
          note: '',
        },
  };
}

function work(
  partial: Pick<CreationWorkWithPublications, 'id' | 'title' | 'kind' | 'stage'> & Partial<CreationWorkWithPublications>,
): CreationWorkWithPublications {
  return {
    series_id: null,
    series_title: null,
    slug: null,
    summary: '',
    template_id: null,
    previous_template_id: null,
    artifacts: [],
    production_meta: {},
    work_project_id: null,
    work_task_id: null,
    knowledge_links: [],
    tags: [],
    created_at: now - 100 * HOUR,
    updated_at: now,
    archived_at: null,
    publications: [],
    ...partial,
  };
}

const LONG_SERIES = '超长系列名：Personal Knowledge Management 全链路实战 · 第二季（Obsidian / Notion / Readwise）';

export const extremeWorks: CreationWorkWithPublications[] = [
  work({
    id: 'pkm/03',
    kind: 'video',
    stage: 'published',
    series_id: 'pkm',
    series_title: LONG_SERIES,
    slug: '03',
    title:
      '从 0 到 1 搭建 Personal Knowledge Management System：Obsidian + Notion + Readwise 全链路自动化工作流超详细实战（含 Templater/Dataview 脚本与 API Rate Limit 踩坑记录）Part 3/7',
    publications: [
      pub('pkm/03', 0, 'douyin', 'published', 987_654_321),
      pub('pkm/03', 1, 'bilibili', 'published', 246_913_569),
      pub('pkm/03', 2, 'xiaohongshu', 'taken_down', 12_000),
      pub('pkm/03', 3, 'youtube', 'published', 1_000),
    ],
  }),
  work({
    id: 'pkm/04',
    kind: 'video',
    stage: 'published',
    series_id: 'pkm',
    series_title: LONG_SERIES,
    title: '零播放的一期',
    publications: [pub('pkm/04', 0, 'douyin', 'published', 0)],
  }),
  work({
    id: 'pkm/05',
    kind: 'video',
    stage: 'published',
    series_id: 'pkm',
    series_title: LONG_SERIES,
    title: '已发布但还没抓到数据',
    publications: [pub('pkm/05', 0, 'bilibili', 'published', null)],
  }),
  work({
    id: 'pkm/06',
    kind: 'article',
    stage: 'drafting',
    series_id: 'pkm',
    series_title: LONG_SERIES,
    title: 'A',
  }),
  work({
    id: 'pkm/07',
    kind: 'video',
    stage: 'stills_checked',
    series_id: 'pkm',
    series_title: LONG_SERIES,
    title: '全平台被下架后的复盘',
    publications: [
      pub('pkm/07', 0, 'douyin', 'taken_down', null),
      pub('pkm/07', 1, 'kuaishou', 'taken_down', null),
    ],
  }),
  work({
    id: 'loose-1',
    kind: 'video',
    stage: 'scripting',
    title: 'Supercalifragilisticexpialidocious_Verification_2026_Final_v12_really_final_DO_NOT_DELETE_export_4K_HDR_master',
  }),
];

export const extremeStats = {
  total_works: extremeWorks.length,
  video_works: 5,
  article_works: 1,
  published_publications: 4,
  total_views: 1_234_579_890,
  total_likes: 0,
  total_favorites: 0,
  total_new_followers: 0,
  avg_completion_rate: null,
};

function bundle(
  id: string,
  title: string,
  slug: string,
  opts: { pinned?: boolean; hidden?: boolean; publish?: boolean; live?: boolean } = {},
): BlogArticleBundle {
  return {
    work_id: id,
    blog_slug: slug,
    frontmatter: {
      title,
      date: '2026-12-20',
      author: '阿松',
      tags: [],
      excerpt: '',
      coverImage: '',
      pinned: Boolean(opts.pinned),
      hidden: Boolean(opts.hidden),
      channel: 'tech',
      column: 'ai-engineering',
    },
    content_md: '## 正文\n\n这是一段用于压测的正文。\n',
    embeds: [],
    media_refs: [],
    publish_enabled: opts.publish ?? true,
    published_rev: opts.live ? 'rev-1' : null,
    published_hash: null,
    published_at: opts.live ? now - 10 * HOUR : null,
    updated_at: now,
  };
}

export const extremeArticles: BlogArticleBundle[] = [
  bundle(
    'blog-1',
    '为什么我把 Claude Code、Codex CLI、Gemini CLI 和 Cursor Agent 同时接进一个 Electron 桌面端：Multi-Agent Orchestration 的工程取舍与踩坑全记录',
    'tech/ai-engineering/multi-agent-orchestration-electron-desktop-engineering-tradeoffs-and-pitfalls',
    { pinned: true, live: true },
  ),
  bundle('blog-2', '', 'tech/ai-engineering/untitled-post-without-any-title-only-a-very-long-slug-2026-12-20', { publish: false }),
  bundle('blog-3', '待发布：周末写完的一篇', 'life/japan/weekend-post', { publish: true, live: false }),
  bundle('blog-4', '已隐藏的旧文', 'life/japan/old-post', { hidden: true, live: true }),
  bundle('blog-5', '短', 'life/x', { live: true }),
];

function station(id: string, name: string, prefecture: string, line: string): StampStation {
  return { id, name, prefecture, line, city: '', region: '関東', operator: 'JR東日本', updated_at: now };
}

function stamp(id: string, stationId: string, opts: Partial<StampRecord> = {}): StampRecord {
  return {
    id,
    station_id: stationId,
    date: '2026/05/25',
    images: { stamp: '' },
    story: '',
    size: 'square',
    relation_roles: ['旅途偶遇', '专程打卡', '换乘枢纽'],
    linked_post_slugs: [],
    knowledge_links: [],
    memories: [],
    publish_enabled: true,
    published_rev: null,
    published_at: null,
    updated_at: now,
    ...opts,
  };
}

export const extremeStamps: StampStudioState = {
  stations: [
    station('fuchu-tokyo', '府中駅', '東京都', '京王線'),
    station('fuchu-hiroshima', '府中駅', '広島県', 'JR福塩線'),
    station('long-name', '南アルプスあぷとライン奥大井湖上駅前臨時観光案内所特設スタンプ台（Okuoikojō Station Special）', '静岡県', '大井川鐵道井川線'),
    station('shin-osaka', '新大阪駅', '大阪府', '東海道新幹線'),
  ],
  stamps: [
    stamp('001', 'fuchu-tokyo', { story: '第一次在这里换乘。' }),
    stamp('002', 'fuchu-hiroshima', { date_placeholder: true }),
    stamp('003', 'long-name', { images: { stamp: 'local/okuoi.png' } }),
    stamp('004', 'shin-osaka', { story: '生活主场', images: { stamp: 'C:\\stamps\\shin-osaka.jpg' }, date_placeholder: true }),
  ],
  routes: [],
  journeys: [],
};
