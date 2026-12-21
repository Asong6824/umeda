import type { WorkKnowledgeLink } from './workManagement.js';
import type { CloudObjectRef } from './cloudStorage.js';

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
    id: 'douyin',
    labelZh: '抖音',
    labelEn: 'Douyin',
    kinds: ['video'],
    defaultCoverVariant: '3x4',
    extraMetricKeys: ['five_sec_completion_rate', 'two_sec_bounce_rate', 'impressions'],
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

export const CREATION_ARTIFACT_ROLES: readonly CreationArtifactRole[] = [
  'video',
  'cover',
  'script',
  'audio',
  'project_dir',
  'document',
  'other',
];

export const CREATION_ASSET_KINDS: readonly CreationKnownAssetKind[] = [
  'voice',
  'bgm',
  'template',
  'reference',
  'guideline',
];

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

export interface CreationWork {
  id: string;
  kind: CreationKind;
  series_id: string | null;
  series_title: string | null;
  slug: string | null;
  title: string;
  summary: string;
  stage: CreationStage;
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

export interface CreationMetricComparisonRow {
  work_id: string;
  work_title: string;
  work_kind: CreationKind;
  series_id: string | null;
  series_title: string | null;
  slug: string | null;
  publication_id: string;
  platform: CreationPlatform;
  platform_title: string;
  platform_url: string | null;
  published_at: number | null;
  snapshot: CreationMetricSnapshot;
  engagement_rate: number | null;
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

export type CreationRequest =
  | { operation: 'list_works'; kind?: CreationKind; series_id?: string; stage?: CreationStage; platform?: CreationPlatform; query?: string; include_archived?: boolean; limit?: number }
  | { operation: 'get_work'; id: string }
  | { operation: 'upsert_work'; work: CreationUpsertWorkInput }
  | { operation: 'delete_work'; id: string }
  | { operation: 'upsert_publication'; publication: CreationUpsertPublicationInput }
  | { operation: 'delete_publication'; id: string }
  | { operation: 'record_metrics'; entries: CreationRecordMetricEntry[] }
  | { operation: 'query_metrics'; work_id?: string; publication_id?: string; platform?: CreationPlatform; kind?: CreationKind; series_id?: string; mode?: 'latest' | 'timeline' | 'window'; target_hours?: number; limit?: number }
  | { operation: 'list_assets'; kind?: CreationAssetKind; query?: string }
  | { operation: 'upsert_asset'; asset: CreationUpsertAssetInput }
  | { operation: 'delete_asset'; id: string }
  | { operation: 'get_settings' }
  | { operation: 'update_settings'; settings: Partial<CreationSettings> }
  | { operation: 'pick_local_file'; mode?: 'file' | 'directory' }
  | { operation: 'read_artifact_preview'; work_id: string; artifact_id: string }
  | { operation: 'open_artifact'; work_id?: string; artifact_id?: string; asset_id?: string; reveal?: boolean };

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
  settings?: CreationSettings;
  picked?: CreationPickedLocalFile | null;
  preview_data_url?: string | null;
  opened?: boolean;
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
  article: ['wechat_mp', 'zhihu', 'x'],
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
