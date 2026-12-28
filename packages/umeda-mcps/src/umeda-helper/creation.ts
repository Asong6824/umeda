import { z } from 'zod';
import type { CreationRequest } from '@umeda/maker-shared/creation-studio';
import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperToolRegistry } from '../umedaHelperToolRegistry.js';
import { errorPayload, okPayload } from './_payload.js';

export type CreationStudioCallback = (
  context: LiziMcpSessionContext,
  request: CreationRequest,
) => Promise<Record<string, unknown>>;

const workId = z.string().trim().min(1).max(200);
const shortStr = z.string().trim().min(1).max(120);
const stageEnum = z.enum([
  'planned',
  'drafting',
  'scripting',
  'voiced',
  'stills_checked',
  'rendered',
  'approved',
  'published',
  'archived',
]);
const pubStatusEnum = z.enum(['planned', 'draft', 'published', 'taken_down', 'archived']);
const templateStatusEnum = z.enum(['active', 'draft', 'archived']);
const artifactRoleEnum = z.enum(['video', 'cover', 'script', 'audio', 'project_dir', 'document', 'other']);
const knowledgeLink = z.strictObject({
  vault_id: z.string().trim().min(1).max(128),
  path: z.string().trim().min(1).max(1024),
  document_id: z.string().trim().min(1).max(256).optional(),
  title: z.string().trim().min(1).max(300).optional(),
});
const cloudObjectRefSchema = z.strictObject({
  provider: z.string().trim().min(1).max(60),
  remote_path: z.string().trim().min(1).max(1024),
  object_id: z.string().max(256).nullable().optional(),
  size_bytes: z.number().nonnegative().nullable().optional(),
  mime_type: z.string().max(200).nullable().optional(),
  sha256: z.string().max(128).nullable().optional(),
  md5: z.string().max(64).nullable().optional(),
  web_url: z.string().max(1000).nullable().optional(),
  uploaded_at: z.number().int().positive().nullable().optional(),
});
const localArtifactInput = z.strictObject({
  id: z.string().trim().min(1).max(120).optional(),
  role: artifactRoleEnum.describe('实体文件角色：video / cover / script / audio / project_dir / document / other。'),
  label: z.string().trim().min(1).max(160).optional(),
  path: z.string().max(2000).optional().describe('本机实体文件或目录绝对路径（可省略若仅绑定 cloud_ref）。'),
  variant: z.string().max(60).nullable().optional().describe('封面或画幅变体，如 default / 3x4 / 4x3 / 1x1。'),
  device_hint: z.string().max(120).nullable().optional(),
  size_bytes: z.number().nonnegative().nullable().optional(),
  duration_sec: z.number().nonnegative().nullable().optional(),
  cloud_ref: cloudObjectRefSchema.nullable().optional().describe('可选；由 cloud_storage_upload 返回的云端对象引用（Google Drive 等）。'),
});
const productionMeta = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

export function registerCreationTools(
  registry: XdtHelperToolRegistry,
  current: () => LiziMcpSessionContext,
  execute: CreationStudioCallback,
) {
  const call = async (request: CreationRequest) => {
    const context = current();
    if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
    try {
      const result = await execute(context, request);
      return result.ok === false
        ? errorPayload(String(result.errorCode ?? 'CREATION_UNAVAILABLE'), String(result.hint ?? '创作台账暂不可用。'), result)
        : okPayload(result);
    } catch {
      return errorPayload('CREATION_UNAVAILABLE', '创作台账操作未确认，请先读取当前状态再决定是否重试。');
    }
  };

  registry.register({
    name: 'list_creation_works',
    category: 'creation',
    inputShape: {
      kind: z.string().trim().min(1).max(40).optional().describe('内容类型，如 video / article。'),
      series_id: shortStr.optional().describe('按系列 ID 过滤，如 series-a。'),
      stage: stageEnum.optional(),
      platform: shortStr.optional().describe('只返回已在指定平台有分发记录的作品，如 douyin / bilibili / xiaohongshu。'),
      template_id: workId.optional().describe('按关联模板 ID 过滤，如 series-a/v1。'),
      query: z.string().max(200).optional(),
      include_archived: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    description: '按需列出 Umeda「创作」台账中的作品、实体文件绑定摘要、多平台分发状态、最新播放/阅读指标与汇总统计；用于查漏发平台、查最近发布列表或准备数据采集清单。',
    handler: (args) => call({ operation: 'list_works', ...args }),
  });

  registry.register({
    name: 'get_creation_work',
    category: 'creation',
    inputShape: { id: workId },
    description: '读取单部作品完整档案：已绑定的实体文件路径（成片/封面/脚本/文稿等）、制作元信息、关联的工作管理项目/任务 ID、KOS 复盘链接、全部平台分发记录及历史指标快照。',
    handler: (args) => call({ operation: 'get_work', id: args.id }),
  });

  registry.register({
    name: 'upsert_creation_work',
    category: 'creation',
    inputShape: {
      id: workId.optional().describe('作品 ID（建议用 <series_id>/<slug>，如 series-a/ep01）；不传则自动生成。'),
      kind: z.string().trim().min(1).max(40).optional().describe('video / article 或其他扩展类型。'),
      series_id: z.string().max(120).nullable().optional(),
      series_title: z.string().max(200).nullable().optional(),
      slug: z.string().max(120).nullable().optional(),
      title: z.string().trim().min(1).max(300).optional(),
      summary: z.string().max(8000).optional(),
      stage: stageEnum.optional(),
      template_id: z.string().max(200).nullable().optional().describe('关联的创作模板 ID（如 series-a/v2），用于把播放数据与模板版本绑定。'),
      previous_template_id: z.string().max(200).nullable().optional().describe('可选；若本作品由旧版模板重制升级，填写上一版模板 ID。'),
      artifacts: z.array(localArtifactInput).max(30).optional().describe('录入时一并绑定的实体文件/目录列表（如成片 mp4、各比例封面、脚本目录、写作 md 文件）；宿主自动补齐文件大小与本机存在性。'),
      production_meta: productionMeta.optional().describe('可跨设备保存的轻量制作元信息，如 { duration_sec, voice, bgm, brand_mark, word_count }。'),
      work_project_id: z.string().max(128).nullable().optional().describe('关联的工作管理 Project ID。'),
      work_task_id: z.string().max(128).nullable().optional().describe('关联的工作管理 Task ID。'),
      knowledge_links: z.array(knowledgeLink).max(40).optional().describe('关联的 KOS 复盘卡片或原资料链接。'),
      tags: z.array(z.string().max(80)).max(40).optional(),
      archived: z.boolean().optional(),
    },
    description: '录入或更新创作作品档案（支持视频、写作等），可在录入同时绑定实体文件路径（成片、封面、脚本目录、文稿等）、关联工作管理项目/任务与 KOS 复盘卡片。',
    handler: (args) => call({ operation: 'upsert_work', work: args }),
  });

  registry.register({
    name: 'upsert_creation_publication',
    category: 'creation',
    inputShape: {
      id: workId.optional(),
      work_id: workId.describe('所属作品 ID，如 series-a/ep01。'),
      platform: shortStr.describe('平台标识：douyin / bilibili / xiaohongshu / wechat_mp / zhihu / x 等。'),
      status: pubStatusEnum.optional(),
      platform_title: z.string().max(300).optional(),
      caption: z.string().max(8000).optional(),
      tags: z.array(z.string().max(80)).max(40).optional(),
      cover_variant: z.string().max(60).nullable().optional().describe('选用封面变体，如 default / 3x4 / 4x3。'),
      collection_name: z.string().max(200).nullable().optional(),
      platform_item_id: z.string().max(200).nullable().optional().describe('平台侧作品 ID，供后续精准匹配数据采集。'),
      platform_url: z.string().max(1000).nullable().optional(),
      account_name: z.string().max(120).nullable().optional(),
      published_at: z.number().int().positive().nullable().optional().describe('发布时间（毫秒时间戳）。'),
      notes: z.string().max(4000).optional(),
    },
    description: '登记或更新作品在某个平台的分发记录（如通过 Chrome MCP 上传到抖音/B站/小红书后回写标题、标签、封面变体、平台链接、作品 ID 与发布时间）。',
    handler: (args) => call({ operation: 'upsert_publication', publication: args }),
  });

  registry.register({
    name: 'record_creation_metrics',
    category: 'creation',
    inputShape: {
      entries: z.array(z.strictObject({
        publication_id: workId.optional().describe('分发记录 ID（与 work_id+platform 或 platform+platform_item_id 三选一）。'),
        work_id: workId.optional(),
        platform: shortStr.optional(),
        platform_item_id: z.string().max(200).optional(),
        captured_at: z.number().int().positive().optional().describe('采集时间（毫秒时间戳，默认当前时间）。'),
        views: z.number().nonnegative().nullable().optional(),
        likes: z.number().nonnegative().nullable().optional(),
        comments: z.number().nonnegative().nullable().optional(),
        favorites: z.number().nonnegative().nullable().optional(),
        shares: z.number().nonnegative().nullable().optional(),
        new_followers: z.number().nonnegative().nullable().optional(),
        completion_rate: z.number().min(0).max(100).nullable().optional().describe('完播率/读完率百分比（0-100）。'),
        avg_watch_sec: z.number().nonnegative().nullable().optional().describe('平均播放/停留秒数。'),
        ctr: z.number().min(0).max(100).nullable().optional().describe('封面点击率/打开率百分比（0-100）。'),
        platform_extra: z.record(z.string(), z.union([z.number(), z.string(), z.null()])).optional().describe('平台特有指标，如 two_sec_bounce_rate（2s跳出率%）、five_sec_completion_rate（5s完播率%）、feed_ratio（推荐页占比%）、avg_watch_ratio（平均停留占比%）、coins / danmaku / impressions。'),
        source: z.enum(['agent_capture', 'manual']).optional(),
        note: z.string().max(1000).optional(),
      })).min(1).max(100),
    },
    description: '批量写入平台播放/阅读数据时间序列快照（主人要求 Agent 去创作者后台采集后调用）。自动计算 hours_since_publish（发布后小时数），追加快照不覆盖历史数据。',
    handler: (args) => call({
      operation: 'record_metrics',
      entries: args.entries.map((entry) => ({ ...entry, source: entry.source ?? 'agent_capture' })),
    }),
  });

  registry.register({
    name: 'query_creation_metrics',
    category: 'creation',
    inputShape: {
      work_id: workId.optional(),
      publication_id: workId.optional(),
      platform: shortStr.optional(),
      kind: z.string().trim().min(1).max(40).optional(),
      series_id: shortStr.optional(),
      template_id: workId.optional().describe('按关联模板 ID 过滤对比数据，用于评估某一版模板的线上实测表现。'),
      mode: z.enum(['latest', 'timeline', 'window']).optional().describe('latest=最新累计对比，window=按发布后 target_hours 同口径对比，timeline=单作品/单分发时间序列。'),
      target_hours: z.number().positive().optional().describe('mode=window 时的目标小时数，如 24 / 72 / 168。'),
      limit: z.number().int().min(1).max(200).optional(),
    },
    description: '按需查询创作数据快照与横向对比，支持按最新累计、按发布后固定时间窗口（如 24h/7d）或单条时间线读取，供复盘分析使用。',
    handler: (args) => call({ operation: 'query_metrics', ...args }),
  });

  registry.register({
    name: 'list_creation_assets',
    category: 'creation',
    inputShape: {
      kind: z.string().trim().min(1).max(40).optional().describe('资产类型：voice / bgm / template / reference / guideline。'),
      query: z.string().max(200).optional(),
    },
    description: '按需查询创作资产库（配音音色、配乐、模板、对标爆款参考、生产规范等可复用内容资产）。',
    handler: (args) => call({ operation: 'list_assets', ...args }),
  });

  registry.register({
    name: 'upsert_creation_asset',
    category: 'creation',
    inputShape: {
      id: workId.optional(),
      kind: z.string().trim().min(1).max(40).optional().describe('voice / bgm / template / reference / guideline 等。'),
      title: z.string().trim().min(1).max(300).optional(),
      description: z.string().max(8000).optional(),
      tags: z.array(z.string().max(80)).max(40).optional(),
      url: z.string().max(1000).nullable().optional(),
      local_path: z.string().max(2000).nullable().optional().describe('可选；绑定实体文件或目录路径。'),
      cloud_ref: cloudObjectRefSchema.nullable().optional().describe('可选；关联的云端存储对象引用。'),
      knowledge_links: z.array(knowledgeLink).max(40).optional(),
      meta: productionMeta.optional(),
    },
    description: '录入或更新一条可复用的内容/生产资产（如音色参数、配乐预设、视频/写作模板、对标参考链接或本地规范文档）。',
    handler: (args) => call({ operation: 'upsert_asset', asset: args }),
  });

  registry.register({
    name: 'list_creation_templates',
    category: 'creation',
    inputShape: {
      kind: z.string().trim().min(1).max(40).optional().describe('内容类型，如 video / article。'),
      series_id: shortStr.optional().describe('按系列 ID 过滤，如 series-a。'),
      status: templateStatusEnum.optional().describe('模板状态：active / draft / archived。'),
      query: z.string().max(200).optional(),
    },
    description: '按需列出 Umeda「创作」模块中的版本化内容模板（内容结构、节奏规划、视听/封面规范、发布清单与版本演进脉络）。',
    handler: (args) => call({ operation: 'list_templates', ...args }),
  });

  registry.register({
    name: 'get_creation_template',
    category: 'creation',
    inputShape: { id: workId },
    description: '读取单个创作模板的完整 Markdown 正文、版本演进父级与关联元信息。',
    handler: (args) => call({ operation: 'get_template', id: args.id }),
  });

  registry.register({
    name: 'upsert_creation_template',
    category: 'creation',
    inputShape: {
      id: workId.optional().describe('模板 ID（建议用 <series_id>/<version>，如 series-a/v1）；不传则自动生成。'),
      kind: z.string().trim().min(1).max(40).optional(),
      series_id: z.string().max(120).nullable().optional(),
      series_title: z.string().max(200).nullable().optional(),
      version: z.string().trim().min(1).max(40).optional().describe('版本号标签，如 V1 / V2 / V2.1。'),
      title: z.string().trim().min(1).max(300).optional().describe('模板名称。'),
      summary: z.string().max(2000).optional().describe('一句话版本核心变更摘要（显示在版本总览与演进轴中）。'),
      content_md: z.string().max(200000).optional().describe('完整 Markdown 模板文档（兼容 KOS 双向链接 [[...]]、表格与清单）。'),
      parent_template_id: z.string().max(200).nullable().optional().describe('上一版模板 ID，用于记录版本演进链。'),
      status: templateStatusEnum.optional(),
      tags: z.array(z.string().max(80)).max(40).optional(),
      knowledge_links: z.array(knowledgeLink).max(40).optional(),
      meta: productionMeta.optional().describe('轻量参数或代码预设路径，如 { voice, bgm, target_duration, code_refs }。'),
    },
    description: '新建或更新创作模板文档（支持 Markdown 规划正文、版本号、演进父级与系列归属），便于与各集作品和播放数据联动复盘。',
    handler: (args) => call({ operation: 'upsert_template', template: args }),
  });

  registry.register({
    name: 'delete_creation_template',
    category: 'creation',
    inputShape: { id: workId },
    description: '删除指定创作模板（自动解除作品对该模板的引用，不删除作品与播放数据）。',
    handler: (args) => call({ operation: 'delete_template', id: args.id }),
  });

  // ---------------------------------------------------------------------------
  // Personal Blog Studio tools (authoring, validation, graph, schema)
  // ---------------------------------------------------------------------------

  registry.register({
    name: 'get_blog_site_schema',
    category: 'creation',
    inputShape: {},
    description: '读取个人博客站点 Schema（可用频道/专栏列表、废弃标签替换表、已注册的 MDX 自定义组件白名单），写博客前先调用以遵守站点规范。',
    handler: () => call({ operation: 'get_blog_site_schema' }),
  });

  registry.register({
    name: 'list_blog_articles',
    category: 'creation',
    inputShape: {
      include_content: z.boolean().optional().describe('是否附带正文（默认 false，仅返回标题、slug、频道/专栏、标签与发布状态）。'),
    },
    description: '列出 Umeda 创作管理中的个人博客文章清单（草稿、待发布、已上线、隐藏状态）。',
    handler: (args) => call({ operation: 'list_article_bundles', include_content: args.include_content }),
  });

  registry.register({
    name: 'get_blog_article',
    category: 'creation',
    inputShape: { work_id: workId.describe('文章对应的作品 ID，如 blog/tech/ai-engineering/pi-agent。') },
    description: '读取单篇个人博客的完整正文（MDX）、frontmatter、已上传 TOS 媒体引用与文章嵌入物（交互组件/白板快照）。',
    handler: (args) => call({ operation: 'get_article_bundle', work_id: args.work_id }),
  });

  registry.register({
    name: 'save_blog_article_draft',
    category: 'creation',
    inputShape: {
      work_id: workId.describe('作品 ID（若为新建文章，需先调用 upsert_creation_work 创建 kind=article 的作品）。'),
      blog_slug: z.string().max(260).optional().describe('完整博客 slug，如 tech/ai-engineering/my-post。'),
      frontmatter: z.strictObject({
        title: z.string().max(300).optional(),
        date: z.string().max(20).optional().describe('YYYY-MM-DD 格式。'),
        author: z.string().max(80).optional(),
        tags: z.array(z.string().max(80)).max(20).optional(),
        excerpt: z.string().max(2000).optional(),
        coverImage: z.string().max(1000).optional(),
        pinned: z.boolean().optional(),
        hidden: z.boolean().optional(),
        channel: z.string().max(60).optional(),
        column: z.string().max(80).optional(),
        slug: z.string().max(120).optional(),
        nextReads: z.array(z.strictObject({
          slug: z.string().min(1).max(260),
          reason: z.string().max(400).optional(),
        })).max(10).optional(),
      }).optional(),
      content_md: z.string().max(1_500_000).optional().describe('完整 Markdown / MDX 正文。'),
      publish_enabled: z.boolean().optional().describe('是否纳入下次发布上线集合（默认保留原值；公开上线仍由主人点击发布确认）。'),
    },
    description: '保存或更新个人博客文章草稿（frontmatter、MDX 正文与发布标记），不会直接推送上线，由主人在界面审阅或预览后发布。',
    handler: (args) => call({ operation: 'upsert_article_bundle', bundle: args }),
  });

  registry.register({
    name: 'validate_blog_articles',
    category: 'creation',
    inputShape: {
      work_id: workId.optional().describe('可选；仅校验指定单篇文章；省略则校验全站可发布文章与内容图谱完整性。'),
    },
    description: '按个人站门禁规则校验博客文章与内容图谱（频道/专栏、废弃标签、slug 冲突、MDX 组件白名单、阅读脉络覆盖与推荐引用）。',
    handler: (args) => call({ operation: 'validate_blog', ...(args.work_id ? { work_id: args.work_id } : {}) }),
  });

  registry.register({
    name: 'get_blog_content_graph',
    category: 'creation',
    inputShape: {},
    description: '读取个人博客内容图谱（阅读脉络 trails 与文章间推荐关系 relations）。',
    handler: () => call({ operation: 'get_blog_graph' }),
  });

  registry.register({
    name: 'update_blog_content_graph',
    category: 'creation',
    inputShape: {
      trails: z.array(z.strictObject({
        id: z.string().min(1).max(80),
        name: z.string().min(1).max(120),
        label: z.string().max(160),
        description: z.string().max(800),
        articles: z.array(z.string().min(1).max(260)).max(200),
      })).max(50),
      relations: z.array(z.strictObject({
        from: z.string().min(1).max(260),
        to: z.string().min(1).max(260),
        type: z.enum(['sequence', 'related', 'applied-in', 'reflection']),
        reason: z.string().min(1).max(400),
      })).max(500),
    },
    description: '更新个人博客内容图谱（为新文章加入阅读脉络或维护文章推荐关系）。',
    handler: (args) => call({ operation: 'update_blog_graph', graph: args }),
  });

  registry.register({
    name: 'upsert_blog_article_widget',
    category: 'creation',
    inputShape: {
      work_id: workId.describe('文章对应的作品 ID，如 blog/tech/ai-engineering/my-post。'),
      widget_id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/).describe('组件唯一 ID（字母/数字/连字符/下划线），正文用 <ArticleWidget id="..." /> 引用。'),
      title: z.string().trim().min(1).max(120).describe('组件展示标题。'),
      height: z.number().int().min(160).max(1600).optional().describe('初始高度（px，默认 420；运行时会自动自适应内容高度）。'),
      bundle_html: z.string().min(1).max(300_000).describe('自包含交互组件 HTML/CSS/JS 源码（运行于受控沙箱 iframe，可使用 var(--widget-ink)/--widget-bg/--widget-card/--widget-border 与 html.dark 适配亮暗模式）。'),
      insert_into_body: z.boolean().optional().describe('若为 true 且正文尚未引用该 widget_id，则在正文末尾自动追加 <ArticleWidget /> 标签。'),
    },
    description: '为指定个人博客文章创建或更新自包含交互式组件（ArticleWidget），无需修改网站代码或重新部署 Vercel，保存后即可在 Umeda 创作管理中实时分屏预览并随文章发布上线。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      try {
        const currentRes = await execute(context, { operation: 'get_article_bundle', work_id: args.work_id });
        if (currentRes.ok === false || !currentRes.article_bundle || typeof currentRes.article_bundle !== 'object') {
          return errorPayload(
            String(currentRes.errorCode ?? 'CREATION_NOT_FOUND'),
            String(currentRes.hint ?? '未找到对应博客文章。'),
            currentRes,
          );
        }
        const bundle = currentRes.article_bundle as {
          content_md?: string;
          embeds?: Array<{ id: string; kind: string; version?: number }>;
        };
        const existingEmbeds = Array.isArray(bundle.embeds) ? bundle.embeds : [];
        const prev = existingEmbeds.find((e) => e.id === args.widget_id);
        const height = args.height ?? 420;
        const nextWidget = {
          id: args.widget_id,
          kind: 'widget' as const,
          title: args.title,
          height,
          version: (prev?.version ?? 0) + 1,
          bundle_html: args.bundle_html,
          updated_at: Date.now(),
        };
        const nextEmbeds = [
          ...existingEmbeds.filter((e) => e.id !== args.widget_id),
          nextWidget,
        ];
        const tag = `<ArticleWidget id=${JSON.stringify(args.widget_id)} title=${JSON.stringify(args.title)} height={${height}} />`;
        let nextContent = bundle.content_md;
        if (args.insert_into_body && typeof nextContent === 'string' && !nextContent.includes(`id="${args.widget_id}"`) && !nextContent.includes(`id='${args.widget_id}'`)) {
          nextContent = `${nextContent}${nextContent.endsWith('\n') || nextContent.length === 0 ? '' : '\n'}\n${tag}\n`;
        }
        const saved = await execute(context, {
          operation: 'upsert_article_bundle',
          bundle: {
            work_id: args.work_id,
            embeds: nextEmbeds as never,
            ...(nextContent !== bundle.content_md ? { content_md: nextContent } : {}),
          },
        });
        if (saved.ok === false) {
          return errorPayload(String(saved.errorCode ?? 'CREATION_UNAVAILABLE'), String(saved.hint ?? '保存交互组件失败。'), saved);
        }
        return okPayload({ ok: true, widget_id: args.widget_id, version: nextWidget.version, mdx_tag: tag });
      } catch {
        return errorPayload('CREATION_UNAVAILABLE', '交互组件写入未确认，请先读取文章状态再重试。');
      }
    },
  });

  registry.register({
    name: 'remove_blog_article_embed',
    category: 'creation',
    inputShape: {
      work_id: workId.describe('文章对应的作品 ID。'),
      embed_id: z.string().trim().min(1).max(120).describe('要移除的交互组件或白板快照 ID。'),
    },
    description: '从博客文章的嵌入物列表中移除指定交互组件或白板快照（不会修改 KOS 原白板）。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      try {
        const currentRes = await execute(context, { operation: 'get_article_bundle', work_id: args.work_id });
        if (currentRes.ok === false || !currentRes.article_bundle || typeof currentRes.article_bundle !== 'object') {
          return errorPayload(String(currentRes.errorCode ?? 'CREATION_NOT_FOUND'), String(currentRes.hint ?? '未找到对应博客文章。'));
        }
        const bundle = currentRes.article_bundle as { embeds?: Array<{ id: string }> };
        const nextEmbeds = (bundle.embeds ?? []).filter((e) => e.id !== args.embed_id);
        const saved = await execute(context, {
          operation: 'upsert_article_bundle',
          bundle: { work_id: args.work_id, embeds: nextEmbeds as never },
        });
        return saved.ok === false
          ? errorPayload(String(saved.errorCode ?? 'CREATION_UNAVAILABLE'), String(saved.hint ?? '移除嵌入物失败。'))
          : okPayload({ ok: true, removed_embed_id: args.embed_id });
      } catch {
        return errorPayload('CREATION_UNAVAILABLE', '移除嵌入物操作失败。');
      }
    },
  });

  // -------------------------------------------------------------------------
  // Japan Station Stamps Collection Tools
  // -------------------------------------------------------------------------

  registry.register({
    name: 'list_station_stamps',
    category: 'creation',
    inputShape: {
      region: z.string().trim().max(20).optional().describe('按地域筛选（如 近畿、関東、東海、北陸、中国）。'),
      missing_story_only: z.boolean().optional().describe('仅列出尚未撰写故事的车站。'),
    },
    description: '列出 Umeda 创作管理中所有日本车站印章、个人关系标签、路线与旅程线，用于去重检查、补写故事或规划路线。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      const res = await execute(context, { operation: 'list_stamps_state' });
      if (res.ok === false || !res.stamps_state) {
        return errorPayload(String(res.errorCode ?? 'CREATION_UNAVAILABLE'), String(res.hint ?? '读取车站印章失败。'));
      }
      const state = res.stamps_state as {
        stations: Array<{ id: string; name: string; region: string; prefecture: string; line: string; operator?: string }>;
        stamps: Array<{ id: string; station_id: string; date: string; story: string; relation_roles: string[]; date_placeholder?: boolean }>;
        routes: unknown[];
        journeys: unknown[];
      };
      const stationMap = new Map(state.stations.map((s) => [s.id, s]));
      const items = state.stamps
        .filter((rec) => {
          const st = stationMap.get(rec.station_id);
          if (args.region && st?.region !== args.region) return false;
          if (args.missing_story_only && rec.story.trim().length > 0) return false;
          return true;
        })
        .map((rec) => {
          const st = stationMap.get(rec.station_id);
          return {
            stamp_id: rec.id,
            station_id: rec.station_id,
            name: st?.name ?? rec.station_id,
            region: st?.region,
            prefecture: st?.prefecture,
            line: st?.line,
            operator: st?.operator,
            date: rec.date,
            date_placeholder: Boolean(rec.date_placeholder),
            has_story: rec.story.trim().length > 0,
            relation_roles: rec.relation_roles,
          };
        });
      return okPayload({
        total_stations: state.stations.length,
        total_stamps: state.stamps.length,
        total_routes: state.routes.length,
        total_journeys: state.journeys.length,
        items,
      });
    },
  });

  registry.register({
    name: 'upsert_station_stamp',
    category: 'creation',
    inputShape: {
      station_id: z.string().trim().min(1).max(80).describe('英文小写连字符车站 ID（如 nara、shin-osaka）。'),
      name: z.string().trim().min(1).max(80).describe('日文汉字站名（必须使用日文汉字，如 奈良駅、大阪駅）。'),
      line: z.string().trim().max(120).describe('所属线路名（日文，如 東海道本線（JR京都線））。'),
      city: z.string().trim().max(80).describe('所在城市（日文，如 大阪、京都）。'),
      prefecture: z.string().trim().max(40).describe('都道府県（日文，如 大阪府、京都府）。'),
      region: z.enum(['北海道', '東北', '関東', '甲信越', '東海', '近畿', '北陸', '中国', '四国', '九州', '沖縄']).describe('日本地域区分。'),
      operator: z.string().trim().max(60).optional().describe('运营公司（如 JR西日本、JR東日本、JR東海）。'),
      address: z.string().trim().max(240).optional().describe('车站详细地址（日文）。'),
      lat: z.number().optional().describe('纬度。'),
      lng: z.number().optional().describe('经度。'),
      stamp_status: z.enum(['active', 'removed', 'seasonal', 'unknown']).optional().describe('实体印章状态。'),
      stamp_id: z.string().trim().max(20).optional().describe('3 位收藏编号（留空则自动递增分配）。'),
      date: z.string().trim().regex(/^\d{4}\/\d{2}\/\d{2}$/).optional().describe('收集日期 YYYY/MM/DD。'),
      collected_at: z.string().trim().max(160).optional().describe('盖章位置（如 改札外 案内所）。'),
      stamp_image_url: z.string().trim().max(500).optional().describe('印章照片 TOS URL。'),
      story: z.string().max(50_000).optional().describe('我与这座车站的故事（支持空行分段）。'),
      note: z.string().max(1000).optional().describe('简短备注。'),
      relation_roles: z.array(z.string().trim().min(1).max(40)).optional().describe('我与这座车站的关系角色（如 生活主场、通学必经、旅途偶遇）。'),
      companions: z.array(z.string().trim().min(1).max(40)).optional().describe('同行人列表。'),
      highlights: z.array(z.string().trim().min(1).max(60)).optional().describe('周边印象/美食/地标。'),
      linked_post_slugs: z.array(z.string().trim().min(1).max(160)).optional().describe('关联的个人博客文章 slug 列表。'),
    },
    description: '新增或更新日本车站元数据与印章故事、个人关系标签（写入本地 SQLite 并自动同步 Mac/iPhone）。建议先用日文关键字查清站名、线路、都道府県和经纬度后再调用。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      const stRes = await execute(context, {
        operation: 'upsert_station',
        station: {
          id: args.station_id,
          name: args.name,
          line: args.line,
          city: args.city,
          prefecture: args.prefecture,
          region: args.region,
          operator: args.operator,
          address: args.address,
          lat: args.lat,
          lng: args.lng,
          stamp_status: args.stamp_status,
        },
      });
      if (stRes.ok === false) {
        return errorPayload(String(stRes.errorCode ?? 'CREATION_FAILED'), String(stRes.hint ?? '保存车站失败。'));
      }
      const stampRes = await execute(context, {
        operation: 'upsert_stamp',
        stamp: {
          ...(args.stamp_id ? { id: args.stamp_id } : {}),
          station_id: args.station_id,
          ...(args.date ? { date: args.date, date_placeholder: false } : {}),
          ...(args.collected_at !== undefined ? { collected_at: args.collected_at } : {}),
          ...(args.stamp_image_url !== undefined ? { images: { stamp: args.stamp_image_url } } : {}),
          ...(args.story !== undefined ? { story: args.story } : {}),
          ...(args.note !== undefined ? { note: args.note } : {}),
          ...(args.relation_roles !== undefined ? { relation_roles: args.relation_roles } : {}),
          ...(args.companions !== undefined ? { companions: args.companions } : {}),
          ...(args.highlights !== undefined ? { highlights: args.highlights } : {}),
          ...(args.linked_post_slugs !== undefined ? { linked_post_slugs: args.linked_post_slugs } : {}),
        },
      });
      if (stampRes.ok === false) {
        return errorPayload(String(stampRes.errorCode ?? 'CREATION_FAILED'), String(stampRes.hint ?? '保存印章失败。'));
      }
      return okPayload({ ok: true, station: stRes.station, stamp: stampRes.stamp });
    },
  });

  registry.register({
    name: 'upsert_station_route',
    category: 'creation',
    inputShape: {
      from_station_id: z.string().trim().min(1).max(80).describe('起点车站 ID。'),
      to_station_id: z.string().trim().min(1).max(80).describe('终点车站 ID。'),
      route_type: z.enum(['shinkansen', 'railway', 'subway', 'monorail', 'air']).optional().describe('交通线型。'),
      line: z.string().trim().max(120).optional().describe('线路名称（日文，如 東海道新幹線、JR京都線）。'),
      duration: z.string().trim().max(40).optional().describe('大致耗时（日文格式，如 約25分）。'),
      bidirectional: z.boolean().optional().describe('是否同时创建反向路线（默认 true）。'),
    },
    description: '在两座已收藏车站之间添加或更新铁路连接关系（默认双向）。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      const res = await execute(context, {
        operation: 'upsert_station_route',
        route: {
          from_station_id: args.from_station_id,
          to_station_id: args.to_station_id,
          route_type: args.route_type,
          line: args.line,
          duration: args.duration,
        },
        bidirectional: args.bidirectional !== false,
      });
      return res.ok === false
        ? errorPayload(String(res.errorCode ?? 'CREATION_FAILED'), String(res.hint ?? '保存车站路线失败。'))
        : okPayload({ ok: true, route: res.station_route });
    },
  });

  registry.register({
    name: 'upsert_stamp_journey',
    category: 'creation',
    inputShape: {
      id: z.string().trim().max(80).optional().describe('已有旅程 ID（留空则新建）。'),
      title: z.string().trim().min(1).max(120).describe('旅程标题，如「2025 东海道普通列车东行」。'),
      date_range: z.string().trim().max(80).optional().describe('时间段，如「2025/05/25」。'),
      description: z.string().max(4000).optional().describe('旅程简介或背景故事。'),
      station_ids: z.array(z.string().trim().min(1).max(80)).describe('按沿途顺序排列的车站 ID 列表。'),
      linked_post_slugs: z.array(z.string().trim().min(1).max(160)).optional().describe('关联的博客游记 slug 列表。'),
    },
    description: '创建或更新一条将多个车站串联起来的旅程线（Journey）。',
    handler: async (args) => {
      const context = current();
      if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
      const res = await execute(context, {
        operation: 'upsert_stamp_journey',
        journey: {
          id: args.id,
          title: args.title,
          date_range: args.date_range,
          description: args.description,
          station_ids: args.station_ids,
          linked_post_slugs: args.linked_post_slugs,
        },
      });
      return res.ok === false
        ? errorPayload(String(res.errorCode ?? 'CREATION_FAILED'), String(res.hint ?? '保存旅程线失败。'))
        : okPayload({ ok: true, journey: res.stamp_journey });
    },
  });
}
