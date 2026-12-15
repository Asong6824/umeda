import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { useTranslation } from 'react-i18next';
import { Check, ChevronRight, Link2, ListTodo, Menu, Pencil, Plus, Search, X } from 'lucide-react-native';
import type { WorkItem, WorkItemKind, WorkItemStatus, WorkItemSummary, WorkManagementRequest, WorkProgressRecord, WorkRecordSummary } from '@cindy/maker-shared/work-management';
import { splitWorkDescription } from '@cindy/maker-shared/work-management';
import type { WorkSyncStatus, WorkConflict } from '@cindy/maker-shared/work-replication';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowOptionButton } from '@/components/MobilePrimitives';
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
  buildWorkListRows,
  formatRecordTimestamp,
  parseWorkBodyBlocks,
  resolveSyncTone,
  stripWikiLinks,
  WORK_STATUS_FILTERS,
  type WorkListRow,
  type WorkStatusFilter,
} from './workListHelpers';

const kinds: WorkItemKind[] = ['task', 'project', 'goal'];
const statuses: WorkItemStatus[] = ['todo', 'doing', 'done', 'blocked', 'cancelled'];

function groupAccentColor(colors: ThemeColors, accentIndex: number): string {
  const palette = [colors.permAutoAccent, colors.statusAccent, colors.statusDone, colors.borderStrong];
  return palette[accentIndex % palette.length];
}

function statusBadgeColors(colors: ThemeColors, status: WorkItemStatus) {
  switch (status) {
    case 'doing':
      return { dot: colors.statusAccent, tone: 'doing' as const };
    case 'blocked':
      return { dot: colors.statusError, tone: 'blocked' as const };
    case 'done':
      return { dot: colors.statusDone, tone: 'done' as const };
    default:
      return { dot: colors.borderStrong, tone: 'neutral' as const };
  }
}

function WorkContent({ initialId, home }: { initialId: string | null; home: boolean }) {
  const { t } = useTranslation(), router = useRouter(), styles = useThemedStyles(makeStyles), { colors } = useTheme();
  const window = useAdaptiveWindow(), pane = workPaneLayout(window), navigation = usePrimaryNavigation(), push = useGuardedPush();
  const [runtime] = useState(mobileWork), [kind, setKind] = useState<WorkItemKind>('task');
  const [query, setQuery] = useState(''), deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState<WorkStatusFilter>('all');
  const [items, setItems] = useState<WorkItemSummary[]>([]), [next, setNext] = useState<string | null>(null);
  const [kindCounts, setKindCounts] = useState<Partial<Record<WorkItemKind, number>>>({});
  const [relatedTitles, setRelatedTitles] = useState<Record<string, string>>({});
  const [version, setVersion] = useState(0), [selected, setSelected] = useState<string | null>(initialId), [item, setItem] = useState<WorkItem | null>(null);
  const [records, setRecords] = useState<WorkRecordSummary[]>([]), [before, setBefore] = useState<number | null>(null);
  const [sync, setSync] = useState<WorkSyncStatus | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [form, setForm] = useState<{ kind: WorkItemKind; item?: WorkItem } | null>(null), [reading, setReading] = useState<string | null>(null);
  const alive = useRef(true), lock = useRef(false), pages = useRef(1);
  const cancelForm = useRef<NavigationLeaveGuard | null>(null), chooseFirstRecent = useRef(home && pane.persistent);
  const [listLoading, setListLoading] = useState(true), [detailError, setDetailError] = useState(false);
  const hasDetail = !!selected || !!form || reading !== null;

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
      const all: WorkItemSummary[] = []; let after: string | null = null;
      for (let n = 0; n < pages.current; n++) {
        const page = await runtime.execute({ operation: 'list', kind, query: deferredQuery, limit: 50, ...(after ? { after } : {}) });
        if (!current) return;
        all.push(...(page.items ?? [])); after = page.next_after ?? null; if (!after) break;
      }
      setItems(all); setNext(after);
      setKindCounts(prev => ({ ...prev, [kind]: all.length }));
      if (!deferredQuery) {
        const nextCounts: Partial<Record<WorkItemKind, number>> = { [kind]: all.length };
        const titles: Record<string, string> = {};
        if (kind === 'project' || kind === 'goal') {
          for (const entry of all) titles[entry.id] = entry.title;
        }
        const otherKinds = kinds.filter(k => k !== kind);
        await Promise.all(otherKinds.map(async otherKind => {
          try {
            const page = await runtime.execute({ operation: 'list', kind: otherKind, limit: 50 });
            if (!current) return;
            const list = page.items ?? [];
            nextCounts[otherKind] = list.length;
            if (otherKind === 'project' || otherKind === 'goal') {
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
  }, [runtime, home, kind, deferredQuery, version, t]);

  useEffect(() => {
    let current = true;
    setItem(null); setRecords([]); setBefore(null); setDetailError(false);
    if (runtime && selected) void runtime.execute({ operation: 'get', id: selected }).then(result => {
      if (current) { setItem(result.item ?? null); setDetailError(!result.item); setRecords(result.records ?? []); setBefore(result.next_before_record ?? null); }
    }).catch(() => { if (current) setDetailError(true); });
    return () => { current = false; };
  }, [runtime, selected, version, t]);

  const perform = async (operation: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await operation(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error && failure.message.includes('WORK_VERSION_CONFLICT') ? t('umedaWork.conflict') : t('umedaWork.sync.failed')); }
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

  const back = () => {
    if (lock.current) return;
    if (reading !== null) setReading(null);
    else if (form) { if (cancelForm.current) cancelForm.current(() => setForm(null)); else setForm(null); }
    else if (selected) { setSelected(null); setItem(null); }
    else if (router.canGoBack()) router.back(); else router.replace('/');
  };

  const openRecord = (record: WorkProgressRecord) => setReading([
    record.summary,
    ...record.changes.map(c => `## ${c.after.title}\n\n${t('umedaWork.status')}: ${t(`umedaWork.state.${c.after.status}`)}\n\n${splitWorkDescription(c.after.description).body}`),
    ...record.verification.map(v => `${v.description}\n\n${v.evidence ?? ''}`),
  ].join('\n\n'));

  const listRows = useMemo(() => buildWorkListRows(items, {
    groupByProject: !home && kind === 'task',
    projectTitles: relatedTitles,
    ungroupedLabel: t('umedaWork.tabs.task'),
    statusFilter: home ? 'all' : statusFilter,
  }), [items, home, kind, relatedTitles, statusFilter, t]);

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
    const tone = statusBadgeColors(colors, status);
    const pillStyle = tone.tone === 'blocked' ? styles.statusPillOutlined : styles.statusPill;
    const textStyle = tone.tone === 'doing'
      ? styles.statusPillTextDoing
      : tone.tone === 'blocked'
        ? styles.statusPillTextBlocked
        : tone.tone === 'done'
          ? styles.statusPillTextDone
          : styles.statusPillTextNeutral;
    return (
      <View style={pillStyle}>
        <Text style={textStyle}>{t(`umedaWork.state.${status}`)}</Text>
      </View>
    );
  };

  const renderRow = ({ item: row }: { item: WorkListRow }) => {
    if (row.rowType === 'group') {
      const accent = groupAccentColor(colors, row.accentIndex);
      return (
        <View style={pane.persistent ? styles.splitGroupHeader : styles.cardGroupHeader}>
          <View style={styles.groupHeaderLeft}>
            <View style={[styles.groupAccentBar, { backgroundColor: accent }]} />
            <Text numberOfLines={1} style={styles.groupTitle}>{row.title}</Text>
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
    const badge = statusBadgeColors(colors, value.status);
    const accent = groupAccentColor(colors, row.accentIndex);

    const rowContainerStyle = pane.persistent
      ? [styles.splitRow, isSelected && styles.splitRowSelected]
      : [
          styles.cardRow,
          !row.grouped && row.isFirstInGroup && styles.cardRowFirst,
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
                : { borderColor: value.status === 'doing' ? accent : badge.dot },
            ]}>
              {isDone ? <Check size={iconSize.xs} strokeWidth={iconStroke.bold} color={colors.ctaText} /> : null}
            </View>
          </Pressable>
        ) : (
          <View style={styles.kindDotSlot}>
            <View style={[styles.kindDot, { backgroundColor: badge.dot }]} />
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
          </View>
          {!pane.persistent ? (
            <ChevronRight size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
          ) : null}
        </Pressable>
      </View>
    );
  };

  return (
    <View style={[styles.root, { paddingLeft: window.insets.left, paddingRight: window.insets.right, paddingBottom: window.insets.bottom, paddingTop: Platform.OS === 'ios' ? 0 : window.insets.top }]}>
      <SimpleStackHeader
        title={form ? t(form.item ? 'umedaWork.editItem' : 'umedaWork.newItem', { kind: t(`umedaWork.kind.${form.kind}`) }) : pane.persistent || !item ? t(home ? 'umedaWork.home.title' : 'umedaWork.title') : item.title}
        onBack={home && !hasDetail ? undefined : back}
        leading={home && !hasDetail && navigation && !navigation.persistent ? (
          <HomeHeaderGlassButton accessibilityLabel={t('devices.list.a11y.openMenu')} onPress={navigation.openMenu} testID="home.primaryMenu">
            <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          </HomeHeaderGlassButton>
        ) : undefined}
      />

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
          <View
            testID="work.listPane"
            accessibilityElementsHidden={!pane.persistent && hasDetail}
            importantForAccessibility={!pane.persistent && hasDetail ? 'no-hide-descendants' : 'auto'}
            style={[
              styles.listPane,
              pane.persistent ? [styles.listPaneSplit, { width: pane.listWidth }] : styles.fill,
              !pane.persistent && hasDetail && styles.hidden,
            ]}
          >
            {/* Clean header row: Title + strictly vertically centered inline sync dot/status + primary create pill */}
            <View style={pane.persistent ? styles.splitListHeader : styles.compactListHeader}>
              <View style={styles.titleRow}>
                <View style={styles.titleIdentity}>
                  <Text numberOfLines={1} style={styles.headerTitle}>
                    {home ? t('umedaWork.home.recent') : t('umedaWork.title')}
                  </Text>
                  {sync ? (
                    <View style={styles.syncInline}>
                      <View style={[
                        styles.syncDot,
                        { backgroundColor: syncTone === 'error' ? colors.statusError : syncTone === 'queued' ? colors.statusAccent : colors.statusDone },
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
                  <View accessibilityRole="tablist" style={styles.segmentedTrack}>
                    {kinds.map(value => {
                      const active = kind === value;
                      const count = kindCounts[value];
                      return (
                        <Pressable
                          key={value}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: active }}
                          onPress={() => { pages.current = 1; setKind(value); }}
                          style={[styles.segmentItem, active && styles.segmentItemActive]}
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
                  </View>

                  {/* Compact search input */}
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

                  {/* Horizontal scrollable status filter pills */}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterPillsRow}>
                    {WORK_STATUS_FILTERS.map(filter => {
                      const active = statusFilter === filter;
                      const label = filter === 'all' ? t('plugins.all') : t(`umedaWork.state.${filter}`);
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
                  </ScrollView>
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
                          setReading(`${t('umedaWork.sync.explanation')}\n\n${(['local', 'remote'] as const).map(side => `# ${t(`umedaWork.sync.${side}Version`)}\n\n${detail[side].map(v => `## ${v.title}\n\n${t(`umedaWork.state.${v.status}`)}${v.progress ? ` · ${v.progress.percent}% · ${v.progress.basis}` : ''}\n\n${splitWorkDescription(v.description).body}`).join('\n\n')}`).join('\n\n')}`);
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

            <FlatList
              testID="work.list"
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

            {/* iOS thumb-friendly floating + create button anchored cleanly at bottom-right above safe area */}
            {!pane.persistent && !home && !hasDetail ? (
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

          <View
            testID="work.detailPane"
            accessibilityElementsHidden={!pane.persistent && !hasDetail}
            importantForAccessibility={!pane.persistent && !hasDetail ? 'no-hide-descendants' : 'auto'}
            style={[styles.detailPane, !pane.persistent && !hasDetail && styles.hidden]}
          >
            {reading !== null ? (
              <MarkdownFileReader markdown={reading} />
            ) : form ? (
              <WorkForm
                cancelRef={cancelForm}
                key={form.item?.id ?? form.kind}
                kind={form.kind}
                item={form.item}
                saved={() => { setForm(null); setVersion(v => v + 1); }}
              />
            ) : selected ? (
              !item ? (
                detailError ? (
                  <View style={styles.detailEmpty}>
                    <Text style={styles.notice}>{t('umedaWork.loadFailed')}</Text>
                    <MainWindowOptionButton label={t('umedaWork.retry')} onPress={() => setVersion(v => v + 1)} />
                  </View>
                ) : (
                  <View style={styles.detailEmpty}><ActivityIndicator color={colors.textSecondary} /></View>
                )
              ) : (
                <ScrollView contentContainerStyle={pane.persistent ? styles.detailContentWide : styles.detailContentCompact}>
                  <View style={styles.detailMeasure}>
                    {/* Top detail actions */}
                    <View style={styles.detailActionBar}>
                      <View style={styles.detailKindTag}>
                        <Text style={styles.sectionTitle}>{t(`umedaWork.kind.${item.kind}`)}</Text>
                      </View>
                      <View style={styles.detailActionGroup}>
                        {item.kind === 'task' ? (
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => void perform(() => runtime.execute({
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
                      </View>
                    </View>

                    {/* Clean title */}
                    <Text style={styles.detailTitle}>{item.title}</Text>

                    {/* Strictly aligned metadata card */}
                    <View style={styles.metaCard}>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaFieldLabel}>{t('umedaWork.status')}</Text>
                        <View style={styles.metaValueSlot}>
                          <View style={styles.metaStatusChip}>
                            <View style={[styles.metaStatusDot, { backgroundColor: statusBadgeColors(colors, item.status).dot }]} />
                            <Text style={styles.actionBtnText}>{t(`umedaWork.state.${item.status}`)}</Text>
                          </View>
                        </View>
                      </View>

                      {item.project_ids.length > 0 || item.goal_ids.length > 0 ? (
                        <View style={styles.metaRow}>
                          <Text style={styles.metaFieldLabel}>{t('umedaWork.relatedProjects')}</Text>
                          <View style={styles.metaLinkWrap}>
                            {[...item.project_ids, ...item.goal_ids].map(id => {
                              const resolved = relatedTitles[id] ? stripWikiLinks(relatedTitles[id]) : t('umedaWork.openRelated');
                              return (
                                <Pressable
                                  key={id}
                                  accessibilityRole="button"
                                  disabled={busy}
                                  onPress={() => setSelected(id)}
                                  style={({ pressed }) => [styles.metaLinkPill, pressed && styles.rowPressed]}
                                >
                                  <Link2 size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.statusAccent} />
                                  <Text numberOfLines={1} style={styles.metaLinkText}>{resolved}</Text>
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
                                  backgroundColor: item.progress.percent >= 100 ? colors.statusDone : colors.statusAccent,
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

                    {/* Clean Markdown body + action checklist */}
                    {detailBlocks.length > 0 ? (
                      <View style={styles.bodySection}>
                        {detailBlocks.map((block, idx) => {
                          if (block.type === 'heading') {
                            return <Text key={`b-${idx}`} style={styles.bodyHeading}>{block.text}</Text>;
                          }
                          if (block.type === 'checklist') {
                            return (
                              <View key={`b-${idx}`} style={styles.checklistRow}>
                                <View style={[styles.checklistBox, block.checked && styles.checklistBoxDone]}>
                                  {block.checked ? <Check size={iconSize.xs} strokeWidth={iconStroke.bold} color={colors.ctaText} /> : null}
                                </View>
                                <Text style={block.checked ? styles.checklistTextDone : styles.checklistText}>{block.text}</Text>
                              </View>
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
                          {item.kind !== 'task' ? (
                            <MainWindowOptionButton
                              disabled={busy}
                              label={t('umedaWork.relatedTasks')}
                              onPress={() => void perform(async () => {
                                const related = await runtime.execute({ operation: 'list', ...(item.kind === 'goal' ? { goal_id: item.id } : { project_id: item.id }), kind: 'task', limit: 50 });
                                setReading((related.items ?? []).map(v => `- ${v.title} · ${t(`umedaWork.state.${v.status}`)}`).join('\n') || t('umedaWork.noRelatedTasks'));
                              })}
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : item.kind !== 'task' ? (
                      <View style={styles.bodyActionsRow}>
                        <MainWindowOptionButton
                          disabled={busy}
                          label={t('umedaWork.relatedTasks')}
                          onPress={() => void perform(async () => {
                            const related = await runtime.execute({ operation: 'list', ...(item.kind === 'goal' ? { goal_id: item.id } : { project_id: item.id }), kind: 'task', limit: 50 });
                            setReading((related.items ?? []).map(v => `- ${v.title} · ${t(`umedaWork.state.${v.status}`)}`).join('\n') || t('umedaWork.noRelatedTasks'));
                          })}
                        />
                      </View>
                    ) : null}

                    {/* Progress timeline distinguishing ○ user vs ● agent entries */}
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
                          {records.map(record => {
                            const isUser = record.actor?.kind === 'user';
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
                                  const full = await runtime.execute({ operation: 'record', request_id: record.request_id });
                                  if (full.record) openRecord(full.record);
                                })}
                              >
                                <View style={styles.timelineDotSlot}>
                                  <View style={isUser ? styles.actorDotUser : styles.actorDotAgent} />
                                </View>
                                <View style={styles.timelineBody}>
                                  <Text style={styles.recordMeta}>
                                    {`${formatRecordTimestamp(record.created_at)} · ${actorLabel}`}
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
                            const page = await runtime.execute({ operation: 'get', id: item.id, before_record: before });
                            setRecords(v => [...v, ...(page.records ?? [])]);
                            setBefore(page.next_before_record ?? null);
                          })}
                        />
                      ) : null}
                    </View>
                  </View>
                </ScrollView>
              )
            ) : (
              <View style={styles.detailEmpty}>
                <View style={styles.emptyIconCircle}>
                  <ListTodo size={iconSize.xl} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                </View>
                <Text style={styles.emptyTitle}>{t('umedaWork.home.continue')}</Text>
                <Text style={styles.notice}>{t('umedaWork.home.select')}</Text>
              </View>
            )}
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
  const [goals, setGoals] = useState(item?.goal_ids ?? []), [projects, setProjects] = useState(item?.project_ids ?? []), [targets, setTargets] = useState<WorkItemSummary[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const attempt = useRef<{ payload: string; id: string } | null>(null), lock = useRef(false), alive = useRef(true);
  const navigation = usePrimaryNavigation();
  const [leaving, setLeaving] = useState(false), disablePrevention = useRef<() => void>(() => {});
  const dirty = title !== (item?.title ?? '') || body !== original.body || status !== (item?.status ?? (kind === 'task' ? 'todo' : 'doing'))
    || percent !== (item?.progress ? String(item.progress.percent) : '') || basis !== (item?.progress?.basis ?? '')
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
    lock.current = true; setBusy(true); setError('');
    const fields = { title, description: body + original.metadataSuffix, project_ids: projects, goal_ids: goals };
    const content = item ? { operation: 'update' as const, summary: t('umedaWork.editedSummary', { title }), changes: [{ id: item.id, expected_revision: item.revision, ...fields, status, progress: kind === 'task' || !percent ? null : { percent: Number(percent), basis } }] } : { operation: 'create' as const, kind, ...fields };
    const serialized = JSON.stringify(content);
    if (attempt.current?.payload !== serialized) attempt.current = { payload: serialized, id: randomUUID() };
    try {
      const runtime = mobileWork(); if (!runtime) throw new Error('WORK_CONTEXT_CHANGED');
      await runtime.execute({ ...content, request_id: attempt.current.id } as WorkManagementRequest);
      if (alive.current) saved();
    } catch (failure) { if (alive.current) setError(failure instanceof Error && failure.message.includes('WORK_VERSION_CONFLICT') ? t('umedaWork.conflict') : t('umedaWork.saveFailed')); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }, [title, body, status, kind, percent, basis, projects, goals, item, original.metadataSuffix, saved, t]);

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
  fill: { flex: 1 },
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

  /* List pane header */
  compactListHeader: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
    gap: spacing.md,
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
    minHeight: 44,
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
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.xs,
    gap: spacing.xs,
  },
  segmentItem: {
    flex: 1,
    minHeight: 44,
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
    fontWeight: fontWeight.regular,
    color: colors.statusAccent,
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
    minHeight: 44,
    justifyContent: 'center',
  },
  filterPill: {
    height: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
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
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    marginTop: spacing.xs,
    backgroundColor: colors.chatCodeSurface,
    borderTopLeftRadius: radius.container,
    borderTopRightRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  splitGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.chatCodeSurface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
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
    width: 3,
    backgroundColor: colors.statusAccent,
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
  kindDot: {
    width: 8,
    height: 8,
    borderRadius: radius.pill,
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
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceChip,
  },
  statusPillOutlined: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  statusPillTextNeutral: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  statusPillTextDoing: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.statusAccent,
  },
  statusPillTextBlocked: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
  },
  statusPillTextDone: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.statusDone,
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
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailActionBtn: {
    minHeight: 44,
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
    borderColor: colors.border,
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
    width: 76,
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
    color: colors.statusAccent,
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

  /* Body preview & checklist */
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
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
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
    gap: spacing.sm,
  },
  timelineRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  timelineDotSlot: {
    width: 12,
    paddingTop: 5,
    alignItems: 'center',
    flexShrink: 0,
  },
  timelineBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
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
});
