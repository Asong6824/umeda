import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, FileText, Film, X } from 'lucide-react-native';
import {
  formatCompactMetric,
  formatTemplateVersionPair,
  platformDisplayLabel,
  type CreationKind,
  type CreationOverviewStats,
  type CreationRequest,
  type CreationResponse,
  type CreationSettings,
  type CreationStage,
  type CreationTemplate,
  type CreationWorkDetail as CreationWorkDetailData,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowEmptyState, MainWindowMetric, MainWindowOptionButton, SummaryStrip } from '@/components/MobilePrimitives';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { CreationWorkDetail } from './CreationWorkDetail';
import {
  CREATION_STAGES_ORDER,
  formatPercent,
  parseCsvTags,
  parseOptionalNumber,
  resolveStageDotColor,
  resolveTemplateAccentColor,
} from './creationHelpers';

interface CreationWorksViewProps {
  works: readonly CreationWorkWithPublications[];
  allWorks: readonly CreationWorkWithPublications[];
  stats: CreationOverviewStats | null;
  templates: readonly CreationTemplate[];
  orderedTemplateIds: readonly string[];
  settings: CreationSettings | null;
  loading: boolean;
  kindFilter: CreationKind | 'all';
  onKindFilterChange: (next: CreationKind | 'all') => void;
  seriesFilter: string;
  onSeriesFilterChange: (next: string) => void;
  templateFilter: string;
  onTemplateFilterChange: (next: string) => void;
  selectedWorkId: string | null;
  onSelectWork: (id: string | null) => void;
  detail: CreationWorkDetailData | null;
  detailLoading: boolean;
  splitPane: boolean;
  listWidth: number;
  createSignal: number;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
  onOpenTemplate: (templateId: string) => void;
}

export function CreationWorksView({
  works,
  allWorks,
  stats,
  templates,
  orderedTemplateIds,
  settings,
  loading,
  kindFilter,
  onKindFilterChange,
  seriesFilter,
  onSeriesFilterChange,
  templateFilter,
  onTemplateFilterChange,
  selectedWorkId,
  onSelectWork,
  detail,
  detailLoading,
  splitPane,
  listWidth,
  createSignal,
  execute,
  onRefresh,
  onOpenTemplate,
}: CreationWorksViewProps) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [collapsedSeries, setCollapsedSeries] = useState<Record<string, boolean>>({});

  // Create work modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newKind, setNewKind] = useState<'video' | 'article'>('video');
  const [newTitle, setNewTitle] = useState('');
  const [newSeriesId, setNewSeriesId] = useState('');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newStage, setNewStage] = useState<CreationStage>('planned');
  const [newTemplateId, setNewTemplateId] = useState('');
  const [newDurationSec, setNewDurationSec] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newTags, setNewTags] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (createSignal > 0) {
      setNewKind(kindFilter === 'article' ? 'article' : 'video');
      setNewTitle('');
      setNewSeriesId(seriesFilter !== 'all' ? seriesFilter : '');
      setNewSeriesTitle('');
      setNewSlug('');
      setNewStage('planned');
      setNewTemplateId(templateFilter !== 'all' ? templateFilter : '');
      setNewDurationSec('');
      setNewSummary('');
      setNewTags('');
      setCreateOpen(true);
    }
  }, [createSignal, kindFilter, seriesFilter, templateFilter]);

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);

  const seriesChoices = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of allWorks) {
      if (w.series_id) {
        map.set(w.series_id, w.series_title || w.series_id);
      }
    }
    return [...map.entries()];
  }, [allWorks]);

  const groupedWorks = useMemo(() => {
    const groups = new Map<string, { key: string; title: string; items: CreationWorkWithPublications[] }>();
    for (const w of works) {
      const key = w.series_id || '__ungrouped__';
      const title = w.series_title || w.series_id || t('umedaCreation.ungrouped');
      const group = groups.get(key) ?? { key, title, items: [] };
      group.items.push(w);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [works, t]);

  const handleCreateWork = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setCreating(true);
    try {
      const dur = parseOptionalNumber(newDurationSec);
      const res = await execute({
        operation: 'upsert_work',
        work: {
          kind: newKind,
          title,
          series_id: newSeriesId.trim() || null,
          series_title: newSeriesTitle.trim() || null,
          slug: newSlug.trim() || null,
          stage: newStage,
          template_id: newTemplateId || null,
          summary: newSummary,
          tags: parseCsvTags(newTags),
          ...(dur ? { production_meta: { duration_sec: dur } } : {}),
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setCreateOpen(false);
      onRefresh();
      if (res.work?.id) onSelectWork(res.work.id);
    } finally {
      setCreating(false);
    }
  };

  const renderListPane = () => (
    <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false} testID="creation.works.list">
      {/* Overview KPI Strip */}
      {stats ? (
        <SummaryStrip style={styles.kpiStrip}>
          <MainWindowMetric label={t('umedaCreation.stats.totalWorks')} value={stats.total_works} />
          <MainWindowMetric label={t('umedaCreation.stats.published')} value={stats.published_publications} />
          <MainWindowMetric label={t('umedaCreation.stats.totalViews')} value={formatCompactMetric(stats.total_views)} />
          <MainWindowMetric label={t('umedaCreation.stats.avgCompletion')} value={formatPercent(stats.avg_completion_rate)} />
        </SummaryStrip>
      ) : null}

      {/* Kind & Series Filters */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        <MainWindowOptionButton
          label={t('umedaCreation.kind.all')}
          selected={kindFilter === 'all'}
          onPress={() => onKindFilterChange('all')}
        />
        <MainWindowOptionButton
          label={t('umedaCreation.kind.video')}
          selected={kindFilter === 'video'}
          onPress={() => onKindFilterChange('video')}
        />
        <MainWindowOptionButton
          label={t('umedaCreation.kind.article')}
          selected={kindFilter === 'article'}
          onPress={() => onKindFilterChange('article')}
        />
        {seriesChoices.length > 0 ? (
          <>
            <View style={styles.filterDivider} />
            <MainWindowOptionButton
              label={t('umedaCreation.allSeries')}
              selected={seriesFilter === 'all'}
              onPress={() => onSeriesFilterChange('all')}
            />
            {seriesChoices.map(([sid, stitle]) => (
              <MainWindowOptionButton
                key={sid}
                label={stitle}
                selected={seriesFilter === sid}
                onPress={() => onSeriesFilterChange(sid)}
              />
            ))}
          </>
        ) : null}
        {templates.length > 0 ? (
          <>
            <View style={styles.filterDivider} />
            <MainWindowOptionButton
              label={t('umedaCreation.analytics.allTemplates')}
              selected={templateFilter === 'all'}
              onPress={() => onTemplateFilterChange('all')}
            />
            {templates.map((tpl) => (
              <MainWindowOptionButton
                key={tpl.id}
                label={tpl.version}
                selected={templateFilter === tpl.id}
                onPress={() => onTemplateFilterChange(tpl.id)}
              />
            ))}
          </>
        ) : null}
      </ScrollView>

      {loading && works.length === 0 ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color={colors.textTertiary} size="small" />
        </View>
      ) : works.length === 0 ? (
        <MainWindowEmptyState
          title={t('umedaCreation.empty.title')}
          copy={t('umedaCreation.empty.hint')}
        >
          <MainWindowActionButton
            action={{
              label: t('umedaCreation.newWork'),
              tone: 'primary',
              onPress: () => setCreateOpen(true),
            }}
            density="compact"
          />
        </MainWindowEmptyState>
      ) : (
        groupedWorks.map((group) => {
          const isCollapsed = collapsedSeries[group.key] === true;
          return (
            <View key={group.key} style={styles.seriesGroup}>
              {groupedWorks.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setCollapsedSeries((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
                  style={styles.seriesHeader}
                >
                  {isCollapsed ? (
                    <ChevronRight size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                  ) : (
                    <ChevronDown size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                  )}
                  <Text style={styles.groupTitle}>{group.title}</Text>
                  <Text style={styles.metaText}>{group.items.length}</Text>
                </Pressable>
              ) : null}

              {!isCollapsed ? (
                <View style={styles.cardList}>
                  {group.items.map((w) => {
                    const selected = w.id === selectedWorkId;
                    const tpl = w.template_id ? templateMap.get(w.template_id) : undefined;
                    const prevTpl = w.previous_template_id ? templateMap.get(w.previous_template_id) : undefined;
                    const versionLabel = formatTemplateVersionPair(tpl?.version, prevTpl?.version);
                    const totalViews = w.publications.reduce((sum, p) => sum + (p.latest_metrics?.views ?? 0), 0);
                    const totalLikes = w.publications.reduce((sum, p) => sum + (p.latest_metrics?.likes ?? 0), 0);

                    return (
                      <Pressable
                        key={w.id}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => onSelectWork(w.id)}
                        style={({ pressed }) => [
                          styles.workCard,
                          selected && styles.workCardSelected,
                          pressed && styles.pressed,
                        ]}
                        testID={`creation.work.row.${w.id}`}
                      >
                        <View style={styles.workCardTop}>
                          <View style={styles.workTitleWrap}>
                            {w.kind === 'video' ? (
                              <Film size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                            ) : (
                              <FileText size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                            )}
                            <Text numberOfLines={2} style={styles.workCardTitle}>
                              {w.slug ? `${w.slug} · ` : ''}
                              {w.title}
                            </Text>
                          </View>
                          {totalViews > 0 ? (
                            <Text style={styles.viewsStat}>{formatCompactMetric(totalViews)}</Text>
                          ) : null}
                        </View>

                        <View style={styles.workMetaRow}>
                          <View style={styles.inlineMeta}>
                            <View style={[styles.dot, { backgroundColor: resolveStageDotColor(colors, w.stage) }]} />
                            <Text style={styles.metaText}>{t(`umedaCreation.stage.${w.stage}`)}</Text>
                          </View>
                          {versionLabel ? (
                            <View style={styles.miniChip}>
                              <View
                                style={[
                                  styles.dot,
                                  { backgroundColor: resolveTemplateAccentColor(colors, w.template_id, orderedTemplateIds) },
                                ]}
                              />
                              <Text style={styles.miniChipText}>{versionLabel}</Text>
                            </View>
                          ) : null}
                          {w.publications.map((p) => (
                            <View key={p.id} style={styles.miniChip}>
                              <Text style={styles.miniChipText}>
                                {platformDisplayLabel(p.platform, i18n.language)}
                                {p.status === 'published' ? ` · ${t('umedaCreation.pubStatus.publishedShort')}` : ''}
                              </Text>
                            </View>
                          ))}
                          {totalLikes > 0 ? (
                            <Text style={styles.metaText}>
                              {t('umedaCreation.metrics.likes')} {formatCompactMetric(totalLikes)}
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
        })
      )}
    </ScrollView>
  );

  return (
    <View style={styles.root}>
      {splitPane ? (
        <View style={styles.splitRow}>
          <View style={[styles.splitListPane, { width: listWidth }]}>{renderListPane()}</View>
          <View style={styles.splitDetailPane}>
            <CreationWorkDetail
              detail={detail}
              loading={detailLoading}
              templates={templates}
              orderedTemplateIds={orderedTemplateIds}
              settings={settings}
              execute={execute}
              onRefresh={onRefresh}
              onDeleted={() => {
                onSelectWork(null);
                onRefresh();
              }}
              onOpenTemplate={onOpenTemplate}
            />
          </View>
        </View>
      ) : selectedWorkId ? (
        <CreationWorkDetail
          detail={detail}
          loading={detailLoading}
          templates={templates}
          orderedTemplateIds={orderedTemplateIds}
          settings={settings}
          execute={execute}
          onRefresh={onRefresh}
          onDeleted={() => {
            onSelectWork(null);
            onRefresh();
          }}
          onOpenTemplate={onOpenTemplate}
        />
      ) : (
        renderListPane()
      )}

      {/* Create Work Modal */}
      <Modal visible={createOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setCreateOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('umedaCreation.newWork')}</Text>
            <Pressable accessibilityRole="button" onPress={() => setCreateOpen(false)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.kindLabel')}</Text>
            <View style={styles.kindPickRow}>
              <MainWindowOptionButton
                label={t('umedaCreation.kind.video')}
                selected={newKind === 'video'}
                onPress={() => setNewKind('video')}
              />
              <MainWindowOptionButton
                label={t('umedaCreation.kind.article')}
                selected={newKind === 'article'}
                onPress={() => setNewKind('article')}
              />
            </View>
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.titlePlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newTitle}
              onChangeText={setNewTitle}
              placeholder={t('umedaCreation.form.titlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.seriesTitlePlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newSeriesTitle}
              onChangeText={setNewSeriesTitle}
              placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.seriesIdPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newSeriesId}
              onChangeText={setNewSeriesId}
              placeholder={t('umedaCreation.form.seriesIdPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.slugPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newSlug}
              onChangeText={setNewSlug}
              placeholder={t('umedaCreation.form.slugPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.stage.label')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
              {CREATION_STAGES_ORDER.map((st) => (
                <MainWindowOptionButton
                  key={st}
                  label={t(`umedaCreation.stage.${st}`)}
                  selected={newStage === st}
                  onPress={() => setNewStage(st)}
                />
              ))}
            </ScrollView>
            {templates.length > 0 ? (
              <>
                <Text style={styles.fieldLabel}>{t('umedaCreation.templates.selectTemplateLabel')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                  <MainWindowOptionButton
                    label={t('umedaCreation.links.none')}
                    selected={!newTemplateId}
                    onPress={() => setNewTemplateId('')}
                  />
                  {templates.map((tpl) => (
                    <MainWindowOptionButton
                      key={tpl.id}
                      label={`${tpl.version} · ${tpl.title}`}
                      selected={newTemplateId === tpl.id}
                      onPress={() => setNewTemplateId(tpl.id)}
                    />
                  ))}
                </ScrollView>
              </>
            ) : null}
            <Text style={styles.fieldLabel}>{t('umedaCreation.mobile.durationSecPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newDurationSec}
              onChangeText={setNewDurationSec}
              placeholder={t('umedaCreation.mobile.durationSecPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              keyboardType="numeric"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.tagsPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={newTags}
              onChangeText={setNewTags}
              placeholder={t('umedaCreation.form.tagsPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.summaryPlaceholder')}</Text>
            <TextInput
              style={styles.multilineInput}
              value={newSummary}
              onChangeText={setNewSummary}
              placeholder={t('umedaCreation.form.summaryPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
            />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton
              action={{ label: t('umedaCreation.cancel'), onPress: () => setCreateOpen(false) }}
              grow
            />
            <MainWindowActionButton
              action={{ label: t('umedaCreation.save'), tone: 'primary', busy: creating, onPress: () => void handleCreateWork() }}
              grow
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  splitRow: { flex: 1, flexDirection: 'row' },
  splitListPane: { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  splitDetailPane: { flex: 1, minWidth: 0 },
  listContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  kpiStrip: { gap: spacing.sm },
  filterRow: { gap: spacing.xs, alignItems: 'center', paddingVertical: spacing.xs },
  filterDivider: { width: StyleSheet.hairlineWidth, height: 20, backgroundColor: colors.border, marginHorizontal: spacing.xs },
  centerBox: { paddingVertical: spacing.xxl, alignItems: 'center', justifyContent: 'center' },
  seriesGroup: { gap: spacing.sm },
  seriesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingVertical: spacing.xs,
  },
  groupTitle: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
  },
  cardList: { gap: spacing.sm },
  workCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  workCardSelected: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  pressed: { opacity: 0.78 },
  workCardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.sm },
  workTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, minWidth: 0 },
  workCardTitle: {
    flex: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  viewsStat: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  workMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  inlineMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 8, height: 8, borderRadius: radius.pill },
  metaText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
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
  modalTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.control },
  modalBody: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl },
  modalFooter: {
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  kindPickRow: { flexDirection: 'row', gap: spacing.sm },
  fieldLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  input: {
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
  multilineInput: {
    minHeight: 96,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
});
