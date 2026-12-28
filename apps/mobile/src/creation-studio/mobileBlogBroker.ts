import {
  buildPublicBlogReleaseBundle,
  extractMdxJsxComponents,
  type BlogMediaRef,
  type BlogReleaseSummary,
  type BlogSiteSchema,
  type PublicBlogPostPayload,
} from '@umeda/maker-shared/blog-studio';
import {
  buildPublicStampsReleaseBundle,
  type StampReleaseSummary,
} from '@umeda/maker-shared/stamp-studio';
import {
  importCloudBlogRelease,
  importCloudStampsRelease,
} from '@umeda/maker-shared/creation-cloud-restore';
import type { CreationStudioStore } from '@umeda/maker-shared/creation-store';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';

interface CloudBlogConfig {
  site_url?: string;
  revalidate_configured?: boolean;
  preview_configured?: boolean;
  tos_endpoint?: string;
  tos_region?: string;
  tos_bucket?: string;
  tos_public_base_url?: string;
  tos_configured?: boolean;
}

const textEncoder = new TextEncoder();

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function makeReleaseRev(nowMs = Date.now()): string {
  const iso = new Date(nowMs).toISOString().replace(/[-:.]/g, '').slice(0, 15);
  return `rev-${iso}-${Math.random().toString(36).slice(2, 6)}`;
}

async function fetchCloudBlogConfig(
  relayBaseUrl: string,
  fetcher: typeof fetch,
): Promise<CloudBlogConfig | null> {
  try {
    const res = await fetcher(`${relayBaseUrl.replace(/\/+$/, '')}/api/blog/config`);
    if (!res.ok) return null;
    return (await res.json()) as CloudBlogConfig;
  } catch {
    return null;
  }
}

/**
 * Cloud-brokered personal blog operations for Mobile.
 * Uses the user's personal Cloudflare Worker so iPhone/iPad works out of the box
 * with zero local secrets even when the user's Mac is offline.
 */
export async function handleMobileBlogOperation(
  request: CreationRequest,
  store: CreationStudioStore,
  relayBaseUrl: string,
  fetcher: typeof fetch,
  sha256Hex: (bytes: Uint8Array) => string,
): Promise<CreationResponse | null> {
  const base = relayBaseUrl.replace(/\/+$/, '');
  try {
    switch (request.operation) {
      case 'get_blog_config': {
        const cloud = await fetchCloudBlogConfig(base, fetcher);
        return {
          ok: true,
          blog_config: {
            site_url: cloud?.site_url || '',
            local_repo_path: '',
            default_author: '阿松',
            revalidate_secret_configured: Boolean(cloud?.revalidate_configured),
            preview_secret_configured: Boolean(cloud?.preview_configured),
            public_read_token_configured: false,
            tos_endpoint: cloud?.tos_endpoint || '',
            tos_region: cloud?.tos_region || '',
            tos_bucket: cloud?.tos_bucket || '',
            tos_public_base_url: cloud?.tos_public_base_url || '',
            tos_credentials_configured: Boolean(cloud?.tos_configured),
          },
        };
      }

      case 'refresh_blog_schema': {
        const cloud = await fetchCloudBlogConfig(base, fetcher);
        const siteUrl = cloud?.site_url?.replace(/\/+$/, '') || '';
        let nextSchema: BlogSiteSchema | null = null;
        if (siteUrl) {
          try {
            const res = await fetcher(`${siteUrl}/api/blog-schema`);
            if (res.ok) {
              const raw = (await res.json()) as Partial<BlogSiteSchema>;
              if (raw && raw.channels && typeof raw.channels === 'object') {
                nextSchema = {
                  version: raw.version || 1,
                  channels: raw.channels,
                  deprecated_tags: raw.deprecated_tags ?? {},
                  max_recommended_tags: raw.max_recommended_tags ?? 5,
                  mdx_components: Array.isArray(raw.mdx_components) ? raw.mdx_components : [],
                  fetched_at: Date.now(),
                };
              }
            }
          } catch {
            // Fall back to cached local schema
          }
        }
        const saved = nextSchema
          ? await store.saveBlogSiteSchema(nextSchema)
          : await store.getBlogSiteSchema();
        return { ok: true, blog_schema: saved };
      }

      case 'upload_blog_image': {
        if (!request.data_base64) {
          return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请先选择要上传的图片。' };
        }
        const uploadRes = await fetcher(`${base}/api/blog/media/upload`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data_base64: request.data_base64,
            file_name: request.file_name,
            mime_type: request.mime_type,
            channel: request.channel,
            slug: request.slug,
            alt: request.alt,
          }),
        });
        const body = (await uploadRes.json().catch(() => ({}))) as { media?: BlogMediaRef; error?: string };
        if (!uploadRes.ok || !body.media) {
          return {
            ok: false,
            errorCode: uploadRes.status === 503 ? 'TOS_NOT_CONFIGURED' : 'TOS_UPLOAD_FAILED',
            hint: body.error || `云端 TOS 上传失败（HTTP ${uploadRes.status}）`,
          };
        }
        if (request.work_id) {
          const existing = await store.getArticleBundle(request.work_id);
          if (existing) {
            const dedup = existing.media_refs.filter((m) => m.url !== body.media!.url);
            await store.upsertArticleBundle({
              work_id: existing.work_id,
              media_refs: [...dedup, body.media],
            });
          }
        }
        return { ok: true, uploaded_media: body.media };
      }

      case 'publish_blog': {
        const [bundles, graph, schema, cloudCfg] = await Promise.all([
          store.listArticleBundles(true),
          store.getBlogGraph(),
          store.getBlogSiteSchema(),
          fetchCloudBlogConfig(base, fetcher),
        ]);

        const nowMs = Date.now();
        const rev = makeReleaseRev(nowMs);
        const { validation, bundle } = buildPublicBlogReleaseBundle(bundles, graph, schema, rev, nowMs);
        if (!validation.ok || !bundle) {
          return {
            ok: false,
            errorCode: 'BLOG_VALIDATION_FAILED',
            hint: validation.errors[0]?.message || '发布前校验未通过，请先修复列表中的错误。',
            validation,
          };
        }

        const res = await fetcher(`${base}/api/blog/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...bundle, note: request.note }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            ok: false,
            errorCode: 'BLOG_PUBLISH_UPLOAD_FAILED',
            hint: `云端快照发布失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 140)}` : ''}`,
          };
        }

        const publishResp = (await res.json().catch(() => ({}))) as {
          revalidated?: boolean;
          revalidate_error?: string | null;
        };
        const effectiveSiteUrl = cloudCfg?.site_url?.replace(/\/+$/, '') || '';

        for (const art of bundles) {
          if (!art.publish_enabled) continue;
          const postPayload = bundle.posts[art.blog_slug];
          const hash = postPayload
            ? sha256Hex(textEncoder.encode(JSON.stringify(postPayload))).slice(0, 16)
            : null;
          await store.upsertArticleBundle({
            work_id: art.work_id,
            published_rev: rev,
            published_hash: hash,
            published_at: nowMs,
          });
          const platformUrl = effectiveSiteUrl
            ? `${effectiveSiteUrl}/blog/${art.blog_slug}`
            : `/blog/${art.blog_slug}`;
          await store.upsertPublication({
            work_id: art.work_id,
            platform: 'personal_blog',
            status: art.frontmatter.hidden ? 'taken_down' : 'published',
            platform_title: art.frontmatter.title,
            caption: art.frontmatter.excerpt,
            tags: art.frontmatter.tags,
            platform_item_id: art.blog_slug,
            platform_url: platformUrl,
            published_at: Date.parse(`${art.frontmatter.date}T00:00:00+08:00`) || nowMs,
          });
        }

        return {
          ok: true,
          validation,
          published_rev: rev,
          published_count: bundle.manifest.items.length,
          revalidated: Boolean(publishResp.revalidated),
          revalidate_error: publishResp.revalidate_error ?? null,
        };
      }

      case 'preview_blog_article': {
        const [art, graph, schema] = await Promise.all([
          store.getArticleBundle(request.work_id),
          store.getBlogGraph(),
          store.getBlogSiteSchema(),
        ]);
        if (!art) {
          return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到对应文章。' };
        }
        const allowed = new Set(schema.mdx_components);
        const components = extractMdxJsxComponents(art.content_md).filter(
          (c) => allowed.has(c) || c === 'ArticleWidget' || c === 'KosWhiteboard',
        );
        const previewPost: PublicBlogPostPayload = {
          rev: 'draft-preview',
          slug: art.blog_slug,
          frontmatter: { ...art.frontmatter, hidden: false },
          content: art.content_md,
          components,
          embeds: art.embeds.map((e) =>
            e.kind === 'widget'
              ? { id: e.id, kind: 'widget', title: e.title, height: e.height, version: e.version, bundle_html: e.bundle_html, bundle_url: e.bundle_url }
              : { id: e.id, kind: 'whiteboard', title: e.title, height: e.height, version: e.version, snapshot: e.snapshot },
          ),
        };

        const res = await fetcher(`${base}/api/blog/preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            post: previewPost,
            graph: { trails: graph.trails, relations: graph.relations },
          }),
        });
        if (!res.ok) {
          return { ok: false, errorCode: 'BLOG_PREVIEW_FAILED', hint: `生成草稿预览失败（HTTP ${res.status}）` };
        }
        const created = (await res.json()) as {
          previewId: string;
          token: string;
          expiresAt: number;
          previewUrl?: string;
        };
        if (!created.previewUrl || !isSafeHttpUrl(created.previewUrl)) {
          return {
            ok: false,
            errorCode: 'SITE_URL_NOT_CONFIGURED',
            hint: '云端未配置合法的个人网站 URL，无法打开真站草稿预览。',
          };
        }
        return {
          ok: true,
          preview_url: created.previewUrl,
          preview_expires_at: created.expiresAt,
        };
      }

      case 'list_blog_releases': {
        const res = await fetcher(`${base}/api/blog/releases`);
        if (!res.ok) return { ok: true, releases: [] };
        const data = (await res.json()) as { releases?: BlogReleaseSummary[] };
        return { ok: true, releases: Array.isArray(data.releases) ? data.releases : [] };
      }

      case 'rollback_blog_release': {
        const res = await fetcher(`${base}/api/blog/rollback`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rev: request.rev }),
        });
        if (!res.ok) {
          return { ok: false, errorCode: 'BLOG_ROLLBACK_FAILED', hint: `回滚失败（HTTP ${res.status}）` };
        }
        const rbResp = (await res.json().catch(() => ({}))) as {
          revalidated?: boolean;
          revalidate_error?: string | null;
        };
        return {
          ok: true,
          published_rev: request.rev,
          revalidated: Boolean(rbResp.revalidated),
          revalidate_error: rbResp.revalidate_error ?? null,
        };
      }

      case 'upload_stamp_image': {
        if (!request.data_base64) {
          return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请先选择要上传的照片。' };
        }
        const uploadRes = await fetcher(`${base}/api/stamps/media/upload`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data_base64: request.data_base64,
            file_name: request.file_name,
            mime_type: request.mime_type,
            station_id: request.station_id,
            slot: request.slot ?? 'stamp',
            alt: request.alt,
          }),
        });
        const body = (await uploadRes.json().catch(() => ({}))) as { media?: BlogMediaRef; error?: string };
        if (!uploadRes.ok || !body.media) {
          return {
            ok: false,
            errorCode: uploadRes.status === 503 ? 'TOS_NOT_CONFIGURED' : 'TOS_UPLOAD_FAILED',
            hint: body.error || `云端 TOS 上传失败（HTTP ${uploadRes.status}）`,
          };
        }
        return { ok: true, uploaded_media: body.media };
      }

      case 'publish_stamps': {
        const state = await store.listStampsState();
        const nowMs = Date.now();
        const iso = new Date(nowMs).toISOString().replace(/[-:.]/g, '').slice(0, 15);
        const rev = `stamps-${iso}-${Math.random().toString(36).slice(2, 6)}`;
        const { validation, bundle } = buildPublicStampsReleaseBundle(state, rev, nowMs);
        if (!validation.ok || !bundle) {
          return {
            ok: false,
            errorCode: 'STAMPS_VALIDATION_FAILED',
            hint: validation.errors[0]?.message || '印章发布前校验未通过。',
            stamps_validation: validation,
          };
        }
        const res = await fetcher(`${base}/api/stamps/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...bundle, note: request.note }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            ok: false,
            errorCode: 'STAMPS_PUBLISH_FAILED',
            hint: `云端印章快照发布失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 140)}` : ''}`,
          };
        }
        for (const rec of state.stamps) {
          if (!rec.publish_enabled) continue;
          await store.upsertStamp({
            id: rec.id,
            station_id: rec.station_id,
            published_rev: rev,
            published_at: nowMs,
          });
        }
        return {
          ok: true,
          stamps_validation: validation,
          published_rev: rev,
          published_count: bundle.stampRecords.length,
        };
      }

      case 'list_stamps_releases': {
        const res = await fetcher(`${base}/api/stamps/releases`);
        if (!res.ok) return { ok: true, stamps_releases: [] };
        const data = (await res.json()) as { releases?: StampReleaseSummary[] };
        return { ok: true, stamps_releases: Array.isArray(data.releases) ? data.releases : [] };
      }

      case 'import_cloud_blog_release': {
        const result = await importCloudBlogRelease(store, {
          relayBaseUrl: base,
          fetcher,
          rev: request.rev,
          overwriteExisting: request.overwrite_existing === true,
        });
        return { ok: true, ...result };
      }

      case 'rollback_stamps_release': {
        const res = await fetcher(`${base}/api/stamps/rollback`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rev: request.rev }),
        });
        if (!res.ok) {
          return { ok: false, errorCode: 'STAMPS_ROLLBACK_FAILED', hint: `回滚印章快照失败（HTTP ${res.status}）` };
        }
        return { ok: true, published_rev: request.rev };
      }

      case 'import_cloud_stamps_release': {
        const result = await importCloudStampsRelease(store, {
          relayBaseUrl: base,
          fetcher,
          rev: request.rev,
          overwriteExisting: request.overwrite_existing === true,
        });
        return { ok: true, ...result };
      }

      default:
        return null;
    }
  } catch (error) {
    return {
      ok: false,
      errorCode: 'BLOG_OPERATION_FAILED',
      hint: error instanceof Error ? error.message : '博客操作失败，请稍后重试。',
    };
  }
}
