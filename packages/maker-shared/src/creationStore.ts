import {
  computeEngagementRate,
  computeHoursSincePublish,
  CREATION_ARTIFACT_ROLES,
  DEFAULT_CREATION_PLATFORMS_BY_KIND,
  resolveWindowSnapshot,
  type CreationArtifactRole,
  type CreationAsset,
  type CreationGrowthPoint,
  type CreationLocalArtifact,
  type CreationLocalArtifactInput,
  type CreationMetricComparisonRow,
  type CreationMetricSnapshot,
  type CreationOverviewStats,
  type CreationPickedLocalFile,
  type CreationProductionMeta,
  type CreationPublication,
  type CreationPublicationWithLatest,
  type CreationRecordMetricEntry,
  type CreationRequest,
  type CreationResponse,
  type CreationSettings,
  type CreationStage,
  type CreationSyncStatus,
  type CreationTemplate,
  type CreationTemplateStatus,
  type CreationUpsertAssetInput,
  type CreationUpsertPublicationInput,
  type CreationUpsertTemplateInput,
  type CreationUpsertWorkInput,
  type CreationWindowMatchKind,
  type CreationWork,
  type CreationWorkDetail,
  type CreationWorkWithPublications,
} from './creationStudio';
import type { WorkKnowledgeLink } from './workManagement';
import {
  DEFAULT_BLOG_SITE_SCHEMA,
  computeCanonicalBlogSlug,
  extractLeafSlug,
  normalizeNextReads,
  validateBlogArticle,
  validateBlogRelease,
  type BlogArticleBundle,
  type BlogArticleBundleInput,
  type BlogContentGraph,
  type BlogEmbed,
  type BlogFrontmatter,
  type BlogMediaRef,
  type BlogSiteSchema,
} from './blogStudio';
import {
  isValidStampRegion,
  makeRouteKey,
  nextStampCollectionId,
  normalizeStationId,
  validateStampsRelease,
  type StampImages,
  type StampJourney,
  type StampJourneyInput,
  type StampMemoryEntry,
  type StampRecord,
  type StampRecordInput,
  type StampRegion,
  type StampRouteType,
  type StampStation,
  type StampStationInput,
  type StampStudioState,
  type StationRailDiagram,
  type StationRoute,
  type StationRouteInput,
  type StationStampStatus,
} from './stampStudio';

export class CreationStudioError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface CreationLocalStat {
  exists: boolean;
  isDirectory: boolean;
  sizeBytes: number | null;
}

export interface CreationSqlResult {
  ok: boolean;
  code?: string;
  message?: string;
  rows?: unknown[];
}

export interface CreationSqlPort {
  open(dbPath: string): Promise<CreationSqlResult>;
  exec(dbPath: string, sql: string, params?: unknown[]): Promise<CreationSqlResult>;
  batch(dbPath: string, statements: Array<{ sql: string; params?: unknown[] }>): Promise<CreationSqlResult>;
  migrate(
    dbPath: string,
    targetVersion: number,
    steps: Array<{ toVersion: number; sql: string[] }>,
  ): Promise<CreationSqlResult>;
}

export interface CreationStudioStoreDeps {
  databasePath: string;
  sql: CreationSqlPort;
  ensureParentDir?: () => Promise<void>;
  randomId?: () => string;
  now?: () => number;
  deviceHint?: () => string;
  statLocalPath?: (targetPath: string) => Promise<CreationLocalStat>;
  readImagePreview?: (targetPath: string) => Promise<string | null>;
  pickLocalFile?: (mode: 'file' | 'directory') => Promise<CreationPickedLocalFile | null>;
  openLocalPath?: (absPath: string, reveal: boolean) => Promise<boolean>;
}

export type CreationSyncEntityKind =
  | 'work'
  | 'metrics'
  | 'template'
  | 'asset'
  | 'settings'
  | 'article'
  | 'blog_graph'
  | 'station'
  | 'stamp'
  | 'stamp_routes'
  | 'stamp_journeys';

export interface CreationSyncFileRow {
  path: string;
  entity_kind: CreationSyncEntityKind;
  entity_id: string;
  remote_revision: number;
  remote_hash: string | null;
  dirty: number;
  deleted: number;
  updated_at: number;
}

export const CREATION_STUDIO_SCHEMA_VERSION = 8;

export const CREATION_STUDIO_SCHEMA: Array<{ toVersion: number; sql: string[] }> = [
  {
    toVersion: 1,
    sql: [
      `CREATE TABLE IF NOT EXISTS creation_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS creation_works (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        series_id TEXT,
        series_title TEXT,
        slug TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        stage TEXT NOT NULL DEFAULT 'planned',
        source_json TEXT NOT NULL DEFAULT '{}',
        work_project_id TEXT,
        work_task_id TEXT,
        knowledge_links_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived_at INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_works_kind_series ON creation_works(kind, series_id, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS creation_publications (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned',
        platform_title TEXT NOT NULL DEFAULT '',
        caption TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        cover_variant TEXT,
        collection_name TEXT,
        platform_item_id TEXT,
        platform_url TEXT,
        account_name TEXT,
        published_at INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        extra_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_pubs_work ON creation_publications(work_id, platform)`,
      `CREATE INDEX IF NOT EXISTS idx_creation_pubs_platform_item ON creation_publications(platform, platform_item_id)`,
      `CREATE TABLE IF NOT EXISTS creation_metric_snapshots (
        id TEXT PRIMARY KEY,
        publication_id TEXT NOT NULL,
        captured_at INTEGER NOT NULL,
        hours_since_publish REAL,
        views INTEGER,
        likes INTEGER,
        comments INTEGER,
        favorites INTEGER,
        shares INTEGER,
        new_followers INTEGER,
        completion_rate REAL,
        avg_watch_sec REAL,
        ctr REAL,
        platform_extra_json TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT 'manual',
        note TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_metrics_pub_time ON creation_metric_snapshots(publication_id, captured_at DESC)`,
    ],
  },
  {
    toVersion: 2,
    sql: [
      `ALTER TABLE creation_works ADD COLUMN artifacts_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE creation_works ADD COLUMN production_meta_json TEXT NOT NULL DEFAULT '{}'`,
      `CREATE TABLE IF NOT EXISTS creation_assets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        local_path TEXT,
        device_hint TEXT,
        knowledge_links_json TEXT NOT NULL DEFAULT '[]',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_assets_kind ON creation_assets(kind, updated_at DESC)`,
    ],
  },
  {
    toVersion: 3,
    sql: [
      `ALTER TABLE creation_assets ADD COLUMN cloud_ref_json TEXT`,
    ],
  },
  {
    toVersion: 4,
    sql: [
      `CREATE TABLE IF NOT EXISTS creation_templates (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'video',
        series_id TEXT,
        series_title TEXT,
        version TEXT NOT NULL DEFAULT 'V1',
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content_md TEXT NOT NULL DEFAULT '',
        parent_template_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        tags_json TEXT NOT NULL DEFAULT '[]',
        knowledge_links_json TEXT NOT NULL DEFAULT '[]',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_templates_series ON creation_templates(series_id, updated_at DESC)`,
      `ALTER TABLE creation_works ADD COLUMN template_id TEXT`,
      `ALTER TABLE creation_works ADD COLUMN previous_template_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_creation_works_template ON creation_works(template_id)`,
    ],
  },
  {
    toVersion: 5,
    sql: [
      `CREATE TABLE IF NOT EXISTS creation_sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS creation_sync_files (
        path TEXT PRIMARY KEY,
        entity_kind TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        remote_revision INTEGER NOT NULL DEFAULT 0,
        remote_hash TEXT,
        dirty INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_sync_files_dirty ON creation_sync_files(dirty, deleted)`,
    ],
  },
  {
    toVersion: 6,
    sql: [
      `ALTER TABLE creation_metric_snapshots ADD COLUMN verified_at INTEGER`,
      `ALTER TABLE creation_metric_snapshots ADD COLUMN batch_id TEXT`,
    ],
  },
  {
    toVersion: 7,
    sql: [
      `CREATE TABLE IF NOT EXISTS creation_article_bundles (
        work_id TEXT PRIMARY KEY,
        blog_slug TEXT NOT NULL DEFAULT '',
        frontmatter_json TEXT NOT NULL DEFAULT '{}',
        content_md TEXT NOT NULL DEFAULT '',
        embeds_json TEXT NOT NULL DEFAULT '[]',
        media_refs_json TEXT NOT NULL DEFAULT '[]',
        publish_enabled INTEGER NOT NULL DEFAULT 0,
        published_rev TEXT,
        published_hash TEXT,
        published_at INTEGER,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_articles_slug ON creation_article_bundles(blog_slug)`,
      `CREATE TABLE IF NOT EXISTS creation_blog_graph (
        id TEXT PRIMARY KEY,
        trails_json TEXT NOT NULL DEFAULT '[]',
        relations_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS creation_blog_schema (
        id TEXT PRIMARY KEY,
        schema_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    toVersion: 8,
    sql: [
      `CREATE TABLE IF NOT EXISTS creation_stations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        line TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        prefecture TEXT NOT NULL DEFAULT '',
        region TEXT NOT NULL DEFAULT '近畿',
        operator TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        lat REAL,
        lng REAL,
        stamp_status TEXT NOT NULL DEFAULT 'unknown',
        rail_diagram_json TEXT,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS creation_stamps (
        id TEXT PRIMARY KEY,
        station_id TEXT NOT NULL,
        date TEXT NOT NULL DEFAULT '',
        date_placeholder INTEGER NOT NULL DEFAULT 0,
        collected_at TEXT NOT NULL DEFAULT '',
        images_json TEXT NOT NULL DEFAULT '{}',
        story TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        size TEXT NOT NULL DEFAULT 'square',
        relation_roles_json TEXT NOT NULL DEFAULT '[]',
        visit_count INTEGER,
        companions_json TEXT NOT NULL DEFAULT '[]',
        highlights_json TEXT NOT NULL DEFAULT '[]',
        linked_post_slugs_json TEXT NOT NULL DEFAULT '[]',
        knowledge_links_json TEXT NOT NULL DEFAULT '[]',
        memories_json TEXT NOT NULL DEFAULT '[]',
        publish_enabled INTEGER NOT NULL DEFAULT 1,
        published_rev TEXT,
        published_at INTEGER,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_stamps_station ON creation_stamps(station_id)`,
      `CREATE TABLE IF NOT EXISTS creation_station_routes (
        id TEXT PRIMARY KEY,
        from_station_id TEXT NOT NULL,
        to_station_id TEXT NOT NULL,
        route_type TEXT,
        line TEXT NOT NULL DEFAULT '',
        duration TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        geometry_json TEXT,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_creation_station_routes_from ON creation_station_routes(from_station_id)`,
      `CREATE TABLE IF NOT EXISTS creation_stamp_journeys (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        date_range TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        station_ids_json TEXT NOT NULL DEFAULT '[]',
        linked_post_slugs_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
];

export const CREATION_SETTINGS_VAULT_PATH = 'settings.json';
export const CREATION_BLOG_GRAPH_VAULT_PATH = 'blog/graph.json';
export const CREATION_STAMP_ROUTES_VAULT_PATH = 'stamps/routes.json';
export const CREATION_STAMP_JOURNEYS_VAULT_PATH = 'stamps/journeys.json';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * Bijective, readable, Vault-safe single-segment key encoder.
 * Keeps ASCII [A-Za-z0-9_-] literal; encodes every other UTF-8 byte as `~xx`.
 * Never starts with `.`, never contains `/`, `\`, or forbidden suffixes like `.sqlite`.
 */
export function encodeCreationFileKey(id: string): string {
  const bytes = UTF8_ENCODER.encode(id);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    const isSafe =
      (b >= 0x30 && b <= 0x39)
      || (b >= 0x41 && b <= 0x5a)
      || (b >= 0x61 && b <= 0x7a)
      || b === 0x2d
      || b === 0x5f;
    if (isSafe) {
      out += String.fromCharCode(b);
    } else {
      out += `~${b.toString(16).padStart(2, '0')}`;
    }
  }
  return out;
}

export function decodeCreationFileKey(key: string): string | null {
  if (!key) return null;
  const bytes: number[] = [];
  for (let i = 0; i < key.length; i += 1) {
    const ch = key[i];
    if (ch === '~') {
      if (i + 2 >= key.length) return null;
      const hex = key.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else {
      const code = key.charCodeAt(i);
      if (code > 0x7f) return null;
      bytes.push(code);
    }
  }
  try {
    return UTF8_DECODER.decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

export function creationWorkVaultPath(workId: string): string {
  return `works/${encodeCreationFileKey(workId)}.json`;
}

export function creationMetricsVaultPath(workId: string): string {
  return `metrics/${encodeCreationFileKey(workId)}.json`;
}

export function creationTemplateVaultPath(templateId: string): string {
  return `templates/${encodeCreationFileKey(templateId)}.md`;
}

export function creationAssetVaultPath(assetId: string): string {
  return `assets/${encodeCreationFileKey(assetId)}.json`;
}

export function creationArticleVaultPath(workId: string): string {
  return `articles/${encodeCreationFileKey(workId)}.json`;
}

export function creationStationVaultPath(stationId: string): string {
  return `stamps/stations/${encodeCreationFileKey(stationId)}.json`;
}

export function creationStampVaultPath(stampId: string): string {
  return `stamps/records/${encodeCreationFileKey(stampId)}.json`;
}

export function parseCreationVaultPath(vaultPath: string): {
  entityKind: CreationSyncEntityKind;
  entityId: string;
} | null {
  if (vaultPath === CREATION_SETTINGS_VAULT_PATH) {
    return { entityKind: 'settings', entityId: 'settings' };
  }
  if (vaultPath === CREATION_BLOG_GRAPH_VAULT_PATH) {
    return { entityKind: 'blog_graph', entityId: 'default' };
  }
  if (vaultPath === CREATION_STAMP_ROUTES_VAULT_PATH) {
    return { entityKind: 'stamp_routes', entityId: 'default' };
  }
  if (vaultPath === CREATION_STAMP_JOURNEYS_VAULT_PATH) {
    return { entityKind: 'stamp_journeys', entityId: 'default' };
  }
  const stampMatch = /^stamps\/(stations|records)\/([^/]+)\.json$/.exec(vaultPath);
  if (stampMatch) {
    const [, kindDir, rawKey] = stampMatch;
    const entityId = decodeCreationFileKey(rawKey);
    if (!entityId) return null;
    return {
      entityKind: kindDir === 'stations' ? 'station' : 'stamp',
      entityId,
    };
  }
  const match = /^(works|metrics|templates|assets|articles)\/([^/]+)\.(json|md)$/.exec(vaultPath);
  if (!match) return null;
  const [, dir, rawKey, ext] = match;
  if (dir === 'templates' && ext !== 'md') return null;
  if (dir !== 'templates' && ext !== 'json') return null;
  const entityId = decodeCreationFileKey(rawKey);
  if (!entityId) return null;
  const entityKind: CreationSyncEntityKind =
    dir === 'works'
      ? 'work'
      : dir === 'metrics'
        ? 'metrics'
        : dir === 'templates'
          ? 'template'
          : dir === 'articles'
            ? 'article'
            : 'asset';
  return { entityKind, entityId };
}

interface WorkRow {
  id: string;
  kind: string;
  series_id: string | null;
  series_title: string | null;
  slug: string | null;
  title: string;
  summary: string;
  stage: string;
  template_id?: string | null;
  previous_template_id?: string | null;
  source_json: string;
  artifacts_json?: string;
  production_meta_json?: string;
  work_project_id: string | null;
  work_task_id: string | null;
  knowledge_links_json: string;
  tags_json: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

interface TemplateRow {
  id: string;
  kind: string;
  series_id: string | null;
  series_title: string | null;
  version: string;
  title: string;
  summary: string;
  content_md: string;
  parent_template_id: string | null;
  status: string;
  tags_json: string;
  knowledge_links_json: string;
  meta_json: string;
  created_at: number;
  updated_at: number;
}

interface PublicationRow {
  id: string;
  work_id: string;
  platform: string;
  status: string;
  platform_title: string;
  caption: string;
  tags_json: string;
  cover_variant: string | null;
  collection_name: string | null;
  platform_item_id: string | null;
  platform_url: string | null;
  account_name: string | null;
  published_at: number | null;
  notes: string;
  extra_json: string;
  created_at: number;
  updated_at: number;
}

interface MetricRow {
  id: string;
  publication_id: string;
  captured_at: number;
  verified_at?: number | null;
  batch_id?: string | null;
  hours_since_publish: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  favorites: number | null;
  shares: number | null;
  new_followers: number | null;
  completion_rate: number | null;
  avg_watch_sec: number | null;
  ctr: number | null;
  platform_extra_json: string;
  source: string;
  note: string;
}

interface AssetRow {
  id: string;
  kind: string;
  title: string;
  description: string;
  tags_json: string;
  url: string | null;
  local_path: string | null;
  device_hint: string | null;
  cloud_ref_json?: string | null;
  knowledge_links_json: string;
  meta_json: string;
  created_at: number;
  updated_at: number;
}

interface ArticleBundleRow {
  work_id: string;
  blog_slug: string;
  frontmatter_json: string;
  content_md: string;
  embeds_json: string;
  media_refs_json: string;
  publish_enabled: number;
  published_rev: string | null;
  published_hash: string | null;
  published_at: number | null;
  updated_at: number;
}

interface BlogGraphRow {
  id: string;
  trails_json: string;
  relations_json: string;
  updated_at: number;
}

interface BlogSchemaRow {
  id: string;
  schema_json: string;
  updated_at: number;
}

const VALID_ROLES = new Set<string>(CREATION_ARTIFACT_ROLES);

const STAGE_ORDER: Record<CreationStage, number> = {
  planned: 0,
  drafting: 1,
  scripting: 1,
  voiced: 2,
  stills_checked: 3,
  rendered: 4,
  approved: 5,
  published: 6,
  archived: 7,
};

const EMPTY_STAT: CreationLocalStat = { exists: false, isDirectory: false, sizeBytes: null };

function defaultRandomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

function portableBasename(targetPath: string): string {
  const trimmed = targetPath.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || targetPath;
}

function portableJoinRelative(rootPath: string, relPath: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(relPath) || relPath.startsWith('/')) return relPath;
  const sep = rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/';
  const left = rootPath.replace(/[\\/]+$/, '');
  const right = relPath.replace(/^[\\/]+/, '');
  return `${left}${sep}${right}`;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNonNegIntOrNull(value: unknown): number | null {
  const num = toNumberOrNull(value);
  if (num === null) return null;
  return Math.max(0, Math.round(num));
}

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of tags) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 80));
    if (out.length >= 40) break;
  }
  return out;
}

function stripArtifactTransient(art: CreationLocalArtifact): CreationLocalArtifact {
  const { exists: _exists, ...rest } = art;
  return rest;
}

function stripAssetTransient(asset: CreationAsset): CreationAsset {
  const { local_exists: _exists, ...rest } = asset;
  return rest;
}

/** Smooth read-time fallback for any legacy v1 rows written by the removed directory scanner. */
function convertLegacySource(sourceJson: string): {
  artifacts: CreationLocalArtifact[];
  productionMeta: CreationProductionMeta;
} {
  const src = parseJson<Record<string, unknown>>(sourceJson, {});
  if (src.kind !== 'local_video_factory' || typeof src.root_path !== 'string') {
    return { artifacts: [], productionMeta: {} };
  }
  const rootPath = src.root_path;
  const artifacts: CreationLocalArtifact[] = [];
  if (typeof src.video_rel_path === 'string') {
    artifacts.push({
      id: 'legacy_video',
      role: 'video',
      label: portableBasename(src.video_rel_path),
      path: portableJoinRelative(rootPath, src.video_rel_path),
      size_bytes: typeof src.file_size_bytes === 'number' ? src.file_size_bytes : null,
      duration_sec: typeof src.duration_sec === 'number' ? src.duration_sec : null,
    });
  }
  if (src.covers && typeof src.covers === 'object') {
    for (const [variant, rel] of Object.entries(src.covers as Record<string, unknown>)) {
      if (typeof rel !== 'string') continue;
      artifacts.push({
        id: `legacy_cover_${variant}`,
        role: 'cover',
        label: `封面 (${variant})`,
        path: portableJoinRelative(rootPath, rel),
        variant,
      });
    }
  }
  if (typeof src.script_rel_path === 'string') {
    artifacts.push({
      id: 'legacy_script',
      role: 'project_dir',
      label: portableBasename(src.script_rel_path),
      path: portableJoinRelative(rootPath, src.script_rel_path),
    });
  }
  const productionMeta: CreationProductionMeta = {};
  if (typeof src.duration_sec === 'number') productionMeta.duration_sec = src.duration_sec;
  if (typeof src.voice_name === 'string') productionMeta.voice = src.voice_name;
  else if (typeof src.voice_model === 'string') productionMeta.voice = src.voice_model;
  if (typeof src.bgm_model === 'string') productionMeta.bgm = src.bgm_model;
  if (typeof src.brand_mark === 'string') productionMeta.brand_mark = src.brand_mark;
  return { artifacts, productionMeta };
}

function mapWorkRow(row: WorkRow): CreationWork {
  const parsedArtifacts = parseJson<CreationLocalArtifact[]>(row.artifacts_json, []);
  const parsedMeta = parseJson<CreationProductionMeta>(row.production_meta_json, {});
  const needsLegacy = parsedArtifacts.length === 0 && Object.keys(parsedMeta).length === 0 && row.source_json && row.source_json !== '{}';
  const legacy = needsLegacy ? convertLegacySource(row.source_json) : null;

  return {
    id: row.id,
    kind: row.kind,
    series_id: row.series_id,
    series_title: row.series_title,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    stage: row.stage as CreationStage,
    template_id: row.template_id ?? null,
    previous_template_id: row.previous_template_id ?? null,
    artifacts: legacy ? legacy.artifacts : parsedArtifacts,
    production_meta: legacy ? legacy.productionMeta : parsedMeta,
    work_project_id: row.work_project_id,
    work_task_id: row.work_task_id,
    knowledge_links: parseJson<WorkKnowledgeLink[]>(row.knowledge_links_json, []),
    tags: parseJson<string[]>(row.tags_json, []),
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at,
  };
}

function mapTemplateRow(row: TemplateRow): CreationTemplate {
  const status: CreationTemplateStatus =
    row.status === 'draft' || row.status === 'archived' ? row.status : 'active';
  return {
    id: row.id,
    kind: row.kind,
    series_id: row.series_id,
    series_title: row.series_title,
    version: row.version,
    title: row.title,
    summary: row.summary,
    content_md: row.content_md,
    parent_template_id: row.parent_template_id,
    status,
    tags: parseJson<string[]>(row.tags_json, []),
    knowledge_links: parseJson<WorkKnowledgeLink[]>(row.knowledge_links_json, []),
    meta: parseJson<CreationProductionMeta>(row.meta_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapPublicationRow(row: PublicationRow): CreationPublication {
  return {
    id: row.id,
    work_id: row.work_id,
    platform: row.platform,
    status: row.status as CreationPublication['status'],
    platform_title: row.platform_title,
    caption: row.caption,
    tags: parseJson<string[]>(row.tags_json, []),
    cover_variant: row.cover_variant,
    collection_name: row.collection_name,
    platform_item_id: row.platform_item_id,
    platform_url: row.platform_url,
    account_name: row.account_name,
    published_at: row.published_at,
    notes: row.notes,
    extra: parseJson<Record<string, unknown>>(row.extra_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapMetricRow(row: MetricRow): CreationMetricSnapshot {
  return {
    id: row.id,
    publication_id: row.publication_id,
    captured_at: row.captured_at,
    verified_at: row.verified_at ?? null,
    batch_id: row.batch_id ?? null,
    hours_since_publish: row.hours_since_publish,
    views: row.views,
    likes: row.likes,
    comments: row.comments,
    favorites: row.favorites,
    shares: row.shares,
    new_followers: row.new_followers,
    completion_rate: row.completion_rate,
    avg_watch_sec: row.avg_watch_sec,
    ctr: row.ctr,
    platform_extra: parseJson<Record<string, number | string | null>>(row.platform_extra_json, {}),
    source: row.source === 'agent_capture' ? 'agent_capture' : 'manual',
    note: row.note,
  };
}

function canonicalExtraJson(extra: Record<string, number | string | null> | null | undefined): string {
  if (!extra || typeof extra !== 'object') return '{}';
  const entries = Object.entries(extra)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(Object.fromEntries(entries));
}

function sameMetricValues(a: CreationMetricSnapshot, b: CreationMetricSnapshot): boolean {
  return (
    (a.views ?? null) === (b.views ?? null)
    && (a.likes ?? null) === (b.likes ?? null)
    && (a.comments ?? null) === (b.comments ?? null)
    && (a.favorites ?? null) === (b.favorites ?? null)
    && (a.shares ?? null) === (b.shares ?? null)
    && (a.new_followers ?? null) === (b.new_followers ?? null)
    && (a.completion_rate ?? null) === (b.completion_rate ?? null)
    && (a.avg_watch_sec ?? null) === (b.avg_watch_sec ?? null)
    && (a.ctr ?? null) === (b.ctr ?? null)
    && canonicalExtraJson(a.platform_extra) === canonicalExtraJson(b.platform_extra)
  );
}

function mapAssetRow(row: AssetRow): CreationAsset {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    tags: parseJson<string[]>(row.tags_json, []),
    url: row.url,
    local_path: row.local_path,
    device_hint: row.device_hint,
    cloud_ref: parseJson<CreationAsset['cloud_ref']>(row.cloud_ref_json, null),
    knowledge_links: parseJson<WorkKnowledgeLink[]>(row.knowledge_links_json, []),
    meta: parseJson<CreationProductionMeta>(row.meta_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function defaultBlogFrontmatter(work?: Pick<CreationWork, 'title' | 'summary' | 'tags' | 'slug'>): BlogFrontmatter {
  const today = new Date().toISOString().slice(0, 10);
  return {
    title: work?.title ?? '',
    date: today,
    author: '阿松',
    tags: work?.tags ? [...work.tags] : [],
    excerpt: work?.summary ?? '',
    coverImage: '',
    pinned: false,
    hidden: false,
    channel: 'tech',
    column: 'general',
    ...(work?.slug ? { slug: extractLeafSlug(work.slug) } : {}),
  };
}

function normalizeBlogFrontmatter(
  raw: Partial<BlogFrontmatter> | null | undefined,
  fallback?: BlogFrontmatter,
): BlogFrontmatter {
  const base = fallback ?? defaultBlogFrontmatter();
  const nextTags = raw?.tags !== undefined
    ? raw.tags.map((t) => (typeof t === 'string' ? t : String(t)))
    : base.tags;
  const nextReads = raw?.nextReads !== undefined ? normalizeNextReads(raw.nextReads) : base.nextReads;
  return {
    title: typeof raw?.title === 'string' ? raw.title : base.title,
    date: typeof raw?.date === 'string' ? raw.date : base.date,
    author: typeof raw?.author === 'string' ? raw.author : base.author,
    tags: nextTags,
    excerpt: typeof raw?.excerpt === 'string' ? raw.excerpt : base.excerpt,
    coverImage: typeof raw?.coverImage === 'string' ? raw.coverImage : base.coverImage,
    pinned: typeof raw?.pinned === 'boolean' ? raw.pinned : base.pinned,
    hidden: typeof raw?.hidden === 'boolean' ? raw.hidden : base.hidden,
    channel: typeof raw?.channel === 'string' ? raw.channel : base.channel,
    column: typeof raw?.column === 'string' ? raw.column : base.column,
    ...(raw?.slug !== undefined
      ? (raw.slug.trim() ? { slug: raw.slug.trim() } : {})
      : (base.slug ? { slug: base.slug } : {})),
    ...(raw?.columnSlug !== undefined
      ? (raw.columnSlug.trim() ? { columnSlug: raw.columnSlug.trim() } : {})
      : (base.columnSlug ? { columnSlug: base.columnSlug } : {})),
    ...(nextReads && nextReads.length > 0 ? { nextReads } : {}),
    ...(raw?.extra !== undefined
      ? (raw.extra && Object.keys(raw.extra).length > 0 ? { extra: raw.extra } : {})
      : (base.extra && Object.keys(base.extra).length > 0 ? { extra: base.extra } : {})),
  };
}

function mapArticleBundleRow(row: ArticleBundleRow): BlogArticleBundle {
  return {
    work_id: row.work_id,
    blog_slug: row.blog_slug,
    frontmatter: normalizeBlogFrontmatter(parseJson<Partial<BlogFrontmatter>>(row.frontmatter_json, {})),
    content_md: row.content_md ?? '',
    embeds: parseJson<BlogEmbed[]>(row.embeds_json, []),
    media_refs: parseJson<BlogMediaRef[]>(row.media_refs_json, []),
    publish_enabled: row.publish_enabled === 1,
    published_rev: row.published_rev ?? null,
    published_hash: row.published_hash ?? null,
    published_at: row.published_at ?? null,
    updated_at: row.updated_at,
  };
}

function articleBundleInsertStatement(bundle: BlogArticleBundle): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_article_bundles (
      work_id, blog_slug, frontmatter_json, content_md, embeds_json, media_refs_json,
      publish_enabled, published_rev, published_hash, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      bundle.work_id,
      bundle.blog_slug,
      JSON.stringify(bundle.frontmatter),
      bundle.content_md,
      JSON.stringify(bundle.embeds ?? []),
      JSON.stringify(bundle.media_refs ?? []),
      bundle.publish_enabled ? 1 : 0,
      bundle.published_rev ?? null,
      bundle.published_hash ?? null,
      bundle.published_at ?? null,
      bundle.updated_at,
    ],
  };
}

function blogGraphInsertStatement(graph: BlogContentGraph): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_blog_graph (id, trails_json, relations_json, updated_at) VALUES (?, ?, ?, ?)`,
    params: [
      'default',
      JSON.stringify(graph.trails ?? []),
      JSON.stringify(graph.relations ?? []),
      graph.updated_at,
    ],
  };
}

function checkDb<T extends { ok: boolean }>(result: T): T {
  if (!result.ok) {
    throw new CreationStudioError(
      'CREATION_STORAGE_ERROR',
      String((result as { message?: string; code?: string }).message ?? (result as { code?: string }).code ?? 'DB_ERROR'),
    );
  }
  return result;
}

function markDirtyStatement(
  vaultPath: string,
  entityKind: CreationSyncEntityKind,
  entityId: string,
  deleted: boolean,
  updatedAt: number,
): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT INTO creation_sync_files (
      path, entity_kind, entity_id, remote_revision, remote_hash, dirty, deleted, updated_at
    ) VALUES (?, ?, ?, 0, NULL, 1, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      entity_kind = excluded.entity_kind,
      entity_id = excluded.entity_id,
      dirty = 1,
      deleted = excluded.deleted,
      updated_at = excluded.updated_at`,
    params: [vaultPath, entityKind, entityId, deleted ? 1 : 0, updatedAt],
  };
}

function upsertSyncStateStatement(
  vaultPath: string,
  entityKind: CreationSyncEntityKind,
  entityId: string,
  remoteRevision: number,
  remoteHash: string | null,
  dirty: boolean,
  deleted: boolean,
  updatedAt: number,
): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_sync_files (
      path, entity_kind, entity_id, remote_revision, remote_hash, dirty, deleted, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      vaultPath,
      entityKind,
      entityId,
      remoteRevision,
      remoteHash,
      dirty ? 1 : 0,
      deleted ? 1 : 0,
      updatedAt,
    ],
  };
}

function workInsertStatement(work: CreationWork): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_works (
      id, kind, series_id, series_title, slug, title, summary, stage, template_id,
      previous_template_id, source_json, artifacts_json, production_meta_json,
      work_project_id, work_task_id, knowledge_links_json, tags_json,
      created_at, updated_at, archived_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      work.id,
      work.kind,
      work.series_id ?? null,
      work.series_title ?? null,
      work.slug ?? null,
      work.title,
      work.summary,
      work.stage,
      work.template_id ?? null,
      work.previous_template_id ?? null,
      '{}',
      JSON.stringify(work.artifacts.map(stripArtifactTransient)),
      JSON.stringify(work.production_meta ?? {}),
      work.work_project_id ?? null,
      work.work_task_id ?? null,
      JSON.stringify(work.knowledge_links ?? []),
      JSON.stringify(work.tags ?? []),
      work.created_at,
      work.updated_at,
      work.archived_at ?? null,
    ],
  };
}

function publicationInsertStatement(publication: CreationPublication): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_publications (
      id, work_id, platform, status, platform_title, caption, tags_json, cover_variant,
      collection_name, platform_item_id, platform_url, account_name, published_at, notes,
      extra_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      publication.id,
      publication.work_id,
      publication.platform,
      publication.status,
      publication.platform_title,
      publication.caption,
      JSON.stringify(publication.tags ?? []),
      publication.cover_variant ?? null,
      publication.collection_name ?? null,
      publication.platform_item_id ?? null,
      publication.platform_url ?? null,
      publication.account_name ?? null,
      publication.published_at ?? null,
      publication.notes ?? '',
      JSON.stringify(publication.extra ?? {}),
      publication.created_at,
      publication.updated_at,
    ],
  };
}

function metricInsertStatement(snapshot: CreationMetricSnapshot): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_metric_snapshots (
      id, publication_id, captured_at, verified_at, batch_id, hours_since_publish,
      views, likes, comments, favorites, shares, new_followers, completion_rate,
      avg_watch_sec, ctr, platform_extra_json, source, note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      snapshot.id,
      snapshot.publication_id,
      snapshot.captured_at,
      snapshot.verified_at ?? null,
      snapshot.batch_id ?? null,
      snapshot.hours_since_publish ?? null,
      snapshot.views ?? null,
      snapshot.likes ?? null,
      snapshot.comments ?? null,
      snapshot.favorites ?? null,
      snapshot.shares ?? null,
      snapshot.new_followers ?? null,
      snapshot.completion_rate ?? null,
      snapshot.avg_watch_sec ?? null,
      snapshot.ctr ?? null,
      JSON.stringify(snapshot.platform_extra ?? {}),
      snapshot.source === 'agent_capture' ? 'agent_capture' : 'manual',
      snapshot.note ?? '',
    ],
  };
}

function templateInsertStatement(template: CreationTemplate): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_templates (
      id, kind, series_id, series_title, version, title, summary, content_md,
      parent_template_id, status, tags_json, knowledge_links_json, meta_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      template.id,
      template.kind,
      template.series_id ?? null,
      template.series_title ?? null,
      template.version,
      template.title,
      template.summary,
      template.content_md,
      template.parent_template_id ?? null,
      template.status,
      JSON.stringify(template.tags ?? []),
      JSON.stringify(template.knowledge_links ?? []),
      JSON.stringify(template.meta ?? {}),
      template.created_at,
      template.updated_at,
    ],
  };
}

function assetInsertStatement(asset: CreationAsset): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT OR REPLACE INTO creation_assets (
      id, kind, title, description, tags_json, url, local_path, device_hint,
      cloud_ref_json, knowledge_links_json, meta_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      asset.id,
      asset.kind,
      asset.title,
      asset.description,
      JSON.stringify(asset.tags ?? []),
      asset.url ?? null,
      asset.local_path ?? null,
      asset.device_hint ?? null,
      asset.cloud_ref ? JSON.stringify(asset.cloud_ref) : null,
      JSON.stringify(asset.knowledge_links ?? []),
      JSON.stringify(asset.meta ?? {}),
      asset.created_at,
      asset.updated_at,
    ],
  };
}

export class CreationStudioStore {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly deviceHint: () => string;
  private readonly randomId: () => string;
  private readonly statLocalPath: (targetPath: string) => Promise<CreationLocalStat>;

  constructor(private readonly deps: CreationStudioStoreDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.deviceHint = deps.deviceHint ?? (() => 'local');
    this.randomId = deps.randomId ?? defaultRandomId;
    this.statLocalPath = deps.statLocalPath ?? (async () => EMPTY_STAT);
  }

  async ready(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        if (this.deps.ensureParentDir) {
          await this.deps.ensureParentDir();
        }
        checkDb(await this.deps.sql.open(this.deps.databasePath));
        checkDb(await this.deps.sql.migrate(this.deps.databasePath, CREATION_STUDIO_SCHEMA_VERSION, CREATION_STUDIO_SCHEMA));
        this.initialized = true;
      })().finally(() => {
        this.initPromise = null;
      });
    }
    await this.initPromise;
  }

  private async queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.ready();
    const res = checkDb(await this.deps.sql.exec(this.deps.databasePath, sql, params)) as { rows?: unknown[] };
    return (res.rows ?? []) as T[];
  }

  private async runStatement(sql: string, params: unknown[] = []): Promise<void> {
    await this.ready();
    checkDb(await this.deps.sql.exec(this.deps.databasePath, sql, params));
  }

  private async runBatch(statements: Array<{ sql: string; params?: unknown[] }>): Promise<void> {
    await this.ready();
    if (statements.length === 0) return;
    checkDb(await this.deps.sql.batch(this.deps.databasePath, statements));
  }

  private async normalizeArtifacts(inputs: CreationLocalArtifactInput[]): Promise<CreationLocalArtifact[]> {
    const out: CreationLocalArtifact[] = [];
    const device = this.deviceHint();
    for (const item of inputs.slice(0, 30)) {
      const targetPath = item.path?.trim() ?? '';
      const cloudRef = item.cloud_ref ?? null;
      if (!targetPath && !cloudRef?.remote_path) continue;
      const role: CreationArtifactRole = VALID_ROLES.has(item.role) ? item.role : 'other';
      const st = targetPath ? await this.statLocalPath(targetPath) : EMPTY_STAT;
      const fallbackName = targetPath
        ? portableBasename(targetPath)
        : (cloudRef?.remote_path.split('/').pop() ?? cloudRef?.remote_path ?? 'file');
      out.push({
        id: item.id?.trim() || `art_${this.randomId().slice(0, 10)}`,
        role,
        label: (item.label?.trim() || fallbackName).slice(0, 160),
        path: targetPath.slice(0, 2000),
        variant: item.variant?.trim() || null,
        device_hint: item.device_hint?.trim() || (st.exists ? device : null),
        size_bytes: item.size_bytes ?? st.sizeBytes ?? cloudRef?.size_bytes ?? null,
        duration_sec: item.duration_sec ?? null,
        ...(cloudRef ? { cloud_ref: cloudRef } : {}),
      });
    }
    return out;
  }

  private async annotateArtifactExistence(artifacts: CreationLocalArtifact[]): Promise<CreationLocalArtifact[]> {
    return Promise.all(
      artifacts.map(async (art) => {
        const st = art.path ? await this.statLocalPath(art.path) : EMPTY_STAT;
        return {
          ...art,
          exists: st.exists,
          ...(st.sizeBytes !== null && art.size_bytes == null ? { size_bytes: st.sizeBytes } : {}),
        };
      }),
    );
  }

  async getSettings(): Promise<CreationSettings> {
    const rows = await this.queryRows<{ key: string; value: string }>(
      'SELECT key, value FROM creation_settings',
    );
    const byKey = new Map(rows.map((r) => [r.key, r.value]));
    const savedPlatforms = parseJson<Record<string, string[]> | null>(byKey.get('default_platforms_by_kind'), null);
    return {
      default_platforms_by_kind: savedPlatforms ?? { ...DEFAULT_CREATION_PLATFORMS_BY_KIND },
    };
  }

  async updateSettings(patch: Partial<CreationSettings>): Promise<CreationSettings> {
    const current = await this.getSettings();
    const now = this.now();
    const next: CreationSettings = {
      default_platforms_by_kind: patch.default_platforms_by_kind ?? current.default_platforms_by_kind,
    };
    await this.runBatch([
      {
        sql: 'INSERT OR REPLACE INTO creation_settings (key, value) VALUES (?, ?)',
        params: ['default_platforms_by_kind', JSON.stringify(next.default_platforms_by_kind)],
      },
      {
        sql: 'INSERT OR REPLACE INTO creation_settings (key, value) VALUES (?, ?)',
        params: ['settings_updated_at', String(now)],
      },
      markDirtyStatement(CREATION_SETTINGS_VAULT_PATH, 'settings', 'settings', false, now),
    ]);
    return next;
  }

  private async attachPublicationsAndLatest(works: CreationWork[]): Promise<CreationWorkWithPublications[]> {
    if (works.length === 0) return [];
    let pubRows: PublicationRow[];
    if (works.length <= 500) {
      const placeholders = works.map(() => '?').join(', ');
      pubRows = await this.queryRows<PublicationRow>(
        `SELECT * FROM creation_publications WHERE work_id IN (${placeholders}) ORDER BY created_at ASC`,
        works.map((w) => w.id),
      );
    } else {
      pubRows = await this.queryRows<PublicationRow>('SELECT * FROM creation_publications ORDER BY created_at ASC');
    }

    if (pubRows.length === 0) {
      return works.map((work) => ({ ...work, publications: [] }));
    }

    const metricRows = await this.queryRows<MetricRow & { _snap_count: number }>(
      `WITH ranked AS (
        SELECT id, publication_id, captured_at, verified_at, batch_id, hours_since_publish,
               views, likes, comments, favorites, shares, new_followers, completion_rate,
               avg_watch_sec, ctr, platform_extra_json, source, note,
               ROW_NUMBER() OVER (PARTITION BY publication_id ORDER BY captured_at DESC, rowid DESC) AS _rn,
               COUNT(*) OVER (PARTITION BY publication_id) AS _snap_count
        FROM creation_metric_snapshots
      )
      SELECT id, publication_id, captured_at, verified_at, batch_id, hours_since_publish,
             views, likes, comments, favorites, shares, new_followers, completion_rate,
             avg_watch_sec, ctr, platform_extra_json, source, note, _snap_count
      FROM ranked
      WHERE _rn = 1`,
    );

    const latestByPub = new Map<string, CreationMetricSnapshot>();
    const countByPub = new Map<string, number>();
    for (const row of metricRows) {
      countByPub.set(row.publication_id, Number(row._snap_count ?? 1));
      latestByPub.set(row.publication_id, mapMetricRow(row));
    }

    const pubsByWork = new Map<string, CreationPublicationWithLatest[]>();
    for (const row of pubRows) {
      const pub: CreationPublicationWithLatest = {
        ...mapPublicationRow(row),
        latest_metrics: latestByPub.get(row.id) ?? null,
        snapshot_count: countByPub.get(row.id) ?? 0,
      };
      const list = pubsByWork.get(pub.work_id) ?? [];
      list.push(pub);
      pubsByWork.set(pub.work_id, list);
    }

    return works.map((work) => ({ ...work, publications: pubsByWork.get(work.id) ?? [] }));
  }

  async listWorks(filter: Extract<CreationRequest, { operation: 'list_works' }>): Promise<{
    works: CreationWorkWithPublications[];
    stats: CreationOverviewStats;
  }> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!filter.include_archived) clauses.push('archived_at IS NULL');
    if (filter.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    if (filter.series_id) { clauses.push('series_id = ?'); params.push(filter.series_id); }
    if (filter.stage) { clauses.push('stage = ?'); params.push(filter.stage); }
    if (filter.template_id) { clauses.push('template_id = ?'); params.push(filter.template_id); }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.queryRows<WorkRow>(
      `SELECT * FROM creation_works ${where} ORDER BY COALESCE(series_id, '') ASC, COALESCE(slug, id) ASC, updated_at DESC`,
      params,
    );

    const allWorks = rows.map(mapWorkRow);
    const withPubs = await this.attachPublicationsAndLatest(allWorks);

    const q = filter.query?.trim().toLowerCase();
    let filtered = withPubs;
    if (filter.platform) {
      filtered = filtered.filter((w) => w.publications.some((p) => p.platform === filter.platform));
    }
    if (q) {
      filtered = filtered.filter((w) =>
        w.title.toLowerCase().includes(q)
        || w.id.toLowerCase().includes(q)
        || (w.series_title?.toLowerCase().includes(q) ?? false)
        || (w.slug?.toLowerCase().includes(q) ?? false)
        || w.summary.toLowerCase().includes(q)
        || w.tags.some((tag) => tag.toLowerCase().includes(q))
        || w.publications.some((p) => p.platform_title.toLowerCase().includes(q)),
      );
    }

    const limit = typeof filter.limit === 'number' && filter.limit > 0 ? Math.min(filter.limit, 500) : 500;
    const sliced = filtered.slice(0, limit);

    let videoWorks = 0;
    let articleWorks = 0;
    let publishedPubs = 0;
    let totalViews = 0;
    let totalLikes = 0;
    let totalFavorites = 0;
    let totalNewFollowers = 0;
    let completionSum = 0;
    let completionCount = 0;
    for (const w of sliced) {
      if (w.kind === 'video') videoWorks += 1;
      if (w.kind === 'article') articleWorks += 1;
      for (const p of w.publications) {
        if (filter.platform && p.platform !== filter.platform) continue;
        if (p.status === 'published') publishedPubs += 1;
        if (p.latest_metrics) {
          totalViews += p.latest_metrics.views ?? 0;
          totalLikes += p.latest_metrics.likes ?? 0;
          totalFavorites += p.latest_metrics.favorites ?? 0;
          totalNewFollowers += p.latest_metrics.new_followers ?? 0;
          if (typeof p.latest_metrics.completion_rate === 'number') {
            completionSum += p.latest_metrics.completion_rate;
            completionCount += 1;
          }
        }
      }
    }

    return {
      works: sliced,
      stats: {
        total_works: sliced.length,
        video_works: videoWorks,
        article_works: articleWorks,
        published_publications: publishedPubs,
        total_views: totalViews,
        total_likes: totalLikes,
        total_favorites: totalFavorites,
        total_new_followers: totalNewFollowers,
        avg_completion_rate: completionCount > 0 ? Math.round((completionSum / completionCount) * 10) / 10 : null,
      },
    };
  }

  async getWork(id: string): Promise<CreationWorkDetail | null> {
    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [id]);
    if (workRows.length === 0) return null;
    const mapped = mapWorkRow(workRows[0]);
    const work: CreationWork = {
      ...mapped,
      artifacts: await this.annotateArtifactExistence(mapped.artifacts),
    };

    const pubRows = await this.queryRows<PublicationRow>(
      'SELECT * FROM creation_publications WHERE work_id = ? ORDER BY created_at ASC',
      [id],
    );
    const snapshotsByPub: Record<string, CreationMetricSnapshot[]> = {};
    const publications: CreationPublicationWithLatest[] = [];

    for (const pubRow of pubRows) {
      const pub = mapPublicationRow(pubRow);
      const metricRows = await this.queryRows<MetricRow>(
        'SELECT * FROM creation_metric_snapshots WHERE publication_id = ? ORDER BY captured_at ASC',
        [pub.id],
      );
      const snapshots = metricRows.map(mapMetricRow);
      snapshotsByPub[pub.id] = snapshots;
      publications.push({
        ...pub,
        latest_metrics: snapshots.length > 0 ? snapshots[snapshots.length - 1] : null,
        snapshot_count: snapshots.length,
      });
    }

    return { work, publications, snapshots_by_publication: snapshotsByPub };
  }

  async upsertWork(input: CreationUpsertWorkInput): Promise<CreationWork> {
    const now = this.now();
    const id = input.id?.trim() || `work_${this.randomId().slice(0, 12)}`;
    const existingRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [id]);
    const existing = existingRows.length > 0 ? mapWorkRow(existingRows[0]) : null;

    const title = (input.title ?? existing?.title ?? '').trim();
    if (!title) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '作品标题不能为空');
    }

    const artifacts = input.artifacts !== undefined
      ? await this.normalizeArtifacts(input.artifacts)
      : (existing?.artifacts ?? []);
    const productionMeta = input.production_meta !== undefined
      ? { ...(existing?.production_meta ?? {}), ...input.production_meta }
      : (existing?.production_meta ?? {});

    const work: CreationWork = {
      id,
      kind: (input.kind ?? existing?.kind ?? 'video').trim() || 'video',
      series_id: input.series_id !== undefined ? (input.series_id?.trim() || null) : (existing?.series_id ?? null),
      series_title: input.series_title !== undefined ? (input.series_title?.trim() || null) : (existing?.series_title ?? null),
      slug: input.slug !== undefined ? (input.slug?.trim() || null) : (existing?.slug ?? null),
      title: title.slice(0, 300),
      summary: (input.summary ?? existing?.summary ?? '').slice(0, 8000),
      stage: input.stage ?? existing?.stage ?? 'planned',
      template_id: input.template_id !== undefined ? (input.template_id?.trim() || null) : (existing?.template_id ?? null),
      previous_template_id: input.previous_template_id !== undefined ? (input.previous_template_id?.trim() || null) : (existing?.previous_template_id ?? null),
      artifacts,
      production_meta: productionMeta,
      work_project_id: input.work_project_id !== undefined ? (input.work_project_id?.trim() || null) : (existing?.work_project_id ?? null),
      work_task_id: input.work_task_id !== undefined ? (input.work_task_id?.trim() || null) : (existing?.work_task_id ?? null),
      knowledge_links: input.knowledge_links !== undefined ? input.knowledge_links.slice(0, 40) : (existing?.knowledge_links ?? []),
      tags: input.tags !== undefined ? sanitizeTags(input.tags) : (existing?.tags ?? []),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      archived_at: input.archived === true ? (existing?.archived_at ?? now) : input.archived === false ? null : (existing?.archived_at ?? null),
    };

    await this.runBatch([
      workInsertStatement(work),
      markDirtyStatement(creationWorkVaultPath(work.id), 'work', work.id, false, now),
    ]);

    return { ...work, artifacts: await this.annotateArtifactExistence(work.artifacts) };
  }

  async deleteWork(id: string): Promise<void> {
    const now = this.now();
    const pubRows = await this.queryRows<{ id: string }>('SELECT id FROM creation_publications WHERE work_id = ?', [id]);
    const metricsPath = creationMetricsVaultPath(id);
    const articlePath = creationArticleVaultPath(id);
    const existingMetricsSync = await this.queryRows<CreationSyncFileRow>(
      'SELECT * FROM creation_sync_files WHERE path = ?',
      [metricsPath],
    );
    const existingArticleRows = await this.queryRows<{ work_id: string }>(
      'SELECT work_id FROM creation_article_bundles WHERE work_id = ?',
      [id],
    );
    const existingArticleSync = await this.queryRows<CreationSyncFileRow>(
      'SELECT * FROM creation_sync_files WHERE path = ?',
      [articlePath],
    );

    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    for (const pub of pubRows) {
      statements.push({ sql: 'DELETE FROM creation_metric_snapshots WHERE publication_id = ?', params: [pub.id] });
    }
    statements.push({ sql: 'DELETE FROM creation_publications WHERE work_id = ?', params: [id] });
    statements.push({ sql: 'DELETE FROM creation_article_bundles WHERE work_id = ?', params: [id] });
    statements.push({ sql: 'DELETE FROM creation_works WHERE id = ?', params: [id] });
    statements.push(markDirtyStatement(creationWorkVaultPath(id), 'work', id, true, now));
    if (existingMetricsSync.length > 0) {
      statements.push(markDirtyStatement(metricsPath, 'metrics', id, true, now));
    }
    if (existingArticleRows.length > 0 || existingArticleSync.length > 0) {
      statements.push(markDirtyStatement(articlePath, 'article', id, true, now));
    }
    await this.runBatch(statements);
  }

  async upsertPublication(input: CreationUpsertPublicationInput): Promise<CreationPublication> {
    const workId = input.work_id?.trim();
    const platform = input.platform?.trim();
    if (!workId || !platform) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', 'work_id 与 platform 必填');
    }

    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [workId]);
    if (workRows.length === 0) {
      throw new CreationStudioError('CREATION_NOT_FOUND', `未找到作品: ${workId}`);
    }

    const now = this.now();
    let existing: CreationPublication | null = null;
    if (input.id?.trim()) {
      const rows = await this.queryRows<PublicationRow>('SELECT * FROM creation_publications WHERE id = ?', [input.id.trim()]);
      if (rows.length > 0) existing = mapPublicationRow(rows[0]);
    } else {
      const rows = await this.queryRows<PublicationRow>(
        'SELECT * FROM creation_publications WHERE work_id = ? AND platform = ? ORDER BY created_at ASC LIMIT 1',
        [workId, platform],
      );
      if (rows.length > 0) existing = mapPublicationRow(rows[0]);
    }

    const id = existing?.id ?? input.id?.trim() ?? `pub_${this.randomId().slice(0, 12)}`;
    const status = input.status ?? existing?.status ?? 'planned';
    const publishedAt = input.published_at !== undefined
      ? input.published_at
      : (existing?.published_at ?? (status === 'published' ? now : null));

    const publication: CreationPublication = {
      id,
      work_id: workId,
      platform,
      status,
      platform_title: (input.platform_title ?? existing?.platform_title ?? workRows[0].title).trim().slice(0, 300),
      caption: (input.caption ?? existing?.caption ?? '').slice(0, 8000),
      tags: input.tags !== undefined ? sanitizeTags(input.tags) : (existing?.tags ?? []),
      cover_variant: input.cover_variant !== undefined ? (input.cover_variant?.trim() || null) : (existing?.cover_variant ?? null),
      collection_name: input.collection_name !== undefined ? (input.collection_name?.trim() || null) : (existing?.collection_name ?? null),
      platform_item_id: input.platform_item_id !== undefined ? (input.platform_item_id?.trim() || null) : (existing?.platform_item_id ?? null),
      platform_url: input.platform_url !== undefined ? (input.platform_url?.trim() || null) : (existing?.platform_url ?? null),
      account_name: input.account_name !== undefined ? (input.account_name?.trim() || null) : (existing?.account_name ?? null),
      published_at: publishedAt,
      notes: (input.notes ?? existing?.notes ?? '').slice(0, 4000),
      extra: input.extra !== undefined ? input.extra : (existing?.extra ?? {}),
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    const statements: Array<{ sql: string; params?: unknown[] }> = [
      publicationInsertStatement(publication),
      { sql: 'UPDATE creation_works SET updated_at = ? WHERE id = ?', params: [now, workId] },
      markDirtyStatement(creationWorkVaultPath(workId), 'work', workId, false, now),
    ];

    if (publication.status === 'published' && STAGE_ORDER[workRows[0].stage as CreationStage] < STAGE_ORDER.published) {
      statements.push({
        sql: 'UPDATE creation_works SET stage = ?, updated_at = ? WHERE id = ?',
        params: ['published', now, workId],
      });
    }

    // When published_at is backfilled or corrected, recompute hours_since_publish on existing snapshots
    if (existing && publication.published_at !== existing.published_at) {
      const existingSnaps = await this.queryRows<{ id: string; captured_at: number }>(
        'SELECT id, captured_at FROM creation_metric_snapshots WHERE publication_id = ?',
        [publication.id],
      );
      if (existingSnaps.length > 0) {
        for (const snap of existingSnaps) {
          const nextHours = computeHoursSincePublish(publication.published_at, snap.captured_at);
          statements.push({
            sql: 'UPDATE creation_metric_snapshots SET hours_since_publish = ? WHERE id = ?',
            params: [nextHours, snap.id],
          });
        }
        statements.push(markDirtyStatement(creationMetricsVaultPath(workId), 'metrics', workId, false, now));
      }
    }

    await this.runBatch(statements);
    return publication;
  }

  async deletePublication(id: string): Promise<void> {
    const now = this.now();
    const pubRows = await this.queryRows<{ work_id: string }>('SELECT work_id FROM creation_publications WHERE id = ?', [id]);
    const workId = pubRows[0]?.work_id ?? null;
    const statements: Array<{ sql: string; params?: unknown[] }> = [
      { sql: 'DELETE FROM creation_metric_snapshots WHERE publication_id = ?', params: [id] },
      { sql: 'DELETE FROM creation_publications WHERE id = ?', params: [id] },
    ];
    if (workId) {
      statements.push({ sql: 'UPDATE creation_works SET updated_at = ? WHERE id = ?', params: [now, workId] });
      statements.push(markDirtyStatement(creationWorkVaultPath(workId), 'work', workId, false, now));
      statements.push(markDirtyStatement(creationMetricsVaultPath(workId), 'metrics', workId, false, now));
    }
    await this.runBatch(statements);
  }

  async recordMetrics(entries: CreationRecordMetricEntry[]): Promise<{
    recorded: CreationMetricSnapshot[];
    skipped: Array<{ index: number; reason: string }>;
  }> {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '至少提供一条指标记录');
    }

    const now = this.now();
    const recorded: CreationMetricSnapshot[] = [];
    const skipped: Array<{ index: number; reason: string }> = [];
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    const affectedWorkIds = new Set<string>();
    const defaultBatchId = entries.length > 1 ? `batch_${this.randomId().slice(0, 10)}` : null;
    const latestByPubCache = new Map<string, CreationMetricSnapshot | null>();

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      let pubRow: PublicationRow | null = null;

      if (entry.publication_id) {
        const rows = await this.queryRows<PublicationRow>('SELECT * FROM creation_publications WHERE id = ?', [entry.publication_id]);
        pubRow = rows[0] ?? null;
      } else if (entry.platform && entry.platform_item_id) {
        const rows = await this.queryRows<PublicationRow>(
          'SELECT * FROM creation_publications WHERE platform = ? AND platform_item_id = ? LIMIT 1',
          [entry.platform, entry.platform_item_id],
        );
        pubRow = rows[0] ?? null;
      } else if (entry.work_id && entry.platform) {
        const rows = await this.queryRows<PublicationRow>(
          'SELECT * FROM creation_publications WHERE work_id = ? AND platform = ? ORDER BY created_at ASC LIMIT 1',
          [entry.work_id, entry.platform],
        );
        pubRow = rows[0] ?? null;
      }

      if (!pubRow) {
        skipped.push({ index: i, reason: '未找到对应的平台分发记录（请先登记分发或提供正确的 publication_id / platform_item_id）' });
        continue;
      }

      const capturedAt = typeof entry.captured_at === 'number' && Number.isFinite(entry.captured_at)
        ? Math.round(entry.captured_at)
        : now;
      const hoursSincePublish = computeHoursSincePublish(pubRow.published_at, capturedAt);
      const entryNote = (entry.note ?? '').slice(0, 1000);
      const batchId = entry.batch_id?.trim() || defaultBatchId;

      const candidate: CreationMetricSnapshot = {
        id: `snap_${this.randomId().slice(0, 12)}`,
        publication_id: pubRow.id,
        captured_at: capturedAt,
        verified_at: capturedAt,
        batch_id: batchId,
        hours_since_publish: hoursSincePublish,
        views: toNonNegIntOrNull(entry.views),
        likes: toNonNegIntOrNull(entry.likes),
        comments: toNonNegIntOrNull(entry.comments),
        favorites: toNonNegIntOrNull(entry.favorites),
        shares: toNonNegIntOrNull(entry.shares),
        new_followers: toNonNegIntOrNull(entry.new_followers),
        completion_rate: toNumberOrNull(entry.completion_rate),
        avg_watch_sec: toNumberOrNull(entry.avg_watch_sec),
        ctr: toNumberOrNull(entry.ctr),
        platform_extra: entry.platform_extra ?? {},
        source: entry.source === 'agent_capture' ? 'agent_capture' : 'manual',
        note: entryNote,
      };

      // Write coalescing: if an ad-hoc scrape observes identical numbers as the latest snapshot,
      // refresh verified_at in-place instead of appending duplicate rows.
      let latest = latestByPubCache.get(pubRow.id);
      if (latest === undefined) {
        const existingRows = await this.queryRows<MetricRow>(
          'SELECT * FROM creation_metric_snapshots WHERE publication_id = ? ORDER BY captured_at DESC, rowid DESC LIMIT 1',
          [pubRow.id],
        );
        latest = existingRows[0] ? mapMetricRow(existingRows[0]) : null;
        latestByPubCache.set(pubRow.id, latest);
      }

      if (
        latest
        && capturedAt >= latest.captured_at
        && sameMetricValues(latest, candidate)
        && (!entryNote || entryNote === latest.note)
      ) {
        const nextVerifiedAt = Math.max(latest.verified_at ?? latest.captured_at, capturedAt);
        const coalesced: CreationMetricSnapshot = {
          ...latest,
          verified_at: nextVerifiedAt,
        };
        latestByPubCache.set(pubRow.id, coalesced);
        recorded.push(coalesced);
        affectedWorkIds.add(pubRow.work_id);
        statements.push({
          sql: 'UPDATE creation_metric_snapshots SET verified_at = ? WHERE id = ?',
          params: [nextVerifiedAt, latest.id],
        });
        continue;
      }

      latestByPubCache.set(pubRow.id, candidate);
      recorded.push(candidate);
      affectedWorkIds.add(pubRow.work_id);
      statements.push(metricInsertStatement(candidate));
    }

    for (const workId of affectedWorkIds) {
      statements.push(markDirtyStatement(creationMetricsVaultPath(workId), 'metrics', workId, false, now));
    }

    if (statements.length > 0) await this.runBatch(statements);
    return { recorded, skipped };
  }

  async queryMetrics(req: Extract<CreationRequest, { operation: 'query_metrics' }>): Promise<{
    comparisons?: CreationMetricComparisonRow[];
    snapshots?: CreationMetricSnapshot[];
  }> {
    const mode = req.mode ?? (req.publication_id ? 'timeline' : 'latest');

    if (mode === 'timeline') {
      if (req.publication_id) {
        const rows = await this.queryRows<MetricRow>(
          'SELECT * FROM creation_metric_snapshots WHERE publication_id = ? ORDER BY captured_at ASC',
          [req.publication_id],
        );
        return { snapshots: rows.map(mapMetricRow) };
      }
      if (req.work_id) {
        const rows = await this.queryRows<MetricRow>(
          `SELECT m.* FROM creation_metric_snapshots m
           JOIN creation_publications p ON p.id = m.publication_id
           WHERE p.work_id = ?
           ORDER BY m.captured_at ASC`,
          [req.work_id],
        );
        return { snapshots: rows.map(mapMetricRow) };
      }
      return { snapshots: [] };
    }

    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE archived_at IS NULL');
    const workById = new Map(workRows.map((w) => [w.id, mapWorkRow(w)]));
    const tplRows = await this.queryRows<TemplateRow>('SELECT * FROM creation_templates');
    const tplById = new Map(tplRows.map((t) => [t.id, mapTemplateRow(t)]));

    const pubClauses: string[] = [];
    const pubParams: unknown[] = [];
    if (req.work_id) { pubClauses.push('work_id = ?'); pubParams.push(req.work_id); }
    if (req.platform) { pubClauses.push('platform = ?'); pubParams.push(req.platform); }
    const pubWhere = pubClauses.length > 0 ? `WHERE ${pubClauses.join(' AND ')}` : '';
    const pubRows = await this.queryRows<PublicationRow>(`SELECT * FROM creation_publications ${pubWhere}`, pubParams);

    const metricRows = await this.queryRows<MetricRow>('SELECT * FROM creation_metric_snapshots ORDER BY captured_at ASC');
    const metricsByPub = new Map<string, CreationMetricSnapshot[]>();
    for (const row of metricRows) {
      const list = metricsByPub.get(row.publication_id) ?? [];
      list.push(mapMetricRow(row));
      metricsByPub.set(row.publication_id, list);
    }

    const now = this.now();
    const comparisons: CreationMetricComparisonRow[] = [];
    for (const pubRow of pubRows) {
      const work = workById.get(pubRow.work_id);
      if (!work) continue;
      if (req.kind && work.kind !== req.kind) continue;
      if (req.series_id && work.series_id !== req.series_id) continue;
      if (req.template_id && work.template_id !== req.template_id) continue;

      const snaps = metricsByPub.get(pubRow.id);
      if (!snaps || snaps.length === 0) continue;

      const latestReal = snaps[snaps.length - 1];
      const prevReal = snaps.length >= 2 ? snaps[snaps.length - 2] : null;
      const latestCapturedAt = Math.max(latestReal.verified_at ?? latestReal.captured_at, latestReal.captured_at);
      const currentAgeHours = computeHoursSincePublish(pubRow.published_at, now);

      let chosen: CreationMetricSnapshot;
      let windowMatch: CreationWindowMatchKind = 'latest';
      let windowTargetHours: number | null = null;
      let windowAnchorHours: [number, number] | null = null;

      if (mode === 'window' && typeof req.target_hours === 'number' && req.target_hours > 0) {
        windowTargetHours = req.target_hours;
        const resolved = resolveWindowSnapshot(snaps, req.target_hours);
        chosen = resolved.snapshot;
        windowMatch = resolved.match;
        windowAnchorHours = resolved.anchorHours;
      } else {
        chosen = latestReal;
      }

      const deltaViews =
        mode === 'latest'
        && prevReal
        && typeof latestReal.views === 'number'
        && typeof prevReal.views === 'number'
          ? latestReal.views - prevReal.views
          : null;

      const growthPoints: CreationGrowthPoint[] = [];
      for (const s of snaps) {
        if (typeof s.hours_since_publish === 'number' && Number.isFinite(s.hours_since_publish) && typeof s.views === 'number') {
          growthPoints.push({
            hours: s.hours_since_publish,
            views: s.views,
            captured_at: s.captured_at,
          });
        }
      }

      const tpl = work.template_id ? tplById.get(work.template_id) : undefined;
      const prevTpl = work.previous_template_id ? tplById.get(work.previous_template_id) : undefined;
      const durationSec = typeof work.production_meta?.duration_sec === 'number'
        ? work.production_meta.duration_sec
        : (work.artifacts.find((a) => typeof a.duration_sec === 'number')?.duration_sec ?? null);

      comparisons.push({
        work_id: work.id,
        work_title: work.title,
        work_kind: work.kind,
        series_id: work.series_id,
        series_title: work.series_title,
        slug: work.slug,
        template_id: work.template_id ?? null,
        template_version: tpl?.version ?? null,
        template_title: tpl?.title ?? null,
        previous_template_id: work.previous_template_id ?? null,
        previous_template_version: prevTpl?.version ?? null,
        duration_sec: durationSec,
        publication_id: pubRow.id,
        platform: pubRow.platform,
        platform_title: pubRow.platform_title || work.title,
        platform_url: pubRow.platform_url,
        published_at: pubRow.published_at,
        snapshot: chosen,
        engagement_rate: computeEngagementRate(chosen),
        window_match: windowMatch,
        window_target_hours: windowTargetHours,
        window_anchor_hours: windowAnchorHours,
        delta_views: deltaViews,
        previous_captured_at: prevReal?.captured_at ?? null,
        latest_captured_at: latestCapturedAt,
        current_age_hours: currentAgeHours,
        snapshot_count: snaps.length,
        growth_points: growthPoints,
      });
    }

    comparisons.sort((a, b) => (b.snapshot.views ?? -1) - (a.snapshot.views ?? -1));
    const limit = typeof req.limit === 'number' && req.limit > 0 ? Math.min(req.limit, 200) : 100;
    return { comparisons: comparisons.slice(0, limit) };
  }

  async listAssets(filter: Extract<CreationRequest, { operation: 'list_assets' }>): Promise<CreationAsset[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.queryRows<AssetRow>(
      `SELECT * FROM creation_assets ${where} ORDER BY updated_at DESC`,
      params,
    );
    const q = filter.query?.trim().toLowerCase();
    const mapped = rows.map(mapAssetRow).filter((asset) => {
      if (!q) return true;
      return asset.title.toLowerCase().includes(q)
        || asset.description.toLowerCase().includes(q)
        || asset.tags.some((t) => t.toLowerCase().includes(q));
    });
    return Promise.all(
      mapped.map(async (asset) => {
        if (!asset.local_path) return asset;
        const st = await this.statLocalPath(asset.local_path);
        return { ...asset, local_exists: st.exists };
      }),
    );
  }

  async upsertAsset(input: CreationUpsertAssetInput): Promise<CreationAsset> {
    const now = this.now();
    const id = input.id?.trim() || `asset_${this.randomId().slice(0, 12)}`;
    const existingRows = await this.queryRows<AssetRow>('SELECT * FROM creation_assets WHERE id = ?', [id]);
    const existing = existingRows.length > 0 ? mapAssetRow(existingRows[0]) : null;

    const title = (input.title ?? existing?.title ?? '').trim();
    if (!title) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '资产标题不能为空');
    }

    const localPath = input.local_path !== undefined ? (input.local_path?.trim() || null) : (existing?.local_path ?? null);
    const st = localPath ? await this.statLocalPath(localPath) : null;
    const deviceHint = input.device_hint !== undefined
      ? (input.device_hint?.trim() || null)
      : (existing?.device_hint ?? (st?.exists ? this.deviceHint() : null));

    const asset: CreationAsset = {
      id,
      kind: (input.kind ?? existing?.kind ?? 'template').trim() || 'template',
      title: title.slice(0, 300),
      description: (input.description ?? existing?.description ?? '').slice(0, 8000),
      tags: input.tags !== undefined ? sanitizeTags(input.tags) : (existing?.tags ?? []),
      url: input.url !== undefined ? (input.url?.trim() || null) : (existing?.url ?? null),
      local_path: localPath,
      device_hint: deviceHint,
      local_exists: st?.exists,
      cloud_ref: input.cloud_ref !== undefined ? input.cloud_ref : (existing?.cloud_ref ?? null),
      knowledge_links: input.knowledge_links !== undefined ? input.knowledge_links.slice(0, 40) : (existing?.knowledge_links ?? []),
      meta: input.meta !== undefined ? input.meta : (existing?.meta ?? {}),
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    await this.runBatch([
      assetInsertStatement(asset),
      markDirtyStatement(creationAssetVaultPath(asset.id), 'asset', asset.id, false, now),
    ]);
    return asset;
  }

  async deleteAsset(id: string): Promise<void> {
    const now = this.now();
    await this.runBatch([
      { sql: 'DELETE FROM creation_assets WHERE id = ?', params: [id] },
      markDirtyStatement(creationAssetVaultPath(id), 'asset', id, true, now),
    ]);
  }

  async listTemplates(filter: Extract<CreationRequest, { operation: 'list_templates' }>): Promise<CreationTemplate[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    if (filter.series_id) { clauses.push('series_id = ?'); params.push(filter.series_id); }
    if (filter.status) { clauses.push('status = ?'); params.push(filter.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const q = filter.query?.trim().toLowerCase();
    const columns = filter.omit_content && !q
      ? `id, kind, series_id, series_title, version, title, summary, '' AS content_md,
         parent_template_id, status, tags_json, knowledge_links_json, meta_json, created_at, updated_at`
      : '*';
    const rows = await this.queryRows<TemplateRow>(
      `SELECT ${columns} FROM creation_templates ${where} ORDER BY COALESCE(series_id, '') ASC, created_at ASC`,
      params,
    );
    return rows.map(mapTemplateRow).filter((tpl) => {
      if (!q) return true;
      return tpl.title.toLowerCase().includes(q)
        || tpl.version.toLowerCase().includes(q)
        || tpl.summary.toLowerCase().includes(q)
        || tpl.content_md.toLowerCase().includes(q)
        || (tpl.series_title?.toLowerCase().includes(q) ?? false)
        || tpl.tags.some((tag) => tag.toLowerCase().includes(q));
    });
  }

  async getTemplate(id: string): Promise<CreationTemplate | null> {
    const rows = await this.queryRows<TemplateRow>('SELECT * FROM creation_templates WHERE id = ?', [id]);
    if (rows.length === 0) return null;
    return mapTemplateRow(rows[0]);
  }

  async upsertTemplate(input: CreationUpsertTemplateInput): Promise<CreationTemplate> {
    const now = this.now();
    const id = input.id?.trim() || `tpl_${this.randomId().slice(0, 12)}`;
    const existingRows = await this.queryRows<TemplateRow>('SELECT * FROM creation_templates WHERE id = ?', [id]);
    const existing = existingRows.length > 0 ? mapTemplateRow(existingRows[0]) : null;

    const title = (input.title ?? existing?.title ?? '').trim();
    if (!title) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '模板标题不能为空');
    }

    const version = (input.version ?? existing?.version ?? 'V1').trim().slice(0, 40) || 'V1';
    const rawStatus = input.status ?? existing?.status ?? 'active';
    const status: CreationTemplateStatus =
      rawStatus === 'draft' || rawStatus === 'archived' ? rawStatus : 'active';
    const parentId = input.parent_template_id !== undefined
      ? (input.parent_template_id?.trim() || null)
      : (existing?.parent_template_id ?? null);

    const template: CreationTemplate = {
      id,
      kind: (input.kind ?? existing?.kind ?? 'video').trim() || 'video',
      series_id: input.series_id !== undefined ? (input.series_id?.trim() || null) : (existing?.series_id ?? null),
      series_title: input.series_title !== undefined ? (input.series_title?.trim() || null) : (existing?.series_title ?? null),
      version,
      title: title.slice(0, 300),
      summary: (input.summary ?? existing?.summary ?? '').slice(0, 2000),
      content_md: (input.content_md ?? existing?.content_md ?? '').slice(0, 200_000),
      parent_template_id: parentId === id ? null : parentId,
      status,
      tags: input.tags !== undefined ? sanitizeTags(input.tags) : (existing?.tags ?? []),
      knowledge_links: input.knowledge_links !== undefined ? input.knowledge_links.slice(0, 40) : (existing?.knowledge_links ?? []),
      meta: input.meta !== undefined ? input.meta : (existing?.meta ?? {}),
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    await this.runBatch([
      templateInsertStatement(template),
      markDirtyStatement(creationTemplateVaultPath(template.id), 'template', template.id, false, now),
    ]);
    return template;
  }

  async deleteTemplate(id: string): Promise<void> {
    const now = this.now();
    const affectedWorks = await this.queryRows<{ id: string }>(
      'SELECT id FROM creation_works WHERE template_id = ? OR previous_template_id = ?',
      [id, id],
    );
    const affectedChildren = await this.queryRows<{ id: string }>(
      'SELECT id FROM creation_templates WHERE parent_template_id = ?',
      [id],
    );

    const statements: Array<{ sql: string; params?: unknown[] }> = [
      { sql: 'UPDATE creation_works SET template_id = NULL, updated_at = ? WHERE template_id = ?', params: [now, id] },
      { sql: 'UPDATE creation_works SET previous_template_id = NULL, updated_at = ? WHERE previous_template_id = ?', params: [now, id] },
      { sql: 'UPDATE creation_templates SET parent_template_id = NULL, updated_at = ? WHERE parent_template_id = ?', params: [now, id] },
      { sql: 'DELETE FROM creation_templates WHERE id = ?', params: [id] },
      markDirtyStatement(creationTemplateVaultPath(id), 'template', id, true, now),
    ];

    for (const w of affectedWorks) {
      statements.push(markDirtyStatement(creationWorkVaultPath(w.id), 'work', w.id, false, now));
    }
    for (const child of affectedChildren) {
      if (child.id !== id) {
        statements.push(markDirtyStatement(creationTemplateVaultPath(child.id), 'template', child.id, false, now));
      }
    }

    await this.runBatch(statements);
  }

  // ---------------------------------------------------------------------------
  // Personal Blog Article Bundles, Content Graph, and Site Schema
  // ---------------------------------------------------------------------------

  async getArticleBundle(workId: string): Promise<BlogArticleBundle | null> {
    const rows = await this.queryRows<ArticleBundleRow>(
      'SELECT * FROM creation_article_bundles WHERE work_id = ?',
      [workId],
    );
    if (rows.length > 0) return mapArticleBundleRow(rows[0]);
    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [workId]);
    if (workRows.length === 0) return null;
    const work = mapWorkRow(workRows[0]);
    const fm = defaultBlogFrontmatter(work);
    const leaf = fm.slug || extractLeafSlug(work.slug || work.id);
    return {
      work_id: work.id,
      blog_slug: computeCanonicalBlogSlug(fm.channel, fm.column, leaf),
      frontmatter: fm,
      content_md: '',
      embeds: [],
      media_refs: [],
      publish_enabled: false,
      published_rev: null,
      published_hash: null,
      published_at: null,
      updated_at: work.updated_at,
    };
  }

  async listArticleBundles(includeContent = false): Promise<BlogArticleBundle[]> {
    const cols = includeContent
      ? '*'
      : `work_id, blog_slug, frontmatter_json, '' AS content_md, embeds_json, media_refs_json,
         publish_enabled, published_rev, published_hash, published_at, updated_at`;
    const rows = await this.queryRows<ArticleBundleRow>(
      `SELECT ${cols} FROM creation_article_bundles ORDER BY updated_at DESC`,
    );
    return rows.map(mapArticleBundleRow);
  }

  async upsertArticleBundle(input: BlogArticleBundleInput): Promise<BlogArticleBundle> {
    const workId = input.work_id?.trim();
    if (!workId) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', 'work_id 必填');
    }
    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [workId]);
    if (workRows.length === 0) {
      throw new CreationStudioError('CREATION_NOT_FOUND', `未找到作品: ${workId}`);
    }
    const work = mapWorkRow(workRows[0]);
    const existingRows = await this.queryRows<ArticleBundleRow>(
      'SELECT * FROM creation_article_bundles WHERE work_id = ?',
      [workId],
    );
    const existing = existingRows.length > 0 ? mapArticleBundleRow(existingRows[0]) : null;
    const now = this.now();

    const baseFm = existing?.frontmatter ?? defaultBlogFrontmatter(work);
    const frontmatter = normalizeBlogFrontmatter(input.frontmatter, baseFm);
    const leafSlug = frontmatter.slug?.trim()
      || (input.blog_slug ? extractLeafSlug(input.blog_slug) : '')
      || (existing?.blog_slug ? extractLeafSlug(existing.blog_slug) : '')
      || extractLeafSlug(work.slug || work.id);
    const blogSlug = (input.blog_slug?.trim() && input.blog_slug.includes('/'))
      ? input.blog_slug.trim()
      : computeCanonicalBlogSlug(frontmatter.channel, frontmatter.column, leafSlug);

    const bundle: BlogArticleBundle = {
      work_id: workId,
      blog_slug: blogSlug,
      frontmatter,
      content_md: input.content_md !== undefined ? input.content_md.slice(0, 1_500_000) : (existing?.content_md ?? ''),
      embeds: input.embeds !== undefined ? input.embeds : (existing?.embeds ?? []),
      media_refs: input.media_refs !== undefined ? input.media_refs : (existing?.media_refs ?? []),
      publish_enabled: input.publish_enabled !== undefined ? input.publish_enabled : (existing?.publish_enabled ?? false),
      published_rev: input.published_rev !== undefined ? input.published_rev : (existing?.published_rev ?? null),
      published_hash: input.published_hash !== undefined ? input.published_hash : (existing?.published_hash ?? null),
      published_at: input.published_at !== undefined ? input.published_at : (existing?.published_at ?? null),
      updated_at: now,
    };

    const statements: Array<{ sql: string; params?: unknown[] }> = [
      articleBundleInsertStatement(bundle),
      markDirtyStatement(creationArticleVaultPath(workId), 'article', workId, false, now),
    ];

    // Keep CreationWork title/summary/tags/slug aligned with the blog article metadata
    const nextTitle = frontmatter.title.trim() || work.title;
    const nextSummary = frontmatter.excerpt || work.summary;
    const nextTags = frontmatter.tags.length > 0 ? sanitizeTags(frontmatter.tags) : work.tags;
    const nextSlug = leafSlug || work.slug;
    if (
      nextTitle !== work.title
      || nextSummary !== work.summary
      || nextSlug !== work.slug
      || JSON.stringify(nextTags) !== JSON.stringify(work.tags)
    ) {
      const updatedWork: CreationWork = {
        ...work,
        title: nextTitle.slice(0, 300),
        summary: nextSummary.slice(0, 8000),
        slug: nextSlug,
        tags: nextTags,
        updated_at: now,
      };
      statements.push(workInsertStatement(updatedWork));
      statements.push(markDirtyStatement(creationWorkVaultPath(workId), 'work', workId, false, now));
    }

    await this.runBatch(statements);
    return bundle;
  }

  async getBlogGraph(): Promise<BlogContentGraph> {
    const rows = await this.queryRows<BlogGraphRow>(
      'SELECT * FROM creation_blog_graph WHERE id = ?',
      ['default'],
    );
    if (rows.length === 0) {
      return { trails: [], relations: [], updated_at: 0 };
    }
    return {
      trails: parseJson<BlogContentGraph['trails']>(rows[0].trails_json, []),
      relations: parseJson<BlogContentGraph['relations']>(rows[0].relations_json, []),
      updated_at: rows[0].updated_at,
    };
  }

  async updateBlogGraph(input: {
    trails: BlogContentGraph['trails'];
    relations: BlogContentGraph['relations'];
  }): Promise<BlogContentGraph> {
    const now = this.now();
    const graph: BlogContentGraph = {
      trails: Array.isArray(input.trails) ? input.trails : [],
      relations: Array.isArray(input.relations) ? input.relations : [],
      updated_at: now,
    };
    await this.runBatch([
      blogGraphInsertStatement(graph),
      markDirtyStatement(CREATION_BLOG_GRAPH_VAULT_PATH, 'blog_graph', 'default', false, now),
    ]);
    return graph;
  }

  async getBlogSiteSchema(): Promise<BlogSiteSchema> {
    const rows = await this.queryRows<BlogSchemaRow>(
      'SELECT * FROM creation_blog_schema WHERE id = ?',
      ['default'],
    );
    if (rows.length === 0) return DEFAULT_BLOG_SITE_SCHEMA;
    const parsed = parseJson<BlogSiteSchema | null>(rows[0].schema_json, null);
    return parsed ?? DEFAULT_BLOG_SITE_SCHEMA;
  }

  async saveBlogSiteSchema(schema: BlogSiteSchema): Promise<BlogSiteSchema> {
    const now = this.now();
    const normalized: BlogSiteSchema = {
      version: schema.version || 1,
      channels: schema.channels && Object.keys(schema.channels).length > 0
        ? schema.channels
        : DEFAULT_BLOG_SITE_SCHEMA.channels,
      deprecated_tags: schema.deprecated_tags ?? DEFAULT_BLOG_SITE_SCHEMA.deprecated_tags,
      max_recommended_tags: schema.max_recommended_tags || DEFAULT_BLOG_SITE_SCHEMA.max_recommended_tags,
      mdx_components: Array.isArray(schema.mdx_components) && schema.mdx_components.length > 0
        ? schema.mdx_components
        : DEFAULT_BLOG_SITE_SCHEMA.mdx_components,
      fetched_at: schema.fetched_at ?? now,
    };
    await this.runStatement(
      'INSERT OR REPLACE INTO creation_blog_schema (id, schema_json, updated_at) VALUES (?, ?, ?)',
      ['default', JSON.stringify(normalized), now],
    );
    return normalized;
  }

  async exportArticleBundle(workId: string): Promise<BlogArticleBundle | null> {
    const rows = await this.queryRows<ArticleBundleRow>(
      'SELECT * FROM creation_article_bundles WHERE work_id = ?',
      [workId],
    );
    return rows.length > 0 ? mapArticleBundleRow(rows[0]) : null;
  }

  async exportBlogGraph(): Promise<BlogContentGraph | null> {
    const rows = await this.queryRows<BlogGraphRow>(
      'SELECT * FROM creation_blog_graph WHERE id = ?',
      ['default'],
    );
    if (rows.length === 0) return null;
    return {
      trails: parseJson<BlogContentGraph['trails']>(rows[0].trails_json, []),
      relations: parseJson<BlogContentGraph['relations']>(rows[0].relations_json, []),
      updated_at: rows[0].updated_at,
    };
  }

  async applyRemoteArticleBundle(
    bundle: BlogArticleBundle,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      articleBundleInsertStatement(bundle),
      upsertSyncStateStatement(sync.path, 'article', bundle.work_id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  async applyRemoteDeleteArticleBundle(
    workId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      { sql: 'DELETE FROM creation_article_bundles WHERE work_id = ?', params: [workId] },
      upsertSyncStateStatement(sync.path, 'article', workId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteBlogGraph(
    graph: BlogContentGraph,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      blogGraphInsertStatement(graph),
      upsertSyncStateStatement(sync.path, 'blog_graph', 'default', sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Sync state, export, initial seed, and remote apply helpers
  // ---------------------------------------------------------------------------

  async getSyncMeta(key: string): Promise<string | null> {
    const rows = await this.queryRows<{ value: string }>(
      'SELECT value FROM creation_sync_meta WHERE key = ?',
      [key],
    );
    return rows[0]?.value ?? null;
  }

  async setSyncMeta(key: string, value: string): Promise<void> {
    await this.runStatement(
      'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)',
      [key, value],
    );
  }

  async getSyncStatus(): Promise<CreationSyncStatus> {
    const metaRows = await this.queryRows<{ key: string; value: string }>('SELECT key, value FROM creation_sync_meta');
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));
    const dirtyRows = await this.queryRows<{ count: number }>(
      'SELECT COUNT(*) AS count FROM creation_sync_files WHERE dirty = 1',
    );
    const cursorRaw = Number(meta.get('cursor') ?? '0');
    const lastSyncedRaw = Number(meta.get('last_synced_at') ?? '');
    return {
      scope: meta.get('scope') ?? null,
      cursor: Number.isSafeInteger(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0,
      pending_count: Number(dirtyRows[0]?.count ?? 0),
      last_synced_at: Number.isFinite(lastSyncedRaw) && lastSyncedRaw > 0 ? lastSyncedRaw : null,
      last_error: meta.get('last_error') || null,
    };
  }

  async resetSyncScope(scope: string): Promise<void> {
    const now = this.now();
    await this.runBatch([
      { sql: 'DELETE FROM creation_sync_files' },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['scope', scope] },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['cursor', '0'] },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['initial_seeded', '0'] },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['vault_registered_scope', ''] },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['last_error', ''] },
      { sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)', params: ['scope_updated_at', String(now)] },
    ]);
  }

  /**
   * One-time lossless migration for existing local records created before Vault sync existed.
   * Marks any pre-existing local work, metric group, template, asset, and settings as dirty
   * without overwriting entries already tracked in creation_sync_files.
   */
  async seedUnsyncedLocalEntities(): Promise<number> {
    const already = await this.getSyncMeta('initial_seeded');
    if (already === '1') return 0;

    const now = this.now();
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    const insertIgnoreSql = `INSERT OR IGNORE INTO creation_sync_files (
      path, entity_kind, entity_id, remote_revision, remote_hash, dirty, deleted, updated_at
    ) VALUES (?, ?, ?, 0, NULL, 1, 0, ?)`;

    const works = await this.queryRows<{ id: string; updated_at: number }>('SELECT id, updated_at FROM creation_works');
    for (const w of works) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationWorkVaultPath(w.id), 'work', w.id, w.updated_at || now],
      });
    }

    const metricWorks = await this.queryRows<{ work_id: string }>(
      `SELECT DISTINCT p.work_id AS work_id
       FROM creation_metric_snapshots m
       JOIN creation_publications p ON p.id = m.publication_id`,
    );
    for (const mw of metricWorks) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationMetricsVaultPath(mw.work_id), 'metrics', mw.work_id, now],
      });
    }

    const templates = await this.queryRows<{ id: string; updated_at: number }>('SELECT id, updated_at FROM creation_templates');
    for (const tpl of templates) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationTemplateVaultPath(tpl.id), 'template', tpl.id, tpl.updated_at || now],
      });
    }

    const assets = await this.queryRows<{ id: string; updated_at: number }>('SELECT id, updated_at FROM creation_assets');
    for (const asset of assets) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationAssetVaultPath(asset.id), 'asset', asset.id, asset.updated_at || now],
      });
    }

    const settingsRows = await this.queryRows<{ key: string }>('SELECT key FROM creation_settings LIMIT 1');
    if (settingsRows.length > 0) {
      statements.push({
        sql: insertIgnoreSql,
        params: [CREATION_SETTINGS_VAULT_PATH, 'settings', 'settings', now],
      });
    }

    const articleRows = await this.queryRows<{ work_id: string; updated_at: number }>(
      'SELECT work_id, updated_at FROM creation_article_bundles',
    );
    for (const art of articleRows) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationArticleVaultPath(art.work_id), 'article', art.work_id, art.updated_at || now],
      });
    }

    const graphRows = await this.queryRows<{ updated_at: number }>(
      'SELECT updated_at FROM creation_blog_graph WHERE id = ?',
      ['default'],
    );
    if (graphRows.length > 0) {
      statements.push({
        sql: insertIgnoreSql,
        params: [CREATION_BLOG_GRAPH_VAULT_PATH, 'blog_graph', 'default', graphRows[0].updated_at || now],
      });
    }

    const stationRows = await this.queryRows<{ id: string; updated_at: number }>(
      'SELECT id, updated_at FROM creation_stations',
    );
    for (const st of stationRows) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationStationVaultPath(st.id), 'station', st.id, st.updated_at || now],
      });
    }

    const stampRows = await this.queryRows<{ id: string; updated_at: number }>(
      'SELECT id, updated_at FROM creation_stamps',
    );
    for (const rec of stampRows) {
      statements.push({
        sql: insertIgnoreSql,
        params: [creationStampVaultPath(rec.id), 'stamp', rec.id, rec.updated_at || now],
      });
    }

    const routeRows = await this.queryRows<{ updated_at: number }>(
      'SELECT MAX(updated_at) AS updated_at FROM creation_station_routes',
    );
    if (routeRows[0]?.updated_at) {
      statements.push({
        sql: insertIgnoreSql,
        params: [CREATION_STAMP_ROUTES_VAULT_PATH, 'stamp_routes', 'default', routeRows[0].updated_at],
      });
    }

    const journeyRows = await this.queryRows<{ updated_at: number }>(
      'SELECT MAX(updated_at) AS updated_at FROM creation_stamp_journeys',
    );
    if (journeyRows[0]?.updated_at) {
      statements.push({
        sql: insertIgnoreSql,
        params: [CREATION_STAMP_JOURNEYS_VAULT_PATH, 'stamp_journeys', 'default', journeyRows[0].updated_at],
      });
    }

    statements.push({
      sql: 'INSERT OR REPLACE INTO creation_sync_meta (key, value) VALUES (?, ?)',
      params: ['initial_seeded', '1'],
    });

    await this.runBatch(statements);
    return statements.length - 1;
  }

  async getSyncFile(vaultPath: string): Promise<CreationSyncFileRow | null> {
    const rows = await this.queryRows<CreationSyncFileRow>(
      'SELECT * FROM creation_sync_files WHERE path = ?',
      [vaultPath],
    );
    return rows[0] ?? null;
  }

  async listDirtySyncFiles(limit = 30): Promise<CreationSyncFileRow[]> {
    return this.queryRows<CreationSyncFileRow>(
      'SELECT * FROM creation_sync_files WHERE dirty = 1 ORDER BY updated_at ASC LIMIT ?',
      [limit],
    );
  }

  async markSyncFileClean(
    vaultPath: string,
    entityKind: CreationSyncEntityKind,
    entityId: string,
    remoteRevision: number,
    remoteHash: string | null,
    deleted: boolean,
  ): Promise<void> {
    await this.runBatch([
      upsertSyncStateStatement(vaultPath, entityKind, entityId, remoteRevision, remoteHash, false, deleted, this.now()),
    ]);
  }

  async exportWorkBundle(workId: string): Promise<{ work: CreationWork; publications: CreationPublication[] } | null> {
    const workRows = await this.queryRows<WorkRow>('SELECT * FROM creation_works WHERE id = ?', [workId]);
    if (workRows.length === 0) return null;
    const rawWork = mapWorkRow(workRows[0]);
    const work: CreationWork = {
      ...rawWork,
      artifacts: rawWork.artifacts.map(stripArtifactTransient),
    };
    const pubRows = await this.queryRows<PublicationRow>(
      'SELECT * FROM creation_publications WHERE work_id = ? ORDER BY created_at ASC, id ASC',
      [workId],
    );
    return { work, publications: pubRows.map(mapPublicationRow) };
  }

  async exportWorkMetrics(workId: string): Promise<CreationMetricSnapshot[]> {
    const rows = await this.queryRows<MetricRow>(
      `SELECT m.* FROM creation_metric_snapshots m
       JOIN creation_publications p ON p.id = m.publication_id
       WHERE p.work_id = ?
       ORDER BY m.captured_at ASC, m.id ASC`,
      [workId],
    );
    return rows.map(mapMetricRow);
  }

  async exportTemplate(templateId: string): Promise<CreationTemplate | null> {
    return this.getTemplate(templateId);
  }

  async exportAsset(assetId: string): Promise<CreationAsset | null> {
    const rows = await this.queryRows<AssetRow>('SELECT * FROM creation_assets WHERE id = ?', [assetId]);
    if (rows.length === 0) return null;
    return stripAssetTransient(mapAssetRow(rows[0]));
  }

  async exportSettings(): Promise<{ settings: CreationSettings; updated_at: number }> {
    const rows = await this.queryRows<{ key: string; value: string }>('SELECT key, value FROM creation_settings');
    const byKey = new Map(rows.map((r) => [r.key, r.value]));
    const savedPlatforms = parseJson<Record<string, string[]> | null>(byKey.get('default_platforms_by_kind'), null);
    const updatedAt = Number(byKey.get('settings_updated_at') ?? '0');
    return {
      settings: {
        default_platforms_by_kind: savedPlatforms ?? { ...DEFAULT_CREATION_PLATFORMS_BY_KIND },
      },
      updated_at: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
    };
  }

  async applyRemoteWorkBundle(
    work: CreationWork,
    publications: CreationPublication[],
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    const existingPubs = await this.queryRows<{ id: string }>(
      'SELECT id FROM creation_publications WHERE work_id = ?',
      [work.id],
    );
    const incomingIds = new Set(publications.map((p) => p.id));
    const statements: Array<{ sql: string; params?: unknown[] }> = [workInsertStatement(work)];
    for (const oldPub of existingPubs) {
      if (!incomingIds.has(oldPub.id)) {
        statements.push({ sql: 'DELETE FROM creation_publications WHERE id = ?', params: [oldPub.id] });
      }
    }
    for (const pub of publications) {
      statements.push(publicationInsertStatement({ ...pub, work_id: work.id }));
    }
    statements.push(
      upsertSyncStateStatement(sync.path, 'work', work.id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    );
    await this.runBatch(statements);
  }

  async applyRemoteDeleteWork(
    workId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    const pubRows = await this.queryRows<{ id: string }>('SELECT id FROM creation_publications WHERE work_id = ?', [workId]);
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    for (const pub of pubRows) {
      statements.push({ sql: 'DELETE FROM creation_metric_snapshots WHERE publication_id = ?', params: [pub.id] });
    }
    statements.push({ sql: 'DELETE FROM creation_publications WHERE work_id = ?', params: [workId] });
    statements.push({ sql: 'DELETE FROM creation_works WHERE id = ?', params: [workId] });
    statements.push(
      upsertSyncStateStatement(sync.path, 'work', workId, sync.remoteRevision, null, false, true, this.now()),
    );
    await this.runBatch(statements);
  }

  async applyRemoteMetrics(
    workId: string,
    snapshots: CreationMetricSnapshot[],
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    const statements: Array<{ sql: string; params?: unknown[] }> = [
      {
        sql: `DELETE FROM creation_metric_snapshots
              WHERE publication_id IN (SELECT id FROM creation_publications WHERE work_id = ?)`,
        params: [workId],
      },
    ];
    for (const snap of snapshots) {
      statements.push(metricInsertStatement(snap));
    }
    statements.push(
      upsertSyncStateStatement(sync.path, 'metrics', workId, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    );
    await this.runBatch(statements);
  }

  async applyRemoteDeleteMetrics(
    workId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      {
        sql: `DELETE FROM creation_metric_snapshots
              WHERE publication_id IN (SELECT id FROM creation_publications WHERE work_id = ?)`,
        params: [workId],
      },
      upsertSyncStateStatement(sync.path, 'metrics', workId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteTemplate(
    template: CreationTemplate,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      templateInsertStatement(template),
      upsertSyncStateStatement(sync.path, 'template', template.id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  async applyRemoteDeleteTemplate(
    templateId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      { sql: 'UPDATE creation_works SET template_id = NULL WHERE template_id = ?', params: [templateId] },
      { sql: 'UPDATE creation_works SET previous_template_id = NULL WHERE previous_template_id = ?', params: [templateId] },
      { sql: 'UPDATE creation_templates SET parent_template_id = NULL WHERE parent_template_id = ?', params: [templateId] },
      { sql: 'DELETE FROM creation_templates WHERE id = ?', params: [templateId] },
      upsertSyncStateStatement(sync.path, 'template', templateId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteAsset(
    asset: CreationAsset,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      assetInsertStatement(asset),
      upsertSyncStateStatement(sync.path, 'asset', asset.id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  async applyRemoteDeleteAsset(
    assetId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      { sql: 'DELETE FROM creation_assets WHERE id = ?', params: [assetId] },
      upsertSyncStateStatement(sync.path, 'asset', assetId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteSettings(
    settings: CreationSettings,
    updatedAt: number,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      {
        sql: 'INSERT OR REPLACE INTO creation_settings (key, value) VALUES (?, ?)',
        params: ['default_platforms_by_kind', JSON.stringify(settings.default_platforms_by_kind)],
      },
      {
        sql: 'INSERT OR REPLACE INTO creation_settings (key, value) VALUES (?, ?)',
        params: ['settings_updated_at', String(updatedAt)],
      },
      upsertSyncStateStatement(sync.path, 'settings', 'settings', sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  // -------------------------------------------------------------------------
  // Station Stamps Collection Studio (CRUD + Vault sync helpers)
  // -------------------------------------------------------------------------

  private mapStationRow(row: Record<string, unknown>): StampStation {
    const rawRegion = String(row.region ?? '近畿');
    const region: StampRegion = isValidStampRegion(rawRegion) ? rawRegion : '近畿';
    const rawStatus = String(row.stamp_status ?? 'unknown');
    const stampStatus: StationStampStatus =
      rawStatus === 'active' || rawStatus === 'removed' || rawStatus === 'seasonal' ? rawStatus : 'unknown';
    return {
      id: String(row.id ?? ''),
      name: String(row.name ?? ''),
      line: String(row.line ?? ''),
      city: String(row.city ?? ''),
      prefecture: String(row.prefecture ?? ''),
      region,
      operator: typeof row.operator === 'string' && row.operator ? row.operator : undefined,
      address: typeof row.address === 'string' && row.address ? row.address : undefined,
      lat: typeof row.lat === 'number' && Number.isFinite(row.lat) ? row.lat : undefined,
      lng: typeof row.lng === 'number' && Number.isFinite(row.lng) ? row.lng : undefined,
      stamp_status: stampStatus,
      rail_diagram: parseJson<StationRailDiagram | null>(
        typeof row.rail_diagram_json === 'string' ? row.rail_diagram_json : null,
        null,
      ),
      updated_at: Number(row.updated_at ?? 0) || 0,
    };
  }

  private mapStampRow(row: Record<string, unknown>): StampRecord {
    const rawImages = parseJson<Partial<StampImages>>(
      typeof row.images_json === 'string' ? row.images_json : null,
      {},
    );
    const sizeRaw = String(row.size ?? 'square');
    const size: StampRecord['size'] = sizeRaw === 'wide' || sizeRaw === 'large' ? sizeRaw : 'square';
    return {
      id: String(row.id ?? ''),
      station_id: String(row.station_id ?? ''),
      date: String(row.date ?? ''),
      date_placeholder: Number(row.date_placeholder ?? 0) === 1,
      collected_at: typeof row.collected_at === 'string' && row.collected_at ? row.collected_at : undefined,
      images: {
        stamp: typeof rawImages.stamp === 'string' ? rawImages.stamp : '',
        ...(typeof rawImages.station === 'string' && rawImages.station ? { station: rawImages.station } : {}),
        ...(typeof rawImages.context === 'string' && rawImages.context ? { context: rawImages.context } : {}),
        ...(Array.isArray(rawImages.album) && rawImages.album.length > 0
          ? { album: rawImages.album.filter((u): u is string => typeof u === 'string' && u.trim().length > 0) }
          : {}),
      },
      story: String(row.story ?? ''),
      note: typeof row.note === 'string' && row.note ? row.note : undefined,
      size,
      relation_roles: parseJson<string[]>(typeof row.relation_roles_json === 'string' ? row.relation_roles_json : null, []),
      visit_count: typeof row.visit_count === 'number' && Number.isFinite(row.visit_count) ? row.visit_count : undefined,
      companions: parseJson<string[]>(typeof row.companions_json === 'string' ? row.companions_json : null, []),
      highlights: parseJson<string[]>(typeof row.highlights_json === 'string' ? row.highlights_json : null, []),
      linked_post_slugs: parseJson<string[]>(
        typeof row.linked_post_slugs_json === 'string' ? row.linked_post_slugs_json : null,
        [],
      ),
      knowledge_links: parseJson<WorkKnowledgeLink[]>(
        typeof row.knowledge_links_json === 'string' ? row.knowledge_links_json : null,
        [],
      ),
      memories: parseJson<StampMemoryEntry[]>(
        typeof row.memories_json === 'string' ? row.memories_json : null,
        [],
      ),
      publish_enabled: Number(row.publish_enabled ?? 1) === 1,
      published_rev: typeof row.published_rev === 'string' && row.published_rev ? row.published_rev : null,
      published_at: typeof row.published_at === 'number' && Number.isFinite(row.published_at) ? row.published_at : null,
      updated_at: Number(row.updated_at ?? 0) || 0,
    };
  }

  private mapRouteRow(row: Record<string, unknown>): StationRoute {
    const rt = typeof row.route_type === 'string' ? (row.route_type as StampRouteType) : undefined;
    return {
      id: String(row.id ?? ''),
      from_station_id: String(row.from_station_id ?? ''),
      to_station_id: String(row.to_station_id ?? ''),
      route_type: rt || undefined,
      line: typeof row.line === 'string' && row.line ? row.line : undefined,
      duration: typeof row.duration === 'string' && row.duration ? row.duration : undefined,
      label: typeof row.label === 'string' && row.label ? row.label : undefined,
      geometry: parseJson<Array<[number, number]> | undefined>(
        typeof row.geometry_json === 'string' ? row.geometry_json : null,
        undefined,
      ),
      updated_at: Number(row.updated_at ?? 0) || 0,
    };
  }

  private mapJourneyRow(row: Record<string, unknown>): StampJourney {
    return {
      id: String(row.id ?? ''),
      title: String(row.title ?? ''),
      date_range: String(row.date_range ?? ''),
      description: String(row.description ?? ''),
      station_ids: parseJson<string[]>(typeof row.station_ids_json === 'string' ? row.station_ids_json : null, []),
      linked_post_slugs: parseJson<string[]>(
        typeof row.linked_post_slugs_json === 'string' ? row.linked_post_slugs_json : null,
        [],
      ),
      updated_at: Number(row.updated_at ?? 0) || 0,
    };
  }

  private stationInsertStatement(st: StampStation): { sql: string; params: unknown[] } {
    return {
      sql: `INSERT OR REPLACE INTO creation_stations (
        id, name, line, city, prefecture, region, operator, address, lat, lng, stamp_status, rail_diagram_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        st.id,
        st.name,
        st.line,
        st.city,
        st.prefecture,
        st.region,
        st.operator ?? '',
        st.address ?? '',
        st.lat ?? null,
        st.lng ?? null,
        st.stamp_status ?? 'unknown',
        st.rail_diagram ? JSON.stringify(st.rail_diagram) : null,
        st.updated_at,
      ],
    };
  }

  private stampInsertStatement(rec: StampRecord): { sql: string; params: unknown[] } {
    return {
      sql: `INSERT OR REPLACE INTO creation_stamps (
        id, station_id, date, date_placeholder, collected_at, images_json, story, note, size,
        relation_roles_json, visit_count, companions_json, highlights_json, linked_post_slugs_json,
        knowledge_links_json, memories_json, publish_enabled, published_rev, published_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        rec.id,
        rec.station_id,
        rec.date,
        rec.date_placeholder ? 1 : 0,
        rec.collected_at ?? '',
        JSON.stringify(rec.images),
        rec.story,
        rec.note ?? '',
        rec.size,
        JSON.stringify(rec.relation_roles),
        rec.visit_count ?? null,
        JSON.stringify(rec.companions ?? []),
        JSON.stringify(rec.highlights ?? []),
        JSON.stringify(rec.linked_post_slugs),
        JSON.stringify(rec.knowledge_links),
        JSON.stringify(rec.memories),
        rec.publish_enabled ? 1 : 0,
        rec.published_rev ?? null,
        rec.published_at ?? null,
        rec.updated_at,
      ],
    };
  }

  private routeInsertStatement(route: StationRoute): { sql: string; params: unknown[] } {
    return {
      sql: `INSERT OR REPLACE INTO creation_station_routes (
        id, from_station_id, to_station_id, route_type, line, duration, label, geometry_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        route.id,
        route.from_station_id,
        route.to_station_id,
        route.route_type ?? null,
        route.line ?? '',
        route.duration ?? '',
        route.label ?? '',
        route.geometry ? JSON.stringify(route.geometry) : null,
        route.updated_at,
      ],
    };
  }

  private journeyInsertStatement(journey: StampJourney): { sql: string; params: unknown[] } {
    return {
      sql: `INSERT OR REPLACE INTO creation_stamp_journeys (
        id, title, date_range, description, station_ids_json, linked_post_slugs_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        journey.id,
        journey.title,
        journey.date_range,
        journey.description,
        JSON.stringify(journey.station_ids),
        JSON.stringify(journey.linked_post_slugs),
        journey.updated_at,
      ],
    };
  }

  async listStampsState(): Promise<StampStudioState> {
    const [stationRows, stampRows, routeRows, journeyRows] = await Promise.all([
      this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stations ORDER BY region ASC, id ASC'),
      this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stamps ORDER BY id ASC'),
      this.queryRows<Record<string, unknown>>('SELECT * FROM creation_station_routes ORDER BY from_station_id ASC, to_station_id ASC'),
      this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stamp_journeys ORDER BY updated_at DESC, id ASC'),
    ]);
    return {
      stations: stationRows.map((r) => this.mapStationRow(r)),
      stamps: stampRows.map((r) => this.mapStampRow(r)),
      routes: routeRows.map((r) => this.mapRouteRow(r)),
      journeys: journeyRows.map((r) => this.mapJourneyRow(r)),
    };
  }

  async getStation(id: string): Promise<StampStation | null> {
    const rows = await this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stations WHERE id = ?', [id]);
    return rows[0] ? this.mapStationRow(rows[0]) : null;
  }

  async upsertStation(input: StampStationInput): Promise<StampStation> {
    const id = normalizeStationId(input.id);
    if (!id) throw new CreationStudioError('CREATION_INVALID_INPUT', '请填写合法的英文小写车站 ID（如 shin-osaka）。');
    const existing = await this.getStation(id);
    const now = this.now();
    const region: StampRegion = isValidStampRegion(input.region) ? input.region : (existing?.region ?? '近畿');
    const station: StampStation = {
      id,
      name: input.name.trim() || existing?.name || id,
      line: input.line.trim(),
      city: input.city.trim(),
      prefecture: input.prefecture.trim(),
      region,
      operator: input.operator !== undefined ? (input.operator.trim() || undefined) : existing?.operator,
      address: input.address !== undefined ? (input.address.trim() || undefined) : existing?.address,
      lat: input.lat === null ? undefined : (typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : existing?.lat),
      lng: input.lng === null ? undefined : (typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : existing?.lng),
      stamp_status: input.stamp_status ?? existing?.stamp_status ?? 'unknown',
      rail_diagram: input.rail_diagram !== undefined ? input.rail_diagram : (existing?.rail_diagram ?? null),
      updated_at: now,
    };
    await this.runBatch([
      this.stationInsertStatement(station),
      markDirtyStatement(creationStationVaultPath(station.id), 'station', station.id, false, now),
    ]);
    return station;
  }

  async deleteStation(id: string): Promise<void> {
    const now = this.now();
    const [stamps, journeys] = await Promise.all([
      this.queryRows<{ id: string }>('SELECT id FROM creation_stamps WHERE station_id = ?', [id]),
      this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stamp_journeys'),
    ]);
    const statements: Array<{ sql: string; params?: unknown[] }> = [
      { sql: 'DELETE FROM creation_stations WHERE id = ?', params: [id] },
      markDirtyStatement(creationStationVaultPath(id), 'station', id, true, now),
      { sql: 'DELETE FROM creation_station_routes WHERE from_station_id = ? OR to_station_id = ?', params: [id, id] },
      markDirtyStatement(CREATION_STAMP_ROUTES_VAULT_PATH, 'stamp_routes', 'default', false, now),
    ];
    for (const st of stamps) {
      statements.push({ sql: 'DELETE FROM creation_stamps WHERE id = ?', params: [st.id] });
      statements.push(markDirtyStatement(creationStampVaultPath(st.id), 'stamp', st.id, true, now));
    }
    let journeysTouched = false;
    for (const row of journeys) {
      const journey = this.mapJourneyRow(row);
      if (journey.station_ids.includes(id)) {
        journeysTouched = true;
        statements.push(
          this.journeyInsertStatement({
            ...journey,
            station_ids: journey.station_ids.filter((s) => s !== id),
            updated_at: now,
          }),
        );
      }
    }
    if (journeysTouched) {
      statements.push(markDirtyStatement(CREATION_STAMP_JOURNEYS_VAULT_PATH, 'stamp_journeys', 'default', false, now));
    }
    await this.runBatch(statements);
  }

  async getStamp(id: string): Promise<StampRecord | null> {
    const rows = await this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stamps WHERE id = ?', [id]);
    return rows[0] ? this.mapStampRow(rows[0]) : null;
  }

  async upsertStamp(input: StampRecordInput): Promise<StampRecord> {
    const stationId = normalizeStationId(input.station_id);
    if (!stationId) throw new CreationStudioError('CREATION_INVALID_INPUT', '请关联有效的车站 ID。');
    const existingAll = await this.queryRows<Record<string, unknown>>('SELECT * FROM creation_stamps');
    const existingMapped = existingAll.map((r) => this.mapStampRow(r));
    const id = input.id?.trim() || nextStampCollectionId(existingMapped);
    const existing = existingMapped.find((r) => r.id === id) ?? null;
    const now = this.now();

    const prevImages = existing?.images ?? { stamp: '' };
    const nextImages: StampImages = {
      stamp: input.images?.stamp !== undefined ? input.images.stamp.trim() : prevImages.stamp,
      ...(input.images?.station !== undefined
        ? (input.images.station.trim() ? { station: input.images.station.trim() } : {})
        : (prevImages.station ? { station: prevImages.station } : {})),
      ...(input.images?.context !== undefined
        ? (input.images.context.trim() ? { context: input.images.context.trim() } : {})
        : (prevImages.context ? { context: prevImages.context } : {})),
      ...(input.images?.album !== undefined
        ? (input.images.album.filter((u) => u.trim()).length > 0 ? { album: input.images.album.map((u) => u.trim()).filter(Boolean) } : {})
        : (prevImages.album && prevImages.album.length > 0 ? { album: prevImages.album } : {})),
    };

    const stamp: StampRecord = {
      id,
      station_id: stationId,
      date: input.date !== undefined ? input.date.trim() : (existing?.date ?? ''),
      date_placeholder: input.date_placeholder !== undefined ? input.date_placeholder : Boolean(existing?.date_placeholder),
      collected_at: input.collected_at !== undefined ? (input.collected_at.trim() || undefined) : existing?.collected_at,
      images: nextImages,
      story: input.story !== undefined ? input.story : (existing?.story ?? ''),
      note: input.note !== undefined ? (input.note.trim() || undefined) : existing?.note,
      size: input.size ?? existing?.size ?? 'square',
      relation_roles: input.relation_roles !== undefined
        ? [...new Set(input.relation_roles.map((r) => r.trim()).filter(Boolean))]
        : (existing?.relation_roles ?? []),
      visit_count: input.visit_count === null
        ? undefined
        : (typeof input.visit_count === 'number' && Number.isFinite(input.visit_count) ? Math.max(0, Math.round(input.visit_count)) : existing?.visit_count),
      companions: input.companions !== undefined
        ? [...new Set(input.companions.map((c) => c.trim()).filter(Boolean))]
        : (existing?.companions ?? []),
      highlights: input.highlights !== undefined
        ? [...new Set(input.highlights.map((h) => h.trim()).filter(Boolean))]
        : (existing?.highlights ?? []),
      linked_post_slugs: input.linked_post_slugs !== undefined
        ? [...new Set(input.linked_post_slugs.map((s) => s.trim()).filter(Boolean))]
        : (existing?.linked_post_slugs ?? []),
      knowledge_links: input.knowledge_links !== undefined ? input.knowledge_links : (existing?.knowledge_links ?? []),
      memories: input.memories !== undefined ? input.memories : (existing?.memories ?? []),
      publish_enabled: input.publish_enabled !== undefined ? input.publish_enabled : (existing?.publish_enabled ?? true),
      published_rev: input.published_rev !== undefined ? input.published_rev : (existing?.published_rev ?? null),
      published_at: input.published_at !== undefined ? input.published_at : (existing?.published_at ?? null),
      updated_at: now,
    };

    await this.runBatch([
      this.stampInsertStatement(stamp),
      markDirtyStatement(creationStampVaultPath(stamp.id), 'stamp', stamp.id, false, now),
    ]);
    return stamp;
  }

  async deleteStamp(id: string): Promise<void> {
    const now = this.now();
    await this.runBatch([
      { sql: 'DELETE FROM creation_stamps WHERE id = ?', params: [id] },
      markDirtyStatement(creationStampVaultPath(id), 'stamp', id, true, now),
    ]);
  }

  async upsertStationRoute(input: StationRouteInput, bidirectional = false): Promise<StationRoute> {
    const fromId = normalizeStationId(input.from_station_id);
    const toId = normalizeStationId(input.to_station_id);
    if (!fromId || !toId || fromId === toId) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '路线起点和终点必须为两个不同的车站。');
    }
    const now = this.now();
    const line = input.line?.trim() || undefined;
    const id = input.id?.trim() || makeRouteKey(fromId, toId, line);
    const route: StationRoute = {
      id,
      from_station_id: fromId,
      to_station_id: toId,
      route_type: input.route_type,
      line,
      duration: input.duration?.trim() || undefined,
      label: input.label?.trim() || undefined,
      geometry: input.geometry,
      updated_at: now,
    };
    const statements: Array<{ sql: string; params?: unknown[] }> = [this.routeInsertStatement(route)];
    if (bidirectional) {
      const reverseRoute: StationRoute = {
        id: makeRouteKey(toId, fromId, line),
        from_station_id: toId,
        to_station_id: fromId,
        route_type: input.route_type,
        line,
        duration: input.duration?.trim() || undefined,
        label: input.label?.trim() || undefined,
        geometry: input.geometry ? [...input.geometry].reverse() : undefined,
        updated_at: now,
      };
      statements.push(this.routeInsertStatement(reverseRoute));
    }
    statements.push(markDirtyStatement(CREATION_STAMP_ROUTES_VAULT_PATH, 'stamp_routes', 'default', false, now));
    await this.runBatch(statements);
    return route;
  }

  async deleteStationRoute(id: string): Promise<void> {
    const now = this.now();
    await this.runBatch([
      { sql: 'DELETE FROM creation_station_routes WHERE id = ?', params: [id] },
      markDirtyStatement(CREATION_STAMP_ROUTES_VAULT_PATH, 'stamp_routes', 'default', false, now),
    ]);
  }

  async upsertStampJourney(input: StampJourneyInput): Promise<StampJourney> {
    const title = input.title.trim();
    if (!title) throw new CreationStudioError('CREATION_INVALID_INPUT', '请填写旅程标题。');
    const now = this.now();
    const id = input.id?.trim() || `journey-${this.randomId().slice(0, 8)}`;
    const existingRows = await this.queryRows<Record<string, unknown>>(
      'SELECT * FROM creation_stamp_journeys WHERE id = ?',
      [id],
    );
    const existing = existingRows[0] ? this.mapJourneyRow(existingRows[0]) : null;
    const journey: StampJourney = {
      id,
      title,
      date_range: input.date_range !== undefined ? input.date_range.trim() : (existing?.date_range ?? ''),
      description: input.description !== undefined ? input.description : (existing?.description ?? ''),
      station_ids: input.station_ids !== undefined
        ? input.station_ids.map((s) => normalizeStationId(s)).filter(Boolean)
        : (existing?.station_ids ?? []),
      linked_post_slugs: input.linked_post_slugs !== undefined
        ? [...new Set(input.linked_post_slugs.map((s) => s.trim()).filter(Boolean))]
        : (existing?.linked_post_slugs ?? []),
      updated_at: now,
    };
    await this.runBatch([
      this.journeyInsertStatement(journey),
      markDirtyStatement(CREATION_STAMP_JOURNEYS_VAULT_PATH, 'stamp_journeys', 'default', false, now),
    ]);
    return journey;
  }

  async deleteStampJourney(id: string): Promise<void> {
    const now = this.now();
    await this.runBatch([
      { sql: 'DELETE FROM creation_stamp_journeys WHERE id = ?', params: [id] },
      markDirtyStatement(CREATION_STAMP_JOURNEYS_VAULT_PATH, 'stamp_journeys', 'default', false, now),
    ]);
  }

  async exportStation(stationId: string): Promise<StampStation | null> {
    return this.getStation(stationId);
  }

  async exportStamp(stampId: string): Promise<StampRecord | null> {
    return this.getStamp(stampId);
  }

  async exportStationRoutes(): Promise<{ routes: StationRoute[]; updated_at: number }> {
    const rows = await this.queryRows<Record<string, unknown>>(
      'SELECT * FROM creation_station_routes ORDER BY from_station_id ASC, to_station_id ASC',
    );
    const routes = rows.map((r) => this.mapRouteRow(r));
    const updated_at = routes.reduce((acc, r) => Math.max(acc, r.updated_at), 0);
    return { routes, updated_at };
  }

  async exportStampJourneys(): Promise<{ journeys: StampJourney[]; updated_at: number }> {
    const rows = await this.queryRows<Record<string, unknown>>(
      'SELECT * FROM creation_stamp_journeys ORDER BY updated_at DESC, id ASC',
    );
    const journeys = rows.map((r) => this.mapJourneyRow(r));
    const updated_at = journeys.reduce((acc, j) => Math.max(acc, j.updated_at), 0);
    return { journeys, updated_at };
  }

  async applyRemoteStation(
    station: StampStation,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      this.stationInsertStatement(station),
      upsertSyncStateStatement(sync.path, 'station', station.id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  async applyRemoteDeleteStation(
    stationId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      { sql: 'DELETE FROM creation_stations WHERE id = ?', params: [stationId] },
      upsertSyncStateStatement(sync.path, 'station', stationId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteStamp(
    stamp: StampRecord,
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    await this.runBatch([
      this.stampInsertStatement(stamp),
      upsertSyncStateStatement(sync.path, 'stamp', stamp.id, sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    ]);
  }

  async applyRemoteDeleteStamp(
    stampId: string,
    sync: { path: string; remoteRevision: number },
  ): Promise<void> {
    await this.runBatch([
      { sql: 'DELETE FROM creation_stamps WHERE id = ?', params: [stampId] },
      upsertSyncStateStatement(sync.path, 'stamp', stampId, sync.remoteRevision, null, false, true, this.now()),
    ]);
  }

  async applyRemoteStationRoutes(
    routes: StationRoute[],
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    const statements: Array<{ sql: string; params?: unknown[] }> = [{ sql: 'DELETE FROM creation_station_routes' }];
    for (const route of routes) statements.push(this.routeInsertStatement(route));
    statements.push(
      upsertSyncStateStatement(sync.path, 'stamp_routes', 'default', sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    );
    await this.runBatch(statements);
  }

  async applyRemoteStampJourneys(
    journeys: StampJourney[],
    sync: { path: string; remoteRevision: number; remoteHash: string | null; dirty: boolean },
  ): Promise<void> {
    const statements: Array<{ sql: string; params?: unknown[] }> = [{ sql: 'DELETE FROM creation_stamp_journeys' }];
    for (const journey of journeys) statements.push(this.journeyInsertStatement(journey));
    statements.push(
      upsertSyncStateStatement(sync.path, 'stamp_journeys', 'default', sync.remoteRevision, sync.remoteHash, sync.dirty, false, this.now()),
    );
    await this.runBatch(statements);
  }

  async execute(request: CreationRequest): Promise<CreationResponse> {
    switch (request.operation) {
      case 'list_works': {
        const res = await this.listWorks(request);
        return { ok: true, works: res.works, stats: res.stats };
      }
      case 'get_work': {
        const detail = await this.getWork(request.id);
        if (!detail) return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到对应作品。' };
        return { ok: true, detail };
      }
      case 'upsert_work': {
        const work = await this.upsertWork(request.work);
        return { ok: true, work };
      }
      case 'delete_work': {
        await this.deleteWork(request.id);
        return { ok: true };
      }
      case 'upsert_publication': {
        const publication = await this.upsertPublication(request.publication);
        return { ok: true, publication };
      }
      case 'delete_publication': {
        await this.deletePublication(request.id);
        return { ok: true };
      }
      case 'record_metrics': {
        const res = await this.recordMetrics(request.entries);
        return { ok: true, recorded: res.recorded, skipped: res.skipped };
      }
      case 'query_metrics': {
        const res = await this.queryMetrics(request);
        return { ok: true, ...res };
      }
      case 'list_assets': {
        const assets = await this.listAssets(request);
        return { ok: true, assets };
      }
      case 'upsert_asset': {
        const asset = await this.upsertAsset(request.asset);
        return { ok: true, asset };
      }
      case 'delete_asset': {
        await this.deleteAsset(request.id);
        return { ok: true };
      }
      case 'list_templates': {
        const templates = await this.listTemplates(request);
        return { ok: true, templates };
      }
      case 'get_template': {
        const template = await this.getTemplate(request.id);
        if (!template) return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到对应模板。' };
        return { ok: true, template };
      }
      case 'upsert_template': {
        const template = await this.upsertTemplate(request.template);
        return { ok: true, template };
      }
      case 'delete_template': {
        await this.deleteTemplate(request.id);
        return { ok: true };
      }
      case 'get_settings': {
        const settings = await this.getSettings();
        return { ok: true, settings };
      }
      case 'update_settings': {
        const settings = await this.updateSettings(request.settings);
        return { ok: true, settings };
      }
      case 'get_sync_status': {
        const sync_status = await this.getSyncStatus();
        return { ok: true, sync_status };
      }
      case 'pick_local_file': {
        if (!this.deps.pickLocalFile) {
          return { ok: false, errorCode: 'CREATION_UNSUPPORTED', hint: '当前环境不支持文件选择器。' };
        }
        const picked = await this.deps.pickLocalFile(request.mode === 'directory' ? 'directory' : 'file');
        return { ok: true, picked };
      }
      case 'read_artifact_preview': {
        if (!this.deps.readImagePreview) {
          return { ok: true, preview_data_url: null };
        }
        const detail = await this.getWork(request.work_id);
        const artifact = detail?.work.artifacts.find((a) => a.id === request.artifact_id);
        if (!artifact) return { ok: true, preview_data_url: null };
        const preview = await this.deps.readImagePreview(artifact.path);
        return { ok: true, preview_data_url: preview };
      }
      case 'open_artifact': {
        if (!this.deps.openLocalPath) {
          return { ok: false, errorCode: 'CREATION_UNSUPPORTED', hint: '当前环境不支持打开本地路径。' };
        }
        let boundPath: string | null = null;
        if (request.work_id && request.artifact_id) {
          const detail = await this.getWork(request.work_id);
          boundPath = detail?.work.artifacts.find((a) => a.id === request.artifact_id)?.path ?? null;
        } else if (request.asset_id) {
          const rows = await this.queryRows<AssetRow>('SELECT * FROM creation_assets WHERE id = ?', [request.asset_id]);
          boundPath = rows[0]?.local_path ?? null;
        }
        if (!boundPath) {
          return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到已绑定的实体文件路径。' };
        }
        const st = await this.statLocalPath(boundPath);
        if (!st.exists) {
          return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '当前设备上不存在该本地文件（可能位于其他设备）。' };
        }
        const opened = await this.deps.openLocalPath(boundPath, request.reveal !== false);
        return { ok: true, opened };
      }
      case 'get_article_bundle': {
        const bundle = await this.getArticleBundle(request.work_id);
        if (!bundle) return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到对应文章作品。' };
        return { ok: true, article_bundle: bundle };
      }
      case 'upsert_article_bundle': {
        const bundle = await this.upsertArticleBundle(request.bundle);
        return { ok: true, article_bundle: bundle };
      }
      case 'list_article_bundles': {
        const bundles = await this.listArticleBundles(request.include_content === true);
        return { ok: true, article_bundles: bundles };
      }
      case 'get_blog_graph': {
        const blog_graph = await this.getBlogGraph();
        return { ok: true, blog_graph };
      }
      case 'update_blog_graph': {
        const blog_graph = await this.updateBlogGraph(request.graph);
        return { ok: true, blog_graph };
      }
      case 'get_blog_site_schema': {
        const blog_schema = await this.getBlogSiteSchema();
        return { ok: true, blog_schema };
      }
      case 'save_blog_site_schema': {
        const blog_schema = await this.saveBlogSiteSchema(request.schema);
        return { ok: true, blog_schema };
      }
      case 'validate_blog': {
        const schema = await this.getBlogSiteSchema();
        const bundles = await this.listArticleBundles(true);
        if (request.work_id) {
          const target = bundles.find((b) => b.work_id === request.work_id)
            ?? (await this.getArticleBundle(request.work_id));
          if (!target) return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '未找到对应文章作品。' };
          const visibleSlugs = new Set(
            bundles.filter((b) => b.publish_enabled && !b.frontmatter.hidden).map((b) => b.blog_slug),
          );
          const validation = validateBlogArticle(target, schema, { knownVisibleSlugs: visibleSlugs });
          return { ok: true, validation };
        }
        const graph = await this.getBlogGraph();
        const validation = validateBlogRelease(bundles, graph, schema);
        return { ok: true, validation };
      }
      case 'list_stamps_state': {
        const stamps_state = await this.listStampsState();
        return { ok: true, stamps_state };
      }
      case 'upsert_station': {
        const station = await this.upsertStation(request.station);
        return { ok: true, station };
      }
      case 'delete_station': {
        await this.deleteStation(request.id);
        return { ok: true };
      }
      case 'upsert_stamp': {
        const stamp = await this.upsertStamp(request.stamp);
        return { ok: true, stamp };
      }
      case 'delete_stamp': {
        await this.deleteStamp(request.id);
        return { ok: true };
      }
      case 'upsert_station_route': {
        const station_route = await this.upsertStationRoute(request.route, request.bidirectional === true);
        return { ok: true, station_route };
      }
      case 'delete_station_route': {
        await this.deleteStationRoute(request.id);
        return { ok: true };
      }
      case 'upsert_stamp_journey': {
        const stamp_journey = await this.upsertStampJourney(request.journey);
        return { ok: true, stamp_journey };
      }
      case 'delete_stamp_journey': {
        await this.deleteStampJourney(request.id);
        return { ok: true };
      }
      case 'validate_stamps': {
        const state = await this.listStampsState();
        const stamps_validation = validateStampsRelease(state);
        return { ok: true, stamps_validation };
      }
      default:
        return { ok: false, errorCode: 'CREATION_UNSUPPORTED', hint: `当前环境不支持操作：${(request as { operation: string }).operation}` };
    }
  }
}
