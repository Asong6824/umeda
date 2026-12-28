import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CopyPlus,
  FilePlus2,
  GitBranch,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { createMarkdownAutosave, type MarkdownAutosaveHandle } from '@/features/cc-agent/workdir-browse/lib/markdownAutosave';
import { useDelayedFlag } from '@/features/cc-agent/workdir-browse/hooks/useDelayedFlag';
import { WorkResizeHandle } from '@/features/work-management/WorkResizeHandle';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation } from './client';
import { CreationSelect } from './CreationSelect';
import { useActionSignal } from './useActionSignal';
import { CreationSeriesPicker, type CreationSeriesOption } from './CreationSeriesPicker';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';
import './CreationTemplateEditor.css';

interface CreationTemplatesViewProps {
  templates: CreationTemplate[];
  works: CreationWorkWithPublications[];
  comparisons: CreationMetricComparisonRow[];
  selectedTemplateId: string | null;
  createSignal?: number;
  onSelectTemplate: (id: string | null) => void;
  onChanged: () => void;
  onSelectWork: (workId: string) => void;
  onCreateWorkFromTemplate: (template: CreationTemplate) => void;
  onOpenAnalyticsForTemplate: (templateId: string) => void;
}

type EditorTab = 'content' | 'performance';

const LIST_MIN_WIDTH = 240;
const LIST_DEFAULT_WIDTH = 280;
const LIST_MAX_WIDTH = 400;

const GENERIC_SKELETON_ZH = `## 本版目标与改动
- **核心目标**：
- **相对上一版的变化**：

## 内容结构
| 段落 | 时长 / 篇幅 | 核心要点 | 备注 |
| --- | --- | --- | --- |
| 开场 |  |  |  |
| 主体 |  |  |  |
| 收尾 |  |  |  |

## 制作与发布清单
- [ ] 完成内容结构与节奏自检
- [ ] 核对标题、封面与标签
- [ ] 发布后记录关键数据快照
`;

const GENERIC_SKELETON_EN = `## Goal & Changes
- **Objective**:
- **Changes vs. previous version**:

## Content Structure
| Section | Duration / Length | Key Point | Notes |
| --- | --- | --- | --- |
| Opening |  |  |  |
| Body |  |  |  |
| Closing |  |  |  |

## Production & Publishing Checklist
- [ ] Review structure and pacing
- [ ] Verify title, cover, and tags
- [ ] Log post-publish metrics snapshot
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
  selectedTemplateId,
  createSignal = 0,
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
    return () => { alive = false; };
  }, []);
  const kosFilesRef = useRef<VaultSummary[]>(kosFiles);
  kosFilesRef.current = kosFiles;
  const getKosFiles = useCallback(() => kosFilesRef.current, []);

  // Left rail state
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CreationTemplateStatus>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [collapsedSeries, setCollapsedSeries] = useState<Record<string, boolean>>({});

  // Right pane UI state
  const [editorTab, setEditorTab] = useState<EditorTab>('content');
  const [propsOpen, setPropsOpen] = useState(false);

  // New template inline composer
  const [createOpen, setCreateOpen] = useState(false);
  const [newVersion, setNewVersion] = useState('V1');
  const [newTitle, setNewTitle] = useState('');
  const [newSeriesId, setNewSeriesId] = useState('');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [creating, setCreating] = useState(false);

  useActionSignal(createSignal, () => setCreateOpen(true));

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);
  const templateById = useMemo(() => new Map(orderedTemplates.map((tpl) => [tpl.id, tpl])), [orderedTemplates]);

  const seriesOptions = useMemo<CreationSeriesOption[]>(() => {
    const map = new Map<string, string>();
    for (const tpl of orderedTemplates) {
      if (tpl.series_id) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    for (const w of works) {
      if (w.series_id && !map.has(w.series_id)) map.set(w.series_id, w.series_title || w.series_id);
    }
    return [...map.entries()].map(([id, title]) => ({ id, title }));
  }, [orderedTemplates, works]);

  const templateSeriesOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tpl of orderedTemplates) {
      if (tpl.series_id) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    return [...map.entries()];
  }, [orderedTemplates]);

  const hasFilter = query.trim().length > 0 || statusFilter !== 'all' || seriesFilter !== 'all';

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orderedTemplates.filter((tpl) => {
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
  }, [orderedTemplates, statusFilter, seriesFilter, query]);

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

  useEffect(() => {
    if (selectedTemplateId && templateById.has(selectedTemplateId)) return;
    if (filteredTemplates.length > 0 && !selectedTemplateId) {
      const latestActive = [...filteredTemplates].reverse().find((item) => item.status === 'active');
      onSelectTemplate((latestActive ?? filteredTemplates[filteredTemplates.length - 1]).id);
    }
  }, [filteredTemplates, selectedTemplateId, templateById, onSelectTemplate]);

  const selectedTemplate = selectedTemplateId ? (templateById.get(selectedTemplateId) ?? null) : null;

  const aggregatesByTemplateId = useMemo(() => {
    const list = computeTemplateAggregates(comparisons, orderedTemplates);
    return new Map(list.filter((a) => a.template_id).map((a) => [a.template_id!, a]));
  }, [comparisons, orderedTemplates]);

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
  const showSaving = useDelayedFlag(saving, 300);
  const [deleteTarget, setDeleteTarget] = useState<CreationTemplate | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [attachWorkId, setAttachWorkId] = useState('');
  const [attachingWork, setAttachingWork] = useState(false);

  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const savingRef = useRef(false);
  const composingRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const lastSavedFingerprintRef = useRef<string | null>(null);
  const persistRef = useRef<((silent?: boolean) => Promise<void>) | null>(null);
  const autosaveRef = useRef<MarkdownAutosaveHandle | null>(null);
  if (!autosaveRef.current) {
    autosaveRef.current = createMarkdownAutosave({
      delayMs: 900,
      isSaving: () => savingRef.current,
      isComposing: () => composingRef.current,
      save: () => {
        if (dirtyRef.current) void persistRef.current?.(true);
      },
    });
  }

  const templateFingerprint = (snap: {
    id: string;
    version: string;
    title: string;
    summary: string;
    seriesId: string;
    seriesTitle: string;
    kind: CreationKind;
    status: CreationTemplateStatus;
    parentId: string;
    tags: string;
    codeRefs: string;
    content: string;
  }) => JSON.stringify([
    snap.id,
    snap.version.trim() || 'V1',
    snap.title.trim(),
    snap.summary,
    snap.seriesId.trim(),
    snap.seriesTitle.trim() || snap.seriesId.trim(),
    snap.kind,
    snap.status,
    snap.parentId.trim(),
    snap.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    snap.codeRefs.trim(),
    snap.content,
  ]);

  const loadedTemplateIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedTemplate) {
      loadedTemplateIdRef.current = null;
      lastSavedFingerprintRef.current = null;
      return;
    }
    const switched = loadedTemplateIdRef.current !== selectedTemplate.id;
    if (!switched && (dirtyRef.current || savingRef.current)) return;
    const incomingFp = templateFingerprint({
      id: selectedTemplate.id,
      version: selectedTemplate.version,
      title: selectedTemplate.title,
      summary: selectedTemplate.summary,
      seriesId: selectedTemplate.series_id ?? '',
      seriesTitle: selectedTemplate.series_title ?? '',
      kind: selectedTemplate.kind,
      status: selectedTemplate.status,
      parentId: selectedTemplate.parent_template_id ?? '',
      tags: selectedTemplate.tags.join(', '),
      codeRefs: typeof selectedTemplate.meta?.code_refs === 'string' ? selectedTemplate.meta.code_refs : '',
      content: selectedTemplate.content_md,
    });
    // Ignore reload echoes of our own autosave so savedNotice does not flicker off or touch editor state.
    if (!switched && lastSavedFingerprintRef.current === incomingFp) return;
    loadedTemplateIdRef.current = selectedTemplate.id;
    lastSavedFingerprintRef.current = incomingFp;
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
    if (switched) {
      autosaveRef.current?.cancel();
      setEditorTab('content');
      setPropsOpen(false);
    }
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
    if (savingRef.current) {
      if (silent) return;
      if (inFlightRef.current) await inFlightRef.current;
      if (savingRef.current) return;
    }
    const snap = { ...draftSnapshotRef.current };
    if (!snap.id || !snap.title.trim()) return;
    const snapFp = templateFingerprint(snap);
    autosaveRef.current?.cancel();
    savingRef.current = true;
    setSaving(true);
    const run = (async () => {
      try {
        const nextMeta = { ...snap.existingMeta };
        if (snap.codeRefs.trim()) nextMeta.code_refs = snap.codeRefs.trim();
        else delete nextMeta.code_refs;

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
        lastSavedFingerprintRef.current = snapFp;
        const hasNewerEdits =
          draftSnapshotRef.current.id === snap.id &&
          templateFingerprint(draftSnapshotRef.current) !== snapFp;
        if (hasNewerEdits) {
          setDirty(true);
          autosaveRef.current?.schedule();
        } else {
          setDirty(false);
          setSavedNotice(true);
        }
        onChanged();
        if (!silent) toast.success(t('umedaCreation.templates.saved'));
      } catch {
        toast.error(t('umedaCreation.errors.saveFailed'));
      } finally {
        savingRef.current = false;
        inFlightRef.current = null;
        setSaving(false);
      }
    })();
    inFlightRef.current = run;
    return run;
  }, [onChanged, t]);
  persistRef.current = persistCurrentDraft;

  const scheduleAutosave = useCallback(() => {
    setDirty(true);
    setSavedNotice(false);
    autosaveRef.current?.schedule();
  }, []);

  useEffect(() => () => {
    autosaveRef.current?.cancel();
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
          kind: parent?.kind ?? 'video',
          series_id: seriesId ?? parent?.series_id ?? null,
          series_title: newSeriesTitle.trim() || parent?.series_title || seriesId || null,
          version,
          title: newTitle.trim(),
          summary: '',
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
    const skeleton = i18n.language.toLowerCase().startsWith('zh') ? GENERIC_SKELETON_ZH : GENERIC_SKELETON_EN;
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

  const hasExtraProps = Boolean(
    draftSummary.trim() || draftSeriesTitle.trim() || draftCodeRefs.trim() || draftTags.trim(),
  );

  const isSelectedArticle = selectedTemplate?.kind === 'article';

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-1 flex-col overflow-hidden xl:flex-row',
        listResize.isDragging && 'cursor-col-resize select-none',
      )}
    >
      {/* Left Rail: Minimal Scannable Template Index */}
      <div
        className={cn(
          'relative flex min-h-0 flex-col border-b border-[var(--border-default)] bg-[var(--surface)] xl:shrink-0 xl:border-b-0 xl:border-r',
          selectedTemplate && 'hidden xl:flex',
        )}
      >
        <div
          className="flex min-h-0 w-full flex-1 flex-col xl:w-[var(--tpl-list-w)]"
          style={{ '--tpl-list-w': `${listResize.width}px` } as React.CSSProperties}
        >
          {/* Compact Search & Filters */}
          <div className="flex flex-col gap-2 border-b border-[var(--border-default)] px-4 py-3">
            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[var(--text-tertiary)]"
                aria-hidden="true"
              />
              <Input
                size="sm"
                inputClassName="pl-8"
                value={query}
                onChange={setQuery}
                placeholder={t('umedaCreation.templates.searchPlaceholder')}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <CreationSelect
                size="xs"
                className="min-w-0 flex-1"
                label={t('umedaCreation.publication.status')}
                value={statusFilter}
                onValueChange={(v) => setStatusFilter(v as 'all' | CreationTemplateStatus)}
                options={[
                  { value: 'all', label: t('umedaCreation.kind.all') },
                  ...CREATION_TEMPLATE_STATUSES.map((st) => ({
                    value: st,
                    label: t(`umedaCreation.templates.status.${st}`),
                  })),
                ]}
              />
              {templateSeriesOptions.length > 1 && (
                <CreationSelect
                  size="xs"
                  className="min-w-0 flex-1"
                  label={t('umedaCreation.allSeries')}
                  value={seriesFilter}
                  onValueChange={setSeriesFilter}
                  options={[
                    { value: 'all', label: t('umedaCreation.allSeries') },
                    ...templateSeriesOptions.map(([sid, stitle]) => ({
                      value: sid,
                      label: stitle,
                    })),
                  ]}
                />
              )}
              {hasFilter && (
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  compact
                  aria-label={t('umedaCreation.resetFilters')}
                  title={t('umedaCreation.resetFilters')}
                  className="w-7 shrink-0 px-0"
                  onClick={() => {
                    setQuery('');
                    setStatusFilter('all');
                    setSeriesFilter('all');
                  }}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                </Button>
              )}
            </div>

            {/* Inline Create Composer (Unified Series Picker — no raw series_id input) */}
            {createOpen && (
              <div className="mt-1 flex flex-col gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                <div className="grid grid-cols-3 gap-1.5">
                  <Input
                    size="sm"
                    value={newVersion}
                    onChange={setNewVersion}
                    placeholder={t('umedaCreation.templates.versionPlaceholder')}
                  />
                  <Input
                    size="sm"
                    className="col-span-2"
                    value={newTitle}
                    onChange={setNewTitle}
                    placeholder={t('umedaCreation.templates.titlePlaceholder')}
                  />
                </div>
                <CreationSeriesPicker
                  size="sm"
                  seriesOptions={seriesOptions}
                  seriesId={newSeriesId}
                  seriesTitle={newSeriesTitle}
                  onChange={({ seriesId, seriesTitle }) => {
                    setNewSeriesId(seriesId);
                    setNewSeriesTitle(seriesTitle);
                  }}
                />
                {orderedTemplates.length > 0 && (
                  <CreationSelect
                    size="sm"
                    className="w-full"
                    label={t('umedaCreation.templates.parentLabel')}
                    value={newParentId}
                    onValueChange={(pid) => {
                      setNewParentId(pid);
                      const parent = templateById.get(pid);
                      if (parent) {
                        setNewVersion(suggestNextTemplateVersion(parent.version));
                        if (!newSeriesId && parent.series_id) setNewSeriesId(parent.series_id);
                        if (!newSeriesTitle && parent.series_title) setNewSeriesTitle(parent.series_title);
                      }
                    }}
                    options={[
                      { value: '', label: t('umedaCreation.templates.noParent') },
                      ...orderedTemplates.map((tpl) => ({
                        value: tpl.id,
                        label: t('umedaCreation.templates.evolveFrom', { version: `${tpl.version} · ${tpl.title}` }),
                      })),
                    ]}
                  />
                )}
                <div className="flex items-center gap-1.5">
                  <Button size="xs" compact disabled={creating || !newTitle.trim()} onClick={() => { void handleCreateTemplate(); }}>
                    {t('umedaCreation.save')}
                  </Button>
                  <Button size="xs" variant="secondary" compact onClick={() => setCreateOpen(false)}>
                    {t('umedaCreation.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Left Template List (active state silent; kind-aware units) */}
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {groupedTemplates.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <p className="text-13 font-medium text-[var(--text-primary)]">
                  {t('umedaCreation.templates.emptyTitle')}
                </p>
                <p className="mt-1 text-12 text-[var(--text-secondary)]">
                  {t('umedaCreation.templates.emptyHint')}
                </p>
                <div className="mt-4 flex justify-center">
                  <Button size="xs" compact onClick={() => setCreateOpen(true)}>
                    <Plus size={12} aria-hidden="true" />
                    {t('umedaCreation.templates.new')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {groupedTemplates.map((group) => {
                  const isCollapsed = collapsedSeries[group.key] === true;
                  return (
                    <section key={group.key}>
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedSeries((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                        }
                        aria-expanded={!isCollapsed}
                        className="mb-1 flex w-full items-center justify-between rounded-lg px-2 py-1 text-left transition-colors hover:bg-[var(--surface-hover-soft)]"
                      >
                        <span className="inline-flex min-w-0 items-center gap-1 text-11 font-semibold text-[var(--text-tertiary)]">
                          {isCollapsed ? (
                            <ChevronRight size={12} className="shrink-0" aria-hidden="true" />
                          ) : (
                            <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{group.title}</span>
                        </span>
                        <span className="shrink-0 text-11 text-[var(--text-tertiary)] tabular-nums">{group.items.length}</span>
                      </button>

                      {!isCollapsed && (
                        <ul className="flex flex-col gap-0.5">
                          {group.items.map((tpl) => {
                            const isSelected = selectedTemplate?.id === tpl.id;
                            const color = templateColorVar(tpl.id, orderedTemplateIds);
                            const isArchived = tpl.status === 'archived';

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
                                    'flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors',
                                    isSelected
                                      ? 'bg-[var(--surface-chip)]'
                                      : 'hover:bg-[var(--surface-hover-soft)]',
                                  )}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: color, opacity: isArchived ? 0.55 : 1 }}
                                        aria-hidden="true"
                                      />
                                      <span
                                        className={cn(
                                          'shrink-0 text-12 font-semibold tabular-nums',
                                          isArchived ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]',
                                        )}
                                      >
                                        {tpl.version}
                                      </span>
                                      <span
                                        className={cn(
                                          'truncate text-13',
                                          isSelected
                                            ? 'font-medium text-[var(--text-primary)]'
                                            : isArchived
                                              ? 'text-[var(--text-tertiary)]'
                                              : 'text-[var(--text-secondary)]',
                                        )}
                                        title={tpl.title}
                                      >
                                        {tpl.title}
                                      </span>
                                    </div>
                                    {/* Exception-driven: active is quiet; only draft/archived annotate */}
                                    {tpl.status === 'draft' && (
                                      <span className="shrink-0 text-10 font-medium text-[var(--warning-fg)]">
                                        {t('umedaCreation.templates.status.draft')}
                                      </span>
                                    )}
                                    {isArchived && (
                                      <span className="shrink-0 text-10 text-[var(--text-tertiary)]">
                                        {t('umedaCreation.templates.status.archivedShort')}
                                      </span>
                                    )}
                                  </div>

                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  );
                })}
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

      {/* Right Workspace: Document-First KOS Markdown Editor + Dedicated Performance Tab */}
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--surface)]', !selectedTemplate && 'hidden xl:flex xl:items-center xl:justify-center')}>
        {!selectedTemplate ? (
          <div className="px-6 py-16 text-center">
            <p className="text-14 font-medium text-[var(--text-primary)]">
              {t('umedaCreation.templates.selectHint')}
            </p>
            <p className="mt-1.5 text-12 text-[var(--text-secondary)]">
              {t('umedaCreation.templates.emptyHint')}
            </p>
          </div>
        ) : (
          <>
            {/* Minimal Top Document Bar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] px-6 py-2">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onSelectTemplate(null)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-12 text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] xl:hidden"
                >
                  <ArrowLeft size={13} aria-hidden="true" />
                  {t('umedaCreation.back')}
                </button>
                <SegmentedControl
                  aria-label={t('umedaCreation.templates.title')}
                  value={editorTab}
                  height={28}
                  optionHeight={24}
                  onValueChange={(v) => setEditorTab(v as EditorTab)}
                  options={[
                    { value: 'content', label: t('umedaCreation.templates.tabContent') },
                    {
                      value: 'performance',
                      label: `${t('umedaCreation.templates.tabPerformance')}${linkedWorks.length > 0 ? ` (${linkedWorks.length})` : ''}`,
                    },
                  ]}
                />
                {showSaving ? (
                  <span className="text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.saving')}
                  </span>
                ) : dirty ? (
                  <button
                    type="button"
                    disabled={!draftTitle.trim()}
                    onClick={() => { void persistCurrentDraft(false); }}
                    aria-label={t('umedaCreation.save')}
                    title={t('umedaCreation.save')}
                    className="rounded-full px-2 py-0.5 text-11 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                  >
                    {t('umedaCreation.templates.unsaved')}
                  </button>
                ) : savedNotice ? (
                  <span className="text-11 text-[var(--text-tertiary)]">
                    {t('umedaCreation.templates.autosaved')}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" compact onClick={() => { void handleForkVersion(); }}>
                  <CopyPlus size={13} aria-hidden="true" />
                  {t('umedaCreation.templates.forkVersion')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="sm"
                      variant="secondary"
                      tone="quiet"
                      compact
                      aria-label={t('umedaCreation.templates.moreActions')}
                      title={t('umedaCreation.templates.moreActions')}
                      className="w-7 px-0"
                    >
                      <MoreHorizontal size={15} aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onCreateWorkFromTemplate(selectedTemplate)}>
                      <FilePlus2 size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.templates.newWorkWithTemplate')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onOpenAnalyticsForTemplate(selectedTemplate.id)}>
                      <BarChart3 size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.templates.viewInAnalytics')}
                    </DropdownMenuItem>
                    {parentTemplate && (
                      <DropdownMenuItem onSelect={() => onSelectTemplate(parentTemplate.id)}>
                        <GitBranch size={13} className="mr-2" aria-hidden="true" />
                        {t('umedaCreation.templates.openParent', { version: parentTemplate.version })}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="danger" onSelect={() => setDeleteTarget(selectedTemplate)}>
                      <Trash2 size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {editorTab === 'content' ? (
                <div className="mx-auto flex w-full max-w-[820px] flex-col px-8 pb-16 pt-6">
                  <input
                    type="text"
                    aria-label={t('umedaCreation.templates.titleLabel')}
                    value={draftTitle}
                    onChange={(e) => { setDraftTitle(e.target.value); scheduleAutosave(); }}
                    placeholder={t('umedaCreation.templates.titlePlaceholder')}
                    className="w-full border-0 bg-transparent text-[22px] font-semibold leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
                  />

                  {/* Single Compact Metadata Line (no duplicate parent button; auto-sized version input) */}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: templateColorVar(selectedTemplate.id, orderedTemplateIds) }}
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        aria-label={t('umedaCreation.templates.versionLabel')}
                        size={Math.max(3, Math.min(14, draftVersion.length + 1))}
                        value={draftVersion}
                        onChange={(e) => { setDraftVersion(e.target.value); scheduleAutosave(); }}
                        placeholder="V1"
                        className="min-w-[36px] max-w-[120px] border-0 bg-transparent text-12 font-semibold text-[var(--text-primary)] outline-none tabular-nums"
                      />
                    </span>

                    <CreationSelect
                      size="xs"
                      label={t('umedaCreation.publication.status')}
                      value={draftStatus}
                      onValueChange={(next) => { setDraftStatus(next as CreationTemplateStatus); scheduleAutosave(); }}
                      options={CREATION_TEMPLATE_STATUSES.map((st) => ({
                        value: st,
                        label: t(`umedaCreation.templates.status.${st}`),
                      }))}
                    />

                    <CreationSelect
                      size="xs"
                      label={t('umedaCreation.templates.kindLabel')}
                      value={draftKind}
                      onValueChange={(next) => { setDraftKind(next); scheduleAutosave(); }}
                      options={[
                        { value: 'video', label: t('umedaCreation.kind.video') },
                        { value: 'article', label: t('umedaCreation.kind.article') },
                      ]}
                    />

                    {parentOptions.length > 0 && (
                      <CreationSelect
                        size="xs"
                        className="max-w-[180px]"
                        label={t('umedaCreation.templates.parentLabel')}
                        value={draftParentId}
                        onValueChange={(next) => { setDraftParentId(next); scheduleAutosave(); }}
                        options={[
                          { value: '', label: t('umedaCreation.templates.noParent') },
                          ...parentOptions.map((tpl) => ({
                            value: tpl.id,
                            label: t('umedaCreation.templates.evolveFrom', { version: tpl.version }),
                            title: `${tpl.version} · ${tpl.title}`,
                          })),
                        ]}
                      />
                    )}

                    <button
                      type="button"
                      onClick={() => setPropsOpen((v) => !v)}
                      aria-expanded={propsOpen}
                      className={cn(
                        'ml-auto inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-11 transition-colors',
                        propsOpen || hasExtraProps
                          ? 'bg-[var(--surface-chip)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                      )}
                    >
                      <SlidersHorizontal size={11} aria-hidden="true" />
                      <span>{t('umedaCreation.templates.properties')}</span>
                      {draftSeriesTitle.trim() && !propsOpen && (
                        <span className="max-w-[110px] truncate text-[var(--text-tertiary)]" title={draftSeriesTitle}>
                          · {draftSeriesTitle}
                        </span>
                      )}
                    </button>
                  </div>

                  {/* Collapsible Low-Frequency Properties (Unified Series Picker — no raw series_id input) */}
                  {propsOpen && (
                    <div className="mt-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                            {t('umedaCreation.templates.summaryLabel')}
                          </label>
                          <Input
                            size="sm"
                            value={draftSummary}
                            onChange={(v) => { setDraftSummary(v); scheduleAutosave(); }}
                            placeholder={t('umedaCreation.templates.summaryPlaceholder')}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                            {t('umedaCreation.templates.seriesLabel')}
                          </label>
                          <CreationSeriesPicker
                            size="sm"
                            seriesOptions={seriesOptions}
                            seriesId={draftSeriesId}
                            seriesTitle={draftSeriesTitle}
                            onChange={({ seriesId, seriesTitle }) => {
                              setDraftSeriesId(seriesId);
                              setDraftSeriesTitle(seriesTitle);
                              scheduleAutosave();
                            }}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                            {t('umedaCreation.templates.tagsLabel')}
                          </label>
                          <Input
                            size="sm"
                            value={draftTags}
                            onChange={(v) => { setDraftTags(v); scheduleAutosave(); }}
                            placeholder={t('umedaCreation.form.tagsPlaceholder')}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                            {t('umedaCreation.templates.codeRefsLabel')}
                          </label>
                          <Input
                            size="sm"
                            value={draftCodeRefs}
                            onChange={(v) => { setDraftCodeRefs(v); scheduleAutosave(); }}
                            placeholder={t('umedaCreation.templates.codeRefsPlaceholder')}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="my-4 border-b border-[var(--border-default)]" />

                  {draftContent.trim().length === 0 && (
                    <div className="mb-3 flex justify-end">
                      <Button size="xs" variant="secondary" compact onClick={handleInsertSkeleton}>
                        <Sparkles size={11} aria-hidden="true" />
                        {t('umedaCreation.templates.insertSkeleton')}
                      </Button>
                    </div>
                  )}

                  <div
                    className="creation-md-editor"
                    onCompositionStart={() => { composingRef.current = true; }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                      if (dirtyRef.current) autosaveRef.current?.schedule();
                    }}
                    onBlur={(event) => {
                      composingRef.current = false;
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
                </div>
              ) : (
                /* Tab 2: Dedicated Linked Works & Real-World Performance Review */
                <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-8 pb-12 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-15 font-semibold text-[var(--text-primary)]">
                        {draftVersion || selectedTemplate.version} · {draftTitle || selectedTemplate.title}
                      </h2>
                      {parentTemplate && (
                        <p className="mt-0.5 text-12 text-[var(--text-tertiary)]">
                          {t('umedaCreation.templates.deltaHint', { version: parentTemplate.version })}
                        </p>
                      )}
                    </div>

                    {attachableWorks.length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <CreationSelect
                          size="sm"
                          className="max-w-[220px]"
                          label={t('umedaCreation.templates.attachWork')}
                          value={attachWorkId}
                          onValueChange={setAttachWorkId}
                          options={[
                            { value: '', label: t('umedaCreation.templates.attachWorkPlaceholder') },
                            ...attachableWorks.map((w) => ({
                              value: w.id,
                              label: w.slug ? `${w.slug} · ${w.title}` : w.title,
                            })),
                          ]}
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          compact
                          disabled={!attachWorkId || attachingWork}
                          onClick={() => { void handleAttachExistingWork(); }}
                        >
                          {t('umedaCreation.templates.attachWork')}
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Compact KPI Summary vs Parent Version */}
                  {selectedAgg && (
                    <div className={cn('grid grid-cols-2 gap-2.5', isSelectedArticle ? 'sm:grid-cols-4' : 'sm:grid-cols-5')}>
                      {(isSelectedArticle
                        ? [
                            {
                              label: t('umedaCreation.templates.avgReads'),
                              value: formatCompactMetric(selectedAgg.avg_views),
                              delta: formatDeltaBadge(selectedAgg.avg_views, parentAgg?.avg_views ?? null, '', false),
                            },
                            {
                              label: t('umedaCreation.metrics.avgWatch'),
                              value: selectedAgg.avg_watch_sec !== null ? `${selectedAgg.avg_watch_sec}s` : '—',
                              delta: formatDeltaBadge(selectedAgg.avg_watch_sec, parentAgg?.avg_watch_sec ?? null, 's', false),
                            },
                            {
                              label: t('umedaCreation.metrics.readCompletion'),
                              value: selectedAgg.avg_completion_rate !== null ? `${selectedAgg.avg_completion_rate}%` : '—',
                              delta: formatDeltaBadge(selectedAgg.avg_completion_rate, parentAgg?.avg_completion_rate ?? null, '%', false),
                            },
                            {
                              label: t('umedaCreation.analytics.engagement'),
                              value: selectedAgg.avg_engagement_rate !== null ? `${selectedAgg.avg_engagement_rate}%` : '—',
                              delta: formatDeltaBadge(selectedAgg.avg_engagement_rate, parentAgg?.avg_engagement_rate ?? null, '%', false),
                            },
                          ]
                        : [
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
                          ]
                      ).map((kpi) => (
                        <div
                          key={kpi.label}
                          className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3.5 py-2.5"
                        >
                          <div className="text-11 text-[var(--text-tertiary)]">{kpi.label}</div>
                          <div className="mt-1 text-15 font-semibold text-[var(--text-primary)] tabular-nums">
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

                  {linkedWorks.length === 0 ? (
                    <div className="px-5 py-10 text-center text-13 text-[var(--text-secondary)]">
                      {t('umedaCreation.templates.noLinkedWorks')}
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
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
                              className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-hover-soft)]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                {w.slug && (
                                  <span className="shrink-0 text-12 font-medium text-[var(--text-tertiary)] tabular-nums">
                                    {w.slug}
                                  </span>
                                )}
                                {verPair && (
                                  <span className="shrink-0 text-11 font-medium text-[var(--text-secondary)] tabular-nums">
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
                                      {w.kind === 'article' ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews')}{' '}
                                      <strong className="font-semibold text-[var(--text-primary)]">
                                        {formatCompactMetric(snap.views)}
                                      </strong>
                                    </span>
                                    {b2 !== null && <span>2s {b2}%</span>}
                                    {c5 !== null && <span>5s {c5}%</span>}
                                    {snap.completion_rate !== null && (
                                      <span>
                                        {w.kind === 'article' ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}{' '}
                                        {snap.completion_rate}%
                                      </span>
                                    )}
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
                </div>
              )}
            </div>
          </>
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
