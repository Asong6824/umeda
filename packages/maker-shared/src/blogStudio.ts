/**
 * Personal Blog Studio domain contract, pre-publish validator, and atomic release builder.
 * Zero React/Electron/Node runtime dependencies — shared across Desktop, Mobile, MCP, and Worker.
 *
 * Extensibility seams pre-wired in schema v1:
 *  - `BlogEmbed`: unified article-scoped attachment union (`widget` for Agent-authored
 *    interactive components, `whiteboard` for frozen sanitized KOS whiteboard snapshots).
 *  - `BlogMediaRef`: content-hashed media records for Volcengine TOS uploads.
 *  - `BlogSiteSchema`: auto-synced constraints from `personalsite`'s `/api/blog-schema`.
 */

export interface BlogNextReadItem {
  slug: string;
  reason?: string;
}

export interface BlogFrontmatter {
  title: string;
  date: string; // YYYY-MM-DD
  author: string;
  tags: string[];
  excerpt: string;
  coverImage: string;
  pinned: boolean;
  hidden: boolean;
  channel: string;
  column: string;
  /** Optional last-segment slug override (no slashes or leading dot). */
  slug?: string;
  columnSlug?: string;
  nextReads?: BlogNextReadItem[];
  /** Preserves any additional frontmatter keys (e.g. heroVideo, videoUrl, description) losslessly. */
  extra?: Record<string, unknown>;
}

/** Sanitized, self-contained KOS whiteboard snapshot (zero private paths/vaultIds/documentIds). */
export interface BlogWhiteboardItem {
  id: string;
  kind: 'card' | 'text' | 'section';
  x: number;
  y: number;
  width: number;
  height: number;
  title?: string;
  text?: string;
  tags?: string[];
  folded?: boolean;
  color?: string;
}

export interface BlogWhiteboardLink {
  id: string;
  from: string;
  to: string;
  label?: string;
  color?: string;
}

export interface BlogWhiteboardSnapshot {
  version: 1;
  exported_at: number;
  items: BlogWhiteboardItem[];
  links: BlogWhiteboardLink[];
}

export interface BlogWidgetEmbed {
  id: string;
  kind: 'widget';
  title?: string;
  height?: number;
  version: number;
  /** Editable source (JSX/HTML/TS) for Agent/user iteration. */
  source_code?: string;
  /** Compiled self-contained sandbox HTML bundle rendered via controlled iframe. */
  bundle_html?: string;
  /** Optional public URL after publishing to R2. */
  bundle_url?: string;
  meta?: Record<string, unknown>;
  updated_at: number;
}

export interface BlogWhiteboardEmbed {
  id: string;
  kind: 'whiteboard';
  title?: string;
  height?: number;
  version: number;
  /** Optional human-readable origin label in Umeda (stripped from public release). */
  source_board_label?: string | null;
  snapshot: BlogWhiteboardSnapshot;
  updated_at: number;
}

export type BlogEmbed = BlogWidgetEmbed | BlogWhiteboardEmbed;

export interface BlogMediaRef {
  id: string;
  url: string;
  sha256?: string | null;
  object_key?: string | null;
  alt?: string | null;
  width?: number | null;
  height?: number | null;
  size_bytes?: number | null;
  mime_type?: string | null;
  uploaded_at: number;
}

export interface BlogArticleBundle {
  work_id: string;
  /** Canonical full URL slug, e.g. `tech/ai-engineering/pi-agent`. */
  blog_slug: string;
  frontmatter: BlogFrontmatter;
  content_md: string;
  embeds: BlogEmbed[];
  media_refs: BlogMediaRef[];
  /** Whether this article is intended to be published into the live public release. */
  publish_enabled: boolean;
  published_rev: string | null;
  published_hash: string | null;
  published_at: number | null;
  updated_at: number;
}

export interface BlogArticleBundleInput {
  work_id: string;
  blog_slug?: string;
  frontmatter?: Partial<BlogFrontmatter>;
  content_md?: string;
  embeds?: BlogEmbed[];
  media_refs?: BlogMediaRef[];
  publish_enabled?: boolean;
  published_rev?: string | null;
  published_hash?: string | null;
  published_at?: number | null;
}

export type BlogRelationType = 'sequence' | 'related' | 'applied-in' | 'reflection';

export interface BlogTrail {
  id: string;
  name: string;
  label: string;
  description: string;
  articles: string[];
}

export interface BlogRelation {
  from: string;
  to: string;
  type: BlogRelationType;
  reason: string;
}

export interface BlogContentGraph {
  trails: BlogTrail[];
  relations: BlogRelation[];
  updated_at: number;
}

export interface BlogChannelColumnSchema {
  name: string;
  description: string;
  cover?: string;
  featured?: boolean;
}

export interface BlogChannelSchema {
  name: string;
  description: string;
  icon?: string;
  columns: Record<string, BlogChannelColumnSchema>;
}

export interface BlogSiteSchema {
  version: number;
  channels: Record<string, BlogChannelSchema>;
  deprecated_tags: Record<string, string>;
  max_recommended_tags: number;
  mdx_components: string[];
  fetched_at: number | null;
}

export interface BlogValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  field?: string;
  slug?: string;
  message: string;
  suggestion?: string;
}

export interface BlogValidationReport {
  ok: boolean;
  errors: BlogValidationIssue[];
  warnings: BlogValidationIssue[];
}

/** Public release payload uploaded atomically to Cloudflare R2 (`public-blog/releases/<rev>/`). */
export interface PublicBlogIndexItem {
  slug: string;
  rel: string;
  data: BlogFrontmatter;
  components: string[];
}

export interface PublicBlogReleaseManifest {
  version: 2;
  rev: string;
  publishedAt: string;
  items: PublicBlogIndexItem[];
  graph: {
    trails: BlogTrail[];
    relations: BlogRelation[];
  };
}

export interface PublicBlogPostPayload {
  rev: string;
  slug: string;
  frontmatter: BlogFrontmatter;
  content: string;
  components: string[];
  /** Public sanitized embeds (private labels/source stripped). */
  embeds: Array<
    | { id: string; kind: 'widget'; title?: string; height?: number; version: number; bundle_html?: string; bundle_url?: string }
    | { id: string; kind: 'whiteboard'; title?: string; height?: number; version: number; snapshot: BlogWhiteboardSnapshot }
  >;
}

export interface PublicBlogReleaseBundle {
  manifest: PublicBlogReleaseManifest;
  posts: Record<string, PublicBlogPostPayload>;
}

export interface BlogReleaseSummary {
  rev: string;
  publishedAt: string;
  postCount: number;
  note?: string;
}

/** Public (non-secret) configuration exposed to renderer UI. */
export interface BlogPublisherPublicConfig {
  site_url: string;
  local_repo_path: string;
  default_author: string;
  revalidate_secret_configured: boolean;
  preview_secret_configured: boolean;
  public_read_token_configured: boolean;
  tos_endpoint: string;
  tos_region: string;
  tos_bucket: string;
  tos_public_base_url: string;
  tos_credentials_configured: boolean;
}

export interface BlogPublisherConfigUpdate {
  site_url?: string;
  local_repo_path?: string;
  default_author?: string;
  revalidate_secret?: string | null;
  preview_secret?: string | null;
  public_read_token?: string | null;
  tos_endpoint?: string;
  tos_region?: string;
  tos_bucket?: string;
  tos_public_base_url?: string;
  tos_access_key?: string | null;
  tos_secret_key?: string | null;
}

export const BLOG_EMBED_TAG_NAMES = ['ArticleWidget', 'KosWhiteboard'] as const;

export const DEFAULT_BLOG_SITE_SCHEMA: BlogSiteSchema = {
  version: 1,
  channels: {
    tech: {
      name: '技术',
      description: '技术分享与学习笔记',
      columns: {
        go: { name: 'Golang 精进之路', description: 'Go 语言相关技术文章' },
        general: { name: '通用技术', description: '通用技术分享' },
        'ai-engineering': { name: 'AI 工程', description: 'AI 工程化、智能体、工作流与落地实践' },
        'knowledge-management': { name: '知识管理', description: '知识组织、个人知识库与学习方法' },
      },
    },
    life: {
      name: '生活',
      description: '生活感悟与旅行记录',
      columns: {
        japan: { name: '日本行纪', description: '以此记录 2023-2025 的日本生活', featured: true },
        thoughts: { name: '年度总结', description: '年度总结与回顾' },
        misc: { name: '杂记', description: '杂记与随想' },
      },
    },
    finance: {
      name: '金融',
      description: '内容筹备中',
      columns: {},
    },
    creative: {
      name: '创意',
      description: '让有趣发生',
      columns: {
        design: { name: '设计美学', description: '像素、逻辑与美学的交汇', featured: true },
        product: { name: '产品设计', description: '产品设计与用户体验' },
        notes: { name: '创意手记', description: '记录个人网站、视觉表达、交互想法与创作方法中的灵感和实验' },
      },
    },
  },
  deprecated_tags: {
    tech: '技术',
    智能体: 'Agent',
    skill: 'Skill',
    'Design Principles': '设计原则',
  },
  max_recommended_tags: 5,
  mdx_components: [
    'InlineExplanation',
    'BentoGrid',
    'BentoGridItem',
    'BeforeAfter',
    'Highlighter',
    'HSBSliders',
    'ColorWheelSteps',
    'RotatableColorWheel',
    'DualTimeline',
    'RAGFlowDiagram',
    'RAGSidesOverview',
    'SketchyRAGOverview',
    'Word2VecVectorSpace',
    'InContextLearningChart',
    'SketchySvg',
    'SketchyLine',
    'SketchyArrow',
    'SketchyRect',
    'SketchyCircle',
    'SketchyEllipse',
    'SketchyPath',
    'SketchyDashedLine',
    'SketchyText',
    'TravelRouteMap',
    'CityWalkMap',
    'FunctionCallingSteps',
    'MarketStudy',
  ],
  fetched_at: null,
};

const RELATION_TYPES = new Set<BlogRelationType>(['sequence', 'related', 'applied-in', 'reflection']);

export function normalizeSlugSegment(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120);
}

export function isValidLeafSlug(slug: string): boolean {
  const trimmed = slug.trim();
  if (!trimmed || trimmed.length > 120) return false;
  if (/[\\/]/.test(trimmed) || trimmed.startsWith('.')) return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed);
}

export function computeCanonicalBlogSlug(channel: string, column: string, leafSlug: string): string {
  const ch = channel.trim();
  const col = column.trim();
  const leaf = leafSlug.trim();
  if (ch && col && leaf) return `${ch}/${col}/${leaf}`;
  if (ch && leaf) return `${ch}/${leaf}`;
  return leaf;
}

export function extractLeafSlug(fullSlug: string): string {
  const parts = fullSlug.trim().split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function normalizeNextReads(raw: unknown): BlogNextReadItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BlogNextReadItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const slug = entry.trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      out.push({ slug });
    } else if (entry && typeof entry === 'object' && typeof (entry as { slug?: unknown }).slug === 'string') {
      const slug = (entry as { slug: string }).slug.trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const reason = typeof (entry as { reason?: unknown }).reason === 'string'
        ? (entry as { reason: string }).reason.trim()
        : undefined;
      out.push(reason ? { slug, reason } : { slug });
    }
  }
  return out;
}

/**
 * Strip fenced code blocks and inline code spans before scanning for PascalCase MDX JSX tags.
 * Mirrors `personalsite/src/lib/article/mdx-component-analysis.ts` without requiring unified/remark.
 */
export function extractMdxJsxComponents(source: string): string[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const outsideCode: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as '`' | '~';
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
      if (fenceChar === ch && marker.length >= fenceLen && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (!fenceChar) {
      // Remove inline code spans (`...`) on the same line
      outsideCode.push(line.replace(/`[^`]*`/g, ' '));
    }
  }

  const text = outsideCode.join('\n');
  const found = new Set<string>();
  // Match opening or self-closing JSX component tags starting with an uppercase ASCII letter.
  const tagRe = /<([A-Z][A-Za-z0-9_]*)(?=[\s/>]|$)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(text)) !== null) {
    found.add(match[1]);
  }
  return [...found].sort();
}

export function validateBlogArticle(
  bundle: BlogArticleBundle,
  schema: BlogSiteSchema = DEFAULT_BLOG_SITE_SCHEMA,
  options?: { knownVisibleSlugs?: ReadonlySet<string> },
): BlogValidationReport {
  const errors: BlogValidationIssue[] = [];
  const warnings: BlogValidationIssue[] = [];
  const fm = bundle.frontmatter;
  const slug = bundle.blog_slug.trim();

  if (!fm.title || !fm.title.trim()) {
    errors.push({ severity: 'error', code: 'TITLE_REQUIRED', field: 'title', slug, message: '文章标题不能为空' });
  }

  if (!fm.date || !/^\d{4}-\d{2}-\d{2}$/.test(fm.date.trim())) {
    errors.push({
      severity: 'error',
      code: 'DATE_INVALID',
      field: 'date',
      slug,
      message: '发布日期必须为 YYYY-MM-DD 格式',
    });
  }

  const channelCfg = fm.channel ? schema.channels[fm.channel] : undefined;
  if (!fm.channel || !channelCfg) {
    errors.push({
      severity: 'error',
      code: 'CHANNEL_INVALID',
      field: 'channel',
      slug,
      message: `频道无效：${fm.channel || '(空)'}`,
    });
  } else if (!fm.column || !channelCfg.columns?.[fm.column]) {
    errors.push({
      severity: 'error',
      code: 'COLUMN_INVALID',
      field: 'column',
      slug,
      message: `频道「${channelCfg.name}」下不存在专栏：${fm.column || '(空)'}`,
    });
  }

  const leaf = fm.slug?.trim() || extractLeafSlug(slug);
  if (!isValidLeafSlug(leaf)) {
    errors.push({
      severity: 'error',
      code: 'SLUG_INVALID',
      field: 'slug',
      slug,
      message: `Slug「${leaf || '(空)'}」不合法，只能包含字母、数字、连字符或下划线，且不能以点开头或含斜杠`,
    });
  }

  // 2-segment route conflict detection (mirrors scripts/build-posts-index.ts)
  const slugSegments = slug.split('/').filter(Boolean);
  if (slugSegments.length === 2) {
    const ch = schema.channels[slugSegments[0]];
    if (ch?.columns?.[slugSegments[1]]) {
      errors.push({
        severity: 'error',
        code: 'ROUTE_CONFLICT',
        field: 'slug',
        slug,
        message: `文章路径 /blog/${slug} 会与专栏路由冲突，请使用「频道/专栏/slug」三段路径`,
      });
    }
  }

  // Tag validation (mirrors src/lib/article-tags.ts)
  const tags = Array.isArray(fm.tags) ? fm.tags : [];
  if (tags.length === 0) {
    errors.push({ severity: 'error', code: 'TAGS_EMPTY', field: 'tags', slug, message: '至少需要填写 1 个标签' });
  } else {
    const seen = new Set<string>();
    for (const rawTag of tags) {
      if (typeof rawTag !== 'string' || !rawTag.trim()) {
        errors.push({ severity: 'error', code: 'TAG_BLANK', field: 'tags', slug, message: '标签列表中包含空标签' });
        continue;
      }
      if (rawTag !== rawTag.trim()) {
        errors.push({
          severity: 'error',
          code: 'TAG_WHITESPACE',
          field: 'tags',
          slug,
          message: `标签「${rawTag}」包含首尾空格`,
          suggestion: rawTag.trim(),
        });
      }
      const key = rawTag.trim().toLowerCase();
      if (seen.has(key)) {
        errors.push({ severity: 'error', code: 'TAG_DUPLICATE', field: 'tags', slug, message: `存在重复标签「${rawTag.trim()}」` });
      }
      seen.add(key);

      const replacement = schema.deprecated_tags[rawTag.trim()];
      if (replacement) {
        errors.push({
          severity: 'error',
          code: 'TAG_DEPRECATED',
          field: 'tags',
          slug,
          message: `标签「${rawTag.trim()}」已废弃，请改用「${replacement}」`,
          suggestion: replacement,
        });
      }
    }
    if (tags.length > (schema.max_recommended_tags || 5)) {
      warnings.push({
        severity: 'warning',
        code: 'TAGS_TOO_MANY',
        field: 'tags',
        slug,
        message: `当前有 ${tags.length} 个标签，建议控制在 ${schema.max_recommended_tags || 5} 个以内`,
      });
    }
  }

  // Image policy check (warn on local /blog-assets/ or /images/ paths)
  if (fm.coverImage && /^\/(blog-assets|images)\//.test(fm.coverImage.trim())) {
    warnings.push({
      severity: 'warning',
      code: 'LOCAL_COVER_IMAGE',
      field: 'coverImage',
      slug,
      message: '封面图使用了站内本地路径，建议上传至火山引擎 TOS 后使用远程 URL',
    });
  }

  // MDX component whitelist validation
  const usedComponents = extractMdxJsxComponents(bundle.content_md);
  const allowedSet = new Set<string>([...schema.mdx_components, ...BLOG_EMBED_TAG_NAMES]);
  const unknown = usedComponents.filter((name) => !allowedSet.has(name));
  if (unknown.length > 0) {
    errors.push({
      severity: 'error',
      code: 'UNKNOWN_MDX_COMPONENT',
      field: 'content_md',
      slug,
      message: `正文使用了未注册的 MDX 组件：${unknown.join(', ')}`,
    });
  }

  // nextReads validation (when full article set is provided)
  if (options?.knownVisibleSlugs && fm.nextReads && fm.nextReads.length > 0) {
    const seenNext = new Set<string>();
    for (const item of fm.nextReads) {
      if (item.slug === slug) {
        errors.push({
          severity: 'error',
          code: 'NEXT_READ_SELF',
          field: 'nextReads',
          slug,
          message: '「接下来阅读」不能推荐当前文章自身',
        });
      } else if (seenNext.has(item.slug)) {
        errors.push({
          severity: 'error',
          code: 'NEXT_READ_DUPLICATE',
          field: 'nextReads',
          slug,
          message: `「接下来阅读」包含重复文章：${item.slug}`,
        });
      } else if (!options.knownVisibleSlugs.has(item.slug)) {
        errors.push({
          severity: 'error',
          code: 'NEXT_READ_MISSING',
          field: 'nextReads',
          slug,
          message: `「接下来阅读」引用的文章不存在或已隐藏：${item.slug}`,
        });
      }
      seenNext.add(item.slug);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

export function validateBlogGraph(
  graph: BlogContentGraph,
  articles: readonly BlogArticleBundle[],
): BlogValidationReport {
  const errors: BlogValidationIssue[] = [];
  const warnings: BlogValidationIssue[] = [];

  const publishedArticles = articles.filter((a) => a.publish_enabled);
  const bySlug = new Map(publishedArticles.map((a) => [a.blog_slug, a]));
  const visibleSlugs = new Set(
    publishedArticles.filter((a) => !a.frontmatter.hidden).map((a) => a.blog_slug),
  );
  const graphSlugs = new Set<string>();
  const trailIds = new Set<string>();

  for (const trail of graph.trails) {
    const label = trail.id || '<missing-id>';
    if (!trail.id.trim()) {
      errors.push({ severity: 'error', code: 'TRAIL_ID_EMPTY', message: '存在缺少 ID 的阅读脉络' });
    } else if (trailIds.has(trail.id)) {
      errors.push({ severity: 'error', code: 'TRAIL_ID_DUPLICATE', message: `阅读脉络 ID 重复：${trail.id}` });
    }
    trailIds.add(trail.id);

    if (!trail.name.trim()) {
      errors.push({ severity: 'error', code: 'TRAIL_NAME_EMPTY', message: `脉络 ${label} 名称不能为空` });
    }
    if (trail.articles.length === 0) {
      errors.push({ severity: 'error', code: 'TRAIL_EMPTY', message: `脉络「${trail.name || label}」至少需包含一篇文章` });
    }

    const trailSlugs = new Set<string>();
    for (const slug of trail.articles) {
      if (!slug.trim()) {
        errors.push({ severity: 'error', code: 'TRAIL_ARTICLE_EMPTY', message: `脉络「${trail.name || label}」包含空文章引用` });
        continue;
      }
      if (trailSlugs.has(slug)) {
        errors.push({ severity: 'error', code: 'TRAIL_ARTICLE_DUPLICATE', slug, message: `脉络「${trail.name || label}」重复包含文章 ${slug}` });
      }
      trailSlugs.add(slug);
      graphSlugs.add(slug);

      const post = bySlug.get(slug);
      if (!post) {
        errors.push({ severity: 'error', code: 'TRAIL_ARTICLE_MISSING', slug, message: `脉络「${trail.name || label}」引用的文章未发布或不存在：${slug}` });
      } else if (post.frontmatter.hidden) {
        errors.push({ severity: 'error', code: 'TRAIL_ARTICLE_HIDDEN', slug, message: `脉络「${trail.name || label}」引用了已隐藏文章：${slug}` });
      }
    }
  }

  for (const slug of visibleSlugs) {
    if (!graphSlugs.has(slug)) {
      errors.push({
        severity: 'error',
        code: 'ARTICLE_NOT_IN_TRAIL',
        slug,
        message: `可见文章「${slug}」尚未加入任何阅读脉络（Trail）`,
      });
    }
  }

  const relationKeys = new Set<string>();
  for (const rel of graph.relations) {
    const label = `${rel.from} -> ${rel.to}`;
    if (!RELATION_TYPES.has(rel.type)) {
      errors.push({ severity: 'error', code: 'RELATION_TYPE_INVALID', message: `关系 ${label} 类型无效：${rel.type}` });
    }
    if (rel.from === rel.to) {
      errors.push({ severity: 'error', code: 'RELATION_SELF', slug: rel.from, message: `关系 ${label} 不能指向自身` });
    }
    if (!rel.reason.trim()) {
      errors.push({ severity: 'error', code: 'RELATION_REASON_EMPTY', message: `关系 ${label} 缺少推荐理由` });
    }
    for (const endpoint of [rel.from, rel.to]) {
      const post = bySlug.get(endpoint);
      if (!post || post.frontmatter.hidden) {
        errors.push({
          severity: 'error',
          code: 'RELATION_TARGET_MISSING',
          slug: endpoint,
          message: `关系 ${label} 引用的文章不存在或已隐藏：${endpoint}`,
        });
      } else if (!graphSlugs.has(endpoint)) {
        errors.push({
          severity: 'error',
          code: 'RELATION_TARGET_UNTRACKED',
          slug: endpoint,
          message: `关系 ${label} 引用的文章未加入任何脉络：${endpoint}`,
        });
      }
    }
    const key = `${rel.from}->${rel.to}`;
    const revKey = `${rel.to}->${rel.from}`;
    const associative = rel.type === 'related' || rel.type === 'reflection';
    if (relationKeys.has(key) || (associative && relationKeys.has(revKey))) {
      errors.push({ severity: 'error', code: 'RELATION_DUPLICATE', message: `存在重复关系：${label}` });
    }
    relationKeys.add(key);
  }

  return { ok: errors.length === 0, errors, warnings };
}

export interface ArticleReferenceSummary {
  trailIds: string[];
  relationCount: number;
  nextReadReferrers: string[];
}

export function findArticleReferences(
  slug: string,
  graph: BlogContentGraph,
  articles: readonly BlogArticleBundle[],
): ArticleReferenceSummary {
  const trailIds = graph.trails.filter((t) => t.articles.includes(slug)).map((t) => t.id);
  const relationCount = graph.relations.filter((r) => r.from === slug || r.to === slug).length;
  const nextReadReferrers = articles
    .filter((a) => a.blog_slug !== slug && (a.frontmatter.nextReads ?? []).some((n) => n.slug === slug))
    .map((a) => a.blog_slug);
  return { trailIds, relationCount, nextReadReferrers };
}

export function stripArticleFromGraph(slug: string, graph: BlogContentGraph, now: number): BlogContentGraph {
  return {
    trails: graph.trails.map((trail) => ({
      ...trail,
      articles: trail.articles.filter((s) => s !== slug),
    })),
    relations: graph.relations.filter((r) => r.from !== slug && r.to !== slug),
    updated_at: now,
  };
}

export function validateBlogRelease(
  articles: readonly BlogArticleBundle[],
  graph: BlogContentGraph,
  schema: BlogSiteSchema = DEFAULT_BLOG_SITE_SCHEMA,
): BlogValidationReport {
  const errors: BlogValidationIssue[] = [];
  const warnings: BlogValidationIssue[] = [];
  const published = articles.filter((a) => a.publish_enabled);

  // Check duplicate canonical slugs
  const seenSlugs = new Set<string>();
  for (const art of published) {
    if (seenSlugs.has(art.blog_slug)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_SLUG',
        slug: art.blog_slug,
        message: `存在重复的博客路径：${art.blog_slug}`,
      });
    }
    seenSlugs.add(art.blog_slug);
  }

  const knownVisibleSlugs = new Set(
    published.filter((a) => !a.frontmatter.hidden).map((a) => a.blog_slug),
  );

  for (const art of published) {
    const res = validateBlogArticle(art, schema, { knownVisibleSlugs });
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }

  const graphRes = validateBlogGraph(graph, published);
  errors.push(...graphRes.errors);
  warnings.push(...graphRes.warnings);

  return { ok: errors.length === 0, errors, warnings };
}

function sanitizePublicEmbeds(embeds: readonly BlogEmbed[]): PublicBlogPostPayload['embeds'] {
  return embeds.map((embed) => {
    if (embed.kind === 'widget') {
      return {
        id: embed.id,
        kind: 'widget',
        ...(embed.title ? { title: embed.title } : {}),
        ...(typeof embed.height === 'number' ? { height: embed.height } : {}),
        version: embed.version,
        ...(embed.bundle_html ? { bundle_html: embed.bundle_html } : {}),
        ...(embed.bundle_url ? { bundle_url: embed.bundle_url } : {}),
      };
    }
    return {
      id: embed.id,
      kind: 'whiteboard',
      ...(embed.title ? { title: embed.title } : {}),
      ...(typeof embed.height === 'number' ? { height: embed.height } : {}),
      version: embed.version,
      snapshot: embed.snapshot,
    };
  });
}

export function buildPublicBlogReleaseBundle(
  articles: readonly BlogArticleBundle[],
  graph: BlogContentGraph,
  schema: BlogSiteSchema = DEFAULT_BLOG_SITE_SCHEMA,
  rev: string,
  nowMs = Date.now(),
): { validation: BlogValidationReport; bundle: PublicBlogReleaseBundle | null } {
  const validation = validateBlogRelease(articles, graph, schema);
  if (!validation.ok) {
    return { validation, bundle: null };
  }

  // Strictly only include publish_enabled and non-hidden articles in the public release.
  const publicArticles = articles.filter((a) => a.publish_enabled && !a.frontmatter.hidden);
  const knownComponentSet = new Set(schema.mdx_components);

  const items: PublicBlogIndexItem[] = [];
  const posts: Record<string, PublicBlogPostPayload> = {};

  for (const art of publicArticles) {
    const used = extractMdxJsxComponents(art.content_md).filter(
      (name) => knownComponentSet.has(name) || (BLOG_EMBED_TAG_NAMES as readonly string[]).includes(name),
    );
    const fm: BlogFrontmatter = {
      ...art.frontmatter,
      hidden: false,
    };
    items.push({
      slug: art.blog_slug,
      rel: `${art.blog_slug}.mdx`,
      data: fm,
      components: used,
    });
    posts[art.blog_slug] = {
      rev,
      slug: art.blog_slug,
      frontmatter: fm,
      content: art.content_md,
      components: used,
      embeds: sanitizePublicEmbeds(art.embeds),
    };
  }

  items.sort((a, b) => {
    const ap = Boolean(a.data.pinned);
    const bp = Boolean(b.data.pinned);
    if (ap && !bp) return -1;
    if (!ap && bp) return 1;
    const ad = new Date(a.data.date || 0).getTime();
    const bd = new Date(b.data.date || 0).getTime();
    return bd - ad;
  });

  const manifest: PublicBlogReleaseManifest = {
    version: 2,
    rev,
    publishedAt: new Date(nowMs).toISOString(),
    items,
    graph: {
      trails: graph.trails,
      relations: graph.relations,
    },
  };

  return {
    validation,
    bundle: { manifest, posts },
  };
}

/** Serialize an article into standard MDX with YAML frontmatter (for Git export/backup). */
export function serializeBlogMdx(frontmatter: BlogFrontmatter, contentMd: string): string {
  const lines: string[] = ['---'];
  const pushScalar = (key: string, value: unknown) => {
    if (value === undefined) return;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  };

  pushScalar('title', frontmatter.title);
  pushScalar('date', frontmatter.date);
  if (frontmatter.slug) pushScalar('slug', frontmatter.slug);
  pushScalar('author', frontmatter.author || '阿松');
  if (frontmatter.tags.length > 0) {
    lines.push('tags:');
    for (const tag of frontmatter.tags) lines.push(`  - ${JSON.stringify(tag)}`);
  } else {
    lines.push('tags: []');
  }
  pushScalar('channel', frontmatter.channel);
  pushScalar('column', frontmatter.column);
  if (frontmatter.columnSlug) pushScalar('columnSlug', frontmatter.columnSlug);
  pushScalar('excerpt', frontmatter.excerpt || '');
  pushScalar('coverImage', frontmatter.coverImage || '');
  pushScalar('pinned', Boolean(frontmatter.pinned));
  if (frontmatter.hidden) pushScalar('hidden', true);
  if (frontmatter.nextReads && frontmatter.nextReads.length > 0) {
    lines.push('nextReads:');
    for (const item of frontmatter.nextReads) {
      if (item.reason) {
        lines.push(`  - slug: ${JSON.stringify(item.slug)}`);
        lines.push(`    reason: ${JSON.stringify(item.reason)}`);
      } else {
        lines.push(`  - ${JSON.stringify(item.slug)}`);
      }
    }
  }
  if (frontmatter.extra) {
    for (const [k, v] of Object.entries(frontmatter.extra)) {
      if (v !== undefined) pushScalar(k, v);
    }
  }
  lines.push('---');
  const body = contentMd.replace(/^\n+/, '');
  return body ? `${lines.join('\n')}\n\n${body}\n` : `${lines.join('\n')}\n`;
}
