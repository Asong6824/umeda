import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, SlidersHorizontal, X } from 'lucide-react-native';
import {
  aggregateComparisonRowsByWork,
  computeTemplateAggregates,
  describeElapsedAge,
  formatCompactMetric,
  formatTemplateVersionPair,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  isComparisonRowStale,
  platformDisplayLabel,
  type CreationKnownKind,
  type CreationMetricComparisonRow,
  type CreationRequest,
  type CreationResponse,
  type CreationTemplate,
  type CreationTemplateAggregate,
  type CreationWorkMetricSummary,
} from '@umeda/maker-shared/creation-studio';
import { Text } from '@/components/AppText';
import { MainWindowEmptyState } from '@/components/MobilePrimitives';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import {
  computeDeltaValue,
  formatPercent,
  formatPublishAge,
  formatSecondsCompact,
  formatSignedDelta,
  resolveTemplateAccentColor,
} from './creationHelpers';

type AnalyticsWindow = 'latest' | '24' | '72' | '168';
type ChartTab = 'versions' | 'funnel';
type ChartMetricKey = 'views' | 'twoSecBounce' | 'fiveSecHold' | 'avgWatch' | 'completion' | 'engagement' | 'feedRatio';

interface CreationAnalyticsViewProps {
  templates: readonly CreationTemplate[];
  orderedTemplateIds: readonly string[];
  selectedTemplateFilter: string | null;
  onSelectTemplateFilter: (templateId: string | null) => void;
  version: number;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onOpenWork: (workId: string) => void;
}

export function CreationAnalyticsView({
  templates,
  orderedTemplateIds,
  selectedTemplateFilter,
  onSelectTemplateFilter,
  version,
  execute,
  onOpenWork,
}: CreationAnalyticsViewProps) {
  const { t, i18n } = useTranslation();
  const { colors, mode: themeMode } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [activeKind, setActiveKind] = useState<CreationKnownKind>('video');
  const [windowMode, setWindowMode] = useState<AnalyticsWindow>('latest');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [chartTab, setChartTab] = useState<ChartTab>('versions');
  const [chartMetric, setChartMetric] = useState<ChartMetricKey>('views');
  const [comparisons, setComparisons] = useState<CreationMetricComparisonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [metricPickerOpen, setMetricPickerOpen] = useState(false);
  const [expandedWorks, setExpandedWorks] = useState<Record<string, boolean>>({});

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);

  useEffect(() => {
    if (selectedTemplateFilter) {
      const kind = templateMap.get(selectedTemplateFilter)?.kind;
      if (kind === 'article') setActiveKind('article');
      else if (kind === 'video') setActiveKind('video');
    }
  }, [selectedTemplateFilter, templateMap]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const req: CreationRequest =
      windowMode === 'latest'
        ? { operation: 'query_metrics', mode: 'latest', limit: 200 }
        : { operation: 'query_metrics', mode: 'window', target_hours: Number(windowMode), limit: 200 };

    void execute(req)
      .then((res) => {
        if (!alive) return;
        setComparisons(res.comparisons ?? []);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [execute, windowMode, version]);

  // Kind isolation: never mix video retention metrics with article read metrics
  const kindPresence = useMemo(() => {
    let video = 0;
    let article = 0;
    for (const row of comparisons) {
      if (row.work_kind === 'article') article += 1;
      else video += 1;
    }
    return { hasVideo: video > 0, hasArticle: article > 0, hasBoth: video > 0 && article > 0 };
  }, [comparisons]);

  const effectiveKind: CreationKnownKind = useMemo(() => {
    if (kindPresence.hasBoth) return activeKind;
    if (kindPresence.hasArticle && !kindPresence.hasVideo) return 'article';
    return 'video';
  }, [kindPresence, activeKind]);

  const isArticle = effectiveKind === 'article';

  const kindRows = useMemo(
    () => comparisons.filter((row) => (row.work_kind === 'article' ? 'article' : 'video') === effectiveKind),
    [comparisons, effectiveKind],
  );

  const kindTemplates = useMemo(
    () => templates.filter((tpl) => (tpl.kind === 'article' ? 'article' : 'video') === effectiveKind),
    [templates, effectiveKind],
  );

  const availableSeries = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of kindRows) {
      if (row.series_id) map.set(row.series_id, row.series_title || row.series_id);
    }
    return [...map.entries()];
  }, [kindRows]);

  const availablePlatforms = useMemo(() => {
    const set = new Set<string>();
    for (const row of kindRows) set.add(row.platform);
    return [...set];
  }, [kindRows]);

  const effectiveSeries = seriesFilter !== 'all' && availableSeries.some(([id]) => id === seriesFilter) ? seriesFilter : 'all';
  const effectivePlatform = platformFilter !== 'all' && availablePlatforms.includes(platformFilter) ? platformFilter : 'all';

  const scopedRows = useMemo(
    () =>
      kindRows.filter((row) => {
        if (effectiveSeries !== 'all' && row.series_id !== effectiveSeries) return false;
        if (effectivePlatform !== 'all' && row.platform !== effectivePlatform) return false;
        return true;
      }),
    [kindRows, effectiveSeries, effectivePlatform],
  );

  const metricOptions = useMemo<readonly [ChartMetricKey, string, boolean][]>(() => (
    isArticle
      ? [
          ['views', t('umedaCreation.metrics.reads'), false],
          ['completion', t('umedaCreation.metrics.readCompletion'), false],
          ['avgWatch', t('umedaCreation.metrics.avgWatch'), false],
          ['engagement', t('umedaCreation.analytics.engagement'), false],
        ]
      : [
          ['views', t('umedaCreation.metrics.videoViews'), false],
          ['twoSecBounce', t('umedaCreation.metrics.twoSecBounce'), true],
          ['fiveSecHold', t('umedaCreation.metrics.fiveSecCompletion'), false],
          ['avgWatch', t('umedaCreation.metrics.avgWatch'), false],
          ['completion', t('umedaCreation.metrics.completion'), false],
          ['engagement', t('umedaCreation.analytics.engagement'), false],
          ['feedRatio', t('umedaCreation.metrics.feedRatio'), false],
        ]
  ), [isArticle, t]);

  const effectiveMetric: ChartMetricKey = metricOptions.some(([k]) => k === chartMetric)
    ? chartMetric
    : metricOptions[0][0];
  const currentMetricEntry = metricOptions.find(([k]) => k === effectiveMetric) ?? metricOptions[0];
  const currentMetricLabel = currentMetricEntry[1];
  const lowerIsBetter = currentMetricEntry[2];

  const openMetricPicker = () => {
    if (Platform.OS === 'ios') {
      void showActionMenu<ChartMetricKey>({
        title: t('umedaCreation.mobile.metricPickerLabel'),
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items: metricOptions.map(([key, label]) => ({
          key,
          label: `${label}${effectiveMetric === key ? ' ✓' : ''}`,
        })),
      }).then((result) => {
        if (result.kind === 'action') setChartMetric(result.key);
      });
      return;
    }
    setMetricPickerOpen(true);
  };

  const aggregates = useMemo(() => {
    const raw = computeTemplateAggregates(scopedRows, kindTemplates);
    const orderIdx = new Map(orderedTemplateIds.map((id, i) => [id, i]));
    return [...raw].sort((a, b) => {
      if (a.template_id === null) return 1;
      if (b.template_id === null) return -1;
      return (orderIdx.get(a.template_id) ?? 999) - (orderIdx.get(b.template_id) ?? 999);
    });
  }, [scopedRows, kindTemplates, orderedTemplateIds]);

  const aggById = useMemo(
    () => new Map(aggregates.filter((a) => a.template_id).map((a) => [a.template_id!, a])),
    [aggregates],
  );

  const filteredRows = useMemo(() => {
    if (!selectedTemplateFilter) return scopedRows;
    if (selectedTemplateFilter === '__unlinked__') {
      return scopedRows.filter((c) => !c.template_id);
    }
    return scopedRows.filter((c) => c.template_id === selectedTemplateFilter);
  }, [scopedRows, selectedTemplateFilter]);

  const breakdownEntries = useMemo<Array<{ row: CreationMetricComparisonRow; summary: CreationWorkMetricSummary | null }>>(() => {
    const entries = effectivePlatform === 'all'
      ? aggregateComparisonRowsByWork(filteredRows).map((summary) => ({ row: summary.row, summary }))
      : filteredRows.map((row) => ({ row, summary: null }));
    return [...entries].sort((a, b) => {
      const aUnc = a.row.window_match === 'uncovered' ? 1 : 0;
      const bUnc = b.row.window_match === 'uncovered' ? 1 : 0;
      if (aUnc !== bUnc) return aUnc - bUnc;
      const ta = a.row.published_at ?? a.row.snapshot.captured_at;
      const tb = b.row.published_at ?? b.row.snapshot.captured_at;
      return tb - ta;
    });
  }, [effectivePlatform, filteredRows]);

  const formatCapturedAgo = (ts: number | null | undefined): string | null => {
    const elapsed = describeElapsedAge(ts);
    if (!elapsed) return null;
    if (elapsed.unit === 'now') return t('umedaCreation.analytics.capturedJustNow');
    if (elapsed.unit === 'minutes') return t('umedaCreation.analytics.capturedMinsAgo', { count: elapsed.value });
    if (elapsed.unit === 'hours') return t('umedaCreation.analytics.capturedHoursAgo', { count: elapsed.value });
    return t('umedaCreation.analytics.capturedDaysAgo', { count: elapsed.value });
  };

  const chartSeries = useMemo(() => {
    const readMetric = (agg: CreationTemplateAggregate): { value: number | null; formatted: string; unit: string } => {
      switch (effectiveMetric) {
        case 'views':
          return { value: agg.avg_views, formatted: formatCompactMetric(agg.avg_views), unit: '' };
        case 'twoSecBounce':
          return { value: agg.avg_two_sec_bounce, formatted: formatPercent(agg.avg_two_sec_bounce), unit: '%' };
        case 'fiveSecHold':
          return { value: agg.avg_five_sec_completion, formatted: formatPercent(agg.avg_five_sec_completion), unit: '%' };
        case 'avgWatch':
          return { value: agg.avg_watch_sec, formatted: formatSecondsCompact(agg.avg_watch_sec), unit: 's' };
        case 'completion':
          return { value: agg.avg_completion_rate, formatted: formatPercent(agg.avg_completion_rate), unit: '%' };
        case 'engagement':
          return { value: agg.avg_engagement_rate, formatted: formatPercent(agg.avg_engagement_rate, 2), unit: '%' };
        case 'feedRatio':
          return { value: agg.avg_feed_ratio, formatted: formatPercent(agg.avg_feed_ratio), unit: '%' };
      }
    };
    const items = aggregates
      .map((agg) => {
        const read = readMetric(agg);
        const value = read.value;
        if (value === null) return null;
        const parentAgg = agg.parent_template_id ? aggById.get(agg.parent_template_id) : undefined;
        const parentVal = parentAgg ? readMetric(parentAgg).value : null;
        const delta = computeDeltaValue(value, parentVal);
        const deltaPositive = delta !== null ? (lowerIsBetter ? delta < 0 : delta > 0) : null;
        return { agg, value, formatted: read.formatted, unit: read.unit, delta, deltaPositive };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const maxVal = Math.max(0.01, ...items.map((i) => i.value));
    return { items, maxVal };
  }, [aggregates, aggById, effectiveMetric, lowerIsBetter]);

  const funnelStages = useMemo(() => {
    const stages: Array<{
      key: string;
      label: string;
      getValue: (agg: CreationTemplateAggregate) => number | null;
      format: (v: number) => string;
    }> = isArticle
      ? [
          {
            key: 'completion',
            label: t('umedaCreation.metrics.readCompletion'),
            getValue: (a) => a.avg_completion_rate,
            format: (v) => formatPercent(v),
          },
          {
            key: 'engagement',
            label: t('umedaCreation.analytics.engagement'),
            getValue: (a) => a.avg_engagement_rate,
            format: (v) => formatPercent(v, 2),
          },
        ]
      : [
          {
            key: '2s',
            label: t('umedaCreation.analytics.funnel2sRetention'),
            getValue: (a) => a.avg_two_sec_retention,
            format: (v) => formatPercent(v),
          },
          {
            key: '5s',
            label: t('umedaCreation.metrics.fiveSecCompletion'),
            getValue: (a) => a.avg_five_sec_completion,
            format: (v) => formatPercent(v),
          },
          {
            key: 'watchRatio',
            label: t('umedaCreation.analytics.funnelWatchRatio'),
            getValue: (a) => a.avg_watch_ratio,
            format: (v) => formatPercent(v),
          },
          {
            key: 'completion',
            label: t('umedaCreation.metrics.completion'),
            getValue: (a) => a.avg_completion_rate,
            format: (v) => formatPercent(v),
          },
          {
            key: 'engagement',
            label: t('umedaCreation.analytics.engagement'),
            getValue: (a) => a.avg_engagement_rate,
            format: (v) => formatPercent(v, 2),
          },
        ];
    return stages
      .map((stage) => {
        const bars = aggregates
          .map((agg) => ({ agg, val: stage.getValue(agg) }))
          .filter((b): b is { agg: CreationTemplateAggregate; val: number } => b.val !== null);
        const maxVal = Math.max(0.01, ...bars.map((b) => b.val));
        return { ...stage, bars, maxVal };
      })
      .filter((stage) => stage.bars.length > 0);
  }, [aggregates, isArticle, t]);

  const showFunnelTab = funnelStages.length >= 2;
  const effectiveChartTab: ChartTab = chartTab === 'funnel' && !showFunnelTab ? 'versions' : chartTab;

  const hasSheetFilters = availableSeries.length > 1 || availablePlatforms.length > 1;
  const activeSheetCount = (effectiveSeries !== 'all' ? 1 : 0) + (effectivePlatform !== 'all' ? 1 : 0);

  if (loading && comparisons.length === 0) {
    return (
      <View style={styles.centerBox}>
        <ActivityIndicator color={colors.textTertiary} size="small" />
      </View>
    );
  }

  if (comparisons.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <MainWindowEmptyState
          title={t('umedaCreation.analytics.empty')}
          copy={t('umedaCreation.analytics.emptyHint')}
        />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} testID="creation.analytics.scroll">
        {/* Kind Switcher (only when both video and article data exist) */}
        {kindPresence.hasBoth ? (
          <View style={styles.kindRow}>
            <View style={styles.segmentTrack} accessibilityRole="tablist">
              {(['video', 'article'] as const).map((k) => {
                const active = effectiveKind === k;
                return (
                  <Pressable
                    key={k}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setActiveKind(k);
                      onSelectTemplateFilter(null);
                    }}
                    style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                    testID={`creation.analytics.kind.${k}`}
                  >
                    <Text numberOfLines={1} style={active ? styles.segmentTextActive : styles.segmentText}>
                      {t(`umedaCreation.kind.${k}`)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Single-row Window + Series/Platform Filter Bar */}
        <View style={styles.filterBar}>
          <View style={styles.segmentTrack} accessibilityRole="tablist">
            {(
              [
                ['latest', t('umedaCreation.mobile.windowLatestShort')],
                ['24', t('umedaCreation.mobile.window24h')],
                ['72', t('umedaCreation.mobile.window72h')],
                ['168', t('umedaCreation.mobile.window7d')],
              ] as const
            ).map(([key, label]) => {
              const active = windowMode === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setWindowMode(key)}
                  style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                >
                  <Text numberOfLines={1} style={active ? styles.segmentTextActive : styles.segmentText}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {hasSheetFilters ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setFilterSheetOpen(true)}
              style={[styles.dropdownPill, activeSheetCount > 0 && styles.dropdownPillActive]}
            >
              {activeSheetCount > 0 ? <View style={styles.activeDot} /> : (
                <SlidersHorizontal size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
              )}
              <Text numberOfLines={1} style={activeSheetCount > 0 ? styles.dropdownTextActive : styles.dropdownText}>
                {activeSheetCount > 0
                  ? t('umedaCreation.mobile.filterActive', { count: activeSheetCount })
                  : t('umedaCreation.mobile.filterShort')}
              </Text>
              <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>

        {/* Single Focused Comparison Card (Version Bars OR Retention Funnel — pure Flexbox, zero SVG text clipping!) */}
        {(chartSeries.items.length > 0 || funnelStages.length > 0) ? (
          <View style={styles.card}>
            <View style={styles.sectionHeaderRow}>
              {showFunnelTab ? (
                <View style={styles.segmentTrack} accessibilityRole="tablist">
                  {(
                    [
                      ['versions', t('umedaCreation.analytics.chartTabTrend')],
                      ['funnel', t('umedaCreation.analytics.chartTabFunnel')],
                    ] as const
                  ).map(([key, label]) => {
                    const active = effectiveChartTab === key;
                    return (
                      <Pressable
                        key={key}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: active }}
                        onPress={() => setChartTab(key)}
                        style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                      >
                        <Text numberOfLines={1} style={active ? styles.segmentTextActive : styles.segmentText}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <Text style={styles.sectionTitle}>{t('umedaCreation.analytics.versionScorecardTitle')}</Text>
              )}

              {effectiveChartTab === 'versions' ? (
                <Pressable accessibilityRole="button" onPress={openMetricPicker} style={styles.dropdownPill}>
                  <Text numberOfLines={1} style={styles.dropdownTextActive}>{currentMetricLabel}</Text>
                  <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                </Pressable>
              ) : null}
            </View>

            {effectiveChartTab === 'versions' ? (
              <View style={styles.barList}>
                {chartSeries.items.map(({ agg, value, formatted, unit, delta, deltaPositive }) => {
                  const filterKey = agg.template_id ?? '__unlinked__';
                  const active = selectedTemplateFilter === filterKey;
                  const dimmed = selectedTemplateFilter !== null && !active;
                  const barColor = resolveTemplateAccentColor(colors, agg.template_id, orderedTemplateIds);
                  const pct = Math.max(6, Math.round((value / chartSeries.maxVal) * 100));
                  const label = agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate');

                  return (
                    <Pressable
                      key={filterKey}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => onSelectTemplateFilter(active ? null : filterKey)}
                      style={[styles.flexBarRow, active && styles.flexBarRowActive, dimmed && styles.dimmed]}
                      testID={`creation.analytics.version.${filterKey}`}
                    >
                      <View style={styles.flexBarTop}>
                        <View style={styles.flexBarIdentity}>
                          <View style={[styles.dot, { backgroundColor: barColor }]} />
                          <Text style={styles.barVersionText}>{label}</Text>
                          {agg.title ? (
                            <Text numberOfLines={1} style={styles.barTitleText}>{agg.title}</Text>
                          ) : null}
                          <Text style={styles.metaText}>{`n=${agg.sample_count}`}</Text>
                        </View>
                        <View style={styles.flexBarValueWrap}>
                          <Text style={styles.barValueText}>{formatted}</Text>
                          {delta !== null ? (
                            <Text style={deltaPositive ? styles.deltaGood : styles.deltaBad}>
                              {formatSignedDelta(delta, unit)}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                      <View style={styles.barTrack}>
                        <View style={[styles.barFill, { width: `${pct}%`, backgroundColor: barColor }]} />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <View style={styles.funnelList}>
                {funnelStages.map((stage) => (
                  <View key={stage.key} style={styles.funnelStage}>
                    <Text style={styles.funnelStageTitle}>{stage.label}</Text>
                    {stage.bars.map(({ agg, val }) => {
                      const filterKey = agg.template_id ?? '__unlinked__';
                      const barColor = resolveTemplateAccentColor(colors, agg.template_id, orderedTemplateIds);
                      const pct = Math.max(6, Math.round((val / stage.maxVal) * 100));
                      const label = agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate');
                      return (
                        <View key={filterKey} style={styles.funnelBarRow}>
                          <Text numberOfLines={1} style={styles.funnelVersionLabel}>{label}</Text>
                          <View style={styles.funnelTrack}>
                            <View style={[styles.barFill, { width: `${pct}%`, backgroundColor: barColor }]} />
                          </View>
                          <Text style={styles.funnelValueText}>{stage.format(val)}</Text>
                        </View>
                      );
                    })}
                  </View>
                ))}
              </View>
            )}
          </View>
        ) : null}

        {/* Episode / Article Breakdown List (rolls up multi-platform works when viewing All Platforms) */}
        <View style={styles.card}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>
              {t('umedaCreation.analytics.reviewTableTitle')} ({breakdownEntries.length})
            </Text>
            {selectedTemplateFilter ? (
              <Pressable accessibilityRole="button" onPress={() => onSelectTemplateFilter(null)} style={styles.clearBtn}>
                <Text style={styles.clearBtnText}>{t('umedaCreation.analytics.clearTemplateFilter')}</Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.breakdownList}>
            {breakdownEntries.map(({ row, summary }, idx) => {
              const hasMultiPlatforms = Boolean(summary && summary.platforms.length >= 2);
              const isExpanded = hasMultiPlatforms && expandedWorks[row.work_id] === true;
              const isUncovered = row.window_match === 'uncovered';
              const isInterp = row.window_match === 'interpolated';
              const tilde = isInterp ? '~' : '';
              const versionLabel = formatTemplateVersionPair(row.template_version, row.previous_template_version);
              const dotColor = resolveTemplateAccentColor(colors, row.template_id, orderedTemplateIds);
              const b2 = getTwoSecBounceRate(row.snapshot);
              const h5 = getFiveSecCompletionRate(row.snapshot);
              const capturedAgo = windowMode === 'latest' ? formatCapturedAgo(row.latest_captured_at) : null;
              const stale = windowMode === 'latest' && isComparisonRowStale(row);

              return (
                <View key={row.publication_id}>
                  {idx > 0 ? <View style={styles.rowDivider} /> : null}
                  <View style={[styles.breakdownRowWrap, isUncovered && styles.dimmed]}>
                    {hasMultiPlatforms ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={isExpanded ? t('umedaCreation.analytics.collapsePlatforms') : t('umedaCreation.analytics.expandPlatforms')}
                        accessibilityState={{ expanded: isExpanded }}
                        onPress={() => setExpandedWorks((prev) => ({ ...prev, [row.work_id]: !prev[row.work_id] }))}
                        style={styles.expandBtn}
                        testID={`creation.analytics.expand.${row.work_id}`}
                      >
                        {isExpanded ? (
                          <ChevronDown size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                        ) : (
                          <ChevronRight size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                        )}
                      </Pressable>
                    ) : null}

                    <Pressable
                      accessibilityRole="button"
                      onPress={() => onOpenWork(row.work_id)}
                      style={({ pressed }) => [styles.breakdownRow, pressed && styles.pressed]}
                      testID={`creation.analytics.row.${row.publication_id}`}
                    >
                      <View style={styles.breakdownTop}>
                        <Text numberOfLines={1} style={styles.breakdownTitle}>
                          {row.slug ? `${row.slug} · ` : ''}
                          {row.work_title}
                        </Text>
                        <View style={styles.viewsInline}>
                          <Text style={styles.breakdownViews}>{`${tilde}${formatCompactMetric(row.snapshot.views)}`}</Text>
                          {typeof row.delta_views === 'number' && row.delta_views > 0 ? (
                            <Text style={styles.deltaGood}>{`+${formatCompactMetric(row.delta_views)}`}</Text>
                          ) : null}
                        </View>
                      </View>
                      <View style={styles.breakdownMeta}>
                        {hasMultiPlatforms && summary ? (
                          <Text style={styles.metaSecondary}>
                            {summary.platforms
                              .map((p) => `${platformDisplayLabel(p.platform, i18n.language)} ${formatCompactMetric(p.snapshot.views)}`)
                              .join(' · ')}
                          </Text>
                        ) : (
                          <Text style={styles.metaSecondary}>{platformDisplayLabel(row.platform, i18n.language)}</Text>
                        )}
                        {versionLabel ? (
                          <View style={styles.inlineDotText}>
                            <Text style={styles.metaText}>·</Text>
                            <View style={[styles.dot, { backgroundColor: dotColor }]} />
                            <Text style={styles.metaSecondary}>{versionLabel}</Text>
                          </View>
                        ) : null}
                        {isUncovered && row.window_target_hours ? (
                          <Text style={styles.metaText}>
                            {`· ${t('umedaCreation.analytics.uncoveredWindow', { hours: row.window_target_hours })}`}
                          </Text>
                        ) : row.snapshot.hours_since_publish != null ? (
                          <Text style={styles.metaText}>
                            {`· ${tilde}${formatPublishAge(row.snapshot.hours_since_publish)}`}
                          </Text>
                        ) : null}
                        {capturedAgo ? (
                          <Text style={stale ? styles.deltaBad : styles.metaText}>{`· ${capturedAgo}`}</Text>
                        ) : null}
                        {!isArticle && b2 !== null ? (
                          <Text style={styles.metaText}>{`· 2s ${tilde}${formatPercent(b2)}`}</Text>
                        ) : null}
                        {!isArticle && h5 !== null ? (
                          <Text style={styles.metaText}>{`· 5s ${tilde}${formatPercent(h5)}`}</Text>
                        ) : null}
                        {row.snapshot.completion_rate != null ? (
                          <Text style={styles.metaText}>
                            {`· ${isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')} ${tilde}${formatPercent(row.snapshot.completion_rate)}`}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  </View>

                  {isExpanded && summary ? (
                    <View style={styles.subPlatformList}>
                      {summary.platforms.map((sub) => {
                        const subB2 = getTwoSecBounceRate(sub.snapshot);
                        const subH5 = getFiveSecCompletionRate(sub.snapshot);
                        const subTilde = sub.window_match === 'interpolated' ? '~' : '';
                        const subUncovered = sub.window_match === 'uncovered';
                        return (
                          <Pressable
                            key={sub.publication_id}
                            accessibilityRole="button"
                            onPress={() => onOpenWork(sub.work_id)}
                            style={({ pressed }) => [styles.subPlatformRow, subUncovered && styles.dimmed, pressed && styles.pressed]}
                          >
                            <View style={styles.breakdownTop}>
                              <Text style={styles.metaSecondary}>{platformDisplayLabel(sub.platform, i18n.language)}</Text>
                              <View style={styles.viewsInline}>
                                <Text style={styles.subPlatformViews}>{`${subTilde}${formatCompactMetric(sub.snapshot.views)}`}</Text>
                                {typeof sub.delta_views === 'number' && sub.delta_views > 0 ? (
                                  <Text style={styles.deltaGood}>{`+${formatCompactMetric(sub.delta_views)}`}</Text>
                                ) : null}
                              </View>
                            </View>
                            <View style={styles.breakdownMeta}>
                              {subUncovered && sub.window_target_hours ? (
                                <Text style={styles.metaText}>
                                  {t('umedaCreation.analytics.uncoveredWindow', { hours: sub.window_target_hours })}
                                </Text>
                              ) : sub.snapshot.hours_since_publish != null ? (
                                <Text style={styles.metaText}>{`${subTilde}${formatPublishAge(sub.snapshot.hours_since_publish)}`}</Text>
                              ) : null}
                              {!isArticle && subB2 !== null ? (
                                <Text style={styles.metaText}>{`· 2s ${subTilde}${formatPercent(subB2)}`}</Text>
                              ) : null}
                              {!isArticle && subH5 !== null ? (
                                <Text style={styles.metaText}>{`· 5s ${subTilde}${formatPercent(subH5)}`}</Text>
                              ) : null}
                              {sub.snapshot.completion_rate != null ? (
                                <Text style={styles.metaText}>
                                  {`· ${isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')} ${subTilde}${formatPercent(sub.snapshot.completion_rate)}`}
                                </Text>
                              ) : null}
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      </ScrollView>

      {/* Series & Platform Filter Sheet */}
      {filterSheetOpen ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setFilterSheetOpen(false)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.mobile.filterShort')}</Text>
              <View style={styles.modalHeaderRight}>
                {activeSheetCount > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setSeriesFilter('all');
                      setPlatformFilter('all');
                    }}
                    style={styles.clearBtn}
                  >
                    <Text style={styles.clearBtnText}>{t('umedaCreation.resetFilters')}</Text>
                  </Pressable>
                ) : null}
                <Pressable accessibilityRole="button" onPress={() => setFilterSheetOpen(false)} style={styles.iconBtn}>
                  <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                </Pressable>
              </View>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              {availableSeries.length > 1 ? (
                <>
                  <Text style={styles.sheetSectionLabel}>{t('umedaCreation.templates.seriesLabel')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => { setSeriesFilter('all'); setFilterSheetOpen(false); }}
                    style={[styles.sheetOptionRow, effectiveSeries === 'all' && styles.sheetOptionRowActive]}
                  >
                    <Text style={styles.sheetOptionText}>{t('umedaCreation.allSeries')}</Text>
                    {effectiveSeries === 'all' ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                  </Pressable>
                  {availableSeries.map(([sid, stitle]) => (
                    <Pressable
                      key={sid}
                      accessibilityRole="button"
                      onPress={() => { setSeriesFilter(sid); setFilterSheetOpen(false); }}
                      style={[styles.sheetOptionRow, effectiveSeries === sid && styles.sheetOptionRowActive]}
                    >
                      <Text style={styles.sheetOptionText}>{stitle}</Text>
                      {effectiveSeries === sid ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                    </Pressable>
                  ))}
                </>
              ) : null}

              {availablePlatforms.length > 1 ? (
                <>
                  <Text style={styles.sheetSectionLabel}>{t('umedaCreation.publication.platform')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => { setPlatformFilter('all'); setFilterSheetOpen(false); }}
                    style={[styles.sheetOptionRow, effectivePlatform === 'all' && styles.sheetOptionRowActive]}
                  >
                    <Text style={styles.sheetOptionText}>{t('umedaCreation.analytics.allPlatforms')}</Text>
                    {effectivePlatform === 'all' ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                  </Pressable>
                  {availablePlatforms.map((pid) => (
                    <Pressable
                      key={pid}
                      accessibilityRole="button"
                      onPress={() => { setPlatformFilter(pid); setFilterSheetOpen(false); }}
                      style={[styles.sheetOptionRow, effectivePlatform === pid && styles.sheetOptionRowActive]}
                    >
                      <Text style={styles.sheetOptionText}>{platformDisplayLabel(pid, i18n.language)}</Text>
                      {effectivePlatform === pid ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                    </Pressable>
                  ))}
                </>
              ) : null}
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Android / Fallback Metric Picker Sheet */}
      {metricPickerOpen ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setMetricPickerOpen(false)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.mobile.metricPickerLabel')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setMetricPickerOpen(false)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              {metricOptions.map(([key, label]) => (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  onPress={() => { setChartMetric(key); setMetricPickerOpen(false); }}
                  style={[styles.sheetOptionRow, effectiveMetric === key && styles.sheetOptionRowActive]}
                >
                  <Text style={styles.sheetOptionText}>{label}</Text>
                  {effectiveMetric === key ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
  scrollContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  kindRow: { flexDirection: 'row', alignItems: 'center' },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  segmentTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  segmentBtn: {
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segmentText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  segmentTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  dropdownPill: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  dropdownPillActive: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  activeDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.activeGlyph,
  },
  dropdownText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  dropdownTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  card: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  sectionTitle: {
    flexShrink: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  clearBtn: { minHeight: 34, justifyContent: 'center', paddingHorizontal: spacing.xs },
  clearBtnText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  metaText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  metaSecondary: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  dot: { width: 6, height: 6, borderRadius: radius.pill, flexShrink: 0 },

  /* Pure Flexbox Bars (zero SVG text clipping even with 128.5w / 100.0%) */
  barList: { gap: spacing.sm },
  flexBarRow: {
    gap: spacing.xs,
    borderRadius: radius.control,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  flexBarRowActive: {
    backgroundColor: colors.surfaceChip,
  },
  dimmed: { opacity: 0.45 },
  flexBarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  flexBarIdentity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
    minWidth: 0,
  },
  barVersionText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  barTitleText: {
    flexShrink: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  flexBarValueWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  barValueText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  deltaGood: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.statusDone,
  },
  deltaBad: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
  },
  barTrack: {
    height: 10,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceChip,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: radius.micro,
  },

  /* Pure Flexbox Funnel */
  funnelList: { gap: spacing.md },
  funnelStage: { gap: spacing.xs },
  funnelStageTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  funnelBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 24,
  },
  funnelVersionLabel: {
    minWidth: 44,
    maxWidth: 72,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  funnelTrack: {
    flex: 1,
    height: 10,
    borderRadius: radius.micro,
    backgroundColor: colors.surfaceChip,
    overflow: 'hidden',
  },
  funnelValueText: {
    minWidth: 48,
    textAlign: 'right',
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },

  /* Breakdown List */
  breakdownList: { gap: 0 },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  breakdownRowWrap: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
  },
  expandBtn: {
    width: 32,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -spacing.xs,
  },
  breakdownRow: {
    flex: 1,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  pressed: { opacity: 0.78 },
  breakdownTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  breakdownTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  viewsInline: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs,
    flexShrink: 0,
  },
  breakdownViews: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  subPlatformList: {
    paddingLeft: spacing.xl,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  subPlatformRow: {
    paddingVertical: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 2,
  },
  subPlatformViews: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  breakdownMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  inlineDotText: { flexDirection: 'row', alignItems: 'center', gap: 4 },

  modalRoot: { flex: 1, backgroundColor: colors.surface },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  modalHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  modalTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  sheetList: { padding: spacing.lg, gap: spacing.xs },
  sheetSectionLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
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
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
});
