import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  ImagePlus,
  MapPin,
  Plus,
  Save,
  Search,
  Send,
  TrainFront,
  Trash2,
  X,
} from 'lucide-react';
import type { BlogArticleBundle } from '@umeda/maker-shared/blog-studio';
import {
  DEFAULT_STAMP_RELATION_ROLES,
  STAMP_REGIONS,
  STAMP_ROUTE_TYPES,
  isPlaceholderStampImage,
  nextStampCollectionId,
  normalizeStationId,
  type StampCardSize,
  type StampMemoryEntry,
  type StampRegion,
  type StampRouteType,
  type StampStation,
  type StampStudioState,
  type StampValidationIssue,
  type StationRoute,
  type StationStampStatus,
} from '@umeda/maker-shared/stamp-studio';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input, Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { requestCreation } from './client';
import { CreationSelect } from './CreationSelect';
import { CreationStampJourneysDialog } from './CreationStampJourneysDialog';
import { CreationStampSettingsDialog } from './CreationStampSettingsDialog';
import { useActionSignal } from './useActionSignal';

interface CreationStampsViewProps {
  createSignal: number;
  /** Header overflow → 旅程线. */
  journeysSignal?: number;
  /** Header overflow → 导入与版本. */
  settingsSignal?: number;
  version: number;
  onChanged: () => void;
}

type CompletionFilter = 'all' | 'with_story' | 'no_story' | 'placeholder_date' | 'local_image';

const ROUTE_TYPE_LABELS: Record<StampRouteType, string> = {
  shinkansen: '新幹線',
  railway: 'JR / 在来線',
  subway: '地下鉄',
  monorail: 'モノレール',
  air: '空路',
};

const STAMP_STATUS_LABELS: Record<StationStampStatus, string> = {
  active: '实体印章正常',
  removed: '实体印章已撤去',
  seasonal: '季节/活动限定',
  unknown: '状态未知',
};

function todaySlashDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function parseCsvList(raw: string): string[] {
  return [...new Set(raw.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean))];
}

function MiniStationGeoConstellation({
  station,
  stationsById,
  routes,
  onSelectStation,
}: {
  station: StampStation;
  stationsById: Map<string, StampStation>;
  routes: StationRoute[];
  onSelectStation: (stationId: string) => void;
}) {
  const connected = useMemo(() => {
    const out: Array<{ route: StationRoute; other: StampStation; direction: 'out' | 'in' }> = [];
    const seen = new Set<string>();
    for (const r of routes) {
      if (r.from_station_id === station.id) {
        const other = stationsById.get(r.to_station_id);
        if (other && !seen.has(other.id)) {
          seen.add(other.id);
          out.push({ route: r, other, direction: 'out' });
        }
      } else if (r.to_station_id === station.id) {
        const other = stationsById.get(r.from_station_id);
        if (other && !seen.has(other.id)) {
          seen.add(other.id);
          out.push({ route: r, other, direction: 'in' });
        }
      }
    }
    return out;
  }, [station.id, stationsById, routes]);

  const points = useMemo(() => {
    const list: Array<{ id: string; name: string; lat: number; lng: number; isCurrent: boolean }> = [];
    if (typeof station.lat === 'number' && typeof station.lng === 'number') {
      list.push({ id: station.id, name: station.name, lat: station.lat, lng: station.lng, isCurrent: true });
    }
    for (const item of connected) {
      if (typeof item.other.lat === 'number' && typeof item.other.lng === 'number') {
        list.push({
          id: item.other.id,
          name: item.other.name,
          lat: item.other.lat,
          lng: item.other.lng,
          isCurrent: false,
        });
      }
    }
    return list;
  }, [station, connected]);

  if (points.length === 0) return null;

  const width = 260;
  const height = 148;
  const pad = 22;
  const lngs = points.map((p) => p.lng);
  const lats = points.map((p) => p.lat);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const lngSpan = Math.max(maxLng - minLng, 0.12);
  const latSpan = Math.max(maxLat - minLat, 0.12);
  const project = (lng: number, lat: number) => ({
    x: points.length === 1 ? width / 2 : pad + ((lng - minLng) / lngSpan) * (width - pad * 2),
    y: points.length === 1 ? height / 2 : height - pad - ((lat - minLat) / latSpan) * (height - pad * 2),
  });

  const center = project(points[0].lng, points[0].lat);

  return (
    <div className="rounded-xl bg-[var(--surface-elevated)] p-3">
      <div className="mb-1 flex items-center justify-between text-11 text-[var(--text-tertiary)]">
        <span>地理连线</span>
        <span className="tabular-nums">{connected.length} 条</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full overflow-visible">
        {points.slice(1).map((pt) => {
          const p = project(pt.lng, pt.lat);
          return (
            <line
              key={`line-${pt.id}`}
              x1={center.x}
              y1={center.y}
              x2={p.x}
              y2={p.y}
              stroke="var(--text-tertiary)"
              strokeWidth="1.4"
              strokeDasharray="3 3"
              opacity="0.7"
            />
          );
        })}
        {points.slice(1).map((pt) => {
          const p = project(pt.lng, pt.lat);
          return (
            <g
              key={pt.id}
              onClick={() => onSelectStation(pt.id)}
              className="cursor-pointer"
            >
              <circle cx={p.x} cy={p.y} r="4.5" fill="var(--text-secondary)" />
              <text
                x={Math.min(width - 28, Math.max(24, p.x + 7))}
                y={Math.min(height - 6, Math.max(12, p.y + 3))}
                fill="var(--text-secondary)"
                fontSize="10"
              >
                {pt.name}
              </text>
            </g>
          );
        })}
        <circle cx={center.x} cy={center.y} r="6.5" fill="var(--text-primary)" />
        <text
          x={Math.min(width - 28, Math.max(24, center.x))}
          y={Math.min(height - 4, center.y + 16)}
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontWeight="600"
        >
          {points[0].name}
        </text>
      </svg>
    </div>
  );
}

export function CreationStampsView({
  createSignal,
  journeysSignal = 0,
  settingsSignal = 0,
  version,
  onChanged,
}: CreationStampsViewProps) {
  const [state, setState] = useState<StampStudioState>({
    stations: [],
    stamps: [],
    routes: [],
    journeys: [],
  });
  const [articles, setArticles] = useState<BlogArticleBundle[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedStampId, setSelectedStampId] = useState<string | null>(null);

  // Filters
  const [query, setQuery] = useState('');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [operatorFilter, setOperatorFilter] = useState<string>('all');
  const [completionFilter, setCompletionFilter] = useState<CompletionFilter>('all');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [journeyFilter, setJourneyFilter] = useState<string>('all');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);

  // Editor state
  const [metaOpen, setMetaOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const hydratedKeyRef = useRef<string | null>(null);
  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setDirty(true);
  }, []);

  // Station fields
  const [stName, setStName] = useState('');
  const [stLine, setStLine] = useState('');
  const [stCity, setStCity] = useState('');
  const [stPrefecture, setStPrefecture] = useState('');
  const [stRegion, setStRegion] = useState<StampRegion>('近畿');
  const [stOperator, setStOperator] = useState('');
  const [stAddress, setStAddress] = useState('');
  const [stLat, setStLat] = useState('');
  const [stLng, setStLng] = useState('');
  const [stStatus, setStStatus] = useState<StationStampStatus>('active');

  // Stamp & personal relation fields
  const [recDate, setRecDate] = useState('');
  const [recDatePlaceholder, setRecDatePlaceholder] = useState(false);
  const [recCollectedAt, setRecCollectedAt] = useState('');
  const [recSize, setRecSize] = useState<StampCardSize>('square');
  const [recPublishEnabled, setRecPublishEnabled] = useState(true);
  const [recImgStamp, setRecImgStamp] = useState('');
  const [recImgStation, setRecImgStation] = useState('');
  const [recImgContext, setRecImgContext] = useState('');
  const [recImgAlbum, setRecImgAlbum] = useState<string[]>([]);
  const [recStory, setRecStory] = useState('');
  const [recNote, setRecNote] = useState('');
  const [recRoles, setRecRoles] = useState<string[]>([]);
  const [customRoleInput, setCustomRoleInput] = useState('');
  const [recVisitCount, setRecVisitCount] = useState('');
  const [recCompanions, setRecCompanions] = useState('');
  const [recHighlights, setRecHighlights] = useState('');
  const [recLinkedPosts, setRecLinkedPosts] = useState<string[]>([]);
  const [recMemories, setRecMemories] = useState<StampMemoryEntry[]>([]);

  // Inline new memory draft
  const [memAdding, setMemAdding] = useState(false);
  const [memDate, setMemDate] = useState(todaySlashDate());
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memCompanions, setMemCompanions] = useState('');

  // Inline new route draft
  const [routeTargetId, setRouteTargetId] = useState('');
  const [routeType, setRouteType] = useState<StampRouteType>('railway');
  const [routeLine, setRouteLine] = useState('');
  const [routeDuration, setRouteDuration] = useState('');
  const [routeBidirectional, setRouteBidirectional] = useState(true);

  // Action busy states & modals
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [restoringCloud, setRestoringCloud] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<StampValidationIssue[]>([]);
  const [journeysOpen, setJourneysOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Create new station + stamp modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newStId, setNewStId] = useState('');
  const [newStName, setNewStName] = useState('');
  const [newStLine, setNewStLine] = useState('');
  const [newStCity, setNewStCity] = useState('');
  const [newStPref, setNewStPref] = useState('');
  const [newStRegion, setNewStRegion] = useState<StampRegion>('近畿');
  const [newStOperator, setNewStOperator] = useState('JR西日本');
  const [newRecDate, setNewRecDate] = useState(todaySlashDate());
  const [newRecCollectedAt, setNewRecCollectedAt] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [stampsRes, articlesRes] = await Promise.all([
        requestCreation({ operation: 'list_stamps_state' }),
        requestCreation({ operation: 'list_article_bundles', include_content: false }),
      ]);
      if (stampsRes.stamps_state) setState(stampsRes.stamps_state);
      setArticles(articlesRes.article_bundles ?? []);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '加载车站印章数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, version]);

  const openCreateDialog = () => {
    setNewStId('');
    setNewStName('');
    setNewStLine('');
    setNewStCity('');
    setNewStPref('');
    setNewStRegion('近畿');
    setNewStOperator('JR西日本');
    setNewRecDate(todaySlashDate());
    setNewRecCollectedAt('');
    setCreateOpen(true);
  };

  useActionSignal(createSignal, openCreateDialog);
  useActionSignal(journeysSignal, () => setJourneysOpen(true));
  useActionSignal(settingsSignal, () => setSettingsOpen(true));

  const stationsById = useMemo(
    () => new Map(state.stations.map((s) => [s.id, s])),
    [state.stations],
  );

  // Default select first stamp
  useEffect(() => {
    if (!selectedStampId && state.stamps.length > 0) {
      setSelectedStampId(state.stamps[0].id);
    } else if (selectedStampId && !state.stamps.some((s) => s.id === selectedStampId)) {
      setSelectedStampId(state.stamps[0]?.id ?? null);
    }
  }, [selectedStampId, state.stamps]);

  const activeStamp = useMemo(
    () => (selectedStampId ? state.stamps.find((s) => s.id === selectedStampId) ?? null : null),
    [state.stamps, selectedStampId],
  );
  const activeStation = useMemo(
    () => (activeStamp ? stationsById.get(activeStamp.station_id) ?? null : null),
    [activeStamp, stationsById],
  );

  // Hydrate form cleanly without overwriting unsaved edits on background sync
  useEffect(() => {
    if (!activeStamp || !activeStation) {
      hydratedKeyRef.current = null;
      dirtyRef.current = false;
      setDirty(false);
      return;
    }
    const key = `${activeStamp.id}:${activeStamp.updated_at}:${activeStation.updated_at}`;
    if (hydratedKeyRef.current && hydratedKeyRef.current.startsWith(`${activeStamp.id}:`)) {
      if (dirtyRef.current || hydratedKeyRef.current === key) return;
    }
    hydratedKeyRef.current = key;
    dirtyRef.current = false;
    setDirty(false);

    setStName(activeStation.name);
    setStLine(activeStation.line);
    setStCity(activeStation.city);
    setStPrefecture(activeStation.prefecture);
    setStRegion(activeStation.region);
    setStOperator(activeStation.operator ?? '');
    setStAddress(activeStation.address ?? '');
    setStLat(activeStation.lat !== undefined ? String(activeStation.lat) : '');
    setStLng(activeStation.lng !== undefined ? String(activeStation.lng) : '');
    setStStatus(activeStation.stamp_status ?? 'unknown');

    setRecDate(activeStamp.date);
    setRecDatePlaceholder(Boolean(activeStamp.date_placeholder));
    setRecCollectedAt(activeStamp.collected_at ?? '');
    setRecSize(activeStamp.size);
    setRecPublishEnabled(activeStamp.publish_enabled);
    setRecImgStamp(activeStamp.images.stamp);
    setRecImgStation(activeStamp.images.station ?? '');
    setRecImgContext(activeStamp.images.context ?? '');
    setRecImgAlbum(activeStamp.images.album ?? []);
    setRecStory(activeStamp.story);
    setRecNote(activeStamp.note ?? '');
    setRecRoles(activeStamp.relation_roles);
    setRecVisitCount(activeStamp.visit_count !== undefined ? String(activeStamp.visit_count) : '');
    setRecCompanions((activeStamp.companions ?? []).join(', '));
    setRecHighlights((activeStamp.highlights ?? []).join(', '));
    setRecLinkedPosts(activeStamp.linked_post_slugs);
    setRecMemories(activeStamp.memories);
    setValidationErrors([]);
  }, [activeStamp, activeStation]);

  // Metrics & filter facets
  const stats = useMemo(() => {
    let withStory = 0;
    let placeholderDates = 0;
    let localImages = 0;
    for (const s of state.stamps) {
      if (s.story.trim().length > 0) withStory += 1;
      if (s.date_placeholder) placeholderDates += 1;
      if (isPlaceholderStampImage(s.images.stamp)) localImages += 1;
    }
    return {
      total: state.stamps.length,
      withStory,
      withoutStory: state.stamps.length - withStory,
      placeholderDates,
      localImages,
    };
  }, [state.stamps]);

  const allOperators = useMemo(() => {
    const set = new Set<string>();
    for (const s of state.stations) {
      if (s.operator) set.add(s.operator);
    }
    return [...set].sort();
  }, [state.stations]);

  const allRoles = useMemo(() => {
    const set = new Set<string>(DEFAULT_STAMP_RELATION_ROLES);
    for (const s of state.stamps) {
      for (const r of s.relation_roles) set.add(r);
    }
    return [...set];
  }, [state.stamps]);

  const filteredStamps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const activeJourney = journeyFilter !== 'all'
      ? state.journeys.find((j) => j.id === journeyFilter) ?? null
      : null;
    const journeyStationSet = activeJourney ? new Set(activeJourney.station_ids) : null;

    return state.stamps.filter((rec) => {
      const st = stationsById.get(rec.station_id);
      if (regionFilter !== 'all' && st?.region !== regionFilter) return false;
      if (operatorFilter !== 'all' && st?.operator !== operatorFilter) return false;
      if (roleFilter !== 'all' && !rec.relation_roles.includes(roleFilter)) return false;
      if (journeyStationSet && !journeyStationSet.has(rec.station_id)) return false;
      if (completionFilter === 'with_story' && !rec.story.trim()) return false;
      if (completionFilter === 'no_story' && rec.story.trim().length > 0) return false;
      if (completionFilter === 'placeholder_date' && !rec.date_placeholder) return false;
      if (completionFilter === 'local_image' && !isPlaceholderStampImage(rec.images.stamp)) return false;
      if (!q) return true;
      return (
        rec.id.toLowerCase().includes(q)
        || rec.station_id.toLowerCase().includes(q)
        || (st?.name.toLowerCase().includes(q) ?? false)
        || (st?.line.toLowerCase().includes(q) ?? false)
        || (st?.prefecture.toLowerCase().includes(q) ?? false)
        || (st?.city.toLowerCase().includes(q) ?? false)
        || rec.story.toLowerCase().includes(q)
        || rec.relation_roles.some((r) => r.toLowerCase().includes(q))
      );
    });
  }, [
    state.stamps,
    state.journeys,
    stationsById,
    query,
    regionFilter,
    operatorFilter,
    roleFilter,
    journeyFilter,
    completionFilter,
  ]);

  // ② 查找: 搜索 + 完善进度 stay visible; region / operator / relation are progressive.
  const advancedFilterCount =
    (regionFilter !== 'all' ? 1 : 0)
    + (operatorFilter !== 'all' ? 1 : 0)
    + (roleFilter !== 'all' || journeyFilter !== 'all' ? 1 : 0);
  const hasStampFilter = query.trim().length > 0 || completionFilter !== 'all' || advancedFilterCount > 0;
  const resetStampFilters = () => {
    setQuery('');
    setRegionFilter('all');
    setOperatorFilter('all');
    setCompletionFilter('all');
    setRoleFilter('all');
    setJourneyFilter('all');
  };

  // Station names repeat across lines/prefectures; only then does the row need a disambiguator.
  const duplicatedStationNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rec of state.stamps) {
      const name = stationsById.get(rec.station_id)?.name ?? rec.station_id;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([name]) => name));
  }, [state.stamps, stationsById]);

  const activeRoutes = useMemo(() => {
    if (!activeStation) return [];
    return state.routes.filter(
      (r) => r.from_station_id === activeStation.id || r.to_station_id === activeStation.id,
    );
  }, [state.routes, activeStation]);

  const saveCurrent = useCallback(async (silent = false): Promise<boolean> => {
    if (!activeStamp || !activeStation) return false;
    setSaving(true);
    try {
      const parsedLat = stLat.trim() ? Number(stLat.trim()) : null;
      const parsedLng = stLng.trim() ? Number(stLng.trim()) : null;
      const parsedVisits = recVisitCount.trim() ? Number(recVisitCount.trim()) : null;

      await requestCreation({
        operation: 'upsert_station',
        station: {
          id: activeStation.id,
          name: stName.trim() || activeStation.name,
          line: stLine.trim(),
          city: stCity.trim(),
          prefecture: stPrefecture.trim(),
          region: stRegion,
          operator: stOperator.trim(),
          address: stAddress.trim(),
          lat: parsedLat !== null && Number.isFinite(parsedLat) ? parsedLat : null,
          lng: parsedLng !== null && Number.isFinite(parsedLng) ? parsedLng : null,
          stamp_status: stStatus,
          rail_diagram: activeStation.rail_diagram ?? null,
        },
      });

      await requestCreation({
        operation: 'upsert_stamp',
        stamp: {
          id: activeStamp.id,
          station_id: activeStation.id,
          date: recDate.trim(),
          date_placeholder: recDatePlaceholder,
          collected_at: recCollectedAt.trim(),
          images: {
            stamp: recImgStamp.trim(),
            station: recImgStation.trim(),
            context: recImgContext.trim(),
            album: recImgAlbum,
          },
          story: recStory,
          note: recNote.trim(),
          size: recSize,
          relation_roles: recRoles,
          visit_count: parsedVisits !== null && Number.isFinite(parsedVisits) ? parsedVisits : null,
          companions: parseCsvList(recCompanions),
          highlights: parseCsvList(recHighlights),
          linked_post_slugs: recLinkedPosts,
          memories: recMemories,
          publish_enabled: recPublishEnabled,
        },
      });

      dirtyRef.current = false;
      hydratedKeyRef.current = null;
      setDirty(false);
      onChanged();
      await loadData();
      if (!silent) toast.success(`已保存 ${stName || activeStation.name}（#${activeStamp.id}）`);
      return true;
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '保存车站印章失败');
      return false;
    } finally {
      setSaving(false);
    }
  }, [
    activeStamp,
    activeStation,
    stName,
    stLine,
    stCity,
    stPrefecture,
    stRegion,
    stOperator,
    stAddress,
    stLat,
    stLng,
    stStatus,
    recDate,
    recDatePlaceholder,
    recCollectedAt,
    recImgStamp,
    recImgStation,
    recImgContext,
    recImgAlbum,
    recStory,
    recNote,
    recSize,
    recRoles,
    recVisitCount,
    recCompanions,
    recHighlights,
    recLinkedPosts,
    recMemories,
    recPublishEnabled,
    onChanged,
    loadData,
  ]);

  // Cmd/Ctrl+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirtyRef.current) void saveCurrent();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveCurrent]);

  const handleUploadImage = async (slot: 'stamp' | 'station' | 'context' | 'album') => {
    if (!activeStation) return;
    setUploadingSlot(slot);
    try {
      const picked = await requestCreation({ operation: 'pick_local_file', mode: 'file' });
      const filePath = picked.picked?.path;
      if (!filePath) return;
      const res = await requestCreation({
        operation: 'upload_stamp_image',
        station_id: activeStation.id,
        slot,
        file_path: filePath,
      });
      if (!res.uploaded_media?.url) {
        toast.error('图片上传未返回 URL');
        return;
      }
      const url = res.uploaded_media.url;
      markDirty();
      if (slot === 'stamp') setRecImgStamp(url);
      else if (slot === 'station') setRecImgStation(url);
      else if (slot === 'context') setRecImgContext(url);
      else setRecImgAlbum((prev) => [...prev, url]);
      toast.success('已上传至火山引擎 TOS');
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '上传照片失败');
    } finally {
      setUploadingSlot(null);
    }
  };

  const handlePublishStamps = async () => {
    if (dirtyRef.current) {
      const ok = await saveCurrent(true);
      if (!ok) return;
    }
    setPublishing(true);
    setValidationErrors([]);
    try {
      const res = await requestCreation({ operation: 'publish_stamps' });
      if (res.ok === false) {
        setValidationErrors(res.stamps_validation?.errors ?? []);
        toast.error(res.hint || '印章发布校验未通过');
        return;
      }
      toast.success(`已发布云端印章快照（${res.published_count ?? 0} 枚印章 · ${res.published_rev ?? ''}）`);
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '发布云端印章快照失败');
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleJourneyMembership = async (journeyId: string) => {
    if (!activeStation) return;
    const journey = state.journeys.find((j) => j.id === journeyId);
    if (!journey) return;
    const exists = journey.station_ids.includes(activeStation.id);
    const nextIds = exists
      ? journey.station_ids.filter((id) => id !== activeStation.id)
      : [...journey.station_ids, activeStation.id];
    try {
      await requestCreation({
        operation: 'upsert_stamp_journey',
        journey: {
          id: journey.id,
          title: journey.title,
          date_range: journey.date_range,
          description: journey.description,
          station_ids: nextIds,
          linked_post_slugs: journey.linked_post_slugs,
        },
      });
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '更新旅程失败');
    }
  };

  const handleAddRoute = async () => {
    if (!activeStation || !routeTargetId) {
      toast.error('请先选择目标车站');
      return;
    }
    try {
      await requestCreation({
        operation: 'upsert_station_route',
        route: {
          from_station_id: activeStation.id,
          to_station_id: routeTargetId,
          route_type: routeType,
          line: routeLine.trim() || activeStation.line,
          duration: routeDuration.trim() || undefined,
        },
        bidirectional: routeBidirectional,
      });
      setRouteTargetId('');
      setRouteLine('');
      setRouteDuration('');
      toast.success(routeBidirectional ? '已添加双向车站路线' : '已添加单向车站路线');
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '添加路线失败');
    }
  };

  const handleDeleteRoute = async (routeId: string) => {
    try {
      await requestCreation({ operation: 'delete_station_route', id: routeId });
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '删除路线失败');
    }
  };

  const handleAddMemory = () => {
    if (!memContent.trim()) {
      toast.error('请填写这次造访的记忆内容');
      return;
    }
    const next: StampMemoryEntry = {
      id: `mem-${Date.now().toString(36)}`,
      date: memDate.trim() || todaySlashDate(),
      ...(memTitle.trim() ? { title: memTitle.trim() } : {}),
      content: memContent.trim(),
      ...(parseCsvList(memCompanions).length > 0 ? { companions: parseCsvList(memCompanions) } : {}),
    };
    markDirty();
    setRecMemories((prev) => [next, ...prev]);
    setMemTitle('');
    setMemContent('');
    setMemCompanions('');
    setMemAdding(false);
  };

  const handleCreateNew = async () => {
    const id = normalizeStationId(newStId || newStName);
    if (!id || !newStName.trim()) {
      toast.error('请填写英文车站 ID（如 nara）和日文站名（如 奈良駅）');
      return;
    }
    setSaving(true);
    try {
      await requestCreation({
        operation: 'upsert_station',
        station: {
          id,
          name: newStName.trim(),
          line: newStLine.trim(),
          city: newStCity.trim(),
          prefecture: newStPref.trim(),
          region: newStRegion,
          operator: newStOperator.trim(),
          stamp_status: 'active',
        },
      });
      const stampRes = await requestCreation({
        operation: 'upsert_stamp',
        stamp: {
          id: nextStampCollectionId(state.stamps),
          station_id: id,
          date: newRecDate.trim() || todaySlashDate(),
          date_placeholder: false,
          collected_at: newRecCollectedAt.trim(),
          images: { stamp: '' },
          story: '',
          size: 'square',
          publish_enabled: true,
        },
      });
      setCreateOpen(false);
      onChanged();
      await loadData();
      if (stampRes.stamp?.id) setSelectedStampId(stampRes.stamp.id);
      toast.success(`已新建车站印章：${newStName.trim()}`);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '新建车站印章失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!activeStamp || !activeStation) return;
    setSaving(true);
    try {
      await requestCreation({ operation: 'delete_station', id: activeStation.id });
      setDeleteOpen(false);
      setSelectedStampId(null);
      dirtyRef.current = false;
      hydratedKeyRef.current = null;
      toast.success(`已删除车站 ${activeStation.name} 及其印章与路线`);
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '删除失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreCloudStamps = async () => {
    setRestoringCloud(true);
    try {
      const res = await requestCreation({
        operation: 'import_cloud_stamps_release',
        overwrite_existing: false,
      });
      toast.success(
        `已从云端快照恢复：车站 ${res.imported_stations ?? 0} 座，印章 ${res.imported_stamps ?? 0} 枚，路线 ${res.imported_routes ?? 0} 条`,
      );
      onChanged();
      await loadData();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '从云端快照恢复印章失败');
    } finally {
      setRestoringCloud(false);
    }
  };

  const selectStampByStationId = (stationId: string) => {
    const found = state.stamps.find((s) => s.station_id === stationId);
    if (found) setSelectedStampId(found.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--surface)]">
      {!loading && state.stamps.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">还没有车站印章</p>
          <p className="mx-auto mt-1.5 max-w-[46ch] text-balance text-13 text-[var(--text-secondary)]">
            可直接从云端已发布快照恢复，或从本地仓库导入 / 手动新增车站。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" compact disabled={restoringCloud} onClick={() => { void handleRestoreCloudStamps(); }}>
              <CloudDownload size={14} aria-hidden="true" />
              {restoringCloud ? '恢复中…' : '从云端快照恢复'}
            </Button>
            <Button size="sm" variant="secondary" compact onClick={() => setSettingsOpen(true)}>
              导入本地仓库
            </Button>
            <Button size="sm" variant="secondary" compact onClick={openCreateDialog}>
              <Plus size={14} aria-hidden="true" />
              新增车站印章
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Left Sidebar: stamp list. Row P0 = stamp image + station name; P1 = one data-quality flag. */}
          <aside className="flex w-[300px] shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--surface)]">
        <div className="flex flex-col gap-2 border-b border-[var(--border-default)] p-3">
          <div className="flex items-baseline justify-between gap-2 text-12">
            <span className="text-[var(--text-secondary)]">已写故事</span>
            <span className="font-medium text-[var(--text-primary)] tabular-nums">
              {stats.withStory}
              <span className="font-normal text-[var(--text-tertiary)]"> / {stats.total}</span>
            </span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-chip)]" aria-hidden="true">
            <div
              className="h-full rounded-full bg-[var(--text-primary)] transition-all"
              style={{ width: `${stats.total > 0 ? Math.round((stats.withStory / stats.total) * 100) : 0}%` }}
            />
          </div>

          <div className="relative mt-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden="true" />
            <Input
              size="sm"
              inputClassName="pl-7"
              value={query}
              onChange={setQuery}
              placeholder="搜站名、线路、故事、关系标签…"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <CreationSelect
              size="sm"
              className="min-w-0 flex-1"
              label="完善进度"
              value={completionFilter}
              onValueChange={(v) => setCompletionFilter(v as CompletionFilter)}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'with_story', label: `已写故事 (${stats.withStory})` },
                { value: 'no_story', label: `待补故事 (${stats.withoutStory})` },
                { value: 'placeholder_date', label: `待核对日期 (${stats.placeholderDates})` },
                { value: 'local_image', label: `待传印章图 (${stats.localImages})` },
              ]}
            />
            <Button
              size="sm"
              variant="secondary"
              tone="quiet"
              compact
              aria-expanded={moreFiltersOpen}
              onClick={() => setMoreFiltersOpen((v) => !v)}
              className="shrink-0"
            >
              更多筛选
              {advancedFilterCount > 0 && <span className="tabular-nums">· {advancedFilterCount}</span>}
              {moreFiltersOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            </Button>
          </div>

          {moreFiltersOpen && (
            <div className="flex flex-col gap-1.5">
              <CreationSelect
                size="sm"
                className="w-full"
                label="地域"
                value={regionFilter}
                onValueChange={setRegionFilter}
                options={[
                  { value: 'all', label: '全部地域' },
                  ...STAMP_REGIONS.map((r) => ({ value: r, label: r })),
                ]}
              />
              <CreationSelect
                size="sm"
                className="w-full"
                label="铁路公司"
                value={operatorFilter}
                onValueChange={setOperatorFilter}
                options={[
                  { value: 'all', label: '全部公司' },
                  ...allOperators.map((op) => ({ value: op, label: op })),
                ]}
              />
              <CreationSelect
                size="sm"
                className="w-full"
                label="关系 / 旅程"
                value={roleFilter !== 'all' ? `role:${roleFilter}` : journeyFilter !== 'all' ? `journey:${journeyFilter}` : 'all'}
                onValueChange={(v) => {
                  if (v === 'all') {
                    setRoleFilter('all');
                    setJourneyFilter('all');
                  } else if (v.startsWith('role:')) {
                    setRoleFilter(v.slice(5));
                    setJourneyFilter('all');
                  } else if (v.startsWith('journey:')) {
                    setJourneyFilter(v.slice(8));
                    setRoleFilter('all');
                  }
                }}
                options={[
                  { value: 'all', label: '全部关系与旅程' },
                  ...allRoles.map((r) => ({ value: `role:${r}`, label: `关系 · ${r}` })),
                  ...state.journeys.map((j) => ({ value: `journey:${j.id}`, label: `旅程 · ${j.title}` })),
                ]}
              />
            </div>
          )}
        </div>

        {/* Scrollable Station List */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {loading && state.stamps.length === 0 ? (
            <div className="flex justify-center py-12"><Spinner /></div>
          ) : filteredStamps.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center text-12 text-[var(--text-secondary)]">
              <span>{state.stamps.length === 0 ? '还没有车站印章' : '没有符合筛选的车站'}</span>
              {state.stamps.length === 0 ? (
                <Button size="xs" variant="secondary" compact onClick={() => setSettingsOpen(true)}>
                  导入本地 stamps.ts
                </Button>
              ) : hasStampFilter && (
                <Button size="xs" variant="secondary" compact onClick={resetStampFilters}>
                  重置筛选
                </Button>
              )}
            </div>
          ) : (
            <ul className="flex flex-col">
              {filteredStamps.map((rec) => {
                const st = stationsById.get(rec.station_id);
                const stationName = st?.name ?? rec.station_id;
                const selected = rec.id === selectedStampId;
                const localImg = isPlaceholderStampImage(rec.images.stamp);
                const showImage = !localImg && Boolean(rec.images.stamp);
                const disambiguator = duplicatedStationNames.has(stationName)
                  ? [st?.prefecture, st?.line].filter(Boolean).join(' · ')
                  : '';
                // P1: at most one data-quality flag, most actionable first.
                const flag = localImg ? '待传印章图' : rec.date_placeholder ? '日期待核对' : null;
                return (
                  <li key={rec.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedStampId(rec.id)}
                      aria-current={selected ? 'true' : undefined}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
                        selected ? 'bg-[var(--surface-chip)]' : 'hover:bg-[var(--surface-hover-soft)]',
                      )}
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[var(--surface-chip)]">
                        {showImage ? (
                          <img
                            src={rec.images.stamp}
                            alt=""
                            className="h-full w-full object-contain"
                            loading="lazy"
                          />
                        ) : (
                          <TrainFront size={15} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-13 font-medium text-[var(--text-primary)]" title={stationName}>
                          {stationName}
                        </span>
                        {disambiguator && (
                          <span className="block truncate text-11 text-[var(--text-tertiary)]" title={disambiguator}>
                            {disambiguator}
                          </span>
                        )}
                      </span>
                      {flag && (
                        <span className="shrink-0 text-11 text-[var(--text-tertiary)]">{flag}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* Main Editor Pane */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Action Bar: left flex-1 truncates ultra-long station names so actions stay on one line */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] px-5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {activeStation && activeStamp ? (
              <>
                <h2 className="min-w-0 truncate text-15 font-semibold text-[var(--text-primary)]" title={activeStation.name}>
                  {activeStation.name}
                </h2>
                <span className="shrink-0 font-mono text-11 text-[var(--text-tertiary)]">
                  #{activeStamp.id}
                </span>
                <span className="hidden shrink-0 text-11 text-[var(--text-tertiary)] md:inline">
                  {activeStation.region} · {activeStation.prefecture}
                  {activeStation.operator ? ` · ${activeStation.operator}` : ''}
                </span>
                {dirty && (
                  <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 font-medium text-[var(--text-secondary)]">
                    未保存
                  </span>
                )}
              </>
            ) : (
              <span className="text-13 text-[var(--text-secondary)]">日本车站印章与记忆管理</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {activeStamp && (
              <Button size="xs" variant="secondary" tone="quiet" compact disabled={saving} onClick={() => { void saveCurrent(); }}>
                <Save size={12} aria-hidden="true" />
                {saving ? '保存中…' : '保存'}
              </Button>
            )}
            <Button size="xs" compact disabled={publishing || state.stamps.length === 0} onClick={() => { void handlePublishStamps(); }}>
              <Send size={12} aria-hidden="true" />
              {publishing ? '发布中…' : '发布快照'}
            </Button>
            {activeStamp && (
              <Button
                size="xs"
                variant="secondary"
                tone="quiet"
                compact
                aria-label="删除车站印章"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 size={12} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>

        {/* Validation Banner */}
        {validationErrors.length > 0 && (
          <div className="shrink-0 border-b border-[var(--border-default)] bg-[var(--surface-elevated)] px-5 py-2 text-12 text-[var(--error-fg)]">
            {validationErrors.slice(0, 4).map((err, i) => (
              <div key={`${err.code}-${i}`} className="flex items-center gap-1.5">
                <AlertTriangle size={12} aria-hidden="true" />
                <span>{err.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Editor Body: flat editorial sections separated by whitespace and hairlines (no nested cards) */}
        {!activeStamp || !activeStation ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-13 text-[var(--text-secondary)]">
            <p>选择左侧一座车站，记录你与它的故事和关系。</p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">
            <div className="mx-auto flex max-w-[920px] flex-col gap-7">
              {/* Section 1: Photos + Collection Info */}
              <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="flex flex-col gap-3 lg:col-span-8">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-13 font-semibold text-[var(--text-primary)]">
                      印章与现场照片
                    </h3>
                    <span className="text-11 text-[var(--text-tertiary)]">
                      直传火山引擎 TOS
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {([
                      { slot: 'stamp', label: '印章本体（必选）', value: recImgStamp, clear: () => { markDirty(); setRecImgStamp(''); } },
                      { slot: 'station', label: '车站外观', value: recImgStation, clear: () => { markDirty(); setRecImgStation(''); } },
                      { slot: 'context', label: '盖章现场 / 周边', value: recImgContext, clear: () => { markDirty(); setRecImgContext(''); } },
                    ] as const).map((item) => (
                      <div key={item.slot} className="flex flex-col gap-1.5">
                        <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-[var(--surface-elevated)]">
                          {item.value && /^https?:\/\//i.test(item.value) ? (
                            <img src={item.value} alt={item.label} className="h-full w-full object-contain p-1.5" />
                          ) : (
                            <span className="px-3 text-center text-11 text-[var(--text-tertiary)]">
                              {item.value ? '本地占位图，待重传' : '未上传'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <span className="truncate text-11 text-[var(--text-secondary)]" title={item.label}>{item.label}</span>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              size="xs"
                              variant="secondary"
                              tone="quiet"
                              compact
                              disabled={uploadingSlot !== null}
                              onClick={() => { void handleUploadImage(item.slot); }}
                            >
                              <ImagePlus size={11} aria-hidden="true" />
                              {uploadingSlot === item.slot ? '…' : '上传'}
                            </Button>
                            {item.value && item.slot !== 'stamp' && (
                              <Button size="xs" variant="secondary" tone="quiet" compact onClick={item.clear}>
                                <X size={11} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Album strip */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-11 text-[var(--text-tertiary)]">更多现场相册 ({recImgAlbum.length})</span>
                    {recImgAlbum.map((url, idx) => (
                      <div key={`${url}-${idx}`} className="group relative h-11 w-11 overflow-hidden rounded-lg bg-[var(--surface-elevated)]">
                        <img src={url} alt={`相册 ${idx + 1}`} className="h-full w-full object-cover" />
                        <button
                          type="button"
                          aria-label="移除相册照片"
                          onClick={() => { markDirty(); setRecImgAlbum((prev) => prev.filter((_, i) => i !== idx)); }}
                          className="absolute right-0.5 top-0.5 hidden rounded-full bg-[var(--surface)] p-0.5 text-[var(--text-primary)] group-hover:block"
                        >
                          <X size={10} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                    <Button
                      size="xs"
                      variant="secondary"
                      tone="quiet"
                      compact
                      disabled={uploadingSlot !== null}
                      onClick={() => { void handleUploadImage('album'); }}
                    >
                      <Plus size={11} aria-hidden="true" />
                      {uploadingSlot === 'album' ? '上传中…' : '添加相册图'}
                    </Button>
                  </div>
                </div>

                {/* Right: Collection Info + Optional Geo Constellation */}
                <div className="flex flex-col gap-3 lg:col-span-4">
                  <MiniStationGeoConstellation
                    station={activeStation}
                    stationsById={stationsById}
                    routes={state.routes}
                    onSelectStation={selectStampByStationId}
                  />
                  <div className="flex flex-col gap-2.5 text-12">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-11 text-[var(--text-tertiary)]">收集日期</label>
                      <label className="inline-flex cursor-pointer items-center gap-1 text-11 text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          checked={recDatePlaceholder}
                          onChange={(e) => { markDirty(); setRecDatePlaceholder(e.target.checked); }}
                        />
                        <span>占位待核对</span>
                      </label>
                    </div>
                    <Input
                      size="sm"
                      value={recDate}
                      onChange={(v) => { markDirty(); setRecDate(v); if (v && v !== '2026/05/25') setRecDatePlaceholder(false); }}
                      placeholder="YYYY/MM/DD"
                    />
                    <label className="mt-1 text-11 text-[var(--text-tertiary)]">盖章位置（改札内外/案内所）</label>
                    <Input
                      size="sm"
                      value={recCollectedAt}
                      onChange={(v) => { markDirty(); setRecCollectedAt(v); }}
                      placeholder="例：改札外 中央口案内所"
                    />
                    <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-11 text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={recPublishEnabled}
                        onChange={(e) => { markDirty(); setRecPublishEnabled(e.target.checked); }}
                      />
                      <span>纳入线上公开快照</span>
                    </label>
                  </div>
                </div>
              </section>

              {/* Section 2: "我与这座车站的关系" */}
              <section className="flex flex-col gap-4 border-t border-[var(--border-default)] pt-6">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-13 font-semibold text-[var(--text-primary)]">我与这座车站的关系</h3>
                  <span className="text-11 text-[var(--text-tertiary)]">
                    角色定位、同行回忆、所属旅程与关联游记
                  </span>
                </div>

                {/* Relation Roles Chips */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-11 text-[var(--text-tertiary)]">关系角色标签</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {allRoles.map((role) => {
                      const active = recRoles.includes(role);
                      return (
                        <button
                          key={role}
                          type="button"
                          onClick={() => {
                            markDirty();
                            setRecRoles((prev) =>
                              active ? prev.filter((r) => r !== role) : [...prev, role],
                            );
                          }}
                          className={cn(
                            'rounded-full border px-2.5 py-1 text-11 transition-colors',
                            active
                              ? 'border-transparent bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-default)] bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {active && <Check size={10} className="mr-1 inline" aria-hidden="true" />}
                          {role}
                        </button>
                      );
                    })}
                    <div className="flex items-center gap-1">
                      <Input
                        size="sm"
                        className="h-7 w-28 text-11"
                        value={customRoleInput}
                        onChange={setCustomRoleInput}
                        placeholder="+ 自定义角色"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customRoleInput.trim()) {
                            e.preventDefault();
                            const val = customRoleInput.trim();
                            markDirty();
                            setRecRoles((prev) => (prev.includes(val) ? prev : [...prev, val]));
                            setCustomRoleInput('');
                          }
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">大致造访次数</label>
                    <Input
                      size="sm"
                      value={recVisitCount}
                      onChange={(v) => { markDirty(); setRecVisitCount(v.replace(/[^0-9]/g, '')); }}
                      placeholder="例：100"
                    />
                  </div>
                  <div className="md:col-span-5">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">同行的人（逗号分隔）</label>
                    <Input
                      size="sm"
                      value={recCompanions}
                      onChange={(v) => { markDirty(); setRecCompanions(v); }}
                      placeholder="例：老学长, 研究室同学, 独自"
                    />
                  </div>
                  <div className="md:col-span-5">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">周边印象 / 美食 / 地标（逗号分隔）</label>
                    <Input
                      size="sm"
                      value={recHighlights}
                      onChange={(v) => { markDirty(); setRecHighlights(v); }}
                      placeholder="例：立命馆 OIC, 茨木永旺, 东侧拓展平台"
                    />
                  </div>
                </div>

                {/* Belonging Journeys */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="mr-1 text-11 text-[var(--text-tertiary)]">所属旅程线：</span>
                  {state.journeys.map((j) => {
                    const member = j.station_ids.includes(activeStation.id);
                    return (
                      <button
                        key={j.id}
                        type="button"
                        onClick={() => { void handleToggleJourneyMembership(j.id); }}
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-11 transition-colors',
                          member
                            ? 'border-transparent bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                            : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {j.title}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setJourneysOpen(true)}
                    className="rounded-full px-2 py-0.5 text-11 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]"
                  >
                    + 新建或管理旅程
                  </button>
                </div>

                {/* Linked Blog Articles */}
                {articles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="mr-1 inline-flex items-center gap-1 text-11 text-[var(--text-tertiary)]">
                      <BookOpen size={11} aria-hidden="true" /> 关联博客文章：
                    </span>
                    {articles.map((art) => {
                      const active = recLinkedPosts.includes(art.blog_slug);
                      return (
                        <button
                          key={art.work_id}
                          type="button"
                          onClick={() => {
                            markDirty();
                            setRecLinkedPosts((prev) =>
                              active
                                ? prev.filter((s) => s !== art.blog_slug)
                                : [...prev, art.blog_slug],
                            );
                          }}
                          className={cn(
                            'rounded-full border px-2.5 py-0.5 text-11 transition-colors',
                            active
                              ? 'border-transparent bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {art.frontmatter.title}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Section 3: Story + Multi-Visit Memories */}
              <section className="flex flex-col gap-3.5 border-t border-[var(--border-default)] pt-6">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-13 font-semibold text-[var(--text-primary)]">
                    车站故事（主叙述）
                  </h3>
                  <span className="text-11 text-[var(--text-tertiary)] tabular-nums">
                    {recStory.trim().length} 字
                  </span>
                </div>
                <Textarea
                  rows={7}
                  value={recStory}
                  onChange={(v) => { markDirty(); setRecStory(v); }}
                  placeholder="写下你与这座车站的故事：当时为什么来这里、站前街景、通学或旅途中的细节、难忘的瞬间（支持空行分段）…"
                />
                <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                  <div className="md:col-span-9">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">简短备注（可选）</label>
                    <Input
                      size="sm"
                      value={recNote}
                      onChange={(v) => { markDirty(); setRecNote(v); }}
                      placeholder="例如：印章在东口改札外，油墨很淡需要多按一会儿"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">印章卡片尺寸</label>
                    <CreationSelect
                      size="sm"
                      className="w-full"
                      label="卡片尺寸"
                      value={recSize}
                      onValueChange={(v) => { markDirty(); setRecSize(v as StampCardSize); }}
                      options={[
                        { value: 'square', label: '标准方格 (1×1)' },
                        { value: 'wide', label: '宽幅卡片 (2×1)' },
                        { value: 'large', label: '重点大卡 (2×2)' },
                      ]}
                    />
                  </div>
                </div>

                {/* Multi-Visit Memories Timeline */}
                <div className="mt-2 pt-2">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-12 font-semibold text-[var(--text-primary)]">
                      <Calendar size={13} className="text-[var(--text-secondary)]" aria-hidden="true" />
                      多次造访记忆片段 ({recMemories.length})
                    </span>
                    <Button size="xs" variant="secondary" tone="quiet" compact onClick={() => setMemAdding((v) => !v)}>
                      <Plus size={11} aria-hidden="true" />
                      追加一次记忆
                    </Button>
                  </div>

                  {memAdding && (
                    <div className="mb-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-elevated)] p-3.5">
                      <div className="grid grid-cols-12 gap-2">
                        <div className="col-span-3">
                          <Input size="sm" value={memDate} onChange={setMemDate} placeholder="YYYY/MM/DD" />
                        </div>
                        <div className="col-span-5">
                          <Input size="sm" value={memTitle} onChange={setMemTitle} placeholder="小标题（可选）" />
                        </div>
                        <div className="col-span-4">
                          <Input size="sm" value={memCompanions} onChange={setMemCompanions} placeholder="同行人（可选）" />
                        </div>
                      </div>
                      <Textarea
                        rows={3}
                        value={memContent}
                        onChange={setMemContent}
                        placeholder="写下这一次来到或路过这座车站的记忆…"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button size="xs" variant="secondary" tone="quiet" compact onClick={() => setMemAdding(false)}>取消</Button>
                        <Button size="xs" compact onClick={handleAddMemory}>添加到时间线</Button>
                      </div>
                    </div>
                  )}

                  {recMemories.length === 0 ? (
                    <p className="text-12 text-[var(--text-tertiary)]">
                      常去的车站可以按时间追加多段零碎回忆，不需要每次重写主故事。
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-default)]">
                      {recMemories.map((mem) => (
                        <div
                          key={mem.id}
                          className="flex items-start justify-between gap-3 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-11">
                              <span className="font-mono text-[var(--text-tertiary)]">{mem.date}</span>
                              {mem.title && <span className="font-medium text-[var(--text-primary)]">{mem.title}</span>}
                              {mem.companions && mem.companions.length > 0 && (
                                <span className="text-[var(--text-tertiary)]">· 同行：{mem.companions.join('、')}</span>
                              )}
                            </div>
                            <p className="mt-1 whitespace-pre-line text-13 leading-relaxed text-[var(--text-secondary)]">
                              {mem.content}
                            </p>
                          </div>
                          <Button
                            size="xs"
                            variant="secondary"
                            tone="quiet"
                            compact
                            aria-label="删除记忆片段"
                            onClick={() => {
                              markDirty();
                              setRecMemories((prev) => prev.filter((m) => m.id !== mem.id));
                            }}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* Section 4: Station-to-Station Routes */}
              <section className="flex flex-col gap-3 border-t border-[var(--border-default)] pt-6">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-13 font-semibold text-[var(--text-primary)]">
                    站间路线关系（{activeRoutes.length} 条）
                  </h3>
                  <span className="text-11 text-[var(--text-tertiary)]">
                    用于印章展开卡片中的可达线路与地理连线
                  </span>
                </div>

                {activeRoutes.length > 0 && (
                  <div className="-mx-2 flex flex-col">
                    {activeRoutes.map((r) => {
                      const isOutgoing = r.from_station_id === activeStation.id;
                      const otherId = isOutgoing ? r.to_station_id : r.from_station_id;
                      const other = stationsById.get(otherId);
                      return (
                        <div
                          key={r.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-12 transition-colors hover:bg-[var(--surface-hover-soft)]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="font-mono text-11 text-[var(--text-tertiary)]">
                              {isOutgoing ? '出发 →' : '← 抵达'}
                            </span>
                            <button
                              type="button"
                              onClick={() => selectStampByStationId(otherId)}
                              className="truncate font-medium text-[var(--text-primary)] hover:underline"
                            >
                              {other?.name ?? otherId}
                            </button>
                            {r.route_type && (
                              <span className="text-11 text-[var(--text-tertiary)]">
                                {ROUTE_TYPE_LABELS[r.route_type] ?? r.route_type}
                              </span>
                            )}
                            <span className="truncate text-11 text-[var(--text-secondary)]">{r.line}</span>
                            {r.duration && (
                              <span className="shrink-0 font-mono text-11 text-[var(--text-tertiary)]">
                                {r.duration}
                              </span>
                            )}
                          </div>
                          <Button
                            size="xs"
                            variant="secondary"
                            tone="quiet"
                            compact
                            aria-label="删除路线"
                            onClick={() => { void handleDeleteRoute(r.id); }}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                  <div className="md:col-span-3">
                    <CreationSelect
                      size="sm"
                      className="w-full"
                      label="目标车站"
                      value={routeTargetId}
                      onValueChange={setRouteTargetId}
                      options={[
                        { value: '', label: '选择相连的已收藏车站…' },
                        ...state.stations
                          .filter((s) => s.id !== activeStation.id)
                          .map((s) => ({ value: s.id, label: `${s.name} (${s.prefecture})` })),
                      ]}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <CreationSelect
                      size="sm"
                      className="w-full"
                      label="路线类型"
                      value={routeType}
                      onValueChange={(v) => setRouteType(v as StampRouteType)}
                      options={STAMP_ROUTE_TYPES.map((rt) => ({ value: rt, label: ROUTE_TYPE_LABELS[rt] }))}
                    />
                  </div>
                  <div className="md:col-span-3">
                    <Input
                      size="sm"
                      value={routeLine}
                      onChange={setRouteLine}
                      placeholder={`线路（默认：${activeStation.line || '東海道本線'}）`}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <Input
                      size="sm"
                      value={routeDuration}
                      onChange={setRouteDuration}
                      placeholder="耗时（例：約25分）"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2 md:col-span-2">
                    <label className="inline-flex cursor-pointer items-center gap-1 text-11 text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={routeBidirectional}
                        onChange={(e) => setRouteBidirectional(e.target.checked)}
                      />
                      <span>双向</span>
                    </label>
                    <Button size="xs" variant="secondary" compact onClick={() => { void handleAddRoute(); }}>
                      <Plus size={11} aria-hidden="true" />
                      添加
                    </Button>
                  </div>
                </div>
              </section>

              {/* Section 5: Collapsible Station Technical Metadata */}
              <section className="border-t border-[var(--border-default)] pt-4">
                <button
                  type="button"
                  onClick={() => setMetaOpen((v) => !v)}
                  aria-expanded={metaOpen}
                  className="-mx-2 flex w-[calc(100%+16px)] items-center justify-between rounded-lg px-2 py-2 text-left text-12 font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                    车站基础元数据（站名、线路、地址、经纬度、印章状态）
                  </span>
                  {metaOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                </button>
                {metaOpen && (
                  <div className="grid grid-cols-1 gap-3 pt-3 md:grid-cols-12">
                    <div className="md:col-span-4">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">日文站名</label>
                      <Input size="sm" value={stName} onChange={(v) => { markDirty(); setStName(v); }} />
                    </div>
                    <div className="md:col-span-4">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">所属线路</label>
                      <Input size="sm" value={stLine} onChange={(v) => { markDirty(); setStLine(v); }} />
                    </div>
                    <div className="md:col-span-4">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">运营公司</label>
                      <Input size="sm" value={stOperator} onChange={(v) => { markDirty(); setStOperator(v); }} />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">地域</label>
                      <CreationSelect
                        size="sm"
                        className="w-full"
                        label="地域"
                        value={stRegion}
                        onValueChange={(v) => { markDirty(); setStRegion(v as StampRegion); }}
                        options={STAMP_REGIONS.map((r) => ({ value: r, label: r }))}
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">都道府県</label>
                      <Input size="sm" value={stPrefecture} onChange={(v) => { markDirty(); setStPrefecture(v); }} />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">城市</label>
                      <Input size="sm" value={stCity} onChange={(v) => { markDirty(); setStCity(v); }} />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">实体印章状态</label>
                      <CreationSelect
                        size="sm"
                        className="w-full"
                        label="印章状态"
                        value={stStatus}
                        onValueChange={(v) => { markDirty(); setStStatus(v as StationStampStatus); }}
                        options={(['active', 'removed', 'seasonal', 'unknown'] as const).map((s) => ({
                          value: s,
                          label: STAMP_STATUS_LABELS[s],
                        }))}
                      />
                    </div>
                    <div className="md:col-span-6">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">详细地址</label>
                      <Input size="sm" value={stAddress} onChange={(v) => { markDirty(); setStAddress(v); }} />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">纬度 (lat)</label>
                      <Input size="sm" value={stLat} onChange={(v) => { markDirty(); setStLat(v); }} placeholder="34.8154" />
                    </div>
                    <div className="md:col-span-3">
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">经度 (lng)</label>
                      <Input size="sm" value={stLng} onChange={(v) => { markDirty(); setStLng(v); }} placeholder="135.5623" />
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </main>
        </>
      )}

      {/* Create New Station + Stamp Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
            <Dialog.Content
              className="modal-panel fixed inset-0 z-[10000] m-auto flex h-fit w-full max-w-[520px] flex-col gap-3 p-5 focus:outline-none"
              style={WINDOW_NO_DRAG_STYLE}
            >
              <div className="flex items-center justify-between">
                <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                  新增日本车站印章
                </Dialog.Title>
                <Button size="sm" variant="secondary" tone="quiet" compact className="w-7 px-0" onClick={() => setCreateOpen(false)}>
                  <X size={15} aria-hidden="true" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">日文站名（如 奈良駅）</label>
                  <Input size="sm" value={newStName} onChange={setNewStName} placeholder="奈良駅" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">稳定英文 ID（如 nara）</label>
                  <Input size="sm" value={newStId} onChange={setNewStId} placeholder="nara" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">地域</label>
                  <CreationSelect
                    size="sm"
                    className="w-full"
                    label="地域"
                    value={newStRegion}
                    onValueChange={(v) => setNewStRegion(v as StampRegion)}
                    options={STAMP_REGIONS.map((r) => ({ value: r, label: r }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">运营公司</label>
                  <Input size="sm" value={newStOperator} onChange={setNewStOperator} placeholder="JR西日本" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">都道府県</label>
                  <Input size="sm" value={newStPref} onChange={setNewStPref} placeholder="奈良県" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">城市</label>
                  <Input size="sm" value={newStCity} onChange={setNewStCity} placeholder="奈良" />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">所属线路</label>
                  <Input size="sm" value={newStLine} onChange={setNewStLine} placeholder="大和路線（関西本線）" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">收集日期</label>
                  <Input size="sm" value={newRecDate} onChange={setNewRecDate} placeholder="YYYY/MM/DD" />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">盖章位置（可选）</label>
                  <Input size="sm" value={newRecCollectedAt} onChange={setNewRecCollectedAt} placeholder="改札外 案内所" />
                </div>
              </div>
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="secondary" compact onClick={() => setCreateOpen(false)}>取消</Button>
                <Button size="sm" compact disabled={saving} onClick={() => { void handleCreateNew(); }}>
                  {saving ? '创建中…' : '创建并编辑故事'}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      <CreationStampJourneysDialog
        open={journeysOpen}
        onOpenChange={setJourneysOpen}
        journeys={state.journeys}
        stations={state.stations}
        articles={articles}
        onSaved={() => {
          onChanged();
          void loadData();
        }}
      />

      <CreationStampSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onImported={() => {
          onChanged();
          void loadData();
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="确认删除车站与印章"
        description={`将删除「${activeStation?.name ?? ''}」（#${activeStamp?.id ?? ''}）及其关联的路线记录，并从所属旅程中移除。`}
        confirmText="确认删除"
        cancelText="取消"
        loading={saving}
        onConfirm={() => { void handleDeleteCurrent(); }}
      />
    </div>
  );
}
