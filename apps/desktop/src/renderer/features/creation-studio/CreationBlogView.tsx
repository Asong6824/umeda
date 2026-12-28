import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  ImagePlus,
  LayoutGrid,
  MoreHorizontal,
  Pin,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_BLOG_SITE_SCHEMA,
  computeCanonicalBlogSlug,
  extractLeafSlug,
  extractMdxJsxComponents,
  findArticleReferences,
  normalizeSlugSegment,
  stripArticleFromGraph,
  validateBlogArticle,
  type BlogArticleBundle,
  type BlogContentGraph,
  type BlogEmbed,
  type BlogFrontmatter,
  type BlogPublisherPublicConfig,
  type BlogSiteSchema,
  type BlogValidationReport,
} from '@umeda/maker-shared/blog-studio';
import type { VaultSummary } from '@umeda/device-link';
import type { WorkbenchSnapshot } from '@umeda/kos-workbench/library/model';
import { isSystemPath } from '@umeda/kos-workbench/library/paths';
import { LiveMarkdownEditor } from '@umeda/kos-workbench/ui/LiveMarkdownEditor';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { useDelayedFlag } from '@/features/cc-agent/workdir-browse/hooks/useDelayedFlag';
import { WorkResizeHandle } from '@/features/work-management/WorkResizeHandle';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { cn } from '@/lib/utils';
import { requestCreation } from './client';
import { CreationBlogEmbedsDialog } from './CreationBlogEmbedsDialog';
import { CreationBlogGraphDialog } from './CreationBlogGraphDialog';
import { CreationBlogSettingsDialog } from './CreationBlogSettingsDialog';
import { BlogSandboxWebview } from './BlogSandboxWebview';
import { CreationSelect } from './CreationSelect';
import { useActionSignal } from './useActionSignal';
import './CreationTemplateEditor.css';

interface CreationBlogViewProps {
  selectedWorkId: string | null;
  createSignal?: number;
  /** Header overflow → 内容图谱. */
  graphSignal?: number;
  /** Header overflow → 站点与发布. */
  settingsSignal?: number;
  version: number;
  onSelectWorkId: (workId: string | null) => void;
  onChanged: () => void;
}

const LIST_MIN_WIDTH = 250;
const LIST_DEFAULT_WIDTH = 290;
const LIST_MAX_WIDTH = 420;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read image'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

export function CreationBlogView({
  selectedWorkId,
  createSignal = 0,
  graphSignal = 0,
  settingsSignal = 0,
  version,
  onSelectWorkId,
  onChanged,
}: CreationBlogViewProps) {
  const [bundles, setBundles] = useState<BlogArticleBundle[]>([]);
  const [graph, setGraph] = useState<BlogContentGraph>({ trails: [], relations: [], updated_at: 0 });
  const [schema, setSchema] = useState<BlogSiteSchema>(DEFAULT_BLOG_SITE_SCHEMA);
  const [config, setConfig] = useState<BlogPublisherPublicConfig | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const [query, setQuery] = useState('');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft' | 'hidden'>('all');

  const [activeBundle, setActiveBundle] = useState<BlogArticleBundle | null>(null);
  const [loadingArticle, setLoadingArticle] = useState(false);

  // Editable draft state
  const [title, setTitle] = useState('');
  const [leafSlug, setLeafSlug] = useState('');
  const [channel, setChannel] = useState('tech');
  const [column, setColumn] = useState('ai-engineering');
  const [date, setDate] = useState('');
  const [author, setAuthor] = useState('阿松');
  const [excerpt, setExcerpt] = useState('');
  const [coverImage, setCoverImage] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [publishEnabled, setPublishEnabled] = useState(true);
  const [contentMd, setContentMd] = useState('');
  const [embeds, setEmbeds] = useState<BlogEmbed[]>([]);
  const [dirty, setDirty] = useState(false);

  const [viewMode, setViewMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [embeddedPreviewUrl, setEmbeddedPreviewUrl] = useState<string | null>(null);
  const [embedsOpen, setEmbedsOpen] = useState(false);

  const [metaOpen, setMetaOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const showSaving = useDelayedFlag(saving, 300);
  const hasLoadedMetaRef = useRef(false);
  const [publishing, setPublishing] = useState(false);
  const [restoringCloud, setRestoringCloud] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [releaseValidation, setReleaseValidation] = useState<BlogValidationReport | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [kosFiles, setKosFiles] = useState<VaultSummary[]>([]);
  const kosFilesRef = useRef<VaultSummary[]>(kosFiles);
  kosFilesRef.current = kosFiles;
  const getKosFiles = useCallback(() => kosFilesRef.current, []);

  const listResize = useHorizontalResize({
    storageKey: 'umeda.creation.blogListWidth',
    defaultWidth: LIST_DEFAULT_WIDTH,
    minWidth: LIST_MIN_WIDTH,
    maxWidth: LIST_MAX_WIDTH,
  });

  // Load KOS files for [[...]] wikilink completion inside LiveMarkdownEditor
  useEffect(() => {
    let alive = true;
    const api = window.electronAPI?.kosLibrary;
    if (!api) return undefined;
    void api
      .available()
      .then((ok) => {
        if (!ok || !alive) return;
        return api.call({ command: 'snapshot' }).then((reply) => {
          if (!alive || !reply?.ok || !reply.result || typeof reply.result !== 'object' || !('catalog' in reply.result)) return;
          const snap = reply.result as WorkbenchSnapshot;
          const all: VaultSummary[] = [];
          for (const vault of snap.catalog.vaults) {
            for (const file of snap.catalog.files[vault.id] ?? []) {
              if (!file.deleted && !isSystemPath(file.path)) all.push(file);
            }
          }
          setKosFiles(all);
        });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const loadAllMeta = useCallback(async () => {
    if (!hasLoadedMetaRef.current) setLoadingList(true);
    try {
      const [listRes, graphRes, schemaRes, cfgRes] = await Promise.all([
        requestCreation({ operation: 'list_article_bundles', include_content: false }),
        requestCreation({ operation: 'get_blog_graph' }),
        requestCreation({ operation: 'get_blog_site_schema' }),
        requestCreation({ operation: 'get_blog_config' }),
      ]);
      const items = listRes.article_bundles ?? [];
      hasLoadedMetaRef.current = true;
      setBundles(items);
      if (graphRes.blog_graph) setGraph(graphRes.blog_graph);
      if (schemaRes.blog_schema) setSchema(schemaRes.blog_schema);
      if (cfgRes.blog_config) setConfig(cfgRes.blog_config);
      if (!selectedWorkId && items.length > 0) {
        onSelectWorkId(items[0].work_id);
      }
    } catch {
      toast.error('加载博客列表失败');
    } finally {
      setLoadingList(false);
    }
  }, [selectedWorkId, onSelectWorkId]);

  useEffect(() => {
    void loadAllMeta();
  }, [version]);

  // Load full article content whenever selectedWorkId changes
  useEffect(() => {
    if (!selectedWorkId) {
      setActiveBundle(null);
      return;
    }
    let alive = true;
    setLoadingArticle(true);
    setReleaseValidation(null);
    void requestCreation({ operation: 'get_article_bundle', work_id: selectedWorkId })
      .then((res) => {
        if (!alive || !res.article_bundle) return;
        const b = res.article_bundle;
        setActiveBundle(b);
        setTitle(b.frontmatter.title);
        setLeafSlug(b.frontmatter.slug || extractLeafSlug(b.blog_slug));
        setChannel(b.frontmatter.channel || 'tech');
        setColumn(b.frontmatter.column || 'general');
        setDate(b.frontmatter.date || new Date().toISOString().slice(0, 10));
        setAuthor(b.frontmatter.author || config?.default_author || '阿松');
        setExcerpt(b.frontmatter.excerpt || '');
        setCoverImage(b.frontmatter.coverImage || '');
        setTagsText((b.frontmatter.tags ?? []).join(', '));
        setPinned(Boolean(b.frontmatter.pinned));
        setHidden(Boolean(b.frontmatter.hidden));
        setPublishEnabled(b.publish_enabled);
        setContentMd(b.content_md || '');
        setEmbeds(b.embeds ?? []);
        setEmbeddedPreviewUrl(null);
        setDirty(false);
      })
      .catch(() => {
        if (alive) setActiveBundle(null);
      })
      .finally(() => {
        if (alive) setLoadingArticle(false);
      });
    return () => { alive = false; };
  }, [selectedWorkId]);

  const handleCreateBlog = useCallback(async () => {
    const today = new Date().toISOString().slice(0, 10);
    const defaultChannel = 'tech';
    const defaultColumn = Object.keys(schema.channels[defaultChannel]?.columns ?? {})[0] || 'general';
    const slug = `post-${Date.now().toString(36)}`;
    const fullSlug = computeCanonicalBlogSlug(defaultChannel, defaultColumn, slug);
    const workId = `blog/${fullSlug}`;
    const defaultAuthor = config?.default_author || '阿松';

    try {
      await requestCreation({
        operation: 'upsert_work',
        work: {
          id: workId,
          kind: 'article',
          series_id: `blog-${defaultChannel}`,
          series_title: `个人博客 · ${schema.channels[defaultChannel]?.name || defaultChannel}`,
          slug,
          title: '未命名博客文章',
          stage: 'drafting',
          tags: ['随笔'],
        },
      });
      await requestCreation({
        operation: 'upsert_article_bundle',
        bundle: {
          work_id: workId,
          blog_slug: fullSlug,
          frontmatter: {
            title: '未命名博客文章',
            date: today,
            author: defaultAuthor,
            tags: ['随笔'],
            excerpt: '',
            coverImage: '',
            pinned: false,
            hidden: false,
            channel: defaultChannel,
            column: defaultColumn,
            slug,
          },
          content_md: '## 开始写作\n\n',
          publish_enabled: false,
        },
      });
      onSelectWorkId(workId);
      onChanged();
      await loadAllMeta();
      toast.success('已新建博客草稿');
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '新建博客失败');
    }
  }, [schema, config, onSelectWorkId, onChanged, loadAllMeta]);

  const lastCreateSignalRef = useRef(createSignal);
  useEffect(() => {
    if (createSignal > lastCreateSignalRef.current) {
      lastCreateSignalRef.current = createSignal;
      void handleCreateBlog();
    }
  }, [createSignal, handleCreateBlog]);

  useActionSignal(graphSignal, () => setGraphOpen(true));
  useActionSignal(settingsSignal, () => setSettingsOpen(true));

  const parsedTags = useMemo(
    () => tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    [tagsText],
  );

  const canonicalSlug = useMemo(
    () => computeCanonicalBlogSlug(channel, column, leafSlug),
    [channel, column, leafSlug],
  );

  const draftBundle = useMemo<BlogArticleBundle | null>(() => {
    if (!activeBundle) return null;
    const fm: BlogFrontmatter = {
      ...activeBundle.frontmatter,
      title,
      date,
      author,
      tags: parsedTags,
      excerpt,
      coverImage,
      pinned,
      hidden,
      channel,
      column,
      slug: leafSlug.trim() || undefined,
    };
    return {
      ...activeBundle,
      blog_slug: canonicalSlug,
      frontmatter: fm,
      content_md: contentMd,
      embeds,
      publish_enabled: publishEnabled,
    };
  }, [
    activeBundle,
    title,
    date,
    author,
    parsedTags,
    excerpt,
    coverImage,
    pinned,
    hidden,
    channel,
    column,
    leafSlug,
    canonicalSlug,
    contentMd,
    embeds,
    publishEnabled,
  ]);

  const liveValidation = useMemo(() => {
    if (!draftBundle) return null;
    const knownVisibleSlugs = new Set(
      bundles
        .filter((b) => b.work_id !== draftBundle.work_id && b.publish_enabled && !b.frontmatter.hidden)
        .map((b) => b.blog_slug),
    );
    if (draftBundle.publish_enabled && !draftBundle.frontmatter.hidden) {
      knownVisibleSlugs.add(draftBundle.blog_slug);
    }
    return validateBlogArticle(draftBundle, schema, { knownVisibleSlugs });
  }, [draftBundle, bundles, schema]);

  const detectedComponents = useMemo(() => extractMdxJsxComponents(contentMd), [contentMd]);

  const articleTrailIds = useMemo(() => {
    if (!draftBundle) return new Set<string>();
    return new Set(
      graph.trails.filter((tr) => tr.articles.includes(draftBundle.blog_slug)).map((tr) => tr.id),
    );
  }, [graph, draftBundle]);

  const handleSave = useCallback(async (silent = false): Promise<BlogArticleBundle | null> => {
    if (!draftBundle) return null;
    setSaving(true);
    try {
      const oldSlug = activeBundle?.blog_slug;
      const newSlug = draftBundle.blog_slug;
      const res = await requestCreation({
        operation: 'upsert_article_bundle',
        bundle: {
          work_id: draftBundle.work_id,
          blog_slug: newSlug,
          frontmatter: draftBundle.frontmatter,
          content_md: draftBundle.content_md,
          embeds: draftBundle.embeds,
          media_refs: draftBundle.media_refs,
          publish_enabled: draftBundle.publish_enabled,
        },
      });
      // If slug changed, keep trail/relation references automatically updated
      if (oldSlug && oldSlug !== newSlug) {
        const nextGraph = {
          trails: graph.trails.map((tr) => ({
            ...tr,
            articles: tr.articles.map((s) => (s === oldSlug ? newSlug : s)),
          })),
          relations: graph.relations.map((rel) => ({
            ...rel,
            from: rel.from === oldSlug ? newSlug : rel.from,
            to: rel.to === oldSlug ? newSlug : rel.to,
          })),
        };
        const gRes = await requestCreation({ operation: 'update_blog_graph', graph: nextGraph });
        if (gRes.blog_graph) setGraph(gRes.blog_graph);
      }
      if (res.article_bundle) {
        setActiveBundle(res.article_bundle);
        setDirty(false);
        setBundles((prev) =>
          prev.map((item) => (item.work_id === res.article_bundle!.work_id ? res.article_bundle! : item)),
        );
        onChanged();
        if (!silent) toast.success('草稿已保存');
        return res.article_bundle;
      }
      return null;
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '保存文章失败');
      return null;
    } finally {
      setSaving(false);
    }
  }, [draftBundle, activeBundle, graph, onChanged]);

  // Cmd/Ctrl+S keyboard shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && activeBundle) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBundle, handleSave]);

  const handleToggleTrail = async (trailId: string) => {
    if (!draftBundle) return;
    if (dirty) await handleSave(true);
    const slug = draftBundle.blog_slug;
    const nextTrails = graph.trails.map((tr) => {
      if (tr.id !== trailId) return tr;
      const has = tr.articles.includes(slug);
      return {
        ...tr,
        articles: has ? tr.articles.filter((s) => s !== slug) : [...tr.articles, slug],
      };
    });
    try {
      const res = await requestCreation({
        operation: 'update_blog_graph',
        graph: { trails: nextTrails, relations: graph.relations },
      });
      if (res.blog_graph) setGraph(res.blog_graph);
      setReleaseValidation(null);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '更新脉络归属失败');
    }
  };

  const uploadImagePayload = async (
    params: { file_path?: string; data_base64?: string; file_name?: string; mime_type?: string; alt?: string },
    target: 'body' | 'cover',
  ) => {
    if (!draftBundle) return;
    setUploadingImg(true);
    try {
      const res = await requestCreation({
        operation: 'upload_blog_image',
        work_id: draftBundle.work_id,
        channel,
        slug: canonicalSlug,
        ...params,
      });
      const media = res.uploaded_media;
      if (!media) return;
      if (target === 'cover') {
        setCoverImage(media.url);
        setDirty(true);
        toast.success('封面图已上传至 TOS');
      } else {
        const alt = media.alt || params.file_name?.replace(/\.[^.]+$/, '') || 'image';
        const snippet = `\n![${alt}](${media.url})\n`;
        setContentMd((prev) => `${prev}${prev.endsWith('\n') || prev.length === 0 ? '' : '\n'}${snippet}`);
        setDirty(true);
        toast.success('图片已上传至 TOS 并插入正文');
      }
    } catch (err) {
      toast.error(extractIpcError(err)?.message || 'TOS 图片上传失败，请先检查 TOS 配置');
    } finally {
      setUploadingImg(false);
    }
  };

  const handlePickAndUploadImage = async (target: 'body' | 'cover') => {
    try {
      const picked = await requestCreation({ operation: 'pick_local_file', mode: 'file' });
      if (!picked.picked?.path) return;
      await uploadImagePayload({ file_path: picked.picked.path, file_name: picked.picked.name }, target);
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '选择图片失败');
    }
  };

  const handleEditorPaste = async (event: ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.clipboardData?.items ?? []);
    const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'));
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    event.preventDefault();
    try {
      const dataUrl = await readFileAsBase64(file);
      await uploadImagePayload(
        { data_base64: dataUrl, file_name: file.name || 'clipboard.png', mime_type: file.type },
        'body',
      );
    } catch {
      toast.error('读取剪贴板图片失败');
    }
  };

  const handleEditorDrop = async (event: DragEvent<HTMLDivElement>) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files.slice(0, 5)) {
      try {
        const dataUrl = await readFileAsBase64(file);
        await uploadImagePayload(
          { data_base64: dataUrl, file_name: file.name, mime_type: file.type },
          'body',
        );
      } catch {
        toast.error(`上传 ${file.name} 失败`);
      }
    }
  };

  const handlePublish = async () => {
    if (dirty) {
      const saved = await handleSave(true);
      if (!saved) return;
    }
    setPublishing(true);
    setReleaseValidation(null);
    try {
      const res = await requestCreation({
        operation: 'publish_blog',
        note: draftBundle ? `更新：${draftBundle.frontmatter.title}` : undefined,
      });
      if (res.ok === false) {
        if (res.validation) setReleaseValidation(res.validation);
        toast.error(res.hint || '发布前校验未通过，请先修复错误');
        return;
      }
      toast.success(
        res.revalidated
          ? `已发布 ${res.published_count ?? 0} 篇博客并完成秒级刷新（${res.published_rev}）`
          : `已发布云端快照 ${res.published_rev}${res.revalidate_error ? `；${res.revalidate_error}` : ''}`,
      );
      await loadAllMeta();
      onChanged();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '发布博客失败');
    } finally {
      setPublishing(false);
    }
  };

  const handlePreview = useCallback(async (openExternal = false) => {
    if (!draftBundle) return;
    if (dirty) {
      const saved = await handleSave(true);
      if (!saved) return;
    }
    setPreviewing(true);
    try {
      const res = await requestCreation({
        operation: 'preview_blog_article',
        work_id: draftBundle.work_id,
        open_external: openExternal,
      });
      if (res.preview_url) {
        if (openExternal) {
          toast.success('已在浏览器打开真站草稿预览（2 小时内有效）');
        } else {
          const sep = res.preview_url.includes('?') ? '&' : '?';
          setEmbeddedPreviewUrl(`${res.preview_url}${sep}embed=1&_t=${Date.now()}`);
        }
      }
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '生成草稿预览失败');
    } finally {
      setPreviewing(false);
    }
  }, [draftBundle, dirty, handleSave]);

  const handleChangeViewMode = (nextMode: 'edit' | 'split' | 'preview') => {
    setViewMode(nextMode);
    if (nextMode !== 'edit' && draftBundle) {
      void handlePreview(false);
    }
  };

  const deleteRefs = useMemo(() => {
    if (!draftBundle) return null;
    return findArticleReferences(draftBundle.blog_slug, graph, bundles);
  }, [draftBundle, graph, bundles]);

  const handleConfirmDelete = async () => {
    if (!draftBundle) return;
    setDeleting(true);
    try {
      const slug = draftBundle.blog_slug;
      // 1. Automatically clean up graph references & other articles' nextReads so site never breaks
      if (deleteRefs && (deleteRefs.trailIds.length > 0 || deleteRefs.relationCount > 0)) {
        const cleaned = stripArticleFromGraph(slug, graph, Date.now());
        const gRes = await requestCreation({
          operation: 'update_blog_graph',
          graph: { trails: cleaned.trails, relations: cleaned.relations },
        });
        if (gRes.blog_graph) setGraph(gRes.blog_graph);
      }
      if (deleteRefs && deleteRefs.nextReadReferrers.length > 0) {
        for (const refSlug of deleteRefs.nextReadReferrers) {
          const refBundle = bundles.find((b) => b.blog_slug === refSlug);
          if (!refBundle) continue;
          const full = await requestCreation({ operation: 'get_article_bundle', work_id: refBundle.work_id });
          if (!full.article_bundle) continue;
          const nextReads = (full.article_bundle.frontmatter.nextReads ?? []).filter((n) => n.slug !== slug);
          await requestCreation({
            operation: 'upsert_article_bundle',
            bundle: {
              work_id: refBundle.work_id,
              frontmatter: { nextReads },
            },
          });
        }
      }
      await requestCreation({ operation: 'delete_work', id: draftBundle.work_id });
      setDeleteOpen(false);
      setActiveBundle(null);
      onSelectWorkId(null);
      await loadAllMeta();
      onChanged();
      toast.success('博客文章已删除并清理相关引用（点击「发布上线」同步到线上站点）');
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '删除文章失败');
    } finally {
      setDeleting(false);
    }
  };

  const handleFixDeprecatedTags = () => {
    const fixed = parsedTags.map((tag) => schema.deprecated_tags[tag] ?? tag);
    const deduped = [...new Set(fixed)];
    setTagsText(deduped.join(', '));
    setDirty(true);
  };

  const filteredBundles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bundles.filter((b) => {
      if (channelFilter !== 'all' && b.frontmatter.channel !== channelFilter) return false;
      if (statusFilter === 'published' && (!b.publish_enabled || b.frontmatter.hidden)) return false;
      if (statusFilter === 'draft' && b.publish_enabled) return false;
      if (statusFilter === 'hidden' && !b.frontmatter.hidden) return false;
      if (q) {
        return (
          b.frontmatter.title.toLowerCase().includes(q)
          || b.blog_slug.toLowerCase().includes(q)
          || b.frontmatter.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [bundles, channelFilter, statusFilter, query]);

  const channelOptions = useMemo(
    () => Object.entries(schema.channels).map(([key, cfg]) => ({ value: key, label: `${cfg.name} (${key})` })),
    [schema],
  );

  const columnOptions = useMemo(() => {
    const cols = schema.channels[channel]?.columns ?? {};
    return Object.entries(cols).map(([key, cfg]) => ({ value: key, label: `${cfg.name} (${key})` }));
  }, [schema, channel]);

  const hasDeprecatedTag = liveValidation?.errors.some((e) => e.code === 'TAG_DEPRECATED');
  const combinedErrors = [
    ...(liveValidation?.errors ?? []),
    ...(releaseValidation?.errors ?? []).filter(
      (re) => !(liveValidation?.errors ?? []).some((le) => le.code === re.code && le.message === re.message),
    ),
  ];

  const handleRestoreCloudBlog = useCallback(async () => {
    setRestoringCloud(true);
    try {
      const res = await requestCreation({
        operation: 'import_cloud_blog_release',
        overwrite_existing: false,
      });
      toast.success(
        `已从云端快照（${res.published_rev ?? ''}）恢复：文章 ${res.imported_count ?? 0} 篇，跳过 ${res.skipped_count ?? 0} 篇`,
      );
      onChanged();
      await loadAllMeta();
    } catch (err) {
      toast.error(extractIpcError(err)?.message || '从云端快照恢复博客失败');
    } finally {
      setRestoringCloud(false);
    }
  }, [onChanged, loadAllMeta]);

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--surface)]',
        listResize.isDragging && 'cursor-col-resize select-none',
      )}
    >
      {!loadingList && bundles.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">暂无博客文章</p>
          <p className="mx-auto mt-1.5 max-w-[46ch] text-13 text-[var(--text-secondary)]">
            新建一篇开始写作，或直接从云端快照 / 本地仓库恢复已有文章。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" compact onClick={() => { void handleCreateBlog(); }}>
              <Plus size={14} aria-hidden="true" />
              新建博客
            </Button>
            <Button size="sm" variant="secondary" compact disabled={restoringCloud} onClick={() => { void handleRestoreCloudBlog(); }}>
              <CloudDownload size={14} aria-hidden="true" />
              {restoringCloud ? '恢复中…' : '从云端快照恢复'}
            </Button>
            <Button size="sm" variant="secondary" compact onClick={() => setSettingsOpen(true)}>
              导入本地仓库
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Left Rail: Blog Articles */}
          <aside
        style={{ '--blog-list-w': `${listResize.width}px` } as CSSProperties}
        className="relative flex h-full w-[var(--blog-list-w)] shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--surface)]"
      >
        <div className="flex flex-col gap-2 border-b border-[var(--border-default)] p-3">
          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2 text-[var(--text-tertiary)]"
              aria-hidden="true"
            />
            <Input
              size="sm"
              inputClassName="pl-7"
              value={query}
              onChange={setQuery}
              placeholder="搜索博客标题 / slug / 标签"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <CreationSelect
              size="sm"
              className="w-full"
              label="按频道筛选"
              value={channelFilter}
              onValueChange={setChannelFilter}
              options={[
                { value: 'all', label: '全部频道' },
                ...Object.entries(schema.channels).map(([k, cfg]) => ({ value: k, label: cfg.name })),
              ]}
            />
            <CreationSelect
              size="sm"
              className="w-full"
              label="按状态筛选"
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}
              options={[
                { value: 'all', label: `全部 (${bundles.length})` },
                { value: 'published', label: '纳入发布' },
                { value: 'draft', label: '仅草稿' },
                { value: 'hidden', label: '已隐藏' },
              ]}
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {loadingList && bundles.length === 0 ? (
            <div className="flex justify-center py-10"><Spinner /></div>
          ) : filteredBundles.length === 0 ? (
            bundles.length > 0 ? (
              <div className="px-4 py-12 text-center">
                <p className="text-13 font-medium text-[var(--text-primary)]">没有符合筛选的文章</p>
                <Button
                  size="xs"
                  variant="secondary"
                  compact
                  className="mt-3"
                  onClick={() => {
                    setQuery('');
                    setChannelFilter('all');
                    setStatusFilter('all');
                  }}
                >
                  重置筛选
                </Button>
              </div>
            ) : (
              <div className="px-4 py-12 text-center">
                <p className="text-13 font-medium text-[var(--text-primary)]">暂无博客文章</p>
                <p className="mt-1 text-12 text-[var(--text-secondary)]">
                  新建一篇，或从本地仓库导入已有文章。
                </p>
                <div className="mt-3 flex justify-center gap-1.5">
                  <Button size="xs" compact onClick={() => { void handleCreateBlog(); }}>
                    <Plus size={12} aria-hidden="true" /> 新建博客
                  </Button>
                  <Button size="xs" variant="secondary" compact onClick={() => setSettingsOpen(true)}>
                    导入仓库
                  </Button>
                </div>
              </div>
            )
          ) : (
            <ul className="flex flex-col">
              {filteredBundles.map((item) => {
                const isSelected = item.work_id === selectedWorkId;
                const displayTitle = item.frontmatter.title.trim() || item.blog_slug;
                // Exception-only status: live is the normal state and stays silent.
                const statusLabel = item.frontmatter.hidden
                  ? '已隐藏'
                  : !item.publish_enabled
                    ? '草稿'
                    : !item.published_rev
                      ? '待发布'
                      : null;
                return (
                  <li key={item.work_id}>
                    <button
                      type="button"
                      onClick={() => onSelectWorkId(item.work_id)}
                      aria-current={isSelected ? 'true' : undefined}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                        isSelected
                          ? 'bg-[var(--surface-chip)]'
                          : 'hover:bg-[var(--surface-hover-soft)]',
                      )}
                    >
                      {item.frontmatter.pinned && (
                        <Pin size={11} className="shrink-0 text-[var(--text-tertiary)]" aria-label="已置顶" />
                      )}
                      <span
                        className="min-w-0 flex-1 truncate text-13 font-medium text-[var(--text-primary)]"
                        title={displayTitle}
                      >
                        {displayTitle}
                      </span>
                      {statusLabel && (
                        <span
                          className={cn(
                            'shrink-0 text-11',
                            statusLabel === '待发布' ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]',
                          )}
                        >
                          {statusLabel}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <WorkResizeHandle
          label="调整博客列表宽度"
          value={listResize.width}
          min={LIST_MIN_WIDTH}
          max={LIST_MAX_WIDTH}
          isDragging={listResize.isDragging}
          className="-right-1"
          onDragStart={listResize.handleDragStart}
          onReset={listResize.resetWidth}
          onChange={listResize.setWidth}
        />
      </aside>

      {/* Right Main Editor */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {loadingArticle && !activeBundle ? (
          <div className="flex flex-1 items-center justify-center"><Spinner /></div>
        ) : !draftBundle ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <FileText size={28} className="text-[var(--text-tertiary)]" aria-hidden="true" />
            <p className="text-14 font-medium text-[var(--text-primary)]">选择左侧文章开始编辑，或新建一篇博客</p>
            <div className="flex items-center gap-2">
              <Button size="sm" compact onClick={() => { void handleCreateBlog(); }}>
                <Plus size={14} aria-hidden="true" /> 新建博客
              </Button>
              <Button size="sm" variant="secondary" compact onClick={() => setSettingsOpen(true)}>
                站点配置 / 导入存量文章
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Top Editor Toolbar: left flex-1 truncates long slugs so actions stay on a single line */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] px-5 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  compact
                  onClick={() => setMetaOpen((v) => !v)}
                  className="shrink-0"
                >
                  <SlidersHorizontal size={12} aria-hidden="true" />
                  属性与脉络
                  {metaOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                </Button>
                <span className="min-w-0 truncate font-mono text-11 text-[var(--text-tertiary)]" title={`/blog/${canonicalSlug}`}>
                  /blog/{canonicalSlug}
                </span>
                {dirty && (
                  <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 font-medium text-[var(--text-secondary)]">
                    未保存
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <SegmentedControl
                  aria-label="编辑与预览视图"
                  value={viewMode}
                  height={26}
                  optionHeight={22}
                  onValueChange={(v) => handleChangeViewMode(v as 'edit' | 'split' | 'preview')}
                  options={[
                    { value: 'edit', label: '编辑' },
                    { value: 'split', label: '分屏预览' },
                    { value: 'preview', label: '纯预览' },
                  ]}
                />
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  compact
                  onClick={() => setEmbedsOpen(true)}
                  title="嵌入 KOS 白板快照或交互式组件"
                >
                  <LayoutGrid size={12} aria-hidden="true" />
                  嵌入{embeds.length > 0 ? ` (${embeds.length})` : ''}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  compact
                  disabled={uploadingImg}
                  onClick={() => { void handlePickAndUploadImage('body'); }}
                  title="选择本地图片上传到火山引擎 TOS（也可直接在编辑器内粘贴或拖拽图片）"
                >
                  <ImagePlus size={12} aria-hidden="true" />
                  {uploadingImg ? '上传中…' : '插图'}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  compact
                  disabled={saving}
                  onClick={() => { void handleSave(); }}
                >
                  <Save size={12} aria-hidden="true" />
                  {showSaving ? '保存中…' : '保存'}
                </Button>
                {viewMode !== 'edit' && (
                  <Button
                    size="xs"
                    variant="secondary"
                    compact
                    disabled={previewing}
                    onClick={() => { void handlePreview(false); }}
                    title="保存当前草稿并刷新右侧真站预览"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    刷新预览
                  </Button>
                )}
                <Button
                  size="xs"
                  compact
                  disabled={publishing}
                  onClick={() => { void handlePublish(); }}
                >
                  <Rocket size={12} aria-hidden="true" />
                  {publishing ? '发布中…' : '发布上线'}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="xs"
                      variant="secondary"
                      tone="quiet"
                      compact
                      aria-label="更多文章操作"
                      title="更多文章操作"
                      className="w-7 px-0"
                    >
                      <MoreHorizontal size={14} aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={previewing} onSelect={() => { void handlePreview(true); }}>
                      <ExternalLink size={13} className="mr-2" aria-hidden="true" />
                      在浏览器预览草稿
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="danger" onSelect={() => setDeleteOpen(true)}>
                      <Trash2 size={13} className="mr-2" aria-hidden="true" />
                      删除文章
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Collapsible Frontmatter & Trail Metadata Panel */}
            {metaOpen && (
              <div className="shrink-0 border-b border-[var(--border-default)] bg-[var(--surface-elevated)] px-5 py-3">
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
                  <div className="md:col-span-6">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">文章标题</label>
                    <Input
                      size="sm"
                      value={title}
                      onChange={(v) => { setTitle(v); setDirty(true); }}
                      placeholder="输入文章标题"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">Slug（URL 末段）</label>
                    <Input
                      size="sm"
                      value={leafSlug}
                      onChange={(v) => {
                        setLeafSlug(v.toLowerCase().replace(/[^a-z0-9._-]/g, '-'));
                        setDirty(true);
                      }}
                      onBlur={() => {
                        const normalized = normalizeSlugSegment(leafSlug);
                        if (normalized && normalized !== leafSlug) setLeafSlug(normalized);
                      }}
                      placeholder="my-post-slug"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">发布日期</label>
                    <Input
                      size="sm"
                      value={date}
                      onChange={(v) => { setDate(v); setDirty(true); }}
                      placeholder="YYYY-MM-DD"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">频道</label>
                    <CreationSelect
                      size="sm"
                      className="w-full"
                      label="频道"
                      value={channel}
                      onValueChange={(nextCh) => {
                        setChannel(nextCh);
                        const cols = Object.keys(schema.channels[nextCh]?.columns ?? {});
                        if (cols.length > 0 && !cols.includes(column)) setColumn(cols[0]);
                        setDirty(true);
                      }}
                      options={channelOptions}
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">专栏</label>
                    <CreationSelect
                      size="sm"
                      className="w-full"
                      label="专栏"
                      value={column}
                      onValueChange={(v) => { setColumn(v); setDirty(true); }}
                      options={columnOptions.length > 0 ? columnOptions : [{ value: column, label: column || '(无专栏)' }]}
                    />
                  </div>
                  <div className="md:col-span-4">
                    <label className="mb-1 flex items-center justify-between text-11 text-[var(--text-tertiary)]">
                      <span>标签（逗号分隔，建议 2-5 个）</span>
                      {hasDeprecatedTag && (
                        <button
                          type="button"
                          onClick={handleFixDeprecatedTags}
                          className="inline-flex items-center gap-1 text-10 font-medium text-[var(--text-primary)] underline"
                        >
                          <Sparkles size={10} aria-hidden="true" /> 一键规范化
                        </button>
                      )}
                    </label>
                    <Input
                      size="sm"
                      value={tagsText}
                      onChange={(v) => { setTagsText(v); setDirty(true); }}
                      placeholder="Agent, 知识管理, 工程"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">作者</label>
                    <Input
                      size="sm"
                      value={author}
                      onChange={(v) => { setAuthor(v); setDirty(true); }}
                      placeholder="阿松"
                    />
                  </div>

                  <div className="md:col-span-6">
                    <label className="mb-1 block text-11 text-[var(--text-tertiary)]">摘要 (Excerpt)</label>
                    <Textarea
                      rows={2}
                      value={excerpt}
                      onChange={(v) => { setExcerpt(v); setDirty(true); }}
                      placeholder="一句话概述文章主旨，用于列表页与 SEO 摘要"
                    />
                  </div>
                  <div className="md:col-span-6">
                    <label className="mb-1 flex items-center justify-between text-11 text-[var(--text-tertiary)]">
                      <span>封面图 URL (火山引擎 TOS)</span>
                      <button
                        type="button"
                        disabled={uploadingImg}
                        onClick={() => { void handlePickAndUploadImage('cover'); }}
                        className="text-11 text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline"
                      >
                        上传封面图
                      </button>
                    </label>
                    <Input
                      size="sm"
                      value={coverImage}
                      onChange={(v) => { setCoverImage(v); setDirty(true); }}
                      placeholder="https://blog-assets-asong.tos-cn-beijing.volces.com/..."
                    />
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-11 text-[var(--text-secondary)]">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={publishEnabled}
                          onChange={(e) => { setPublishEnabled(e.target.checked); setDirty(true); }}
                        />
                        <span>纳入线上发布</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={pinned}
                          onChange={(e) => { setPinned(e.target.checked); setDirty(true); }}
                        />
                        <span>置顶</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={hidden}
                          onChange={(e) => { setHidden(e.target.checked); setDirty(true); }}
                        />
                        <span className="inline-flex items-center gap-1">
                          {hidden ? <EyeOff size={11} aria-hidden="true" /> : <Eye size={11} aria-hidden="true" />}
                          隐藏（不公开）
                        </span>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Reading Trails Quick Toggle */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-default)] pt-2.5">
                  <span className="mr-1 text-11 text-[var(--text-tertiary)]">所属阅读脉络（公开文章必填 ≥1）：</span>
                  {graph.trails.map((tr) => {
                    const active = articleTrailIds.has(tr.id);
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => { void handleToggleTrail(tr.id); }}
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-11 transition-colors',
                          active
                            ? 'border-transparent bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                            : 'border-[var(--border-default)] bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {tr.name}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setGraphOpen(true)}
                    className="rounded-full px-2 py-0.5 text-11 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]"
                  >
                    + 管理脉络
                  </button>
                </div>
              </div>
            )}

            {/* Pre-publish Validation Strip */}
            {(combinedErrors.length > 0 || (liveValidation?.warnings.length ?? 0) > 0) && (
              <div className="shrink-0 border-b border-[var(--border-default)] bg-[var(--surface)] px-5 py-2 text-12">
                {combinedErrors.length > 0 && (
                  <div className="flex flex-col gap-1 text-[var(--error-fg)]">
                    {combinedErrors.slice(0, 4).map((err, i) => (
                      <div key={`${err.code}-${i}`} className="flex items-center gap-1.5">
                        <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
                        <span>{err.message}</span>
                      </div>
                    ))}
                    {combinedErrors.length > 4 && (
                      <span className="text-11 text-[var(--text-tertiary)]">
                        还有 {combinedErrors.length - 4} 项校验错误…
                      </span>
                    )}
                  </div>
                )}
                {combinedErrors.length === 0 && liveValidation && liveValidation.warnings.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3 text-11 text-[var(--text-secondary)]">
                    {liveValidation.warnings.map((w, i) => (
                      <span key={`${w.code}-${i}`}>提示：{w.message}</span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Main MDX Editor + Split-Pane True-Site Preview */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {viewMode !== 'preview' && (
                <div
                  className={cn(
                    'creation-template-editor-shell min-h-0 flex-1 overflow-y-auto px-6 py-4',
                    viewMode === 'split' && 'border-r border-[var(--border-default)]',
                  )}
                  onPaste={(e) => { void handleEditorPaste(e); }}
                  onDragOver={(e) => {
                    if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault();
                  }}
                  onDrop={(e) => { void handleEditorDrop(e); }}
                >
                  <LiveMarkdownEditor
                    key={draftBundle.work_id}
                    value={contentMd}
                    onValueChange={(next) => {
                      setContentMd(next);
                      setDirty(true);
                    }}
                    files={getKosFiles}
                    placeholder="使用 Markdown / MDX 写作，直接粘贴截图或拖入图片将自动上传至火山引擎 TOS，输入 [[ 可关联 KOS 卡片…"
                    ariaLabel="博客 MDX 正文编辑器"
                  />
                </div>
              )}

              {viewMode !== 'edit' && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-elevated)]">
                  {previewing && !embeddedPreviewUrl ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-12 text-[var(--text-secondary)]">
                      <Spinner />
                      <span>正在生成真站实时预览…</span>
                    </div>
                  ) : embeddedPreviewUrl ? (
                    <BlogSandboxWebview
                      key={embeddedPreviewUrl}
                      title="真站博客预览"
                      src={embeddedPreviewUrl}
                      className="flex h-full min-h-0 w-full flex-1 bg-[var(--surface)]"
                    />
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-12 text-[var(--text-secondary)]">
                      <span>点击「刷新预览」以加载真站样式与交互组件预览</span>
                      <Button size="xs" compact onClick={() => { void handlePreview(false); }}>
                        <RefreshCw size={12} aria-hidden="true" /> 加载真站预览
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer Diagnostics Bar */}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-5 py-1.5 text-11 text-[var(--text-tertiary)]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="tabular-nums">{contentMd.length} 字</span>
                <span>
                  {combinedErrors.length === 0 ? (
                    <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                      <CheckCircle2 size={11} aria-hidden="true" /> 校验通过
                    </span>
                  ) : (
                    <span className="text-[var(--error-fg)]">{combinedErrors.length} 项待修复</span>
                  )}
                </span>
                {detectedComponents.length > 0 && (
                  <span className="truncate">
                    MDX 组件：{detectedComponents.join(', ')}
                  </span>
                )}
                {draftBundle.embeds.length > 0 && (
                  <span>嵌入物：{draftBundle.embeds.length}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {draftBundle.published_rev && (
                  <span className="font-mono text-10">线上版本 {draftBundle.published_rev}</span>
                )}
                <span>支持粘贴/拖入图片直传 TOS</span>
              </div>
            </footer>
          </>
        )}
      </div>
        </>
      )}

      <CreationBlogSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        config={config}
        schema={schema}
        onConfigUpdated={setConfig}
        onSchemaUpdated={setSchema}
        onImported={() => {
          void loadAllMeta();
          onChanged();
        }}
      />

      <CreationBlogGraphDialog
        open={graphOpen}
        onOpenChange={setGraphOpen}
        graph={graph}
        articles={bundles}
        onSaved={(next) => {
          setGraph(next);
          setReleaseValidation(null);
        }}
      />

      <CreationBlogEmbedsDialog
        open={embedsOpen}
        onOpenChange={setEmbedsOpen}
        embeds={embeds}
        onChangeEmbeds={(next) => {
          setEmbeds(next);
          setDirty(true);
        }}
        onInsertMdxTag={(snippet) => {
          setContentMd((prev) => `${prev}${prev.endsWith('\n') || prev.length === 0 ? '' : '\n'}\n${snippet}\n`);
          setDirty(true);
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(next) => { if (!next && !deleting) setDeleteOpen(false); }}
        title="确认删除博客文章"
        description={
          deleteRefs && (deleteRefs.trailIds.length > 0 || deleteRefs.relationCount > 0 || deleteRefs.nextReadReferrers.length > 0)
            ? `将删除「${draftBundle?.frontmatter.title ?? ''}」，并自动清理 ${deleteRefs.trailIds.length} 条脉络、${deleteRefs.relationCount} 条图谱关系与 ${deleteRefs.nextReadReferrers.length} 篇文章中的推荐引用。删除后需点击「发布上线」同步至线上站点。`
            : `确认删除博客文章「${draftBundle?.frontmatter.title ?? ''}」？删除后需点击「发布上线」同步至线上站点。`
        }
        confirmText="确认删除"
        cancelText="取消"
        confirmVariant="destructive"
        loading={deleting}
        onConfirm={() => { void handleConfirmDelete(); }}
      />
    </div>
  );
}
