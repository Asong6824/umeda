/**
 * Shared cloud-snapshot restore helpers for Personal Blog Studio and Station Stamps Studio.
 * Zero Electron / Expo / React runtime dependencies — shared across Desktop and Mobile so
 * any device can hydrate its local SQLite workspace (and re-seed CloudVault `umeda-creation`)
 * directly from the published R2 snapshots on the personal Cloudflare Worker.
 */
import {
  extractLeafSlug,
  type BlogEmbed,
  type PublicBlogPostPayload,
  type PublicBlogReleaseManifest,
} from './blogStudio';
import {
  isValidStampRegion,
  makeRouteKey,
  normalizeStationId,
  type PublicStampsReleaseBundle,
  type StampRegion,
} from './stampStudio';
import type { CreationStudioStore } from './creationStore';

export type CloudRestoreFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface CloudRestoreOptions {
  relayBaseUrl: string;
  fetcher: CloudRestoreFetch;
  rev?: string;
  overwriteExisting?: boolean;
  publicReadToken?: string;
}

export interface ImportCloudStampsResult {
  published_rev: string;
  imported_stations: number;
  imported_stamps: number;
  imported_routes: number;
  imported_journeys: number;
  skipped_count: number;
}

export interface ImportCloudBlogResult {
  published_rev: string;
  imported_count: number;
  skipped_count: number;
  imported_trails: number;
  imported_relations: number;
}

const MAX_CONCURRENT_POST_FETCHES = 6;
const SAFE_REV_RE = /^[A-Za-z0-9._-]{1,80}$/;

function buildReadHeaders(publicReadToken?: string): Record<string, string> | undefined {
  const token = publicReadToken?.trim();
  return token ? { 'x-blog-token': token } : undefined;
}

async function runConcurrentMap<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  let hasError = false;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError && nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      try {
        results[idx] = await worker(items[idx]);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  });

  await Promise.all(runners);
  if (hasError) throw firstError;
  return results;
}

/**
 * Restores stations, stamp records, routes, and journeys from a published R2 snapshot
 * (`/api/stamps/public/current`) into the local CreationStudioStore.
 * Because every store upsert marks its Vault path dirty, restoring also feeds `umeda-creation`
 * CloudVault so every other device receives the restored workspace automatically.
 */
export async function importCloudStampsRelease(
  store: CreationStudioStore,
  options: CloudRestoreOptions,
): Promise<ImportCloudStampsResult> {
  const base = options.relayBaseUrl.trim().replace(/\/+$/, '');
  const requestedRev = options.rev?.trim() || '';
  if (requestedRev && !SAFE_REV_RE.test(requestedRev)) {
    throw new Error('无效的云端快照版本号。');
  }
  const query = requestedRev ? `?rev=${encodeURIComponent(requestedRev)}` : '';
  const headers = buildReadHeaders(options.publicReadToken);
  const res = await options.fetcher(`${base}/api/stamps/public/current${query}`, headers ? { headers } : undefined);
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error('云端暂无已发布的车站印章快照。');
    }
    if (res.status === 401) {
      throw new Error('云端印章快照需要读取令牌（public_read_token）。');
    }
    const detail = await res.text().catch(() => '');
    throw new Error(`读取云端印章快照失败（HTTP ${res.status}）${detail ? `: ${detail.slice(0, 120)}` : ''}`);
  }

  const bundle = (await res.json()) as Partial<PublicStampsReleaseBundle>;
  if (!bundle || !Array.isArray(bundle.stations) || !Array.isArray(bundle.stampRecords)) {
    throw new Error('云端印章快照格式无效。');
  }

  const rev = typeof bundle.rev === 'string' && bundle.rev.trim() ? bundle.rev.trim() : requestedRev || 'cloud-current';
  const publishedAt = typeof bundle.publishedAt === 'number' && Number.isFinite(bundle.publishedAt)
    ? bundle.publishedAt
    : Date.now();
  const overwrite = options.overwriteExisting === true;

  const existingState = await store.listStampsState();
  const existingStationIds = new Set(existingState.stations.map((s) => s.id));
  const existingStampIds = new Set(existingState.stamps.map((s) => s.id));
  const existingRouteIds = new Set(existingState.routes.map((r) => r.id));
  const existingJourneyIds = new Set(existingState.journeys.map((j) => j.id));

  // Preserve the bulk placeholder-date warning when restoring the initial imported personalsite snapshot.
  const hasPlaceholderDateBlock =
    bundle.stampRecords.filter((rec) => rec.date?.trim() === '2026/05/25').length >= 3;

  let importedStations = 0;
  let importedStamps = 0;
  let importedRoutes = 0;
  let importedJourneys = 0;
  let skippedCount = 0;

  for (const raw of bundle.stations) {
    const id = normalizeStationId(raw.id ?? '');
    if (!id) continue;
    if (!overwrite && existingStationIds.has(id)) {
      skippedCount += 1;
      continue;
    }
    const region: StampRegion = raw.region && isValidStampRegion(raw.region) ? raw.region : '近畿';
    await store.upsertStation({
      id,
      name: raw.name?.trim() || id,
      line: raw.line?.trim() || '',
      city: raw.city?.trim() || '',
      prefecture: raw.prefecture?.trim() || '',
      region,
      operator: raw.operator?.trim() || undefined,
      address: raw.address?.trim() || undefined,
      lat: typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : undefined,
      lng: typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : undefined,
      stamp_status: raw.stampStatus ?? 'active',
      rail_diagram: raw.railDiagram ?? null,
    });
    importedStations += 1;
  }

  for (const raw of bundle.stampRecords) {
    const id = raw.id?.trim();
    const stationId = normalizeStationId(raw.stationId ?? '');
    if (!id || !stationId) continue;
    if (!overwrite && existingStampIds.has(id)) {
      skippedCount += 1;
      continue;
    }
    const dateStr = raw.date?.trim() || '';
    await store.upsertStamp({
      id,
      station_id: stationId,
      date: dateStr,
      date_placeholder: hasPlaceholderDateBlock && dateStr === '2026/05/25',
      collected_at: raw.collectedAt?.trim() || undefined,
      images: {
        stamp: raw.images?.stamp?.trim() || '',
        ...(raw.images?.station ? { station: raw.images.station.trim() } : {}),
        ...(raw.images?.context ? { context: raw.images.context.trim() } : {}),
        ...(Array.isArray(raw.images?.album) ? { album: raw.images.album } : {}),
      },
      story: typeof raw.story === 'string' ? raw.story : '',
      note: raw.note?.trim() || undefined,
      size: raw.size === 'wide' || raw.size === 'large' ? raw.size : 'square',
      relation_roles: Array.isArray(raw.relationRoles) ? raw.relationRoles : [],
      visit_count: typeof raw.visitCount === 'number' && Number.isFinite(raw.visitCount) ? raw.visitCount : undefined,
      companions: Array.isArray(raw.companions) ? raw.companions : [],
      highlights: Array.isArray(raw.highlights) ? raw.highlights : [],
      linked_post_slugs: Array.isArray(raw.linkedPostSlugs) ? raw.linkedPostSlugs : [],
      memories: Array.isArray(raw.memories) ? raw.memories : [],
      publish_enabled: true,
      published_rev: rev,
      published_at: publishedAt,
    });
    importedStamps += 1;
  }

  for (const raw of Array.isArray(bundle.stationRoutes) ? bundle.stationRoutes : []) {
    const fromId = normalizeStationId(raw.fromStationId ?? '');
    const toId = normalizeStationId(raw.toStationId ?? '');
    if (!fromId || !toId || fromId === toId) continue;
    const routeId = makeRouteKey(fromId, toId, raw.line);
    if (!overwrite && existingRouteIds.has(routeId)) continue;
    await store.upsertStationRoute({
      id: routeId,
      from_station_id: fromId,
      to_station_id: toId,
      route_type: raw.routeType,
      line: raw.line?.trim() || undefined,
      duration: raw.duration?.trim() || undefined,
      label: raw.label?.trim() || undefined,
      geometry: raw.geometry,
    });
    importedRoutes += 1;
  }

  for (const raw of Array.isArray(bundle.journeys) ? bundle.journeys : []) {
    const id = raw.id?.trim();
    const title = raw.title?.trim();
    if (!id || !title) continue;
    if (!overwrite && existingJourneyIds.has(id)) continue;
    await store.upsertStampJourney({
      id,
      title,
      date_range: raw.dateRange?.trim() || '',
      description: raw.description ?? '',
      station_ids: Array.isArray(raw.stationIds) ? raw.stationIds : [],
      linked_post_slugs: Array.isArray(raw.linkedPostSlugs) ? raw.linkedPostSlugs : [],
    });
    importedJourneys += 1;
  }

  return {
    published_rev: rev,
    imported_stations: importedStations,
    imported_stamps: importedStamps,
    imported_routes: importedRoutes,
    imported_journeys: importedJourneys,
    skipped_count: skippedCount,
  };
}

/**
 * Restores published blog articles and content graph from the personal Cloudflare Worker's
 * `/api/blog/public/current` + `/api/blog/public/post` endpoints into CreationStudioStore.
 */
export async function importCloudBlogRelease(
  store: CreationStudioStore,
  options: CloudRestoreOptions,
): Promise<ImportCloudBlogResult> {
  const base = options.relayBaseUrl.trim().replace(/\/+$/, '');
  const requestedRev = options.rev?.trim() || '';
  if (requestedRev && !SAFE_REV_RE.test(requestedRev)) {
    throw new Error('无效的云端快照版本号。');
  }
  const query = requestedRev ? `?rev=${encodeURIComponent(requestedRev)}` : '';
  const headers = buildReadHeaders(options.publicReadToken);
  const manifestRes = await options.fetcher(
    `${base}/api/blog/public/current${query}`,
    headers ? { headers } : undefined,
  );
  if (!manifestRes.ok) {
    if (manifestRes.status === 404) {
      throw new Error('云端暂无已发布的博客快照。');
    }
    if (manifestRes.status === 401) {
      throw new Error('云端博客快照需要读取令牌（public_read_token）。');
    }
    const detail = await manifestRes.text().catch(() => '');
    throw new Error(`读取云端博客快照失败（HTTP ${manifestRes.status}）${detail ? `: ${detail.slice(0, 120)}` : ''}`);
  }

  const manifest = (await manifestRes.json()) as Partial<PublicBlogReleaseManifest>;
  if (!manifest || !Array.isArray(manifest.items) || typeof manifest.rev !== 'string' || !manifest.rev.trim()) {
    throw new Error('云端博客快照清单格式无效。');
  }

  const rev = manifest.rev.trim();
  const parsedPublishedAt = typeof manifest.publishedAt === 'string' ? Date.parse(manifest.publishedAt) : Number.NaN;
  const publishedAtMs = Number.isFinite(parsedPublishedAt) ? parsedPublishedAt : Date.now();
  const overwrite = options.overwriteExisting === true;

  const existingBundles = await store.listArticleBundles(false);
  const existingWorkIds = new Set(existingBundles.map((b) => b.work_id));
  const schema = await store.getBlogSiteSchema();

  const itemsToFetch = manifest.items.filter((item) => {
    const slug = item.slug?.trim();
    if (!slug) return false;
    return overwrite || !existingWorkIds.has(`blog/${slug}`);
  });
  const skippedCount = manifest.items.length - itemsToFetch.length;

  const fetchedPosts = await runConcurrentMap(itemsToFetch, MAX_CONCURRENT_POST_FETCHES, async (item) => {
    const postUrl = `${base}/api/blog/public/post?slug=${encodeURIComponent(item.slug)}&rev=${encodeURIComponent(rev)}`;
    const postRes = await options.fetcher(postUrl, headers ? { headers } : undefined);
    if (!postRes.ok) {
      throw new Error(`拉取文章 ${item.slug} 失败（HTTP ${postRes.status}）`);
    }
    return (await postRes.json()) as PublicBlogPostPayload;
  });

  let importedCount = 0;
  for (const post of fetchedPosts) {
    const slug = post.slug?.trim();
    if (!slug) continue;
    const workId = `blog/${slug}`;
    const fm = post.frontmatter;
    const channel = fm.channel || slug.split('/')[0] || 'tech';
    const column = fm.column || slug.split('/')[1] || 'general';
    const leafSlug = fm.slug || extractLeafSlug(slug);
    const channelName = schema.channels[channel]?.name || channel;

    const embeds: BlogEmbed[] = Array.isArray(post.embeds)
      ? post.embeds.map((embed) => ({
          ...embed,
          updated_at: publishedAtMs,
        }))
      : [];

    await store.upsertWork({
      id: workId,
      kind: 'article',
      series_id: `blog-${channel}`,
      series_title: `个人博客 · ${channelName}`,
      slug: leafSlug,
      title: fm.title || leafSlug,
      summary: fm.excerpt || '',
      stage: 'published',
      tags: Array.isArray(fm.tags) ? fm.tags : [],
    });

    await store.upsertArticleBundle({
      work_id: workId,
      blog_slug: slug,
      frontmatter: {
        ...fm,
        channel,
        column,
      },
      content_md: typeof post.content === 'string' ? post.content : '',
      embeds,
      publish_enabled: true,
      published_rev: rev,
      published_at: publishedAtMs,
    });
    importedCount += 1;
  }

  let importedTrails = 0;
  let importedRelations = 0;
  const manifestGraph = manifest.graph;
  if (manifestGraph && (Array.isArray(manifestGraph.trails) || Array.isArray(manifestGraph.relations))) {
    const existingGraph = await store.getBlogGraph();
    const localGraphEmpty = existingGraph.trails.length === 0 && existingGraph.relations.length === 0;
    const nextTrails = Array.isArray(manifestGraph.trails) ? manifestGraph.trails : [];
    const nextRelations = Array.isArray(manifestGraph.relations) ? manifestGraph.relations : [];
    if ((overwrite || localGraphEmpty) && (nextTrails.length > 0 || nextRelations.length > 0)) {
      await store.updateBlogGraph({ trails: nextTrails, relations: nextRelations });
      importedTrails = nextTrails.length;
      importedRelations = nextRelations.length;
    }
  }

  return {
    published_rev: rev,
    imported_count: importedCount,
    skipped_count: skippedCount,
    imported_trails: importedTrails,
    imported_relations: importedRelations,
  };
}
