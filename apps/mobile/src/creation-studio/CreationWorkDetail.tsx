import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  BarChart3,
  Check,
  ChevronDown,
  Cloud,
  ExternalLink,
  HardDrive,
  Link2,
  MoreHorizontal,
  Plus,
  X,
} from 'lucide-react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import {
  CREATION_PLATFORM_PRESETS,
  computeEngagementRate,
  formatCompactMetric,
  formatDurationSeconds,
  formatTemplateVersionPair,
  getFiveSecCompletionRate,
  getFeedRatio,
  getTwoSecBounceRate,
  platformDisplayLabel,
  platformsForKind,
  type CreationMetricSnapshot,
  type CreationPublication,
  type CreationPublicationStatus,
  type CreationPublicationWithLatest,
  type CreationRequest,
  type CreationResponse,
  type CreationSettings,
  type CreationStage,
  type CreationTemplate,
  type CreationWorkDetail as CreationWorkDetailData,
} from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { fontWeight, iconSize, iconStroke, lineHeight, monoFont, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import {
  CREATION_PUB_STATUSES,
  deriveCreationSeriesId,
  formatBytesCompact,
  formatDateTimeCompact,
  formatPercent,
  formatSecondsCompact,
  isSafeExternalUrl,
  parseCsvTags,
  parseOptionalNumber,
  resolveStageDotColor,
  resolveTemplateAccentColor,
  stagesForCreationKind,
} from './creationHelpers';

const SPARKLINE_WIDTH = 240;
const SPARKLINE_HEIGHT = 48;
const SPARKLINE_PAD = 6;
const SPARKLINE_POINT_R = 3;

function ViewsSparkline({ snapshots, color }: { snapshots: readonly CreationMetricSnapshot[]; color: string }) {
  const styles = useThemedStyles(makeStyles);
  const points = snapshots
    .map((s) => s.views)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (points.length < 2) return null;

  const minVal = Math.min(...points);
  const maxVal = Math.max(...points);
  const range = Math.max(1, maxVal - minVal);
  const innerW = SPARKLINE_WIDTH - SPARKLINE_PAD * 2;
  const innerH = SPARKLINE_HEIGHT - SPARKLINE_PAD * 2;

  const coords = points.map((v, idx) => ({
    x: SPARKLINE_PAD + (idx / (points.length - 1)) * innerW,
    y: SPARKLINE_PAD + innerH - ((v - minVal) / range) * innerH,
  }));
  const d = coords.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');

  return (
    <View style={styles.sparklineWrap}>
      <Svg width={SPARKLINE_WIDTH} height={SPARKLINE_HEIGHT}>
        <Path d={d} stroke={color} strokeWidth={iconStroke.regular} fill="none" />
        {coords.map((pt, idx) => (
          <Circle key={idx} cx={pt.x} cy={pt.y} r={SPARKLINE_POINT_R} fill={color} />
        ))}
      </Svg>
    </View>
  );
}

interface CreationWorkDetailProps {
  detail: CreationWorkDetailData | null;
  loading: boolean;
  templates: readonly CreationTemplate[];
  orderedTemplateIds: readonly string[];
  existingSeries?: ReadonlyArray<{ id: string; title: string }>;
  settings: CreationSettings | null;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
  onDeleted: () => void;
  onOpenTemplate?: (templateId: string) => void;
}

export function CreationWorkDetail({
  detail,
  loading,
  templates,
  orderedTemplateIds,
  existingSeries = [],
  settings,
  execute,
  onRefresh,
  onDeleted,
  onOpenTemplate,
}: CreationWorkDetailProps) {
  const { t, i18n } = useTranslation();
  const { colors, mode: themeMode } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [busy, setBusy] = useState(false);
  const [stagePickerOpen, setStagePickerOpen] = useState(false);
  const [workActionOpen, setWorkActionOpen] = useState(false);
  const [pubActionTarget, setPubActionTarget] = useState<CreationPublicationWithLatest | null>(null);

  // Edit Work modal state (unified series input — no raw series_id)
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editSeriesTitle, setEditSeriesTitle] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editTemplateId, setEditTemplateId] = useState('');
  const [editPrevTemplateId, setEditPrevTemplateId] = useState('');
  const [editDurationSec, setEditDurationSec] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editTags, setEditTags] = useState('');

  // Add/Edit Publication modal state
  const [pubModalOpen, setPubModalOpen] = useState(false);
  const [editingPubId, setEditingPubId] = useState<string | null>(null);
  const [pubPlatform, setPubPlatform] = useState('douyin');
  const [pubStatus, setPubStatus] = useState<CreationPublicationStatus>('published');
  const [pubTitle, setPubTitle] = useState('');
  const [pubUrl, setPubUrl] = useState('');
  const [pubItemId, setPubItemId] = useState('');
  const [pubCoverVariant, setPubCoverVariant] = useState('');
  const [pubNotes, setPubNotes] = useState('');

  // Quick Metric Snapshot modal state
  const [metricPub, setMetricPub] = useState<CreationPublicationWithLatest | null>(null);
  const [mViews, setMViews] = useState('');
  const [mLikes, setMLikes] = useState('');
  const [mFavorites, setMFavorites] = useState('');
  const [mComments, setMComments] = useState('');
  const [mShares, setMShares] = useState('');
  const [mFollowers, setMFollowers] = useState('');
  const [mCompletion, setMCompletion] = useState('');
  const [mAvgWatch, setMAvgWatch] = useState('');
  const [mBounce2s, setMBounce2s] = useState('');
  const [mHold5s, setMHold5s] = useState('');
  const [mFeedRatio, setMFeedRatio] = useState('');
  const [mNote, setMNote] = useState('');

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.id, tpl])), [templates]);

  const workKind = detail?.work.kind ?? 'video';
  const kindStages = useMemo(() => stagesForCreationKind(workKind), [workKind]);
  const platformChoices = useMemo(() => {
    const defaults = platformsForKind(workKind, settings);
    const allIds = new Set([...defaults, ...CREATION_PLATFORM_PRESETS.map((p) => p.id)]);
    return [...allIds];
  }, [workKind, settings]);

  if (loading && !detail) {
    return (
      <View style={styles.centerBox}>
        <ActivityIndicator color={colors.textTertiary} size="small" />
      </View>
    );
  }

  if (!detail) {
    return (
      <View style={styles.centerBox}>
        <Text style={styles.emptyCopy}>{t('umedaCreation.mobile.selectWorkPrompt')}</Text>
      </View>
    );
  }

  const { work, publications, snapshots_by_publication } = detail;
  const isArticle = work.kind === 'article';
  const tpl = work.template_id ? templateMap.get(work.template_id) : undefined;
  const prevTpl = work.previous_template_id ? templateMap.get(work.previous_template_id) : undefined;
  const versionPair = formatTemplateVersionPair(tpl?.version, prevTpl?.version);
  const templateDotColor = resolveTemplateAccentColor(colors, work.template_id, orderedTemplateIds);
  const durationSec = typeof work.production_meta?.duration_sec === 'number'
    ? work.production_meta.duration_sec
    : (work.artifacts.find((a) => typeof a.duration_sec === 'number')?.duration_sec ?? null);
  const publicationsFirst = work.stage === 'published' || work.stage === 'approved' || publications.length > 0;
  const hasLinksSummary = Boolean(work.work_project_id || work.work_task_id || (work.knowledge_links?.length ?? 0) > 0);

  const openEditModal = () => {
    setEditTitle(work.title);
    setEditSeriesTitle(work.series_title || work.series_id || '');
    setEditSlug(work.slug ?? '');
    setEditTemplateId(work.template_id ?? '');
    setEditPrevTemplateId(work.previous_template_id ?? '');
    setEditDurationSec(durationSec ? String(durationSec) : '');
    setEditSummary(work.summary);
    setEditTags(work.tags.join(', '));
    setEditOpen(true);
  };

  const handleSaveWork = async () => {
    const title = editTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setBusy(true);
    try {
      const dur = parseOptionalNumber(editDurationSec);
      const trimmedSeries = editSeriesTitle.trim();
      const derivedSeriesId = deriveCreationSeriesId(trimmedSeries, existingSeries);
      const res = await execute({
        operation: 'upsert_work',
        work: {
          id: work.id,
          title,
          series_id: derivedSeriesId,
          series_title: trimmedSeries || null,
          slug: editSlug.trim() || null,
          template_id: editTemplateId || null,
          previous_template_id: editPrevTemplateId || null,
          summary: editSummary,
          tags: parseCsvTags(editTags),
          production_meta: {
            ...work.production_meta,
            duration_sec: dur,
          },
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setEditOpen(false);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleStageChange = async (nextStage: CreationStage) => {
    if (nextStage === work.stage || busy) return;
    setBusy(true);
    try {
      await execute({
        operation: 'upsert_work',
        work: { id: work.id, stage: nextStage },
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const openStagePicker = () => {
    if (Platform.OS === 'ios') {
      void showActionMenu<CreationStage>({
        title: t('umedaCreation.stage.label'),
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items: kindStages.map((st) => ({
          key: st,
          label: `${t(`umedaCreation.stage.${st}`)}${work.stage === st ? ' ✓' : ''}`,
        })),
      }).then((result) => {
        if (result.kind === 'action') void handleStageChange(result.key);
      });
      return;
    }
    setStagePickerOpen(true);
  };

  const handleDeleteWork = () => {
    Alert.alert(
      t('umedaCreation.deleteConfirmTitle'),
      t('umedaCreation.deleteConfirmDesc', { title: work.title }),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void execute({ operation: 'delete_work', id: work.id })
              .then(() => onDeleted())
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  const openWorkOverflow = () => {
    if (Platform.OS === 'ios') {
      void showActionMenu<'edit' | 'delete'>({
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items: [
          { key: 'edit', label: t('umedaCreation.edit') },
          { key: 'delete', label: t('umedaCreation.delete'), destructive: true },
        ],
      }).then((result) => {
        if (result.kind === 'action') {
          if (result.key === 'edit') openEditModal();
          else handleDeleteWork();
        }
      });
      return;
    }
    setWorkActionOpen(true);
  };

  const openPubModal = (pub?: CreationPublication) => {
    if (pub) {
      setEditingPubId(pub.id);
      setPubPlatform(pub.platform);
      setPubStatus(pub.status);
      setPubTitle(pub.platform_title);
      setPubUrl(pub.platform_url ?? '');
      setPubItemId(pub.platform_item_id ?? '');
      setPubCoverVariant(pub.cover_variant ?? '');
      setPubNotes(pub.notes);
    } else {
      const used = new Set(publications.map((p) => p.platform));
      const suggested = platformChoices.find((id) => !used.has(id)) ?? platformChoices[0] ?? 'douyin';
      setEditingPubId(null);
      setPubPlatform(suggested);
      setPubStatus('published');
      setPubTitle(work.title);
      setPubUrl('');
      setPubItemId('');
      setPubCoverVariant('');
      setPubNotes('');
    }
    setPubModalOpen(true);
  };

  const handleSavePublication = async () => {
    setBusy(true);
    try {
      const res = await execute({
        operation: 'upsert_publication',
        publication: {
          ...(editingPubId ? { id: editingPubId } : {}),
          work_id: work.id,
          platform: pubPlatform,
          status: pubStatus,
          platform_title: pubTitle.trim() || work.title,
          platform_url: pubUrl.trim() || null,
          platform_item_id: pubItemId.trim() || null,
          cover_variant: pubCoverVariant.trim() || null,
          notes: pubNotes,
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setPubModalOpen(false);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePublication = (pub: CreationPublicationWithLatest) => {
    Alert.alert(
      t('umedaCreation.mobile.confirmDelete'),
      t('umedaCreation.mobile.deletePubConfirm'),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void execute({ operation: 'delete_publication', id: pub.id })
              .then(() => onRefresh())
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  const openPubOverflow = (pub: CreationPublicationWithLatest) => {
    if (Platform.OS === 'ios') {
      const items: Array<{ key: 'open' | 'edit' | 'delete'; label: string; destructive?: boolean }> = [];
      if (isSafeExternalUrl(pub.platform_url)) {
        items.push({ key: 'open', label: t('umedaCreation.mobile.openLink') });
      }
      items.push({ key: 'edit', label: t('umedaCreation.edit') });
      items.push({ key: 'delete', label: t('umedaCreation.delete'), destructive: true });
      void showActionMenu<'open' | 'edit' | 'delete'>({
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items,
      }).then((result) => {
        if (result.kind === 'action') {
          if (result.key === 'open' && pub.platform_url) openUrl(pub.platform_url);
          else if (result.key === 'edit') openPubModal(pub);
          else handleDeletePublication(pub);
        }
      });
      return;
    }
    setPubActionTarget(pub);
  };

  const openMetricModal = (pub: CreationPublicationWithLatest) => {
    const latest = pub.latest_metrics;
    setMetricPub(pub);
    setMViews(latest?.views != null ? String(latest.views) : '');
    setMLikes(latest?.likes != null ? String(latest.likes) : '');
    setMFavorites(latest?.favorites != null ? String(latest.favorites) : '');
    setMComments(latest?.comments != null ? String(latest.comments) : '');
    setMShares(latest?.shares != null ? String(latest.shares) : '');
    setMFollowers(latest?.new_followers != null ? String(latest.new_followers) : '');
    setMCompletion(latest?.completion_rate != null ? String(latest.completion_rate) : '');
    setMAvgWatch(latest?.avg_watch_sec != null ? String(latest.avg_watch_sec) : '');
    const b2 = getTwoSecBounceRate(latest);
    const h5 = getFiveSecCompletionRate(latest);
    const feed = getFeedRatio(latest);
    setMBounce2s(b2 != null ? String(b2) : '');
    setMHold5s(h5 != null ? String(h5) : '');
    setMFeedRatio(feed != null ? String(feed) : '');
    setMNote('');
  };

  const handleSaveMetrics = async () => {
    if (!metricPub) return;
    setBusy(true);
    try {
      const extra: Record<string, number | string | null> = {};
      const b2 = parseOptionalNumber(mBounce2s);
      const h5 = parseOptionalNumber(mHold5s);
      const feed = parseOptionalNumber(mFeedRatio);
      if (b2 !== null) extra.two_sec_bounce_rate = b2;
      if (h5 !== null) extra.five_sec_completion_rate = h5;
      if (feed !== null) extra.feed_ratio = feed;

      const res = await execute({
        operation: 'record_metrics',
        entries: [
          {
            publication_id: metricPub.id,
            views: parseOptionalNumber(mViews),
            likes: parseOptionalNumber(mLikes),
            favorites: parseOptionalNumber(mFavorites),
            comments: parseOptionalNumber(mComments),
            shares: parseOptionalNumber(mShares),
            new_followers: parseOptionalNumber(mFollowers),
            completion_rate: parseOptionalNumber(mCompletion),
            avg_watch_sec: parseOptionalNumber(mAvgWatch),
            platform_extra: extra,
            source: 'manual',
            note: mNote.trim(),
          },
        ],
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setMetricPub(null);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const openUrl = (url: string) => {
    void Linking.openURL(url).catch(() => undefined);
  };

  const publicationsSection = (
    <View style={styles.sectionBlock}>
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionTitle}>{t('umedaCreation.publication.sectionTitle')}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => openPubModal()}
          style={styles.smallActionBtn}
          testID="creation.work.addPublication"
        >
          <Plus size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
          <Text style={styles.smallActionText}>{t('umedaCreation.publication.add')}</Text>
        </Pressable>
      </View>

      {publications.length === 0 ? (
        <Text style={styles.emptyCopy}>{t('umedaCreation.publication.empty')}</Text>
      ) : (
        <View style={styles.pubList}>
          {publications.map((pub) => {
            const snaps = snapshots_by_publication[pub.id] ?? [];
            const latest = pub.latest_metrics;
            const engagement = computeEngagementRate(latest);
            const bounce2s = getTwoSecBounceRate(latest);
            const hold5s = getFiveSecCompletionRate(latest);
            const feedRatio = getFeedRatio(latest);

            const statCells: Array<{ label: string; value: string }> = latest
              ? [
                  {
                    label: isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews'),
                    value: formatCompactMetric(latest.views),
                  },
                  {
                    label: isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion'),
                    value: formatPercent(latest.completion_rate),
                  },
                  { label: t('umedaCreation.metrics.avgWatch'), value: formatSecondsCompact(latest.avg_watch_sec) },
                  ...(!isArticle && bounce2s !== null ? [{ label: t('umedaCreation.metrics.twoSecBounce'), value: formatPercent(bounce2s) }] : []),
                  ...(!isArticle && hold5s !== null ? [{ label: t('umedaCreation.metrics.fiveSecCompletion'), value: formatPercent(hold5s) }] : []),
                  ...(!isArticle && feedRatio !== null ? [{ label: t('umedaCreation.metrics.feedRatio'), value: formatPercent(feedRatio) }] : []),
                  ...(isArticle && engagement !== null ? [{ label: t('umedaCreation.analytics.engagement'), value: formatPercent(engagement, 2) }] : []),
                  { label: t('umedaCreation.metrics.likes'), value: formatCompactMetric(latest.likes) },
                  { label: t('umedaCreation.metrics.favorites'), value: formatCompactMetric(latest.favorites) },
                  { label: t('umedaCreation.metrics.newFollowers'), value: formatCompactMetric(latest.new_followers) },
                ]
              : [];

            return (
              <View key={pub.id} style={styles.pubCard} testID={`creation.pub.${pub.id}`}>
                <View style={styles.pubTopRow}>
                  <View style={styles.pubIdentity}>
                    <View style={styles.platformBadge}>
                      <Text style={styles.platformBadgeText}>
                        {platformDisplayLabel(pub.platform, i18n.language)}
                      </Text>
                    </View>
                    {pub.status !== 'published' ? (
                      <Text style={styles.metaText}>{t(`umedaCreation.pubStatus.${pub.status}`)}</Text>
                    ) : null}
                    {pub.published_at ? (
                      <Text style={styles.metaText}>{formatDateTimeCompact(pub.published_at)}</Text>
                    ) : null}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaCreation.templates.moreActions')}
                    onPress={() => openPubOverflow(pub)}
                    style={styles.iconBtn}
                  >
                    <MoreHorizontal size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                  </Pressable>
                </View>

                {pub.platform_title && pub.platform_title !== work.title ? (
                  <Text style={styles.pubTitle}>{pub.platform_title}</Text>
                ) : null}

                {statCells.length > 0 ? (
                  <View style={styles.metricsGrid}>
                    {statCells.map((cell) => (
                      <View key={cell.label} style={styles.metricCell}>
                        <Text style={styles.metricCellValue}>{cell.value}</Text>
                        <Text numberOfLines={1} style={styles.metricCellLabel}>{cell.label}</Text>
                      </View>
                    ))}
                  </View>
                ) : (
                  <Text style={styles.metaText}>{t('umedaCreation.mobile.noSnapshots')}</Text>
                )}

                {snaps.length >= 2 ? (
                  <View style={styles.trendBox}>
                    <Text style={styles.metaText}>
                      {t('umedaCreation.mobile.snapshotHistory', { count: snaps.length })}
                    </Text>
                    <ViewsSparkline snapshots={snaps} color={templateDotColor} />
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  onPress={() => openMetricModal(pub)}
                  style={styles.logMetricsBtn}
                  testID={`creation.pub.logMetrics.${pub.id}`}
                >
                  <BarChart3 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                  <Text style={styles.smallActionText}>{t('umedaCreation.metrics.record')}</Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  const artifactsSection = (
    <View style={styles.sectionBlock}>
      <Text style={styles.sectionTitle}>{t('umedaCreation.artifacts.title')}</Text>
      {work.artifacts.length === 0 ? (
        <Text style={styles.emptyCopy}>{t('umedaCreation.artifacts.emptyShort')}</Text>
      ) : (
        <View style={styles.artifactList}>
          {work.artifacts.map((art) => (
            <View key={art.id} style={styles.artifactRow}>
              <View style={styles.artifactMeta}>
                <View style={styles.artifactTitleRow}>
                  <View style={styles.chip}>
                    <Text style={styles.chipText}>{t(`umedaCreation.artifactRole.${art.role}`)}</Text>
                  </View>
                  <Text numberOfLines={1} style={styles.artifactLabel}>{art.label}</Text>
                </View>
                <View style={styles.artifactSubRow}>
                  {art.device_hint ? (
                    <View style={styles.inlineMeta}>
                      <HardDrive size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                      <Text style={styles.metaText}>
                        {t('umedaCreation.artifacts.otherDevice', { device: art.device_hint })}
                      </Text>
                    </View>
                  ) : null}
                  {art.size_bytes ? (
                    <Text style={styles.metaText}>· {formatBytesCompact(art.size_bytes)}</Text>
                  ) : null}
                </View>
                {art.path ? (
                  <Text numberOfLines={2} style={styles.pathText}>{art.path}</Text>
                ) : null}
              </View>
              {isSafeExternalUrl(art.cloud_ref?.web_url) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => openUrl(art.cloud_ref!.web_url!)}
                  style={styles.cloudBtn}
                >
                  <Cloud size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                  <Text style={styles.smallActionText}>{t('umedaCreation.mobile.openCloud')}</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );

  const linksSummarySection = hasLinksSummary ? (
    <View style={styles.sectionBlock}>
      <View style={styles.inlineMeta}>
        <Link2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
        <Text style={styles.sectionTitle}>{t('umedaCreation.links.title')}</Text>
      </View>
      <View style={styles.pillRow}>
        {work.work_project_id || work.work_task_id ? (
          <View style={styles.chip}>
            <Text style={styles.chipText}>{t('umedaCreation.links.linkedWork')}</Text>
          </View>
        ) : null}
        {(work.knowledge_links?.length ?? 0) > 0 ? (
          <View style={styles.chip}>
            <Text style={styles.chipText}>{`KOS · ${work.knowledge_links.length}`}</Text>
          </View>
        ) : null}
      </View>
    </View>
  ) : null;

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Clean Flat Header Block */}
        <View style={styles.headerBlock}>
          <View style={styles.cardHeaderRow}>
            <View style={styles.kindRow}>
              <Text numberOfLines={1} style={styles.metaText}>
                {work.series_title || work.series_id || t('umedaCreation.ungrouped')}
                {work.slug ? ` · ${work.slug}` : ''}
                {durationSec ? ` · ${formatDurationSeconds(durationSec)}` : ''}
              </Text>
            </View>
            <View style={styles.iconActionRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaCreation.stage.label')}
                onPress={openStagePicker}
                style={styles.stageTriggerPill}
                testID="creation.work.stagePicker"
              >
                <View style={[styles.dot, { backgroundColor: resolveStageDotColor(colors, work.stage) }]} />
                <Text style={styles.stageTriggerText}>{t(`umedaCreation.stage.${work.stage}`)}</Text>
                <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaCreation.templates.moreActions')}
                onPress={openWorkOverflow}
                style={styles.iconBtn}
                testID="creation.work.more"
              >
                <MoreHorizontal size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
              </Pressable>
            </View>
          </View>

          <Text style={styles.workTitle}>{work.title}</Text>
          {work.summary ? <Text style={styles.summaryText}>{work.summary}</Text> : null}

          {(versionPair || work.tags.length > 0) ? (
            <View style={styles.pillRow}>
              {versionPair ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (work.template_id && onOpenTemplate) onOpenTemplate(work.template_id);
                  }}
                  style={styles.chip}
                >
                  <View style={[styles.dot, { backgroundColor: templateDotColor }]} />
                  <Text style={styles.chipText}>
                    {versionPair}
                    {tpl?.title ? ` · ${tpl.title}` : ''}
                  </Text>
                </Pressable>
              ) : null}
              {work.tags.map((tag) => (
                <View key={tag} style={styles.chip}>
                  <Text style={styles.chipText}>#{tag}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {/* Lifecycle-Adaptive Section Order */}
        {publicationsFirst ? (
          <>
            {publicationsSection}
            {artifactsSection}
          </>
        ) : (
          <>
            {artifactsSection}
            {publicationsSection}
          </>
        )}
        {linksSummarySection}
      </ScrollView>

      {/* Android / Fallback Stage Picker Modal (kind-filtered stages!) */}
      {stagePickerOpen ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setStagePickerOpen(false)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.stage.label')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setStagePickerOpen(false)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              {kindStages.map((st) => (
                <Pressable
                  key={st}
                  accessibilityRole="button"
                  onPress={() => {
                    setStagePickerOpen(false);
                    void handleStageChange(st);
                  }}
                  style={[styles.sheetOptionRow, work.stage === st && styles.sheetOptionRowActive]}
                >
                  <Text style={styles.sheetOptionText}>{t(`umedaCreation.stage.${st}`)}</Text>
                  {work.stage === st ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Android / Fallback Work Overflow Sheet */}
      {workActionOpen ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setWorkActionOpen(false)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.templates.moreActions')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setWorkActionOpen(false)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              <Pressable
                accessibilityRole="button"
                onPress={() => { setWorkActionOpen(false); openEditModal(); }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionText}>{t('umedaCreation.edit')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => { setWorkActionOpen(false); handleDeleteWork(); }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionTextDanger}>{t('umedaCreation.delete')}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Android / Fallback Publication Overflow Sheet */}
      {pubActionTarget ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPubActionTarget(null)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{platformDisplayLabel(pubActionTarget.platform, i18n.language)}</Text>
              <Pressable accessibilityRole="button" onPress={() => setPubActionTarget(null)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              {isSafeExternalUrl(pubActionTarget.platform_url) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    const url = pubActionTarget.platform_url!;
                    setPubActionTarget(null);
                    openUrl(url);
                  }}
                  style={styles.sheetOptionRow}
                >
                  <View style={styles.inlineMeta}>
                    <ExternalLink size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                    <Text style={styles.sheetOptionText}>{t('umedaCreation.mobile.openLink')}</Text>
                  </View>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const target = pubActionTarget;
                  setPubActionTarget(null);
                  openPubModal(target);
                }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionText}>{t('umedaCreation.edit')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const target = pubActionTarget;
                  setPubActionTarget(null);
                  handleDeletePublication(target);
                }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionTextDanger}>{t('umedaCreation.delete')}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Edit Work Modal */}
      <Modal visible={editOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setEditOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('umedaCreation.mobile.editWork')}</Text>
            <Pressable accessibilityRole="button" onPress={() => setEditOpen(false)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.titlePlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={editTitle}
              onChangeText={setEditTitle}
              placeholder={t('umedaCreation.form.titlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.seriesLabel')}</Text>
            {existingSeries.length > 0 ? (
              <View style={styles.wrapChipsRow}>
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
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.slugPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={editSlug}
              onChangeText={setEditSlug}
              placeholder={t('umedaCreation.form.slugPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            {!isArticle ? (
              <>
                <Text style={styles.fieldLabel}>{t('umedaCreation.mobile.durationSecPlaceholder')}</Text>
                <TextInput
                  style={styles.input}
                  value={editDurationSec}
                  onChangeText={setEditDurationSec}
                  placeholder={t('umedaCreation.mobile.durationSecPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  keyboardType="numeric"
                />
              </>
            ) : null}
            {templates.length > 0 ? (
              <>
                <Text style={styles.fieldLabel}>{t('umedaCreation.links.template')}</Text>
                <View style={styles.wrapChipsRow}>
                  <MainWindowOptionButton
                    label={t('umedaCreation.links.none')}
                    selected={!editTemplateId}
                    onPress={() => setEditTemplateId('')}
                  />
                  {templates.map((item) => (
                    <MainWindowOptionButton
                      key={item.id}
                      label={`${item.version} · ${item.title}`}
                      selected={editTemplateId === item.id}
                      onPress={() => setEditTemplateId(item.id)}
                    />
                  ))}
                </View>
                <Text style={styles.fieldLabel}>{t('umedaCreation.links.previousTemplate')}</Text>
                <View style={styles.wrapChipsRow}>
                  <MainWindowOptionButton
                    label={t('umedaCreation.links.none')}
                    selected={!editPrevTemplateId}
                    onPress={() => setEditPrevTemplateId('')}
                  />
                  {templates.map((item) => (
                    <MainWindowOptionButton
                      key={item.id}
                      label={`${item.version} · ${item.title}`}
                      selected={editPrevTemplateId === item.id}
                      onPress={() => setEditPrevTemplateId(item.id)}
                    />
                  ))}
                </View>
              </>
            ) : null}
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.tagsPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={editTags}
              onChangeText={setEditTags}
              placeholder={t('umedaCreation.form.tagsPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.form.summaryPlaceholder')}</Text>
            <TextInput
              style={styles.multilineInput}
              value={editSummary}
              onChangeText={setEditSummary}
              placeholder={t('umedaCreation.form.summaryPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
            />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton
              action={{ label: t('umedaCreation.cancel'), onPress: () => setEditOpen(false) }}
              grow
            />
            <MainWindowActionButton
              action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleSaveWork() }}
              grow
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Add/Edit Publication Modal */}
      <Modal visible={pubModalOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPubModalOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('umedaCreation.publication.add')}</Text>
            <Pressable accessibilityRole="button" onPress={() => setPubModalOpen(false)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.platform')}</Text>
            <View style={styles.wrapChipsRow}>
              {platformChoices.map((pid) => (
                <MainWindowOptionButton
                  key={pid}
                  label={platformDisplayLabel(pid, i18n.language)}
                  selected={pubPlatform === pid}
                  onPress={() => setPubPlatform(pid)}
                />
              ))}
            </View>

            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.status')}</Text>
            <View style={styles.wrapChipsRow}>
              {CREATION_PUB_STATUSES.map((st) => (
                <MainWindowOptionButton
                  key={st}
                  label={t(`umedaCreation.pubStatus.${st}`)}
                  selected={pubStatus === st}
                  onPress={() => setPubStatus(st)}
                />
              ))}
            </View>

            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.platformTitle')}</Text>
            <TextInput
              style={styles.input}
              value={pubTitle}
              onChangeText={setPubTitle}
              placeholder={t('umedaCreation.publication.platformTitle')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.platformUrl')}</Text>
            <TextInput
              style={styles.input}
              value={pubUrl}
              onChangeText={setPubUrl}
              placeholder="https://…"
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
              keyboardType="url"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.platformItemId')}</Text>
            <TextInput
              style={styles.input}
              value={pubItemId}
              onChangeText={setPubItemId}
              placeholder={t('umedaCreation.publication.platformItemId')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.coverVariant')}</Text>
            <TextInput
              style={styles.input}
              value={pubCoverVariant}
              onChangeText={setPubCoverVariant}
              placeholder={t('umedaCreation.artifacts.variantPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.publication.notes')}</Text>
            <TextInput
              style={styles.multilineInput}
              value={pubNotes}
              onChangeText={setPubNotes}
              placeholder={t('umedaCreation.publication.notes')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
            />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton
              action={{ label: t('umedaCreation.cancel'), onPress: () => setPubModalOpen(false) }}
              grow
            />
            <MainWindowActionButton
              action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleSavePublication() }}
              grow
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Quick Metric Snapshot Modal */}
      <Modal visible={metricPub !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setMetricPub(null)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>
              {t('umedaCreation.metrics.record')}
              {metricPub ? ` · ${platformDisplayLabel(metricPub.platform, i18n.language)}` : ''}
            </Text>
            <Pressable accessibilityRole="button" onPress={() => setMetricPub(null)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={styles.emptyCopy}>{t('umedaCreation.metrics.recordTitle')}</Text>
            <View style={styles.twoColRow}>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews')}</Text>
                <TextInput style={styles.input} value={mViews} onChangeText={setMViews} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.likes')}</Text>
                <TextInput style={styles.input} value={mLikes} onChangeText={setMLikes} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
            </View>
            <View style={styles.twoColRow}>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.favorites')}</Text>
                <TextInput style={styles.input} value={mFavorites} onChangeText={setMFavorites} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.comments')}</Text>
                <TextInput style={styles.input} value={mComments} onChangeText={setMComments} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
            </View>
            <View style={styles.twoColRow}>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.shares')}</Text>
                <TextInput style={styles.input} value={mShares} onChangeText={setMShares} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.newFollowers')}</Text>
                <TextInput style={styles.input} value={mFollowers} onChangeText={setMFollowers} keyboardType="numeric" placeholder="0" placeholderTextColor={colors.textPlaceholder} />
              </View>
            </View>
            <View style={styles.twoColRow}>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}</Text>
                <TextInput style={styles.input} value={mCompletion} onChangeText={setMCompletion} keyboardType="decimal-pad" placeholder="%" placeholderTextColor={colors.textPlaceholder} />
              </View>
              <View style={styles.colField}>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.avgWatch')}</Text>
                <TextInput style={styles.input} value={mAvgWatch} onChangeText={setMAvgWatch} keyboardType="decimal-pad" placeholder="s" placeholderTextColor={colors.textPlaceholder} />
              </View>
            </View>
            {!isArticle ? (
              <>
                <View style={styles.twoColRow}>
                  <View style={styles.colField}>
                    <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.twoSecBounce')}</Text>
                    <TextInput style={styles.input} value={mBounce2s} onChangeText={setMBounce2s} keyboardType="decimal-pad" placeholder="%" placeholderTextColor={colors.textPlaceholder} />
                  </View>
                  <View style={styles.colField}>
                    <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.fiveSecCompletion')}</Text>
                    <TextInput style={styles.input} value={mHold5s} onChangeText={setMHold5s} keyboardType="decimal-pad" placeholder="%" placeholderTextColor={colors.textPlaceholder} />
                  </View>
                </View>
                <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.feedRatio')}</Text>
                <TextInput style={styles.input} value={mFeedRatio} onChangeText={setMFeedRatio} keyboardType="decimal-pad" placeholder="%" placeholderTextColor={colors.textPlaceholder} />
              </>
            ) : null}
            <Text style={styles.fieldLabel}>{t('umedaCreation.metrics.notePlaceholder')}</Text>
            <TextInput style={styles.input} value={mNote} onChangeText={setMNote} placeholder={t('umedaCreation.metrics.notePlaceholder')} placeholderTextColor={colors.textPlaceholder} />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton
              action={{ label: t('umedaCreation.cancel'), onPress: () => setMetricPub(null) }}
              grow
            />
            <MainWindowActionButton
              action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleSaveMetrics() }}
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
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  scrollContent: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  headerBlock: { gap: spacing.sm },
  sectionBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.lg,
    gap: spacing.md,
  },
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1, minWidth: 0 },
  iconActionRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stageTriggerPill: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  stageTriggerText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  workTitle: {
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  summaryText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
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
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  chipText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  dot: { width: 6, height: 6, borderRadius: radius.pill },
  sectionTitle: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  smallActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  smallActionText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  pubList: { gap: spacing.md },
  pubCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  pubTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  pubIdentity: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs, flex: 1 },
  platformBadge: {
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  platformBadgeText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textSecondary,
  },
  pubTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  /* Borderless 3-column typographic stat grid */
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    rowGap: spacing.sm,
  },
  metricCell: {
    width: '33.33%',
    paddingRight: spacing.xs,
    gap: 2,
  },
  metricCellValue: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
    fontFamily: monoFont,
  },
  metricCellLabel: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  trendBox: { gap: spacing.xs, paddingTop: spacing.xs },
  sparklineWrap: { paddingVertical: spacing.xs },
  logMetricsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 40,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  artifactList: { gap: spacing.sm },
  artifactRow: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  artifactMeta: { gap: spacing.xs },
  artifactTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  artifactLabel: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  artifactSubRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  inlineMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  pathText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  cloudBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 40,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceChip,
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
    padding: spacing.md,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  twoColRow: { flexDirection: 'row', gap: spacing.sm },
  colField: { flex: 1, gap: spacing.xs },
});
