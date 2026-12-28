import type { WorkKnowledgeLink } from './workManagement.js';
import type { CloudObjectRef } from './cloudStorage.js';
import type {
  BlogArticleBundle,
  BlogArticleBundleInput,
  BlogContentGraph,
  BlogMediaRef,
  BlogPublisherConfigUpdate,
  BlogPublisherPublicConfig,
  BlogReleaseSummary,
  BlogSiteSchema,
  BlogValidationReport,
} from './blogStudio.js';
import type {
  StampJourney,
  StampJourneyInput,
  StampRecord,
  StampRecordInput,
  StampReleaseSummary,
  StampStation,
  StampStationInput,
  StampStudioState,
  StampValidationReport,
  StationRoute,
  StationRouteInput,
} from './stampStudio.js';

/**
 * Extensible, device-independent personal Umeda Creation Studio contract.
 * Works are logical records (video, article, etc.) with optional entity file bindings
 * (`artifacts`), Work Management links, KOS links, multi-platform publications, and
 * time-series metric snapshots. Zero React/Electron/Node runtime dependencies.
 */

export type CreationKnownKind = 'video' | 'article';
export type CreationKind = CreationKnownKind | (string & {});

export type CreationStage =
  | 'planned'
  | 'drafting'
  | 'scripting'
  | 'voiced'
  | 'stills_checked'
  | 'rendered'
  | 'approved'
  | 'published'
  | 'archived';

export type CreationKnownPlatform =
  | 'personal_blog'
  | 'douyin'
  | 'bilibili'
  | 'xiaohongshu'
  | 'wechat_mp'
  | 'zhihu'
  | 'x'
  | 'substack';

export type CreationPlatform = CreationKnownPlatform | (string & {});

export type CreationPublicationStatus =
  | 'planned'
  | 'draft'
  | 'published'
  | 'taken_down'
  | 'archived';

export type CreationMetricSource = 'agent_capture' | 'manual';

export type CreationArtifactRole =
  | 'video'
  | 'cover'
  | 'script'
  | 'audio'
  | 'project_dir'
  | 'document'
  | 'other';

export type CreationKnownAssetKind =
  | 'voice'
  | 'bgm'
  | 'template'
  | 'reference'
  | 'guideline';

export type CreationAssetKind = CreationKnownAssetKind | (string & {});

export interface CreationPlatformMeta {
  id: CreationKnownPlatform;
  labelZh: string;
  labelEn: string;
  kinds: CreationKnownKind[];
  defaultCoverVariant?: string;
  extraMetricKeys: readonly string[];
}

export const CREATION_PLATFORM_PRESETS: readonly CreationPlatformMeta[] = [
  {
    id: 'personal_blog',
    labelZh: '个人博客',
    labelEn: 'Personal Blog',
    kinds: ['article'],
    extraMetricKeys: ['page_views', 'unique_visitors'],
  },
  {
    id: 'douyin',
    labelZh: '抖音',
    labelEn: 'Douyin',
    kinds: ['video'],
    defaultCoverVariant: '3x4',
    extraMetricKeys: ['two_sec_bounce_rate', 'five_sec_completion_rate', 'feed_ratio', 'impressions'],
  },
  {
    id: 'bilibili',
    labelZh: 'B 站',
    labelEn: 'Bilibili',
    kinds: ['video', 'article'],
    defaultCoverVariant: '4x3',
    extraMetricKeys: ['coins', 'danmaku', 'impressions'],
  },
  {
    id: 'xiaohongshu',
    labelZh: '小红书',
    labelEn: 'Xiaohongshu',
    kinds: ['video', 'article'],
    defaultCoverVariant: '3x4',
    extraMetricKeys: ['impressions', 'profile_visits'],
  },
  {
    id: 'wechat_mp',
    labelZh: '公众号',
    labelEn: 'WeChat MP',
    kinds: ['article', 'video'],
    extraMetricKeys: ['reads_from_moments', 'wows', 'impressions'],
  },
  {
    id: 'zhihu',
    labelZh: '知乎',
    labelEn: 'Zhihu',
    kinds: ['article', 'video'],
    extraMetricKeys: ['upvotes', 'impressions'],
  },
  {
    id: 'x',
    labelZh: 'X',
    labelEn: 'X',
    kinds: ['article', 'video'],
    extraMetricKeys: ['impressions', 'bookmarks', 'reposts'],
  },
  {
    id: 'substack',
    labelZh: 'Substack',
    labelEn: 'Substack',
    kinds: ['article'],
    extraMetricKeys: ['open_rate', 'email_sends'],
  },
] as const;

export const CREATION_STAGES_BY_KIND: Record<CreationKnownKind, readonly CreationStage[]> = {
  video: ['planned', 'scripting', 'voiced', 'stills_checked', 'rendered', 'approved', 'published', 'archived'],
  article: ['planned', 'drafting', 'approved', 'published', 'archived'],
};

export function stagesForCreationKind(kind: CreationKind): readonly CreationStage[] {
  return CREATION_STAGES_BY_KIND[kind as CreationKnownKind] ?? CREATION_STAGES_BY_KIND.video;
}

export const CREATION_ARTIFACT_ROLES: readonly CreationArtifactRole[] = [
  'video',
  'cover',
  'script',
  'audio',
  'project_dir',
  'document',
  'other',
];

/** All recognized asset kinds (retains legacy `'template'` for backward-compatible reads). */
export const CREATION_ASSET_KINDS: readonly CreationKnownAssetKind[] = [
  'voice',
  'bgm',
  'template',
  'reference',
  'guideline',
];

/** Active asset kinds for new creation/filtering (creation templates live in their dedicated tab). */
export const CREATION_EDITABLE_ASSET_KINDS: readonly CreationKnownAssetKind[] = [
  'voice',
  'bgm',
  'reference',
  'guideline',
];

/**
 * Derive a stable, deterministic series_id from a human-entered series title.
 * Reuses an existing series's id when the title matches (case-insensitively) so users never
 * need to hand-type or remember internal slug ids.
 */
export function deriveCreationSeriesId(
  seriesTitle: string | null | undefined,
  existingSeries: ReadonlyArray<{ id: string; title: string }> = [],
): string | null {
  const trimmed = (seriesTitle ?? '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const matched = existingSeries.find(
    (entry) => entry.title.trim().toLowerCase() === lower || entry.id.trim().toLowerCase() === lower,
  );
  if (matched) return matched.id;
  if (/^[a-z0-9][a-z0-9._-]{0,47}$/.test(lower)) return lower;

  const asciiPrefix = lower
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  let hash = 2166136261;
  for (let i = 0; i < lower.length; i += 1) {
    hash ^= lower.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36).slice(0, 6).padStart(4, '0');
  return asciiPrefix ? `${asciiPrefix}-${suffix}` : `series-${suffix}`;
}

/** Optional local file/directory and/or cloud object binding attached to a work. */
export interface CreationLocalArtifact {
  id: string;
  role: CreationArtifactRole;
  label: string;
  path: string;
  variant?: string | null;
  device_hint?: string | null;
  size_bytes?: number | null;
  duration_sec?: number | null;
  /** Optional portable cloud object pointer (e.g. Google Drive / future R2/S3). */
  cloud_ref?: CloudObjectRef | null;
  /** Runtime observation on the current device (not persisted as truth across devices). */
  exists?: boolean;
}

export interface CreationLocalArtifactInput {
  id?: string;
  role: CreationArtifactRole;
  label?: string;
  path?: string;
  variant?: string | null;
  device_hint?: string | null;
  size_bytes?: number | null;
  duration_sec?: number | null;
  cloud_ref?: CloudObjectRef | null;
}

export type CreationProductionMeta = Record<string, string | number | boolean | null>;

export type CreationTemplateStatus = 'active' | 'draft' | 'archived';

export const CREATION_TEMPLATE_STATUSES: readonly CreationTemplateStatus[] = ['active', 'draft', 'archived'];

/** Versioned Markdown creation template (e.g. reusable structure, pacing, and publishing checklist). */
export interface CreationTemplate {
  id: string;
  kind: CreationKind;
  series_id: string | null;
  series_title: string | null;
  version: string;
  title: string;
  summary: string;
  content_md: string;
  parent_template_id: string | null;
  status: CreationTemplateStatus;
  tags: string[];
  knowledge_links: WorkKnowledgeLink[];
  meta: CreationProductionMeta;
  created_at: number;
  updated_at: number;
}

export interface CreationUpsertTemplateInput {
  id?: string;
  kind?: CreationKind;
  series_id?: string | null;
  series_title?: string | null;
  version?: string;
  title?: string;
  summary?: string;
  content_md?: string;
  parent_template_id?: string | null;
  status?: CreationTemplateStatus;
  tags?: string[];
  knowledge_links?: WorkKnowledgeLink[];
  meta?: CreationProductionMeta;
}

export interface CreationWork {
  id: string;
  kind: CreationKind;
  series_id: string | null;
  series_title: string | null;
  slug: string | null;
  title: string;
  summary: string;
  stage: CreationStage;
  template_id?: string | null;
  previous_template_id?: string | null;
  artifacts: CreationLocalArtifact[];
  production_meta: CreationProductionMeta;
  work_project_id: string | null;
  work_task_id: string | null;
  knowledge_links: WorkKnowledgeLink[];
  tags: string[];
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

export interface CreationPublication {
  id: string;
  work_id: string;
  platform: CreationPlatform;
  status: CreationPublicationStatus;
  platform_title: string;
  caption: string;
  tags: string[];
  cover_variant: string | null;
  collection_name: string | null;
  platform_item_id: string | null;
  platform_url: string | null;
  account_name: string | null;
  published_at: number | null;
  notes: string;
  extra: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}

export interface CreationMetricSnapshot {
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
  platform_extra: Record<string, number | string | null>;
  source: CreationMetricSource;
  note: string;
}

export interface CreationPublicationWithLatest extends CreationPublication {
  latest_metrics: CreationMetricSnapshot | null;
  snapshot_count: number;
}

export interface CreationWorkWithPublications extends CreationWork {
  publications: CreationPublicationWithLatest[];
}

export interface CreationWorkDetail {
  work: CreationWork;
  publications: CreationPublicationWithLatest[];
  snapshots_by_publication: Record<string, CreationMetricSnapshot[]>;
}

/** Portable reusable content/production asset (voice, BGM, template, benchmark reference, guideline). */
export interface CreationAsset {
  id: string;
  kind: CreationAssetKind;
  title: string;
  description: string;
  tags: string[];
  url: string | null;
  local_path: string | null;
  device_hint: string | null;
  local_exists?: boolean;
  cloud_ref?: CloudObjectRef | null;
  knowledge_links: WorkKnowledgeLink[];
  meta: CreationProductionMeta;
  created_at: number;
  updated_at: number;
}

export interface CreationUpsertAssetInput {
  id?: string;
  kind?: CreationAssetKind;
  title?: string;
  description?: string;
  tags?: string[];
  url?: string | null;
  local_path?: string | null;
  device_hint?: string | null;
  cloud_ref?: CloudObjectRef | null;
  knowledge_links?: WorkKnowledgeLink[];
  meta?: CreationProductionMeta;
}

export interface CreationSettings {
  default_platforms_by_kind: Record<string, CreationPlatform[]>;
}

export interface CreationOverviewStats {
  total_works: number;
  video_works: number;
  article_works: number;
  published_publications: number;
  total_views: number;
  total_likes: number;
  total_favorites: number;
  total_new_followers: number;
  avg_completion_rate: number | null;
}

export type CreationWindowMatchKind = 'latest' | 'exact' | 'interpolated' | 'uncovered';

export interface CreationGrowthPoint {
  hours: number;
  views: number;
  captured_at: number;
}

export interface CreationMetricComparisonRow {
  work_id: string;
  work_title: string;
  work_kind: CreationKind;
  series_id: string | null;
  series_title: string | null;
  slug: string | null;
  template_id?: string | null;
  template_version?: string | null;
  template_title?: string | null;
  previous_template_id?: string | null;
  previous_template_version?: string | null;
  duration_sec?: number | null;
  publication_id: string;
  platform: CreationPlatform;
  platform_title: string;
  platform_url: string | null;
  published_at: number | null;
  snapshot: CreationMetricSnapshot;
  engagement_rate: number | null;
  window_match?: CreationWindowMatchKind;
  window_target_hours?: number | null;
  window_anchor_hours?: [number, number] | null;
  delta_views?: number | null;
  previous_captured_at?: number | null;
  latest_captured_at?: number | null;
  current_age_hours?: number | null;
  snapshot_count?: number;
  growth_points?: CreationGrowthPoint[];
}

export interface CreationWorkMetricSummary {
  work_id: string;
  /** Aggregated pseudo-row representing this work across its covered platforms. */
  row: CreationMetricComparisonRow;
  /** Individual per-platform comparison rows, sorted by views descending. */
  platforms: CreationMetricComparisonRow[];
  /** Number of platforms with covered data for the current window. */
  covered_platform_count: number;
  /** Earliest latest_captured_at among active platforms (useful for staleness warnings). */
  oldest_captured_at: number | null;
}

export interface CreationUpsertWorkInput {
  id?: string;
  kind?: CreationKind;
  series_id?: string | null;
  series_title?: string | null;
  slug?: string | null;
  title?: string;
  summary?: string;
  stage?: CreationStage;
  template_id?: string | null;
  previous_template_id?: string | null;
  artifacts?: CreationLocalArtifactInput[];
  production_meta?: CreationProductionMeta;
  work_project_id?: string | null;
  work_task_id?: string | null;
  knowledge_links?: WorkKnowledgeLink[];
  tags?: string[];
  archived?: boolean;
}

export interface CreationUpsertPublicationInput {
  id?: string;
  work_id: string;
  platform: CreationPlatform;
  status?: CreationPublicationStatus;
  platform_title?: string;
  caption?: string;
  tags?: string[];
  cover_variant?: string | null;
  collection_name?: string | null;
  platform_item_id?: string | null;
  platform_url?: string | null;
  account_name?: string | null;
  published_at?: number | null;
  notes?: string;
  extra?: Record<string, unknown>;
}

export interface CreationRecordMetricEntry {
  publication_id?: string;
  work_id?: string;
  platform?: CreationPlatform;
  platform_item_id?: string;
  captured_at?: number;
  batch_id?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  favorites?: number | null;
  shares?: number | null;
  new_followers?: number | null;
  completion_rate?: number | null;
  avg_watch_sec?: number | null;
  ctr?: number | null;
  platform_extra?: Record<string, number | string | null>;
  source?: CreationMetricSource;
  note?: string;
}

export interface CreationPickedLocalFile {
  path: string;
  name: string;
  is_directory: boolean;
  size_bytes: number | null;
  suggested_role: CreationArtifactRole;
  suggested_variant: string | null;
  device_hint: string;
}

export interface CreationSyncStatus {
  scope: string | null;
  cursor: number;
  pending_count: number;
  last_synced_at: number | null;
  last_error: string | null;
}

export type CreationRequest =
  | { operation: 'list_works'; kind?: CreationKind; series_id?: string; stage?: CreationStage; platform?: CreationPlatform; template_id?: string; query?: string; include_archived?: boolean; limit?: number }
  | { operation: 'get_work'; id: string }
  | { operation: 'upsert_work'; work: CreationUpsertWorkInput }
  | { operation: 'delete_work'; id: string }
  | { operation: 'upsert_publication'; publication: CreationUpsertPublicationInput }
  | { operation: 'delete_publication'; id: string }
  | { operation: 'record_metrics'; entries: CreationRecordMetricEntry[] }
  | { operation: 'query_metrics'; work_id?: string; publication_id?: string; platform?: CreationPlatform; kind?: CreationKind; series_id?: string; template_id?: string; mode?: 'latest' | 'timeline' | 'window'; target_hours?: number; limit?: number }
  | { operation: 'list_assets'; kind?: CreationAssetKind; query?: string }
  | { operation: 'upsert_asset'; asset: CreationUpsertAssetInput }
  | { operation: 'delete_asset'; id: string }
  | { operation: 'list_templates'; kind?: CreationKind; series_id?: string; status?: CreationTemplateStatus; query?: string; omit_content?: boolean }
  | { operation: 'get_template'; id: string }
  | { operation: 'upsert_template'; template: CreationUpsertTemplateInput }
  | { operation: 'delete_template'; id: string }
  | { operation: 'get_settings' }
  | { operation: 'update_settings'; settings: Partial<CreationSettings> }
  | { operation: 'get_sync_status' }
  | { operation: 'trigger_sync' }
  | { operation: 'pick_local_file'; mode?: 'file' | 'directory' }
  | { operation: 'read_artifact_preview'; work_id: string; artifact_id: string }
  | { operation: 'open_artifact'; work_id?: string; artifact_id?: string; asset_id?: string; reveal?: boolean }
  // Personal Blog Studio operations
  | { operation: 'get_article_bundle'; work_id: string }
  | { operation: 'upsert_article_bundle'; bundle: BlogArticleBundleInput }
  | { operation: 'list_article_bundles'; include_content?: boolean }
  | { operation: 'get_blog_graph' }
  | { operation: 'update_blog_graph'; graph: { trails: BlogContentGraph['trails']; relations: BlogContentGraph['relations'] } }
  | { operation: 'get_blog_site_schema' }
  | { operation: 'save_blog_site_schema'; schema: BlogSiteSchema }
  | { operation: 'refresh_blog_schema' }
  | { operation: 'get_blog_config' }
  | { operation: 'update_blog_config'; config: BlogPublisherConfigUpdate }
  | { operation: 'upload_blog_image'; work_id?: string; channel?: string; slug?: string; file_path?: string; data_base64?: string; file_name?: string; mime_type?: string; alt?: string }
  | { operation: 'validate_blog'; work_id?: string }
  | { operation: 'publish_blog'; note?: string; work_ids?: string[] }
  | { operation: 'preview_blog_article'; work_id: string; open_external?: boolean }
  | { operation: 'list_blog_releases' }
  | { operation: 'rollback_blog_release'; rev: string }
  | { operation: 'import_local_blog_repo'; repo_path?: string; overwrite_existing?: boolean }
  | { operation: 'import_cloud_blog_release'; rev?: string; overwrite_existing?: boolean }
  | { operation: 'export_blog_to_local_repo'; target_dir: string; include_unpublished?: boolean }
  // Station Stamps Collection Studio operations
  | { operation: 'list_stamps_state' }
  | { operation: 'upsert_station'; station: StampStationInput }
  | { operation: 'delete_station'; id: string }
  | { operation: 'upsert_stamp'; stamp: StampRecordInput }
  | { operation: 'delete_stamp'; id: string }
  | { operation: 'upsert_station_route'; route: StationRouteInput; bidirectional?: boolean }
  | { operation: 'delete_station_route'; id: string }
  | { operation: 'upsert_stamp_journey'; journey: StampJourneyInput }
  | { operation: 'delete_stamp_journey'; id: string }
  | { operation: 'validate_stamps' }
  | { operation: 'upload_stamp_image'; station_id: string; slot?: 'stamp' | 'station' | 'context' | 'album'; file_path?: string; data_base64?: string; file_name?: string; mime_type?: string; alt?: string }
  | { operation: 'publish_stamps'; note?: string }
  | { operation: 'list_stamps_releases' }
  | { operation: 'rollback_stamps_release'; rev: string }
  | { operation: 'import_local_stamps_repo'; repo_path?: string; overwrite_existing?: boolean }
  | { operation: 'import_cloud_stamps_release'; rev?: string; overwrite_existing?: boolean }
  | { operation: 'export_stamps_archive'; target_dir: string; include_unpublished?: boolean };

export interface CreationResponse {
  ok?: boolean;
  errorCode?: string;
  hint?: string;
  works?: CreationWorkWithPublications[];
  stats?: CreationOverviewStats;
  detail?: CreationWorkDetail;
  work?: CreationWork;
  publication?: CreationPublication;
  recorded?: CreationMetricSnapshot[];
  skipped?: Array<{ index: number; reason: string }>;
  comparisons?: CreationMetricComparisonRow[];
  snapshots?: CreationMetricSnapshot[];
  assets?: CreationAsset[];
  asset?: CreationAsset;
  templates?: CreationTemplate[];
  template?: CreationTemplate;
  settings?: CreationSettings;
  sync_status?: CreationSyncStatus;
  picked?: CreationPickedLocalFile | null;
  preview_data_url?: string | null;
  opened?: boolean;
  // Personal Blog Studio responses
  article_bundle?: BlogArticleBundle;
  article_bundles?: BlogArticleBundle[];
  blog_graph?: BlogContentGraph;
  blog_schema?: BlogSiteSchema;
  blog_config?: BlogPublisherPublicConfig;
  uploaded_media?: BlogMediaRef;
  validation?: BlogValidationReport;
  published_rev?: string;
  published_count?: number;
  revalidated?: boolean;
  revalidate_error?: string | null;
  preview_url?: string;
  preview_expires_at?: number;
  releases?: BlogReleaseSummary[];
  imported_count?: number;
  skipped_count?: number;
  imported_trails?: number;
  imported_relations?: number;
  exported_count?: number;
  exported_dir?: string;
  exported_graph_path?: string;
  // Station Stamps Studio responses
  stamps_state?: StampStudioState;
  station?: StampStation;
  stamp?: StampRecord;
  station_route?: StationRoute;
  stamp_journey?: StampJourney;
  stamps_validation?: StampValidationReport;
  stamps_releases?: StampReleaseSummary[];
  imported_stations?: number;
  imported_stamps?: number;
  imported_routes?: number;
  imported_journeys?: number;
  exported_stamps_path?: string;
}

export interface CreationStudioApi {
  available(): Promise<boolean>;
  execute(request: CreationRequest): Promise<CreationResponse>;
  onChanged(listener: () => void): () => void;
}

export const CREATION_AVAILABLE_CHANNEL = 'umeda-creation:available';
export const CREATION_EXECUTE_CHANNEL = 'umeda-creation:execute';
export const CREATION_CHANGED_CHANNEL = 'umeda-creation:changed';

export const DEFAULT_CREATION_PLATFORMS_BY_KIND: Record<string, CreationPlatform[]> = {
  video: ['douyin', 'bilibili', 'xiaohongshu'],
  article: ['personal_blog', 'wechat_mp', 'zhihu', 'x'],
};

export function platformsForKind(kind: CreationKind, settings?: CreationSettings | null): CreationPlatform[] {
  const configured = settings?.default_platforms_by_kind?.[kind];
  if (configured && configured.length > 0) return configured;
  return DEFAULT_CREATION_PLATFORMS_BY_KIND[kind] ?? DEFAULT_CREATION_PLATFORMS_BY_KIND.video;
}

export function platformDisplayLabel(platform: CreationPlatform, locale: string): string {
  const preset = CREATION_PLATFORM_PRESETS.find((item) => item.id === platform);
  if (!preset) return platform;
  return locale.toLowerCase().startsWith('zh') ? preset.labelZh : preset.labelEn;
}

export function computeEngagementRate(snapshot: CreationMetricSnapshot | null): number | null {
  if (!snapshot || !snapshot.views || snapshot.views <= 0) return null;
  const interactions = (snapshot.likes ?? 0) + (snapshot.comments ?? 0) + (snapshot.favorites ?? 0) + (snapshot.shares ?? 0);
  return Math.round((interactions / snapshot.views) * 10000) / 100;
}

export function computeHoursSincePublish(publishedAt: number | null, capturedAt: number): number | null {
  if (typeof publishedAt !== 'number' || !Number.isFinite(publishedAt) || capturedAt < publishedAt) return null;
  return Math.round(((capturedAt - publishedAt) / 3_600_000) * 10) / 10;
}

export function formatCompactMetric(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  // Above 1e8 the 万 scale reads as "123456.9w"; switch to 亿 so viral counts stay short.
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(2).replace(/\.?0+$/, '')}亿`;
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(value >= 100_000 ? 1 : 2).replace(/\.?0+$/, '')}w`;
  return value.toLocaleString('en-US');
}

export function formatDurationSeconds(sec: number | null | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '—';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export function extractExtraMetricNumber(
  extra: Record<string, number | string | null> | null | undefined,
  keys: readonly string[],
): number | null {
  if (!extra) return null;
  for (const key of keys) {
    const raw = extra[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const cleaned = raw.trim().replace(/%$/, '');
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

export function getTwoSecBounceRate(snapshot: CreationMetricSnapshot | null | undefined): number | null {
  return extractExtraMetricNumber(snapshot?.platform_extra, ['two_sec_bounce_rate', 'bounce_2s', '2s_bounce_rate']);
}

export function getFiveSecCompletionRate(snapshot: CreationMetricSnapshot | null | undefined): number | null {
  return extractExtraMetricNumber(snapshot?.platform_extra, ['five_sec_completion_rate', 'completion_5s', '5s_completion_rate']);
}

export function getFeedRatio(snapshot: CreationMetricSnapshot | null | undefined): number | null {
  return extractExtraMetricNumber(snapshot?.platform_extra, ['feed_ratio', 'recommend_ratio', 'recommendation_ratio']);
}

export function getAvgWatchRatio(
  snapshot: CreationMetricSnapshot | null | undefined,
  durationSec?: number | null,
): number | null {
  const explicit = extractExtraMetricNumber(snapshot?.platform_extra, ['avg_watch_ratio', 'watch_ratio']);
  if (explicit !== null) return explicit;
  if (
    typeof snapshot?.avg_watch_sec === 'number'
    && Number.isFinite(snapshot.avg_watch_sec)
    && typeof durationSec === 'number'
    && Number.isFinite(durationSec)
    && durationSec > 0
  ) {
    return Math.round((snapshot.avg_watch_sec / durationSec) * 10000) / 100;
  }
  return null;
}

export function formatTemplateVersionPair(
  version: string | null | undefined,
  previousVersion?: string | null,
): string | null {
  const curr = version?.trim() || null;
  const prev = previousVersion?.trim() || null;
  if (!curr) return null;
  if (prev && prev !== curr) return `${prev}→${curr}`;
  return curr;
}

export function suggestNextTemplateVersion(version: string | null | undefined): string {
  const trimmed = (version ?? '').trim();
  if (!trimmed) return 'V1';
  const dotted = /^(.*?)(\d+)\.(\d+)$/.exec(trimmed);
  if (dotted) {
    return `${dotted[1]}${dotted[2]}.${Number(dotted[3]) + 1}`;
  }
  const integer = /^(.*?)(\d+)$/.exec(trimmed);
  if (integer) {
    return `${integer[1]}${Number(integer[2]) + 1}`;
  }
  return `${trimmed}.1`;
}

export type CreationPaletteSlot = 1 | 2 | 3 | 4 | 5 | 'neutral';

export function assignTemplatePaletteSlot(
  templateId: string | null | undefined,
  orderedTemplateIds: readonly string[],
): CreationPaletteSlot {
  if (!templateId) return 'neutral';
  const index = orderedTemplateIds.indexOf(templateId);
  if (index >= 0) return ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
  let hash = 0;
  for (let i = 0; i < templateId.length; i += 1) {
    hash = ((hash * 31) + templateId.charCodeAt(i)) | 0;
  }
  return ((Math.abs(hash) % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

export interface CreationTemplateAggregate {
  template_id: string | null;
  version: string;
  title: string;
  summary: string;
  parent_template_id: string | null;
  status: CreationTemplateStatus | null;
  sample_count: number;
  work_ids: string[];
  episode_labels: string[];
  total_views: number;
  avg_views: number | null;
  avg_views_per_hour: number | null;
  avg_feed_ratio: number | null;
  avg_two_sec_bounce: number | null;
  avg_two_sec_retention: number | null;
  avg_five_sec_completion: number | null;
  avg_watch_sec: number | null;
  avg_watch_ratio: number | null;
  avg_completion_rate: number | null;
  avg_engagement_rate: number | null;
  total_likes: number;
  total_favorites: number;
  total_new_followers: number;
}

export function windowToleranceHours(targetHours: number): number {
  return Math.max(4, Math.min(36, Math.round(targetHours * 0.25 * 10) / 10));
}

function interpolateNumber(a: number | null, b: number | null, ratio: number, decimals: number): number | null {
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  const val = a + (b - a) * ratio;
  if (decimals === 0) return Math.round(val);
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

/**
 * Resolve a fair snapshot at `targetHours` after publish for irregular ad-hoc captures:
 * 1. `exact`: real snapshot within tolerance (±25%, clamped to 4h..36h).
 * 2. `interpolated`: bracketed between an earlier and a later capture -> linear estimate.
 * 3. `uncovered`: no point within tolerance and not bracketed -> returns latest real snapshot
 *    tagged `uncovered` so UI can disclose coverage honestly and exclude it from averages.
 */
export function resolveWindowSnapshot(
  snaps: readonly CreationMetricSnapshot[],
  targetHours: number,
): {
  snapshot: CreationMetricSnapshot;
  match: CreationWindowMatchKind;
  anchorHours: [number, number] | null;
} {
  const latest = snaps[snaps.length - 1];
  if (!Number.isFinite(targetHours) || targetHours <= 0) {
    return { snapshot: latest, match: 'latest', anchorHours: null };
  }

  const aged = snaps
    .filter((s) => typeof s.hours_since_publish === 'number' && Number.isFinite(s.hours_since_publish) && s.hours_since_publish >= 0)
    .sort((a, b) => (a.hours_since_publish as number) - (b.hours_since_publish as number));

  if (aged.length === 0) {
    return { snapshot: latest, match: 'uncovered', anchorHours: null };
  }

  const tolerance = windowToleranceHours(targetHours);
  let best: CreationMetricSnapshot | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const snap of aged) {
    const diff = Math.abs((snap.hours_since_publish as number) - targetHours);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = snap;
    }
  }
  if (best && bestDiff <= tolerance) {
    return { snapshot: best, match: 'exact', anchorHours: null };
  }

  let before: CreationMetricSnapshot | null = null;
  let after: CreationMetricSnapshot | null = null;
  for (const snap of aged) {
    const h = snap.hours_since_publish as number;
    if (h < targetHours) before = snap;
    else if (h > targetHours && !after) after = snap;
  }

  if (before && after) {
    const h1 = before.hours_since_publish as number;
    const h2 = after.hours_since_publish as number;
    const span = h2 - h1;
    if (span > 0) {
      const ratio = (targetHours - h1) / span;
      const extra: Record<string, number | string | null> = {};
      const b2 = interpolateNumber(getTwoSecBounceRate(before), getTwoSecBounceRate(after), ratio, 2);
      if (b2 !== null) extra.two_sec_bounce_rate = b2;
      const c5 = interpolateNumber(getFiveSecCompletionRate(before), getFiveSecCompletionRate(after), ratio, 2);
      if (c5 !== null) extra.five_sec_completion_rate = c5;
      const fr = interpolateNumber(getFeedRatio(before), getFeedRatio(after), ratio, 1);
      if (fr !== null) extra.feed_ratio = fr;

      const interpolated: CreationMetricSnapshot = {
        id: `${before.id}~${after.id}@${targetHours}h`,
        publication_id: before.publication_id,
        captured_at: Math.round(before.captured_at + (after.captured_at - before.captured_at) * ratio),
        hours_since_publish: targetHours,
        views: interpolateNumber(before.views, after.views, ratio, 0),
        likes: interpolateNumber(before.likes, after.likes, ratio, 0),
        comments: interpolateNumber(before.comments, after.comments, ratio, 0),
        favorites: interpolateNumber(before.favorites, after.favorites, ratio, 0),
        shares: interpolateNumber(before.shares, after.shares, ratio, 0),
        new_followers: interpolateNumber(before.new_followers, after.new_followers, ratio, 0),
        completion_rate: interpolateNumber(before.completion_rate, after.completion_rate, ratio, 2),
        avg_watch_sec: interpolateNumber(before.avg_watch_sec, after.avg_watch_sec, ratio, 1),
        ctr: interpolateNumber(before.ctr, after.ctr, ratio, 2),
        platform_extra: extra,
        source: after.source,
        note: '',
      };
      return {
        snapshot: interpolated,
        match: 'interpolated',
        anchorHours: [h1, h2],
      };
    }
  }

  return { snapshot: latest, match: 'uncovered', anchorHours: null };
}

export function describeElapsedAge(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now(),
): { unit: 'now' | 'minutes' | 'hours' | 'days'; value: number } | null {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) return null;
  const diffMs = Math.max(0, nowMs - timestampMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 5) return { unit: 'now', value: 0 };
  if (mins < 60) return { unit: 'minutes', value: mins };
  const hours = Math.round((diffMs / 3_600_000) * 10) / 10;
  if (hours < 24) return { unit: 'hours', value: Math.max(1, Math.round(hours)) };
  return { unit: 'days', value: Math.max(1, Math.floor(diffMs / 86_400_000)) };
}

/** Exception-driven staleness check: flags active (<14d old) content unrefreshed for >24h. */
export function isComparisonRowStale(
  row: Pick<CreationMetricComparisonRow, 'latest_captured_at' | 'current_age_hours' | 'snapshot'>,
  nowMs: number = Date.now(),
): boolean {
  const lastCheck = row.latest_captured_at ?? row.snapshot.verified_at ?? row.snapshot.captured_at;
  if (!Number.isFinite(lastCheck) || lastCheck <= 0) return false;
  const staleMs = nowMs - lastCheck;
  if (staleMs < 24 * 3_600_000) return false;
  if (typeof row.current_age_hours === 'number' && row.current_age_hours > 14 * 24) return false;
  return true;
}

function weightedMeanRounded(
  pairs: ReadonlyArray<{ value: number; weight: number }>,
  decimals = 2,
): number | null {
  if (pairs.length === 0) return null;
  let weightSum = 0;
  let weightedTotal = 0;
  for (const p of pairs) {
    const w = p.weight > 0 ? p.weight : 1;
    weightSum += w;
    weightedTotal += p.value * w;
  }
  if (weightSum <= 0) return null;
  const factor = 10 ** decimals;
  return Math.round((weightedTotal / weightSum) * factor) / factor;
}

function mergePlatformGrowthPoints(
  platforms: readonly CreationMetricComparisonRow[],
): CreationGrowthPoint[] {
  const curves = platforms
    .map((p) => (p.growth_points ?? []).filter((pt) => Number.isFinite(pt.hours) && Number.isFinite(pt.views)))
    .filter((pts) => pts.length > 0);
  if (curves.length === 0) return [];
  if (curves.length === 1) return curves[0];

  const hourSet = new Set<number>();
  for (const pts of curves) {
    for (const pt of pts) hourSet.add(Math.round(pt.hours * 10) / 10);
  }
  const sortedHours = [...hourSet].sort((a, b) => a - b);

  const evalCurve = (pts: readonly CreationGrowthPoint[], h: number): number => {
    if (h < pts[0].hours) return 0;
    if (h >= pts[pts.length - 1].hours) return pts[pts.length - 1].views;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (h >= a.hours && h <= b.hours) {
        const span = b.hours - a.hours;
        if (span <= 0) return b.views;
        return Math.round(a.views + ((b.views - a.views) * (h - a.hours)) / span);
      }
    }
    return pts[pts.length - 1].views;
  };

  return sortedHours.map((hours) => {
    let totalViews = 0;
    let maxCaptured = 0;
    for (const pts of curves) {
      totalViews += evalCurve(pts, hours);
      for (const pt of pts) {
        if (Math.abs(pt.hours - hours) < 0.15 && pt.captured_at > maxCaptured) {
          maxCaptured = pt.captured_at;
        }
      }
    }
    return { hours, views: totalViews, captured_at: maxCaptured };
  });
}

/**
 * Group multi-platform comparison rows into one unified summary row per Work:
 * - Counts (views, likes, comments, favorites, shares, followers) sum across covered platforms.
 * - Rates (2s bounce, 5s completion, completion, avg watch, feed ratio) compute views-weighted
 *   averages ONLY across platforms that report each metric (null platforms never dilute rates).
 */
export function aggregateComparisonRowsByWork(
  rows: readonly CreationMetricComparisonRow[],
): CreationWorkMetricSummary[] {
  const byWork = new Map<string, CreationMetricComparisonRow[]>();
  for (const row of rows) {
    const list = byWork.get(row.work_id) ?? [];
    list.push(row);
    byWork.set(row.work_id, list);
  }

  const summaries: CreationWorkMetricSummary[] = [];
  for (const [workId, group] of byWork.entries()) {
    const sortedPlatforms = [...group].sort((a, b) => (b.snapshot.views ?? -1) - (a.snapshot.views ?? -1));
    const covered = sortedPlatforms.filter((r) => r.window_match !== 'uncovered');
    const active = covered.length > 0 ? covered : sortedPlatforms;
    const primary = active[0];

    const sumOrNull = (pick: (s: CreationMetricSnapshot) => number | null): number | null => {
      let total = 0;
      let any = false;
      for (const r of active) {
        const v = pick(r.snapshot);
        if (typeof v === 'number' && Number.isFinite(v)) {
          total += v;
          any = true;
        }
      }
      return any ? total : null;
    };

    const weightedRate = (pick: (s: CreationMetricSnapshot) => number | null, decimals = 2): number | null => {
      const pairs: Array<{ value: number; weight: number }> = [];
      for (const r of active) {
        const v = pick(r.snapshot);
        if (typeof v === 'number' && Number.isFinite(v)) {
          pairs.push({ value: v, weight: r.snapshot.views ?? 1 });
        }
      }
      return weightedMeanRounded(pairs, decimals);
    };

    const extra: Record<string, number | string | null> = {};
    const b2 = weightedRate(getTwoSecBounceRate, 2);
    if (b2 !== null) extra.two_sec_bounce_rate = b2;
    const c5 = weightedRate(getFiveSecCompletionRate, 2);
    if (c5 !== null) extra.five_sec_completion_rate = c5;
    const fr = weightedRate(getFeedRatio, 1);
    if (fr !== null) extra.feed_ratio = fr;

    const publishTimes = sortedPlatforms
      .map((r) => r.published_at)
      .filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
    const earliestPublished = publishTimes.length > 0 ? Math.min(...publishTimes) : null;

    const capturedTimes = sortedPlatforms
      .map((r) => r.latest_captured_at ?? r.snapshot.verified_at ?? r.snapshot.captured_at)
      .filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
    const latestCaptured = capturedTimes.length > 0 ? Math.max(...capturedTimes) : primary.snapshot.captured_at;
    const oldestCaptured = capturedTimes.length > 0 ? Math.min(...capturedTimes) : null;

    const ageHoursList = active
      .map((r) => r.snapshot.hours_since_publish)
      .filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
    const maxHoursSincePublish = ageHoursList.length > 0 ? Math.max(...ageHoursList) : null;

    const currentAgeList = sortedPlatforms
      .map((r) => r.current_age_hours)
      .filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
    const maxCurrentAge = currentAgeList.length > 0 ? Math.max(...currentAgeList) : null;

    let deltaViewsSum = 0;
    let hasDelta = false;
    for (const r of active) {
      if (typeof r.delta_views === 'number' && Number.isFinite(r.delta_views)) {
        deltaViewsSum += r.delta_views;
        hasDelta = true;
      }
    }

    const windowMatch: CreationWindowMatchKind =
      covered.length === 0
        ? 'uncovered'
        : active.some((r) => r.window_match === 'interpolated')
          ? 'interpolated'
          : active.some((r) => r.window_match === 'exact')
            ? 'exact'
            : 'latest';

    const mergedSnapshot: CreationMetricSnapshot = {
      id: sortedPlatforms.length === 1 ? primary.snapshot.id : `work:${workId}:${primary.snapshot.id}`,
      publication_id: sortedPlatforms.length === 1 ? primary.publication_id : `work:${workId}`,
      captured_at: latestCaptured,
      verified_at: latestCaptured,
      hours_since_publish: maxHoursSincePublish,
      views: sumOrNull((s) => s.views),
      likes: sumOrNull((s) => s.likes),
      comments: sumOrNull((s) => s.comments),
      favorites: sumOrNull((s) => s.favorites),
      shares: sumOrNull((s) => s.shares),
      new_followers: sumOrNull((s) => s.new_followers),
      completion_rate: weightedRate((s) => s.completion_rate, 2),
      avg_watch_sec: weightedRate((s) => s.avg_watch_sec, 1),
      ctr: weightedRate((s) => s.ctr, 2),
      platform_extra: extra,
      source: primary.snapshot.source,
      note: primary.snapshot.note,
    };

    const mergedRow: CreationMetricComparisonRow = {
      ...primary,
      publication_id: mergedSnapshot.publication_id,
      platform: sortedPlatforms.length === 1 ? primary.platform : 'all',
      platform_title: primary.work_title || primary.platform_title,
      platform_url: sortedPlatforms.length === 1 ? primary.platform_url : null,
      published_at: earliestPublished,
      snapshot: mergedSnapshot,
      engagement_rate: computeEngagementRate(mergedSnapshot),
      window_match: windowMatch,
      window_target_hours: primary.window_target_hours ?? null,
      window_anchor_hours: sortedPlatforms.length === 1 ? (primary.window_anchor_hours ?? null) : null,
      delta_views: hasDelta ? deltaViewsSum : null,
      latest_captured_at: latestCaptured,
      current_age_hours: maxCurrentAge,
      snapshot_count: sortedPlatforms.reduce((sum, r) => sum + (r.snapshot_count ?? 1), 0),
      growth_points: mergePlatformGrowthPoints(sortedPlatforms),
    };

    summaries.push({
      work_id: workId,
      row: mergedRow,
      platforms: sortedPlatforms,
      covered_platform_count: covered.length,
      oldest_captured_at: oldestCaptured,
    });
  }

  return summaries;
}

function meanRounded(values: number[], decimals = 2): number | null {
  if (values.length === 0) return null;
  const factor = 10 ** decimals;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / values.length) * factor) / factor;
}

/**
 * Aggregate playback comparison rows by template version for side-by-side evolution analysis.
 * Automatically collapses multi-platform rows for the same work_id into 1 work sample and
 * excludes `uncovered` window rows so irregular captures never dilute template averages.
 */
export function computeTemplateAggregates(
  rows: readonly CreationMetricComparisonRow[],
  templates: readonly CreationTemplate[] = [],
): CreationTemplateAggregate[] {
  const tplById = new Map(templates.map((t) => [t.id, t]));
  const coveredRows = rows.filter((row) => row.window_match !== 'uncovered');
  const perWorkRows = aggregateComparisonRowsByWork(coveredRows).map((summary) => summary.row);
  const buckets = new Map<string, CreationMetricComparisonRow[]>();

  for (const row of perWorkRows) {
    const key = row.template_id ?? '__unlinked__';
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  }

  const orderedKeys: string[] = [];
  const seen = new Set<string>();
  const sortedTemplates = [...templates].sort((a, b) => a.created_at - b.created_at || a.version.localeCompare(b.version, undefined, { numeric: true }));
  for (const tpl of sortedTemplates) {
    if (buckets.has(tpl.id)) {
      orderedKeys.push(tpl.id);
      seen.add(tpl.id);
    }
  }
  for (const key of buckets.keys()) {
    if (!seen.has(key)) orderedKeys.push(key);
  }

  return orderedKeys.map((key) => {
    const group = buckets.get(key) ?? [];
    const tpl = key === '__unlinked__' ? undefined : tplById.get(key);
    const views: number[] = [];
    const vph: number[] = [];
    const feedRatios: number[] = [];
    const bounce2s: number[] = [];
    const comp5s: number[] = [];
    const watchSecs: number[] = [];
    const watchRatios: number[] = [];
    const completions: number[] = [];
    const engagements: number[] = [];
    const workIds = new Set<string>();
    const epLabels: string[] = [];
    const epSeen = new Set<string>();

    let totalViews = 0;
    let totalLikes = 0;
    let totalFavorites = 0;
    let totalNewFollowers = 0;

    for (const row of group) {
      workIds.add(row.work_id);
      const ep = row.slug || row.work_title;
      if (!epSeen.has(ep)) {
        epSeen.add(ep);
        epLabels.push(ep);
      }
      const snap = row.snapshot;
      if (typeof snap.views === 'number') {
        views.push(snap.views);
        totalViews += snap.views;
        if (typeof snap.hours_since_publish === 'number' && snap.hours_since_publish > 0) {
          vph.push(snap.views / snap.hours_since_publish);
        }
      }
      const feed = getFeedRatio(snap);
      if (feed !== null) feedRatios.push(feed);
      const b2 = getTwoSecBounceRate(snap);
      if (b2 !== null) bounce2s.push(b2);
      const c5 = getFiveSecCompletionRate(snap);
      if (c5 !== null) comp5s.push(c5);
      if (typeof snap.avg_watch_sec === 'number') watchSecs.push(snap.avg_watch_sec);
      const wr = getAvgWatchRatio(snap, row.duration_sec);
      if (wr !== null) watchRatios.push(wr);
      if (typeof snap.completion_rate === 'number') completions.push(snap.completion_rate);
      if (typeof row.engagement_rate === 'number') engagements.push(row.engagement_rate);
      totalLikes += snap.likes ?? 0;
      totalFavorites += snap.favorites ?? 0;
      totalNewFollowers += snap.new_followers ?? 0;
    }

    const avgBounce = meanRounded(bounce2s, 2);
    return {
      template_id: key === '__unlinked__' ? null : key,
      version: tpl?.version ?? group[0]?.template_version ?? '—',
      title: tpl?.title ?? group[0]?.template_title ?? '',
      summary: tpl?.summary ?? '',
      parent_template_id: tpl?.parent_template_id ?? null,
      status: tpl?.status ?? null,
      sample_count: group.length,
      work_ids: [...workIds],
      episode_labels: epLabels,
      total_views: totalViews,
      avg_views: meanRounded(views, 0),
      avg_views_per_hour: meanRounded(vph, 1),
      avg_feed_ratio: meanRounded(feedRatios, 1),
      avg_two_sec_bounce: avgBounce,
      avg_two_sec_retention: avgBounce !== null ? Math.round((100 - avgBounce) * 100) / 100 : null,
      avg_five_sec_completion: meanRounded(comp5s, 2),
      avg_watch_sec: meanRounded(watchSecs, 1),
      avg_watch_ratio: meanRounded(watchRatios, 2),
      avg_completion_rate: meanRounded(completions, 2),
      avg_engagement_rate: meanRounded(engagements, 2),
      total_likes: totalLikes,
      total_favorites: totalFavorites,
      total_new_followers: totalNewFollowers,
    };
  });
}
