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
  | { operation: 'list_templates'; kind?: CreationKind; series_id?: string; status?: CreationTemplateStatus; query?: string }
  | { operation: 'get_template'; id: string }
  | { operation: 'upsert_template'; template: CreationUpsertTemplateInput }
  | { operation: 'delete_template'; id: string }
  | { operation: 'get_settings' }
  | { operation: 'update_settings'; settings: Partial<CreationSettings> }
  | { operation: 'get_sync_status' }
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
  templates?: CreationTemplate[];
  template?: CreationTemplate;
  settings?: CreationSettings;
  sync_status?: CreationSyncStatus;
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

function meanRounded(values: number[], decimals = 2): number | null {
  if (values.length === 0) return null;
  const factor = 10 ** decimals;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / values.length) * factor) / factor;
}

/**
 * Aggregate playback comparison rows by template version for side-by-side evolution analysis.
 * Keeps template lineage ordering (oldest -> newest) when templates are provided.
 */
export function computeTemplateAggregates(
  rows: readonly CreationMetricComparisonRow[],
  templates: readonly CreationTemplate[] = [],
): CreationTemplateAggregate[] {
  const tplById = new Map(templates.map((t) => [t.id, t]));
  const buckets = new Map<string, CreationMetricComparisonRow[]>();

  for (const row of rows) {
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
