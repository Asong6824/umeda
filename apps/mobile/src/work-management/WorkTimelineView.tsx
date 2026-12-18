import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react-native';
import type { WorkItemKind, WorkItemStatus, WorkTimeline, WorkTimelineEvent, WorkTimelineItem } from '@cindy/maker-shared/work-management';
import { Text } from '@/components/AppText';
import type { WorkViewportTier } from '@/navigation/primaryNavigationLayout';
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
const FUTURE_DAYS: Record<MobileTimelineScale, number> = { day: 10, week: 21, month: 60 };
const MAX_TRACK_WIDTH = 4400;
const MIN_TRACK_WIDTH = 480;
const AXIS_HEADER_HEIGHT = 56;
const GROUP_ROW_HEIGHT = 36;
const ITEM_ROW_HEIGHT = 40;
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
  const { colors } = useTheme();
  const trackScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const isPhone = tier === 'phone';
  const [sidebarOpen, setSidebarOpen] = useState(sidebarDocked);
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
  }, [sidebarDocked]);

  useEffect(() => {
    if (selectedId) setInspectedId(selectedId);
  }, [selectedId]);

  const {
    rows,
    startMs,
    endMs,
    trackWidth,
    axisColumns,
    monthSpans,
    todayX,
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
          headerTitle: projectTitles.get(pid) ?? pid,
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
      }
      if (ungrouped.length) {
        const isCollapsed = collapsed.__ungrouped__ === true;
        builtRows.push({
          key: 'h:__ungrouped__',
          rowType: 'header',
          groupKey: '__ungrouped__',
          headerTitle: t('umedaWork.timeline.ungrouped'),
          headerCount: ungrouped.length,
          collapsed: isCollapsed,
          paletteSlot: 'neutral',
        });
        if (!isCollapsed) {
          for (const item of ungrouped) {
            builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: 'neutral', events: evMap.get(item.id) ?? [] });
          }
        }
      }
    } else if (kind === 'task' && groupMode === 'status') {
      for (const status of STATUS_ORDER) {
        const list = filtered.filter(item => item.status === status);
        if (!list.length) continue;
        const gKey = `status:${status}`;
        const isCollapsed = collapsed[gKey] === true;
        builtRows.push({
          key: `h:${gKey}`,
          rowType: 'header',
          groupKey: gKey,
          headerTitle: t(`umedaWork.state.${status}`),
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
      }
    } else {
      for (const item of filtered) {
        const slot = item.kind === 'project'
          ? workProjectPaletteSlot(item.id, projectSlotMap)
          : item.kind === 'goal'
            ? workProjectPaletteSlot(item.id, goalSlotMap)
            : workProjectPaletteSlot(item.project_ids[0], projectSlotMap);
        builtRows.push({ key: item.id, rowType: 'item', item, paletteSlot: slot, events: evMap.get(item.id) ?? [] });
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
    const ratio = (ms: number) => Math.max(0, Math.min(1, (ms - start) / Math.max(DAY_MS, end - start)));

    const stepDays = scale === 'day' ? 1 : scale === 'week' ? 2 : 14;
    const colWidth = Math.max(24, Math.round((stepDays / totalDays) * width));
    const columns: AxisColumn[] = [];
    const months: MonthSpan[] = [];
    let lastMonthKey = '';
    for (let tMs = start; tMs <= end; tMs += stepDays * DAY_MS) {
      const d = new Date(tMs);
      const x = Math.round(ratio(tMs) * width);
      const mKey = `${d.getFullYear()}-${d.getMonth()}`;
      if (mKey !== lastMonthKey) {
        lastMonthKey = mKey;
        months.push({ key: mKey, x, label: formatMonthLabel(d.getFullYear(), d.getMonth()) });
      }
      const dow = d.getDay();
      columns.push({
        key: String(tMs),
        x,
        width: colWidth,
        dayNum: scale === 'month' ? `${d.getMonth() + 1}/${d.getDate()}` : String(d.getDate()),
        weekday: scale === 'month' ? '' : WEEKDAY_LABELS[dow],
        isWeekend: scale !== 'month' && (dow === 0 || dow === 6),
        isToday: startOfDay(tMs) === todayStart,
      });
    }

    return {
      rows: builtRows,
      startMs: start,
      endMs: end,
      trackWidth: width,
      axisColumns: columns,
      monthSpans: months,
      todayX: Math.round(ratio(now) * width),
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

  const scrollToMs = (ms: number, animated: boolean) => {
    const targetX = Math.max(0, toX(ms) - (isPhone ? 120 : 220));
    trackScrollRef.current?.scrollTo({ x: targetX, animated });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      trackScrollRef.current?.scrollTo({ x: Math.max(0, todayX - (isPhone ? 120 : 220)), animated: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [scale, kind, todayX, isPhone]);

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

  const hasActiveFilters = statusFilter !== 'all' || actorFilter !== 'all' || selectedProjectIds.length > 0;
  const inspectedItem = inspectedId ? itemById.get(inspectedId) ?? null : null;
  const inspectedEvents = inspectedItem ? (eventsByItem.get(inspectedItem.id) ?? []) : [];
  const latestEvent = inspectedEvents.length > 0
    ? [...inspectedEvents].sort((a, b) => b.created_at - a.created_at || b.sequence - a.sequence)[0]
    : null;

  if (loading && !timeline) {
    return (
      <View style={styles.emptyWrap}>
        <ActivityIndicator color={colors.textSecondary} />
      </View>
    );
  }

  const sidebarPanel = (
    <ScrollView
      testID="work.timeline.sidebar"
      style={isPhone ? styles.phoneSidebarDrawer : styles.dockedSidebar}
      contentContainerStyle={styles.sidebarContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Sunday-first Mini Calendar */}
      <View style={styles.sidebarSection}>
        <View style={styles.calendarHeader}>
          <Text style={styles.calendarMonthTitle}>
            {formatMonthLabel(calendarCursor.year, calendarCursor.month)}
          </Text>
          <View style={styles.calendarNavGroup}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaWork.timeline.prevMonth')}
              onPress={() => shiftMonth(-1)}
              style={styles.calendarNavBtn}
            >
              <ChevronLeft size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaWork.timeline.nextMonth')}
              onPress={() => shiftMonth(1)}
              style={styles.calendarNavBtn}
            >
              <ChevronRight size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>

        <View style={styles.calendarWeekRow}>
          {WEEKDAY_LABELS.map(day => (
            <View key={day} style={styles.calendarWeekCell}>
              <Text style={styles.calendarWeekText}>{day}</Text>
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
                  styles.calendarDayCell,
                  cell.isToday && !isSelected && styles.calendarDayToday,
                  isSelected && styles.calendarDaySelected,
                ]}
              >
                <Text
                  style={
                    isSelected
                      ? styles.calendarDayTextSelected
                      : cell.inMonth
                        ? cell.isToday
                          ? styles.calendarDayTextToday
                          : styles.calendarDayText
                        : styles.calendarDayTextMuted
                  }
                >
                  {String(cell.dayNum)}
                </Text>
                <View style={styles.calendarDotRow}>
                  {cell.dots.map((slot, idx) => (
                    <View
                      key={`${cell.key}:${idx}`}
                      style={[
                        styles.calendarEventDot,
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
        <View style={styles.sidebarSection}>
          <View style={styles.sidebarSectionHeader}>
            <Text style={styles.sidebarSectionTitle}>{t('umedaWork.timeline.projectColors')}</Text>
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
                  style={[styles.projectFilterRow, active && styles.projectFilterRowActive]}
                >
                  <View style={[styles.projectSwatch, { backgroundColor: swatch }]} />
                  <Text numberOfLines={1} style={active ? styles.projectFilterTitleActive : styles.projectFilterTitle}>
                    {project.title}
                  </Text>
                  <Text style={styles.projectFilterMeta}>
                    {project.percent !== null ? `${project.percent}%` : String(project.count)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Status & Actor Quick Filters */}
      <View style={styles.sidebarSection}>
        <Text style={styles.sidebarSectionTitle}>{t('umedaWork.timeline.filterStatus')}</Text>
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
                style={[styles.filterChip, active && styles.filterChipActive]}
              >
                <Text style={active ? styles.filterChipTextActive : styles.filterChipText}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.sidebarSection}>
        <Text style={styles.sidebarSectionTitle}>{t('umedaWork.timeline.filterActor')}</Text>
        <View style={styles.wrapChips}>
          {(['all', 'user', 'agent'] as const).map(actor => {
            const active = actorFilter === actor;
            return (
              <Pressable
                key={actor}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setActorFilter(actor)}
                style={[styles.filterChip, active && styles.filterChipActive]}
              >
                <Text style={active ? styles.filterChipTextActive : styles.filterChipText}>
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
      {/* Slim 40pt control bar: Calendar drawer toggle, grouping switcher, Day/Week/Month scale, Today jump */}
      <View style={isPhone ? styles.phoneToolbar : styles.tabletToolbar}>
        <View style={styles.toolbarGroup}>
          <Pressable
            testID="work.timeline.toggleSidebar"
            accessibilityRole="button"
            accessibilityState={{ selected: sidebarOpen }}
            accessibilityLabel={t(sidebarOpen ? 'umedaWork.timeline.collapseSidebar' : 'umedaWork.timeline.expandSidebar')}
            onPress={() => setSidebarOpen(v => !v)}
            style={[styles.toolbarBtn, sidebarOpen && styles.toolbarBtnActive]}
          >
            {isPhone ? (
              <Calendar size={iconSize.sm} strokeWidth={iconStroke.regular} color={sidebarOpen ? colors.textPrimary : colors.textSecondary} />
            ) : sidebarOpen ? (
              <PanelLeftClose size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            ) : (
              <PanelLeftOpen size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            )}
            <Text style={sidebarOpen ? styles.segLabelActive : styles.segLabel}>
              {isPhone
                ? t('umedaWork.timeline.calendarButton')
                : t(sidebarOpen ? 'umedaWork.timeline.collapseSidebar' : 'umedaWork.timeline.expandSidebar')}
            </Text>
          </Pressable>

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

      {/* Phone second strip: compact grouping toggle when viewing tasks */}
      {isPhone && kind === 'task' ? (
        <View style={styles.phoneSubToolbar}>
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
          {hasActiveFilters ? (
            <Pressable accessibilityRole="button" onPress={resetAllFilters} style={styles.inlineResetBtn}>
              <Text style={styles.sidebarClearText}>{t('umedaWork.timeline.resetFilters')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {timeline?.truncated ? (
        <Text style={styles.truncatedNote}>{t('umedaWork.timeline.truncated')}</Text>
      ) : null}

      {/* Phone collapsible Calendar & Filter drawer panel */}
      {isPhone && sidebarOpen ? sidebarPanel : null}

      {/* Main workspace body: [Docked/Toggleable Sidebar on iPad] + [Timeline Grid] */}
      <View style={styles.bodySplit}>
        {!isPhone && sidebarOpen ? sidebarPanel : null}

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

          {/* Tap-to-inspect preview card/banner (iPhone bottom banner / iPad floating bottom-right card) */}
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
  phoneSubToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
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
  toolbarBtnActive: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderStrong,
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
  inlineResetBtn: {
    minHeight: 30,
    paddingHorizontal: spacing.xs,
    justifyContent: 'center',
  },
  truncatedNote: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },

  /* Body split: docked sidebar + track pane */
  bodySplit: { flex: 1, flexDirection: 'row', minHeight: 0 },
  dockedSidebar: {
    width: 236,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
    backgroundColor: colors.surface,
  },
  phoneSidebarDrawer: {
    maxHeight: 340,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surfaceElevated,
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

  /* Mini calendar */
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
    minHeight: 30,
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
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  calendarDayTextToday: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  calendarDayTextMuted: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  calendarDayTextSelected: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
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

  /* Right dual-row scrollable track */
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
