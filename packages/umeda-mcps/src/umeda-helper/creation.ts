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
      series_id: shortStr.optional().describe('按系列 ID 过滤，如 naval / pi。'),
      stage: stageEnum.optional(),
      platform: shortStr.optional().describe('只返回已在指定平台有分发记录的作品，如 douyin / bilibili / xiaohongshu。'),
      template_id: workId.optional().describe('按关联模板 ID 过滤，如 naval/v3.2。'),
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
      id: workId.optional().describe('作品 ID（视频建议用 <series_id>/<ep_slug>，如 naval/ep01）；不传则自动生成。'),
      kind: z.string().trim().min(1).max(40).optional().describe('video / article 或其他扩展类型。'),
      series_id: z.string().max(120).nullable().optional(),
      series_title: z.string().max(200).nullable().optional(),
      slug: z.string().max(120).nullable().optional(),
      title: z.string().trim().min(1).max(300).optional(),
      summary: z.string().max(8000).optional(),
      stage: stageEnum.optional(),
      template_id: z.string().max(200).nullable().optional().describe('关联的创作模板 ID（如 naval/v3.1），用于把播放数据与模板版本绑定。'),
      previous_template_id: z.string().max(200).nullable().optional().describe('可选；若本集由旧模板重制升级（如 V1→V2），填写上一版模板 ID。'),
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
      work_id: workId.describe('所属作品 ID，如 naval/ep01。'),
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
      series_id: shortStr.optional().describe('按系列 ID 过滤，如 naval。'),
      status: templateStatusEnum.optional().describe('模板状态：active / draft / archived。'),
      query: z.string().max(200).optional(),
    },
    description: '按需列出 Umeda「创作」模块中的版本化内容模板（如短视频 V1–V3.2 结构模板、开场节奏、配音/封面/发布 SOP 与版本演进脉络）。',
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
      id: workId.optional().describe('模板 ID（建议用 <series_id>/<version>，如 naval/v3.2）；不传则自动生成。'),
      kind: z.string().trim().min(1).max(40).optional(),
      series_id: z.string().max(120).nullable().optional(),
      series_title: z.string().max(200).nullable().optional(),
      version: z.string().trim().min(1).max(40).optional().describe('版本号标签，如 V1 / V2 / V3 / V3.1 / V3.2。'),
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
}
