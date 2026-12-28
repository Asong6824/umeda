import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  BlogMediaRef,
  BlogReleaseSummary,
  PublicBlogPostPayload,
  PublicBlogReleaseBundle,
  PublicBlogReleaseManifest,
} from '@umeda/maker-shared/blog-studio';
import type { VaultBucket } from './vault';
import type { RelayEnvironment } from './runtime';

const PREFIX = 'public-blog/';
const CURRENT_KEY = `${PREFIX}current.json`;
const RELEASES_KEY = `${PREFIX}releases.json`;
const MAX_STORED_RELEASES = 50;
const MAX_PUBLISH_BYTES = 24 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 16 * 1024 * 1024;
const DEFAULT_PREVIEW_TTL_MS = 2 * 60 * 60 * 1000;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8');

const SAFE_REV_RE = /^[A-Za-z0-9._-]{1,80}$/;
const SAFE_PREVIEW_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const SAFE_SLUG_SEGMENT_RE = /^[A-Za-z0-9._-]{1,120}$/;

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = UTF8_ENCODER.encode(a);
  const bufB = UTF8_ENCODER.encode(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isValidBlogSlug(slug: string): boolean {
  if (!slug || slug.length > 260) return false;
  const parts = slug.split('/');
  if (parts.length === 0 || parts.length > 6) return false;
  return parts.every((seg) => SAFE_SLUG_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..');
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function encodeSlugKey(slug: string): string {
  // Escape literal '_' so segment separator '__' is strictly injective (no collisions).
  return slug
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/_/g, '%5F'))
    .join('__');
}

function legacyEncodeSlugKey(slug: string): string {
  return slug.split('/').map(encodeURIComponent).join('__');
}

function uriEncodePath(objectKey: string): string {
  return objectKey
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

function safePathSegment(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

function releaseManifestKey(rev: string): string {
  return `${PREFIX}releases/${rev}/manifest.json`;
}

function releasePostKey(rev: string, slug: string): string {
  return `${PREFIX}releases/${rev}/posts/${encodeSlugKey(slug)}.json`;
}

function previewKey(previewId: string): string {
  return `${PREFIX}previews/${previewId}.json`;
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readBucketJson<T>(bucket: VaultBucket, key: string): Promise<T | null> {
  if (!key.startsWith(PREFIX)) return null;
  const obj = await bucket.get(key);
  if (!obj) return null;
  const bytes = await readStreamBytes(obj.body);
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes)) as T;
  } catch {
    return null;
  }
}

async function putBucketJson(bucket: VaultBucket, key: string, value: unknown): Promise<void> {
  if (!key.startsWith(PREFIX)) {
    throw new Error('INVALID_BLOG_KEY');
  }
  await bucket.put(key, UTF8_ENCODER.encode(JSON.stringify(value)));
}

async function readBoundedJson<T>(request: Request, maxBytes: number): Promise<T | null> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return null;
  }
  const text = await request.text();
  if (UTF8_ENCODER.encode(text).byteLength > maxBytes) {
    return null;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function authorizePublicRead(request: Request, env: RelayEnvironment): boolean {
  const expected = env.UMEDA_BLOG_PUBLIC_TOKEN?.trim();
  if (!expected) return true;
  const provided = request.headers.get('x-blog-token')?.trim()
    ?? request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
    ?? '';
  return provided.length > 0 && safeEqualString(provided, expected);
}

async function triggerConfiguredSiteRevalidate(
  env: RelayEnvironment,
  slugs: string[],
  fetchImpl: typeof fetch,
): Promise<{ revalidated: boolean; revalidate_error: string | null }> {
  const siteUrl = env.UMEDA_BLOG_SITE_URL?.trim().replace(/\/+$/, '');
  const secret = env.UMEDA_BLOG_REVALIDATE_SECRET?.trim();
  if (!siteUrl || !secret) {
    return { revalidated: false, revalidate_error: null };
  }
  try {
    const res = await fetchImpl(`${siteUrl}/api/revalidate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-revalidate-secret': secret,
      },
      body: JSON.stringify({ slugs }),
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      return {
        revalidated: false,
        revalidate_error: `站点刷新失败（HTTP ${res.status}）${msg ? `: ${msg.slice(0, 120)}` : ''}`,
      };
    }
    return { revalidated: true, revalidate_error: null };
  } catch (error) {
    return {
      revalidated: false,
      revalidate_error: `站点刷新异常：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function uploadImageToConfiguredTos(
  env: RelayEnvironment,
  input: {
    data_base64?: string;
    file_name?: string;
    mime_type?: string;
    channel?: string;
    slug?: string;
    alt?: string;
    object_key_prefix?: string;
  },
  fetchImpl: typeof fetch,
): Promise<{ ok: true; media: BlogMediaRef } | { ok: false; status: number; error: string }> {
  const ak = env.UMEDA_TOS_ACCESS_KEY?.trim();
  const sk = env.UMEDA_TOS_SECRET_KEY?.trim();
  const endpoint = env.UMEDA_TOS_ENDPOINT?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const region = env.UMEDA_TOS_REGION?.trim();
  const bucket = env.UMEDA_TOS_BUCKET?.trim();
  const publicBaseUrl = env.UMEDA_TOS_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');

  if (!ak || !sk || !endpoint || !region || !bucket) {
    return {
      ok: false,
      status: 503,
      error: '云端 Worker 尚未配置火山引擎 TOS 密钥（UMEDA_TOS_ACCESS_KEY / UMEDA_TOS_SECRET_KEY）。',
    };
  }

  let mimeType = input.mime_type?.trim().toLowerCase() ?? '';
  const rawBase64 = typeof input.data_base64 === 'string' ? input.data_base64 : '';
  if (!rawBase64) {
    return { ok: false, status: 400, error: '缺少图片内容（data_base64）。' };
  }

  const cleaned = rawBase64.replace(/^data:([^;]+);base64,/, (_, capturedMime: string) => {
    if (!mimeType && capturedMime) mimeType = capturedMime.toLowerCase();
    return '';
  });
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.byteLength === 0) {
    return { ok: false, status: 400, error: '图片内容为空。' };
  }
  if (bytes.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: '图片超过 16 MB 上限。' };
  }

  const fileExt = input.file_name?.split('.').pop()?.toLowerCase() ?? '';
  if (!mimeType && fileExt && MIME_BY_EXT[fileExt]) {
    mimeType = MIME_BY_EXT[fileExt];
  }
  const ext = (mimeType && EXT_BY_MIME[mimeType]) || (fileExt && MIME_BY_EXT[fileExt] ? fileExt : '');
  if (!ext || !mimeType.startsWith('image/')) {
    return { ok: false, status: 400, error: '仅支持 PNG / JPG / WebP / GIF / AVIF / SVG 图片格式。' };
  }

  const now = new Date();
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const amzDate = iso;
  const dateStamp = iso.slice(0, 8);
  const hash = sha256Hex(bytes);
  const customPrefix = input.object_key_prefix
    ? input.object_key_prefix
        .split('/')
        .map((seg) => safePathSegment(seg, 'item'))
        .filter(Boolean)
        .join('/')
    : '';
  const objectKey = customPrefix
    ? `${customPrefix}/${hash.slice(0, 16)}.${ext}`
    : `blog/${safePathSegment(input.channel, 'general')}/${safePathSegment(input.slug?.split('/').pop(), 'assets')}/${hash.slice(0, 16)}.${ext}`;
  const host = endpoint.startsWith(`${bucket}.`) ? endpoint : `${bucket}.${endpoint}`;
  const canonicalUri = `/${uriEncodePath(objectKey)}`;

  const rawHeaders: Record<string, string> = {
    'cache-control': 'public, max-age=31536000, immutable',
    'content-type': mimeType,
    host,
    'x-tos-acl': 'public-read',
    'x-tos-content-sha256': hash,
    'x-tos-date': amzDate,
  };
  const sortedKeys = Object.keys(rawHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${rawHeaders[k].trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, hash].join('\n');
  const credentialScope = `${dateStamp}/${region}/tos/request`;
  const stringToSign = ['TOS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(sk, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 'tos');
  const kSigning = hmacSha256(kService, 'request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  const authorization = `TOS4-HMAC-SHA256 Credential=${ak}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const { host: _host, ...sendHeaders } = rawHeaders;
  const putRes = await fetchImpl(`https://${host}${canonicalUri}`, {
    method: 'PUT',
    headers: { ...sendHeaders, authorization },
    body: new Uint8Array(bytes),
  });
  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    return {
      ok: false,
      status: 502,
      error: `TOS 上传失败（HTTP ${putRes.status}）${errText ? `: ${errText.slice(0, 160)}` : ''}`,
    };
  }

  const base = publicBaseUrl || `https://${host}`;
  return {
    ok: true,
    media: {
      id: `media_${randomBytes(5).toString('hex')}`,
      url: `${base}/${uriEncodePath(objectKey)}`,
      sha256: hash,
      object_key: objectKey,
      alt: input.alt?.trim() || null,
      size_bytes: bytes.byteLength,
      mime_type: mimeType,
      uploaded_at: now.getTime(),
    },
  };
}

interface StoredCurrentPointer {
  rev: string;
  publishedAt: string;
  postCount: number;
  note?: string;
}

interface StoredPreviewRecord {
  tokenHash: string;
  expiresAt: number;
  post: PublicBlogPostPayload;
  graph?: {
    trails: PublicBlogReleaseManifest['graph']['trails'];
    relations: PublicBlogReleaseManifest['graph']['relations'];
  };
}

export async function handleBlogRequest(
  request: Request,
  env: RelayEnvironment,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const bucket = env.UMEDA_BLOG_PUBLIC ?? env.UMEDA_VAULT;
  if (!bucket) {
    return json({ error: 'BLOG_STORAGE_UNAVAILABLE' }, 503);
  }

  const url = new URL(request.url);
  const route = url.pathname;
  const method = request.method;

  // -------------------------------------------------------------------------
  // Public read-only endpoints (strictly isolated under `public-blog/`)
  // -------------------------------------------------------------------------
  if (route.startsWith('/api/blog/public/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
    }

    const previewMatch = /^\/api\/blog\/public\/preview\/([A-Za-z0-9_-]{8,80})$/.exec(route);
    if (previewMatch) {
      const previewId = previewMatch[1];
      const token = request.headers.get('x-blog-preview-token')?.trim()
        ?? url.searchParams.get('token')?.trim()
        ?? '';
      if (!token) {
        return json({ error: 'PREVIEW_TOKEN_REQUIRED' }, 401);
      }
      const record = await readBucketJson<StoredPreviewRecord>(bucket, previewKey(previewId));
      if (!record) {
        return json({ error: 'PREVIEW_NOT_FOUND' }, 404);
      }
      if (Date.now() > record.expiresAt) {
        return json({ error: 'PREVIEW_EXPIRED' }, 410);
      }
      if (!safeEqualString(sha256Hex(token), record.tokenHash)) {
        return json({ error: 'PREVIEW_TOKEN_INVALID' }, 403);
      }
      return json({
        post: record.post,
        graph: record.graph ?? { trails: [], relations: [] },
        expiresAt: record.expiresAt,
      });
    }

    if (!authorizePublicRead(request, env)) {
      return json({ error: 'UNAUTHORIZED' }, 401);
    }

    if (route === '/api/blog/public/current') {
      const requestedRev = url.searchParams.get('rev')?.trim() || null;
      let rev = requestedRev;
      if (!rev) {
        const current = await readBucketJson<StoredCurrentPointer>(bucket, CURRENT_KEY);
        if (!current?.rev) {
          return json({ error: 'NO_RELEASE' }, 404);
        }
        rev = current.rev;
      }
      if (!SAFE_REV_RE.test(rev)) {
        return json({ error: 'INVALID_REV' }, 400);
      }
      const manifest = await readBucketJson<PublicBlogReleaseManifest>(bucket, releaseManifestKey(rev));
      if (!manifest) {
        return json({ error: 'RELEASE_NOT_FOUND' }, 404);
      }
      return json(manifest, 200, {
        'cache-control': 'public, max-age=30, stale-while-revalidate=300',
      });
    }

    if (route === '/api/blog/public/post' || route.startsWith('/api/blog/public/posts/')) {
      let slugRaw: string;
      if (route === '/api/blog/public/post') {
        slugRaw = url.searchParams.get('slug') ?? '';
      } else {
        try {
          slugRaw = decodeURIComponent(route.slice('/api/blog/public/posts/'.length));
        } catch {
          return json({ error: 'INVALID_SLUG' }, 400);
        }
      }
      const slug = slugRaw.replace(/^\/+|\/+$/g, '');
      if (!isValidBlogSlug(slug)) {
        return json({ error: 'INVALID_SLUG' }, 400);
      }
      const requestedRev = url.searchParams.get('rev')?.trim() || null;
      let rev = requestedRev;
      if (!rev) {
        const current = await readBucketJson<StoredCurrentPointer>(bucket, CURRENT_KEY);
        if (!current?.rev) {
          return json({ error: 'NO_RELEASE' }, 404);
        }
        rev = current.rev;
      }
      if (!SAFE_REV_RE.test(rev)) {
        return json({ error: 'INVALID_REV' }, 400);
      }
      let post = await readBucketJson<PublicBlogPostPayload>(bucket, releasePostKey(rev, slug));
      if (!post && slug.includes('_')) {
        post = await readBucketJson<PublicBlogPostPayload>(
          bucket,
          `${PREFIX}releases/${rev}/posts/${legacyEncodeSlugKey(slug)}.json`,
        );
      }
      if (!post) {
        return json({ error: 'POST_NOT_FOUND' }, 404);
      }
      return json(post, 200, {
        'cache-control': 'public, max-age=30, stale-while-revalidate=300',
      });
    }

    return json({ error: 'NOT_FOUND' }, 404);
  }

  // -------------------------------------------------------------------------
  // Personal Umeda write/broker endpoints (zero-config across Mac + iPhone)
  // -------------------------------------------------------------------------
  if (env.UMEDA_AUTH_MODE !== 'none') {
    return json({ error: 'BLOG_ADMIN_UNAVAILABLE' }, 404);
  }

  if (method === 'GET' && route === '/api/blog/config') {
    return json({
      site_url: env.UMEDA_BLOG_SITE_URL?.trim().replace(/\/+$/, '') ?? '',
      revalidate_configured: Boolean(env.UMEDA_BLOG_SITE_URL?.trim() && env.UMEDA_BLOG_REVALIDATE_SECRET?.trim()),
      preview_configured: Boolean(env.UMEDA_BLOG_SITE_URL?.trim() && env.UMEDA_BLOG_PREVIEW_SECRET?.trim()),
      tos_endpoint: env.UMEDA_TOS_ENDPOINT?.trim() ?? '',
      tos_region: env.UMEDA_TOS_REGION?.trim() ?? '',
      tos_bucket: env.UMEDA_TOS_BUCKET?.trim() ?? '',
      tos_public_base_url: env.UMEDA_TOS_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
      tos_configured: Boolean(env.UMEDA_TOS_ACCESS_KEY?.trim() && env.UMEDA_TOS_SECRET_KEY?.trim()),
    });
  }

  if (method === 'GET' && route === '/api/blog/releases') {
    const [current, releases] = await Promise.all([
      readBucketJson<StoredCurrentPointer>(bucket, CURRENT_KEY),
      readBucketJson<BlogReleaseSummary[]>(bucket, RELEASES_KEY),
    ]);
    return json({
      current: current ?? null,
      releases: Array.isArray(releases) ? releases : [],
    });
  }

  if (method === 'POST' && route === '/api/blog/publish') {
    const body = await readBoundedJson<PublicBlogReleaseBundle & { note?: string; skip_revalidate?: boolean }>(
      request,
      MAX_PUBLISH_BYTES,
    );
    if (!body || !body.manifest || !body.posts || typeof body.posts !== 'object') {
      return json({ error: 'INVALID_RELEASE_BUNDLE' }, 400);
    }
    const rev = typeof body.manifest.rev === 'string' ? body.manifest.rev.trim() : '';
    if (!SAFE_REV_RE.test(rev)) {
      return json({ error: 'INVALID_REV' }, 400);
    }
    if (!Array.isArray(body.manifest.items)) {
      return json({ error: 'INVALID_MANIFEST_ITEMS' }, 400);
    }

    const postEntries = Object.entries(body.posts);
    for (const [slug, payload] of postEntries) {
      if (!isValidBlogSlug(slug) || !payload || typeof payload !== 'object' || payload.slug !== slug) {
        return json({ error: 'INVALID_POST_PAYLOAD', slug }, 400);
      }
    }

    await Promise.all(
      postEntries.map(([slug, payload]) => putBucketJson(bucket, releasePostKey(rev, slug), payload)),
    );
    await putBucketJson(bucket, releaseManifestKey(rev), body.manifest);

    const summary: StoredCurrentPointer = {
      rev,
      publishedAt: body.manifest.publishedAt || new Date().toISOString(),
      postCount: body.manifest.items.length,
      ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim().slice(0, 300) } : {}),
    };
    const existingReleases = (await readBucketJson<BlogReleaseSummary[]>(bucket, RELEASES_KEY)) ?? [];
    const nextReleases = [
      summary,
      ...existingReleases.filter((item) => item.rev !== rev),
    ].slice(0, MAX_STORED_RELEASES);

    await Promise.all([
      putBucketJson(bucket, CURRENT_KEY, summary),
      putBucketJson(bucket, RELEASES_KEY, nextReleases),
    ]);

    const revStatus = body.skip_revalidate
      ? { revalidated: false, revalidate_error: null }
      : await triggerConfiguredSiteRevalidate(
          env,
          body.manifest.items.map((item) => item.slug),
          fetchImpl,
        );

    return json({
      ok: true,
      current: summary,
      releases: nextReleases,
      ...revStatus,
    });
  }

  if (method === 'POST' && route === '/api/blog/rollback') {
    const body = await readBoundedJson<{ rev?: string; skip_revalidate?: boolean }>(request, 16 * 1024);
    const rev = typeof body?.rev === 'string' ? body.rev.trim() : '';
    if (!SAFE_REV_RE.test(rev)) {
      return json({ error: 'INVALID_REV' }, 400);
    }
    const manifest = await readBucketJson<PublicBlogReleaseManifest>(bucket, releaseManifestKey(rev));
    if (!manifest) {
      return json({ error: 'RELEASE_NOT_FOUND' }, 404);
    }
    const current: StoredCurrentPointer = {
      rev,
      publishedAt: manifest.publishedAt || new Date().toISOString(),
      postCount: Array.isArray(manifest.items) ? manifest.items.length : 0,
      note: `Rollback to ${rev}`,
    };
    await putBucketJson(bucket, CURRENT_KEY, current);

    const revStatus = body?.skip_revalidate
      ? { revalidated: false, revalidate_error: null }
      : await triggerConfiguredSiteRevalidate(env, [], fetchImpl);

    return json({ ok: true, current, ...revStatus });
  }

  if (method === 'POST' && route === '/api/blog/preview') {
    const body = await readBoundedJson<{
      post?: PublicBlogPostPayload;
      graph?: StoredPreviewRecord['graph'];
      ttlMs?: number;
    }>(request, MAX_PREVIEW_BYTES);
    if (!body?.post || !isValidBlogSlug(body.post.slug)) {
      return json({ error: 'INVALID_PREVIEW_PAYLOAD' }, 400);
    }
    const previewId = randomBytes(12).toString('base64url');
    const token = randomBytes(24).toString('base64url');
    const ttlMs = typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs)
      ? Math.max(60_000, Math.min(24 * 60 * 60 * 1000, Math.round(body.ttlMs)))
      : DEFAULT_PREVIEW_TTL_MS;
    const expiresAt = Date.now() + ttlMs;

    if (!SAFE_PREVIEW_ID_RE.test(previewId)) {
      return json({ error: 'INTERNAL' }, 500);
    }

    const record: StoredPreviewRecord = {
      tokenHash: sha256Hex(token),
      expiresAt,
      post: body.post,
      ...(body.graph ? { graph: body.graph } : {}),
    };
    await putBucketJson(bucket, previewKey(previewId), record);

    const siteUrl = env.UMEDA_BLOG_SITE_URL?.trim().replace(/\/+$/, '');
    let previewUrl: string | undefined;
    if (siteUrl && isSafeHttpUrl(siteUrl)) {
      const params = new URLSearchParams({ id: previewId, token });
      const previewSecret = env.UMEDA_BLOG_PREVIEW_SECRET?.trim();
      if (previewSecret) params.set('secret', previewSecret);
      previewUrl = `${siteUrl}/api/preview?${params.toString()}`;
    }

    return json({ ok: true, previewId, token, expiresAt, ...(previewUrl ? { previewUrl } : {}) });
  }

  if (method === 'POST' && route === '/api/blog/media/upload') {
    const body = await readBoundedJson<{
      data_base64?: string;
      file_name?: string;
      mime_type?: string;
      channel?: string;
      slug?: string;
      alt?: string;
    }>(request, Math.ceil(MAX_IMAGE_UPLOAD_BYTES * 1.4));
    if (!body) {
      return json({ error: 'INVALID_UPLOAD_BODY' }, 400);
    }
    const result = await uploadImageToConfiguredTos(env, body, fetchImpl);
    if (!result.ok) {
      return json({ error: result.error }, result.status);
    }
    return json({ ok: true, media: result.media });
  }

  return json({ error: 'NOT_FOUND' }, 404);
}
