import { createId } from '@paralleldrive/cuid2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Circle, Flag, Folder, Link2, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  WorkItem,
  WorkItemKind,
  WorkItemStatus,
  WorkItemSummary,
  WorkManagementRequest,
  WorkManagementResponse,
  WorkRecordSummary,
} from '@cindy/maker-shared/work-management';
import { PlaintextEditor, type PlaintextEditorHandle } from '@/components/markdown/PlaintextEditor';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { createMarkdownAutosave, normalizeBaseline } from '@/features/cc-agent/workdir-browse/lib/markdownAutosave';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { splitWorkDescription } from './description';
import { WORK_STATUSES } from './WorkItemForm';
import './WorkMarkdownEditor.css';

const AUTOSAVE_DELAY_MS = 1200;

export interface WorkDetailEditorProps {
  item: WorkItem;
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
  onToggleTask(value: WorkItemSummary): void;
  onOpenRelated(value: Pick<WorkItemSummary, 'id' | 'kind'>): void;
  onSelectId(id: string): void;
  onMoreRelated(group?: 'task' | 'project'): void;
  onLoadRecords(): void;
  onOpenRecord(requestId: string): void;
}

/**
 * Direct Obsidian-style inline document editor for the right-hand detail pane.
 * Title, status, Markdown body (live preview via CodeMirror 6), progress, and links
 * are all editable in place without switching to a modal or separate form view.
 */
export function WorkDetailEditor({
  item,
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

  const [title, setTitle] = useState(item.title);
  const [body, setBody] = useState(initialBody);
  const [status, setStatus] = useState<WorkItemStatus>(item.status);
  const [projects, setProjects] = useState<string[]>(item.project_ids);
  const [goals, setGoals] = useState<string[]>(item.goal_ids);

  const [progressOpen, setProgressOpen] = useState(false);
  const [percent, setPercent] = useState(item.progress ? String(item.progress.percent) : '');
  const [progressNote, setProgressNote] = useState('');
  const [progressError, setProgressError] = useState(false);

  const [linksOpen, setLinksOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [saveError, setSaveError] = useState('');

  const editorRef = useRef<PlaintextEditorHandle>(null);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const lockRef = useRef(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<{ fingerprint: string; request: WorkManagementRequest } | null>(null);

  // Latest committed baseline & revision (updated immediately from save response to prevent false conflicts).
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
    if (!progressOpen) setPercent(item.progress ? String(item.progress.percent) : '');

    if (!hadTextDraft) {
      setTitle(item.title);
      setBody(nextBody);
      editorRef.current?.setValue(nextBody);
    }
  }, [item, progressOpen]);

  // Auto-size the borderless title textarea to fit wrapped lines cleanly like an <h2>.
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
  // Consume baselineVersion so dirty re-evaluates immediately after commit.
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
    progress?: { percent: number; basis: string } | null;
    summary?: string;
  }): Promise<boolean> => {
    if (lockRef.current) return false;
    const base = baselineRef.current;
    const currentItem = itemRef.current;
    const nextTitle = patch.title !== undefined ? patch.title.trim() : base.title;
    const nextBody = patch.body !== undefined ? patch.body : base.body;
    if (!nextTitle || nextBody.length > Math.max(0, 8000 - base.metadataSuffix.length)) return false;

    const change: Record<string, unknown> = {
      id: currentItem.id,
      expected_revision: expectedRevisionRef.current,
    };
    let changed = false;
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
    if (patch.progress !== undefined) {
      change.progress = patch.progress;
      changed = true;
    }
    if (!changed) return true;

    const bodyReq = {
      operation: 'update' as const,
      summary: patch.summary?.trim() || t('umedaWork.updatedSummary', { title: nextTitle }),
      changes: [change as never],
    };
    const fingerprint = JSON.stringify(bodyReq);
    const request: WorkManagementRequest =
      retryRef.current?.fingerprint === fingerprint
        ? retryRef.current.request
        : { ...bodyReq, request_id: createId() };
    retryRef.current = { fingerprint, request };

    lockRef.current = true;
    setSaving(true);
    setSaveError('');
    try {
      let result: WorkManagementResponse;
      try {
        result = await saveRef.current(request);
      } catch (cause) {
        const code = extractIpcError(cause)?.code;
        if (code && code !== 'INTERNAL') throw cause;
        result = await saveRef.current(request);
      }
      const nextRev = result.items?.[0]?.revision ?? expectedRevisionRef.current + 1;
      expectedRevisionRef.current = Math.max(expectedRevisionRef.current, nextRev);
      baselineRef.current = {
        ...base,
        title: change.title !== undefined ? nextTitle : base.title,
        body: change.description !== undefined ? nextBody : base.body,
        status: change.status !== undefined ? (change.status as WorkItemStatus) : base.status,
        projectIds: change.project_ids !== undefined ? (change.project_ids as string[]) : base.projectIds,
        goalIds: change.goal_ids !== undefined ? (change.goal_ids as string[]) : base.goalIds,
        progress: change.progress !== undefined ? (change.progress as WorkItem['progress']) : base.progress,
      };
      retryRef.current = null;
      setBaselineVersion(v => v + 1);
      markJustSaved();
      return true;
    } catch (cause) {
      const code = extractIpcError(cause)?.code;
      setSaveError(t(code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed'));
      if (code === 'WORK_VERSION_CONFLICT') retryRef.current = null;
      return false;
    } finally {
      lockRef.current = false;
      setSaving(false);
    }
  }, [markJustSaved, t]);

  const flushTextSave = useCallback(async (): Promise<boolean> => {
    const draft = draftRef.current;
    const base = baselineRef.current;
    if (draft.title.trim() === base.title && draft.body === base.body) return true;
    return executeUpdate({ title: draft.title, body: draft.body });
  }, [executeUpdate]);

  const autosaveRef = useRef<ReturnType<typeof createMarkdownAutosave> | null>(null);
  if (!autosaveRef.current) {
    autosaveRef.current = createMarkdownAutosave({
      delayMs: AUTOSAVE_DELAY_MS,
      isSaving: () => lockRef.current,
      save: () => { void flushTextSave(); },
    });
  }

  // Flush any pending unsaved text edits cleanly on unmount (e.g. clicking another item).
  useEffect(() => {
    return () => {
      autosaveRef.current?.cancel();
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      const draft = draftRef.current;
      const base = baselineRef.current;
      if (draft.title.trim() !== base.title || draft.body !== base.body) {
        void flushTextSave();
      }
    };
  }, [flushTextSave]);

  const handleTitleChange = (next: string) => {
    const singleLine = next.replace(/\r?\n/g, ' ');
    setTitle(singleLine);
    draftRef.current = { ...draftRef.current, title: singleLine };
    setSaveError('');
    setJustSaved(false);
    autosaveRef.current?.schedule();
  };

  const handleBodyChange = useCallback((next: string) => {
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

  const handleSaveProgress = async () => {
    const invalid =
      percent !== '' &&
      (!Number.isFinite(Number(percent)) || Number(percent) < 0 || Number(percent) > 100 || !progressNote.trim());
    setProgressError(invalid);
    if (invalid) return;
    autosaveRef.current?.cancel();
    const ok = await executeUpdate({
      title: draftRef.current.title,
      body: draftRef.current.body,
      progress: percent === '' ? null : { percent: Number(percent), basis: progressNote.trim() },
      summary: progressNote.trim() || undefined,
    });
    if (ok) {
      setProgressOpen(false);
      setProgressNote('');
      setProgressError(false);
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

  const linkedIds = [...projects, ...goals];

  return (
    <div onKeyDown={handleKeyDown}>
      {/* Top bar: Back + unobtrusive live save state (no separate Edit modal trigger) */}
      <div className="mb-5 flex items-center justify-between gap-2">
        <Button variant="secondary" onClick={handleBackClick}>
          <ArrowLeft size={14} />
          {t('umedaWork.back')}
        </Button>
        <div className="flex items-center gap-2 text-xs text-[var(--text-tertiary)]">
          {saving ? (
            <span className="inline-flex items-center gap-1.5">
              <Spinner size={12} />
              {t('umedaWork.inline.saving')}
            </span>
          ) : textDirty ? (
            <>
              <span>{t('umedaWork.inline.unsaved')}</span>
              <Button
                size="sm"
                disabled={titleEmpty || tooLong}
                onClick={() => {
                  autosaveRef.current?.cancel();
                  void flushTextSave();
                }}
              >
                {t('umedaWork.save')}
              </Button>
            </>
          ) : justSaved ? (
            <span>{t('umedaWork.inline.saved')}</span>
          ) : null}
        </div>
      </div>

      {saveError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-[var(--error-border)] px-3 py-2 text-xs text-[var(--error-fg)]">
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

      {/* Directly editable title */}
      <div className="flex items-start gap-2.5">
        {item.kind === 'project' ? (
          <Folder size={20} className="mt-1 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
        ) : item.kind === 'goal' ? (
          <Flag size={20} className="mt-1 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
        ) : null}
        <h2 aria-label={trimmedTitle || item.title} className="min-w-0 flex-1">
          <textarea
            ref={titleInputRef}
            rows={1}
            maxLength={300}
            aria-label={t('umedaWork.name')}
            value={title}
            onChange={event => handleTitleChange(event.target.value)}
            onBlur={() => {
              autosaveRef.current?.cancel();
              void flushTextSave();
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className="block w-full resize-none overflow-hidden rounded-md bg-transparent text-xl font-medium leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-placeholder)] focus:bg-[var(--surface-hover-soft)] focus:px-1.5 focus:-mx-1.5"
          />
        </h2>
      </div>
      {titleEmpty && <p className="mt-1 text-xs text-[var(--error-fg)]">{t('umedaWork.nameRequired')}</p>}

      {/* Inline status + optional progress trigger */}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Select
          label={t('umedaWork.status')}
          value={status}
          disabled={saving}
          onValueChange={value => { void handleStatusChange(value as WorkItemStatus); }}
          className="h-7 w-auto gap-1.5 px-2.5 text-xs"
          options={WORK_STATUSES.map(value => ({ value, label: t(`umedaWork.state.${value}`) }))}
        />
        {item.kind !== 'task' && (
          <Button
            variant="secondary"
            size="sm"
            compact
            onClick={() => {
              setPercent(item.progress ? String(item.progress.percent) : '');
              setProgressNote('');
              setProgressError(false);
              setProgressOpen(open => !open);
            }}
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            {item.progress ? t('umedaWork.inline.updateProgress') : t('umedaWork.inline.setProgress')}
          </Button>
        )}
      </div>

      {/* Progress readout & inline editor for projects/goals */}
      {item.progress && !progressOpen && (
        <div className="mt-4">
          <div className="mb-1.5 flex justify-between text-xs text-[var(--text-secondary)]">
            <span>{t('umedaWork.progress')}</span>
            <span className="tabular-nums">{item.progress.percent}%</span>
          </div>
          <progress
            className="h-2 w-full appearance-none overflow-hidden rounded-full bg-[var(--surface-chip)] [&::-webkit-progress-bar]:bg-[var(--surface-chip)] [&::-webkit-progress-value]:bg-[var(--text-primary)] [&::-moz-progress-bar]:bg-[var(--text-primary)]"
            value={item.progress.percent}
            max={100}
            aria-label={t('umedaWork.progress')}
          />
          <p className="mt-1.5 whitespace-pre-wrap text-xs text-[var(--text-secondary)]">{item.progress.basis}</p>
        </div>
      )}

      {progressOpen && item.kind !== 'task' && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3.5">
          <FormField
            label={t('umedaWork.progress')}
            hint={t('umedaWork.progressHint')}
            error={progressError ? t('umedaWork.progressRequired') : undefined}
          >
            {control => (
              <Input
                {...control}
                type="number"
                min={0}
                max={100}
                size="sm"
                value={percent}
                onChange={setPercent}
                disabled={saving}
              />
            )}
          </FormField>
          <FormField label={t('umedaWork.note')}>
            {control => (
              <Textarea
                {...control}
                value={progressNote}
                onChange={setProgressNote}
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
                setProgressError(false);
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

      {/* Embedded Obsidian-style live-preview Markdown editor */}
      <div
        className="work-md-editor relative mt-5"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            autosaveRef.current?.cancel();
            void flushTextSave();
          }
        }}
      >
        {body.length === 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 text-sm text-[var(--text-placeholder)]"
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
          <p role="alert" className="mt-2 text-xs text-[var(--error-fg)]">
            {t('umedaWork.inline.tooLong')}
          </p>
        )}
      </div>

      {/* Linked projects & goals + inline link manager */}
      {(linkedIds.length > 0 || item.kind !== 'goal') && (
        <div className="mt-5">
          <div className="flex flex-wrap items-center gap-2">
            {linkedIds.map(id => (
              <Button
                key={id}
                variant="secondary"
                size="sm"
                onClick={() => {
                  const related = (['task', 'project', 'goal'] as const)
                    .flatMap(group => catalog[group])
                    .find(value => value.id === id);
                  if (related) onOpenRelated(related);
                  else onSelectId(id);
                }}
              >
                {names.get(id) ?? t('umedaWork.openRelated')}
              </Button>
            ))}
            {item.kind !== 'goal' && (
              <Button
                variant="secondary"
                tone="quiet"
                size="sm"
                compact
                aria-expanded={linksOpen}
                onClick={() => setLinksOpen(open => !open)}
              >
                <Link2 size={13} aria-hidden="true" />
                {t('umedaWork.inline.manageLinks')}
              </Button>
            )}
          </div>
          {linksOpen && item.kind !== 'goal' && (
            <div className="mt-3 flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3 text-sm">
              {(item.kind === 'task' ? (['project', 'goal'] as const) : (['goal'] as const)).map(group => (
                <fieldset key={group} className="flex flex-col gap-1.5">
                  <legend className="mb-1 text-xs font-medium text-[var(--text-secondary)]">
                    {t(`umedaWork.kind.${group}`)}
                  </legend>
                  {catalog[group].length === 0 && (
                    <p className="text-xs text-[var(--text-tertiary)]">{t('umedaWork.noRelated')}</p>
                  )}
                  {catalog[group].map(value => (
                    <label key={value.id} className="flex min-h-7 cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={(group === 'project' ? projects : goals).includes(value.id)}
                        disabled={saving}
                        className="accent-[var(--text-primary)]"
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
        </div>
      )}

      {relatedProjects.length > 0 && (
        <section className="mt-6">
          <h3 className="mb-2 text-sm font-medium">{t('umedaWork.relatedProjects')}</h3>
          <div className="flex flex-wrap gap-2">
            {relatedProjects.map(value => (
              <Button key={value.id} variant="secondary" onClick={() => onOpenRelated(value)}>
                {value.title}
              </Button>
            ))}
          </div>
          {projectsNext && (
            <Button variant="secondary" loading={detailLoading} className="mt-3" onClick={() => onMoreRelated('project')}>
              {t('umedaWork.more')}
            </Button>
          )}
        </section>
      )}

      {item.kind !== 'task' && (
        <section className="mt-6">
          <h3 className="mb-2 text-sm font-medium">{t('umedaWork.relatedTasks')}</h3>
          {relatedTasks.length === 0 ? (
            <p className="text-sm text-[var(--text-tertiary)]">{t('umedaWork.noRelatedTasks')}</p>
          ) : (
            <ul className="space-y-1">
              {relatedTasks.map(value => (
                <li key={value.id} className="flex items-center gap-2">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={value.status === 'done'}
                    aria-label={t(value.status === 'done' ? 'umedaWork.reopen' : 'umedaWork.complete', { title: value.title })}
                    disabled={busyIds.has(value.id)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-chip)]"
                    onClick={() => onToggleTask(value)}
                  >
                    {value.status === 'done' ? <Check size={16} /> : <Circle size={16} />}
                  </button>
                  <button
                    type="button"
                    className="min-h-8 flex-1 rounded-lg text-left text-sm hover:underline"
                    onClick={() => onOpenRelated(value)}
                  >
                    {value.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {relatedNext && (
            <Button variant="secondary" loading={detailLoading} className="mt-3" onClick={() => onMoreRelated()}>
              {t('umedaWork.more')}
            </Button>
          )}
        </section>
      )}

      <section className="mt-8 border-t border-[var(--border-default)] pt-5" aria-label={t('umedaWork.history')}>
        <h3 className="text-sm font-medium">{t('umedaWork.history')}</h3>
        {records.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-tertiary)]">{t('umedaWork.noHistory')}</p>
        ) : (
          <ol className="mt-4 space-y-5">
            {records.map(record => (
              <li key={record.request_id}>
                <button
                  type="button"
                  className="group flex min-h-8 w-full items-start justify-between gap-3 rounded-lg py-1 text-left text-sm leading-relaxed hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                  onClick={() => onOpenRecord(record.request_id)}
                >
                  <span className="whitespace-pre-wrap break-words">
                    {record.operation === 'create'
                      ? t('umedaWork.createdSummary', { title: record.created_title })
                      : record.summary}
                  </span>
                  <ChevronRight size={15} className="mt-1 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                </button>
                <p className="mt-1 text-xs text-[var(--text-tertiary)]">
                  {new Date(record.created_at).toLocaleString()} ·{' '}
                  {record.actor.kind === 'user'
                    ? t('umedaWork.byYou')
                    : 'agent_kind' in record.actor
                      ? record.actor.agent_kind
                      : t('umedaWork.byAgent')}
                </p>
              </li>
            ))}
          </ol>
        )}
        {before && (
          <Button variant="secondary" className="mt-4" loading={detailLoading} onClick={onLoadRecords}>
            {t('umedaWork.more')}
          </Button>
        )}
      </section>
    </div>
  );
}
