import { timingSafeEqual } from 'node:crypto';
import type {
  PublicStampsReleaseBundle,
  StampReleaseSummary,
} from '@umeda/maker-shared/stamp-studio';
import type { RelayEnvironment } from './runtime';
import { uploadImageToConfiguredTos } from './blog';

type VaultBucket = NonNullable<RelayEnvironment['UMEDA_VAULT']>;

const PREFIX = 'public-stamps/';
const CURRENT_KEY = `${PREFIX}current.json`;
const RELEASES_INDEX_KEY = `${PREFIX}releases/index.json`;
const MAX_PUBLISH_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 16 * 1024 * 1024;
const MAX_RELEASE_HISTORY = 40;
const SAFE_REV_RE = /^[A-Za-z0-9._-]{3,80}$/;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8');

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = UTF8_ENCODER.encode(a);
  const bufB = UTF8_ENCODER.encode(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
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

function releaseKey(rev: string): string {
  return `${PREFIX}releases/${rev}.json`;
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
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
    throw new Error('INVALID_STAMPS_KEY');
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

interface StoredStampsPointer {
  rev: string;
  publishedAt: number;
  stationCount: number;
  stampCount: number;
  routeCount: number;
  journeyCount: number;
  note?: string;
}

/**
 * Handles `/api/stamps/*` routes on the personal Cloudflare Worker.
 * All public snapshots live strictly under `public-stamps/` inside R2 (`UMEDA_VAULT`).
 */
export async function handleStampsRequest(
  request: Request,
  env: RelayEnvironment,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const bucket = env.UMEDA_VAULT;
  if (!bucket) {
    return json({ error: 'STAMPS_STORAGE_UNAVAILABLE' }, 503);
  }

  const url = new URL(request.url);
  const route = url.pathname;
  const method = request.method.toUpperCase();

  // -------------------------------------------------------------------------
  // 1. Public read API (consumed by personal website when wired up)
  // -------------------------------------------------------------------------
  if (method === 'GET' && route === '/api/stamps/public/current') {
    if (!authorizePublicRead(request, env)) {
      return json({ error: 'UNAUTHORIZED' }, 401);
    }
    const requestedRev = url.searchParams.get('rev')?.trim() || null;
    let rev = requestedRev;
    if (!rev) {
      const current = await readBucketJson<StoredStampsPointer>(bucket, CURRENT_KEY);
      if (!current?.rev) return json({ error: 'NO_RELEASE' }, 404);
      rev = current.rev;
    }
    if (!SAFE_REV_RE.test(rev)) {
      return json({ error: 'INVALID_REV' }, 400);
    }
    const snapshot = await readBucketJson<PublicStampsReleaseBundle>(bucket, releaseKey(rev));
    if (!snapshot) return json({ error: 'RELEASE_NOT_FOUND' }, 404);
    return json(snapshot, 200, {
      'cache-control': 'public, max-age=30, stale-while-revalidate=300',
    });
  }

  // -------------------------------------------------------------------------
  // 2. Private write / media APIs (open personal relay mode only)
  // -------------------------------------------------------------------------
  if (env.UMEDA_AUTH_MODE !== 'none') {
    return json({ error: 'STAMPS_WRITE_UNAVAILABLE' }, 403);
  }

  if (method === 'GET' && route === '/api/stamps/releases') {
    const history = (await readBucketJson<StampReleaseSummary[]>(bucket, RELEASES_INDEX_KEY)) ?? [];
    const current = await readBucketJson<StoredStampsPointer>(bucket, CURRENT_KEY);
    return json({ current: current ?? null, releases: history });
  }

  if (method === 'POST' && route === '/api/stamps/publish') {
    const body = await readBoundedJson<PublicStampsReleaseBundle & { note?: string }>(request, MAX_PUBLISH_BYTES);
    if (!body || !SAFE_REV_RE.test(body.rev ?? '') || !Array.isArray(body.stations) || !Array.isArray(body.stampRecords)) {
      return json({ error: 'INVALID_STAMPS_RELEASE_BODY' }, 400);
    }

    const rev = body.rev;
    const publishedAt = typeof body.publishedAt === 'number' && Number.isFinite(body.publishedAt)
      ? body.publishedAt
      : Date.now();
    const snapshot: PublicStampsReleaseBundle = {
      schemaVersion: 1,
      rev,
      publishedAt,
      stations: body.stations,
      stampRecords: body.stampRecords,
      stationRoutes: Array.isArray(body.stationRoutes) ? body.stationRoutes : [],
      journeys: Array.isArray(body.journeys) ? body.journeys : [],
    };

    // 1. Write immutable release payload first
    await putBucketJson(bucket, releaseKey(rev), snapshot);

    // 2. Atomically flip current pointer
    const pointer: StoredStampsPointer = {
      rev,
      publishedAt,
      stationCount: snapshot.stations.length,
      stampCount: snapshot.stampRecords.length,
      routeCount: snapshot.stationRoutes.length,
      journeyCount: snapshot.journeys.length,
      ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim().slice(0, 200) } : {}),
    };
    await putBucketJson(bucket, CURRENT_KEY, pointer);

    // 3. Prepend to release history
    const prevHistory = (await readBucketJson<StampReleaseSummary[]>(bucket, RELEASES_INDEX_KEY)) ?? [];
    const nextHistory: StampReleaseSummary[] = [
      pointer,
      ...prevHistory.filter((item) => item.rev !== rev),
    ].slice(0, MAX_RELEASE_HISTORY);
    await putBucketJson(bucket, RELEASES_INDEX_KEY, nextHistory);

    return json({
      ok: true,
      rev,
      stationCount: pointer.stationCount,
      stampCount: pointer.stampCount,
      routeCount: pointer.routeCount,
      journeyCount: pointer.journeyCount,
    });
  }

  if (method === 'POST' && route === '/api/stamps/rollback') {
    const body = await readBoundedJson<{ rev?: string }>(request, 16 * 1024);
    const rev = body?.rev?.trim() ?? '';
    if (!SAFE_REV_RE.test(rev)) {
      return json({ error: 'INVALID_REV' }, 400);
    }
    const snapshot = await readBucketJson<PublicStampsReleaseBundle>(bucket, releaseKey(rev));
    if (!snapshot) {
      return json({ error: 'RELEASE_NOT_FOUND' }, 404);
    }
    const pointer: StoredStampsPointer = {
      rev,
      publishedAt: snapshot.publishedAt,
      stationCount: snapshot.stations.length,
      stampCount: snapshot.stampRecords.length,
      routeCount: snapshot.stationRoutes.length,
      journeyCount: snapshot.journeys.length,
      note: `Rollback to ${rev}`,
    };
    await putBucketJson(bucket, CURRENT_KEY, pointer);
    return json({ ok: true, rev });
  }

  if (method === 'POST' && route === '/api/stamps/media/upload') {
    const body = await readBoundedJson<{
      data_base64?: string;
      file_name?: string;
      mime_type?: string;
      station_id?: string;
      slot?: 'stamp' | 'station' | 'context' | 'album';
      alt?: string;
    }>(request, Math.ceil(MAX_IMAGE_UPLOAD_BYTES * 1.4));
    if (!body) {
      return json({ error: 'INVALID_UPLOAD_BODY' }, 400);
    }
    const stationKey = safePathSegment(body.station_id, 'station');
    const prefix = body.slot === 'stamp'
      ? `life/train/stamp/${stationKey}`
      : `life/train/photos/${stationKey}`;
    const result = await uploadImageToConfiguredTos(
      env,
      {
        data_base64: body.data_base64,
        file_name: body.file_name,
        mime_type: body.mime_type,
        alt: body.alt,
        object_key_prefix: prefix,
      },
      fetchImpl,
    );
    if (!result.ok) {
      return json({ error: result.error }, result.status);
    }
    return json({ ok: true, media: result.media });
  }

  return json({ error: 'NOT_FOUND' }, 404);
}
