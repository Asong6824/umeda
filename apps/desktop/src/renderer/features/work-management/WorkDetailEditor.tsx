import { createId } from '@paralleldrive/cuid2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Circle, Flag, Link2, RotateCcw, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  WorkItem,
  WorkItemKind,
  WorkItemStatus,
  WorkItemSummary,
  WorkKnowledgeLink,
  WorkManagementRequest,
  WorkManagementResponse,
  WorkRecordSummary,
  WorkTrashedParent,
} from '@umeda/maker-shared/work-management';
import { PlaintextEditor, type PlaintextEditorHandle } from '@/components/markdown/PlaintextEditor';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { createMarkdownAutosave, normalizeBaseline } from '@/features/cc-agent/workdir-browse/lib/markdownAutosave';
import { useDelayedFlag } from '@/features/cc-agent/workdir-browse/hooks/useDelayedFlag';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { splitWorkDescription } from './description';
import { buildProjectSlotMap, workProjectPaletteSlot } from './timelineModel';
import { WORK_STATUSES } from './WorkItemForm';
import { PROJECT_SLOT_VAR } from './WorkTimelineHoverCard';
import { WorkDateTimePicker } from './WorkDateTimePicker';
import { WorkKnowledgeLinksSection } from './WorkKnowledgeLinksSection';
import './WorkMarkdownEditor.css';

const AUTOSAVE_DELAY_MS = 1200;

const STATUS_COLOR_VAR: Record<WorkItemStatus, string> = {
  todo: 'var(--work-status-todo)',
  doing: 'var(--work-status-doing)',
  done: 'var(--work-status-done)',
  blocked: 'var(--work-status-blocked)',
  cancelled: 'var(--work-status-cancelled)',
};

function engineBadgeColor(agentKind: string | undefined): string {
  const normalized = agentKind?.toLowerCase() ?? '';
  if (normalized.includes('claude') || normalized === 'cc') return 'var(--engine-badge-cc)';
  if (normalized.includes('codex')) return 'var(--engine-badge-codex)';
  if (normalized.includes('pi')) return 'var(--engine-badge-pi)';
  return 'var(--text-primary)';
}

export interface WorkDetailEditorProps {
  item: WorkItem;
  trashedParents: WorkTrashedParent[];
  catalog: Record<WorkItemKind, WorkItemSummary[]>;
  names: Map<string, string>;
  relatedProjects: WorkItemSummary[];
  relatedTasks: WorkItemSummary[];
  projectsNext: string | null;
  relatedNext: string | null;
  records: WorkRecordSummary[];
  before: number | null;
  detailLoading: boolean;
  busyIds: Set<string>;
  save(request: WorkManagementRequest): Promise<WorkManagementResponse>;
  onBack(): void;
  onTrash(value: Pick<WorkItem, 'id' | 'title' | 'revision'>): void;
  onRestore(value: Pick<WorkItem, 'id' | 'title' | 'revision'>): void;
  onPurge(value: Pick<WorkItem, 'id' | 'title'>): void;
  onDetachTrashedParent(parent: WorkTrashedParent): void;
  onRestoreTrashedParent(parent: WorkTrashedParent): void;
  onToggleTask(value: WorkItemSummary): void;
  onOpenRelated(value: Pick<WorkItemSummary, 'id' | 'kind'>): void;
  onSelectId(id: string): void;
  onMoreRelated(group?: 'task' | 'project'): void;
  onLoadRecords(): void;
  onOpenRecord(requestId: string): void;
}

/**
 * Direct Obsidian-style inline document editor for the right-hand detail pane.
 * Title, status, 2x2 metadata grid, Markdown body (live preview via CodeMirror 6),
 * progress, links, and progress timeline are all presented in a clean editorial flow.
 */
export function WorkDetailEditor({
  item,
  trashedParents,
  catalog,
  names,
  relatedProjects,
  relatedTasks,
  projectsNext,
  relatedNext,
  records,
  before,
  detailLoading,
  busyIds,
  save,
  onBack,
  onTrash,
  onRestore,
  onPurge,
  onDetachTrashedParent,
  onRestoreTrashedParent,
  onToggleTask,
  onOpenRelated,
  onSelectId,
  onMoreRelated,
  onLoadRecords,
  onOpenRecord,
}: WorkDetailEditorProps) {
  const { t } = useTranslation();
  const split = useMemo(() => splitWorkDescription(item.description), [item.description]);
  const initialBody = useMemo(() => normalizeBaseline(split.body), [split.body]);
  const maxBodyLength = Math.max(0, 8000 - split.metadataSuffix.length);
  const projectSlotMap = useMemo(() => buildProjectSlotMap(catalog.project), [catalog.project]);

  const [title, setTitle] = useState(item.title);
  const [body, setBody] = useState(initialBody);
  const [status, setStatus] = useState<WorkItemStatus>(item.status);
  const [projects, setProjects] = useState<string[]>(item.project_ids);
  const [goals, setGoals] = useState<string[]>(item.goal_ids);
  const [knowledgeLinks, setKnowledgeLinks] = useState<WorkKnowledgeLink[]>(item.knowledge_links ?? []);
  const isItemTrashed = typeof item.deleted_at === 'number' && Number.isFinite(item.deleted_at);
  const trashedParentMap = useMemo(() => new Map(trashedParents.map(parent => [parent.id, parent])), [trashedParents]);

  const [progressOpen, setProgressOpen] = useState(false);
  const [percent, setPercent] = useState(item.progress ? String(item.progress.percent) : '');
  const [progressNote, setProgressNote] = useState('');
  const [progressTime, setProgressTime] = useState(() => Date.now());
  const [progressTimeTouched, setProgressTimeTouched] = useState(false);
  const [progressError, setProgressError] = useState<'progress' | 'time' | 'note' | null>(null);

  const [linksOpen, setLinksOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [silentSaving, setSilentSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  // Delay the saving indicator so fast local SQLite autosaves (~5ms) never flash a spinner.
  const showSavingIndicator = useDelayedFlag(saving || silentSaving, 300);

  const editorRef = useRef<PlaintextEditorHandle>(null);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const lockRef = useRef(false);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<{ fingerprint: string; request: WorkManagementRequest } | null>(null);

  const expectedRevisionRef = useRef(item.revision);
  const baselineRef = useRef({
    title: item.title,
    body: initialBody,
    metadataSuffix: split.metadataSuffix,
    status: item.status,
    projectIds: item.project_ids,
    goalIds: item.goal_ids,
    progress: item.progress,
  });
  const draftRef = useRef({ title, body, status, projects, goals });
  draftRef.current = { title, body, status, projects, goals };

  const itemRef = useRef(item);
  itemRef.current = item;
  const saveRef = useRef(save);
  saveRef.current = save;

  const [baselineVersion, setBaselineVersion] = useState(0);

  // Sync external / Agent updates cleanly whenever the server revision advances past our last commit.
  useEffect(() => {
    if (item.revision <= expectedRevisionRef.current) return;
    const prev = baselineRef.current;
    const nextSplit = splitWorkDescription(item.description);
    const nextBody = normalizeBaseline(nextSplit.body);
    const hadTextDraft = draftRef.current.title.trim() !== prev.title || draftRef.current.body !== prev.body;

    expectedRevisionRef.current = item.revision;
    baselineRef.current = {
      title: item.title,
      body: nextBody,
      metadataSuffix: nextSplit.metadataSuffix,
      status: item.status,
      projectIds: item.project_ids,
      goalIds: item.goal_ids,
      progress: item.progress,
    };
    setBaselineVersion(v => v + 1);
    setStatus(item.status);
    setProjects(item.project_ids);
    setGoals(item.goal_ids);
    setKnowledgeLinks(item.knowledge_links ?? []);
    if (!progressOpen) setPercent(item.progress ? String(item.progress.percent) : '');

    if (!hadTextDraft && !lockRef.current) {
      if (draftRef.current.title !== item.title) setTitle(item.title);
      if (draftRef.current.body !== nextBody) {
        setBody(nextBody);
        editorRef.current?.setValue(nextBody);
      }
    }
  }, [item, progressOpen]);

  useLayoutEffect(() => {
    const el = titleInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  const trimmedTitle = title.trim();
  const titleEmpty = trimmedTitle.length === 0;
  const tooLong = body.length > maxBodyLength;
  const textDirty = trimmedTitle !== baselineRef.current.title || body !== baselineRef.current.body;
  void baselineVersion;

  const markJustSaved = useCallback(() => {
    setJustSaved(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => {
      savedTimerRef.current = null;
      setJustSaved(false);
    }, 2400);
  }, []);

  const executeUpdate = useCallback(async (patch: {
    title?: string;
    body?: string;
    status?: WorkItemStatus;
    project_ids?: string[];
    goal_ids?: string[];
    knowledge_links?: WorkKnowledgeLink[];
    progress?: { percent: number; basis: string } | null;
    summary?: string;
    recorded_at?: number;
    noteOnly?: boolean;
  }, options?: { silent?: boolean }): Promise<boolean> => {
    const isSilent = options?.silent === true;
    if (lockRef.current) {
      if (isSilent) return false;
      // Explicit user action (status/link/progress/manual save) waits for an in-flight silent autosave instead of dropping.
      if (inFlightRef.current) await inFlightRef.current;
      if (lockRef.current) return false;
    }
    const base = baselineRef.current;
    const currentItem = itemRef.current;
    const nextTitle = patch.title !== undefined ? patch.title.trim() : base.title;
    const nextBody = patch.body !== undefined ? patch.body : base.body;
    if (!nextTitle || nextBody.length > Math.max(0, 8000 - base.metadataSuffix.length)) return false;

    const change: Record<string, unknown> = {
      id: currentItem.id,
      expected_revision: expectedRevisionRef.current,
    };
    let changed = Boolean(patch.noteOnly);
    if (patch.title !== undefined && nextTitle !== base.title) {
      change.title = nextTitle;
      changed = true;
    }
    if (patch.body !== undefined && nextBody !== base.body) {
      change.description = nextBody + base.metadataSuffix;
      changed = true;
    }
    if (patch.status !== undefined && patch.status !== base.status) {
      change.status = patch.status;
      changed = true;
    }
    if (patch.project_ids !== undefined && JSON.stringify(patch.project_ids) !== JSON.stringify(base.projectIds)) {
      change.project_ids = patch.project_ids;
      changed = true;
    }
    if (patch.goal_ids !== undefined && JSON.stringify(patch.goal_ids) !== JSON.stringify(base.goalIds)) {
      change.goal_ids = patch.goal_ids;
      changed = true;
    }
    if (patch.knowledge_links !== undefined) {
      change.knowledge_links = patch.knowledge_links;
      changed = true;
    }
    if (patch.progress !== undefined) {
      change.progress = patch.progress;
      changed = true;
    }
    if (!changed) return true;

    const bodyReq = {
      operation: 'update' as const,
      summary: patch.summary?.trim() || t('umedaWork.updatedSummary', { title: nextTitle }),
      ...(patch.recorded_at !== undefined ? { recorded_at: patch.recorded_at } : {}),
      changes: [change as never],
    };
    const fingerprint = JSON.stringify(bodyReq);
    const request: WorkManagementRequest =
      retryRef.current?.fingerprint === fingerprint
        ? retryRef.current.request
        : { ...bodyReq, request_id: createId() };
    retryRef.current = { fingerprint, request };

    lockRef.current = true;
    if (isSilent) setSilentSaving(true);
    else setSaving(true);
    setSaveError('');
    const run = (async () => {
      try {
        let result: WorkManagementResponse;
        try {
          result = await saveRef.current(request);
        } catch (cause) {
          const code = extractIpcError(cause)?.code;
          if (code && code !== 'INTERNAL') throw cause;
          result = await saveRef.current(request);
        }
        const returnedItem = result.items?.[0];
        const nextRev = returnedItem?.revision ?? expectedRevisionRef.current + 1;
        expectedRevisionRef.current = Math.max(expectedRevisionRef.current, nextRev);
        baselineRef.current = {
          ...base,
          title: change.title !== undefined ? nextTitle : base.title,
          body: change.description !== undefined ? nextBody : base.body,
          status: change.status !== undefined ? (change.status as WorkItemStatus) : base.status,
          projectIds: change.project_ids !== undefined ? (change.project_ids as string[]) : base.projectIds,
          goalIds: change.goal_ids !== undefined ? (change.goal_ids as string[]) : base.goalIds,
          progress: returnedItem ? returnedItem.progress : (change.progress !== undefined ? (change.progress as WorkItem['progress']) : base.progress),
        };
        retryRef.current = null;
        setBaselineVersion(v => v + 1);
        const stillDirty =
          draftRef.current.title.trim() !== baselineRef.current.title ||
          draftRef.current.body !== baselineRef.current.body;
        if (stillDirty) {
          autosaveRef.current?.schedule();
        } else {
          markJustSaved();
        }
        return true;
      } catch (cause) {
        const code = extractIpcError(cause)?.code;
        setSaveError(t(code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed'));
        if (code === 'WORK_VERSION_CONFLICT') retryRef.current = null;
        return false;
      } finally {
        lockRef.current = false;
        inFlightRef.current = null;
        if (isSilent) setSilentSaving(false);
        else setSaving(false);
      }
    })();
    inFlightRef.current = run;
    return run;
  }, [markJustSaved, t]);

  const flushTextSave = useCallback(async (options?: { silent?: boolean }): Promise<boolean> => {
    const draft = draftRef.current;
    const base = baselineRef.current;
    if (draft.title.trim() === base.title && draft.body === base.body) return true;
    return executeUpdate({ title: draft.title, body: draft.body }, options);
  }, [executeUpdate]);

  const autosaveRef = useRef<ReturnType<typeof createMarkdownAutosave> | null>(null);
  if (!autosaveRef.current) {
    autosaveRef.current = createMarkdownAutosave({
      delayMs: AUTOSAVE_DELAY_MS,
      isSaving: () => lockRef.current,
      isComposing: () => editorRef.current?.isComposing() ?? false,
      save: () => { void flushTextSave({ silent: true }); },
    });
  }

  useEffect(() => {
    return () => {
      autosaveRef.current?.cancel();
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      const draft = draftRef.current;
      const base = baselineRef.current;
      if (draft.title.trim() !== base.title || draft.body !== base.body) {
        void flushTextSave({ silent: true });
      }
    };
  }, [flushTextSave]);

  const handleTitleChange = (next: string) => {
    const singleLine = next.replace(/\r?\n/g, ' ');
    if (singleLine === draftRef.current.title) return;
    setTitle(singleLine);
    draftRef.current = { ...draftRef.current, title: singleLine };
    setSaveError('');
    setJustSaved(false);
    autosaveRef.current?.schedule();
  };

  const handleBodyChange = useCallback((next: string) => {
    if (next === draftRef.current.body) return;
    setBody(next);
    draftRef.current = { ...draftRef.current, body: next };
    setSaveError('');
    setJustSaved(false);
    autosaveRef.current?.schedule();
  }, []);

  const handleStatusChange = async (next: WorkItemStatus) => {
    autosaveRef.current?.cancel();
    setStatus(next);
    draftRef.current = { ...draftRef.current, status: next };
    const ok = await executeUpdate({
      title: draftRef.current.title,
      body: draftRef.current.body,
      status: next,
    });
    if (!ok) setStatus(baselineRef.current.status);
  };

  const handleToggleLink = async (group: 'project' | 'goal', id: string, checked: boolean) => {
    autosaveRef.current?.cancel();
    const current = group === 'project' ? draftRef.current.projects : draftRef.current.goals;
    const next = checked ? [...new Set([...current, id])] : current.filter(v => v !== id);
    if (group === 'project') {
      setProjects(next);
      draftRef.current = { ...draftRef.current, projects: next };
    } else {
      setGoals(next);
      draftRef.current = { ...draftRef.current, goals: next };
    }
    const ok = await executeUpdate({
      title: draftRef.current.title,
      body: draftRef.current.body,
      ...(group === 'project' ? { project_ids: next } : { goal_ids: next }),
    });
    if (!ok) {
      setProjects(baselineRef.current.projectIds);
      setGoals(baselineRef.current.goalIds);
    }
  };

  const parsedProgressTime = progressTimeTouched && Number.isSafeInteger(progressTime) && progressTime >= 1 ? progressTime : null;
  const currentProgressAt = item.progress ? (item.progress.recorded_at ?? item.updated_at) : null;
  const isHistoricalBackfill =
    item.kind !== 'task' &&
    parsedProgressTime !== null &&
    currentProgressAt !== null &&
    parsedProgressTime < currentProgressAt;

  const openProgressEditor = () => {
    setPercent(item.progress ? String(item.progress.percent) : '');
    setProgressNote('');
    setProgressTime(Date.now());
    setProgressTimeTouched(false);
    setProgressError(null);
    setProgressOpen(open => !open);
  };

  const handleSaveProgress = async () => {
    if (progressTimeTouched && parsedProgressTime === null) {
      setProgressError('time');
      return;
    }
    const trimmedNote = progressNote.trim();
    if (item.kind === 'task') {
      if (!trimmedNote) {
        setProgressError('note');
        return;
      }
      setProgressError(null);
      autosaveRef.current?.cancel();
      const ok = await executeUpdate({
        title: draftRef.current.title,
        body: draftRef.current.body,
        summary: trimmedNote,
        recorded_at: parsedProgressTime ?? undefined,
        noteOnly: true,
      });
      if (ok) {
        setProgressOpen(false);
        setProgressNote('');
        setProgressTimeTouched(false);
        setProgressError(null);
      }
      return;
    }

    if (percent !== '') {
      const numeric = Number(percent);
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100 || !trimmedNote) {
        setProgressError('progress');
        return;
      }
    } else if ((isHistoricalBackfill || !item.progress) && !trimmedNote) {
      setProgressError('note');
      return;
    }

    setProgressError(null);
    autosaveRef.current?.cancel();
    const isNoteOnly = percent === '' && (isHistoricalBackfill || !item.progress);
    const ok = await executeUpdate({
      title: draftRef.current.title,
      body: draftRef.current.body,
      ...(isNoteOnly
        ? { noteOnly: true }
        : { progress: percent === '' ? null : { percent: Number(percent), basis: trimmedNote } }),
      summary: trimmedNote || undefined,
      recorded_at: parsedProgressTime ?? undefined,
    });
    if (ok) {
      setProgressOpen(false);
      setProgressNote('');
      setProgressTimeTouched(false);
      setProgressError(null);
    }
  };

  const handleBackClick = () => {
    autosaveRef.current?.cancel();
    void flushTextSave().finally(() => onBack());
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      autosaveRef.current?.cancel();
      void flushTextSave();
    }
  };

  const openLinkedById = (id: string) => {
    const related = (['task', 'project', 'goal'] as const)
      .flatMap(group => catalog[group])
      .find(value => value.id === id);
    if (related) onOpenRelated(related);
    else onSelectId(id);
  };

  const primaryProjectId = item.kind === 'project' ? item.id : projects[0] ?? null;
  const primaryProjectColor = primaryProjectId
    ? PROJECT_SLOT_VAR[workProjectPaletteSlot(primaryProjectId, projectSlotMap)]
    : STATUS_COLOR_VAR[status];

  return (
    <div onKeyDown={handleKeyDown} className="flex flex-col">
      {/* Header: Row 1 has fixed height (kind badge + quiet save status + right-pinned actions);
          Row 2 gives the title permanent full width so save-state transitions never reflow the title or editor. */}
      <div className="flex flex-col gap-1.5">
        <div className="flex h-8 items-center justify-between gap-2">
          <span className="inline-flex items-center rounded bg-[var(--surface-chip)] px-2 py-0.5 text-12 font-medium text-[var(--text-secondary)]">
            {t(`umedaWork.kind.${item.kind}`)}
          </span>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1.5 text-12 text-[var(--text-tertiary)]">
              {showSavingIndicator ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner size={12} />
                  {t('umedaWork.inline.saving')}
                </span>
              ) : textDirty ? (
                <Button
                  size="xs"
                  variant="secondary"
                  tone="quiet"
                  disabled={titleEmpty || tooLong}
                  onClick={() => {
                    autosaveRef.current?.cancel();
                    void flushTextSave();
                  }}
                >
                  {t('umedaWork.save')}
                </Button>
              ) : justSaved ? (
                <span>{t('umedaWork.inline.saved')}</span>
              ) : null}
            </div>
            {isItemTrashed ? (
              <>
                <Button size="sm" variant="secondary" disabled={saving} onClick={() => onRestore(item)}>
                  <RotateCcw size={13} aria-hidden="true" />
                  {t('umedaWork.trash.restore')}
                </Button>
                <Button size="sm" variant="secondary" tone="danger" disabled={saving} onClick={() => onPurge(item)}>
                  <Trash2 size={13} aria-hidden="true" />
                  {t('umedaWork.trash.purge')}
                </Button>
              </>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => onTrash(item)}
                aria-label={t('umedaWork.trash.moveToTrash')}
                title={t('umedaWork.trash.moveToTrash')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--error-fg)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={handleBackClick}
              aria-label={t('umedaWork.back')}
              title={t('umedaWork.back')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        <h2 aria-label={trimmedTitle || item.title} className="min-w-0">
          <textarea
            ref={titleInputRef}
            rows={1}
            maxLength={300}
            aria-label={t('umedaWork.name')}
            value={title}
            onChange={event => handleTitleChange(event.target.value)}
            onBlur={() => {
              autosaveRef.current?.cancel();
              void flushTextSave({ silent: true });
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className="block w-full resize-none overflow-hidden rounded-lg bg-transparent text-20 font-semibold leading-snug tracking-tight text-[var(--text-primary)] outline-none placeholder:text-[var(--text-placeholder)] focus:bg-[var(--surface-hover-soft)] focus:px-1.5 focus:-mx-1.5"
          />
        </h2>
        {titleEmpty && <p className="text-12 text-[var(--error-fg)]">{t('umedaWork.nameRequired')}</p>}
      </div>

      {saveError && (
        <div role="alert" className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-[var(--error-border)] px-3 py-2 text-12 text-[var(--error-fg)]">
          <span>{saveError}</span>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              autosaveRef.current?.cancel();
              void flushTextSave();
            }}
          >
            {t('umedaWork.retry')}
          </Button>
        </div>
      )}

      {!isItemTrashed && trashedParents.length > 0 && (
        <div role="status" className="mt-4 flex flex-col gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3.5">
          {trashedParents.map(parent => (
            <div key={parent.id} className="flex flex-col gap-2">
              <p className="text-13 leading-relaxed text-[var(--text-secondary)]">
                {t('umedaWork.trash.parentTrashedNotice', {
                  kind: t(`umedaWork.kind.${parent.kind}`),
                  title: parent.title,
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => onDetachTrashedParent(parent)}
                >
                  {item.kind === 'task'
                    ? t('umedaWork.trash.convertToStandalone')
                    : t('umedaWork.trash.detachDeletedParent')}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => onRestoreTrashedParent(parent)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  {t('umedaWork.trash.restoreParent', { kind: t(`umedaWork.kind.${parent.kind}`) })}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  tone="danger"
                  disabled={saving}
                  onClick={() => onTrash(item)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  {t('umedaWork.trash.moveToTrash')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Compact strictly-aligned 2x2 metadata grid */}
      <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-4">
        {/* Cell 1: Status */}
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-12 font-normal text-[var(--text-secondary)]">{t('umedaWork.status')}</span>
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: STATUS_COLOR_VAR[status] }}
              aria-hidden="true"
            />
            <Select
              label={t('umedaWork.status')}
              value={status}
              disabled={saving}
              onValueChange={value => { void handleStatusChange(value as WorkItemStatus); }}
              className="h-7 w-auto gap-1.5 px-2 text-12"
              options={WORK_STATUSES.map(value => ({ value, label: t(`umedaWork.state.${value}`) }))}
            />
          </div>
        </div>

        {/* Cell 2: Project (rendered wikilink without [[...]]) */}
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-12 font-normal text-[var(--text-secondary)]">{t('umedaWork.kind.project')}</span>
            {item.kind === 'task' && (
              <button
                type="button"
                aria-expanded={linksOpen}
                onClick={() => setLinksOpen(open => !open)}
                className="text-11 font-medium text-[var(--accent-emphasis)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                {t('umedaWork.inline.manageLinks')}
              </button>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {item.kind === 'task' ? (
              projects.length > 0 ? (
                projects.map(id => {
                  const color = PROJECT_SLOT_VAR[workProjectPaletteSlot(id, projectSlotMap)];
                  const trashed = trashedParentMap.get(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => openLinkedById(id)}
                      className={cn(
                        'inline-flex min-w-0 items-center gap-1 text-13 font-medium focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                        trashed
                          ? 'text-[var(--text-tertiary)] line-through'
                          : 'text-[var(--msg-link)] underline decoration-[var(--msg-link)]/40 underline-offset-2 hover:text-[var(--accent-emphasis)]',
                      )}
                    >
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                      <Link2 size={12} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{trashed?.title ?? names.get(id) ?? t('umedaWork.openRelated')}</span>
                    </button>
                  );
                })
              ) : (
                <span className="text-13 text-[var(--text-tertiary)]">—</span>
              )
            ) : item.kind === 'project' ? (
              <span className="inline-flex min-w-0 items-center gap-1.5 text-13 font-medium text-[var(--text-primary)]">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: primaryProjectColor }} aria-hidden="true" />
                <span className="truncate">{trimmedTitle || item.title}</span>
              </span>
            ) : (
              <span className="font-mono text-13 tabular-nums text-[var(--text-secondary)]">
                {relatedProjects.length > 0 ? relatedProjects.length : '—'}
              </span>
            )}
          </div>
        </div>

        {/* Cell 3: Goal (rendered wikilink without [[...]]) */}
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-12 font-normal text-[var(--text-secondary)]">{t('umedaWork.kind.goal')}</span>
            {item.kind === 'project' && (
              <button
                type="button"
                aria-expanded={linksOpen}
                onClick={() => setLinksOpen(open => !open)}
                className="text-11 font-medium text-[var(--accent-emphasis)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                {t('umedaWork.inline.manageLinks')}
              </button>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {item.kind !== 'goal' ? (
              goals.length > 0 ? (
                goals.map(id => {
                  const trashed = trashedParentMap.get(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => openLinkedById(id)}
                      className={cn(
                        'inline-flex min-w-0 items-center gap-1 text-13 font-medium focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                        trashed
                          ? 'text-[var(--text-tertiary)] line-through'
                          : 'text-[var(--msg-link)] underline decoration-[var(--msg-link)]/40 underline-offset-2 hover:text-[var(--accent-emphasis)]',
                      )}
                    >
                      <Link2 size={12} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{trashed?.title ?? names.get(id) ?? t('umedaWork.openRelated')}</span>
                    </button>
                  );
                })
              ) : (
                <span className="text-13 text-[var(--text-tertiary)]">—</span>
              )
            ) : (
              <span className="inline-flex min-w-0 items-center gap-1.5 text-13 font-medium text-[var(--text-primary)]">
                <Flag size={13} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                <span className="truncate">{trimmedTitle || item.title}</span>
              </span>
            )}
          </div>
        </div>

        {/* Cell 4: Progress with thin 4px bar */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-12 font-normal text-[var(--text-secondary)]">{t('umedaWork.progress')}</span>
            <div className="flex items-center gap-2">
              {item.progress && (
                <span className="font-mono text-12 font-medium tabular-nums text-[var(--text-primary)]">
                  {item.progress.percent}%
                </span>
              )}
              {item.kind !== 'task' && !isItemTrashed && (
                <button
                  type="button"
                  onClick={openProgressEditor}
                  className="text-12 font-medium text-[var(--accent-emphasis)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                >
                  {item.progress ? t('umedaWork.inline.updateProgress') : t('umedaWork.inline.setProgress')}
                </button>
              )}
            </div>
          </div>
          {item.progress ? (
            <progress
              className="h-1 w-full appearance-none overflow-hidden rounded-full bg-[var(--surface-chip)] [&::-webkit-progress-bar]:bg-[var(--surface-chip)] [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-[var(--work-project-1)] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-[var(--work-project-1)]"
              value={item.progress.percent}
              max={100}
              aria-label={`${t('umedaWork.progress')} ${item.progress.percent}%`}
            />
          ) : (
            <div className="h-1 w-full rounded-full bg-[var(--surface-chip)]" aria-hidden="true" />
          )}
        </div>
      </div>

      {item.progress?.basis && !progressOpen && (
        <p className="mt-2.5 whitespace-pre-wrap text-12 leading-relaxed text-[var(--text-secondary)]">
          {item.progress.basis}
        </p>
      )}

      {/* Inline link manager */}
      {linksOpen && item.kind !== 'goal' && (
        <div className="mt-3 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3.5 text-13">
          {(item.kind === 'task' ? (['project', 'goal'] as const) : (['goal'] as const)).map(group => (
            <fieldset key={group} className="flex flex-col gap-1.5">
              <legend className="mb-1 text-12 font-medium text-[var(--text-secondary)]">
                {t(`umedaWork.kind.${group}`)}
              </legend>
              {catalog[group].length === 0 && (
                <p className="text-12 text-[var(--text-tertiary)]">{t('umedaWork.noRelated')}</p>
              )}
              {catalog[group].map(value => (
                <label key={value.id} className="flex min-h-7 cursor-pointer items-center gap-2 text-12 text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={(group === 'project' ? projects : goals).includes(value.id)}
                    disabled={saving}
                    className="accent-[var(--accent-emphasis)]"
                    onChange={event => {
                      void handleToggleLink(group, value.id, event.target.checked);
                    }}
                  />
                  <span>{value.title}</span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      )}

      {/* Inline progress editor */}
      {progressOpen && item.kind !== 'task' && (
        <div className="mt-3 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3.5">
          <FormField
            label={t('umedaWork.progressTime')}
            hint={isHistoricalBackfill ? t('umedaWork.backfillHint') : t('umedaWork.progressTimeHint')}
            error={progressError === 'time' ? t('umedaWork.progressTimeInvalid') : undefined}
          >
            {control => (
              <WorkDateTimePicker
                {...control}
                value={progressTime}
                touched={progressTimeTouched}
                disabled={saving}
                onChange={next => {
                  setProgressTime(next);
                  setProgressTimeTouched(true);
                  if (progressError === 'time') setProgressError(null);
                }}
                onResetNow={() => {
                  setProgressTime(Date.now());
                  setProgressTimeTouched(false);
                  if (progressError === 'time') setProgressError(null);
                }}
              />
            )}
          </FormField>
          <FormField
            label={t('umedaWork.progress')}
            hint={t('umedaWork.progressHint')}
            error={progressError === 'progress' ? t('umedaWork.progressRequired') : undefined}
          >
            {control => (
              <Input
                {...control}
                type="number"
                min={0}
                max={100}
                size="sm"
                value={percent}
                onChange={value => {
                  setPercent(value);
                  if (progressError === 'progress') setProgressError(null);
                }}
                disabled={saving}
              />
            )}
          </FormField>
          <FormField
            label={t('umedaWork.note')}
            error={progressError === 'note' ? t('umedaWork.progressNoteRequired') : undefined}
          >
            {control => (
              <Textarea
                {...control}
                value={progressNote}
                onChange={value => {
                  setProgressNote(value);
                  if (progressError === 'note' || progressError === 'progress') setProgressError(null);
                }}
                maxLength={2000}
                rows={2}
                disabled={saving}
              />
            )}
          </FormField>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => {
                setProgressOpen(false);
                setProgressTimeTouched(false);
                setProgressError(null);
              }}
            >
              {t('umedaWork.cancel')}
            </Button>
            <Button size="sm" loading={saving} onClick={() => { void handleSaveProgress(); }}>
              {t('umedaWork.save')}
            </Button>
          </div>
        </div>
      )}

      {/* Embedded Obsidian Live Preview Markdown body (no dashed box, no floating selection toolbar) */}
      <div
        className="work-md-editor relative mt-5 border-t border-[var(--border-default)] pt-5"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            autosaveRef.current?.cancel();
            void flushTextSave({ silent: true });
          }
        }}
      >
        {body.length === 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-5 text-14 text-[var(--text-placeholder)]"
          >
            {t('umedaWork.inline.descriptionPlaceholder')}
          </span>
        )}
        <PlaintextEditor
          ref={editorRef}
          initialValue={initialBody}
          language="markdown"
          onChange={handleBodyChange}
          className="overflow-visible"
        />
        {tooLong && (
          <p role="alert" className="mt-2 text-12 text-[var(--error-fg)]">
            {t('umedaWork.inline.tooLong')}
          </p>
        )}
      </div>

      {/* Related Projects */}
      {relatedProjects.length > 0 && (
        <section className="mt-6 border-t border-[var(--border-default)] pt-5">
          <h3 className="mb-2.5 text-13 font-semibold text-[var(--text-primary)]">{t('umedaWork.relatedProjects')}</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {relatedProjects.map(value => {
              const color = PROJECT_SLOT_VAR[workProjectPaletteSlot(value.id, projectSlotMap)];
              return (
                <button
                  key={value.id}
                  type="button"
                  aria-label={value.title}
                  onClick={() => onOpenRelated(value)}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] px-3 py-2 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                    <span className="truncate text-12 font-medium text-[var(--text-primary)]">{value.title}</span>
                  </span>
                  <span className="shrink-0 text-11 text-[var(--text-secondary)]" aria-hidden="true">
                    {t('umedaWork.kind.project')}
                  </span>
                </button>
              );
            })}
          </div>
          {projectsNext && (
            <Button variant="secondary" size="sm" loading={detailLoading} className="mt-3" onClick={() => onMoreRelated('project')}>
              {t('umedaWork.more')}
            </Button>
          )}
        </section>
      )}

      {/* Related Tasks */}
      {item.kind !== 'task' && (
        <section className="mt-6 border-t border-[var(--border-default)] pt-5">
          <h3 className="mb-2.5 text-13 font-semibold text-[var(--text-primary)]">{t('umedaWork.relatedTasks')}</h3>
          {relatedTasks.length === 0 ? (
            <p className="text-13 text-[var(--text-tertiary)]">{t('umedaWork.noRelatedTasks')}</p>
          ) : (
            <ul className="divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated-soft)]">
              {relatedTasks.map(value => (
                <li key={value.id} className="flex items-center gap-1.5 px-2 py-1">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={value.status === 'done'}
                    aria-label={t(value.status === 'done' ? 'umedaWork.reopen' : 'umedaWork.complete', { title: value.title })}
                    disabled={busyIds.has(value.id)}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-chip)] hover:text-[var(--accent-emphasis)]"
                    onClick={() => onToggleTask(value)}
                  >
                    {value.status === 'done' ? <Check size={15} /> : <Circle size={15} />}
                  </button>
                  <button
                    type="button"
                    className="min-h-8 min-w-0 flex-1 truncate rounded-lg text-left text-13 text-[var(--text-primary)] hover:underline"
                    onClick={() => onOpenRelated(value)}
                  >
                    {value.title}
                  </button>
                  <span
                    className="shrink-0 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 font-medium"
                    style={{ color: STATUS_COLOR_VAR[value.status] }}
                  >
                    {t(`umedaWork.state.${value.status}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {relatedNext && (
            <Button variant="secondary" size="sm" loading={detailLoading} className="mt-3" onClick={() => onMoreRelated()}>
              {t('umedaWork.more')}
            </Button>
          )}
        </section>
      )}

      {/* Cross-boundary links to KOS & Bookshelf materials */}
      <WorkKnowledgeLinksSection
        links={knowledgeLinks}
        disabled={saving || isItemTrashed}
        onChange={async next => {
          setKnowledgeLinks(next);
          const ok = await executeUpdate({
            knowledge_links: next,
            summary: t('umedaWork.knowledgeLinks.linkedSummary', { title: baselineRef.current.title }),
          });
          if (!ok) setKnowledgeLinks(itemRef.current.knowledge_links ?? []);
        }}
      />

      {/* Progress Timeline (hollow ○ = User, solid ● = Agent + engine badge) */}
      <section className="mt-6 border-t border-[var(--border-default)] pt-5 [overflow-anchor:none]" aria-label={t('umedaWork.history')}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-13 font-semibold text-[var(--text-primary)]">{t('umedaWork.history')}</h3>
            {item.kind === 'task' && !isItemTrashed && (
              <button
                type="button"
                onClick={openProgressEditor}
                className="text-12 font-medium text-[var(--accent-emphasis)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                {t('umedaWork.inline.logProgress')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 text-11 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 shrink-0 rounded-full border border-[var(--text-primary)] bg-[var(--surface-elevated)]"
                aria-hidden="true"
              />
              <span>{t('umedaWork.byYou')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[var(--text-primary)]"
                aria-hidden="true"
              />
              <span>{t('umedaWork.byAgent')}</span>
            </span>
          </div>
        </div>

        {progressOpen && item.kind === 'task' && (
          <div className="mt-3 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3.5">
            <FormField
              label={t('umedaWork.progressTime')}
              hint={t('umedaWork.progressTimeHint')}
              error={progressError === 'time' ? t('umedaWork.progressTimeInvalid') : undefined}
            >
              {control => (
                <WorkDateTimePicker
                  {...control}
                  value={progressTime}
                  touched={progressTimeTouched}
                  disabled={saving}
                  onChange={next => {
                    setProgressTime(next);
                    setProgressTimeTouched(true);
                    if (progressError === 'time') setProgressError(null);
                  }}
                  onResetNow={() => {
                    setProgressTime(Date.now());
                    setProgressTimeTouched(false);
                    if (progressError === 'time') setProgressError(null);
                  }}
                />
              )}
            </FormField>
            <FormField
              label={t('umedaWork.note')}
              error={progressError === 'note' ? t('umedaWork.progressNoteRequired') : undefined}
            >
              {control => (
                <Textarea
                  {...control}
                  value={progressNote}
                  onChange={value => {
                    setProgressNote(value);
                    if (progressError === 'note') setProgressError(null);
                  }}
                  maxLength={4000}
                  rows={2}
                  disabled={saving}
                />
              )}
            </FormField>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => {
                  setProgressOpen(false);
                  setProgressTimeTouched(false);
                  setProgressError(null);
                }}
              >
                {t('umedaWork.cancel')}
              </Button>
              <Button size="sm" loading={saving} onClick={() => { void handleSaveProgress(); }}>
                {t('umedaWork.save')}
              </Button>
            </div>
          </div>
        )}

        {records.length === 0 ? (
          <p className="mt-3 text-13 text-[var(--text-tertiary)]">{t('umedaWork.noHistory')}</p>
        ) : (
          <ol className="ml-1.5 mt-4 space-y-4 border-l border-[var(--border-default)] pl-5">
            {records.map(record => {
              const isUser = record.actor.kind === 'user';
              const agentKind = !isUser && 'agent_kind' in record.actor ? record.actor.agent_kind : undefined;
              const actorLabel = isUser ? t('umedaWork.byYou') : (agentKind || t('umedaWork.byAgent'));
              const displayTime = record.recorded_at ?? record.created_at;
              return (
                <li key={record.request_id} className="relative flex flex-col gap-1">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute -left-[25px] top-1.5 h-2 w-2 rounded-full',
                      isUser
                        ? 'border border-[var(--text-primary)] bg-[var(--surface-elevated)]'
                        : 'bg-[var(--text-primary)]',
                    )}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-12 tabular-nums text-[var(--text-secondary)]">
                      {new Date(displayTime).toLocaleString()}
                    </span>
                    <span
                      className="inline-flex items-center rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 font-medium"
                      style={{ color: isUser ? 'var(--text-secondary)' : engineBadgeColor(agentKind) }}
                    >
                      {actorLabel}
                    </span>
                    {record.progress && (
                      <span className="inline-flex items-center rounded bg-[var(--surface-chip)] px-1.5 py-0.5 font-mono text-11 font-medium tabular-nums text-[var(--text-primary)]">
                        {record.progress.percent}%
                      </span>
                    )}
                    {typeof record.recorded_at === 'number' && (
                      <span className="inline-flex items-center rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 text-[var(--text-secondary)]">
                        {t('umedaWork.backfilledBadge')}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="group flex min-h-7 w-full items-start justify-between gap-2 rounded-lg text-left text-13 leading-relaxed text-[var(--text-primary)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                    onClick={() => onOpenRecord(record.request_id)}
                  >
                    <span className="whitespace-pre-wrap break-words">
                      {record.operation === 'create'
                        ? t('umedaWork.createdSummary', { title: record.created_title })
                        : record.summary}
                    </span>
                    <ChevronRight size={14} className="mt-1 shrink-0 text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)]" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {before && (
          <Button variant="secondary" size="sm" className="mt-4" loading={detailLoading} onClick={onLoadRecords}>
            {t('umedaWork.more')}
          </Button>
        )}
      </section>
    </div>
  );
}
