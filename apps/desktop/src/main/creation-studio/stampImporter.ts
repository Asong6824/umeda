import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  isValidStampRegion,
  makeRouteKey,
  normalizeStationId,
  type StampCardSize,
  type StampImages,
  type StampRegion,
  type StampRouteType,
  type StationRailDiagram,
} from '@umeda/maker-shared/stamp-studio';
import { extractTsExportedArray } from './blogImporter';
import type { CreationStudioStore } from './store';

interface RawRepoStation {
  id?: string;
  name?: string;
  line?: string;
  city?: string;
  prefecture?: string;
  region?: string;
  operator?: string;
  address?: string;
  lat?: number;
  lng?: number;
  railDiagram?: StationRailDiagram;
}

interface RawRepoStampRecord {
  id?: string;
  stationId?: string;
  date?: string;
  collectedAt?: string;
  images?: Partial<StampImages>;
  story?: string;
  note?: string;
  size?: StampCardSize;
}

interface RawRepoStationRoute {
  fromStationId?: string;
  toStationId?: string;
  routeType?: StampRouteType;
  line?: string;
  duration?: string;
  label?: string;
  geometry?: Array<[number, number]>;
}

export interface ImportLocalStampsResult {
  imported_stations: number;
  imported_stamps: number;
  imported_routes: number;
  skipped_count: number;
}

/**
 * Read-only importer for `personalsite/src/data/stamps.ts`.
 * Imports stations, stampRecords (auto-flagging placeholder `2026/05/25` dates and
 * removed-stamp annotations), and stationRoutes without ever modifying the source repo.
 */
export async function importLocalStampsRepo(
  store: CreationStudioStore,
  repoPath: string,
  options: { overwriteExisting?: boolean } = {},
): Promise<ImportLocalStampsResult> {
  const stampsFile = path.join(path.resolve(repoPath), 'src', 'data', 'stamps.ts');
  const source = await fs.readFile(stampsFile, 'utf8');

  const rawStations = extractTsExportedArray<RawRepoStation>(source, 'stations');
  const rawRecords = extractTsExportedArray<RawRepoStampRecord>(source, 'stampRecords');
  const rawRoutes = extractTsExportedArray<RawRepoStationRoute>(source, 'stationRoutes');

  const existingState = await store.listStampsState();
  const existingStationIds = new Set(existingState.stations.map((s) => s.id));
  const existingStampIds = new Set(existingState.stamps.map((s) => s.id));
  const existingRouteIds = new Set(existingState.routes.map((r) => r.id));

  // Detect stations that have a TODO placeholder date block (records >= "094" with "2026/05/25")
  const hasTodoPlaceholderBlock = source.includes('TODO: 请替换以下占位日期');

  let importedStations = 0;
  let importedStamps = 0;
  let importedRoutes = 0;
  let skippedCount = 0;

  // Map collectedAt hints to infer removed physical stamp status where noted
  const removedHintByStation = new Set<string>();
  for (const rec of rawRecords) {
    if (rec.stationId && typeof rec.collectedAt === 'string' && rec.collectedAt.includes('已撤去')) {
      removedHintByStation.add(normalizeStationId(rec.stationId));
    }
  }

  for (const raw of rawStations) {
    const id = normalizeStationId(raw.id ?? '');
    if (!id) continue;
    if (!options.overwriteExisting && existingStationIds.has(id)) {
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
      stamp_status: removedHintByStation.has(id) ? 'removed' : 'active',
      rail_diagram: raw.railDiagram ?? null,
    });
    importedStations += 1;
  }

  for (const raw of rawRecords) {
    const id = raw.id?.trim();
    const stationId = normalizeStationId(raw.stationId ?? '');
    if (!id || !stationId) continue;
    if (!options.overwriteExisting && existingStampIds.has(id)) {
      skippedCount += 1;
      continue;
    }
    const dateStr = raw.date?.trim() || '';
    const isPlaceholderDate = hasTodoPlaceholderBlock && dateStr === '2026/05/25';
    const story = typeof raw.story === 'string' ? raw.story : '';

    // Pre-tag obvious personal roles for already-authored anchor stations if importing fresh
    const initialRoles: string[] = [];
    if (stationId === 'ibaraki' && story.includes('使用最频繁')) {
      initialRoles.push('生活主场', '通学必经');
    } else if (stationId === 'minami-kusatsu' && story.includes('第一次搭乘日本铁路')) {
      initialRoles.push('初抵纪念', '通学必经');
    }

    await store.upsertStamp({
      id,
      station_id: stationId,
      date: dateStr,
      date_placeholder: isPlaceholderDate,
      collected_at: raw.collectedAt?.trim() || undefined,
      images: {
        stamp: raw.images?.stamp?.trim() || '',
        ...(raw.images?.station ? { station: raw.images.station.trim() } : {}),
        ...(raw.images?.context ? { context: raw.images.context.trim() } : {}),
        ...(Array.isArray(raw.images?.album) ? { album: raw.images.album } : {}),
      },
      story,
      note: raw.note?.trim() || undefined,
      size: raw.size === 'wide' || raw.size === 'large' ? raw.size : 'square',
      relation_roles: initialRoles,
      publish_enabled: true,
    });
    importedStamps += 1;
  }

  for (const raw of rawRoutes) {
    const fromId = normalizeStationId(raw.fromStationId ?? '');
    const toId = normalizeStationId(raw.toStationId ?? '');
    if (!fromId || !toId || fromId === toId) continue;
    const routeId = makeRouteKey(fromId, toId, raw.line);
    if (!options.overwriteExisting && existingRouteIds.has(routeId)) {
      continue;
    }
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

  return {
    imported_stations: importedStations,
    imported_stamps: importedStamps,
    imported_routes: importedRoutes,
    skipped_count: skippedCount,
  };
}
