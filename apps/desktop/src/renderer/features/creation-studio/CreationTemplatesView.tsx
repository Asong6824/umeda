import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  CopyPlus,
  FilePlus2,
  GitBranch,
  Link2,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_TEMPLATE_STATUSES,
  computeTemplateAggregates,
  formatCompactMetric,
  formatTemplateVersionPair,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  suggestNextTemplateVersion,
  type CreationKind,
  type CreationMetricComparisonRow,
  type CreationTemplate,
  type CreationTemplateStatus,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import type { VaultSummary } from '@umeda/device-link';
import type { WorkbenchSnapshot } from '@umeda/kos-workbench/library/model';
import { isSystemPath } from '@umeda/kos-workbench/library/paths';
import { setLocale as setKosLocale } from '@umeda/kos-workbench/messages';
import { LiveMarkdownEditor } from '@umeda/kos-workbench/ui/LiveMarkdownEditor';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { WorkResizeHandle } from '@/features/work-management/WorkResizeHandle';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation } from './client';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';
import './CreationTemplateEditor.css';

interface CreationTemplatesViewProps {
  templates: CreationTemplate[];
  works: CreationWorkWithPublications[];
  comparisons: CreationMetricComparisonRow[];
  kindFilter: CreationKind | 'all';
  selectedTemplateId: string | null;
  onSelectTemplate: (id: string | null) => void;
  onChanged: () => void;
  onSelectWork: (workId: string) => void;
  onCreateWorkFromTemplate: (template: CreationTemplate) => void;
  onOpenAnalyticsForTemplate: (templateId: string) => void;
}

const LIST_MIN_WIDTH = 280;
const LIST_DEFAULT_WIDTH = 340;
const LIST_MAX_WIDTH = 480;

const VIDEO_SKELETON_ZH = `## 核心定位与本版改动
- **相对上一版的变化**：
- **适用系列 / 集数范围**：

## 黄金 5 秒开场（2s 留存 + 5s 完播）
- **0-2s 强痛点 / 反差钩子**：
- **2-5s 极简背书与预期**：

## 内容结构规划
| 段落 | 目标时长 | 核心任务 | 画面 / 动效提示 |
| --- | --- | --- | --- |
| 开场钩子 | 0:00 - 0:05 | 零术语直接抛冲突 | 9:16 主画面 + 大字强对比 |
| 核心拆解 | 0:05 - 2:30 | 3-4 个高密度观点 | 插画 / 案例卡片切换 |
| 行动清单 | 2:30 - 3:30 | 可收藏复用的步骤 | 收藏清单卡 |
| 互动收尾 | 3:30 - 3:50 | 引导评论 / 合集导流 | 打 1 / 打 2 互动卡 |

## 视听与封面预设
- **配音 / 语速**：
- **BGM / 音效**：
- **封面规范**：

## 发布与防互噬 SOP
- [ ] 检查前 5 秒无术语、无冗余前情
- [ ] 核对 3:4 / 4:3 封面文字在信息流中的可读性
- [ ] 发布后 24h / 72h 记录播放、2s 跳出率、5s 完播率与推荐页占比
`;

const VIDEO_SKELETON_EN = `## Core Focus & Changelog
- **Changes vs. previous version**:
- **Target series / episodes**:

## Golden 5-Second Hook (2s Retention + 5s Completion)
- **0-2s Pain point / Contrast hook**:
- **2-5s Concise credibility & promise**:

## Episode Structure Blueprint
| Segment | Target Duration | Goal | Visual / Pacing Notes |
| --- | --- | --- | --- |
| Hook | 0:00 - 0:05 | Zero-jargon tension | High-contrast opening frame |
| Main Points | 0:05 - 2:30 | 3-4 dense insights | Illustration / callout cards |
| Action Checklist | 2:30 - 3:30 | Save-worthy takeaway | Checklist summary card |
| CTA Outro | 3:30 - 3:50 | Comment & playlist loop | Interactive prompt card |

## Audio, Visual & Cover Presets
- **Voice / Pacing**:
- **BGM / SFX**:
- **Cover spec**:

## Publishing SOP
- [ ] Verify first 5s has no jargon or filler recap
- [ ] Check cover legibility across feed aspect ratios
- [ ] Log 24h / 72h views, 2s bounce, 5s completion, and feed ratio
`;

function formatDeltaBadge(
  current: number | null,
  previous: number | null,
  unit: '%' | 's' | '',
  lowerIsBetter = false,
): { text: string; positive: boolean } | null {
  if (current === null || previous === null) return null;
  const diff = Math.round((current - previous) * 100) / 100;
  if (Math.abs(diff) < 0.01) return null;
  const positive = lowerIsBetter ? diff < 0 : diff > 0;
  const sign = diff > 0 ? '+' : '';
  const arrow = diff > 0 ? '↑' : '↓';
  return {
    text: `${sign}${diff}${unit} ${arrow}`,
    positive,
  };
}

export function CreationTemplatesView({
  templates,
  works,
  comparisons,
  kindFilter,
  selectedTemplateId,
  onSelectTemplate,
  onChanged,
  onSelectWork,
  onCreateWorkFromTemplate,
  onOpenAnalyticsForTemplate,
}: CreationTemplatesViewProps) {
  const { t, i18n } = useTranslation();
  const navigation = useContext(UNSAFE_NavigationContext);
  const navigateTo = useCallback(
    (to: string) => {
      if (navigation?.navigator) navigation.navigator.push(to);
    },
    [navigation],
  );

  useEffect(() => {
    setKosLocale(i18n.language);
  }, [i18n.language]);

  // Lazily load KOS vault file index so [[wikilink]] and @mention work directly inside the template editor.
  const [kosFiles, setKosFiles] = useState<VaultSummary[]>([]);
  useEffect(() => {
    let alive = true;
    const api = window.electronAPI?.kosLibrary;
    if (!api) return undefined;
    void api
      .available()
      .then((ok) => {
        if (!ok || !alive) return;
        return api.call({ command: 'snapshot' }).then((reply) => {
          if (!alive || !reply?.ok || !reply.result || typeof reply.result !== 'object' || !('catalog' in reply.result)) {
            return;
          }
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
    return () => {
      alive = false;
    };
  }, []);
  const kosFilesRef = useRef<VaultSummary[]>(kosFiles);
  kosFilesRef.current = kosFiles;
  const getKosFiles = useCallback(() => kosFilesRef.current, []);

  // Filters on left rail
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CreationTemplateStatus>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');

  // New template inline composer
  const [createOpen, setCreateOpen] = useState(false);
  const [newVersion, setNewVersion] = useState('V1');
  const [newTitle, setNewTitle] = useState('');
  const [newSeriesId, setNewSeriesId] = useState('');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [creating, setCreating] = useState(false);

  // Selected template draft state
  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);
  const templateById = useMemo(() => new Map(orderedTemplates.map((tpl) => [tpl.id, tpl])), [orderedTemplates]);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orderedTemplates.filter((tpl) => {
      if (kindFilter !== 'all' && tpl.kind !== kindFilter) return false;
      if (statusFilter !== 'all' && tpl.status !== statusFilter) return false;
      if (seriesFilter !== 'all' && (tpl.series_id ?? '__ungrouped__') !== seriesFilter) return false;
      if (!q) return true;
      return (
        tpl.title.toLowerCase().includes(q)
        || tpl.version.toLowerCase().includes(q)
        || tpl.summary.toLowerCase().includes(q)
        || tpl.content_md.toLowerCase().includes(q)
        || (tpl.series_title?.toLowerCase().includes(q) ?? false)
        || tpl.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [orderedTemplates, kindFilter, statusFilter, seriesFilter, query]);

  const seriesOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tpl of orderedTemplates) {
      if (tpl.series_id) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    return [...map.entries()];
  }, [orderedTemplates]);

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

  // Auto-select first template when none selected on desktop
  useEffect(() => {
    if (selectedTemplateId && templateById.has(selectedTemplateId)) return;
    if (filteredTemplates.length > 0 && !selectedTemplateId) {
      // Pick the latest active template (or last in evolution order)
      const latestActive = [...filteredTemplates].reverse().find((item) => item.status === 'active');
      onSelectTemplate((latestActive ?? filteredTemplates[filteredTemplates.length - 1]).id);
    }
  }, [filteredTemplates, selectedTemplateId, templateById, onSelectTemplate]);

  const selectedTemplate = selectedTemplateId ? (templateById.get(selectedTemplateId) ?? null) : null;

  // Aggregates per template for inline performance footprint and delta comparison
  const aggregatesByTemplateId = useMemo(() => {
    const list = computeTemplateAggregates(comparisons, orderedTemplates);
    return new Map(list.filter((a) => a.template_id).map((a) => [a.template_id!, a]));
  }, [comparisons, orderedTemplates]);

  const worksCountByTemplateId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of works) {
      if (w.template_id) counts.set(w.template_id, (counts.get(w.template_id) ?? 0) + 1);
    }
    return counts;
  }, [works]);

  // Draft state for selected template
  const [draftVersion, setDraftVersion] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftSeriesId, setDraftSeriesId] = useState('');
  const [draftSeriesTitle, setDraftSeriesTitle] = useState('');
  const [draftKind, setDraftKind] = useState<CreationKind>('video');
  const [draftStatus, setDraftStatus] = useState<CreationTemplateStatus>('active');
  const [draftParentId, setDraftParentId] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftCodeRefs, setDraftCodeRefs] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CreationTemplate | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [attachWorkId, setAttachWorkId] = useState('');
  const [attachingWork, setAttachingWork] = useState(false);

  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // Sync draft when switching selected template (or external refresh when not dirty)
  const loadedTemplateIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedTemplate) {
      loadedTemplateIdRef.current = null;
      return;
    }
    const switched = loadedTemplateIdRef.current !== selectedTemplate.id;
    if (!switched && dirtyRef.current) return;
    loadedTemplateIdRef.current = selectedTemplate.id;
    setDraftVersion(selectedTemplate.version);
    setDraftTitle(selectedTemplate.title);
    setDraftSummary(selectedTemplate.summary);
    setDraftSeriesId(selectedTemplate.series_id ?? '');
    setDraftSeriesTitle(selectedTemplate.series_title ?? '');
    setDraftKind(selectedTemplate.kind);
    setDraftStatus(selectedTemplate.status);
    setDraftParentId(selectedTemplate.parent_template_id ?? '');
    setDraftTags(selectedTemplate.tags.join(', '));
    setDraftCodeRefs(typeof selectedTemplate.meta?.code_refs === 'string' ? selectedTemplate.meta.code_refs : '');
    setDraftContent(selectedTemplate.content_md);
    setDirty(false);
    setSavedNotice(false);
    setAttachWorkId('');
  }, [selectedTemplate]);

  const draftSnapshotRef = useRef({
    id: '',
    version: '',
    title: '',
    summary: '',
    seriesId: '',
    seriesTitle: '',
    kind: 'video' as CreationKind,
    status: 'active' as CreationTemplateStatus,
    parentId: '',
    tags: '',
    codeRefs: '',
    content: '',
    existingMeta: {} as CreationTemplate['meta'],
  });
  draftSnapshotRef.current = {
    id: selectedTemplate?.id ?? '',
    version: draftVersion,
    title: draftTitle,
    summary: draftSummary,
    seriesId: draftSeriesId,
    seriesTitle: draftSeriesTitle,
    kind: draftKind,
    status: draftStatus,
    parentId: draftParentId,
    tags: draftTags,
    codeRefs: draftCodeRefs,
    content: draftContent,
    existingMeta: selectedTemplate?.meta ?? {},
  };

  const persistCurrentDraft = useCallback(async (silent = false) => {
    const snap = draftSnapshotRef.current;
    if (!snap.id || !snap.title.trim()) return;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setSaving(true);
    try {
      const nextMeta = { ...snap.existingMeta };
      if (snap.codeRefs.trim()) {
        nextMeta.code_refs = snap.codeRefs.trim();
      } else {
        delete nextMeta.code_refs;
      }
      await requestCreation({
        operation: 'upsert_template',
        template: {
          id: snap.id,
          kind: snap.kind,
          series_id: snap.seriesId.trim() || null,
          series_title: snap.seriesTitle.trim() || snap.seriesId.trim() || null,
          version: snap.version.trim() || 'V1',
          title: snap.title.trim(),
          summary: snap.summary,
          content_md: snap.content,
          parent_template_id: snap.parentId.trim() || null,
          status: snap.status,
          tags: snap.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          meta: nextMeta,
        },
      });
      setDirty(false);
      setSavedNotice(true);
      onChanged();
      if (!silent) toast.success(t('umedaCreation.templates.saved'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [onChanged, t]);

  const scheduleAutosave = useCallback(() => {
    setDirty(true);
    setSavedNotice(false);
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      if (dirtyRef.current) {
        void persistCurrentDraft(true);
      }
    }, 900);
  }, [persistCurrentDraft]);

  useEffect(() => () => {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
  }, []);

  const handleCreateTemplate = async () => {
    if (!newTitle.trim()) return;
    setCreating(true);
    try {
      const version = newVersion.trim() || 'V1';
      const seriesId = newSeriesId.trim() || null;
      const slugVer = version.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
      const suggestedId = seriesId ? `${seriesId}/${slugVer}` : undefined;
      const parent = newParentId ? templateById.get(newParentId) : undefined;
      const res = await requestCreation({
        operation: 'upsert_template',
        template: {
          ...(suggestedId && !templateById.has(suggestedId) ? { id: suggestedId } : {}),
          kind: kindFilter !== 'all' ? kindFilter : (parent?.kind ?? 'video'),
          series_id: seriesId ?? parent?.series_id ?? null,
          series_title: newSeriesTitle.trim() || parent?.series_title || seriesId || null,
          version,
          title: newTitle.trim(),
          summary: newSummary.trim(),
          content_md: parent?.content_md ?? '',
          parent_template_id: parent?.id ?? null,
          status: 'active',
          tags: parent?.tags ?? [],
        },
      });
      setCreateOpen(false);
      setNewVersion('V1');
      setNewTitle('');
      setNewSeriesId('');
      setNewSeriesTitle('');
      setNewSummary('');
      setNewParentId('');
      onChanged();
      if (res.template) onSelectTemplate(res.template.id);
      toast.success(t('umedaCreation.templates.created'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setCreating(false);
    }
  };

  const handleForkVersion = async () => {
    if (!selectedTemplate) return;
    if (dirtyRef.current) await persistCurrentDraft(true);
    const nextVer = suggestNextTemplateVersion(selectedTemplate.version);
    const slugVer = nextVer.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    const candidateId = selectedTemplate.series_id ? `${selectedTemplate.series_id}/${slugVer}` : undefined;
    try {
      const res = await requestCreation({
        operation: 'upsert_template',
        template: {
          ...(candidateId && !templateById.has(candidateId) ? { id: candidateId } : {}),
          kind: selectedTemplate.kind,
          series_id: selectedTemplate.series_id,
          series_title: selectedTemplate.series_title,
          version: nextVer,
          title: selectedTemplate.title,
          summary: '',
          content_md: draftContent,
          parent_template_id: selectedTemplate.id,
          status: 'draft',
          tags: selectedTemplate.tags,
          meta: selectedTemplate.meta,
        },
      });
      onChanged();
      if (res.template) onSelectTemplate(res.template.id);
      toast.success(t('umedaCreation.templates.forked', { version: nextVer }));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await requestCreation({ operation: 'delete_template', id: deleteTarget.id });
      if (selectedTemplateId === deleteTarget.id) onSelectTemplate(null);
      setDeleteTarget(null);
      onChanged();
      toast.success(t('umedaCreation.templates.deleted'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleAttachExistingWork = async () => {
    if (!selectedTemplate || !attachWorkId) return;
    setAttachingWork(true);
    try {
      await requestCreation({
        operation: 'upsert_work',
        work: { id: attachWorkId, template_id: selectedTemplate.id },
      });
      setAttachWorkId('');
      onChanged();
      toast.success(t('umedaCreation.templates.workLinked'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setAttachingWork(false);
    }
  };

  const handleInsertSkeleton = () => {
    const skeleton = i18n.language.toLowerCase().startsWith('zh') ? VIDEO_SKELETON_ZH : VIDEO_SKELETON_EN;
    setDraftContent(skeleton);
    scheduleAutosave();
  };

  const handleOpenMarkdownLink = useCallback(
    (ref: string) => {
      if (/^https?:\/\//i.test(ref)) {
        void window.electronAPI?.openExternal?.(ref);
        return;
      }
      navigateTo('/kos');
    },
    [navigateTo],
  );

  // Linked works & metrics for the currently selected template
  const linkedWorks = useMemo(() => {
    if (!selectedTemplate) return [];
    return works.filter(
      (w) => w.template_id === selectedTemplate.id || w.previous_template_id === selectedTemplate.id,
    );
  }, [works, selectedTemplate]);

  const attachableWorks = useMemo(() => {
    if (!selectedTemplate) return [];
    return works.filter((w) => w.template_id !== selectedTemplate.id);
  }, [works, selectedTemplate]);

  const selectedAgg = selectedTemplate ? (aggregatesByTemplateId.get(selectedTemplate.id) ?? null) : null;
  const parentTemplate = selectedTemplate?.parent_template_id
    ? (templateById.get(selectedTemplate.parent_template_id) ?? null)
    : null;
  const parentAgg = parentTemplate ? (aggregatesByTemplateId.get(parentTemplate.id) ?? null) : null;

  const listResize = useHorizontalResize({
    storageKey: 'umeda.creation.templatesListWidth',
    defaultWidth: LIST_DEFAULT_WIDTH,
    minWidth: LIST_MIN_WIDTH,
    maxWidth: LIST_MAX_WIDTH,
    invert: false,
  });

  const parentOptions = useMemo(
    () => orderedTemplates.filter((tpl) => tpl.id !== selectedTemplate?.id),
    [orderedTemplates, selectedTemplate?.id],
  );

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-1 flex-col overflow-hidden xl:flex-row',
        listResize.isDragging && 'cursor-col-resize select-none',
      )}
    >
      {/* Left Rail: Template Version List & Evolution */}
      <div
        style={{ width: undefined }}
        className={cn(
          'relative flex min-h-0 flex-col border-b border-[var(--border-default)] bg-[var(--surface)] xl:shrink-0 xl:border-b-0 xl:border-r',
          selectedTemplate && 'hidden xl:flex',
        )}
      >
        <div
          style={{ width: listResize.width }}
          className="hidden xl:block"
          aria-hidden="true"
        />
        <div
          className="flex min-h-0 w-full flex-1 flex-col xl:w-[var(--tpl-list-w)]"
          style={{ '--tpl-list-w': `${listResize.width}px` } as React.CSSProperties}
        >
          {/* Left Toolbar */}
          <div className="flex flex-col gap-2.5 border-b border-[var(--border-default)] px-5 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-14 font-semibold text-[var(--text-primary)]">
                  {t('umedaCreation.templates.title')}
                </h2>
                <p className="text-11 text-[var(--text-tertiary)]">
                  {t('umedaCreation.templates.subtitle')}
                </p>
              </div>
              <Button size="xs" onClick={() => setCreateOpen((v) => !v)}>
                <Plus size={12} aria-hidden="true" />
                {t('umedaCreation.templates.new')}
              </Button>
            </div>

            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
                aria-hidden="true"
              />
              <Input
                className="h-8 pl-8 text-12"
                value={query}
                onChange={setQuery}
                placeholder={t('umedaCreation.templates.searchPlaceholder')}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(['all', ...CREATION_TEMPLATE_STATUSES] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={cn(
                    'rounded-full px-2.5 py-0.5 text-11 transition-colors',
                    statusFilter === st
                      ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                  )}
                >
                  {st === 'all'
                    ? t('umedaCreation.kind.all')
                    : t(`umedaCreation.templates.status.${st}`)}
                </button>
              ))}
              {seriesOptions.length > 1 && (
                <>
                  <span className="mx-1 text-[var(--border-default)]">|</span>
                  <button
                    type="button"
                    onClick={() => setSeriesFilter('all')}
                    className={cn(
                      'rounded-full px-2 py-0.5 text-11 transition-colors',
                      seriesFilter === 'all'
                        ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                    )}
                  >
                    {t('umedaCreation.allSeries')}
                  </button>
                  {seriesOptions.map(([sid, stitle]) => (
                    <button
                      key={sid}
                      type="button"
                      onClick={() => setSeriesFilter(sid)}
                      className={cn(
                        'rounded-full px-2 py-0.5 text-11 transition-colors',
                        seriesFilter === sid
                          ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                      )}
                    >
                      {stitle}
                    </button>
                  ))}
                </>
              )}
            </div>

            {/* Inline Create Form */}
            {createOpen && (
              <div className="mt-1 flex flex-col gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                <div className="grid grid-cols-3 gap-2">
                  <Input
                    value={newVersion}
                    onChange={setNewVersion}
                    placeholder={t('umedaCreation.templates.versionPlaceholder')}
                  />
                  <Input
                    className="col-span-2"
                    value={newTitle}
                    onChange={setNewTitle}
                    placeholder={t('umedaCreation.templates.titlePlaceholder')}
                  />
                  <Input
                    value={newSeriesId}
                    onChange={setNewSeriesId}
                    placeholder={t('umedaCreation.form.seriesIdPlaceholder')}
                  />
                  <Input
                    className="col-span-2"
                    value={newSeriesTitle}
                    onChange={setNewSeriesTitle}
                    placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
                  />
                </div>
                <Input
                  value={newSummary}
                  onChange={setNewSummary}
                  placeholder={t('umedaCreation.templates.summaryPlaceholder')}
                />
                {orderedTemplates.length > 0 && (
                  <select
                    aria-label={t('umedaCreation.templates.parentLabel')}
                    value={newParentId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setNewParentId(pid);
                      const parent = templateById.get(pid);
                      if (parent) {
                        setNewVersion(suggestNextTemplateVersion(parent.version));
                        if (!newSeriesId && parent.series_id) setNewSeriesId(parent.series_id);
                        if (!newSeriesTitle && parent.series_title) setNewSeriesTitle(parent.series_title);
                      }
                    }}
                    className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-2 text-12 text-[var(--text-primary)]"
                  >
                    <option value="">{t('umedaCreation.templates.noParent')}</option>
                    {orderedTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {t('umedaCreation.templates.evolveFrom', { version: `${tpl.version} · ${tpl.title}` })}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex items-center gap-2">
                  <Button size="xs" disabled={creating || !newTitle.trim()} onClick={() => { void handleCreateTemplate(); }}>
                    {t('umedaCreation.save')}
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => setCreateOpen(false)}>
                    {t('umedaCreation.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Left Template List */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            {groupedTemplates.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] px-5 py-12 text-center">
                <p className="text-14 font-medium text-[var(--text-primary)]">
                  {t('umedaCreation.templates.emptyTitle')}
                </p>
                <p className="mt-1.5 text-12 text-[var(--text-secondary)]">
                  {t('umedaCreation.templates.emptyHint')}
                </p>
                <div className="mt-4 flex justify-center">
                  <Button size="xs" onClick={() => setCreateOpen(true)}>
                    <Plus size={12} aria-hidden="true" />
                    {t('umedaCreation.templates.new')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                {groupedTemplates.map((group) => (
                  <section key={group.key}>
                    <div className="mb-2 flex items-center justify-between px-1">
                      <h3 className="text-11 font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                        {group.title}
                      </h3>
                      <span className="text-11 text-[var(--text-tertiary)]">{group.items.length}</span>
                    </div>
                    <ul className="flex flex-col gap-2">
                      {group.items.map((tpl) => {
                        const isSelected = selectedTemplate?.id === tpl.id;
                        const color = templateColorVar(tpl.id, orderedTemplateIds);
                        const agg = aggregatesByTemplateId.get(tpl.id);
                        const workCount = worksCountByTemplateId.get(tpl.id) ?? 0;
                        const parent = tpl.parent_template_id ? templateById.get(tpl.parent_template_id) : undefined;
                        return (
                          <li key={tpl.id}>
                            <button
                              type="button"
                              onClick={() => {
                                if (dirtyRef.current && selectedTemplate && selectedTemplate.id !== tpl.id) {
                                  void persistCurrentDraft(true);
                                }
                                onSelectTemplate(tpl.id);
                              }}
                              className={cn(
                                'w-full rounded-xl border p-3 text-left transition-colors',
                                isSelected
                                  ? 'border-[var(--accent-emphasis)] bg-[var(--surface-elevated)]'
                                  : 'border-[var(--border-default)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover-soft)]',
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: color }}
                                    aria-hidden="true"
                                  />
                                  <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-semibold text-[var(--text-primary)] tabular-nums">
                                    {tpl.version}
                                  </span>
                                  <span
                                    className="truncate text-13 font-medium text-[var(--text-primary)]"
                                    title={tpl.title}
                                  >
                                    {tpl.title}
                                  </span>
                                </div>
                                <span
                                  className={cn(
                                    'shrink-0 rounded-full px-2 py-0.5 text-10 font-medium',
                                    tpl.status === 'active'
                                      ? 'bg-[var(--surface-chip)] text-[var(--status-success)]'
                                      : tpl.status === 'draft'
                                        ? 'bg-[var(--surface-chip)] text-[var(--warning-fg)]'
                                        : 'bg-[var(--surface)] text-[var(--text-tertiary)]',
                                  )}
                                >
                                  {t(`umedaCreation.templates.status.${tpl.status}`)}
                                </span>
                              </div>

                              {tpl.summary && (
                                <p className="mt-1.5 line-clamp-2 text-12 leading-relaxed text-[var(--text-secondary)]">
                                  {tpl.summary}
                                </p>
                              )}

                              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-11 text-[var(--text-tertiary)] tabular-nums">
                                {parent && (
                                  <span className="inline-flex items-center gap-0.5">
                                    <GitBranch size={10} aria-hidden="true" />
                                    {parent.version}→{tpl.version}
                                  </span>
                                )}
                                <span>
                                  {t('umedaCreation.templates.workCount', { count: workCount })}
                                </span>
                                {agg && agg.avg_views !== null && (
                                  <span>
                                    {t('umedaCreation.templates.avgViewsShort', { views: formatCompactMetric(agg.avg_views) })}
                                  </span>
                                )}
                                {agg && agg.avg_two_sec_bounce !== null && (
                                  <span>2s {agg.avg_two_sec_bounce}%</span>
                                )}
                                {agg && agg.avg_five_sec_completion !== null && (
                                  <span>5s {agg.avg_five_sec_completion}%</span>
                                )}
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>

        <WorkResizeHandle
          label={t('umedaCreation.templates.title')}
          value={listResize.width}
          min={LIST_MIN_WIDTH}
          max={LIST_MAX_WIDTH}
          invert={false}
          isDragging={listResize.isDragging}
          className="hidden -right-1 xl:block"
          onDragStart={listResize.handleDragStart}
          onReset={listResize.resetWidth}
          onChange={listResize.setWidth}
        />
      </div>

      {/* Right Workspace: Template Metadata + KOS LiveMarkdownEditor + Real-World Playback Review */}
      <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-[var(--surface)]', !selectedTemplate && 'hidden xl:flex xl:items-center xl:justify-center')}>
        {!selectedTemplate ? (
          <div className="px-6 py-16 text-center">
            <p className="text-14 font-medium text-[var(--text-primary)]">
              {t('umedaCreation.templates.selectHint')}
            </p>
            <p className="mt-1 text-12 text-[var(--text-secondary)]">
              {t('umedaCreation.templates.emptyHint')}
            </p>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5 px-6 pb-10 pt-5">
            {/* Top Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSelectTemplate(null)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-12 text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] xl:hidden"
                >
                  <ArrowLeft size={13} aria-hidden="true" />
                  {t('umedaCreation.back')}
                </button>
                <span
                  className="h-3 w-3 shrink-0 rounded-full"
                  style={{ backgroundColor: templateColorVar(selectedTemplate.id, orderedTemplateIds) }}
                  aria-hidden="true"
                />
                <span className="rounded-full bg-[var(--surface-chip)] px-2.5 py-0.5 text-12 font-semibold text-[var(--text-primary)] tabular-nums">
                  {draftVersion || selectedTemplate.version}
                </span>
                {parentTemplate && (
                  <button
                    type="button"
                    onClick={() => onSelectTemplate(parentTemplate.id)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-0.5 text-11 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <GitBranch size={11} aria-hidden="true" />
                    {t('umedaCreation.templates.evolveFrom', { version: parentTemplate.version })}
                  </button>
                )}
                <span className="text-11 text-[var(--text-tertiary)]">
                  {saving
                    ? t('umedaCreation.templates.saving')
                    : dirty
                      ? t('umedaCreation.templates.unsaved')
                      : savedNotice
                        ? t('umedaCreation.templates.autosaved')
                        : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {dirty && (
                  <Button size="xs" disabled={saving || !draftTitle.trim()} onClick={() => { void persistCurrentDraft(false); }}>
                    {t('umedaCreation.save')}
                  </Button>
                )}
                <Button size="xs" variant="secondary" onClick={() => { void handleForkVersion(); }}>
                  <CopyPlus size={12} aria-hidden="true" />
                  {t('umedaCreation.templates.forkVersion')}
                </Button>
                <Button size="xs" variant="secondary" onClick={() => onCreateWorkFromTemplate(selectedTemplate)}>
                  <FilePlus2 size={12} aria-hidden="true" />
                  {t('umedaCreation.templates.newWorkWithTemplate')}
                </Button>
                <Button size="xs" variant="secondary" onClick={() => onOpenAnalyticsForTemplate(selectedTemplate.id)}>
                  <BarChart3 size={12} aria-hidden="true" />
                  {t('umedaCreation.templates.viewInAnalytics')}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  tone="danger"
                  aria-label={t('umedaCreation.delete')}
                  onClick={() => setDeleteTarget(selectedTemplate)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </Button>
              </div>
            </div>

            {/* Template Identity & Changelog Metadata Card */}
            <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-6">
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.versionLabel')}
                  </label>
                  <Input
                    value={draftVersion}
                    onChange={(v) => { setDraftVersion(v); scheduleAutosave(); }}
                    placeholder="V3.2"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.titleLabel')}
                  </label>
                  <Input
                    value={draftTitle}
                    onChange={(v) => { setDraftTitle(v); scheduleAutosave(); }}
                    placeholder={t('umedaCreation.templates.titlePlaceholder')}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.publication.status')}
                  </label>
                  <select
                    aria-label={t('umedaCreation.publication.status')}
                    value={draftStatus}
                    onChange={(e) => { setDraftStatus(e.target.value as CreationTemplateStatus); scheduleAutosave(); }}
                    className="h-9 w-full rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-3 text-12 text-[var(--text-primary)]"
                  >
                    {CREATION_TEMPLATE_STATUSES.map((st) => (
                      <option key={st} value={st}>{t(`umedaCreation.templates.status.${st}`)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.kindLabel')}
                  </label>
                  <select
                    aria-label={t('umedaCreation.templates.kindLabel')}
                    value={draftKind}
                    onChange={(e) => { setDraftKind(e.target.value); scheduleAutosave(); }}
                    className="h-9 w-full rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-3 text-12 text-[var(--text-primary)]"
                  >
                    <option value="video">{t('umedaCreation.kind.video')}</option>
                    <option value="article">{t('umedaCreation.kind.article')}</option>
                  </select>
                </div>

                <div className="sm:col-span-6">
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.summaryLabel')}
                  </label>
                  <Input
                    value={draftSummary}
                    onChange={(v) => { setDraftSummary(v); scheduleAutosave(); }}
                    placeholder={t('umedaCreation.templates.summaryPlaceholder')}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.seriesLabel')}
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Input
                      value={draftSeriesId}
                      onChange={(v) => { setDraftSeriesId(v); scheduleAutosave(); }}
                      placeholder="naval"
                    />
                    <Input
                      value={draftSeriesTitle}
                      onChange={(v) => { setDraftSeriesTitle(v); scheduleAutosave(); }}
                      placeholder={t('umedaCreation.templates.seriesTitleShort')}
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.parentLabel')}
                  </label>
                  <select
                    aria-label={t('umedaCreation.templates.parentLabel')}
                    value={draftParentId}
                    onChange={(e) => { setDraftParentId(e.target.value); scheduleAutosave(); }}
                    className="h-9 w-full rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-3 text-12 text-[var(--text-primary)]"
                  >
                    <option value="">{t('umedaCreation.templates.noParent')}</option>
                    {parentOptions.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.version} · {tpl.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.codeRefsLabel')}
                  </label>
                  <Input
                    value={draftCodeRefs}
                    onChange={(v) => { setDraftCodeRefs(v); scheduleAutosave(); }}
                    placeholder="series.ts, covers.ts"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.tagsLabel')}
                  </label>
                  <Input
                    value={draftTags}
                    onChange={(v) => { setDraftTags(v); scheduleAutosave(); }}
                    placeholder={t('umedaCreation.form.tagsPlaceholder')}
                  />
                </div>
              </div>
            </section>

            {/* Reused KOS LiveMarkdownEditor */}
            <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] px-5 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-12 font-medium text-[var(--text-primary)]">
                    {t('umedaCreation.templates.editorTitle')}
                  </span>
                  <span className="text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.editorHint')}
                  </span>
                </div>
                {draftContent.trim().length === 0 && (
                  <Button size="xs" variant="secondary" onClick={handleInsertSkeleton}>
                    <Sparkles size={11} aria-hidden="true" />
                    {t('umedaCreation.templates.insertSkeleton')}
                  </Button>
                )}
              </div>

              <div
                className="creation-md-editor px-5 py-4"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dirtyRef.current) {
                    void persistCurrentDraft(true);
                  }
                }}
              >
                <LiveMarkdownEditor
                  key={selectedTemplate.id}
                  value={draftContent}
                  onValueChange={(next) => {
                    setDraftContent(next);
                    scheduleAutosave();
                  }}
                  files={getKosFiles}
                  onOpenLink={handleOpenMarkdownLink}
                  placeholder={t('umedaCreation.templates.editorPlaceholder')}
                  ariaLabel={t('umedaCreation.templates.editorTitle')}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                      event.preventDefault();
                      void persistCurrentDraft(false);
                    }
                  }}
                />
              </div>
            </section>

            {/* Real-World Performance Review for This Template Version */}
            <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-13 font-semibold text-[var(--text-primary)]">
                    <Link2 size={13} aria-hidden="true" />
                    {t('umedaCreation.templates.linkedPerformanceTitle')}
                  </h3>
                  <p className="text-11 text-[var(--text-tertiary)]">
                    {parentTemplate
                      ? t('umedaCreation.templates.deltaHint', { version: parentTemplate.version })
                      : t('umedaCreation.templates.linkedPerformanceHint')}
                  </p>
                </div>

                {attachableWorks.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label={t('umedaCreation.templates.attachWork')}
                      value={attachWorkId}
                      onChange={(e) => setAttachWorkId(e.target.value)}
                      className="h-8 max-w-[220px] rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-3 text-12 text-[var(--text-primary)]"
                    >
                      <option value="">{t('umedaCreation.templates.attachWorkPlaceholder')}</option>
                      {attachableWorks.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.slug ? `${w.slug} · ${w.title}` : w.title}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={!attachWorkId || attachingWork}
                      onClick={() => { void handleAttachExistingWork(); }}
                    >
                      {t('umedaCreation.templates.attachWork')}
                    </Button>
                  </div>
                )}
              </div>

              {/* KPI Strip with Delta vs Parent Version */}
              {selectedAgg && (
                <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  {[
                    {
                      label: t('umedaCreation.templates.avgViews'),
                      value: formatCompactMetric(selectedAgg.avg_views),
                      delta: formatDeltaBadge(selectedAgg.avg_views, parentAgg?.avg_views ?? null, '', false),
                    },
                    {
                      label: t('umedaCreation.metrics.twoSecBounce'),
                      value: selectedAgg.avg_two_sec_bounce !== null ? `${selectedAgg.avg_two_sec_bounce}%` : '—',
                      delta: formatDeltaBadge(selectedAgg.avg_two_sec_bounce, parentAgg?.avg_two_sec_bounce ?? null, '%', true),
                    },
                    {
                      label: t('umedaCreation.metrics.fiveSecCompletion'),
                      value: selectedAgg.avg_five_sec_completion !== null ? `${selectedAgg.avg_five_sec_completion}%` : '—',
                      delta: formatDeltaBadge(selectedAgg.avg_five_sec_completion, parentAgg?.avg_five_sec_completion ?? null, '%', false),
                    },
                    {
                      label: t('umedaCreation.metrics.avgWatch'),
                      value: selectedAgg.avg_watch_sec !== null
                        ? `${selectedAgg.avg_watch_sec}s${selectedAgg.avg_watch_ratio !== null ? ` (${selectedAgg.avg_watch_ratio}%)` : ''}`
                        : '—',
                      delta: formatDeltaBadge(selectedAgg.avg_watch_sec, parentAgg?.avg_watch_sec ?? null, 's', false),
                    },
                    {
                      label: t('umedaCreation.metrics.completion'),
                      value: selectedAgg.avg_completion_rate !== null ? `${selectedAgg.avg_completion_rate}%` : '—',
                      delta: formatDeltaBadge(selectedAgg.avg_completion_rate, parentAgg?.avg_completion_rate ?? null, '%', false),
                    },
                  ].map((kpi) => (
                    <div
                      key={kpi.label}
                      className="rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2"
                    >
                      <div className="text-11 text-[var(--text-tertiary)]">{kpi.label}</div>
                      <div className="mt-0.5 text-15 font-semibold text-[var(--text-primary)] tabular-nums">
                        {kpi.value}
                      </div>
                      {kpi.delta && (
                        <div
                          className={cn(
                            'mt-0.5 text-10 font-medium tabular-nums',
                            kpi.delta.positive ? 'text-[var(--status-success)]' : 'text-[var(--error-fg)]',
                          )}
                        >
                          {kpi.delta.text}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Linked Episodes List */}
              {linkedWorks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-6 text-center text-12 text-[var(--text-secondary)]">
                  {t('umedaCreation.templates.noLinkedWorks')}
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--surface)]">
                  {linkedWorks.map((w) => {
                    const primaryPub = w.publications.find((p) => p.latest_metrics) ?? w.publications[0];
                    const snap = primaryPub?.latest_metrics ?? null;
                    const b2 = getTwoSecBounceRate(snap);
                    const c5 = getFiveSecCompletionRate(snap);
                    const currTpl = w.template_id ? templateById.get(w.template_id) : undefined;
                    const prevTpl = w.previous_template_id ? templateById.get(w.previous_template_id) : undefined;
                    const verPair = formatTemplateVersionPair(currTpl?.version, prevTpl?.version);
                    return (
                      <li key={w.id}>
                        <button
                          type="button"
                          onClick={() => onSelectWork(w.id)}
                          className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--surface-hover-soft)]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {w.slug && (
                              <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-medium text-[var(--text-secondary)] tabular-nums">
                                {w.slug}
                              </span>
                            )}
                            {verPair && (
                              <span className="shrink-0 rounded-full border border-[var(--border-default)] px-1.5 py-0.5 text-10 font-medium text-[var(--text-secondary)] tabular-nums">
                                {verPair}
                              </span>
                            )}
                            <span
                              className="truncate text-13 font-medium text-[var(--text-primary)]"
                              title={w.title}
                            >
                              {w.title}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-3 text-11 text-[var(--text-secondary)] tabular-nums">
                            {snap ? (
                              <>
                                <span>
                                  {t('umedaCreation.metrics.views')} <strong className="font-semibold text-[var(--text-primary)]">{formatCompactMetric(snap.views)}</strong>
                                </span>
                                {b2 !== null && <span>2s {b2}%</span>}
                                {c5 !== null && <span>5s {c5}%</span>}
                                {snap.completion_rate !== null && <span>{t('umedaCreation.metrics.completion')} {snap.completion_rate}%</span>}
                              </>
                            ) : (
                              <span className="text-[var(--text-tertiary)]">{t('umedaCreation.templates.noMetricsYet')}</span>
                            )}
                            <ArrowUpRight size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deleteBusy) setDeleteTarget(null); }}
        title={t('umedaCreation.templates.deleteConfirmTitle')}
        description={t('umedaCreation.templates.deleteConfirmDesc', {
          title: deleteTarget ? `${deleteTarget.version} · ${deleteTarget.title}` : '',
        })}
        confirmText={t('umedaCreation.delete')}
        cancelText={t('umedaCreation.cancel')}
        confirmVariant="destructive"
        loading={deleteBusy}
        onConfirm={() => { void handleConfirmDelete(); }}
      />
    </div>
  );
}
