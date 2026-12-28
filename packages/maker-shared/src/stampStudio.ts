import type { WorkKnowledgeLink } from './workManagement';

export const STAMP_REGIONS = [
  '北海道',
  '東北',
  '関東',
  '甲信越',
  '東海',
  '近畿',
  '北陸',
  '中国',
  '四国',
  '九州',
  '沖縄',
] as const;

export type StampRegion = (typeof STAMP_REGIONS)[number];

export const STAMP_ROUTE_TYPES = [
  'shinkansen',
  'railway',
  'subway',
  'monorail',
  'air',
] as const;

export type StampRouteType = (typeof STAMP_ROUTE_TYPES)[number];

export const STAMP_CARD_SIZES = ['square', 'wide', 'large'] as const;
export type StampCardSize = (typeof STAMP_CARD_SIZES)[number];

export const STATION_STAMP_STATUSES = ['active', 'removed', 'seasonal', 'unknown'] as const;
export type StationStampStatus = (typeof STATION_STAMP_STATUSES)[number];

export const DEFAULT_STAMP_RELATION_ROLES = [
  '生活主场',
  '通学必经',
  '初抵纪念',
  '换乘枢纽',
  '周末觅食',
  '旅途偶遇',
  '专程打卡',
  '风景秘境',
] as const;

export interface RailDiagramLine {
  path: string;
  label: string;
  color: string;
  routeType?: StampRouteType;
  strokeWidth?: number;
  dashArray?: string;
}

export interface RailDiagramNode {
  label: string;
  stationId?: string;
  x: number;
  y: number;
  role: 'current' | 'collected' | 'direction';
}

export interface RailDiagramBadge {
  label: string;
  color: string;
}

export interface StationRailDiagram {
  viewBox?: string;
  lines: RailDiagramLine[];
  nodes: RailDiagramNode[];
  badges?: RailDiagramBadge[];
}

export interface StampStation {
  /** Stable kebab-case station ID (e.g. `shin-osaka`, `ibaraki`). */
  id: string;
  /** Japanese Kanji station name (e.g. `茨木駅`). */
  name: string;
  /** Primary railway line name. */
  line: string;
  city: string;
  prefecture: string;
  region: StampRegion;
  operator?: string;
  address?: string;
  lat?: number;
  lng?: number;
  /** Physical stamp availability status (e.g. removed at JR Central stations). */
  stamp_status?: StationStampStatus;
  rail_diagram?: StationRailDiagram | null;
  updated_at: number;
}

export interface StampStationInput {
  id: string;
  name: string;
  line: string;
  city: string;
  prefecture: string;
  region: StampRegion;
  operator?: string;
  address?: string;
  lat?: number | null;
  lng?: number | null;
  stamp_status?: StationStampStatus;
  rail_diagram?: StationRailDiagram | null;
}

export interface StampImages {
  stamp: string;
  station?: string;
  context?: string;
  album?: string[];
}

/** Additional visit / memory note attached to a station stamp. */
export interface StampMemoryEntry {
  id: string;
  date: string;
  title?: string;
  content: string;
  photos?: string[];
  companions?: string[];
}

export interface StampRecord {
  /** 3-digit collection ID (e.g. `090`) or custom unique ID. */
  id: string;
  station_id: string;
  /** Collection date `YYYY/MM/DD`. */
  date: string;
  /** True when the date is still an imported TODO placeholder (e.g. `2026/05/25`). */
  date_placeholder?: boolean;
  /** Specific physical stamp booth location (e.g. `改札外 北口案内所`). */
  collected_at?: string;
  images: StampImages;
  /** Main personal story & memories with this station (Markdown / multi-paragraph). */
  story: string;
  note?: string;
  size: StampCardSize;
  /** Personal relationship roles with this station (e.g. 生活主场, 通学必经, 旅途偶遇). */
  relation_roles: string[];
  visit_count?: number;
  companions?: string[];
  highlights?: string[];
  /** Related personal blog article slugs (e.g. `life/japan/...`). */
  linked_post_slugs: string[];
  /** Related KOS notes or tasks. */
  knowledge_links: WorkKnowledgeLink[];
  /** Multi-visit timeline memories beyond the main story. */
  memories: StampMemoryEntry[];
  publish_enabled: boolean;
  published_rev: string | null;
  published_at: number | null;
  updated_at: number;
}

export interface StampRecordInput {
  id?: string;
  station_id: string;
  date?: string;
  date_placeholder?: boolean;
  collected_at?: string;
  images?: Partial<StampImages>;
  story?: string;
  note?: string;
  size?: StampCardSize;
  relation_roles?: string[];
  visit_count?: number | null;
  companions?: string[];
  highlights?: string[];
  linked_post_slugs?: string[];
  knowledge_links?: WorkKnowledgeLink[];
  memories?: StampMemoryEntry[];
  publish_enabled?: boolean;
  published_rev?: string | null;
  published_at?: number | null;
}

export interface StationRoute {
  id: string;
  from_station_id: string;
  to_station_id: string;
  route_type?: StampRouteType;
  line?: string;
  duration?: string;
  label?: string;
  geometry?: Array<[number, number]>;
  updated_at: number;
}

export interface StationRouteInput {
  id?: string;
  from_station_id: string;
  to_station_id: string;
  route_type?: StampRouteType;
  line?: string;
  duration?: string;
  label?: string;
  geometry?: Array<[number, number]>;
}

export interface StampJourney {
  id: string;
  title: string;
  date_range: string;
  description: string;
  station_ids: string[];
  linked_post_slugs: string[];
  updated_at: number;
}

export interface StampJourneyInput {
  id?: string;
  title: string;
  date_range?: string;
  description?: string;
  station_ids?: string[];
  linked_post_slugs?: string[];
}

export interface StampStudioState {
  stations: StampStation[];
  stamps: StampRecord[];
  routes: StationRoute[];
  journeys: StampJourney[];
}

export interface StampValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  entity_id?: string;
  field?: string;
}

export interface StampValidationReport {
  ok: boolean;
  errors: StampValidationIssue[];
  warnings: StampValidationIssue[];
}

export interface StampReleaseSummary {
  rev: string;
  publishedAt: number;
  stationCount: number;
  stampCount: number;
  routeCount: number;
  journeyCount: number;
  note?: string;
}

/** Public R2 snapshot payload consumed by the personal website (zero private fields). */
export interface PublicStampsReleaseBundle {
  schemaVersion: 1;
  rev: string;
  publishedAt: number;
  stations: Array<{
    id: string;
    name: string;
    line: string;
    city: string;
    prefecture: string;
    region: StampRegion;
    operator?: string;
    address?: string;
    lat?: number;
    lng?: number;
    stampStatus?: StationStampStatus;
    railDiagram?: StationRailDiagram;
  }>;
  stampRecords: Array<{
    id: string;
    stationId: string;
    date: string;
    collectedAt?: string;
    images: StampImages;
    story?: string;
    note?: string;
    size: StampCardSize;
    relationRoles?: string[];
    visitCount?: number;
    companions?: string[];
    highlights?: string[];
    linkedPostSlugs?: string[];
    memories?: StampMemoryEntry[];
  }>;
  stationRoutes: Array<{
    fromStationId: string;
    toStationId: string;
    routeType?: StampRouteType;
    line?: string;
    duration?: string;
    label?: string;
    geometry?: Array<[number, number]>;
  }>;
  journeys: Array<{
    id: string;
    title: string;
    dateRange: string;
    description: string;
    stationIds: string[];
    linkedPostSlugs: string[];
  }>;
}

const STATION_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STAMP_DATE_RE = /^\d{4}\/\d{2}\/\d{2}$/;

export function normalizeStationId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function nextStampCollectionId(existing: readonly StampRecord[]): string {
  let maxNum = 0;
  for (const item of existing) {
    const num = Number.parseInt(item.id, 10);
    if (Number.isFinite(num) && num > maxNum) maxNum = num;
  }
  const next = maxNum > 0 ? maxNum + 1 : 1;
  return String(next).padStart(3, '0');
}

export function makeRouteKey(fromStationId: string, toStationId: string, line?: string): string {
  const normLine = (line ?? '').trim();
  return normLine ? `${fromStationId}__${toStationId}__${normLine}` : `${fromStationId}__${toStationId}`;
}

export function isValidStampRegion(value: string): value is StampRegion {
  return (STAMP_REGIONS as readonly string[]).includes(value);
}

export function isPlaceholderStampImage(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  return !/^https?:\/\//i.test(trimmed);
}

export function validateStampsRelease(state: StampStudioState): StampValidationReport {
  const errors: StampValidationIssue[] = [];
  const warnings: StampValidationIssue[] = [];

  const stationIds = new Set<string>();
  for (const st of state.stations) {
    if (!st.id || !STATION_ID_RE.test(st.id)) {
      errors.push({
        severity: 'error',
        code: 'INVALID_STATION_ID',
        entity_id: st.id,
        field: 'id',
        message: `车站 ID「${st.id || '(空)'}」必须为小写英文与连字符（如 shin-osaka）。`,
      });
    } else if (stationIds.has(st.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_STATION_ID',
        entity_id: st.id,
        field: 'id',
        message: `车站 ID「${st.id}」重复。`,
      });
    } else {
      stationIds.add(st.id);
    }

    if (!st.name.trim()) {
      errors.push({
        severity: 'error',
        code: 'MISSING_STATION_NAME',
        entity_id: st.id,
        field: 'name',
        message: `车站「${st.id}」缺少日文站名。`,
      });
    }
    if (!isValidStampRegion(st.region)) {
      errors.push({
        severity: 'error',
        code: 'INVALID_REGION',
        entity_id: st.id,
        field: 'region',
        message: `车站「${st.name || st.id}」的地域「${st.region}」不在允许范围内。`,
      });
    }
    if (st.lat === undefined || st.lng === undefined) {
      warnings.push({
        severity: 'warning',
        code: 'MISSING_COORDS',
        entity_id: st.id,
        field: 'lat',
        message: `车站「${st.name || st.id}」尚未填写经纬度，无法在地图路线中绘制坐标点。`,
      });
    }
  }

  const stampIds = new Set<string>();
  const publishedStationIds = new Set<string>();
  let placeholderDateCount = 0;
  let emptyStoryCount = 0;

  for (const rec of state.stamps) {
    if (!rec.id.trim()) {
      errors.push({
        severity: 'error',
        code: 'MISSING_STAMP_ID',
        field: 'id',
        message: '存在缺少收藏编号的印章记录。',
      });
    } else if (stampIds.has(rec.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_STAMP_ID',
        entity_id: rec.id,
        field: 'id',
        message: `印章编号「${rec.id}」重复。`,
      });
    } else {
      stampIds.add(rec.id);
    }

    if (!stationIds.has(rec.station_id)) {
      errors.push({
        severity: 'error',
        code: 'UNKNOWN_STATION_REF',
        entity_id: rec.id,
        field: 'station_id',
        message: `印章 #${rec.id} 引用了不存在的车站「${rec.station_id}」。`,
      });
    }

    if (!rec.publish_enabled) continue;
    publishedStationIds.add(rec.station_id);

    if (!STAMP_DATE_RE.test(rec.date)) {
      errors.push({
        severity: 'error',
        code: 'INVALID_STAMP_DATE',
        entity_id: rec.id,
        field: 'date',
        message: `印章 #${rec.id} 的日期「${rec.date}」需为 YYYY/MM/DD 格式。`,
      });
    }
    if (!rec.images.stamp.trim()) {
      errors.push({
        severity: 'error',
        code: 'MISSING_STAMP_IMAGE',
        entity_id: rec.id,
        field: 'images.stamp',
        message: `印章 #${rec.id}（${rec.station_id}）缺少印章照片 URL。`,
      });
    } else if (isPlaceholderStampImage(rec.images.stamp)) {
      warnings.push({
        severity: 'warning',
        code: 'LOCAL_STAMP_IMAGE',
        entity_id: rec.id,
        field: 'images.stamp',
        message: `印章 #${rec.id}（${rec.station_id}）仍在使用本地占位图，建议上传至 TOS。`,
      });
    }

    if (rec.date_placeholder) placeholderDateCount += 1;
    if (!rec.story.trim()) emptyStoryCount += 1;
  }

  for (const route of state.routes) {
    if (!stationIds.has(route.from_station_id) || !stationIds.has(route.to_station_id)) {
      errors.push({
        severity: 'error',
        code: 'BROKEN_ROUTE_STATION',
        entity_id: route.id,
        message: `车站路线 ${route.from_station_id} → ${route.to_station_id} 引用了不存在的车站。`,
      });
    } else if (!publishedStationIds.has(route.from_station_id) || !publishedStationIds.has(route.to_station_id)) {
      warnings.push({
        severity: 'warning',
        code: 'ROUTE_UNPUBLISHED_STATION',
        entity_id: route.id,
        message: `路线 ${route.from_station_id} → ${route.to_station_id} 的某一端尚未开启发布，发布快照中将自动忽略此条路线。`,
      });
    }
  }

  if (placeholderDateCount > 0) {
    warnings.push({
      severity: 'warning',
      code: 'PLACEHOLDER_DATES',
      message: `当前有 ${placeholderDateCount} 枚印章的收集日期仍标记为占位，可按需核对修正。`,
    });
  }
  if (emptyStoryCount > 0) {
    warnings.push({
      severity: 'warning',
      code: 'EMPTY_STORIES',
      message: `当前有 ${emptyStoryCount} 座车站尚未写下个人故事。`,
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

export function buildPublicStampsReleaseBundle(
  state: StampStudioState,
  rev: string,
  nowMs: number,
): { validation: StampValidationReport; bundle: PublicStampsReleaseBundle | null } {
  const validation = validateStampsRelease(state);
  if (!validation.ok) return { validation, bundle: null };

  const publishedStamps = state.stamps.filter((rec) => rec.publish_enabled);
  const publishedStationIds = new Set(publishedStamps.map((rec) => rec.station_id));

  const stations = state.stations
    .filter((st) => publishedStationIds.has(st.id))
    .map((st) => ({
      id: st.id,
      name: st.name,
      line: st.line,
      city: st.city,
      prefecture: st.prefecture,
      region: st.region,
      ...(st.operator ? { operator: st.operator } : {}),
      ...(st.address ? { address: st.address } : {}),
      ...(typeof st.lat === 'number' ? { lat: st.lat } : {}),
      ...(typeof st.lng === 'number' ? { lng: st.lng } : {}),
      ...(st.stamp_status && st.stamp_status !== 'unknown' ? { stampStatus: st.stamp_status } : {}),
      ...(st.rail_diagram ? { railDiagram: st.rail_diagram } : {}),
    }));

  const stampRecords = publishedStamps.map((rec) => ({
    id: rec.id,
    stationId: rec.station_id,
    date: rec.date,
    ...(rec.collected_at ? { collectedAt: rec.collected_at } : {}),
    images: {
      stamp: rec.images.stamp,
      ...(rec.images.station ? { station: rec.images.station } : {}),
      ...(rec.images.context ? { context: rec.images.context } : {}),
      ...(rec.images.album && rec.images.album.length > 0 ? { album: rec.images.album } : {}),
    },
    ...(rec.story.trim() ? { story: rec.story } : {}),
    ...(rec.note?.trim() ? { note: rec.note.trim() } : {}),
    size: rec.size,
    ...(rec.relation_roles.length > 0 ? { relationRoles: rec.relation_roles } : {}),
    ...(typeof rec.visit_count === 'number' && rec.visit_count > 0 ? { visitCount: rec.visit_count } : {}),
    ...(rec.companions && rec.companions.length > 0 ? { companions: rec.companions } : {}),
    ...(rec.highlights && rec.highlights.length > 0 ? { highlights: rec.highlights } : {}),
    ...(rec.linked_post_slugs.length > 0 ? { linkedPostSlugs: rec.linked_post_slugs } : {}),
    ...(rec.memories.length > 0 ? { memories: rec.memories } : {}),
  }));

  const stationRoutes = state.routes
    .filter((r) => publishedStationIds.has(r.from_station_id) && publishedStationIds.has(r.to_station_id))
    .map((r) => ({
      fromStationId: r.from_station_id,
      toStationId: r.to_station_id,
      ...(r.route_type ? { routeType: r.route_type } : {}),
      ...(r.line ? { line: r.line } : {}),
      ...(r.duration ? { duration: r.duration } : {}),
      ...(r.label ? { label: r.label } : {}),
      ...(r.geometry && r.geometry.length > 1 ? { geometry: r.geometry } : {}),
    }));

  const journeys = state.journeys
    .map((j) => ({
      id: j.id,
      title: j.title,
      dateRange: j.date_range,
      description: j.description,
      stationIds: j.station_ids.filter((id) => publishedStationIds.has(id)),
      linkedPostSlugs: j.linked_post_slugs,
    }))
    .filter((j) => j.stationIds.length > 0);

  return {
    validation,
    bundle: {
      schemaVersion: 1,
      rev,
      publishedAt: nowMs,
      stations,
      stampRecords,
      stationRoutes,
      journeys,
    },
  };
}
