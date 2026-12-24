import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { useTranslation } from 'react-i18next';
import { BookOpen, Calendar, Check, ChevronLeft, ChevronRight, FileText, Link2, List, ListTodo, Menu, Pencil, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react-native';
import type { WorkItem, WorkItemKind, WorkItemStatus, WorkItemSummary, WorkKnowledgeLink, WorkManagementRequest, WorkProgressRecord, WorkRecordSummary, WorkTimeline, WorkTrashedParent } from '@umeda/maker-shared/work-management';
import { splitWorkDescription } from '@umeda/maker-shared/work-management';
import type { WorkSyncStatus, WorkConflict } from '@umeda/maker-shared/work-replication';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowOptionButton } from '@/components/MobilePrimitives';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';
import { SimpleStackHeader } from '@/platform/chrome/SimpleStackHeader';
import { MarkdownFileReader } from '@/session/MarkdownFileReader';
import { getMobileAuthOwner, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { workPaneLayout } from '@/navigation/primaryNavigationLayout';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import type { NavigationLeaveGuard } from '@/navigation/PrimaryNavigationContext';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { useGuardedPush } from '@/utils/useGuardedPush';
import { mobileWork, subscribeWorkChanges } from './runtime';
import {
  buildProjectSlotMap,
  buildWorkListRows,
  formatRecordTimestamp,
  formatWorkRecordMarkdown,
  isOpenWorkStatus,
  parseFlexibleWorkDateTime,
  parseWorkBodyBlocks,
  resolveSyncTone,
  resolveWorkProjectColor,
  resolveWorkStatusColor,
  stripWikiLinks,
  toggleMarkdownChecklistLine,
  WORK_STATUS_FILTERS,
  type WorkListRow,
  type WorkStatusFilter,
} from './workListHelpers';
import { mobileTimelineSince, WorkTimelineView, type MobileTimelineScale } from './WorkTimelineView';

const kinds: WorkItemKind[] = ['task', 'project', 'goal'];
type MobileWorkTab = WorkItemKind | 'trash';
const statuses: WorkItemStatus[] = ['todo', 'doing', 'done', 'blocked', 'cancelled'];

function WorkContent({ initialId, home }: { initialId: string | null; home: boolean }) {
  const { t } = useTranslation(), router = useRouter(), styles = useThemedStyles(makeStyles), { colors } = useTheme();
  const window = useAdaptiveWindow(), pane = workPaneLayout(window), navigation = usePrimaryNavigation(), push = useGuardedPush();
  const [runtime] = useState(mobileWork), [kind, setKind] = useState<WorkItemKind>('task'), [activeTab, setActiveTab] = useState<MobileWorkTab>('task');
  const [trashedItems, setTrashedItems] = useState<WorkItemSummary[]>([]);
  const [itemTrashedParents, setItemTrashedParents] = useState<WorkTrashedParent[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'timeline'>('list');
  const [timelineScale, setTimelineScale] = useState<MobileTimelineScale>('week');
  const [timeline, setTimeline] = useState<WorkTimeline | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineDrawerOpen, setTimelineDrawerOpen] = useState(false);
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false);
  const [query, setQuery] = useState(''), deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState<WorkStatusFilter>('all');
  const [showCompleted, setShowCompleted] = useState(false);
  const [items, setItems] = useState<WorkItemSummary[]>([]), [next, setNext] = useState<string | null>(null);
  const [kindCounts, setKindCounts] = useState<Partial<Record<WorkItemKind, number>>>({});
  const [relatedTitles, setRelatedTitles] = useState<Record<string, string>>({});
  const [projectCatalog, setProjectCatalog] = useState<WorkItemSummary[]>([]);
  const [goalCatalog, setGoalCatalog] = useState<WorkItemSummary[]>([]);
  const [version, setVersion] = useState(0), [selected, setSelected] = useState<string | null>(initialId), [item, setItem] = useState<WorkItem | null>(null);
  const [records, setRecords] = useState<WorkRecordSummary[]>([]), [before, setBefore] = useState<number | null>(null);
  const [relatedProjects, setRelatedProjects] = useState<WorkItemSummary[]>([]);
  const [relatedTasks, setRelatedTasks] = useState<WorkItemSummary[]>([]);
  const [relatedTasksNext, setRelatedTasksNext] = useState<string | null>(null);
  const [sync, setSync] = useState<WorkSyncStatus | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [form, setForm] = useState<{ kind: WorkItemKind; item?: WorkItem } | null>(null), [reading, setReading] = useState<string | null>(null);
  const alive = useRef(true), lock = useRef(false), pages = useRef(1);
  const cancelForm = useRef<NavigationLeaveGuard | null>(null), chooseFirstRecent = useRef(home && pane.persistent);
  const [listLoading, setListLoading] = useState(true), [detailError, setDetailError] = useState(false);
  const hasDetail = !!selected || !!form || reading !== null;
  const isTabletTimeline = pane.persistent && !home && viewMode === 'timeline';
  const showStackHeader = home || reading !== null || (!pane.persistent && hasDetail);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => subscribeWorkChanges(() => setVersion(v => v + 1)), []);

  useEffect(() => {
    let current = true;
    if (!runtime) return;
    setListLoading(true);
    const load = async () => {
      if (home) {
        const recent = await runtime.recent(20);
        if (!current) return;
        setItems(recent); setNext(null);
        if (chooseFirstRecent.current) { chooseFirstRecent.current = false; if (recent[0]) setSelected(recent[0].id); }
        const status = await runtime.replica({ operation: 'status' });
        if (current) setSync(status as unknown as WorkSyncStatus);
        return;
      }
      if (activeTab === 'trash') {
        const trashPage = await runtime.execute({ operation: 'list', trashed: true, query: deferredQuery, limit: 50 });
        if (!current) return;
        setTrashedItems(trashPage.items ?? []);
        setNext(null);
        const status = await runtime.replica({ operation: 'status' });
        if (current) setSync(status as unknown as WorkSyncStatus);
        return;
      }
      const all: WorkItemSummary[] = []; let after: string | null = null;
      for (let n = 0; n < pages.current; n++) {
        const page = await runtime.execute({ operation: 'list', kind, query: deferredQuery, limit: 50, ...(after ? { after } : {}) });
        if (!current) return;
        all.push(...(page.items ?? [])); after = page.next_after ?? null; if (!after) break;
      }
      setItems(all); setNext(after);
      setKindCounts(prev => ({ ...prev, [kind]: all.length }));
      const trashSummary = await runtime.execute({ operation: 'list', trashed: true, limit: 50 }).catch(() => null);
      if (current && trashSummary) setTrashedItems(trashSummary.items ?? []);
      if (!deferredQuery) {
        const nextCounts: Partial<Record<WorkItemKind, number>> = { [kind]: all.length };
        const titles: Record<string, string> = {};
        if (kind === 'project') {
          setProjectCatalog(all);
          for (const entry of all) titles[entry.id] = entry.title;
        } else if (kind === 'goal') {
          setGoalCatalog(all);
          for (const entry of all) titles[entry.id] = entry.title;
        }
        const otherKinds = kinds.filter(k => k !== kind);
        await Promise.all(otherKinds.map(async otherKind => {
          try {
            const page = await runtime.execute({ operation: 'list', kind: otherKind, limit: 50 });
            if (!current) return;
            const list = page.items ?? [];
            nextCounts[otherKind] = list.length;
            if (otherKind === 'project') {
              setProjectCatalog(list);
              for (const entry of list) titles[entry.id] = entry.title;
            } else if (otherKind === 'goal') {
              setGoalCatalog(list);
              for (const entry of list) titles[entry.id] = entry.title;
            }
          } catch {
            // Non-blocking supplementary counts & project labels.
          }
        }));
        if (current) {
          setKindCounts(prev => ({ ...prev, ...nextCounts }));
          if (Object.keys(titles).length) setRelatedTitles(prev => ({ ...prev, ...titles }));
        }
      }
      const status = await runtime.replica({ operation: 'status' });
      if (current) setSync(status as unknown as WorkSyncStatus);
    };
    void load().catch(() => { if (current) setError(t('umedaWork.loadFailed')); }).finally(() => { if (current) setListLoading(false); });
    return () => { current = false; };
  }, [runtime, home, activeTab, kind, deferredQuery, version, t]);

  useEffect(() => {
    let current = true;
    if (!runtime || home || viewMode !== 'timeline') return;
    setTimelineLoading(true);
    void runtime.execute({
      operation: 'timeline',
      since: mobileTimelineSince(timelineScale),
    }).then(result => {
      if (current && result.timeline) setTimeline(result.timeline);
    }).catch(() => {
      if (current) setError(t('umedaWork.loadFailed'));
    }).finally(() => {
      if (current) setTimelineLoading(false);
    });
    return () => { current = false; };
  }, [runtime, home, viewMode, kind, timelineScale, version, t]);

  useEffect(() => {
    let current = true;
    setItem(null); setItemTrashedParents([]); setRecords([]); setBefore(null); setDetailError(false);
    setRelatedProjects([]); setRelatedTasks([]); setRelatedTasksNext(null);
    if (runtime && selected) void runtime.execute({ operation: 'get', id: selected }).then(async result => {
      if (!current) return;
      const loaded = result.item ?? null;
      setItem(loaded); setItemTrashedParents(result.trashed_parents ?? []); setDetailError(!loaded); setRecords(result.records ?? []); setBefore(result.next_before_record ?? null);
      if (loaded && loaded.kind !== 'task') {
        const taskPage = await runtime.execute({
          operation: 'list',
          ...(loaded.kind === 'goal' ? { goal_id: loaded.id } : { project_id: loaded.id }),
          kind: 'task',
          limit: 20,
        }).catch(() => null);
        if (current && taskPage) {
          setRelatedTasks(taskPage.items ?? []);
          setRelatedTasksNext(taskPage.next_after ?? null);
        }
        if (loaded.kind === 'goal') {
          const projectPage = await runtime.execute({
            operation: 'list',
            goal_id: loaded.id,
            kind: 'project',
            limit: 20,
          }).catch(() => null);
          if (current && projectPage) setRelatedProjects(projectPage.items ?? []);
        }
      }
    }).catch(() => { if (current) setDetailError(true); });
    return () => { current = false; };
  }, [runtime, selected, version, t]);

  const perform = async (operation: () => Promise<unknown>, fallbackErrorKey: 'umedaWork.saveFailed' | 'umedaWork.sync.failed' = 'umedaWork.saveFailed') => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await operation(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error && failure.message.includes('WORK_VERSION_CONFLICT') ? t('umedaWork.conflict') : t(fallbackErrorKey)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };

  const toggleTaskDone = (target: WorkItemSummary) => {
    if (!runtime || target.kind !== 'task' || form || busy) return;
    const nextStatus: WorkItemStatus = target.status === 'done' ? 'todo' : 'done';
    void perform(() => runtime.execute({
      operation: 'update',
      request_id: randomUUID(),
      summary: t(nextStatus === 'done' ? 'umedaWork.completedSummary' : 'umedaWork.reopenedSummary', { title: target.title }),
      changes: [{ id: target.id, expected_revision: target.revision, status: nextStatus }],
    }));
  };

  const toggleChecklistLine = (target: WorkItem, lineIndex: number) => {
    if (!runtime || form || busy) return;
    const split = splitWorkDescription(target.description);
    const updatedBody = toggleMarkdownChecklistLine(split.body, lineIndex);
    if (updatedBody === null) return;
    void perform(() => runtime.execute({
      operation: 'update',
      request_id: randomUUID(),
      summary: t('umedaWork.updatedSummary', { title: target.title }),
      changes: [{
        id: target.id,
        expected_revision: target.revision,
        description: updatedBody + split.metadataSuffix,
      }],
    }));
  };

  const confirmTrashItem = (target: Pick<WorkItem, 'id' | 'title' | 'revision'>) => {
    if (!runtime || busy) return;
    Alert.alert(
      t('umedaWork.trash.confirmTrashTitle'),
      t('umedaWork.trash.confirmTrashBody', { title: target.title }),
      [
        { text: t('umedaWork.cancel'), style: 'cancel' },
        {
          text: t('umedaWork.trash.moveToTrash'),
          style: 'destructive',
          onPress: () => void perform(async () => {
            await runtime.execute({
              operation: 'update',
              request_id: randomUUID(),
              summary: t('umedaWork.trash.trashedSummary', { title: target.title }),
              changes: [{ id: target.id, expected_revision: target.revision, trashed: true }],
            });
            if (selected === target.id) { setSelected(null); setItem(null); setItemTrashedParents([]); }
          }),
        },
      ],
    );
  };

  const restoreTrashedItem = (target: Pick<WorkItem, 'id' | 'title' | 'revision'>) => {
    if (!runtime || busy) return;
    void perform(() => runtime.execute({
      operation: 'update',
      request_id: randomUUID(),
      summary: t('umedaWork.trash.restoredSummary', { title: target.title }),
      changes: [{ id: target.id, expected_revision: target.revision, trashed: false }],
    }));
  };

  const confirmPurgeItem = (target: Pick<WorkItem, 'id' | 'title'>) => {
    if (!runtime || busy) return;
    Alert.alert(
      t('umedaWork.trash.confirmPurgeTitle'),
      t('umedaWork.trash.confirmPurgeBody', { title: target.title }),
      [
        { text: t('umedaWork.cancel'), style: 'cancel' },
        {
          text: t('umedaWork.trash.purge'),
          style: 'destructive',
          onPress: () => void perform(async () => {
            await runtime.execute({ operation: 'purge', request_id: randomUUID(), item_ids: [target.id] });
            if (selected === target.id) { setSelected(null); setItem(null); setItemTrashedParents([]); }
          }),
        },
      ],
    );
  };

  const confirmEmptyTrash = () => {
    if (!runtime || busy || trashedItems.length === 0) return;
    Alert.alert(
      t('umedaWork.trash.confirmEmptyTitle'),
      t('umedaWork.trash.confirmEmptyBody', { count: trashedItems.length }),
      [
        { text: t('umedaWork.cancel'), style: 'cancel' },
        {
          text: t('umedaWork.trash.emptyTrash'),
          style: 'destructive',
          onPress: () => void perform(async () => {
            await runtime.execute({ operation: 'purge', request_id: randomUUID(), all: true });
            if (selected && trashedItems.some(entry => entry.id === selected)) { setSelected(null); setItem(null); setItemTrashedParents([]); }
          }),
        },
      ],
    );
  };

  const detachTrashedParents = (
    target: Pick<WorkItem, 'id' | 'title' | 'revision' | 'project_ids' | 'goal_ids'>,
    parents: WorkTrashedParent[],
  ) => {
    if (!runtime || busy) return;
    const dropIds = new Set(parents.map(p => p.id));
    void perform(() => runtime.execute({
      operation: 'update',
      request_id: randomUUID(),
      summary: t('umedaWork.trash.detachedSummary', { title: target.title }),
      changes: [{
        id: target.id,
        expected_revision: target.revision,
        project_ids: (target.project_ids ?? []).filter(pid => !dropIds.has(pid)),
        goal_ids: (target.goal_ids ?? []).filter(gid => !dropIds.has(gid)),
      }],
    }));
  };

  const restoreParentById = (parent: WorkTrashedParent) => {
    if (!runtime || busy) return;
    const found = trashedItems.find(entry => entry.id === parent.id);
    if (found) { restoreTrashedItem(found); return; }
    void perform(async () => {
      const detail = await runtime.execute({ operation: 'get', id: parent.id });
      if (detail.item) {
        await runtime.execute({
          operation: 'update',
          request_id: randomUUID(),
          summary: t('umedaWork.trash.restoredSummary', { title: detail.item.title }),
          changes: [{ id: detail.item.id, expected_revision: detail.item.revision, trashed: false }],
        });
      }
    });
  };

  const removeKnowledgeLink = (target: WorkItem, link: WorkKnowledgeLink) => {
    if (!runtime || busy) return;
    const key = `${link.vault_id}\0${link.document_id ?? `path:${link.path}`}`;
    const next = (target.knowledge_links ?? []).filter(entry => `${entry.vault_id}\0${entry.document_id ?? `path:${entry.path}`}` !== key);
    void perform(() => runtime.execute({
      operation: 'update',
      request_id: randomUUID(),
      summary: t('umedaWork.knowledgeLinks.linkedSummary', { title: target.title }),
      changes: [{ id: target.id, expected_revision: target.revision, knowledge_links: next }],
    }));
  };

  const back = () => {
    if (lock.current) return;
    if (reading !== null) setReading(null);
    else if (form) { if (cancelForm.current) cancelForm.current(() => setForm(null)); else setForm(null); }
    else if (selected) { setSelected(null); setItem(null); setTimelineDrawerOpen(false); }
    else if (router.canGoBack()) router.back(); else router.replace('/');
  };

  const openRecord = (record: WorkProgressRecord) => setReading(formatWorkRecordMarkdown(record, {
    statusLabel: t('umedaWork.status'),
    progressLabel: t('umedaWork.progress'),
    relatedLabel: t('umedaWork.relatedProjects'),
    verificationLabel: t('umedaWork.verification'),
    stateText: status => t(`umedaWork.state.${status}`),
    verificationStateText: outcome => t(`umedaWork.verificationState.${outcome}`, { defaultValue: outcome }),
    relatedTitles,
  }));

  const projectSlotMap = useMemo(() => buildProjectSlotMap(projectCatalog, 'project'), [projectCatalog]);
  const goalSlotMap = useMemo(() => buildProjectSlotMap(goalCatalog, 'goal'), [goalCatalog]);
  const projectOrder = useMemo(() => projectCatalog.map(p => p.id), [projectCatalog]);
  const hiddenCompletedCount = useMemo(
    () => (!home && kind === 'task' && statusFilter === 'all' && !showCompleted
      ? items.filter(entry => !isOpenWorkStatus(entry.status)).length
      : 0),
    [home, kind, statusFilter, showCompleted, items],
  );

  const listRows = useMemo(() => buildWorkListRows(items, {
    groupByProject: !home && kind === 'task',
    projectTitles: relatedTitles,
    projectOrder,
    projectSlotMap,
    goalSlotMap,
    ungroupedLabel: t('umedaWork.timeline.ungrouped'),
    statusFilter: home ? 'all' : statusFilter,
    hideCompleted: !home && kind === 'task' && statusFilter === 'all' && !showCompleted,
  }), [items, home, kind, relatedTitles, projectOrder, projectSlotMap, goalSlotMap, statusFilter, showCompleted, t]);

  const syncTone = resolveSyncTone(sync);
  const syncLabel = !sync ? '' : sync.conflicts.length
    ? t('umedaWork.sync.conflicts', { count: sync.conflicts.length })
    : sync.error
      ? t('umedaWork.sync.paused')
      : sync.queued
        ? t('umedaWork.sync.queued', { count: sync.queued })
        : sync.scope
          ? t('umedaWork.sync.saved')
          : t('umedaWork.sync.local');

  const newItemLabel = t('umedaWork.newItem', { kind: t(`umedaWork.kind.${kind}`) });
  const detailBody = item ? splitWorkDescription(item.description).body : '';
  const detailBlocks = useMemo(() => (detailBody ? parseWorkBodyBlocks(detailBody) : []), [detailBody]);

  const renderStatusPill = (status: WorkItemStatus) => {
    const dotColor = resolveWorkStatusColor(colors, status);
    return (
      <View style={status === 'blocked' ? styles.statusPillOutlined : styles.statusPill}>
        <View style={[styles.statusPillDot, { backgroundColor: dotColor }]} />
        <Text style={status === 'blocked' ? styles.statusPillTextBlocked : styles.statusPillTextNeutral}>
          {t(`umedaWork.state.${status}`)}
        </Text>
      </View>
    );
  };

  const renderViewModeSegmented = () => (
    <View style={styles.viewModeTrack} accessibilityLabel={t('umedaWork.timeline.mode')}>
      {(['list', 'timeline'] as const).map(mode => {
        const active = viewMode === mode;
        return (
          <Pressable
            key={mode}
            testID={`work.viewMode.${mode}`}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => {
              setViewMode(mode);
              if (mode === 'list') setTimelineDrawerOpen(false);
            }}
            style={[styles.viewModeBtn, active && styles.viewModeBtnActive]}
          >
            <Text style={active ? styles.viewModeLabelActive : styles.viewModeLabel}>
              {t(mode === 'list' ? 'umedaWork.timeline.list' : 'umedaWork.timeline.title')}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const renderKindTabs = (compact = false) => (
    <View accessibilityRole="tablist" style={compact ? styles.compactSegmentedTrack : styles.segmentedTrack}>
      {kinds.map(value => {
        const active = activeTab === value;
        const count = kindCounts[value];
        return (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => { pages.current = 1; setActiveTab(value); setKind(value); }}
            style={[compact ? styles.compactSegmentItem : styles.segmentItem, active && styles.segmentItemActive]}
          >
            <Text numberOfLines={1} style={active ? styles.segmentLabelActive : styles.segmentLabel}>
              {t(`umedaWork.tabs.${value}`)}
            </Text>
            {count !== undefined ? (
              <Text style={active ? styles.segmentCountActive : styles.segmentCount}>{String(count)}</Text>
            ) : null}
          </Pressable>
        );
      })}
      <Pressable
        key="trash"
        accessibilityRole="tab"
        accessibilityState={{ selected: activeTab === 'trash' }}
        onPress={() => { pages.current = 1; setActiveTab('trash'); setViewMode('list'); }}
        style={[compact ? styles.compactSegmentItem : styles.segmentItem, activeTab === 'trash' && styles.segmentItemActive]}
      >
        <Text numberOfLines={1} style={activeTab === 'trash' ? styles.segmentLabelActive : styles.segmentLabel}>
          {t('umedaWork.trash.tab')}
        </Text>
        <Text style={activeTab === 'trash' ? styles.segmentCountActive : styles.segmentCount}>{String(trashedItems.length)}</Text>
      </Pressable>
    </View>
  );

  const renderRow = ({ item: row }: { item: WorkListRow }) => {
    if (row.rowType === 'group') {
      const accent = resolveWorkProjectColor(colors, row.paletteSlot);
      return (
        <View style={pane.persistent ? styles.splitGroupHeader : styles.cardGroupHeader}>
          <View style={styles.groupHeaderLeft}>
            <View style={[styles.groupAccentBar, { backgroundColor: accent }]} />
            <Text numberOfLines={1} style={row.trashedParent ? styles.groupTitleTrashed : styles.groupTitle}>{row.title}</Text>
            {row.trashedParent ? <Text style={styles.trashedBadgeText}>{t('umedaWork.trash.parentTrashedBadge')}</Text> : null}
          </View>
          <Text style={styles.groupMeta}>
            {row.avgPercent !== null ? `${row.avgPercent}%` : String(row.count)}
          </Text>
        </View>
      );
    }

    const value = row.item;
    const isSelected = value.id === selected;
    const isDone = value.status === 'done';
    const statusDot = resolveWorkStatusColor(colors, value.status);
    const accent = resolveWorkProjectColor(colors, row.paletteSlot);

    const rowContainerStyle = pane.persistent
      ? [styles.splitRow, isSelected && styles.splitRowSelected]
      : [
          styles.cardRow,
          row.isFirstInGroup && styles.cardRowFirst,
          row.isLastInGroup && styles.cardRowLast,
          isSelected && styles.cardRowSelected,
        ];

    return (
      <View style={rowContainerStyle}>
        {pane.persistent && isSelected ? <View style={styles.splitRowAccent} /> : null}
        {value.kind === 'task' ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isDone, disabled: !!form || busy }}
            accessibilityLabel={t(isDone ? 'umedaWork.reopen' : 'umedaWork.complete')}
            disabled={!!form || busy}
            onPress={() => toggleTaskDone(value)}
            style={styles.checkTarget}
          >
            <View style={[
              styles.checkCircle,
              isDone
                ? styles.checkCircleDone
                : { borderColor: value.status === 'doing' ? accent : statusDot },
            ]}>
              {isDone ? <Check size={iconSize.xs} strokeWidth={iconStroke.bold} color={colors.ctaText} /> : null}
            </View>
          </Pressable>
        ) : (
          <View style={styles.kindDotSlot}>
            <View style={[styles.kindPaletteBar, { backgroundColor: accent }]} />
          </View>
        )}

        <Pressable
          testID={`work.item.${value.id}`}
          disabled={!!form || busy}
          accessibilityRole="button"
          accessibilityLabel={value.title}
          accessibilityState={{ selected: isSelected, disabled: !!form || busy }}
          style={({ pressed }) => [styles.rowBody, pressed && styles.rowPressed]}
          onPress={() => { setReading(null); setForm(null); setSelected(value.id); }}
        >
          <View style={styles.rowTextBlock}>
            <Text numberOfLines={pane.persistent ? 1 : 2} style={isDone ? styles.rowTitleDone : styles.rowTitle}>
              {value.title}
            </Text>
            <View style={styles.rowMetaLine}>
              {home ? <Text style={styles.percentText}>{t(`umedaWork.kind.${value.kind}`)}</Text> : null}
              {renderStatusPill(value.status)}
              {value.progress ? <Text style={styles.percentText}>{`${value.progress.percent}%`}</Text> : null}
            </View>
            {value.trashed_parents && value.trashed_parents.length > 0 ? (
              <View style={styles.trashedParentRow}>
                {value.trashed_parents.map(parent => (
                  <View key={parent.id} style={styles.trashedParentChip}>
                    <Text numberOfLines={1} style={styles.trashedParentChipText}>{parent.title}</Text>
                  </View>
                ))}
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => detachTrashedParents(
                    { id: value.id, title: value.title, revision: value.revision, project_ids: value.project_ids ?? [], goal_ids: value.goal_ids ?? [] },
                    value.trashed_parents ?? [],
                  )}
                  style={styles.trashedInlineAction}
                >
                  <Text style={styles.trashedInlineActionText}>
                    {value.kind === 'task' ? t('umedaWork.trash.convertToStandalone') : t('umedaWork.trash.detachDeletedParent')}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => confirmTrashItem({ id: value.id, title: value.title, revision: value.revision })}
                  style={styles.trashedInlineAction}
                >
                  <Text style={styles.trashedInlineActionText}>{t('umedaWork.trash.moveToTrash')}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
          {!pane.persistent ? (
            <ChevronRight size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
          ) : null}
        </Pressable>
      </View>
    );
  };

  const renderDetailBodyContent = (inDrawer = false) => {
    if (reading !== null) return <MarkdownFileReader markdown={reading} />;
    if (form) {
      return (
        <View style={styles.fill}>
          {pane.persistent && !home ? (
            <View style={styles.tabletDetailUtilityBar}>
              <Text style={styles.utilityTitle}>
                {t(form.item ? 'umedaWork.editItem' : 'umedaWork.newItem', { kind: t(`umedaWork.kind.${form.kind}`) })}
              </Text>
              <Pressable accessibilityRole="button" onPress={back} style={styles.detailActionBtn}>
                <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                <Text style={styles.actionBtnText}>{t('umedaWork.cancel')}</Text>
              </Pressable>
            </View>
          ) : null}
          <WorkForm
            cancelRef={cancelForm}
            key={form.item?.id ?? form.kind}
            kind={form.kind}
            item={form.item}
            saved={() => { setForm(null); setVersion(v => v + 1); }}
          />
        </View>
      );
    }

    if (!selected) {
      return (
        <View style={styles.fill}>
          {pane.persistent && !home && !inDrawer ? (
            <View style={styles.tabletDetailUtilityBar}>
              {renderViewModeSegmented()}
              <View />
            </View>
          ) : null}
          <View style={styles.detailEmpty}>
            <View style={styles.emptyIconCircle}>
              <ListTodo size={iconSize.xl} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </View>
            <Text style={styles.emptyTitle}>{t('umedaWork.home.continue')}</Text>
            <Text style={styles.notice}>{t('umedaWork.home.select')}</Text>
          </View>
        </View>
      );
    }

    if (!item) {
      return detailError ? (
        <View style={styles.detailEmpty}>
          <Text style={styles.notice}>{t('umedaWork.loadFailed')}</Text>
          <MainWindowOptionButton label={t('umedaWork.retry')} onPress={() => setVersion(v => v + 1)} />
        </View>
      ) : (
        <View style={styles.detailEmpty}><ActivityIndicator color={colors.textSecondary} /></View>
      );
    }

    return (
      <View style={styles.fill}>
        {/* iPad top utility bar: Left = List | Timeline switcher (or Close when in Timeline drawer); Right = Complete + Edit */}
        {pane.persistent && !home ? (
          <View style={styles.tabletDetailUtilityBar}>
            {inDrawer ? (
              <Pressable
                testID="work.timeline.closeDrawer"
                accessibilityRole="button"
                accessibilityLabel={t('umedaWork.close')}
                onPress={() => setTimelineDrawerOpen(false)}
                style={styles.detailActionBtn}
              >
                <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                <Text style={styles.actionBtnText}>{t('umedaWork.close')}</Text>
              </Pressable>
            ) : (
              renderViewModeSegmented()
            )}
            <View style={styles.detailActionGroup}>
              {typeof item.deleted_at === 'number' ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => restoreTrashedItem(item)}
                    style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                  >
                    <RotateCcw size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                    <Text style={styles.actionBtnText}>{t('umedaWork.trash.restore')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => confirmPurgeItem(item)}
                    style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                  >
                    <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                    <Text style={styles.actionBtnText}>{t('umedaWork.trash.purge')}</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  {item.kind === 'task' ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => void perform(() => runtime!.execute({
                        operation: 'update',
                        request_id: randomUUID(),
                        summary: t(item.status === 'done' ? 'umedaWork.reopenedSummary' : 'umedaWork.completedSummary', { title: item.title }),
                        changes: [{ id: item.id, expected_revision: item.revision, status: item.status === 'done' ? 'todo' : 'done' }],
                      }))}
                      style={({ pressed }) => [styles.detailActionPrimary, pressed && styles.rowPressed, busy && styles.disabledControl]}
                    >
                      <Text style={styles.actionBtnPrimaryText}>
                        {t(item.status === 'done' ? 'umedaWork.reopen' : 'umedaWork.complete')}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => setForm({ kind: item.kind, item })}
                    style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                  >
                    <Pencil size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                    <Text style={styles.actionBtnText}>{t('umedaWork.edit')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaWork.trash.moveToTrash')}
                    disabled={busy}
                    onPress={() => confirmTrashItem(item)}
                    style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                  >
                    <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                  </Pressable>
                </>
              )}
            </View>
          </View>
        ) : null}

        <ScrollView contentContainerStyle={pane.persistent && !inDrawer ? styles.detailContentWide : styles.detailContentCompact}>
          <View style={styles.detailMeasure}>
            {/* Phone / Home detail action bar */}
            {!pane.persistent || home ? (
              <View style={styles.detailActionBar}>
                <View style={styles.detailKindTag}>
                  <Text style={styles.sectionTitle}>{t(`umedaWork.kind.${item.kind}`)}</Text>
                </View>
                <View style={styles.detailActionGroup}>
                  {typeof item.deleted_at === 'number' ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => restoreTrashedItem(item)}
                        style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                      >
                        <RotateCcw size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                        <Text style={styles.actionBtnText}>{t('umedaWork.trash.restore')}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => confirmPurgeItem(item)}
                        style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                      >
                        <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                        <Text style={styles.actionBtnText}>{t('umedaWork.trash.purge')}</Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      {item.kind === 'task' ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => void perform(() => runtime!.execute({
                            operation: 'update',
                            request_id: randomUUID(),
                            summary: t(item.status === 'done' ? 'umedaWork.reopenedSummary' : 'umedaWork.completedSummary', { title: item.title }),
                            changes: [{ id: item.id, expected_revision: item.revision, status: item.status === 'done' ? 'todo' : 'done' }],
                          }))}
                          style={({ pressed }) => [styles.detailActionPrimary, pressed && styles.rowPressed, busy && styles.disabledControl]}
                        >
                          <Text style={styles.actionBtnPrimaryText}>
                            {t(item.status === 'done' ? 'umedaWork.reopen' : 'umedaWork.complete')}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => setForm({ kind: item.kind, item })}
                        style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                      >
                        <Pencil size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                        <Text style={styles.actionBtnText}>{t('umedaWork.edit')}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('umedaWork.trash.moveToTrash')}
                        disabled={busy}
                        onPress={() => confirmTrashItem(item)}
                        style={({ pressed }) => [styles.detailActionBtn, pressed && styles.rowPressed, busy && styles.disabledControl]}
                      >
                        <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            ) : null}

            {/* Clean title */}
            <Text style={styles.detailTitle}>{item.title}</Text>

            {typeof item.deleted_at !== 'number' && itemTrashedParents.length > 0 ? (
              <View style={styles.trashedParentBanner}>
                {itemTrashedParents.map(parent => (
                  <View key={parent.id} style={styles.trashedParentBannerItem}>
                    <Text style={styles.notice}>
                      {t('umedaWork.trash.parentTrashedNotice', {
                        kind: t(`umedaWork.kind.${parent.kind}`),
                        title: parent.title,
                      })}
                    </Text>
                    <View style={styles.trashedBannerActions}>
                      <MainWindowOptionButton
                        disabled={busy}
                        label={item.kind === 'task' ? t('umedaWork.trash.convertToStandalone') : t('umedaWork.trash.detachDeletedParent')}
                        onPress={() => detachTrashedParents(item, [parent])}
                      />
                      <MainWindowOptionButton
                        disabled={busy}
                        label={t('umedaWork.trash.restoreParent', { kind: t(`umedaWork.kind.${parent.kind}`) })}
                        onPress={() => restoreParentById(parent)}
                      />
                      <MainWindowOptionButton
                        disabled={busy}
                        label={t('umedaWork.trash.moveToTrash')}
                        onPress={() => confirmTrashItem(item)}
                      />
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {/* Strictly aligned key-value metadata card */}
            <View style={styles.metaCard}>
              <View style={styles.metaRow}>
                <Text style={styles.metaFieldLabel}>{t('umedaWork.status')}</Text>
                <View style={styles.metaValueSlot}>
                  <View style={styles.metaStatusChip}>
                    <View style={[styles.metaStatusDot, { backgroundColor: resolveWorkStatusColor(colors, item.status) }]} />
                    <Text style={styles.actionBtnText}>{t(`umedaWork.state.${item.status}`)}</Text>
                  </View>
                </View>
              </View>

              {item.project_ids.length > 0 || item.goal_ids.length > 0 ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaFieldLabel}>{t('umedaWork.relatedProjects')}</Text>
                  <View style={styles.metaLinkWrap}>
                    {[...item.project_ids, ...item.goal_ids].map(id => {
                      const trashedParent = itemTrashedParents.find(entry => entry.id === id);
                      const resolved = trashedParent
                        ? stripWikiLinks(trashedParent.title)
                        : relatedTitles[id] ? stripWikiLinks(relatedTitles[id]) : t('umedaWork.openRelated');
                      return (
                        <Pressable
                          key={id}
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => setSelected(id)}
                          style={({ pressed }) => [styles.metaLinkPill, pressed && styles.rowPressed]}
                        >
                          <Link2 size={iconSize.xs} strokeWidth={iconStroke.regular} color={trashedParent ? colors.textTertiary : colors.activeGlyph} />
                          <Text numberOfLines={1} style={trashedParent ? styles.metaLinkTextTrashed : styles.metaLinkText}>{resolved}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {item.progress ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaFieldLabel}>{t('umedaWork.progress')}</Text>
                  <View style={styles.progressSlot}>
                    <View style={styles.progressTrack}>
                      <View style={[
                        styles.progressFill,
                        {
                          width: `${Math.max(0, Math.min(100, item.progress.percent))}%`,
                          backgroundColor: item.progress.percent >= 100 ? colors.statusDone : colors.activeGlyph,
                        },
                      ]} />
                    </View>
                    <Text style={styles.percentText}>{`${item.progress.percent}%`}</Text>
                  </View>
                </View>
              ) : null}

              {item.progress?.basis ? (
                <View style={styles.metaBasisRow}>
                  <Text style={styles.notice}>{stripWikiLinks(item.progress.basis)}</Text>
                </View>
              ) : null}
            </View>

            {/* Clean Markdown body + interactive checklist rows */}
            {detailBlocks.length > 0 ? (
              <View style={styles.bodySection}>
                {detailBlocks.map((block, idx) => {
                  if (block.type === 'heading') {
                    return <Text key={`b-${idx}`} style={styles.bodyHeading}>{block.text}</Text>;
                  }
                  if (block.type === 'checklist') {
                    return (
                      <Pressable
                        key={`b-${idx}`}
                        testID={`work.checklist.${block.lineIndex}`}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: block.checked, disabled: busy }}
                        disabled={busy}
                        onPress={() => toggleChecklistLine(item, block.lineIndex)}
                        style={({ pressed }) => [styles.checklistRow, pressed && styles.rowPressed]}
                      >
                        <View style={[styles.checklistBox, block.checked && styles.checklistBoxDone]}>
                          {block.checked ? <Check size={iconSize.xs} strokeWidth={iconStroke.bold} color={colors.ctaText} /> : null}
                        </View>
                        <Text style={block.checked ? styles.checklistTextDone : styles.checklistText}>{block.text}</Text>
                      </Pressable>
                    );
                  }
                  if (block.type === 'bullet') {
                    return (
                      <View key={`b-${idx}`} style={styles.checklistRow}>
                        <View style={styles.bulletDot} />
                        <Text style={styles.checklistText}>{block.text}</Text>
                      </View>
                    );
                  }
                  return <Text key={`b-${idx}`} style={styles.bodyParagraph}>{block.text}</Text>;
                })}

                <View style={styles.bodyActionsRow}>
                  <MainWindowOptionButton disabled={busy} label={t('umedaWork.readBody')} onPress={() => setReading(detailBody)} />
                </View>
              </View>
            ) : null}

            {/* Inline Related Projects (for goals) */}
            {item.kind === 'goal' && relatedProjects.length > 0 ? (
              <View style={styles.relatedSection}>
                <Text style={styles.sectionTitle}>{t('umedaWork.relatedProjects')}</Text>
                <View style={styles.relatedList}>
                  {relatedProjects.map(proj => (
                    <Pressable
                      key={proj.id}
                      accessibilityRole="button"
                      onPress={() => { setKind('project'); setSelected(proj.id); }}
                      style={({ pressed }) => [styles.relatedRow, pressed && styles.rowPressed]}
                    >
                      <View style={[styles.relatedBar, { backgroundColor: resolveWorkProjectColor(colors, projectSlotMap.get(proj.id) ?? 'neutral') }]} />
                      <Text numberOfLines={1} style={styles.relatedTitle}>{proj.title}</Text>
                      {renderStatusPill(proj.status)}
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Inline Related Tasks (for projects and goals) with checkbox toggle & pagination */}
            {item.kind !== 'task' ? (
              <View style={styles.relatedSection}>
                <Text style={styles.sectionTitle}>{t('umedaWork.relatedTasks')}</Text>
                {relatedTasks.length === 0 ? (
                  <Text style={styles.notice}>{t('umedaWork.noRelatedTasks')}</Text>
                ) : (
                  <View style={styles.relatedList}>
                    {relatedTasks.map(task => {
                      const taskDone = task.status === 'done';
                      return (
                        <View key={task.id} style={styles.relatedRow}>
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: taskDone, disabled: busy }}
                            accessibilityLabel={t(taskDone ? 'umedaWork.reopen' : 'umedaWork.complete')}
                            disabled={busy}
                            onPress={() => toggleTaskDone(task)}
                            style={styles.checkTarget}
                          >
                            <View style={[styles.checkCircle, taskDone ? styles.checkCircleDone : { borderColor: resolveWorkStatusColor(colors, task.status) }]}>
                              {taskDone ? <Check size={iconSize.xs} strokeWidth={iconStroke.bold} color={colors.ctaText} /> : null}
                            </View>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => { setKind('task'); setSelected(task.id); }}
                            style={({ pressed }) => [styles.relatedTaskBody, pressed && styles.rowPressed]}
                          >
                            <Text numberOfLines={1} style={taskDone ? styles.rowTitleDone : styles.relatedTitle}>{task.title}</Text>
                            {renderStatusPill(task.status)}
                          </Pressable>
                        </View>
                      );
                    })}
                    {relatedTasksNext ? (
                      <MainWindowOptionButton
                        disabled={busy}
                        label={t('umedaWork.more')}
                        onPress={() => void perform(async () => {
                          const page = await runtime!.execute({
                            operation: 'list',
                            ...(item.kind === 'goal' ? { goal_id: item.id } : { project_id: item.id }),
                            kind: 'task',
                            limit: 20,
                            after: relatedTasksNext,
                          });
                          setRelatedTasks(prev => [...prev, ...(page.items ?? [])]);
                          setRelatedTasksNext(page.next_after ?? null);
                        }, 'umedaWork.sync.failed')}
                      />
                    ) : null}
                  </View>
                )}
              </View>
            ) : null}

            {/* Cross-boundary links to KOS & Bookshelf */}
            {item.knowledge_links && item.knowledge_links.length > 0 ? (
              <View style={styles.relatedSection}>
                <Text style={styles.sectionTitle}>{t('umedaWork.knowledgeLinks.title')}</Text>
                <View style={styles.relatedList}>
                  {item.knowledge_links.map(link => {
                    const isBook = /\.(pdf|epub)$/i.test(link.path);
                    const label = link.title ?? link.path.split('/').at(-1) ?? link.path;
                    return (
                      <View key={`${link.vault_id}:${link.document_id ?? link.path}`} style={styles.relatedRow}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => push(isBook ? '/bookshelf' : '/vault')}
                          style={({ pressed }) => [styles.relatedTaskBody, pressed && styles.rowPressed]}
                        >
                          {isBook ? (
                            <BookOpen size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                          ) : (
                            <FileText size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                          )}
                          <Text numberOfLines={1} style={styles.relatedTitle}>{label}</Text>
                        </Pressable>
                        {typeof item.deleted_at !== 'number' ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('umedaWork.knowledgeLinks.remove')}
                            disabled={busy}
                            onPress={() => removeKnowledgeLink(item, link)}
                            style={styles.clearSearchBtn}
                          >
                            <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* Progress timeline distinguishing ○ user vs ● agent entries with subtle vertical rail */}
            <View style={styles.timelineSection}>
              <View style={styles.timelineHeader}>
                <Text style={styles.sectionTitle}>{t('umedaWork.history')}</Text>
                <View style={styles.actorLegend}>
                  <View style={styles.legendItem}>
                    <View style={styles.actorDotUser} />
                    <Text style={styles.syncStatusText}>{t('umedaWork.byYou')}</Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={styles.actorDotAgent} />
                    <Text style={styles.syncStatusText}>{t('umedaWork.byAgent')}</Text>
                  </View>
                </View>
              </View>

              {records.length === 0 ? (
                <Text style={styles.notice}>{t('umedaWork.noHistory')}</Text>
              ) : (
                <View style={styles.timelineList}>
                  {records.map((record, idx) => {
                    const isUser = record.actor?.kind === 'user';
                    const isLast = idx === records.length - 1;
                    const actorLabel = isUser
                      ? t('umedaWork.byYou')
                      : (record.actor && 'agent_kind' in record.actor && record.actor.agent_kind ? record.actor.agent_kind : t('umedaWork.byAgent'));
                    return (
                      <Pressable
                        disabled={busy}
                        key={record.request_id}
                        accessibilityRole="button"
                        style={({ pressed }) => [styles.timelineRow, pressed && styles.rowPressed]}
                        onPress={() => void perform(async () => {
                          const full = await runtime!.execute({ operation: 'record', request_id: record.request_id });
                          if (full.record) openRecord(full.record);
                        })}
                      >
                        <View style={styles.timelineDotSlot}>
                          <View style={isUser ? styles.actorDotUser : styles.actorDotAgent} />
                          {!isLast ? <View style={styles.timelineRail} /> : null}
                        </View>
                        <View style={styles.timelineBody}>
                          <Text style={styles.recordMeta}>
                            {`${formatRecordTimestamp(record.recorded_at ?? record.created_at)} · ${actorLabel}${record.progress ? ` · ${record.progress.percent}%` : ''}${typeof record.recorded_at === 'number' ? ` · ${t('umedaWork.backfilledBadge')}` : ''}`}
                          </Text>
                          <Text style={styles.recordSummary}>
                            {record.operation === 'create'
                              ? t('umedaWork.createdSummary', { title: record.created_title })
                              : record.summary}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {before ? (
                <MainWindowOptionButton
                  disabled={busy}
                  label={t('umedaWork.more')}
                  onPress={() => void perform(async () => {
                    const page = await runtime!.execute({ operation: 'get', id: item.id, before_record: before });
                    setRecords(v => [...v, ...(page.records ?? [])]);
                    setBefore(page.next_before_record ?? null);
                  })}
                />
              ) : null}
            </View>
          </View>
        </ScrollView>
      </View>
    );
  };

  return (
    <View
      style={[
        styles.root,
        {
          paddingLeft: window.insets.left,
          paddingRight: window.insets.right,
          paddingBottom: window.insets.bottom,
          paddingTop: showStackHeader && Platform.OS === 'ios' ? 0 : window.insets.top,
        },
      ]}
    >
      {showStackHeader ? (
        <SimpleStackHeader
          title={form ? t(form.item ? 'umedaWork.editItem' : 'umedaWork.newItem', { kind: t(`umedaWork.kind.${form.kind}`) }) : pane.persistent || !item ? t(home ? 'umedaWork.home.title' : 'umedaWork.title') : item.title}
          onBack={home && !hasDetail ? undefined : back}
          leading={home && !hasDetail && navigation && !navigation.persistent ? (
            <HomeHeaderGlassButton accessibilityLabel={t('devices.list.a11y.openMenu')} onPress={navigation.openMenu} testID="home.primaryMenu">
              <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
            </HomeHeaderGlassButton>
          ) : undefined}
        />
      ) : null}
      <Stack.Screen options={{ gestureEnabled: !(!pane.persistent && hasDetail) }} />

      {error ? (
        <View style={styles.errorBanner}>
          <Text accessibilityRole="alert" style={styles.notice}>{error}</Text>
          <MainWindowOptionButton disabled={busy} label={t('umedaWork.retry')} onPress={() => { setError(''); runtime?.wake(); setVersion(v => v + 1); }} />
        </View>
      ) : null}

      {!runtime ? (
        <View style={styles.emptyWrap}>
          <Text style={styles.notice}>{t('umedaWork.unavailable')}</Text>
        </View>
      ) : (
        <View style={[styles.panes, !pane.persistent && styles.singlePane]}>
          {/* List pane stays mounted across wide/narrow and list/timeline toggles to retain scroll & search state */}
          <View
            testID="work.listPane"
            accessibilityElementsHidden={(!pane.persistent && hasDetail) || isTabletTimeline}
            importantForAccessibility={(!pane.persistent && hasDetail) || isTabletTimeline ? 'no-hide-descendants' : 'auto'}
            style={[
              styles.listPane,
              pane.persistent ? [styles.listPaneSplit, { width: pane.listWidth }] : styles.fill,
              ((!pane.persistent && hasDetail) || isTabletTimeline) && styles.hidden,
            ]}
          >
            {/* iPhone single-row Stitch header (no duplicate header!) */}
            {!pane.persistent && !home ? (
              <View testID="work.phoneHeader" style={styles.phoneTopBar}>
                <HomeHeaderGlassButton
                  accessibilityLabel={navigation && !navigation.persistent ? t('devices.list.a11y.openMenu') : t('umedaWork.back')}
                  onPress={navigation && !navigation.persistent ? navigation.openMenu : back}
                  testID={navigation && !navigation.persistent ? 'home.primaryMenu' : 'work.phoneBack'}
                >
                  {navigation && !navigation.persistent ? (
                    <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                  ) : (
                    <ChevronLeft color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                  )}
                </HomeHeaderGlassButton>

                <View style={styles.phoneTopCenter}>
                  <Text numberOfLines={1} style={styles.phoneHeaderTitle}>{t('umedaWork.title')}</Text>
                  {sync ? (
                    <View style={styles.syncInline}>
                      <View style={[
                        styles.syncDot,
                        { backgroundColor: syncTone === 'error' ? colors.statusError : syncTone === 'queued' ? colors.activeGlyph : colors.statusDone },
                      ]} />
                      <Text numberOfLines={1} style={styles.syncStatusText}>{syncLabel}</Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.phoneTopActions}>
                  <HomeHeaderGlassButton
                    accessibilityLabel={t(viewMode === 'list' ? 'umedaWork.timeline.title' : 'umedaWork.timeline.list')}
                    onPress={() => setViewMode(v => (v === 'list' ? 'timeline' : 'list'))}
                    testID={viewMode === 'list' ? 'work.viewMode.timeline' : 'work.viewMode.list'}
                  >
                    {viewMode === 'list' ? (
                      <Calendar color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
                    ) : (
                      <List color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
                    )}
                  </HomeHeaderGlassButton>
                  <HomeHeaderGlassButton
                    accessibilityLabel={t('umedaWork.search')}
                    onPress={() => setPhoneSearchOpen(v => !v)}
                    testID="work.phoneSearchToggle"
                  >
                    <Search color={phoneSearchOpen || query.length > 0 ? colors.activeGlyph : colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
                  </HomeHeaderGlassButton>
                </View>
              </View>
            ) : null}

            {/* List controls header */}
            <View style={pane.persistent ? styles.splitListHeader : styles.compactListHeader}>
              {(pane.persistent || home) ? (
                <View style={styles.titleRow}>
                  <View style={styles.titleIdentity}>
                    <Text numberOfLines={1} style={styles.headerTitle}>
                      {home ? t('umedaWork.home.recent') : t('umedaWork.title')}
                    </Text>
                    {sync ? (
                      <View style={styles.syncInline}>
                        <View style={[
                          styles.syncDot,
                          { backgroundColor: syncTone === 'error' ? colors.statusError : syncTone === 'queued' ? colors.activeGlyph : colors.statusDone },
                        ]} />
                        <Text numberOfLines={1} style={styles.syncStatusText}>{syncLabel}</Text>
                      </View>
                    ) : null}
                  </View>

                  {!home && pane.persistent ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={newItemLabel}
                      disabled={!!form || busy}
                      onPress={() => setForm({ kind })}
                      style={({ pressed }) => [styles.createPill, pressed && styles.rowPressed, (!!form || busy) && styles.disabledControl]}
                    >
                      <Plus size={iconSize.sm} strokeWidth={iconStroke.medium} color={colors.ctaText} />
                      <Text numberOfLines={1} style={styles.createPillText}>{newItemLabel}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {home ? (
                <>
                  <Text style={styles.notice}>{t('umedaWork.home.continueHint')}</Text>
                  <View style={styles.homeActions}>
                    <MainWindowOptionButton disabled={!!form || busy} label={t('umedaWork.title')} onPress={() => push('/work')} />
                    <MainWindowOptionButton disabled={!!form || busy} label={t('umedaWork.home.remoteTasks')} onPress={() => push('/devices')} />
                  </View>
                </>
              ) : (
                <>
                  {/* Segmented control: 待办 N | 项目 N | 目标 N */}
                  {renderKindTabs(false)}

                  {/* Search bar: always visible on iPad; collapsible on iPhone */}
                  {(pane.persistent || phoneSearchOpen || query.length > 0) ? (
                    <View style={styles.searchBar}>
                      <Search size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                      <TextInput
                        accessibilityLabel={t('umedaWork.search')}
                        placeholder={t('umedaWork.search')}
                        placeholderTextColor={colors.textPlaceholder}
                        style={styles.searchInput}
                        value={query}
                        onChangeText={value => { pages.current = 1; setQuery(value); }}
                        maxLength={200}
                      />
                      {query.length > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t('umedaWork.cancel')}
                          onPress={() => { pages.current = 1; setQuery(''); }}
                          style={styles.clearSearchBtn}
                        >
                          <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}

                  {/* Horizontal scrollable status filter pills (List view only, hidden on Trash tab) */}
                  {viewMode === 'list' && activeTab !== 'trash' ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterPillsRow}>
                      {WORK_STATUS_FILTERS.map(filter => {
                        const active = statusFilter === filter;
                        const label = filter === 'all' ? t('umedaWork.timeline.filterAll') : t(`umedaWork.state.${filter}`);
                        return (
                          <Pressable
                            key={filter}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setStatusFilter(filter)}
                            style={styles.filterPillHit}
                          >
                            <View style={[styles.filterPill, active && styles.filterPillActive]}>
                              <Text style={active ? styles.filterPillTextActive : styles.filterPillText}>{label}</Text>
                            </View>
                          </Pressable>
                        );
                      })}
                      {kind === 'task' && statusFilter === 'all' && (hiddenCompletedCount > 0 || showCompleted) ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: showCompleted }}
                          onPress={() => setShowCompleted(v => !v)}
                          style={styles.filterPillHit}
                        >
                          <View style={[styles.filterPill, showCompleted && styles.filterPillActive]}>
                            <Text style={showCompleted ? styles.filterPillTextActive : styles.filterPillText}>
                              {t('umedaWork.showCompleted', { count: items.filter(entry => !isOpenWorkStatus(entry.status)).length })}
                            </Text>
                          </View>
                        </Pressable>
                      ) : null}
                    </ScrollView>
                  ) : null}
                </>
              )}

              {sync && !form && reading === null && sync.conflicts.length > 0 ? (
                <View style={styles.conflictCard}>
                  <Text style={styles.notice}>{t('umedaWork.sync.conflicts', { count: sync.conflicts.length })}</Text>
                  {sync.conflicts.map(conflict => (
                    <View key={conflict.request_id} style={styles.conflictActions}>
                      <MainWindowOptionButton
                        label={t('umedaWork.sync.compare')}
                        onPress={() => void perform(async () => {
                          const detail = await runtime.replica({ operation: 'conflict', request_id: conflict.request_id }) as unknown as WorkConflict;
                          setReading(`${t('umedaWork.sync.explanation')}\n\n${(['local', 'remote'] as const).map(side => `# ${t(`umedaWork.sync.${side}Version`)}\n\n${detail[side].map(v => `## ${v.title}\n\n${t(`umedaWork.state.${v.status}`)}${typeof v.deleted_at === 'number' ? ` · ${t('umedaWork.trash.parentTrashedBadge')}` : ''}${v.progress ? ` · ${v.progress.percent}% · ${v.progress.basis}` : ''}\n\n${splitWorkDescription(v.description).body}`).join('\n\n')}`).join('\n\n')}`);
                        })}
                      />
                      <MainWindowOptionButton
                        disabled={busy}
                        label={t('umedaWork.sync.keepLocal')}
                        onPress={() => void perform(async () => {
                          await runtime.replica({ operation: 'resolve', request_id: conflict.request_id, choice: 'local', nonce: randomUUID(), now: Date.now() });
                          runtime.wake(); setVersion(v => v + 1);
                        })}
                      />
                      <MainWindowOptionButton
                        disabled={busy}
                        label={t('umedaWork.sync.useRemote')}
                        onPress={() => void perform(async () => {
                          await runtime.replica({ operation: 'resolve', request_id: conflict.request_id, choice: 'remote', nonce: randomUUID(), now: Date.now() });
                          runtime.wake(); setVersion(v => v + 1);
                        })}
                      />
                    </View>
                  ))}
                </View>
              ) : null}
            </View>

            {/* Phone Timeline view renders inline inside the single-column pane; FlatList stays mounted underneath on hide */}
            {!pane.persistent && !home && viewMode === 'timeline' ? (
              <WorkTimelineView
                tier={pane.tier}
                labelWidth={pane.timelineLabelWidth}
                sidebarDocked={pane.timelineSidebarDocked}
                kind={kind}
                timeline={timeline}
                loading={timelineLoading}
                selectedId={selected}
                query={deferredQuery}
                scale={timelineScale}
                onScaleChange={setTimelineScale}
                onOpenDetail={id => { setReading(null); setForm(null); setSelected(id); }}
              />
            ) : null}

            {activeTab === 'trash' && !home ? (
              <ScrollView style={styles.fill} contentContainerStyle={pane.persistent ? styles.splitListContent : styles.compactListContent}>
                {trashedItems.length > 0 ? (
                  <View style={styles.trashTopBar}>
                    <MainWindowOptionButton disabled={busy} label={t('umedaWork.trash.emptyTrash')} onPress={confirmEmptyTrash} />
                  </View>
                ) : null}
                {trashedItems.length === 0 ? (
                  <View style={styles.emptyWrap}>
                    <Text style={styles.emptyTitle}>{t('umedaWork.trash.empty')}</Text>
                    <Text style={styles.notice}>{t('umedaWork.trash.emptyHint')}</Text>
                  </View>
                ) : (
                  trashedItems.map(entry => (
                    <View key={entry.id} style={styles.trashCardRow}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => { setReading(null); setForm(null); setSelected(entry.id); }}
                        style={styles.trashCardBody}
                      >
                        <Text numberOfLines={2} style={styles.rowTitleDone}>{entry.title}</Text>
                        <Text style={styles.percentText}>
                          {`${t(`umedaWork.kind.${entry.kind}`)}${typeof entry.deleted_at === 'number' ? ` · ${formatRecordTimestamp(entry.deleted_at)}` : ''}`}
                        </Text>
                      </Pressable>
                      <View style={styles.trashCardActions}>
                        <MainWindowOptionButton disabled={busy} label={t('umedaWork.trash.restore')} onPress={() => restoreTrashedItem(entry)} />
                        <MainWindowOptionButton disabled={busy} label={t('umedaWork.trash.purge')} onPress={() => confirmPurgeItem(entry)} />
                      </View>
                    </View>
                  ))
                )}
              </ScrollView>
            ) : (
            <FlatList
              testID="work.list"
              style={!pane.persistent && !home && viewMode === 'timeline' ? styles.hidden : styles.fill}
              data={listRows}
              keyExtractor={row => row.id}
              contentContainerStyle={pane.persistent ? styles.splitListContent : styles.compactListContent}
              ListEmptyComponent={
                listLoading
                  ? <View style={styles.emptyWrap}><ActivityIndicator color={colors.textSecondary} /></View>
                  : error
                    ? undefined
                    : (
                      <View style={styles.emptyWrap}>
                        <Text style={styles.notice}>
                          {t(home ? 'umedaWork.home.empty' : (deferredQuery || statusFilter !== 'all') ? 'umedaWork.noResults' : 'umedaWork.empty', { kind: t(`umedaWork.kind.${kind}`) })}
                        </Text>
                      </View>
                    )
              }
              renderItem={renderRow}
              ListFooterComponent={next ? (
                <View style={styles.loadMoreWrap}>
                  <MainWindowOptionButton label={t('umedaWork.more')} onPress={() => { pages.current++; setVersion(v => v + 1); }} />
                </View>
              ) : undefined}
            />
            )}

            {/* iOS thumb-friendly floating + create button anchored cleanly at bottom-right */}
            {!pane.persistent && !home && !hasDetail && viewMode === 'list' && activeTab !== 'trash' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={newItemLabel}
                testID="work.fabCreate"
                disabled={!!form || busy}
                onPress={() => setForm({ kind })}
                style={({ pressed }) => [
                  styles.fab,
                  pressed && styles.rowPressed,
                  (!!form || busy) && styles.disabledControl,
                ]}
              >
                <Plus size={iconSize.xl} strokeWidth={iconStroke.medium} color={colors.ctaText} />
              </Pressable>
            ) : null}
          </View>

          {/* iPad Full-Width Timeline Workspace (per 03-desktop-work-timeline.html) */}
          {isTabletTimeline ? (
            <View testID="work.timelineWorkspace" style={styles.tabletTimelineWorkspace}>
              <View style={styles.tabletTimelineHeader}>
                <View style={styles.tabletTimelineHeaderLeft}>
                  <Text numberOfLines={1} style={styles.headerTitle}>{t('umedaWork.title')}</Text>
                  {sync ? (
                    <View style={styles.syncInline}>
                      <View style={[
                        styles.syncDot,
                        { backgroundColor: syncTone === 'error' ? colors.statusError : syncTone === 'queued' ? colors.activeGlyph : colors.statusDone },
                      ]} />
                    </View>
                  ) : null}
                  {renderKindTabs(true)}
                </View>

                <View style={styles.tabletTimelineHeaderRight}>
                  {renderViewModeSegmented()}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={newItemLabel}
                    disabled={!!form || busy}
                    onPress={() => { setForm({ kind }); setTimelineDrawerOpen(true); }}
                    style={({ pressed }) => [styles.createPill, pressed && styles.rowPressed, (!!form || busy) && styles.disabledControl]}
                  >
                    <Plus size={iconSize.sm} strokeWidth={iconStroke.medium} color={colors.ctaText} />
                    <Text numberOfLines={1} style={styles.createPillText}>{newItemLabel}</Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.tabletTimelineBody}>
                <View style={styles.fill}>
                  <WorkTimelineView
                    tier={pane.tier}
                    labelWidth={pane.timelineLabelWidth}
                    sidebarDocked={pane.timelineSidebarDocked && !timelineDrawerOpen}
                    kind={kind}
                    timeline={timeline}
                    loading={timelineLoading}
                    selectedId={selected}
                    query={deferredQuery}
                    scale={timelineScale}
                    onScaleChange={setTimelineScale}
                    onOpenDetail={id => { setReading(null); setForm(null); setSelected(id); setTimelineDrawerOpen(true); }}
                  />
                </View>

                {timelineDrawerOpen && (selected || form || reading !== null) ? (
                  <View
                    testID="work.timeline.detailDrawer"
                    style={[styles.timelineDetailDrawer, { width: pane.tier === 'tablet-wide' ? 420 : 380 }]}
                  >
                    {renderDetailBodyContent(true)}
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* Standard Detail Pane (iPad List Mode right column & iPhone full-screen detail) */}
          <View
            testID="work.detailPane"
            accessibilityElementsHidden={(!pane.persistent && !hasDetail) || isTabletTimeline}
            importantForAccessibility={(!pane.persistent && !hasDetail) || isTabletTimeline ? 'no-hide-descendants' : 'auto'}
            style={[styles.detailPane, ((!pane.persistent && !hasDetail) || isTabletTimeline) && styles.hidden]}
          >
            <SwipeBackContainer enabled={!pane.persistent && hasDetail} onSwipeBack={back} testID="work.detailSwipeBack">
              {renderDetailBodyContent(false)}
            </SwipeBackContainer>
          </View>
        </View>
      )}
    </View>
  );
}

function WorkForm({ kind, item, saved, cancelRef }: { kind: WorkItemKind; item?: WorkItem; saved(): void; cancelRef: MutableRefObject<NavigationLeaveGuard | null> }) {
  const { t } = useTranslation(), styles = useThemedStyles(makeStyles), { colors } = useTheme();
  const original = splitWorkDescription(item?.description ?? '');
  const [title, setTitle] = useState(item?.title ?? ''), [body, setBody] = useState(original.body), [status, setStatus] = useState(item?.status ?? (kind === 'task' ? 'todo' : 'doing'));
  const [percent, setPercent] = useState(item?.progress ? String(item.progress.percent) : ''), [basis, setBasis] = useState(item?.progress?.basis ?? '');
  const [recordedAtText, setRecordedAtText] = useState('');
  const [goals, setGoals] = useState(item?.goal_ids ?? []), [projects, setProjects] = useState(item?.project_ids ?? []), [targets, setTargets] = useState<WorkItemSummary[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const attempt = useRef<{ payload: string; id: string } | null>(null), lock = useRef(false), alive = useRef(true);
  const navigation = usePrimaryNavigation();
  const [leaving, setLeaving] = useState(false), disablePrevention = useRef<() => void>(() => {});
  const dirty = title !== (item?.title ?? '') || body !== original.body || status !== (item?.status ?? (kind === 'task' ? 'todo' : 'doing'))
    || percent !== (item?.progress ? String(item.progress.percent) : '') || basis !== (item?.progress?.basis ?? '') || !!recordedAtText.trim()
    || JSON.stringify(goals) !== JSON.stringify(item?.goal_ids ?? []) || JSON.stringify(projects) !== JSON.stringify(item?.project_ids ?? []);
  const guard = useCallback<NavigationLeaveGuard>(leave => {
    if (lock.current) return;
    if (!dirty) { leave(); return; }
    Alert.alert(t('devices.companions.automation.unsavedTitle'), t('devices.companions.automation.unsavedBody'), [
      { text: t('shared.cancel'), style: 'cancel' },
      { text: t('devices.companions.automation.discard'), style: 'destructive', onPress: () => { setLeaving(true); disablePrevention.current(); leave(); } },
    ]);
  }, [dirty, t]);
  disablePrevention.current = usePreventRemove(!leaving && (dirty || busy), ({ repeat }) => guard(repeat));
  useLayoutEffect(() => {
    cancelRef.current = guard;
    const unregister = navigation?.registerLeaveGuard(guard);
    return () => { if (cancelRef.current === guard) cancelRef.current = null; unregister?.(); };
  }, [cancelRef, navigation, guard]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let current = true; const runtime = mobileWork();
    if (!runtime) return;
    void (async () => {
      const values: WorkItemSummary[] = [];
      for (const group of ['project', 'goal'] as const) {
        if (kind === 'goal' || (kind === 'project' && group === 'project')) continue;
        let after: string | null = null;
        do { const page = await runtime.execute({ operation: 'list', kind: group, limit: 50, ...(after ? { after } : {}) }); if (!current) return; values.push(...(page.items ?? [])); after = page.next_after ?? null; } while (after);
      }
      if (current) setTargets(values);
    })().catch(() => { if (current) setError(t('umedaWork.loadFailed')); });
    return () => { current = false; };
  }, [kind, t]);
  const save = useCallback(async () => {
    if (lock.current || !title.trim()) return;
    if (kind !== 'task' && percent && (!Number.isFinite(Number(percent)) || Number(percent) < 0 || Number(percent) > 100 || !basis.trim())) { setError(t('umedaWork.progressNeedsBasis')); return; }
    const parsedRecordedAt = recordedAtText.trim() ? parseFlexibleWorkDateTime(recordedAtText) : null;
    if (recordedAtText.trim() && parsedRecordedAt === null) { setError(t('umedaWork.progressTimeInvalid')); return; }
    lock.current = true; setBusy(true); setError('');
    const fields = { title, description: body + original.metadataSuffix, project_ids: projects, goal_ids: goals };
    const isHistoricalBackfill = Boolean(item && kind !== 'task' && parsedRecordedAt !== null && item.progress && parsedRecordedAt < (item.progress.recorded_at ?? item.updated_at));
    const omitProgress = isHistoricalBackfill && !percent;
    const progressPatch = kind === 'task' || omitProgress ? {} : { progress: !percent ? null : { percent: Number(percent), basis: basis.trim() } };
    const content = item
      ? {
          operation: 'update' as const,
          summary: (parsedRecordedAt !== null && basis.trim()) ? basis.trim() : t('umedaWork.editedSummary', { title }),
          ...(parsedRecordedAt !== null ? { recorded_at: parsedRecordedAt } : {}),
          changes: [{ id: item.id, expected_revision: item.revision, ...fields, status, ...progressPatch }],
        }
      : { operation: 'create' as const, kind, ...fields };
    const serialized = JSON.stringify(content);
    if (attempt.current?.payload !== serialized) attempt.current = { payload: serialized, id: randomUUID() };
    try {
      const runtime = mobileWork(); if (!runtime) throw new Error('WORK_CONTEXT_CHANGED');
      await runtime.execute({ ...content, request_id: attempt.current.id } as WorkManagementRequest);
      if (alive.current) saved();
    } catch (failure) { if (alive.current) setError(failure instanceof Error && failure.message.includes('WORK_VERSION_CONFLICT') ? t('umedaWork.conflict') : t('umedaWork.saveFailed')); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }, [title, body, status, kind, percent, basis, recordedAtText, projects, goals, item, original.metadataSuffix, saved, t]);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.formRoot}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.formContent}>
        <View style={styles.detailMeasure}>
          <Text style={styles.sectionTitle}>{t('umedaWork.name')}</Text>
          <TextInput
            accessibilityLabel={t('umedaWork.name')}
            value={title}
            onChangeText={setTitle}
            maxLength={300}
            placeholder={t('umedaWork.name')}
            placeholderTextColor={colors.textPlaceholder}
            style={styles.input}
          />

          <Text style={styles.sectionTitle}>{t('umedaWork.description')}</Text>
          <TextInput
            accessibilityLabel={t('umedaWork.description')}
            multiline
            value={body}
            onChangeText={setBody}
            maxLength={8000 - original.metadataSuffix.length}
            placeholder={t('umedaWork.formHint')}
            placeholderTextColor={colors.textPlaceholder}
            style={[styles.input, styles.multilineInput]}
          />

          {item ? (
            <>
              <Text style={styles.sectionTitle}>{t('umedaWork.status')}</Text>
              <View style={styles.formChipsRow}>
                {statuses.map(value => (
                  <MainWindowOptionButton
                    key={value}
                    selected={status === value}
                    label={t(`umedaWork.state.${value}`)}
                    onPress={() => setStatus(value)}
                  />
                ))}
              </View>
            </>
          ) : null}

          {item && kind !== 'task' ? (
            <>
              <Text style={styles.sectionTitle}>{t('umedaWork.progressTime')}</Text>
              <TextInput
                accessibilityLabel={t('umedaWork.progressTime')}
                value={recordedAtText}
                onChangeText={setRecordedAtText}
                maxLength={19}
                placeholder="YYYY-MM-DD HH:mm"
                placeholderTextColor={colors.textPlaceholder}
                style={styles.input}
              />
              <Text style={styles.notice}>{t('umedaWork.progressTimeHint')}</Text>
              <Text style={styles.sectionTitle}>{t('umedaWork.progress')}</Text>
              <TextInput
                accessibilityLabel={t('umedaWork.progress')}
                value={percent}
                onChangeText={setPercent}
                keyboardType="decimal-pad"
                maxLength={6}
                placeholderTextColor={colors.textPlaceholder}
                style={styles.input}
              />
              <TextInput
                accessibilityLabel={t('umedaWork.note')}
                value={basis}
                onChangeText={setBasis}
                multiline
                maxLength={2000}
                placeholder={t('umedaWork.note')}
                placeholderTextColor={colors.textPlaceholder}
                style={[styles.input, styles.noteInput]}
              />
            </>
          ) : null}

          {targets.length ? (
            <>
              <Text style={styles.sectionTitle}>{t('umedaWork.linkOptional')}</Text>
              <View style={styles.formChipsRow}>
                {targets.map(value => {
                  const ids = value.kind === 'goal' ? goals : projects, set = value.kind === 'goal' ? setGoals : setProjects;
                  return (
                    <MainWindowOptionButton
                      key={value.id}
                      selected={ids.includes(value.id)}
                      label={value.title}
                      onPress={() => set(current => current.includes(value.id) ? current.filter(id => id !== value.id) : [...current, value.id])}
                    />
                  );
                })}
              </View>
            </>
          ) : null}

          {error ? <Text accessibilityRole="alert" style={styles.notice}>{error}</Text> : null}

          <View style={styles.formSaveWrap}>
            <MainWindowOptionButton label={t('umedaWork.save')} disabled={busy || !title.trim()} onPress={() => void save()} />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export default function WorkScreen({ home = false }: { home?: boolean }) {
  const owner = useSyncExternalStore(subscribeMobileAuthOwner, getMobileAuthOwner), generation = useSelfHostedRelayRouteGeneration();
  const { item } = useLocalSearchParams<{ item?: string }>();
  const initialId = typeof item === 'string' && item.length > 0 && item.length <= 200 ? item : null;
  return <WorkContent key={`${owner.accountKey}:${owner.generation}:${generation}:${initialId}`} initialId={initialId} home={home} />;
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  panes: { flex: 1, flexDirection: 'row' },
  singlePane: { flexDirection: 'column' },
  listPane: { position: 'relative', backgroundColor: colors.surface },
  listPaneSplit: { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  detailPane: { flex: 1, minWidth: 0, backgroundColor: colors.surfaceElevated },
  fill: { flex: 1, minWidth: 0 },
  hidden: { display: 'none' },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },

  /* iPhone Stitch single-row top bar */
  phoneTopBar: {
    minHeight: 56,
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
  phoneTopCenter: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  phoneHeaderTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  phoneTopActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },

  /* iPad Full-Width Timeline Workspace */
  tabletTimelineWorkspace: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surface,
  },
  tabletTimelineHeader: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
    flexWrap: 'wrap',
  },
  tabletTimelineHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flexShrink: 1,
    minWidth: 0,
  },
  tabletTimelineHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
  },
  tabletTimelineBody: {
    flex: 1,
    flexDirection: 'row',
    minHeight: 0,
  },
  timelineDetailDrawer: {
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },

  /* iPad right detail pane top utility bar */
  tabletDetailUtilityBar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  utilityTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },

  /* List pane header */
  compactListHeader: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  splitListHeader: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  titleIdentity: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  headerTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    flexShrink: 0,
  },
  syncInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
    minWidth: 0,
  },
  syncDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  syncStatusText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    flexShrink: 1,
  },
  createPill: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.cta,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  createPillText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  homeActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },

  /* Segmented control */
  segmentedTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.container,
    padding: spacing.xs,
    gap: spacing.xs,
  },
  compactSegmentedTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  segmentItem: {
    flex: 1,
    minHeight: 40,
    borderRadius: radius.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  compactSegmentItem: {
    minHeight: 32,
    borderRadius: radius.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  segmentItemActive: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.border,
  },
  segmentLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  segmentLabelActive: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  segmentCount: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
    fontVariant: ['tabular-nums'],
  },
  segmentCountActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    fontFamily: monoFont,
    fontVariant: ['tabular-nums'],
  },

  /* Compact search bar */
  searchBar: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.container,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  clearSearchBtn: {
    width: 44,
    height: 44,
    marginRight: -spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Status filter pills */
  filterPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  filterPillHit: {
    minHeight: 40,
    justifyContent: 'center',
  },
  filterPill: {
    height: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: 'transparent',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterPillActive: {
    backgroundColor: colors.cta,
    borderColor: colors.cta,
  },
  filterPillText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  filterPillTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },

  /* Conflict card */
  conflictCard: {
    padding: spacing.md,
    borderRadius: radius.container,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    gap: spacing.sm,
  },
  conflictActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },

  /* List content & project groups */
  compactListContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxl * 3,
  },
  splitListContent: {
    paddingBottom: spacing.xxl,
  },
  cardGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
    backgroundColor: 'transparent',
  },
  splitGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
    backgroundColor: colors.surface,
  },
  groupHeaderLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  groupAccentBar: {
    width: 4,
    height: 14,
    borderRadius: radius.pill,
  },
  groupTitle: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  groupMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
    fontVariant: ['tabular-nums'],
  },

  /* Task rows */
  cardRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.xs,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surfaceElevated,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  cardRowFirst: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.container,
    borderTopRightRadius: radius.container,
  },
  cardRowLast: {
    borderBottomLeftRadius: radius.container,
    borderBottomRightRadius: radius.container,
    marginBottom: spacing.md,
  },
  cardRowSelected: {
    backgroundColor: colors.surfaceChip,
  },
  splitRow: {
    position: 'relative',
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.sm,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surfaceElevated,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  splitRowSelected: {
    backgroundColor: colors.surfaceChip,
  },
  splitRowAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: colors.activeGlyph,
  },
  checkTarget: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkCircleDone: {
    backgroundColor: colors.statusDone,
    borderColor: colors.statusDone,
  },
  kindDotSlot: {
    width: 28,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  kindPaletteBar: {
    width: 4,
    height: 18,
    borderRadius: radius.micro,
  },
  viewModeTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  viewModeBtn: {
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewModeBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  viewModeLabel: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  viewModeLabelActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  relatedSection: {
    gap: spacing.sm,
  },
  relatedList: {
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    overflow: 'hidden',
  },
  relatedRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  relatedBar: {
    width: 3,
    height: 16,
    borderRadius: radius.micro,
  },
  relatedTaskBody: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  relatedTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowPressed: { opacity: 0.72 },
  disabledControl: { opacity: 0.46 },
  rowTextBlock: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  rowTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  rowTitleDone: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
    textDecorationLine: 'line-through',
  },
  rowMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceChip,
  },
  statusPillOutlined: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  statusPillDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  statusPillTextNeutral: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  statusPillTextBlocked: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  percentText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
    fontVariant: ['tabular-nums'],
  },

  /* iOS thumb-friendly FAB */
  fab: {
    position: 'absolute',
    right: spacing.lg,
    bottom: spacing.lg,
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    backgroundColor: colors.homeListFab,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.homeListFabBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Detail surface */
  detailContentWide: {
    paddingHorizontal: spacing.xxl,
    paddingVertical: spacing.xl,
  },
  detailContentCompact: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
  },
  detailMeasure: {
    width: '100%',
    maxWidth: 680,
    gap: spacing.lg,
  },
  detailActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  detailKindTag: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceChip,
  },
  detailActionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  detailActionPrimary: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailActionBtn: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceChip,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  actionBtnPrimaryText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  actionBtnText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  detailTitle: {
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },

  /* Aligned metadata card */
  metaCard: {
    borderRadius: radius.container,
    backgroundColor: colors.chatCodeSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderTranslucent,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  metaRow: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  metaFieldLabel: {
    width: 80,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  metaValueSlot: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
  },
  metaStatusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  metaStatusDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  metaLinkWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  metaLinkPill: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  metaLinkText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  progressSlot: {
    flex: 1,
    maxWidth: 260,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  progressTrack: {
    flex: 1,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceChip,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.pill,
  },
  metaBasisRow: {
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },

  /* Body preview & interactive checklist */
  bodySection: {
    gap: spacing.md,
  },
  bodyHeading: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  bodyParagraph: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodyRelaxed,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  checklistRow: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: 2,
  },
  checklistBox: {
    width: 18,
    height: 18,
    marginTop: 1,
    borderRadius: radius.micro,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  checklistBoxDone: {
    backgroundColor: colors.statusDone,
    borderColor: colors.statusDone,
  },
  bulletDot: {
    width: 6,
    height: 6,
    marginTop: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.textTertiary,
    flexShrink: 0,
  },
  checklistText: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  checklistTextDone: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
    textDecorationLine: 'line-through',
  },
  bodyActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingTop: spacing.xs,
  },

  /* Progress timeline */
  timelineSection: {
    paddingTop: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.md,
  },
  timelineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  sectionTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
  },
  actorLegend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  actorDotUser: {
    width: 8,
    height: 8,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.textPrimary,
    backgroundColor: colors.surfaceElevated,
  },
  actorDotAgent: {
    width: 8,
    height: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.textPrimary,
  },
  timelineList: {
    gap: 0,
  },
  timelineRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  timelineDotSlot: {
    width: 12,
    paddingTop: 5,
    alignItems: 'center',
    flexShrink: 0,
  },
  timelineRail: {
    width: StyleSheet.hairlineWidth,
    flex: 1,
    marginTop: 4,
    backgroundColor: colors.border,
  },
  timelineBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingBottom: spacing.sm,
  },
  recordMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
    fontVariant: ['tabular-nums'],
  },
  recordSummary: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },

  /* Empty & utility */
  detailEmpty: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  emptyIconCircle: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceChip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  emptyWrap: {
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadMoreWrap: {
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  notice: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },

  /* Form */
  formRoot: { flex: 1, backgroundColor: colors.surfaceElevated },
  formContent: { padding: spacing.lg, paddingBottom: spacing.xxl },
  input: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.control,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
  },
  multilineInput: {
    minHeight: 160,
    textAlignVertical: 'top',
    lineHeight: lineHeight.body,
  },
  noteInput: {
    minHeight: 88,
    textAlignVertical: 'top',
    lineHeight: lineHeight.bodySmall,
  },
  formChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  formSaveWrap: {
    paddingTop: spacing.sm,
  },
  groupTitleTrashed: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    textDecorationLine: 'line-through',
    flexShrink: 1,
  },
  trashedBadgeText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  trashedParentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  trashedParentChip: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceChip,
  },
  trashedParentChipText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    textDecorationLine: 'line-through',
  },
  trashedInlineAction: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radius.micro,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  trashedInlineActionText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  metaLinkTextTrashed: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    textDecorationLine: 'line-through',
    flexShrink: 1,
  },
  trashedParentBanner: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    gap: spacing.sm,
  },
  trashedParentBannerItem: {
    gap: spacing.xs,
  },
  trashedBannerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  trashTopBar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: spacing.sm,
  },
  trashCardRow: {
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    gap: spacing.sm,
  },
  trashCardBody: {
    gap: spacing.xs,
  },
  trashCardActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
});
