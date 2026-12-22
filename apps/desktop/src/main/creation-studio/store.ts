import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  computeEngagementRate,
  computeHoursSincePublish,
  CREATION_ARTIFACT_ROLES,
  DEFAULT_CREATION_PLATFORMS_BY_KIND,
  type CreationArtifactRole,
  type CreationAsset,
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
  type CreationTemplate,
  type CreationTemplateStatus,
  type CreationUpsertAssetInput,
  type CreationUpsertPublicationInput,
  type CreationUpsertTemplateInput,
  type CreationUpsertWorkInput,
  type CreationWork,
  type CreationWorkDetail,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import type { WorkKnowledgeLink } from '@umeda/maker-shared/work-management';
import type { LibrarySqlService } from '../umeda-brain/librarySqlService';
import { currentDeviceHint, readBoundImagePreview, statLocalEntity } from './localFiles';

export class CreationStudioError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface CreationStudioStoreDeps {
  databasePath: string;
  sql: Pick<LibrarySqlService, 'open' | 'exec' | 'batch' | 'migrate'>;
  now?: () => number;
  deviceHint?: () => string;
  pickLocalFile?: (mode: 'file' | 'directory') => Promise<CreationPickedLocalFile | null>;
  openLocalPath?: (absPath: string, reveal: boolean) => Promise<boolean>;
}

const SCHEMA_VERSION = 4;

const SCHEMA = [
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
];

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
      label: path.basename(src.video_rel_path),
      path: path.resolve(rootPath, src.video_rel_path),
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
        path: path.resolve(rootPath, rel),
        variant,
      });
    }
  }
  if (typeof src.script_rel_path === 'string') {
    artifacts.push({
      id: 'legacy_script',
      role: 'project_dir',
      label: path.basename(src.script_rel_path),
      path: path.resolve(rootPath, src.script_rel_path),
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

function checkDb<T extends { ok: boolean }>(result: T): T {
  if (!result.ok) {
    throw new CreationStudioError(
      'CREATION_STORAGE_ERROR',
      String((result as { message?: string; code?: string }).message ?? (result as { code?: string }).code ?? 'DB_ERROR'),
    );
  }
  return result;
}

export class CreationStudioStore {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly deviceHint: () => string;

  constructor(private readonly deps: CreationStudioStoreDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.deviceHint = deps.deviceHint ?? currentDeviceHint;
  }

  async ready(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await fs.mkdir(path.dirname(this.deps.databasePath), { recursive: true });
        checkDb(await this.deps.sql.open(this.deps.databasePath));
        checkDb(await this.deps.sql.migrate(this.deps.databasePath, SCHEMA_VERSION, SCHEMA));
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
      const st = targetPath ? await statLocalEntity(targetPath) : { exists: false, isDirectory: false, sizeBytes: null };
      const fallbackName = targetPath
        ? path.basename(targetPath)
        : (cloudRef?.remote_path.split('/').pop() ?? cloudRef?.remote_path ?? 'file');
      out.push({
        id: item.id?.trim() || `art_${randomUUID().slice(0, 10)}`,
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
        const st = await statLocalEntity(art.path);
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
    const next: CreationSettings = {
      default_platforms_by_kind: patch.default_platforms_by_kind ?? current.default_platforms_by_kind,
    };
    await this.runStatement(
      'INSERT OR REPLACE INTO creation_settings (key, value) VALUES (?, ?)',
      ['default_platforms_by_kind', JSON.stringify(next.default_platforms_by_kind)],
    );
    return next;
  }

  private async attachPublicationsAndLatest(works: CreationWork[]): Promise<CreationWorkWithPublications[]> {
    if (works.length === 0) return [];
    const pubRows = await this.queryRows<PublicationRow>('SELECT * FROM creation_publications ORDER BY created_at ASC');
    const metricRows = await this.queryRows<MetricRow>('SELECT * FROM creation_metric_snapshots ORDER BY captured_at DESC');

    const latestByPub = new Map<string, CreationMetricSnapshot>();
    const countByPub = new Map<string, number>();
    for (const row of metricRows) {
      countByPub.set(row.publication_id, (countByPub.get(row.publication_id) ?? 0) + 1);
      if (!latestByPub.has(row.publication_id)) {
        latestByPub.set(row.publication_id, mapMetricRow(row));
      }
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
    const id = input.id?.trim() || `work_${randomUUID().slice(0, 12)}`;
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

    await this.runStatement(
      `INSERT OR REPLACE INTO creation_works (
        id, kind, series_id, series_title, slug, title, summary, stage, template_id,
        previous_template_id, source_json, artifacts_json, production_meta_json,
        work_project_id, work_task_id, knowledge_links_json, tags_json,
        created_at, updated_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        work.id,
        work.kind,
        work.series_id,
        work.series_title,
        work.slug,
        work.title,
        work.summary,
        work.stage,
        work.template_id ?? null,
        work.previous_template_id ?? null,
        '{}',
        JSON.stringify(work.artifacts),
        JSON.stringify(work.production_meta),
        work.work_project_id,
        work.work_task_id,
        JSON.stringify(work.knowledge_links),
        JSON.stringify(work.tags),
        work.created_at,
        work.updated_at,
        work.archived_at,
      ],
    );

    return { ...work, artifacts: await this.annotateArtifactExistence(work.artifacts) };
  }

  async deleteWork(id: string): Promise<void> {
    const pubRows = await this.queryRows<{ id: string }>('SELECT id FROM creation_publications WHERE work_id = ?', [id]);
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    for (const pub of pubRows) {
      statements.push({ sql: 'DELETE FROM creation_metric_snapshots WHERE publication_id = ?', params: [pub.id] });
    }
    statements.push({ sql: 'DELETE FROM creation_publications WHERE work_id = ?', params: [id] });
    statements.push({ sql: 'DELETE FROM creation_works WHERE id = ?', params: [id] });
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

    const id = existing?.id ?? input.id?.trim() ?? `pub_${randomUUID().slice(0, 12)}`;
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
      {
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
          JSON.stringify(publication.tags),
          publication.cover_variant,
          publication.collection_name,
          publication.platform_item_id,
          publication.platform_url,
          publication.account_name,
          publication.published_at,
          publication.notes,
          JSON.stringify(publication.extra),
          publication.created_at,
          publication.updated_at,
        ],
      },
      { sql: 'UPDATE creation_works SET updated_at = ? WHERE id = ?', params: [now, workId] },
    ];

    if (publication.status === 'published' && STAGE_ORDER[workRows[0].stage as CreationStage] < STAGE_ORDER.published) {
      statements.push({
        sql: 'UPDATE creation_works SET stage = ?, updated_at = ? WHERE id = ?',
        params: ['published', now, workId],
      });
    }

    await this.runBatch(statements);
    return publication;
  }

  async deletePublication(id: string): Promise<void> {
    await this.runBatch([
      { sql: 'DELETE FROM creation_metric_snapshots WHERE publication_id = ?', params: [id] },
      { sql: 'DELETE FROM creation_publications WHERE id = ?', params: [id] },
    ]);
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

      const snapshot: CreationMetricSnapshot = {
        id: `snap_${randomUUID().slice(0, 12)}`,
        publication_id: pubRow.id,
        captured_at: capturedAt,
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
        note: (entry.note ?? '').slice(0, 1000),
      };

      recorded.push(snapshot);
      statements.push({
        sql: `INSERT INTO creation_metric_snapshots (
          id, publication_id, captured_at, hours_since_publish, views, likes, comments,
          favorites, shares, new_followers, completion_rate, avg_watch_sec, ctr,
          platform_extra_json, source, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          snapshot.id,
          snapshot.publication_id,
          snapshot.captured_at,
          snapshot.hours_since_publish,
          snapshot.views,
          snapshot.likes,
          snapshot.comments,
          snapshot.favorites,
          snapshot.shares,
          snapshot.new_followers,
          snapshot.completion_rate,
          snapshot.avg_watch_sec,
          snapshot.ctr,
          JSON.stringify(snapshot.platform_extra),
          snapshot.source,
          snapshot.note,
        ],
      });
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

    const comparisons: CreationMetricComparisonRow[] = [];
    for (const pubRow of pubRows) {
      const work = workById.get(pubRow.work_id);
      if (!work) continue;
      if (req.kind && work.kind !== req.kind) continue;
      if (req.series_id && work.series_id !== req.series_id) continue;
      if (req.template_id && work.template_id !== req.template_id) continue;

      const snaps = metricsByPub.get(pubRow.id);
      if (!snaps || snaps.length === 0) continue;

      let chosen: CreationMetricSnapshot | null = null;
      if (mode === 'window' && typeof req.target_hours === 'number' && req.target_hours > 0) {
        let bestDiff = Number.POSITIVE_INFINITY;
        for (const snap of snaps) {
          if (snap.hours_since_publish === null) continue;
          const diff = Math.abs(snap.hours_since_publish - req.target_hours);
          if (diff < bestDiff) { bestDiff = diff; chosen = snap; }
        }
        chosen ??= snaps[snaps.length - 1];
      } else {
        chosen = snaps[snaps.length - 1];
      }

      if (!chosen) continue;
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
        const st = await statLocalEntity(asset.local_path);
        return { ...asset, local_exists: st.exists };
      }),
    );
  }

  async upsertAsset(input: CreationUpsertAssetInput): Promise<CreationAsset> {
    const now = this.now();
    const id = input.id?.trim() || `asset_${randomUUID().slice(0, 12)}`;
    const existingRows = await this.queryRows<AssetRow>('SELECT * FROM creation_assets WHERE id = ?', [id]);
    const existing = existingRows.length > 0 ? mapAssetRow(existingRows[0]) : null;

    const title = (input.title ?? existing?.title ?? '').trim();
    if (!title) {
      throw new CreationStudioError('CREATION_INVALID_INPUT', '资产标题不能为空');
    }

    const localPath = input.local_path !== undefined ? (input.local_path?.trim() || null) : (existing?.local_path ?? null);
    const st = localPath ? await statLocalEntity(localPath) : null;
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

    await this.runStatement(
      `INSERT OR REPLACE INTO creation_assets (
        id, kind, title, description, tags_json, url, local_path, device_hint,
        cloud_ref_json, knowledge_links_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        asset.id,
        asset.kind,
        asset.title,
        asset.description,
        JSON.stringify(asset.tags),
        asset.url,
        asset.local_path,
        asset.device_hint,
        asset.cloud_ref ? JSON.stringify(asset.cloud_ref) : null,
        JSON.stringify(asset.knowledge_links),
        JSON.stringify(asset.meta),
        asset.created_at,
        asset.updated_at,
      ],
    );
    return asset;
  }

  async deleteAsset(id: string): Promise<void> {
    await this.runStatement('DELETE FROM creation_assets WHERE id = ?', [id]);
  }

  async listTemplates(filter: Extract<CreationRequest, { operation: 'list_templates' }>): Promise<CreationTemplate[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    if (filter.series_id) { clauses.push('series_id = ?'); params.push(filter.series_id); }
    if (filter.status) { clauses.push('status = ?'); params.push(filter.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.queryRows<TemplateRow>(
      `SELECT * FROM creation_templates ${where} ORDER BY COALESCE(series_id, '') ASC, created_at ASC`,
      params,
    );
    const q = filter.query?.trim().toLowerCase();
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
    const id = input.id?.trim() || `tpl_${randomUUID().slice(0, 12)}`;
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

    await this.runStatement(
      `INSERT OR REPLACE INTO creation_templates (
        id, kind, series_id, series_title, version, title, summary, content_md,
        parent_template_id, status, tags_json, knowledge_links_json, meta_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        template.id,
        template.kind,
        template.series_id,
        template.series_title,
        template.version,
        template.title,
        template.summary,
        template.content_md,
        template.parent_template_id,
        template.status,
        JSON.stringify(template.tags),
        JSON.stringify(template.knowledge_links),
        JSON.stringify(template.meta),
        template.created_at,
        template.updated_at,
      ],
    );
    return template;
  }

  async deleteTemplate(id: string): Promise<void> {
    await this.runBatch([
      { sql: 'UPDATE creation_works SET template_id = NULL WHERE template_id = ?', params: [id] },
      { sql: 'UPDATE creation_works SET previous_template_id = NULL WHERE previous_template_id = ?', params: [id] },
      { sql: 'UPDATE creation_templates SET parent_template_id = NULL WHERE parent_template_id = ?', params: [id] },
      { sql: 'DELETE FROM creation_templates WHERE id = ?', params: [id] },
    ]);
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
      case 'pick_local_file': {
        if (!this.deps.pickLocalFile) {
          return { ok: false, errorCode: 'CREATION_UNSUPPORTED', hint: '当前环境不支持文件选择器。' };
        }
        const picked = await this.deps.pickLocalFile(request.mode === 'directory' ? 'directory' : 'file');
        return { ok: true, picked };
      }
      case 'read_artifact_preview': {
        const detail = await this.getWork(request.work_id);
        const artifact = detail?.work.artifacts.find((a) => a.id === request.artifact_id);
        if (!artifact) return { ok: true, preview_data_url: null };
        const preview = await readBoundImagePreview(artifact.path);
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
        const st = await statLocalEntity(boundPath);
        if (!st.exists) {
          return { ok: false, errorCode: 'CREATION_NOT_FOUND', hint: '当前设备上不存在该本地文件（可能位于其他设备）。' };
        }
        const opened = await this.deps.openLocalPath(boundPath, request.reveal !== false);
        return { ok: true, opened };
      }
    }
  }
}
