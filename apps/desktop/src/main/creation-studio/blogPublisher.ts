import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { net, shell } from 'electron';
import {
  buildPublicBlogReleaseBundle,
  extractMdxJsxComponents,
  type BlogMediaRef,
  type BlogReleaseSummary,
  type BlogSiteSchema,
  type PublicBlogPostPayload,
} from '@umeda/maker-shared/blog-studio';
import { importCloudBlogRelease } from '@umeda/maker-shared/creation-cloud-restore';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { createLogger } from '../logger';
import { BlogCredentialError, type BlogPublisherCredentialStore } from './blogCredentials';
import { exportBlogArchiveToDir } from './blogExporter';
import { importLocalBlogRepo, parseLocalBlogSchema } from './blogImporter';
import type { CreationStudioStore } from './store';
import { uploadImageToTos, type FetchLike } from './tosUploader';

const log = createLogger('creation-blog');

const desktopFetch: FetchLike = (input, init) =>
  net.fetch(input, init as Parameters<typeof net.fetch>[1]) as unknown as Promise<Response>;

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

const MAX_CLOUD_IMAGE_BYTES = 16 * 1024 * 1024;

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

function sha256Short(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

async function fetchCloudBlogConfig(relayBaseUrl: string): Promise<CloudBlogConfig | null> {
  try {
    const res = await desktopFetch(`${relayBaseUrl.replace(/\/+$/, '')}/api/blog/config`);
    if (!res.ok) return null;
    return (await res.json()) as CloudBlogConfig;
  } catch {
    return null;
  }
}

async function triggerLocalOverrideRevalidate(
  siteUrl: string,
  revalidateSecret: string | undefined,
  slugs: string[],
): Promise<{ revalidated: boolean; error: string | null }> {
  const base = siteUrl.trim().replace(/\/+$/, '');
  if (!base) {
    return { revalidated: false, error: '未配置个人网站地址。' };
  }
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (revalidateSecret) headers['x-revalidate-secret'] = revalidateSecret;
    const res = await desktopFetch(`${base}/api/revalidate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ slugs }),
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      return { revalidated: false, error: `站点刷新接口返回 HTTP ${res.status}${msg ? `: ${msg.slice(0, 140)}` : ''}` };
    }
    return { revalidated: true, error: null };
  } catch (error) {
    return {
      revalidated: false,
      error: `站点刷新请求失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function handleDesktopBlogOperation(
  request: CreationRequest,
  store: CreationStudioStore,
  credentials: BlogPublisherCredentialStore,
): Promise<CreationResponse | null> {
  try {
    switch (request.operation) {
      case 'get_blog_config': {
        const local = await credentials.getPublicConfig();
        const relay = activeSelfHostedRelay();
        const cloud = relay && relay.authMode === 'none' ? await fetchCloudBlogConfig(relay.baseUrl) : null;
        return {
          ok: true,
          blog_config: {
            ...local,
            site_url: local.site_url || cloud?.site_url || '',
            revalidate_secret_configured: local.revalidate_secret_configured || Boolean(cloud?.revalidate_configured),
            preview_secret_configured: local.preview_secret_configured || Boolean(cloud?.preview_configured),
            tos_endpoint: local.tos_endpoint || cloud?.tos_endpoint || '',
            tos_region: local.tos_region || cloud?.tos_region || '',
            tos_bucket: local.tos_bucket || cloud?.tos_bucket || '',
            tos_public_base_url: local.tos_public_base_url || cloud?.tos_public_base_url || '',
            tos_credentials_configured: local.tos_credentials_configured || Boolean(cloud?.tos_configured),
          },
        };
      }

      case 'update_blog_config': {
        const blog_config = await credentials.updateConfig(request.config);
        return { ok: true, blog_config };
      }

      case 'refresh_blog_schema': {
        const { meta } = await credentials.readFull();
        const relay = activeSelfHostedRelay();
        const cloud = !meta.site_url && relay && relay.authMode === 'none'
          ? await fetchCloudBlogConfig(relay.baseUrl)
          : null;
        const effectiveSiteUrl = meta.site_url || cloud?.site_url || '';

        let nextSchema: BlogSiteSchema | null = null;
        if (effectiveSiteUrl) {
          try {
            const res = await desktopFetch(`${effectiveSiteUrl}/api/blog-schema`);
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
          } catch (error) {
            log.warn('remote blog schema fetch failed, falling back to local repo', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (!nextSchema && meta.local_repo_path) {
          nextSchema = await parseLocalBlogSchema(meta.local_repo_path);
        }
        const saved = nextSchema
          ? await store.saveBlogSiteSchema(nextSchema)
          : await store.getBlogSiteSchema();
        return { ok: true, blog_schema: saved };
      }

      case 'upload_blog_image': {
        const { meta, secrets } = await credentials.readFull();
        let uploaded_media: BlogMediaRef;

        if (secrets.tos_access_key && secrets.tos_secret_key && meta.tos_bucket && meta.tos_endpoint && meta.tos_region) {
          // Direct local TOS upload if local credentials are explicitly configured
          uploaded_media = await uploadImageToTos(
            {
              accessKeyId: secrets.tos_access_key,
              secretAccessKey: secrets.tos_secret_key,
              endpoint: meta.tos_endpoint,
              region: meta.tos_region,
              bucket: meta.tos_bucket,
              publicBaseUrl: meta.tos_public_base_url,
            },
            {
              filePath: request.file_path,
              dataBase64: request.data_base64,
              fileName: request.file_name,
              mimeType: request.mime_type,
              channel: request.channel,
              slug: request.slug,
              alt: request.alt,
            },
            desktopFetch,
          );
        } else {
          // Zero-config cloud-brokered TOS upload via personal Cloudflare Worker
          const relay = activeSelfHostedRelay();
          if (!relay || relay.authMode !== 'none') {
            return {
              ok: false,
              errorCode: 'TOS_NOT_CONFIGURED',
              hint: '未连接个人 Cloudflare 中转，且本机未配置 TOS 密钥。',
            };
          }
          let dataBase64 = request.data_base64;
          let fileName = request.file_name;
          if (!dataBase64 && request.file_path) {
            const stat = await fs.stat(request.file_path);
            if (!stat.isFile()) {
              return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请选择普通图片文件。' };
            }
            if (stat.size > MAX_CLOUD_IMAGE_BYTES) {
              return { ok: false, errorCode: 'IMAGE_TOO_LARGE', hint: '图片大小超过 16 MB 上限。' };
            }
            const bytes = await fs.readFile(request.file_path);
            dataBase64 = bytes.toString('base64');
            fileName = fileName || path.basename(request.file_path);
          }
          if (!dataBase64) {
            return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请提供图片文件或剪贴板图片数据。' };
          }
          const uploadRes = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/blog/media/upload`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              data_base64: dataBase64,
              file_name: fileName,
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
          uploaded_media = body.media;
        }

        if (request.work_id) {
          const existing = await store.getArticleBundle(request.work_id);
          if (existing) {
            const dedup = existing.media_refs.filter((m) => m.url !== uploaded_media.url);
            await store.upsertArticleBundle({
              work_id: existing.work_id,
              media_refs: [...dedup, uploaded_media],
            });
          }
        }
        return { ok: true, uploaded_media };
      }

      case 'publish_blog': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转，无法发布博客快照。' };
        }
        const [bundles, graph, schema, cfg, cloudCfg] = await Promise.all([
          store.listArticleBundles(true),
          store.getBlogGraph(),
          store.getBlogSiteSchema(),
          credentials.readFull(),
          fetchCloudBlogConfig(relay.baseUrl),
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

        const publishUrl = `${relay.baseUrl.replace(/\/+$/, '')}/api/blog/publish`;
        const res = await desktopFetch(publishUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...bundle, note: request.note }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            ok: false,
            errorCode: 'BLOG_PUBLISH_UPLOAD_FAILED',
            hint: `云端快照发布失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 160)}` : ''}`,
          };
        }

        const publishResp = (await res.json().catch(() => ({}))) as {
          revalidated?: boolean;
          revalidate_error?: string | null;
        };

        const publishedSlugs = bundle.manifest.items.map((item) => item.slug);
        let revalidated = Boolean(publishResp.revalidated);
        let revalidateError = publishResp.revalidate_error ?? null;

        // If Worker didn't revalidate (e.g. custom local site override), fall back to local config
        if (!revalidated && cfg.meta.site_url && cfg.secrets.revalidate_secret) {
          const localRev = await triggerLocalOverrideRevalidate(
            cfg.meta.site_url,
            cfg.secrets.revalidate_secret,
            publishedSlugs,
          );
          revalidated = localRev.revalidated;
          revalidateError = localRev.error;
        }

        const effectiveSiteUrl = cfg.meta.site_url || cloudCfg?.site_url || '';

        for (const art of bundles) {
          if (!art.publish_enabled) continue;
          const postPayload = bundle.posts[art.blog_slug];
          const hash = postPayload ? sha256Short(JSON.stringify(postPayload)) : null;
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
          revalidated,
          revalidate_error: revalidateError,
        };
      }

      case 'preview_blog_article': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转，无法生成草稿预览。' };
        }
        const [art, graph, schema, cfg] = await Promise.all([
          store.getArticleBundle(request.work_id),
          store.getBlogGraph(),
          store.getBlogSiteSchema(),
          credentials.readFull(),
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

        const previewEndpoint = `${relay.baseUrl.replace(/\/+$/, '')}/api/blog/preview`;
        const res = await desktopFetch(previewEndpoint, {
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

        // Prefer cloud-assembled previewUrl (zero local config); allow local site override if configured
        let previewUrl = created.previewUrl;
        if (!previewUrl && cfg.meta.site_url) {
          const params = new URLSearchParams({ id: created.previewId, token: created.token });
          if (cfg.secrets.preview_secret) params.set('secret', cfg.secrets.preview_secret);
          previewUrl = `${cfg.meta.site_url}/api/preview?${params.toString()}`;
        }
        if (!previewUrl) {
          return {
            ok: false,
            errorCode: 'SITE_URL_NOT_CONFIGURED',
            hint: '未配置个人网站 URL，无法打开真站草稿预览。',
          };
        }
        if (!isSafeHttpUrl(previewUrl)) {
          return {
            ok: false,
            errorCode: 'INVALID_PREVIEW_URL',
            hint: '预览链接协议不合法，已拒绝打开。',
          };
        }
        if (request.open_external !== false) {
          await shell.openExternal(previewUrl);
        }
        return {
          ok: true,
          preview_url: previewUrl,
          preview_expires_at: created.expiresAt,
        };
      }

      case 'list_blog_releases': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: true, releases: [] };
        }
        const res = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/blog/releases`);
        if (!res.ok) return { ok: true, releases: [] };
        const data = (await res.json()) as { releases?: BlogReleaseSummary[] };
        return { ok: true, releases: Array.isArray(data.releases) ? data.releases : [] };
      }

      case 'rollback_blog_release': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转。' };
        }
        const res = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/blog/rollback`, {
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
        let revalidated = Boolean(rbResp.revalidated);
        let revalidateError = rbResp.revalidate_error ?? null;
        if (!revalidated) {
          const cfg = await credentials.readFull();
          if (cfg.meta.site_url && cfg.secrets.revalidate_secret) {
            const localRev = await triggerLocalOverrideRevalidate(cfg.meta.site_url, cfg.secrets.revalidate_secret, []);
            revalidated = localRev.revalidated;
            revalidateError = localRev.error;
          }
        }
        return {
          ok: true,
          published_rev: request.rev,
          revalidated,
          revalidate_error: revalidateError,
        };
      }

      case 'import_local_blog_repo': {
        const cfg = await credentials.readFull();
        const relay = activeSelfHostedRelay();
        const cloud = !cfg.meta.site_url && relay && relay.authMode === 'none'
          ? await fetchCloudBlogConfig(relay.baseUrl)
          : null;
        const repoPath = request.repo_path?.trim() || cfg.meta.local_repo_path;
        if (!repoPath) {
          return {
            ok: false,
            errorCode: 'REPO_PATH_REQUIRED',
            hint: '请先填写本地 personalsite 仓库路径（如 /path/to/personalsite）。',
          };
        }
        const result = await importLocalBlogRepo(store, repoPath, {
          siteUrl: cfg.meta.site_url || cloud?.site_url || undefined,
          overwriteExisting: request.overwrite_existing === true,
        });
        if (request.repo_path?.trim() && request.repo_path.trim() !== cfg.meta.local_repo_path) {
          await credentials.updateConfig({ local_repo_path: request.repo_path.trim() });
        }
        return { ok: true, ...result };
      }

      case 'import_cloud_blog_release': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转，无法拉取云端博客快照。' };
        }
        const cfg = await credentials.readFull();
        const result = await importCloudBlogRelease(store, {
          relayBaseUrl: relay.baseUrl,
          fetcher: desktopFetch,
          rev: request.rev,
          overwriteExisting: request.overwrite_existing === true,
          publicReadToken: cfg.secrets.public_read_token,
        });
        return { ok: true, ...result };
      }

      case 'export_blog_to_local_repo': {
        const targetDir = request.target_dir?.trim();
        if (!targetDir) {
          return {
            ok: false,
            errorCode: 'EXPORT_DIR_REQUIRED',
            hint: '请先选择要导出 MDX 归档的目录。',
          };
        }
        const result = await exportBlogArchiveToDir(store, targetDir, {
          includeUnpublished: request.include_unpublished === true,
        });
        return { ok: true, ...result };
      }

      default:
        return null;
    }
  } catch (error) {
    if (error instanceof BlogCredentialError) {
      return { ok: false, errorCode: error.code, hint: error.message };
    }
    log.warn('blog studio desktop operation failed', {
      operation: request.operation,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      errorCode: 'BLOG_OPERATION_FAILED',
      hint: error instanceof Error ? error.message : '博客操作失败，请稍后重试。',
    };
  }
}
