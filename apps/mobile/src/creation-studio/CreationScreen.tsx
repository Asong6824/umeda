import { useCallback, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, Menu, Plus, RefreshCw, Search, X } from 'lucide-react-native';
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
import { MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { QuietSyncIndicator } from '@/components/QuietSyncIndicator';
import { getMobileAuthOwner, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { workPaneLayout } from '@/navigation/primaryNavigationLayout';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { CreationAnalyticsView } from './CreationAnalyticsView';
import { CreationAssetsView } from './CreationAssetsView';
import { CreationTemplatesView } from './CreationTemplatesView';
import { CreationWorksView } from './CreationWorksView';
import { orderTemplatesForEvolution } from './creationHelpers';
import { mobileCreation, subscribeCreationChanges } from './runtime';

type StudioTab = 'works' | 'templates' | 'analytics' | 'assets';

function CreationContent() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const window = useAdaptiveWindow();
  const pane = workPaneLayout(window);
  const navigation = usePrimaryNavigation();
  const [runtime] = useState(mobileCreation);

  const [tab, setTab] = useState<StudioTab>('works');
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
  const [workDetail, setWorkDetail] = useState<CreationWorkDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [analyticsTemplateFilter, setAnalyticsTemplateFilter] = useState<string | null>(null);

  const [workCreateSignal, setWorkCreateSignal] = useState(0);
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

  // Load settings once
  useEffect(() => {
    if (!runtime) return;
    let alive = true;
    void runtime.execute({ operation: 'get_settings' }).then((res) => {
      if (alive && res.settings) setSettings(res.settings);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [runtime]);

  // Load templates & sync status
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

  // Load template comparisons when viewing templates tab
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

  // Load works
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

  // Load selected work detail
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

  const phoneDrillActive = !pane.persistent && ((tab === 'works' && selectedWorkId !== null) || (tab === 'templates' && selectedTemplateId !== null));

  const syncLabel = useMemo(() => {
    if (syncing) return t('umedaCreation.sync.syncing');
    if (syncStatus?.last_error) return t('umedaCreation.sync.offline');
    if (syncStatus && syncStatus.pending_count > 0) {
      return t('umedaCreation.sync.pending', { count: syncStatus.pending_count });
    }
    if (syncStatus?.last_synced_at) return t('umedaCreation.sync.synced');
    return t('umedaCreation.sync.offline');
  }, [syncing, syncStatus, t]);

  const handlePrimaryCreate = () => {
    if (tab === 'works') setWorkCreateSignal((n) => n + 1);
    else if (tab === 'templates') setTemplateCreateSignal((n) => n + 1);
    else if (tab === 'assets') setAssetCreateSignal((n) => n + 1);
  };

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
              <Menu size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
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
      {/* Top Header */}
      <View style={styles.headerRow} testID="creation.header">
        {phoneDrillActive ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('umedaCreation.back')}
            onPress={() => {
              if (tab === 'works') setSelectedWorkId(null);
              else if (tab === 'templates') setSelectedTemplateId(null);
            }}
            style={styles.iconBtn}
            testID="creation.back"
          >
            <ChevronLeft size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
          </Pressable>
        ) : navigation && !navigation.persistent ? (
          <HomeHeaderGlassButton
            accessibilityLabel={t('umedaCreation.mobile.menuLabel')}
            onPress={navigation.openMenu}
            testID="creation.menu"
          >
            <Menu size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
          </HomeHeaderGlassButton>
        ) : null}

        <View style={styles.headerTitleWrap}>
          <View style={styles.titleLine}>
            <Text numberOfLines={1} style={styles.headerTitle}>
              {phoneDrillActive && tab === 'works' && workDetail
                ? workDetail.work.title
                : phoneDrillActive && tab === 'templates'
                  ? (orderedTemplates.find((tpl) => tpl.id === selectedTemplateId)?.title ?? t('umedaCreation.tabs.templates'))
                  : t('umedaCreation.title')}
            </Text>
            <QuietSyncIndicator active={syncing} />
          </View>
          {!phoneDrillActive ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaCreation.sync.syncNow')}
              onPress={() => runtime.wake()}
              style={styles.syncLine}
              testID="creation.syncNow"
            >
              <RefreshCw size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
              <Text numberOfLines={1} style={styles.syncText}>{syncLabel}</Text>
            </Pressable>
          ) : null}
        </View>

        {!phoneDrillActive ? (
          <View style={styles.headerActions}>
            {tab !== 'analytics' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaCreation.mobile.searchToggle')}
                onPress={() => {
                  if (searchOpen) setQuery('');
                  setSearchOpen((v) => !v);
                }}
                style={styles.iconBtn}
                testID="creation.searchToggle"
              >
                {searchOpen ? (
                  <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                ) : (
                  <Search size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                )}
              </Pressable>
            ) : null}
            {tab !== 'analytics' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  tab === 'works'
                    ? t('umedaCreation.newWork')
                    : tab === 'templates'
                      ? t('umedaCreation.templates.new')
                      : t('umedaCreation.assets.add')
                }
                onPress={handlePrimaryCreate}
                style={styles.addBtn}
                testID="creation.add"
              >
                <Plus size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.ctaText} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Collapsible Search Input */}
      {searchOpen && !phoneDrillActive && tab !== 'analytics' ? (
        <View style={styles.searchWrap}>
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={
              tab === 'templates'
                ? t('umedaCreation.templates.searchPlaceholder')
                : t('umedaCreation.searchPlaceholder')
            }
            placeholderTextColor={colors.textPlaceholder}
            accessibilityLabel={t('umedaCreation.searchPlaceholder')}
            autoFocus
          />
        </View>
      ) : null}

      {/* 4-Tab Segmented Switcher (hidden while drilled into detail on phone) */}
      {!phoneDrillActive ? (
        <View style={styles.tabStripWrap}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabStrip}>
            <MainWindowOptionButton
              label={t('umedaCreation.tabs.works')}
              badge={allWorks.length > 0 ? String(allWorks.length) : undefined}
              selected={tab === 'works'}
              variant="segmented"
              onPress={() => setTab('works')}
              testID="creation.tab.works"
            />
            <MainWindowOptionButton
              label={t('umedaCreation.tabs.templates')}
              badge={orderedTemplates.length > 0 ? String(orderedTemplates.length) : undefined}
              selected={tab === 'templates'}
              variant="segmented"
              onPress={() => setTab('templates')}
              testID="creation.tab.templates"
            />
            <MainWindowOptionButton
              label={t('umedaCreation.tabs.analytics')}
              selected={tab === 'analytics'}
              variant="segmented"
              onPress={() => setTab('analytics')}
              testID="creation.tab.analytics"
            />
            <MainWindowOptionButton
              label={t('umedaCreation.tabs.assets')}
              selected={tab === 'assets'}
              variant="segmented"
              onPress={() => setTab('assets')}
              testID="creation.tab.assets"
            />
          </ScrollView>
        </View>
      ) : null}

      {/* Active Tab Body */}
      <View style={styles.body}>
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
      </View>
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerTitleWrap: { flex: 1, minWidth: 0, gap: spacing.xs },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  headerTitle: {
    flexShrink: 1,
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  syncLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  syncText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  addBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.cta,
  },
  searchWrap: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchInput: {
    minHeight: 44,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  tabStripWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tabStrip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  body: { flex: 1, minHeight: 0 },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
});
