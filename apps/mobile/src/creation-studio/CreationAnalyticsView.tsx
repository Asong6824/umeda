import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Rect, Text as SvgText } from 'react-native-svg';
import {
  computeTemplateAggregates,
  formatCompactMetric,
  formatTemplateVersionPair,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  platformDisplayLabel,
  type CreationMetricComparisonRow,
  type CreationRequest,
  type CreationResponse,
  type CreationTemplate,
  type CreationTemplateAggregate,
} from '@umeda/maker-shared/creation-studio';
import { Text } from '@/components/AppText';
import { MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { fontWeight, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import {
  computeDeltaValue,
  formatPercent,
  formatPublishAge,
  formatSecondsCompact,
  formatSignedDelta,
  resolveTemplateAccentColor,
} from './creationHelpers';

type AnalyticsWindow = 'latest' | '24' | '72' | '168';
type ChartMetricKey = 'views' | 'twoSecBounce' | 'fiveSecHold' | 'avgWatch' | 'completion' | 'engagement' | 'feedRatio';

const BAR_SVG_HEIGHT = 22;
const BAR_TRACK_WIDTH = 220;
const BAR_RADIUS = 4;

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
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [windowMode, setWindowMode] = useState<AnalyticsWindow>('latest');
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [chartMetric, setChartMetric] = useState<ChartMetricKey>('views');
  const [comparisons, setComparisons] = useState<CreationMetricComparisonRow[]>([]);
  const [loading, setLoading] = useState(true);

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
    return () => {
      alive = false;
    };
  }, [execute, windowMode, version]);

  const availablePlatforms = useMemo(() => {
    const set = new Set<string>();
    for (const row of comparisons) set.add(row.platform);
    return [...set];
  }, [comparisons]);

  const platformFiltered = useMemo(
    () => (platformFilter === 'all' ? comparisons : comparisons.filter((c) => c.platform === platformFilter)),
    [comparisons, platformFilter],
  );

  const aggregates = useMemo(() => {
    const raw = computeTemplateAggregates(platformFiltered, templates);
    const orderIdx = new Map(orderedTemplateIds.map((id, i) => [id, i]));
    return [...raw].sort((a, b) => {
      if (a.template_id === null) return 1;
      if (b.template_id === null) return -1;
      return (orderIdx.get(a.template_id) ?? 999) - (orderIdx.get(b.template_id) ?? 999);
    });
  }, [platformFiltered, templates, orderedTemplateIds]);

  const aggById = useMemo(
    () => new Map(aggregates.filter((a) => a.template_id).map((a) => [a.template_id!, a])),
    [aggregates],
  );

  const filteredRows = useMemo(() => {
    if (!selectedTemplateFilter) return platformFiltered;
    if (selectedTemplateFilter === '__unlinked__') {
      return platformFiltered.filter((c) => !c.template_id);
    }
    return platformFiltered.filter((c) => c.template_id === selectedTemplateFilter);
  }, [platformFiltered, selectedTemplateFilter]);

  const chartSeries = useMemo(() => {
    const readMetric = (agg: CreationTemplateAggregate): { value: number | null; formatted: string } => {
      switch (chartMetric) {
        case 'views':
          return { value: agg.avg_views, formatted: formatCompactMetric(agg.avg_views) };
        case 'twoSecBounce':
          return { value: agg.avg_two_sec_bounce, formatted: formatPercent(agg.avg_two_sec_bounce) };
        case 'fiveSecHold':
          return { value: agg.avg_five_sec_completion, formatted: formatPercent(agg.avg_five_sec_completion) };
        case 'avgWatch':
          return { value: agg.avg_watch_sec, formatted: formatSecondsCompact(agg.avg_watch_sec) };
        case 'completion':
          return { value: agg.avg_completion_rate, formatted: formatPercent(agg.avg_completion_rate) };
        case 'engagement':
          return { value: agg.avg_engagement_rate, formatted: formatPercent(agg.avg_engagement_rate, 2) };
        case 'feedRatio':
          return { value: agg.avg_feed_ratio, formatted: formatPercent(agg.avg_feed_ratio) };
      }
    };
    const items = aggregates
      .map((agg) => ({ agg, ...readMetric(agg) }))
      .filter((item): item is { agg: CreationTemplateAggregate; value: number; formatted: string } => item.value !== null);
    const maxVal = Math.max(1, ...items.map((i) => i.value));
    return { items, maxVal };
  }, [aggregates, chartMetric]);

  const funnelStages = useMemo(() => {
    const stages: Array<{
      key: string;
      label: string;
      hint: string;
      getValue: (agg: CreationTemplateAggregate) => number | null;
      format: (v: number) => string;
    }> = [
      {
        key: '2s',
        label: t('umedaCreation.analytics.funnel2sRetention'),
        hint: t('umedaCreation.analytics.funnel2sHint'),
        getValue: (a) => a.avg_two_sec_retention,
        format: (v) => formatPercent(v),
      },
      {
        key: '5s',
        label: t('umedaCreation.metrics.fiveSecCompletion'),
        hint: t('umedaCreation.analytics.funnel5sHint'),
        getValue: (a) => a.avg_five_sec_completion,
        format: (v) => formatPercent(v),
      },
      {
        key: 'watchRatio',
        label: t('umedaCreation.analytics.funnelWatchRatio'),
        hint: t('umedaCreation.analytics.funnelWatchHint'),
        getValue: (a) => a.avg_watch_ratio,
        format: (v) => formatPercent(v),
      },
      {
        key: 'completion',
        label: t('umedaCreation.metrics.completion'),
        hint: t('umedaCreation.analytics.funnelCompletionHint'),
        getValue: (a) => a.avg_completion_rate,
        format: (v) => formatPercent(v),
      },
      {
        key: 'engagement',
        label: t('umedaCreation.analytics.engagement'),
        hint: t('umedaCreation.analytics.funnelEngagementHint'),
        getValue: (a) => a.avg_engagement_rate,
        format: (v) => formatPercent(v, 2),
      },
    ];
    return stages
      .map((stage) => {
        const bars = aggregates
          .map((agg) => ({ agg, val: stage.getValue(agg) }))
          .filter((b): b is { agg: CreationTemplateAggregate; val: number } => b.val !== null);
        const maxVal = Math.max(1, ...bars.map((b) => b.val));
        return { ...stage, bars, maxVal };
      })
      .filter((stage) => stage.bars.length > 0);
  }, [aggregates, t]);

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
    <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} testID="creation.analytics.scroll">
      {/* Window & Platform Filters */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        <MainWindowOptionButton
          label={t('umedaCreation.analytics.windowLatest')}
          selected={windowMode === 'latest'}
          onPress={() => setWindowMode('latest')}
        />
        <MainWindowOptionButton
          label={t('umedaCreation.mobile.window24h')}
          selected={windowMode === '24'}
          onPress={() => setWindowMode('24')}
        />
        <MainWindowOptionButton
          label={t('umedaCreation.mobile.window72h')}
          selected={windowMode === '72'}
          onPress={() => setWindowMode('72')}
        />
        <MainWindowOptionButton
          label={t('umedaCreation.mobile.window7d')}
          selected={windowMode === '168'}
          onPress={() => setWindowMode('168')}
        />
        {availablePlatforms.length > 1 ? (
          <>
            <View style={styles.filterDivider} />
            <MainWindowOptionButton
              label={t('umedaCreation.analytics.allPlatforms')}
              selected={platformFilter === 'all'}
              onPress={() => setPlatformFilter('all')}
            />
            {availablePlatforms.map((pid) => (
              <MainWindowOptionButton
                key={pid}
                label={platformDisplayLabel(pid, i18n.language)}
                selected={platformFilter === pid}
                onPress={() => setPlatformFilter(pid)}
              />
            ))}
          </>
        ) : null}
      </ScrollView>

      {/* Template Version Scorecards */}
      {aggregates.length > 0 ? (
        <View style={styles.card}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>{t('umedaCreation.analytics.versionScorecardTitle')}</Text>
            {selectedTemplateFilter ? (
              <Pressable accessibilityRole="button" onPress={() => onSelectTemplateFilter(null)} style={styles.clearBtn}>
                <Text style={styles.clearBtnText}>{t('umedaCreation.analytics.clearTemplateFilter')}</Text>
              </Pressable>
            ) : null}
          </View>
          <Text style={styles.metaText}>{t('umedaCreation.analytics.versionScorecardHint')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scorecardRow}>
            {aggregates.map((agg) => {
              const filterKey = agg.template_id ?? '__unlinked__';
              const active = selectedTemplateFilter === filterKey;
              const dotColor = resolveTemplateAccentColor(colors, agg.template_id, orderedTemplateIds);
              const parentAgg = agg.parent_template_id ? aggById.get(agg.parent_template_id) : undefined;
              const viewsDelta = computeDeltaValue(agg.avg_views, parentAgg?.avg_views);
              const bounceDelta = computeDeltaValue(agg.avg_two_sec_bounce, parentAgg?.avg_two_sec_bounce);

              return (
                <Pressable
                  key={filterKey}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelectTemplateFilter(active ? null : filterKey)}
                  style={[styles.scorecard, active && styles.scorecardActive]}
                  testID={`creation.analytics.scorecard.${filterKey}`}
                >
                  <View style={styles.scorecardHeader}>
                    <View style={[styles.dot, { backgroundColor: dotColor }]} />
                    <Text numberOfLines={1} style={styles.scorecardVersion}>
                      {agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate')}
                    </Text>
                    <Text style={styles.metaText}>
                      {t('umedaCreation.analytics.sampleEpisodes', { count: agg.sample_count })}
                    </Text>
                  </View>
                  {agg.title ? (
                    <Text numberOfLines={1} style={styles.scorecardTitle}>{agg.title}</Text>
                  ) : null}
                  <View style={styles.scorecardKpi}>
                    <Text style={styles.scorecardMainVal}>{formatCompactMetric(agg.avg_views)}</Text>
                    <Text style={styles.metaText}>{t('umedaCreation.templates.avgViews')}</Text>
                    {viewsDelta !== null && parentAgg?.version ? (
                      <Text style={viewsDelta >= 0 ? styles.deltaGood : styles.deltaBad}>
                        {formatSignedDelta(viewsDelta)} ({t('umedaCreation.mobile.deltaVsParent', { version: parentAgg.version })})
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.scorecardSubMetrics}>
                    <Text style={styles.metaText}>
                      {t('umedaCreation.metrics.twoSecBounce')} {formatPercent(agg.avg_two_sec_bounce)}
                      {bounceDelta !== null ? ` (${formatSignedDelta(bounceDelta, '%')})` : ''}
                    </Text>
                    <Text style={styles.metaText}>
                      {t('umedaCreation.metrics.fiveSecCompletion')} {formatPercent(agg.avg_five_sec_completion)} · {t('umedaCreation.metrics.avgWatch')} {formatSecondsCompact(agg.avg_watch_sec)}
                    </Text>
                    <Text style={styles.metaText}>
                      {t('umedaCreation.analytics.engagement')} {formatPercent(agg.avg_engagement_rate, 2)}
                      {agg.avg_views_per_hour != null ? ` · ${agg.avg_views_per_hour}${t('umedaCreation.mobile.viewsPerHour')}` : ''}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {/* Version Comparison SVG Bar Chart */}
      {chartSeries.items.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('umedaCreation.analytics.evolutionChartTitle')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {(
              [
                ['views', t('umedaCreation.metrics.views')],
                ['twoSecBounce', t('umedaCreation.metrics.twoSecBounce')],
                ['fiveSecHold', t('umedaCreation.metrics.fiveSecCompletion')],
                ['avgWatch', t('umedaCreation.metrics.avgWatch')],
                ['completion', t('umedaCreation.metrics.completion')],
                ['engagement', t('umedaCreation.analytics.engagement')],
                ['feedRatio', t('umedaCreation.metrics.feedRatio')],
              ] as const
            ).map(([key, label]) => (
              <MainWindowOptionButton
                key={key}
                label={label}
                selected={chartMetric === key}
                onPress={() => setChartMetric(key)}
              />
            ))}
          </ScrollView>
          <View style={styles.barList}>
            {chartSeries.items.map(({ agg, value, formatted }) => {
              const filterKey = agg.template_id ?? '__unlinked__';
              const barColor = resolveTemplateAccentColor(colors, agg.template_id, orderedTemplateIds);
              const barWidth = Math.max(8, Math.round((value / chartSeries.maxVal) * (BAR_TRACK_WIDTH - 48)));
              const label = agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate');
              return (
                <Pressable
                  key={filterKey}
                  accessibilityRole="button"
                  onPress={() => onSelectTemplateFilter(selectedTemplateFilter === filterKey ? null : filterKey)}
                  style={styles.barRow}
                >
                  <Text numberOfLines={1} style={styles.barLabel}>{label}</Text>
                  <Svg width={BAR_TRACK_WIDTH} height={BAR_SVG_HEIGHT}>
                    <Rect
                      x={0}
                      y={3}
                      width={BAR_TRACK_WIDTH - 48}
                      height={16}
                      rx={BAR_RADIUS}
                      fill={colors.surfaceChip}
                    />
                    <Rect
                      x={0}
                      y={3}
                      width={barWidth}
                      height={16}
                      rx={BAR_RADIUS}
                      fill={barColor}
                    />
                    <SvgText
                      x={BAR_TRACK_WIDTH - 42}
                      y={15}
                      fontSize={typeScale.micro}
                      fill={colors.textSecondary}
                    >
                      {formatted}
                    </SvgText>
                  </Svg>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Retention Funnel Comparison */}
      {funnelStages.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('umedaCreation.analytics.funnelTitle')}</Text>
          <Text style={styles.metaText}>{t('umedaCreation.analytics.funnelSubtitle')}</Text>
          <View style={styles.funnelList}>
            {funnelStages.map((stage) => (
              <View key={stage.key} style={styles.funnelStage}>
                <View style={styles.funnelStageHeader}>
                  <Text style={styles.funnelStageTitle}>{stage.label}</Text>
                  <Text style={styles.metaText}>{stage.hint}</Text>
                </View>
                {stage.bars.map(({ agg, val }) => {
                  const barColor = resolveTemplateAccentColor(colors, agg.template_id, orderedTemplateIds);
                  const pctWidth = Math.max(6, Math.round((val / stage.maxVal) * (BAR_TRACK_WIDTH - 48)));
                  return (
                    <View key={agg.template_id ?? '__unlinked__'} style={styles.barRow}>
                      <Text numberOfLines={1} style={styles.barLabel}>
                        {agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate')}
                      </Text>
                      <Svg width={BAR_TRACK_WIDTH} height={BAR_SVG_HEIGHT}>
                        <Rect x={0} y={4} width={BAR_TRACK_WIDTH - 48} height={14} rx={BAR_RADIUS} fill={colors.surfaceChip} />
                        <Rect x={0} y={4} width={pctWidth} height={14} rx={BAR_RADIUS} fill={barColor} />
                        <SvgText x={BAR_TRACK_WIDTH - 42} y={15} fontSize={typeScale.micro} fill={colors.textSecondary}>
                          {stage.format(val)}
                        </SvgText>
                      </Svg>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Episode Breakdown List */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>
          {t('umedaCreation.analytics.reviewTableTitle')} ({filteredRows.length})
        </Text>
        <View style={styles.breakdownList}>
          {filteredRows.map((row) => {
            const versionLabel = formatTemplateVersionPair(row.template_version, row.previous_template_version);
            const dotColor = resolveTemplateAccentColor(colors, row.template_id, orderedTemplateIds);
            const b2 = getTwoSecBounceRate(row.snapshot);
            const h5 = getFiveSecCompletionRate(row.snapshot);
            const feed = getFeedRatio(row.snapshot);

            return (
              <Pressable
                key={row.publication_id}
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
                  <Text style={styles.breakdownViews}>{formatCompactMetric(row.snapshot.views)}</Text>
                </View>
                <View style={styles.breakdownMeta}>
                  <View style={styles.miniChip}>
                    <Text style={styles.miniChipText}>
                      {platformDisplayLabel(row.platform, i18n.language)}
                    </Text>
                  </View>
                  {versionLabel ? (
                    <View style={styles.miniChip}>
                      <View style={[styles.dot, { backgroundColor: dotColor }]} />
                      <Text style={styles.miniChipText}>{versionLabel}</Text>
                    </View>
                  ) : null}
                  {row.snapshot.hours_since_publish != null ? (
                    <Text style={styles.metaText}>{formatPublishAge(row.snapshot.hours_since_publish)}</Text>
                  ) : null}
                  {row.engagement_rate != null ? (
                    <Text style={styles.metaText}>
                      {t('umedaCreation.analytics.engagement')} {formatPercent(row.engagement_rate, 2)}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.breakdownMeta}>
                  <Text style={styles.metaText}>
                    {t('umedaCreation.metrics.likes')} {formatCompactMetric(row.snapshot.likes)} · {t('umedaCreation.metrics.favorites')} {formatCompactMetric(row.snapshot.favorites)}
                  </Text>
                  {b2 !== null ? (
                    <Text style={styles.metaText}>· 2s {formatPercent(b2)}</Text>
                  ) : null}
                  {h5 !== null ? (
                    <Text style={styles.metaText}>· 5s {formatPercent(h5)}</Text>
                  ) : null}
                  {feed !== null ? (
                    <Text style={styles.metaText}>· {t('umedaCreation.metrics.feedRatio')} {formatPercent(feed)}</Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
  scrollContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  filterRow: { gap: spacing.xs, alignItems: 'center', paddingVertical: spacing.xs },
  filterDivider: { width: StyleSheet.hairlineWidth, height: 20, backgroundColor: colors.border, marginHorizontal: spacing.xs },
  card: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  sectionTitle: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  clearBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm },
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
  scorecardRow: { gap: spacing.sm, paddingVertical: spacing.xs },
  scorecard: {
    width: 224,
    backgroundColor: colors.surface,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xs,
  },
  scorecardActive: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  scorecardHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 8, height: 8, borderRadius: radius.pill },
  scorecardVersion: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  scorecardTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  scorecardKpi: { gap: spacing.xs, paddingVertical: spacing.xs },
  scorecardMainVal: {
    fontSize: typeScale.headline,
    lineHeight: lineHeight.headline,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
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
    color: colors.statusAccent,
  },
  scorecardSubMetrics: { gap: spacing.xs },
  barList: { gap: spacing.xs },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  barLabel: {
    width: 68,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  funnelList: { gap: spacing.md },
  funnelStage: { gap: spacing.xs },
  funnelStageHeader: { gap: spacing.xs },
  funnelStageTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  breakdownList: { gap: spacing.sm },
  breakdownRow: {
    backgroundColor: colors.surface,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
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
  breakdownViews: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  breakdownMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  miniChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  miniChipText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
});
