import type {
  CreationAsset,
  CreationLocalArtifact,
  CreationMetricSnapshot,
  CreationPublication,
  CreationSettings,
  CreationTemplate,
  CreationWork,
} from './creationStudio';
import type {
  BlogArticleBundle,
  BlogContentGraph,
} from './blogStudio';
import type {
  StampJourney,
  StampRecord,
  StampStation,
  StationRoute,
} from './stampStudio';
import {
  CREATION_BLOG_GRAPH_VAULT_PATH,
  CREATION_SETTINGS_VAULT_PATH,
  CREATION_STAMP_JOURNEYS_VAULT_PATH,
  CREATION_STAMP_ROUTES_VAULT_PATH,
  CreationStudioStore,
  creationArticleVaultPath,
  creationAssetVaultPath,
  creationMetricsVaultPath,
  creationStampVaultPath,
  creationStationVaultPath,
  creationTemplateVaultPath,
  creationWorkVaultPath,
  parseCreationVaultPath,
  type CreationSyncEntityKind,
} from './creationStore';

export const CREATION_SYNC_VAULT_ID = 'umeda-creation';
export const CREATION_SYNC_VAULT_NAME = 'Umeda Creation';

export interface CreationVaultFileMeta {
  path: string;
  revision: number;
  hash: string | null;
  size: number;
  modifiedAt: number;
  deleted: boolean;
}

export interface CreationVaultChangesPage {
  files: CreationVaultFileMeta[];
  cursor: number;
  more: boolean;
}

/** Structural subset of VaultClient from @umeda/device-link (keeps maker-shared dependency-free). */
export interface CreationVaultTransport {
  register(info: { id: string; name: string }): Promise<void>;
  changes(id: string, after?: number): Promise<CreationVaultChangesPage>;
  read(id: string, file: CreationVaultFileMeta): Promise<Uint8Array>;
  write(id: string, path: string, bytes: Uint8Array, baseRevision: number): Promise<CreationVaultFileMeta>;
  remove(id: string, path: string, baseRevision: number): Promise<CreationVaultFileMeta>;
}

export interface CreationWorkBundle {
  work: CreationWork;
  publications: CreationPublication[];
}

export interface SyncCreationVaultPorts {
  scope: string;
  store: CreationStudioStore;
  vault: CreationVaultTransport;
  current: () => boolean;
  changed?: () => void;
  now?: () => number;
  vaultId?: string;
  vaultName?: string;
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function encodeJson(value: unknown): Uint8Array {
  return UTF8_ENCODER.encode(`${JSON.stringify(value, null, 2)}\n`);
}

function decodeJson<T>(bytes: Uint8Array): T {
  return JSON.parse(UTF8_DECODER.decode(bytes)) as T;
}

// ---------------------------------------------------------------------------
// Open-file serializers & parsers (JSON for structured data, YAML+MD for templates)
// ---------------------------------------------------------------------------

export function serializeWorkBundle(bundle: CreationWorkBundle): Uint8Array {
  const cleanArtifacts = bundle.work.artifacts.map(({ exists: _e, ...rest }) => rest);
  const publications = [...bundle.publications].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  return encodeJson({
    schema: 1,
    work: { ...bundle.work, artifacts: cleanArtifacts },
    publications,
  });
}

export function parseWorkBundle(bytes: Uint8Array, fallbackWorkId: string): CreationWorkBundle {
  const raw = decodeJson<{ work?: CreationWork; publications?: CreationPublication[] }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.work || typeof raw.work !== 'object') {
    throw new Error('INVALID_CREATION_WORK_FILE');
  }
  const w = raw.work;
  const workId = typeof w.id === 'string' && w.id.trim() ? w.id.trim() : fallbackWorkId;
  const work: CreationWork = {
    id: workId,
    kind: typeof w.kind === 'string' && w.kind.trim() ? w.kind.trim() : 'video',
    series_id: typeof w.series_id === 'string' ? w.series_id : null,
    series_title: typeof w.series_title === 'string' ? w.series_title : null,
    slug: typeof w.slug === 'string' ? w.slug : null,
    title: typeof w.title === 'string' && w.title.trim() ? w.title : workId,
    summary: typeof w.summary === 'string' ? w.summary : '',
    stage: typeof w.stage === 'string' ? (w.stage as CreationWork['stage']) : 'planned',
    template_id: typeof w.template_id === 'string' ? w.template_id : null,
    previous_template_id: typeof w.previous_template_id === 'string' ? w.previous_template_id : null,
    artifacts: Array.isArray(w.artifacts) ? w.artifacts : [],
    production_meta: w.production_meta && typeof w.production_meta === 'object' ? w.production_meta : {},
    work_project_id: typeof w.work_project_id === 'string' ? w.work_project_id : null,
    work_task_id: typeof w.work_task_id === 'string' ? w.work_task_id : null,
    knowledge_links: Array.isArray(w.knowledge_links) ? w.knowledge_links : [],
    tags: Array.isArray(w.tags) ? w.tags.filter((t): t is string => typeof t === 'string') : [],
    created_at: typeof w.created_at === 'number' && Number.isFinite(w.created_at) ? w.created_at : 0,
    updated_at: typeof w.updated_at === 'number' && Number.isFinite(w.updated_at) ? w.updated_at : 0,
    archived_at: typeof w.archived_at === 'number' && Number.isFinite(w.archived_at) ? w.archived_at : null,
  };
  const publications: CreationPublication[] = Array.isArray(raw.publications)
    ? raw.publications
        .filter((p): p is CreationPublication => !!p && typeof p === 'object' && typeof p.id === 'string' && typeof p.platform === 'string')
        .map((p) => ({
          ...p,
          work_id: workId,
          tags: Array.isArray(p.tags) ? p.tags : [],
          extra: p.extra && typeof p.extra === 'object' ? p.extra : {},
          notes: typeof p.notes === 'string' ? p.notes : '',
          caption: typeof p.caption === 'string' ? p.caption : '',
          platform_title: typeof p.platform_title === 'string' ? p.platform_title : work.title,
        }))
    : [];
  return { work, publications };
}

export function serializeWorkMetrics(workId: string, snapshots: CreationMetricSnapshot[]): Uint8Array {
  const sorted = [...snapshots].sort((a, b) => a.captured_at - b.captured_at || a.id.localeCompare(b.id));
  return encodeJson({
    schema: 1,
    work_id: workId,
    snapshots: sorted,
  });
}

export function parseWorkMetrics(bytes: Uint8Array, fallbackWorkId: string): {
  work_id: string;
  snapshots: CreationMetricSnapshot[];
} {
  const raw = decodeJson<{ work_id?: string; snapshots?: CreationMetricSnapshot[] }>(bytes);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.snapshots)) {
    throw new Error('INVALID_CREATION_METRICS_FILE');
  }
  const workId = typeof raw.work_id === 'string' && raw.work_id.trim() ? raw.work_id.trim() : fallbackWorkId;
  const snapshots = raw.snapshots
    .filter((s): s is CreationMetricSnapshot => !!s && typeof s === 'object' && typeof s.id === 'string' && typeof s.publication_id === 'string')
    .map((s) => ({
      ...s,
      verified_at: typeof s.verified_at === 'number' && Number.isFinite(s.verified_at) ? s.verified_at : null,
      batch_id: typeof s.batch_id === 'string' && s.batch_id.trim() ? s.batch_id : null,
      platform_extra: s.platform_extra && typeof s.platform_extra === 'object' ? s.platform_extra : {},
      source: s.source === 'agent_capture' ? ('agent_capture' as const) : ('manual' as const),
      note: typeof s.note === 'string' ? s.note : '',
    }));
  return { work_id: workId, snapshots };
}

/**
 * Open human-readable Markdown template with YAML 1.2 (JSON-compatible scalar) frontmatter.
 */
export function serializeTemplateMarkdown(template: CreationTemplate): Uint8Array {
  const headerLines = [
    '---',
    `schema: 1`,
    `id: ${JSON.stringify(template.id)}`,
    `kind: ${JSON.stringify(template.kind)}`,
    `series_id: ${JSON.stringify(template.series_id)}`,
    `series_title: ${JSON.stringify(template.series_title)}`,
    `version: ${JSON.stringify(template.version)}`,
    `title: ${JSON.stringify(template.title)}`,
    `summary: ${JSON.stringify(template.summary)}`,
    `parent_template_id: ${JSON.stringify(template.parent_template_id)}`,
    `status: ${JSON.stringify(template.status)}`,
    `tags: ${JSON.stringify(template.tags)}`,
    `knowledge_links: ${JSON.stringify(template.knowledge_links)}`,
    `meta: ${JSON.stringify(template.meta)}`,
    `created_at: ${JSON.stringify(template.created_at)}`,
    `updated_at: ${JSON.stringify(template.updated_at)}`,
    '---',
  ];
  const body = template.content_md ?? '';
  const text = body.length > 0 ? `${headerLines.join('\n')}\n\n${body}` : `${headerLines.join('\n')}\n`;
  return UTF8_ENCODER.encode(text);
}

function parseFrontmatterScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    if (trimmed === 'null' || trimmed === '~') return null;
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    return trimmed;
  }
}

export function parseTemplateMarkdown(bytes: Uint8Array, fallbackTemplateId: string): CreationTemplate {
  const text = UTF8_DECODER.decode(bytes);
  const normalized = text.replace(/\r\n/g, '\n');
  const meta: Record<string, unknown> = {};
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const closeIdx = normalized.indexOf('\n---', 4);
    if (closeIdx !== -1) {
      const fmBlock = normalized.slice(4, closeIdx);
      let after = normalized.slice(closeIdx + 4);
      if (after.startsWith('\n\n')) after = after.slice(2);
      else if (after.startsWith('\n')) after = after.slice(1);
      body = after;

      for (const line of fmBlock.split('\n')) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const key = line.slice(0, colon).trim();
        const val = line.slice(colon + 1);
        if (key) meta[key] = parseFrontmatterScalar(val);
      }
    }
  }

  const id = typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : fallbackTemplateId;
  const rawStatus = meta.status;
  const status: CreationTemplate['status'] =
    rawStatus === 'draft' || rawStatus === 'archived' ? rawStatus : 'active';

  return {
    id,
    kind: typeof meta.kind === 'string' && meta.kind.trim() ? meta.kind.trim() : 'video',
    series_id: typeof meta.series_id === 'string' ? meta.series_id : null,
    series_title: typeof meta.series_title === 'string' ? meta.series_title : null,
    version: typeof meta.version === 'string' && meta.version.trim() ? meta.version.trim() : 'V1',
    title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : id,
    summary: typeof meta.summary === 'string' ? meta.summary : '',
    content_md: body,
    parent_template_id: typeof meta.parent_template_id === 'string' ? meta.parent_template_id : null,
    status,
    tags: Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string') : [],
    knowledge_links: Array.isArray(meta.knowledge_links) ? (meta.knowledge_links as CreationTemplate['knowledge_links']) : [],
    meta: meta.meta && typeof meta.meta === 'object' && !Array.isArray(meta.meta)
      ? (meta.meta as CreationTemplate['meta'])
      : {},
    created_at: typeof meta.created_at === 'number' && Number.isFinite(meta.created_at) ? meta.created_at : 0,
    updated_at: typeof meta.updated_at === 'number' && Number.isFinite(meta.updated_at) ? meta.updated_at : 0,
  };
}

export function serializeAsset(asset: CreationAsset): Uint8Array {
  const { local_exists: _exists, ...clean } = asset;
  return encodeJson({ schema: 1, asset: clean });
}

export function parseAsset(bytes: Uint8Array, fallbackAssetId: string): CreationAsset {
  const raw = decodeJson<{ asset?: CreationAsset }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.asset || typeof raw.asset !== 'object') {
    throw new Error('INVALID_CREATION_ASSET_FILE');
  }
  const a = raw.asset;
  const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : fallbackAssetId;
  return {
    id,
    kind: typeof a.kind === 'string' && a.kind.trim() ? a.kind.trim() : 'template',
    title: typeof a.title === 'string' && a.title.trim() ? a.title.trim() : id,
    description: typeof a.description === 'string' ? a.description : '',
    tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === 'string') : [],
    url: typeof a.url === 'string' ? a.url : null,
    local_path: typeof a.local_path === 'string' ? a.local_path : null,
    device_hint: typeof a.device_hint === 'string' ? a.device_hint : null,
    cloud_ref: a.cloud_ref && typeof a.cloud_ref === 'object' ? a.cloud_ref : null,
    knowledge_links: Array.isArray(a.knowledge_links) ? a.knowledge_links : [],
    meta: a.meta && typeof a.meta === 'object' ? a.meta : {},
    created_at: typeof a.created_at === 'number' && Number.isFinite(a.created_at) ? a.created_at : 0,
    updated_at: typeof a.updated_at === 'number' && Number.isFinite(a.updated_at) ? a.updated_at : 0,
  };
}

export function serializeSettings(settings: CreationSettings, updatedAt: number): Uint8Array {
  return encodeJson({
    schema: 1,
    updated_at: updatedAt,
    settings,
  });
}

export function parseSettings(bytes: Uint8Array): { settings: CreationSettings; updated_at: number } {
  const raw = decodeJson<{ settings?: CreationSettings; updated_at?: number }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.settings || typeof raw.settings !== 'object') {
    throw new Error('INVALID_CREATION_SETTINGS_FILE');
  }
  return {
    settings: {
      default_platforms_by_kind: raw.settings.default_platforms_by_kind ?? {},
    },
    updated_at: typeof raw.updated_at === 'number' && Number.isFinite(raw.updated_at) ? raw.updated_at : 0,
  };
}

export function serializeArticleBundle(bundle: BlogArticleBundle): Uint8Array {
  return encodeJson({ schema: 1, article: bundle });
}

export function parseArticleBundle(bytes: Uint8Array, fallbackWorkId: string): BlogArticleBundle {
  const raw = decodeJson<{ article?: BlogArticleBundle }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.article || typeof raw.article !== 'object') {
    throw new Error('INVALID_CREATION_ARTICLE_FILE');
  }
  const a = raw.article;
  const workId = typeof a.work_id === 'string' && a.work_id.trim() ? a.work_id.trim() : fallbackWorkId;
  return {
    work_id: workId,
    blog_slug: typeof a.blog_slug === 'string' ? a.blog_slug : '',
    frontmatter: a.frontmatter && typeof a.frontmatter === 'object'
      ? {
          title: typeof a.frontmatter.title === 'string' ? a.frontmatter.title : '',
          date: typeof a.frontmatter.date === 'string' ? a.frontmatter.date : '',
          author: typeof a.frontmatter.author === 'string' ? a.frontmatter.author : '阿松',
          tags: Array.isArray(a.frontmatter.tags) ? a.frontmatter.tags.filter((t): t is string => typeof t === 'string') : [],
          excerpt: typeof a.frontmatter.excerpt === 'string' ? a.frontmatter.excerpt : '',
          coverImage: typeof a.frontmatter.coverImage === 'string' ? a.frontmatter.coverImage : '',
          pinned: Boolean(a.frontmatter.pinned),
          hidden: Boolean(a.frontmatter.hidden),
          channel: typeof a.frontmatter.channel === 'string' ? a.frontmatter.channel : 'tech',
          column: typeof a.frontmatter.column === 'string' ? a.frontmatter.column : 'general',
          ...(typeof a.frontmatter.slug === 'string' && a.frontmatter.slug ? { slug: a.frontmatter.slug } : {}),
          ...(typeof a.frontmatter.columnSlug === 'string' && a.frontmatter.columnSlug ? { columnSlug: a.frontmatter.columnSlug } : {}),
          ...(Array.isArray(a.frontmatter.nextReads) ? { nextReads: a.frontmatter.nextReads } : {}),
          ...(a.frontmatter.extra && typeof a.frontmatter.extra === 'object' ? { extra: a.frontmatter.extra } : {}),
        }
      : {
          title: '',
          date: '',
          author: '阿松',
          tags: [],
          excerpt: '',
          coverImage: '',
          pinned: false,
          hidden: false,
          channel: 'tech',
          column: 'general',
        },
    content_md: typeof a.content_md === 'string' ? a.content_md : '',
    embeds: Array.isArray(a.embeds) ? a.embeds : [],
    media_refs: Array.isArray(a.media_refs) ? a.media_refs : [],
    publish_enabled: Boolean(a.publish_enabled),
    published_rev: typeof a.published_rev === 'string' ? a.published_rev : null,
    published_hash: typeof a.published_hash === 'string' ? a.published_hash : null,
    published_at: typeof a.published_at === 'number' && Number.isFinite(a.published_at) ? a.published_at : null,
    updated_at: typeof a.updated_at === 'number' && Number.isFinite(a.updated_at) ? a.updated_at : 0,
  };
}

export function serializeBlogGraph(graph: BlogContentGraph): Uint8Array {
  return encodeJson({ schema: 1, graph });
}

export function parseBlogGraph(bytes: Uint8Array): BlogContentGraph {
  const raw = decodeJson<{ graph?: BlogContentGraph }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.graph || typeof raw.graph !== 'object') {
    throw new Error('INVALID_CREATION_BLOG_GRAPH_FILE');
  }
  return {
    trails: Array.isArray(raw.graph.trails) ? raw.graph.trails : [],
    relations: Array.isArray(raw.graph.relations) ? raw.graph.relations : [],
    updated_at: typeof raw.graph.updated_at === 'number' && Number.isFinite(raw.graph.updated_at) ? raw.graph.updated_at : 0,
  };
}

export function mergeArticleBundles(local: BlogArticleBundle, remote: BlogArticleBundle): BlogArticleBundle {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;
  const mediaByUrl = new Map(loser.media_refs.map((m) => [m.url, m]));
  for (const m of winner.media_refs) mediaByUrl.set(m.url, m);
  const embedById = new Map(loser.embeds.map((e) => [e.id, e]));
  for (const e of winner.embeds) {
    const prev = embedById.get(e.id);
    if (!prev || e.updated_at >= prev.updated_at) embedById.set(e.id, e);
  }
  return {
    ...loser,
    ...winner,
    media_refs: [...mediaByUrl.values()],
    embeds: [...embedById.values()],
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };
}

export function mergeBlogGraphs(local: BlogContentGraph, remote: BlogContentGraph): BlogContentGraph {
  return local.updated_at >= remote.updated_at ? local : remote;
}

// ---------------------------------------------------------------------------
// Deterministic conflict mergers (lossless across Mac + iPhone offline edits)
// ---------------------------------------------------------------------------

function mergeArtifacts(
  older: readonly CreationLocalArtifact[],
  newer: readonly CreationLocalArtifact[],
): CreationLocalArtifact[] {
  const byId = new Map<string, CreationLocalArtifact>();
  for (const art of older) {
    const { exists: _e, ...clean } = art;
    byId.set(clean.id, clean);
  }
  for (const art of newer) {
    const { exists: _e, ...clean } = art;
    const prev = byId.get(clean.id);
    if (!prev) {
      byId.set(clean.id, clean);
    } else {
      byId.set(clean.id, {
        ...prev,
        ...clean,
        path: clean.path || prev.path,
        device_hint: clean.device_hint ?? prev.device_hint ?? null,
        size_bytes: clean.size_bytes ?? prev.size_bytes ?? null,
        duration_sec: clean.duration_sec ?? prev.duration_sec ?? null,
        cloud_ref: clean.cloud_ref ?? prev.cloud_ref ?? null,
      });
    }
  }
  return [...byId.values()];
}

export function mergeWorkBundles(local: CreationWorkBundle, remote: CreationWorkBundle): CreationWorkBundle {
  const localWins = local.work.updated_at >= remote.work.updated_at;
  const winner = localWins ? local.work : remote.work;
  const loser = localWins ? remote.work : local.work;

  const mergedWork: CreationWork = {
    ...loser,
    ...winner,
    artifacts: mergeArtifacts(loser.artifacts, winner.artifacts),
    production_meta: { ...(loser.production_meta ?? {}), ...(winner.production_meta ?? {}) },
    created_at: Math.min(local.work.created_at || remote.work.created_at, remote.work.created_at || local.work.created_at),
    updated_at: Math.max(local.work.updated_at, remote.work.updated_at),
  };

  const pubById = new Map<string, CreationPublication>();
  for (const pub of remote.publications) pubById.set(pub.id, pub);
  for (const pub of local.publications) {
    const existing = pubById.get(pub.id);
    if (!existing || pub.updated_at >= existing.updated_at) {
      pubById.set(pub.id, pub);
    }
  }
  const mergedPublications = [...pubById.values()].sort(
    (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
  );
  return { work: mergedWork, publications: mergedPublications };
}

export function mergeMetricSnapshots(
  local: readonly CreationMetricSnapshot[],
  remote: readonly CreationMetricSnapshot[],
): CreationMetricSnapshot[] {
  const byId = new Map<string, CreationMetricSnapshot>();
  for (const snap of remote) byId.set(snap.id, snap);
  for (const snap of local) {
    const prev = byId.get(snap.id);
    if (!prev) {
      byId.set(snap.id, snap);
    } else {
      const maxVerified = Math.max(prev.verified_at ?? 0, snap.verified_at ?? 0);
      byId.set(snap.id, {
        ...prev,
        ...snap,
        verified_at: maxVerified > 0 ? maxVerified : null,
        batch_id: snap.batch_id ?? prev.batch_id ?? null,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.captured_at - b.captured_at || a.id.localeCompare(b.id));
}

export function mergeTemplates(
  local: CreationTemplate,
  remote: CreationTemplate,
  now: number,
): { merged: CreationTemplate; conflictCopy: CreationTemplate | null } {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;

  const merged: CreationTemplate = {
    ...loser,
    ...winner,
    meta: { ...(loser.meta ?? {}), ...(winner.meta ?? {}) },
    created_at: Math.min(local.created_at || remote.created_at, remote.created_at || local.created_at),
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };

  const loserBody = loser.content_md.trim();
  const winnerBody = winner.content_md.trim();
  if (loserBody.length > 0 && loserBody !== winnerBody) {
    const suffix = Math.max(1, Math.floor(now / 1000)).toString(36);
    const conflictCopy: CreationTemplate = {
      ...loser,
      id: `${loser.id}~conflict-${suffix}`,
      version: `${loser.version}-conflict`,
      title: `${loser.title} (Conflict Copy)`.slice(0, 300),
      parent_template_id: winner.id,
      status: 'draft',
      created_at: now,
      updated_at: now,
    };
    return { merged, conflictCopy };
  }

  return { merged, conflictCopy: null };
}

export function mergeAssets(local: CreationAsset, remote: CreationAsset): CreationAsset {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;
  return {
    ...loser,
    ...winner,
    url: winner.url ?? loser.url ?? null,
    local_path: winner.local_path ?? loser.local_path ?? null,
    device_hint: winner.device_hint ?? loser.device_hint ?? null,
    cloud_ref: winner.cloud_ref ?? loser.cloud_ref ?? null,
    meta: { ...(loser.meta ?? {}), ...(winner.meta ?? {}) },
    created_at: Math.min(local.created_at || remote.created_at, remote.created_at || local.created_at),
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };
}

export function mergeSettings(
  local: { settings: CreationSettings; updated_at: number },
  remote: { settings: CreationSettings; updated_at: number },
): { settings: CreationSettings; updated_at: number } {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;
  return {
    settings: {
      default_platforms_by_kind: {
        ...loser.settings.default_platforms_by_kind,
        ...winner.settings.default_platforms_by_kind,
      },
    },
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };
}

export function serializeStation(station: StampStation): Uint8Array {
  return encodeJson({ schema: 1, station });
}

export function parseStation(bytes: Uint8Array, fallbackId: string): StampStation {
  const raw = decodeJson<{ station?: StampStation }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.station || typeof raw.station !== 'object') {
    throw new Error('INVALID_CREATION_STATION_FILE');
  }
  const s = raw.station;
  return {
    ...s,
    id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : fallbackId,
    name: typeof s.name === 'string' ? s.name : fallbackId,
    line: typeof s.line === 'string' ? s.line : '',
    city: typeof s.city === 'string' ? s.city : '',
    prefecture: typeof s.prefecture === 'string' ? s.prefecture : '',
    region: s.region ?? '近畿',
    updated_at: typeof s.updated_at === 'number' && Number.isFinite(s.updated_at) ? s.updated_at : 0,
  };
}

export function mergeStations(local: StampStation, remote: StampStation): StampStation {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;
  return {
    ...loser,
    ...winner,
    rail_diagram: winner.rail_diagram ?? loser.rail_diagram ?? null,
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };
}

export function serializeStampRecord(stamp: StampRecord): Uint8Array {
  return encodeJson({ schema: 1, stamp });
}

export function parseStampRecord(bytes: Uint8Array, fallbackId: string): StampRecord {
  const raw = decodeJson<{ stamp?: StampRecord }>(bytes);
  if (!raw || typeof raw !== 'object' || !raw.stamp || typeof raw.stamp !== 'object') {
    throw new Error('INVALID_CREATION_STAMP_FILE');
  }
  const s = raw.stamp;
  return {
    ...s,
    id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : fallbackId,
    station_id: typeof s.station_id === 'string' ? s.station_id : '',
    date: typeof s.date === 'string' ? s.date : '',
    images: s.images && typeof s.images === 'object' ? { ...s.images, stamp: s.images.stamp ?? '' } : { stamp: '' },
    story: typeof s.story === 'string' ? s.story : '',
    size: s.size === 'wide' || s.size === 'large' ? s.size : 'square',
    relation_roles: Array.isArray(s.relation_roles) ? s.relation_roles : [],
    linked_post_slugs: Array.isArray(s.linked_post_slugs) ? s.linked_post_slugs : [],
    knowledge_links: Array.isArray(s.knowledge_links) ? s.knowledge_links : [],
    memories: Array.isArray(s.memories) ? s.memories : [],
    publish_enabled: s.publish_enabled !== false,
    published_rev: typeof s.published_rev === 'string' ? s.published_rev : null,
    published_at: typeof s.published_at === 'number' ? s.published_at : null,
    updated_at: typeof s.updated_at === 'number' && Number.isFinite(s.updated_at) ? s.updated_at : 0,
  };
}

export function mergeStampRecords(local: StampRecord, remote: StampRecord): StampRecord {
  const localWins = local.updated_at >= remote.updated_at;
  const winner = localWins ? local : remote;
  const loser = localWins ? remote : local;
  const memMap = new Map(loser.memories.map((m) => [m.id, m]));
  for (const m of winner.memories) memMap.set(m.id, m);
  return {
    ...loser,
    ...winner,
    relation_roles: [...new Set([...loser.relation_roles, ...winner.relation_roles])],
    linked_post_slugs: [...new Set([...loser.linked_post_slugs, ...winner.linked_post_slugs])],
    memories: [...memMap.values()],
    updated_at: Math.max(local.updated_at, remote.updated_at),
  };
}

export function serializeStationRoutes(routes: StationRoute[], updated_at: number): Uint8Array {
  return encodeJson({ schema: 1, updated_at, routes });
}

export function parseStationRoutes(bytes: Uint8Array): { routes: StationRoute[]; updated_at: number } {
  const raw = decodeJson<{ routes?: StationRoute[]; updated_at?: number }>(bytes);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.routes)) {
    throw new Error('INVALID_CREATION_STAMP_ROUTES_FILE');
  }
  return {
    routes: raw.routes.filter((r): r is StationRoute => !!r && typeof r === 'object' && typeof r.id === 'string'),
    updated_at: typeof raw.updated_at === 'number' && Number.isFinite(raw.updated_at) ? raw.updated_at : 0,
  };
}

export function mergeStationRoutes(
  local: { routes: StationRoute[]; updated_at: number },
  remote: { routes: StationRoute[]; updated_at: number },
): StationRoute[] {
  const byId = new Map<string, StationRoute>();
  for (const r of remote.routes) byId.set(r.id, r);
  for (const r of local.routes) {
    const prev = byId.get(r.id);
    if (!prev || r.updated_at >= prev.updated_at) byId.set(r.id, r);
  }
  return [...byId.values()];
}

export function serializeStampJourneys(journeys: StampJourney[], updated_at: number): Uint8Array {
  return encodeJson({ schema: 1, updated_at, journeys });
}

export function parseStampJourneys(bytes: Uint8Array): { journeys: StampJourney[]; updated_at: number } {
  const raw = decodeJson<{ journeys?: StampJourney[]; updated_at?: number }>(bytes);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.journeys)) {
    throw new Error('INVALID_CREATION_STAMP_JOURNEYS_FILE');
  }
  return {
    journeys: raw.journeys.filter((j): j is StampJourney => !!j && typeof j === 'object' && typeof j.id === 'string'),
    updated_at: typeof raw.updated_at === 'number' && Number.isFinite(raw.updated_at) ? raw.updated_at : 0,
  };
}

export function mergeStampJourneys(
  local: { journeys: StampJourney[]; updated_at: number },
  remote: { journeys: StampJourney[]; updated_at: number },
): StampJourney[] {
  const byId = new Map<string, StampJourney>();
  for (const j of remote.journeys) byId.set(j.id, j);
  for (const j of local.journeys) {
    const prev = byId.get(j.id);
    if (!prev || j.updated_at >= prev.updated_at) byId.set(j.id, j);
  }
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// Bounded Pull -> Apply -> Push sync engine
// ---------------------------------------------------------------------------

const MAX_PULL_PAGES_PER_CYCLE = 4;
const MAX_PUSH_FILES_PER_CYCLE = 30;
const MAX_CONCURRENT_VAULT_IO = 6;
const PULL_PREFETCH_BATCH_SIZE = 18;

async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  current: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError && current() && nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      try {
        await worker(items[idx]);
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
}

const APPLY_PRIORITY: Record<CreationSyncEntityKind, number> = {
  settings: 0,
  template: 1,
  asset: 2,
  work: 3,
  article: 4,
  blog_graph: 5,
  station: 6,
  stamp: 7,
  stamp_routes: 8,
  stamp_journeys: 9,
  metrics: 10,
};

const SUPPORTED_ENTITY_KINDS = (Object.keys(APPLY_PRIORITY) as CreationSyncEntityKind[]).sort();
const SUPPORTED_ENTITY_KINDS_SIGNATURE = SUPPORTED_ENTITY_KINDS.join(',');
const SYNC_META_SUPPORTED_KINDS_KEY = 'supported_entity_kinds';

function hasNewlySupportedEntityKinds(savedSignature: string | null): boolean {
  if (!savedSignature) return true;
  const saved = new Set(savedSignature.split(',').filter(Boolean));
  return SUPPORTED_ENTITY_KINDS.some((kind) => !saved.has(kind));
}

function httpStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

/**
 * Runs one bounded pull + push synchronization cycle for Creation Studio against
 * the dedicated CloudVault (`umeda-creation`). Returns `true` when more remote
 * pages or local dirty files remain so the caller's sync loop can continue promptly.
 */
export async function syncCreationVault(ports: SyncCreationVaultPorts): Promise<boolean> {
  const { store, vault, scope, current } = ports;
  const vaultId = ports.vaultId ?? CREATION_SYNC_VAULT_ID;
  const vaultName = ports.vaultName ?? CREATION_SYNC_VAULT_NAME;
  const now = ports.now ?? (() => Date.now());

  if (!current()) return false;
  await store.ready();
  if (!current()) return false;

  const savedScope = await store.getSyncMeta('scope');
  if (savedScope !== scope) {
    await store.resetSyncScope(scope);
  }
  await store.seedUnsyncedLocalEntities();
  if (!current()) return false;

  try {
    const registeredScope = await store.getSyncMeta('vault_registered_scope');
    if (registeredScope !== scope) {
      await vault.register({ id: vaultId, name: vaultName });
      if (!current()) return false;
      await store.setSyncMeta('vault_registered_scope', scope);
    }

    let cursor = Number((await store.getSyncMeta('cursor')) ?? '0');
    if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0;

    const savedSupportedKinds = await store.getSyncMeta(SYNC_META_SUPPORTED_KINDS_KEY);
    if (savedSupportedKinds !== SUPPORTED_ENTITY_KINDS_SIGNATURE) {
      // Older clients silently ignore unknown vault paths while still advancing `cursor`.
      // When an upgraded client recognizes additional entity kinds, rewind `cursor` to 0
      // before persisting the new capability signature so interrupted backfills resume safely.
      // Existing `creation_sync_files` rows remain intact so unchanged files skip reads.
      if (cursor > 0 && hasNewlySupportedEntityKinds(savedSupportedKinds)) {
        cursor = 0;
        await store.setSyncMeta('cursor', '0');
        if (!current()) return false;
      }
      await store.setSyncMeta(SYNC_META_SUPPORTED_KINDS_KEY, SUPPORTED_ENTITY_KINDS_SIGNATURE);
      if (!current()) return false;
    }

    let anyLocalVisibleChange = false;
    let morePull = false;

    // 1. Bounded Pull Phase
    for (let pageIdx = 0; pageIdx < MAX_PULL_PAGES_PER_CYCLE; pageIdx += 1) {
      if (!current()) return false;
      const page = await vault.changes(vaultId, cursor);
      if (!current()) return false;

      const parsedEntries = page.files
        .map((file) => ({ file, parsed: parseCreationVaultPath(file.path) }))
        .filter((item): item is { file: CreationVaultFileMeta; parsed: NonNullable<ReturnType<typeof parseCreationVaultPath>> } => item.parsed !== null)
        .sort((a, b) => APPLY_PRIORITY[a.parsed.entityKind] - APPLY_PRIORITY[b.parsed.entityKind] || a.file.revision - b.file.revision);

      const pendingPulls: Array<{
        file: CreationVaultFileMeta;
        parsed: NonNullable<ReturnType<typeof parseCreationVaultPath>>;
        localDirty: boolean;
      }> = [];

      for (const { file, parsed } of parsedEntries) {
        if (!current()) return false;
        const localSync = await store.getSyncFile(file.path);

        // Already incorporated this exact remote revision (either cleanly or as the base of a
        // pending local edit/delete) -> zero-bandwidth skip so cursor rewinds neither re-download
        // unchanged files nor misclassify pending local edits/deletes as conflicts.
        const alreadyAtRemoteRevision =
          localSync !== null
          && localSync.remote_revision === file.revision
          && (
            localSync.dirty === 0
              ? localSync.deleted === (file.deleted ? 1 : 0) && (file.deleted || localSync.remote_hash === file.hash)
              : file.deleted
                ? localSync.remote_hash === null
                : localSync.remote_hash === file.hash
          );
        if (alreadyAtRemoteRevision) {
          continue;
        }
        pendingPulls.push({ file, parsed, localDirty: localSync?.dirty === 1 });
      }

      // Prefetch file bytes in bounded concurrent chunks, then apply in deterministic priority order.
      for (let offset = 0; offset < pendingPulls.length; offset += PULL_PREFETCH_BATCH_SIZE) {
        if (!current()) return false;
        const chunk = pendingPulls.slice(offset, offset + PULL_PREFETCH_BATCH_SIZE);
        const prefetched = new Map<string, Uint8Array>();
        const toRead = chunk.filter((entry) => !entry.file.deleted);
        await runBounded(toRead, MAX_CONCURRENT_VAULT_IO, current, async ({ file }) => {
          const bytes = await vault.read(vaultId, file);
          prefetched.set(`${file.path}@${file.revision}`, bytes);
        });
        if (!current()) return false;
        for (const { file, parsed, localDirty } of chunk) {
          if (!current()) return false;
          const bytes = file.deleted ? undefined : prefetched.get(`${file.path}@${file.revision}`);
          const applied = await applyPulledFile(store, vault, vaultId, file, parsed, localDirty, now, bytes);
          if (applied) anyLocalVisibleChange = true;
        }
      }

      if (page.cursor > cursor) {
        cursor = page.cursor;
        await store.setSyncMeta('cursor', String(cursor));
      }
      morePull = page.more;
      if (!morePull) break;
    }

    // 2. Bounded Push Phase (concurrent uploads on distinct paths; cursor advances contiguously)
    let morePush = false;
    if (!morePull && current()) {
      const dirtyFiles = await store.listDirtySyncFiles(MAX_PUSH_FILES_PER_CYCLE + 1);
      if (dirtyFiles.length > MAX_PUSH_FILES_PER_CYCLE) {
        morePush = true;
      }
      const batch = dirtyFiles.slice(0, MAX_PUSH_FILES_PER_CYCLE);
      const pushedRevisions = new Set<number>();

      try {
        await runBounded(batch, MAX_CONCURRENT_VAULT_IO, current, async (row) => {
          const pushed = await pushDirtyFile(store, vault, vaultId, row, current);
          if (pushed.conflictNeedsPull) {
            morePull = true;
            return;
          }
          if (pushed.receipt) {
            pushedRevisions.add(pushed.receipt.revision);
          }
        });
      } finally {
        if (current() && pushedRevisions.size > 0) {
          let nextCursor = cursor;
          while (pushedRevisions.has(nextCursor + 1)) {
            nextCursor += 1;
          }
          if (nextCursor > cursor) {
            cursor = nextCursor;
            await store.setSyncMeta('cursor', String(cursor));
          }
        }
      }
    }

    if (!current()) return false;
    await store.setSyncMeta('last_synced_at', String(now()));
    await store.setSyncMeta('last_error', '');
    if (anyLocalVisibleChange) {
      ports.changed?.();
    }
    return morePull || morePush;
  } catch (error) {
    if (current()) {
      const message = error instanceof Error ? error.message : String(error);
      await store.setSyncMeta('last_error', message.slice(0, 300)).catch(() => undefined);
    }
    throw error;
  }
}

async function applyPulledFile(
  store: CreationStudioStore,
  vault: CreationVaultTransport,
  vaultId: string,
  file: CreationVaultFileMeta,
  parsed: { entityKind: CreationSyncEntityKind; entityId: string },
  localDirty: boolean,
  now: () => number,
  prefetchedBytes?: Uint8Array,
): Promise<boolean> {
  const { entityKind, entityId } = parsed;

  if (file.deleted) {
    if (localDirty) {
      // Local edit on a remotely deleted file: re-base onto the deletion revision so push revives it if still locally alive.
      const row = await store.getSyncFile(file.path);
      if (row && row.deleted === 1) {
        await store.markSyncFileClean(file.path, entityKind, entityId, file.revision, null, true);
        return false;
      }
      await rebaseDirtyRevision(store, entityKind, entityId, file.path, file.revision);
      return false;
    }
    switch (entityKind) {
      case 'work':
        await store.applyRemoteDeleteWork(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'metrics':
        await store.applyRemoteDeleteMetrics(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'template':
        await store.applyRemoteDeleteTemplate(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'asset':
        await store.applyRemoteDeleteAsset(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'settings':
        await store.markSyncFileClean(file.path, 'settings', 'settings', file.revision, null, true);
        return false;
      case 'article':
        await store.applyRemoteDeleteArticleBundle(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'blog_graph':
        await store.markSyncFileClean(file.path, 'blog_graph', 'default', file.revision, null, true);
        return false;
      case 'station':
        await store.applyRemoteDeleteStation(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'stamp':
        await store.applyRemoteDeleteStamp(entityId, { path: file.path, remoteRevision: file.revision });
        return true;
      case 'stamp_routes':
        await store.markSyncFileClean(file.path, 'stamp_routes', 'default', file.revision, null, true);
        return false;
      case 'stamp_journeys':
        await store.markSyncFileClean(file.path, 'stamp_journeys', 'default', file.revision, null, true);
        return false;
    }
  }

  const bytes = prefetchedBytes ?? (await vault.read(vaultId, file));
  const syncClean = { path: file.path, remoteRevision: file.revision, remoteHash: file.hash, dirty: false };
  const syncMergedDirty = { path: file.path, remoteRevision: file.revision, remoteHash: file.hash, dirty: true };

  switch (entityKind) {
    case 'work': {
      const remoteBundle = parseWorkBundle(bytes, entityId);
      if (localDirty) {
        const localBundle = await store.exportWorkBundle(entityId);
        if (localBundle) {
          const merged = mergeWorkBundles(localBundle, remoteBundle);
          await store.applyRemoteWorkBundle(merged.work, merged.publications, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteWorkBundle(remoteBundle.work, remoteBundle.publications, syncClean);
      return true;
    }
    case 'metrics': {
      const remoteMetrics = parseWorkMetrics(bytes, entityId);
      if (localDirty) {
        const localSnaps = await store.exportWorkMetrics(entityId);
        const merged = mergeMetricSnapshots(localSnaps, remoteMetrics.snapshots);
        await store.applyRemoteMetrics(entityId, merged, syncMergedDirty);
        return true;
      }
      await store.applyRemoteMetrics(entityId, remoteMetrics.snapshots, syncClean);
      return true;
    }
    case 'template': {
      const remoteTpl = parseTemplateMarkdown(bytes, entityId);
      if (localDirty) {
        const localTpl = await store.exportTemplate(entityId);
        if (localTpl) {
          const { merged, conflictCopy } = mergeTemplates(localTpl, remoteTpl, now());
          await store.applyRemoteTemplate(merged, syncMergedDirty);
          if (conflictCopy) {
            await store.upsertTemplate(conflictCopy);
          }
          return true;
        }
      }
      await store.applyRemoteTemplate(remoteTpl, syncClean);
      return true;
    }
    case 'asset': {
      const remoteAsset = parseAsset(bytes, entityId);
      if (localDirty) {
        const localAsset = await store.exportAsset(entityId);
        if (localAsset) {
          const merged = mergeAssets(localAsset, remoteAsset);
          await store.applyRemoteAsset(merged, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteAsset(remoteAsset, syncClean);
      return true;
    }
    case 'settings': {
      const remoteSettings = parseSettings(bytes);
      if (localDirty) {
        const localSettings = await store.exportSettings();
        const merged = mergeSettings(localSettings, remoteSettings);
        await store.applyRemoteSettings(merged.settings, merged.updated_at, syncMergedDirty);
        return true;
      }
      await store.applyRemoteSettings(remoteSettings.settings, remoteSettings.updated_at, syncClean);
      return true;
    }
    case 'article': {
      const remoteBundle = parseArticleBundle(bytes, entityId);
      if (localDirty) {
        const localBundle = await store.exportArticleBundle(entityId);
        if (localBundle) {
          const merged = mergeArticleBundles(localBundle, remoteBundle);
          await store.applyRemoteArticleBundle(merged, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteArticleBundle(remoteBundle, syncClean);
      return true;
    }
    case 'blog_graph': {
      const remoteGraph = parseBlogGraph(bytes);
      if (localDirty) {
        const localGraph = await store.exportBlogGraph();
        if (localGraph) {
          const merged = mergeBlogGraphs(localGraph, remoteGraph);
          await store.applyRemoteBlogGraph(merged, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteBlogGraph(remoteGraph, syncClean);
      return true;
    }
    case 'station': {
      const remoteStation = parseStation(bytes, entityId);
      if (localDirty) {
        const localStation = await store.exportStation(entityId);
        if (localStation) {
          const merged = mergeStations(localStation, remoteStation);
          await store.applyRemoteStation(merged, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteStation(remoteStation, syncClean);
      return true;
    }
    case 'stamp': {
      const remoteStamp = parseStampRecord(bytes, entityId);
      if (localDirty) {
        const localStamp = await store.exportStamp(entityId);
        if (localStamp) {
          const merged = mergeStampRecords(localStamp, remoteStamp);
          await store.applyRemoteStamp(merged, syncMergedDirty);
          return true;
        }
      }
      await store.applyRemoteStamp(remoteStamp, syncClean);
      return true;
    }
    case 'stamp_routes': {
      const remoteRoutes = parseStationRoutes(bytes);
      if (localDirty) {
        const localRoutes = await store.exportStationRoutes();
        const merged = mergeStationRoutes(localRoutes, remoteRoutes);
        await store.applyRemoteStationRoutes(merged, syncMergedDirty);
        return true;
      }
      await store.applyRemoteStationRoutes(remoteRoutes.routes, syncClean);
      return true;
    }
    case 'stamp_journeys': {
      const remoteJourneys = parseStampJourneys(bytes);
      if (localDirty) {
        const localJourneys = await store.exportStampJourneys();
        const merged = mergeStampJourneys(localJourneys, remoteJourneys);
        await store.applyRemoteStampJourneys(merged, syncMergedDirty);
        return true;
      }
      await store.applyRemoteStampJourneys(remoteJourneys.journeys, syncClean);
      return true;
    }
  }
}

async function rebaseDirtyRevision(
  store: CreationStudioStore,
  entityKind: CreationSyncEntityKind,
  entityId: string,
  vaultPath: string,
  remoteRevision: number,
): Promise<void> {
  // Update remote_revision while preserving dirty = 1 so next push uses the latest baseRevision.
  switch (entityKind) {
    case 'work': {
      const bundle = await store.exportWorkBundle(entityId);
      if (bundle) {
        await store.applyRemoteWorkBundle(bundle.work, bundle.publications, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'metrics': {
      const snaps = await store.exportWorkMetrics(entityId);
      await store.applyRemoteMetrics(entityId, snaps, {
        path: vaultPath,
        remoteRevision,
        remoteHash: null,
        dirty: true,
      });
      return;
    }
    case 'template': {
      const tpl = await store.exportTemplate(entityId);
      if (tpl) {
        await store.applyRemoteTemplate(tpl, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'asset': {
      const asset = await store.exportAsset(entityId);
      if (asset) {
        await store.applyRemoteAsset(asset, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'settings': {
      const settings = await store.exportSettings();
      await store.applyRemoteSettings(settings.settings, settings.updated_at, {
        path: vaultPath,
        remoteRevision,
        remoteHash: null,
        dirty: true,
      });
      return;
    }
    case 'article': {
      const article = await store.exportArticleBundle(entityId);
      if (article) {
        await store.applyRemoteArticleBundle(article, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'blog_graph': {
      const graph = await store.exportBlogGraph();
      if (graph) {
        await store.applyRemoteBlogGraph(graph, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'station': {
      const st = await store.exportStation(entityId);
      if (st) {
        await store.applyRemoteStation(st, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'stamp': {
      const rec = await store.exportStamp(entityId);
      if (rec) {
        await store.applyRemoteStamp(rec, {
          path: vaultPath,
          remoteRevision,
          remoteHash: null,
          dirty: true,
        });
      }
      return;
    }
    case 'stamp_routes': {
      const { routes } = await store.exportStationRoutes();
      await store.applyRemoteStationRoutes(routes, {
        path: vaultPath,
        remoteRevision,
        remoteHash: null,
        dirty: true,
      });
      return;
    }
    case 'stamp_journeys': {
      const { journeys } = await store.exportStampJourneys();
      await store.applyRemoteStampJourneys(journeys, {
        path: vaultPath,
        remoteRevision,
        remoteHash: null,
        dirty: true,
      });
      return;
    }
  }
}

async function serializeLocalEntityForPath(
  store: CreationStudioStore,
  entityKind: CreationSyncEntityKind,
  entityId: string,
): Promise<Uint8Array | null> {
  switch (entityKind) {
    case 'work': {
      const bundle = await store.exportWorkBundle(entityId);
      return bundle ? serializeWorkBundle(bundle) : null;
    }
    case 'metrics': {
      const snaps = await store.exportWorkMetrics(entityId);
      return serializeWorkMetrics(entityId, snaps);
    }
    case 'template': {
      const tpl = await store.exportTemplate(entityId);
      return tpl ? serializeTemplateMarkdown(tpl) : null;
    }
    case 'asset': {
      const asset = await store.exportAsset(entityId);
      return asset ? serializeAsset(asset) : null;
    }
    case 'settings': {
      const { settings, updated_at } = await store.exportSettings();
      return serializeSettings(settings, updated_at);
    }
    case 'article': {
      const article = await store.exportArticleBundle(entityId);
      return article ? serializeArticleBundle(article) : null;
    }
    case 'blog_graph': {
      const graph = await store.exportBlogGraph();
      return graph ? serializeBlogGraph(graph) : null;
    }
    case 'station': {
      const st = await store.exportStation(entityId);
      return st ? serializeStation(st) : null;
    }
    case 'stamp': {
      const rec = await store.exportStamp(entityId);
      return rec ? serializeStampRecord(rec) : null;
    }
    case 'stamp_routes': {
      const { routes, updated_at } = await store.exportStationRoutes();
      return serializeStationRoutes(routes, updated_at);
    }
    case 'stamp_journeys': {
      const { journeys, updated_at } = await store.exportStampJourneys();
      return serializeStampJourneys(journeys, updated_at);
    }
  }
}

async function pushDirtyFile(
  store: CreationStudioStore,
  vault: CreationVaultTransport,
  vaultId: string,
  row: {
    path: string;
    entity_kind: CreationSyncEntityKind;
    entity_id: string;
    remote_revision: number;
    deleted: number;
  },
  current: () => boolean,
): Promise<{ receipt?: CreationVaultFileMeta; conflictNeedsPull?: boolean }> {
  if (row.deleted === 1) {
    if (row.remote_revision <= 0) {
      await store.markSyncFileClean(row.path, row.entity_kind, row.entity_id, 0, null, true);
      return {};
    }
    try {
      const receipt = await vault.remove(vaultId, row.path, row.remote_revision);
      if (!current()) return {};
      await store.markSyncFileClean(row.path, row.entity_kind, row.entity_id, receipt.revision, null, true);
      return { receipt };
    } catch (error) {
      const status = httpStatus(error);
      if (status === 404 || status === 410) {
        if (current()) {
          await store.markSyncFileClean(row.path, row.entity_kind, row.entity_id, row.remote_revision, null, true);
        }
        return {};
      }
      if (status === 409) {
        return { conflictNeedsPull: true };
      }
      throw error;
    }
  }

  const bytes = await serializeLocalEntityForPath(store, row.entity_kind, row.entity_id);
  if (!bytes) {
    // Entity was removed locally without a remote copy -> clean up dirty marker
    await store.markSyncFileClean(row.path, row.entity_kind, row.entity_id, row.remote_revision, null, true);
    return {};
  }

  try {
    const receipt = await vault.write(vaultId, row.path, bytes, row.remote_revision);
    if (!current()) return {};
    await store.markSyncFileClean(row.path, row.entity_kind, row.entity_id, receipt.revision, receipt.hash, false);
    return { receipt };
  } catch (error) {
    if (httpStatus(error) === 409) {
      // Another device wrote a newer revision since our last pull; let the next cycle pull + merge cleanly.
      return { conflictNeedsPull: true };
    }
    throw error;
  }
}

export {
  CREATION_BLOG_GRAPH_VAULT_PATH,
  CREATION_SETTINGS_VAULT_PATH,
  CREATION_STAMP_JOURNEYS_VAULT_PATH,
  CREATION_STAMP_ROUTES_VAULT_PATH,
  creationArticleVaultPath,
  creationAssetVaultPath,
  creationMetricsVaultPath,
  creationStampVaultPath,
  creationStationVaultPath,
  creationTemplateVaultPath,
  creationWorkVaultPath,
  parseCreationVaultPath,
};
