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
import { Check, ChevronDown, ChevronRight, FileText, Film, SlidersHorizontal, X } from 'lucide-react-native';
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
import { MainWindowActionButton, MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { CreationWorkDetail } from './CreationWorkDetail';
import {
  deriveCreationSeriesId,
  parseCsvTags,
  parseOptionalNumber,
  resolveStageDotColor,
  resolveTemplateAccentColor,
  stagesForCreationKind,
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

const KIND_SEGMENTS: readonly (CreationKind | 'all')[] = ['all', 'video', 'article'];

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
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  // Create work modal (unified series picker — no raw series_id input)
  const [createOpen, setCreateOpen] = useState(false);
  const [newKind, setNewKind] = useState<'video' | 'article'>('video');
  const [newTitle, setNewTitle] = useState('');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newStage, setNewStage] = useState<CreationStage>('planned');
  const [newTemplateId, setNewTemplateId] = useState('');
  const [newDurationSec, setNewDurationSec] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newTags, setNewTags] = useState('');
  const [creating, setCreating] = useState(false);

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);

  const seriesChoices = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of allWorks) {
      if (w.series_id) map.set(w.series_id, w.series_title || w.series_id);
    }
    for (const tpl of templates) {
      if (tpl.series_id && !map.has(tpl.series_id)) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    return [...map.entries()];
  }, [allWorks, templates]);

  const existingSeriesEntries = useMemo(
    () => seriesChoices.map(([id, title]) => ({ id, title })),
    [seriesChoices],
  );

  useEffect(() => {
    if (createSignal > 0) {
      const nextKind = kindFilter === 'article' ? 'article' : 'video';
      setNewKind(nextKind);
      setNewTitle('');
      const matchedSeries = seriesFilter !== 'all' ? seriesChoices.find(([sid]) => sid === seriesFilter) : undefined;
      setNewSeriesTitle(matchedSeries ? matchedSeries[1] : '');
      setNewSlug('');
      setNewStage('planned');
      setNewTemplateId(templateFilter !== 'all' ? templateFilter : '');
      setNewDurationSec('');
      setNewSummary('');
      setNewTags('');
      setCreateOpen(true);
    }
  }, [createSignal, kindFilter, seriesFilter, seriesChoices, templateFilter]);

  const availableNewStages = useMemo(() => stagesForCreationKind(newKind), [newKind]);

  const handleNewKindChange = (nextKind: 'video' | 'article') => {
    setNewKind(nextKind);
    const validStages = stagesForCreationKind(nextKind);
    if (!validStages.includes(newStage)) {
      setNewStage(nextKind === 'article' ? 'drafting' : 'planned');
    }
  };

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

  const hasBothKinds = useMemo(() => {
    const src = allWorks.length > 0 ? allWorks : works;
    let hasVideo = false;
    let hasArticle = false;
    for (const w of src) {
      if (w.kind === 'article') hasArticle = true;
      else hasVideo = true;
    }
    return hasVideo && hasArticle;
  }, [allWorks, works]);

  const hasFilterOptions = seriesChoices.length > 1 || templates.length > 0;
  const activeSheetFilterCount = (seriesFilter !== 'all' ? 1 : 0) + (templateFilter !== 'all' ? 1 : 0);

  const filterTriggerLabel = useMemo(() => {
    if (activeSheetFilterCount === 2) {
      return t('umedaCreation.mobile.filterActive', { count: 2 });
    }
    if (seriesFilter !== 'all') {
      const match = seriesChoices.find(([sid]) => sid === seriesFilter);
      return match ? match[1] : seriesFilter;
    }
    if (templateFilter !== 'all') {
      const tpl = templateMap.get(templateFilter);
      return tpl ? tpl.version : templateFilter;
    }
    return t('umedaCreation.allSeries');
  }, [activeSheetFilterCount, seriesFilter, seriesChoices, templateFilter, templateMap, t]);

  const handleCreateWork = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setCreating(true);
    try {
      const dur = parseOptionalNumber(newDurationSec);
      const trimmedSeriesTitle = newSeriesTitle.trim();
      const derivedSeriesId = deriveCreationSeriesId(trimmedSeriesTitle, existingSeriesEntries);
      const res = await execute({
        operation: 'upsert_work',
        work: {
          kind: newKind,
          title,
          series_id: derivedSeriesId,
          series_title: trimmedSeriesTitle || null,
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
      {/* Single-row non-scrolling filter bar + quiet one-line summary (replaces bulky 2×2 KPI card) */}
      <View style={styles.filterBar} testID="creation.works.filterBar">
        {hasBothKinds ? (
          <View style={styles.kindSegmentTrack} accessibilityRole="tablist">
            {KIND_SEGMENTS.map((kindKey) => {
              const active = kindFilter === kindKey;
              return (
                <Pressable
                  key={kindKey}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => onKindFilterChange(kindKey)}
                  style={[styles.kindSegmentBtn, active && styles.kindSegmentBtnActive]}
                  testID={`creation.works.kind.${kindKey}`}
                >
                  <Text numberOfLines={1} style={active ? styles.kindSegmentTextActive : styles.kindSegmentText}>
                    {t(`umedaCreation.kind.${kindKey}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : stats ? (
          <Text numberOfLines={1} style={styles.summaryCompactText} testID="creation.works.summary">
            {t('umedaCreation.summaryLine', {
              works: stats.total_works,
              published: stats.published_publications,
              views: formatCompactMetric(stats.total_views),
            })}
          </Text>
        ) : <View />}

        {hasFilterOptions ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('umedaCreation.mobile.filterSheetTitle')}
            onPress={() => setFilterSheetOpen(true)}
            style={[styles.seriesFilterBtn, activeSheetFilterCount > 0 && styles.seriesFilterBtnActive]}
            testID="creation.works.filterSheetTrigger"
          >
            {activeSheetFilterCount > 0 ? <View style={styles.activeFilterDot} /> : (
              <SlidersHorizontal size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            )}
            <Text numberOfLines={1} style={activeSheetFilterCount > 0 ? styles.seriesFilterTextActive : styles.seriesFilterText}>
              {filterTriggerLabel}
            </Text>
            <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>

      {hasBothKinds && stats ? (
        <Text numberOfLines={1} style={styles.summaryCompactText} testID="creation.works.summary">
          {t('umedaCreation.summaryLine', {
            works: stats.total_works,
            published: stats.published_publications,
            views: formatCompactMetric(stats.total_views),
          })}
        </Text>
      ) : null}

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
          const groupHasMixedKinds =
            group.items.some((item) => item.kind === 'article')
            && group.items.some((item) => item.kind !== 'article');
          return (
            <View key={group.key} style={styles.seriesGroup}>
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
                <Text numberOfLines={1} style={styles.groupTitle}>{group.title}</Text>
                <Text style={styles.groupCount}>{String(group.items.length)}</Text>
              </Pressable>

              {!isCollapsed ? (
                <View style={styles.groupCard}>
                  {group.items.map((w, idx) => {
                    const selected = w.id === selectedWorkId;
                    const tpl = w.template_id ? templateMap.get(w.template_id) : undefined;
                    const prevTpl = w.previous_template_id ? templateMap.get(w.previous_template_id) : undefined;
                    const versionLabel = formatTemplateVersionPair(tpl?.version, prevTpl?.version);
                    const totalViews = w.publications.reduce((sum, p) => sum + (p.latest_metrics?.views ?? 0), 0);
                    const publishedPlatforms = [...new Set(
                      w.publications
                        .filter((p) => p.status === 'published')
                        .map((p) => platformDisplayLabel(p.platform, i18n.language)),
                    )];
                    const allPlatforms = [...new Set(w.publications.map((p) => platformDisplayLabel(p.platform, i18n.language)))];
                    const metricUnit = w.kind === 'video'
                      ? t('umedaCreation.mobile.viewsShort')
                      : t('umedaCreation.mobile.readsShort');
                    // Silent published stage when published platforms are already shown
                    const showStage = w.stage !== 'published' || publishedPlatforms.length === 0;

                    return (
                      <View key={w.id}>
                        {idx > 0 ? <View style={styles.rowDivider} /> : null}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() => onSelectWork(w.id)}
                          style={({ pressed }) => [
                            styles.workRow,
                            selected && styles.workRowSelected,
                            pressed && styles.pressed,
                          ]}
                          testID={`creation.work.row.${w.id}`}
                        >
                          <View style={styles.workRowTop}>
                            <View style={styles.workTitleWrap}>
                              {groupHasMixedKinds ? (
                                w.kind === 'video' ? (
                                  <Film size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                                ) : (
                                  <FileText size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                                )
                              ) : null}
                              <Text numberOfLines={2} style={styles.workRowTitle}>
                                {w.slug ? `${w.slug} · ` : ''}
                                {w.title}
                              </Text>
                            </View>
                            {totalViews > 0 ? (
                              <View style={styles.viewsStatWrap}>
                                <Text style={styles.viewsStat}>{formatCompactMetric(totalViews)}</Text>
                                <Text style={styles.viewsUnit}>{metricUnit}</Text>
                              </View>
                            ) : null}
                          </View>

                          <View style={groupHasMixedKinds ? styles.workMetaLineIndented : styles.workMetaLine}>
                            {showStage ? (
                              <>
                                <View style={[styles.dot, { backgroundColor: resolveStageDotColor(colors, w.stage) }]} />
                                <Text style={styles.metaPrimary}>{t(`umedaCreation.stage.${w.stage}`)}</Text>
                              </>
                            ) : null}
                            {allPlatforms.length > 0 ? (
                              <Text numberOfLines={1} style={styles.metaText}>
                                {`${showStage ? '· ' : ''}${allPlatforms.join('/')}`}
                              </Text>
                            ) : null}
                            {versionLabel ? (
                              <View style={styles.versionInline}>
                                {(showStage || allPlatforms.length > 0) ? <Text style={styles.metaText}>·</Text> : null}
                                <View
                                  style={[
                                    styles.versionDot,
                                    { backgroundColor: resolveTemplateAccentColor(colors, w.template_id, orderedTemplateIds) },
                                  ]}
                                />
                                <Text style={styles.versionInlineText}>{versionLabel}</Text>
                              </View>
                            ) : null}
                          </View>
                        </Pressable>
                      </View>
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
              existingSeries={existingSeriesEntries}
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
          existingSeries={existingSeriesEntries}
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

      {/* Series & Template Filter Sheet Modal */}
      <Modal
        visible={filterSheetOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setFilterSheetOpen(false)}
      >
        <View style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('umedaCreation.mobile.filterSheetTitle')}</Text>
            <View style={styles.modalHeaderRight}>
              {activeSheetFilterCount > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    onSeriesFilterChange('all');
                    onTemplateFilterChange('all');
                  }}
                  style={styles.resetFilterBtn}
                >
                  <Text style={styles.resetFilterText}>{t('umedaCreation.resetFilters')}</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" onPress={() => setFilterSheetOpen(false)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          <ScrollView contentContainerStyle={styles.filterSheetBody}>
            {seriesChoices.length > 1 ? (
              <View style={styles.sheetSection}>
                <Text style={styles.sheetSectionTitle}>{t('umedaCreation.templates.seriesLabel')}</Text>
                <View style={styles.sheetGroupCard}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: seriesFilter === 'all' }}
                    onPress={() => {
                      onSeriesFilterChange('all');
                      setFilterSheetOpen(false);
                    }}
                    style={[styles.sheetOptionRow, seriesFilter === 'all' && styles.sheetOptionRowActive]}
                  >
                    <Text style={seriesFilter === 'all' ? styles.sheetOptionTextActive : styles.sheetOptionText}>
                      {t('umedaCreation.allSeries')}
                    </Text>
                    {seriesFilter === 'all' ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                  </Pressable>
                  {seriesChoices.map(([sid, stitle]) => {
                    const active = seriesFilter === sid;
                    return (
                      <View key={sid}>
                        <View style={styles.rowDivider} />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            onSeriesFilterChange(sid);
                            setFilterSheetOpen(false);
                          }}
                          style={[styles.sheetOptionRow, active && styles.sheetOptionRowActive]}
                        >
                          <Text numberOfLines={1} style={active ? styles.sheetOptionTextActive : styles.sheetOptionText}>
                            {stitle}
                          </Text>
                          {active ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {templates.length > 0 ? (
              <View style={styles.sheetSection}>
                <Text style={styles.sheetSectionTitle}>{t('umedaCreation.links.template')}</Text>
                <View style={styles.sheetGroupCard}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: templateFilter === 'all' }}
                    onPress={() => {
                      onTemplateFilterChange('all');
                      setFilterSheetOpen(false);
                    }}
                    style={[styles.sheetOptionRow, templateFilter === 'all' && styles.sheetOptionRowActive]}
                  >
                    <Text style={templateFilter === 'all' ? styles.sheetOptionTextActive : styles.sheetOptionText}>
                      {t('umedaCreation.analytics.allTemplates')}
                    </Text>
                    {templateFilter === 'all' ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                  </Pressable>
                  {templates.map((tpl) => {
                    const active = templateFilter === tpl.id;
                    return (
                      <View key={tpl.id}>
                        <View style={styles.rowDivider} />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            onTemplateFilterChange(tpl.id);
                            setFilterSheetOpen(false);
                          }}
                          style={[styles.sheetOptionRow, active && styles.sheetOptionRowActive]}
                        >
                          <View style={styles.sheetTplLabelRow}>
                            <View
                              style={[
                                styles.dot,
                                { backgroundColor: resolveTemplateAccentColor(colors, tpl.id, orderedTemplateIds) },
                              ]}
                            />
                            <Text numberOfLines={1} style={active ? styles.sheetOptionTextActive : styles.sheetOptionText}>
                              {`${tpl.version} · ${tpl.title}`}
                            </Text>
                          </View>
                          {active ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </ScrollView>
        </View>
      </Modal>

      {/* Create Work Modal (Unified Series Picker + Kind-filtered Stages) */}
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
                onPress={() => handleNewKindChange('video')}
              />
              <MainWindowOptionButton
                label={t('umedaCreation.kind.article')}
                selected={newKind === 'article'}
                onPress={() => handleNewKindChange('article')}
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
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.seriesLabel')}</Text>
            {seriesChoices.length > 0 ? (
              <View style={styles.wrapChipsRow}>
                <MainWindowOptionButton
                  label={t('umedaCreation.ungrouped')}
                  selected={!newSeriesTitle.trim()}
                  onPress={() => setNewSeriesTitle('')}
                />
                {seriesChoices.map(([sid, stitle]) => (
                  <MainWindowOptionButton
                    key={sid}
                    label={stitle}
                    selected={newSeriesTitle.trim() === stitle}
                    onPress={() => setNewSeriesTitle(stitle)}
                  />
                ))}
              </View>
            ) : null}
            <TextInput
              style={styles.input}
              value={newSeriesTitle}
              onChangeText={setNewSeriesTitle}
              placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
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
            <View style={styles.wrapChipsRow}>
              {availableNewStages.map((st) => (
                <MainWindowOptionButton
                  key={st}
                  label={t(`umedaCreation.stage.${st}`)}
                  selected={newStage === st}
                  onPress={() => setNewStage(st)}
                />
              ))}
            </View>
            {templates.length > 0 ? (
              <>
                <Text style={styles.fieldLabel}>{t('umedaCreation.templates.selectTemplateLabel')}</Text>
                <View style={styles.wrapChipsRow}>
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
                </View>
              </>
            ) : null}
            {newKind === 'video' ? (
              <>
                <Text style={styles.fieldLabel}>{t('umedaCreation.mobile.durationSecPlaceholder')}</Text>
                <TextInput
                  style={styles.input}
                  value={newDurationSec}
                  onChangeText={setNewDurationSec}
                  placeholder={t('umedaCreation.mobile.durationSecPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  keyboardType="numeric"
                />
              </>
            ) : null}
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
  listContent: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },

  /* Single-row filter bar & quiet summary */
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  summaryCompactText: {
    flexShrink: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  kindSegmentTrack: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  kindSegmentBtn: {
    minHeight: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kindSegmentBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  kindSegmentText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  kindSegmentTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  seriesFilterBtn: {
    flexShrink: 1,
    maxWidth: '48%',
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  seriesFilterBtnActive: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  activeFilterDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.activeGlyph,
    flexShrink: 0,
  },
  seriesFilterText: {
    flexShrink: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  seriesFilterTextActive: {
    flexShrink: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },

  centerBox: { paddingVertical: spacing.xxl, alignItems: 'center', justifyContent: 'center' },
  seriesGroup: { gap: spacing.xs },
  seriesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.xs,
  },
  groupTitle: {
    flex: 1,
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  groupCount: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },

  groupCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.md,
    backgroundColor: colors.border,
  },
  workRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: spacing.xs,
  },
  workRowSelected: {
    backgroundColor: colors.surfaceChip,
  },
  pressed: { opacity: 0.78 },
  workRowTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  workTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  workRowTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  viewsStatWrap: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 3,
    flexShrink: 0,
  },
  viewsStat: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  viewsUnit: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  workMetaLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
  },
  workMetaLineIndented: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: iconSize.sm + spacing.sm,
  },
  dot: { width: 6, height: 6, borderRadius: radius.pill, flexShrink: 0 },
  metaPrimary: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  metaText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  versionInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  versionDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  versionInlineText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    fontFamily: monoFont,
  },

  /* Filter & Create Modals */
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
  resetFilterBtn: { minHeight: 36, paddingHorizontal: spacing.sm, justifyContent: 'center' },
  resetFilterText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  filterSheetBody: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  sheetSection: { gap: spacing.xs },
  sheetSectionTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    paddingHorizontal: spacing.xs,
  },
  sheetGroupCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  sheetOptionRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  sheetOptionRowActive: {
    backgroundColor: colors.surfaceChip,
  },
  sheetTplLabelRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  sheetOptionText: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  sheetOptionTextActive: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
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
  wrapChipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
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
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
});
