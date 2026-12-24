import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react-native';
import type { WorkItemKind, WorkItemStatus, WorkTimeline, WorkTimelineEvent, WorkTimelineItem } from '@umeda/maker-shared/work-management';
import { Text } from '@/components/AppText';
import type { WorkViewportTier } from '@/navigation/primaryNavigationLayout';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import {
  buildProjectSlotMap,
  formatRecordTimestamp,
  isOpenWorkStatus,
  resolveWorkProjectColor,
  resolveWorkStatusColor,
  stripWikiLinks,
  workProjectPaletteSlot,
  type WorkProjectPaletteSlot,
} from './workListHelpers';

export type MobileTimelineScale = 'day' | 'week' | 'month';
export type MobileTimelineGroupMode = 'grouped' | 'projects' | 'status';
export type MobileTimelineStatusFilter = 'all' | 'active' | 'doing' | 'blocked' | 'done';
export type MobileTimelineActorFilter = 'all' | 'user' | 'agent';

const DAY_MS = 24 * 60 * 60 * 1000;
const PX_PER_DAY: Record<MobileTimelineScale, number> = { day: 36, week: 22, month: 5.5 };
const PX_PER_DAY_VERTICAL: Record<MobileTimelineScale, number> = { day: 46, week: 26, month: 8 };
const FUTURE_DAYS: Record<MobileTimelineScale, number> = { day: 10, week: 21, month: 60 };
const MAX_TRACK_WIDTH = 4400;
const MIN_TRACK_WIDTH = 480;
const MAX_TRACK_HEIGHT = 4800;
const MIN_TRACK_HEIGHT = 560;
const AXIS_HEADER_HEIGHT = 56;
const GROUP_ROW_HEIGHT = 36;
const ITEM_ROW_HEIGHT = 40;
const VERTICAL_TIME_RAIL_WIDTH = 56;
const VERTICAL_LANE_MIN_WIDTH = 92;
const VERTICAL_GROUP_BAND_HEIGHT = 24;
const VERTICAL_LANE_HEADER_HEIGHT = 54;
const VERTICAL_BAR_WIDTH = 10;
const STATUS_ORDER: readonly WorkItemStatus[] = ['doing', 'blocked', 'todo', 'done', 'cancelled'];
const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function formatShortDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatMonthLabel(year: number, monthIndex: number): string {
  return `${year}/${String(monthIndex + 1).padStart(2, '0')}`;
}

function dateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function mobileTimelineSince(scale: MobileTimelineScale, now = Date.now()): number {
  if (scale === 'month') return 0;
  return startOfDay(now - 90 * DAY_MS);
}

interface TimelineRowModel {
  key: string;
  rowType: 'header' | 'item';
  groupKey?: string;
  headerTitle?: string;
  headerCount?: number;
  headerStartMs?: number;
  headerEndMs?: number;
  collapsed?: boolean;
  item?: WorkTimelineItem;
  paletteSlot: WorkProjectPaletteSlot;
  events?: WorkTimelineEvent[];
}

interface VerticalSwimlane {
  key: string;
  item: WorkTimelineItem;
  paletteSlot: WorkProjectPaletteSlot;
  groupKey: string;
  groupTitle: string | null;
  events: WorkTimelineEvent[];
}

interface VerticalGroupBand {
  key: string;
  title: string;
  paletteSlot: WorkProjectPaletteSlot;
  laneCount: number;
}

interface VerticalAxisTick {
  key: string;
  y: number;
  height: number;
  dayNum: string;
  weekday: string;
  monthTag: string | null;
  isWeekend: boolean;
  isToday: boolean;
}

interface ProjectFilterEntry {
  id: string;
  title: string;
  slot: WorkProjectPaletteSlot;
  count: number;
  percent: number | null;
}

interface AxisColumn {
  key: string;
  x: number;
  width: number;
  dayNum: string;
  weekday: string;
  isWeekend: boolean;
  isToday: boolean;
}

interface MonthSpan {
  key: string;
  x: number;
  label: string;
}

interface CalendarCell {
  key: string;
  dayMs: number;
  dayNum: number;
  inMonth: boolean;
  isToday: boolean;
  dots: WorkProjectPaletteSlot[];
}

export function WorkTimelineView({
  tier,
  labelWidth,
  sidebarDocked,
  kind,
  timeline,
  loading,
  selectedId,
  query,
  scale,
  onScaleChange,
  onOpenDetail,
}: {
  tier: WorkViewportTier;
  labelWidth: number;
  sidebarDocked: boolean;
  kind: WorkItemKind;
  timeline: WorkTimeline | null;
  loading: boolean;
  selectedId: string | null;
  query: string;
  scale: MobileTimelineScale;
  onScaleChange(scale: MobileTimelineScale): void;
  onOpenDetail(id: string): void;
}) {
  const { t } = useTranslation();
  const styles = useThemedStyles(makeStyles);
  const { colors, mode: themeMode } = useTheme();
  const { width: windowWidth } = useAdaptiveWindow();
  const trackScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const verticalScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const verticalHeaderScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const verticalLanesScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const horizontalSyncOwner = useRef<'header' | 'lanes' | null>(null);
  const isPhone = tier === 'phone';
  const [sidebarOpen, setSidebarOpen] = useState(sidebarDocked);
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [groupMode, setGroupMode] = useState<MobileTimelineGroupMode>('grouped');
  const [statusFilter, setStatusFilter] = useState<MobileTimelineStatusFilter>('all');
  const [actorFilter, setActorFilter] = useState<MobileTimelineActorFilter>('all');
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [inspectedId, setInspectedId] = useState<string | null>(selectedId);
  const [selectedCalendarDay, setSelectedCalendarDay] = useState<number | null>(null);
  const nowRef = useRef(Date.now());
  const now = nowRef.current;
  const todayStart = startOfDay(now);

  const [calendarCursor, setCalendarCursor] = useState(() => {
    const d = new Date(now);
    return { year: d.getFullYear(), month: d.getMonth() };
  });

  useEffect(() => {
    setSidebarOpen(sidebarDocked);
  }, [sidebarDocked, isPhone]);

  useEffect(() => {
    if (selectedId) setInspectedId(selectedId);
  }, [selectedId]);

  const {
    rows,
    verticalSwimlanes,
    verticalGroupBands,
    startMs,
    endMs,
    trackWidth,
    trackHeight,
    axisColumns,
    verticalAxisTicks,
    monthSpans,
    todayX,
    todayY,
    projectEntries,
    dayDotsMap,
    itemById,
    eventsByItem,
  } = useMemo(() => {
    const items = timeline?.items ?? [];
    const events = timeline?.events ?? [];
    const projects = items.filter(item => item.kind === 'project');
    const goals = items.filter(item => item.kind === 'goal');
    const byId = new Map<string, WorkTimelineItem>();
    for (const entry of items) byId.set(entry.id, entry);

    const projectSlotMap = buildProjectSlotMap(projects, 'project');
    const goalSlotMap = buildProjectSlotMap(goals, 'goal');
    const projectTitles = new Map<string, string>();
    for (const p of projects) projectTitles.set(p.id, stripWikiLinks(p.title));

    const evMap = new Map<string, WorkTimelineEvent[]>();
    const dotsByDay = new Map<string, WorkProjectPaletteSlot[]>();
    for (const event of events) {
      if (actorFilter !== 'all' && event.actor !== actorFilter) continue;
      const dKey = dateKey(event.created_at);
      const daySlots = dotsByDay.get(dKey) ?? [];
      for (const itemId of event.item_ids) {
        const list = evMap.get(itemId) ?? [];
        list.push(event);
        evMap.set(itemId, list);
        const owner = byId.get(itemId);
        const slot = owner
          ? owner.kind === 'project'
            ? workProjectPaletteSlot(owner.id, projectSlotMap)
            : owner.kind === 'goal'
              ? workProjectPaletteSlot(owner.id, goalSlotMap)
              : workProjectPaletteSlot(owner.project_ids[0], projectSlotMap)
          : 'neutral';
        if (daySlots.length < 3 && !daySlots.includes(slot)) {
          daySlots.push(slot);
        }
      }
      if (daySlots.length) dotsByDay.set(dKey, daySlots);
    }

    const tasks = items.filter(item => item.kind === 'task');
    const pEntries: ProjectFilterEntry[] = projects.map(project => {
      const childTasks = tasks.filter(task => task.project_ids.includes(project.id));
      const doneCount = childTasks.filter(task => task.status === 'done').length;
      const percent = childTasks.length > 0 ? Math.round((doneCount / childTasks.length) * 100) : null;
      return {
        id: project.id,
        title: stripWikiLinks(project.title),
        slot: workProjectPaletteSlot(project.id, projectSlotMap),
        count: childTasks.length,
        percent,
      };
    });

    const projectFilterSet = selectedProjectIds.length > 0 ? new Set(selectedProjectIds) : null;
    const q = query.trim().toLowerCase();
    const effectiveKind: WorkItemKind = kind === 'task' && groupMode === 'projects' ? 'project' : kind;

    const filtered = items
      .filter(item => item.kind === effectiveKind)
      .filter(item => {
        if (q && !item.title.toLowerCase().includes(q)) return false;
        if (statusFilter === 'active') return isOpenWorkStatus(item.status);
        if (statusFilter !== 'all' && item.status !== statusFilter) return false;
        if (actorFilter !== 'all' && !(evMap.get(item.id)?.length)) return false;
        if (projectFilterSet) {
          if (item.kind === 'project') {
            if (!projectFilterSet.has(item.id)) return false;
          } else if (!item.project_ids.some(pid => projectFilterSet.has(pid))) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const builtRows: TimelineRowModel[] = [];
    const builtLanes: VerticalSwimlane[] = [];
    const builtBands: VerticalGroupBand[] = [];

    if (kind === 'task' && groupMode === 'grouped') {
      const buckets = new Map<string, WorkTimelineItem[]>();
      const ungrouped: WorkTimelineItem[] = [];
      for (const item of filtered) {
        const pid = item.project_ids.find(id => projectTitles.has(id)) ?? item.project_ids[0];
        if (!pid) { ungrouped.push(item); continue; }
        const list = buckets.get(pid) ?? [];
        list.push(item);
        buckets.set(pid, list);
      }
      const orderedProjectIds = [
        ...projects.map(p => p.id).filter(id => buckets.has(id)),
        ...[...buckets.keys()].filter(id => !projects.some(p => p.id === id)),
      ];
      for (const pid of orderedProjectIds) {
        const list = buckets.get(pid) ?? [];
        const slot = workProjectPaletteSlot(pid, projectSlotMap);
        const title = projectTitles.get(pid) ?? pid;
        const isCollapsed = collapsed[pid] === true;
        let minStart = Number.POSITIVE_INFINITY;
        let maxEnd = 0;
        for (const child of list) {
          if (child.created_at < minStart) minStart = child.created_at;
          const endVal = isOpenWorkStatus(child.status) ? Math.max(now, child.updated_at) : Math.max(child.created_at, child.updated_at);
          if (endVal > maxEnd) maxEnd = endVal;
        }
        builtRows.push({
          key: `h:${pid}`,
          rowType: 'header',
          groupKey: pid,
          headerTitle: title,
          headerCount: list.length,
          headerStartMs: Number.isFinite(minStart) ? minStart : undefined,
          headerEndMs: maxEnd > 0 ? maxEnd : undefined,
          collapsed: isCollapsed,
          paletteSlot: slot,
        });
        if (!isCollapsed) {
          for (const item of list) {
            builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: slot, events: evMap.get(item.id) ?? [] });
          }
        }
        builtBands.push({ key: pid, title, paletteSlot: slot, laneCount: list.length });
        for (const item of list) {
          builtLanes.push({ key: item.id, item, paletteSlot: slot, groupKey: pid, groupTitle: title, events: evMap.get(item.id) ?? [] });
        }
      }
      if (ungrouped.length) {
        const isCollapsed = collapsed.__ungrouped__ === true;
        const label = t('umedaWork.timeline.ungrouped');
        builtRows.push({
          key: 'h:__ungrouped__',
          rowType: 'header',
          groupKey: '__ungrouped__',
          headerTitle: label,
          headerCount: ungrouped.length,
          collapsed: isCollapsed,
          paletteSlot: 'neutral',
        });
        if (!isCollapsed) {
          for (const item of ungrouped) {
            builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: 'neutral', events: evMap.get(item.id) ?? [] });
          }
        }
        builtBands.push({ key: '__ungrouped__', title: label, paletteSlot: 'neutral', laneCount: ungrouped.length });
        for (const item of ungrouped) {
          builtLanes.push({ key: item.id, item, paletteSlot: 'neutral', groupKey: '__ungrouped__', groupTitle: label, events: evMap.get(item.id) ?? [] });
        }
      }
    } else if (kind === 'task' && groupMode === 'status') {
      for (const status of STATUS_ORDER) {
        const list = filtered.filter(item => item.status === status);
        if (!list.length) continue;
        const gKey = `status:${status}`;
        const label = t(`umedaWork.state.${status}`);
        const isCollapsed = collapsed[gKey] === true;
        builtRows.push({
          key: `h:${gKey}`,
          rowType: 'header',
          groupKey: gKey,
          headerTitle: label,
          headerCount: list.length,
          collapsed: isCollapsed,
          paletteSlot: 'neutral',
        });
        if (!isCollapsed) {
          for (const item of list) {
            const slot = workProjectPaletteSlot(item.project_ids[0], projectSlotMap);
            builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: slot, events: evMap.get(item.id) ?? [] });
          }
        }
        builtBands.push({ key: gKey, title: label, paletteSlot: 'neutral', laneCount: list.length });
        for (const item of list) {
          const slot = workProjectPaletteSlot(item.project_ids[0], projectSlotMap);
          builtLanes.push({ key: item.id, item, paletteSlot: slot, groupKey: gKey, groupTitle: label, events: evMap.get(item.id) ?? [] });
        }
      }
    } else {
      for (const item of filtered) {
        const slot = item.kind === 'project'
          ? workProjectPaletteSlot(item.id, projectSlotMap)
          : item.kind === 'goal'
            ? workProjectPaletteSlot(item.id, goalSlotMap)
            : workProjectPaletteSlot(item.project_ids[0], projectSlotMap);
        builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: slot, events: evMap.get(item.id) ?? [] });
        builtLanes.push({ key: item.id, item, paletteSlot: slot, groupKey: '__flat__', groupTitle: null, events: evMap.get(item.id) ?? [] });
      }
    }

    const defaultLookback = scale === 'month' ? 150 : scale === 'week' ? 42 : 24;
    let earliest = startOfDay(now - defaultLookback * DAY_MS);
    for (const item of filtered) {
      if (item.created_at < earliest) earliest = startOfDay(item.created_at);
    }
    const start = Math.min(earliest, todayStart - 7 * DAY_MS);
    const end = todayStart + FUTURE_DAYS[scale] * DAY_MS;
    const totalDays = Math.max(14, Math.ceil((end - start) / DAY_MS));
    const width = Math.max(MIN_TRACK_WIDTH, Math.min(MAX_TRACK_WIDTH, Math.round(totalDays * PX_PER_DAY[scale])));
    const height = Math.max(MIN_TRACK_HEIGHT, Math.min(MAX_TRACK_HEIGHT, Math.round(totalDays * PX_PER_DAY_VERTICAL[scale])));
    const ratio = (ms: number) => Math.max(0, Math.min(1, (ms - start) / Math.max(DAY_MS, end - start)));

    const stepDays = scale === 'day' ? 1 : scale === 'week' ? 2 : 14;
    const colWidth = Math.max(24, Math.round((stepDays / totalDays) * width));
    const tickHeight = Math.max(28, Math.round((stepDays / totalDays) * height));
    const columns: AxisColumn[] = [];
    const vTicks: VerticalAxisTick[] = [];
    const months: MonthSpan[] = [];
    let lastMonthKey = '';
    for (let tMs = start; tMs <= end; tMs += stepDays * DAY_MS) {
      const d = new Date(tMs);
      const r = ratio(tMs);
      const x = Math.round(r * width);
      const y = Math.round(r * height);
      const mKey = `${d.getFullYear()}-${d.getMonth()}`;
      const isNewMonth = mKey !== lastMonthKey;
      if (isNewMonth) {
        lastMonthKey = mKey;
        months.push({ key: mKey, x, label: formatMonthLabel(d.getFullYear(), d.getMonth()) });
      }
      const dow = d.getDay();
      const dayNum = scale === 'month' ? `${d.getMonth() + 1}/${d.getDate()}` : String(d.getDate());
      const weekday = scale === 'month' ? '' : WEEKDAY_LABELS[dow];
      const isWeekend = scale !== 'month' && (dow === 0 || dow === 6);
      const isToday = startOfDay(tMs) === todayStart;
      columns.push({ key: String(tMs), x, width: colWidth, dayNum, weekday, isWeekend, isToday });
      vTicks.push({
        key: String(tMs),
        y,
        height: tickHeight,
        dayNum,
        weekday,
        monthTag: isNewMonth ? `${d.getMonth() + 1}月` : null,
        isWeekend,
        isToday,
      });
    }

    return {
      rows: builtRows,
      verticalSwimlanes: builtLanes,
      verticalGroupBands: builtBands,
      startMs: start,
      endMs: end,
      trackWidth: width,
      trackHeight: height,
      axisColumns: columns,
      verticalAxisTicks: vTicks,
      monthSpans: months,
      todayX: Math.round(ratio(now) * width),
      todayY: Math.round(ratio(now) * height),
      projectEntries: pEntries,
      dayDotsMap: dotsByDay,
      itemById: byId,
      eventsByItem: evMap,
    };
  }, [timeline, kind, groupMode, statusFilter, actorFilter, selectedProjectIds, query, scale, collapsed, now, todayStart, t]);

  const calendarCells = useMemo<CalendarCell[]>(() => {
    const firstOfMonth = new Date(calendarCursor.year, calendarCursor.month, 1);
    const firstWeekday = firstOfMonth.getDay();
    const gridStart = new Date(calendarCursor.year, calendarCursor.month, 1 - firstWeekday);
    const cells: CalendarCell[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const dayMs = d.getTime();
      cells.push({
        key: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`,
        dayMs,
        dayNum: d.getDate(),
        inMonth: d.getMonth() === calendarCursor.month,
        isToday: dayMs === todayStart,
        dots: dayDotsMap.get(dateKey(dayMs)) ?? [],
      });
    }
    return cells;
  }, [calendarCursor, todayStart, dayDotsMap]);

  const toX = (ms: number) =>
    Math.round(Math.max(0, Math.min(1, (ms - startMs) / Math.max(DAY_MS, endMs - startMs))) * trackWidth);

  const toY = (ms: number) =>
    Math.round(Math.max(0, Math.min(1, (ms - startMs) / Math.max(DAY_MS, endMs - startMs))) * trackHeight);

  const scrollToMs = (ms: number, animated: boolean) => {
    if (isPhone) {
      const targetY = Math.max(0, toY(ms) - 220);
      verticalScrollRef.current?.scrollTo({ y: targetY, animated });
      return;
    }
    const targetX = Math.max(0, toX(ms) - 220);
    trackScrollRef.current?.scrollTo({ x: targetX, animated });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      if (isPhone) {
        verticalScrollRef.current?.scrollTo({ y: Math.max(0, todayY - 260), animated: false });
      } else {
        trackScrollRef.current?.scrollTo({ x: Math.max(0, todayX - 220), animated: false });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [scale, kind, groupMode, todayX, todayY, isPhone]);

  const syncHeaderFromLanes = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (horizontalSyncOwner.current === 'header') return;
    horizontalSyncOwner.current = 'lanes';
    verticalHeaderScrollRef.current?.scrollTo({ x: event.nativeEvent.contentOffset.x, animated: false });
    horizontalSyncOwner.current = null;
  };

  const syncLanesFromHeader = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (horizontalSyncOwner.current === 'lanes') return;
    horizontalSyncOwner.current = 'header';
    verticalLanesScrollRef.current?.scrollTo({ x: event.nativeEvent.contentOffset.x, animated: false });
    horizontalSyncOwner.current = null;
  };

  const toggleGroup = (groupKey?: string) => {
    if (!groupKey) return;
    setCollapsed(prev => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const toggleProjectFilter = (projectId: string) => {
    setSelectedProjectIds(prev => (prev.includes(projectId) ? prev.filter(id => id !== projectId) : [...prev, projectId]));
  };

  const shiftMonth = (delta: number) => {
    setCalendarCursor(prev => {
      const d = new Date(prev.year, prev.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const resetAllFilters = () => {
    setStatusFilter('all');
    setActorFilter('all');
    setSelectedProjectIds([]);
  };

  const openPhoneGroupPicker = () => {
    if (Platform.OS === 'ios') {
      void showActionMenu<MobileTimelineGroupMode>({
        title: t('umedaWork.timeline.viewModeLabel'),
        cancelLabel: t('umedaWork.cancel'),
        userInterfaceStyle: themeMode,
        items: (['grouped', 'projects', 'status'] as const).map(mode => ({
          key: mode,
          label: `${t(`umedaWork.timeline.viewMode.${mode}`)}${groupMode === mode ? ' ✓' : ''}`,
        })),
      }).then(result => {
        if (result.kind === 'action') setGroupMode(result.key);
      });
      return;
    }
    setGroupPickerOpen(true);
  };

  const hasActiveFilters = statusFilter !== 'all' || actorFilter !== 'all' || selectedProjectIds.length > 0;
  const inspectedItem = inspectedId ? itemById.get(inspectedId) ?? null : null;
  const inspectedEvents = inspectedItem ? (eventsByItem.get(inspectedItem.id) ?? []) : [];
  const latestEvent = inspectedEvents.length > 0
    ? [...inspectedEvents].sort((a, b) => b.created_at - a.created_at || b.sequence - a.sequence)[0]
    : null;

  const availableLaneAreaWidth = Math.max(240, windowWidth - VERTICAL_TIME_RAIL_WIDTH);
  const verticalLaneWidth = verticalSwimlanes.length > 0 && verticalSwimlanes.length <= 3
    ? Math.max(VERTICAL_LANE_MIN_WIDTH, Math.floor(availableLaneAreaWidth / verticalSwimlanes.length))
    : VERTICAL_LANE_MIN_WIDTH;
  const verticalCanvasWidth = Math.max(availableLaneAreaWidth, verticalSwimlanes.length * verticalLaneWidth);
  const showVerticalGroupBand = kind === 'task' && (groupMode === 'grouped' || groupMode === 'status') && verticalGroupBands.length > 0;
  const cornerHeaderHeight = VERTICAL_LANE_HEADER_HEIGHT + (showVerticalGroupBand ? VERTICAL_GROUP_BAND_HEIGHT : 0);

  if (loading && !timeline) {
    return (
      <View style={styles.emptyWrap}>
        <ActivityIndicator color={colors.textSecondary} />
      </View>
    );
  }

  const renderCalendarAndFiltersContent = (enlarged: boolean) => (
    <ScrollView
      testID="work.timeline.sidebar"
      style={enlarged ? styles.modalScroll : styles.dockedSidebar}
      contentContainerStyle={enlarged ? styles.modalSidebarContent : styles.sidebarContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Sunday-first Calendar */}
      <View style={enlarged ? styles.modalSectionCard : styles.sidebarSection}>
        <View style={styles.calendarHeader}>
          <Text style={enlarged ? styles.modalCalendarMonthTitle : styles.calendarMonthTitle}>
            {formatMonthLabel(calendarCursor.year, calendarCursor.month)}
          </Text>
          <View style={styles.calendarNavGroup}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaWork.timeline.prevMonth')}
              onPress={() => shiftMonth(-1)}
              style={enlarged ? styles.modalCalendarNavBtn : styles.calendarNavBtn}
            >
              <ChevronLeft size={enlarged ? iconSize.md : iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaWork.timeline.nextMonth')}
              onPress={() => shiftMonth(1)}
              style={enlarged ? styles.modalCalendarNavBtn : styles.calendarNavBtn}
            >
              <ChevronRight size={enlarged ? iconSize.md : iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>

        <View style={styles.calendarWeekRow}>
          {WEEKDAY_LABELS.map(day => (
            <View key={day} style={styles.calendarWeekCell}>
              <Text style={enlarged ? styles.modalCalendarWeekText : styles.calendarWeekText}>{day}</Text>
            </View>
          ))}
        </View>

        <View style={styles.calendarGrid}>
          {calendarCells.map(cell => {
            const isSelected = selectedCalendarDay === cell.dayMs;
            return (
              <Pressable
                key={cell.key}
                testID={`work.timeline.day.${cell.key}`}
                accessibilityRole="button"
                accessibilityLabel={t('umedaWork.timeline.calendarDayLabel', {
                  date: formatShortDate(cell.dayMs),
                  count: cell.dots.length,
                })}
                onPress={() => {
                  setSelectedCalendarDay(cell.dayMs);
                  scrollToMs(cell.dayMs, true);
                  if (isPhone) setSidebarOpen(false);
                }}
                style={[
                  enlarged ? styles.modalCalendarDayCell : styles.calendarDayCell,
                  cell.isToday && !isSelected && styles.calendarDayToday,
                  isSelected && styles.calendarDaySelected,
                ]}
              >
                <Text
                  style={
                    isSelected
                      ? (enlarged ? styles.modalCalendarDayTextSelected : styles.calendarDayTextSelected)
                      : cell.inMonth
                        ? cell.isToday
                          ? (enlarged ? styles.modalCalendarDayTextToday : styles.calendarDayTextToday)
                          : (enlarged ? styles.modalCalendarDayText : styles.calendarDayText)
                        : (enlarged ? styles.modalCalendarDayTextMuted : styles.calendarDayTextMuted)
                  }
                >
                  {String(cell.dayNum)}
                </Text>
                <View style={enlarged ? styles.modalCalendarDotRow : styles.calendarDotRow}>
                  {cell.dots.map((slot, idx) => (
                    <View
                      key={`${cell.key}:${idx}`}
                      style={[
                        enlarged ? styles.modalCalendarEventDot : styles.calendarEventDot,
                        { backgroundColor: isSelected ? colors.ctaText : resolveWorkProjectColor(colors, slot) },
                      ]}
                    />
                  ))}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Project Color Family Filter */}
      {projectEntries.length > 0 ? (
        <View style={enlarged ? styles.modalSectionCard : styles.sidebarSection}>
          <View style={styles.sidebarSectionHeader}>
            <Text style={enlarged ? styles.modalSectionTitle : styles.sidebarSectionTitle}>
              {t('umedaWork.timeline.projectColors')}
            </Text>
            {selectedProjectIds.length > 0 ? (
              <Pressable accessibilityRole="button" onPress={() => setSelectedProjectIds([])}>
                <Text style={styles.sidebarClearText}>{t('umedaWork.timeline.filterAll')}</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.projectFilterList}>
            {projectEntries.map(project => {
              const active = selectedProjectIds.includes(project.id);
              const swatch = resolveWorkProjectColor(colors, project.slot);
              return (
                <Pressable
                  key={project.id}
                  testID={`work.timeline.projectFilter.${project.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => toggleProjectFilter(project.id)}
                  style={[
                    enlarged ? styles.modalProjectFilterRow : styles.projectFilterRow,
                    active && styles.projectFilterRowActive,
                  ]}
                >
                  <View style={[enlarged ? styles.modalProjectSwatch : styles.projectSwatch, { backgroundColor: swatch }]} />
                  <Text
                    numberOfLines={1}
                    style={
                      enlarged
                        ? (active ? styles.modalProjectFilterTitleActive : styles.modalProjectFilterTitle)
                        : (active ? styles.projectFilterTitleActive : styles.projectFilterTitle)
                    }
                  >
                    {project.title}
                  </Text>
                  <Text style={enlarged ? styles.modalProjectFilterMeta : styles.projectFilterMeta}>
                    {project.percent !== null ? `${project.percent}%` : String(project.count)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Status & Actor Quick Filters */}
      <View style={enlarged ? styles.modalSectionCard : styles.sidebarSection}>
        <Text style={enlarged ? styles.modalSectionTitle : styles.sidebarSectionTitle}>
          {t('umedaWork.timeline.filterStatus')}
        </Text>
        <View style={styles.wrapChips}>
          {(['all', 'active', 'doing', 'blocked', 'done'] as const).map(filter => {
            const active = statusFilter === filter;
            const label = filter === 'all'
              ? t('umedaWork.timeline.filterAll')
              : filter === 'active'
                ? t('umedaWork.timeline.filterActive')
                : t(`umedaWork.state.${filter}`);
            return (
              <Pressable
                key={filter}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setStatusFilter(filter)}
                style={[enlarged ? styles.modalFilterChip : styles.filterChip, active && styles.filterChipActive]}
              >
                <Text style={enlarged ? (active ? styles.modalFilterChipTextActive : styles.modalFilterChipText) : (active ? styles.filterChipTextActive : styles.filterChipText)}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={enlarged ? styles.modalSectionCard : styles.sidebarSection}>
        <Text style={enlarged ? styles.modalSectionTitle : styles.sidebarSectionTitle}>
          {t('umedaWork.timeline.filterActor')}
        </Text>
        <View style={styles.wrapChips}>
          {(['all', 'user', 'agent'] as const).map(actor => {
            const active = actorFilter === actor;
            return (
              <Pressable
                key={actor}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setActorFilter(actor)}
                style={[enlarged ? styles.modalFilterChip : styles.filterChip, active && styles.filterChipActive]}
              >
                <Text style={enlarged ? (active ? styles.modalFilterChipTextActive : styles.modalFilterChipText) : (active ? styles.filterChipTextActive : styles.filterChipText)}>
                  {t(`umedaWork.timeline.actor.${actor}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Compact Legend */}
      <View style={styles.legendSection}>
        <Text style={styles.legendNote}>{t('umedaWork.timeline.legendColorNote')}</Text>
        <View style={styles.legendRow}>
          <View style={styles.legendItem}>
            <View style={styles.eventDotUser} />
            <Text style={styles.legendText}>{t('umedaWork.timeline.actor.user')}</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={styles.eventDotAgent} />
            <Text style={styles.legendText}>{t('umedaWork.timeline.actor.agent')}</Text>
          </View>
        </View>
      </View>
    </ScrollView>
  );

  return (
    <View style={styles.container} testID="work.timeline">
      {/* Single consolidated control bar (2 rows total on phone including main scope tabs) */}
      <View style={isPhone ? styles.phoneToolbar : styles.tabletToolbar}>
        <View style={styles.toolbarGroup}>
          <Pressable
            testID="work.timeline.toggleSidebar"
            accessibilityRole="button"
            accessibilityState={{ selected: sidebarOpen }}
            accessibilityLabel={t(sidebarOpen ? 'umedaWork.timeline.collapseSidebar' : 'umedaWork.timeline.expandSidebar')}
            onPress={() => setSidebarOpen(v => !v)}
            style={[
              isPhone && kind === 'task' ? styles.toolbarIconBtn : styles.toolbarBtn,
              (sidebarOpen || hasActiveFilters) && styles.toolbarBtnActive,
            ]}
          >
            {isPhone ? (
              <Calendar size={iconSize.sm} strokeWidth={iconStroke.regular} color={sidebarOpen || hasActiveFilters ? colors.textPrimary : colors.textSecondary} />
            ) : sidebarOpen ? (
              <PanelLeftClose size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            ) : (
              <PanelLeftOpen size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            )}
            {!(isPhone && kind === 'task') ? (
              <Text style={sidebarOpen ? styles.segLabelActive : styles.segLabel}>
                {isPhone
                  ? t('umedaWork.timeline.calendarButton')
                  : t(sidebarOpen ? 'umedaWork.timeline.collapseSidebar' : 'umedaWork.timeline.expandSidebar')}
              </Text>
            ) : null}
            {isPhone && hasActiveFilters ? <View style={styles.filterActiveDot} /> : null}
          </Pressable>

          {isPhone && kind === 'task' ? (
            <Pressable
              testID="work.timeline.groupPicker"
              accessibilityRole="button"
              accessibilityLabel={t('umedaWork.timeline.viewModeLabel')}
              onPress={openPhoneGroupPicker}
              style={styles.toolbarBtn}
            >
              <Text numberOfLines={1} style={styles.segLabelActive}>
                {t(`umedaWork.timeline.viewMode.${groupMode}`)}
              </Text>
              <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          ) : null}

          {!isPhone && kind === 'task' ? (
            <View style={styles.segmented}>
              {(['grouped', 'projects', 'status'] as const).map(mode => {
                const active = groupMode === mode;
                return (
                  <Pressable
                    key={mode}
                    testID={`work.timeline.groupMode.${mode}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setGroupMode(mode)}
                    style={[styles.segBtn, active && styles.segBtnActive]}
                  >
                    <Text style={active ? styles.segLabelActive : styles.segLabel}>
                      {t(`umedaWork.timeline.viewMode.${mode}`)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>

        <View style={styles.toolbarGroup}>
          <View style={styles.segmented}>
            {(['day', 'week', 'month'] as const).map(value => {
              const active = scale === value;
              return (
                <Pressable
                  key={value}
                  testID={`work.timeline.scale.${value}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onScaleChange(value)}
                  style={[styles.segBtn, active && styles.segBtnActive]}
                >
                  <Text style={active ? styles.segLabelActive : styles.segLabel}>
                    {t(`umedaWork.timeline.scale.${value}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            testID="work.timeline.today"
            accessibilityRole="button"
            onPress={() => {
              setSelectedCalendarDay(todayStart);
              scrollToMs(now, true);
            }}
            style={styles.todayBtn}
          >
            <Text style={styles.todayBtnText}>{t('umedaWork.timeline.today')}</Text>
          </Pressable>
        </View>
      </View>

      {timeline?.truncated ? (
        <Text style={styles.truncatedNote}>{t('umedaWork.timeline.truncated')}</Text>
      ) : null}

      {/* Phone Calendar & Filter Modal Sheet (single scroll surface, enlarged readable calendar) */}
      {isPhone ? (
        <Modal
          visible={sidebarOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setSidebarOpen(false)}
        >
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalHeaderTitle}>{t('umedaWork.timeline.sidebarLabel')}</Text>
              <View style={styles.modalHeaderActions}>
                {hasActiveFilters ? (
                  <Pressable accessibilityRole="button" onPress={resetAllFilters} style={styles.modalResetBtn}>
                    <Text style={styles.sidebarClearText}>{t('umedaWork.timeline.resetFilters')}</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  testID="work.timeline.closeSidebarModal"
                  accessibilityRole="button"
                  accessibilityLabel={t('umedaWork.close')}
                  onPress={() => setSidebarOpen(false)}
                  style={styles.modalCloseBtn}
                >
                  <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                </Pressable>
              </View>
            </View>
            {renderCalendarAndFiltersContent(true)}
          </View>
        </Modal>
      ) : null}

      {/* Android / fallback Grouping Picker Modal */}
      {isPhone && groupPickerOpen ? (
        <Modal
          visible={groupPickerOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setGroupPickerOpen(false)}
        >
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalHeaderTitle}>{t('umedaWork.timeline.viewModeLabel')}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaWork.close')}
                onPress={() => setGroupPickerOpen(false)}
                style={styles.modalCloseBtn}
              >
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <View style={styles.sheetOptionList}>
              {(['grouped', 'projects', 'status'] as const).map(mode => {
                const active = groupMode === mode;
                return (
                  <Pressable
                    key={mode}
                    testID={`work.timeline.groupMode.${mode}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setGroupMode(mode);
                      setGroupPickerOpen(false);
                    }}
                    style={[styles.sheetOptionRow, active && styles.sheetOptionRowActive]}
                  >
                    <Text style={active ? styles.sheetOptionTextActive : styles.sheetOptionText}>
                      {t(`umedaWork.timeline.viewMode.${mode}`)}
                    </Text>
                    {active ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </Modal>
      ) : null}

      {/* Main workspace body: [Docked/Toggleable Sidebar on iPad] + [Timeline Grid] */}
      <View style={styles.bodySplit}>
        {!isPhone && sidebarOpen ? renderCalendarAndFiltersContent(false) : null}

        <View style={styles.trackPane}>
          {rows.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyTitle}>{t('umedaWork.timeline.emptyFiltered')}</Text>
              <Text style={styles.emptyHint}>{t('umedaWork.timeline.emptyFilteredHint')}</Text>
              {hasActiveFilters ? (
                <Pressable accessibilityRole="button" onPress={resetAllFilters} style={styles.resetBtn}>
                  <Text style={styles.resetBtnText}>{t('umedaWork.timeline.resetFilters')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : isPhone ? (
            /* True 90°-rotated Vertical Gantt Chart:
             * Y-axis (vertical scroll) = continuous time rail (past → today → future)
             * X-axis (side-by-side columns with pinned top headers) = project/task swimlanes with vertical bars */
            <View style={styles.vGanttRoot} testID="work.timeline.vertical">
              {/* Pinned top lane header bar synchronized horizontally with the swimlane canvas */}
              <View style={[styles.vPinnedHeaderRow, { height: cornerHeaderHeight }]}>
                <View style={[styles.vCornerCell, { width: VERTICAL_TIME_RAIL_WIDTH, height: cornerHeaderHeight }]}>
                  <Text numberOfLines={1} style={styles.vCornerMonth}>
                    {`${new Date(now).getMonth() + 1}月`}
                  </Text>
                  <Text numberOfLines={1} style={styles.vCornerKind}>
                    {t(`umedaWork.tabs.${kind}`)}
                  </Text>
                </View>

                <ScrollView
                  ref={verticalHeaderScrollRef}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  scrollEventThrottle={16}
                  onScroll={syncLanesFromHeader}
                  style={styles.vHeaderScroll}
                >
                  <View style={{ width: verticalCanvasWidth }}>
                    {showVerticalGroupBand ? (
                      <View style={styles.vGroupBandRow}>
                        {verticalGroupBands.map(band => {
                          const bandColor = resolveWorkProjectColor(colors, band.paletteSlot);
                          return (
                            <View
                              key={band.key}
                              style={[styles.vGroupBandCell, { width: band.laneCount * verticalLaneWidth }]}
                            >
                              <View style={[styles.vGroupBandSwatch, { backgroundColor: bandColor }]} />
                              <Text numberOfLines={1} style={styles.vGroupBandText}>{band.title}</Text>
                            </View>
                          );
                        })}
                      </View>
                    ) : null}

                    <View style={styles.vLaneHeadersRow}>
                      {verticalSwimlanes.map(lane => {
                        const { item } = lane;
                        const active = item.id === inspectedId || item.id === selectedId;
                        const accent = item.status === 'cancelled'
                          ? colors.workProjectNeutral
                          : resolveWorkProjectColor(colors, lane.paletteSlot);
                        const statusColor = resolveWorkStatusColor(colors, item.status);
                        return (
                          <Pressable
                            key={`lh:${lane.key}`}
                            testID={`work.timeline.laneHeader.${item.id}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setInspectedId(item.id)}
                            style={[
                              styles.vLaneHeaderCell,
                              { width: verticalLaneWidth },
                              active && styles.itemRowSelected,
                            ]}
                          >
                            {!showVerticalGroupBand ? (
                              <View style={[styles.vLaneTopAccent, { backgroundColor: accent }]} />
                            ) : null}
                            <View style={styles.vLaneHeaderContent}>
                              <View style={[styles.rowStatusDot, { backgroundColor: statusColor }]} />
                              <Text
                                numberOfLines={2}
                                style={item.status === 'done' ? styles.vLaneTitleDone : styles.vLaneTitle}
                              >
                                {item.title}
                              </Text>
                            </View>
                            {active ? <View style={styles.vLaneSelectedUnderline} /> : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                </ScrollView>
              </View>

              {/* Single unified vertical scroll surface: Left fixed time rail + Right swimlane bars canvas */}
              <ScrollView
                ref={verticalScrollRef}
                style={styles.verticalScroll}
                contentContainerStyle={styles.vGanttVerticalContent}
                showsVerticalScrollIndicator
              >
                <View style={[styles.vGanttBodyRow, { height: trackHeight }]}>
                  {/* Fixed Left Vertical Time Axis */}
                  <View style={[styles.vTimeRail, { width: VERTICAL_TIME_RAIL_WIDTH, height: trackHeight }]}>
                    {verticalAxisTicks.map(tick => (
                      <View
                        key={`vt:${tick.key}`}
                        style={[
                          styles.vTimeTickCell,
                          { top: tick.y, height: tick.height },
                          tick.isWeekend && styles.weekendTint,
                          tick.isToday && styles.todayHeaderCell,
                        ]}
                      >
                        {tick.monthTag ? (
                          <Text numberOfLines={1} style={styles.vTickMonthTag}>{tick.monthTag}</Text>
                        ) : null}
                        <View style={styles.vTickDateRow}>
                          <Text style={tick.isToday ? styles.dayNumToday : styles.dayNumText}>{tick.dayNum}</Text>
                          {tick.weekday ? <Text style={styles.weekdayText}>{tick.weekday}</Text> : null}
                        </View>
                      </View>
                    ))}
                    <View
                      pointerEvents="none"
                      style={[styles.vTodayPill, { top: Math.max(2, todayY - 10) }]}
                    >
                      <Text style={styles.vTodayPillText}>{t('umedaWork.timeline.today')}</Text>
                    </View>
                  </View>

                  {/* Horizontally scrollable vertical swimlane columns */}
                  <ScrollView
                    ref={verticalLanesScrollRef}
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    scrollEventThrottle={16}
                    onScroll={syncHeaderFromLanes}
                    style={styles.trackScroll}
                  >
                    <View style={[styles.vLanesCanvas, { width: verticalCanvasWidth, height: trackHeight }]}>
                      {/* Background horizontal time grid lines & weekend tint bands */}
                      {verticalAxisTicks.map(tick => (
                        <View
                          key={`vg:${tick.key}`}
                          pointerEvents="none"
                          style={[
                            styles.vGridRow,
                            { top: tick.y, height: tick.height },
                            tick.isWeekend && styles.weekendColumn,
                          ]}
                        />
                      ))}

                      {/* Parallel vertical swimlane columns */}
                      <View style={[styles.vLanesColumnsRow, { height: trackHeight }]}>
                        {verticalSwimlanes.map(lane => {
                          const { item } = lane;
                          const active = item.id === inspectedId || item.id === selectedId;
                          const barColor = item.status === 'cancelled'
                            ? colors.workProjectNeutral
                            : resolveWorkProjectColor(colors, lane.paletteSlot);
                          const barStart = item.created_at;
                          const barEnd = isOpenWorkStatus(item.status)
                            ? Math.max(now, item.updated_at)
                            : Math.max(item.created_at, item.updated_at);
                          const top = toY(barStart);
                          const bottom = toY(barEnd);
                          const barHeight = Math.max(10, bottom - top);
                          const sameDayDone = item.status === 'done' && startOfDay(barStart) === startOfDay(barEnd);
                          const barLeft = Math.round((verticalLaneWidth - VERTICAL_BAR_WIDTH) / 2);

                          return (
                            <Pressable
                              key={`lc:${lane.key}`}
                              testID={`work.timeline.item.${item.id}`}
                              accessibilityRole="button"
                              accessibilityState={{ selected: active }}
                              accessibilityLabel={item.title}
                              onPress={() => setInspectedId(item.id)}
                              style={[
                                styles.vLaneColumn,
                                { width: verticalLaneWidth, height: trackHeight },
                                active && styles.itemRowSelected,
                              ]}
                            >
                              {sameDayDone ? (
                                <View
                                  style={[
                                    styles.vDoneDiamond,
                                    {
                                      top: Math.max(0, top - 6),
                                      left: Math.round((verticalLaneWidth - 12) / 2),
                                      backgroundColor: barColor,
                                    },
                                  ]}
                                />
                              ) : item.status === 'cancelled' ? (
                                <View
                                  style={[
                                    styles.vCancelledBar,
                                    {
                                      top,
                                      height: barHeight,
                                      left: Math.round((verticalLaneWidth - 2) / 2),
                                      backgroundColor: barColor,
                                    },
                                  ]}
                                />
                              ) : item.status === 'blocked' ? (
                                <View
                                  style={[
                                    styles.vBlockedBar,
                                    { top, height: barHeight, left: barLeft, borderColor: barColor },
                                  ]}
                                />
                              ) : item.status === 'todo' ? (
                                <View
                                  style={[
                                    styles.vTodoBar,
                                    { top, height: barHeight, left: barLeft, borderColor: barColor },
                                  ]}
                                />
                              ) : (
                                <View
                                  style={[
                                    styles.vSolidBar,
                                    { top, height: barHeight, left: barLeft, backgroundColor: barColor },
                                  ]}
                                />
                              )}

                              {lane.events.map(event => {
                                const dotY = Math.max(0, toY(event.created_at) - 4);
                                const isUser = event.actor === 'user';
                                return (
                                  <View
                                    key={`${event.sequence}:${event.created_at}`}
                                    pointerEvents="none"
                                    style={[
                                      styles.vEventDot,
                                      isUser ? styles.eventDotUser : styles.eventDotAgent,
                                      { top: dotY, left: Math.round((verticalLaneWidth - 8) / 2) },
                                    ]}
                                  />
                                );
                              })}
                            </Pressable>
                          );
                        })}
                      </View>

                      {/* Full-width horizontal Today marker line */}
                      <View pointerEvents="none" style={[styles.vTodayLine, { top: todayY }]} />
                    </View>
                  </ScrollView>
                </View>
              </ScrollView>
            </View>
          ) : (
            <ScrollView style={styles.verticalScroll} contentContainerStyle={styles.verticalContent}>
              <View style={styles.grid}>
                {/* Middle fixed title column */}
                <View style={[styles.labelCol, { width: labelWidth }]}>
                  <View style={styles.axisHeaderCell}>
                    <Text numberOfLines={1} style={styles.axisHeaderTitle}>{t(`umedaWork.tabs.${kind}`)}</Text>
                    <Text numberOfLines={1} style={styles.axisMeta}>{t('umedaWork.timeline.description')}</Text>
                  </View>
                  {rows.map(row => {
                    if (row.rowType === 'header') {
                      const accent = resolveWorkProjectColor(colors, row.paletteSlot);
                      return (
                        <Pressable
                          key={row.key}
                          accessibilityRole="button"
                          onPress={() => toggleGroup(row.groupKey)}
                          style={styles.groupLabelRow}
                        >
                          <View style={[styles.groupBar, { backgroundColor: accent }]} />
                          {row.collapsed
                            ? <ChevronRight size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                            : <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />}
                          <Text numberOfLines={1} style={styles.groupLabelText}>{row.headerTitle}</Text>
                          {row.headerCount !== undefined ? (
                            <Text style={styles.groupCountText}>{String(row.headerCount)}</Text>
                          ) : null}
                        </Pressable>
                      );
                    }
                    const item = row.item!;
                    const active = item.id === inspectedId || item.id === selectedId;
                    const statusDot = resolveWorkStatusColor(colors, item.status);
                    return (
                      <Pressable
                        key={row.key}
                        testID={`work.timeline.item.${item.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        onPress={() => setInspectedId(item.id)}
                        style={[styles.itemLabelRow, active && styles.itemRowSelected]}
                      >
                        {active ? <View style={styles.itemSelectedBar} /> : null}
                        <View style={[styles.rowStatusDot, { backgroundColor: statusDot }]} />
                        <Text numberOfLines={1} style={item.status === 'done' ? styles.itemLabelDone : styles.itemLabelText}>
                          {item.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {/* Right horizontally scrollable dual-row calendar track */}
                <ScrollView ref={trackScrollRef} horizontal showsHorizontalScrollIndicator style={styles.trackScroll}>
                  <View style={[styles.trackCanvas, { width: trackWidth }]}>
                    {/* Dual-row date/weekday header */}
                    <View style={styles.axisTrackHeader}>
                      <View style={styles.monthHeaderRow}>
                        {monthSpans.map(month => (
                          <Text key={month.key} style={[styles.monthLabel, { left: month.x + 6 }]}>
                            {month.label}
                          </Text>
                        ))}
                        <View style={[styles.todayPill, { left: Math.max(4, todayX - 18) }]}>
                          <Text style={styles.todayPillText}>{t('umedaWork.timeline.today')}</Text>
                        </View>
                      </View>
                      <View style={styles.dayHeaderRow}>
                        {axisColumns.map(col => (
                          <View
                            key={col.key}
                            style={[
                              styles.dayHeaderCell,
                              { left: col.x, width: col.width },
                              col.isWeekend && styles.weekendTint,
                              col.isToday && styles.todayHeaderCell,
                            ]}
                          >
                            <Text style={col.isToday ? styles.dayNumToday : styles.dayNumText}>{col.dayNum}</Text>
                            {col.weekday ? <Text style={styles.weekdayText}>{col.weekday}</Text> : null}
                          </View>
                        ))}
                      </View>
                    </View>

                    {/* Background weekend columns, vertical grid lines & Today line */}
                    {axisColumns.map(col => (
                      <View
                        key={`g:${col.key}`}
                        pointerEvents="none"
                        style={[
                          styles.gridColumn,
                          { left: col.x, width: col.width },
                          col.isWeekend && styles.weekendColumn,
                        ]}
                      />
                    ))}
                    <View pointerEvents="none" style={[styles.todayLine, { left: todayX }]} />

                    {/* Track rows */}
                    {rows.map(row => {
                      if (row.rowType === 'header') {
                        const accent = resolveWorkProjectColor(colors, row.paletteSlot);
                        const hasSpan = row.headerStartMs !== undefined && row.headerEndMs !== undefined;
                        const spanLeft = hasSpan ? toX(row.headerStartMs!) : 0;
                        const spanWidth = hasSpan ? Math.max(8, toX(row.headerEndMs!) - spanLeft) : 0;
                        return (
                          <View key={row.key} style={styles.groupTrackRow}>
                            {hasSpan ? (
                              <View style={[styles.groupSpanBar, { left: spanLeft, width: spanWidth, backgroundColor: accent }]} />
                            ) : null}
                          </View>
                        );
                      }

                      const item = row.item!;
                      const active = item.id === inspectedId || item.id === selectedId;
                      const barColor = item.status === 'cancelled'
                        ? colors.workProjectNeutral
                        : resolveWorkProjectColor(colors, row.paletteSlot);
                      const barStart = item.created_at;
                      const barEnd = isOpenWorkStatus(item.status)
                        ? Math.max(now, item.updated_at)
                        : Math.max(item.created_at, item.updated_at);
                      const left = toX(barStart);
                      const right = toX(barEnd);
                      const barWidth = Math.max(6, right - left);
                      const sameDayDone = item.status === 'done' && startOfDay(barStart) === startOfDay(barEnd);

                      return (
                        <Pressable
                          key={row.key}
                          accessibilityRole="button"
                          onPress={() => setInspectedId(item.id)}
                          style={[styles.itemTrackRow, active && styles.itemRowSelected]}
                        >
                          {sameDayDone ? (
                            <View style={[styles.doneDiamond, { left: Math.max(0, left - 5), backgroundColor: barColor }]} />
                          ) : item.status === 'cancelled' ? (
                            <View style={[styles.cancelledBar, { left, width: barWidth, backgroundColor: barColor }]} />
                          ) : item.status === 'blocked' ? (
                            <View style={[styles.blockedBar, { left, width: barWidth, borderColor: barColor }]} />
                          ) : item.status === 'todo' ? (
                            <View style={[styles.todoBar, { left, width: barWidth, borderColor: barColor }]} />
                          ) : (
                            <View style={[styles.solidBar, { left, width: barWidth, backgroundColor: barColor }]} />
                          )}

                          {(row.events ?? []).map(event => {
                            const dotX = Math.max(0, toX(event.created_at) - 3);
                            const isUser = event.actor === 'user';
                            return (
                              <View
                                key={`${event.sequence}:${event.created_at}`}
                                pointerEvents="none"
                                style={[
                                  styles.eventDot,
                                  isUser ? styles.eventDotUser : styles.eventDotAgent,
                                  { left: dotX },
                                ]}
                              />
                            );
                          })}
                        </Pressable>
                      );
                    })}
                  </View>
                </ScrollView>
              </View>
            </ScrollView>
          )}

          {/* Tap-to-inspect preview card/banner */}
          {inspectedItem ? (
            <View
              testID="work.timeline.inspector"
              style={isPhone ? styles.phoneInspector : styles.tabletInspector}
            >
              <View style={styles.inspectorMain}>
                <View style={styles.inspectorTitleRow}>
                  <View style={[styles.rowStatusDot, { backgroundColor: resolveWorkStatusColor(colors, inspectedItem.status) }]} />
                  <Text numberOfLines={1} style={styles.inspectorTitle}>{inspectedItem.title}</Text>
                </View>
                <Text numberOfLines={1} style={styles.inspectorMeta}>
                  {`${t(`umedaWork.state.${inspectedItem.status}`)} · ${formatShortDate(inspectedItem.created_at)} → ${isOpenWorkStatus(inspectedItem.status) ? t('umedaWork.timeline.today') : formatShortDate(inspectedItem.updated_at)} · ${t('umedaWork.timeline.hoverRecords', { count: inspectedEvents.length })}`}
                </Text>
                {latestEvent ? (
                  <Text numberOfLines={1} style={styles.inspectorEvent}>
                    {`${formatRecordTimestamp(latestEvent.created_at)} · ${latestEvent.actor === 'user' ? t('umedaWork.timeline.actor.user') : (latestEvent.agent_kind ?? t('umedaWork.timeline.actor.agent'))}${latestEvent.summary ? ` · ${latestEvent.summary}` : ''}`}
                  </Text>
                ) : null}
              </View>
              <View style={styles.inspectorActions}>
                <Pressable
                  testID="work.timeline.openDetail"
                  accessibilityRole="button"
                  onPress={() => onOpenDetail(inspectedItem.id)}
                  style={styles.inspectorPrimaryBtn}
                >
                  <Text style={styles.inspectorPrimaryBtnText}>{t('umedaWork.details')}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('umedaWork.close')}
                  onPress={() => setInspectedId(null)}
                  style={styles.inspectorCloseBtn}
                >
                  <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  tabletToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
    flexWrap: 'wrap',
  },
  phoneToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  toolbarGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  toolbarBtn: {
    minHeight: 34,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  toolbarIconBtn: {
    minWidth: 36,
    minHeight: 34,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  toolbarBtnActive: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderStrong,
  },
  filterActiveDot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.activeGlyph,
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  segBtn: {
    minHeight: 30,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segLabel: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  segLabelActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  todayBtn: {
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayBtnText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  truncatedNote: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },

  /* Phone Calendar & Filter Modal Sheet */
  modalRoot: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  modalHeaderTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  modalResetBtn: {
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
  },
  modalCloseBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceChip,
  },
  modalScroll: {
    flex: 1,
  },
  modalSidebarContent: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: spacing.xxl,
  },
  modalSectionCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  modalSectionTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  modalCalendarMonthTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  modalCalendarNavBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceChip,
  },
  modalCalendarWeekText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  modalCalendarDayCell: {
    width: '14.285%',
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    paddingVertical: spacing.xs,
  },
  modalCalendarDayText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  modalCalendarDayTextToday: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  modalCalendarDayTextMuted: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  modalCalendarDayTextSelected: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.ctaText,
    fontFamily: monoFont,
  },
  modalCalendarDotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    height: 6,
    marginTop: 2,
  },
  modalCalendarEventDot: {
    width: 5,
    height: 5,
    borderRadius: radius.pill,
  },
  modalProjectFilterRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
  },
  modalProjectSwatch: {
    width: 10,
    height: 10,
    borderRadius: radius.micro,
    flexShrink: 0,
  },
  modalProjectFilterTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  modalProjectFilterTitleActive: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  modalProjectFilterMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  modalFilterChip: {
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalFilterChipText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  modalFilterChipTextActive: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  sheetOptionList: {
    padding: spacing.lg,
    gap: spacing.xs,
  },
  sheetOptionRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    borderRadius: radius.container,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sheetOptionRowActive: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderStrong,
  },
  sheetOptionText: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  sheetOptionTextActive: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },

  /* Body split: docked sidebar on iPad + track pane */
  bodySplit: { flex: 1, flexDirection: 'row', minHeight: 0 },
  dockedSidebar: {
    width: 236,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    backgroundColor: colors.surface,
  },
  sidebarContent: {
    padding: spacing.md,
    gap: spacing.lg,
  },
  sidebarSection: {
    gap: spacing.xs,
  },
  sidebarSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sidebarSectionTitle: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  sidebarClearText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },

  /* iPad Mini calendar */
  calendarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  calendarMonthTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  calendarNavGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  calendarNavBtn: {
    width: 28,
    height: 28,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceChip,
  },
  calendarWeekRow: {
    flexDirection: 'row',
  },
  calendarWeekCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 2,
  },
  calendarWeekText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  calendarGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  calendarDayCell: {
    width: '14.285%',
    minHeight: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    paddingVertical: 2,
  },
  calendarDayToday: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  calendarDaySelected: {
    backgroundColor: colors.cta,
  },
  calendarDayText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  calendarDayTextToday: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  calendarDayTextMuted: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  calendarDayTextSelected: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.ctaText,
    fontFamily: monoFont,
  },
  calendarDotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    height: 4,
    marginTop: 1,
  },
  calendarEventDot: {
    width: 3,
    height: 3,
    borderRadius: radius.pill,
  },

  /* Project color filter list */
  projectFilterList: { gap: 4 },
  projectFilterRow: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.control,
  },
  projectFilterRowActive: {
    backgroundColor: colors.surfaceChip,
  },
  projectSwatch: {
    width: 8,
    height: 8,
    borderRadius: radius.micro,
    flexShrink: 0,
  },
  projectFilterTitle: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  projectFilterTitleActive: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  projectFilterMeta: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },

  /* Filter chips inside sidebar */
  wrapChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  filterChip: {
    minHeight: 28,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipActive: {
    backgroundColor: colors.cta,
    borderColor: colors.cta,
  },
  filterChipText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  filterChipTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },

  /* Legend */
  legendSection: {
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.xs,
  },
  legendNote: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  legendText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },

  /* Track pane */
  trackPane: { flex: 1, minWidth: 0, position: 'relative' },
  verticalScroll: { flex: 1 },
  verticalContent: { paddingBottom: 96 },

  /* Phone 90°-Rotated Vertical Gantt Chart */
  vGanttRoot: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.surface,
  },
  vPinnedHeaderRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  vCornerCell: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    backgroundColor: colors.surface,
    gap: 2,
  },
  vCornerMonth: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  vCornerKind: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  vHeaderScroll: {
    flex: 1,
  },
  vGroupBandRow: {
    height: VERTICAL_GROUP_BAND_HEIGHT,
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surfaceChip,
  },
  vGroupBandCell: {
    height: VERTICAL_GROUP_BAND_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  vGroupBandSwatch: {
    width: 3,
    height: 12,
    borderRadius: radius.micro,
    flexShrink: 0,
  },
  vGroupBandText: {
    flex: 1,
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  vLaneHeadersRow: {
    height: VERTICAL_LANE_HEADER_HEIGHT,
    flexDirection: 'row',
  },
  vLaneHeaderCell: {
    height: VERTICAL_LANE_HEADER_HEIGHT,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xs,
    justifyContent: 'center',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    position: 'relative',
  },
  vLaneTopAccent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
  },
  vLaneHeaderContent: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 4,
  },
  vLaneTitle: {
    flex: 1,
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  vLaneTitleDone: {
    flex: 1,
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    textDecorationLine: 'line-through',
  },
  vLaneSelectedUnderline: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2,
    backgroundColor: colors.cta,
  },
  vGanttVerticalContent: {
    paddingBottom: 96,
  },
  vGanttBodyRow: {
    flexDirection: 'row',
  },
  vTimeRail: {
    position: 'relative',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    backgroundColor: colors.surface,
  },
  vTimeTickCell: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  vTickMonthTag: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    fontFamily: monoFont,
  },
  vTickDateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  vTodayPill: {
    position: 'absolute',
    left: 4,
    right: 4,
    paddingVertical: 1,
    borderRadius: radius.micro,
    backgroundColor: colors.activeGlyph,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  vTodayPillText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.semibold,
    color: colors.ctaText,
  },
  vLanesCanvas: {
    position: 'relative',
    backgroundColor: colors.surfaceElevated,
  },
  vGridRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    opacity: 0.45,
  },
  vLanesColumnsRow: {
    flexDirection: 'row',
  },
  vLaneColumn: {
    position: 'relative',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  vSolidBar: {
    position: 'absolute',
    width: VERTICAL_BAR_WIDTH,
    borderRadius: radius.micro,
  },
  vTodoBar: {
    position: 'absolute',
    width: VERTICAL_BAR_WIDTH,
    borderRadius: radius.micro,
    borderWidth: 1.5,
    backgroundColor: colors.surfaceElevated,
  },
  vBlockedBar: {
    position: 'absolute',
    width: VERTICAL_BAR_WIDTH,
    borderRadius: radius.micro,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    backgroundColor: colors.surfaceElevated,
  },
  vCancelledBar: {
    position: 'absolute',
    width: 2,
  },
  vDoneDiamond: {
    position: 'absolute',
    width: 12,
    height: 12,
    transform: [{ rotate: '45deg' }],
  },
  vEventDot: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderRadius: radius.pill,
  },
  vTodayLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 1.5,
    backgroundColor: colors.activeGlyph,
  },

  /* Desktop / iPad Horizontal Gantt Grid */
  grid: { flexDirection: 'row' },
  labelCol: {
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    backgroundColor: colors.surface,
  },
  axisHeaderCell: {
    height: AXIS_HEADER_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  axisHeaderTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  axisMeta: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  groupLabelRow: {
    height: GROUP_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.surfaceChip,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  groupBar: {
    width: 3,
    height: 14,
    borderRadius: radius.micro,
  },
  groupLabelText: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  groupCountText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  itemLabelRow: {
    height: ITEM_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    position: 'relative',
  },
  itemSelectedBar: {
    position: 'absolute',
    left: 0,
    top: 4,
    bottom: 4,
    width: 2,
    backgroundColor: colors.cta,
  },
  rowStatusDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    flexShrink: 0,
    marginTop: 4,
  },
  itemRowSelected: {
    backgroundColor: colors.surfaceChip,
  },
  itemLabelText: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  itemLabelDone: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    textDecorationLine: 'line-through',
  },

  /* Right dual-row scrollable track (iPad) */
  trackScroll: { flex: 1 },
  trackCanvas: { position: 'relative', backgroundColor: colors.surfaceElevated },
  axisTrackHeader: {
    height: AXIS_HEADER_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  monthHeaderRow: {
    height: 24,
    position: 'relative',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  monthLabel: {
    position: 'absolute',
    top: 4,
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    fontFamily: monoFont,
  },
  dayHeaderRow: {
    height: 32,
    position: 'relative',
  },
  dayHeaderCell: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  weekendTint: {
    backgroundColor: colors.surfaceListRow,
  },
  todayHeaderCell: {
    backgroundColor: colors.surfaceChip,
  },
  dayNumText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
    fontFamily: monoFont,
  },
  dayNumToday: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  weekdayText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  todayPill: {
    position: 'absolute',
    top: 3,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.micro,
    backgroundColor: colors.cta,
  },
  todayPillText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  gridColumn: {
    position: 'absolute',
    top: AXIS_HEADER_HEIGHT,
    bottom: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    opacity: 0.45,
  },
  weekendColumn: {
    backgroundColor: colors.surfaceListRow,
  },
  todayLine: {
    position: 'absolute',
    top: AXIS_HEADER_HEIGHT,
    bottom: 0,
    width: 1.5,
    backgroundColor: colors.borderStrong,
  },
  groupTrackRow: {
    height: GROUP_ROW_HEIGHT,
    position: 'relative',
    justifyContent: 'center',
    backgroundColor: colors.surfaceChip,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  groupSpanBar: {
    position: 'absolute',
    height: 4,
    opacity: 0.55,
    borderRadius: radius.micro,
  },
  itemTrackRow: {
    height: ITEM_ROW_HEIGHT,
    position: 'relative',
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  solidBar: {
    position: 'absolute',
    height: 8,
  },
  todoBar: {
    position: 'absolute',
    height: 8,
    borderWidth: 1,
    backgroundColor: colors.surfaceElevated,
  },
  blockedBar: {
    position: 'absolute',
    height: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    backgroundColor: colors.surfaceElevated,
  },
  cancelledBar: {
    position: 'absolute',
    height: 1,
  },
  doneDiamond: {
    position: 'absolute',
    width: 10,
    height: 10,
    transform: [{ rotate: '45deg' }],
  },
  eventDot: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  eventDotUser: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.textPrimary,
  },
  eventDotAgent: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.surface,
  },

  /* Tap-to-inspect preview card/banner */
  phoneInspector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderStrong,
    backgroundColor: colors.surfaceElevated,
  },
  tabletInspector: {
    position: 'absolute',
    right: spacing.lg,
    bottom: spacing.lg,
    maxWidth: 440,
    minWidth: 300,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceElevated,
  },
  inspectorMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  inspectorTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  inspectorTitle: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  inspectorMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  inspectorEvent: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  inspectorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  inspectorPrimaryBtn: {
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inspectorPrimaryBtnText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  inspectorCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceChip,
  },

  /* Empty state */
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  emptyHint: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  resetBtn: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetBtnText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
});
