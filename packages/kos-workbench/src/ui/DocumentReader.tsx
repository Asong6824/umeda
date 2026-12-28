import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel as WorkbenchStore } from '../library/model';
import { displayTitle, EDIT_MAX_BYTES, parseMetadata, parseWikilinkTarget, patchMarkdown, resolveReference, splitMarkdown, stripWikiBrackets } from '../documents';
import type { ReaderAdapterHandle, ReaderAdapterState, ReaderAnnotation, ReaderAnnotationColor, ReaderSelection } from '../reader/model';
import { MarkdownReaderAdapter } from '../reader/adapters/markdown-adapter';
import { loadReaders } from '../reader/load';
import { TASK_STATUSES, PROJECT_STATUSES, GOAL_STATUSES, SOURCE_STATUSES, KNOWLEDGE_STATUSES } from '../core/model';
import { t, stateLabel, readingPositionLabel } from '../messages';
import { uniqueId, beforeLeave, flushBeforeLeave } from '../host';
import { useModalDialog } from './useModalDialog';
import { Icon } from './Icons';
import { formatBytes } from './formatBytes';
import { mergeReadingStates, type ReadingState } from '../reader/state';
import { readerIdentity, restoreReaderContext } from '../reader/identity';
import { CardRepository } from '../cards/repository';
import { needsReview, resolveCard } from '../cards/model';
import { prepareReadingAiAction, type CardAiReceipt } from '../cards/actions';
import { ReviewChanges } from './ReviewChanges';
import { ResourceNoteView } from './ResourceNoteView';
import { findResourceNote } from '../cards/resourceNote';
import { VersionHistory } from './VersionHistory';
import { webClipImageResolver, webClipReference } from '../library/webClip';
import type { KosLayoutTier } from './KnowledgeApp';

// Defer CodeMirror 6 live markdown editor so opening PDF/EPUB books never loads it.
const LiveMarkdownEditor = lazy(() =>
  import('./LiveMarkdownEditor').then(m => ({ default: m.LiveMarkdownEditor })),
);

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
export function DocumentReader({ store, vaultId, file, files, startEditing, focusEditKey = 0, initialLocation, onClose, onOpen, onClassify, onDelete, notice, embedded = false, layoutTier }: {
  store: WorkbenchStore; vaultId: string; file: VaultSummary; files: VaultSummary[]; startEditing: boolean; focusEditKey?: number; embedded?: boolean; layoutTier?: KosLayoutTier; initialLocation?: string; onClose(): void; onOpen(file: VaultSummary, location?: string): void; onClassify?(opener: HTMLButtonElement | null): void; onDelete?(file: VaultSummary): void; notice(message: string): void;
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
  const [hudOpen, setHudOpen] = useState(false), [menuOpen, setMenuOpen] = useState(false);
  const [bookOverflowOpen, setBookOverflowOpen] = useState(false);
  const bookOverflowRef = useRef<HTMLDivElement>(null);
  const bookOverflowBtnRef = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState(''), [color, setColor] = useState<ReaderAnnotationColor>('yellow'), [fontSize, setFontSize] = useState(17);
  const [record, setRecord] = useState<ReadingState>({ version: 1, path: file.path, documentId: file.documentId, documentHash: file.hash, annotations: [], deleted: {} });
  const hostRef = useRef<HTMLElement>(null), editorWrapRef = useRef<HTMLDivElement>(null), handle = useRef<ReaderAdapterHandle | null>(null), currentRecord = useRef(record);
  const tapState = useRef({ x: 0, y: 0, at: 0, active: false });
  const onTapRef = useRef<() => void>(() => {});
  const onScrollActivityRef = useRef<() => void>(() => {});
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
  const isMobileBook = (isPdf || isEpub) && !editing && effectiveTier !== 'desktop';
  const isDesktopBook = (isPdf || isEpub) && !editing && effectiveTier === 'desktop';
  const useMarkdownEditor = isMarkdown && !frontmatterInvalid;
  useEffect(() => { setHudOpen(false); setMenuOpen(false); setBookOverflowOpen(false); }, [file.path]);
  useEffect(() => {
    if (!bookOverflowOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (bookOverflowRef.current && !bookOverflowRef.current.contains(event.target as Node)) setBookOverflowOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setBookOverflowOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [bookOverflowOpen]);
  onTapRef.current = () => {
    if (!isMobileBook) return;
    if (panel) { setPanel(null); setMenuOpen(false); return; }
    if (menuOpen) { setMenuOpen(false); setHudOpen(false); return; }
    setHudOpen(open => !open);
  };
  onScrollActivityRef.current = () => {
    if (!isMobileBook) return;
    tapState.current.active = false;
    if (panel) return;
    setMenuOpen(false);
    setHudOpen(false);
  };
  const autosaveLock = useRef(false);
  const composingRef = useRef(false);
  const failedDraftRef = useRef<string | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const [autosaveTick, setAutosaveTick] = useState(0);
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
    const saveTimer = setTimeout(() => {
      if (composingRef.current) {
        setAutosaveTick(v => v + 1);
        return;
      }
      void save({ silent: true });
    }, 1200);
    return () => clearTimeout(saveTimer);
  }, [editing, loading, busy, pendingDraft, pendingReview, draft, text, autosaveTick]);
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
        const [{ PdfReaderAdapter, EpubReaderAdapter }, stream] = await Promise.all([
          loadReaders(),
          store.host.call<{ fileUrl?: string | null; epubBaseUrl?: string | null }>('bookResource', {
            action: 'stream',
            vaultId,
            file,
          }).catch(() => null),
        ]);
        if (!alive) return;
        const canStreamPdf = isPdf && !!stream?.fileUrl;
        const canStreamEpub = isEpub && !!stream?.epubBaseUrl;
        if (canStreamPdf || canStreamEpub) {
          const app = {
            vault: {
              readBinary: async () => (await store.readBytes(vaultId, file, () => alive)).slice().buffer,
              streamUrl: async () => (stream?.fileUrl ? { url: stream.fileUrl, length: file.size } : null),
              epubBaseUrl: async () => stream?.epubBaseUrl ?? null,
            },
          };
          adapter = isPdf ? new PdfReaderAdapter(app, { path: file.path }) : new EpubReaderAdapter(app, { path: file.path });
        } else {
          setLoadStatus('readingDocument');
          const bytes = await store.readBytes(vaultId, file, () => alive); if (!alive) return;
          const app = { vault: { readBinary: async () => bytes.slice().buffer } };
          adapter = isPdf ? new PdfReaderAdapter(app, { path: file.path }) : new EpubReaderAdapter(app, { path: file.path });
        }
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
        onTap: () => { if (alive) onTapRef.current(); },
        onScrollActivity: () => { if (alive) onScrollActivityRef.current(); },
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
    // Silent background autosave must not toggle `busy` (which disables header actions and flashes "processing").
    if (!silent) {
      setBusy(true);
      setManualSaving(true);
    }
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
        if (next !== draftSnapshot) setDraft(next);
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
      if (!silent) {
        setBusy(false);
        setManualSaving(false);
      } else if (draftRef.current.draft !== draftSnapshot && draftRef.current.draft !== failedDraftRef.current) {
        // User kept typing during silent autosave; re-arm trailing autosave without touching `busy`.
        setAutosaveTick(v => v + 1);
      }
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
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleExternalClose = () => {
      if (panel) { setPanel(null); return; }
      void closeRef.current();
    };
    window.addEventListener('umeda-reader-close', handleExternalClose);
    return () => window.removeEventListener('umeda-reader-close', handleExternalClose);
  }, [panel]);
  useEffect(() => {
    if (typeof window === 'undefined' || !isEpub || editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as { closest?: (selector: string) => Element | null } | null;
      if (typeof target?.closest === 'function' && target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault();
        readerTouched.current = true;
        void handle.current?.next();
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        readerTouched.current = true;
        void handle.current?.previous();
      } else if (event.key === ' ') {
        event.preventDefault();
        readerTouched.current = true;
        void (event.shiftKey ? handle.current?.previous() : handle.current?.next());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEpub, editing]);
  const isPdfZoomed = isPdf && (readerState.zoom ?? 1) > 1.05;
  useEffect(() => {
    if (typeof window === 'undefined' || !isMobileBook) return;
    window.dispatchEvent(new CustomEvent('umeda-reader-zoom', { detail: { zoomed: isPdfZoomed } }));
    return () => {
      window.dispatchEvent(new CustomEvent('umeda-reader-zoom', { detail: { zoomed: false } }));
    };
  }, [isMobileBook, isPdfZoomed]);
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
  const positionText = readingPositionLabel(readerState.positionLabel, readerState.location);
  const progressPercent = readerState.progress !== null ? Math.round(readerState.progress * 100) : null;
  const ambientBookTitle = displayTitle(file).replace(/\.(pdf|epub)$/i, '');
  const showImmersiveHud = isMobileBook && (hudOpen || opening || !!loadError) && !panel;
  const hideAmbientChrome = showImmersiveHud || !!panel || opening;
  const handleDocumentPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!isMobileBook) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, select, textarea, .reader-immersive-top, .reader-immersive-bottom, .reader-immersive-menu, .reader-panel, .selection-toolbar')) {
      tapState.current.active = false;
      return;
    }
    tapState.current = { x: event.clientX, y: event.clientY, at: Date.now(), active: true };
  };
  const handleDocumentPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (!tapState.current.active) return;
    if (Math.hypot(event.clientX - tapState.current.x, event.clientY - tapState.current.y) > 10) {
      tapState.current.active = false;
    }
  };
  const handleDocumentPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    if (!tapState.current.active) return;
    const { x, y, at } = tapState.current;
    tapState.current.active = false;
    if (Math.hypot(event.clientX - x, event.clientY - y) > 10 || Date.now() - at > 450) return;
    if ((window.getSelection()?.toString() ?? '').trim()) return;
    onTapRef.current();
  };
  const openImmersivePanel = (target: 'toc' | 'search' | 'notes' | 'history') => {
    setMenuOpen(false);
    setHudOpen(true);
    setPanel(target);
  };
  const handleRevealInFolder = async () => {
    try {
      const res = await store.host.call<{ revealed?: boolean } | null>('bookResource', {
        action: 'reveal',
        vaultId,
        file,
      });
      if (!res?.revealed) notice(t('revealUnavailable'));
    } catch {
      notice(t('revealUnavailable'));
    }
  };
  const isMobileHost = typeof document !== 'undefined' && (document.documentElement.dataset.platform === 'mobile' || window.__UMEDA_BOOT__?.platform === 'mobile');
  const navigateToLocation = (location: string) => {
    void handle.current?.goTo(location);
    if (isMobileBook) {
      setPanel(null);
      setMenuOpen(false);
      setHudOpen(false);
    }
  };
  return <article ref={dialogRef} onPointerDown={() => { readerTouched.current = true; }} onWheel={() => { readerTouched.current = true; }} onKeyDown={event => { readerTouched.current = true; handleEditorKeyDown(event); }} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : true} aria-label={displayTitle(file)} className="document-reader" data-reader-tier={effectiveTier} data-immersive={isMobileBook ? 'true' : undefined} data-hud-open={isMobileBook ? (showImmersiveHud ? 'true' : 'false') : undefined} style={{ '--reader-font-size': `${fontSize}px` } as React.CSSProperties}>
    {!isMobileBook && (isDesktopBook ? <header className="reader-header reader-header-compact">
      {embedded && <button type="button" className="icon-button reader-ghost-btn" disabled={busy} aria-label={t('back')} title={t('back')} onClick={() => void close()}><Icon name="back" width={16} height={16} /></button>}
      <div className="reader-title"><strong title={ambientBookTitle}>{ambientBookTitle}</strong></div>
      <div className="reader-inline-tools">
        <button type="button" className="icon-button reader-tool-button" aria-label={t('toc')} title={t('toc')} aria-pressed={panel === 'toc'} onClick={() => setPanel(panel === 'toc' ? null : 'toc')}><Icon name="toc" width={16} height={16} /></button>
        <button type="button" className="icon-button reader-tool-button" aria-label={t('readerSearch')} title={t('readerSearch')} aria-pressed={panel === 'search'} onClick={() => setPanel(panel === 'search' ? null : 'search')}><Icon name="search" width={16} height={16} /></button>
        <button type="button" className={`icon-button reader-tool-button${record.annotations.length > 0 ? ' has-count' : ''}`} aria-label={`${t('annotations')} (${record.annotations.length})`} title={`${t('annotations')} · ${record.annotations.length}`} aria-pressed={panel === 'notes'} onClick={() => setPanel(panel === 'notes' ? null : 'notes')}><Icon name="annotations" width={16} height={16} />{record.annotations.length > 0 && <span className="reader-tool-count">{record.annotations.length > 99 ? '99+' : record.annotations.length}</span>}</button>
        <span className="reader-toolbar-sep" aria-hidden="true" />
        {isPdf ? <>
          <button type="button" className="reader-zoom-btn" aria-label={t('zoomOut')} disabled={opening || (readerState.zoom ?? 1) <= 0.5} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) / 1.15)}>−</button>
          <button type="button" className="reader-zoom-reset" aria-label={t('resetZoom')} disabled={opening || Math.abs((readerState.zoom ?? 1) - 1) < 0.005} onClick={() => handle.current?.setZoom?.(1)}>{Math.round((readerState.zoom ?? 1) * 100)}%</button>
          <button type="button" className="reader-zoom-btn" aria-label={t('zoomIn')} disabled={opening || (readerState.zoom ?? 1) >= 4} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) * 1.15)}>+</button>
        </> : <>
          <button type="button" className="reader-zoom-btn" aria-label={`${t('fontSize')} −`} onClick={() => { const value = Math.max(13, fontSize - 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A−</button>
          <button type="button" className="reader-zoom-btn" aria-label={`${t('fontSize')} +`} onClick={() => { const value = Math.min(28, fontSize + 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A+</button>
        </>}
        <span className="reader-toolbar-sep" aria-hidden="true" />
        <div className="reader-overflow-anchor" ref={bookOverflowRef}>
          <button ref={bookOverflowBtnRef} type="button" className="icon-button reader-ghost-btn" aria-label={t('moreActions')} title={t('moreActions')} aria-haspopup="menu" aria-expanded={bookOverflowOpen} onClick={() => setBookOverflowOpen(v => !v)}><Icon name="more" width={16} height={16} /></button>
          {bookOverflowOpen && <div className="reader-overflow-menu" role="menu">
            <div className="reader-overflow-meta">{[isPdf ? 'PDF' : 'EPUB', formatBytes(file.size)].filter(Boolean).join(' · ')}</div>
            {onClassify && !opening && !file.deleted && <button type="button" role="menuitem" disabled={busy} onClick={() => { setBookOverflowOpen(false); onClassify(bookOverflowBtnRef.current); }}><Icon name="tag" width={15} height={15} /><span>{t('shelfClassifyBook')}</span></button>}
            {!isMobileHost && !opening && !file.deleted && <button type="button" role="menuitem" disabled={busy} onClick={() => { setBookOverflowOpen(false); void handleRevealInFolder(); }}><Icon name="folder" width={15} height={15} /><span>{t('revealInFolder')}</span></button>}
            {onDelete && !opening && !file.deleted && file.revision > 0 && supportsHistory && <button type="button" role="menuitem" className="is-danger" disabled={busy} onClick={() => { setBookOverflowOpen(false); onDelete(file); }}><Icon name="trash" width={15} height={15} /><span>{t('moveToTrash')}</span></button>}
          </div>}
        </div>
        {!embedded && <button type="button" className="icon-button reader-ghost-btn" disabled={busy} onClick={() => void close()} aria-label={t('close')}><Icon name="close" width={16} height={16} /></button>}
      </div>
    </header> : <header className="reader-header">
      {embedded && <button className="icon-button" disabled={busy} aria-label={t('back')} title={effectiveTier === 'phone' ? t('back') : '收起面板'} onClick={() => void close()}><Icon name={effectiveTier === 'phone' ? 'back' : 'collapseRight'} /></button>}
      <div className="reader-title"><strong title={displayTitle(file)}>{displayTitle(file)}</strong><small>{clip ? t(clip.kind === 'link' ? 'webClipLink' : clip.kind === 'excerpt' ? 'webClipExcerpt' : 'webClipText') : ''}</small></div>
      {clip && <button className="icon-button" aria-label={t('openWebClipSource')} title={t('openWebClipSource')} onClick={() => void store.host.call('openExternal', { url: clip.url }).catch(() => notice(t('readError')))}><Icon name="link" /></button>}
      <div className="reader-actions">
        {editing && !opening && <>
          {draft !== text ? (
            <button
              type="button"
              className="reader-autosave-status is-dirty"
              disabled={busy || loading}
              aria-label={t('save')}
              title={t('save')}
              onClick={() => void save()}
            >
              <i className="reader-autosave-dot dirty" aria-hidden="true" />
              <span>{manualSaving ? t('processing') : t('saveDraft')}</span>
            </button>
          ) : (
            <span className="reader-autosave-status" role="status">
              <i className="reader-autosave-dot" aria-hidden="true" />
              <span>{busy ? t('processing') : autoSavedAt ? `${t('saved')} · ${autoSavedAt}` : t('saved')}</span>
            </span>
          )}
          {supportsHistory && <button className="reader-save-subtle" aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}>{t('versionHistory')}</button>}
        </>}
        {onDelete && !opening && !file.deleted && file.revision > 0 && supportsHistory && <button type="button" className="icon-button reader-trash-button" disabled={busy} aria-label={t('moveToTrash')} title={t('moveToTrash')} onClick={() => onDelete(file)}><Icon name="trash" width={16} height={16} /></button>}
        {!embedded && <button className="icon-button" disabled={busy} onClick={() => void close()} aria-label={t('close')}><Icon name="close" /></button>}
      </div>
    </header>)}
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
    {loading ? null : isResource && text !== null ? <ResourceNoteView store={store} vaultId={vaultId} file={file} files={files} text={text} onOpen={onOpen} onSplit={card => onOpen(card)} notice={notice} /> : editing ? <div
      ref={editorWrapRef}
      className="editor editor-obsidian"
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => {
        composingRef.current = false;
        if (draftRef.current.draft !== draftRef.current.text) setAutosaveTick(v => v + 1);
      }}
    >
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
          <Suspense fallback={null}>
            <LiveMarkdownEditor
              value={splitMarkdown(draft).body}
              files={() => files}
              currentPath={file.path}
              disabled={manualSaving}
              ariaLabel={t('content')}
              onOpenLink={(ref, alias) => openWikilinkOrCreate(ref, alias)}
              onValueChange={value => {
                setDraft(prev => {
                  const parts = splitMarkdown(prev);
                  return parts.frontmatter ? `${parts.prefix}${parts.frontmatter}${parts.suffix}${value}` : value;
                });
              }}
            />
          </Suspense>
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
      {!isMobileBook && !isDesktopBook && <div className="reader-toolbar">
        <button type="button" className="icon-button reader-tool-button" aria-label={t('toc')} title={t('toc')} aria-pressed={panel === 'toc'} onClick={() => setPanel(panel === 'toc' ? null : 'toc')}><Icon name="toc" width={16} height={16} /></button>
        <button type="button" className="icon-button reader-tool-button" aria-label={t('readerSearch')} title={t('readerSearch')} aria-pressed={panel === 'search'} onClick={() => setPanel(panel === 'search' ? null : 'search')}><Icon name="search" width={16} height={16} /></button>
        <button type="button" className={`icon-button reader-tool-button${record.annotations.length > 0 ? ' has-count' : ''}`} aria-label={`${t('annotations')} (${record.annotations.length})`} title={`${t('annotations')} · ${record.annotations.length}`} aria-pressed={panel === 'notes'} onClick={() => setPanel(panel === 'notes' ? null : 'notes')}><Icon name="annotations" width={16} height={16} />{record.annotations.length > 0 && <span className="reader-tool-count">{record.annotations.length > 99 ? '99+' : record.annotations.length}</span>}</button>
        {supportsHistory && !isPdf && !isEpub && <button type="button" className="icon-button reader-tool-button" aria-label={t('versionHistory')} title={t('versionHistory')} aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}><Icon name="clock" width={16} height={16} /></button>}
        <span className="toolbar-spacer" />
        {isPdf ? <><button type="button" aria-label={t('zoomOut')} disabled={opening || (readerState.zoom ?? 1) <= 0.5} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) / 1.15)}>−</button><button type="button" className="reader-zoom-reset" aria-label={t('resetZoom')} disabled={opening || Math.abs((readerState.zoom ?? 1) - 1) < 0.005} onClick={() => handle.current?.setZoom?.(1)}>{Math.round((readerState.zoom ?? 1) * 100)}%</button><button type="button" aria-label={t('zoomIn')} disabled={opening || (readerState.zoom ?? 1) >= 4} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) * 1.15)}>+</button></> : <><button type="button" aria-label={`${t('fontSize')} −`} onClick={() => { const value = Math.max(13, fontSize - 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A−</button><button type="button" aria-label={`${t('fontSize')} +`} onClick={() => { const value = Math.min(28, fontSize + 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A+</button></>}
      </div>}
      {isMobileBook && <div className="reader-ambient-top" aria-hidden="true" data-hidden={hideAmbientChrome ? 'true' : 'false'}><span>{ambientBookTitle}</span></div>}
      <div className="reader-body">
        {panel && <aside className="reader-panel">
          {isMobileBook && <div className="reader-panel-head">
            <strong>{panel === 'toc' ? t('toc') : panel === 'search' ? t('readerSearch') : panel === 'notes' ? `${t('annotations')} · ${record.annotations.length}` : t('versionHistory')}</strong>
            <button type="button" className="icon-button" aria-label={t('close')} onClick={() => setPanel(null)}><Icon name="close" /></button>
          </div>}
          {panel === 'history' && <VersionHistory store={store} vaultId={vaultId} file={file} onRestored={() => { const updated = store.files(vaultId).find(item => item.path === file.path); setPanel(null); if (updated) onOpen(updated); }} />}
          {panel === 'toc' && readerState.toc.map(item => <button key={item.id} style={{ paddingInlineStart: `${12 + item.depth * 12}px` }} onClick={() => navigateToLocation(item.target)}>{item.label}</button>)}
          {panel === 'search' && <><form onSubmit={event => { event.preventDefault(); void handle.current?.search(query).then(setResults); }}><input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('readerSearch')} /><button>{t('search')}</button></form>{results.map(result => <button key={result.id} onClick={() => navigateToLocation(result.location)}>{result.excerpt}</button>)}</>}
          {panel === 'notes' && <>{!record.annotations.length && <EmptyNote />}{record.annotations.map(annotation => <div className="annotation" key={annotation.id}>
            <button onClick={() => navigateToLocation(isText ? `annotation:${annotation.id}` : annotation.location)}><small>{readingPositionLabel(annotation.positionLabel, annotation.location, annotation.anchor.format === 'pdf' ? annotation.anchor.page : undefined)}</small><blockquote>{annotation.text}</blockquote><p>{annotation.note}</p></button>
            <div className="annotation-actions"><button disabled={busy} onClick={() => void exportMark(annotation)}>{t('saveExcerpt')}</button><button disabled={busy} className="reader-agent-action" onClick={() => void askAgent(annotation, annotation.note)}><Icon name="spark" />{t('askReadingAgent')}</button>
              <button disabled={busy} className="icon-button" aria-label={t('removeAnnotation')} onClick={() => { const next = { ...currentRecord.current, annotations: currentRecord.current.annotations.filter(item => item.id !== annotation.id), deleted: { ...currentRecord.current.deleted, [annotation.id]: new Date().toISOString() } }; void persistRecord(next, true).then(() => handle.current?.setAnnotations(next.annotations)).catch(() => setError(t('saveError'))); }}><Icon name="close" /></button>
            </div></div>)}</>}
        </aside>}
        <section
          ref={hostRef}
          className={`reader-document ${isText ? 'text-document' : ''}`}
          onPointerDown={handleDocumentPointerDown}
          onPointerMove={handleDocumentPointerMove}
          onPointerUp={handleDocumentPointerUp}
          onPointerCancel={() => { tapState.current.active = false; }}
          onScroll={isMobileBook ? () => onScrollActivityRef.current() : undefined}
        />
        {loadingNotice}
      </div>
      {isMobileBook && <div className="reader-ambient-bottom" aria-hidden="true" data-hidden={hideAmbientChrome || !positionText ? 'true' : 'false'}><span>{positionText || '\u00a0'}</span></div>}
      {isMobileBook && !panel && <>
        <div className="reader-immersive-top" role="toolbar" aria-label={displayTitle(file)} aria-hidden={!showImmersiveHud} data-visible={showImmersiveHud ? 'true' : 'false'}>
          <button type="button" className="reader-hud-circle" disabled={busy} tabIndex={showImmersiveHud ? 0 : -1} aria-label={t('back')} onClick={() => void close()}><Icon name="close" /></button>
          <div className="reader-hud-title">
            <strong>{ambientBookTitle}</strong>
            {(positionText || progressPercent !== null) && <span>{[positionText, progressPercent !== null ? `${progressPercent}%` : ''].filter(Boolean).join(' · ')}</span>}
          </div>
          <button type="button" className="reader-hud-circle" tabIndex={showImmersiveHud ? 0 : -1} aria-label={t('annotations')} onClick={() => openImmersivePanel('notes')}>
            <Icon name="note" />
            {record.annotations.length > 0 && <em className="reader-hud-badge">{record.annotations.length}</em>}
          </button>
        </div>
        {!opening && <div className="reader-immersive-bottom" aria-hidden={!showImmersiveHud} data-visible={showImmersiveHud ? 'true' : 'false'}>
          <div className="reader-hud-progress-pill" aria-hidden="true">
            <div className="reader-hud-progress-track"><i style={{ width: `${progressPercent ?? 0}%` }} /></div>
            {positionText && <span>{positionText}</span>}
          </div>
          <button type="button" className="reader-hud-circle reader-hud-menu-trigger" tabIndex={showImmersiveHud ? 0 : -1} aria-label={t('toc')} aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>
            <Icon name="more" />
          </button>
        </div>}
        {showImmersiveHud && menuOpen && !opening && <div className="reader-immersive-menu" role="menu">
          <div className="reader-hud-scale-row">
            {isPdf ? <>
              <button type="button" aria-label={t('zoomOut')} disabled={(readerState.zoom ?? 1) <= 0.5} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) / 1.15)}>−</button>
              <button type="button" className="reader-zoom-reset" aria-label={t('resetZoom')} disabled={Math.abs((readerState.zoom ?? 1) - 1) < 0.005} onClick={() => handle.current?.setZoom?.(1)}>{Math.round((readerState.zoom ?? 1) * 100)}%</button>
              <button type="button" aria-label={t('zoomIn')} disabled={(readerState.zoom ?? 1) >= 4} onClick={() => handle.current?.setZoom?.((readerState.zoom ?? 1) * 1.15)}>+</button>
            </> : <>
              <button type="button" aria-label={`${t('fontSize')} −`} onClick={() => { const value = Math.max(13, fontSize - 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A−</button>
              <span className="reader-hud-scale-label">{fontSize}pt</span>
              <button type="button" aria-label={`${t('fontSize')} +`} onClick={() => { const value = Math.min(28, fontSize + 1); setFontSize(value); void store.savePreference('reader-font', value); }}>A+</button>
            </>}
          </div>
          <div className="reader-hud-menu-list">
            <button type="button" role="menuitem" onClick={() => openImmersivePanel('toc')}><Icon name="book" /><span>{t('toc')}</span></button>
            <button type="button" role="menuitem" onClick={() => openImmersivePanel('search')}><Icon name="search" /><span>{t('readerSearch')}</span></button>
            <button type="button" role="menuitem" onClick={() => openImmersivePanel('notes')}><Icon name="note" /><span>{t('annotations')}</span><em>{record.annotations.length}</em></button>
            {supportsHistory && <button type="button" role="menuitem" onClick={() => openImmersivePanel('history')}><Icon name="clock" /><span>{t('versionHistory')}</span></button>}
            {onDelete && !file.deleted && file.revision > 0 && supportsHistory && <button type="button" role="menuitem" className="is-danger" disabled={busy} onClick={() => { setMenuOpen(false); setHudOpen(false); onDelete(file); }}><Icon name="trash" /><span>{t('moveToTrash')}</span></button>}
          </div>
        </div>}
      </>}
      {selection && <div className="selection-toolbar"><div className="selection-preview" title={selection.text}>{selection.text.slice(0, 100)}</div><div className="annotation-input"><input value={note} onChange={event => setNote(event.target.value)} placeholder={t('note')} />{(['yellow', 'red', 'blue', 'green'] as const).map(value => <button key={value} className={`color-choice is-${value}`} aria-label={`${t('highlight')} ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}<button onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void addAnnotation()}>{note ? t('annotate') : t('highlight')}</button><button onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void saveExcerpt()}>{t('saveExcerpt')}</button><button className="reader-agent-action" onPointerDown={event => event.preventDefault()} disabled={busy} onClick={() => void askAgent(selection, note)}><Icon name="spark" />{t('askReadingAgent')}</button></div></div>}
      {(isPdf || isEpub) && !isMobileBook && positionText && <footer className="reader-footer"><span>{positionText}</span></footer>}
    </>}
  </article>;
}
function EmptyNote() { return <p className="empty">{t('noAnnotations')}</p>; }
