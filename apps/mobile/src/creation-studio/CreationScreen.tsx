import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, Menu, Plus, Search, X } from 'lucide-react-native';
import type {
  CreationKind,
  CreationMetricComparisonRow,
  CreationOverviewStats,
  CreationRequest,
  CreationResponse,
  CreationSettings,
  CreationSyncStatus,
  CreationTemplate,
  CreationWorkDetail as CreationWorkDetailData,
  CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowEmptyState } from '@/components/MobilePrimitives';
import { QuietSyncIndicator } from '@/components/QuietSyncIndicator';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';
import { getMobileAuthOwner, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { workPaneLayout } from '@/navigation/primaryNavigationLayout';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { CreationAnalyticsView } from './CreationAnalyticsView';
import { CreationAssetsView } from './CreationAssetsView';
import { CreationBlogView } from './CreationBlogView';
import { CreationStampsView } from './CreationStampsView';
import { CreationTemplatesView } from './CreationTemplatesView';
import { CreationWorksView } from './CreationWorksView';
import { orderTemplatesForEvolution } from './creationHelpers';
import { mobileCreation, subscribeCreationChanges } from './runtime';

/** Two top-level spaces: social-media production (自媒体) and the personal website (个人网站). */
type CreationSpace = 'media' | 'site';
type StudioTab = 'works' | 'templates' | 'analytics' | 'assets' | 'articles' | 'stamps';
const SPACES: readonly CreationSpace[] = ['media', 'site'];
const SPACE_TABS: Record<CreationSpace, readonly StudioTab[]> = {
  media: ['works', 'templates', 'analytics', 'assets'],
  site: ['articles', 'stamps'],
};

function spaceOfTab(tab: StudioTab): CreationSpace {
  return tab === 'articles' || tab === 'stamps' ? 'site' : 'media';
}

function CreationContent() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const window = useAdaptiveWindow();
  const pane = workPaneLayout(window);
  const navigation = usePrimaryNavigation();
  const [runtime] = useState(mobileCreation);

  const [tab, setTabState] = useState<StudioTab>('works');
  const space = spaceOfTab(tab);
  // Switching spaces returns to the sub-page last used in that space.
  const lastTabBySpaceRef = useRef<Record<CreationSpace, StudioTab>>({ media: 'works', site: 'articles' });
  const setTab = useCallback((next: StudioTab) => {
    lastTabBySpaceRef.current[spaceOfTab(next)] = next;
    setTabState(next);
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  const [kindFilter, setKindFilter] = useState<CreationKind | 'all'>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [templateFilter, setTemplateFilter] = useState<string>('all');

  const [allWorks, setAllWorks] = useState<CreationWorkWithPublications[]>([]);
  const [works, setWorks] = useState<CreationWorkWithPublications[]>([]);
  const [stats, setStats] = useState<CreationOverviewStats | null>(null);
  const [templates, setTemplates] = useState<CreationTemplate[]>([]);
  const [templateComparisons, setTemplateComparisons] = useState<CreationMetricComparisonRow[]>([]);
  const [settings, setSettings] = useState<CreationSettings | null>(null);
  const [syncStatus, setSyncStatus] = useState<CreationSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [selectedBlogWorkId, setSelectedBlogWorkId] = useState<string | null>(null);
  const [selectedStampId, setSelectedStampId] = useState<string | null>(null);
  const [workDetail, setWorkDetail] = useState<CreationWorkDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [analyticsTemplateFilter, setAnalyticsTemplateFilter] = useState<string | null>(null);

  const [workCreateSignal, setWorkCreateSignal] = useState(0);
  const [blogCreateSignal, setBlogCreateSignal] = useState(0);
  const [stampCreateSignal, setStampCreateSignal] = useState(0);
  const [templateCreateSignal, setTemplateCreateSignal] = useState(0);
  const [assetCreateSignal, setAssetCreateSignal] = useState(0);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    return subscribeCreationChanges(() => {
      setSyncing(runtime?.isSyncing() ?? false);
      setVersion((v) => v + 1);
    });
  }, [runtime]);

  const execute = useCallback(
    async (req: CreationRequest): Promise<CreationResponse> => {
      if (!runtime) {
        return { ok: false, errorCode: 'CREATION_UNAVAILABLE', hint: t('umedaCreation.unavailable') };
      }
      return runtime.execute(req);
    },
    [runtime, t],
  );

  useEffect(() => {
    if (!runtime) return;
    let alive = true;
    void runtime.execute({ operation: 'get_settings' }).then((res) => {
      if (alive && res.settings) setSettings(res.settings);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [runtime]);

  useEffect(() => {
    if (!runtime) return;
    let alive = true;
    setSyncing(runtime.isSyncing());
    void Promise.all([
      runtime.execute({ operation: 'list_templates' }),
      runtime.execute({ operation: 'get_sync_status' }),
    ]).then(([tplRes, syncRes]) => {
      if (!alive) return;
      setTemplates(tplRes.templates ?? []);
      if (syncRes.sync_status) setSyncStatus(syncRes.sync_status);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [runtime, version]);

  useEffect(() => {
    if (!runtime || tab !== 'templates') return;
    let alive = true;
    void runtime.execute({ operation: 'query_metrics', mode: 'latest', limit: 200 }).then((res) => {
      if (alive) setTemplateComparisons(res.comparisons ?? []);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [runtime, tab, version]);

  const hasActiveFilter =
    kindFilter !== 'all' || seriesFilter !== 'all' || templateFilter !== 'all' || deferredQuery.trim().length > 0;

  useEffect(() => {
    if (!runtime) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    void runtime
      .execute({
        operation: 'list_works',
        ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
        ...(seriesFilter !== 'all' ? { series_id: seriesFilter } : {}),
        ...(templateFilter !== 'all' ? { template_id: templateFilter } : {}),
        ...(deferredQuery.trim() ? { query: deferredQuery.trim() } : {}),
      })
      .then((res) => {
        if (!alive) return;
        const nextWorks = res.works ?? [];
        setWorks(nextWorks);
        if (!hasActiveFilter) setAllWorks(nextWorks);
        setStats(res.stats ?? null);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [runtime, kindFilter, seriesFilter, templateFilter, deferredQuery, hasActiveFilter, version]);

  useEffect(() => {
    if (!runtime || !selectedWorkId) {
      setWorkDetail(null);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    void runtime
      .execute({ operation: 'get_work', id: selectedWorkId })
      .then((res) => {
        if (!alive) return;
        setWorkDetail(res.detail ?? null);
        setDetailLoading(false);
      })
      .catch(() => {
        if (alive) setDetailLoading(false);
      });
    return () => { alive = false; };
  }, [runtime, selectedWorkId, version]);

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);

  const phoneDrillActive =
    !pane.persistent
    && (
      (tab === 'works' && selectedWorkId !== null)
      || (tab === 'articles' && selectedBlogWorkId !== null)
      || (tab === 'stamps' && selectedStampId !== null)
      || (tab === 'templates' && selectedTemplateId !== null)
    );

  const handleDrillBack = useCallback(() => {
    if (tab === 'works') setSelectedWorkId(null);
    else if (tab === 'articles') setSelectedBlogWorkId(null);
    else if (tab === 'stamps') setSelectedStampId(null);
    else if (tab === 'templates') setSelectedTemplateId(null);
  }, [tab]);

  // Exception-driven visibility: stay silent when synced cleanly; surface only syncing / pending / error / offline
  const syncTone = syncStatus?.last_error
    ? 'error'
    : (syncStatus && syncStatus.pending_count > 0) || syncing
      ? 'queued'
      : syncStatus && !syncStatus.last_synced_at
        ? 'offline'
        : 'ok';
  const showSyncStatus = !phoneDrillActive && syncTone !== 'ok';

  const syncLabel = useMemo(() => {
    if (syncing) return t('umedaCreation.sync.syncing');
    if (syncStatus?.last_error) return t('umedaCreation.sync.offline');
    if (syncStatus && syncStatus.pending_count > 0) {
      return t('umedaCreation.sync.pending', { count: syncStatus.pending_count });
    }
    return t('umedaCreation.sync.offline');
  }, [syncing, syncStatus, t]);

  const handlePrimaryCreate = () => {
    if (tab === 'works') setWorkCreateSignal((n) => n + 1);
    else if (tab === 'articles') setBlogCreateSignal((n) => n + 1);
    else if (tab === 'stamps') setStampCreateSignal((n) => n + 1);
    else if (tab === 'templates') setTemplateCreateSignal((n) => n + 1);
    else if (tab === 'assets') setAssetCreateSignal((n) => n + 1);
  };

  const resolvedHeaderTitle =
    phoneDrillActive && tab === 'works' && workDetail
      ? workDetail.work.title
      : phoneDrillActive && space === 'site'
        ? (tab === 'stamps' ? t('umedaCreation.site.stamps') : t('umedaCreation.site.articles'))
      : phoneDrillActive && tab === 'templates'
        ? (orderedTemplates.find((tpl) => tpl.id === selectedTemplateId)?.title ?? t('umedaCreation.tabs.templates'))
        : t('umedaCreation.title');

  if (!runtime) {
    return (
      <View style={[styles.root, { paddingTop: window.insets.top, paddingBottom: window.insets.bottom }]}>
        <View style={styles.headerRow}>
          {navigation && !navigation.persistent ? (
            <HomeHeaderGlassButton
              accessibilityLabel={t('umedaCreation.mobile.menuLabel')}
              onPress={navigation.openMenu}
              testID="creation.menu"
            >
              <Menu size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            </HomeHeaderGlassButton>
          ) : null}
          <Text style={styles.headerTitle}>{t('umedaCreation.title')}</Text>
        </View>
        <View style={styles.emptyWrap}>
          <MainWindowEmptyState
            title={t('umedaCreation.title')}
            copy={t('umedaCreation.unavailable')}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: window.insets.top, paddingBottom: window.insets.bottom }]}>
      <Stack.Screen options={{ gestureEnabled: !phoneDrillActive }} />

      {/* Top Header: true absolute-centered title on phone so 1-left vs 2-right controls never skew it */}
      <View style={styles.headerRow} testID="creation.header">
        <View style={styles.headerLeft}>
          {phoneDrillActive ? (
            <HomeHeaderGlassButton
              accessibilityLabel={t('umedaCreation.back')}
              onPress={handleDrillBack}
              testID="creation.back"
            >
              <ChevronLeft size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            </HomeHeaderGlassButton>
          ) : navigation && !navigation.persistent ? (
            <HomeHeaderGlassButton
              accessibilityLabel={t('umedaCreation.mobile.menuLabel')}
              onPress={navigation.openMenu}
              testID="creation.menu"
            >
              <Menu size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            </HomeHeaderGlassButton>
          ) : null}
        </View>

        {pane.persistent ? (
          <View style={styles.headerTitleWrapLeft}>
            <View style={styles.titleLine}>
              <Text numberOfLines={1} style={styles.headerTitle}>
                {resolvedHeaderTitle}
              </Text>
              <QuietSyncIndicator active={syncing} />
            </View>
            {showSyncStatus ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaCreation.sync.syncNow')}
                onPress={() => runtime.wake()}
                style={styles.syncLine}
                testID="creation.syncNow"
              >
                <View
                  style={[
                    styles.syncDot,
                    {
                      backgroundColor:
                        syncTone === 'error'
                          ? colors.statusError
                          : syncTone === 'queued'
                            ? colors.activeGlyph
                            : colors.textTertiary,
                    },
                  ]}
                />
                <Text numberOfLines={1} style={styles.syncText}>{syncLabel}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <View
            pointerEvents="box-none"
            style={[
              styles.headerTitleOverlay,
              phoneDrillActive ? styles.headerTitleOverlayDrill : styles.headerTitleOverlayRoot,
            ]}
          >
            <View style={styles.titleLine}>
              <Text numberOfLines={1} style={styles.headerTitle}>
                {resolvedHeaderTitle}
              </Text>
              <QuietSyncIndicator active={syncing} />
            </View>
            {showSyncStatus ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaCreation.sync.syncNow')}
                onPress={() => runtime.wake()}
                style={styles.syncLine}
                testID="creation.syncNow"
              >
                <View
                  style={[
                    styles.syncDot,
                    {
                      backgroundColor:
                        syncTone === 'error'
                          ? colors.statusError
                          : syncTone === 'queued'
                            ? colors.activeGlyph
                            : colors.textTertiary,
                    },
                  ]}
                />
                <Text numberOfLines={1} style={styles.syncText}>{syncLabel}</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        <View style={styles.headerActions}>
          {!phoneDrillActive && tab !== 'analytics' ? (
            <>
              <HomeHeaderGlassButton
                accessibilityLabel={t('umedaCreation.mobile.searchToggle')}
                onPress={() => {
                  if (searchOpen) setQuery('');
                  setSearchOpen((v) => !v);
                }}
                testID="creation.searchToggle"
              >
                {searchOpen ? (
                  <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.activeGlyph} />
                ) : (
                  <Search size={iconSize.md} strokeWidth={iconStroke.regular} color={query.length > 0 ? colors.activeGlyph : colors.textPrimary} />
                )}
              </HomeHeaderGlassButton>
              <HomeHeaderGlassButton
                accessibilityLabel={
                  tab === 'works'
                    ? t('umedaCreation.newWork')
                    : space === 'site'
                      ? (tab === 'stamps' ? t('umedaCreation.stamps.newStation') : t('umedaCreation.blog.newArticle'))
                    : tab === 'templates'
                      ? t('umedaCreation.templates.new')
                      : t('umedaCreation.assets.add')
                }
                onPress={handlePrimaryCreate}
                testID="creation.add"
              >
                <Plus size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.textPrimary} />
              </HomeHeaderGlassButton>
            </>
          ) : null}
        </View>
      </View>

      {/* ① 位置: space switch (自媒体 | 个人网站) + plain text sub-pages, no nested segmented controls */}
      {!phoneDrillActive ? (
        <View style={styles.segmentedWrap}>
          <View accessibilityRole="tablist" style={styles.segmentedTrack}>
            {SPACES.map((key) => {
              const active = space === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setTab(lastTabBySpaceRef.current[key])}
                  style={[styles.segmentItem, active && styles.segmentItemActive]}
                  testID={`creation.space.${key}`}
                >
                  <Text numberOfLines={1} style={active ? styles.segmentLabelActive : styles.segmentLabel}>
                    {t(`umedaCreation.spaces.${key}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View accessibilityRole="tablist" style={styles.subTabRow}>
            {SPACE_TABS[space].map((key) => {
              const active = tab === key;
              const label = key === 'articles' || key === 'stamps'
                ? t(`umedaCreation.site.${key}`)
                : pane.persistent
                  ? t(`umedaCreation.tabs.${key}`)
                  : t(`umedaCreation.mobile.tabShort.${key}`);
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setTab(key)}
                  hitSlop={{ top: 4, bottom: 4 }}
                  style={styles.subTabItem}
                  testID={`creation.tab.${key}`}
                >
                  <Text numberOfLines={1} style={active ? styles.subTabLabelActive : styles.subTabLabel}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {searchOpen && tab !== 'analytics' ? (
            <View style={styles.searchBar}>
              <Search size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
              <TextInput
                style={styles.searchInput}
                value={query}
                onChangeText={setQuery}
                placeholder={
                  tab === 'templates'
                    ? t('umedaCreation.templates.searchPlaceholder')
                    : tab === 'assets'
                      ? t('umedaCreation.assets.searchPlaceholder')
                      : t('umedaCreation.searchPlaceholder')
                }
                placeholderTextColor={colors.textPlaceholder}
                accessibilityLabel={t('umedaCreation.searchPlaceholder')}
                autoFocus
              />
              {query.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('umedaCreation.cancel')}
                  onPress={() => setQuery('')}
                  style={styles.clearSearchBtn}
                >
                  <X size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Active Tab Body */}
      <SwipeBackContainer
        enabled={phoneDrillActive}
        onSwipeBack={handleDrillBack}
        style={styles.body}
        testID="creation.body"
      >
        {tab === 'works' ? (
          <CreationWorksView
            works={works}
            allWorks={allWorks}
            stats={stats}
            templates={orderedTemplates}
            orderedTemplateIds={orderedTemplateIds}
            settings={settings}
            loading={loading}
            kindFilter={kindFilter}
            onKindFilterChange={setKindFilter}
            seriesFilter={seriesFilter}
            onSeriesFilterChange={setSeriesFilter}
            templateFilter={templateFilter}
            onTemplateFilterChange={setTemplateFilter}
            selectedWorkId={selectedWorkId}
            onSelectWork={setSelectedWorkId}
            detail={workDetail}
            detailLoading={detailLoading}
            splitPane={pane.persistent}
            listWidth={pane.listWidth}
            createSignal={workCreateSignal}
            execute={execute}
            onRefresh={refresh}
            onOpenTemplate={(templateId) => {
              setSelectedTemplateId(templateId);
              setTab('templates');
            }}
          />
        ) : space === 'site' ? (
          tab === 'articles' ? (
            <CreationBlogView
              selectedWorkId={selectedBlogWorkId}
              onSelectWork={setSelectedBlogWorkId}
              splitPane={pane.persistent}
              listWidth={pane.listWidth}
              createSignal={blogCreateSignal}
              query={deferredQuery}
              version={version}
              execute={execute}
              onRefresh={refresh}
            />
          ) : (
            <CreationStampsView
              selectedStampId={selectedStampId}
              onSelectStamp={setSelectedStampId}
              splitPane={pane.persistent}
              listWidth={pane.listWidth}
              createSignal={stampCreateSignal}
              query={deferredQuery}
              version={version}
              execute={execute}
              onRefresh={refresh}
            />
          )
        ) : tab === 'templates' ? (
          <CreationTemplatesView
            templates={orderedTemplates}
            orderedTemplateIds={orderedTemplateIds}
            works={allWorks}
            comparisons={templateComparisons}
            selectedTemplateId={selectedTemplateId}
            onSelectTemplate={setSelectedTemplateId}
            splitPane={pane.persistent}
            listWidth={pane.listWidth}
            createSignal={templateCreateSignal}
            query={deferredQuery}
            execute={execute}
            onRefresh={refresh}
            onOpenWork={(workId) => {
              setSelectedWorkId(workId);
              setTab('works');
            }}
            onCompareInAnalytics={(templateId) => {
              setAnalyticsTemplateFilter(templateId);
              setTab('analytics');
            }}
          />
        ) : tab === 'analytics' ? (
          <CreationAnalyticsView
            templates={orderedTemplates}
            orderedTemplateIds={orderedTemplateIds}
            selectedTemplateFilter={analyticsTemplateFilter}
            onSelectTemplateFilter={setAnalyticsTemplateFilter}
            version={version}
            execute={execute}
            onOpenWork={(workId) => {
              setSelectedWorkId(workId);
              setTab('works');
            }}
          />
        ) : (
          <CreationAssetsView
            query={deferredQuery}
            version={version}
            createSignal={assetCreateSignal}
            execute={execute}
            onRefresh={refresh}
          />
        )}
      </SwipeBackContainer>
    </View>
  );
}

export default function CreationScreen() {
  const owner = useSyncExternalStore(subscribeMobileAuthOwner, getMobileAuthOwner);
  const relayGeneration = useSelfHostedRelayRouteGeneration();
  const scopeKey = `${owner.accountKey}:${owner.generation}:${relayGeneration}`;
  return <CreationContent key={scopeKey} />;
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  headerRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    backgroundColor: colors.surface,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 1,
  },
  headerTitleWrapLeft: { flex: 1, minWidth: 0, gap: 2 },
  headerTitleOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  headerTitleOverlayRoot: {
    paddingHorizontal: 112,
  },
  headerTitleOverlayDrill: {
    paddingHorizontal: 68,
  },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  headerTitle: {
    flexShrink: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  syncLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  syncDot: { width: 6, height: 6, borderRadius: radius.pill },
  syncText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    zIndex: 1,
  },
  segmentedWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  segmentedTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.container,
    padding: 3,
    gap: 2,
  },
  subTabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xs,
  },
  subTabItem: {
    minHeight: 32,
    justifyContent: 'center',
  },
  subTabLabel: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  subTabLabelActive: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  segmentItem: {
    flex: 1,
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderRadius: radius.control,
    paddingHorizontal: spacing.xs,
  },
  segmentItemActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segmentLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  segmentLabelActive: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  searchBar: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  searchInput: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
    paddingVertical: spacing.xs,
  },
  clearSearchBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minHeight: 0 },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
});
