import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { Check, ExternalLink, FileText, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react-native';
import {
  DEFAULT_BLOG_SITE_SCHEMA,
  stripArticleFromGraph,
  type BlogArticleBundle,
  type BlogContentGraph,
  type BlogSiteSchema,
  type BlogValidationIssue,
} from '@umeda/maker-shared/blog-studio';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { MarkdownFileReader } from '@/session/MarkdownFileReader';
import {
  fontWeight,
  iconSize,
  iconStroke,
  lineHeight,
  monoFont,
  radius,
  spacing,
  typeScale,
  useTheme,
  useThemedStyles,
  type ThemeColors,
} from '@/theme';
import { parseCsvTags } from './creationHelpers';

interface CreationBlogViewProps {
  selectedWorkId: string | null;
  onSelectWork: (id: string | null) => void;
  splitPane: boolean;
  listWidth: number;
  createSignal: number;
  query: string;
  version: number;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function slugifyLeaf(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `post-${Date.now().toString(36)}`;
}

function splitSlugParts(blogSlug: string, fallbackChannel: string, fallbackColumn: string): {
  channel: string;
  column: string;
  leaf: string;
} {
  const parts = blogSlug.split('/').filter(Boolean);
  if (parts.length >= 3) {
    return { channel: parts[0], column: parts[1], leaf: parts.slice(2).join('/') };
  }
  return {
    channel: fallbackChannel || 'tech',
    column: fallbackColumn || 'general',
    leaf: parts[parts.length - 1] || 'untitled',
  };
}

export function CreationBlogView({
  selectedWorkId,
  onSelectWork,
  splitPane,
  listWidth,
  createSignal,
  query,
  version,
  execute,
  onRefresh,
}: CreationBlogViewProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [bundles, setBundles] = useState<BlogArticleBundle[]>([]);
  const [schema, setSchema] = useState<BlogSiteSchema>(DEFAULT_BLOG_SITE_SCHEMA);
  const [graph, setGraph] = useState<BlogContentGraph>({ trails: [], relations: [], updated_at: 0 });
  const [loading, setLoading] = useState(true);
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [detailMode, setDetailMode] = useState<'edit' | 'read'>('edit');

  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [validationIssues, setValidationIssues] = useState<BlogValidationIssue[]>([]);

  // Active article edit fields
  const [editTitle, setEditTitle] = useState('');
  const [editChannel, setEditChannel] = useState('tech');
  const [editColumn, setEditColumn] = useState('ai-engineering');
  const [editLeafSlug, setEditLeafSlug] = useState('');
  const [editDate, setEditDate] = useState(todayIsoDate());
  const [editTags, setEditTags] = useState('');
  const [editExcerpt, setEditExcerpt] = useState('');
  const [editCoverImage, setEditCoverImage] = useState('');
  const [editPublishEnabled, setEditPublishEnabled] = useState(true);
  const [editPinned, setEditPinned] = useState(false);
  const [editHidden, setEditHidden] = useState(false);
  const [editContentMd, setEditContentMd] = useState('');
  const [editTrailIds, setEditTrailIds] = useState<string[]>([]);
  const hydratedKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const markDirty = useCallback(() => {
    dirtyRef.current = true;
  }, []);

  // Create modal fields
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newChannel, setNewChannel] = useState('tech');
  const [newColumn, setNewColumn] = useState('ai-engineering');
  const [newLeafSlug, setNewLeafSlug] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, schemaRes, graphRes] = await Promise.all([
        execute({ operation: 'list_article_bundles', include_content: true }),
        execute({ operation: 'get_blog_site_schema' }),
        execute({ operation: 'get_blog_graph' }),
      ]);
      setBundles(listRes.article_bundles ?? []);
      if (schemaRes.blog_schema) setSchema(schemaRes.blog_schema);
      if (graphRes.blog_graph) setGraph(graphRes.blog_graph);
    } finally {
      setLoading(false);
    }
  }, [execute]);

  useEffect(() => {
    void loadData();
  }, [loadData, version]);

  const channelKeys = useMemo(() => {
    const keys = Object.keys(schema.channels);
    return keys.length > 0 ? keys : Object.keys(DEFAULT_BLOG_SITE_SCHEMA.channels);
  }, [schema]);

  const columnsFor = useCallback(
    (ch: string): Array<{ key: string; name: string }> => {
      const def = schema.channels[ch] ?? DEFAULT_BLOG_SITE_SCHEMA.channels[ch];
      if (!def) return [{ key: 'general', name: 'general' }];
      const entries = Object.entries(def.columns).map(([key, col]) => ({ key, name: col.name || key }));
      return entries.length > 0 ? entries : [{ key: 'general', name: 'general' }];
    },
    [schema],
  );

  useEffect(() => {
    if (createSignal > 0) {
      const defaultCh = channelKeys[0] || 'tech';
      const defaultCol = columnsFor(defaultCh)[0]?.key || 'general';
      setNewTitle('');
      setNewChannel(defaultCh);
      setNewColumn(defaultCol);
      setNewLeafSlug('');
      setCreateOpen(true);
    }
  }, [createSignal, channelKeys, columnsFor]);

  const selectedBundle = useMemo(
    () => (selectedWorkId ? bundles.find((b) => b.work_id === selectedWorkId) ?? null : null),
    [bundles, selectedWorkId],
  );

  useEffect(() => {
    if (!selectedBundle) {
      hydratedKeyRef.current = null;
      dirtyRef.current = false;
      return;
    }
    const bundleKey = `${selectedBundle.work_id}:${selectedBundle.updated_at}`;
    if (hydratedKeyRef.current && hydratedKeyRef.current.startsWith(`${selectedBundle.work_id}:`)) {
      if (dirtyRef.current || hydratedKeyRef.current === bundleKey) return;
    }
    hydratedKeyRef.current = bundleKey;
    dirtyRef.current = false;

    const parts = splitSlugParts(
      selectedBundle.blog_slug,
      selectedBundle.frontmatter.channel,
      selectedBundle.frontmatter.column,
    );
    setEditTitle(selectedBundle.frontmatter.title);
    setEditChannel(selectedBundle.frontmatter.channel || parts.channel);
    setEditColumn(selectedBundle.frontmatter.column || parts.column);
    setEditLeafSlug(selectedBundle.frontmatter.slug || parts.leaf);
    setEditDate(selectedBundle.frontmatter.date || todayIsoDate());
    setEditTags(selectedBundle.frontmatter.tags.join(', '));
    setEditExcerpt(selectedBundle.frontmatter.excerpt || '');
    setEditCoverImage(selectedBundle.frontmatter.coverImage || '');
    setEditPublishEnabled(selectedBundle.publish_enabled);
    setEditPinned(Boolean(selectedBundle.frontmatter.pinned));
    setEditHidden(Boolean(selectedBundle.frontmatter.hidden));
    setEditContentMd(selectedBundle.content_md);
    setEditTrailIds(
      graph.trails
        .filter((tr) => tr.articles.includes(selectedBundle.blog_slug))
        .map((tr) => tr.id),
    );
    setValidationIssues([]);
  }, [selectedBundle, graph.trails]);

  const filteredBundles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bundles.filter((b) => {
      if (channelFilter !== 'all' && b.frontmatter.channel !== channelFilter) return false;
      if (!q) return true;
      return (
        b.frontmatter.title.toLowerCase().includes(q)
        || b.blog_slug.toLowerCase().includes(q)
        || b.frontmatter.excerpt.toLowerCase().includes(q)
        || b.frontmatter.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [bundles, channelFilter, query]);

  const publishedCount = useMemo(
    () => bundles.filter((b) => b.publish_enabled && !b.frontmatter.hidden).length,
    [bundles],
  );

  const saveActiveArticle = async (): Promise<BlogArticleBundle | null> => {
    if (!selectedBundle) return null;
    const title = editTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return null;
    }
    const leaf = slugifyLeaf(editLeafSlug || title);
    const nextSlug = `${editChannel}/${editColumn}/${leaf}`;
    const prevSlug = selectedBundle.blog_slug;
    setBusy(true);
    try {
      const saveRes = await execute({
        operation: 'upsert_article_bundle',
        bundle: {
          work_id: selectedBundle.work_id,
          blog_slug: nextSlug,
          publish_enabled: editPublishEnabled,
          content_md: editContentMd,
          embeds: selectedBundle.embeds,
          media_refs: selectedBundle.media_refs,
          frontmatter: {
            ...selectedBundle.frontmatter,
            title,
            slug: leaf,
            date: editDate.trim() || todayIsoDate(),
            channel: editChannel,
            column: editColumn,
            tags: parseCsvTags(editTags),
            excerpt: editExcerpt.trim(),
            coverImage: editCoverImage.trim(),
            pinned: editPinned,
            hidden: editHidden,
          },
        },
      });
      if (saveRes.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), saveRes.hint);
        return null;
      }

      // Sync trail membership / slug rename in content graph
      const nextTrails = graph.trails.map((tr) => {
        const filtered = tr.articles.filter((s) => s !== prevSlug && s !== nextSlug);
        if (editTrailIds.includes(tr.id)) {
          return { ...tr, articles: [...filtered, nextSlug] };
        }
        return { ...tr, articles: filtered };
      });
      const nextRelations = prevSlug !== nextSlug
        ? graph.relations.map((rel) => ({
            ...rel,
            from: rel.from === prevSlug ? nextSlug : rel.from,
            to: rel.to === prevSlug ? nextSlug : rel.to,
          }))
        : graph.relations;

      const trailsChanged = JSON.stringify(nextTrails) !== JSON.stringify(graph.trails)
        || JSON.stringify(nextRelations) !== JSON.stringify(graph.relations);
      if (trailsChanged) {
        await execute({
          operation: 'update_blog_graph',
          graph: { trails: nextTrails, relations: nextRelations },
        });
      }

      dirtyRef.current = false;
      hydratedKeyRef.current = null;
      onRefresh();
      await loadData();
      return saveRes.article_bundle ?? selectedBundle;
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    setValidationIssues([]);
    if (selectedBundle) {
      const saved = await saveActiveArticle();
      if (!saved) return;
    }
    setPublishing(true);
    try {
      const res = await execute({ operation: 'publish_blog' });
      if (res.ok === false) {
        if (res.validation?.errors?.length) {
          setValidationIssues(res.validation.errors);
        }
        Alert.alert(t('umedaCreation.blog.publishFailed'), res.hint || t('umedaCreation.errors.saveFailed'));
        return;
      }
      setValidationIssues([]);
      onRefresh();
      await loadData();
      const msg = res.revalidated
        ? t('umedaCreation.blog.publishedRevalidated', { count: res.published_count ?? 0 })
        : t('umedaCreation.blog.publishedSnapshotOnly', { count: res.published_count ?? 0 });
      Alert.alert(t('umedaCreation.blog.publishSuccess'), msg);
    } finally {
      setPublishing(false);
    }
  };

  const handlePreview = async () => {
    if (!selectedBundle) return;
    const saved = await saveActiveArticle();
    if (!saved) return;
    setPreviewing(true);
    try {
      const res = await execute({
        operation: 'preview_blog_article',
        work_id: selectedBundle.work_id,
        open_external: false,
      });
      if (res.ok === false || !res.preview_url || !isSafeHttpUrl(res.preview_url)) {
        Alert.alert(t('umedaCreation.blog.previewFailed'), res.hint || t('umedaCreation.errors.saveFailed'));
        return;
      }
      await Linking.openURL(res.preview_url);
    } finally {
      setPreviewing(false);
    }
  };

  const handleUploadPhoto = async (target: 'body' | 'cover') => {
    if (!selectedBundle) return;
    setUploadingImage(true);
    try {
      const picker = await import('expo-image-picker');
      const result = await picker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: 0.9,
      });
      if (result.canceled || !result.assets?.[0]?.base64) return;
      const asset = result.assets[0];
      const mimeType = asset.mimeType || 'image/jpeg';
      const fileName = asset.fileName || `mobile-${Date.now()}.jpg`;
      const res = await execute({
        operation: 'upload_blog_image',
        work_id: selectedBundle.work_id,
        channel: editChannel,
        slug: `${editChannel}/${editColumn}/${slugifyLeaf(editLeafSlug || editTitle)}`,
        data_base64: asset.base64 ?? undefined,
        file_name: fileName,
        mime_type: mimeType,
      });
      if (res.ok === false || !res.uploaded_media) {
        Alert.alert(t('umedaCreation.blog.uploadFailed'), res.hint || t('umedaCreation.errors.saveFailed'));
        return;
      }
      markDirty();
      if (target === 'cover') {
        setEditCoverImage(res.uploaded_media.url);
      } else {
        setEditContentMd((prev) => `${prev.trimEnd()}\n\n![](${res.uploaded_media!.url})\n`);
      }
    } catch (error) {
      Alert.alert(
        t('umedaCreation.blog.uploadFailed'),
        error instanceof Error ? error.message : t('umedaCreation.errors.saveFailed'),
      );
    } finally {
      setUploadingImage(false);
    }
  };

  const handleDeleteArticle = () => {
    if (!selectedBundle) return;
    Alert.alert(
      t('umedaCreation.blog.deleteConfirmTitle'),
      t('umedaCreation.blog.deleteConfirmDesc', { title: selectedBundle.frontmatter.title }),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                const cleanedGraph = stripArticleFromGraph(selectedBundle.blog_slug, graph, Date.now());
                await execute({
                  operation: 'update_blog_graph',
                  graph: { trails: cleanedGraph.trails, relations: cleanedGraph.relations },
                });
                for (const other of bundles) {
                  if (other.work_id === selectedBundle.work_id) continue;
                  const nextReads = other.frontmatter.nextReads ?? [];
                  if (nextReads.some((item) => item.slug === selectedBundle.blog_slug)) {
                    await execute({
                      operation: 'upsert_article_bundle',
                      bundle: {
                        work_id: other.work_id,
                        frontmatter: {
                          ...other.frontmatter,
                          nextReads: nextReads.filter((item) => item.slug !== selectedBundle.blog_slug),
                        },
                      },
                    });
                  }
                }
                await execute({ operation: 'delete_work', id: selectedBundle.work_id });
                onSelectWork(null);
                onRefresh();
                await loadData();
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ],
    );
  };

  const handleCreateArticle = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    const leaf = slugifyLeaf(newLeafSlug || title);
    const blogSlug = `${newChannel}/${newColumn}/${leaf}`;
    const workId = `blog/${blogSlug}`;
    setBusy(true);
    try {
      const workRes = await execute({
        operation: 'upsert_work',
        work: {
          id: workId,
          kind: 'article',
          series_id: newChannel,
          series_title: schema.channels[newChannel]?.name ?? newChannel,
          slug: leaf,
          title,
          stage: 'drafting',
        },
      });
      if (workRes.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), workRes.hint);
        return;
      }
      const artRes = await execute({
        operation: 'upsert_article_bundle',
        bundle: {
          work_id: workRes.work?.id ?? workId,
          blog_slug: blogSlug,
          publish_enabled: false,
          frontmatter: {
            title,
            date: todayIsoDate(),
            author: '阿松',
            tags: [],
            channel: newChannel,
            column: newColumn,
            excerpt: '',
          },
          content_md: `# ${title}\n\n`,
        },
      });
      if (artRes.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), artRes.hint);
        return;
      }
      setCreateOpen(false);
      onRefresh();
      await loadData();
      onSelectWork(workRes.work?.id ?? workId);
      setDetailMode('edit');
    } finally {
      setBusy(false);
    }
  };

  const renderListPane = () => (
    <View style={[styles.listPane, splitPane && { width: listWidth, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border }]}>
      <View style={styles.listToolbar} testID="creation.blog.summary">
        <Text numberOfLines={1} style={styles.summaryText}>
          {t('umedaCreation.blog.summaryLine', { total: bundles.length, published: publishedCount })}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('umedaCreation.blog.publishNow')}
          disabled={publishing}
          onPress={() => { void handlePublish(); }}
          style={styles.publishChip}
          testID="creation.blog.publish"
        >
          {publishing ? (
            <ActivityIndicator size="small" color={colors.ctaText} />
          ) : (
            <RefreshCw size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.ctaText} />
          )}
          <Text style={styles.publishChipLabel}>{t('umedaCreation.blog.publishNow')}</Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        <MainWindowOptionButton
          label={t('umedaCreation.kind.all')}
          selected={channelFilter === 'all'}
          onPress={() => setChannelFilter('all')}
          testID="creation.blog.channel.all"
        />
        {channelKeys.map((ch) => (
          <MainWindowOptionButton
            key={ch}
            label={schema.channels[ch]?.name || ch}
            selected={channelFilter === ch}
            onPress={() => setChannelFilter(ch)}
            testID={`creation.blog.channel.${ch}`}
          />
        ))}
      </ScrollView>

      {loading && bundles.length === 0 ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : filteredBundles.length === 0 ? (
        <View style={styles.emptyWrap}>
          <MainWindowEmptyState
            title={t('umedaCreation.blog.emptyTitle')}
            copy={t('umedaCreation.blog.emptyHint')}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.listContent}>
          {filteredBundles.map((bundle) => {
            const active = bundle.work_id === selectedWorkId;
            const channelName = schema.channels[bundle.frontmatter.channel]?.name || bundle.frontmatter.channel;
            const statusText = !bundle.publish_enabled
              ? t('umedaCreation.blog.statusDraft')
              : bundle.frontmatter.hidden
                ? t('umedaCreation.blog.statusHidden')
                : t('umedaCreation.blog.statusPublished');
            return (
              <Pressable
                key={bundle.work_id}
                accessibilityRole="button"
                onPress={() => onSelectWork(bundle.work_id)}
                style={[styles.articleRow, active && styles.articleRowActive]}
                testID={`creation.blog.row.${bundle.work_id}`}
              >
                <View style={styles.rowHeader}>
                  <Text numberOfLines={2} style={styles.articleTitle}>
                    {bundle.frontmatter.title}
                  </Text>
                  <View style={styles.statusPill}>
                    <Text style={styles.statusPillText}>{statusText}</Text>
                  </View>
                </View>
                <Text numberOfLines={1} style={styles.articleMeta}>
                  {channelName} · {bundle.frontmatter.date}
                  {bundle.embeds.length > 0 ? ` · ${t('umedaCreation.blog.embedsBadge', { count: bundle.embeds.length })}` : ''}
                </Text>
                {bundle.frontmatter.excerpt ? (
                  <Text numberOfLines={2} style={styles.articleExcerpt}>
                    {bundle.frontmatter.excerpt}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );

  const renderDetailPane = () => {
    if (!selectedBundle) {
      return (
        <View style={styles.emptyWrap}>
          <MainWindowEmptyState
            title={t('umedaCreation.tabs.blog')}
            copy={t('umedaCreation.blog.selectPrompt')}
          />
        </View>
      );
    }

    const activeColumns = columnsFor(editChannel);

    return (
      <KeyboardAvoidingView
        style={styles.detailPane}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.detailTopBar}>
          <View style={styles.modeSwitch}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setDetailMode('edit')}
              style={[styles.modeBtn, detailMode === 'edit' && styles.modeBtnActive]}
              testID="creation.blog.mode.edit"
            >
              <Pencil size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              <Text style={styles.modeBtnText}>{t('umedaCreation.mobile.editMode')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setDetailMode('read')}
              style={[styles.modeBtn, detailMode === 'read' && styles.modeBtnActive]}
              testID="creation.blog.mode.read"
            >
              <FileText size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              <Text style={styles.modeBtnText}>{t('umedaCreation.mobile.readMode')}</Text>
            </Pressable>
          </View>

          <View style={styles.detailActions}>
            <Pressable
              accessibilityRole="button"
              disabled={previewing || busy}
              onPress={() => { void handlePreview(); }}
              style={styles.secondaryBtn}
              testID="creation.blog.preview"
            >
              <ExternalLink size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              <Text style={styles.secondaryBtnText}>{t('umedaCreation.blog.preview')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => { void saveActiveArticle(); }}
              style={styles.secondaryBtn}
              testID="creation.blog.save"
            >
              <Check size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.textPrimary} />
              <Text style={styles.secondaryBtnText}>{t('umedaCreation.save')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={publishing || busy}
              onPress={() => { void handlePublish(); }}
              style={styles.publishChip}
              testID="creation.blog.publishDetail"
            >
              <Text style={styles.publishChipLabel}>{t('umedaCreation.blog.publishShort')}</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.editorScroll} keyboardShouldPersistTaps="handled">
          {validationIssues.length > 0 ? (
            <View style={styles.validationCard} testID="creation.blog.validation">
              <Text style={styles.validationTitle}>{t('umedaCreation.blog.validationTitle')}</Text>
              {validationIssues.map((issue, idx) => (
                <Text key={`${issue.code}-${idx}`} style={styles.validationItem}>
                  • {issue.message}
                </Text>
              ))}
            </View>
          ) : null}

          {detailMode === 'read' ? (
            <View style={styles.readerCard}>
              <Text style={styles.readerTitle}>{editTitle}</Text>
              <Text style={styles.readerMeta}>
                {editChannel}/{editColumn}/{editLeafSlug} · {editDate}
              </Text>
              <MarkdownFileReader markdown={editContentMd || t('umedaCreation.templates.emptyBodyFallback')} />
            </View>
          ) : (
            <>
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>{t('umedaCreation.blog.basicInfo')}</Text>
                <TextInput
                  style={styles.input}
                  value={editTitle}
                  onChangeText={(v) => { markDirty(); setEditTitle(v); }}
                  placeholder={t('umedaCreation.form.titlePlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  testID="creation.blog.edit.title"
                />

                <Text style={styles.fieldLabel}>{t('umedaCreation.blog.channelLabel')}</Text>
                <View style={styles.chipWrap}>
                  {channelKeys.map((ch) => (
                    <MainWindowOptionButton
                      key={ch}
                      label={schema.channels[ch]?.name || ch}
                      selected={editChannel === ch}
                      onPress={() => {
                        markDirty();
                        setEditChannel(ch);
                        const cols = columnsFor(ch);
                        if (!cols.some((c) => c.key === editColumn)) {
                          setEditColumn(cols[0]?.key || 'general');
                        }
                      }}
                    />
                  ))}
                </View>

                <Text style={styles.fieldLabel}>{t('umedaCreation.blog.columnLabel')}</Text>
                <View style={styles.chipWrap}>
                  {activeColumns.map((col) => (
                    <MainWindowOptionButton
                      key={col.key}
                      label={col.name}
                      selected={editColumn === col.key}
                      onPress={() => { markDirty(); setEditColumn(col.key); }}
                    />
                  ))}
                </View>

                <View style={styles.twoCol}>
                  <View style={styles.colHalf}>
                    <Text style={styles.fieldLabel}>Slug</Text>
                    <TextInput
                      style={styles.input}
                      value={editLeafSlug}
                      onChangeText={(v) => { markDirty(); setEditLeafSlug(v); }}
                      placeholder="my-post-slug"
                      placeholderTextColor={colors.textPlaceholder}
                      autoCapitalize="none"
                    />
                  </View>
                  <View style={styles.colHalf}>
                    <Text style={styles.fieldLabel}>{t('umedaCreation.blog.dateLabel')}</Text>
                    <TextInput
                      style={styles.input}
                      value={editDate}
                      onChangeText={(v) => { markDirty(); setEditDate(v); }}
                      placeholder="2026-12-27"
                      placeholderTextColor={colors.textPlaceholder}
                    />
                  </View>
                </View>

                <Text style={styles.fieldLabel}>{t('umedaCreation.blog.tagsLabel')}</Text>
                <TextInput
                  style={styles.input}
                  value={editTags}
                  onChangeText={(v) => { markDirty(); setEditTags(v); }}
                  placeholder={t('umedaCreation.form.tagsPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                />

                <Text style={styles.fieldLabel}>{t('umedaCreation.blog.excerptLabel')}</Text>
                <TextInput
                  style={[styles.input, styles.multilineInput]}
                  value={editExcerpt}
                  onChangeText={(v) => { markDirty(); setEditExcerpt(v); }}
                  placeholder={t('umedaCreation.blog.excerptPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  multiline
                />

                <View style={styles.coverHeaderRow}>
                  <Text style={styles.fieldLabel}>{t('umedaCreation.blog.coverLabel')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    disabled={uploadingImage}
                    onPress={() => { void handleUploadPhoto('cover'); }}
                    style={styles.inlineLinkBtn}
                  >
                    <Text style={styles.inlineLinkText}>
                      {uploadingImage ? t('umedaCreation.blog.uploading') : t('umedaCreation.blog.uploadCover')}
                    </Text>
                  </Pressable>
                </View>
                <TextInput
                  style={styles.input}
                  value={editCoverImage}
                  onChangeText={(v) => { markDirty(); setEditCoverImage(v); }}
                  placeholder="https://blog-assets-asong.tos-cn-beijing.volces.com/..."
                  placeholderTextColor={colors.textPlaceholder}
                  autoCapitalize="none"
                />

                <View style={styles.chipWrap}>
                  <MainWindowOptionButton
                    label={t('umedaCreation.blog.togglePublish')}
                    selected={editPublishEnabled}
                    onPress={() => { markDirty(); setEditPublishEnabled((v) => !v); }}
                    testID="creation.blog.toggle.publish"
                  />
                  <MainWindowOptionButton
                    label={t('umedaCreation.blog.togglePinned')}
                    selected={editPinned}
                    onPress={() => { markDirty(); setEditPinned((v) => !v); }}
                  />
                  <MainWindowOptionButton
                    label={t('umedaCreation.blog.toggleHidden')}
                    selected={editHidden}
                    onPress={() => { markDirty(); setEditHidden((v) => !v); }}
                  />
                </View>
              </View>

              {graph.trails.length > 0 ? (
                <View style={styles.sectionCard}>
                  <Text style={styles.sectionLabel}>{t('umedaCreation.blog.trailsLabel')}</Text>
                  <View style={styles.chipWrap}>
                    {graph.trails.map((tr) => {
                      const selected = editTrailIds.includes(tr.id);
                      return (
                        <MainWindowOptionButton
                          key={tr.id}
                          label={tr.name}
                          selected={selected}
                          onPress={() => {
                            markDirty();
                            setEditTrailIds((prev) =>
                              selected ? prev.filter((id) => id !== tr.id) : [...prev, tr.id],
                            );
                          }}
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.sectionCard}>
                <View style={styles.coverHeaderRow}>
                  <Text style={styles.sectionLabel}>{t('umedaCreation.blog.bodyLabel')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    disabled={uploadingImage}
                    onPress={() => { void handleUploadPhoto('body'); }}
                    style={styles.inlineLinkBtn}
                    testID="creation.blog.uploadBodyImage"
                  >
                    <Plus size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.textPrimary} />
                    <Text style={styles.inlineLinkText}>
                      {uploadingImage ? t('umedaCreation.blog.uploading') : t('umedaCreation.blog.insertImage')}
                    </Text>
                  </Pressable>
                </View>
                <TextInput
                  style={styles.bodyEditor}
                  value={editContentMd}
                  onChangeText={(v) => { markDirty(); setEditContentMd(v); }}
                  placeholder={t('umedaCreation.blog.bodyPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  multiline
                  textAlignVertical="top"
                  testID="creation.blog.edit.body"
                />
              </View>

              {selectedBundle.embeds.length > 0 ? (
                <View style={styles.sectionCard}>
                  <Text style={styles.sectionLabel}>
                    {t('umedaCreation.blog.embedsSection', { count: selectedBundle.embeds.length })}
                  </Text>
                  {selectedBundle.embeds.map((embed) => (
                    <View key={embed.id} style={styles.embedRow}>
                      <Text style={styles.embedTitle}>{embed.title || embed.id}</Text>
                      <Text style={styles.embedMeta}>
                        {embed.kind === 'widget' ? '<ArticleWidget />' : '<KosWhiteboard />'} · v{embed.version}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={handleDeleteArticle}
                style={styles.deleteBtn}
                testID="creation.blog.delete"
              >
                <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.destructive} />
                <Text style={styles.deleteBtnText}>{t('umedaCreation.blog.deleteArticle')}</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    );
  };

  return (
    <View style={styles.root}>
      {splitPane ? (
        <View style={styles.splitRow}>
          {renderListPane()}
          <View style={styles.detailWrap}>{renderDetailPane()}</View>
        </View>
      ) : selectedWorkId ? (
        renderDetailPane()
      ) : (
        renderListPane()
      )}

      <Modal visible={createOpen} animationType="slide" transparent onRequestClose={() => setCreateOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.blog.newArticle')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setCreateOpen(false)}>
                <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <TextInput
              style={styles.input}
              value={newTitle}
              onChangeText={setNewTitle}
              placeholder={t('umedaCreation.form.titlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              testID="creation.blog.create.title"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.blog.channelLabel')}</Text>
            <View style={styles.chipWrap}>
              {channelKeys.map((ch) => (
                <MainWindowOptionButton
                  key={ch}
                  label={schema.channels[ch]?.name || ch}
                  selected={newChannel === ch}
                  onPress={() => {
                    setNewChannel(ch);
                    setNewColumn(columnsFor(ch)[0]?.key || 'general');
                  }}
                />
              ))}
            </View>
            <Text style={styles.fieldLabel}>{t('umedaCreation.blog.columnLabel')}</Text>
            <View style={styles.chipWrap}>
              {columnsFor(newChannel).map((col) => (
                <MainWindowOptionButton
                  key={col.key}
                  label={col.name}
                  selected={newColumn === col.key}
                  onPress={() => setNewColumn(col.key)}
                />
              ))}
            </View>
            <TextInput
              style={styles.input}
              value={newLeafSlug}
              onChangeText={setNewLeafSlug}
              placeholder="url-slug (optional)"
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            <View style={styles.modalFooter}>
              <MainWindowActionButton
                action={{
                  label: t('umedaCreation.cancel'),
                  tone: 'secondary',
                  onPress: () => setCreateOpen(false),
                }}
              />
              <MainWindowActionButton
                action={{
                  label: t('umedaCreation.blog.createConfirm'),
                  tone: 'primary',
                  onPress: () => { void handleCreateArticle(); },
                  testID: 'creation.blog.create.submit',
                }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  splitRow: { flex: 1, flexDirection: 'row' },
  listPane: { flex: 1, backgroundColor: colors.surface },
  detailWrap: { flex: 1, backgroundColor: colors.surface },
  detailPane: { flex: 1, backgroundColor: colors.surface },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
  listToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  summaryText: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  publishChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.cta,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  publishChipLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  filterRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    gap: spacing.xs,
  },
  listContent: {
    padding: spacing.lg,
    gap: spacing.sm,
  },
  articleRow: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xs,
  },
  articleRowActive: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderStrong,
  },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  articleTitle: {
    flex: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  statusPill: {
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  statusPillText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  articleMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  articleExcerpt: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  detailTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.control,
    padding: 2,
    gap: 2,
  },
  modeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.micro,
  },
  modeBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  modeBtnText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  detailActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  secondaryBtnText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  editorScroll: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  validationCard: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.errorBorder,
    borderRadius: radius.container,
    padding: spacing.md,
    gap: spacing.xs,
  },
  validationTitle: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.errorText,
  },
  validationItem: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  readerCard: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.container,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  readerTitle: {
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  readerMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  sectionCard: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.container,
    padding: spacing.md,
    gap: spacing.sm,
  },
  sectionLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
  },
  fieldLabel: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.control,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  multilineInput: {
    minHeight: 68,
    lineHeight: lineHeight.bodySmall,
  },
  bodyEditor: {
    minHeight: 280,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.control,
    padding: spacing.md,
    fontFamily: monoFont,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  twoCol: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  colHalf: {
    flex: 1,
    gap: spacing.xs,
  },
  coverHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  inlineLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceChip,
  },
  inlineLinkText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  embedRow: {
    paddingVertical: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 2,
  },
  embedTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  embedMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  deleteBtnText: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    paddingTop: spacing.sm,
  },
});
