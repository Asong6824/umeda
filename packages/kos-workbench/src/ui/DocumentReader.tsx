import { useEffect, useRef, useState } from 'react';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel as WorkbenchStore } from '../library/model';
import { displayTitle, EDIT_MAX_BYTES, parseMetadata, parseWikilinkTarget, patchMarkdown, resolveReference, splitMarkdown } from '../documents';
import type { ReaderAdapterHandle, ReaderAdapterState, ReaderAnnotation, ReaderAnnotationColor, ReaderSelection } from '../reader/model';
import { MarkdownReaderAdapter } from '../reader/adapters/markdown-adapter';
import { loadReaders } from '../reader/load';
import { TASK_STATUSES, PROJECT_STATUSES, GOAL_STATUSES, SOURCE_STATUSES, KNOWLEDGE_STATUSES } from '../core/model';
import { t, stateLabel, readingPositionLabel } from '../messages';
import { uniqueId, beforeLeave, flushBeforeLeave } from '../host';
import { useModalDialog } from './useModalDialog';
import { Icon } from './Icons';
import { mergeReadingStates, type ReadingState } from '../reader/state';
import { readerIdentity, restoreReaderContext } from '../reader/identity';
import { CardRepository } from '../cards/repository';
import { needsReview, resolveCard } from '../cards/model';
import { prepareReadingAiAction, type CardAiReceipt } from '../cards/actions';
import { ReviewChanges } from './ReviewChanges';
import { ResourceNoteView } from './ResourceNoteView';
import { LiveMarkdownEditor, stripWikiBrackets } from './LiveMarkdownEditor';
import { findResourceNote } from '../cards/resourceNote';
import { VersionHistory } from './VersionHistory';
import { webClipImageResolver, webClipReference } from '../library/webClip';
import type { KosLayoutTier } from './KnowledgeApp';

const EMPTY_READER: ReaderAdapterState = { location: '', progress: null, positionLabel: '', canNext: false, canPrevious: false, toc: [] };
function resolveDocumentTier(explicit?: KosLayoutTier): KosLayoutTier {
  if (explicit) return explicit;
  if (typeof document !== 'undefined') {
    const mobileHost = document.documentElement.dataset.platform === 'mobile' || window.__UMEDA_BOOT__?.platform === 'mobile';
    if (mobileHost) {
      const mobileLayout = document.documentElement.dataset.mobileLayout ?? window.__UMEDA_BOOT__?.mobileLayoutTier;
      if (mobileLayout === 'phone' || mobileLayout === 'pad-portrait' || mobileLayout === 'pad-wide') return mobileLayout;
      return typeof window !== 'undefined' && window.innerWidth < 651 ? 'phone' : 'pad-wide';
    }
  }
  return typeof window !== 'undefined' && window.innerWidth < 680 ? 'phone' : 'desktop';
}
export function DocumentReader({ store, vaultId, file, files, startEditing, focusEditKey = 0, initialLocation, onClose, onOpen, onDelete, notice, embedded = false, layoutTier }: {
  store: WorkbenchStore; vaultId: string; file: VaultSummary; files: VaultSummary[]; startEditing: boolean; focusEditKey?: number; embedded?: boolean; layoutTier?: KosLayoutTier; initialLocation?: string; onClose(): void; onOpen(file: VaultSummary, location?: string): void; onDelete?(file: VaultSummary): void; notice(message: string): void;
}) {
  const effectiveTier = resolveDocumentTier(layoutTier);
  const [acceptedText, setAcceptedText] = useState<string | null>(null), [showChanges, setShowChanges] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<{ text: string; baseRevision: number } | null>(null);
  const [text, setText] = useState<string | null>(null), [draft, setDraft] = useState('');
  const [propsOpen, setPropsOpen] = useState(() => effectiveTier !== 'phone');
  const [autoSavedAt, setAutoSavedAt] = useState<string>('');
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [busy, setBusy] = useState(false), [draftBase, setDraftBase] = useState(file.revision);
  const [contextAttempt, setContextAttempt] = useState(0), [readerAttempt, setReaderAttempt] = useState(0);
  const [readFailure, setReadFailure] = useState<'context' | 'document' | null>(null), [loadError, setLoadError] = useState('');
  const [loadStatus, setLoadStatus] = useState<'readingContext' | 'loadingReader' | 'readingDocument' | 'renderingDocument' | null>('readingContext');
  const [slowLoad, setSlowLoad] = useState(false);
  const [readerState, setReaderState] = useState(EMPTY_READER), [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [panel, setPanel] = useState<'toc' | 'search' | 'notes' | 'history' | null>(null), [query, setQuery] = useState(''), [results, setResults] = useState<Array<{ id: string; excerpt: string; location: string }>>([]);
  const [note, setNote] = useState(''), [color, setColor] = useState<ReaderAnnotationColor>('yellow'), [fontSize, setFontSize] = useState(17);
  const [record, setRecord] = useState<ReadingState>({ version: 1, path: file.path, documentId: file.documentId, documentHash: file.hash, annotations: [], deleted: {} });
  const hostRef = useRef<HTMLElement>(null), editorWrapRef = useRef<HTMLDivElement>(null), handle = useRef<ReaderAdapterHandle | null>(null), currentRecord = useRef(record);
  const restoringRecord = useRef(true), readerTouched = useRef(!!initialLocation);
  currentRecord.current = record;
  const { readingPath, draftKey, recordKey } = readerIdentity(vaultId, file);
  const readingFile = files.find(item => item.path === readingPath), recordRevision = useRef(readingFile?.revision ?? 0);
  const excerptLock = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), localTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isImage = /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file.path);
  const isText = /\.(md|txt|json|ya?ml|csv)$/i.test(file.path), isMarkdown = /\.md$/i.test(file.path), isPdf = /\.pdf$/i.test(file.path), isEpub = /\.epub$/i.test(file.path);
  let metadata: Record<string, unknown> = {};
  let frontmatterInvalid = false;
  if (isMarkdown) {
    try { metadata = parseMetadata(splitMarkdown(draft).frontmatter); } catch { frontmatterInvalid = true; }
  }
  const isResource = metadata.card_kind === 'resource-note';
  let pendingReview = false;
  try { pendingReview = text !== null && needsReview(text); } catch { /* Invalid metadata stays repairable. */ }
  const isDirectEdit = isText && file.size <= EDIT_MAX_BYTES && !isResource && !(initialLocation?.startsWith('annotation:'));
  const editing = isDirectEdit && text !== null;
  const useMarkdownEditor = isMarkdown && !frontmatterInvalid;
  const autosaveLock = useRef(false);
  const failedDraftRef = useRef<string | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const saveRecord = async (next: ReadingState, cloud: boolean) => {
    await store.savePreference(recordKey, next);
    if (cloud) await store.saveText(vaultId, readingPath, JSON.stringify(next, null, 2), recordRevision.current);
  };
  const persistRecord = async (next: ReadingState, cloud = false) => {
    currentRecord.current = next; setRecord(next);
    clearTimeout(localTimer.current); clearTimeout(timer.current);
    if (cloud) await saveRecord(next, true);
    else {
      localTimer.current = setTimeout(() => { void saveRecord(currentRecord.current, false).catch(() => notice(t('saveError'))); }, 300);
      timer.current = setTimeout(() => { void saveRecord(currentRecord.current, true).catch(() => notice(t('saveError'))); }, 10_000);
    }
  };
  const draftRef = useRef({ draft, draftBase, editing, text }); draftRef.current = { draft, draftBase, editing, text };
  const opening = loadStatus !== null;
  useEffect(() => {
    setSlowLoad(false);
    if (!opening) return;
    const timer = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(timer);
  }, [opening]);
  useEffect(() => beforeLeave(async () => {
    const current = draftRef.current;
    if (current.editing && current.draft !== current.text) await store.savePreference(draftKey, { text: current.draft, baseRevision: current.draftBase });
    if (currentRecord.current.progress || currentRecord.current.annotations.length) await saveRecord(currentRecord.current, true);
  }), [store, vaultId, file.path]);
  useEffect(() => {
    let alive = true;
    setLoading(true); setLoadStatus('readingContext'); setLoadError(''); setReadFailure(null);
    const read = async () => {
      const { record: next, draft: cachedDraft } = await restoreReaderContext(store, vaultId, file, files, { remote: false });
      if (!alive) return;
      if (next?.version === 1 && Array.isArray(next.annotations)) { currentRecord.current = next; setRecord(next); }
      if (isText) setLoadStatus('readingDocument');
      const value = isText ? await new CardRepository(store, vaultId).readCurrentText(file) : null;
      if (alive) {
        const base = file.revision === 0 ? store.files(vaultId).find(item => item.path === file.path)?.revision ?? 0 : file.revision;
        // A draft identical to the saved text carries nothing to restore; reading stays the default.
        const draftChanged = !!cachedDraft && cachedDraft.text !== value;
        if (cachedDraft && !draftChanged) void store.savePreference(draftKey, null).catch(() => undefined);
        setText(value);
        if (draftChanged && startEditing) { setDraft(cachedDraft.text); setDraftBase(cachedDraft.baseRevision); notice(t('draftRestored')); }
        else { setDraft(value ?? ''); setDraftBase(base); if (draftChanged) setPendingDraft(cachedDraft); }
      }
      const cachedFont = await store.preference('reader-font', 17); if (alive) setFontSize(cachedFont);
      // A remote annotation/version check must not hold already cached text behind the network.
      void restoreReaderContext(store, vaultId, file, files).then(({ record: remote }) => {
        if (!alive || !remote) return;
        const merged = mergeReadingStates(JSON.stringify(currentRecord.current), JSON.stringify(remote));
        if (!merged) return;
        const next = JSON.parse(merged) as ReadingState;
        currentRecord.current = next; setRecord(next);
        void handle.current?.setAnnotations(next.annotations);
        if (!readerTouched.current && next.progress?.location) void handle.current?.goTo(next.progress.location);
      }).finally(() => { if (alive) restoringRecord.current = false; }).catch(() => undefined);
    };
    void read().catch(() => { if (alive) { setLoadError(t('readError')); setReadFailure('context'); } }).finally(() => { if (alive) { setLoading(false); setLoadStatus(null); } });
    return () => { alive = false; };
  }, [file.path, store, vaultId, contextAttempt]);
  // Retrying a read must not flush a reading record as if the owner left the page.
  useEffect(() => {
    return () => {
      clearTimeout(timer.current); clearTimeout(localTimer.current);
      if (currentRecord.current.progress || currentRecord.current.annotations.length) {
        void store.savePreference(recordKey, currentRecord.current);
        void store.saveText(vaultId, readingPath, JSON.stringify(currentRecord.current, null, 2), recordRevision.current).catch(() => undefined);
      }
    };
  }, [file.path, store, vaultId]);
  const mergedRevision = useRef(readingFile?.revision ?? 0);
  useEffect(() => {
    if (loading || !readingFile || readingFile.revision === mergedRevision.current) return;
    let alive = true;
    void store.readText(vaultId, readingFile).then(remote => {
      if (!alive) return;
      const merged = mergeReadingStates(JSON.stringify(currentRecord.current), remote);
      if (!merged) return;
      mergedRevision.current = readingFile.revision; recordRevision.current = readingFile.revision;
      const next = JSON.parse(merged) as ReadingState; currentRecord.current = next; setRecord(next);
      void store.savePreference(recordKey, next).catch(() => notice(t('saveError')));
      void handle.current?.setAnnotations(next.annotations);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [store, vaultId, loading, readingFile?.revision]);
  useEffect(() => {
    if (!startEditing || !editing || loading) return;
    const frame = requestAnimationFrame(() => {
      const target = editorWrapRef.current?.querySelector<HTMLElement>('.cm-content, .obsidian-raw-editor, .obsidian-h1');
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [startEditing, editing, loading, focusEditKey, file.path]);
  useEffect(() => {
    if (!editing || loading || !isText) return;
    if (draft === text) return;
    const draftTimer = setTimeout(() => { void store.savePreference(draftKey, { text: draft, baseRevision: draftBase }).catch(() => notice(t('saveError'))); }, 300);
    return () => clearTimeout(draftTimer);
  }, [store, editing, loading, draft, text, draftBase, draftKey, isText]);
  useEffect(() => {
    if (!editing || loading || busy || pendingDraft || pendingReview || draft === text) return;
    if (draft === failedDraftRef.current) return;
    const saveTimer = setTimeout(() => { void save({ silent: true }); }, 1200);
    return () => clearTimeout(saveTimer);
  }, [editing, loading, busy, pendingDraft, pendingReview, draft, text]);
  useEffect(() => {
    let alive = true; setAcceptedText(null);
    if (text !== null) void Promise.resolve().then(() => needsReview(text) ? new CardRepository(store, vaultId).reviewBase(text) : null).then(value => { if (alive) setAcceptedText(value); }).catch(() => { if (alive) notice(t('reviewBaseUnavailable')); });
    return () => { alive = false; };
  }, [store, vaultId, text]);
  useEffect(() => {
    const scrollContainer = hostRef.current;
    if (loading || editing || !scrollContainer || readFailure === 'context') return;
    let alive = true, mounted: ReaderAdapterHandle | null = null;
    setLoadError(''); setReadFailure(null); setLoadStatus('renderingDocument'); setReaderState(EMPTY_READER); setSelection(null);
    // Each asynchronous mount owns its container. A late close from the previous
    // accepted/proposed version must never clear the new reader's contents.
    const host = document.createElement('div'); host.className = 'reader-adapter-host';
    scrollContainer.replaceChildren(host);
    const mount = async () => {
      let adapter;
      const imageUrl = async (reference: string) => {
        const image = resolveReference(reference, file.path, files);
        if (!image || !/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(image.path) || image.size > 8 * 1024 * 1024) return null;
        const bytes = await store.readBytes(vaultId, image, () => alive), ext = image.path.split('.').at(-1)?.toLowerCase();
        const type = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        return URL.createObjectURL(new Blob([bytes.slice().buffer], { type }));
      };
      if (isImage) {
        setLoadStatus('readingDocument');
        const url = await imageUrl(file.path);
        if (!alive) { if (url) URL.revokeObjectURL(url); return; }
        if (!url) throw new Error(t('readError'));
        const image = document.createElement('img'); image.src = url; image.alt = displayTitle(file); image.className = 'reader-image'; host.append(image);
        mounted = { previous: async () => {}, next: async () => {}, goTo: async () => {}, search: async () => [], setAnnotations: async () => {}, getContext: async () => ({ text: '', location: '', positionLabel: '' }), close: () => { URL.revokeObjectURL(url); host.replaceChildren(); } }; handle.current = mounted;
        setLoadStatus('renderingDocument');
        if (image.decode) await image.decode();
        return;
      }
      if (!isText && !isPdf && !isEpub) throw new Error(t('unsupportedFormat'));
      if (isPdf || isEpub) {
        setLoadStatus('loadingReader');
        const { PdfReaderAdapter, EpubReaderAdapter } = await loadReaders(); if (!alive) return;
        setLoadStatus('readingDocument');
        const bytes = await store.readBytes(vaultId, file, () => alive); if (!alive) return;
        const app = { vault: { readBinary: async () => bytes.slice().buffer } };
        adapter = isPdf ? new PdfReaderAdapter(app, { path: file.path }) : new EpubReaderAdapter(app, { path: file.path });
      } else {
        const documentText = acceptedText && !showChanges ? acceptedText : text ?? '';
        const externalImage = webClipImageResolver(splitMarkdown(documentText).frontmatter);
        adapter = new MarkdownReaderAdapter(
          documentText,
          (reference, alias) => openWikilinkOrCreate(reference, alias),
          async reference => externalImage(reference) ?? imageUrl(reference),
          reference => Boolean(resolveReference(reference, file.path, files)),
        );
      }
      setLoadStatus('renderingDocument');
      const instance = await adapter.mount({ container: host, scrollContainer, initialLocation: initialLocation ?? currentRecord.current.progress?.location, annotations: currentRecord.current.annotations,
        onSelection: selection => { if (alive && (selection || !document.activeElement?.closest('.selection-toolbar'))) setSelection(selection); },
        onState: state => { if (!alive) return; setReaderState(state); if (state.location && (!restoringRecord.current || readerTouched.current)) void persistRecord({ ...currentRecord.current, progress: { kind: isPdf ? 'pdf' : isEpub ? 'epub' : 'markdown', location: state.location, progress: state.progress, updatedAt: new Date().toISOString() } }); },
      });
      if (!alive) { await instance.close(); return; } mounted = instance; handle.current = instance;
    };
    void mount().catch(() => { if (alive) { setLoadError(t(!isText && !isPdf && !isEpub && !isImage ? 'unsupportedFormat' : 'readError')); setReadFailure('document'); } }).finally(() => { if (alive) setLoadStatus(null); });
    return () => { alive = false; handle.current = null; if (mounted) void mounted.close(); host.remove(); };
  }, [loading, editing, file.path, text, acceptedText, showChanges, readerAttempt]);
  const openWikilinkOrCreate = (reference: string, alias?: string) => {
    if (/^https?:\/\//i.test(reference)) { void store.host.call('openExternal', { url: reference }); return; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return;
    const parsed = parseWikilinkTarget(reference);
    if (!parsed.path && parsed.subpath) {
      void handle.current?.goTo(`subpath:${parsed.subpath}`);
      return;
    }
    const target = resolveReference(reference, file.path, files);
    if (target) {
      onOpen(target, parsed.subpath ? `subpath:${parsed.subpath}` : undefined);
      return;
    }
    if (reference.startsWith('#')) {
      hostRef.current?.querySelector(`#${CSS.escape(reference.slice(1))}`)?.scrollIntoView({ block: 'center' });
      return;
    }
    if (!parsed.path) return;
    void new CardRepository(store, vaultId).createLinkedNote(parsed.path, alias ?? parsed.alias)
      .then(created => { notice(t('linkedCardCreated')); onOpen(created); })
      .catch(() => notice(t('saveError')));
  };
  const retryRead = () => {
    if (opening) return;
    if (readFailure === 'context') setContextAttempt(value => value + 1);
    else setReaderAttempt(value => value + 1);
  };
  const save = async ({ silent = false }: { silent?: boolean } = {}) => {
    const draftSnapshot = draftRef.current.draft;
    const baseSnapshot = draftRef.current.draftBase;
    if (autosaveLock.current || !editing || draftSnapshot === draftRef.current.text) return;
    if (silent && failedDraftRef.current === draftSnapshot) return;
    autosaveLock.current = true;
    setBusy(true);
    if (!silent) setManualSaving(true);
    setError('');
    try {
      const next = await new CardRepository(store, vaultId).saveEdit(file, baseSnapshot, draftSnapshot);
      failedDraftRef.current = null;
      const updated = store.files(vaultId).find(item => item.path === file.path);
      const nextRev = updated?.revision ?? baseSnapshot;
      if (updated) setDraftBase(updated.revision);
      setText(next);
      if (draftRef.current.draft === draftSnapshot) {
        await store.savePreference(draftKey, null);
        setDraft(next);
      } else {
        void store.savePreference(draftKey, { text: draftRef.current.draft, baseRevision: nextRev }).catch(() => undefined);
      }
      setAutoSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }));
      if (!silent) notice(t('saved'));
    } catch (error) {
      failedDraftRef.current = draftSnapshot;
      setError(error instanceof Error ? error.message : t('saveError'));
    } finally {
      autosaveLock.current = false;
      setBusy(false);
      setManualSaving(false);
    }
  };
  const addAnnotation = async () => {
    if (!selection?.anchor) return;
    const saved: ReaderAnnotation = { id: uniqueId(), sourcePath: file.path, documentPath: file.path, extractPath: readingPath,
      kind: isPdf ? 'pdf' : isEpub ? 'epub' : 'markdown', location: selection.location, positionLabel: selection.positionLabel,
      text: selection.text, note, color, anchor: selection.anchor, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const next = { ...currentRecord.current, annotations: [...currentRecord.current.annotations, saved] };
    try { await persistRecord(next, true); await handle.current?.setAnnotations(next.annotations); window.getSelection()?.removeAllRanges(); setSelection(null); setNote(''); notice(t('annotationSaved')); } catch { setError(t('saveError')); }
  };
  const saveExcerpt = async () => {
    if (!selection || excerptLock.current) return;
    excerptLock.current = true; setBusy(true);
    try {
      await new CardRepository(store, vaultId).saveExcerpt(file, selection.text, selection.location || readerState.location, selection.positionLabel, note);
      window.getSelection()?.removeAllRanges(); setSelection(null); setNote(''); notice(t('saved'));
    } catch { setError(t('saveError')); }
    finally { excerptLock.current = false; setBusy(false); }
  };
  const exportMark = async (annotation: ReaderAnnotation) => {
    if (excerptLock.current) return;
    excerptLock.current = true; setBusy(true);
    try {
      await new CardRepository(store, vaultId).saveExcerpt(file, annotation.text, annotation.location, annotation.positionLabel, annotation.note,
        annotation.id);
      notice(t('saved'));
    } catch { setError(t('saveError')); }
    finally { excerptLock.current = false; setBusy(false); }
  };
  const askAgent = async (passage: ReaderSelection, commentary: string) => {
    if (excerptLock.current) return;
    excerptLock.current = true; setBusy(true);
    try {
      const request = prepareReadingAiAction(vaultId, file, passage, commentary, uniqueId());
      await flushBeforeLeave();
      const receipt = await store.host.call<CardAiReceipt>('cardAi', request);
      notice(t(receipt.disposition === 'draft' ? 'aiDraftReady' : 'aiSubmitted'));
    } catch (error) { setError(t(error instanceof Error && error.message === 'AI_CONTEXT_TOO_LARGE' ? 'readingContextLarge' : 'readingAgentFailed')); }
    finally { excerptLock.current = false; setBusy(false); }
  };
  const statuses = ({ task: TASK_STATUSES, project: PROJECT_STATUSES, goal: GOAL_STATUSES, source: SOURCE_STATUSES, knowledge: KNOWLEDGE_STATUSES } as Record<string, readonly string[]>)[String(metadata.type)] ?? [];
  const changeProperty = (key: string, value: unknown) => { try { setDraft(patchMarkdown(draft, { [key]: value })); } catch (error) { setError(error instanceof Error ? error.message : t('saveError')); } };
  const close = async () => {
    try {
      if (editing && draft !== text && !pendingDraft && !pendingReview) {
        await save({ silent: true });
      } else if (editing && draft !== text) {
        await store.savePreference(draftKey, { text: draft, baseRevision: draftBase });
      }
      if (currentRecord.current.progress || currentRecord.current.annotations.length) await saveRecord(currentRecord.current, true);
      onClose();
    } catch { setError(t('saveError')); }
  };
  const sourceRef = metadata.source_card as { id: string; path: string } | undefined;
  const source = sourceRef && typeof sourceRef.id === 'string' && typeof sourceRef.path === 'string' ? resolveCard(sourceRef, files) : undefined;
  const settleReview = async (keep: boolean) => {
    if (text === null || busy) return;
    setBusy(true);
    try {
      const repository = new CardRepository(store, vaultId);
      const next = keep ? await repository.keepAccepted(file, text) : await repository.review(file, text);
      setText(next); setDraft(next); setShowChanges(false);
      const latest = store.files(vaultId).find(item => item.path === file.path); if (latest) onOpen(latest);
    } catch { setError(t('saveError')); } finally { setBusy(false); }
  };
  const dialogRef = useModalDialog(close, !embedded);
  const loadingNotice = opening ? <div className="reader-loading" role="status" aria-live="polite"><span>{t(loadStatus!)}</span>{slowLoad && <small>{t('readerSlow')}</small>}</div> : null;
  const clip = webClipReference(file.frontmatter);
  const handleEditorKeyDown = (event: React.KeyboardEvent) => {
    if (editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
      return;
    }
    if (isPdf && !editing && (event.metaKey || event.ctrlKey)) {
      const currentZoom = readerState.zoom ?? 1;
      if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        handle.current?.setZoom?.(currentZoom * 1.15);
      } else if (event.key === '-') {
        event.preventDefault();
        handle.current?.setZoom?.(currentZoom / 1.15);
      } else if (event.key === '0') {
        event.preventDefault();
        handle.current?.setZoom?.(1);
      }
    }
  };
  const supportsHistory = store.getSnapshot().catalog.capabilities?.includes('vault-library-v1');
  return <article ref={dialogRef} onPointerDown={() => { readerTouched.current = true; }} onWheel={() => { readerTouched.current = true; }} onKeyDown={event => { readerTouched.current = true; handleEditorKeyDown(event); }} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : true} aria-label={displayTitle(file)} className="document-reader" data-reader-tier={effectiveTier} style={{ '--reader-font-size': `${fontSize}px` } as React.CSSProperties}>
    <header className="reader-header">
      {embedded && <button className="icon-button" disabled={busy} aria-label={t('back')} title={effectiveTier === 'phone' ? t('back') : '收起面板'} onClick={() => void close()}><Icon name={effectiveTier === 'phone' ? 'back' : 'collapseRight'} /></button>}
      <div className="reader-title"><strong title={displayTitle(file)}>{displayTitle(file)}</strong><small>{clip ? t(clip.kind === 'link' ? 'webClipLink' : clip.kind === 'excerpt' ? 'webClipExcerpt' : 'webClipText') : isPdf || isEpub ? file.path.split('.').at(-1)?.toUpperCase() : ''}</small></div>
      {clip && <button className="icon-button" aria-label={t('openWebClipSource')} title={t('openWebClipSource')} onClick={() => void store.host.call('openExternal', { url: clip.url }).catch(() => notice(t('readError')))}><Icon name="link" /></button>}
      {readerState.progress !== null && <span className="reader-progress" role="img" aria-label={`${Math.round(readerState.progress * 100)}%`}>{Array.from({ length: 10 }, (_, index) => <i key={index} className={index < Math.round(readerState.progress! * 10) ? 'on' : undefined} />)}</span>}
      <div className="reader-actions">
        {editing && !opening && <>
          <span className="reader-autosave-status" role="status">
            <i className={`reader-autosave-dot${draft !== text ? ' dirty' : ''}`} aria-hidden="true" />
            <span>{busy ? t('processing') : draft !== text ? t('saveDraft') : autoSavedAt ? `${t('saved')} · ${autoSavedAt}` : t('saved')}</span>
          </span>
          {draft !== text && <button className="reader-save-subtle" disabled={busy || loading} onClick={() => void save()}>{t('save')}</button>}
          {supportsHistory && <button className="reader-save-subtle" aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}>{t('versionHistory')}</button>}
        </>}
        {onDelete && !opening && !file.deleted && file.revision > 0 && supportsHistory && <button type="button" className="icon-button" disabled={busy} aria-label={t('moveToTrash')} title={t('moveToTrash')} onClick={() => onDelete(file)}><Icon name="trash" width={15} height={15} /></button>}
        {!embedded && <button className="icon-button" disabled={busy} onClick={() => void close()} aria-label={t('close')}><Icon name="close" /></button>}
      </div>
    </header>
    {pendingDraft && <div className="draft-strip" role="status"><span className="glyph warn" aria-hidden="true"><i className="on" /><i /><i /></span><span>{t('draftFound')}</span>
      <button className="primary" onClick={() => { setDraft(pendingDraft.text); setDraftBase(pendingDraft.baseRevision); setPendingDraft(null); }}>{t('continueEditing')}</button>
      <button disabled={busy} onClick={() => { void store.savePreference(draftKey, null).then(() => { setPendingDraft(null); notice(t('draftDiscarded')); }).catch(() => setError(t('saveError'))); }}>{t('discardDraft')}</button></div>}
    {pendingReview && <div className="card-review-strip"><span className="lamp" aria-hidden="true" /><span>{t('aiReviewHint')}</span>{acceptedText ? <button onClick={() => setShowChanges(value => !value)}>{t(showChanges ? 'hideChanges' : 'reviewChanges')}</button> : <button disabled={busy} onClick={() => void settleReview(false)}>{t('reviewContent')}</button>}</div>}
    {showChanges && pendingReview && acceptedText && text !== null && <ReviewChanges before={acceptedText} after={text} busy={busy} accept={() => void settleReview(false)} keep={() => void settleReview(true)} />}

    {source && !isResource && <button className="source-location" onClick={() => onOpen(source, typeof metadata.source_location === 'string' ? metadata.source_location : undefined)}>{t('sourceLocation')} · {String(metadata.source_label ?? '')}</button>}
    {!isResource && (() => { const note = findResourceNote(file, files); return note && note.path !== file.path ? <button className="source-location" onClick={() => onOpen(note)}>{t('openResourceNote')}</button> : null; })()}
    {error && <div className="error-notice" role="alert">{error}</div>}
    {loadError && <div className="error-notice" role="alert">{loadError}<button disabled={opening} onClick={retryRead}>{t('retry')}</button></div>}
    {loading && loadingNotice}
    {loading ? null : isResource && text !== null ? <ResourceNoteView store={store} vaultId={vaultId} file={file} files={files} text={text} onOpen={onOpen} onSplit={card => onOpen(card)} notice={notice} /> : editing ? <div ref={editorWrapRef} className="editor editor-obsidian">
      {panel === 'history' && <aside className="obsidian-history-drawer"><VersionHistory store={store} vaultId={vaultId} file={file} onRestored={() => { const updated = store.files(vaultId).find(item => item.path === file.path); setPanel(null); if (updated) onOpen(updated); }} /></aside>}
      <div className="obsidian-canvas">
        <div className="obsidian-page">
          {useMarkdownEditor ? <>
          <input className="obsidian-h1" aria-label={t('title')} value={String(metadata.title ?? displayTitle(file))}
            onChange={event => changeProperty('title', event.target.value)} />
          <section className={`obsidian-properties${propsOpen ? ' is-open' : ''}`} aria-label="文档属性">
            <button type="button" className="obsidian-properties-toggle" aria-expanded={propsOpen} onClick={() => setPropsOpen(v => !v)}>
              <span className="obsidian-prop-chevron" aria-hidden="true">{propsOpen ? '▾' : '▸'}</span>
              <span>文档属性</span>
              {!propsOpen && <span className="obsidian-prop-summary">
                {typeof metadata.type === 'string' ? ` · ${metadata.type}` : ''}
                {typeof metadata.status === 'string' ? ` · ${stateLabel(metadata.status)}` : ''}
                {Array.isArray(metadata.tags) && metadata.tags.length > 0 ? ` · ${metadata.tags.length} 标签` : ''}
              </span>}
              <span className="obsidian-prop-en">{effectiveTier === 'phone' ? (propsOpen ? '收起' : '展开') : 'Properties'}</span>
            </button>
            {propsOpen && <div className="obsidian-prop-rows">
              {typeof metadata.type === 'string' && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">类型</span>
                <span className="obsidian-prop-val">{String(metadata.type)}</span>
              </div>}
              {!embedded && statuses.length > 0 && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">{t('status')}</span>
                <div className="obsidian-prop-val">
                  <select className="obsidian-status-select" value={String(metadata.status ?? statuses[0])} onChange={event => changeProperty('status', event.target.value)}>
                    {[...new Set([String(metadata.status ?? statuses[0]), ...statuses])].map(state => <option key={state} value={state}>{stateLabel(state)}</option>)}
                  </select>
                </div>
              </div>}
              {typeof metadata.project === 'string' && metadata.project.trim() && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">所属项目</span>
                <div className="obsidian-prop-val">
                  <button type="button" className="kos-wikilink" onClick={() => {
                    const target = resolveReference(String(metadata.project).replace(/^\[\[|\]\]$/g, ''), file.path, files);
                    if (target) onOpen(target);
                  }}>
                    <span className="kos-wikilink-icon" aria-hidden="true">↗</span>
                    <span>{stripWikiBrackets(String(metadata.project))}</span>
                  </button>
                </div>
              </div>}
              {Array.isArray(metadata.tags) && metadata.tags.length > 0 && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">标签</span>
                <div className="obsidian-prop-val obsidian-prop-tags">
                  {(metadata.tags as unknown[]).map(tag => <span key={String(tag)} className="obsidian-tag-chip">#{String(tag).replace(/^#/, '')}</span>)}
                </div>
              </div>}
              {typeof metadata.source_url === 'string' && metadata.source_url.trim() && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">来源</span>
                <div className="obsidian-prop-val">
                  <button type="button" className="kos-extlink" onClick={() => void store.host.call('openExternal', { url: String(metadata.source_url) }).catch(() => notice(t('readError')))}>{String(metadata.source_url).replace(/^https?:\/\//, '').slice(0, 48)} ↗</button>
                </div>
              </div>}
              {!embedded && metadata.type === 'task' && <>
                <div className="obsidian-prop-row">
                  <span className="obsidian-prop-key">{t('priority')}</span>
                  <div className="obsidian-prop-val"><select className="obsidian-status-select" value={String(metadata.priority ?? 'P2')} onChange={event => changeProperty('priority', event.target.value)}>{['P0', 'P1', 'P2', 'P3'].map(v => <option key={v}>{v}</option>)}</select></div>
                </div>
                <div className="obsidian-prop-row">
                  <span className="obsidian-prop-key">{t('due')}</span>
                  <div className="obsidian-prop-val"><input className="obsidian-date-input" type="date" value={String(metadata.due ?? '')} onChange={event => changeProperty('due', event.target.value || null)} /></div>
                </div>
              </>}
              {file.modifiedAt > 0 && <div className="obsidian-prop-row">
                <span className="obsidian-prop-key">更新于</span>
                <span className="obsidian-prop-val obsidian-prop-mono">{new Date(file.modifiedAt).toISOString().slice(0, 10)}</span>
              </div>}
            </div>}
          </section>
          <LiveMarkdownEditor
            value={splitMarkdown(draft).body}
            files={() => files}
            currentPath={file.path}
            disabled={manualSaving}
            ariaLabel={t('content')}
            onOpenLink={(ref, alias) => openWikilinkOrCreate(ref, alias)}
            onValueChange={value => {
              const parts = splitMarkdown(draft);
              setDraft(parts.frontmatter ? `${parts.prefix}${parts.frontmatter}${parts.suffix}${value}` : value);
            }}
          />
          </> : <>
            {frontmatterInvalid && <div className="error-notice" role="alert">YAML 属性块格式有误，已切换为纯文本修复模式。</div>}
            <textarea
              className="obsidian-raw-editor"
              aria-label={t('content')}
              disabled={manualSaving}
              value={draft}
              onChange={event => setDraft(event.target.value)}
            />
          </>}
        </div>
      </div>
    </div> : <>
      <div className="reader-toolbar"><button aria-pressed={panel === 'toc'} onClick={() => setPanel(panel === 'toc' ? null : 'toc')}>{t('toc')}</button><button aria-pressed={panel === 'search'} onClick={() => setPanel(panel === 'search' ? null : 'search')}><Icon name="search" />{t('readerSearch')}</button><button aria-pressed={panel === 'notes'} onClick={() => setPanel(panel === 'notes' ? null : 'notes')}>{t('annotations')} · {record.annotations.length}</button>{store.getSnapshot().catalog.capabilities?.includes('vault-library-v1') && <button aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}>{t('versionHistory')}</button>}<span className="toolbar-spacer" />{isPdf ? <><button type="button" aria-label={t('zoomOut')} disabled={opening || (readerState.zoom ?? 1) <= 0.5} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) / 1.15)}>−</button><button type="button" className="reader-zoom-reset" aria-label={t('resetZoom')} disabled={opening || Math.abs((readerState.zoom ?? 1) - 1) < 0.005} onClick={() => handle.current?.setZoom?.(1)}>{Math.round((readerState.zoom ?? 1) * 100)}%</button><button type="button" aria-label={t('zoomIn')} disabled={opening || (readerState.zoom ?? 1) >= 4} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) * 1.15)}>+</button></> : <><button aria-label={`${t('fontSize')} −`} onClick={() => { const value = Math.max(13, fontSize - 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A−</button><button aria-label={`${t('fontSize')} +`} onClick={() => { const value = Math.min(28, fontSize + 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A+</button></>}</div>
      <div className="reader-body">{panel && <aside className="reader-panel">{panel === 'history' && <VersionHistory store={store} vaultId={vaultId} file={file} onRestored={() => { const updated = store.files(vaultId).find(item => item.path === file.path); if (updated) onOpen(updated); }} />}{panel === 'toc' && readerState.toc.map(item => <button key={item.id} style={{ paddingInlineStart: `${12 + item.depth * 12}px` }} onClick={() => void handle.current?.goTo(item.target)}>{item.label}</button>)}{panel === 'search' && <><form onSubmit={event => { event.preventDefault(); void handle.current?.search(query).then(setResults); }}><input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('readerSearch')} /><button>{t('search')}</button></form>{results.map(result => <button key={result.id} onClick={() => void handle.current?.goTo(result.location)}>{result.excerpt}</button>)}</>}{panel === 'notes' && <>{!record.annotations.length && <EmptyNote />}{record.annotations.map(annotation => <div className="annotation" key={annotation.id}>
        <button onClick={() => void handle.current?.goTo(isText ? `annotation:${annotation.id}` : annotation.location)}><small>{readingPositionLabel(annotation.positionLabel, annotation.location, annotation.anchor.format === 'pdf' ? annotation.anchor.page : undefined)}</small><blockquote>{annotation.text}</blockquote><p>{annotation.note}</p></button>
        <div className="annotation-actions"><button disabled={busy} onClick={() => void exportMark(annotation)}>{t('saveExcerpt')}</button><button disabled={busy} className="reader-agent-action" onClick={() => void askAgent(annotation, annotation.note)}><Icon name="spark" />{t('askReadingAgent')}</button>
          <button disabled={busy} className="icon-button" aria-label={t('removeAnnotation')} onClick={() => { const next = { ...currentRecord.current, annotations: currentRecord.current.annotations.filter(item => item.id !== annotation.id), deleted: { ...currentRecord.current.deleted, [annotation.id]: new Date().toISOString() } }; void persistRecord(next, true).then(() => handle.current?.setAnnotations(next.annotations)).catch(() => setError(t('saveError'))); }}><Icon name="close" /></button>
        </div></div>)}</>}</aside>}<section ref={hostRef} className={`reader-document ${isText ? 'text-document' : ''}`} />{loadingNotice}</div>
      {selection && <div className="selection-toolbar"><div className="selection-preview" title={selection.text}>{selection.text.slice(0, 100)}</div><div className="annotation-input"><input value={note} onChange={event => setNote(event.target.value)} placeholder={t('note')} />{(['yellow', 'red', 'blue', 'green'] as const).map(value => <button key={value} className={`color-choice is-${value}`} aria-label={`${t('highlight')} ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}<button onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void addAnnotation()}>{note ? t('annotate') : t('highlight')}</button><button onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void saveExcerpt()}>{t('saveExcerpt')}</button><button className="reader-agent-action" onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void askAgent(selection, note)}><Icon name="spark" />{t('askReadingAgent')}</button></div></div>}
      {(isPdf || isEpub) && <footer className="reader-footer"><button disabled={opening || !readerState.canPrevious} onClick={() => void handle.current?.previous()}>{t('previousPage')}</button><span>{readingPositionLabel(readerState.positionLabel, readerState.location)}</span><button disabled={opening || !readerState.canNext} onClick={() => void handle.current?.next()}>{t('nextPage')}</button></footer>}
    </>}
  </article>;
}
function EmptyNote() { return <p className="empty">{t('noAnnotations')}</p>; }
