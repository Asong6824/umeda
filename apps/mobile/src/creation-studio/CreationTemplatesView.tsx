import { useEffect, useMemo, useState } from 'react';
import {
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
import { Copy, MoreHorizontal, Pencil, X } from 'lucide-react-native';
import {
  CREATION_TEMPLATE_STATUSES,
  computeTemplateAggregates,
  formatCompactMetric,
  suggestNextTemplateVersion,
  type CreationKind,
  type CreationMetricComparisonRow,
  type CreationRequest,
  type CreationResponse,
  type CreationTemplate,
  type CreationTemplateStatus,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { MarkdownFileReader } from '@/session/MarkdownFileReader';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import {
  deriveCreationSeriesId,
  formatPercent,
  formatSecondsCompact,
  parseCsvTags,
  resolveTemplateAccentColor,
} from './creationHelpers';

const TEMPLATE_SKELETON_ZH = `## 本版目标与改动\n- 核心目标：\n- 相对上一版的变化：\n\n## 内容结构\n1. 开场\n2. 主体\n3. 收尾\n\n## 发布检查清单\n- [ ] 核对标题、封面与标签\n- [ ] 发布后记录数据快照\n`;
const TEMPLATE_SKELETON_EN = `## Goal & Changes\n- Objective:\n- Changes vs. previous version:\n\n## Content Structure\n1. Opening\n2. Body\n3. Closing\n\n## Publishing Checklist\n- [ ] Verify title, cover, and tags\n- [ ] Log post-publish metrics snapshot\n`;

interface CreationTemplatesViewProps {
  templates: readonly CreationTemplate[];
  orderedTemplateIds: readonly string[];
  works: readonly CreationWorkWithPublications[];
  comparisons: readonly CreationMetricComparisonRow[];
  selectedTemplateId: string | null;
  onSelectTemplate: (id: string | null) => void;
  splitPane: boolean;
  listWidth: number;
  createSignal: number;
  query: string;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
  onOpenWork: (workId: string) => void;
  onCompareInAnalytics: (templateId: string) => void;
}

export function CreationTemplatesView({
  templates,
  orderedTemplateIds,
  works,
  comparisons,
  selectedTemplateId,
  onSelectTemplate,
  splitPane,
  listWidth,
  createSignal,
  query,
  execute,
  onRefresh,
  onOpenWork,
  onCompareInAnalytics,
}: CreationTemplatesViewProps) {
  const { t, i18n } = useTranslation();
  const { colors, mode: themeMode } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const defaultSkeleton = i18n.language.toLowerCase().startsWith('zh') ? TEMPLATE_SKELETON_ZH : TEMPLATE_SKELETON_EN;

  const [detailTab, setDetailTab] = useState<'read' | 'edit' | 'performance'>('read');
  const [busy, setBusy] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);

  // Edit state for active template (unified series input — no raw series_id)
  const [editTitle, setEditTitle] = useState('');
  const [editVersion, setEditVersion] = useState('V1');
  const [editKind, setEditKind] = useState<CreationKind>('video');
  const [editSeriesTitle, setEditSeriesTitle] = useState('');
  const [editParentId, setEditParentId] = useState('');
  const [editStatus, setEditStatus] = useState<CreationTemplateStatus>('active');
  const [editSummary, setEditSummary] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editMarkdown, setEditMarkdown] = useState('');

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newVersion, setNewVersion] = useState('V1');
  const [newKind, setNewKind] = useState<CreationKind>('video');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newContent, setNewContent] = useState('');

  const existingSeries = useMemo(() => {
    const map = new Map<string, string>();
    for (const tpl of templates) {
      if (tpl.series_id) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    for (const w of works) {
      if (w.series_id && !map.has(w.series_id)) map.set(w.series_id, w.series_title || w.series_id);
    }
    return [...map.entries()].map(([id, title]) => ({ id, title }));
  }, [templates, works]);

  useEffect(() => {
    if (createSignal > 0) {
      setNewTitle('');
      setNewVersion('V1');
      setNewKind('video');
      setNewSeriesTitle('');
      setNewSummary('');
      setNewContent('');
      setCreateOpen(true);
    }
  }, [createSignal]);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) =>
      tpl.title.toLowerCase().includes(q)
      || tpl.version.toLowerCase().includes(q)
      || tpl.summary.toLowerCase().includes(q)
      || tpl.content_md.toLowerCase().includes(q)
      || (tpl.series_title?.toLowerCase().includes(q) ?? false)
      || tpl.tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [templates, query]);

  const aggregatesById = useMemo(() => {
    const aggs = computeTemplateAggregates(comparisons, templates);
    return new Map(aggs.map((a) => [a.template_id, a]));
  }, [comparisons, templates]);

  const workCountByTemplate = useMemo(() => {
    const map = new Map<string, CreationWorkWithPublications[]>();
    for (const w of works) {
      if (!w.template_id) continue;
      const list = map.get(w.template_id) ?? [];
      list.push(w);
      map.set(w.template_id, list);
    }
    return map;
  }, [works]);

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);
  const selectedTemplate = selectedTemplateId ? templateMap.get(selectedTemplateId) ?? null : null;

  useEffect(() => {
    if (!selectedTemplate) return;
    setEditTitle(selectedTemplate.title);
    setEditVersion(selectedTemplate.version);
    setEditKind(selectedTemplate.kind);
    setEditSeriesTitle(selectedTemplate.series_title || selectedTemplate.series_id || '');
    setEditParentId(selectedTemplate.parent_template_id ?? '');
    setEditStatus(selectedTemplate.status);
    setEditSummary(selectedTemplate.summary);
    setEditTags(selectedTemplate.tags.join(', '));
    setEditMarkdown(selectedTemplate.content_md);
  }, [selectedTemplate]);

  const groupedTemplates = useMemo(() => {
    const groups = new Map<string, { key: string; title: string; items: CreationTemplate[] }>();
    for (const tpl of filteredTemplates) {
      const key = tpl.series_id || '__ungrouped__';
      const title = tpl.series_title || tpl.series_id || t('umedaCreation.ungrouped');
      const group = groups.get(key) ?? { key, title, items: [] };
      group.items.push(tpl);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [filteredTemplates, t]);

  const handleSaveTemplate = async () => {
    if (!selectedTemplate) return;
    const title = editTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setBusy(true);
    try {
      const trimmedSeries = editSeriesTitle.trim();
      const derivedSeriesId = deriveCreationSeriesId(trimmedSeries, existingSeries);
      const res = await execute({
        operation: 'upsert_template',
        template: {
          id: selectedTemplate.id,
          title,
          version: editVersion.trim() || 'V1',
          kind: editKind,
          series_id: derivedSeriesId,
          series_title: trimmedSeries || null,
          parent_template_id: editParentId || null,
          status: editStatus,
          summary: editSummary,
          tags: parseCsvTags(editTags),
          content_md: editMarkdown,
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setDetailTab('read');
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleForkTemplate = async (source: CreationTemplate) => {
    const nextVersion = suggestNextTemplateVersion(source.version);
    setBusy(true);
    try {
      const res = await execute({
        operation: 'upsert_template',
        template: {
          kind: source.kind,
          series_id: source.series_id,
          series_title: source.series_title,
          version: nextVersion,
          title: `${source.title} (${nextVersion})`,
          summary: source.summary,
          content_md: source.content_md,
          parent_template_id: source.id,
          status: 'draft',
          tags: source.tags,
          meta: source.meta,
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      onRefresh();
      if (res.template?.id) {
        onSelectTemplate(res.template.id);
        setDetailTab('edit');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTemplate = (tpl: CreationTemplate) => {
    Alert.alert(
      t('umedaCreation.templates.deleteConfirmTitle'),
      t('umedaCreation.templates.deleteConfirmDesc', { title: `${tpl.version} · ${tpl.title}` }),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void execute({ operation: 'delete_template', id: tpl.id })
              .then(() => {
                onSelectTemplate(null);
                onRefresh();
              })
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  const openDetailOverflow = (tpl: CreationTemplate) => {
    if (Platform.OS === 'ios') {
      void showActionMenu<'analytics' | 'delete'>({
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items: [
          { key: 'analytics', label: t('umedaCreation.templates.viewInAnalytics') },
          { key: 'delete', label: t('umedaCreation.delete'), destructive: true },
        ],
      }).then((result) => {
        if (result.kind === 'action') {
          if (result.key === 'analytics') onCompareInAnalytics(tpl.id);
          else handleDeleteTemplate(tpl);
        }
      });
      return;
    }
    setOverflowOpen(true);
  };

  const handleCreateTemplate = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setBusy(true);
    try {
      const trimmedSeries = newSeriesTitle.trim();
      const derivedSeriesId = deriveCreationSeriesId(trimmedSeries, existingSeries);
      const res = await execute({
        operation: 'upsert_template',
        template: {
          title,
          version: newVersion.trim() || 'V1',
          kind: newKind,
          series_id: derivedSeriesId,
          series_title: trimmedSeries || null,
          summary: newSummary,
          content_md: newContent || defaultSkeleton,
          status: 'active',
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setCreateOpen(false);
      onRefresh();
      if (res.template?.id) {
        onSelectTemplate(res.template.id);
        setDetailTab('read');
      }
    } finally {
      setBusy(false);
    }
  };

  const renderListPane = () => (
    <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false} testID="creation.templates.list">
      {filteredTemplates.length === 0 ? (
        <MainWindowEmptyState
          title={t('umedaCreation.templates.emptyTitle')}
          copy={t('umedaCreation.templates.emptyHint')}
        >
          <MainWindowActionButton
            action={{
              label: t('umedaCreation.templates.new'),
              tone: 'primary',
              onPress: () => setCreateOpen(true),
            }}
            density="compact"
          />
        </MainWindowEmptyState>
      ) : (
        groupedTemplates.map((group) => (
          <View key={group.key} style={styles.seriesGroup}>
            {groupedTemplates.length > 1 ? (
              <Text style={styles.groupTitle}>{group.title}</Text>
            ) : null}
            <View style={styles.groupCard}>
              {group.items.map((tpl, idx) => {
                const selected = tpl.id === selectedTemplateId;
                const dotColor = resolveTemplateAccentColor(colors, tpl.id, orderedTemplateIds);
                const agg = aggregatesById.get(tpl.id);
                const linkedCount = (workCountByTemplate.get(tpl.id) ?? []).length;
                const tplIsArticle = tpl.kind === 'article';
                const isArchived = tpl.status === 'archived';

                return (
                  <View key={tpl.id}>
                    {idx > 0 ? <View style={styles.rowDivider} /> : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        onSelectTemplate(tpl.id);
                        setDetailTab('read');
                      }}
                      style={({ pressed }) => [
                        styles.templateRow,
                        selected && styles.templateRowSelected,
                        pressed && styles.pressed,
                      ]}
                      testID={`creation.template.row.${tpl.id}`}
                    >
                      <View style={styles.rowTop}>
                        <View style={[styles.dot, { backgroundColor: dotColor }]} />
                        <Text style={isArchived ? styles.versionTextMuted : styles.versionText}>{tpl.version}</Text>
                        <Text numberOfLines={1} style={isArchived ? styles.cardTitleMuted : styles.cardTitle}>
                          {tpl.title}
                        </Text>
                        {tpl.status === 'draft' ? (
                          <Text style={styles.statusDraftText}>{t('umedaCreation.templates.status.draft')}</Text>
                        ) : isArchived ? (
                          <Text style={styles.metaText}>{t('umedaCreation.templates.status.archivedShort')}</Text>
                        ) : null}
                      </View>

                      {(linkedCount > 0 || agg?.avg_views != null) ? (
                        <View style={styles.metaRow}>
                          {linkedCount > 0 ? (
                            <Text style={styles.metaText}>
                              {tplIsArticle
                                ? t('umedaCreation.templates.articleCount', { count: linkedCount })
                                : t('umedaCreation.templates.workCount', { count: linkedCount })}
                            </Text>
                          ) : null}
                          {agg?.avg_views != null ? (
                            <Text style={styles.metaText}>
                              {linkedCount > 0 ? '· ' : ''}
                              {tplIsArticle
                                ? t('umedaCreation.templates.avgReadsShort', { views: formatCompactMetric(agg.avg_views) })
                                : t('umedaCreation.templates.avgViewsShort', { views: formatCompactMetric(agg.avg_views) })}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </View>
        ))
      )}
    </ScrollView>
  );

  const renderDetailPane = () => {
    if (!selectedTemplate) {
      return (
        <View style={styles.centerBox}>
          <Text style={styles.emptyCopy}>{t('umedaCreation.mobile.selectTemplatePrompt')}</Text>
        </View>
      );
    }

    const dotColor = resolveTemplateAccentColor(colors, selectedTemplate.id, orderedTemplateIds);
    const parent = selectedTemplate.parent_template_id ? templateMap.get(selectedTemplate.parent_template_id) : undefined;
    const agg = aggregatesById.get(selectedTemplate.id);
    const linkedWorks = workCountByTemplate.get(selectedTemplate.id) ?? [];
    const tplIsArticle = selectedTemplate.kind === 'article';

    return (
      <View style={styles.detailRoot}>
        {/* Single-row compact detail bar (phone omits duplicate title already shown in CreationScreen header) */}
        <View style={styles.detailHeader}>
          {splitPane ? (
            <View style={styles.detailTitleRow}>
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <Text style={styles.versionText}>{selectedTemplate.version}</Text>
              <Text numberOfLines={1} style={styles.detailTitle}>{selectedTemplate.title}</Text>
            </View>
          ) : null}

          <View style={styles.detailControlsRow}>
            <View style={styles.detailModeTrack} accessibilityRole="tablist">
              {(
                [
                  ['read', t('umedaCreation.mobile.readMode'), undefined],
                  ['edit', t('umedaCreation.mobile.editMode'), undefined],
                  ['performance', t('umedaCreation.mobile.tabPerformanceShort'), linkedWorks.length > 0 ? String(linkedWorks.length) : undefined],
                ] as const
              ).map(([modeKey, label, badge]) => {
                const active = detailTab === modeKey;
                return (
                  <Pressable
                    key={modeKey}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => setDetailTab(modeKey)}
                    style={[styles.detailModeItem, active && styles.detailModeItemActive]}
                  >
                    <Text numberOfLines={1} style={active ? styles.detailModeTextActive : styles.detailModeText}>
                      {label}
                    </Text>
                    {badge ? <Text style={styles.detailModeBadge}>{badge}</Text> : null}
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaCreation.templates.forkVersion')}
              onPress={() => void handleForkTemplate(selectedTemplate)}
              style={styles.iconBtn}
              testID="creation.template.fork"
            >
              <Copy size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaCreation.templates.moreActions')}
              onPress={() => openDetailOverflow(selectedTemplate)}
              style={styles.iconBtn}
            >
              <MoreHorizontal size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>

        {detailTab === 'read' ? (
          <View style={styles.readerBody}>
            {(selectedTemplate.summary || parent || !splitPane) ? (
              <View style={styles.readerMetaBanner}>
                <View style={styles.metaRow}>
                  <View style={[styles.dot, { backgroundColor: dotColor }]} />
                  <Text style={styles.metaSecondary}>{selectedTemplate.version}</Text>
                  {selectedTemplate.status !== 'active' ? (
                    <Text style={styles.metaText}>{`· ${t(`umedaCreation.templates.status.${selectedTemplate.status}`)}`}</Text>
                  ) : null}
                  {parent ? (
                    <Text style={styles.metaText}>
                      {`· ${t('umedaCreation.templates.evolveFrom', { version: parent.version })}`}
                    </Text>
                  ) : null}
                </View>
                {selectedTemplate.summary ? (
                  <Text style={styles.summaryText}>{selectedTemplate.summary}</Text>
                ) : null}
              </View>
            ) : null}
            <MarkdownFileReader markdown={selectedTemplate.content_md || t('umedaCreation.templates.emptyBodyFallback')} />
          </View>
        ) : detailTab === 'edit' ? (
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.readerBody}>
            <ScrollView contentContainerStyle={styles.editContent}>
              <View style={styles.twoColRow}>
                <View style={styles.versionCol}>
                  <Text style={styles.fieldLabel}>{t('umedaCreation.templates.versionLabel')}</Text>
                  <TextInput
                    style={styles.input}
                    value={editVersion}
                    onChangeText={setEditVersion}
                    placeholder={t('umedaCreation.templates.versionPlaceholder')}
                    placeholderTextColor={colors.textPlaceholder}
                  />
                </View>
                <View style={styles.titleCol}>
                  <Text style={styles.fieldLabel}>{t('umedaCreation.templates.titleLabel')}</Text>
                  <TextInput
                    style={styles.input}
                    value={editTitle}
                    onChangeText={setEditTitle}
                    placeholder={t('umedaCreation.templates.titlePlaceholder')}
                    placeholderTextColor={colors.textPlaceholder}
                  />
                </View>
              </View>

              <Text style={styles.fieldLabel}>{t('umedaCreation.publication.status')}</Text>
              <View style={styles.kindPickRow}>
                {CREATION_TEMPLATE_STATUSES.map((st) => (
                  <MainWindowOptionButton
                    key={st}
                    label={t(`umedaCreation.templates.status.${st}`)}
                    selected={editStatus === st}
                    onPress={() => setEditStatus(st)}
                  />
                ))}
              </View>

              <Text style={styles.fieldLabel}>{t('umedaCreation.templates.seriesLabel')}</Text>
              {existingSeries.length > 0 ? (
                <View style={styles.kindPickRow}>
                  <MainWindowOptionButton
                    label={t('umedaCreation.ungrouped')}
                    selected={!editSeriesTitle.trim()}
                    onPress={() => setEditSeriesTitle('')}
                  />
                  {existingSeries.map((s) => (
                    <MainWindowOptionButton
                      key={s.id}
                      label={s.title}
                      selected={editSeriesTitle.trim() === s.title}
                      onPress={() => setEditSeriesTitle(s.title)}
                    />
                  ))}
                </View>
              ) : null}
              <TextInput
                style={styles.input}
                value={editSeriesTitle}
                onChangeText={setEditSeriesTitle}
                placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
              />

              <Text style={styles.fieldLabel}>{t('umedaCreation.templates.summaryLabel')}</Text>
              <TextInput
                style={styles.input}
                value={editSummary}
                onChangeText={setEditSummary}
                placeholder={t('umedaCreation.templates.summaryPlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
              />

              <Text style={styles.fieldLabel}>{t('umedaCreation.templates.tagsLabel')}</Text>
              <TextInput
                style={styles.input}
                value={editTags}
                onChangeText={setEditTags}
                placeholder={t('umedaCreation.form.tagsPlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
              />

              <Text style={styles.fieldLabel}>{t('umedaCreation.templates.editorTitle')}</Text>
              <TextInput
                style={styles.markdownEditor}
                value={editMarkdown}
                onChangeText={setEditMarkdown}
                placeholder={t('umedaCreation.templates.editorPlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
                multiline
                textAlignVertical="top"
              />

              <View style={styles.saveBar}>
                <MainWindowActionButton
                  action={{ label: t('umedaCreation.cancel'), onPress: () => setDetailTab('read') }}
                  grow
                />
                <MainWindowActionButton
                  action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleSaveTemplate() }}
                  grow
                />
              </View>
            </ScrollView>
          </KeyboardAvoidingView>
        ) : (
          <ScrollView contentContainerStyle={styles.editContent}>
            {agg ? (
              <View style={styles.perfSummaryCard}>
                <Text style={styles.sectionTitle}>{t('umedaCreation.templates.linkedPerformanceTitle')}</Text>
                <View style={styles.metricsGrid}>
                  <PerfCell
                    label={tplIsArticle ? t('umedaCreation.templates.avgReads') : t('umedaCreation.templates.avgViews')}
                    value={formatCompactMetric(agg.avg_views)}
                  />
                  {!tplIsArticle ? (
                    <>
                      <PerfCell label={t('umedaCreation.metrics.twoSecBounce')} value={formatPercent(agg.avg_two_sec_bounce)} />
                      <PerfCell label={t('umedaCreation.metrics.fiveSecCompletion')} value={formatPercent(agg.avg_five_sec_completion)} />
                    </>
                  ) : null}
                  <PerfCell label={t('umedaCreation.metrics.avgWatch')} value={formatSecondsCompact(agg.avg_watch_sec)} />
                  <PerfCell
                    label={tplIsArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}
                    value={formatPercent(agg.avg_completion_rate)}
                  />
                  <PerfCell label={t('umedaCreation.analytics.engagement')} value={formatPercent(agg.avg_engagement_rate, 2)} />
                </View>
              </View>
            ) : null}

            {linkedWorks.length === 0 ? (
              <Text style={styles.emptyCopy}>{t('umedaCreation.templates.noLinkedWorks')}</Text>
            ) : (
              <View style={styles.groupCard}>
                {linkedWorks.map((w, idx) => {
                  const totalViews = w.publications.reduce((s, p) => s + (p.latest_metrics?.views ?? 0), 0);
                  return (
                    <View key={w.id}>
                      {idx > 0 ? <View style={styles.rowDivider} /> : null}
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => onOpenWork(w.id)}
                        style={({ pressed }) => [styles.templateRow, pressed && styles.pressed]}
                      >
                        <View style={styles.rowTop}>
                          <Text numberOfLines={1} style={styles.cardTitle}>
                            {w.slug ? `${w.slug} · ` : ''}
                            {w.title}
                          </Text>
                          <Text style={styles.statValue}>
                            {totalViews > 0 ? formatCompactMetric(totalViews) : t('umedaCreation.templates.noMetricsYet')}
                          </Text>
                        </View>
                        <Text style={styles.metaText}>{t(`umedaCreation.stage.${w.stage}`)}</Text>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
        )}

        {/* Android / Fallback Overflow Sheet */}
        {overflowOpen ? (
          <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOverflowOpen(false)}>
            <View style={styles.modalRoot}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>{t('umedaCreation.templates.moreActions')}</Text>
                <Pressable accessibilityRole="button" onPress={() => setOverflowOpen(false)} style={styles.iconBtn}>
                  <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.sheetList}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setOverflowOpen(false); onCompareInAnalytics(selectedTemplate.id); }}
                  style={styles.sheetOptionRow}
                >
                  <Text style={styles.sheetOptionText}>{t('umedaCreation.templates.viewInAnalytics')}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setOverflowOpen(false); handleDeleteTemplate(selectedTemplate); }}
                  style={styles.sheetOptionRow}
                >
                  <Text style={styles.sheetOptionTextDanger}>{t('umedaCreation.delete')}</Text>
                </Pressable>
              </ScrollView>
            </View>
          </Modal>
        ) : null}
      </View>
    );
  };

  return (
    <View style={styles.root}>
      {splitPane ? (
        <View style={styles.splitRow}>
          <View style={[styles.splitListPane, { width: listWidth }]}>{renderListPane()}</View>
          <View style={styles.splitDetailPane}>{renderDetailPane()}</View>
        </View>
      ) : selectedTemplate ? (
        renderDetailPane()
      ) : (
        renderListPane()
      )}

      {/* Create Template Modal (Unified Series Picker) */}
      <Modal visible={createOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setCreateOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('umedaCreation.templates.new')}</Text>
            <Pressable accessibilityRole="button" onPress={() => setCreateOpen(false)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <View style={styles.kindPickRow}>
              <MainWindowOptionButton label={t('umedaCreation.kind.video')} selected={newKind === 'video'} onPress={() => setNewKind('video')} />
              <MainWindowOptionButton label={t('umedaCreation.kind.article')} selected={newKind === 'article'} onPress={() => setNewKind('article')} />
            </View>
            <View style={styles.twoColRow}>
              <View style={styles.versionCol}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.templates.versionLabel')}</Text>
                <TextInput style={styles.input} value={newVersion} onChangeText={setNewVersion} placeholder="V1" placeholderTextColor={colors.textPlaceholder} />
              </View>
              <View style={styles.titleCol}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.templates.titleLabel')}</Text>
                <TextInput style={styles.input} value={newTitle} onChangeText={setNewTitle} placeholder={t('umedaCreation.templates.titlePlaceholder')} placeholderTextColor={colors.textPlaceholder} />
              </View>
            </View>
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.seriesLabel')}</Text>
            {existingSeries.length > 0 ? (
              <View style={styles.kindPickRow}>
                <MainWindowOptionButton
                  label={t('umedaCreation.ungrouped')}
                  selected={!newSeriesTitle.trim()}
                  onPress={() => setNewSeriesTitle('')}
                />
                {existingSeries.map((s) => (
                  <MainWindowOptionButton
                    key={s.id}
                    label={s.title}
                    selected={newSeriesTitle.trim() === s.title}
                    onPress={() => setNewSeriesTitle(s.title)}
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
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.summaryLabel')}</Text>
            <TextInput style={styles.input} value={newSummary} onChangeText={setNewSummary} placeholder={t('umedaCreation.templates.summaryPlaceholder')} placeholderTextColor={colors.textPlaceholder} />
            <View style={styles.editorLabelRow}>
              <Text style={styles.fieldLabel}>{t('umedaCreation.templates.editorTitle')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setNewContent(defaultSkeleton)} style={styles.inlineTextBtn}>
                <Pencil size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                <Text style={styles.smallActionText}>{t('umedaCreation.templates.insertSkeleton')}</Text>
              </Pressable>
            </View>
            <TextInput
              style={styles.markdownEditor}
              value={newContent}
              onChangeText={setNewContent}
              placeholder={t('umedaCreation.templates.editorPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
            />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton action={{ label: t('umedaCreation.cancel'), onPress: () => setCreateOpen(false) }} grow />
            <MainWindowActionButton action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleCreateTemplate() }} grow />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function PerfCell({ label, value }: { label: string; value: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.perfCell}>
      <Text style={styles.statValue}>{value}</Text>
      <Text numberOfLines={1} style={styles.metaText}>{label}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  splitRow: { flex: 1, flexDirection: 'row' },
  splitListPane: { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  splitDetailPane: { flex: 1, minWidth: 0 },
  listContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  seriesGroup: { gap: spacing.xs },
  groupTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
    paddingHorizontal: spacing.xs,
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
  templateRow: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: spacing.xs,
  },
  templateRowSelected: {
    backgroundColor: colors.surfaceChip,
  },
  pressed: { opacity: 0.78 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radius.pill, flexShrink: 0 },
  versionText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  versionTextMuted: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
    fontFamily: monoFont,
  },
  cardTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  cardTitleMuted: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  statusDraftText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  summaryText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  metaSecondary: {
    fontSize: typeScale.caption,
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
  emptyCopy: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  detailRoot: { flex: 1, backgroundColor: colors.surface },
  detailHeader: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  detailTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  detailTitle: {
    flex: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  detailControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  detailModeTrack: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  detailModeItem: {
    flex: 1,
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderRadius: radius.control,
    paddingHorizontal: spacing.xs,
  },
  detailModeItemActive: {
    backgroundColor: colors.surfaceElevated,
  },
  detailModeText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  detailModeTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  detailModeBadge: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  smallActionText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  readerBody: { flex: 1 },
  readerMetaBanner: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  editContent: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl },
  twoColRow: { flexDirection: 'row', gap: spacing.sm },
  versionCol: { width: 96, gap: spacing.xs },
  titleCol: { flex: 1, gap: spacing.xs },
  kindPickRow: { flexDirection: 'row', gap: spacing.xs, flexWrap: 'wrap' },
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
  markdownEditor: {
    minHeight: 240,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    fontFamily: monoFont,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  saveBar: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  perfSummaryCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  sectionTitle: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.md },
  perfCell: {
    width: '33.33%',
    paddingRight: spacing.xs,
    gap: 2,
  },
  statValue: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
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
  sheetList: { padding: spacing.lg, gap: spacing.xs },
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
  sheetOptionText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  sheetOptionTextDanger: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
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
  editorLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xs },
  inlineTextBtn: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44, paddingHorizontal: spacing.sm },
});
